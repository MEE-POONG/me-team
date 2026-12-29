import { attachmentImageMime, attachmentPath, type Attachment } from '../shared/attachments';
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

function thumbnail(url: string) {
  return `<span class="td-file-thumbnail" aria-hidden="true"><span class="skeleton"></span>${icon('clipboard-list', 17)}
    <img data-file-thumbnail src="${esc(url)}" alt="" loading="lazy" decoding="async" width="112" height="84"></span>`;
}

function thumbnailStatus() {
  return '<span class="td-sr" data-file-thumbnail-status role="status">กำลังโหลดรูปตัวอย่าง</span>';
}

export function bindAttachmentThumbnails(dialog: HTMLDialogElement) {
  function showResult(event: Event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.hasAttribute('data-file-thumbnail')) return;
    const loaded = event.type === 'load';
    image.parentElement?.setAttribute('data-state', loaded ? 'ready' : 'unavailable');
    const status = image.closest('.td-attachment')?.querySelector('[data-file-thumbnail-status]');
    if (status) status.textContent = loaded ? '' : 'เปิดรูปตัวอย่างไม่ได้';
  }
  dialog.addEventListener('load', showResult, true);
  dialog.addEventListener('error', showResult, true);

  const urls = new Map<File, string>();
  function retain(files: File[]) {
    for (const [file, url] of urls) {
      if (files.includes(file)) continue;
      URL.revokeObjectURL(url);
      urls.delete(file);
    }
  }
  dialog.addEventListener('close', () => retain([]), {once: true});
  return {retain, url(file: File) {
    if (!attachmentImageMime(file.name)) return '';
    const url = urls.get(file) ?? URL.createObjectURL(file);
    urls.set(file, url);
    return url;
  }};
}

export function attachmentList(files: ListedAttachment[] | undefined, taskId: string, commentId?: string, removable = false) {
  const visible = (files ?? []).filter(file => file.url === attachmentPath(taskId, file.id, commentId));
  if (!visible.length) return '';
  return `<ul class="td-attachment-list">${visible.map(file => {
    const isImage = attachmentImageMime(file.name);
    return `<li class="td-attachment">
    <button type="button" class="td-file-link" data-act="preview-file" data-id="${esc(file.id)}" data-comment-id="${esc(commentId)}" aria-label="ดูตัวอย่าง ${esc(file.name)}" title="ดูตัวอย่าง">
      ${isImage ? thumbnail(file.url + '?preview=thumbnail') : icon('clipboard-list', 17)}${fileLabel(file)}${icon('eye', 16)}
    </button>
    <a class="td-icon-btn" href="${esc(file.url)}" download aria-label="ดาวน์โหลด ${esc(file.name)}" title="ดาวน์โหลด">${icon('arrow-down', 16)}</a>
    ${removable ? `<button type="button" class="td-icon-btn" data-act="delete-task-media" data-id="${esc(file.id)}" data-comment-id="${esc(commentId)}" aria-label="ลบไฟล์ ${esc(file.name)}" title="ลบไฟล์">${icon('trash-2', 16)}</button>` : ''}
    ${isImage ? thumbnailStatus() : ''}
  </li>`;
  }).join('')}</ul>`;
}

export function attachmentDraftList(files: File[], scope: 'task' | 'comment', previewUrl: (file: File) => string) {
  if (!files.length) return '';
  return `<ul class="td-attachment-list">${files.map((file, index) => {
    const url = previewUrl(file);
    return `<li class="td-attachment">
    <button type="button" class="td-file-link" data-act="preview-file-draft" data-scope="${scope}" data-index="${index}" aria-label="ดูตัวอย่าง ${esc(file.name)}" title="ดูตัวอย่าง">${url ? thumbnail(url) : icon('clipboard-list', 17)}${fileLabel(file)}${icon('eye', 16)}</button>
    <button type="button" class="td-icon-btn" data-act="remove-file-draft" data-scope="${scope}" data-index="${index}" aria-label="เอาไฟล์ ${esc(file.name)} ออก">${icon('x', 16)}</button>
    ${url ? thumbnailStatus() : ''}
  </li>`;
  }).join('')}</ul>`;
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
