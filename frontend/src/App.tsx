import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Eraser, Film, Image as ImageIcon, LoaderCircle, Minimize2, RefreshCw, ScanSearch, Sparkles, Wand2, X } from 'lucide-react';
import CompressPanel from './components/CompressPanel';
import ConfirmDialog from './components/ConfirmDialog';
import ConvertPanel from './components/ConvertPanel';
import { getRecommendedKeepId, isCleanedMember } from './components/GroupCard';
import NamingPanel from './components/NamingPanel';
import ResultsPanel, { type OperationNotice } from './components/ResultsPanel';
import ScanConfigPanel from './components/ScanConfigPanel';
import ScanProgress, { type ConnectionState } from './components/ScanProgress';
import SourcePanel from './components/SourcePanel';
import ThemeSwitcher from './components/ThemeSwitcher';
import { api, getErrorMessage } from './lib/api';
import { defaultScanConfig } from './lib/config';
import { formatSize, isCancelledStatus, isFailedStatus, isSuccessfulStatus } from './lib/format';
import type {
  AppMode,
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

const APP_MODE_STORAGE_KEY = 'media-forge:app-mode';

function mediaKindStorageKey(mode: AppMode): string {
  return `media-forge:media-kind:${mode}`;
}

// 刷新后保持当前模式，避免从转换模式被重置回查重模式
function readStoredAppMode(): AppMode {
  try {
    const stored = localStorage.getItem(APP_MODE_STORAGE_KEY);
    if (stored === 'dedup' || stored === 'convert' || stored === 'compress' || stored === 'naming') return stored;
  } catch {
    // 隐私模式下存储不可用时使用默认模式
  }
  return 'dedup';
}

// 刷新后按模式分别保持「视频 / 图片」选择，互不覆盖
function readStoredMediaKind(mode: AppMode): MediaKind {
  try {
    const stored = localStorage.getItem(mediaKindStorageKey(mode));
    if (stored === 'video' || stored === 'image') return stored;
  } catch {
    // 隐私模式下存储不可用时使用默认类型
  }
  return 'video';
}

export default function App() {
  const [appMode, setAppMode] = useState<AppMode>(readStoredAppMode);
  const [kindByMode, setKindByMode] = useState<Record<AppMode, MediaKind>>(() => ({
    dedup: readStoredMediaKind('dedup'),
    convert: readStoredMediaKind('convert'),
    compress: readStoredMediaKind('compress'),
    naming: readStoredMediaKind('naming'),
  }));
  const mediaKind = kindByMode[appMode];
  const [source, setSource] = useState<ScanSource | null>(null);
  const [config, setConfig] = useState<ScanConfig>(() => defaultScanConfig(readStoredMediaKind('dedup')));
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
  const [convertRevision, setConvertRevision] = useState(0);
  const [sourceImporting, setSourceImporting] = useState(false);
  const [removedFiles, setRemovedFiles] = useState<Set<string>>(new Set());
  const progressRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const busy = starting || active || stopping || cleaning || cacheCleaning || sourceImporting;

  useEffect(() => {
    try {
      localStorage.setItem(APP_MODE_STORAGE_KEY, appMode);
    } catch {
      // 隐私模式下存储失败不影响使用
    }
  }, [appMode]);

  useEffect(() => {
    try {
      localStorage.setItem(mediaKindStorageKey('dedup'), kindByMode.dedup);
      localStorage.setItem(mediaKindStorageKey('convert'), kindByMode.convert);
      localStorage.setItem(mediaKindStorageKey('compress'), kindByMode.compress);
      localStorage.setItem(mediaKindStorageKey('naming'), kindByMode.naming);
    } catch {
      // 隐私模式下存储失败不影响使用
    }
  }, [kindByMode]);

  const resetToInitialState = () => {
    if (busy) return;
    try {
      localStorage.removeItem(APP_MODE_STORAGE_KEY);
      localStorage.removeItem(mediaKindStorageKey('dedup'));
      localStorage.removeItem(mediaKindStorageKey('convert'));
      localStorage.removeItem(mediaKindStorageKey('compress'));
      localStorage.removeItem(mediaKindStorageKey('naming'));
      localStorage.removeItem('media-forge:convert-state');
      localStorage.removeItem('media-forge:convert-state:video');
      localStorage.removeItem('media-forge:convert-state:image');
      localStorage.removeItem('media-forge:compress-state:video');
      localStorage.removeItem('media-forge:compress-state:image');
      localStorage.removeItem('media-forge:compress-state:v2:video');
      localStorage.removeItem('media-forge:compress-state:v2:image');
    } catch {
      // 隐私模式下忽略存储异常
    }
    setAppMode('dedup');
    setKindByMode({ dedup: 'video', convert: 'video', compress: 'video', naming: 'video' });
    setConfig(defaultScanConfig('video'));
    setSource(null);
    setSourceRevision((revision) => revision + 1);
    setConvertRevision((revision) => revision + 1);
    setJobId(null);
    setJob(null);
    setGroups([]);
    setLogs([]);
    setSelected(new Set());
    setRemovedFiles(new Set());
    setResultsReady(false);
    setActive(false);
    setConnection('closed');
    setError('');
    setNotice(null);
    setCacheNotice('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const switchMode = (mode: AppMode) => {
    if (mode === appMode) return;
    // 查重有活动任务时不切走，避免丢失正在进行的扫描上下文；转换任务在服务端持久化，切换不影响。
    if (busy) return;
    setAppMode(mode);
    if (mode !== 'dedup') {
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
    } else {
      setConfig(defaultScanConfig(kindByMode.dedup));
    }
    setError('');
    setNotice(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const switchKind = (kind: MediaKind) => {
    if (kind === mediaKind || busy) return;
    setKindByMode((current) => ({ ...current, [appMode]: kind }));
    if (appMode === 'dedup') {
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
    }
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
          <button
            type="button"
            onClick={resetToInitialState}
            disabled={busy}
            title="重置并恢复初始状态"
            aria-label="重置并恢复初始状态"
            className="group flex items-center gap-3 rounded-xl py-1 pr-2 text-left transition hover:opacity-85 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white shadow-sm transition group-hover:scale-[1.03]">
              <svg viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" aria-hidden="true">
                <g transform="scale(0.6)">
                  <g transform="translate(1 1)">
                    <path
                      d="M4.50 20.00 L4.62 18.63 L4.85 17.27 L5.21 15.95 L5.68 14.67 L6.26 13.45 L6.94 12.28 L7.73 11.18 L8.60 10.16 L9.56 9.22 L10.59 8.38 L11.69 7.64 L12.85 7.00 L14.06 6.46 L15.30 6.04 L16.57 5.73 L17.86 5.54 L19.16 5.46 L20.46 5.50 L21.74 5.65 L22.99 5.91 L24.22 6.29 L25.40 6.77 L26.53 7.35 L27.60 8.03 L28.60 8.79 L29.52 9.64 L30.37 10.57 L31.12 11.56 L31.78 12.61 L32.34 13.71 L32.80 14.85 L33.15 16.03 L33.40 17.22 L33.54 18.43 L33.57 19.64 L33.49 20.85 L33.31 22.04 L33.02 23.20 L32.63 24.33 L32.15 25.41 L31.57 26.44 L30.91 27.41 L30.16 28.32 L29.35 29.15 L28.46 29.90 L27.51 30.57 L26.52 31.15 L25.48 31.64 L24.40 32.03 L23.30 32.32 L22.18 32.51 L21.06 32.60 L19.93 32.58 L18.82 32.47 L17.73 32.27 L16.66 31.96 L15.63 31.57 L14.64 31.08 L13.71 30.52 L12.83 29.87"
                      stroke="currentColor"
                      strokeWidth="4.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path d="M15.6 15.6v8.8l7.6-4.4z" fill="currentColor" />
                  </g>
                </g>
              </svg>
            </div>
            <p className="text-[13px] font-semibold tracking-tight text-slate-900">media-forge-studio</p>
          </button>
          <div className="flex items-center gap-2">
            <div className="flex h-8 items-center rounded-full border border-slate-200/80 bg-white/70 p-0.5">
              <button
                type="button"
                onClick={() => switchMode('dedup')}
                disabled={busy}
                aria-pressed={appMode === 'dedup'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${appMode === 'dedup' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <ScanSearch className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">查重</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('convert')}
                disabled={busy}
                aria-pressed={appMode === 'convert'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${appMode === 'convert' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">转换</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('compress')}
                disabled={busy}
                aria-pressed={appMode === 'compress'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${appMode === 'compress' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">压缩</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('naming')}
                disabled={busy}
                aria-pressed={appMode === 'naming'}
                className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:cursor-not-allowed ${appMode === 'naming' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">命名</span>
              </button>
            </div>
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
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-slate-950 sm:text-[26px]">
              {appMode === 'naming'
                ? mediaKind === 'image' ? '图片智能命名' : '视频智能命名'
                : appMode === 'compress'
                  ? mediaKind === 'image' ? '图片体积压缩' : '视频体积压缩'
                  : appMode === 'convert'
                    ? mediaKind === 'image' ? '图片格式转换' : '视频格式转换'
                    : mediaKind === 'image' ? '图片内容查重' : '视频内容查重'}
            </h1>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {appMode === 'naming'
                ? mediaKind === 'image'
                  ? '基于本地 Ollama 视觉模型理解图片内容，审核确认后再重命名。'
                  : '基于本地 Ollama 视觉模型理解视频画面，审核确认后再重命名。'
                : appMode === 'compress'
                  ? mediaKind === 'image'
                    ? '默认视觉无损缩减图片体积，保留广色域色彩并防止体积反涨。'
                    : '默认视觉无损缩减视频体积，未变小时自动保留原始画质文件。'
                  : appMode === 'convert'
                    ? mediaKind === 'image'
                      ? '在本地批量转换图片格式与调整尺寸，全部处理不上传云端。'
                      : '在本地批量转码、无损换壳或提取音频，全部处理不上传云端。'
                    : mediaKind === 'image'
                      ? '在本地比对重复与近似图片，审核确认后安全移入回收站。'
                      : '在本地比对重复与近似视频，审核确认后安全移入回收站。'}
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

        {appMode === 'dedup' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-full border border-white/75 bg-white/65 px-3.5 py-1.5 text-[11px] leading-4 text-slate-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] backdrop-blur-md">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  L1 字节哈希 + L2 视觉指纹
                </span>
                <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
                <span className="font-medium text-emerald-700">
                  {mediaKind === 'image'
                    ? `阈值 ${Math.round(config.similarity_threshold * 100)}% · ${config.max_workers} 并发`
                    : `${config.frame_count} 帧抽样 · 阈值 ${Math.round(config.similarity_threshold * 100)}% · ${config.max_workers} 并发`}
                </span>
                <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
                <span className="text-slate-500">回收站安全清理</span>
              </div>
            </div>

        <div className="grid items-stretch gap-4 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <SourcePanel
            key={sourceRevision}
            kind={mediaKind}
            disabled={busy}
            removedFiles={removedFiles}
            onSourceChange={setSource}
            onBusyChange={setSourceImporting}
          />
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
          <div ref={progressRef} className="scroll-mt-20">
            <ScanProgress
              kind={mediaKind}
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
          <div ref={resultsRef} className="scroll-mt-20">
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
          </div>
        )}

        {appMode === 'convert' && <ConvertPanel key={`${mediaKind}-${convertRevision}`} kind={mediaKind} />}

        {appMode === 'compress' && <CompressPanel key={`${mediaKind}-${convertRevision}`} kind={mediaKind} />}

        {appMode === 'naming' && <NamingPanel key={mediaKind} kind={mediaKind} />}
      </main>

      <footer className="mx-auto max-w-7xl px-4 pb-4 pt-1 text-center text-xs text-slate-400 sm:px-6 lg:px-8">
        media-forge-studio · 所有文件处理均在你的本地工作区完成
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
