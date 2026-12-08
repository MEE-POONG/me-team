export const usernamePattern = '[A-Za-z0-9_\\-]{3,30}';
export const usernameHint = 'ใช้ตัวอักษรอังกฤษ ตัวเลข ขีดล่าง (_) หรือขีดกลาง (-) 3–30 ตัว';
export const googleSetupPath = '/api/auth/google/setup';
export const signupCodeLength = 6;

const usernameFormat = new RegExp(`^${usernamePattern}$`);

export function normalizeUsername(value:unknown):string | null {
  if (typeof value !== 'string' || value.length > 30) return null;
  const username = value.trim();
  return usernameFormat.test(username) ? username.toLowerCase() : null;
}
