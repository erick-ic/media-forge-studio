import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  FileImage,
  FileVideo2,
  Folder,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api, getErrorMessage, namingJobEventsPath } from '../lib/api';
import { formatDuration, formatSize } from '../lib/format';
import type {
  MediaKind,
  NamingJob,
  NamingLanguage,
  NamingSettings,
  NamingStatusResponse,
  NamingStyle,
  NamingVideoCandidate,
} from '../types';

function templatePresetsFor(kind: MediaKind): Array<{ value: string; label: string; example: string }> {
  const ext = kind === 'image' ? 'jpg' : 'mp4';
  const sample = kind === 'image' ? '海边日落礁石' : '海边日落慢镜头';
  return [
    { value: '{title}', label: '仅标题', example: `${sample}.${ext}` },
    { value: '{date}_{title}', label: '日期 + 标题', example: `20261213_${sample}.${ext}` },
    { value: '{title}_{resolution}', label: '标题 + 分辨率', example: `${sample}_4K.${ext}` },
    { value: '{date}_{title}_{resolution}', label: '日期 + 标题 + 分辨率', example: `20261213_${sample}_4K.${ext}` },
  ];
}

const LANGUAGE_OPTIONS: Array<{ value: NamingLanguage; label: string }> = [
  { value: 'zh', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'auto', label: '自动判断' },
];

const STYLE_OPTIONS: Array<{ value: NamingStyle; label: string }> = [
  { value: 'detailed', label: '写实详尽（保留主体、衣着/状态、动作与场景细节）' },
  { value: 'standard', label: '标准简洁（精炼概括主题）' },
];

const ACTIVE_STATUSES = new Set(['queued', 'running']);

const DEFAULT_FORM_SETTINGS: NamingSettings = {
  ollama_base_url: 'http://127.0.0.1:11434',
  model: '',
  language: 'zh',
  style: 'detailed',
  auto_frame_count: true,
  frame_count: 6,
  max_length: 24,
  template: '{title}',
  custom_prompt: '',
  max_concurrent_video: 1,
  max_concurrent_image: 2,
  timeout_seconds: 120,
};

