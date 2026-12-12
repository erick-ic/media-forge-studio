import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, Palette } from 'lucide-react';
import { applyTheme, getStoredTheme, THEME_OPTIONS, type ThemeId } from '../lib/themes';

export default function ThemeSwitcher() {
  const [theme, setTheme] = useState<ThemeId>(getStoredTheme);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const current = THEME_OPTIONS.find((option) => option.id === theme) ?? THEME_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const selectTheme = (nextTheme: ThemeId) => {
    setTheme(nextTheme);
    applyTheme(nextTheme);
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
          style={{ background: `linear-gradient(135deg, ${current.primary}, ${current.secondary})` }}
        />
        <ChevronDown className={`h-3 w-3 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="主题色设置"
          className="absolute right-0 top-11 z-50 w-[calc(100vw-2rem)] max-w-[324px] rounded-2xl border border-white/80 bg-white/90 p-3.5 shadow-[0_18px_60px_rgba(15,23,42,0.16)] backdrop-blur-2xl animate-enter"
        >
          <div className="flex items-center justify-between px-1">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">选择主题色</h2>
              <p className="mt-0.5 text-[11px] text-slate-400">选择适合长时间文件管理的克制配色</p>
            </div>
            <span className="rounded-full bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-500">{THEME_OPTIONS.length} 款</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {THEME_OPTIONS.map((option) => {
              const selected = option.id === theme;
              const optionStyle = {
                '--theme-primary': option.primary,
                '--theme-secondary': option.secondary,
                '--theme-surface': option.surface,
                ...(selected ? {
                  border: '1.5px solid var(--theme-primary)',
                  background: 'var(--theme-surface)',
                  boxShadow: '0 0 0 2px color-mix(in srgb, var(--theme-primary) 7%, transparent)',
                } : {}),
              } as CSSProperties;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectTheme(option.id)}
                  className="flex items-center gap-2.5 rounded-xl border border-slate-200/70 bg-white/55 p-2.5 text-left transition hover:bg-white"
                  style={optionStyle}
                >
                  <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md shadow-inner"
                    style={{ background: `linear-gradient(135deg, ${option.primary} 0 56%, ${option.secondary} 56% 100%)` }}
                  >
                    {selected && <Check className="h-4 w-4 text-white" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-slate-800">{option.title}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-slate-400">{option.subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-slate-100 px-1 pt-2.5 text-[11px] text-slate-400">
            <span>当前：{current.title} · {current.subtitle}</span>
            <span>自动保存</span>
          </div>
        </div>
      )}
    </div>
  );
}
