import { api, esc, icon, imagePath, type ImageEntity } from './ui';
import { showNotice } from './notice';

export { imagePath, entityImageSrc, type ImageEntity } from './ui';
export const imageTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const validatedFiles = new WeakSet<File>();

export function checkImage(file: File): string {
  if (!file.size) return 'รูปที่เลือกเป็นไฟล์ว่าง';
  if (file.size > 20 * 1024 * 1024) return 'กรุณาเลือกรูปขนาดไม่เกิน 20 MB';
  if (!/\.(?:jpe?g|png|gif|webp)$/i.test(file.name) || (file.type && !imageTypes.includes(file.type))) return 'กรุณาเลือกไฟล์ JPG, PNG, GIF หรือ WebP';
  return '';
}

export function imageEditor(label: string, currentUrl = '') {
  const existing = /^\/api\/(?:(?:users|workspaces|projects|tasks)\/[\w-]+\/image(?:\?v=[\w-]+)?|theme\/image\/[\da-f-]{36})$/.test(currentUrl);
  return `<fieldset class="entity-image-editor"><legend>${esc(label)}</legend>
    ${existing ? `<figure class="image-choice" data-image-current><figcaption>รูปปัจจุบัน</figcaption><img class="entity-image-preview" src="${esc(currentUrl)}" alt="${esc(label)}ปัจจุบัน"></figure>` : ''}
    <figure class="image-choice" data-image-preview hidden><figcaption>ตัวอย่างรูปที่เลือก</figcaption><img class="entity-image-preview" alt="ตัวอย่าง${esc(label)}"></figure>
    <div class="entity-file-field">
      <label class="field"><span>${existing ? 'เลือกรูปใหม่' : 'เลือกรูป'}</span><span class="entity-file-picker">
        <input data-image-file type="file" accept="${imageTypes.join(',')}" aria-label="${existing ? 'เลือกรูปใหม่' : 'เลือกรูป'}">
        <span class="entity-file-button" aria-hidden="true">${icon('folder-open', 16)} เลือกไฟล์</span>
        <span class="entity-file-name" data-image-file-name aria-live="polite">ยังไม่ได้เลือกไฟล์</span>
      </span></label>
      <button type="button" class="entity-file-clear" data-clear-image-file aria-label="เอาไฟล์ที่เลือกออก" title="เอาไฟล์ที่เลือกออก" hidden>${icon('x', 16)}</button>
    </div>
    <small>JPG, PNG, GIF หรือ WebP · ไม่เกิน 20 MB · ระบบปรับขนาดรูปเล็กให้ · ผู้ที่มีลิงก์รูปเปิดดูได้</small>
    ${existing ? '<label class="entity-image-remove"><input data-image-remove type="checkbox"> ลบรูปปัจจุบัน</label>' : ''}
  </fieldset>`;
}

// A dialog owns its preview URLs, including when its form is redrawn for a retry.
export function dialogPreviewUrl(dialog: HTMLDialogElement) {
  let current: File | undefined;
  let url = '';
  function select(file?: File) {
    if (file !== current) {
      if (url) URL.revokeObjectURL(url);
      current = file;
      url = file ? URL.createObjectURL(file) : '';
    }
    return url;
  }
  dialog.addEventListener('close', () => select(), {once: true});
  return select;
}

export function bindImagePreviews(container: HTMLElement, signal?: AbortSignal) {
  let pageUrl = '';
  const select = container instanceof HTMLDialogElement ? dialogPreviewUrl(container) : (file?: File) => {
    if (pageUrl) URL.revokeObjectURL(pageUrl);
    pageUrl = file ? URL.createObjectURL(file) : '';
    return pageUrl;
  };
  signal?.addEventListener('abort', () => select(), {once: true});
  container.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-clear-image-file]');
    if (!button || button.disabled) return;
    const picker = button.closest('fieldset').querySelector<HTMLInputElement>('[data-image-file]');
    picker.value = '';
    picker.dispatchEvent(new Event('change', {bubbles: true}));
    picker.focus({preventScroll: true});
  }, {signal});
  container.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-image-file], [data-image-remove]')) return;
    const editor = input.closest('fieldset')!;
    const picker = editor.querySelector<HTMLInputElement>('[data-image-file]')!;
    const remove = editor.querySelector<HTMLInputElement>('[data-image-remove]');
    if (input === remove && remove.checked) picker.value = '';
    const file = picker.files?.[0];
    if (file && remove) remove.checked = false;
    const name = editor.querySelector<HTMLElement>('[data-image-file-name]');
    name.textContent = file?.name ?? 'ยังไม่ได้เลือกไฟล์';
    name.title = file?.name ?? '';
    editor.querySelector<HTMLElement>('[data-clear-image-file]').hidden = !file;
    const problem = file ? checkImage(file) : '';
    picker.setCustomValidity(problem);
    const preview = editor.querySelector<HTMLElement>('[data-image-preview]')!;
    const image = preview.querySelector('img')!;
    const url = select(problem ? undefined : file);
    preview.hidden = !url;
    if (url) image.src = url;
    else image.removeAttribute('src');
    if (problem) showNotice(problem);
  }, {signal});
}

export async function validateImageSelection(container: ParentNode) {
  const file = container.querySelector<HTMLInputElement>('[data-image-file]')?.files?.[0];
  if (!file) return;
  if (container.querySelector<HTMLInputElement>('[data-image-remove]')?.checked) throw new Error('กรุณาเลือกระหว่างเปลี่ยนรูปกับลบรูปปัจจุบัน');
  if (!validatedFiles.has(file)) {
    const error = await checkImage(file);
    if (error) throw new Error(error);
    validatedFiles.add(file);
  }
}

export async function saveEntityImage(kind: ImageEntity, id: string, container: ParentNode,
  {expectedPhoto,expectedWorkspaceId,request = api,isCurrent}: {expectedPhoto?: string; expectedWorkspaceId?:string; request?: typeof api; isCurrent?:()=>boolean} = {}) {
  await validateImageSelection(container);
  if (isCurrent && !isCurrent()) return false;
  const picker = container.querySelector<HTMLInputElement>('[data-image-file]');
  const remove = container.querySelector<HTMLInputElement>('[data-image-remove]');
  const file = picker?.files?.[0];
  const query = new URLSearchParams();
  if (expectedPhoto !== undefined) query.set('expectedPhoto',expectedPhoto);
  if (expectedWorkspaceId !== undefined) query.set('expectedWorkspaceId',expectedWorkspaceId);
  const path = imagePath(kind, id) + (query.size ? `?${query}` : '');
  if (file) {
    const data = new FormData();
    data.set('image', file);
    await request(path, 'PUT', data);
    if (!isCurrent || isCurrent()) {
      picker.value = '';
      picker.dispatchEvent(new Event('change', {bubbles: true}));
    }
    return true;
  } else if (remove?.checked) {
    await request(path, 'DELETE');
    if (!isCurrent || isCurrent()) remove.checked = false;
    return true;
  }
  return false;
}
