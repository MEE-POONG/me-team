import { api, esc, icon } from './ui';
import type { Task } from './types';

type ShareRole = 'view' | 'edit';
type Share = { id: string; email: string; role: ShareRole; status: 'pending' | 'accepted'; expiresAt?: string };
const shareTime = new Intl.DateTimeFormat('th-TH', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Bangkok'});
const roleOptions = (role: ShareRole) => `<option value="view"${role === 'view' ? ' selected' : ''}>ดูได้</option><option value="edit"${role === 'edit' ? ' selected' : ''}>แก้ไขได้</option>`;

export function readTaskInvite(): string | null {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('task-invite')) return null;
  const token = params.get('task-invite');
  history.replaceState(history.state, '', location.pathname + location.search);
  return /^[a-f0-9]{64}$/.test(token ?? '') ? token : '';
}

function shareStatus(share: Share) {
  if (share.status === 'accepted') return 'รับคำเชิญแล้ว';
  const expiration = Date.parse(share.expiresAt ?? '');
  if (!Number.isFinite(expiration)) return 'รอรับคำเชิญ';
  return expiration <= Date.now() ? 'คำเชิญหมดอายุ' : `รอรับคำเชิญ · ถึง ${shareTime.format(expiration)}`;
}

export function openTaskShares(task: Pick<Task, 'id' | 'title'>, toast: (message: string) => void): () => void {
  const dialog = document.createElement('dialog');
  const endpoint = `/api/tasks/${encodeURIComponent(task.id)}/shares`;
  let busy = false;
  let changing = false;
  let lastLinkEmail: string | undefined;
  dialog.className = 'app-dialog task-shares-dialog';
  dialog.setAttribute('aria-labelledby', 'task-shares-title');
  dialog.innerHTML = `<header class="dialog-head"><h2 id="task-shares-title">แชร์งาน</h2><button type="button" class="icon-btn" aria-label="ปิด" data-close-shares>${icon('x',18)}</button></header>
    <div class="dialog-body"><p class="share-task-title">${esc(task.title)}</p>
    <p class="form-help">ผู้รับจะเข้าถึงงานนี้และงานย่อยตามสิทธิ์ที่เลือก</p>
    <form class="share-invite-form"><label class="field">อีเมลผู้รับเชิญ<input name="email" type="email" autocomplete="email" maxlength="254" required autofocus></label>
    <label class="field">สิทธิ์<select name="role">${roleOptions('view')}</select></label>
    <label class="field">วิธีเชิญ<select name="delivery"><option value="link">สร้างลิงก์เพื่อส่งเอง</option><option value="email">ส่งทางอีเมล</option></select></label>
    <p class="form-help" data-delivery-help></p><button class="primary" type="submit" data-invite-submit></button></form>
    <p class="form-error" data-share-error role="alert" hidden></p>
    <div class="share-created" data-share-created hidden></div>
    <section class="share-access"><h3>ผู้ที่ได้รับสิทธิ์</h3><div data-share-list aria-live="polite"></div></section></div>`;
  const list = dialog.querySelector<HTMLElement>('[data-share-list]');
  const form = dialog.querySelector<HTMLFormElement>('form');
  const errorBox = dialog.querySelector<HTMLElement>('[data-share-error]');
  const delivery = form.querySelector<HTMLSelectElement>('[name="delivery"]');
  const submit = form.querySelector<HTMLButtonElement>('[data-invite-submit]');
  const created = dialog.querySelector<HTMLElement>('[data-share-created]');
  const close = () => { if (dialog.open) dialog.close(); dialog.remove(); };
  function showDelivery() {
    const byEmail = delivery.value === 'email';
    form.querySelector<HTMLElement>('[data-delivery-help]').textContent = byEmail
      ? 'ผู้รับใช้ลิงก์จากอีเมลเพื่อรับคำเชิญหลังเข้าสู่ระบบหรือสมัครสมาชิก'
      : 'ผู้รับต้องมีบัญชี MeTeam ที่ใช้อีเมลนี้อยู่แล้ว';
    submit.innerHTML = byEmail ? `${icon('mail',16)}ส่งคำเชิญ` : `${icon('link',16)}สร้างลิงก์`;
  }
  function showLink(link: string, email: string) {
    const url = new URL(link, location.origin);
    const token = new URLSearchParams(url.hash.slice(1)).get('task-invite');
    if (url.origin !== location.origin || !/^[a-f0-9]{64}$/.test(token ?? '')) {
      throw new Error('ลิงก์คำเชิญที่ได้รับไม่ถูกต้อง');
    }
    lastLinkEmail = email.toLowerCase();
    created.hidden = false;
    created.innerHTML = `<label class="field">ลิงก์สำหรับ ${esc(email)}<input aria-describedby="share-link-help" value="${esc(url.href)}" readonly></label>
      <button type="button" class="secondary">${icon('copy',16)}คัดลอกลิงก์</button>
      <p class="form-help" id="share-link-help" role="status">คัดลอกก่อนปิดหน้าต่าง แล้วส่งให้ผู้รับที่ระบุ</p>`;
    const field = created.querySelector('input');
    created.querySelector('button').onclick = async () => {
      const help = created.querySelector<HTMLElement>('[role="status"]');
      try {
        await navigator.clipboard.writeText(url.href);
        help.textContent = 'คัดลอกลิงก์แล้ว';
      } catch {
        field.focus();
        field.select();
        help.textContent = 'เลือกลิงก์ไว้แล้ว ใช้คำสั่งคัดลอกของอุปกรณ์';
      }
    };
  }
  function showError(message: string) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }
  function setBusy(value: boolean) {
    busy = value;
    dialog.setAttribute('aria-busy', String(value));
    for (const control of dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) {
      control.disabled = value && !control.hasAttribute('data-close-shares');
    }
  }
  async function load() {
    const {shares, emailAvailable} = await api<{shares: Share[]; emailAvailable?: boolean}>(endpoint);
    if (!dialog.open) return;
    const emailOption = delivery.querySelector<HTMLOptionElement>('option[value="email"]');
    emailOption.disabled = emailAvailable === false;
    emailOption.textContent = emailAvailable === false ? 'ส่งทางอีเมล (ยังไม่เปิดใช้งาน)' : 'ส่งทางอีเมล';
    if (emailOption.disabled && delivery.value === 'email') {
      delivery.value = 'link';
      showDelivery();
    }
    list.innerHTML = shares.length ? `<ul class="share-people">${shares.map(share =>
      `<li><div class="row-text"><b>${esc(share.email)}</b><small>${esc(shareStatus(share))}</small></div>
      <select data-share-role data-share-id="${esc(share.id)}" data-current-role="${share.role}" aria-label="สิทธิ์ของ ${esc(share.email)}">${roleOptions(share.role)}</select>
      <button type="button" class="text-btn danger" data-remove-share data-share-id="${esc(share.id)}" data-share-email="${esc(share.email)}" aria-label="ถอนสิทธิ์ของ ${esc(share.email)}">ถอนสิทธิ์</button></li>`
    ).join('')}</ul>` : '<p class="form-help">ยังไม่มีผู้รับเชิญ</p>';
  }
  async function perform(change?: () => Promise<void>) {
    if (busy) return;
    const focused = document.activeElement as HTMLInputElement | HTMLButtonElement | HTMLSelectElement;
    changing = Boolean(change);
    setBusy(true);
    showError('');
    try {
      if (change) await change();
      if (dialog.open) await load();
    } catch (error) {
      if (!dialog.open) return;
      showError(error.message);
      if (!list.querySelector('.share-people')) list.innerHTML = '<button type="button" class="text-btn" data-retry-shares>โหลดรายการอีกครั้ง</button>';
    } finally {
      setBusy(false);
      changing = false;
      if (dialog.open && !dialog.contains(document.activeElement)) {
        const shareId = focused?.dataset.shareId;
        const updated = shareId && list.querySelector<HTMLElement>(`[data-share-role][data-share-id="${CSS.escape(shareId)}"]`);
        (updated || (dialog.contains(focused) ? focused : created.querySelector('button') || form.querySelector('input')))?.focus({preventScroll:true});
      }
    }
  }
  dialog.addEventListener('close', close, {once:true});
  dialog.addEventListener('cancel', event => { if (changing) event.preventDefault(); });
  dialog.querySelector('[data-close-shares]').addEventListener('click', () => { if (!changing) close(); });
  delivery.addEventListener('change', showDelivery);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    void perform(async () => {
      const email = String(data.get('email') ?? '').trim();
      const {link} = await api<{ok: boolean; link?: string}>(endpoint, 'POST', {email, role:data.get('role'), delivery:data.get('delivery')});
      form.querySelector('input').value = '';
      if (link) {
        showLink(link,email);
        toast('สร้างลิงก์คำเชิญแล้ว');
      } else toast('ส่งคำเชิญแล้ว');
    });
  });
  list.addEventListener('change', event => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || !select.hasAttribute('data-share-role')) return;
    const {shareId, currentRole} = select.dataset;
    void perform(async () => {
      try {
        await api(`${endpoint}/${encodeURIComponent(shareId)}`, 'PATCH', {role:select.value});
      } catch (error) {
        select.value = currentRole;
        throw error;
      }
      select.dataset.currentRole = select.value;
      toast('อัปเดตสิทธิ์แล้ว');
    });
  });
  list.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (button?.hasAttribute('data-retry-shares')) void perform();
    if (!button?.hasAttribute('data-remove-share')) return;
    void perform(async () => {
      await api(`${endpoint}/${encodeURIComponent(button.dataset.shareId)}`, 'DELETE');
      button.closest('li')?.remove();
      if (button.dataset.shareEmail.toLowerCase() === lastLinkEmail) {
        created.hidden = true;
        created.replaceChildren();
        lastLinkEmail = undefined;
      }
      toast('ถอนสิทธิ์แล้ว');
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  showDelivery();
  void perform();
  return close;
}
