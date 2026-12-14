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
  Minimize2,
  Play,
  RotateCcw,
  Scaling,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import { api, conversionImportEventsPath, getErrorMessage } from '../lib/api';
import { formatBitrate, formatDiskSize, formatDuration, formatSize } from '../lib/format';
import type {
  CompressionLevel,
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
  hw: Zap,
  sw: Cpu,
  image: ImageIcon,
};

const KIND_LABEL: Record<string, string> = {
  hw: '硬件加速',
  sw: '软件高压缩',
  image: '图片压缩',
};

const LEVEL_OPTIONS: Array<{
  id: CompressionLevel;
  label: string;
  badge?: string;
  videoDesc: string;
  imageDesc: string;
  icon: typeof ShieldCheck;
}> = [
  {
    id: 'visually_lossless',
    label: '视觉无损',
    videoDesc: '归档级高保真参数，保留 100% 原分辨率与原音轨',
    imageDesc: '归档级保留原分辨率与全真彩色，PNG 纯无损去伪透明',
    icon: ShieldCheck,
  },
  {
    id: 'balanced',
    label: '高画质均衡',
    badge: '推荐',
    videoDesc: '行业默认黄金区间（x265 CRF 23 / 硬编 Q60），兼顾清晰度与显著瘦身',
    imageDesc: '行业默认黄金画质（Q80 全真彩零色带），超大 PNG 平滑限边 1440px',
    icon: Sparkles,
  },
  {
    id: 'compact',
    label: '极限瘦身',
    videoDesc: '优先减小体积，适合空间紧张或社交平台传输',
    imageDesc: '全真彩色零色带，超大 PNG 平滑限边 1024px，体积最小',
    icon: Minimize2,
  },
];

const RESOLUTION_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '保持原始分辨率（不缩放）' },
  { value: 2160, label: '不超过 4K (2160p)' },
  { value: 1440, label: '不超过 1440p' },
  { value: 1080, label: '不超过 1080p' },
  { value: 720, label: '不超过 720p' },
];

const MAX_SIDE_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '保持原始尺寸（不缩放）' },
  { value: 3840, label: '不超过 3840 px（4K）' },
  { value: 2560, label: '不超过 2560 px（2K）' },
  { value: 1920, label: '不超过 1920 px（Full HD）' },
  { value: 1280, label: '不超过 1280 px（网页常用）' },
];

const LEVEL_DEFAULT_RATIO: Record<CompressionLevel, number> = {
  visually_lossless: 25,
  balanced: 45,
  compact: 65,
};

