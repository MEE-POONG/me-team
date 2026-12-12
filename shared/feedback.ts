import type { WorkspacePage } from './routes.ts';

export const feedbackCategories = {
  bug:'บั๊ก', feature:'ฟีเจอร์', question:'คำถาม', duplicate:'รายการซ้ำ',
} as const;
export type FeedbackCategory = keyof typeof feedbackCategories;

export const feedbackPages: Record<WorkspacePage,string> = {
  overview:'ภาพรวมงาน', tasks:'รายการงาน', mine:'งานของฉัน', shared:'งานที่แชร์กับฉัน',
  inbox:'การแจ้งเตือน', trash:'ถังขยะ', profile:'แก้ไขโปรไฟล์', project:'โปรเจกต์', projects:'โปรเจกต์ทั้งหมด', guide:'คู่มือการใช้งาน',
};

export const feedbackContextFields = {
  steps:'ขั้นตอนที่ทำ', observed:'ผลที่เห็น', expected:'ผลที่คาด',
} as const;
export const feedbackContextLimit = 1500;
export type FeedbackContext = {page?:WorkspacePage} & Partial<Record<keyof typeof feedbackContextFields,string>>;

export function sanitizeFeedbackContextText(text:string) {
  return text.trim()
    .replace(/(?:https?:\/\/|\/\/[a-z0-9.-]+|www\.|\/(?:workspace|api)(?=[/?#]|\s|$))[^\s<>"']*/gi,'[ลิงก์]')
    .replace(/\b(?:cookie|set-cookie|authorization)\s*:\s*[^\r\n]+/gi,'[ปิดบัง]')
    .replace(/(?:\b(?:password|passcode|(?:access[ _-]|refresh[ _-])?token|(?:client[ _-])?secret|api[ _-]?key|session(?:[ _-]?id)?)\b|รหัสผ่าน|รหัสลับ)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,'[ปิดบัง]')
    .slice(0,feedbackContextLimit);
}
