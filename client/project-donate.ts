import type { ProjectDonate } from '../shared/project-donate';
import { type api, contentSkeleton, esc, setButtonLoading } from './ui';

export function mountProjectDonate(details:HTMLDetailsElement,endpoint:string,request:typeof api) {
  const dialog = details.closest('dialog');
  const container = details.querySelector('.project-access-content');
  container.innerHTML = `<div data-donate-form></div><p class="form-help" role="status" data-donate-status></p>
    <p class="collaboration-error" role="alert" data-donate-error></p>`;
  const formHost = container.querySelector<HTMLElement>('[data-donate-form]');
  const error = container.querySelector('[data-donate-error]');
  const status = container.querySelector('[data-donate-status]');
  let settings:ProjectDonate | undefined;
  let busy = false;

  function render() {
    const {enabled,active,destinations,destinationId} = settings;
    formHost.innerHTML = `${enabled && !active ? '<p class="form-help">ปลายทางที่บันทึกไว้ใช้ไม่ได้ กรุณาตรวจปลายทางแล้วบันทึกใหม่</p>' : ''}
      ${!destinations.length ? '<p class="form-help">ยังไม่มีปลายทางที่อนุมัติสำหรับโปรเจกต์นี้</p>' : ''}
      <form><label class="board-move-item"><input type="checkbox" name="enabled"${enabled ? ' checked' : ''}${!destinations.length && !enabled ? ' disabled' : ''}>
        <span>เปิด Donate</span></label>
      ${destinations.length ? `<label class="field">ปลายทางที่อนุมัติ<select name="destinationId"><option value="">เลือกปลายทาง</option>${destinations.map(item=>
        `<option value="${esc(item.id)}"${item.id === destinationId ? ' selected' : ''}>${esc(item.label)}</option>`).join('')}</select></label>
        <p class="form-help" data-donate-target></p>` : ''}
      ${destinations.length || enabled ? '<div class="form-footer"><button type="submit" class="primary">บันทึก Donate</button></div>' : ''}</form>`;
    showTarget();
  }

  function showTarget() {
    const select = formHost.querySelector<HTMLSelectElement>('[name="destinationId"]');
    if (!select) return;
    const toggle = formHost.querySelector<HTMLInputElement>('[name="enabled"]');
    select.required = toggle.checked;
    formHost.querySelector('[data-donate-target]').textContent = settings.destinations.find(item=>item.id === select.value)?.url ?? '';
  }

  async function load() {
    if (busy) return;
    busy = true;
    error.textContent = '';
    formHost.setAttribute('aria-busy','true');
    if (!settings) formHost.innerHTML = contentSkeleton('กำลังโหลดการตั้งค่า Donate…','form');
    try {
      settings = await request<ProjectDonate>(endpoint);
      if (dialog.open) render();
    } catch (failure) {
      if (!dialog.open) return;
      if (!settings || [403,404].includes(failure.status)) {settings = undefined; formHost.innerHTML = '';}
      error.textContent = failure.message;
      if (!formHost.querySelector('[data-donate-retry]')) formHost.insertAdjacentHTML('beforeend','<button type="button" class="secondary" data-donate-retry>ลองโหลดอีกครั้ง</button>');
    } finally { busy = false; formHost.removeAttribute('aria-busy'); }
  }

  details.addEventListener('toggle',()=>{if (dialog.open && details.open && !settings) void load();});
  formHost.addEventListener('change',showTarget);
  formHost.addEventListener('click',event=>{if ((event.target as Element).closest('[data-donate-retry]')) void load();});
  formHost.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || !settings) return;
    const form = event.target as HTMLFormElement;
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
    const data = new FormData(form);
    busy = true;
    details.dataset.saving = 'true';
    status.textContent = error.textContent = '';
    setButtonLoading(button,true);
    try {
      settings = await request<ProjectDonate>(endpoint,'PATCH',{enabled:data.has('enabled'),destinationId:data.get('destinationId') || null,revision:settings.revision});
      if (!dialog.open) return;
      render();
      status.textContent = settings.enabled ? 'บันทึกการเปิด Donate แล้ว' : 'ปิด Donate แล้ว';
      if (details.open) formHost.querySelector<HTMLButtonElement>('[type="submit"]')?.focus({preventScroll:true});
    } catch (failure) {
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure.status === 409 && !formHost.querySelector('[data-donate-retry]')) formHost.insertAdjacentHTML('beforeend',
        '<button type="button" class="secondary" data-donate-retry>ลองโหลดอีกครั้ง</button>');
    } finally {
      busy = false;
      delete details.dataset.saving;
      setButtonLoading(button,false);
    }
  });
}
