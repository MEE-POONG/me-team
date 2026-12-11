import { defaultTheme, themeColor, type Theme } from '../shared/theme';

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

export function paintTheme(element: HTMLElement, theme: Theme = defaultTheme, imageUrl?: string) {
  const hue = themeColor(theme.accent);
  element.dataset.accent = theme.accent.startsWith('#') ? 'custom' : theme.accent;
  element.dataset.mode = theme.mode;
  element.dataset.themeBackdrop = theme.backdrop;
  element.dataset.themeFont = theme.font;
  element.dataset.themeCards = theme.cards;
  element.dataset.themeFit = theme.fit;
  element.style.setProperty('--theme-hue', hue);
  element.style.setProperty('--theme-readable-light', legibleColor(hue, '#eef3fa', 5.1));
  element.style.setProperty('--theme-readable-dark', legibleColor(hue, '#233146', 5.1));
  element.style.setProperty('--theme-primary', legibleColor(hue, '#ffffff', 6.4));
  if (theme.backdrop === 'photo' && imageUrl) element.style.setProperty('--theme-photo', `url(${JSON.stringify(imageUrl)})`);
  else element.style.removeProperty('--theme-photo');
}
