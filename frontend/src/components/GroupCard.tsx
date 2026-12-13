import { useState } from 'react';
import { BadgeCheck, Check, Eye, Film, FolderOpen, Image as ImageIcon, ImageOff, Layers3, ListChecks, Play } from 'lucide-react';
import { formatBitrate, formatDuration, formatSimilarity, formatSize } from '../lib/format';
import type { DuplicateGroup, FileOpenAction, GroupMember, MediaKind } from '../types';

const LAYER_DESCRIPTIONS: Record<string, { label: string; description: string }> = {
  L1: {
    label: '字节级完全重复',
    description: '文件大小与内容哈希一致，代表文件内容完全相同，并非仅文件名相同。',
  },
  L2: {
    label: '视觉内容相似',
    description: '通过均匀抽帧与 pHash/dHash 感知哈希，识别重新编码、压缩或分辨率变化的视频。',
  },
};

function layerDescription(layer: string, kind: MediaKind) {
  if (layer === 'L2' && kind === 'image') {
    return {
      label: '视觉画面相似',
      description: '通过 pHash/dHash 感知哈希，识别重新压缩、缩放或格式转换的图片。',
    };
  }
  return LAYER_DESCRIPTIONS[layer];
}

interface GroupCardProps {
  kind: MediaKind;
  group: DuplicateGroup;
  index: number;
  selected: Set<string>;
  disabled: boolean;
  onToggle: (groupId: string, fileId: string) => void;
  onSelectSuggested: (group: DuplicateGroup) => void;
  onOpen: (fileId: string, action: FileOpenAction) => void;
}

export function isCleanedMember(member: GroupMember) {
  return ['trash', 'trashed', 'deleted'].includes(member.status.toLowerCase());
}

export function getRecommendedKeepId(group: DuplicateGroup) {
  const recommended = group.members.find((member) => member.file_id === group.recommended_keep_id && !isCleanedMember(member))
    ?? group.members.find((member) => member.is_recommended_keep && !isCleanedMember(member))
    ?? group.members.find((member) => !isCleanedMember(member))
    ?? group.members[0];
  return recommended?.file_id ?? '';
}

function Thumbnail({ src, index, variant = 'frame' }: { src: string; index: number; variant?: 'frame' | 'image' }) {
  const [failed, setFailed] = useState(false);
  if (variant === 'image') {
    return (
      <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden rounded-lg border border-black/5 bg-slate-100">
        {failed ? (
          <div className="flex h-full items-center justify-center text-slate-300"><ImageOff className="h-4 w-4" /></div>
        ) : (
          <img src={src} alt="图片预览" loading="lazy" className="h-full w-full object-cover" onError={() => setFailed(true)} />
        )}
      </div>
    );
  }
  return (
    <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg border border-black/5 bg-slate-100">
      {failed ? (
        <div className="flex h-full items-center justify-center text-slate-300"><ImageOff className="h-4 w-4" /></div>
      ) : (
        <img src={src} alt={`视频抽帧 ${index + 1}`} loading="lazy" className="h-full w-full object-cover" onError={() => setFailed(true)} />
      )}
      <span className="absolute bottom-1 right-1 rounded bg-black/55 px-1 py-0.5 font-mono text-[11px] leading-none text-white backdrop-blur-sm">{String(index + 1).padStart(2, '0')}</span>
    </div>
  );
}

function Metadata({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="mt-1 truncate font-mono text-xs font-medium text-slate-700" title={value}>{value}</dd>
    </div>
  );
}

