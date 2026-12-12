import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Eraser, Film, Image as ImageIcon, LoaderCircle, RefreshCw, ScanSearch, X } from 'lucide-react';
import ConfirmDialog from './components/ConfirmDialog';
import { getRecommendedKeepId, isCleanedMember } from './components/GroupCard';
import ResultsPanel, { type OperationNotice } from './components/ResultsPanel';
import ScanConfigPanel from './components/ScanConfigPanel';
import ScanProgress, { type ConnectionState } from './components/ScanProgress';
import SourcePanel from './components/SourcePanel';
import ThemeSwitcher from './components/ThemeSwitcher';
import { api, getErrorMessage } from './lib/api';
import { defaultScanConfig } from './lib/config';
import { formatSize, isCancelledStatus, isFailedStatus, isSuccessfulStatus } from './lib/format';
import type {
  DuplicateGroup,
  FileOpenAction,
  GroupMember,
  LogItem,
  MediaKind,
  ScanConfig,
  ScanJob,
  ScanLog,
  ScanSource,
} from './types';

let logSequence = 0;
function makeLog(log: ScanLog): LogItem {
  logSequence += 1;
  return { ...log, id: `${Date.now()}-${logSequence}` };
}

export default function App() {
  const [mediaKind, setMediaKind] = useState<MediaKind>('video');
  const [source, setSource] = useState<ScanSource | null>(null);
  const [config, setConfig] = useState<ScanConfig>(defaultScanConfig('video'));
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<ScanJob | null>(null);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [starting, setStarting] = useState(false);
  const [active, setActive] = useState(false);
  const [resultsReady, setResultsReady] = useState(false);
  const [retryingResults, setRetryingResults] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>('closed');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<OperationNotice | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [cacheConfirmOpen, setCacheConfirmOpen] = useState(false);
  const [cacheCleaning, setCacheCleaning] = useState(false);
  const [cacheNotice, setCacheNotice] = useState('');
  const [sourceRevision, setSourceRevision] = useState(0);
  const [removedFiles, setRemovedFiles] = useState<Set<string>>(new Set());
  const progressRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const busy = starting || active || stopping || cacheCleaning;

  const switchKind = (kind: MediaKind) => {
    if (kind === mediaKind || busy) return;
    setMediaKind(kind);
    setConfig(defaultScanConfig(kind));
    setSource(null);
    setSourceRevision((revision) => revision + 1);
    setJobId(null);
    setJob(null);
    setGroups([]);
    setLogs([]);
    setSelected(new Set());
    setResultsReady(false);
    setActive(false);
    setConnection('closed');
    setError('');
    setNotice(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  useEffect(() => {
    if (starting || active) {
      progressRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [starting, active]);

  useEffect(() => {
    if (!cacheNotice) return;
    const timeout = window.setTimeout(() => setCacheNotice(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [cacheNotice]);

  useEffect(() => {
    setRemovedFiles(new Set());
  }, [source?.upload_id]);

  useEffect(() => {
    if (notice?.type !== 'success') return;
    const timeout = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const refreshResults = useCallback(async (id: string) => {
    const [scanResult, groupResult] = await Promise.all([api.getScan(id), api.getGroups(id)]);
    setJob(scanResult.job);
    setGroups(groupResult.groups);
    setSelected(new Set());
    setResultsReady(true);
  }, []);

  useEffect(() => {
    if (!jobId || !active) {
      setConnection('closed');
      return;
    }

    setConnection('connecting');
    const events = new EventSource(`/api/scans/${encodeURIComponent(jobId)}/events`);
    let disposed = false;
    let finishing = false;

    const finish = async () => {
      if (disposed || finishing) return;
      finishing = true;
      try {
        await refreshResults(jobId);
      } catch (reason) {
        if (!disposed) setError(`扫描结果加载失败：${getErrorMessage(reason)}`);
      } finally {
        events.close();
        if (!disposed) {
          setActive(false);
          setConnection('closed');
        }
      }
    };

    events.onopen = () => {
      if (!disposed) setConnection('live');
    };

    events.addEventListener('job', (event) => {
      try {
        const nextJob = JSON.parse((event as MessageEvent<string>).data) as ScanJob;
        if (disposed) return;
        setJob(nextJob);
        if (isSuccessfulStatus(nextJob.status)) {
          void finish();
        } else if (isFailedStatus(nextJob.status)) {
          if (!isCancelledStatus(nextJob.status)) {
            setError(nextJob.error || '扫描任务失败，请查看日志。');
          }
          setActive(false);
          events.close();
        }
      } catch {
        // 忽略单条格式错误的事件，保留实时连接等待后续状态。
      }
    });

    events.addEventListener('log', (event) => {
      try {
        const entry = JSON.parse((event as MessageEvent<string>).data) as ScanLog;
        if (!disposed) setLogs((current) => [...current.slice(-299), makeLog(entry)]);
      } catch {
        // 日志事件格式错误不影响任务状态更新。
      }
    });

    events.addEventListener('complete', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as { status?: string };
        if (data.status && isCancelledStatus(data.status)) {
          setActive(false);
          events.close();
          return;
        }
      } catch {
        // 完成事件缺少附加状态时仍按正常完成流程处理。
      }
      void finish();
    });

    events.onerror = () => {
      if (disposed || finishing || events.readyState === EventSource.CLOSED) return;
      setConnection('reconnecting');
      // EventSource 自动重连，同时用任务接口识别重连期间已结束的任务。
      void api.getScan(jobId).then(({ job: latestJob }) => {
        if (disposed || finishing) return;
        setJob(latestJob);
        if (isSuccessfulStatus(latestJob.status)) void finish();
        if (isFailedStatus(latestJob.status)) {
          if (!isCancelledStatus(latestJob.status)) {
            setError(latestJob.error || '扫描任务未能完成。');
          }
          setActive(false);
          events.close();
        }
      }).catch(() => undefined);
    };

    return () => {
      disposed = true;
      events.close();
    };
  }, [jobId, active, refreshResults]);

  const startScan = async () => {
    if (!source || busy) return;
    setStarting(true);
    setError('');
    setNotice(null);
    setJob(null);
    setJobId(null);
    setGroups([]);
    setLogs([]);
    setSelected(new Set());
    setResultsReady(false);
    try {
      const result = await api.createScan(source, config);
      setJobId(result.job_id);
      setLogs([makeLog({ message: '扫描任务已创建，正在准备进度更新。', level: 'info', time: new Date().toISOString() })]);
      setActive(true);
    } catch (reason) {
      setError(`无法开始扫描：${getErrorMessage(reason)}`);
    } finally {
      setStarting(false);
    }
  };

  const executeStop = async () => {
    if (!jobId || stopping) return;
    setStopping(true);
    setError('');
    setNotice(null);
    try {
      await api.stopScan(jobId);
      setSource(null);
      setSourceRevision((current) => current + 1);
      setJobId(null);
      setJob(null);
      setGroups([]);
      setLogs([]);
      setSelected(new Set());
      setResultsReady(false);
      setActive(false);
      setStarting(false);
      setConnection('closed');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (reason) {
      setError(`停止扫描失败：${getErrorMessage(reason)}`);
    } finally {
      setStopping(false);
      setStopConfirmOpen(false);
    }
  };

  const retryResults = async () => {
    if (!jobId || retryingResults) return;
    setRetryingResults(true);
    setError('');
    try {
      await refreshResults(jobId);
    } catch (reason) {
      setError(`结果加载失败：${getErrorMessage(reason)}`);
    } finally {
      setRetryingResults(false);
    }
  };

  const toggleMember = (groupId: string, fileId: string) => {
    const group = groups.find((item) => item.id === groupId);
    const member = group?.members.find((item: GroupMember) => item.file_id === fileId);
    if (!group || !member || isCleanedMember(member)) return;

    const next = new Set(selected);
    if (next.has(fileId)) {
      next.delete(fileId);
    } else {
      const available = group.members.filter((item) => !isCleanedMember(item));
      const selectedAvailable = available.filter((item) => next.has(item.file_id)).length;
      if (selectedAvailable >= available.length - 1) {
        setNotice({ type: 'warning', message: '每组至少保留一个未勾选文件，无法继续勾选该成员。' });
        return;
      }
      next.add(fileId);
    }
    setNotice(null);
    setSelected(next);
  };

  const selectGroupSuggested = (group: DuplicateGroup) => {
    const keepId = getRecommendedKeepId(group);
    const next = new Set(selected);
    group.members.forEach((member) => next.delete(member.file_id));
    group.members.forEach((member) => {
      if (member.file_id !== keepId && !isCleanedMember(member)) next.add(member.file_id);
    });
    setSelected(next);
    setNotice(null);
  };

  const selectAllSuggested = () => {
    const next = new Set<string>();
    groups.forEach((group) => {
      const keepId = getRecommendedKeepId(group);
      group.members.forEach((member) => {
        if (member.file_id !== keepId && !isCleanedMember(member)) next.add(member.file_id);
      });
    });
    setSelected(next);
    setNotice(null);
  };

  const openMemberFile = async (fileId: string, action: FileOpenAction) => {
    if (!jobId) return;
    try {
      await api.openFile(jobId, fileId, action);
    } catch (reason) {
      const prefix = action === 'source' ? '访问原始文件失败' : '打开文件失败';
      setError(`${prefix}：${getErrorMessage(reason)}`);
    }
  };

  const executeCleanup = async () => {
    if (!jobId || !confirmOpen || selected.size === 0) return;
    const fileIds = Array.from(selected);
    setCleaning(true);
    setError('');
    setNotice(null);

    let results;
    try {
      const response = await api.cleanup(jobId, fileIds);
      results = response.results;
      setSelected(new Set());
      const removed = response.results
        .filter((result) => result.status === 'completed')
        .flatMap((result) => [result.name, result.source_path])
        .filter((key): key is string => Boolean(key));
      if (removed.length > 0) {
        setRemovedFiles((current) => new Set([...current, ...removed]));
      }
    } catch (reason) {
      setError(`清理失败：${getErrorMessage(reason)}`);
      setCleaning(false);
      setConfirmOpen(false);
      return;
    }

    try {
      await refreshResults(jobId);
      const failed = results.filter((result) => result.error || ['error', 'failed'].includes(result.status.toLowerCase()));
      const succeeded = results.length - failed.length;
      const failureDetail = failed.map((result) => result.error).filter(Boolean).slice(0, 2).join('；');
      setNotice({
        type: failed.length > 0 ? 'warning' : 'success',
        message: `回收站操作已完成：成功 ${succeeded} 项${failed.length > 0 ? `，失败 ${failed.length} 项` : ''}，列表已刷新。${failureDetail ? ` ${failureDetail}` : ''}`,
      });
    } catch (reason) {
      setError(`清理已执行，但结果刷新失败：${getErrorMessage(reason)}`);
    } finally {
      setCleaning(false);
      setConfirmOpen(false);
    }
  };

  const executeCacheCleanup = async () => {
    if (starting || active || stopping || cleaning || cacheCleaning) return;
    setCacheCleaning(true);
    setError('');
    setCacheNotice('');
    try {
      const result = await api.clearCaches();
      setSource(null);
      setJobId(null);
      setJob(null);
      setGroups([]);
      setLogs([]);
      setSelected(new Set());
      setActive(false);
      setResultsReady(false);
      setRetryingResults(false);
      setConnection('closed');
      setNotice(null);
      setConfirmOpen(false);
      setStopConfirmOpen(false);
      setSourceRevision((revision) => revision + 1);
      setCacheNotice(result.freed_bytes > 0
        ? `缓存已清理，释放约 ${formatSize(result.freed_bytes)}，当前批次已重置。`
        : '缓存已清理，当前批次已重置。');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (reason) {
      setError(`缓存清理失败：${getErrorMessage(reason)}`);
    } finally {
      setCacheCleaning(false);
      setCacheConfirmOpen(false);
    }
  };

  const showResults = job && isSuccessfulStatus(job.status) && !active && resultsReady;
  const canRetryResults = jobId && job && isSuccessfulStatus(job.status) && !active && !resultsReady;

  useEffect(() => {
    if (showResults) {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [showResults]);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-white/50 bg-white/60 backdrop-blur-2xl">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white shadow-sm"><ScanSearch className="h-4 w-4" /></div>
            <p className="text-[13px] font-semibold tracking-tight text-slate-900">Media Dedup Studio</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex h-8 items-center rounded-full border border-slate-200/80 bg-white/70 p-0.5">
              <button
                type="button"
                onClick={() => switchKind('video')}
                disabled={busy}
                aria-pressed={mediaKind === 'video'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${mediaKind === 'video' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <Film className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">视频</span>
              </button>
              <button
                type="button"
                onClick={() => switchKind('image')}
                disabled={busy}
                aria-pressed={mediaKind === 'image'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${mediaKind === 'image' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">图片</span>
              </button>
            </div>
            <ThemeSwitcher />
            <button
              type="button"
              disabled={busy || cleaning}
              onClick={() => setCacheConfirmOpen(true)}
              title="清理项目缓存与本机扫描数据"
              aria-label="清理缓存"
              className="flex h-8 items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/70 px-2.5 text-xs font-medium text-slate-600 transition hover:bg-white hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Eraser className="h-3.5 w-3.5 text-slate-400" />
              <span className="hidden md:inline">清理缓存</span>
            </button>
            <div className="flex h-8 items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 text-[11px] font-medium text-emerald-600">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span className="hidden sm:inline">本地处理</span>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 sm:mb-5">
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-slate-950 sm:text-[26px]">
              {mediaKind === 'image' ? '本地图片查重' : '本地视频查重'}
            </h1>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {mediaKind === 'image' ? '上传图片、比对重复画面，审核后再清理。' : '上传视频、比对重复内容，审核后再清理。'}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-5 flex items-start gap-3 rounded-2xl border border-red-100 bg-red-50/90 px-4 py-3 text-xs leading-5 text-red-700 animate-enter" role="alert">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
            {canRetryResults && (
              <button type="button" onClick={() => void retryResults()} disabled={retryingResults} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-white/70 px-2.5 py-1.5 font-medium text-red-700 hover:bg-white disabled:opacity-50">
                {retryingResults ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} 重新加载
              </button>
            )}
            <button type="button" onClick={() => setError('')} className="rounded p-0.5 text-red-400 hover:text-red-700" aria-label="关闭错误提示"><X className="h-4 w-4" /></button>
          </div>
        )}

        {cacheNotice && (
          <div className="mb-5 flex items-start gap-3 rounded-2xl border border-emerald-100 bg-emerald-50/90 px-4 py-3 text-xs leading-5 text-emerald-700 animate-enter" role="status">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{cacheNotice}</span>
            <button type="button" onClick={() => setCacheNotice('')} className="rounded p-0.5 text-emerald-400 hover:text-emerald-700" aria-label="关闭缓存清理提示"><X className="h-4 w-4" /></button>
          </div>
        )}

        <div className="grid items-stretch gap-4 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <SourcePanel key={sourceRevision} kind={mediaKind} disabled={busy} removedFiles={removedFiles} onSourceChange={setSource} />
          <ScanConfigPanel
            kind={mediaKind}
            config={config}
            sourceReady={source !== null}
            busy={busy}
            onChange={setConfig}
            onReset={() => setConfig(defaultScanConfig(mediaKind))}
            onStart={() => void startScan()}
          />
        </div>

        {(starting || active || job) && (
          <div ref={progressRef} className="mt-4 scroll-mt-20">
            <ScanProgress
              job={job}
              logs={logs}
              active={busy}
              connection={connection}
              canStop={Boolean(jobId && active)}
              stopping={stopping}
              onStop={() => setStopConfirmOpen(true)}
            />
          </div>
        )}

        {showResults && (
          <div ref={resultsRef} className="mt-6 scroll-mt-20">
            <ResultsPanel
              kind={mediaKind}
              job={job}
              groups={groups}
              selected={selected}
              cleaning={cleaning}
              notice={notice}
              onDismissNotice={() => setNotice(null)}
              onSelectSuggested={selectAllSuggested}
              onSelectGroup={selectGroupSuggested}
              onClearSelection={() => { setSelected(new Set()); setNotice(null); }}
              onToggle={toggleMember}
              onOpen={(fileId, action) => void openMemberFile(fileId, action)}
              onCleanup={() => setConfirmOpen(true)}
            />
          </div>
        )}
      </main>

      <footer className="mx-auto max-w-7xl px-4 pb-4 pt-1 text-center text-xs text-slate-400 sm:px-6 lg:px-8">
        Media Dedup Studio · 所有文件处理均在你的本地工作区完成
      </footer>

      {confirmOpen && (
        <ConfirmDialog
          mode="cleanup"
          count={selected.size}
          busy={cleaning}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void executeCleanup()}
        />
      )}
      {stopConfirmOpen && (
        <ConfirmDialog
          mode="stop"
          count={0}
          busy={stopping}
          onCancel={() => setStopConfirmOpen(false)}
          onConfirm={() => void executeStop()}
        />
      )}
      {cacheConfirmOpen && (
        <ConfirmDialog
          mode="cache"
          busy={cacheCleaning}
          onCancel={() => setCacheConfirmOpen(false)}
          onConfirm={() => void executeCacheCleanup()}
        />
      )}
    </div>
  );
}
