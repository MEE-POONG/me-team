import { defaultTheme, normalizeThemeAccent, themeChoice, themeColor, type Theme } from '../shared/theme';

export const themeStorageKey = 'meteam-theme';
const themeImagePath = /^\/api\/theme\/image\/[\da-f-]{36}$/;

const fromHex = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
const toHex = (channels: number[]) => '#' + channels.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');

function luminance(channels: number[]) {
  const [red, green, blue] = channels.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function legibleColor(hex: string, background: string, minimum: number) {
  const color = fromHex(hex);
  const base = luminance(fromHex(background));
  const target = base > 0.5 ? 0 : 255;
  for (let percent = 0; percent <= 100; percent += 5) {
    const mixed = color.map(value => Math.round(value + (target - value) * percent / 100));
    const light = luminance(mixed);
    if ((Math.max(base, light) + 0.05) / (Math.min(base, light) + 0.05) >= minimum) return toHex(mixed);
  }
  return target === 0 ? '#000000' : '#ffffff';
}

function computeThemePalette(theme: Theme) {
  const hue = themeColor(theme.accent);
  return {
    hue,
    readableLight: legibleColor(hue, '#eef3fa', 5.1),
    readableDark: legibleColor(hue, '#233146', 5.1),
    primary: legibleColor(hue, '#ffffff', 6.4),
  };
}

export function paintTheme(element: HTMLElement, theme: Theme = defaultTheme, imageUrl?: string) {
  const palette = computeThemePalette(theme);
  element.dataset.accent = theme.accent.startsWith('#') ? 'custom' : theme.accent;
  element.dataset.mode = theme.mode;
  element.dataset.themeBackdrop = theme.backdrop;
  element.dataset.themeFont = theme.font;
  element.dataset.themeCards = theme.cards;
  element.dataset.themeFit = theme.fit;
  element.style.setProperty('--theme-hue', palette.hue);
  element.style.setProperty('--theme-readable-light', palette.readableLight);
  element.style.setProperty('--theme-readable-dark', palette.readableDark);
  element.style.setProperty('--theme-primary', palette.primary);
  if (theme.backdrop === 'photo' && imageUrl) element.style.setProperty('--theme-photo', `url(${JSON.stringify(imageUrl)})`);
  else element.style.removeProperty('--theme-photo');
}

export function rememberTheme(theme: Theme, imageUrl?: string) {
  try {
    const palette = computeThemePalette(theme);
    const safeImageUrl = theme.backdrop === 'photo' && typeof imageUrl === 'string' && themeImagePath.test(imageUrl)
      ? imageUrl
      : undefined;
    localStorage.setItem(themeStorageKey, JSON.stringify({
      theme,
      imageUrl: safeImageUrl,
      ...palette,
    }));
  } catch {
    // Ignore storage failures in restricted browsing modes.
  }
}

export function forgetTheme() {
  try {
    localStorage.removeItem(themeStorageKey);
  } catch {
    // Ignore storage failures in restricted browsing modes.
  }
}

export function restoreCachedTheme(element: HTMLElement) {
  try {
    const raw = localStorage.getItem(themeStorageKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    const candidate = saved?.theme;
    if (!candidate || typeof candidate !== 'object') return;
    const accent = normalizeThemeAccent(candidate.accent);
    const mode = themeChoice('mode', candidate.mode);
    const backdrop = themeChoice('backdrop', candidate.backdrop);
    const font = themeChoice('font', candidate.font);
    const cards = themeChoice('cards', candidate.cards);
    const fit = themeChoice('fit', candidate.fit);
    if (!accent || !mode || !backdrop || !font || !cards || !fit) return;
    const imageUrl = typeof saved.imageUrl === 'string' && themeImagePath.test(saved.imageUrl) ? saved.imageUrl : undefined;
    paintTheme(element, { accent, mode, backdrop, font, cards, fit }, imageUrl);
  } catch {
    // Ignore malformed or blocked storage values.
  }
}
