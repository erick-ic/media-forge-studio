import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  FileImage,
  FileVideo2,
  LoaderCircle,
  ScanLine,
  Square,
  TerminalSquare,
} from 'lucide-react';
import { formatLogTime, isCancelledStatus, isFailedStatus, isSuccessfulStatus } from '../lib/format';
import type { LogItem, MediaKind, ScanJob } from '../types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'closed';

interface ScanProgressProps {
  kind: MediaKind;
  job: ScanJob | null;
  logs: LogItem[];
  active: boolean;
  connection: ConnectionState;
  canStop: boolean;
  stopping: boolean;
  onStop: () => void;
}

export default function ScanProgress({ kind, job, logs, active, connection, canStop, stopping, onStop }: ScanProgressProps) {
  const logContainer = useRef<HTMLDivElement>(null);
  const [showLogs, setShowLogs] = useState(false);
  const total = job?.total_files ?? 0;
  const processed = job?.processed_files ?? 0;
  const progress = isSuccessfulStatus(job?.status ?? '')
    ? 100
    : total > 0
      ? Math.min(100, Math.max(0, (processed / total) * 100))
      : 0;
  const cancelled = job ? isCancelledStatus(job.status) : false;
  const failed = job ? isFailedStatus(job.status) && !cancelled : false;
  const completed = job ? isSuccessfulStatus(job.status) : false;
  const stage = job ? job.stage : '正在创建扫描任务';

  const wasExpandedRef = useRef(false);
  useEffect(() => {
    const element = logContainer.current;
    if (!element) return;
    if (showLogs && !wasExpandedRef.current) {
      // 刚展开日志，滚到底部
      element.scrollTop = element.scrollHeight;
    } else if (showLogs) {
      // 已展开时仅当用户停留在底部附近才跟随新日志，避免打断向上翻阅
      const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      if (nearBottom) element.scrollTop = element.scrollHeight;
    }
    wasExpandedRef.current = showLogs;
  }, [logs, showLogs]);

  const statusText = stopping ? '正在停止' : cancelled ? '已停止' : failed ? '任务失败' : completed ? '已完成' : active ? '正在扫描' : '等待中';
  const statusClass = failed
    ? 'bg-red-50 text-red-600'
    : cancelled
      ? 'bg-slate-100 text-slate-600'
      : completed
        ? 'bg-emerald-50 text-emerald-700'
        : 'bg-accent/10 text-accent-text';
  const connectionText = connection === 'live' ? '实时连接' : connection === 'reconnecting' ? '正在重连' : connection === 'connecting' ? '连接中' : '已结束';
  const connectionDot = connection === 'live' ? 'bg-emerald-500' : connection === 'reconnecting' ? 'bg-amber-400' : connection === 'connecting' ? 'bg-accent' : 'bg-slate-300';

  return (
    <section className="panel overflow-hidden animate-enter" aria-labelledby="progress-title">
      <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className={`panel-icon ${failed ? 'bg-red-50 text-red-500' : ''}`}>
            {completed ? <CheckCircle2 /> : failed ? <AlertCircle /> : <ScanLine />}
          </div>
          <div>
            <div className="mb-0.5 text-[11px] font-semibold tracking-[0.16em] text-slate-400">步骤 02</div>
            <h2 id="progress-title" className="text-base font-semibold tracking-tight text-slate-900">扫描进度</h2>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusClass}`}>{statusText}</span>
          {(canStop || stopping) && (
            <button
              type="button"
              disabled={stopping}
              onClick={onStop}
              className="flex items-center gap-1.5 rounded-lg border border-red-200/80 bg-white/70 px-2.5 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 disabled:cursor-wait disabled:opacity-60"
            >
              {stopping ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3 w-3 fill-current" />}
              {stopping ? '正在停止并清理…' : '停止扫描'}
            </button>
          )}
        </div>
      </div>

      <div className="p-5 sm:p-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-medium text-slate-400">当前阶段</p>
            <p className="mt-1 text-sm font-semibold text-slate-800">{stage}</p>
          </div>
          <p className="font-mono text-2xl font-semibold tracking-tight text-slate-900">
            {Math.round(progress)}<span className="ml-0.5 text-sm font-normal text-slate-400">%</span>
          </p>
        </div>
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          aria-label="扫描进度"
        >
          <div className={`h-full rounded-full transition-[width] duration-500 ${failed ? 'bg-red-400' : 'bg-gradient-to-r from-accent-secondary to-accent'}`} style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-[11px] text-slate-400">
          <span>已处理 {processed} / {total || '—'} 个文件</span>
          <span>{total > 0 ? `${Math.max(0, total - processed)} 个待处理` : '正在统计文件'}</span>
        </div>

        <div className="mt-5 grid grid-cols-3 divide-x divide-slate-200/70 rounded-xl bg-slate-50/75 py-3">
          <div className="px-3">
            <p className="text-[11px] text-slate-400">文件总数</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-800">{total || '—'}</p>
          </div>
          <div className="px-3">
            <p className="text-[11px] text-slate-400">重复组</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-800">{job?.group_count ?? 0}</p>
          </div>
          <div className="px-3">
            <p className="text-[11px] text-slate-400">重复文件</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-800">{job?.duplicate_file_count ?? 0}</p>
          </div>
        </div>

        {(active || stopping) && (
          <div className="mt-4 flex items-center gap-2 text-xs">
            {kind === 'image'
              ? <FileImage className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              : <FileVideo2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
            <span className="shrink-0 text-slate-400">当前文件</span>
            <span className="min-w-0 flex-1 truncate font-mono text-slate-600" title={job?.current_file ?? undefined}>
              {job?.current_file || '等待任务调度…'}
            </span>
          </div>
        )}

        {job?.error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-xs leading-5 text-red-600">{job.error}</p>}

        <div className="mt-5 border-t border-slate-100 pt-2">
          <button
            type="button"
            aria-expanded={showLogs}
            aria-controls="scan-logs"
            onClick={() => setShowLogs((visible) => !visible)}
            className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left transition hover:bg-slate-50"
          >
            <span className="flex items-center gap-2 text-xs font-medium text-slate-600">
              <TerminalSquare className="h-4 w-4 text-slate-400" />
              运行日志
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-400">{logs.length}</span>
            </span>
            <span className="flex items-center gap-2.5">
              <span className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span className={`h-1.5 w-1.5 rounded-full ${connectionDot}`} />
                {connectionText}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${showLogs ? 'rotate-180' : ''}`} />
            </span>
          </button>

          {showLogs && (
            <div
              id="scan-logs"
              ref={logContainer}
              className="scrollbar-subtle mb-1 mt-1 max-h-56 space-y-2 overflow-y-auto rounded-xl bg-slate-50/80 p-3.5 font-mono text-[11px] leading-[1.7]"
              aria-live="polite"
            >
              {logs.length === 0 ? (
                <p className="text-slate-400">暂无运行日志</p>
              ) : logs.map((log) => {
                const level = log.level.toUpperCase();
                const levelColor = level.includes('ERROR') ? 'text-red-600' : level.includes('WARN') ? 'text-amber-600' : 'text-accent-text';
                return (
                  <div key={log.id} className="grid grid-cols-[52px_38px_minmax(0,1fr)] gap-2">
                    <time className="text-slate-400">{formatLogTime(log.time)}</time>
                    <span className={levelColor}>{level.slice(0, 5)}</span>
                    <span className="break-words text-slate-600">{log.message}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