export default function GroupCard({ kind, group, index, selected, disabled, onToggle, onSelectSuggested, onOpen }: GroupCardProps) {
  const isImage = kind === 'image';
  const selectedCount = group.members.filter((member) => selected.has(member.file_id)).length;
  const primaryInfo = layerDescription(group.primary_layer, kind);

  return (
    <article className="overflow-hidden rounded-2xl border border-white/60 bg-white/55 backdrop-blur-xl">
      <header className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-200/70 font-mono text-[11px] font-semibold text-slate-600">{String(index + 1).padStart(2, '0')}</span>
          <h3 className="text-[13px] font-semibold text-slate-800">重复组 {index + 1}</h3>
          <span
            className="flex items-center gap-1 rounded-full bg-white px-2 py-1 text-[11px] font-medium text-slate-500 ring-1 ring-slate-200"
            title={primaryInfo ? `${primaryInfo.label}：${primaryInfo.description}` : undefined}
          >
            <Layers3 className="h-3 w-3" /> 主匹配 {group.primary_layer}
          </span>
          <span className="text-xs text-slate-400">{group.members.length} 个文件</span>
        </div>
        <div className="flex items-center justify-between gap-3 sm:justify-end">
          <span className="text-xs text-slate-400">已勾选 {selectedCount} 项</span>
          <button type="button" disabled={disabled} onClick={() => onSelectSuggested(group)} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-accent-text transition hover:bg-accent/10 disabled:opacity-40">
            <ListChecks className="h-3.5 w-3.5" /> 勾选本组建议
          </button>
        </div>
      </header>

      <div className="space-y-3 p-3 sm:p-4">
        {group.members.map((member) => {
          const recommended = member.file_id === getRecommendedKeepId(group);
          const checked = selected.has(member.file_id);
          const cleaned = isCleanedMember(member);
          return (
            <section
              key={member.file_id}
              className={`rounded-lg p-3.5 transition sm:p-4 ${
                checked
                  ? 'bg-accent-soft shadow-[0_4px_16px_rgb(var(--accent)/0.08)]'
                  : recommended
                    ? 'bg-emerald-50/90'
                    : 'bg-rose-50/60 hover:bg-rose-50/95'
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || cleaned}
                  onChange={() => onToggle(group.id, member.file_id)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 accent-accent focus:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={`将 ${member.name} 纳入清理`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="break-all text-[13px] font-semibold leading-5 text-slate-900">{member.name}</h4>
                    {recommended && <span className="flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white"><BadgeCheck className="h-3 w-3" /> 推荐保留</span>}
                    {cleaned && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">已清理</span>}
                  </div>
                  {member.source_path && (
                    <div className="mt-1 flex items-center gap-2 text-xs">
                      <span className="shrink-0 text-slate-400">原始路径</span>
                      <button
                        type="button"
                        disabled={disabled || cleaned}
                        onClick={() => onOpen(member.file_id, 'source')}
                        title={`在文件管理器中显示原始文件：${member.source_path}`}
                        aria-label={`在文件管理器中显示原始文件 ${member.name}`}
                        className="group flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <span className="truncate font-mono text-slate-500 transition group-hover:text-accent-text">{member.source_path}</span>
                        <FolderOpen className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-accent-text" />
                      </button>
                    </div>
                  )}
                  <p className="mt-0.5 truncate font-mono text-[11px] leading-4 text-slate-400" title={member.path}>检验路径 · {member.path}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {(checked || cleaned) && (
                    <span className={`hidden items-center gap-1 text-xs sm:flex ${checked ? 'font-medium text-accent-text' : 'text-slate-400'}`}>
                      {checked && <Check className="h-3 w-3" />}{cleaned ? '已处理' : '待清理'}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabled || cleaned}
                    onClick={() => onOpen(member.file_id, 'open')}
                    title={isImage ? '用默认应用打开' : '用默认播放器打开'}
                    aria-label={`打开 ${member.name}`}
                    className="flex h-7 w-7 items-center justify-center rounded-[7px] text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40 sm:rounded-lg"
                  >
                    {isImage ? <Eye className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div className="mt-3 grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
                <div>
                  {isImage ? (
                    member.thumbnails[0]
                      ? <Thumbnail src={member.thumbnails[0]} index={0} variant="image" />
                      : <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 rounded-lg bg-slate-100 text-slate-300"><ImageIcon className="h-5 w-5" /><span className="text-[11px]">暂无预览</span></div>
                  ) : (
                    <div className="scrollbar-subtle flex gap-1.5 overflow-x-auto pb-1.5">
                      {member.thumbnails.length > 0
                        ? member.thumbnails.map((src, thumbnailIndex) => <Thumbnail key={`${src}-${thumbnailIndex}`} src={src} index={thumbnailIndex} />)
                        : <div className="flex aspect-video w-full flex-col items-center justify-center gap-1 rounded-lg bg-slate-100 text-slate-300"><Film className="h-5 w-5" /><span className="text-[11px]">暂无预览</span></div>}
                    </div>
                  )}
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {isImage
                      ? (member.thumbnails[0] ? '图片预览' : '未生成预览')
                      : (member.thumbnails.length > 0 ? `${member.thumbnails.length} 帧抽帧预览` : '未生成抽帧预览')}
                  </p>
                </div>

                <div className="flex flex-col justify-between gap-3">
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4 md:grid-cols-2 xl:grid-cols-4">
                    {!isImage && <Metadata label="时长" value={formatDuration(member.duration)} />}
                    <Metadata label="分辨率" value={member.width && member.height ? `${member.width} × ${member.height}` : '—'} />
                    {!isImage && <Metadata label="码率" value={formatBitrate(member.bitrate)} />}
                    {isImage && <Metadata label="格式" value={member.format_name || '—'} />}
                    <Metadata label="大小" value={formatSize(member.size)} />
                  </dl>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-3">
                    <span className="text-xs text-slate-500">相似度 <strong className="ml-1 font-mono text-[13px] font-semibold text-slate-800">{formatSimilarity(member.similarity)}</strong></span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-slate-400">匹配层级</span>
                      {member.matched_layers.length > 0 ? member.matched_layers.map((layer) => {
                        const info = layerDescription(layer, kind);
                        return (
                          <span
                            key={layer}
                            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600"
                            title={info ? `${info.label}：${info.description}` : undefined}
                          >{layer}</span>
                        );
                      }) : <span className="text-xs text-slate-400">—</span>}
                    </div>
                    {isImage
                      ? (member.format_name ? <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] uppercase text-slate-500">{member.format_name}</span> : null)
                      : <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] uppercase text-slate-500">{member.codec || '未知编码'}</span>}
                  </div>
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </article>
  );
}
