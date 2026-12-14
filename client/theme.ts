import { defaultTheme, normalizeThemeAccent, normalizeThemeCustomization, themeChoice, themeColor, themeColors, type Theme, type ThemeCustomization } from '../shared/theme';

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

function mixColor(from: string, to: string, weight: number) {
  const target = fromHex(to);
  return toHex(fromHex(from).map((channel, index) => channel + (target[index] - channel) * weight));
}

function paletteSurface(hex: string, mode: 'light' | 'dark') {
  const light = mode === 'light';
  const neutral = light ? '#ffffff' : '#000000';
  for (let step = 0; step <= 20; step++) {
    const color = mixColor(hex, neutral, step / 20);
    const brightness = luminance(fromHex(color));
    if (light ? brightness >= 0.74 : brightness <= 0.095) return color;
  }
  return neutral;
}

function paletteFor(settings: ThemeCustomization, hue: string, mode: 'light' | 'dark') {
  const background = settings.background ? paletteSurface(settings.background, mode) : themeColors.background[mode];
  const surface = settings.surface ? paletteSurface(settings.surface, mode) : themeColors.surface[mode];
  const navigation = settings.navigation ? paletteSurface(settings.navigation, mode) : themeColors.navigation[mode];
  const secondary = settings.surface ? mixColor(surface, mode === 'light' ? '#e3eaf6' : '#354258', 0.24)
    : mode === 'light' ? '#f3f7fe' : '#233146';
  const candidates = [background, surface, navigation, secondary].sort((left, right) => luminance(fromHex(left)) - luminance(fromHex(right)));
  const reference = mode === 'light' ? candidates[0] : candidates.at(-1)!;
  const text = legibleColor(settings.text ?? themeColors.text[mode], reference, 7);
  const muted = legibleColor(mixColor(text, reference, 0.33), reference, 4.8);
  const accent = legibleColor(hue, reference, 5.1);
  return { background, surface, navigation, secondary, text, muted, accent };
}

const paletteKeys = ['background', 'surface', 'navigation', 'secondary', 'text', 'muted', 'accent'] as const;

function paintPalette(element: HTMLElement, settings: ThemeCustomization, hue: string) {
  const enabled = Boolean(settings.background || settings.surface || settings.navigation || settings.text);
  element.toggleAttribute('data-theme-palette', enabled);
  if (!enabled) {
    for (const key of paletteKeys) element.style.removeProperty(`--theme-palette-${key}`);
    return;
  }
  const light = paletteFor(settings, hue, 'light');
  const dark = paletteFor(settings, hue, 'dark');
  for (const key of paletteKeys) element.style.setProperty(`--theme-palette-${key}`, `light-dark(${light[key]}, ${dark[key]})`);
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
  const settings = theme.custom ?? {};
  paintPalette(element, settings, palette.hue);
  element.setAttribute('data-theme-density', settings.density ?? 'default');
  element.setAttribute('data-theme-shadow', settings.shadow ?? 'default');
  element.toggleAttribute('data-theme-radius', settings.radius !== undefined);
  const variables = {
    '--theme-text-scale': settings.textScale === undefined ? undefined : String(settings.textScale / 100),
    '--theme-custom-card-radius': settings.radius === undefined ? undefined : `${settings.radius}px`,
    '--theme-photo-position': settings.photoPosition,
    '--theme-custom-photo-veil': settings.photoVeil === undefined ? undefined
      : `light-dark(rgb(255 255 255 / ${settings.photoVeil}%), rgb(12 18 29 / ${settings.photoVeil}%))`,
  };
  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined) element.style.removeProperty(key);
    else element.style.setProperty(key, value);
  }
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
    paintTheme(element, { accent, mode, backdrop, font, cards, fit, custom: normalizeThemeCustomization(candidate.custom) }, imageUrl);
  } catch {
    // Ignore malformed or blocked storage values.
  }
}
