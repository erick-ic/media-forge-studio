import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  FileVideo2,
  Folder,
  FolderOpen,
  Info,
  LoaderCircle,
  Music,
  Play,
  Repeat,
  Scaling,
  SlidersHorizontal,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { formatBitrate, formatDuration, formatSize } from '../lib/format';
import type {
  ConversionOptions,
  ConversionPreset,
  ConversionSettings,
  MediaProbe,
  SystemInfo,
} from '../types';
import JobQueue from './JobQueue';

const KIND_ICON: Record<string, typeof Cpu> = {
  remux: Repeat,
  hw: Zap,
  sw: Cpu,
  audio: Music,
};

const KIND_LABEL: Record<string, string> = {
  remux: '无损换壳',
  hw: '硬件编码',
  sw: '软件编码',
  audio: '音频提取',
};

const RESOLUTION_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '原始分辨率' },
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
  { value: 1440, label: '1440p' },
  { value: 2160, label: '4K (2160p)' },
];

interface OptionsInput {
  resolution: number | null;
  quality: number;
  audio: 'copy' | 'aac' | 'mute';
  start: number | null;
  end: number | null;
}

function buildOptions(local: OptionsInput): ConversionOptions {
  const options: ConversionOptions = {};
  if (local.resolution != null) options.resolution = local.resolution;
  if (local.quality != null) options.quality = local.quality;
  if (local.audio) options.audio = local.audio;
  if (local.start != null && Number.isFinite(local.start) && local.start > 0) options.start = local.start;
  if (local.end != null && Number.isFinite(local.end) && local.end > 0) options.end = local.end;
  return options;
}

interface LocalOptions {
  resolution: number | null;
  quality: number;
  audio: 'copy' | 'aac' | 'mute';
  start: string;
  end: string;
}

const DEFAULT_OPTIONS: LocalOptions = {
  resolution: null,
  quality: 80,
  audio: 'copy',
  start: '',
  end: '',
};

const CONVERT_STATE_STORAGE_KEY = 'media-forge:convert-state';

