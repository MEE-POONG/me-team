import { workspaceRoutePath } from '../shared/routes';
import { api, contentSkeleton, esc, icon, setButtonLoading } from './ui';
import type { AppState, Person, Task } from './types';
import { bindPersonPicker, personPicker } from './person-picker';
import type { CollaborationAction as InvitationAction, CollaborationDelivery as Delivery, CollaborationEntry,
  CollaborationInbox as CollaborationQueue, CollaborationRole as Role, CollaborationScopeType as Scope, CollaborationStatus as Status } from '../shared/collaboration';
export type { CollaborationEntry, CollaborationInbox as CollaborationQueue, CollaborationAction as InvitationAction } from '../shared/collaboration';

export const collaborationEndpoint = '/api/collaboration/invitations';
export const collaborationQuery = 'collaboration';
export const googleCollaborationKey = 'meteam-google-collaboration';
const invitationId = /^[a-f0-9-]{36}$/i;
let dialogNumber = 0;

type DeliveryResult = { id: string; status: Status; link?: string; deliveryFailed?: boolean };
type Target = {
  scopeType: Scope; scopeId: string; title: string; roles: Role[];
  sourceProjectId?: string; canShareRead?: boolean; openRead?: () => void; onChange?: () => void;
  teamCandidates?: Person[]; emailAvailable?: () => Promise<boolean>;
};

const scopeLabel = { team: 'ทีม', project: 'โปรเจกต์', task: 'งานหรือการ์ด' } satisfies Record<Scope, string>;
export const roleLabel = (role: Role, scope: Scope) => ({
  member: `เข้าร่วม${scope === 'team' ? 'ทีม' : 'โปรเจกต์'}`, responsible: 'ร่วมรับผิดชอบ',
  helper: scope === 'project' ? 'ผู้ช่วย' : 'ช่วยแก้ไข', manager: 'ผู้ช่วยจัดการโปรเจกต์', advisor: 'ที่ปรึกษา',
})[role];
const statusLabel: Record<Status, string> = {
  pending_review: 'รอหัวหน้าโปรเจกต์ทบทวน', pending_approval: 'รอหัวหน้าทีมอนุมัติ', objected: 'หัวหน้าโปรเจกต์คัดค้าน',
  pending_acceptance: 'รอผู้รับตอบ', accepted: 'ตอบรับแล้ว', declined: 'ผู้รับปฏิเสธ', denied: 'ทีมปฏิเสธ',
  cancelled: 'ยกเลิกแล้ว', revoked: 'ถอนสิทธิ์แล้ว', expired: 'หมดอายุ',
};
const actionLabel: Record<InvitationAction, string> = {
  review: 'ส่งต่อให้ทีมพิจารณา', object: 'คัดค้าน', approve: 'อนุมัติ', override: 'อนุมัติแทน', deny: 'ปฏิเสธคำขอ',
  accept: 'ยอมรับ', decline: 'ปฏิเสธ', cancel: 'ยกเลิกคำเชิญ', revoke: 'ถอนสิทธิ์', resend: 'ส่งอีเมลอีกครั้ง',
};
const requiresReason = new Set<InvitationAction>(['object', 'override']);
const confirmsAction = new Set<InvitationAction>(['object', 'override', 'deny', 'decline', 'cancel', 'revoke']);

export function readCollaborationId(url: URL) {
  const id = url.searchParams.get(collaborationQuery);
  return id && invitationId.test(id) ? id : null;
}

export function collaborationLink(link?: string) {
  if (!link) return null;
  try {
    const url = new URL(link, location.origin);
    return url.origin === location.origin && url.pathname === workspaceRoutePath('shared') && readCollaborationId(url) ? url.href : null;
  } catch { return null; }
}

export function collaborationCount(queue: CollaborationQueue | null) {
  return (queue?.received ?? []).filter(invite => invite.actions.includes('accept')).length
    + (queue?.review ?? []).filter(invite => invite.actions.some(action => ['review', 'object', 'approve', 'override', 'deny'].includes(action))).length;
}

