import { fileSize, type ListedAttachment } from './task-attachments';
import { ApiError, contentSkeleton, esc, icon } from './ui';

const imageTypes = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif'],
]);
const textTypes = new Set(['txt', 'md', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml']);
const archiveTypes = new Set(['zip', 'docx', 'xlsx']);
const textLimit = 256 * 1024;

export type AttachmentPreviewCache = { current?: { url: string; tag: string; blob: Blob } };

async function previewBlob(file: ListedAttachment | File, cache: AttachmentPreviewCache, signal: AbortSignal, prefixOnly: boolean) {
  if (file instanceof File) return prefixOnly ? file.slice(0, textLimit) : file;
  const cached = cache.current?.url === file.url ? cache.current : undefined;
  const headers = new Headers();
  if (prefixOnly) headers.set('Range', `bytes=0-${textLimit - 1}`);
  if (cached) headers.set('If-None-Match', cached.tag);
  const response = await fetch(file.url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, signal });
  signal.throwIfAborted();
  if (response.status === 304 && cached) return cached.blob;
  if (!response.ok) {
    if (cached) cache.current = undefined;
    throw new ApiError('เปิดตัวอย่างไฟล์ไม่ได้', response.status);
  }
  const received = await response.blob();
  signal.throwIfAborted();
  const blob = prefixOnly ? received.slice(0, textLimit) : received;
  const tag = response.headers.get('etag');
  cache.current = tag ? { url: file.url, tag, blob } : undefined;
  return blob;
}

export function openAttachmentPreview(file: ListedAttachment | File, cache: AttachmentPreviewCache) {
  const dialog = document.createElement('dialog');
  const downloadUrl = 'url' in file ? file.url : '';
  dialog.className = 'td-dialog td-file-preview';
  dialog.setAttribute('aria-label', `ดูตัวอย่าง ${file.name}`);
  dialog.innerHTML = `<header class="td-top">
    <div class="td-preview-title"><small>ดูตัวอย่างไฟล์</small><h2>${esc(file.name)}</h2><small>${fileSize(file.size)}</small></div>
    <form method="dialog"><button class="td-icon-btn" aria-label="ปิดตัวอย่าง" autofocus>${icon('x', 19)}</button></form>
  </header><div class="td-scroll td-preview-body"></div>
  <footer class="td-footer"><div class="td-preview-tools"></div>${downloadUrl ? `<a class="td-btn td-btn-secondary" download href="${esc(downloadUrl)}">${icon('arrow-down', 16)}ดาวน์โหลด</a>` : ''}</footer>`;
  const body = dialog.querySelector<HTMLElement>('.td-preview-body');
  const tools = dialog.querySelector<HTMLElement>('.td-preview-tools');
  const controller = new AbortController();
  const { signal } = controller;
  let imageUrl: string | undefined;

  function status(message: string) {
    const p = document.createElement('p');
    p.className = 'td-preview-status';
    p.setAttribute('role', 'status');
    p.textContent = message;
    body.replaceChildren(p);
  }

  async function load() {
    const extension = (file.name.match(/\.([\w]+)$/u)?.[1] ?? '').toLowerCase();
    const mime = imageTypes.get(extension);
    if (!mime && extension !== 'pdf' && !textTypes.has(extension) && !archiveTypes.has(extension)) {
      status('ไฟล์ชนิดนี้เปิดดูตัวอย่างไม่ได้');
      return;
    }
    const unavailable = downloadUrl ? 'เปิดตัวอย่างไฟล์ไม่ได้ ลองดาวน์โหลดไฟล์เพื่อเปิดดู' : 'เปิดตัวอย่างไฟล์นี้ไม่ได้';
    body.innerHTML = contentSkeleton('กำลังเปิดตัวอย่างไฟล์…', 'detail');
    try {
      const prefixOnly = textTypes.has(extension) && file.size > textLimit;
      const [blob, pdf, archive] = await Promise.all([
        previewBlob(file, cache, signal, prefixOnly),
        extension === 'pdf' ? import('./attachment-preview-pdf') : null,
        archiveTypes.has(extension) ? import('./attachment-preview-archive') : null,
      ]);
      signal.throwIfAborted();
      if (mime) {
        imageUrl = URL.createObjectURL(new Blob([blob], { type: mime }));
        const img = new Image();
        img.alt = file.name;
        img.className = 'td-preview-image';
        img.src = imageUrl;
        await img.decode();
        signal.throwIfAborted();
        body.replaceChildren(img);
      } else if (pdf) {
        await pdf.renderPdfPreview(blob, body, tools, signal, unavailable);
      } else if (archive) {
        await archive.renderArchivePreview(blob, extension, body, tools, signal, unavailable);
      } else {
        const pre = document.createElement('pre');
        pre.className = 'td-preview-text';
        pre.textContent = (await blob.text()) + (prefixOnly ? '\n\n… แสดงเฉพาะส่วนต้นของไฟล์' : '');
        signal.throwIfAborted();
        body.replaceChildren(pre);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        status('ไฟล์นี้ไม่อยู่ในรายการที่คุณเข้าถึงได้แล้ว');
        dialog.querySelector('[download]')?.remove();
      } else status(unavailable);
    }
  }

  dialog.addEventListener('close', () => {
    controller.abort();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    body.replaceChildren();
    tools.replaceChildren();
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return () => {
    controller.abort();
    if (dialog.open) dialog.close();
  };
}
