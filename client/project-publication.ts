import { publicationStatusLabel, renderPublicProject, type PublicationDecision, type PublicationDraft,
  type PublicationPreview, type PublicationSubmission, type PublicationView } from '../shared/project-publication';
import { publicationResultLabel } from '../shared/notifications';
import type { Project, Task } from './types';
import { api, ApiError, contentSkeleton, createRequestId, esc, icon, setButtonLoading } from './ui';
import { mountProjectDonate } from './project-donate';
import { publicationDraftStore, type PendingPublication, type PublicationMutation } from './publication-draft';

const timeFormat = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
const decisionButtons = {
  publish:'<button type="submit" class="secondary danger" value="reject">ปฏิเสธคำขอ</button><button type="submit" class="primary" value="approve">อนุมัติเผยแพร่</button>',
  revise:'<button type="submit" class="secondary danger" value="reject">ปฏิเสธฉบับแก้</button><button type="submit" class="primary" value="approve">อนุมัติฉบับแก้</button>',
  revoke:'<button type="submit" class="danger-btn" value="revoke">เพิกถอนการเผยแพร่</button>',
};
const reloadButton = '<button type="button" class="secondary" data-publication-reload>โหลดสถานะล่าสุด</button>';

type Context = { accountId:string; refresh:()=>Promise<void>; restoreFocus:()=>void; notificationId?:string;
  openReadShare?:()=>()=>void };

