import { api, esc, imagePath, type ImageEntity } from './ui';

export { imagePath, entityImageSrc, type ImageEntity } from './ui';
export const imageTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const validatedFiles = new WeakSet<File>();

export async function checkImage(file: File): Promise<string> {
  if (!file.size) return 'รูปที่เลือกเป็นไฟล์ว่าง';
  if (file.size > 20 * 1024 * 1024) return 'กรุณาเลือกรูปขนาดไม่เกิน 20 MB';
  if (!/\.(?:jpe?g|png|gif|webp)$/i.test(file.name) || (file.type && !imageTypes.includes(file.type))) return 'กรุณาเลือกไฟล์ JPG, PNG, GIF หรือ WebP';
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(file); }
    catch { return ''; } // The server validates formats which the browser cannot decode.
    const tooSmall = bitmap.width < 1080 || bitmap.height < 1080;
    bitmap.close();
    if (tooSmall) return 'รูปต้องกว้างและสูงอย่างน้อยด้านละ 1080 พิกเซล';
  }
  return '';
}

export function imageEditor(label: string, currentUrl = '') {
  const existing = /^\/api\/(users|workspaces|projects|tasks)\/[\w-]+\/image(?:\?v=[\w-]+)?$/.test(currentUrl);
  return `<fieldset class="entity-image-editor"><legend>${esc(label)}</legend>
    ${existing ? `<img class="entity-image-preview" src="${esc(currentUrl)}" alt="${esc(label)}ปัจจุบัน">` : ''}
    <label class="field">${existing ? 'เลือกรูปใหม่' : 'เลือกรูป'}<input data-image-file type="file" accept="${imageTypes.join(',')}"></label>
    <small>JPG, PNG, GIF หรือ WebP · ไม่เกิน 20 MB · กว้างและสูงอย่างน้อย 1080 พิกเซล</small>
    ${existing ? '<label class="entity-image-remove"><input data-image-remove type="checkbox"> ลบรูปปัจจุบัน</label>' : ''}
  </fieldset>`;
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
