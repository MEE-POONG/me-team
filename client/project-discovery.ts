import { projectDiscoveryChangedCode, type ProjectDiscovery, type ProjectJoinRequest } from '../shared/project-discovery';
import type { Project } from './types';
import { type api, ApiError, contentSkeleton, esc, setButtonLoading } from './ui';

type DiscoveryView = {discovery:ProjectDiscovery;revision:string|null;requests:ProjectJoinRequest[]};

const visibilityOptions = [
  ['visible','เห็นในรายการและอ่านรายละเอียดโปรเจกต์','อ่านคำอธิบายและลิงก์ของโปรเจกต์ได้'],
  ['teamPublished','เผยแพร่ให้สมาชิกในทีม','เปิดรายการงาน บอร์ด และรายละเอียดการ์ดที่ทีมมีสิทธิ์ดูได้แบบอ่านอย่างเดียว'],
  ['allowRequests','ส่งคำขอเข้าร่วม','ผู้ดูแลพิจารณาคำขอก่อนให้เข้าร่วม'],
] as const;

export function mountProjectDiscovery(panel:HTMLDetailsElement,project:Project,request:typeof api,changed:()=>Promise<void>) {
  const dialog = panel.closest('dialog');
  const basePath = `/api/projects/${encodeURIComponent(project.id)}`;
  const container = panel.querySelector('.project-access-content');
  const count = panel.querySelector<HTMLElement>('[data-join-count]');
  container.innerHTML = `<div data-discovery-content></div>
      <p class="form-help" role="status"></p><p class="collaboration-error" role="alert" hidden></p>
      <div data-discovery-reload-row hidden><button type="button" class="secondary" data-discovery-reload>โหลดสิทธิ์อีกครั้ง</button></div>`;
  const host = container.querySelector<HTMLElement>('[data-discovery-content]');
  const status = container.querySelector<HTMLElement>('[role="status"]');
  const error = container.querySelector<HTMLElement>('[role="alert"]');
  const reloadRow = container.querySelector<HTMLElement>('[data-discovery-reload-row]');
  const reload = container.querySelector<HTMLButtonElement>('[data-discovery-reload]');
  let data:DiscoveryView | undefined;
  let busy = false;
  let stale = false;

  function render() {
    const {discovery,requests} = data;
    count.hidden = !requests.length;
    count.textContent = `${requests.length} คำขอ`;
    const checkboxes = visibilityOptions.map(([key,label,help])=>`<label class="board-move-item">
      <input type="checkbox" name="${key}" ${discovery[key] ? 'checked' : ''}>
      <span>${label}<small class="form-help">${help}</small></span></label>`).join('');
    const approvals = requests.map(item=>`<div class="board-move-item"><span><strong>${esc(item.name)}</strong></span>
      <div class="dialog-actions"><button type="button" class="secondary" data-decision="reject" data-request-id="${esc(item.id)}"
        aria-label="ปฏิเสธคำขอของ ${esc(item.name)}">ปฏิเสธ</button>
      <button type="button" class="primary" data-decision="approve" data-request-id="${esc(item.id)}"
        aria-label="อนุมัติคำขอของ ${esc(item.name)}" ${discovery.allowRequests ? '' : 'disabled'}>อนุมัติ</button></div></div>`).join('');
    host.innerHTML = `<form><fieldset class="board-move-fieldset" aria-label="สิทธิ์ก่อนเข้าร่วม">
      <div class="board-move-list">${checkboxes}</div></fieldset>
      <div class="form-footer"><button type="submit" class="primary">บันทึกสิทธิ์</button></div></form>
      ${approvals ? `<section class="project-access-requests"><h3>คำขอเข้าร่วม</h3><div class="board-move-list">${approvals}</div></section>` : ''}`;
    syncOptions();
  }

  function syncOptions() {
    const visible = host.querySelector<HTMLInputElement>('[name="visible"]');
    for (const option of host.querySelectorAll<HTMLInputElement>('[name="teamPublished"], [name="allowRequests"]')) {
      option.disabled = !visible.checked;
    }
  }

  async function operate(button:HTMLButtonElement | null, action:()=>Promise<void>, success = '', focusAfter?:string) {
    if (busy) return;
    busy = true;
    error.hidden = true;
    status.textContent = '';
    reloadRow.hidden = true;
    if (button) {
      panel.dataset.saving = 'true';
      setButtonLoading(button,true);
    }
    host.inert = true;
    try {
      await action();
      if (dialog.open) status.textContent = success;
    } catch (failure) {
      if (!dialog.open) return;
      stale ||= failure instanceof ApiError && (failure.status === 404 || failure.code === projectDiscoveryChangedCode);
      status.textContent = '';
      error.textContent = failure.message;
      error.hidden = false;
      reloadRow.hidden = false;
      if (!data) host.replaceChildren();
    } finally {
      busy = false;
      delete panel.dataset.saving;
      host.inert = stale;
      if (button?.isConnected) setButtonLoading(button,false);
      if (dialog.open && panel.open && focusAfter && !stale && error.hidden) host.querySelector<HTMLElement>(focusAfter)?.focus();
    }
  }

  async function load() {
    if (!data) {
      status.textContent = 'กำลังโหลดสิทธิ์และคำขอเข้าร่วม';
      host.innerHTML = contentSkeleton(status.textContent,'form');
    }
    const next = await request<DiscoveryView>(`${basePath}/discovery`);
    if (!dialog.open) return;
    data = next;
    stale = false;
    render();
  }

  reload.addEventListener('click',()=>void operate(reload,load));
  host.addEventListener('change',syncOptions);
  host.addEventListener('submit',event=>{
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const fields = new FormData(form);
    void operate(form.querySelector('[type="submit"]'),async ()=>{
      const visible = fields.has('visible');
      const discovery = {visible,readDetails:visible,allowRequests:fields.has('allowRequests'),teamPublished:fields.has('teamPublished')};
      const next = await request<DiscoveryView>(`${basePath}/discovery`,'PATCH',{
        discovery,revision:data.revision,expectedWorkspaceId:project.workspaceId,
      });
      if (!dialog.open) return;
      data = next;
      render();
      await changed();
    },'บันทึกสิทธิ์แล้ว','[type="submit"]');
  });
  host.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-decision]');
    if (!button) return;
    void operate(button,async ()=>{
      await request(`${basePath}/join-requests`,'PATCH',{action:button.dataset.decision,id:button.dataset.requestId});
      await load();
      await changed();
    },button.dataset.decision === 'approve' ? 'อนุมัติคำขอแล้ว' : 'ปฏิเสธคำขอแล้ว','[data-decision]:not(:disabled), [type="submit"]');
  });
  function loadWhenOpened() { if (dialog.open && panel.open && !data) void operate(null,load); }
  panel.addEventListener('toggle',loadWhenOpened);
  loadWhenOpened();
}
