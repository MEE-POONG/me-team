import { api, esc, imagePath, type ImageEntity } from './ui';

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
  const existing = /^\/api\/(users|workspaces|projects|tasks)\/[\w-]+\/image(?:\?v=[\w-]+)?$/.test(currentUrl);
  return `<fieldset class="entity-image-editor"><legend>${esc(label)}</legend>
    ${existing ? `<figure class="image-choice"><figcaption>รูปปัจจุบัน</figcaption><img class="entity-image-preview" src="${esc(currentUrl)}" alt="${esc(label)}ปัจจุบัน"></figure>` : ''}
    <figure class="image-choice" data-image-preview hidden><figcaption>ตัวอย่างรูปที่เลือก</figcaption><img class="entity-image-preview" alt="ตัวอย่าง${esc(label)}"></figure>
    <label class="field">${existing ? 'เลือกรูปใหม่' : 'เลือกรูป'}<input data-image-file type="file" accept="${imageTypes.join(',')}"></label>
    <small data-image-error role="alert"></small>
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

export function bindImagePreviews(dialog: HTMLDialogElement) {
  const select = dialogPreviewUrl(dialog);
  dialog.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-image-file], [data-image-remove]')) return;
    const editor = input.closest('fieldset')!;
    const picker = editor.querySelector<HTMLInputElement>('[data-image-file]')!;
    const remove = editor.querySelector<HTMLInputElement>('[data-image-remove]');
    if (input === remove && remove.checked) picker.value = '';
    const file = picker.files?.[0];
    if (file && remove) remove.checked = false;
    const problem = file ? checkImage(file) : '';
    picker.setCustomValidity(problem);
    editor.querySelector('[data-image-error]')!.textContent = problem;
    const preview = editor.querySelector<HTMLElement>('[data-image-preview]')!;
    const image = preview.querySelector('img')!;
    const url = select(problem ? undefined : file);
    preview.hidden = !url;
    if (url) image.src = url;
    else image.removeAttribute('src');
  });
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

export async function saveEntityImage(kind: ImageEntity, id: string, container: ParentNode) {
  await validateImageSelection(container);
  const picker = container.querySelector<HTMLInputElement>('[data-image-file]');
  const remove = container.querySelector<HTMLInputElement>('[data-image-remove]');
  const file = picker?.files?.[0];
  if (file) {
    const data = new FormData();
    data.set('image', file);
    await api(imagePath(kind, id), 'PUT', data);
    picker.value = '';
  } else if (remove?.checked) {
    await api(imagePath(kind, id), 'DELETE');
    remove.checked = false;
  }
}