export function openProjectPublication(project:Project, allTasks:Task[], context:Context) {
  const tasks = allTasks.filter(task=>task.projectId === project.id && task.workspaceId === project.workspaceId && !task.shared && !task.workAccessRootId);
  const parents = new Map(tasks.map(task=>[task.id,task.title]));
  const draftStore = publicationDraftStore(context.accountId,project.workspaceId,project.id);
  const saved = draftStore.read();
  const dialog = document.createElement('dialog');
  const path = `/api/projects/${encodeURIComponent(project.id)}/publication`;
  let notificationId = context.notificationId;
  dialog.className = 'app-dialog project-publication-dialog';
  dialog.setAttribute('aria-labelledby','publication-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="publication-title">เผยแพร่โปรเจกต์ · ${esc(project.name)}</h2>
    <button type="button" class="icon-btn" data-close aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body">
      ${context.openReadShare ? `<div class="publication-read-share">
        <button type="button" class="secondary" data-open-project-read-share aria-haspopup="dialog">${icon('share-2',16)}แชร์ให้อ่านเฉพาะคน</button>
        <p class="form-help">ให้บัญชี MeTeam ที่ระบุอ่านรายละเอียดงานในโปรเจกต์</p>
      </div>` : ''}
      <div data-publication-body></div><p class="form-help" role="status" data-publication-status></p>
      <div data-donate-settings></div>
      <p class="collaboration-error" role="alert" data-publication-error></p></div>`;
  const host = dialog.querySelector<HTMLElement>('[data-publication-body]');
  const status = dialog.querySelector('[data-publication-status]');
  const error = dialog.querySelector('[data-publication-error]');
  let detail:PublicationView | undefined;
  let preview:PublicationPreview | undefined;
  let editing = false;
  let busy = false;
  let formRevision = 0;
  let closeReadShare: (()=>void) | undefined;
  const close = () => {
    closeReadShare?.();
    if (dialog.open) dialog.close();
  };
  function invalidatePreview() {
    preview = undefined;
    host.querySelector<HTMLElement>('[data-publication-preview]').hidden = true;
    host.querySelector<HTMLButtonElement>('button[value="request"]').disabled = true;
  }

  function draftForm(draft?:PublicationDraft) {
    const selected = new Set(draft?.taskIds);
    const missing = selected.size - tasks.filter(task=>selected.has(task.id)).length;
    return `<form data-publication-form="draft">
      <label class="field">ชื่อที่จะแสดง<input name="title" maxlength="100" required value="${esc(draft?.title ?? project.name)}"></label>
      <label class="field">คำอธิบายสาธารณะ<textarea name="summary" rows="3" maxlength="4000">${esc(draft?.summary)}</textarea></label>
      ${tasks.length ? `<fieldset class="board-move-fieldset"><legend>งานที่จะเผยแพร่</legend>
        <label class="field">ค้นหางาน<input type="search" data-publication-search autocomplete="off"></label>
        <div class="publication-task-list">${tasks.map(task=>{
          const parent = parents.get(task.parentId);
          return `<label class="board-move-item" data-publication-task><input type="checkbox" name="taskId" value="${esc(task.id)}"${selected.has(task.id) ? ' checked' : ''}>
          <span>${esc(task.title)}${parent || task.taskKey ? `<small>${esc([task.taskKey,parent].filter(Boolean).join(' · '))}</small>` : ''}</span></label>`;
        }).join('')}</div><p class="form-help" data-publication-empty hidden>ไม่พบงานที่ตรงกับคำค้น</p>
        <label class="board-move-item"><input type="checkbox" name="includeStatus"${draft?.includeStatus ? ' checked' : ''}>
          <span>แสดงสถานะของงานที่เลือก</span></label></fieldset>` : ''}
      ${missing ? `<p class="form-help">มีงานที่เลือกไว้ในร่าง ${missing} รายการที่เข้าถึงไม่ได้ กรุณาตรวจรายการก่อนส่ง</p>` : ''}
      <p class="form-help">หน้าสาธารณะแสดงชื่อ คำอธิบาย และงานที่เลือก ผู้ใช้ทุกคนที่มีลิงก์อ่านได้หลังเจ้าของทีมอนุมัติ</p>
      <div class="form-footer"><button type="button" class="secondary" data-publication-cancel${editing || saved.draft ? '' : ' hidden'}>${editing ? 'ยกเลิกการแก้ไข' : 'ล้างร่าง'}</button>
        <button type="submit" class="secondary" value="preview">ดูตัวอย่าง</button>
        <button type="submit" class="primary" value="request" disabled>${editing ? 'ส่งฉบับแก้ให้อนุมัติ' : 'ส่งคำขอเผยแพร่'}</button></div>
      <section data-publication-preview class="publication-preview" aria-label="ตัวอย่างหน้าสาธารณะ" hidden></section>
    </form>`;
  }

  function submissionDetails(submission:PublicationSubmission) {
    return `<p class="form-help">ส่งคำขอ ${esc(timeFormat.format(new Date(submission.submittedAt)))}</p>
      ${submission.decisionAt ? `<p class="form-help">ตัดสิน ${esc(timeFormat.format(new Date(submission.decisionAt)))}</p>` : ''}
      ${submission.reason ? `<p class="publication-reason"><strong>เหตุผล</strong> ${esc(submission.reason)}</p>` : ''}`;
  }

  function reviewPreview(submission:PublicationSubmission, label:string, open = false) {
    if (!submission.content) return '';
    return `<details class="publication-preview"${open ? ' open' : ''}><summary>${label}</summary>${renderPublicProject(submission.content,true)}
      ${submission.unavailableTaskCount ? `<p class="form-help">มีงานในรายการเดิมที่ไม่สามารถเผยแพร่ได้ ${submission.unavailableTaskCount} รายการ</p>` : ''}</details>`;
  }

  function decisionForm(submission:PublicationSubmission, kind:keyof typeof decisionButtons) {
    const label = kind === 'revise' ? 'เหตุผลสำหรับฉบับแก้' : 'เหตุผลในการตัดสิน';
    const pending = saved.pending;
    const reason = pending?.method === 'PATCH' && pending.fields.revision === submission.revision ? pending.fields.reason : '';
    return `<form data-publication-form="decision" data-revision="${esc(submission.revision)}">
      <label class="field">${label}<textarea name="reason" rows="3" maxlength="500" required>${esc(reason)}</textarea></label>
      <div class="form-footer">${decisionButtons[kind]}</div></form>`;
  }

  function draftValues(form:HTMLFormElement) {
    const data = new FormData(form);
    return {title:String(data.get('title') ?? ''),summary:String(data.get('summary') ?? ''),
      includeStatus:data.has('includeStatus'),taskIds:data.getAll('taskId').map(String)};
  }

  function finishSave(request:PendingPublication, confirmed:boolean) {
    if (!dialog.open || saved.pending?.requestId !== request.requestId) return;
    if (confirmed && request.method === 'POST' && saved.draft) {
      const {title,summary,includeStatus,taskIds} = request.fields;
      if (JSON.stringify(saved.draft) === JSON.stringify({title,summary,includeStatus,taskIds})) saved.draft = undefined;
    }
    saved.pending = undefined;
    draftStore.write(saved);
  }

  async function save(mutation:PublicationMutation) {
    const {method,fields} = mutation;
    const waiting = saved.pending;
    const pending = waiting?.method === method && JSON.stringify(waiting.fields) === JSON.stringify(fields) ? waiting
      : {...mutation,requestId:createRequestId(),startedAt:Date.now()};
    saved.pending = pending;
    draftStore.write(saved);
    try {
      const result = await api<PublicationView>(path,method,{...fields,requestId:pending.requestId});
      finishSave(pending,true);
      return result;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500 && failure.status !== 408) {
        finishSave(pending,false);
        throw failure;
      }
      throw new ApiError('ยังยืนยันผลไม่ได้ กรุณากดปุ่มเดิมอีกครั้งเพื่อตรวจคำขอ',503);
    }
  }

  function render(focusResult = false) {
    preview = undefined;
    const {publication,canDecide,canSubmit,notice} = detail;
    const donate = dialog.querySelector<HTMLElement>('[data-donate-settings]');
    if (notice && !(notice.kind === 'publication-request' && notice.awaitingReview)) {
      const title = notice.kind === 'publication-request' ? 'คำขอนี้ปิดการพิจารณาแล้ว' : publicationResultLabel[notice.kind];
      const reason = 'reason' in notice ? notice.reason : undefined;
      donate.replaceChildren();
      host.innerHTML = `<section class="publication-result"><h3 tabindex="-1">${title}</h3>
        ${reason ? `<p class="publication-reason"><strong>เหตุผล</strong> ${esc(reason)}</p>` : ''}
        <button type="button" class="secondary" data-publication-current>ดูสถานะปัจจุบัน</button></section>`;
      if (focusResult) host.querySelector('h3').focus({preventScroll:true});
      return;
    }
    if (canDecide && !donate.hasChildNodes()) mountProjectDonate(donate,`/api/projects/${encodeURIComponent(project.id)}/donate`);
    else if (!canDecide) donate.replaceChildren();
    if (!publication) { host.innerHTML = canSubmit ? draftForm(saved.draft) : '<p class="form-help">ยังไม่มีหน้าสาธารณะ</p>'; return; }
    const pending = publication.status === 'pending';
    const published = publication.status === 'published';
    const revisionRequest = publication.revisionRequest;
    const revisionPending = revisionRequest?.status === 'pending';
    host.innerHTML = `<div class="publication-result"><h3 tabindex="-1">${publicationStatusLabel[publication.status]}</h3>
      ${submissionDetails(publication)}
      ${publication.path ? `<div class="dialog-actions"><a class="secondary" href="${esc(publication.path)}" target="_blank" rel="noopener noreferrer">เปิดหน้าสาธารณะ</a>
        <button type="button" class="secondary" data-copy-publication>คัดลอกลิงก์</button>${reloadButton}</div>` : ''}</div>
      ${published ? reviewPreview(publication,'ฉบับที่เผยแพร่อยู่') : pending ? reviewPreview(publication,'ตัวอย่างที่ส่งอนุมัติ',true) : ''}
      ${revisionRequest ? `<section aria-labelledby="publication-revision-title" class="publication-result">
        <h3 id="publication-revision-title">${revisionPending ? 'ฉบับแก้รออนุมัติ' : 'ฉบับแก้ไม่ผ่านการอนุมัติ'}</h3>
        ${submissionDetails(revisionRequest)}${reviewPreview(revisionRequest,'ตัวอย่างฉบับแก้ในทีม',revisionPending)}
        ${revisionPending && canDecide ? decisionForm(revisionRequest,'revise') : ''}</section>` : ''}
      ${canSubmit && published && !revisionPending ? (editing ? draftForm(saved.draft ?? revisionRequest?.draft ?? publication.draft)
        : '<button type="button" class="secondary" data-publication-edit>แก้ไขหน้าสาธารณะ</button>') : ''}
      ${revisionPending || (published && editing) ? '<p class="form-help">ฉบับที่เผยแพร่อยู่ยังเปิดได้จากลิงก์เดิมระหว่างรออนุมัติ</p>' : ''}
      ${canDecide && pending ? decisionForm(publication,'publish') : ''}
      ${canDecide && published ? `${revisionPending ? '<p class="form-help">การเพิกถอนจะปิดลิงก์ทันที ยกเลิกฉบับแก้ที่รออนุมัติ และแจ้งผลให้ผู้ส่ง</p>' : ''}${decisionForm(publication,'revoke')}` : ''}
      ${canSubmit && !pending && !published ? draftForm(saved.draft ?? publication.draft) : ''}`;
    if (focusResult) host.querySelector<HTMLElement>('h3').focus({preventScroll:true});
  }

  async function load() {
    if (busy) return;
    busy = true;
    error.textContent = '';
    host.setAttribute('aria-busy','true');
    if (!detail) host.innerHTML = contentSkeleton('กำลังโหลดสถานะการเผยแพร่…','form');
    try {
      const waiting = saved.pending;
      const query = new URLSearchParams();
      if (notificationId) query.set('notification',notificationId);
      else if (waiting) query.set('requestId',waiting.requestId);
      const result = await api<PublicationView>(query.size ? `${path}?${query}` : path);
      if (!dialog.open) return;
      detail = result;
      if (waiting && result.requestConfirmed) finishSave(waiting,true);
      if (!result.canSubmit || !result.canDecide && saved.pending?.method === 'PATCH') {
        if (!result.canSubmit) saved.draft = undefined;
        saved.pending = undefined;
        draftStore.write(saved);
      }
      const canEdit = result.canSubmit && result.publication?.status === 'published' && result.publication.revisionRequest?.status !== 'pending';
      editing = canEdit && (editing || Boolean(saved.draft));
      render(Boolean(notificationId));
      if (!notificationId) status.textContent = result.requestConfirmed ? 'ยืนยันคำขอก่อนหน้าแล้ว ตอนนี้กำลังแสดงสถานะล่าสุด'
        : saved.pending ? 'ยังยืนยันคำขอก่อนหน้าไม่ได้ ตรวจสถานะล่าสุดก่อนลองอีกครั้ง'
        : saved.draft && host.querySelector('[data-publication-form="draft"]') ? 'เปิดร่างที่เก็บในแท็บนี้แล้ว กรุณาดูตัวอย่างก่อนส่ง' : '';
      if (!notificationId && saved.pending && !host.querySelector('[data-publication-reload]')) host.insertAdjacentHTML('beforeend',reloadButton);
    } catch (failure) {
      if (!dialog.open) return;
      if ([401,403,404].includes(failure.status)) {
        detail = undefined;
        if (!notificationId) {
          saved.draft = saved.pending = undefined;
          draftStore.write(saved);
        }
      }
      if (!detail) {
        host.innerHTML = '';
        dialog.querySelector('[data-donate-settings]').replaceChildren();
      }
      error.textContent = failure.message;
      if (!host.querySelector('[data-publication-reload]')) host.insertAdjacentHTML('beforeend',reloadButton);
    } finally { busy = false; host.removeAttribute('aria-busy'); }
  }

  host.addEventListener('input', event=>{
    const field = event.target as HTMLInputElement;
    if (field.hasAttribute('data-publication-search')) {
      const query = field.value.trim().toLocaleLowerCase('th');
      const items = [...host.querySelectorAll<HTMLElement>('[data-publication-task]')];
      for (const item of items) item.hidden = !item.textContent.toLocaleLowerCase('th').includes(query);
      host.querySelector<HTMLElement>('[data-publication-empty]').hidden = items.some(item=>!item.hidden);
      return;
    }
    if (field.form?.dataset.publicationForm !== 'draft') return;
    ++formRevision;
    invalidatePreview();
    saved.draft = draftValues(field.form);
    draftStore.write(saved);
    field.form.querySelector<HTMLButtonElement>('[data-publication-cancel]').hidden = false;
  });

  host.addEventListener('submit',async event=>{
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (busy || !button) return;
    const action = button.value;
    const ticket = formRevision;
    busy = true;
    status.textContent = error.textContent = '';
    setButtonLoading(button,true);
    try {
      if (form.dataset.publicationForm === 'decision') {
        detail = await save({method:'PATCH',fields:{action:action as PublicationDecision,reason:String(new FormData(form).get('reason') ?? ''),
          revision:form.dataset.revision}});
      } else {
        const draft = draftValues(form);
        if (action === 'preview') {
          const result = await api<PublicationPreview>(`${path}/preview`,'POST',draft);
          if (!dialog.open || ticket !== formRevision) return;
          preview = result;
          const section = host.querySelector<HTMLElement>('[data-publication-preview]');
          section.innerHTML = `<strong>ตัวอย่างหน้าสาธารณะ</strong>${renderPublicProject(preview.content,true)}`;
          section.hidden = false;
          host.querySelector<HTMLButtonElement>('button[value="request"]').disabled = false;
          status.textContent = editing ? 'ตรวจตัวอย่างแล้วกดส่งฉบับแก้ให้อนุมัติ' : 'ตรวจตัวอย่างแล้วกดส่งคำขอเผยแพร่';
          return;
        }
        if (!preview) return;
        const publication = detail.publication;
        const baseRevision = publication?.revisionRequest?.revision ?? publication?.revision;
        saved.draft = draft;
        detail = await save({method:'POST',fields:{...draft,previewRevision:preview.revision,baseRevision}});
        editing = false;
      }
      if (dialog.open) {
        render(true);
        status.textContent = action === 'request' ? 'ส่งคำขอแล้ว เจ้าของทีมตรวจคำขอได้จากหน้านี้' : 'บันทึกผลการตัดสินแล้ว';
      }
      try { await context.refresh(); }
      catch { if (dialog.open) status.textContent += ' · บันทึกแล้ว กรุณารีเฟรชเพื่ออัปเดตบอร์ด'; }
    } catch (failure) {
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure.status === 409) {
        if (form.dataset.publicationForm === 'draft') invalidatePreview();
        if (!host.querySelector('[data-publication-reload]')) host.insertAdjacentHTML('beforeend',reloadButton);
      }
    } finally {
      busy = false;
      setButtonLoading(button,false);
      if (action === 'request' && !preview) button.disabled = true;
    }
  });

  host.addEventListener('click',async event=>{
    const button = (event.target as Element).closest('button');
    if (button?.hasAttribute('data-publication-reload')) void load();
    if (!busy && button?.hasAttribute('data-publication-current')) {
      notificationId = undefined;
      detail = undefined;
      void load();
    }
    if (!busy && button?.hasAttribute('data-publication-edit')) {
      editing = true;
      status.textContent = error.textContent = '';
      render();
      host.querySelector<HTMLInputElement>('input[name="title"]').focus();
    }
    if (!busy && button?.hasAttribute('data-publication-cancel')) {
      editing = false;
      saved.draft = undefined;
      draftStore.write(saved);
      status.textContent = error.textContent = '';
      render();
      host.querySelector<HTMLElement>('[data-publication-edit], input[name="title"]')?.focus();
    }
    if (button?.hasAttribute('data-copy-publication') && detail?.publication?.path) {
      try {
        await navigator.clipboard.writeText(new URL(detail.publication.path,location.origin).href);
        status.textContent = 'คัดลอกลิงก์แล้ว';
      } catch { status.textContent = 'เปิดหน้าสาธารณะแล้วคัดลอกลิงก์จากแถบที่อยู่ได้'; }
    }
  });
  const readShare = dialog.querySelector<HTMLButtonElement>('[data-open-project-read-share]');
  readShare?.addEventListener('click',()=>{
    readShare.focus({preventScroll:true});
    closeReadShare = context.openReadShare();
  });
  dialog.querySelector('[data-close]').addEventListener('click',close);
  dialog.addEventListener('close',()=>{dialog.remove();context.restoreFocus();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return close;
}
