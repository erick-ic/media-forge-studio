import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  FileImage,
  FileVideo2,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  Music,
  Play,
  Repeat,
  RotateCcw,
  Scaling,
  SlidersHorizontal,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import { api, conversionImportEventsPath, getErrorMessage } from '../lib/api';
import { formatBitrate, formatDiskSize, formatDuration, formatSize } from '../lib/format';
import type {
  ConversionOptions,
  ConversionPreset,
  ConversionSettings,
  ImportProgress,
  MediaKind,
  MediaProbe,
  SystemInfo,
} from '../types';
import JobQueue from './JobQueue';

const KIND_ICON: Record<string, typeof Cpu> = {
  remux: Repeat,
  hw: Zap,
  sw: Cpu,
  audio: Music,
  image: ImageIcon,
};

const KIND_LABEL: Record<string, string> = {
  remux: '无损换壳',
  hw: '硬件编码',
  sw: '软件编码',
  audio: '音频提取',
  image: '图片格式',
};

const RESOLUTION_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '原始分辨率' },
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
  { value: 1440, label: '1440p' },
  { value: 2160, label: '4K (2160p)' },
];

const MAX_SIDE_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '原始尺寸（不缩放）' },
  { value: 800, label: '800 px（轻量缩略）' },
  { value: 1280, label: '1280 px（网页常用）' },
  { value: 1920, label: '1920 px（Full HD）' },
  { value: 2560, label: '2560 px（2K）' },
  { value: 3840, label: '3840 px（4K）' },
];

const BACKGROUND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '#ffffff', label: '纯白 (#FFFFFF)' },
  { value: '#000000', label: '纯黑 (#000000)' },
  { value: '#f1f5f9', label: '浅灰 (#F1F5F9)' },
];

interface LocalOptions {
  // 视频选项
  resolution: number | null;
  quality: number;
  audio: 'copy' | 'aac' | 'mute';
  start: string;
  end: string;
  // 图片选项
  maxSide: number | null;
  lossless: boolean;
  keepMetadata: boolean;
  background: string;
}

const DEFAULT_VIDEO_OPTIONS: LocalOptions = {
  resolution: null,
  quality: 80,
  audio: 'copy',
  start: '',
  end: '',
  maxSide: null,
  lossless: false,
  keepMetadata: true,
  background: '#ffffff',
};

const DEFAULT_IMAGE_OPTIONS: LocalOptions = {
  ...DEFAULT_VIDEO_OPTIONS,
  quality: 85,
};

function storageKeyFor(kind: MediaKind): string {
  return kind === 'image' ? 'media-forge:convert-state:image' : 'media-forge:convert-state:video';
}

// 仅对当前模式的输出设置做快照，避免视频与图片设置状态互相干扰
function settingsSnapshot(value: ConversionSettings, kind: MediaKind): string {
  if (kind === 'image') {
    return JSON.stringify({
      image_output_dir: value.image_output_dir,
      max_concurrent_image: value.max_concurrent_image,
    });
  }
  return JSON.stringify({
    output_dir: value.output_dir,
    max_concurrent_hw: value.max_concurrent_hw,
    max_concurrent_sw: value.max_concurrent_sw,
  });
}

interface StoredConvertState {
  presetId: string;
  options: LocalOptions;
}

// 转换模式独立记忆自己的预设与参数，刷新后不与其他模式互相覆盖
function readStoredConvertState(kind: MediaKind): StoredConvertState | null {
  const defaults = kind === 'image' ? DEFAULT_IMAGE_OPTIONS : DEFAULT_VIDEO_OPTIONS;
  try {
    const raw = localStorage.getItem(storageKeyFor(kind));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredConvertState>;
    return {
      presetId: typeof parsed.presetId === 'string' ? parsed.presetId : '',
      options: { ...defaults, ...(parsed.options ?? {}) },
    };
  } catch {
    return null;
  }
}

// 依据文件编码与容器推荐预设：纯音频→提取音频；可无损换壳→换壳；其余优先硬件 H.264
function recommendPresetId(file: MediaProbe, presets: ConversionPreset[], kind: MediaKind): string | null {
  if (kind === 'image') return null;
  const isAvailable = (id: string) => presets.some((preset) => preset.id === id && preset.available);
  if (!file.video) return isAvailable('audio_extract') ? 'audio_extract' : null;
  if (file.remux_eligible && isAvailable('remux')) return 'remux';
  if (isAvailable('mp4_h264_hw')) return 'mp4_h264_hw';
  if (isAvailable('mp4_h264_sw')) return 'mp4_h264_sw';
  return null;
}

