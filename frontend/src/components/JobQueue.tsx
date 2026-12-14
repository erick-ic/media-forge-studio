import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Columns2,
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
import CompareModal from './CompareModal';
import ConfirmDialog from './ConfirmDialog';
import { api, conversionEventsPath, getErrorMessage } from '../lib/api';
import { formatDuration, formatSize } from '../lib/format';
import type { ConversionJob, ConversionStatus, MediaKind, TaskMode } from '../types';

interface JobQueueProps {
  kind: MediaKind;
  mode?: TaskMode;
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

export default function JobQueue({ kind, mode = 'convert', revision }: JobQueueProps) {
  const isCompress = mode === 'compress';
  const actionLabel = isCompress ? '压缩' : '转换';
  const [jobs, setJobs] = useState<ConversionJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ConversionJob | null>(null);
  const [comparingJob, setComparingJob] = useState<ConversionJob | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearingRecords, setClearingRecords] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const sourcesRef = useRef<Map<string, EventSource>>(new Map());

  const fetchJobs = useCallback(async () => {
    try {
      const { jobs: list } = await api.getConversions(kind, mode);
      setJobs(list);
      setError('');
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [kind, mode]);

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
          正在加载{actionLabel}任务…
        </div>
      </section>
    );
  }

  if (jobs.length === 0) {
    const EmptyIcon = kind === 'image' ? FileImage : FileVideo2;
    return (
      <section className="panel flex flex-col items-center justify-center px-4 py-10 text-center sm:p-5">
        <EmptyIcon className="mb-2 h-6 w-6 text-slate-300" />
        <p className="text-[13px] font-medium text-slate-500">暂无{kind === 'image' ? '图片' : '视频'}{actionLabel}任务</p>
        <p className="mt-1 text-[11px] text-slate-400">选择文件与{isCompress ? '压缩方案' : '预设'}后加入队列，任务会在这里实时更新。</p>
      </section>
    );
  }

  const totalCount = jobs.length;
  const runningCount = jobs.filter((job) => job.status === 'running').length;
  const queuedCount = jobs.filter((job) => job.status === 'queued').length;
  const activeCount = runningCount + queuedCount;
  const completedCount = jobs.filter((job) => job.status === 'completed').length;
  const failedCount = jobs.filter((job) => job.status === 'failed').length;
  const cancelledCount = jobs.filter((job) => job.status === 'cancelled' || job.status === 'interrupted').length;

  const overallProgress =
    totalCount > 0
      ? Math.min(
          100,
          Math.max(
            0,
            jobs.reduce((sum, job) => {
              if (!isActive(job.status)) return sum + 100;
              if (job.status === 'running') return sum + Math.min(100, Math.max(0, job.progress ?? 0));
              return sum;
            }, 0) / totalCount,
          ),
        )
      : 0;

  const allSucceeded = activeCount === 0 && totalCount > 0 && completedCount === totalCount;

  const completedWithSizes = jobs.filter(
    (job) => job.status === 'completed' && job.source_size != null && job.output_size != null,
  );
  const totalSourceBytes = completedWithSizes.reduce((sum, job) => sum + (job.source_size ?? 0), 0);
  const totalOutputBytes = completedWithSizes.reduce((sum, job) => sum + (job.output_size ?? 0), 0);
  const totalSavedBytes = totalSourceBytes - totalOutputBytes;
  const totalSavedPct = totalSourceBytes > 0 ? Math.round((totalSavedBytes / totalSourceBytes) * 100) : 0;

  const statusPill =
    activeCount > 0
      ? {
          text: `${actionLabel}中`,
          tone: 'bg-accent/10 text-accent-text',
        }
      : allSucceeded
        ? {
            text: '全部完成',
            tone: 'bg-emerald-50 text-emerald-700',
          }
        : failedCount > 0
          ? {
              text: `含 ${failedCount} 项失败`,
              tone: 'bg-red-50 text-red-600',
            }
          : {
              text: '已结束',
              tone: 'bg-slate-100 text-slate-600',
            };

