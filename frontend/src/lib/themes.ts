export const THEME_STORAGE_KEY = 'vid-dedup-studio-theme';

export interface ThemeOption {
  id: string;
  title: string;
  subtitle: string;
  primary: string;
  secondary: string;
  border: string;
  surface: string;
}

export const THEME_OPTIONS = [
  {
    id: 'apple',
    title: 'Apple',
    subtitle: '苹果深空蓝',
    primary: '#0066CC',
    secondary: '#2B85E4',
    border: '#0066CC',
    surface: '#EFF6FF',
  },
  {
    id: 'linear',
    title: 'Linear',
    subtitle: '线性暮光靛',
    primary: '#5E6AD2',
    secondary: '#7C85E0',
    border: '#5E6AD2',
    surface: '#F2F3FC',
  },
  {
    id: 'raycast',
    title: 'Raycast',
    subtitle: '射线珊瑚红',
    primary: '#E5484D',
    secondary: '#F26D71',
    border: '#E5484D',
    surface: '#FFF1F1',
  },
  {
    id: 'arc',
    title: 'Arc',
    subtitle: '弧光冷萃紫',
    primary: '#6E56CF',
    secondary: '#8E77E6',
    border: '#6E56CF',
    surface: '#F5F2FF',
  },
  {
    id: 'supabase',
    title: 'Supabase',
    subtitle: '翡翠松石绿',
    primary: '#2B9A66',
    secondary: '#3EB47D',
    border: '#2B9A66',
    surface: '#EFFBF5',
  },
  {
    id: 'teal',
    title: 'Teal',
    subtitle: '深海静谧青',
    primary: '#0D9488',
    secondary: '#26B0A4',
    border: '#0D9488',
    surface: '#F0FDFA',
  },
  {
    id: 'amber',
    title: 'Amber',
    subtitle: '琥珀暖棕金',
    primary: '#D97706',
    secondary: '#EB9428',
    border: '#D97706',
    surface: '#FFFBEB',
  },
  {
    id: 'minimal',
    title: 'Minimal',
    subtitle: '极简石墨黑',
    primary: '#18181B',
    secondary: '#52525B',
    border: '#18181B',
    surface: '#F4F4F5',
  },
] as const satisfies readonly ThemeOption[];

export type ThemeId = (typeof THEME_OPTIONS)[number]['id'];

export function getStoredTheme(): ThemeId {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    const option = THEME_OPTIONS.find((theme) => theme.id === stored);
    if (option) return option.id;
  } catch {
    // 浏览器禁用本地存储时使用默认主题。
  }
  return 'apple';
}

function rgbChannels(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `${value >> 16} ${(value >> 8) & 255} ${value & 255}`;
}

function syncThemeVariables(option: ThemeOption) {
  const root = document.documentElement;
  const variables = {
    '--theme-primary': option.primary,
    '--theme-secondary': option.secondary,
    '--theme-border': option.border,
    '--theme-surface': option.surface,
    '--color-primary': option.primary,
    '--color-primary-hover': option.secondary,
    '--color-primary-soft': option.surface,
    '--accent': rgbChannels(option.primary),
    '--accent-hover': rgbChannels(option.secondary),
    '--accent-text': rgbChannels(option.primary),
    '--accent-contrast': '255 255 255',
    '--accent-secondary': rgbChannels(option.secondary),
    '--accent-soft': rgbChannels(option.surface),
  };
  Object.entries(variables).forEach(([name, value]) => root.style.setProperty(name, value));
}

export function applyTheme(theme: ThemeId) {
  const option = THEME_OPTIONS.find((item) => item.id === theme) ?? THEME_OPTIONS[0];
  document.documentElement.dataset.theme = option.id;
  syncThemeVariables(option);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', option.surface);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, option.id);
  } catch {
    // 主题仍在当前页面生效，仅在无法写入时不持久化。
  }
}
