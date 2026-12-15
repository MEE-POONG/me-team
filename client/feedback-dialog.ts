import { feedbackCategories, feedbackContextFields, feedbackContextLimit, feedbackPages, feedbackThreadPath, sanitizeFeedbackContextText,
  type FeedbackCategory, type FeedbackContext } from '../shared/feedback';
import type { WorkspacePage } from '../shared/routes';
import { apiForAccount, ApiError, createRequestId, esc, icon } from './ui';
import { expectedAccountHeader } from '../shared/request-account';

type Draft = {page:WorkspacePage; category:FeedbackCategory | ''; subject:string; message:string; context?:FeedbackContext};
type Saved = {draft?:Draft; submissionId?:string; reference?:string};
type Context = {accountId:string; page:WorkspacePage; restoreFocus:()=>void};
const prefix = 'meteam-feedback-draft:';
const recoveryMs = 24 * 60 * 60 * 1000;
const submissionPattern = /^[a-f0-9]{32}$/;
const referencePattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const contextKeys = Object.keys(feedbackContextFields) as (keyof typeof feedbackContextFields)[];
const hasDraft = (draft:Draft) => Boolean(draft.category || draft.subject || draft.message);
const emptyDraft = (page:WorkspacePage):Draft => ({page,category:'',subject:'',message:''});

function cleanContext(value:FeedbackContext) {
  return Object.fromEntries(contextKeys.map(key=>[key,sanitizeFeedbackContextText(typeof value[key] === 'string' ? value[key] : '')]));
}

function feedbackCache(accountId:string) {
  const key = prefix + accountId;
  function write(value:Saved) {
    try {
      if (value.reference || value.draft && (hasDraft(value.draft) || value.submissionId)) {
        sessionStorage.setItem(key,JSON.stringify({...value,updatedAt:Date.now()}));
      } else sessionStorage.removeItem(key);
    } catch { /* Submission also works without session storage. */ }
  }
  function read():Saved {
    try {
      const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as (Saved & {updatedAt:number}) | null;
      if (value && Number.isFinite(value.updatedAt) && Date.now()-value.updatedAt < recoveryMs) {
        if (typeof value.reference === 'string' && referencePattern.test(value.reference)) return {reference:value.reference};
        const draft = value.draft;
        if (typeof draft?.subject === 'string' && draft.subject.length <= 120 && typeof draft.message === 'string' &&
          draft.message.length <= 4000 && Object.hasOwn(feedbackPages,draft.page) &&
          (draft.category === '' || Object.hasOwn(feedbackCategories,draft.category))) {
          return {
            draft:{...draft,context:draft.category === 'bug' && draft.context ? cleanContext(draft.context) : undefined},
            submissionId:typeof value.submissionId === 'string' && submissionPattern.test(value.submissionId) &&
              draft.category && draft.subject.trim() && draft.message.trim() ? value.submissionId : undefined,
          };
        }
      }
      if (value) sessionStorage.removeItem(key);
    } catch { /* Invalid browser data must not block the form. */ }
    return {};
  }
  return {read,write};
}

export function clearFeedbackDraft(accountId:string) {
  feedbackCache(accountId).write({});
}

export function clearFeedbackReceipt(accountId:string) {
  const cache = feedbackCache(accountId);
  if (cache.read().reference) cache.write({});
}

