const LEGACY_STORAGE_KEY = 'vid-dedup-studio-theme';
// 历史版本的强调色存储键，用于平滑迁移已保存的主题，避免重命名后用户设置丢失
const LEGACY_ACCENT_STORAGE_KEYS = ['vid-dedup-studio-accent', 'media-dedup-studio-accent'];
export const ACCENT_STORAGE_KEY = 'media-forge-studio-accent';
export const CUSTOM_ACCENT_ID = 'custom';
export const DEFAULT_CUSTOM_HEX = '#3b82f6';

export type ThemeMode = 'light' | 'dark';

export interface AccentScale {
  /** 基准主色 */
  accent: string;
  /** 顶部受光高光 */
  accentLight: string;
  /** 底部沉降阴影 */
  accentDark: string;
  /** 按钮文字色 */
  on: string;
  /** 邻近环境光颜色 */
  secondary: string;
}

export interface AccentPreset {
  id: string;
  label: string;
  inspiration: string;
  light: AccentScale;
  dark: AccentScale;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const clamp = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

function parseHex(hex: string): Rgb {
  const clean = hex.replace('#', '');
  const normalized = clean.length === 3
    ? clean.split('').map((char) => char + char).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
}

function toHex({ r, g, b }: Rgb) {
  return `#${[r, g, b].map((value) => clamp(value).toString(16).padStart(2, '0')).join('')}`;
}

/** 通道值，供 tailwind 的 rgb(var(--x) / alpha) 使用 */
export function channels(hex: string) {
  const { r, g, b } = parseHex(hex);
  return `${r} ${g} ${b}`;
}

/** 逗号分隔通道，供 rgba(var(--x), alpha) 使用 */
export function rgbaChannels(hex: string) {
  const { r, g, b } = parseHex(hex);
  return `${r}, ${g}, ${b}`;
}

export function luminance(hex: string) {
  const { r, g, b } = parseHex(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function lighten(hex: string, ratio: number) {
  const { r, g, b } = parseHex(hex);
  return toHex({
    r: r + (255 - r) * ratio,
    g: g + (255 - g) * ratio,
    b: b + (255 - b) * ratio,
  });
}

function darken(hex: string, factor: number) {
  const { r, g, b } = parseHex(hex);
  return toHex({ r: r * factor, g: g * factor, b: b * factor });
}

/** 生成三阶光学色阶；按钮统一使用白色文字，保证各主题观感一致 */
export function buildScale(accent: string, secondary: string, on?: string): AccentScale {
  return {
    accent,
    accentLight: lighten(accent, 0.16),
    accentDark: darken(accent, 0.84),
    on: on ?? '#ffffff',
    secondary,
  };
}

export const ACCENT_PRESETS: AccentPreset[] = [
  {
    id: 'apple',
    label: '经典系统蓝',
    inspiration: 'Apple HIG',
    light: buildScale('#007aff', '#6366f1', '#ffffff'),
    dark: buildScale('#0a84ff', '#747fe0', '#ffffff'),
  },
  {
    id: 'ink',
    label: '极简黑白',
    inspiration: 'Vercel / Framer',
    light: buildScale('#18181b', '#52525b', '#ffffff'),
    dark: buildScale('#f4f4f5', '#a1a1aa', '#ffffff'),
  },
  {
    id: 'indigo',
    label: '线性靛紫',
    inspiration: 'Linear / Stripe',
    light: buildScale('#5e6ad2', '#7c3aed', '#ffffff'),
    dark: buildScale('#747fe0', '#8b5cf6', '#ffffff'),
  },
  {
    id: 'violet',
    label: '矢量电光紫',
    inspiration: 'Figma / Framer',
    light: buildScale('#7c3aed', '#a855f7', '#ffffff'),
    dark: buildScale('#8b5cf6', '#c084fc', '#ffffff'),
  },
  {
    id: 'klein',
    label: '克莱因深蓝',
    inspiration: 'Arc / Raycast',
    light: buildScale('#2563eb', '#6366f1', '#ffffff'),
    dark: buildScale('#3b82f6', '#818cf8', '#ffffff'),
  },
  {
    id: 'emerald',
    label: '薄荷碧青',
    inspiration: 'Supabase / Tailwind',
    light: buildScale('#10b981', '#06b6d4', '#ffffff'),
    dark: buildScale('#34d399', '#22d3ee', '#ffffff'),
  },
  {
    id: 'cyan',
    label: '赛博青蓝',
    inspiration: 'Tailwind / Webflow',
    light: buildScale('#06b6d4', '#38bdf8', '#ffffff'),
    dark: buildScale('#22d3ee', '#38bdf8', '#ffffff'),
  },
  {
    id: 'orange',
    label: '爱马仕暖橙',
    inspiration: 'Raycast / Blender',
    light: buildScale('#f97316', '#f59e0b', '#ffffff'),
    dark: buildScale('#fb923c', '#fbbf24', '#ffffff'),
  },
  {
    id: 'pink',
    label: '霓虹洋红',
    inspiration: 'Figma / Dribbble',
    light: buildScale('#ec4899', '#a855f7', '#ffffff'),
    dark: buildScale('#f472b6', '#c084fc', '#ffffff'),
  },
  {
    id: 'rose',
    label: '珊瑚朱红',
    inspiration: 'Figma Coral / Asana',
    light: buildScale('#f43f5e', '#f97316', '#ffffff'),
    dark: buildScale('#fb7185', '#fb923c', '#ffffff'),
  },
  {
    id: 'slate',
    label: '冷调岩灰',
    inspiration: 'macOS Pro / Notion',
    light: buildScale('#475569', '#64748b', '#ffffff'),
    dark: buildScale('#94a3b8', '#64748b', '#ffffff'),
  },
  {
    id: 'gold',
    label: '熔金柠黄',
    inspiration: 'GitHub / Duolingo',
    light: buildScale('#eab308', '#f59e0b', '#ffffff'),
    dark: buildScale('#facc15', '#fbbf24', '#ffffff'),
  },
];

export type AccentId = 'apple' | 'ink' | 'indigo' | 'violet' | 'klein' | 'emerald'
  | 'cyan' | 'orange' | 'pink' | 'rose' | 'slate' | 'gold' | 'custom';

export interface AccentSelection {
  id: AccentId;
  hex: string;
}

export function getMode(): ThemeMode {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function getStoredAccent(): AccentSelection {
  try {
    const stored = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (stored?.startsWith(`${CUSTOM_ACCENT_ID}:`)) {
      const hex = stored.slice(CUSTOM_ACCENT_ID.length + 1);
      if (/^#[0-9a-f]{6}$/i.test(hex)) return { id: CUSTOM_ACCENT_ID, hex };
    }
    const preset = ACCENT_PRESETS.find((item) => item.id === stored);
    if (preset) return { id: preset.id as AccentId, hex: preset.light.accent };
    // 兼容历史版本的主题存储：依次读取旧键，实现无感知迁移
    for (const key of LEGACY_ACCENT_STORAGE_KEYS) {
      const previous = localStorage.getItem(key);
      if (previous?.startsWith(`${CUSTOM_ACCENT_ID}:`)) {
        const hex = previous.slice(CUSTOM_ACCENT_ID.length + 1);
        if (/^#[0-9a-f]{6}$/i.test(hex)) return { id: CUSTOM_ACCENT_ID, hex };
      }
      const previousPreset = ACCENT_PRESETS.find((item) => item.id === previous);
      if (previousPreset) return { id: previousPreset.id as AccentId, hex: previousPreset.light.accent };
    }
    // 兼容旧版主题存储
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    const legacyMap: Record<string, AccentId> = {
      apple: 'apple',
      linear: 'indigo',
      raycast: 'rose',
      arc: 'klein',
      supabase: 'emerald',
      teal: 'cyan',
      amber: 'orange',
      minimal: 'ink',
    };
    if (legacy && legacyMap[legacy]) {
      const id = legacyMap[legacy];
      return { id, hex: ACCENT_PRESETS.find((item) => item.id === id)!.light.accent };
    }
  } catch {
    // 浏览器禁用本地存储时使用默认主题。
  }
  return { id: 'apple', hex: ACCENT_PRESETS[0].light.accent };
}

export function resolveScale(selection: AccentSelection, mode: ThemeMode): AccentScale {
  if (selection.id === CUSTOM_ACCENT_ID) {
    const { r, g, b } = parseHex(selection.hex);
    return buildScale(
      selection.hex,
      toHex({ r: clamp(r + 25), g: clamp(g - 15), b: clamp(b + 35) }),
      '#ffffff',
    );
  }
  const preset = ACCENT_PRESETS.find((item) => item.id === selection.id) ?? ACCENT_PRESETS[0];
  return mode === 'dark' ? preset.dark : preset.light;
}

export function syncAccentVariables(selection: AccentSelection) {
  const scale = resolveScale(selection, getMode());
  const root = document.documentElement;
  const soft = lighten(scale.accent, 0.9);
  const variables: Record<string, string> = {
    '--accent': channels(scale.accent),
    '--accent-hover': channels(scale.accentLight),
    '--accent-text': channels(scale.accent),
    '--accent-contrast': channels(scale.on),
    '--accent-secondary': channels(scale.secondary),
    '--accent-soft': channels(soft),
    '--accent-light': scale.accentLight,
    '--accent-dark': scale.accentDark,
    '--accent-on': scale.on,
    '--accent-rgb': rgbaChannels(scale.accent),
    '--accent-light-rgb': rgbaChannels(scale.accentLight),
    '--accent-secondary-rgb': rgbaChannels(scale.secondary),
    '--theme-primary': scale.accent,
    '--theme-secondary': scale.accentLight,
    '--theme-border': scale.accent,
    '--theme-surface': soft,
    '--color-primary': scale.accent,
    '--color-primary-hover': scale.accentLight,
    '--color-primary-soft': soft,
  };
  Object.entries(variables).forEach(([name, value]) => root.style.setProperty(name, value));
  root.dataset.accent = selection.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', soft);
}

export function applyAccent(selection: AccentSelection) {
  syncAccentVariables(selection);
  try {
    localStorage.setItem(
      ACCENT_STORAGE_KEY,
      selection.id === CUSTOM_ACCENT_ID ? `${CUSTOM_ACCENT_ID}:${selection.hex}` : selection.id,
    );
  } catch {
    // 主题仍在当前页面生效，仅在无法写入时不持久化。
  }
}

/** 深色模式切换后重新同步当前主题的三阶色阶 */
export function watchThemeMode(onChange?: (mode: ThemeMode) => void) {
  const root = document.documentElement;
  const observer = new MutationObserver(() => {
    const mode = getMode();
    syncAccentVariables(getStoredAccent());
    onChange?.(mode);
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
