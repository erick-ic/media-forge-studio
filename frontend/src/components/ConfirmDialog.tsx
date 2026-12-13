import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Eraser, LoaderCircle, Square, Trash2, X } from 'lucide-react';

interface ConfirmDialogProps {
  mode: 'cleanup' | 'stop' | 'cache' | 'delete' | 'clearRecords';
  count?: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

const COPY = {
  cleanup: {
    title: '确认移入回收站',
    effect: '将选中的原始文件移入系统回收站，并直接删除上传目录中的检验副本；原始文件可通过系统文件管理器恢复。',
    footnote: '每个重复组至少保留一个文件。',
    confirmLabel: '移入回收站',
    busyLabel: '正在处理…',
  },
  stop: {
    title: '停止扫描并清理缓存？',
    effect: '将停止当前扫描，并删除本批次已上传的文件副本、预览和扫描记录。原始文件不会受到影响。',
    footnote: '停止后需要重新上传文件。',
    confirmLabel: '停止并清理',
    busyLabel: '正在停止…',
  },
  cache: {
    title: '清理应用缓存？',
    effect: '将删除上传副本、缩略图、扫描记录、转换临时文件，以及项目内的 Python、测试和构建工具缓存。',
    footnote: '不会删除原始文件、转换输出目录中的文件、源码、依赖或生产构建文件。',
    confirmLabel: '清理缓存',
    busyLabel: '正在清理…',
  },
  delete: {
    title: '删除该转换任务？',
    effect: '将从任务队列中移除该记录，并删除已生成的输出文件；原始视频不会被删除。',
    footnote: '如需保留转换结果，请先在 Finder 中确认后再删除。',
    confirmLabel: '删除任务',
    busyLabel: '正在删除…',
  },
  clearRecords: {
    title: '清除任务记录？',
    effect: '将移除列表中已结束的任务记录，已转换的文件会保留在输出目录中。',
    footnote: '进行中的任务不会被清除。',
    confirmLabel: '清除记录',
    busyLabel: '正在清除…',
  },
} as const;

export default function ConfirmDialog({ mode, count = 0, busy, onCancel, onConfirm }: ConfirmDialogProps) {
  const stopping = mode === 'stop';
  const clearingCache = mode === 'cache';
  const deleting = mode === 'delete';
  const clearingRecords = mode === 'clearRecords';
  const destructive = stopping || clearingCache || deleting;
  const content = COPY[mode];

  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // 打开时把焦点移入对话框，关闭时归还给触发元素
  useEffect(() => {
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const container = dialogRef.current;
    const focusable = container?.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (focusable ?? container)?.focus();
    return () => {
      restoreFocusRef.current?.focus();
    };
  }, []);

  // 焦点陷阱：Tab 在对话框内循环，Escape 关闭
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onCancel();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !container.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !container.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  // 通过 Portal 挂到 body，避免被父级 backdrop-filter 创建的包含块限制定位
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-[3px]"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-effect"
        ref={dialogRef}
        tabIndex={-1}
        className="relative w-full max-w-sm rounded-2xl border border-white/70 bg-white/80 p-6 text-center shadow-2xl backdrop-blur-2xl animate-enter"
      >
        <button
          type="button"
          className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          onClick={onCancel}
          disabled={busy}
          aria-label="关闭确认窗口"
        >
          <X className="h-4 w-4" />
        </button>

        <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-2xl ${destructive ? 'bg-red-50 text-red-600' : 'bg-accent/10 text-accent-text'}`}>
          {stopping ? <Square className="h-5 w-5 fill-current" /> : clearingCache || clearingRecords ? <Eraser className="h-5 w-5" /> : <Trash2 className="h-5 w-5" />}
        </div>

        <h3 id="confirm-title" className="mt-4 text-base font-semibold text-slate-900">{content.title}</h3>
        {mode === 'cleanup' && (
          <p className="mt-1.5 text-[13px] text-slate-500">
            已选择 <span className="font-semibold text-slate-800">{count}</span> 个文件
          </p>
        )}

        <div id="confirm-effect" className={`mt-4 rounded-xl px-4 py-3 text-left ${destructive ? 'bg-red-50/70' : 'bg-accent/10'}`}>
          <p className="text-xs leading-5 text-slate-600">{content.effect}</p>
        </div>
        <p className="mt-2.5 text-xs text-slate-400">{content.footnote}</p>

        <div className="mt-5 flex justify-center gap-2">
          <button type="button" className="secondary-button h-10 min-w-[104px] px-4 text-sm" disabled={busy} onClick={onCancel}>
            <X className="h-4 w-4 text-slate-500" /> 取消
          </button>
          <button
            type="button"
            className={destructive
              ? 'inline-flex h-10 min-w-[128px] items-center justify-center gap-2 rounded-xl bg-red-500 px-4 text-sm font-medium text-white transition hover:bg-red-600 disabled:opacity-50'
              : 'primary-button min-w-[104px]'}
            autoFocus
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : stopping ? <Square className="h-4 w-4 fill-current" /> : clearingCache || clearingRecords ? <Eraser className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
            {busy ? content.busyLabel : content.confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
