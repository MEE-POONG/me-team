import { workContributionRevision, type WorkContribution } from '../shared/work-access';
import type { Person } from './types';
import { bindPersonPicker, personPicker } from './person-picker';
import { type api, esc, setButtonLoading } from './ui';

type Context = {
  request:typeof api;
  people:Person[];
  changed:(items:WorkContribution[],version:number)=>Promise<void>;
  refresh:()=>Promise<WorkContribution[]|undefined>;
  redraw:()=>void;
  accessDenied:(error:unknown)=>boolean;
};

type Draft = {userId:string;query:string;responsibility:string;expected:string|null;editing:boolean;reviewed?:boolean};
export type WorkContributionEditor = {draft?:Draft;busy?:boolean;review?:boolean;error?:string;status?:string};

export function drawWorkContributions(host:HTMLElement, taskId:string, items:WorkContribution[], editor:WorkContributionEditor, context:Context) {
  const people = new Map(context.people.map(person=>[person.id,person.name]));
  const visible = items.filter(item=>people.has(item.userId));
  const existing = new Set(visible.map(item=>item.userId));
  const available = context.people.filter(person=>!existing.has(person.id));
  host.innerHTML = `<div class="td-section-head"><h3 id="work-contribution-title">ผู้ร่วมงาน</h3></div>
    ${visible.length ? `<ul class="work-contribution-list">${visible.map(item=>`<li><div><strong>${esc(people.get(item.userId))}</strong>
      ${item.responsibility ? `<p>${esc(item.responsibility)}</p>` : ''}</div>
      <button type="button" class="secondary" data-contributor-edit="${esc(item.userId)}" aria-label="แก้ไขหน้าที่ ${esc(people.get(item.userId))}">แก้ไข</button></li>`).join('')}</ul>` :
      '<p class="form-help">ยังไม่มีผู้ร่วมงาน</p>'}
    <div data-contributor-form></div><p class="form-help" role="status"></p><p class="collaboration-error" role="alert"></p>
    <button type="button" class="secondary" data-contributor-refresh hidden>โหลดข้อมูลล่าสุด</button>`;
  const formHost = host.querySelector<HTMLElement>('[data-contributor-form]');
  const error = host.querySelector('[role="alert"]');
  const status = host.querySelector('[role="status"]');
  const reload = host.querySelector<HTMLButtonElement>('[data-contributor-refresh]');

  function showState() {
    error.textContent = editor.error ?? '';
    status.textContent = editor.status ?? '';
    reload.hidden = !editor.review;
    reload.disabled = Boolean(editor.busy);
    for (const field of formHost.querySelectorAll<HTMLInputElement|HTMLButtonElement|HTMLTextAreaElement>('input,textarea,button')) {
      field.disabled = Boolean(editor.busy || (field instanceof HTMLButtonElement && field.type === 'submit' && editor.review));
    }
  }
  function showForm() {
    let draft = editor.draft;
    if (draft?.userId && !people.has(draft.userId)) {
      editor.draft = draft = {...draft,userId:'',query:'',editing:false,expected:null,reviewed:false};
      editor.review = false;
      editor.error = 'สมาชิกที่เลือกไม่มีสิทธิ์ในงานแล้ว กรุณาเลือกคนใหม่';
    }
    const editing = Boolean(draft?.editing);
    const latest = draft?.reviewed ? visible.find(item=>item.userId === draft.userId) : undefined;
    // Keep the selected person available if another editor added them since this form opened.
    const candidates = context.people.filter(person=>person.id === draft?.userId || !existing.has(person.id));
    formHost.innerHTML = draft || available.length ? `<form class="work-contribution-form">
      ${editing ? `<p><strong>${esc(people.get(draft.userId))}</strong></p><input type="hidden" name="userId" value="${esc(draft.userId)}">`
        : personPicker('ค้นหาสมาชิกงาน')}
      ${latest ? `<p class="form-help">หน้าที่ล่าสุด · ${esc(latest.responsibility || 'ยังไม่ได้ระบุ')}</p>` : ''}
      <label class="td-field">หน้าที่<textarea name="responsibility" maxlength="500" rows="2">${esc(draft?.responsibility)}</textarea></label>
      <div class="form-footer">${draft ? '<button type="button" class="secondary" data-contributor-cancel>ยกเลิก</button>' : ''}
        <button type="submit" class="primary" value="set">${editing ? 'บันทึกหน้าที่' : 'เพิ่มผู้ร่วมงาน'}</button>
        ${editing ? '<button type="submit" class="text-btn danger" value="remove">นำผู้ร่วมออก</button>' : ''}</div></form>` : '';
    if (!editing && (draft || candidates.length)) {
      const picker = formHost.querySelector<HTMLElement>('[data-person-picker]');
      bindPersonPicker(picker,candidates);
      if (draft) {
        picker.querySelector<HTMLInputElement>('[data-person-search]').value = draft.query;
        picker.querySelector<HTMLInputElement>('[name="userId"]').value = draft.userId;
      }
    }
    showState();
  }
  function readDraft() {
    const form = formHost.querySelector('form');
    const previous = editor.draft;
    const userId = form.querySelector<HTMLInputElement>('[name="userId"]').value;
    const responsibility = form.querySelector<HTMLTextAreaElement>('textarea').value;
    const query = form.querySelector<HTMLInputElement>('[data-person-search]')?.value ?? previous?.query ?? '';
    editor.draft = {userId,query,responsibility,editing:Boolean(previous?.editing),
      expected:previous?.userId === userId ? previous.expected : null,
      reviewed:previous?.userId === userId && previous.reviewed};
    return editor.draft;
  }

  async function reviewLatest() {
    editor.busy = true;
    editor.error = '';
    editor.status = 'กำลังโหลดหน้าที่ล่าสุด…';
    showState();
    try {
      const current = await context.refresh();
      if (!current) return;
      const draft = editor.draft;
      if (draft) {
        const item = current.find(candidate=>candidate.userId === draft.userId);
        editor.draft = {...draft,editing:Boolean(item),expected:workContributionRevision(item),reviewed:true};
        editor.status = item ? 'ตรวจหน้าที่ล่าสุดก่อนบันทึกอีกครั้ง' : 'ตรวจรายชื่อก่อนเพิ่มผู้ร่วมงานอีกครั้ง';
      }
      editor.review = false;
    } catch (failure) {
      editor.error = failure.message;
      editor.status = '';
    } finally {
      editor.busy = false;
      context.redraw();
      host.querySelector<HTMLTextAreaElement>('textarea')?.focus({preventScroll:true});
    }
  }

  showForm();
  host.oninput = host.onchange = event=>{
    if (formHost.contains(event.target as Node) && !editor.busy) readDraft();
  };
  host.onclick = event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || editor.busy) return;
    const item = visible.find(person=>person.userId === button.dataset.contributorEdit);
    if (item || button.hasAttribute('data-contributor-cancel')) {
      editor.draft = item ? {userId:item.userId,query:people.get(item.userId),responsibility:item.responsibility,
        expected:workContributionRevision(item),editing:true} : undefined;
      editor.error = editor.status = '';
      editor.review = false;
      showForm();
      if (item) formHost.querySelector('textarea').focus({preventScroll:true});
    }
    if (button === reload) void reviewLatest();
  };
  host.onsubmit = async event=>{
    event.stopPropagation();
    event.preventDefault();
    const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (!button || editor.busy || editor.review) return;
    const draft = readDraft();
    if (!draft.userId) return formHost.querySelector<HTMLInputElement>('[data-person-search]')?.focus();
    editor.busy = true;
    editor.error = editor.status = '';
    setButtonLoading(button,true);
    showState();
    try {
      const result = await context.request<{workContributions:WorkContribution[];version:number}>(`/api/tasks/${encodeURIComponent(taskId)}/contributors`,'PATCH',{
        action:button.value,userId:draft.userId,responsibility:draft.responsibility,expectedContribution:draft.expected,
      });
      editor.draft = undefined;
      editor.status = 'บันทึกผู้ร่วมงานแล้ว';
      try { await context.changed(result.workContributions,result.version); }
      catch { editor.status = 'บันทึกผู้ร่วมงานแล้ว · โหลดบอร์ดล่าสุดไม่สำเร็จ'; }
    } catch (failure) {
      if (!host.isConnected || context.accessDenied(failure)) return;
      editor.error = failure.message;
      editor.review = failure.status === 409;
    } finally {
      editor.busy = false;
      setButtonLoading(button,false);
      context.redraw();
      if (editor.review) host.querySelector<HTMLButtonElement>('[data-contributor-refresh]')?.focus({preventScroll:true});
    }
  };
}
