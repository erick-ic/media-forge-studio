import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileVideo2,
  Info,
  LoaderCircle,
  RotateCcw,
  UploadCloud,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { formatSize } from '../lib/format';
import type { ScanSource, UploadResult } from '../types';

interface SourcePanelProps {
  disabled: boolean;
  onSourceChange: (source: ScanSource | null) => void;
}

export default function SourcePanel({ disabled, onSourceChange }: SourcePanelProps) {
  const [uploaded, setUploaded] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const importVideos = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.importNativeVideos();
      setUploaded(result);
      onSourceChange({ type: 'upload', upload_id: result.upload_id });
    } catch (reason) {
      const message = getErrorMessage(reason);
      setUploaded(null);
      if (message === '已取消选择') setNotice(message);
      else setError(message);
      onSourceChange(null);
    } finally {
      setBusy(false);
    }
  };

  const reselect = () => {
    setUploaded(null);
    setError('');
    setNotice('');
    onSourceChange(null);
    void importVideos();
  };

  return (
    <section className="panel flex h-full flex-col p-4 sm:p-5" aria-labelledby="source-title">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="panel-icon">
            <UploadCloud />
          </div>
          <div>
            <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 01</div>
            <h2 id="source-title" className="text-base font-semibold tracking-tight text-slate-900">上传视频</h2>
          </div>
        </div>
        {uploaded && (
          <button
            type="button"
            disabled={disabled || busy}
            onClick={reselect}
            className="panel-action"
          >
            <RotateCcw />
            重新选择
          </button>
        )}
      </div>

      {!uploaded ? (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void importVideos()}
          className={`flex min-h-[104px] w-full flex-1 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-4 py-4 text-center transition ${
            busy
              ? 'border-accent/40 bg-accent/5'
              : 'border-slate-300/70 bg-white/35 hover:border-accent/40 hover:bg-accent/5'
          } disabled:cursor-not-allowed disabled:opacity-50`}
        >
          {busy
            ? <LoaderCircle className="mb-1.5 h-5 w-5 animate-spin text-accent-text" />
            : <UploadCloud className="mb-1.5 h-5 w-5 text-slate-400" />}
          <p className="text-[13px] font-medium text-slate-700">{busy ? '正在导入所选视频…' : '点击选择多个视频'}</p>
        </button>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-2 text-[13px] font-medium text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            已导入 {uploaded.file_count} 个视频 · {formatSize(uploaded.total_size)}
          </div>
          <ul className="scrollbar-subtle mt-3 max-h-[240px] min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {uploaded.files.map((file, index) => (
              <li key={`${file.source_path ?? file.name}-${index}`} className="flex shrink-0 items-center gap-2 text-xs text-slate-500">
                <FileVideo2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="min-w-0 flex-1 truncate" title={file.source_path ?? file.name}>{file.name}</span>
                <span className="shrink-0 tabular-nums">{formatSize(file.size)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notice && (
        <div role="status" aria-live="polite" className="mt-2.5 flex items-center gap-2 rounded-lg bg-slate-100/90 px-3 py-2 text-xs text-slate-600 animate-enter">
          <Info className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="关闭提示" className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {error && <p role="alert" className="mt-2.5 rounded-lg bg-red-50 px-3 py-2 text-xs leading-5 text-red-600 animate-enter">{error}</p>}
    </section>
  );
}