// 主题色滑块，与查重参数面板保持一致的光学滑轨与浮起圆钮风格
function QualitySlider({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
}) {
  const min = 1;
  const max = 100;
  const percent = ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100;
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label className="text-[11px] font-medium text-slate-500">{label}</label>
        <span className="rounded-md border border-white/70 bg-white/70 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-700">
          {value}
        </span>
      </div>
      <div className="group relative mt-1 h-7">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-900/[0.08]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent-secondary/70 to-accent"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-900/5 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.22)] transition-transform group-focus-within:ring-2 group-focus-within:ring-accent/30"
          style={{ left: `${percent}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          value={value}
          aria-label={label}
          onChange={(event) => onChange(Number(event.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0"
        />
      </div>
    </div>
  );
}

interface ConvertPanelProps {
  kind: MediaKind;
}

export default function ConvertPanel({ kind }: ConvertPanelProps) {
  const isImage = kind === 'image';
  const noun = isImage ? '图片' : '视频';
  const [restored] = useState(() => readStoredConvertState(kind));
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [presets, setPresets] = useState<ConversionPreset[]>([]);
  const [settings, setSettings] = useState<ConversionSettings | null>(null);
  const [presetId, setPresetId] = useState<string>(restored?.presetId ?? '');
  const [options, setOptions] = useState<LocalOptions>(
    restored?.options ?? (isImage ? DEFAULT_IMAGE_OPTIONS : DEFAULT_VIDEO_OPTIONS),
  );
  const [files, setFiles] = useState<MediaProbe[]>([]);
  const [queueRevision, setQueueRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [enqueuing, setEnqueuing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [selectingOutputDir, setSelectingOutputDir] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [envLoading, setEnvLoading] = useState(true);
  const queueRef = useRef<HTMLDivElement>(null);
  const importEventsRef = useRef<EventSource | null>(null);

  useEffect(() => {
    return () => {
      importEventsRef.current?.close();
      importEventsRef.current = null;
    };
  }, []);

  // 初始化：加载环境信息、预设、设置。
  useEffect(() => {
    let disposed = false;
    setEnvLoading(true);
    (async () => {
      try {
        const [info, presetResult, settingResult] = await Promise.all([
          api.getSystemInfo(kind),
          api.getConversionPresets(kind),
          api.getConversionSettings(),
        ]);
        if (disposed) return;
        setSystemInfo(info);
        setPresets(presetResult.presets);
        setSettings(settingResult);
        setSavedSnapshot(settingsSnapshot(settingResult, kind));
        const restoredPreset = presetResult.presets.find((preset) => preset.id === restored?.presetId && preset.available);
        if (restoredPreset) {
          setPresetId(restoredPreset.id);
        } else {
          const firstAvailable = presetResult.presets.find((preset) => preset.available);
          if (firstAvailable) setPresetId(firstAvailable.id);
        }
      } catch (reason) {
        if (!disposed) setError(`加载转换环境失败：${getErrorMessage(reason)}`);
      } finally {
        if (!disposed) setEnvLoading(false);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [restored, kind]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKeyFor(kind), JSON.stringify({ presetId, options }));
    } catch {
      // 隐私模式下存储失败不影响使用
    }
  }, [kind, presetId, options]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const selectedPreset = useMemo(
    () => presets.find((preset) => preset.id === presetId) ?? null,
    [presets, presetId],
  );

  // 音频策略跟随预设默认值：MP4/MOV 需 AAC，避免直接复制 MP3 音轨导致播放无声
  useEffect(() => {
    const target = presets.find((preset) => preset.id === presetId)?.default_audio;
    if (!target) return;
    setOptions((current) => (current.audio === target ? current : { ...current, audio: target }));
  }, [presetId, presets]);

  // 依据本次导入的文件调整预设；推荐不一致时保留当前预设并返回提示文案
  const applyImportedFiles = (incoming: MediaProbe[]): string | null => {
    setFiles(incoming);

    const counts = new Map<string, number>();
    incoming.forEach((file) => {
      const id = recommendPresetId(file, presets, kind);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    });
    if (counts.size === 0) return null;
    if (counts.size === 1) {
      const [id] = Array.from(counts.keys());
      if (id !== presetId) setPresetId(id);
      return null;
    }
    const summary = Array.from(counts.entries())
      .map(([id, count]) => `${count} 个适合「${presets.find((preset) => preset.id === id)?.label ?? id}」`)
      .join('、');
    return `文件推荐预设不一致：${summary}。已保持当前预设「${selectedPreset?.label ?? '—'}」，建议分批转换。`;
  };

  const importNative = async () => {
    setImporting(true);
    setImportProgress({ stage: 'selecting', processed: 0, total: 0, percent: 0, current_file: null });
    setError('');
    const importId = crypto.randomUUID().replace(/-/g, '');
    importEventsRef.current?.close();
    const es = new EventSource(conversionImportEventsPath(importId));
    importEventsRef.current = es;
    es.addEventListener('progress', (event) => {
      try {
        setImportProgress(JSON.parse((event as MessageEvent<string>).data) as ImportProgress);
      } catch {
        // 忽略单条解析失败
      }
    });
    es.addEventListener('complete', () => es.close());
    try {
      const result = await api.importNativeForConversion(kind, importId);
      const hint = applyImportedFiles(result.files);
      if (hint) setNotice(hint);
    } catch (reason) {
      const message = getErrorMessage(reason);
      if (message === '已取消选择') setNotice(message);
      else setError(`导入失败：${message}`);
    } finally {
      es.close();
      if (importEventsRef.current === es) importEventsRef.current = null;
      setImporting(false);
      setImportProgress(null);
    }
  };

  const reselectFiles = () => {
    setFiles([]);
    setError('');
    setNotice('');
    void importNative();
  };

  const removeFile = (path: string) => {
    setFiles((current) => current.filter((file) => file.path !== path));
  };

  const clearFiles = () => setFiles([]);

  const enqueue = async () => {
    if (files.length === 0 || !selectedPreset || enqueuing) return;
    const payloadOptions: ConversionOptions = {};
    if (isImage) {
      if (options.maxSide != null) payloadOptions.max_side = options.maxSide;
      if (selectedPreset.supports_quality) payloadOptions.quality = options.quality;
      if (selectedPreset.supports_lossless) payloadOptions.lossless = options.lossless;
      payloadOptions.keep_metadata = options.keepMetadata;
      if (selectedPreset.supports_alpha === false) payloadOptions.background = options.background;
    } else {
      const startNum = options.start === '' ? null : Number(options.start);
      const endNum = options.end === '' ? null : Number(options.end);
      if ((startNum != null && !Number.isFinite(startNum)) || (endNum != null && !Number.isFinite(endNum))) {
        setError('裁剪时间需为数字。');
        return;
      }
      if (startNum != null && endNum != null && endNum <= startNum) {
        setError('结束时间需大于开始时间。');
        return;
      }
      if (options.resolution != null) payloadOptions.resolution = options.resolution;
      if (options.quality != null) payloadOptions.quality = options.quality;
      if (options.audio) payloadOptions.audio = options.audio;
      if (startNum != null && startNum > 0) payloadOptions.start = startNum;
      if (endNum != null && endNum > 0) payloadOptions.end = endNum;
    }
    setEnqueuing(true);
    setError('');
    try {
      // 若用户修改了输出目录或并发数但忘记点「保存」，入队前自动保存使其立即生效
      if (settings && settingsSnapshot(settings, kind) !== savedSnapshot) {
        const patch = isImage
          ? {
              image_output_dir: settings.image_output_dir,
              max_concurrent_image: settings.max_concurrent_image,
            }
          : {
              output_dir: settings.output_dir,
              max_concurrent_hw: settings.max_concurrent_hw,
              max_concurrent_sw: settings.max_concurrent_sw,
            };
        const next = await api.updateConversionSettings(patch);
        setSettings(next);
        setSavedSnapshot(settingsSnapshot(next, kind));
      }
      const result = await api.createConversionJobs(
        files.map((file) => file.path),
        selectedPreset.id,
        payloadOptions,
      );
      if (result.jobs.length > 0) {
        if (result.errors.length > 0) {
          const failedPaths = new Set(result.errors.map((item) => item.path));
          setFiles((current) => current.filter((file) => failedPaths.has(file.path)));
        } else {
          clearFiles();
        }
        setQueueRevision((revision) => revision + 1);
        setNotice(`已加入 ${result.jobs.length} 个转换任务。`);
        // 滚动到任务队列，让用户立即看到新加入的任务
        requestAnimationFrame(() => {
          queueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
      if (result.errors.length > 0) {
        setError(`部分任务创建失败：${result.errors.map((item) => item.error).slice(0, 2).join('；')}`);
      }
    } catch (reason) {
      setError(`加入队列失败：${getErrorMessage(reason)}`);
    } finally {
      setEnqueuing(false);
    }
  };

  const saveSettings = async () => {
    if (!settings || savingSettings) return;
    setSavingSettings(true);
    setError('');
    try {
      const patch = isImage
        ? {
            image_output_dir: settings.image_output_dir,
            max_concurrent_image: settings.max_concurrent_image,
          }
        : {
            output_dir: settings.output_dir,
            max_concurrent_hw: settings.max_concurrent_hw,
            max_concurrent_sw: settings.max_concurrent_sw,
          };
      const next = await api.updateConversionSettings(patch);
      setSettings(next);
      setSavedSnapshot(settingsSnapshot(next, kind));
      setNotice('转换设置已保存。');
    } catch (reason) {
      setError(`保存设置失败：${getErrorMessage(reason)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  // 唤起系统文件夹选择器，选定后仅回填输入框，仍需点击保存才生效
  const chooseOutputDir = async () => {
    if (!settings || selectingOutputDir) return;
    setSelectingOutputDir(true);
    setError('');
    try {
      const { path } = await api.selectConversionOutputDir();
      setSettings((current) =>
        current
          ? isImage
            ? { ...current, image_output_dir: path }
            : { ...current, output_dir: path }
          : current,
      );
    } catch (reason) {
      const message = getErrorMessage(reason);
      if (message !== '已取消选择') setError(`选择输出目录失败：${message}`);
    } finally {
      setSelectingOutputDir(false);
    }
  };

  const hwReady = (systemInfo?.hardware_encoders.length ?? 0) > 0;
  const imageCaps = systemInfo?.image_capabilities ?? {};
  const enabledImageFormats = (['webp', 'avif', 'heic'] as const)
    .filter((fmt) => imageCaps[fmt])
    .map((fmt) => fmt.toUpperCase());
  // 无损换壳只是复制编码流：源编码 macOS 无法解码时会产出打不开的文件，直接拦截
  const remuxBlocked = !isImage && selectedPreset?.encoder_kind === 'remux' && files.some((file) => !file.remux_eligible);
  const canEnqueue = files.length > 0 && selectedPreset !== null && selectedPreset.available && !enqueuing && !remuxBlocked;
  const settingsDirty = settings !== null && settingsSnapshot(settings, kind) !== savedSnapshot;
  const shortFfmpegVersion = (() => {
    const raw = systemInfo?.ffmpeg_version?.trim();
    if (!raw) return null;
    const match = raw.match(/version\s+([^\s]+)/i);
    return match ? `FFmpeg ${match[1]}` : raw.split(/\s+/).slice(0, 2).join(' ');
  })();

  return (
    <div className="space-y-4">
      {/* 统一磨砂玻璃环境状态条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-full border border-white/75 bg-white/65 px-3.5 py-1.5 text-[11px] leading-4 text-slate-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] backdrop-blur-md">
          {isImage ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                {envLoading ? (
                  <>
                    <LoaderCircle className="h-3 w-3 animate-spin text-slate-400" />
                    正在检测图片引擎…
                  </>
                ) : (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    {systemInfo?.pillow_version ? `Pillow ${systemInfo.pillow_version}` : 'Pillow 就绪'}
                  </>
                )}
              </span>
              {!envLoading && (
                <>
                  <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
                  <span className="font-medium text-emerald-700">
                    {enabledImageFormats.length > 0 ? enabledImageFormats.join(' / ') : '基础格式'}
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span
                className="inline-flex items-center gap-1.5 font-medium text-slate-700"
                title={systemInfo?.ffmpeg_version ?? undefined}
              >
                {envLoading ? (
                  <>
                    <LoaderCircle className="h-3 w-3 animate-spin text-slate-400" />
                    正在检测环境…
                  </>
                ) : (
                  <>
                    <span className={`h-1.5 w-1.5 rounded-full ${shortFfmpegVersion ? 'bg-emerald-500' : 'bg-red-400'}`} />
                    {shortFfmpegVersion ?? '未检测到 FFmpeg'}
                  </>
                )}
              </span>
              {!envLoading && (
                <>
                  <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
                  <span className={hwReady ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                    {hwReady ? `硬件加速（${systemInfo!.hardware_encoders.length} 编码器）` : '软件编码模式'}
                  </span>
                </>
              )}
            </>
          )}
          {systemInfo?.disk_free_bytes != null && systemInfo?.disk_total_bytes != null && (
            <>
              <span className="h-3 w-px bg-slate-300/70" aria-hidden="true" />
              <span className="tabular-nums text-slate-500">
                可用空间 {formatDiskSize(systemInfo.disk_free_bytes)}
              </span>
            </>
          )}
        </div>
      </div>

      {(error || notice) && (
        <div className="space-y-2">
          {error && (
            <div className="flex items-start gap-2 rounded-2xl border border-red-100 bg-red-50/90 px-4 py-3 text-xs leading-5 text-red-700 animate-enter" role="alert">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{error}</span>
              <button type="button" onClick={() => setError('')} className="rounded p-0.5 text-red-400 hover:text-red-700" aria-label="关闭"><X className="h-4 w-4" /></button>
            </div>
          )}
          {notice && (
            <div className="flex items-start gap-2 rounded-2xl border border-emerald-100 bg-emerald-50/90 px-4 py-3 text-xs leading-5 text-emerald-700 animate-enter" role="status">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice('')} className="rounded p-0.5 text-emerald-400 hover:text-emerald-700" aria-label="关闭"><X className="h-4 w-4" /></button>
            </div>
          )}
        </div>
      )}

      <div className="grid w-full grid-cols-1 gap-4">
        {/* 步骤 01：导入 + 文件列表 */}
        <section className="panel flex flex-col p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="panel-icon"><UploadCloud /></div>
              <div>
                <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 01</div>
                <h2 className="text-base font-semibold tracking-tight text-slate-900">{isImage ? '导入图片' : '导入视频'}</h2>
              </div>
            </div>
            {files.length > 0 && (
              <button type="button" onClick={clearFiles} className="text-[11px] text-slate-400 transition hover:text-slate-700">清空</button>
            )}
          </div>

          {files.length > 0 ? (
            <div className="mb-4 flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 text-[13px] font-medium text-emerald-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                已导入 {files.length} 个{noun} · {formatSize(files.reduce((sum, file) => sum + (file.size ?? 0), 0))}
              </div>
              <ul className="scrollbar-subtle mt-3 max-h-[240px] space-y-1.5 overflow-y-auto pr-1">
                {files.map((file) => {
                  const recId = !isImage ? recommendPresetId(file, presets, kind) : null;
                  const recPreset = recId ? presets.find((preset) => preset.id === recId) ?? null : null;
                  const RecIcon = recPreset ? (KIND_ICON[recPreset.encoder_kind] ?? Cpu) : null;
                  const recTone = recPreset?.encoder_kind === 'remux'
                    ? 'bg-emerald-50 text-emerald-600'
                    : recPreset?.encoder_kind === 'hw'
                      ? 'bg-accent/10 text-accent-text'
                      : recPreset?.encoder_kind === 'audio'
                        ? 'bg-amber-50 text-amber-600'
                        : 'bg-slate-100 text-slate-600';
                  return (
                  <li key={file.path} className="flex items-start gap-2 rounded-xl bg-white/50 px-3 py-2">
                    {isImage ? (
                      <FileImage className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <FileVideo2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-medium text-slate-700" title={file.path}>{file.name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-400">
                        <span>{file.container ?? '—'}</span>
                        {file.image && (
                          <>
                            <span>{file.image.width}×{file.image.height}</span>
                            <span>{file.image.mode}</span>
                            {file.image.has_alpha && (
                              <span className="rounded-full bg-sky-50 px-1.5 py-0.5 text-sky-600">透明通道</span>
                            )}
                          </>
                        )}
                        {file.video && <span>{file.video.codec ?? '—'} {file.video.width ? `${file.video.width}×${file.video.height}` : ''}</span>}
                        {file.duration != null && <span>{formatDuration(file.duration)}</span>}
                        {file.size != null && <span>{formatSize(file.size)}</span>}
                        {file.video?.bitrate ? <span>{formatBitrate(file.video.bitrate)}</span> : null}
                        {recPreset && RecIcon && (
                          <button
                            type="button"
                            onClick={() => setPresetId(recPreset.id)}
                            title={`点击切换为推荐预设：${recPreset.label}`}
                            className={`flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium transition hover:brightness-95 ${recTone}`}
                          >
                            <RecIcon className="h-2.5 w-2.5 shrink-0" />
                            推荐：{recPreset.label}
                          </button>
                        )}
                      </div>
                    </div>
                    <button type="button" onClick={() => removeFile(file.path)} className="rounded p-1 text-slate-300 transition hover:bg-slate-100 hover:text-slate-600" aria-label="移除"><X className="h-3.5 w-3.5" /></button>
                  </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <button
              type="button"
              disabled={importing}
              onClick={() => void importNative()}
              className="mb-4 flex min-h-[156px] w-full flex-1 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300/70 bg-white/35 px-4 py-6 text-center transition hover:border-accent/40 hover:bg-accent/5 disabled:cursor-not-allowed disabled:hover:border-slate-300/70 disabled:hover:bg-white/35"
            >
              {importing && importProgress?.stage === 'probing'
                ? <LoaderCircle className="mb-1.5 h-5 w-5 animate-spin text-accent-text" />
                : <UploadCloud className="mb-1.5 h-5 w-5 text-slate-400" />}
              <p className="text-[13px] font-medium text-slate-700">
                {importing && importProgress?.stage === 'probing' ? `正在导入${noun}` : `尚未导入${noun}`}
              </p>
              {importing && importProgress?.stage === 'probing' && importProgress.current_file ? (
                <p className="mt-1 w-full max-w-md truncate text-[11px] text-slate-400" title={importProgress.current_file}>
                  {importProgress.current_file}
                </p>
              ) : !(importing && importProgress?.stage === 'probing') && (
                <p className="mt-1 text-[11px] text-slate-400">可多选{noun}，或直接选择文件夹</p>
              )}
            </button>
          )}

          <div className="mt-auto pt-2">
            <button
              type="button"
              onClick={() => (files.length > 0 ? reselectFiles() : void importNative())}
              disabled={importing}
              className="primary-button relative flex w-full items-center justify-center gap-2 overflow-hidden rounded-lg"
            >
              {importing && importProgress?.stage === 'probing' && (
                <span
                  className="pointer-events-none absolute inset-y-0 left-0 bg-white/25 transition-[width] duration-300"
                  style={{ width: `${importProgress.percent}%` }}
                />
              )}
              <span className="relative flex min-w-0 items-center justify-center gap-2">
                {importing
                  ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />
                  : files.length > 0
                    ? <RotateCcw className="h-4 w-4 shrink-0" />
                    : <UploadCloud className="h-4 w-4 shrink-0" />}
                <span className="truncate">
                  {importing && importProgress?.stage === 'probing' && importProgress.total > 0
                    ? `正在导入 ${importProgress.processed} / ${importProgress.total} 个${noun} · ${importProgress.percent}%`
                    : files.length > 0 ? '重新导入' : `导入${noun}`}
                </span>
              </span>
            </button>
          </div>
        </section>

        {/* 步骤 02：预设 + 高级参数 + 设置 */}
        <section className="panel flex flex-col p-4 sm:p-5">
          <div className="mb-4 flex items-center gap-2.5">
            <div className="panel-icon"><Play /></div>
            <div>
              <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 02</div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900">预设与参数</h2>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {presets.map((preset) => {
              const Icon = KIND_ICON[preset.encoder_kind] ?? Cpu;
              const selected = preset.id === presetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!preset.available}
                  onClick={() => setPresetId(preset.id)}
                  title={
                    !preset.available
                      ? isImage
                        ? '当前环境不支持该图片格式'
                        : '本机未检测到所需硬件编码器'
                      : preset.description
                  }
                  className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${selected ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-white/70 bg-white/40 hover:border-slate-300'} ${!preset.available ? 'cursor-not-allowed opacity-45' : ''}`}
                >
                  <div className="mb-1 flex w-full items-center justify-between">
                    <Icon className={`h-3.5 w-3.5 ${selected ? 'text-accent-text' : 'text-slate-400'}`} />
                    <span className="text-[9px] font-medium uppercase tracking-wide text-slate-400">{KIND_LABEL[preset.encoder_kind]}</span>
                  </div>
                  <p className="text-[12px] font-semibold text-slate-800">{preset.label}</p>
                  <p className="mt-0.5 line-clamp-2 text-[10px] leading-3.5 text-slate-400">{preset.description}</p>
                </button>
              );
            })}
          </div>

          <div className="mt-4">
            {isImage ? (
              <>
                <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Scaling className="h-3 w-3 text-slate-400" />
                  尺寸限制（最大边长，仅缩小不放大）
                </label>
                <select
                  value={options.maxSide == null ? '' : String(options.maxSide)}
                  onChange={(event) => setOptions((current) => ({ ...current, maxSide: event.target.value === '' ? null : Number(event.target.value) }))}
                  className="select-field"
                >
                  {MAX_SIDE_OPTIONS.map((option) => (
                    <option key={option.label} value={option.value == null ? '' : String(option.value)}>{option.label}</option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Scaling className="h-3 w-3 text-slate-400" />
                  分辨率（缩放高度）
                </label>
                <select
                  value={options.resolution == null ? '' : String(options.resolution)}
                  onChange={(event) => setOptions((current) => ({ ...current, resolution: event.target.value === '' ? null : Number(event.target.value) }))}
                  className="select-field"
                >
                  {RESOLUTION_OPTIONS.map((option) => (
                    <option key={option.label} value={option.value == null ? '' : String(option.value)}>{option.label}</option>
                  ))}
                </select>
              </>
            )}
          </div>

          {/* 高级参数：默认折叠 */}
          <div className="mt-3 border-t border-slate-900/[0.06] pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((current) => !current)}
              aria-expanded={showAdvanced}
              className="flex w-full items-center justify-between pr-[11px] text-[11px] font-medium text-slate-500 transition hover:text-slate-800"
            >
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal className="h-3 w-3 text-slate-400" />
                高级参数
                {settingsDirty && (
                  <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-600">设置未保存</span>
                )}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 animate-enter">
                {isImage ? (
                  <>
                    {selectedPreset?.supports_quality && !(selectedPreset.supports_lossless && options.lossless) && (
                      <QualitySlider
                        label="画质（越高质量越好、体积越大）"
                        value={options.quality}
                        onChange={(quality) => setOptions((current) => ({ ...current, quality }))}
                      />
                    )}

                    <div className="flex flex-wrap items-center gap-4">
                      {selectedPreset?.supports_lossless && (
                        <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                          <input
                            type="checkbox"
                            checked={options.lossless}
                            onChange={(event) => setOptions((current) => ({ ...current, lossless: event.target.checked }))}
                            className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                          />
                          无损压缩
                        </label>
                      )}
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                        <input
                          type="checkbox"
                          checked={options.keepMetadata}
                          onChange={(event) => setOptions((current) => ({ ...current, keepMetadata: event.target.checked }))}
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                        />
                        保留 EXIF 与色彩配置（ICC）
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {selectedPreset?.supports_alpha === false && (
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">透明区域背景填充色</label>
                          <select
                            value={options.background}
                            onChange={(event) => setOptions((current) => ({ ...current, background: event.target.value }))}
                            className="select-field"
                          >
                            {BACKGROUND_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">图片并发数（1–16）</label>
                        <input
                          type="number"
                          min={1}
                          max={16}
                          value={settings?.max_concurrent_image ?? 8}
                          onChange={(event) => {
                            const raw = event.target.value;
                            const parsed = raw === '' ? 1 : Math.max(1, Math.min(16, Number(raw) || 1));
                            setSettings((current) => current ? { ...current, max_concurrent_image: parsed } : current);
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {selectedPreset && selectedPreset.encoder_kind !== 'remux' && selectedPreset.encoder_kind !== 'audio' && (
                      <QualitySlider
                        label="质量"
                        value={options.quality}
                        onChange={(quality) => setOptions((current) => ({ ...current, quality }))}
                      />
                    )}

                    {selectedPreset && selectedPreset.encoder_kind !== 'audio' && (
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">音频</label>
                        <select
                          value={options.audio}
                          onChange={(event) => setOptions((current) => ({ ...current, audio: event.target.value as LocalOptions['audio'] }))}
                          className="select-field"
                        >
                          <option value="copy">直接复制（不重编码）</option>
                          <option value="aac">转 AAC</option>
                          <option value="mute">去除音轨</option>
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">起始（秒）</label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          placeholder="不裁剪"
                          value={options.start}
                          onChange={(event) => setOptions((current) => ({ ...current, start: event.target.value }))}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">结束（秒）</label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          placeholder="不裁剪"
                          value={options.end}
                          onChange={(event) => setOptions((current) => ({ ...current, end: event.target.value }))}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">硬件并发</label>
                        <input
                          type="number"
                          min={1}
                          max={4}
                          value={settings?.max_concurrent_hw ?? 2}
                          onChange={(event) => {
                            const raw = event.target.value;
                            const parsed = raw === '' ? 1 : Math.max(1, Math.min(4, Number(raw) || 1));
                            setSettings((current) => current ? { ...current, max_concurrent_hw: parsed } : current);
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">软件并发</label>
                        <input
                          type="number"
                          min={1}
                          max={4}
                          value={settings?.max_concurrent_sw ?? 1}
                          onChange={(event) => {
                            const raw = event.target.value;
                            const parsed = raw === '' ? 1 : Math.max(1, Math.min(4, Number(raw) || 1));
                            setSettings((current) => current ? { ...current, max_concurrent_sw: parsed } : current);
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                    <Folder className="h-3 w-3 text-slate-400" />
                    {isImage ? '图片输出目录' : '视频输出目录'}
                  </label>
                  <div className="flex items-stretch gap-1.5">
                    <input
                      type="text"
                      value={isImage ? (settings?.image_output_dir ?? '') : (settings?.output_dir ?? '')}
                      placeholder="可直接输入或选择目录"
                      onChange={(event) =>
                        setSettings((current) =>
                          current
                            ? isImage
                              ? { ...current, image_output_dir: event.target.value }
                              : { ...current, output_dir: event.target.value }
                            : current,
                        )
                      }
                      className="min-w-0 flex-1 rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-accent/50"
                    />
                    <button
                      type="button"
                      onClick={() => void chooseOutputDir()}
                      disabled={selectingOutputDir || !settings}
                      title="选择输出目录"
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200/80 bg-white/70 px-2.5 text-[11px] font-medium text-slate-600 transition hover:border-slate-300 hover:bg-white hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {selectingOutputDir ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <FolderOpen className="h-3 w-3" />}
                      选择
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveSettings()}
                      disabled={!settings || savingSettings || !settingsDirty}
                      title={settingsDirty ? '保存输出设置' : '当前设置已保存'}
                      className="flex shrink-0 items-center gap-1 rounded-lg bg-accent px-3 text-[11px] font-semibold text-accent-on shadow-sm transition hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none"
                    >
                      {savingSettings ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                      保存
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 批量入队按钮 */}
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/60 bg-white/70 px-4 py-3">
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Info className="h-3.5 w-3.5 text-slate-400" />
          <span className="flex items-center gap-1">
            已选
            <span className={`rounded-full px-2 py-0.5 text-[13px] font-bold tabular-nums leading-4 ${files.length > 0 ? 'bg-accent text-accent-on shadow-sm' : 'bg-slate-200/80 text-slate-500'}`}>
              {files.length}
            </span>
            个{noun}
          </span>
          <span className="text-slate-300">·</span>
          预设「{selectedPreset?.label ?? '—'}」
          {selectedPreset && files.some((file) => file.remux_eligible) && selectedPreset.encoder_kind === 'remux' && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-600">无损换壳：不重编码、速度极快</span>
          )}
          {remuxBlocked && (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-600">所选文件无法直接换壳，请改用 H.264 预设</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void enqueue()}
          disabled={!canEnqueue}
          className="primary-button flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-[13px] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {enqueuing ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          加入转换队列
        </button>
      </div>

      <div ref={queueRef} className="scroll-mt-20">
        <JobQueue kind={kind} mode="convert" revision={queueRevision} />
      </div>
    </div>
  );
}
