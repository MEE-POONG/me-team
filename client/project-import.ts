import { workspaceRoutePath } from '../shared/routes';
import { githubRepositoryUrl, normalizeProjectRepositoryUrls, projectDescriptionLimit, projectRepositoryLimit } from '../shared/project-details';
import { projectImportCommitPath, projectImportLimit, projectImportPreviewPath, type ProjectImportOutcome, type ProjectImportPreview, type ProjectImportResult, type ProjectImportRow } from '../shared/project-import';
import type { Workspace } from './types';
import { api, ApiError, createRequestId, esc, icon, setButtonLoading } from './ui';

type Pending = {requestId:string;review:string};
type Draft = {workspaceId:string;rows:ProjectImportRow[];pending?:Pending};
const drafts = new Map<string,Draft>();
const workspaceTypes = {personal:'ส่วนตัว',group:'ทีม',organization:'องค์กร'};
const resultLabels = {created:'สร้างแล้ว',linked:'เพิ่มลิงก์แล้ว',existing:'มีลิงก์อยู่แล้ว'};
const newRow = (url:string):ProjectImportRow => ({
  id:createRequestId(),name:url.slice(url.lastIndexOf('/') + 1),description:'',repositoryUrls:[url],selected:true,targetProjectId:null,
});
const draftKey = (accountId:string) => `meteam-project-import-v1:${accountId}`;

export function clearProjectImportDraft(accountId:string) {
  const key = draftKey(accountId);
  drafts.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Storage may be blocked. */ }
}

function loadDraft(key:string):Draft {
  if (drafts.has(key)) return drafts.get(key);
  try {
    const value:Draft = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value && typeof value.workspaceId === 'string' && Array.isArray(value.rows) && value.rows.length <= projectImportLimit &&
        value.rows.every(row=>typeof row?.id === 'string' && typeof row.name === 'string' && typeof row.description === 'string' &&
          typeof row.selected === 'boolean' && Array.isArray(row.repositoryUrls) && row.repositoryUrls.every(url=>Boolean(githubRepositoryUrl(url))))) return value;
  } catch { /* A blocked or incomplete saved draft can start empty. */ }
  return {workspaceId:'',rows:[]};
}

