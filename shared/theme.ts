export const themeChoices = {
  mode: { light: 'สว่าง', dark: 'มืด', system: 'ตามอุปกรณ์' },
  backdrop: { plain: 'สีพื้น', aurora: 'ไล่สี', grid: 'ตาราง', dots: 'ลายจุด', photo: 'รูปของฉัน' },
  font: {
    original: 'Noto Sans Thai (มาตรฐาน)', anuphan: 'Anuphan', kanit: 'Kanit',
    sarabun: 'Sarabun', serif: 'Noto Serif Thai', system: 'ตามอุปกรณ์',
  },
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

export const themePresetGroups = { everyday: 'ใช้ทุกวัน', dark: 'โหมดมืด', festivals: 'เทศกาล' } as const;

export const themePresets = [
  { id: 'classic', name: 'MeTeam', group: 'everyday', theme: defaultTheme },
  { id: 'lagoon', name: 'ลากูน', group: 'everyday', theme: { ...defaultTheme, accent: '#008b82', backdrop: 'aurora', cards: 'rounded' } },
  { id: 'peach', name: 'พีชโซดา', group: 'everyday', theme: { ...defaultTheme, accent: '#db6350', backdrop: 'dots', cards: 'rounded' } },
  { id: 'leaf', name: 'สวนเขียว', group: 'everyday', theme: { ...defaultTheme, accent: 'green', backdrop: 'grid', font: 'serif' } },
  { id: 'lavender', name: 'ลาเวนเดอร์', group: 'everyday', theme: {
    ...defaultTheme, accent: '#7854b5', backdrop: 'aurora', cards: 'rounded', font: 'anuphan',
    custom: { background: '#f4eefd', surface: '#fffaff', navigation: '#eee5fa' },
  } },
  { id: 'linen', name: 'กระดาษลินิน', group: 'everyday', theme: {
    ...defaultTheme, accent: '#896748', font: 'sarabun', cards: 'square',
    custom: { background: '#fcf6ea', surface: '#fffcf6', navigation: '#f3ead9', text: '#3b2e25', shadow: 'flat' },
  } },
  { id: 'river', name: 'ฟ้าริมแม่น้ำ', group: 'everyday', theme: {
    ...defaultTheme, accent: '#36699f', font: 'anuphan', backdrop: 'grid',
    custom: { background: '#edf5ff', navigation: '#e6f0fa' },
  } },
  { id: 'mint', name: 'มินต์ครีม', group: 'everyday', theme: {
    ...defaultTheme, accent: '#267e65', font: 'kanit', backdrop: 'dots', cards: 'rounded',
    custom: { background: '#effaf4', navigation: '#e5f4ec', surface: '#fbfffd', shadow: 'soft' },
  } },
  { id: 'graphite', name: 'กราไฟต์', group: 'everyday', theme: {
    ...defaultTheme, accent: '#536476', cards: 'square', font: 'system',
    custom: { background: '#f6f8fa', navigation: '#ebeff3', shadow: 'flat' },
  } },
  { id: 'ink', name: 'หมึกคราม', group: 'dark', theme: { ...defaultTheme, accent: '#635bca', backdrop: 'grid', mode: 'dark', cards: 'square' } },
  { id: 'night', name: 'แสงเหนือ', group: 'dark', theme: { ...defaultTheme, accent: '#b751a5', backdrop: 'aurora', mode: 'dark', cards: 'rounded' } },
  { id: 'midnight', name: 'ฟ้าเที่ยงคืน', group: 'dark', theme: {
    ...defaultTheme, accent: '#69b9ff', mode: 'dark', backdrop: 'dots', font: 'anuphan',
    custom: { background: '#0b172d', surface: '#15263e', navigation: '#101e33' },
  } },
  { id: 'forest', name: 'ป่ายามค่ำ', group: 'dark', theme: {
    ...defaultTheme, accent: '#58c898', mode: 'dark', backdrop: 'aurora', font: 'sarabun',
    custom: { background: '#0d1c17', surface: '#192d24', navigation: '#14241d' },
  } },
  { id: 'obsidian', name: 'ออบซิเดียน', group: 'dark', theme: {
    ...defaultTheme, accent: '#a0a9b9', mode: 'dark', cards: 'square', font: 'system',
    custom: { background: '#121315', surface: '#222426', navigation: '#191a1c', shadow: 'flat' },
  } },
  { id: 'ember', name: 'ถ่านอุ่น', group: 'dark', theme: {
    ...defaultTheme, accent: '#f0a265', mode: 'dark', backdrop: 'aurora', font: 'kanit',
    custom: { background: '#221713', surface: '#34241d', navigation: '#2c1d17' },
  } },
  { id: 'songkran', name: 'สงกรานต์', group: 'festivals', theme: {
    ...defaultTheme, accent: '#0879a1', backdrop: 'aurora', cards: 'rounded', font: 'kanit',
    custom: { background: '#ebfbff', surface: '#f8fdff', navigation: '#dff5fb' },
  } },
  { id: 'loy-krathong', name: 'ลอยกระทง', group: 'festivals', theme: {
    ...defaultTheme, accent: '#edbe67', mode: 'dark', backdrop: 'aurora', font: 'serif',
    custom: { background: '#15152a', surface: '#26213e', navigation: '#1c1832', text: '#fff1d6' },
  } },
  { id: 'new-year', name: 'ปีใหม่', group: 'festivals', theme: {
    ...defaultTheme, accent: '#ffcf75', mode: 'dark', backdrop: 'dots', font: 'kanit', cards: 'rounded',
    custom: { background: '#151522', surface: '#252737', navigation: '#20212e' },
  } },
  { id: 'lunar-new-year', name: 'ตรุษจีน', group: 'festivals', theme: {
    ...defaultTheme, accent: '#b82833', backdrop: 'grid', cards: 'rounded', font: 'sarabun',
    custom: { background: '#fff3e4', surface: '#fffaf1', navigation: '#f9e1cc', text: '#57232a' },
  } },
  { id: 'valentine', name: 'วาเลนไทน์', group: 'festivals', theme: {
    ...defaultTheme, accent: '#ae3e6a', backdrop: 'aurora', cards: 'rounded', font: 'anuphan',
    custom: { background: '#fff0f6', surface: '#fffbfd', navigation: '#fbe3ee' },
  } },
  { id: 'vegetarian-festival', name: 'เทศกาลกินเจ', group: 'festivals', theme: {
    ...defaultTheme, accent: '#98721a', backdrop: 'grid', font: 'sarabun',
    custom: { background: '#fff9db', surface: '#fffef4', navigation: '#f8edbd', text: '#48361a' },
  } },
  { id: 'halloween', name: 'ฮาโลวีน', group: 'festivals', theme: {
    ...defaultTheme, accent: '#ff984c', mode: 'dark', backdrop: 'dots', cards: 'square', font: 'kanit',
    custom: { background: '#201323', surface: '#321f36', navigation: '#2a182e' },
  } },
  { id: 'christmas', name: 'คริสต์มาส', group: 'festivals', theme: {
    ...defaultTheme, accent: '#a13846', backdrop: 'dots', cards: 'rounded', font: 'sarabun',
    custom: { background: '#edf7ee', surface: '#fffcf7', navigation: '#dfefe0', text: '#204332' },
  } },
  { id: 'pride', name: 'ไพรด์', group: 'festivals', theme: {
    ...defaultTheme, accent: '#7652d3', backdrop: 'aurora', cards: 'rounded', font: 'anuphan',
    custom: { background: '#fdf2fb', surface: '#fffafc', navigation: '#e6efff', text: '#402b65' },
  } },
  { id: 'yi-peng', name: 'ยี่เป็ง', group: 'festivals', theme: {
    ...defaultTheme, accent: '#e6a656', mode: 'dark', backdrop: 'grid', font: 'serif', cards: 'rounded',
    custom: { background: '#271911', surface: '#372a1e', navigation: '#2d2117', text: '#faecd9' },
  } },
] as const satisfies readonly { id: string; name: string; group: keyof typeof themePresetGroups; theme: Theme }[];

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