// 主题色滑块，与转换/查重面板保持一致的光学滑轨与浮起圆钮风格
function CompressionRatioSlider({
  value,
  isCustom,
  disabled,
  disabledHint,
  onChange,
  onReset,
}: {
  value: number;
  isCustom: boolean;
  disabled?: boolean;
  disabledHint?: string;
  onChange: (next: number) => void;
  onReset: () => void;
}) {
  const min = 10;
  const max = 80;
  const clamped = Math.min(max, Math.max(min, value));
  const percent = ((clamped - min) / (max - min)) * 100;
  const recommendedPct = ((45 - min) / (max - min)) * 100;
  return (
    <div className={disabled ? 'opacity-50' : ''}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-slate-500">
          目标压缩比例（手动调节）
        </label>
        <div className="flex items-center gap-1.5">
          {disabledHint ? (
            <span className="text-[10.5px] text-amber-600">{disabledHint}</span>
          ) : (
            <>
              {isCustom && (
                <button
                  type="button"
                  onClick={onReset}
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
                >
                  恢复按档位
                </button>
              )}
              <span className="rounded-md border border-white/70 bg-white/70 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-700">
                {isCustom ? `手动 · 缩减 ${clamped}%` : `按档位 · 约 ${clamped}%`}
              </span>
            </>
          )}
        </div>
      </div>
      <div className="group relative mt-1 h-7">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-900/[0.08]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent-secondary/70 to-accent"
            style={{ width: `${percent}%` }}
          />
        </div>
        {/* 推荐刻度（45% 行业高画质均衡参考点） */}
        <span
          title="推荐：45%（高画质均衡）"
          className="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-400/60"
          style={{ left: `${recommendedPct}%` }}
        />
        <span
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-900/5 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.22)] transition-transform group-focus-within:ring-2 group-focus-within:ring-accent/30"
          style={{ left: `${percent}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          step={5}
          value={clamped}
          disabled={disabled}
          aria-label="目标压缩比例"
          onChange={(event) => onChange(Number(event.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0 disabled:cursor-not-allowed"
        />
      </div>
      <div className="flex items-center justify-between text-[10px] text-slate-400">
        <span>10% · 画质优先</span>
        <span>目标约保留 {100 - clamped}% 体积</span>
        <span>80% · 体积优先</span>
      </div>
    </div>
  );
}

interface LocalCompressOptions {
  level: CompressionLevel;
  customRatio: number | null;
  // 视频选项
  resolution: number | null;
  audio: 'copy' | 'aac' | 'mute';
  audioBitrate: number;
  targetSizeMb: string;
  // 图片选项
  maxSide: number | null;
  lossless: boolean;
  keepMetadata: boolean;
  keepIcc: boolean;
  targetSizeKb: string;
  // 通用画质防线
  preventBloat: boolean;
}

const DEFAULT_COMPRESS_OPTIONS: LocalCompressOptions = {
  level: 'balanced',
  customRatio: null,
  resolution: null,
  audio: 'copy',
  audioBitrate: 192,
  targetSizeMb: '',
  maxSide: null,
  lossless: false,
  keepMetadata: false,
  keepIcc: true,
  targetSizeKb: '',
  preventBloat: true,
};

function storageKeyFor(kind: MediaKind): string {
  return kind === 'image' ? 'media-forge:compress-state:v2:image' : 'media-forge:compress-state:v2:video';
}

function settingsSnapshot(value: ConversionSettings, kind: MediaKind): string {
  if (kind === 'image') {
    return JSON.stringify({
      compress_image_output_dir: value.compress_image_output_dir,
      max_concurrent_image: value.max_concurrent_image,
    });
  }
  return JSON.stringify({
    compress_output_dir: value.compress_output_dir,
    max_concurrent_hw: value.max_concurrent_hw,
    max_concurrent_sw: value.max_concurrent_sw,
  });
}

interface StoredCompressState {
  presetId: string;
  options: LocalCompressOptions;
}

function readStoredState(kind: MediaKind): StoredCompressState | null {
  try {
    const raw = localStorage.getItem(storageKeyFor(kind));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredCompressState>;
    return {
      presetId: typeof parsed.presetId === 'string' ? parsed.presetId : '',
      options: { ...DEFAULT_COMPRESS_OPTIONS, ...(parsed.options ?? {}) },
    };
  } catch {
    return null;
  }
}

export default function CompressPanel({ kind }: { kind: MediaKind }) {
  const isImage = kind === 'image';
  const noun = isImage ? '图片' : '视频';

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [envLoading, setEnvLoading] = useState(true);
  const [presets, setPresets] = useState<ConversionPreset[]>([]);
  const [settings, setSettings] = useState<ConversionSettings | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [selectingOutputDir, setSelectingOutputDir] = useState(false);

  const [files, setFiles] = useState<MediaProbe[]>([]);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [presetId, setPresetId] = useState<string>(() => readStoredState(kind)?.presetId ?? '');
  const [options, setOptions] = useState<LocalCompressOptions>(
    () => readStoredState(kind)?.options ?? DEFAULT_COMPRESS_OPTIONS,
  );
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [enqueuing, setEnqueuing] = useState(false);
  const [queueRevision, setQueueRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const queueRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setEnvLoading(true);
    Promise.all([
      api.getSystemInfo(kind, 'compress'),
      api.getConversionPresets(kind, 'compress'),
      api.getConversionSettings(),
    ])
      .then(([info, presetResp, loadedSettings]) => {
        if (cancelled) return;
        setSystemInfo(info);
        setPresets(presetResp.presets);
        setSettings(loadedSettings);
        setSavedSnapshot(settingsSnapshot(loadedSettings, kind));
        setPresetId((current) => {
          if (current && presetResp.presets.some((p) => p.id === current && p.available)) {
            return current;
          }
          const preferred = isImage
            ? presetResp.presets.find((p) => p.id === 'compress_img_keep' && p.available)
            : presetResp.presets.find((p) => p.id === 'compress_video_hevc_hw' && p.available)
              ?? presetResp.presets.find((p) => p.id === 'compress_video_hevc_sw' && p.available);
          return preferred?.id ?? presetResp.presets.find((p) => p.available)?.id ?? '';
        });
      })
      .catch((reason) => {
        if (!cancelled) setError(getErrorMessage(reason));
      })
      .finally(() => {
        if (!cancelled) setEnvLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, isImage]);

  useEffect(() => {
    if (!presetId) return;
    try {
      localStorage.setItem(storageKeyFor(kind), JSON.stringify({ presetId, options }));
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, [kind, presetId, options]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(id);
  }, [notice]);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? null,
    [presets, presetId],
  );

  const settingsDirty = settings ? settingsSnapshot(settings, kind) !== savedSnapshot : false;

  const mergeFiles = (incoming: MediaProbe[]) => {
    setFiles((current) => {
      const seen = new Set(current.map((item) => item.path));
      const added = incoming.filter((item) => !seen.has(item.path));
      return [...current, ...added];
    });
  };

  const importNative = async () => {
    if (importing) return;
    setImporting(true);
    setImportProgress(null);
    setError('');
    const importId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const es = new EventSource(conversionImportEventsPath(importId));
    es.addEventListener('progress', (event) => {
      try {
        setImportProgress(JSON.parse((event as MessageEvent<string>).data) as ImportProgress);
      } catch {
        // 忽略单条解析失败
      }
    });
    try {
      const { files: imported } = await api.importNativeForConversion(kind, importId);
      mergeFiles(imported);
    } catch (reason) {
      const msg = getErrorMessage(reason);
      if (!msg.includes('已取消')) setError(msg);
    } finally {
      es.close();
      setImporting(false);
      setImportProgress(null);
    }
  };

  const reselectFiles = () => {
    setFiles([]);
    void importNative();
  };

  const removeFile = (path: string) => {
    setFiles((current) => current.filter((item) => item.path !== path));
  };

  const clearFiles = () => {
    setFiles([]);
  };

  const chooseOutputDir = async () => {
    if (selectingOutputDir || !settings) return;
    setSelectingOutputDir(true);
    setError('');
    try {
      const { path } = await api.selectConversionOutputDir();
      setSettings((current) =>
        current
          ? isImage
            ? { ...current, compress_image_output_dir: path }
            : { ...current, compress_output_dir: path }
          : current,
      );
    } catch (reason) {
      const msg = getErrorMessage(reason);
      if (!msg.includes('已取消')) setError(msg);
    } finally {
      setSelectingOutputDir(false);
    }
  };

  const saveSettings = async () => {
    if (!settings || savingSettings) return;
    setSavingSettings(true);
    setError('');
    try {
      const patch: Partial<ConversionSettings> = isImage
        ? {
            compress_image_output_dir: settings.compress_image_output_dir,
            max_concurrent_image: settings.max_concurrent_image,
          }
        : {
            compress_output_dir: settings.compress_output_dir,
            max_concurrent_hw: settings.max_concurrent_hw,
            max_concurrent_sw: settings.max_concurrent_sw,
          };
      const updated = await api.updateConversionSettings(patch);
      setSettings(updated);
      setSavedSnapshot(settingsSnapshot(updated, kind));
      const refreshedInfo = await api.getSystemInfo(kind, 'compress');
      setSystemInfo(refreshedInfo);
      setNotice('输出与并发设置已保存。');
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setSavingSettings(false);
    }
  };

  const enqueue = async () => {
    if (!selectedPreset || files.length === 0 || enqueuing) return;
    setEnqueuing(true);
    setError('');
    setNotice('');
    try {
      const payloadOptions: ConversionOptions = {
        compression_level: options.level,
        prevent_bloat: options.preventBloat,
      };
      if (options.customRatio != null) {
        payloadOptions.compression_ratio = options.customRatio;
      }
      if (isImage) {
        if (options.maxSide != null) payloadOptions.max_side = options.maxSide;
        if (selectedPreset.supports_lossless && options.lossless) payloadOptions.lossless = true;
        payloadOptions.keep_metadata = options.keepMetadata;
        payloadOptions.keep_icc = options.keepIcc;
        const parsedKb = Number(options.targetSizeKb);
        if (options.targetSizeKb.trim() !== '' && Number.isFinite(parsedKb) && parsedKb > 0) {
          payloadOptions.target_size_kb = parsedKb;
        }
      } else {
        if (options.resolution != null) payloadOptions.resolution = options.resolution;
        payloadOptions.audio = options.audio;
        if (options.audio === 'aac') payloadOptions.audio_bitrate = options.audioBitrate;
        const parsedMb = Number(options.targetSizeMb);
        if (options.targetSizeMb.trim() !== '' && Number.isFinite(parsedMb) && parsedMb > 0) {
          payloadOptions.target_size_mb = parsedMb;
        }
      }

      const { jobs, errors: itemErrors } = await api.createConversionJobs(
        files.map((item) => item.path),
        selectedPreset.id,
        payloadOptions,
      );
      if (jobs.length > 0) {
        setFiles([]);
        setQueueRevision((rev) => rev + 1);
        setNotice(`已加入 ${jobs.length} 个${noun}压缩任务。`);
        window.setTimeout(() => {
          queueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
      }
      if (itemErrors.length > 0) {
        setError(itemErrors.map((e) => `${e.path.split('/').pop()}: ${e.error}`).join('；'));
      }
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setEnqueuing(false);
    }
  };

  const shortFfmpegVersion = useMemo(() => {
    const raw = systemInfo?.ffmpeg_version;
    if (!raw) return null;
    const match = raw.match(/ffmpeg version\s+([^\s]+)/i);
    return match ? `FFmpeg ${match[1]}` : raw.slice(0, 28);
  }, [systemInfo]);

  const hwReady = (systemInfo?.hardware_encoders?.length ?? 0) > 0;
  const enabledImageFormats = useMemo(() => {
    const caps = systemInfo?.image_capabilities;
    if (!caps) return [];
    const labels: Array<[string, string]> = [
      ['webp', 'WebP'],
      ['avif', 'AVIF'],
      ['heic', 'HEIC'],
    ];
    return labels.filter(([key]) => caps[key]).map(([, label]) => label);
  }, [systemInfo]);

  const canEnqueue = Boolean(selectedPreset && selectedPreset.available && files.length > 0 && !enqueuing);
  const activeLevelMeta = LEVEL_OPTIONS.find((item) => item.id === options.level) ?? LEVEL_OPTIONS[0];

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
                    正在检测环境…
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
        {/* 步骤 01：导入待压缩文件 */}
        <section className="panel flex flex-col p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="panel-icon"><UploadCloud /></div>
              <div>
                <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 01</div>
                <h2 className="text-base font-semibold tracking-tight text-slate-900">导入待压缩{noun}</h2>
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
                {files.map((file) => (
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
                            {file.image.frames > 1 && (
                              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-amber-600">动图（将保持原样）</span>
                            )}
                          </>
                        )}
                        {file.video && <span>{file.video.codec ?? '—'} {file.video.width ? `${file.video.width}×${file.video.height}` : ''}</span>}
                        {file.duration != null && <span>{formatDuration(file.duration)}</span>}
                        {file.size != null && <span>{formatSize(file.size)}</span>}
                        {file.video?.bitrate ? <span>{formatBitrate(file.video.bitrate)}</span> : null}
                      </div>
                    </div>
                    <button type="button" onClick={() => removeFile(file.path)} className="rounded p-1 text-slate-300 transition hover:bg-slate-100 hover:text-slate-600" aria-label="移除"><X className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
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
                <p className="mt-1 text-[11px] text-slate-400">可多选{noun}，或直接选择文件夹，原始文件不会被覆盖</p>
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

        {/* 步骤 02：画质保护档位 + 压缩预设 + 高级参数 */}
        <section className="panel flex flex-col p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="panel-icon"><Minimize2 /></div>
              <div>
                <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 02</div>
                <h2 className="text-base font-semibold tracking-tight text-slate-900">压缩方案与画质保护</h2>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
              <ShieldCheck className="h-3 w-3" />
              防膨胀保护已开启
            </span>
          </div>

          {/* 压缩强度档位 */}
          <div className="mb-4">
            <div className="mb-1.5 text-[11px] font-medium text-slate-500">画质档位</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {LEVEL_OPTIONS.map((item) => {
                const Icon = item.icon;
                const selected = options.level === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOptions((current) => ({ ...current, level: item.id, customRatio: null }))}
                    className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${selected ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-white/70 bg-white/40 hover:border-slate-300'}`}
                  >
                    <div className="mb-1 flex w-full items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800">
                        <Icon className={`h-3.5 w-3.5 ${selected ? 'text-accent-text' : 'text-slate-400'}`} />
                        {item.label}
                      </span>
                      {item.badge && (
                        <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700">
                          {item.badge}
                        </span>
                      )}
                    </div>
                    <p className="text-[10.5px] leading-4 text-slate-400">
                      {isImage ? item.imageDesc : item.videoDesc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 编码器 / 输出格式预设 */}
          <div className="mb-1.5 text-[11px] font-medium text-slate-500">
            {isImage ? '输出格式策略' : '编码器方案'}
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
                    <span className="text-[9px] font-medium uppercase tracking-wide text-slate-400">
                      {KIND_LABEL[preset.encoder_kind] ?? preset.encoder_kind}
                    </span>
                  </div>
                  <p className="text-[12px] font-semibold text-slate-800">{preset.label}</p>
                  <p className="mt-0.5 line-clamp-2 text-[10px] leading-3.5 text-slate-400">{preset.description}</p>
                </button>
              );
            })}
          </div>

          {/* 高级参数：默认折叠 */}
          <div className="mt-4 border-t border-slate-900/[0.06] pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((current) => !current)}
              aria-expanded={showAdvanced}
              className="flex w-full items-center justify-between pr-[11px] text-[11px] font-medium text-slate-500 transition hover:text-slate-800"
            >
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal className="h-3 w-3 text-slate-400" />
                高级参数与输出目录
                {settingsDirty && (
                  <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-600">设置未保存</span>
                )}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 animate-enter">
                <CompressionRatioSlider
                  value={options.customRatio ?? LEVEL_DEFAULT_RATIO[options.level]}
                  isCustom={options.customRatio != null}
                  disabled={
                    isImage
                      ? (selectedPreset?.supports_lossless && options.lossless) || options.targetSizeKb.trim() !== ''
                      : options.targetSizeMb.trim() !== ''
                  }
                  disabledHint={
                    isImage
                      ? selectedPreset?.supports_lossless && options.lossless
                        ? '已开启强制纯无损'
                        : options.targetSizeKb.trim() !== ''
                          ? '已设置目标体积上限（优先）'
                          : undefined
                      : options.targetSizeMb.trim() !== ''
                        ? '已设置目标体积上限（优先）'
                        : undefined
                  }
                  onChange={(ratio) => setOptions((current) => ({ ...current, customRatio: ratio }))}
                  onReset={() => setOptions((current) => ({ ...current, customRatio: null }))}
                />

                {isImage ? (
                  <>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                          <Scaling className="h-3 w-3 text-slate-400" />
                          最大边长（仅缩小不放大）
                        </label>
                        <select
                          value={options.maxSide == null ? '' : String(options.maxSide)}
                          onChange={(event) =>
                            setOptions((current) => ({
                              ...current,
                              maxSide: event.target.value === '' ? null : Number(event.target.value),
                            }))
                          }
                          className="select-field"
                        >
                          {MAX_SIDE_OPTIONS.map((option) => (
                            <option key={option.label} value={option.value == null ? '' : String(option.value)}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          目标体积上限（KB，可选）
                        </label>
                        <input
                          type="number"
                          min={20}
                          step={50}
                          placeholder="留空按画质档位压缩"
                          value={options.targetSizeKb}
                          onChange={(event) =>
                            setOptions((current) => ({ ...current, targetSizeKb: event.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-accent/50"
                        />
                      </div>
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
                            setSettings((current) => (current ? { ...current, max_concurrent_image: parsed } : current));
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      {selectedPreset?.supports_lossless && (
                        <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                          <input
                            type="checkbox"
                            checked={options.lossless}
                            onChange={(event) =>
                              setOptions((current) => ({ ...current, lossless: event.target.checked }))
                            }
                            className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                          />
                          强制纯无损（像素零损失）
                        </label>
                      )}
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                        <input
                          type="checkbox"
                          checked={options.keepIcc}
                          onChange={(event) =>
                            setOptions((current) => ({ ...current, keepIcc: event.target.checked }))
                          }
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                        />
                        保留 ICC 色彩配置（防广色域偏色）
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                        <input
                          type="checkbox"
                          checked={options.keepMetadata}
                          onChange={(event) =>
                            setOptions((current) => ({ ...current, keepMetadata: event.target.checked }))
                          }
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                        />
                        保留 EXIF 拍摄信息
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                        <input
                          type="checkbox"
                          checked={options.preventBloat}
                          onChange={(event) =>
                            setOptions((current) => ({ ...current, preventBloat: event.target.checked }))
                          }
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                        />
                        未变小时保留原文件
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                          <Scaling className="h-3 w-3 text-slate-400" />
                          分辨率上限（仅缩小不放大）
                        </label>
                        <select
                          value={options.resolution == null ? '' : String(options.resolution)}
                          onChange={(event) =>
                            setOptions((current) => ({
                              ...current,
                              resolution: event.target.value === '' ? null : Number(event.target.value),
                            }))
                          }
                          className="select-field"
                        >
                          {RESOLUTION_OPTIONS.map((option) => (
                            <option key={option.label} value={option.value == null ? '' : String(option.value)}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          目标体积上限（MB，可选）
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={5}
                          placeholder="留空按画质档位压缩"
                          value={options.targetSizeMb}
                          onChange={(event) =>
                            setOptions((current) => ({ ...current, targetSizeMb: event.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-accent/50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">音频策略</label>
                        <select
                          value={options.audio}
                          onChange={(event) =>
                            setOptions((current) => ({
                              ...current,
                              audio: event.target.value as LocalCompressOptions['audio'],
                            }))
                          }
                          className="select-field"
                        >
                          <option value="copy">直接复制（无损音质）</option>
                          <option value="aac">转 AAC（适度省空间）</option>
                          <option value="mute">去除音轨</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {options.audio === 'aac' && (
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">AAC 音质码率</label>
                          <select
                            value={options.audioBitrate}
                            onChange={(event) =>
                              setOptions((current) => ({ ...current, audioBitrate: Number(event.target.value) }))
                            }
                            className="select-field"
                          >
                            <option value={192}>192 kbps（高保真）</option>
                            <option value={128}>128 kbps（均衡）</option>
                            <option value={96}>96 kbps（轻量）</option>
                          </select>
                        </div>
                      )}
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">硬件并发（1–4）</label>
                        <input
                          type="number"
                          min={1}
                          max={4}
                          value={settings?.max_concurrent_hw ?? 2}
                          onChange={(event) => {
                            const raw = event.target.value;
                            const parsed = raw === '' ? 1 : Math.max(1, Math.min(4, Number(raw) || 1));
                            setSettings((current) => (current ? { ...current, max_concurrent_hw: parsed } : current));
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">软件并发（1–4）</label>
                        <input
                          type="number"
                          min={1}
                          max={4}
                          value={settings?.max_concurrent_sw ?? 1}
                          onChange={(event) => {
                            const raw = event.target.value;
                            const parsed = raw === '' ? 1 : Math.max(1, Math.min(4, Number(raw) || 1));
                            setSettings((current) => (current ? { ...current, max_concurrent_sw: parsed } : current));
                          }}
                          className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                        />
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-600">
                      <input
                        type="checkbox"
                        checked={options.preventBloat}
                        onChange={(event) =>
                          setOptions((current) => ({ ...current, preventBloat: event.target.checked }))
                        }
                        className="h-3.5 w-3.5 cursor-pointer rounded accent-accent"
                      />
                      防膨胀保护（若压缩后体积未减小，自动保留原始画质文件）
                    </label>
                  </>
                )}

                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                    <Folder className="h-3 w-3 text-slate-400" />
                    {isImage ? '图片压缩输出目录' : '视频压缩输出目录'}
                  </label>
                  <div className="flex items-stretch gap-1.5">
                    <input
                      type="text"
                      value={
                        isImage
                          ? (settings?.compress_image_output_dir ?? '')
                          : (settings?.compress_output_dir ?? '')
                      }
                      placeholder="可直接输入或选择目录"
                      onChange={(event) =>
                        setSettings((current) =>
                          current
                            ? isImage
                              ? { ...current, compress_image_output_dir: event.target.value }
                              : { ...current, compress_output_dir: event.target.value }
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

      {/* 批量入队条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/60 bg-white/70 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <Info className="h-3.5 w-3.5 text-slate-400" />
          <span className="flex items-center gap-1">
            已选
            <span className={`rounded-full px-2 py-0.5 text-[13px] font-bold tabular-nums leading-4 ${files.length > 0 ? 'bg-accent text-accent-on shadow-sm' : 'bg-slate-200/80 text-slate-500'}`}>
              {files.length}
            </span>
            个{noun}
          </span>
          <span className="text-slate-300">·</span>
          <span>
            {options.customRatio != null
              ? `手动压缩 ${options.customRatio}%`
              : `档位「${activeLevelMeta.label}」`}
          </span>
          <span className="text-slate-300">·</span>
          <span>方案「{selectedPreset?.label ?? '—'}」</span>
        </div>
        <button
          type="button"
          onClick={() => void enqueue()}
          disabled={!canEnqueue}
          className="primary-button flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-[13px] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {enqueuing ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          加入压缩队列
        </button>
      </div>

      <div ref={queueRef} className="scroll-mt-20">
        <JobQueue kind={kind} mode="compress" revision={queueRevision} />
      </div>
    </div>
  );
}
