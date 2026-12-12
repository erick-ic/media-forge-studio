import { LoaderCircle, RotateCcw, ScanSearch, Settings2 } from 'lucide-react';
import { defaultScanConfig } from '../lib/config';
import type { MediaKind, ScanConfig } from '../types';

interface ScanConfigPanelProps {
  kind: MediaKind;
  config: ScanConfig;
  sourceReady: boolean;
  busy: boolean;
  onChange: (config: ScanConfig) => void;
  onReset: () => void;
  onStart: () => void;
}

interface SliderControlProps {
  id: string;
  label: string;
  description: string;
  startLabel: string;
  endLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  recommended: number;
  format: (value: number) => string;
  disabled: boolean;
  onChange: (value: number) => void;
}

function SliderControl({
  id, label, description, startLabel, endLabel, value, min, max, step, recommended, format, disabled, onChange,
}: SliderControlProps) {
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const percent = ((value - min) / (max - min)) * 100;
  const recommendedPercent = ((recommended - min) / (max - min)) * 100;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-[13px] font-medium text-slate-600">{label}</label>
        <span className="rounded-md border border-white/70 bg-white/70 px-1.5 py-0.5 font-mono text-[13px] font-medium tabular-nums text-slate-800">
          {format(value)}
        </span>
      </div>
      <div className={`group relative mt-1 h-8 ${disabled ? 'opacity-50' : ''}`} title={`推荐值：${format(recommended)}`}>
        <div className="pointer-events-none absolute inset-x-0 top-[13px] h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-900/[0.08]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent-secondary/70 to-accent"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span
          className="pointer-events-none absolute top-[13px] h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-500/60"
          style={{ left: `${recommendedPercent}%` }}
        />
        <span
          className="pointer-events-none absolute top-[13px] h-[18px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-900/5 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.2)] transition-transform group-focus-within:ring-2 group-focus-within:ring-accent/25"
          style={{ left: `${percent}%` }}
        />
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          aria-describedby={`${id}-description`}
          onChange={(event) => onChange(clamp(event.target.valueAsNumber))}
          className="absolute inset-x-0 top-[5px] h-4 w-full cursor-pointer appearance-none bg-transparent opacity-0 disabled:cursor-not-allowed"
        />
      </div>
      <p id={`${id}-description`} className="sr-only">{`${description} 可调范围 ${format(min)} 至 ${format(max)}，推荐值 ${format(recommended)}。`}</p>
      <div aria-hidden="true" className="mt-0.5 flex items-center justify-between text-[10px] font-medium tracking-wide text-slate-400">
        <span>{startLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

export default function ScanConfigPanel({ kind, config, sourceReady, busy, onChange, onReset, onStart }: ScanConfigPanelProps) {
  const defaults = defaultScanConfig(kind);
  const update = <K extends keyof ScanConfig>(key: K, value: ScanConfig[K]) => {
    onChange({ ...config, [key]: value });
  };
  const isDefault = (
    config.frame_count === defaults.frame_count
    && config.similarity_threshold === defaults.similarity_threshold
    && config.max_workers === defaults.max_workers
  );

  return (
    <section className="panel flex flex-col p-4 sm:p-5" aria-labelledby="config-title">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="panel-icon">
            <Settings2 />
          </div>
          <h2 id="config-title" className="text-base font-semibold tracking-tight text-slate-900">识别参数</h2>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={busy || isDefault}
          className="panel-action"
        >
          <RotateCcw />
          重置
        </button>
      </div>

      <div className="flex-1 space-y-3.5">
        <SliderControl
          id="similarity-threshold"
          label="相似度阈值"
          description="数值越大，判定越严格、误报更少；越小可发现更多相似版本，但可能误并。"
          startLabel="宽松"
          endLabel="严格"
          value={config.similarity_threshold}
          min={0.5}
          max={1}
          step={0.01}
          recommended={defaults.similarity_threshold}
          format={(value) => value.toFixed(2)}
          disabled={busy}
          onChange={(value) => update('similarity_threshold', Number(value.toFixed(2)))}
        />
        <SliderControl
          id="max-workers"
          label="并发任务"
          description="数值越大，并行处理的文件越多，但 CPU、内存和解码资源占用也更高。"
          startLabel="省资源"
          endLabel="高并发"
          value={config.max_workers}
          min={1}
          max={12}
          step={1}
          recommended={defaults.max_workers}
          format={(value) => `${value}`}
          disabled={busy}
          onChange={(value) => update('max_workers', Math.round(value))}
        />
        <div className={kind === 'video' ? undefined : 'invisible'}>
          <SliderControl
            id="frame-count"
            label="抽帧数量"
            description="数值越大，视觉比对越充分，但抽帧和扫描耗时也会增加。"
            startLabel="更快"
            endLabel="更细致"
            value={config.frame_count}
            min={8}
            max={16}
            step={1}
            recommended={defaults.frame_count}
            format={(value) => `${value}`}
            disabled={busy || kind !== 'video'}
            onChange={(value) => update('frame_count', Math.round(value))}
          />
        </div>
      </div>

      <div className="mt-auto shrink-0 border-t border-white/60 pt-3.5">
        <button type="button" className="primary-button w-full rounded-lg" disabled={!sourceReady || busy} onClick={onStart}>
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
          {busy ? '扫描进行中…' : '开始扫描'}
        </button>
      </div>
    </section>
  );
}
