import type { WorkContribution } from '../shared/work-access';
import type { Person } from './types';
import { bindPersonPicker, personPicker } from './person-picker';
import { api, esc, setButtonLoading } from './ui';

type Context = {
  people:Person[];
  getVersion:()=>number;
  changed:(items:WorkContribution[],version:number)=>Promise<void>;
  refresh:()=>Promise<void>;
  accessDenied:(error:unknown)=>boolean;
};

export function drawWorkContributions(host:HTMLElement, taskId:string, items:WorkContribution[], context:Context) {
  const people = new Map(context.people.map(person=>[person.id,person.name]));
  const visible = items.filter(item=>people.has(item.userId));
  const existing = new Set(visible.map(item=>item.userId));
  const available = context.people.filter(person=>!existing.has(person.id));
  const form = (item?:WorkContribution) => `<form class="work-contribution-form">
    ${item ? `<p><strong>${esc(people.get(item.userId))}</strong></p><input type="hidden" name="userId" value="${esc(item.userId)}">` : personPicker('ค้นหาสมาชิกงาน')}
    <label class="td-field">หน้าที่<textarea name="responsibility" maxlength="500" rows="2">${esc(item?.responsibility)}</textarea></label>
    <div class="form-footer">${item ? '<button type="button" class="secondary" data-contributor-cancel>ยกเลิก</button>' : ''}
      <button type="submit" class="primary" value="set">${item ? 'บันทึกหน้าที่' : 'เพิ่มผู้ร่วมงาน'}</button>
      ${item ? '<button type="submit" class="text-btn danger" value="remove">นำผู้ร่วมออก</button>' : ''}</div></form>`;
  host.innerHTML = `<div class="td-section-head"><h3 id="work-contribution-title">ผู้ร่วมงาน</h3></div>
    ${visible.length ? `<ul class="work-contribution-list">${visible.map(item=>`<li><div><strong>${esc(people.get(item.userId))}</strong>
      ${item.responsibility ? `<p>${esc(item.responsibility)}</p>` : ''}</div>
      <button type="button" class="secondary" data-contributor-edit="${esc(item.userId)}" aria-label="แก้ไขหน้าที่ ${esc(people.get(item.userId))}">แก้ไข</button></li>`).join('')}</ul>` :
      '<p class="form-help">ยังไม่มีผู้ร่วมงาน</p>'}
    <div data-contributor-form></div><p class="form-help" role="status"></p><p class="collaboration-error" role="alert"></p>`;
  const formHost = host.querySelector<HTMLElement>('[data-contributor-form]');
  const error = host.querySelector('[role="alert"]');
  let busy = false;
  function showForm(item?:WorkContribution) {
    formHost.innerHTML = item || available.length ? form(item) : '';
    if (!item && available.length) bindPersonPicker(formHost.querySelector('[data-person-picker]'),available);
    if (item) formHost.querySelector('textarea').focus({preventScroll:true});
  }
  showForm();
  host.onclick = event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || busy) return;
    if (button.dataset.contributorEdit) showForm(visible.find(item=>item.userId === button.dataset.contributorEdit));
    if (button.hasAttribute('data-contributor-cancel')) showForm();
    if (button.hasAttribute('data-contributor-refresh')) void context.refresh().catch(failure=>{error.textContent = failure.message;});
  };
  host.onsubmit = async event=>{
    event.stopPropagation();
    event.preventDefault();
    const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (!button || busy) return;
    const data = new FormData(event.target as HTMLFormElement);
    busy = true;
    setButtonLoading(button,true);
    error.textContent = '';
    try {
      const result = await api<{workContributions:WorkContribution[];version:number}>(`/api/tasks/${encodeURIComponent(taskId)}/contributors`,'PATCH',{
        action:button.value,userId:data.get('userId'),responsibility:data.get('responsibility'),version:context.getVersion(),
      });
      await context.changed(result.workContributions,result.version);
      if (host.isConnected) host.querySelector('[role="status"]').textContent = 'บันทึกผู้ร่วมงานแล้ว';
    } catch (failure) {
      if (!host.isConnected || context.accessDenied(failure)) return;
      error.textContent = failure.message;
      if (failure.status === 409 && !host.querySelector('[data-contributor-refresh]')) error.insertAdjacentHTML('afterend',
        '<button type="button" class="secondary" data-contributor-refresh>โหลดข้อมูลล่าสุด</button>');
    } finally {busy = false; setButtonLoading(button,false);}
  };
}