  return (
    <section className="panel p-4 sm:p-5" aria-labelledby="queue-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="panel-icon">
            {allSucceeded ? <CheckCircle2 /> : <Gauge />}
          </div>
          <div>
            <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 03</div>
            <h2 id="queue-title" className="text-base font-semibold tracking-tight text-slate-900">{actionLabel}进度</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${statusPill.tone}`}>
            {activeCount > 0 && <LoaderCircle className="h-3 w-3 animate-spin" />}
            {statusPill.text}
          </span>
          {jobs.some((job) => !isActive(job.status)) && (
            <button
              type="button"
              onClick={() => setClearConfirmOpen(true)}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
            >
              <Eraser className="h-3 w-3" /> 清除记录
            </button>
          )}
        </div>
      </div>

      {/* 区域 A：总进度与汇总指标（复用 ScanProgress 同款三列指标风格，与下方明细形成明确层级） */}
      <div className="mt-4">
        <div className="flex items-end justify-between gap-4">
          <p className="text-xs font-medium text-slate-600">
            {activeCount > 0
              ? `正在${actionLabel}（进行中 ${runningCount}${queuedCount > 0 ? ` · 排队 ${queuedCount}` : ''}）`
              : allSucceeded
                ? `全部 ${totalCount} 个任务已${actionLabel}完成`
                : `队列已结束（完成 ${completedCount}${failedCount > 0 ? ` · 失败 ${failedCount}` : ''}${cancelledCount > 0 ? ` · 取消 ${cancelledCount}` : ''}）`}
          </p>
          <span className="font-mono text-xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {Math.round(overallProgress)}
            <span className="ml-0.5 text-xs font-normal text-slate-400">%</span>
          </span>
        </div>
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.07]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(overallProgress)}
          aria-label={`${actionLabel}总进度`}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              failedCount === totalCount && totalCount > 0 ? 'bg-red-400' : 'accent-progress-fill'
            }`}
            style={{ width: `${overallProgress}%` }}
          />
        </div>