// 仅对输出设置做快照，用于判断是否有未保存的修改
function settingsSnapshot(value: ConversionSettings): string {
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
function readStoredConvertState(): StoredConvertState | null {
  try {
    const raw = localStorage.getItem(CONVERT_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredConvertState>;
    return {
      presetId: typeof parsed.presetId === 'string' ? parsed.presetId : '',
      options: { ...DEFAULT_OPTIONS, ...(parsed.options ?? {}) },
    };
  } catch {
    return null;
  }
}

// 依据文件编码与容器推荐预设：纯音频→提取音频；可无损换壳→换壳；其余优先硬件 H.264
function recommendPresetId(file: MediaProbe, presets: ConversionPreset[]): string | null {
  const isAvailable = (id: string) => presets.some((preset) => preset.id === id && preset.available);
  if (!file.video) return isAvailable('audio_extract') ? 'audio_extract' : null;
  if (file.remux_eligible && isAvailable('remux')) return 'remux';
  if (isAvailable('mp4_h264_hw')) return 'mp4_h264_hw';
  if (isAvailable('mp4_h264_sw')) return 'mp4_h264_sw';
  return null;
}

export default function ConvertPanel() {
  const [restored] = useState(readStoredConvertState);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [presets, setPresets] = useState<ConversionPreset[]>([]);
  const [settings, setSettings] = useState<ConversionSettings | null>(null);
  const [presetId, setPresetId] = useState<string>(restored?.presetId ?? '');
  const [options, setOptions] = useState<LocalOptions>(restored?.options ?? DEFAULT_OPTIONS);
  const [files, setFiles] = useState<MediaProbe[]>([]);
  const [queueRevision, setQueueRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [enqueuing, setEnqueuing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [selectingOutputDir, setSelectingOutputDir] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [envLoading, setEnvLoading] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<HTMLDivElement>(null);

  // 初始化：加载环境信息、预设、设置。
  useEffect(() => {
    let disposed = false;
    setEnvLoading(true);
    (async () => {
      try {
        const [info, presetResult, settingResult] = await Promise.all([
          api.getSystemInfo(),
          api.getConversionPresets(),
          api.getConversionSettings(),
        ]);
        if (disposed) return;
        setSystemInfo(info);
        setPresets(presetResult.presets);
        setSettings(settingResult);
        setSavedSnapshot(settingsSnapshot(settingResult));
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
  }, [restored]);

  useEffect(() => {
    try {
      localStorage.setItem(CONVERT_STATE_STORAGE_KEY, JSON.stringify({ presetId, options }));
    } catch {
      // 隐私模式下存储失败不影响使用
    }
  }, [presetId, options]);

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
  const mergeFiles = (incoming: MediaProbe[]): string | null => {
    const map = new Map<string, MediaProbe>();
    [...files, ...incoming].forEach((file) => map.set(file.path, file));
    const merged = Array.from(map.values());
    setFiles(merged);

    const counts = new Map<string, number>();
    merged.forEach((file) => {
      const id = recommendPresetId(file, presets);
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
    setError('');
    try {
      const result = await api.importNativeForConversion();
      const hint = mergeFiles(result.files);
      if (result.files.length > 0) setNotice(hint ?? `已导入 ${result.files.length} 个文件（零拷贝，仅读取原路径）。`);
    } catch (reason) {
      const message = getErrorMessage(reason);
      if (message !== '已取消选择') setError(`导入失败：${message}`);
    } finally {
      setImporting(false);
    }
  };

  const onFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImporting(true);
    setError('');
    try {
      const result = await api.uploadForConversion(Array.from(fileList));
      const hint = mergeFiles(result.files);
      setNotice(hint ?? `已上传 ${result.files.length} 个文件到临时目录。`);
    } catch (reason) {
      setError(`上传失败：${getErrorMessage(reason)}`);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeFile = (path: string) => {
    setFiles((current) => current.filter((file) => file.path !== path));
  };

  const clearFiles = () => setFiles([]);

  const enqueue = async () => {
    if (files.length === 0 || !selectedPreset || enqueuing) return;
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
    setEnqueuing(true);
    setError('');
    try {
      const result = await api.createConversionJobs(
        files.map((file) => file.path),
        selectedPreset.id,
        buildOptions({
          resolution: options.resolution,
          quality: options.quality,
          audio: options.audio,
          start: startNum,
          end: endNum,
        }),
      );
      if (result.jobs.length > 0) {
        clearFiles();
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
      const next = await api.updateConversionSettings({
        output_dir: settings.output_dir,
        max_concurrent_hw: settings.max_concurrent_hw,
        max_concurrent_sw: settings.max_concurrent_sw,
      });
      setSettings(next);
      setSavedSnapshot(settingsSnapshot(next));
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
      setSettings((current) => current ? { ...current, output_dir: path } : current);
    } catch (reason) {
      const message = getErrorMessage(reason);
      if (message !== '已取消选择') setError(`选择输出目录失败：${message}`);
    } finally {
      setSelectingOutputDir(false);
    }
  };

  const hwReady = (systemInfo?.hardware_encoders.length ?? 0) > 0;
  // 无损换壳只是复制编码流：源编码 macOS 无法解码时会产出打不开的文件，直接拦截
  const remuxBlocked = selectedPreset?.encoder_kind === 'remux' && files.some((file) => !file.remux_eligible);
  const canEnqueue = files.length > 0 && selectedPreset !== null && selectedPreset.available && !enqueuing && !remuxBlocked;
  const settingsDirty = settings !== null && settingsSnapshot(settings) !== savedSnapshot;

  return (
    <div className="space-y-4">
      {/* 环境状态条 */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/70 px-2.5 py-1 text-slate-600">
          {envLoading ? (
            <>
              <LoaderCircle className="h-3 w-3 animate-spin text-slate-400" />
              正在检测环境…
            </>
          ) : (
            <>
              <span className={`h-1.5 w-1.5 rounded-full ${systemInfo?.ffmpeg_version ? 'bg-emerald-500' : 'bg-red-400'}`} />
              {systemInfo?.ffmpeg_version ? `ffmpeg ${systemInfo.ffmpeg_version}` : '未检测到 ffmpeg'}
            </>
          )}
        </span>
        <span className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 ${hwReady ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
          {hwReady ? `硬件加速就绪（${systemInfo!.hardware_encoders.length} 个编码器）` : '未检测到硬件编码器，将使用软件编码'}
        </span>
        {systemInfo?.disk_free_bytes != null && systemInfo?.disk_total_bytes != null && (
          <span className="rounded-full bg-white/70 px-2.5 py-1 text-slate-500">
            磁盘剩余 {formatSize(systemInfo.disk_free_bytes)}
          </span>
        )}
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
                <h2 className="text-base font-semibold tracking-tight text-slate-900">选择视频</h2>
              </div>
            </div>
            {files.length > 0 && (
              <button type="button" onClick={clearFiles} className="text-[11px] text-slate-400 transition hover:text-slate-700">清空</button>
            )}
          </div>

          <div
            onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={(event) => {
              // 仅当指针真正离开容器时取消高亮，避免进入子元素时反复闪烁
              if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              void onFilesSelected(event.dataTransfer.files);
            }}
            className={`relative mb-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-6 text-center transition ${dragOver ? 'border-accent bg-accent/5' : 'border-slate-300/70 bg-white/35 hover:border-accent/40 hover:bg-accent/5'}`}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            role="button"
            tabIndex={0}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*"
              className="hidden"
              onChange={(event) => void onFilesSelected(event.target.files)}
            />
            {importing ? <LoaderCircle className="mb-1.5 h-5 w-5 animate-spin text-accent-text" /> : <UploadCloud className="mb-1.5 h-5 w-5 text-slate-400" />}
            <p className="text-[13px] font-medium text-slate-700">{importing ? '正在导入…' : '拖拽视频到此处，或点击上传'}</p>
            <p className="mt-1 text-[11px] text-slate-400">上传的文件会复制到临时目录；也可使用下方「选择文件」零拷贝导入。</p>
          </div>

          <button
            type="button"
            onClick={() => void importNative()}
            disabled={importing}
            className="primary-button mb-4 flex w-full items-center justify-center gap-2 rounded-lg disabled:opacity-60"
          >
            <FolderOpen className="h-4 w-4 shrink-0" />
            选择文件（不复制）
          </button>

          {files.length > 0 ? (
            <ul className="scrollbar-subtle max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
              {files.map((file) => (
                  <li key={file.path} className="flex items-start gap-2 rounded-xl bg-white/50 px-3 py-2">
                    <FileVideo2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-medium text-slate-700" title={file.path}>{file.name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-400">
                        <span>{file.container ?? '—'}</span>
                        {file.video && <span>{file.video.codec ?? '—'} {file.video.width ? `${file.video.width}×${file.video.height}` : ''}</span>}
                        {file.duration != null && <span>{formatDuration(file.duration)}</span>}
                        {file.size != null && <span>{formatSize(file.size)}</span>}
                        {file.video?.bitrate ? <span>{formatBitrate(file.video.bitrate)}</span> : null}
                        {file.remux_eligible && (
                          <span className="flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-emerald-600">
                            <Repeat className="h-2.5 w-2.5" /> 无损换壳
                          </span>
                        )}
                      </div>
                    </div>
                    <button type="button" onClick={() => removeFile(file.path)} className="rounded p-1 text-slate-300 transition hover:bg-slate-100 hover:text-slate-600" aria-label="移除"><X className="h-3.5 w-3.5" /></button>
                  </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center py-6 text-center">
              <FileVideo2 className="mb-1.5 h-5 w-5 text-slate-300" />
              <p className="text-[12px] text-slate-400">尚未选择文件</p>
            </div>
          )}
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
                  title={!preset.available ? '本机未检测到所需硬件编码器' : preset.description}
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
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 animate-enter">
                {selectedPreset && selectedPreset.encoder_kind !== 'remux' && selectedPreset.encoder_kind !== 'audio' && (
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="text-[11px] font-medium text-slate-500">质量</label>
                      <span className="text-[11px] tabular-nums text-slate-400">{options.quality}</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={100}
                      value={options.quality}
                      onChange={(event) => setOptions((current) => ({ ...current, quality: Number(event.target.value) }))}
                      className="w-full accent-slate-900"
                    />
                  </div>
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
                      onChange={(event) => setSettings((current) => current ? { ...current, max_concurrent_hw: Number(event.target.value) } : current)}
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
                      onChange={(event) => setSettings((current) => current ? { ...current, max_concurrent_sw: Number(event.target.value) } : current)}
                      className="w-full rounded-lg border border-slate-200/80 bg-white/70 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-accent/50"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                    <Folder className="h-3 w-3 text-slate-400" />
                    输出目录
                  </label>
                  <div className="flex items-stretch gap-1.5">
                    <input
                      type="text"
                      value={settings?.output_dir ?? ''}
                      placeholder="可直接输入或选择目录"
                      onChange={(event) => setSettings((current) => current ? { ...current, output_dir: event.target.value } : current)}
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
            个文件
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
        <JobQueue revision={queueRevision} />
      </div>
    </div>
  );
}
