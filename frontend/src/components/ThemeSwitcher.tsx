import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, Palette } from 'lucide-react';
import {
  ACCENT_PRESETS,
  CUSTOM_ACCENT_ID,
  DEFAULT_CUSTOM_HEX,
  applyAccent,
  getStoredAccent,
  rgbaChannels,
  type AccentSelection,
} from '../lib/themes';

function haloStyle(hex: string): CSSProperties {
  return {
    background: `rgba(${rgbaChannels(hex)}, 0.16)`,
  };
}

export default function ThemeSwitcher() {
  const [selection, setSelection] = useState<AccentSelection>(getStoredAccent);
  const [customHex, setCustomHex] = useState(() => {
    const stored = getStoredAccent();
    return stored.id === CUSTOM_ACCENT_ID ? stored.hex : DEFAULT_CUSTOM_HEX;
  });
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const colorInputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const currentPreset = ACCENT_PRESETS.find((preset) => preset.id === selection.id);
  const currentLabel = currentPreset?.label ?? '自定义取色';
  const currentAccent = selection.id === CUSTOM_ACCENT_ID ? selection.hex : currentPreset?.light.accent ?? '#007aff';

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const focusSelector = 'button:not([disabled]), input:not(.sr-only):not([disabled]), [tabindex]:not([tabindex="-1"])';
    const firstFocusable = panelRef.current?.querySelector<HTMLElement>(focusSelector);
    firstFocusable?.focus();
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    // Tab 到面板两端时关闭并归还焦点，避免焦点逃逸到背景
    const closeOnTabBoundary = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusables = Array.from(panelRef.current.querySelectorAll<HTMLElement>(focusSelector));
      if (focusables.length === 0) { setOpen(false); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if ((event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('keydown', closeOnTabBoundary);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('keydown', closeOnTabBoundary);
      restoreFocusRef.current?.focus();
    };
  }, [open]);

  const selectPreset = (id: AccentSelection['id'], hex: string) => {
    const next = { id, hex };
    setSelection(next);
    applyAccent(next);
  };

  const selectCustom = (hex: string) => {
    setCustomHex(hex);
    selectPreset(CUSTOM_ACCENT_ID, hex);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="设置主题色"
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/70 px-2.5 text-xs font-medium text-slate-600 transition hover:bg-white hover:text-slate-900"
      >
        <Palette className="h-3.5 w-3.5 text-accent-text" />
        <span className="hidden sm:inline">主题色</span>
        <span
          className="h-2.5 w-2.5 rounded-full ring-1 ring-black/5"
          style={{
            background: `linear-gradient(135deg, ${currentAccent} 0%, rgba(${rgbaChannels(currentAccent)}, 0.65) 100%)`,
          }}
        />
        <ChevronDown className={`h-3 w-3 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="主题色设置"
          className="absolute right-0 top-11 z-50 w-[calc(100vw-2rem)] max-w-[324px] rounded-2xl border border-white/80 bg-white/90 p-3.5 shadow-[0_18px_60px_rgba(15,23,42,0.16)] backdrop-blur-2xl animate-enter"
        >
          <div className="flex items-center justify-between px-1">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">选择主题色</h2>
              <p className="mt-0.5 text-[11px] text-slate-400">三阶光学色阶，兼顾设计感与长时间耐看度</p>
            </div>
            <span className="rounded-full bg-slate-100 px-2 py-1 font-mono text-[10px] font-medium text-slate-500">
              {ACCENT_PRESETS.length + 1} 款
            </span>
          </div>

          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {ACCENT_PRESETS.map((preset) => {
              const selected = selection.id === preset.id;
              const rgb = rgbaChannels(preset.light.accent);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  title={`${preset.label} · ${preset.inspiration}`}
                  onClick={() => selectPreset(preset.id as AccentSelection['id'], preset.light.accent)}
                  className={`relative flex flex-col items-center gap-1 rounded-xl border px-1 py-2 text-center transition ${
                    selected
                      ? 'border-transparent'
                      : 'border-slate-200/60 bg-white/50 hover:border-slate-300/70 hover:bg-white'
                  }`}
                  style={selected ? {
                    background: `rgba(${rgb}, 0.09)`,
                    borderColor: `rgba(${rgb}, 0.42)`,
                    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.55)`,
                  } : undefined}
                >
                  <span className="relative flex h-5 w-5 items-center justify-center">
                    <span className="absolute h-5 w-5 rounded-full" style={haloStyle(preset.light.accent)} />
                    <span
                      className="relative h-2.5 w-2.5 rounded-full ring-1 ring-black/5"
                      style={{ background: preset.light.accent }}
                    />
                  </span>
                  <span className="block w-full truncate text-[11px] font-medium leading-4 text-slate-800">{preset.label}</span>
                  <span className="block w-full truncate font-mono text-[9px] leading-3 tracking-tight text-slate-400">
                    {preset.inspiration}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            aria-pressed={selection.id === CUSTOM_ACCENT_ID}
            onClick={() => colorInputRef.current?.click()}
            className={`mt-1.5 flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
              selection.id === CUSTOM_ACCENT_ID
                ? 'border-slate-300/70 bg-slate-50'
                : 'border-slate-200/60 bg-white/50 hover:border-slate-300/70 hover:bg-white'
            }`}
          >
            <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
              <span
                className="absolute h-5 w-5 rounded-full opacity-60"
                style={{ background: 'conic-gradient(#f43f5e, #f97316, #eab308, #10b981, #06b6d4, #6366f1, #a855f7, #ec4899, #f43f5e)' }}
              />
              <span className="relative h-2.5 w-2.5 rounded-full bg-white ring-1 ring-black/10" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-slate-800">自定义取色</span>
              <span className="mt-0.5 block truncate font-mono text-[10px] tracking-tight text-slate-400">
                任意 HEX · 自动计算明暗色阶
              </span>
            </span>
            <span className="shrink-0 font-mono text-[10px] uppercase text-slate-400">{customHex}</span>
          </button>
          <input
            ref={colorInputRef}
            type="color"
            value={customHex}
            aria-label="自定义主题色"
            onChange={(event) => selectCustom(event.target.value)}
            className="sr-only"
          />

          <div className="mt-3 flex items-center justify-between border-t border-slate-100 px-1 pt-2.5 text-[11px] text-slate-400">
            <span>当前：{currentLabel}</span>
            <span>自动保存</span>
          </div>
        </div>
      )}
    </div>
  );
}
