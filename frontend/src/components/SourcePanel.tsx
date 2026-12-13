import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileImage,
  FileVideo2,
  Info,
  LoaderCircle,
  RotateCcw,
  UploadCloud,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { formatSize } from '../lib/format';
import type { MediaKind, ScanSource, UploadProgress, UploadResult } from '../types';

interface SourcePanelProps {
  kind: MediaKind;
  disabled: boolean;
  removedFiles: Set<string>;
  onSourceChange: (source: ScanSource | null) => void;
  onBusyChange?: (busy: boolean) => void;
}

export default function SourcePanel({ kind, disabled, removedFiles, onSourceChange, onBusyChange }: SourcePanelProps) {
  const noun = kind === 'image' ? '图片' : '视频';
  const FileIcon = kind === 'image' ? FileImage : FileVideo2;
  const [uploaded, setUploaded] = useState<UploadResult | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const eventsRef = useRef<EventSource | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      eventsRef.current?.close();
      eventsRef.current = null;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const importFiles = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    setProgress(null);
    const uploadId = crypto.randomUUID().replace(/-/g, '');
    eventsRef.current?.close();
    const events = new EventSource(api.uploadEventsPath(uploadId));
    eventsRef.current = events;
    events.addEventListener('progress', (event) => {
      if (!mountedRef.current) return;
      try {
        setProgress(JSON.parse((event as MessageEvent<string>).data) as UploadProgress);
      } catch {
        // 忽略单条格式错误的事件，保留后续进度更新。
      }
    });
    events.addEventListener('complete', () => events.close());
    try {
      const result = await api.importNative(uploadId, kind);
      if (!mountedRef.current) return;
      setUploaded(result);
      onSourceChange({ type: 'upload', upload_id: result.upload_id });
    } catch (reason) {
      if (!mountedRef.current) return;
      const message = getErrorMessage(reason);
      setUploaded(null);
      if (message === '已取消选择') setNotice(message);
      else setError(message);
      onSourceChange(null);
    } finally {
      events.close();
      if (eventsRef.current === events) eventsRef.current = null;
      if (mountedRef.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  };

  const reselect = () => {
    setUploaded(null);
    setError('');
    setNotice('');
    onSourceChange(null);
    void importFiles();
  };

  const visibleFiles = uploaded
    ? uploaded.files.filter((file) => (
        !removedFiles.has(file.name)
        && !(file.source_path !== null && removedFiles.has(file.source_path))
      ))
    : [];
  const visibleSize = visibleFiles.reduce((total, file) => total + file.size, 0);
  const copying = progress?.status === 'copying';
  const copiedBytes = progress?.copied_bytes ?? 0;
  const totalBytes = progress?.total_bytes ?? 0;
  const percent = totalBytes > 0 ? Math.min(100, Math.round((copiedBytes / totalBytes) * 100)) : 0;

  return (
    <section className="panel relative flex flex-col p-4 sm:p-5" aria-labelledby="source-title">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="panel-icon">
            <UploadCloud />
          </div>
          <div>
            <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 01</div>
            <h2 id="source-title" className="text-base font-semibold tracking-tight text-slate-900">导入{noun}</h2>
          </div>
        </div>
      </div>

      <div className="relative mb-4 flex min-h-0 flex-1 flex-col">
        {uploaded ? (
          <>
            <div className="flex shrink-0 items-center gap-2 text-[13px] font-medium text-emerald-900">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              已导入 {visibleFiles.length} 个{noun} · {formatSize(visibleSize)}
            </div>
            <ul className="scrollbar-subtle mt-3 max-h-[220px] min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
              {visibleFiles.map((file, index) => (
                <li key={`${file.source_path ?? file.name}-${index}`} className="flex shrink-0 items-center gap-2 text-xs text-slate-500">
                  <FileIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate" title={file.source_path ?? file.name}>{file.name}</span>
                  <span className="shrink-0 tabular-nums">{formatSize(file.size)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => void importFiles()}
            className="flex min-h-0 w-full flex-1 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300/70 bg-white/35 px-4 py-4 text-center transition hover:border-accent/40 hover:bg-accent/5 disabled:cursor-not-allowed disabled:hover:border-slate-300/70 disabled:hover:bg-white/35"
          >
            {copying
              ? <LoaderCircle className="mb-1.5 h-5 w-5 animate-spin text-accent-text" />
              : <UploadCloud className="mb-1.5 h-5 w-5 text-slate-400" />}
            <p className="text-[13px] font-medium text-slate-700">{copying ? `正在导入${noun}` : `尚未导入${noun}`}</p>
            {copying && progress?.current_file ? (
              <p className="mt-1 w-full truncate text-[11px] text-slate-400" title={progress.current_file}>{progress.current_file}</p>
            ) : !copying && (
              <p className="mt-1 text-[11px] text-slate-400">可多选{noun}，或直接选择文件夹</p>
            )}
          </button>
        )}

        {(notice || error) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 space-y-2">
            {notice && (
              <div role="status" aria-live="polite" className="pointer-events-auto flex items-center gap-2 rounded-lg bg-slate-100/95 px-3 py-2 text-xs text-slate-600 shadow-sm animate-enter">
                <Info className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="flex-1">{notice}</span>
                <button type="button" onClick={() => setNotice('')} aria-label="关闭提示" className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>
              </div>
            )}
            {error && <p role="alert" className="pointer-events-auto rounded-lg bg-red-50/95 px-3 py-2 text-xs leading-5 text-red-600 shadow-sm animate-enter">{error}</p>}
          </div>
        )}
      </div>

      <div className="mt-auto border-t border-white/60 pt-3.5 shrink-0">
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => (uploaded ? reselect() : void importFiles())}
          aria-label={copying
            ? `正在导入 ${progress?.copied_files ?? 0} / ${progress?.total_files ?? 0} 个${noun}`
            : uploaded ? `重新导入${noun}` : `导入${noun}或文件夹`}
          className="primary-button relative w-full overflow-hidden rounded-lg"
        >
          {copying && (
            <span
              className="pointer-events-none absolute inset-y-0 left-0 bg-white/25 transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          )}
          <span className="relative flex min-w-0 items-center justify-center gap-2">
            {busy
              ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />
              : uploaded
                ? <RotateCcw className="h-4 w-4 shrink-0" />
                : <UploadCloud className="h-4 w-4 shrink-0" />}
            <span className="truncate">
              {copying
                ? `正在导入 ${progress?.copied_files ?? 0} / ${progress?.total_files ?? 0} 个${noun} · ${percent}%`
                : uploaded ? '重新导入' : `导入${noun}`}
            </span>
          </span>
        </button>
      </div>
    </section>
  );
}