export function taskInvitationTrail(state: AppState, task: Pick<Task, 'workspaceId' | 'projectId' | 'parentId' | 'title'>) {
  const workspace = state.workspaces.find(item => item.id === task.workspaceId);
  const project = state.projects.find(item => item.id === task.projectId);
  const ancestors: string[] = [];
  const visited = new Set<string>();
  let parentId = task.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = state.tasks.find(item => item.id === parentId);
    if (!parent) break;
    ancestors.unshift(parent.title);
    parentId = parent.parentId;
  }
  return [workspace?.name, project?.name, ...ancestors, task.title].filter(Boolean).join(' › ');
}

function entryHtml(invite: CollaborationEntry, owner: 'received' | 'review' | 'sent', linkedId: string | null) {
  const linked = linkedId === invite.id;
  const actions = invite.actions.filter(action => Object.hasOwn(actionLabel, action));
  const link = owner !== 'received' && collaborationLink(invite.link);
  return `<li class="utility-row collaboration-entry${linked ? ' collaboration-linked' : ''}"${linked ? ' data-linked-invitation tabindex="-1"' : ''}>
    <span class="utility-icon upcoming">${icon('user-round-plus', 18)}</span>
    <div class="row-text"><b>${esc(invite.title)}</b>
      <small>${scopeLabel[invite.scopeType]} · ${roleLabel(invite.role, invite.scopeType)}${invite.includeDescendants ? ' · รวมงานย่อย' : ''}</small>
      <small>${statusLabel[invite.status]}${owner === 'received' && invite.inviterName ? ` · จาก ${esc(invite.inviterName)}` : ''}${owner !== 'received' ? ` · ${esc(invite.recipientEmail)}` : ''}</small>
      ${invite.reason ? `<small>${esc(invite.reason)}</small>` : ''}
      ${invite.deliveryFailed ? '<small>ส่งอีเมลไม่สำเร็จ</small>' : ''}</div>
    ${actions.length || link ? `<div class="collaboration-entry-actions">${link ? `<button type="button" class="secondary" data-collaboration-copy="${esc(invite.id)}">${icon('copy', 14)}คัดลอกลิงก์</button>` : ''}${actions.map(action =>
      `<button type="button" class="${['accept', 'approve', 'review'].includes(action) ? 'primary' : 'secondary'}" data-collaboration-action="${action}" data-invitation-id="${esc(invite.id)}" aria-label="${esc(`${actionLabel[action]} · ${invite.title}`)}">${actionLabel[action]}</button>`).join('')}</div>` : ''}</li>`;
}

export function renderCollaborationQueue(queue: CollaborationQueue | null, failed: boolean, linkedId: string | null) {
  if (!queue && !failed) return contentSkeleton('กำลังโหลดคำเชิญร่วมงาน…', 'list');
  const error = failed ? '<div class="collaboration-feedback"><p class="form-help" role="status">โหลดคำเชิญร่วมงานไม่ได้</p><button type="button" class="secondary" data-collaboration-retry>ลองอีกครั้ง</button></div>' : '';
  if (!queue) return error;
  const receivedIds = new Set(queue.received.map(invite => invite.id));
  const review = queue.review.filter(invite => !receivedIds.has(invite.id));
  const visibleIds = new Set([...receivedIds, ...review.map(invite => invite.id)]);
  const sent = queue.sent.filter(invite => !visibleIds.has(invite.id));
  const pending = review.filter(invite => invite.status !== 'accepted');
  const active = review.filter(invite => invite.status === 'accepted');
  const list = (entries: CollaborationEntry[], name: 'received' | 'review' | 'sent') =>
    `<ul class="utility-list collaboration-list">${entries.map(invite => entryHtml(invite, name, linkedId)).join('')}</ul>`;
  const foundLink = !linkedId || [...queue.received, ...queue.sent, ...queue.review].some(invite => invite.id === linkedId);
  const collapsed = (title: string, entries: CollaborationEntry[], name: 'review' | 'sent') => entries.length ?
    `<details class="shared-invitations collaboration-${name}"${entries.some(invite => invite.id === linkedId) ? ' open' : ''}><summary>${title} <span class="task-total">${entries.length}</span></summary>${list(entries, name)}</details>` : '';
  return `${error}${foundLink ? '' : '<p class="form-help collaboration-feedback" role="status">ไม่พบคำเชิญจากลิงก์นี้ในบัญชีที่เข้าสู่ระบบ</p>'}
    <section class="shared-invitations" aria-labelledby="collaboration-received"><h2 id="collaboration-received" tabindex="-1">คำเชิญของฉัน</h2>
      ${queue.received.length ? list(queue.received, 'received') : '<p class="form-help">ยังไม่มีคำเชิญร่วมงาน</p>'}</section>
    ${pending.length ? `<section class="shared-invitations" aria-labelledby="collaboration-review"><h2 id="collaboration-review" tabindex="-1">คำขอที่ต้องพิจารณา</h2>${list(pending, 'review')}</section>` : ''}
    ${collapsed('คำเชิญที่ส่งแล้ว', sent, 'sent')}${collapsed('สิทธิ์ร่วมงานที่ใช้งานอยู่', active, 'review')}`;
}

