import {
  CheckCircle2,
  FolderSearch,
  ListChecks,
  ListX,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import GroupCard from './GroupCard';
import type { DuplicateGroup, FileOpenAction, MediaKind, ScanJob } from '../types';

export interface OperationNotice {
  type: 'success' | 'warning';
  message: string;
}

interface ResultsPanelProps {
  kind: MediaKind;
  job: ScanJob;
  groups: DuplicateGroup[];
  selected: Set<string>;
  cleaning: boolean;
  notice: OperationNotice | null;
  onDismissNotice: () => void;
  onSelectSuggested: () => void;
  onSelectGroup: (group: DuplicateGroup) => void;
  onClearSelection: () => void;
  onToggle: (groupId: string, fileId: string) => void;
  onOpen: (fileId: string, action: FileOpenAction) => void;
  onCleanup: () => void;
}

export default function ResultsPanel({
  kind,
  job,
  groups,
  selected,
  cleaning,
  notice,
  onDismissNotice,
  onSelectSuggested,
  onSelectGroup,
  onClearSelection,
  onToggle,
  onOpen,
  onCleanup,
}: ResultsPanelProps) {
  const noun = kind === 'image' ? '图片' : '视频';
  return (
    <section className="animate-enter" aria-labelledby="results-title">
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-4 px-5 py-5 sm:px-6 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="panel-icon bg-emerald-50 text-emerald-600">
              <CheckCircle2 />
            </div>
            <div>
              <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 03</div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 id="results-title" className="text-base font-semibold tracking-tight text-slate-900">审核重复组</h2>
                <span className="text-[11px] text-slate-400">{groups.length} 组 · {job.duplicate_file_count} 个重复文件</span>
              </div>
            </div>
          </div>

          {groups.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="secondary-button" disabled={cleaning} onClick={onSelectSuggested}>
                <ListChecks className="h-4 w-4 text-accent-text" /> 勾选建议清理
              </button>
              <button type="button" className="secondary-button" disabled={cleaning || selected.size === 0} onClick={onClearSelection}>
                <ListX className="h-4 w-4 text-slate-500" /> 清空勾选
              </button>
            </div>
          )}
        </div>

        {notice && (
          <div className={`mx-5 mb-4 flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-5 sm:mx-6 ${notice.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`} role="status">
            {notice.type === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />}
            <span className="flex-1">{notice.message}</span>
            <button type="button" onClick={onDismissNotice} className="text-current opacity-50 hover:opacity-100" aria-label="关闭提示"><X className="h-3.5 w-3.5" /></button>
          </div>
        )}

        {groups.length === 0 && (
          <div className="flex flex-col items-center border-t border-slate-100 px-6 py-14 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400"><FolderSearch className="h-6 w-6" /></div>
            <h3 className="text-sm font-semibold text-slate-800">未发现重复{noun}</h3>
            <p className="mt-2 max-w-sm text-xs leading-5 text-slate-400">当前阈值下没有可展示的重复组。你可以调整参数后重新扫描。</p>
          </div>
        )}
      </div>

      {groups.length > 0 && (
        <>
          <div className="mb-3 mt-5 flex items-center justify-between px-1">
            <p className="text-[11px] text-slate-500">{kind === 'image' ? '逐项核对预览与媒体信息，勾选需要处理的文件。' : '逐项核对抽帧与媒体信息，勾选需要处理的文件。'}</p>
            <span className="hidden text-[11px] text-slate-400 sm:block">每组至少保留一个文件</span>
          </div>
          <div className="space-y-4">
            {groups.map((group, index) => (
              <GroupCard
                key={group.id}
                kind={kind}
                group={group}
                index={index}
                selected={selected}
                disabled={cleaning}
                onToggle={onToggle}
                onSelectSuggested={onSelectGroup}
                onOpen={onOpen}
              />
            ))}
          </div>

          <div className="sticky bottom-4 z-20 mt-5 flex flex-col gap-3 rounded-2xl border border-white/70 bg-white/70 p-3.5 shadow-[0_12px_40px_rgba(15,23,42,0.12)] backdrop-blur-2xl sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <div className="flex items-center gap-3 px-1">
              <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${selected.size > 0 ? 'bg-accent-soft text-accent-text' : 'bg-slate-100 text-slate-400'}`}><ListChecks className="h-4 w-4" /></div>
              <div>
                <p className="text-xs font-medium text-slate-700">已选择 <span className="font-mono text-sm font-semibold text-slate-900">{selected.size}</span> 个文件</p>
                <p className="mt-0.5 text-xs text-slate-400">未勾选的文件将保留在原位置</p>
              </div>
            </div>
            <div className="flex">
              <button type="button" disabled={selected.size === 0 || cleaning} onClick={onCleanup} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-accent-contrast shadow-[0_3px_10px_rgb(var(--accent)/0.16)] transition hover:bg-accent-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:shadow-none disabled:opacity-40 sm:rounded-xl">
                <Trash2 className="h-4 w-4" /> 移入回收站
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