interface SliderControlProps {
  id: string;
  label: string;
  startLabel: string;
  endLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  recommended: number;
  format: (value: number) => string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

/** 与 ScanConfigPanel 保持完全一致的主题渐变滑块样式 */
function SliderControl({
  id,
  label,
  startLabel,
  endLabel,
  value,
  min,
  max,
  step,
  recommended,
  format,
  disabled = false,
  onChange,
}: SliderControlProps) {
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const percent = ((value - min) / (max - min)) * 100;
  const recommendedPercent = ((recommended - min) / (max - min)) * 100;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-[12px] font-medium text-slate-600">
          {label}
        </label>
        <span className="rounded-md border border-white/70 bg-white/70 px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-slate-800">
          {format(value)}
        </span>
      </div>
      <div
        className={`group relative mt-1 h-8 ${disabled ? 'opacity-50' : ''}`}
        title={`推荐值：${format(recommended)}`}
      >
        <div className="pointer-events-none absolute inset-x-0 top-[13px] h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-900/[0.08]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent-secondary/70 to-accent"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span
          className="pointer-events-none absolute top-[13px] h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-500/60"
          style={{ left: `${recommendedPercent}%` }}
        />
        <span
          className="pointer-events-none absolute top-[13px] h-[18px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-900/5 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.2)] transition-transform group-focus-within:ring-2 group-focus-within:ring-accent/25"
          style={{ left: `${percent}%` }}
        />
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => onChange(clamp(event.target.valueAsNumber))}
          className="absolute inset-x-0 top-[5px] h-4 w-full cursor-pointer appearance-none bg-transparent opacity-0 disabled:cursor-not-allowed"
        />
      </div>
      <div
        aria-hidden="true"
        className="mt-0.5 flex items-center justify-between text-[10px] font-medium tracking-wide text-slate-400"
      >
        <span>{startLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

function statusBadge(status: NamingJob['status']) {
  switch (status) {
    case 'queued':
      return { text: '排队中', cls: 'bg-slate-100 text-slate-600' };
    case 'running':
      return { text: '分析中', cls: 'bg-accent/10 text-accent-text' };
    case 'ready':
      return { text: '待确认', cls: 'bg-amber-50 text-amber-700' };
    case 'applied':
      return { text: '已重命名', cls: 'bg-emerald-50 text-emerald-700' };
    case 'undone':
      return { text: '已撤销', cls: 'bg-slate-100 text-slate-600' };
    case 'failed':
      return { text: '失败', cls: 'bg-red-50 text-red-700' };
    case 'cancelled':
      return { text: '已取消', cls: 'bg-slate-100 text-slate-500' };
    case 'interrupted':
      return { text: '已中断', cls: 'bg-amber-50 text-amber-700' };
  }
}

interface NamingPanelProps {
  kind: MediaKind;
}

export default function NamingPanel({ kind }: NamingPanelProps) {
  const isImage = kind === 'image';
  const mediaLabel = isImage ? '图片' : '视频';
  const templatePresets = useMemo(() => templatePresetsFor(kind), [kind]);

  const [statusData, setStatusData] = useState<NamingStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // 本地待分析候选列表
  const [candidates, setCandidates] = useState<NamingVideoCandidate[]>([]);
  const [picking, setPicking] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [inspectingPath, setInspectingPath] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 任务队列与编辑状态
  const [jobs, setJobs] = useState<NamingJob[]>([]);
  const [draftNames, setDraftNames] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [previewState, setPreviewState] = useState<{
    title: string;
    subtitle: string;
    images: string[];
    index: number;
  } | null>(null);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedCmd, setCopiedCmd] = useState('');

  // 设置表单草稿
  const [formSettings, setFormSettings] = useState<NamingSettings>(() => ({
    ...DEFAULT_FORM_SETTINGS,
  }));

  const streamsRef = useRef<Map<string, EventSource>>(new Map());

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const data = await api.getNamingStatus();
      setStatusData(data);
      setFormSettings(data.settings);
    } catch (reason) {
      setError(`读取 Ollama 环境状态失败：${getErrorMessage(reason)}`);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      const data = await api.getNamingJobs(kind);
      setJobs(data.jobs);
    } catch (reason) {
      setError(`读取命名任务列表失败：${getErrorMessage(reason)}`);
    }
  }, [kind]);

  useEffect(() => {
    void refreshStatus();
    void refreshJobs();
    return () => {
      streamsRef.current.forEach((es) => es.close());
      streamsRef.current.clear();
    };
  }, [refreshStatus, refreshJobs]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  // 预览弹窗键盘快捷键：Esc 关闭，左右键切换关键帧
  useEffect(() => {
    if (!previewState) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPreviewState(null);
      } else if (event.key === 'ArrowLeft' && previewState.images.length > 1) {
        setPreviewState((prev) =>
          prev
            ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length }
            : null,
        );
      } else if (event.key === 'ArrowRight' && previewState.images.length > 1) {
        setPreviewState((prev) =>
          prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewState]);

  // 自动订阅所有排队中 / 分析中的任务 SSE
  useEffect(() => {
    const activeIds = new Set(
      jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).map((job) => job.id),
    );
    streamsRef.current.forEach((es, id) => {
      if (!activeIds.has(id)) {
        es.close();
        streamsRef.current.delete(id);
      }
    });
    activeIds.forEach((id) => {
      if (streamsRef.current.has(id)) return;
      const es = new EventSource(namingJobEventsPath(id));
      es.addEventListener('job', (event) => {
        try {
          const updated = JSON.parse((event as MessageEvent).data) as NamingJob;
          setJobs((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
          if (!ACTIVE_STATUSES.has(updated.status)) {
            es.close();
            streamsRef.current.delete(id);
            if (updated.status === 'ready') {
              setSelectedIds((prev) => new Set(prev).add(updated.id));
            }
          }
        } catch {
          // 忽略格式异常事件
        }
      });
      es.onerror = () => {
        es.close();
        streamsRef.current.delete(id);
      };
      streamsRef.current.set(id, es);
    });
  }, [jobs]);

  const availableModels = useMemo(() => {
    if (!statusData?.ollama.reachable) return [];
    const vision = statusData.ollama.vision_models;
    const others = statusData.ollama.models.filter((m) => !m.is_vision);
    return [...vision, ...others];
  }, [statusData]);

  const effectiveModel = useMemo(() => {
    if (formSettings.model) return formSettings.model;
    const firstVision = statusData?.ollama.vision_models[0]?.name;
    if (firstVision) return firstVision;
    return statusData?.ollama.models[0]?.name ?? '';
  }, [formSettings.model, statusData]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => ACTIVE_STATUSES.has(job.status)),
    [jobs],
  );

  const runningJobs = useMemo(
    () => activeJobs.filter((job) => job.status === 'running'),
    [activeJobs],
  );

  const runningJob = runningJobs[0] ?? null;

  useEffect(() => {
    if (activeJobs.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeJobs.length]);

  const readyJobs = useMemo(
    () => jobs.filter((job) => job.status === 'ready' || job.status === 'undone'),
    [jobs],
  );

  const appliedJobs = useMemo(
    () => jobs.filter((job) => job.status === 'applied'),
    [jobs],
  );

  const selectedReadyIds = useMemo(
    () => readyJobs.filter((job) => selectedIds.has(job.id)).map((job) => job.id),
    [readyJobs, selectedIds],
  );

  const isDefaultSettings = useMemo(
    () =>
      formSettings.ollama_base_url === DEFAULT_FORM_SETTINGS.ollama_base_url &&
      formSettings.model === DEFAULT_FORM_SETTINGS.model &&
      formSettings.language === DEFAULT_FORM_SETTINGS.language &&
      formSettings.style === DEFAULT_FORM_SETTINGS.style &&
      formSettings.auto_frame_count === DEFAULT_FORM_SETTINGS.auto_frame_count &&
      formSettings.frame_count === DEFAULT_FORM_SETTINGS.frame_count &&
      formSettings.max_length === DEFAULT_FORM_SETTINGS.max_length &&
      formSettings.template === DEFAULT_FORM_SETTINGS.template &&
      formSettings.custom_prompt === DEFAULT_FORM_SETTINGS.custom_prompt &&
      formSettings.max_concurrent_video === DEFAULT_FORM_SETTINGS.max_concurrent_video &&
      formSettings.max_concurrent_image === DEFAULT_FORM_SETTINGS.max_concurrent_image,
    [formSettings],
  );

  const handleResetSettings = async () => {
    setSavingSettings(true);
    setError('');
    try {
      const next = await api.updateNamingSettings({ ...DEFAULT_FORM_SETTINGS });
      setFormSettings(next);
      setNotice('已恢复默认命名配置。');
      await refreshStatus();
    } catch (reason) {
      setError(`重置配置失败：${getErrorMessage(reason)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveSettings = async (patch?: Partial<NamingSettings>) => {
    setSavingSettings(true);
    setError('');
    try {
      const next = await api.updateNamingSettings(patch ?? formSettings);
      setFormSettings(next);
      setNotice('智能命名配置已保存。');
      await refreshStatus();
    } catch (reason) {
      setError(`保存配置失败：${getErrorMessage(reason)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const mergeCandidates = (incoming: NamingVideoCandidate[]) => {
    setCandidates((prev) => {
      const existing = new Set(prev.map((item) => item.path));
      const added = incoming.filter((item) => !existing.has(item.path));
      return [...prev, ...added];
    });
  };

  const handlePickVideos = async () => {
    setPicking(true);
    setError('');
    try {
      const result = await api.pickLocalMediaForNaming(kind);
      if (!result.cancelled && result.files.length > 0) {
        mergeCandidates(result.files);
      } else if (!result.cancelled && result.files.length === 0) {
        setError(`所选路径中未找到支持的${mediaLabel}文件。`);
      }
    } catch (reason) {
      setError(`选择本地${mediaLabel}失败：${getErrorMessage(reason)}`);
    } finally {
      setPicking(false);
    }
  };

  const handleInspectManualPath = async () => {
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    setInspectingPath(true);
    setError('');
    try {
      const result = await api.inspectLocalMediaForNaming([trimmed], kind);
      mergeCandidates(result.files);
      setManualPath('');
    } catch (reason) {
      setError(`解析路径失败：${getErrorMessage(reason)}`);
    } finally {
      setInspectingPath(false);
    }
  };

  const handleStartAnalysis = async () => {
    if (candidates.length === 0) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      await api.updateNamingSettings(formSettings);
      const result = await api.createNamingJobs({
        paths: candidates.map((c) => c.path),
        kind,
        model: effectiveModel || undefined,
        language: formSettings.language,
        style: formSettings.style,
        auto_frame_count: formSettings.auto_frame_count,
        frame_count: formSettings.frame_count,
        max_length: formSettings.max_length,
        template: formSettings.template,
        custom_prompt: formSettings.custom_prompt,
      });
      setJobs((prev) => [...result.jobs, ...prev]);
      setCandidates([]);
      setNotice(`已加入 ${result.jobs.length} 个${mediaLabel}到智能分析队列。`);
    } catch (reason) {
      setError(`启动分析失败：${getErrorMessage(reason)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleApply = async (jobIds: string[]) => {
    if (jobIds.length === 0) return;
    setApplying(true);
    setError('');
    setNotice('');
    try {
      const overrides: Record<string, string> = {};
      jobIds.forEach((id) => {
        if (draftNames[id] !== undefined) {
          overrides[id] = draftNames[id];
        }
      });
      const response = await api.applyNamingRenames(jobIds, overrides);
      const updatedMap = new Map<string, NamingJob>();
      let appliedCount = 0;
      const errors: string[] = [];
      response.results.forEach((res) => {
        if (res.job) updatedMap.set(res.job.id, res.job);
        if (res.status === 'applied') appliedCount += 1;
        else if (res.error) errors.push(res.error);
      });
      setJobs((prev) => prev.map((item) => updatedMap.get(item.id) ?? item));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        jobIds.forEach((id) => next.delete(id));
        return next;
      });
      if (appliedCount > 0) {
        setNotice(`已完成 ${appliedCount} 个${mediaLabel}的重命名，可随时点击「撤销」恢复原名。`);
      }
      if (errors.length > 0) {
        setError(`部分重命名未成功：${errors.slice(0, 3).join('；')}`);
      }
    } catch (reason) {
      setError(`执行重命名失败：${getErrorMessage(reason)}`);
    } finally {
      setApplying(false);
    }
  };

  const handleUndo = async (jobIds: string[]) => {
    if (jobIds.length === 0) return;
    setUndoing(true);
    setError('');
    setNotice('');
    try {
      const response = await api.undoNamingRenames(jobIds);
      const updatedMap = new Map<string, NamingJob>();
      let undoneCount = 0;
      const errors: string[] = [];
      response.results.forEach((res) => {
        if (res.job) updatedMap.set(res.job.id, res.job);
        if (res.status === 'undone') undoneCount += 1;
        else if (res.error) errors.push(res.error);
      });
      setJobs((prev) => prev.map((item) => updatedMap.get(item.id) ?? item));
      if (undoneCount > 0) {
        setNotice(`已撤销 ${undoneCount} 个${mediaLabel}的重命名，恢复为原文件名。`);
      }
      if (errors.length > 0) {
        setError(`部分撤销失败：${errors.slice(0, 3).join('；')}`);
      }
    } catch (reason) {
      setError(`撤销失败：${getErrorMessage(reason)}`);
    } finally {
      setUndoing(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setStoppingIds((prev) => new Set(prev).add(jobId));
    try {
      const res = await api.cancelNamingJob(jobId);
      setJobs((prev) => prev.map((item) => (item.id === jobId ? res.job : item)));
    } catch (reason) {
      setError(`停止任务失败：${getErrorMessage(reason)}`);
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
  };

  const handleStopAll = async () => {
    if (activeJobs.length === 0) return;
    setStoppingAll(true);
    setError('');
    try {
      const res = await api.stopAllNamingJobs(kind);
      setJobs(res.jobs);
      if (res.stopped_count > 0) {
        setNotice(`已停止 ${res.stopped_count} 个分析中的任务。`);
      }
    } catch (reason) {
      setError(`停止分析失败：${getErrorMessage(reason)}`);
    } finally {
      setStoppingAll(false);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    try {
      const res = await api.retryNamingJob(jobId);
      setJobs((prev) => prev.map((item) => (item.id === jobId ? res.job : item)));
    } catch (reason) {
      setError(`重试失败：${getErrorMessage(reason)}`);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await api.deleteNamingJob(jobId);
      setJobs((prev) => prev.filter((item) => item.id !== jobId));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    } catch (reason) {
      setError(`移除记录失败：${getErrorMessage(reason)}`);
    }
  };

  const handleClearFinished = async () => {
    try {
      const res = await api.clearFinishedNamingJobs(kind);
      await refreshJobs();
      setSelectedIds(new Set());
      if (res.deleted_count > 0) {
        setNotice(`已清理 ${res.deleted_count} 条历史记录（不影响磁盘文件）。`);
      }
    } catch (reason) {
      setError(`清理记录失败：${getErrorMessage(reason)}`);
    }
  };

  const handleReveal = async (jobId: string) => {
    try {
      await api.revealNamingFile(jobId);
    } catch (reason) {
      setError(`无法在 Finder 中定位：${getErrorMessage(reason)}`);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      window.setTimeout(() => setCopiedCmd(''), 2000);
    } catch {
      // 忽略剪贴板权限错误
    }
  };

  const ollamaOnline = Boolean(statusData?.ollama.reachable);
  const hasModels = availableModels.length > 0;

  return (
    <div className="space-y-4">
      {/* 顶部统一磨砂玻璃环境状态条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-full border border-white/75 bg-white/65 px-3.5 py-1.5 text-[11px] leading-4 text-slate-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] backdrop-blur-md">
          <span
            className={`inline-flex items-center gap-1.5 font-medium ${
              ollamaOnline
                ? hasModels
                  ? 'text-emerald-700'
                  : 'text-amber-700'
                : 'text-red-600'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                ollamaOnline ? (hasModels ? 'bg-emerald-500' : 'bg-amber-500') : 'bg-red-500'
              }`}
            />
            {loadingStatus
              ? '正在探测 Ollama…'
              : ollamaOnline
                ? hasModels
                  ? `Ollama 就绪（${statusData?.ollama.vision_models.length ?? 0} 视觉模型）`
                  : 'Ollama 未安装模型'
                : 'Ollama 未连接'}
          </span>
          {effectiveModel && (
            <>
              <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
              <span className="font-medium text-slate-700">{effectiveModel}</span>
            </>
          )}
          <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
          <span className="text-slate-500">
            {isImage
              ? `整图理解 · ${formSettings.max_concurrent_image} 并发`
              : `${
                  formSettings.auto_frame_count
                    ? '按时长自动抽帧'
                    : `固定 ${formSettings.frame_count} 帧`
                } · ${formSettings.max_concurrent_video} 并发`}{' '}
            · {formSettings.style === 'standard' ? '标准简洁' : '写实详尽'} ·{' '}
            {LANGUAGE_OPTIONS.find((l) => l.value === formSettings.language)?.label} ·{' '}
            {templatePresets.find((t) => t.value === formSettings.template)?.label ?? '自定义模板'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refreshStatus()}
            disabled={loadingStatus}
            className="panel-action"
          >
            <RefreshCw className={loadingStatus ? 'animate-spin' : ''} />
            重新探测
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen((open) => !open)}
            className="panel-action"
          >
            <SlidersHorizontal />
            模型与命名设置
            <ChevronDown className={`transition ${settingsOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {/* 提示消息（与 App / ConvertPanel 样式一致） */}
      {(error || notice) && (
        <div className="space-y-2">
          {error && (
            <div
              className="flex items-start gap-2 rounded-2xl border border-red-100 bg-red-50/90 px-4 py-3 text-xs leading-5 text-red-700 animate-enter"
              role="alert"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                className="rounded p-0.5 text-red-400 hover:text-red-700"
                aria-label="关闭错误提示"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {notice && (
            <div
              className="flex items-start gap-2 rounded-2xl border border-emerald-100 bg-emerald-50/90 px-4 py-3 text-xs leading-5 text-emerald-700 animate-enter"
              role="status"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{notice}</span>
              <button
                type="button"
                onClick={() => setNotice('')}
                className="rounded p-0.5 text-emerald-400 hover:text-emerald-700"
                aria-label="关闭提示"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* 未连接或未安装视觉模型时的引导卡片 */}
      {!loadingStatus && (!ollamaOnline || (statusData?.ollama.vision_models.length ?? 0) === 0) && (
        <section className="panel border-amber-200/70 bg-amber-50/60 p-4 text-xs text-amber-900 animate-enter">
          <p className="font-medium">
            {!ollamaOnline
              ? '未检测到本地 Ollama 服务，请先启动 Ollama（桌面端或在终端运行 ollama serve）。'
              : '尚未检测到本地视觉模型，建议在终端拉取以下任一多模态模型后点击「重新探测」：'}
          </p>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
            {(statusData?.ollama.recommended_models ?? []).map((rec) => (
              <div
                key={rec.name}
                className="flex flex-col justify-between gap-1.5 rounded-xl border border-white/70 bg-white/75 p-2.5"
              >
                <div className="text-[11px] leading-4 text-slate-700">{rec.label}</div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100">
                  <span className="truncate">{rec.command}</span>
                  <button
                    type="button"
                    onClick={() => void copyCommand(rec.command)}
                    className="shrink-0 text-slate-300 hover:text-white"
                    title="复制命令"
                  >
                    {copiedCmd === rec.command ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 折叠设置面板（使用项目统一 .panel / .select-field / SliderControl / .primary-button） */}
      {settingsOpen && (
        <section className="panel p-4 sm:p-5 animate-enter">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="panel-icon">
                <SlidersHorizontal />
              </div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900">模型与命名设置</h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleResetSettings()}
                disabled={savingSettings || isDefaultSettings}
                className="panel-action"
              >
                <RotateCcw />
                重置
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="panel-action"
              >
                收起
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {/* 第一组：命名规则（3 个等高下拉框，满行对齐） */}
            <div className="grid gap-3.5 sm:grid-cols-3">
              <div>
                <label htmlFor="naming-language" className="field-label">
                  命名语言
                </label>
                <select
                  id="naming-language"
                  value={formSettings.language}
                  onChange={(e) =>
                    setFormSettings((prev) => ({
                      ...prev,
                      language: e.target.value as NamingLanguage,
                    }))
                  }
                  className="select-field h-9"
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="naming-style" className="field-label">
                  命名风格
                </label>
                <select
                  id="naming-style"
                  value={formSettings.style}
                  onChange={(e) =>
                    setFormSettings((prev) => ({ ...prev, style: e.target.value as NamingStyle }))
                  }
                  className="select-field h-9"
                >
                  {STYLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="naming-template" className="field-label">
                  命名模板
                </label>
                <select
                  id="naming-template"
                  value={formSettings.template}
                  onChange={(e) => setFormSettings((prev) => ({ ...prev, template: e.target.value }))}
                  className="select-field h-9"
                >
                  {templatePresets.map((tpl) => (
                    <option key={tpl.value} value={tpl.value}>
                      {tpl.label}（{tpl.example}）
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 第二组：采样与性能参数（滑块同类并排，视频 3 列 / 图片 2 列，均满行无空列） */}
            <div
              className={`grid gap-4 ${
                isImage ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
              }`}
            >
              {!isImage && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-slate-600">抽帧策略</span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600">
                      <input
                        type="checkbox"
                        checked={formSettings.auto_frame_count}
                        onChange={(e) =>
                          setFormSettings((prev) => ({
                            ...prev,
                            auto_frame_count: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 rounded border-slate-300"
                      />
                      按时长自动
                    </label>
                  </div>
                  {formSettings.auto_frame_count ? (
                    <div className="rounded-xl border border-white/70 bg-white/50 px-3 py-2 text-[11px] leading-5 text-slate-500">
                      ≤15秒→4帧 · ≤1分→6帧 · ≤3分→8帧 · ≤10分→12帧 · &gt;10分→16帧
                    </div>
                  ) : (
                    <SliderControl
                      id="naming-frame-count"
                      label="关键帧抽帧数"
                      startLabel="更快"
                      endLabel="更细致"
                      value={formSettings.frame_count}
                      min={3}
                      max={16}
                      step={1}
                      recommended={6}
                      format={(v) => `${v} 帧`}
                      onChange={(v) =>
                        setFormSettings((prev) => ({ ...prev, frame_count: Math.round(v) }))
                      }
                    />
                  )}
                </div>
              )}

              <SliderControl
                id="naming-max-length"
                label="标题最大字数"
                startLabel="简短"
                endLabel="详细"
                value={formSettings.max_length}
                min={12}
                max={60}
                step={2}
                recommended={24}
                format={(v) => `${v} 字`}
                onChange={(v) =>
                  setFormSettings((prev) => ({ ...prev, max_length: Math.round(v) }))
                }
              />

              {isImage ? (
                <SliderControl
                  id="naming-concurrent-image"
                  label="图片并行分析数"
                  startLabel="省内存"
                  endLabel="更快"
                  value={formSettings.max_concurrent_image}
                  min={1}
                  max={4}
                  step={1}
                  recommended={2}
                  format={(v) => `${v} 并发`}
                  onChange={(v) =>
                    setFormSettings((prev) => ({ ...prev, max_concurrent_image: Math.round(v) }))
                  }
                />
              ) : (
                <SliderControl
                  id="naming-concurrent-video"
                  label="视频并行分析数"
                  startLabel="稳健"
                  endLabel="双并发"
                  value={formSettings.max_concurrent_video}
                  min={1}
                  max={2}
                  step={1}
                  recommended={1}
                  format={(v) => `${v} 并发`}
                  onChange={(v) =>
                    setFormSettings((prev) => ({ ...prev, max_concurrent_video: Math.round(v) }))
                  }
                />
              )}
            </div>

            {/* 第三组：模型与服务连接（2 列等高对齐） */}
            <div className="grid gap-3.5 sm:grid-cols-2">
              <div>
                <label htmlFor="naming-model" className="field-label">
                  视觉模型（Ollama）
                </label>
                {availableModels.length > 0 ? (
                  <select
                    id="naming-model"
                    value={formSettings.model}
                    onChange={(e) => setFormSettings((prev) => ({ ...prev, model: e.target.value }))}
                    className="select-field h-9"
                  >
                    <option value="">自动选择首个视觉模型</option>
                    {availableModels.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}
                        {m.is_vision ? '（视觉）' : ''}
                        {m.parameter_size ? ` · ${m.parameter_size}` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="naming-model"
                    type="text"
                    value={formSettings.model}
                    onChange={(e) => setFormSettings((prev) => ({ ...prev, model: e.target.value }))}
                    placeholder="例如 qwen2.5vl:7b"
                    className="text-input h-9 text-xs"
                  />
                )}
              </div>

              <div>
                <label htmlFor="naming-ollama-url" className="field-label">
                  Ollama 服务地址
                </label>
                <input
                  id="naming-ollama-url"
                  type="text"
                  value={formSettings.ollama_base_url}
                  onChange={(e) =>
                    setFormSettings((prev) => ({ ...prev, ollama_base_url: e.target.value }))
                  }
                  className="text-input h-9 text-xs"
                />
              </div>
            </div>

            {/* 第四组：自定义命名要求（通栏） */}
            <div>
              <label htmlFor="naming-custom-prompt" className="field-label">
                自定义命名要求（可选，最多 500 字）
              </label>
              <textarea
                id="naming-custom-prompt"
                rows={2}
                maxLength={500}
                value={formSettings.custom_prompt}
                onChange={(e) =>
                  setFormSettings((prev) => ({ ...prev, custom_prompt: e.target.value }))
                }
                placeholder="例如：客观直白描述主体、场景与特征；或指定风格前缀、分类维度等（留空则使用默认规则）"
                className="w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-white focus:border-accent focus:ring-4 focus:ring-accent/10"
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => void handleSaveSettings()}
              disabled={savingSettings}
              className="primary-button h-9 rounded-lg px-4 text-xs"
            >
              {savingSettings && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              保存设置
            </button>
          </div>
        </section>
      )}

      {/* 步骤 01：选择本地媒体（简洁紧凑布局） */}
      <section className="panel flex flex-col p-4 sm:p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="panel-icon">
              <UploadCloud />
            </div>
            <div>
              <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 01</div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900">
                导入本地{mediaLabel}
              </h2>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setManualOpen((open) => !open)}
              className="panel-action"
            >
              {manualOpen ? '收起路径输入' : '粘贴路径'}
            </button>
            {candidates.length > 0 && (
              <button
                type="button"
                onClick={() => setCandidates([])}
                className="panel-action hover:text-red-600"
              >
                清空
              </button>
            )}
          </div>
        </div>

        {/* 按需展开的手动路径输入 */}
        {manualOpen && (
          <div className="mb-3.5 flex gap-2 animate-enter">
            <input
              type="text"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleInspectManualPath();
              }}
              placeholder={
                isImage
                  ? '输入本地图片文件或文件夹路径，例如 ~/Downloads/photos'
                  : '输入本地视频文件或文件夹路径，例如 ~/Downloads/clips'
              }
              className="text-input h-9 flex-1 text-xs"
            />
            <button
              type="button"
              onClick={() => void handleInspectManualPath()}
              disabled={inspectingPath || !manualPath.trim()}
              className="secondary-button h-9 px-3.5 text-xs"
            >
              {inspectingPath && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              添加
            </button>
          </div>
        )}

        {candidates.length > 0 ? (
          <div className="space-y-3">
            <ul className="scrollbar-subtle max-h-[220px] space-y-1.5 overflow-y-auto pr-0.5">
              {candidates.map((file) => (
                <li
                  key={file.path}
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/70 bg-white/60 px-3 py-2.5 transition hover:bg-white/85"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900/[0.04] text-slate-500">
                      {isImage ? (
                        <FileImage className="h-4 w-4" />
                      ) : (
                        <FileVideo2 className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-slate-800" title={file.path}>
                        {file.name}
                      </p>
                      <p className="truncate text-[11px] text-slate-400" title={file.path}>
                        {file.path}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <div className="hidden items-center gap-1.5 text-[11px] text-slate-500 sm:flex">
                      {!isImage && file.duration != null && (
                        <span className="rounded-md bg-slate-900/[0.04] px-1.5 py-0.5 font-mono tabular-nums">
                          {formatDuration(file.duration)}
                        </span>
                      )}
                      {file.width && file.height && (
                        <span className="rounded-md bg-slate-900/[0.04] px-1.5 py-0.5 font-mono tabular-nums">
                          {file.width}×{file.height}
                        </span>
                      )}
                      {file.size != null && (
                        <span className="rounded-md bg-slate-900/[0.04] px-1.5 py-0.5 font-mono tabular-nums">
                          {formatSize(file.size)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setCandidates((prev) => prev.filter((item) => item.path !== file.path))
                      }
                      className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                      aria-label={`移除 ${file.name}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                <span>
                  已选 <strong className="font-semibold text-slate-800">{candidates.length}</strong> 个{mediaLabel}
                  {' · '}
                  {formatSize(candidates.reduce((sum, item) => sum + (item.size ?? 0), 0))}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePickVideos()}
                  disabled={picking}
                  className="secondary-button h-9 rounded-lg px-3.5 text-xs"
                >
                  {picking ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
                  继续添加
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartAnalysis()}
                  disabled={submitting || !ollamaOnline || !effectiveModel}
                  className="primary-button h-9 rounded-lg px-5 text-xs"
                >
                  {submitting ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  开始智能分析（{candidates.length}）
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={picking}
            onClick={() => void handlePickVideos()}
            className="flex min-h-[128px] w-full cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-300/70 bg-white/35 px-4 py-6 text-center transition hover:border-accent/40 hover:bg-accent/5 disabled:cursor-not-allowed"
          >
            {picking ? (
              <LoaderCircle className="mb-1.5 h-5 w-5 animate-spin text-accent-text" />
            ) : (
              <UploadCloud className="mb-1.5 h-5 w-5 text-slate-400" />
            )}
            <p className="text-[13px] font-medium text-slate-700">
              {picking ? `正在打开${mediaLabel}选择器…` : `点击选择本地${mediaLabel}或文件夹`}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              直接读取原路径（零拷贝），分析后先预览再确认重命名，支持一键撤销
            </p>
          </button>
        )}
      </section>

      {/* 步骤 02：审核建议名并应用 */}
      <section className="panel flex flex-col p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="panel-icon">
              <Sparkles />
            </div>
            <div>
              <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 02</div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900">
                审核建议名并应用（{jobs.length}）
              </h2>
            </div>
          </div>

          {jobs.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {activeJobs.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleStopAll()}
                  disabled={stoppingAll}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-200/80 bg-red-50/90 px-3 text-xs font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                >
                  {stoppingAll ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Square className="h-3 w-3 fill-current" />
                  )}
                  全部停止（{activeJobs.length}）
                </button>
              )}
              {readyJobs.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedIds(
                        selectedReadyIds.length === readyJobs.length
                          ? new Set()
                          : new Set(readyJobs.map((j) => j.id)),
                      )
                    }
                    className="secondary-button h-8 rounded-lg px-3 text-xs"
                  >
                    {selectedReadyIds.length === readyJobs.length
                      ? '取消全选'
                      : `全选待确认（${readyJobs.length}）`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApply(selectedReadyIds)}
                    disabled={applying || selectedReadyIds.length === 0}
                    className="primary-button h-8 rounded-lg px-3.5 text-xs"
                  >
                    {applying ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    {selectedReadyIds.length > 0 && selectedReadyIds.length === readyJobs.length
                      ? `全部重命名（${selectedReadyIds.length}）`
                      : `批量重命名（${selectedReadyIds.length}）`}
                  </button>
                </>
              )}

              {appliedJobs.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleUndo(appliedJobs.map((j) => j.id))}
                  disabled={undoing}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/90 px-3 text-xs font-medium text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
                >
                  {undoing ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Undo2 className="h-3.5 w-3.5" />
                  )}
                  全部撤销（{appliedJobs.length}）
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleClearFinished()}
                className="panel-action h-8 px-2.5"
              >
                <Trash2 />
                清理已完成记录
              </button>
            </div>
          )}
        </div>

        {/* 进行中的整体分析进度条 */}
        {activeJobs.length > 0 && (() => {
          const avgPct =
            runningJobs.length > 0
              ? Math.round(
                  runningJobs.reduce((sum, item) => sum + Math.max(0, Math.min(100, item.progress ?? 0)), 0)
                    / runningJobs.length,
                )
              : 0;
          const earliestStart = runningJobs
            .map((j) => (j.started_at ? new Date(j.started_at).getTime() : Infinity))
            .reduce((a, b) => Math.min(a, b), Infinity);
          const elapsedSec =
            Number.isFinite(earliestStart)
              ? Math.max(0, Math.floor((nowMs - earliestStart) / 1000))
              : 0;
          const queuedCount = activeJobs.filter((j) => j.status === 'queued').length;
          return (
            <div className="mb-3.5 rounded-xl border border-accent/20 bg-accent/[0.05] p-3.5 animate-enter">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-accent-text" />
                  <span className="truncate font-medium text-slate-800">
                    {runningJobs.length > 1
                      ? `正在并行分析 ${runningJobs.length} 个${mediaLabel}`
                      : runningJob
                        ? `正在分析：${runningJob.original_name}`
                        : `等待开始（${activeJobs.length} 个任务排队中）`}
                  </span>
                  {queuedCount > 0 && runningJobs.length > 0 && (
                    <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[11px] text-slate-500">
                      另有 {queuedCount} 个排队
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2.5 text-[11px] font-mono tabular-nums text-slate-600">
                  {runningJobs.length > 0 && <span>已用 {elapsedSec}s</span>}
                  <span className="font-semibold text-accent-text">{avgPct}%</span>
                </div>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.08]">
                <div
                  className="accent-progress-fill h-full rounded-full transition-[width] duration-300"
                  style={{ width: `${Math.max(4, avgPct)}%` }}
                />
              </div>
              {runningJobs.length === 1 && runningJob && (
                <p className="mt-1.5 text-[11px] text-slate-500">{runningJob.stage}…</p>
              )}
            </div>
          );
        })()}

        {jobs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300/70 bg-white/35 py-10 text-center text-xs text-slate-400">
            暂无命名任务。请先在上方导入本地{mediaLabel}并点击「开始智能分析」。
          </div>
        ) : (
          <div className="space-y-2.5">
            {jobs.map((job) => {
              const badge = statusBadge(job.status);
              const isEditable = job.status === 'ready' || job.status === 'undone';
              const isActive = ACTIVE_STATUSES.has(job.status);
              const draftValue = draftNames[job.id] ?? job.suggested_filename ?? '';

              return (
                <div
                  key={job.id}
                  className="rounded-xl border border-white/70 bg-white/60 p-3.5 transition hover:bg-white/80"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-2.5">
                      {isEditable && (
                        <input
                          type="checkbox"
                          checked={selectedIds.has(job.id)}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(job.id);
                              else next.delete(job.id);
                              return next;
                            });
                          }}
                          className="mt-1 h-4 w-4 rounded border-slate-300"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                          >
                            {isActive && <LoaderCircle className="h-3 w-3 animate-spin" />}
                            {badge.text}
                          </span>
                          <span className="truncate text-xs font-medium text-slate-800">
                            {job.original_name}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {job.duration_sec ? formatDuration(job.duration_sec) : ''}
                            {job.width && job.height
                              ? `${job.duration_sec ? ' · ' : ''}${job.width}×${job.height}`
                              : ''}
                            {job.model ? ` · ${job.model}` : ''}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-400" title={job.source_path}>
                          {job.status === 'applied' && job.applied_path ? job.applied_path : job.source_path}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isActive && (
                        <button
                          type="button"
                          onClick={() => void handleCancelJob(job.id)}
                          disabled={stoppingIds.has(job.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-red-200/80 bg-red-50/85 px-2.5 text-[11px] font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                        >
                          {stoppingIds.has(job.id) ? (
                            <LoaderCircle className="h-3 w-3 animate-spin" />
                          ) : (
                            <Square className="h-2.5 w-2.5 fill-current" />
                          )}
                          停止
                        </button>
                      )}
                      {(job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted') && (
                        <button
                          type="button"
                          onClick={() => void handleRetryJob(job.id)}
                          className="panel-action"
                        >
                          <RotateCcw />
                          重试
                        </button>
                      )}
                      {isEditable && (
                        <button
                          type="button"
                          onClick={() => void handleApply([job.id])}
                          disabled={applying || !draftValue.trim()}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-accent/25 bg-accent/10 px-2.5 text-[11px] font-medium text-accent-text transition hover:bg-accent/15 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Check className="h-3 w-3" />
                          重命名
                        </button>
                      )}
                      {job.status === 'applied' && (
                        <button
                          type="button"
                          onClick={() => void handleUndo([job.id])}
                          disabled={undoing}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-200/80 bg-amber-50/90 px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                        >
                          <Undo2 className="h-3 w-3" />
                          撤销
                        </button>
                      )}
                      {job.file_exists && (
                        <button
                          type="button"
                          onClick={() => void handleReveal(job.id)}
                          title="在 Finder 中显示"
                          aria-label="在 Finder 中显示"
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                        >
                          <Folder className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!isActive && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteJob(job.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                          title="移除记录"
                          aria-label="移除记录"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 预览图（支持点击放大预览高清原图 / 视频关键帧） */}
                  {job.thumbnail_urls.length > 0 && (
                    <div className="scrollbar-subtle mt-3 flex gap-1.5 overflow-x-auto pb-1">
                      {job.thumbnail_urls.map((url, idx) => {
                        const previewImages = isImage
                          ? [job.preview_url || url]
                          : job.thumbnail_urls;
                        const subtitle = [
                          job.width && job.height ? `${job.width}×${job.height}` : '',
                          job.suggested_filename ? `建议名：${job.suggested_filename}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <button
                            key={url}
                            type="button"
                            onClick={() =>
                              setPreviewState({
                                title: job.original_name,
                                subtitle,
                                images: previewImages,
                                index: isImage ? 0 : idx,
                              })
                            }
                            title={isImage ? '点击预览高清原图' : `点击放大查看第 ${idx + 1} 帧`}
                            className="group relative shrink-0 overflow-hidden rounded-lg border border-white/70 bg-slate-100 focus:outline-none focus:ring-2 focus:ring-accent/40"
                          >
                            <img
                              src={url}
                              alt={isImage ? job.original_name : `关键帧 ${idx + 1}`}
                              loading="lazy"
                              className={
                                isImage
                                  ? 'h-24 w-auto max-w-[180px] object-contain transition duration-200 group-hover:scale-[1.03]'
                                  : 'h-16 w-28 object-cover transition duration-200 group-hover:scale-[1.03]'
                              }
                            />
                            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/0 text-white opacity-0 transition group-hover:bg-slate-950/30 group-hover:opacity-100">
                              <Eye className="h-4 w-4 drop-shadow" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* 分析阶段进度条 / 错误提示 */}
                  {isActive && (() => {
                    const pct = Math.max(0, Math.min(100, Math.round(job.progress ?? 0)));
                    const elapsed = job.started_at
                      ? Math.max(0, Math.floor((nowMs - new Date(job.started_at).getTime()) / 1000))
                      : null;
                    return (
                      <div className="mt-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-medium text-accent-text">{job.stage}…</span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {elapsed !== null ? `已用 ${elapsed}s · ` : ''}
                            {pct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.08]">
                          <div
                            className="accent-progress-fill h-full rounded-full transition-[width] duration-300"
                            style={{ width: `${job.status === 'running' ? Math.max(5, pct) : 0}%` }}
                          />
                        </div>
                      </div>
                    );
                  })()}
                  {job.error && (
                    <p className="mt-2 rounded-lg bg-red-50/90 px-2.5 py-1.5 text-xs text-red-700">
                      {job.error}
                    </p>
                  )}

                  {/* 建议文件名编辑框 & 内容摘要 */}
                  {(job.suggested_filename || job.summary) && (
                    <div className="mt-3 space-y-2 rounded-xl border border-white/70 bg-white/55 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="shrink-0 text-[11px] font-medium text-slate-500">
                          {job.status === 'applied' ? '新文件名' : '建议文件名'}
                        </span>
                        {isEditable ? (
                          <input
                            type="text"
                            value={draftValue}
                            onChange={(e) =>
                              setDraftNames((prev) => ({ ...prev, [job.id]: e.target.value }))
                            }
                            onBlur={() => {
                              const current = draftNames[job.id];
                              if (current && current !== job.suggested_filename) {
                                void api
                                  .updateNamingJobFilename(job.id, current)
                                  .then((res) => {
                                    setJobs((prev) =>
                                      prev.map((item) => (item.id === job.id ? res.job : item)),
                                    );
                                    setDraftNames((prev) => ({
                                      ...prev,
                                      [job.id]: res.job.suggested_filename ?? current,
                                    }));
                                  })
                                  .catch((reason) => {
                                    setError(`文件名校验失败：${getErrorMessage(reason)}`);
                                  });
                              }
                            }}
                            className="text-input h-8 min-w-[220px] flex-1 rounded-lg px-2.5 text-xs font-medium"
                          />
                        ) : (
                          <span className="text-xs font-semibold text-emerald-700">
                            {job.suggested_filename}
                          </span>
                        )}
                      </div>

                      {(job.summary || job.tags.length > 0) && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          {job.summary && <span>{job.summary}</span>}
                          {job.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200/70"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 图片 / 关键帧大图预览弹窗 */}
      {previewState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm animate-enter"
          onClick={() => setPreviewState(null)}
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
        >
          <div
            className="relative flex max-h-[90vh] max-w-[92vw] flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex w-full items-center justify-between gap-4 text-white">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{previewState.title}</p>
                {previewState.subtitle && (
                  <p className="truncate text-xs text-white/70">{previewState.subtitle}</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {previewState.images.length > 1 && (
                  <span className="rounded-full bg-white/15 px-2.5 py-0.5 font-mono text-xs tabular-nums">
                    {previewState.index + 1} / {previewState.images.length}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewState(null)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
                  aria-label="关闭预览"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex items-center justify-center">
              {previewState.images.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setPreviewState((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index - 1 + prev.images.length) % prev.images.length,
                          }
                        : null,
                    )
                  }
                  className="absolute left-2 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white transition hover:bg-black/75"
                  aria-label="上一张"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}

              <img
                src={previewState.images[previewState.index]}
                alt={previewState.title}
                className="max-h-[80vh] max-w-[88vw] rounded-xl object-contain shadow-2xl"
              />

              {previewState.images.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setPreviewState((prev) =>
                      prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
                    )
                  }
                  className="absolute right-2 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white transition hover:bg-black/75"
                  aria-label="下一张"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
