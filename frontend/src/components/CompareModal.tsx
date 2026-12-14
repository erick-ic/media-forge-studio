import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Columns2,
  Film,
  Image as ImageIcon,
  MoveHorizontal,
  Pause,
  Play,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { conversionPreviewPath } from '../lib/api';
import { formatDuration, formatSize } from '../lib/format';
import type { ConversionJob } from '../types';

interface CompareModalProps {
  job: ConversionJob;
  onClose: () => void;
}

type ImageViewMode = 'split' | 'side';
type VideoViewMode = 'sync' | 'frame';
type ZoomLevel = 'fit' | 1 | 2;

function fileName(path: string) {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function ImageSplitCompare({
  sourceUrl,
  outputUrl,
  sourceLabel,
  outputLabel,
  zoom,
}: {
  sourceUrl: string;
  outputUrl: string;
  sourceLabel: string;
  outputLabel: string;
  zoom: ZoomLevel;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState(50);
  const [dragging, setDragging] = useState(false);

  const updateSplit = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(2, Math.min(98, next)));
  };

  const sizeClass =
    zoom === 'fit'
      ? 'max-h-[68vh] max-w-full object-contain'
      : zoom === 1
        ? 'max-w-none'
        : 'max-w-none';

  return (
    <div className="scrollbar-subtle flex max-h-[70vh] items-center justify-center overflow-auto rounded-2xl bg-slate-950/[0.04] p-3">
      <div
        ref={containerRef}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
          updateSplit(event.clientX);
        }}
        onPointerMove={(event) => {
          if (dragging) updateSplit(event.clientX);
        }}
        onPointerUp={(event) => {
          if (dragging) {
            event.currentTarget.releasePointerCapture(event.pointerId);
            setDragging(false);
          }
        }}
        className="relative inline-block select-none overflow-hidden rounded-xl border border-slate-200/80 bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#ffffff_0%_50%)] bg-[length:16px_16px] shadow-sm cursor-ew-resize"
        style={zoom === 2 ? { transform: 'scale(2)', transformOrigin: 'top left' } : undefined}
      >
        {/* 底层：压缩后（右侧露出） */}
        <img
          src={outputUrl}
          alt="压缩后"
          draggable={false}
          className={`block ${sizeClass}`}
        />
        {/* 顶层：原图（左侧通过 clip-path 裁切露出） */}
        <img
          src={sourceUrl}
          alt="原图"
          draggable={false}
          className={`pointer-events-none absolute inset-0 h-full w-full ${sizeClass}`}
          style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
        />

        {/* 分割线与手柄 */}
        <div
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_0_1px_rgba(15,23,42,0.22)]"
          style={{ left: `${splitPct}%` }}
        >
          <div className="absolute left-1/2 top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/80 bg-slate-900/80 text-white shadow-md backdrop-blur">
            <MoveHorizontal className="h-3.5 w-3.5" />
          </div>
        </div>

        {/* 左右角标 */}
        <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-full bg-slate-900/75 px-2.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
          {sourceLabel}
        </span>
        <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-full bg-emerald-600/85 px-2.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
          {outputLabel}
        </span>
      </div>
    </div>
  );
}

