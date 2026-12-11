import type { WorkAccessReview, WorkImageReview } from '../shared/work-access';
import type { Person, Task } from './types';
import { api, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';

export function openWorkAccess(task:Task, team:Person[], refresh:()=>Promise<void>, restoreFocus:()=>void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog work-access-dialog';
  dialog.setAttribute('aria-labelledby','work-access-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="work-access-title">สมาชิกงาน · ${esc(task.title)}</h2>
    <button class="icon-btn" type="button" data-close aria-label="ปิด">${icon('x',18)}</button></div><div class="dialog-body">
    <div data-review></div><section class="work-image-review" aria-labelledby="work-image-title" data-image-review hidden>
      <h3 id="work-image-title">รูปจากลิงก์สาธารณะเดิม</h3><p class="form-help" data-image-count></p>
      <button class="secondary" type="button" data-migrate-images>ย้ายรูปและปิดลิงก์เดิม</button>
    </section><p class="form-help" role="status" data-result></p><p class="collaboration-error" role="alert"></p></div>`;
  const host = dialog.querySelector<HTMLElement>('[data-review]');
  const imagePanel = dialog.querySelector<HTMLElement>('[data-image-review]');
  const imageCount = imagePanel.querySelector<HTMLElement>('[data-image-count]');
  const imageButton = imagePanel.querySelector<HTMLButtonElement>('[data-migrate-images]');
  const error = dialog.querySelector('[role="alert"]');
  const status = dialog.querySelector('[data-result]');
  const path = `/api/tasks/${encodeURIComponent(task.id)}/work-access`;
  const close = () => {if (dialog.open) dialog.close();};
  let review:WorkAccessReview | undefined;
  let busy = false;

  function renderImages() {
    const pending = Boolean(review?.publicImages || review?.retiringImages);
    imagePanel.hidden = !pending;
    imageButton.hidden = !review?.restricted;
    if (!pending || !review) return;
    imageCount.textContent = review.restricted
      ? `รอย้าย ${review.publicImages} รูป · รอยืนยันว่าลิงก์เดิมปิดแล้ว ${review.retiringImages} รูป ระบบตรวจสำเนาส่วนตัวก่อนปิดลิงก์เดิม`
      : `ลิงก์เดิมอาจยังเปิดได้ ${review.publicImages} รูป เปิดใช้สิทธิ์เฉพาะงานเพื่อย้ายรูปเดิม`;
    imageButton.textContent = review.publicImages ? 'ย้ายรูปและปิดลิงก์เดิม' : 'ตรวจและปิดลิงก์ที่เหลือ';
  }

  function render() {
    const memberIds = new Set(review.memberIds);
    const owners = new Set(review.ownerIds);
    const suggestions = new Set(review.suggestedIds);
    const assigned = new Set(review.existingAssigneeIds);
    host.innerHTML = `<form><p class="form-help">${review.restricted ? 'เลือกสมาชิกที่เปิดและจัดการการ์ดกับงานย่อยได้' :
      'ตรวจรายชื่อก่อนจำกัดสิทธิ์ ทีมแนะนำรายชื่อจากคนที่เกี่ยวข้องเดิม เมื่อเปิดใช้ สมาชิกที่ไม่ได้เลือกจะเปิดงาน การ์ด และงานย่อยไม่ได้'}</p>
      ${review.legacyShares ? `<p class="form-help">การเปิดใช้จะยกเลิกคำเชิญและลิงก์แชร์เดิม ${review.legacyShares} รายการ</p>` : ''}
      <label class="field">ค้นหาสมาชิกทีม<input type="search" data-member-search autocomplete="off"></label>
      <fieldset class="board-move-fieldset"><legend>ผู้ที่เข้าถึงงานได้</legend><div class="work-access-people">${team.map(person=>{
        const owner = owners.has(person.id);
        const role = owner ? 'เจ้าของทีม' : assigned.has(person.id) ? 'ผู้รับผิดชอบเดิม' : !review.restricted && suggestions.has(person.id) ? 'เคยเกี่ยวข้องกับงาน' : '';
        return `<label class="board-move-item" data-work-person><input type="checkbox" name="memberId" value="${esc(person.id)}"${owner || memberIds.has(person.id) ? ' checked' : ''}${owner ? ' disabled' : ''}>
          <span aria-hidden="true">${avatar(person)}</span><span>${esc(person.name)}${role ? `<small>${role}</small>` : ''}</span></label>`;
      }).join('')}</div><p class="form-help" data-search-empty hidden>ไม่พบสมาชิกที่ตรงกับคำค้น</p></fieldset>
      <div class="form-footer"><button type="button" class="secondary" data-close>ปิด</button><button type="submit" class="primary">${review.restricted ? 'บันทึกสมาชิกงาน' : 'เปิดใช้สิทธิ์เฉพาะงาน'}</button></div></form>`;
    renderImages();
  }

  async function load() {
    if (busy) return;
    busy = true;
    error.textContent = '';
    if (!review) host.innerHTML = contentSkeleton('กำลังโหลดรายชื่อสมาชิกงาน…','list');
    host.setAttribute('aria-busy','true');
    try {
      review = await api<WorkAccessReview>(path);
      if (dialog.open) render();
    } catch (failure) {
      if (!dialog.open) return;
      if (!review || [403,404].includes(failure.status)) {host.replaceChildren(); review = undefined; renderImages();}
      error.textContent = failure.message;
      if (!host.querySelector('[data-reload]')) host.insertAdjacentHTML('beforeend','<button type="button" class="secondary" data-reload>โหลดรายชื่อล่าสุด</button>');
    } finally { busy = false; host.removeAttribute('aria-busy'); }
  }

  host.addEventListener('input',event=>{
    const input = event.target as HTMLInputElement;
    if (!input.hasAttribute('data-member-search')) return;
    const query = input.value.trim().toLocaleLowerCase('th');
    const options = [...host.querySelectorAll<HTMLElement>('[data-work-person]')];
    for (const option of options) option.hidden = !option.textContent.toLocaleLowerCase('th').includes(query);
    host.querySelector<HTMLElement>('[data-search-empty]').hidden = options.some(option=>!option.hidden);
  });
  host.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || !review) return;
    const form = event.target as HTMLFormElement;
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
    busy = true;
    status.textContent = error.textContent = '';
    setButtonLoading(button,true);
    try {
      const memberIds = new FormData(form).getAll('memberId');
      review = await api<WorkAccessReview>(path,'PATCH',{memberIds,revision:review.revision});
      if (dialog.open) {render(); status.textContent = 'บันทึกสิทธิ์สมาชิกงานแล้ว';}
      try {await refresh();}
      catch {if (dialog.open) status.textContent += ' · กรุณารีเฟรชบอร์ดเพื่อดูข้อมูลล่าสุด';}
    } catch (failure) {
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure.status === 409 && !host.querySelector('[data-reload]')) host.insertAdjacentHTML('beforeend',
        '<button type="button" class="secondary" data-reload>โหลดรายชื่อล่าสุด</button>');
    } finally {busy = false; setButtonLoading(button,false);}
  });
  imageButton.addEventListener('click',async ()=>{
    if (busy || !review?.restricted) return;
    busy = true;
    const save = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (save) save.disabled = true;
    setButtonLoading(imageButton,true);
    error.textContent = '';
    try {
      while (dialog.open && (review.publicImages || review.retiringImages)) {
        status.textContent = review.publicImages ? 'กำลังคัดลอกและตรวจรูปส่วนตัว…' : 'กำลังตรวจลิงก์สาธารณะเดิม…';
        const images = await api<WorkImageReview>(`${path}/images`,'POST',{imageReview:review.imageReview});
        review = {...review,...images};
        renderImages();
      }
      if (dialog.open) {
        status.textContent = 'ย้ายรูปและยืนยันว่าลิงก์เดิมปิดแล้ว';
      }
      try {await refresh();}
      catch {if (dialog.open) status.textContent += ' · กรุณารีเฟรชบอร์ดเพื่อดูข้อมูลล่าสุด';}
    } catch (failure) {
      if (!dialog.open) return;
      status.textContent = '';
      error.textContent = failure.message;
      try {
        const latest = await api<WorkAccessReview>(path);
        review = {...review,publicImages:latest.publicImages,retiringImages:latest.retiringImages,imageReview:latest.imageReview};
        renderImages();
      } catch (reloadFailure) {
        if ([401,403,404].includes(reloadFailure.status)) close();
      }
    } finally {
      busy = false;
      if (save) save.disabled = false;
      setButtonLoading(imageButton,false);
      if (dialog.open && imagePanel.hidden) save?.focus();
    }
  });
  dialog.addEventListener('click',event=>{
    const button = (event.target as Element).closest('button');
    if (button?.hasAttribute('data-close')) close();
    if (button?.hasAttribute('data-reload')) void load();
  });
  dialog.addEventListener('close',()=>{dialog.remove();restoreFocus();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return close;
}
