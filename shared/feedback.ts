import type { WorkspacePage } from './routes.ts';
import { workspaceRoutePath } from './routes.ts';

export const feedbackCategories = {
  bug:'บั๊ก', feature:'ฟีเจอร์', question:'คำถาม', duplicate:'รายการซ้ำ',
} as const;
export type FeedbackCategory = keyof typeof feedbackCategories;

export const feedbackPages: Record<WorkspacePage,string> = {
  overview:'ภาพรวมงาน', 'team-report':'รายงานการทำงานของทีม', tasks:'รายการงาน', mine:'งานของฉัน', shared:'งานที่แชร์กับฉัน', 'public-projects':'เยี่ยมชมงานสาธารณะ',
  inbox:'การแจ้งเตือน', feedback:'ข้อเสนอแนะ', trash:'ถังขยะ', profile:'แก้ไขโปรไฟล์', project:'โปรเจกต์', projects:'โปรเจกต์ทั้งหมด', guide:'คู่มือการใช้งาน',
};

export const feedbackReplyLimit = 4000;
export const feedbackThreadIdPattern = /^[\w-]{1,128}$/;
export const feedbackStatusLabels = {
  new:'รอรับเรื่อง', received:'รับเรื่องแล้ว', reviewing:'กำลังตรวจสอบ', 'needs-info':'รอข้อมูลเพิ่มเติม',
  'in-progress':'กำลังดำเนินการ', completed:'ดำเนินการแล้ว', declined:'ไม่สามารถดำเนินการได้',
} as const;
export type FeedbackStatus = keyof typeof feedbackStatusLabels;
export type FeedbackReply = {id:string; author:'owner' | 'support'; message:string; createdAt:string; status?:FeedbackStatus};
export type FeedbackSummary = {
  id:string; subject:string; category?:FeedbackCategory; status:FeedbackStatus; createdAt:string; lastActivityAt:string; unread:boolean;
};
export type FeedbackThread = FeedbackSummary & {
  message:string; context?:FeedbackContext; replies:FeedbackReply[]; lastSupportReplyId?:string;
};
export type FeedbackList = {items:FeedbackSummary[]; next?:string};

export function feedbackThreadPath(id?:string) {
  return workspaceRoutePath('feedback') + (id ? '?' + new URLSearchParams({thread:id}) : '');
}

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
