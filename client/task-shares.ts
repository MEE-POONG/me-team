import { api, avatar, esc, icon, contentSkeleton, loadingPopup, setLoadingNotice } from './ui';
import { showNotice } from './notice';
import type { Project, Task } from './types';

type ShareRole = 'view' | 'edit';
type Share = { id: string; email: string; recipientLabel?:string; role: ShareRole; status: 'pending' | 'accepted'; expiresAt?: string };
type InviteCode = {id:string;role:ShareRole;expiresAt:string};
type RecipientSuggestion = {id:string;name:string;username?:string;emailHint:string;hasImage?:boolean};
const recipientName = (match:RecipientSuggestion) => match.name || match.username || match.emailHint;
const shareTime = new Intl.DateTimeFormat('th-TH', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Bangkok'});
const roleOptions = (role: ShareRole) => `<option value="view"${role === 'view' ? ' selected' : ''}>ดูได้</option><option value="edit"${role === 'edit' ? ' selected' : ''}>แก้ไขได้</option>`;

export type ShareInvite = { kind: 'task' | 'project'; token: string };
const invitePattern = /^[a-f0-9]{64}$/;

export function readShareInvite(): ShareInvite | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const kind = params.has('project-invite') ? 'project' : 'task';
  const token = params.get(`${kind}-invite`);
  if (token === null) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  return { kind, token: invitePattern.test(token) ? token : '' };
}

export function restoreGoogleShareInvite(value: string | null): ShareInvite | null {
  if (value === null) return null;
  if (invitePattern.test(value)) return { kind: 'task', token: value };
  try {
    const invite = JSON.parse(value) as ShareInvite;
    if (['task', 'project'].includes(invite.kind) && typeof invite.token === 'string') {
      return { kind: invite.kind, token: invitePattern.test(invite.token) ? invite.token : '' };
    }
  } catch { return null; }
  return null;
}

function shareStatus(share: Share) {
  if (share.status === 'accepted') return 'รับคำเชิญแล้ว';
  const expiration = Date.parse(share.expiresAt ?? '');
  if (!Number.isFinite(expiration)) return 'รอรับคำเชิญ';
  return expiration <= Date.now() ? 'คำเชิญหมดอายุ' : `รอรับคำเชิญ · ถึง ${shareTime.format(expiration)}`;
}

export function openTaskShares(task: Pick<Task, 'id' | 'title'>, notify: (message: string) => void, collaboration = false, readOnly = false,
  request: typeof api = api): () => void {
  return openShares(task, notify, 'task', collaboration, { readOnly }, request);
}

export function openProjectShares(project: Pick<Project, 'id' | 'name'>, notify: (message: string) => void,
  legacyTask?: Pick<Task, 'id' | 'title'>, request: typeof api = api): () => void {
  return openShares({ id: project.id, title: project.name }, notify, 'project', false, { legacyTask }, request);
}

