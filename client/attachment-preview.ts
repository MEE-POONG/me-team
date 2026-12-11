import { fileSize, type ListedAttachment } from './task-attachments';
import { contentSkeleton, esc, icon } from './ui';

const imageTypes = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif'],
]);
const textTypes = new Set(['txt', 'md', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml']);
const archiveTypes = new Set(['zip', 'docx', 'xlsx']);
const textLimit = 256 * 1024;

export function openAttachmentPreview(file: ListedAttachment | File) {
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
      let blob: Blob;
      if (file instanceof File) blob = file;
      else {
        const response = await fetch(downloadUrl, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
        if ([401, 403, 404].includes(response.status)) {
          status('ไฟล์นี้ไม่อยู่ในรายการที่คุณเข้าถึงได้แล้ว');
          dialog.querySelector('[download]')?.remove();
          return;
        }
        if (!response.ok) throw new Error('Attachment request failed');
        blob = await response.blob();
      }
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
      } else if (extension === 'pdf') {
        const { renderPdfPreview } = await import('./attachment-preview-pdf');
        await renderPdfPreview(blob, body, tools, signal, unavailable);
      } else if (archiveTypes.has(extension)) {
        const { renderArchivePreview } = await import('./attachment-preview-archive');
        await renderArchivePreview(blob, extension, body, tools, signal, unavailable);
      } else {
        const pre = document.createElement('pre');
        pre.className = 'td-preview-text';
        pre.textContent = (await blob.slice(0, textLimit).text()) + (blob.size > textLimit ? '\n\n… แสดงเฉพาะส่วนต้นของไฟล์' : '');
        signal.throwIfAborted();
        body.replaceChildren(pre);
      }
    } catch {
      if (!signal.aborted) status(unavailable);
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