export function mountFeedbackDialog(dialog:HTMLDialogElement, context:Context) {
  const api = apiForAccount(context.accountId);
  const cache = feedbackCache(context.accountId);
  let saved = cache.read();
  let draft = saved.draft ?? emptyDraft(context.page);
  let busy = false;
  let canEditPending = false;
  const signal = new AbortController();
  const restored = Boolean(saved.draft && !saved.submissionId);
  const close = () => {if (dialog.open) dialog.close();};
  const missing = 'ยังไม่พบคำขอเดิม ส่งข้อมูลเดิมอีกครั้งได้';
  const uncertain = 'ยังยืนยันผลการส่งไม่ได้ กรุณาตรวจผลหรือส่งข้อมูลเดิมอีกครั้ง';

  function layout(title:string, body:string) {
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML = `<div class="dialog-head"><h2>${title}</h2>
      <button type="button" class="icon-btn" aria-label="ปิด" data-feedback-close>${icon('x',18)}</button></div>
      <div class="dialog-body">${body}</div>`;
  }

  function render() {
    if (saved.reference) {
      layout('ส่งข้อเสนอแนะแล้ว',`<label class="field">เลขอ้างอิง<input value="${esc(saved.reference)}" readonly data-feedback-reference></label>
        <p class="form-help" role="status"></p>
        <div class="form-footer"><button type="button" class="secondary" data-feedback-copy>คัดลอกเลขอ้างอิง</button>
          <button type="button" class="secondary" data-feedback-clear>เขียนข้อเสนอแนะใหม่</button>
          <a class="primary" href="${esc(feedbackThreadPath(saved.reference))}">เปิดบทสนทนา</a></div>`);
      return;
    }
    layout('ส่งข้อเสนอแนะ',`<form data-form="feedback">
      <fieldset class="feedback-draft-fields" data-feedback-fields>
        <label class="field">หมวดข้อเสนอแนะ<select name="category" required autofocus><option value="">เลือกหมวด</option>
          ${Object.entries(feedbackCategories).map(([id,label])=>`<option value="${id}"${id === draft.category ? ' selected' : ''}>${label}</option>`).join('')}
        </select></label>
        <label class="field">หัวข้อ<input name="subject" value="${esc(draft.subject)}" required maxlength="120"></label>
        <label class="field">รายละเอียด<textarea name="message" rows="5" maxlength="4000" required>${esc(draft.message)}</textarea></label>
        <div data-feedback-bug hidden>
          <label class="board-move-item"><input type="checkbox" name="contextConsent" aria-controls="feedback-context"${draft.context ? ' checked' : ''}>
            <span>แนบบริบทของบั๊ก (ไม่บังคับ)</span></label>
          <fieldset class="board-move-fieldset" id="feedback-context" hidden disabled>
            <legend>บริบทที่ส่งให้ทีมพัฒนา</legend>
            <p class="form-help">หน้าที่พบ · ${feedbackPages[draft.page]}</p>
            ${contextKeys.map(key=>`<label class="field">${feedbackContextFields[key]}
              <textarea name="${key}" rows="2" maxlength="${feedbackContextLimit}">${esc(draft.context?.[key])}</textarea></label>`).join('')}
            <p class="form-help">ระบบเก็บเฉพาะประเภทหน้าและตัดลิงก์ออกจากบริบท หลีกเลี่ยงการพิมพ์รหัสผ่านหรือข้อมูลลับ</p>
          </fieldset>
        </div>
      </fieldset>
      <p class="form-help" role="status" tabindex="-1"></p>
      <p class="collaboration-error" role="alert" tabindex="-1"></p>
      <div class="form-footer">
        <button type="button" class="secondary" data-feedback-clear>ล้างร่าง</button>
        <button type="button" class="secondary" data-feedback-edit>กลับไปแก้ร่าง</button>
        <button type="button" class="secondary" data-feedback-check>ตรวจผลการส่ง</button>
        <button type="submit" class="primary">ส่งข้อเสนอแนะ</button>
      </div>
    </form>`);
    syncContext();
    syncControls();
  }

  function syncContext() {
    const bug = dialog.querySelector<HTMLSelectElement>('[name="category"]').value === 'bug';
    const consent = dialog.querySelector<HTMLInputElement>('[name="contextConsent"]');
    dialog.querySelector<HTMLElement>('[data-feedback-bug]').hidden = !bug;
    consent.disabled = !bug;
    const fields = dialog.querySelector<HTMLFieldSetElement>('#feedback-context');
    fields.disabled = fields.hidden = !bug || !consent.checked;
  }

  function syncControls() {
    const fieldset = dialog.querySelector<HTMLFieldSetElement>('[data-feedback-fields]');
    if (!fieldset) return;
    const pending = Boolean(saved.submissionId);
    fieldset.disabled = pending || busy;
    const button = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
    button.textContent = pending ? 'ส่งข้อมูลเดิมอีกครั้ง' : 'ส่งข้อเสนอแนะ';
    button.disabled = busy;
    dialog.querySelector<HTMLButtonElement>('[data-feedback-check]').hidden = !pending;
    dialog.querySelector<HTMLButtonElement>('[data-feedback-check]').disabled = busy;
    dialog.querySelector<HTMLButtonElement>('[data-feedback-edit]').hidden = !pending || !canEditPending;
    dialog.querySelector<HTMLButtonElement>('[data-feedback-clear]').hidden = pending || !hasDraft(draft);
  }

  function message(kind:'status' | 'alert', text:string, focus = false) {
    const node = dialog.querySelector<HTMLElement>(`[role="${kind}"]`);
    if (!node) return;
    node.textContent = text;
    if (focus) node.focus({preventScroll:true});
  }

  function remember(form:HTMLFormElement) {
    syncContext();
    const data = new FormData(form);
    draft = {
      page:draft.page,
      category:String(data.get('category') ?? '') as Draft['category'],
      subject:String(data.get('subject') ?? ''),
      message:String(data.get('message') ?? ''),
      ...(data.has('contextConsent') ? {context:cleanContext(Object.fromEntries(contextKeys.map(key=>[key,String(data.get(key) ?? '')])))} : {}),
    };
    saved = {draft};
    cache.write(saved);
    syncControls();
  }

  function confirm(reference:unknown) {
    if (typeof reference !== 'string' || !referencePattern.test(reference)) throw new Error('Missing feedback reference');
    saved = {reference};
    cache.write(saved);
    render();
    dialog.querySelector<HTMLElement>('[data-feedback-copy]').focus();
  }

  async function verify() {
    if (busy || !saved.submissionId) return;
    busy = true;
    canEditPending = false;
    syncControls();
    message('alert','');
    message('status','กำลังตรวจผลการส่ง…');
    try {
      const response = await fetch(`/api/feedback/submissions/${encodeURIComponent(saved.submissionId)}`,{
        signal:signal.signal,headers:{[expectedAccountHeader]:context.accountId},
      });
      const data = await response.json();
      if (!response.ok) throw new ApiError(data.error,response.status);
      if (!dialog.open) return;
      if (data.id !== null) confirm(data.id);
      else {
        canEditPending = true;
        message('status',missing,true);
      }
    } catch (error) {
      if (dialog.open) {
        message('status','');
        message('alert',error instanceof ApiError && error.message ? error.message : uncertain,true);
      }
    } finally { busy = false; syncControls(); }
  }

  async function send(form:HTMLFormElement) {
    if (busy) return;
    if (!saved.submissionId) {
      remember(form);
      if (!draft.subject.trim() || !draft.message.trim()) {
        message('alert','กรุณากรอกหัวข้อและรายละเอียดของข้อเสนอแนะ',true);
        return;
      }
      saved = {draft,submissionId:createRequestId()};
      cache.write(saved);
    }
    busy = true;
    canEditPending = false;
    syncControls();
    message('alert','');
    message('status','กำลังส่งข้อเสนอแนะ…');
    try {
      const result = await api<{id:string}>('/api/feedback','POST',{
        category:draft.category,subject:draft.subject.trim(),message:draft.message.trim(),submissionId:saved.submissionId,
        ...(draft.context ? {contextConsent:true,context:{...draft.context,page:draft.page}} : {}),
      });
      if (dialog.open) confirm(result.id);
    } catch (error) {
      if (!dialog.open) return;
      message('status','');
      if (error instanceof ApiError && error.status === 400) {
        saved = {draft};
        cache.write(saved);
      }
      message('alert',error instanceof ApiError && error.status < 500 && error.status !== 408 ? error.message : uncertain,true);
    } finally {busy = false; syncControls();}
  }

  dialog.addEventListener('submit',event=>{event.preventDefault(); void send(event.target as HTMLFormElement);});
  for (const event of ['input','change']) dialog.addEventListener(event,event=>{
    const form = (event.target as HTMLInputElement).form;
    if (form && !saved.submissionId && !busy) remember(form);
  });
  dialog.addEventListener('click',async event=>{
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
    }
    const button = (event.target as Element).closest('button');
    if (button?.hasAttribute('data-feedback-close')) close();
    if (!button || busy) return;
    if (button.hasAttribute('data-feedback-check')) void verify();
    if (button.hasAttribute('data-feedback-edit') && canEditPending) {
      saved = {draft};
      cache.write(saved);
      render();
      dialog.querySelector<HTMLElement>('[name="subject"]').focus();
    }
    if (button.hasAttribute('data-feedback-clear')) {
      saved = {};
      draft = emptyDraft(context.page);
      cache.write(saved);
      render();
      dialog.querySelector<HTMLElement>('[name="subject"]').focus();
    }
    if (button.hasAttribute('data-feedback-copy')) {
      const input = dialog.querySelector<HTMLInputElement>('[data-feedback-reference]');
      try {
        await navigator.clipboard.writeText(input.value);
        message('status','คัดลอกเลขอ้างอิงแล้ว');
      } catch {
        input.focus();
        input.select();
        message('status','เลือกเลขอ้างอิงแล้ว คัดลอกได้จากช่องนี้');
      }
    }
  });
  dialog.addEventListener('close',()=>{signal.abort();dialog.remove();context.restoreFocus();},{once:true});
  render();
  dialog.showModal();
  if (saved.submissionId) void verify();
  else if (restored) message('status','เปิดร่างจากแท็บนี้แล้ว');
}