function dialogFor(title: string) {
  const dialog = document.createElement('dialog');
  const titleId = `collaboration-title-${++dialogNumber}`;
  dialog.className = 'app-dialog task-shares-dialog collaboration-dialog';
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `<header class="dialog-head"><h2 id="${titleId}">${esc(title)}</h2><button type="button" class="icon-btn" aria-label="ปิด" data-collaboration-close>${icon('x', 18)}</button></header><div class="dialog-body"></div>`;
  const close = () => { if (dialog.open) dialog.close(); dialog.remove(); };
  dialog.querySelector('[data-collaboration-close]').addEventListener('click', close);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  return { dialog, close, body: dialog.querySelector<HTMLElement>('.dialog-body') };
}

export function mountCollaborationForm(body: HTMLElement, target: Target) {
  const { scopeType, scopeId, sourceProjectId, roles } = target;
  body.innerHTML = `<p class="share-task-title collaboration-trail">${esc(target.title)}</p>
    <form class="project-share-invite-form share-invite-form" data-collaboration-form>
      ${target.teamCandidates?.length ? personPicker('ค้นหาสมาชิกทีม หรือพิมพ์อีเมลหรือชื่อผู้ใช้', true) :
        '<label class="field">อีเมลหรือชื่อผู้ใช้<input name="identifier" required maxlength="254" autocomplete="off" autocapitalize="none" spellcheck="false"></label>'}
      ${roles.length === 1 ? `<input type="hidden" name="role" value="${roles[0]}"><p class="form-help">บทบาท · ${roleLabel(roles[0], scopeType)}</p>` :
        `<label class="field">บทบาท<select name="role">${roles.map(role => `<option value="${role}">${roleLabel(role, scopeType)}</option>`).join('')}</select></label>`}
      ${scopeType === 'task' ? '<label class="collaboration-checkbox"><input type="checkbox" name="includeDescendants">รวมงานย่อยในขอบเขตคำเชิญ</label>' : ''}
      <label class="field">วิธีส่ง<select name="delivery"><option value="account">คำเชิญใน MeTeam</option><option value="link">สร้างลิงก์เพื่อส่งเอง</option><option value="email" disabled>ส่งทางอีเมล</option></select></label>
      <p class="form-help">ผู้รับต้องใช้บัญชีที่ได้รับคำเชิญ หากเชิญคนนอกด้วยอีเมล ผู้รับต้องยืนยันอีเมลนี้ก่อนตอบรับ</p>
      <button class="primary" type="submit">${icon('user-round-plus', 16)}${scopeType === 'team' && sourceProjectId ? 'ส่งคำขอ' : 'ส่งคำเชิญ'}</button>
    </form>
    <p class="form-help collaboration-feedback" data-invite-result role="status"></p><p class="collaboration-error" data-invite-error role="alert"></p>
    <div class="share-created" data-invite-link hidden></div>
    ${target.canShareRead && target.openRead ? '<div class="dialog-actions"><button type="button" class="text-btn" data-open-view-share>แชร์ให้อ่าน</button></div>' : ''}`;
  const form = body.querySelector<HTMLFormElement>('form');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const result = body.querySelector<HTMLElement>('[data-invite-result]');
  const error = body.querySelector<HTMLElement>('[data-invite-error]');
  const linkHost = body.querySelector<HTMLElement>('[data-invite-link]');
  const picker = form.querySelector<HTMLElement>('[data-person-picker]');
  const search = picker ? bindPersonPicker(picker, target.teamCandidates, true) : undefined;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = new FormData(form);
    const delivery = data.get('delivery') as Delivery;
    const identifier = String(data.get('identifier') ?? '').trim();
    const recipientId = String(data.get('recipientId') ?? '');
    if (!identifier) return form.querySelector('input').focus();
    const role = data.get('role') as Role;
    result.textContent = '';
    error.textContent = '';
    linkHost.hidden = true;
    setButtonLoading(submit, true);
    try {
      const saved = await api<DeliveryResult>(collaborationEndpoint, 'POST', {
        scopeType, scopeId, sourceProjectId, role, ...(recipientId ? {recipientId} : {identifier}), delivery,
        includeDescendants: data.has('includeDescendants'),
      });
      target.onChange?.();
      if (!body.isConnected) return;
      result.textContent = saved.id ? statusLabel[saved.status] : scopeType === 'team' ? 'ผู้รับเป็นสมาชิกทีมอยู่แล้ว' : 'ผู้รับมีสิทธิ์นี้อยู่แล้ว';
      if (saved.id) {
        if (search) search.reset();
        else form.querySelector<HTMLInputElement>('[name="identifier"]').value = '';
      }
      if (saved.deliveryFailed) error.textContent = 'บันทึกคำเชิญแล้ว ส่งอีเมลอีกครั้งได้จากรายการคำเชิญที่ส่ง';
      if (saved.link) {
        const url = collaborationLink(saved.link);
        if (!url) {
          error.textContent = 'บันทึกคำเชิญแล้ว แต่ลิงก์คำเชิญไม่ถูกต้อง';
        } else {
          linkHost.hidden = false;
          linkHost.innerHTML = `<label class="field">ลิงก์คำเชิญ<input value="${esc(url)}" readonly></label><button class="secondary" type="button">${icon('copy', 16)}คัดลอกลิงก์</button>`;
          const linkInput = linkHost.querySelector('input');
          linkHost.querySelector('button').onclick = async () => {
            try { await navigator.clipboard.writeText(url); result.textContent = 'คัดลอกลิงก์แล้ว'; }
            catch { linkInput.focus(); linkInput.select(); result.textContent = 'เลือกลิงก์แล้ว ใช้คำสั่งคัดลอกของอุปกรณ์'; }
          };
        }
      }
    } catch (failure) {
      error.textContent = failure.message;
    } finally { setButtonLoading(submit, false); }
  });
  body.querySelector('[data-open-view-share]')?.addEventListener('click', () => target.openRead?.());
  const availability = target.emailAvailable ?? (() => api<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable));
  void availability().then(enabled => {
    form.querySelector<HTMLOptionElement>('option[value="email"]').disabled = !enabled;
  }).catch(() => {});
}

