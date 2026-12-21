import type { WorkAccessReview, WorkImageAdvance, WorkImagePhase } from '../shared/work-access';
import type { Task } from './types';
import { api, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';

export function openWorkAccess(task:Task, refresh:()=>Promise<void>, restoreFocus:()=>void, request:typeof api = api) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog work-access-dialog';
  dialog.setAttribute('aria-labelledby','work-access-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="work-access-title">สมาชิกงาน · ${esc(task.title)}</h2>
    <button class="icon-btn" type="button" data-close aria-label="ปิด">${icon('x',18)}</button></div><div class="dialog-body">
    <div data-review></div><section class="work-image-review" aria-labelledby="work-image-title" data-image-review hidden>
      <h3 id="work-image-title">รูปจากลิงก์สาธารณะเดิม</h3><p class="form-help" data-image-count></p>
      <button class="secondary" type="button" data-migrate-images>คัดลอกรูปไปที่เก็บส่วนตัว</button>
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
  let needsReview = false;

  function renderImages() {
    const pending = Boolean(review?.publicImages || review?.retiringImages);
    imagePanel.hidden = !pending;
    imageButton.hidden = !review?.restricted;
    if (!pending || !review) return;
    imageCount.textContent = review.restricted
      ? `รอตรวจสำเนาส่วนตัว ${review.publicImages} รูป · รอปิดหรือยืนยันลิงก์เดิม ${review.retiringImages} รูป`
      : `ลิงก์เดิมอาจยังเปิดได้ ${review.publicImages} รูป เปิดใช้สิทธิ์เฉพาะงานเพื่อย้ายรูปเดิม`;
    imageButton.textContent = review.publicImages ? 'คัดลอกรูปไปที่เก็บส่วนตัว' : 'ปิดและตรวจลิงก์สาธารณะเดิม';
  }

  function filterMembers(input:HTMLInputElement) {
    const query = input.value.trim().toLocaleLowerCase('th');
    const options = [...host.querySelectorAll<HTMLElement>('[data-work-person]')];
    for (const option of options) option.hidden = !option.textContent.toLocaleLowerCase('th').includes(query);
    host.querySelector<HTMLElement>('[data-search-empty]').hidden = options.some(option=>!option.hidden);
  }

  function render(latest:WorkAccessReview, previousMembers?:string[]) {
    const query = host.querySelector<HTMLInputElement>('[data-member-search]')?.value ?? '';
    const memberIds = new Set(latest.memberIds);
    const owners = new Set(latest.ownerIds);
    const suggestions = new Set(latest.suggestedIds);
    const assigned = new Set(latest.existingAssigneeIds);
    let unavailable = 0;
    if (previousMembers) {
      const original = new Set(previousMembers);
      const selectable = new Set(latest.people.filter(person=>!owners.has(person.id)).map(person=>person.id));
      for (const input of host.querySelectorAll<HTMLInputElement>('input[name="memberId"]:enabled')) {
        if (input.checked === original.has(input.value)) continue;
        if (!input.checked) memberIds.delete(input.value);
        else if (selectable.has(input.value)) memberIds.add(input.value);
        else unavailable++;
      }
    }
    review = latest;
    needsReview = false;
    host.innerHTML = `<form><p class="form-help">${review.restricted ? 'เลือกสมาชิกที่เปิดและจัดการการ์ดกับงานย่อยได้' :
      'ตรวจรายชื่อก่อนจำกัดสิทธิ์ ทีมแนะนำรายชื่อจากคนที่เกี่ยวข้องเดิม เมื่อเปิดใช้ สมาชิกที่ไม่ได้เลือกจะเปิดงาน การ์ด และงานย่อยไม่ได้'}</p>
      ${review.legacyShares ? `<p class="form-help">การเปิดใช้จะยกเลิกคำเชิญและลิงก์แชร์เดิม ${review.legacyShares} รายการ</p>` : ''}
      <label class="field">ค้นหาสมาชิกทีม<input type="search" data-member-search autocomplete="off"></label>
      <fieldset class="board-move-fieldset"><legend>ผู้ที่เข้าถึงงานได้</legend><div class="work-access-people">${review.people.map(person=>{
        const owner = owners.has(person.id);
        const role = owner ? 'เจ้าของทีม' : assigned.has(person.id) ? 'ผู้รับผิดชอบเดิม' : !review.restricted && suggestions.has(person.id) ? 'เคยเกี่ยวข้องกับงาน' : '';
        return `<label class="board-move-item" data-work-person><input type="checkbox" name="memberId" value="${esc(person.id)}"${owner || memberIds.has(person.id) ? ' checked' : ''}${owner ? ' disabled' : ''}>
          <span aria-hidden="true">${avatar(person)}</span><span>${esc(person.name)}${role ? `<small>${role}</small>` : ''}</span></label>`;
      }).join('')}</div><p class="form-help" data-search-empty hidden>ไม่พบสมาชิกที่ตรงกับคำค้น</p></fieldset>
      <div class="form-footer"><button type="button" class="secondary" data-close>ปิด</button><button type="submit" class="primary">${review.restricted ? 'บันทึกสมาชิกงาน' : 'เปิดใช้สิทธิ์เฉพาะงาน'}</button></div></form>`;
    const search = host.querySelector<HTMLInputElement>('[data-member-search]');
    search.value = query;
    filterMembers(search);
    renderImages();
    return unavailable;
  }

  function showReload() {
    if (!host.querySelector('[data-reload]')) host.insertAdjacentHTML('beforeend',
      '<button type="button" class="secondary" data-reload>โหลดรายชื่อล่าสุด</button>');
  }

  function unavailableMessage(count:number) {
    return count ? ` · คืนการเลือกไม่ได้ ${count} คน เพราะรายชื่อหรือบทบาทในทีมเปลี่ยน` : '';
  }

  async function load() {
    if (busy) return;
    busy = true;
    error.textContent = '';
    if (!review) host.innerHTML = contentSkeleton('กำลังโหลดรายชื่อสมาชิกงาน…','list');
    host.setAttribute('aria-busy','true');
    try {
      const latest = await request<WorkAccessReview>(path);
      if (!dialog.open) return;
      const previous = review;
      const unavailable = render(latest,previous?.memberIds);
      if (previous) {
        status.textContent = 'โหลดรายชื่อล่าสุดแล้ว ตรวจการเลือกของคุณก่อนบันทึก' + unavailableMessage(unavailable);
        host.querySelector<HTMLInputElement>('[data-member-search]').focus({preventScroll:true});
      }
    } catch (failure) {
      if (!dialog.open) return;
      if (!review || [403,404].includes(failure.status)) {host.replaceChildren(); review = undefined; renderImages();}
      error.textContent = failure.message;
      showReload();
    } finally { busy = false; host.removeAttribute('aria-busy'); }
  }

  host.addEventListener('input',event=>{
    const input = event.target as HTMLInputElement;
    if (!input.hasAttribute('data-member-search')) return;
    filterMembers(input);
  });
  host.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || needsReview || !review) return;
    const form = event.target as HTMLFormElement;
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
    busy = true;
    status.textContent = error.textContent = '';
    setButtonLoading(button,true);
    try {
      const memberIds = new FormData(form).getAll('memberId').map(String);
      const latest = await request<WorkAccessReview>(path,'PATCH',{memberIds,revision:review.revision});
      if (dialog.open) status.textContent = 'บันทึกสิทธิ์สมาชิกงานแล้ว' + unavailableMessage(render(latest,memberIds));
      try {await refresh();}
      catch {if (dialog.open) status.textContent += ' · กรุณารีเฟรชบอร์ดเพื่อดูข้อมูลล่าสุด';}
    } catch (failure) {
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure.status === 409) {
        needsReview = true;
        showReload();
        host.querySelector<HTMLButtonElement>('[data-reload]').focus();
      }
      if ([401,403,404].includes(failure.status)) {
        host.replaceChildren();
        review = undefined;
        renderImages();
        showReload();
      }
    } finally {busy = false; setButtonLoading(button,false); button.disabled = needsReview;}
  });
  imageButton.addEventListener('click',async ()=>{
    if (busy || !review?.restricted) return;
    const phase: WorkImagePhase = review.publicImages ? 'copy' : 'retire';
    busy = true;
    const save = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (save) save.disabled = true;
    setButtonLoading(imageButton,true);
    error.textContent = '';
    const failures: string[] = [];
    let after = '';
    status.textContent = phase === 'copy' ? 'กำลังคัดลอกและตรวจสำเนาส่วนตัว…' : 'กำลังปิดและตรวจลิงก์เดิม…';
    try {
      while (dialog.open && (phase === 'copy' ? review.publicImages : review.retiringImages)) {
        const {after:next,hasMore,failure,...images} = await request<WorkImageAdvance>(`${path}/images`,'POST',{imageReview:review.imageReview,after,phase});
        review = {...review,...images};
        if (failure) failures.push(`${failure.label} (${failure.message})`);
        if (hasMore === false || !next || next === after) break;
        after = next;
      }
      if (dialog.open) {
        status.textContent = review.publicImages ? `ยังเหลือรูปที่ต้องตรวจสำเนา ${review.publicImages} รูป กรุณาลองอีกครั้ง`
          : review.retiringImages ? phase === 'copy' ? `ตรวจสำเนาส่วนตัวครบแล้ว ตรวจจำนวน ${review.retiringImages} รูปก่อนกดปิดลิงก์เดิม`
            : `ยังเหลือ ${review.retiringImages} ลิงก์ที่ต้องปิดหรือตรวจซ้ำ`
          : 'ย้ายรูปและยืนยันว่าลิงก์เดิมปิดแล้ว';
        error.textContent = failures.join(' · ');
      }
      try {await refresh();}
      catch {if (dialog.open) status.textContent += ' · กรุณารีเฟรชบอร์ดเพื่อดูข้อมูลล่าสุด';}
    } catch (failure) {
      if (!dialog.open) return;
      status.textContent = '';
      error.textContent = [...failures,failure.message].join(' · ');
      try {
        const latest = await request<WorkAccessReview>(path);
        review = {...review,publicImages:latest.publicImages,retiringImages:latest.retiringImages,imageReview:latest.imageReview};
        renderImages();
      } catch (reloadFailure) {
        if ([401,403,404].includes(reloadFailure.status)) close();
      }
    } finally {
      busy = false;
      if (save) save.disabled = needsReview;
      setButtonLoading(imageButton,false);
      if (dialog.open) {
        renderImages();
        (imagePanel.hidden ? save : imageButton)?.focus({preventScroll:true});
        (error.textContent ? error : status).scrollIntoView({block:'nearest'});
      }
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