export function openProjectImport(accountId:string, workspaces:Workspace[], onSaved:()=>Promise<void>, restoreFocus:()=>void, signInAgain:()=>void) {
  const key = draftKey(accountId);
  const draft = loadDraft(key);
  if (!draft.pending && !workspaces.some(workspace=>workspace.id === draft.workspaceId)) {
    draft.workspaceId = '';
    for (const row of draft.rows) row.targetProjectId = null;
  }
  let preview:ProjectImportPreview;
  let fresh = false;
  let busy = false;
  let needsSignIn = false;
  const modal = document.createElement('dialog');
  modal.className = 'app-dialog project-import-dialog';
  modal.setAttribute('aria-labelledby','project-import-title');
  modal.innerHTML = `<div class="dialog-head"><h2 id="project-import-title">นำเข้าโปรเจกต์จาก GitHub</h2>
    <button type="button" class="icon-btn" aria-label="ปิด" data-import-close>${icon('x',18)}</button></div>
    <div class="dialog-body">
      <fieldset class="project-import-draft" data-import-draft><legend class="skeleton-status">แบบร่างนำเข้า</legend>
        <label class="field">พื้นที่ปลายทาง<select data-import-workspace>
          <option value="">เลือกพื้นที่ทำงาน</option>${workspaces.map(w=>`<option value="${esc(w.id)}">${esc(w.name)} · ${workspaceTypes[w.type]}</option>`).join('')}
        </select></label>
        <label class="field">ลิงก์ GitHub<textarea data-import-paste rows="3" maxlength="12000" spellcheck="false" aria-describedby="project-import-paste-help" autofocus></textarea>
          <span class="form-help" id="project-import-paste-help">วาง URL บรรทัดละหนึ่งลิงก์ ร่างที่เพิ่มแล้วจะอยู่ในแท็บนี้เมื่อรีโหลด</span></label>
        <button type="button" class="secondary" data-import-add>${icon('plus',16)}เพิ่มจากลิงก์</button>
        <div class="project-import-rows" data-import-rows></div>
      </fieldset>
      <p class="form-help" role="status" data-import-message tabindex="-1"></p>
      <div class="skeleton-stack project-import-skeleton" data-import-loading hidden aria-hidden="true">
        <span class="skeleton skeleton-medium"></span><span class="skeleton skeleton-short"></span>
      </div>
      <div data-import-result></div>
      <div class="form-footer">
        <button type="button" class="secondary" data-import-close>ปิด</button>
        <button type="button" class="secondary" data-import-preview>ตรวจพรีวิว</button>
        <button type="button" class="primary" data-import-commit>บันทึกกลุ่มที่เลือก</button>
        <button type="button" class="primary" data-import-sign-in hidden>เข้าสู่ระบบอีกครั้ง</button>
      </div>
    </div>`;
  const form = modal.querySelector<HTMLFieldSetElement>('[data-import-draft]');
  const destination = modal.querySelector<HTMLSelectElement>('[data-import-workspace]');
  const paste = modal.querySelector<HTMLTextAreaElement>('[data-import-paste]');
  const rows = modal.querySelector<HTMLElement>('[data-import-rows]');
  const message = modal.querySelector<HTMLElement>('[data-import-message]');
  const resultArea = modal.querySelector<HTMLElement>('[data-import-result]');
  const prepare = modal.querySelector<HTMLButtonElement>('[data-import-preview]');
  const save = modal.querySelector<HTMLButtonElement>('[data-import-commit]');
  const signIn = modal.querySelector<HTMLButtonElement>('[data-import-sign-in]');
  const loading = modal.querySelector<HTMLElement>('[data-import-loading]');
  const closeButtons = [...modal.querySelectorAll<HTMLButtonElement>('[data-import-close]')];

  function remember() {
    drafts.set(key,draft);
    try {
      if (draft.rows.length || draft.pending) sessionStorage.setItem(key,JSON.stringify(draft));
      else sessionStorage.removeItem(key);
    } catch { /* The draft remains available while this page is open. */ }
  }

  function syncControls() {
    form.disabled = busy || needsSignIn || Boolean(draft.pending);
    prepare.disabled = busy || needsSignIn || Boolean(draft.pending) || !draft.workspaceId || !draft.rows.length;
    save.disabled = busy || needsSignIn || !draft.pending && !(fresh && preview?.ready);
    for (const button of closeButtons) button.disabled = busy;
    prepare.hidden = needsSignIn || Boolean(draft.pending);
    save.hidden = needsSignIn;
    signIn.hidden = !needsSignIn;
    if (!busy) save.textContent = draft.pending ? 'ตรวจผลหรือส่งชุดเดิมอีกครั้ง' : 'บันทึกกลุ่มที่เลือก';
  }

  function drawRows() {
    const byId = new Map(preview?.rows.map(row=>[row.id,row]));
    rows.innerHTML = draft.rows.map((row,index)=>{
      const entry = byId.get(row.id);
      const targets = entry?.matches ?? [];
      const select = targets.length ? `<label class="field">โปรเจกต์เดิม<select data-import-target>
        <option value="">ยังไม่เลือก</option>${targets.map(item=>`<option value="${esc(item.id)}"${row.targetProjectId === item.id ? ' selected' : ''}${item.canManage ? '' : ' disabled'}>${esc(item.name)}${item.canManage ? '' : ' · ไม่มีสิทธิ์แก้ไข'}</option>`).join('')}
      </select></label>` : '';
      const otherGroups = draft.rows.filter(item=>item.id !== row.id);
      const merge = otherGroups.length ? `<div class="project-import-group-action"><label class="field">รวมเข้ากลุ่ม<select data-import-merge-target>
        <option value="">เลือกกลุ่ม</option>${otherGroups.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}
      </select></label><button type="button" class="secondary" data-import-merge>รวมกลุ่ม</button></div>` : '';
      return `<fieldset class="project-import-row" data-import-row="${esc(row.id)}"><legend>กลุ่ม ${index+1}</legend>
        <label class="project-import-select"><input type="checkbox" data-import-select${row.selected?' checked':''}> บันทึกกลุ่มนี้</label>
        <label class="field">ชื่อโปรเจกต์<input data-import-name value="${esc(row.name)}" maxlength="100"></label>
        <label class="field">คำอธิบายสำหรับโปรเจกต์ใหม่<textarea data-import-description rows="2" maxlength="${projectDescriptionLimit}">${esc(row.description)}</textarea></label>
        <ul class="project-import-urls" aria-label="repository ในกลุ่ม">${row.repositoryUrls.map(url=>`<li>${esc(url.slice('https://github.com/'.length))}</li>`).join('')}</ul>
        ${entry ? `<p class="form-help project-import-decision" data-decision="${entry.decision}">${esc(entry.message)}</p>` : ''}
        ${select}${merge}<div class="project-import-group-action">
          ${row.repositoryUrls.length>1 ? '<button type="button" class="text-btn" data-import-split>แยก repository</button>' : ''}
          <button type="button" class="text-btn" data-import-remove>เอากลุ่มนี้ออก</button>
        </div></fieldset>`;
    }).join('');
  }

  function didEdit(text = 'ชุดข้อมูลเปลี่ยนแล้ว กดตรวจพรีวิวก่อนบันทึก') {
    if (message.textContent !== text) message.textContent = text;
    fresh = false;
    remember();
    syncControls();
  }

  function setPreview(value:ProjectImportPreview, changed=false) {
    preview = value;
    fresh = true;
    const count = value.available === null ? 'สร้างได้ไม่จำกัด' : `สร้างเพิ่มได้ ${value.available} โปรเจกต์`;
    const note = value.available !== null && value.createCount > value.available
      ? ' ลดจำนวนกลุ่มที่เลือกแล้วตรวจพรีวิวอีกครั้ง กลุ่มที่เหลือจะอยู่ในร่าง' : '';
    message.textContent = `${changed ? 'ข้อมูลปลายทางเปลี่ยนก่อนบันทึก กรุณาตรวจผลล่าสุด ' : ''}${value.quota.workspaceName} · ${count} · เลือกสร้างใหม่ ${value.createCount} โปรเจกต์${note}`;
    drawRows();
  }

  function addLinks() {
    const lines = paste.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if (!lines.length) { message.textContent = 'กรุณาวางลิงก์ GitHub ก่อนเพิ่ม'; paste.focus(); return; }
    const parsed = normalizeProjectRepositoryUrls(lines);
    if ('invalidAt' in parsed) {
      message.textContent = `ลิงก์ที่ ${parsed.invalidAt+1} ต้องเป็น https://github.com/เจ้าของ/repository`;
      paste.setAttribute('aria-invalid','true'); paste.focus(); return;
    }
    const current = new Set(draft.rows.flatMap(row=>row.repositoryUrls.map(url=>url.toLowerCase())));
    const added = parsed.urls.filter(url=>!current.has(url.toLowerCase()));
    if (draft.rows.length+added.length > projectImportLimit) { message.textContent = `เก็บร่างได้สูงสุด ${projectImportLimit} กลุ่มต่อชุด`; return; }
    draft.rows.push(...added.map(newRow));
    paste.value = '';
    didEdit(`เพิ่ม ${added.length} กลุ่ม · ข้ามลิงก์ซ้ำ ${lines.length-added.length} รายการ`);
    drawRows();
    paste.focus();
  }

  function editGroup(button:HTMLButtonElement) {
    const group = button.closest<HTMLElement>('[data-import-row]');
    if (!group) return;
    const index = draft.rows.findIndex(row=>row.id === group.dataset.importRow);
    const row = draft.rows[index];
    let focusId = row.id;
    if ('importMerge' in button.dataset) {
      const toId = group.querySelector<HTMLSelectElement>('[data-import-merge-target]').value;
      const target = draft.rows.find(item=>item.id === toId);
      if (!target) { message.textContent = 'เลือกกลุ่มปลายทางก่อนรวม'; return; }
      if (target.targetProjectId && row.targetProjectId && target.targetProjectId !== row.targetProjectId) {
        message.textContent = 'สองกลุ่มเลือกคนละโปรเจกต์เดิม กรุณาปรับปลายทางก่อนรวม'; return;
      }
      const normalized = normalizeProjectRepositoryUrls([...target.repositoryUrls,...row.repositoryUrls]);
      if (!('urls' in normalized) || normalized.urls.length > projectRepositoryLimit) { message.textContent = `หนึ่งโปรเจกต์ใส่ได้สูงสุด ${projectRepositoryLimit} ลิงก์`; return; }
      const description = [...new Set([target.description,row.description].filter(Boolean))].join('\n\n');
      if (description.length > projectDescriptionLimit) { message.textContent = 'คำอธิบายรวมยาวเกินไป กรุณาย่อก่อนรวม'; return; }
      target.repositoryUrls = normalized.urls;
      target.description = description;
      target.targetProjectId ||= row.targetProjectId;
      target.selected ||= row.selected;
      draft.rows.splice(index,1);
      focusId = target.id;
    } else if ('importSplit' in button.dataset) {
      if (draft.rows.length+row.repositoryUrls.length-1 > projectImportLimit) { message.textContent = `เก็บร่างได้สูงสุด ${projectImportLimit} กลุ่มต่อชุด`; return; }
      const [first,...rest] = row.repositoryUrls;
      row.repositoryUrls = [first];
      draft.rows.splice(index+1,0,...rest.map(url=>({...newRow(url),selected:row.selected})));
    } else if ('importRemove' in button.dataset) {
      draft.rows.splice(index,1);
      focusId = (draft.rows[index] ?? draft.rows.at(-1))?.id;
    } else return;
    didEdit(); drawRows();
    (focusId ? rows.querySelector<HTMLElement>(`[data-import-row="${CSS.escape(focusId)}"] [data-import-name]`) : paste)?.focus();
  }

  async function run(commit:boolean) {
    if (busy || (commit ? !draft.pending && !(fresh && preview?.ready) : prepare.disabled)) return;
    const input = {workspaceId:draft.workspaceId,rows:draft.rows};
    const unnamed = draft.rows.find(row=>!row.name.trim());
    if (unnamed) {
      message.textContent = 'กรุณาระบุชื่อโปรเจกต์ให้ครบทุกกลุ่ม';
      rows.querySelector<HTMLInputElement>(`[data-import-row="${CSS.escape(unnamed.id)}"] [data-import-name]`)?.focus();
      return;
    }
    if (commit && !draft.pending) {
      draft.pending = {requestId:createRequestId(),review:preview.review};
      remember();
    }
    busy = true;
    const button = commit ? save : prepare;
    const wait = commit ? 'กำลังบันทึกชุดนำเข้า…' : 'กำลังตรวจโควตาและรายการซ้ำ…';
    message.textContent = wait;
    loading.hidden = commit || Boolean(preview);
    setButtonLoading(button,true);
    syncControls();
    try {
      if (!commit) { setPreview(await api<ProjectImportPreview>(projectImportPreviewPath,'POST',input)); return; }
      const response = await fetch(projectImportCommitPath,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...input,...draft.pending})});
      const value = await response.json() as ProjectImportOutcome & {error?:string};
      if (response.status === 409 && value.state === 'review') {
        delete draft.pending;
        remember();
        setPreview(value.preview,true);
        return;
      }
      if (!response.ok) throw new ApiError(value.error || 'บันทึกชุดนำเข้าไม่สำเร็จ',response.status);
      if (value.state !== 'saved' || !Array.isArray(value.result?.rows)) throw new Error('ยังยืนยันผลไม่ได้');
      const result:ProjectImportResult = value.result;
      const imported = new Set(result.rows.map(row=>row.id));
      draft.rows = draft.rows.filter(row=>!imported.has(row.id));
      delete draft.pending;
      preview = undefined;
      fresh = false;
      remember();
      resultArea.innerHTML = `<section class="project-import-result" aria-label="ผลการนำเข้า"><h3>${esc(result.workspaceName)} · ผลการนำเข้า</h3><ul>${result.rows.map(row=>
        `<li><a href="${workspaceRoutePath('project',row.projectId)}">${esc(row.name)}</a> · ${resultLabels[row.status]}</li>`).join('')}</ul></section>`;
      message.textContent = `ตรวจผลแล้ว ${result.rows.length} กลุ่ม${draft.rows.length ? ` · เหลือ ${draft.rows.length} กลุ่มในร่าง` : ''}`;
      drawRows();
      void onSaved().catch(()=>{});
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        needsSignIn = true;
        message.textContent = draft.pending
          ? 'เซสชันหมดอายุ เข้าสู่ระบบด้วยบัญชีเดิมแล้วเปิดนำเข้า GitHub เพื่อตรวจผลชุดเดิม'
          : 'เซสชันหมดอายุ เข้าสู่ระบบด้วยบัญชีเดิมแล้วเปิดนำเข้า GitHub เพื่อทำร่างต่อ';
      } else if (error instanceof ApiError && error.status < 500 && ![408,429].includes(error.status)) {
        if (commit) { delete draft.pending; fresh = false; remember(); }
        message.textContent = error.message;
      } else message.textContent = commit ? 'ยังยืนยันผลบันทึกไม่ได้ เมื่อเชื่อมต่อแล้วให้ตรวจผลหรือส่งชุดเดิมอีกครั้ง' : 'ตรวจพรีวิวไม่สำเร็จ กรุณาลองอีกครั้ง';
    } finally {
      busy = false;
      loading.hidden = true;
      setButtonLoading(button,false);
      syncControls();
      const next = needsSignIn ? signIn : !save.disabled ? save : !prepare.disabled ? prepare : message;
      next.focus({preventScroll:true});
      if (needsSignIn) signIn.scrollIntoView({block:'nearest'});
    }
  }

  modal.addEventListener('input',event=>{
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
    if (field === paste) { paste.removeAttribute('aria-invalid'); return; }
    const row = draft.rows.find(row=>row.id === field.closest<HTMLElement>('[data-import-row]')?.dataset.importRow);
    if (!row) return;
    if ('importName' in field.dataset) {
      row.name = field.value;
      for (const option of rows.querySelectorAll<HTMLOptionElement>(`[data-import-merge-target] option[value="${CSS.escape(row.id)}"]`)) option.textContent = row.name;
    }
    else if ('importDescription' in field.dataset) row.description = field.value;
    else if ('importSelect' in field.dataset && field instanceof HTMLInputElement) row.selected = field.checked;
    didEdit();
  });
  modal.addEventListener('change',event=>{
    const field = event.target;
    if (!(field instanceof HTMLSelectElement)) return;
    if (field === destination) {
      draft.workspaceId = destination.value;
      for (const row of draft.rows) row.targetProjectId = null;
      preview = undefined;
      didEdit(); drawRows();
    } else if ('importTarget' in field.dataset) {
      const row = draft.rows.find(row=>row.id === field.closest<HTMLElement>('[data-import-row]')?.dataset.importRow);
      if (row) { row.targetProjectId = field.value || null; didEdit(); }
    }
  });
  modal.addEventListener('click',event=>{
    if (busy || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button');
    if (!button) return;
    if ('importClose' in button.dataset) { modal.close(); return; }
    if (button === signIn) { signInAgain(); return; }
    if (button === prepare) { void run(false); return; }
    if (button === save) { void run(true); return; }
    if (draft.pending) return;
    if ('importAdd' in button.dataset) addLinks();
    else editGroup(button);
  });
  modal.addEventListener('cancel',event=>{ if (busy) event.preventDefault(); });
  modal.addEventListener('close',()=>{ modal.remove(); restoreFocus(); },{once:true});
  destination.value = draft.workspaceId;
  drawRows();
  syncControls();
  if (draft.pending) message.textContent = 'มีชุดนำเข้าที่รอตรวจผล กดตรวจผลหรือส่งชุดเดิมอีกครั้ง';
  document.body.append(modal);
  modal.showModal();
  if (draft.pending) save.focus();
  return () => { if (modal.open) modal.close(); };
}