export function openCollaborationInvite(target: Target) {
  const { scopeType, sourceProjectId } = target;
  const { dialog, close, body } = dialogFor(scopeType === 'team' ? (sourceProjectId ? 'ขอเชิญเข้าทีม' : 'เชิญเข้าทีม') : 'เชิญร่วมงาน');
  mountCollaborationForm(body, { ...target, openRead: target.openRead && (() => { close(); target.openRead?.(); }) });
  body.querySelector<HTMLElement>('[name="identifier"]')?.setAttribute('autofocus', '');
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

export function confirmInvitationAction(invite: CollaborationEntry, action: InvitationAction): Promise<string | null> {
  if (!confirmsAction.has(action)) return Promise.resolve('');
  const { dialog, close, body } = dialogFor(actionLabel[action]);
  const reason = requiresReason.has(action);
  body.innerHTML = `<p class="share-task-title">${esc(invite.title)}</p><form>
    ${reason ? '<label class="field">เหตุผล<textarea name="reason" required maxlength="500" autofocus></textarea></label>' : ''}
    <div class="form-footer"><button class="secondary" type="button" data-cancel${reason ? '' : ' autofocus'}>กลับ</button><button class="primary" type="submit">${actionLabel[action]}</button></div></form>`;
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(null), { once: true });
    body.querySelector('[data-cancel]').addEventListener('click', close);
    body.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const field = body.querySelector('textarea');
      const value = field?.value.trim() ?? '';
      if (reason && !value) { field.focus(); return; }
      resolve(value);
      close();
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
