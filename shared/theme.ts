export const themeChoices = {
  mode: { light: 'สว่าง', dark: 'มืด', system: 'ตามอุปกรณ์' },
  backdrop: { plain: 'สีพื้น', aurora: 'ไล่สี', grid: 'ตาราง', dots: 'ลายจุด', photo: 'รูปของฉัน' },
  font: { original: 'มาตรฐาน', system: 'ตามอุปกรณ์', serif: 'ตัวอักษรมีเชิง' },
  cards: { classic: 'มาตรฐาน', square: 'มุมเหลี่ยม', rounded: 'มุมโค้ง' },
  fit: { cover: 'เต็มพื้นที่', repeat: 'เรียงซ้ำ' },
} as const;

export const themeColors = {
  background: { label: 'พื้นพื้นที่ทำงาน', light: '#ffffff', dark: '#151e2c' },
  surface: { label: 'การ์ดและแผง', light: '#ffffff', dark: '#1b2636' },
  navigation: { label: 'แถบเมนู', light: '#f2f7ff', dark: '#172231' },
  text: { label: 'ข้อความ', light: '#172741', dark: '#edf3fc' },
} as const;

export const themeRanges = {
  textScale: { label: 'ขนาดตัวอักษร', min: 90, max: 125, value: 100, unit: '%' },
  radius: { label: 'ความโค้งของการ์ด', min: 0, max: 30, value: 12, unit: ' px' },
  photoVeil: { label: 'ความทึบของสีทับรูป', min: 65, max: 95, value: 78, unit: '%' },
} as const;

export const themeDetails = {
  density: { compact: 'กระชับ', comfortable: 'โปร่ง' },
  shadow: { flat: 'ไม่มีเงา', soft: 'เงาบาง', raised: 'เงาชัด' },
  photoPosition: { center: 'กึ่งกลาง', top: 'ด้านบน', bottom: 'ด้านล่าง', left: 'ด้านซ้าย', right: 'ด้านขวา' },
} as const;

export type ThemeCustomization = Partial<
  Record<keyof typeof themeColors, string> & Record<keyof typeof themeRanges, number>
  & { [Key in keyof typeof themeDetails]: keyof typeof themeDetails[Key] }
>;

export interface Theme {
  accent: string;
  mode: keyof typeof themeChoices.mode;
  backdrop: keyof typeof themeChoices.backdrop;
  font: keyof typeof themeChoices.font;
  cards: keyof typeof themeChoices.cards;
  fit: keyof typeof themeChoices.fit;
  custom?: ThemeCustomization;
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

export function normalizeThemeCustomization(input: unknown): ThemeCustomization | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const settings: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(themeColors, key) && typeof value === 'string' && themeHexPattern.test(value)) {
      settings[key] = value.toLowerCase();
    } else if (Object.hasOwn(themeRanges, key) && typeof value === 'number' && Number.isInteger(value)) {
      const { min, max } = themeRanges[key as keyof typeof themeRanges];
      if (value < min || value > max) return undefined;
      settings[key] = value;
    } else if (Object.hasOwn(themeDetails, key) && typeof value === 'string'
      && Object.hasOwn(themeDetails[key as keyof typeof themeDetails], value)) {
      settings[key] = value;
    } else return undefined;
  }
  return settings;
}

export function sameTheme(left: Theme, right: Theme) {
  const custom = Object.entries(left.custom ?? {});
  return left.accent === right.accent && left.mode === right.mode && left.backdrop === right.backdrop
    && left.font === right.font && left.cards === right.cards && left.fit === right.fit
    && custom.length === Object.keys(right.custom ?? {}).length
    && custom.every(([key, value]) => value === right.custom?.[key as keyof ThemeCustomization]);
}