        <div className="mt-3 grid grid-cols-3 divide-x divide-slate-200/70 rounded-xl bg-slate-50/75 py-2.5">
          <div className="px-3">
            <p className="text-[11px] text-slate-400">完成进度</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-slate-800 tabular-nums">
              {completedCount} <span className="text-xs font-normal text-slate-400">/ {totalCount}</span>
            </p>
          </div>
          <div className="px-3">
            <p className="text-[11px] text-slate-400">总体积变化</p>
            <p className="mt-0.5 truncate font-mono text-sm font-semibold text-slate-800 tabular-nums">
              {completedWithSizes.length > 0
                ? `${formatSize(totalSourceBytes)} → ${formatSize(totalOutputBytes)}`
                : '—'}
            </p>
          </div>
          <div className="px-3">
            <p className="text-[11px] text-slate-400">{isCompress ? '累计节省' : '体积变化'}</p>
            <p
              className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                totalSavedBytes > 0 ? 'text-emerald-600' : 'text-slate-700'
              }`}
            >
              {completedWithSizes.length > 0
                ? totalSavedBytes > 0
                  ? `${formatSize(totalSavedBytes)} (-${totalSavedPct}%)`
                  : totalSavedBytes < 0
                    ? `+${formatSize(Math.abs(totalSavedBytes))}`
                    : '持平'
                : '—'}
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-red-50/90 px-3 py-2 text-xs leading-5 text-red-600 animate-enter" role="alert">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="rounded p-0.5 text-red-400 hover:text-red-700" aria-label="关闭"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* 区域 B：任务明细列表（已完成项不重复展示 100% 进度条，聚焦文件名、体积对比与操作） */}
      <div className="mt-5 mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wide text-slate-400">
          任务明细（{totalCount}）
        </span>
        {activeCount > 0 && (
          <span className="text-[11px] text-slate-400 tabular-nums">
            进行中 {runningCount}{queuedCount > 0 ? ` · 排队 ${queuedCount}` : ''}
          </span>
        )}
      </div>

      <ul className="space-y-2">
        {jobs.map((job) => {
          const active = isActive(job.status);
          const progress = Math.min(100, Math.max(0, job.progress ?? 0));
          const delta = sizeDelta(job.source_size, job.output_size);
          const itemBusy = busy.has(job.id);
          const outputMissing = job.status === 'completed' && job.output_exists === false;
          return (
            <li
              key={job.id}
              className={`rounded-2xl border px-4 py-3 transition ${
                active
                  ? 'border-accent/25 bg-white/80 shadow-sm'
                  : 'border-white/60 bg-white/55'
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p
                      className={`truncate text-[13px] font-medium ${outputMissing ? 'text-slate-500' : 'text-slate-800'}`}
                      title={job.source_path}
                    >
                      {fileName(job.source_path)}
                    </p>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_TONE[job.status]}`}>
                      {job.status === 'running' ? `${actionLabel}中` : STATUS_LABEL[job.status]}
                    </span>
                    {job.status === 'completed' && (job.stage === '已保留原画质' || job.stage === '动图保持原样') && (
                      <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-600">
                        {job.stage}
                      </span>
                    )}
                    {outputMissing && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-600">
                        <FileX2 className="h-2.5 w-2.5" />
                        文件已删除
                      </span>
                    )}
                  </div>

                  {/* 非活动任务：紧凑展示体积对比与输出路径，不画无意义的 100% 进度条 */}
                  {!active && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                      {job.source_size != null && (
                        <span className="tabular-nums">
                          {formatSize(job.source_size)}
                          {job.output_size != null ? ` → ${formatSize(job.output_size)}` : ''}
                        </span>
                      )}
                      {delta != null && job.output_size != null && (
                        <span
                          title="相对源文件的体积变化：负值表示输出更小"
                          className={`font-medium tabular-nums ${
                            delta < 0 ? 'text-emerald-600' : delta > 0 ? 'text-amber-600' : 'text-slate-400'
                          }`}
                        >
                          {delta < 0 ? `缩小 ${Math.abs(delta)}%` : delta > 0 ? `增大 ${delta}%` : '体积持平'}
                        </span>
                      )}
                      {job.status === 'completed' && job.output_path && (
                        outputMissing ? (
                          <span
                            className="inline-flex min-w-0 items-center gap-1 truncate text-slate-400"
                            title={`${job.output_path}（文件已删除或被移动）`}
                          >
                            <span className="truncate line-through">{job.output_path}</span>
                          </span>
                        ) : (
                          <span
                            className="inline-flex min-w-0 items-center gap-1 truncate text-slate-400"
                            title={job.output_path}
                          >
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                            <span className="truncate">{job.output_path}</span>
                          </span>
                        )
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {job.status === 'completed' && job.preset_id !== 'audio_extract' && (
                    <button
                      type="button"
                      onClick={() => setComparingJob(job)}
                      disabled={itemBusy || outputMissing || job.source_exists === false}
                      title={
                        outputMissing
                          ? '输出文件已被删除或移动'
                          : job.source_exists === false
                            ? '源文件已不存在，无法对比'
                            : '前后对比预览'
                      }
                      className="flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-slate-500 transition hover:bg-accent/10 hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">对比</span>
                    </button>
                  )}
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

              {/* 仅在排队中/进行中展示单任务实时进度条 */}
              {active && (
                <div className="mt-2.5">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="accent-progress-fill h-full rounded-full transition-[width] duration-300"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                    <span className="font-medium tabular-nums text-slate-700">{Math.round(progress)}%</span>
                    {job.stage && <span className="text-slate-400">{job.stage}</span>}
                    {job.speed != null && <span className="tabular-nums">{job.speed.toFixed(2)}x</span>}
                    {job.eta_seconds != null && job.eta_seconds > 0 && (
                      <span className="flex items-center gap-1"><Clock className="h-3 w-3 text-slate-400" />剩余 {formatDuration(job.eta_seconds)}</span>
                    )}
                    {job.source_size != null && (
                      <span className="tabular-nums">
                        {formatSize(job.source_size)}{job.output_size != null ? ` → ${formatSize(job.output_size)}` : ''}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {job.error && (
                <p className="mt-2 text-[11px] leading-5 text-red-600">{job.error}</p>
              )}
            </li>
          );
        })}
      </ul>

      {comparingJob && (
        <CompareModal job={comparingJob} onClose={() => setComparingJob(null)} />
      )}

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
