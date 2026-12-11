import { taskLinkPath } from '../shared/routes';
import { showNotice } from './notice';
import { esc, icon } from './ui';

export function taskCardId(id: string) {
  return `<span class="mt-card-id" title="ID ${esc(id)}">#${esc(id.slice(0, 8).toUpperCase())}</span>`;
}

export function copyTaskLinkButton(id: string, action: 'data-action' | 'data-act' = 'data-action') {
  return `<button type="button" class="mt-icon-button mt-copy-task-link" ${action}="copy-task-link" data-id="${esc(id)}"
    aria-label="คัดลอกลิงก์งาน" title="คัดลอกลิงก์งาน">${icon('link', 16)}</button>`;
}

export async function copyTaskLink(id: string, notify: (message: string) => void) {
  const url = new URL(taskLinkPath(id), location.origin).href;
  try {
    await navigator.clipboard.writeText(url);
    notify('คัดลอกลิงก์งานแล้ว');
  } catch {
    showNotice(url, 'ลิงก์ตรงไปยังงาน');
  }
}