export default function CompareModal({ job, onClose }: CompareModalProps) {
  const isImage = (job.media_kind ?? 'video') === 'image';
  const [imageMode, setImageMode] = useState<ImageViewMode>('split');
  const [videoMode, setVideoMode] = useState<VideoViewMode>('sync');
  const [zoom, setZoom] = useState<ZoomLevel>('fit');
  const [videoDecodeFailed, setVideoDecodeFailed] = useState(false);

  // 同步视频播放状态
  const srcVideoRef = useRef<HTMLVideoElement>(null);
  const outVideoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(job.duration_sec ?? 0);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const sourceSize = job.source_size;
  const outputSize = job.output_size;
  const deltaPct =
    sourceSize != null && outputSize != null && sourceSize > 0
      ? Math.round(((outputSize - sourceSize) / sourceSize) * 100)
      : null;

  const sourceLabel = `原${isImage ? '图' : '视频'}${sourceSize != null ? ` · ${formatSize(sourceSize)}` : ''}`;
  const outputLabel = `压缩后${outputSize != null ? ` · ${formatSize(outputSize)}` : ''}${
    deltaPct != null && deltaPct < 0 ? ` (${deltaPct}%)` : ''
  }`;

  const sourceImageUrl = conversionPreviewPath(job.id, 'source', !isImage);
  const outputImageUrl = conversionPreviewPath(job.id, 'output', !isImage);
  const sourceVideoUrl = conversionPreviewPath(job.id, 'source', false);
  const outputVideoUrl = conversionPreviewPath(job.id, 'output', false);

  const togglePlay = () => {
    const v1 = srcVideoRef.current;
    const v2 = outVideoRef.current;
    if (!v1 || !v2) return;
    if (playing) {
      v1.pause();
      v2.pause();
      setPlaying(false);
    } else {
      v2.currentTime = v1.currentTime;
      void Promise.allSettled([v1.play(), v2.play()]);
      setPlaying(true);
    }
  };

  const seekBoth = (time: number) => {
    const v1 = srcVideoRef.current;
    const v2 = outVideoRef.current;
    setCurrentTime(time);
    if (v1) v1.currentTime = time;
    if (v2) v2.currentTime = time;
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm animate-enter"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-modal-title"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/75 bg-white/95 p-4 shadow-2xl backdrop-blur-xl sm:p-5"
        onClick={(event) => event.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="compare-modal-title" className="truncate text-[15px] font-semibold tracking-tight text-slate-900">
                {fileName(job.source_path)}
              </h3>
              {sourceSize != null && outputSize != null && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  {formatSize(sourceSize)} → {formatSize(outputSize)}
                </span>
              )}
              {deltaPct != null && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                    deltaPct < 0 ? 'bg-emerald-50 text-emerald-700' : deltaPct > 0 ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {deltaPct < 0 ? `缩小 ${Math.abs(deltaPct)}%` : deltaPct > 0 ? `增大 ${deltaPct}%` : '体积持平'}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isImage ? (
              <>
                <div className="flex items-center rounded-full border border-slate-200/80 bg-white p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setImageMode('split')}
                    className={`flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition ${
                      imageMode === 'split' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    滑动分屏
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageMode('side')}
                    className={`flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition ${
                      imageMode === 'side' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <Columns2 className="h-3 w-3" />
                    并排对比
                  </button>
                </div>

                {imageMode === 'split' && (
                  <div className="flex items-center rounded-full border border-slate-200/80 bg-white p-0.5 text-[11px]">
                    {(['fit', 1, 2] as const).map((level) => (
                      <button
                        key={String(level)}
                        type="button"
                        onClick={() => setZoom(level)}
                        className={`flex items-center gap-0.5 rounded-full px-2 py-1 font-medium transition ${
                          zoom === level ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        {level === 'fit' ? (
                          <>
                            <ZoomOut className="h-3 w-3" />
                            适配
                          </>
                        ) : level === 1 ? (
                          '100%'
                        ) : (
                          <>
                            <ZoomIn className="h-3 w-3" />
                            200%
                          </>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center rounded-full border border-slate-200/80 bg-white p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setVideoDecodeFailed(false);
                    setVideoMode('sync');
                  }}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition ${
                    videoMode === 'sync' && !videoDecodeFailed ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <Film className="h-3 w-3" />
                  同步播放
                </button>
                <button
                  type="button"
                  onClick={() => setVideoMode('frame')}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition ${
                    videoMode === 'frame' || videoDecodeFailed ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <ImageIcon className="h-3 w-3" />
                  关键帧分屏
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭预览"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200/80 bg-white text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 主体对比区 */}
        {isImage ? (
          imageMode === 'split' ? (
            <ImageSplitCompare
              sourceUrl={sourceImageUrl}
              outputUrl={outputImageUrl}
              sourceLabel={sourceLabel}
              outputLabel={outputLabel}
              zoom={zoom}
            />
          ) : (
            <div className="grid max-h-[70vh] grid-cols-1 gap-3 overflow-auto sm:grid-cols-2">
              <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-slate-950/[0.03]">
                <div className="flex items-center justify-between border-b border-slate-200/60 bg-white/80 px-3 py-1.5 text-[11px] font-medium text-slate-700">
                  <span>{sourceLabel}</span>
                </div>
                <div className="flex flex-1 items-center justify-center p-2">
                  <img src={sourceImageUrl} alt="原图" className="max-h-[60vh] max-w-full rounded-lg object-contain" />
                </div>
              </div>
              <div className="flex flex-col overflow-hidden rounded-2xl border border-emerald-200/80 bg-slate-950/[0.03]">
                <div className="flex items-center justify-between border-b border-emerald-200/60 bg-emerald-50/70 px-3 py-1.5 text-[11px] font-medium text-emerald-800">
                  <span>{outputLabel}</span>
                </div>
                <div className="flex flex-1 items-center justify-center p-2">
                  <img src={outputImageUrl} alt="压缩后" className="max-h-[60vh] max-w-full rounded-lg object-contain" />
                </div>
              </div>
            </div>
          )
        ) : videoMode === 'frame' || videoDecodeFailed ? (
          <div className="space-y-2">
            {videoDecodeFailed && (
              <p className="text-[11px] text-amber-600">
                浏览器不支持直接解码该视频容器/编码，已自动切换为中间关键帧无损分屏对比。
              </p>
            )}
            <ImageSplitCompare
              sourceUrl={sourceImageUrl}
              outputUrl={outputImageUrl}
              sourceLabel={`${sourceLabel}（中间帧）`}
              outputLabel={`${outputLabel}（中间帧）`}
              zoom="fit"
            />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-slate-950">
                <div className="flex items-center justify-between bg-slate-900/90 px-3 py-1.5 text-[11px] font-medium text-slate-200">
                  <span>{sourceLabel}</span>
                </div>
                <video
                  ref={srcVideoRef}
                  src={sourceVideoUrl}
                  muted
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={(event) => {
                    const d = event.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                  onEnded={() => setPlaying(false)}
                  onError={() => setVideoDecodeFailed(true)}
                  className="aspect-video w-full bg-black object-contain"
                />
              </div>
              <div className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-slate-950">
                <div className="flex items-center justify-between bg-emerald-950/90 px-3 py-1.5 text-[11px] font-medium text-emerald-200">
                  <span>{outputLabel}</span>
                </div>
                <video
                  ref={outVideoRef}
                  src={outputVideoUrl}
                  muted
                  playsInline
                  preload="metadata"
                  onError={() => setVideoDecodeFailed(true)}
                  className="aspect-video w-full bg-black object-contain"
                />
              </div>
            </div>

            {/* 同步播放控制条 */}
            <div className="flex items-center gap-3 rounded-2xl border border-slate-200/70 bg-slate-50/90 px-3.5 py-2">
              <button
                type="button"
                onClick={togglePlay}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition hover:bg-slate-800"
                aria-label={playing ? '暂停' : '同步播放'}
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
              </button>
              <span className="w-12 shrink-0 text-[11px] tabular-nums text-slate-500">
                {formatDuration(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.05}
                value={Math.min(currentTime, duration || 1)}
                onChange={(event) => seekBoth(Number(event.target.value))}
                className="h-1.5 flex-1 cursor-pointer accent-accent"
                aria-label="同步进度"
              />
              <span className="w-12 shrink-0 text-right text-[11px] tabular-nums text-slate-500">
                {formatDuration(duration)}
              </span>
            </div>
          </div>
        )}

        <p className="mt-3 text-center text-[11px] text-slate-400">
          {isImage
            ? imageMode === 'split'
              ? '拖动中间手柄左右对比画质细节 · 可切换 100% / 200% 放大查看 · 按 Esc 关闭'
              : '左右并排查看原图与压缩结果 · 按 Esc 关闭'
            : videoMode === 'frame' || videoDecodeFailed
              ? '拖动中间手柄对比同时间点关键帧画质 · 按 Esc 关闭'
              : '点击播放同步对比原视频与压缩后画面（静音） · 也可切至「关键帧分屏」逐像素细看'}
        </p>
      </div>
    </div>,
    document.body,
  );
}
