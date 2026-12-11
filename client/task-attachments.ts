import { attachmentPath, type Attachment } from '../shared/attachments';
import { esc, icon } from './ui';

export type ListedAttachment = Attachment & { url: string };

const fileSizeFormat = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 1 });

export function fileSize(bytes: number) {
  if (bytes < 1024) return fileSizeFormat.format(bytes) + ' B';
  if (bytes < 1024 ** 2) return fileSizeFormat.format(bytes / 1024) + ' KB';
  return fileSizeFormat.format(bytes / 1024 ** 2) + ' MB';
}

function fileLabel(file: { name: string; size: number }) {
  return `<span class="td-file-label"><span>${esc(file.name)}</span><small>${fileSize(file.size)}</small></span>`;
}

export function attachmentList(files: ListedAttachment[] | undefined, taskId: string, commentId?: string, removable = false) {
  const visible = (files ?? []).filter(file => file.url === attachmentPath(taskId, file.id, commentId));
  if (!visible.length) return '';
  return `<ul class="td-attachment-list">${visible.map(file => `<li class="td-attachment">
    <button type="button" class="td-file-link" data-act="preview-file" data-id="${esc(file.id)}" data-comment-id="${esc(commentId)}" aria-label="ดูตัวอย่าง ${esc(file.name)}" title="ดูตัวอย่าง">
      ${icon('clipboard-list', 17)}${fileLabel(file)}${icon('eye', 16)}
    </button>
    <a class="td-icon-btn" href="${esc(file.url)}" download aria-label="ดาวน์โหลด ${esc(file.name)}" title="ดาวน์โหลด">${icon('arrow-down', 16)}</a>
    ${removable ? `<button type="button" class="td-icon-btn" data-act="delete-task-file" data-id="${esc(file.id)}" aria-label="ลบไฟล์ ${esc(file.name)}">${icon('trash-2', 16)}</button>` : ''}
  </li>`).join('')}</ul>`;
}

export function attachmentDraftList(files: File[], scope: 'task' | 'comment') {
  if (!files.length) return '';
  return `<ul class="td-attachment-list">${files.map((file, index) => `<li class="td-attachment">
    <button type="button" class="td-file-link" data-act="preview-file-draft" data-scope="${scope}" data-index="${index}" aria-label="ดูตัวอย่าง ${esc(file.name)}" title="ดูตัวอย่าง">${icon('clipboard-list', 17)}${fileLabel(file)}${icon('eye', 16)}</button>
    <button type="button" class="td-icon-btn" data-act="remove-file-draft" data-scope="${scope}" data-index="${index}" aria-label="เอาไฟล์ ${esc(file.name)} ออก">${icon('x', 16)}</button>
  </li>`).join('')}</ul>`;
}

export function fileUploadForm(files: File[]) {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  return form;
}

export function taskUploadPayload(task: object, files: File[]) {
  if (!files.length) return task;
  const form = fileUploadForm(files);
  form.set('task', JSON.stringify(task));
  return form;
}
