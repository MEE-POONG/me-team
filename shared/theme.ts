export const themeChoices = {
  mode: { light: 'สว่าง', dark: 'มืด', system: 'ตามอุปกรณ์' },
  backdrop: { plain: 'สีพื้น', aurora: 'ไล่สี', grid: 'ตาราง', dots: 'ลายจุด', photo: 'รูปของฉัน' },
  font: { original: 'มาตรฐาน', system: 'ตามอุปกรณ์', serif: 'ตัวอักษรมีเชิง' },
  cards: { classic: 'มาตรฐาน', square: 'มุมเหลี่ยม', rounded: 'มุมโค้ง' },
  fit: { cover: 'เต็มพื้นที่', repeat: 'เรียงซ้ำ' },
} as const;

export interface Theme {
  accent: string;
  mode: keyof typeof themeChoices.mode;
  backdrop: keyof typeof themeChoices.backdrop;
  font: keyof typeof themeChoices.font;
  cards: keyof typeof themeChoices.cards;
  fit: keyof typeof themeChoices.fit;
}

export const defaultTheme: Theme = {
  accent: 'blue', mode: 'light', backdrop: 'plain', font: 'original', cards: 'classic', fit: 'cover',
};

export const themePresets = [
  { id: 'classic', name: 'MeTeam', theme: defaultTheme },
  { id: 'lagoon', name: 'ลากูน', theme: { ...defaultTheme, accent: '#008b82', backdrop: 'aurora', cards: 'rounded' } },
  { id: 'peach', name: 'พีชโซดา', theme: { ...defaultTheme, accent: '#db6350', backdrop: 'dots', cards: 'rounded' } },
  { id: 'ink', name: 'หมึกคราม', theme: { ...defaultTheme, accent: '#635bca', backdrop: 'grid', mode: 'dark', cards: 'square' } },
  { id: 'leaf', name: 'สวนเขียว', theme: { ...defaultTheme, accent: 'green', backdrop: 'grid', font: 'serif' } },
  { id: 'night', name: 'แสงเหนือ', theme: { ...defaultTheme, accent: '#b751a5', backdrop: 'aurora', mode: 'dark', cards: 'rounded' } },
] as const satisfies readonly {id: string; name: string; theme: Theme}[];

export const themeHexPattern = /^#[0-9a-f]{6}$/i;
export const themeColor = (accent: string) => accent === 'blue' ? '#2155d6' : accent === 'green' ? '#147655' : accent;

export function normalizeThemeAccent(value: unknown): string | undefined {
  if (value === 'blue' || value === 'green') return value;
  return typeof value === 'string' && themeHexPattern.test(value) ? value.toLowerCase() : undefined;
}

export function themeChoice<Key extends keyof typeof themeChoices>(key: Key, value: unknown) {
  return typeof value === 'string' && Object.hasOwn(themeChoices[key], value)
    ? value as keyof typeof themeChoices[Key] & string : undefined;
}

export function sameTheme(left: Theme, right: Theme) {
  return left.accent === right.accent && left.mode === right.mode && left.backdrop === right.backdrop
    && left.font === right.font && left.cards === right.cards && left.fit === right.fit;
}