function openShares(target: { id: string; title: string }, notify: (message: string) => void, kind: ShareInvite['kind'],
  collaboration: boolean, { legacyTask, manageOnly = false, readOnly = false }: { legacyTask?: Pick<Task, 'id' | 'title'>; manageOnly?: boolean; readOnly?: boolean },
  request: typeof api): () => void {
  const dialog = document.createElement('dialog');
  const project = kind === 'project';
  const targetPath = `/api/${project ? 'projects' : 'tasks'}/${encodeURIComponent(target.id)}`;
  const endpoint = `${targetPath}/shares`;
  let busy = false;
  let changing = false;
  let lastLinkEmail: string | undefined;
  let lastCodeId: string | undefined;
  let closeLegacy: (() => void) | undefined;
  dialog.className = 'app-dialog task-shares-dialog';
  const titleId = manageOnly ? 'legacy-task-shares-title' : 'task-shares-title';
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `<header class="dialog-head"><h2 id="${titleId}">${manageOnly ? 'จัดการสิทธิ์แชร์งานเดิม' : project ? 'แชร์โปรเจกต์' : readOnly ? 'แชร์ให้อ่าน' : collaboration ? 'เชิญเพื่อน' : 'แชร์งาน'}</h2><button type="button" class="icon-btn" aria-label="ปิด" data-close-shares>${icon('x',18)}</button></header>
    <div class="dialog-body"><p class="share-task-title">${esc(target.title)}</p>
    ${manageOnly ? '' : `<p class="form-help">${project ? 'ผู้รับจะอ่านรายละเอียดงานและงานย่อยทั้งหมดในโปรเจกต์นี้ได้' : readOnly ? 'ผู้รับจะอ่านรายละเอียดงานนี้และงานย่อยได้' : 'ผู้รับจะเข้าถึงงานนี้และงานย่อยตามสิทธิ์ที่เลือก'}</p>`}
    <form class="share-invite-form${project ? ' project-share-invite-form' : ''}"${manageOnly ? ' hidden' : ''}><div class="share-recipient" data-recipient>
      <div class="share-selected-recipient" data-selected-recipient role="group" aria-label="บัญชีที่เลือก" hidden></div>
      <label class="field"><span></span><input name="identifier" maxlength="254" required autofocus></label>
      <div class="share-suggestions" id="share-recipient-suggestions" role="listbox" aria-label="บัญชี MeTeam ที่ตรงกัน" hidden></div>
      <div data-recipient-loading hidden>${contentSkeleton('กำลังค้นหาบัญชี…', 'list')}</div>
      <p class="form-help" data-recipient-status role="status" hidden></p>
    </div>
    ${project || readOnly ? '' : `<label class="field">สิทธิ์<select name="role">${roleOptions(collaboration ? 'edit' : 'view')}</select></label>`}
    <label class="field">วิธีเชิญ<select name="delivery">
      <option value="account"${collaboration ? ' selected' : ''}>เชิญบัญชี MeTeam</option>${project || readOnly ? '' : '<option value="code">สร้างรหัสเชิญ</option>'}
      <option value="link"${collaboration ? '' : ' selected'}>สร้างลิงก์เพื่อส่งเอง</option><option value="email">ส่งทางอีเมล</option>
    </select></label>
    <p class="form-help" data-delivery-help></p><button class="primary" type="submit" data-invite-submit></button></form>
    <div class="share-created" data-share-created hidden></div>
    <section class="share-access"><h3>ผู้ที่ได้รับสิทธิ์</h3><div data-share-list aria-live="polite"></div></section>
    ${legacyTask ? '<button type="button" class="text-btn" data-legacy-shares>จัดการสิทธิ์แชร์งานเดิม</button>' : ''}</div>${loadingPopup()}`;
  const list = dialog.querySelector<HTMLElement>('[data-share-list]');
  const form = dialog.querySelector<HTMLFormElement>('form');
  const delivery = form.querySelector<HTMLSelectElement>('[name="delivery"]');
  const identifier = form.querySelector<HTMLInputElement>('[name="identifier"]');
  const recipient = form.querySelector<HTMLElement>('[data-recipient]');
  const suggestions = form.querySelector<HTMLElement>('.share-suggestions');
  const recipientLoading = form.querySelector<HTMLElement>('[data-recipient-loading]');
  const recipientStatus = form.querySelector<HTMLElement>('[data-recipient-status]');
  const recipientPreview = form.querySelector<HTMLElement>('[data-selected-recipient]');
  const submit = form.querySelector<HTMLButtonElement>('[data-invite-submit]');
  const created = dialog.querySelector<HTMLElement>('[data-share-created]');
  const selectedRecipients = new Map<string, HTMLButtonElement>();
  let matches: RecipientSuggestion[] = [];
  let highlighted = -1;
  let searchGeneration = 0;
  let searchTimer: ReturnType<typeof setTimeout>;
  const close = () => { closeLegacy?.(); clearSuggestions(); if (dialog.open) dialog.close(); dialog.remove(); };
  function setRecipientStatus(message: string) {
    recipientStatus.textContent = message;
    recipientStatus.hidden = !message;
  }
  function clearSuggestions() {
    clearTimeout(searchTimer);
    searchGeneration++;
    matches = [];
    highlighted = -1;
    suggestions.hidden = true;
    suggestions.replaceChildren();
    identifier.removeAttribute('aria-activedescendant');
    if (!project && delivery.value === 'account') identifier.setAttribute('aria-expanded','false');
    recipientLoading.hidden = true;
    setRecipientStatus('');
  }
  function updateRecipientSelection() {
    const hasSelection = delivery.value === 'account' && selectedRecipients.size > 0;
    recipientPreview.hidden = !hasSelection;
    identifier.required = delivery.value !== 'code' && !hasSelection;
  }
  function removeSelectedRecipient(id:string) {
    selectedRecipients.get(id)?.remove();
    selectedRecipients.delete(id);
    updateRecipientSelection();
  }
  function loadRecipientImage(badge:HTMLElement, match:RecipientSuggestion) {
    if (!match.hasImage) return;
    const photo = new Image();
    photo.alt = '';
    photo.addEventListener('load', () => { if (badge.isConnected) badge.replaceChildren(photo); }, {once:true});
    photo.src = `${targetPath}/invite-recipients/${encodeURIComponent(match.id)}/image`;
  }
  function addSelectedRecipient(match:RecipientSuggestion) {
    const name = recipientName(match);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.removeRecipient = match.id;
    button.setAttribute('aria-label',`นำ ${name} ออกจากรายชื่อผู้รับ`);
    button.title = `นำ ${name} ออกจากรายชื่อผู้รับ`;
    button.innerHTML = avatar({id:match.id,name}) + icon('x',12);
    recipientPreview.append(button);
    selectedRecipients.set(match.id,button);
    updateRecipientSelection();
    loadRecipientImage(button.querySelector<HTMLElement>('.avatar'),match);
  }
  function chooseRecipient(index:number) {
    const matching = matches[index];
    if (!matching || busy || selectedRecipients.has(matching.id)) return;
    identifier.value = '';
    clearSuggestions();
    addSelectedRecipient(matching);
    identifier.focus();
  }
  function suggestRecipients() {
    clearSuggestions();
    const query = identifier.value.trim();
    if (project || delivery.value !== 'account' || !query || query === '@') return;
    const generation = searchGeneration;
    searchTimer = setTimeout(async()=>{
      recipientLoading.hidden = false;
      try {
        const {recipients} = await request<{recipients:RecipientSuggestion[]}>(`${targetPath}/invite-recipients?q=${encodeURIComponent(query)}`);
        if (generation !== searchGeneration || !dialog.open) return;
        matches = recipients.filter(match=>!selectedRecipients.has(match.id));
        suggestions.innerHTML = matches.map((match,index)=>`<button type="button" id="share-recipient-${index}" tabindex="-1"
          role="option" aria-selected="false" data-recipient-index="${index}" class="share-suggestion">
          <span aria-hidden="true">${avatar({id:match.id,name:recipientName(match)})}</span>
          <span class="share-suggestion-text"><strong>${esc(recipientName(match))}</strong>
            <small>${esc([match.username ? '@'+match.username : '',match.emailHint].filter(Boolean).join(' · '))}</small></span>
        </button>`).join('');
        suggestions.querySelectorAll<HTMLElement>('.avatar').forEach((badge,index)=>loadRecipientImage(badge,matches[index]));
        suggestions.hidden = !matches.length;
        identifier.setAttribute('aria-expanded',String(matches.length>0));
        setRecipientStatus(matches.length ? '' : 'ไม่พบบัญชีที่ตรงกัน');
      } catch {
        if (generation === searchGeneration && dialog.open) notify('ค้นหาบัญชีไม่สำเร็จ ลองพิมพ์อีเมลหรือชื่อผู้ใช้เต็ม');
      } finally {
        if (generation === searchGeneration) recipientLoading.hidden = true;
      }
    },250);
  }
  function showDelivery() {
    const mode = delivery.value;
    recipient.hidden = mode === 'code';
    identifier.disabled = busy || mode === 'code';
    identifier.type = mode === 'account' ? 'text' : 'email';
    identifier.autocomplete = mode === 'account' ? 'off' : 'email';
    if (mode === 'account' && !project) {
      identifier.setAttribute('role','combobox');
      identifier.setAttribute('aria-autocomplete','list');
      identifier.setAttribute('aria-controls',suggestions.id);
      identifier.setAttribute('aria-expanded','false');
    } else {
      for (const attribute of ['role','aria-autocomplete','aria-controls','aria-expanded']) identifier.removeAttribute(attribute);
    }
    recipient.querySelector('.field span').textContent = mode === 'account' ? 'อีเมลหรือชื่อผู้ใช้' : 'อีเมลผู้รับเชิญ';
    updateRecipientSelection();
    const help = {
      account:project ? 'ระบุอีเมลหรือชื่อผู้ใช้ ผู้รับจะเห็นคำเชิญในเมนู งานที่แชร์กับฉัน' : 'พิมพ์ตัวแรกของอีเมลหรือชื่อผู้ใช้ ผู้รับจะเห็นคำเชิญในเมนู งานที่แชร์กับฉัน',
      code:'ให้เพื่อนกรอกรหัสในเมนู ใช้รหัสเชิญ รหัสใช้ได้ครั้งเดียวภายใน 7 วัน',
      link:'ผู้รับต้องมีบัญชี MeTeam ที่ใช้อีเมลนี้อยู่แล้ว',
      email:'ผู้รับใช้ลิงก์จากอีเมลเพื่อรับคำเชิญหลังเข้าสู่ระบบหรือสมัครสมาชิก',
    };
    form.querySelector<HTMLElement>('[data-delivery-help]').textContent = help[mode];
    submit.innerHTML = mode === 'code' ? `${icon('key-round',16)}สร้างรหัสเชิญ`
      : mode === 'link' ? `${icon('link',16)}สร้างลิงก์` : `${icon(mode === 'account' ? 'user-plus' : 'mail',16)}ส่งคำเชิญ`;
  }
  function showLink(link: string, email: string) {
    const url = new URL(link, location.origin);
    const token = new URLSearchParams(url.hash.slice(1)).get(`${kind}-invite`);
    if (url.origin !== location.origin || !invitePattern.test(token ?? '')) {
      throw new Error('ลิงก์คำเชิญที่ได้รับไม่ถูกต้อง');
    }
    lastLinkEmail = email.toLowerCase();
    lastCodeId = undefined;
    showCreated('ลิงก์สำหรับ '+email,url.href,'ลิงก์','คัดลอกก่อนปิดหน้าต่าง แล้วส่งให้ผู้รับที่ระบุ');
  }
  function showCreated(label:string, value:string, kind:string, message:string) {
    created.hidden = false;
    created.innerHTML = `<label class="field">${esc(label)}<input aria-describedby="share-link-help" value="${esc(value)}" readonly></label>
      <button type="button" class="secondary">${icon('copy',16)}คัดลอก${kind}</button>
      <p class="form-help" id="share-link-help">${message}</p>`;
    const field = created.querySelector('input');
    created.querySelector('button').onclick = async () => {
      try {
        await navigator.clipboard.writeText(value);
        if (dialog.open) notify(`คัดลอก${kind}แล้ว`);
      } catch {
        if (!dialog.open || !field.isConnected) return;
        showNotice(`ปิดกล่องนี้เพื่อเลือก${kind} แล้วใช้คำสั่งคัดลอกของอุปกรณ์`, 'คัดลอกอัตโนมัติไม่สำเร็จ', () => {
          if (!dialog.open || !field.isConnected) return;
          field.focus();
          field.select();
        });
      }
    };
  }
  function setBusy(value: boolean) {
    busy = value;
    form.setAttribute('aria-busy', String(value));
    for (const control of dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) {
      control.disabled = value && !control.hasAttribute('data-close-shares');
    }
    identifier.disabled = value || delivery.value==='code';
  }
  async function load() {
    const {shares, codes = [], emailAvailable} = await request<{shares: Share[]; codes?: InviteCode[]; emailAvailable?: boolean}>(endpoint);
    if (!dialog.open) return;
    const emailOption = delivery.querySelector<HTMLOptionElement>('option[value="email"]');
    emailOption.disabled = emailAvailable === false;
    emailOption.textContent = emailAvailable === false ? 'ส่งทางอีเมล (ยังไม่เปิดใช้งาน)' : 'ส่งทางอีเมล';
    if (emailOption.disabled && delivery.value === 'email') {
      delivery.value = 'link';
      showDelivery();
    }
    list.innerHTML = shares.length ? `<ul class="share-people">${shares.map(share =>
      `<li><div class="row-text"><b>${esc(share.recipientLabel ?? share.email)}</b><small>${esc(shareStatus(share))}</small></div>
      ${project ? '' : readOnly ? `<small>${share.role === 'edit' ? 'แก้ไขได้' : 'ดูได้'}</small>` : `<select data-share-role data-share-id="${esc(share.id)}" data-current-role="${share.role}" aria-label="สิทธิ์ของ ${esc(share.email)}">${roleOptions(share.role)}</select>`}
      <button type="button" class="text-btn danger" data-remove-share data-share-id="${esc(share.id)}" data-share-email="${esc(share.email)}" aria-label="ถอนสิทธิ์ของ ${esc(share.email)}">ถอนสิทธิ์</button></li>`
    ).join('')}</ul>` : '<p class="form-help">ยังไม่มีผู้รับเชิญ</p>';
    if (codes.length) list.insertAdjacentHTML('beforeend',`<h3>รหัสเชิญที่ยังใช้ได้</h3><ul class="share-people">${codes.map(code=>
      `<li><div class="row-text"><b>${code.role==='edit'?'แก้ไขได้':'ดูได้'}</b><small>หมดอายุ ${shareTime.format(new Date(code.expiresAt))}</small></div>
      <button type="button" class="text-btn danger" data-revoke-code="${esc(code.id)}">ยกเลิกรหัส</button></li>`
    ).join('')}</ul>`);
  }
  async function perform(change?: () => Promise<string>) {
    if (busy) return;
    const focused = document.activeElement as HTMLInputElement | HTMLButtonElement | HTMLSelectElement;
    changing = Boolean(change);
    setBusy(true);
    if (change) setLoadingNotice(dialog, 'กำลังบันทึกข้อมูล…');
    else list.innerHTML = contentSkeleton('กำลังโหลดรายการผู้รับ…', 'list');
    const messages: string[] = [];
    try {
      if (change) messages.push(await change());
      if (dialog.open) {
        if (change) setLoadingNotice(dialog, 'กำลังโหลดรายการผู้รับ…');
        await load();
      }
    } catch (error) {
      if (!dialog.open) return;
      messages.push(error.message);
      if (!list.querySelector('.share-people')) list.innerHTML = '<button type="button" class="text-btn" data-retry-shares>โหลดรายการอีกครั้ง</button>';
    } finally {
      setBusy(false);
      setLoadingNotice(dialog);
      changing = false;
      if (dialog.open && !dialog.contains(document.activeElement)) {
        const shareId = focused?.dataset.shareId;
        const updated = shareId && list.querySelector<HTMLElement>(`[data-share-role][data-share-id="${CSS.escape(shareId)}"]`);
        (updated || (dialog.contains(focused) ? focused : created.querySelector('button') || form.querySelector('input')))?.focus({preventScroll:true});
      }
      if (dialog.open && messages.length) notify(messages.join('\n'));
    }
  }
  dialog.addEventListener('close', close, {once:true});
  dialog.addEventListener('cancel', event => { if (changing) event.preventDefault(); });
  dialog.querySelector('[data-close-shares]').addEventListener('click', () => { if (!changing) close(); });
  dialog.querySelector('[data-legacy-shares]')?.addEventListener('click', () => {
    closeLegacy = openShares(legacyTask, notify, 'task', false, { manageOnly: true }, request);
  });
  delivery.addEventListener('change', () => {
    clearSuggestions();
    showDelivery();
  });
  recipientPreview.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-remove-recipient]');
    if (!button || busy) return;
    removeSelectedRecipient(button.dataset.removeRecipient);
    suggestRecipients();
    identifier.focus();
  });
  identifier.addEventListener('input', suggestRecipients);
  suggestions.addEventListener('click',event=>{
    const option = (event.target as Element).closest<HTMLButtonElement>('[data-recipient-index]');
    if (option) chooseRecipient(Number(option.dataset.recipientIndex));
  });
  identifier.addEventListener('keydown',event=>{
    if (event.key === 'Enter' && delivery.value === 'account' && selectedRecipients.size && identifier.value.trim()) {
      event.preventDefault();
      if (highlighted >= 0) chooseRecipient(highlighted);
      return;
    }
    if (suggestions.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      clearSuggestions();
    } else if (event.key === 'Enter' && highlighted >= 0) {
      event.preventDefault();
      chooseRecipient(highlighted);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlighted = event.key==='ArrowDown' ? (highlighted+1)%matches.length
        : (highlighted<=0 ? matches.length-1 : highlighted-1);
      const options = [...suggestions.querySelectorAll('[role="option"]')];
      options.forEach((option,index)=>option.setAttribute('aria-selected',String(index===highlighted)));
      identifier.setAttribute('aria-activedescendant',options[highlighted].id);
      options[highlighted].scrollIntoView({block:'nearest'});
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (manageOnly) return;
    const data = new FormData(form);
    const recipient = String(data.get('identifier') ?? '').trim();
    const mode = data.get('delivery');
    const role = project || readOnly ? 'view' : data.get('role');
    const recipientIds = mode === 'account' ? [...selectedRecipients.keys()] : [];
    if (recipientIds.length && recipient) {
      identifier.focus();
      notify('เลือกบัญชีจากผลค้นหาหรือล้างช่องค้นหาก่อนส่งคำเชิญ');
      return;
    }
    clearSuggestions();
    void perform(async () => {
      if (recipientIds.length) {
        let sent = 0;
        let firstError = '';
        for (const recipientId of recipientIds) {
          try {
            await request(endpoint,'POST',{recipientId,role,delivery:mode});
            removeSelectedRecipient(recipientId);
            sent++;
          } catch (error) {
            firstError ||= error.message;
          }
        }
        const failed = recipientIds.length - sent;
        return [sent ? `ส่งคำเชิญแล้ว ${sent} คน` : '', failed ? `ส่งคำเชิญไม่สำเร็จ ${failed} คน · ${firstError}` : ''].filter(Boolean).join('\n');
      }
      const {link,code,codeId} = await request<{ok:boolean;link?:string;code?:string;codeId?:string}>(endpoint,'POST',
        {identifier:recipient,role,delivery:mode});
      identifier.value = '';
      if (link) {
        showLink(link,recipient);
        return 'สร้างลิงก์คำเชิญแล้ว';
      } else if (code) {
        lastLinkEmail = undefined;
        lastCodeId = codeId;
        showCreated('รหัสเชิญ',code,'รหัส','ส่งรหัสให้เพื่อนเพื่อกรอกในเมนู ใช้รหัสเชิญ');
        return 'สร้างรหัสเชิญแล้ว';
      }
      return 'ส่งคำเชิญแล้ว';
    });
  });
  list.addEventListener('change', event => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || !select.hasAttribute('data-share-role')) return;
    const {shareId, currentRole} = select.dataset;
    void perform(async () => {
      try {
        await request(`${endpoint}/${encodeURIComponent(shareId)}`, 'PATCH', {role:select.value});
      } catch (error) {
        select.value = currentRole;
        throw error;
      }
      select.dataset.currentRole = select.value;
      return 'อัปเดตสิทธิ์แล้ว';
    });
  });
  list.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (button?.hasAttribute('data-retry-shares')) void perform();
    if (button?.dataset.revokeCode) {
      const id = button.dataset.revokeCode;
      void perform(async () => {
        await request(`${targetPath}/invite-codes/${encodeURIComponent(id)}`,'DELETE');
        if (id === lastCodeId) {
          created.hidden = true;
          created.replaceChildren();
          lastCodeId = undefined;
        }
        return 'ยกเลิกรหัสเชิญแล้ว';
      });
      return;
    }
    if (!button?.hasAttribute('data-remove-share')) return;
    void perform(async () => {
      await request(`${endpoint}/${encodeURIComponent(button.dataset.shareId)}`, 'DELETE');
      button.closest('li')?.remove();
      if (button.dataset.shareEmail.toLowerCase() === lastLinkEmail) {
        created.hidden = true;
        created.replaceChildren();
        lastLinkEmail = undefined;
      }
      return 'ถอนสิทธิ์แล้ว';
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  showDelivery();
  void perform();
  return close;
}
