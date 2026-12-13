import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eraser,
  FileImage,
  FileVideo2,
  FileX2,
  Folder,
  Gauge,
  LoaderCircle,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import ConfirmDialog from './ConfirmDialog';
import { api, conversionEventsPath, getErrorMessage } from '../lib/api';
import { formatDuration, formatSize } from '../lib/format';
import type { ConversionJob, ConversionStatus, MediaKind } from '../types';

interface JobQueueProps {
  kind: MediaKind;
  // 外部入队后递增，触发立即刷新列表。
  revision: number;
}

const STATUS_LABEL: Record<ConversionStatus, string> = {
  queued: '排队中',
  running: '转换中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
};

const STATUS_TONE: Record<ConversionStatus, string> = {
  queued: 'bg-slate-100 text-slate-500',
  running: 'bg-accent/10 text-accent-text',
  completed: 'bg-emerald-50 text-emerald-600',
  failed: 'bg-red-50 text-red-600',
  cancelled: 'bg-slate-100 text-slate-500',
  interrupted: 'bg-amber-50 text-amber-600',
};

function isActive(status: ConversionStatus) {
  return status === 'queued' || status === 'running';
}

function fileName(path: string) {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function sizeDelta(source: number | null, output: number | null) {
  if (source == null || output == null || source <= 0) return null;
  const pct = Math.round(((output - source) / source) * 100);
  return pct;
}

export default function JobQueue({ kind, revision }: JobQueueProps) {
  const [jobs, setJobs] = useState<ConversionJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ConversionJob | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearingRecords, setClearingRecords] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const sourcesRef = useRef<Map<string, EventSource>>(new Map());

  const fetchJobs = useCallback(async () => {
    try {
      const { jobs: list } = await api.getConversions(kind);
      setJobs(list);
      setError('');
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [kind]);

  // 挂载与外部 revision 变化时刷新。
  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs, revision]);

  // 从 Finder 等外部窗口切回页面时自动刷新，及时感知输出文件是否被手动删除或移动。
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'visible') void fetchJobs();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [fetchJobs]);

  // 有活动任务时轮询兜底（覆盖 SSE 重连空窗、排队转运行以及批量图片快速完成）。
  const hasActive = jobs.some((job) => isActive(job.status));
  useEffect(() => {
    if (!hasActive) return;
    const id = window.setInterval(() => void fetchJobs(), kind === 'image' ? 1200 : 2500);
    return () => window.clearInterval(id);
  }, [hasActive, fetchJobs, kind]);

  // 仅对正在运行的前 4 个任务建立 SSE，避免批量入队几十上百张图片时占满浏览器 HTTP/1.1 的 6 连接上限导致接口卡死。
  const activeKey = jobs
    .filter((job) => job.status === 'running')
    .slice(0, 4)
    .map((job) => job.id)
    .sort()
    .join(',');
  useEffect(() => {
    const sources = sourcesRef.current;
    const wanted = new Set(activeKey ? activeKey.split(',') : []);

    for (const [id, es] of sources) {
      if (!wanted.has(id)) {
        es.close();
        sources.delete(id);
      }
    }

    for (const id of wanted) {
      if (sources.has(id)) continue;
      const es = new EventSource(conversionEventsPath(id));
      const apply = (patch: Partial<ConversionJob>) => {
        setJobs((current) => current.map((job) => (job.id === id ? { ...job, ...patch } : job)));
      };
      es.addEventListener('job', (event) => {
        try {
          apply(JSON.parse((event as MessageEvent<string>).data) as Partial<ConversionJob>);
        } catch {
          // 忽略格式错误的快照，轮询会兜底。
        }
      });
      es.addEventListener('progress', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as Partial<ConversionJob> & { percent?: number | null };
          // 只合并真正有值的字段，避免用 undefined 覆盖已有进度造成进度条闪烁回退
          const patch: Partial<ConversionJob> = {};
          const percent = data.progress ?? data.percent;
          if (percent != null) patch.progress = percent;
          if (data.speed != null) patch.speed = data.speed;
          if (data.eta_seconds != null) patch.eta_seconds = data.eta_seconds;
          if (data.output_size != null) patch.output_size = data.output_size;
          if (Object.keys(patch).length > 0) apply(patch);
        } catch {
          // 忽略单条进度解析失败。
        }
      });
      es.addEventListener('status', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as Partial<ConversionJob>;
          apply({ status: data.status, stage: data.stage, error: data.error });
          if (data.status && !isActive(data.status)) {
            es.close();
            sources.delete(id);
            void fetchJobs();
          }
        } catch {
          // 忽略状态事件解析失败。
        }
      });
      es.addEventListener('complete', () => {
        es.close();
        sources.delete(id);
        void fetchJobs();
      });
      es.onerror = () => {
        // EventSource 自动重连；轮询作为兜底，无需额外处理。
      };
      sources.set(id, es);
    }

    return () => {
      // 组件卸载时关闭所有连接。
      for (const es of sources.values()) es.close();
      sources.clear();
    };
  }, [activeKey, fetchJobs]);

  const withBusy = async (id: string, task: () => Promise<void>) => {
    setBusy((current) => new Set(current).add(id));
    try {
      await task();
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const cancel = (id: string) => {
    void withBusy(id, async () => {
      try {
        await api.cancelConversion(id);
        await fetchJobs();
      } catch (reason) {
        setError(`取消失败：${getErrorMessage(reason)}`);
      }
    });
  };

  const remove = (id: string) => {
    void withBusy(id, async () => {
      try {
        await api.deleteConversion(id, true);
        await fetchJobs();
        setPendingDelete(null);
      } catch (reason) {
        setError(`删除失败：${getErrorMessage(reason)}`);
      }
    });
  };

  const reveal = (id: string) => {
    void withBusy(id, async () => {
      try {
        await api.revealConversion(id);
      } catch (reason) {
        setError(`无法在 Finder 中显示：${getErrorMessage(reason)}`);
        void fetchJobs();
      }
    });
  };

  // 仅移除已结束任务的记录，保留输出文件
  const clearRecords = async () => {
    if (clearingRecords) return;
    const targets = jobs.filter((job) => !isActive(job.status));
    if (targets.length === 0) {
      setClearConfirmOpen(false);
      return;
    }
    setClearingRecords(true);
    setError('');
    try {
      await Promise.all(targets.map((job) => api.deleteConversion(job.id, false)));
      await fetchJobs();
    } catch (reason) {
      setError(`清除记录失败：${getErrorMessage(reason)}`);
    } finally {
      setClearingRecords(false);
      setClearConfirmOpen(false);
    }
  };

  if (loading && jobs.length === 0) {
    return (
      <section className="panel p-4 sm:p-5">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          正在加载转换任务…
        </div>
      </section>
    );
  }

  if (jobs.length === 0) {
    const EmptyIcon = kind === 'image' ? FileImage : FileVideo2;
    return (
      <section className="panel flex flex-col items-center justify-center px-4 py-10 text-center sm:p-5">
        <EmptyIcon className="mb-2 h-6 w-6 text-slate-300" />
        <p className="text-[13px] font-medium text-slate-500">暂无{kind === 'image' ? '图片' : '视频'}转换任务</p>
        <p className="mt-1 text-[11px] text-slate-400">选择文件与预设后加入队列，任务会在这里实时更新。</p>
      </section>
    );
  }

  return (
    <section className="panel p-4 sm:p-5" aria-labelledby="queue-title">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="panel-icon"><Gauge /></div>
          <div>
            <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 03</div>
            <h2 id="queue-title" className="text-base font-semibold tracking-tight text-slate-900">转换进度</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {jobs.some((job) => !isActive(job.status)) && (
            <button
              type="button"
              onClick={() => setClearConfirmOpen(true)}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
            >
              <Eraser className="h-3 w-3" /> 清除记录
            </button>
          )}
          <span className="text-[11px] text-slate-400">{jobs.filter((job) => isActive(job.status)).length} 个进行中</span>
        </div>
      </div>

      {error && (
        <div className="mb-3 flex items-start gap-2 rounded-xl bg-red-50/90 px-3 py-2 text-xs leading-5 text-red-600 animate-enter" role="alert">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="rounded p-0.5 text-red-400 hover:text-red-700" aria-label="关闭"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      <ul className="space-y-3">
        {jobs.map((job) => {
          const active = isActive(job.status);
          const progress = Math.min(100, Math.max(0, job.progress ?? 0));
          const delta = sizeDelta(job.source_size, job.output_size);
          const itemBusy = busy.has(job.id);
          const outputMissing = job.status === 'completed' && job.output_exists === false;
          return (
            <li key={job.id} className="rounded-2xl border border-white/60 bg-white/60 p-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[13px] font-medium text-slate-800" title={job.source_path}>{fileName(job.source_path)}</p>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_TONE[job.status]}`}>{STATUS_LABEL[job.status]}</span>
                    {outputMissing && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-600">
                        <FileX2 className="h-2.5 w-2.5" />
                        文件已删除
                      </span>
                    )}
                  </div>
                  {job.stage && active && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">{job.stage}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {job.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => reveal(job.id)}
                      disabled={itemBusy || outputMissing}
                      title={outputMissing ? '输出文件已被删除或移动' : '在 Finder 中显示'}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Folder className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {active && (
                    <button type="button" onClick={() => cancel(job.id)} disabled={itemBusy} title="取消" className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-40"><Square className="h-3.5 w-3.5" /></button>
                  )}
                  <button type="button" onClick={() => setPendingDelete(job)} disabled={itemBusy} title="删除任务" className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>

              <div className="mt-3">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full transition-[width] duration-300 ${job.status === 'failed' ? 'bg-red-400' : 'accent-progress-fill'}`}
                    style={{ width: `${job.status === 'completed' ? 100 : progress}%` }}
                  />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                  <span className="tabular-nums">{Math.round(progress)}%</span>
                  {job.speed != null && active && (
                    <span className="tabular-nums">{job.speed.toFixed(2)}x</span>
                  )}
                  {job.eta_seconds != null && active && job.eta_seconds > 0 && (
                    <span className="flex items-center gap-1"><Clock className="h-3 w-3 text-slate-400" />剩余 {formatDuration(job.eta_seconds)}</span>
                  )}
                  {job.source_size != null && (
                    <span>体积 {formatSize(job.source_size)}{job.output_size != null ? ` → ${formatSize(job.output_size)}` : ''}</span>
                  )}
                  {delta != null && job.output_size != null && (
                    <span
                      title="相对源文件的体积变化：负值表示输出更小"
                      className={delta < 0 ? 'text-emerald-600' : delta > 0 ? 'text-amber-600' : 'text-slate-400'}
                    >
                      {delta < 0 ? `缩小 ${Math.abs(delta)}%` : delta > 0 ? `增大 ${delta}%` : '体积持平'}
                    </span>
                  )}
                </div>
              </div>

              {job.status === 'completed' && job.output_path && (
                outputMissing ? (
                  <p className="mt-2 flex items-center gap-1 truncate text-[11px] text-slate-400" title={`${job.output_path}（文件已删除或被移动）`}>
                    <FileX2 className="h-3 w-3 shrink-0 text-slate-400" />
                    <span className="truncate line-through">{job.output_path}</span>
                  </p>
                ) : (
                  <p className="mt-2 flex items-center gap-1 truncate text-[11px] text-emerald-600" title={job.output_path}>
                    <CheckCircle2 className="h-3 w-3 shrink-0" /> 已输出到 {job.output_path}
                  </p>
                )
              )}
              {job.error && (
                <p className="mt-2 text-[11px] leading-5 text-red-600">{job.error}</p>
              )}
            </li>
          );
        })}
      </ul>

      {pendingDelete && (
        <ConfirmDialog
          mode="delete"
          busy={busy.has(pendingDelete.id)}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void remove(pendingDelete.id)}
        />
      )}

      {clearConfirmOpen && (
        <ConfirmDialog
          mode="clearRecords"
          busy={clearingRecords}
          onCancel={() => setClearConfirmOpen(false)}
          onConfirm={() => void clearRecords()}
        />
      )}
    </section>
  );
}
