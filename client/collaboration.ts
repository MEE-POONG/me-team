import { workspaceRoutePath } from '../shared/routes';
import { projectAssistRoleConflictCode, readCollaborationId } from '../shared/collaboration';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account';
import { apiForAccount, apiJson, contentSkeleton, createRequestId, esc, icon, setButtonLoading } from './ui';
import type { AppState, Person, Task } from './types';
import { bindPersonPicker, personPicker } from './person-picker';
import type { CollaborationAction as InvitationAction, CollaborationDelivery as Delivery, CollaborationEmailFeedback, CollaborationEntry,
  CollaborationInbox as CollaborationQueue, CollaborationRole as Role, CollaborationScopeType as Scope, CollaborationStatus as Status,
  ProjectInvitationCandidates } from '../shared/collaboration';
export type { CollaborationEmailFeedback, CollaborationEntry, CollaborationInbox as CollaborationQueue, CollaborationAction as InvitationAction } from '../shared/collaboration';
export { collaborationQuery, readCollaborationId } from '../shared/collaboration';

export const collaborationEndpoint = '/api/collaboration/invitations';
export const googleCollaborationKey = 'meteam-google-collaboration';
let dialogNumber = 0;

type DeliveryResult = CollaborationEmailFeedback & { id: string; status: Status; link?: string };
type Target = {
  senderId: string; scopeType: Scope; scopeId: string; title: string; roles: Role[]; section?: 'guests';
  sourceProjectId?: string; canShareRead?: boolean; openRead?: () => void; onChange?: () => void;
  requiresOwnerApproval?: boolean; searchTeamRecipients?: boolean;
  teamPeople?: () => Person[]; loadTeamCandidates?: () => Promise<ProjectInvitationCandidates>; emailAvailable?: () => Promise<boolean>;
  projectJoinLink?: boolean;
  helperSearchWorkspaceId?: string;
  onAssistRoleConflict?: () => void;
  onAccountChanged?: () => void;
};
type InvitationDraft = { identifier: string; recipientId: string; role: Role; delivery: Delivery; includeDescendants: boolean; expectedRecipientId?:string };
type PendingInvitation = { requestId: string; draft: InvitationDraft; startedAt: number };
const pendingInvitationPrefix = 'meteam-pending-invitation:';
const draftLifetime = 24 * 60 * 60 * 1000;

function readPendingInvitation(key: string, roles: Role[]): PendingInvitation | undefined {
  try {
    const item = JSON.parse(sessionStorage.getItem(key) ?? 'null') as PendingInvitation | null;
    if (!item) return;
    const { draft } = item;
    if (typeof item.requestId === 'string' && /^[a-f0-9]{32}$/.test(item.requestId)
      && Number.isFinite(item.startedAt) && Date.now() - item.startedAt < draftLifetime
      && typeof draft?.identifier === 'string' && draft.identifier.length > 0 && draft.identifier.length <= 254
      && typeof draft.recipientId === 'string' && draft.recipientId.length <= 100 && roles.includes(draft.role)
      && (draft.expectedRecipientId === undefined || typeof draft.expectedRecipientId === 'string' && draft.expectedRecipientId.length > 0 && draft.expectedRecipientId.length <= 100)
      && ['account','link','email'].includes(draft.delivery) && typeof draft.includeDescendants === 'boolean') return item;
    sessionStorage.removeItem(key);
  } catch { /* The form also works when session storage is unavailable. */ }
}

function writePendingInvitation(key: string, pending: PendingInvitation) {
  try { sessionStorage.setItem(key, JSON.stringify(pending)); } catch { /* Retain the in-memory draft. */ }
}

function clearPendingInvitation(key: string, requestId: string) {
  try {
    if (JSON.parse(sessionStorage.getItem(key) ?? 'null')?.requestId === requestId) sessionStorage.removeItem(key);
  } catch { /* A storage failure must not change the submission result. */ }
}

export function clearInvitationDrafts(senderId: string) {
  try {
    const prefix = pendingInvitationPrefix + senderId + ':';
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch { /* Continue signing out when storage is unavailable. */ }
}

const scopeLabel = { team: 'ทีม', project: 'โปรเจกต์', task: 'งานหรือการ์ด' } satisfies Record<Scope, string>;
export const roleLabel = (role: Role, scope: Scope) => ({
  member: scope === 'team' ? 'เข้าร่วมทีม' : 'ผู้เยี่ยมชม', responsible: scope === 'project' ? 'ผู้ร่วมรับผิดชอบ' : 'ร่วมรับผิดชอบ',
  helper: scope === 'project' ? 'ผู้ช่วย' : 'ช่วยแก้ไข', manager: 'ผู้ช่วยจัดการโปรเจกต์', advisor: 'ที่ปรึกษา',
})[role];
const statusLabel: Record<Status, string> = {
  pending_review: 'รอหัวหน้าโปรเจกต์ทบทวน', pending_approval: 'รอหัวหน้าทีมอนุมัติ', objected: 'หัวหน้าโปรเจกต์คัดค้าน',
  pending_acceptance: 'รอผู้รับตอบ', accepted: 'ตอบรับแล้ว', declined: 'ผู้รับปฏิเสธ', denied: 'ทีมปฏิเสธ',
  cancelled: 'ยกเลิกแล้ว', revoked: 'ถอนสิทธิ์แล้ว', expired: 'หมดอายุ',
};
export function invitationStatus(status: Status, requiresOwnerApproval?: boolean) {
  if (requiresOwnerApproval && status === 'pending_approval') return 'รอเจ้าของทีมอนุมัติ';
  if (requiresOwnerApproval && status === 'denied') return 'เจ้าของทีมปฏิเสธคำขอ';
  return statusLabel[status];
}
const actionLabel: Record<InvitationAction, string> = {
  review: 'ส่งต่อให้ทีมพิจารณา', object: 'คัดค้าน', approve: 'อนุมัติ', override: 'อนุมัติแทน', deny: 'ปฏิเสธคำขอ',
  accept: 'ยอมรับ', decline: 'ปฏิเสธ', cancel: 'ยกเลิกคำเชิญ', revoke: 'ถอนสิทธิ์', resend: 'ส่งอีเมลอีกครั้ง',
};
const requiresReason = new Set<InvitationAction>(['object', 'override']);
const confirmsAction = new Set<InvitationAction>(['object', 'override', 'deny', 'decline', 'cancel', 'revoke']);

export function invitationEmailMessage(feedback: CollaborationEmailFeedback) {
  if (feedback.deliveryUnconfirmed) return 'ยังยืนยันผลการส่งอีเมลไม่ได้';
  if (feedback.deliveryFailed) return 'ส่งอีเมลไม่สำเร็จ';
  if (feedback.deliveryPending) return 'กำลังรอผลการส่งอีเมล';
  return '';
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
  const emailMessage = owner !== 'received' && invitationEmailMessage(invite);
  return `<li class="utility-row collaboration-entry${linked ? ' collaboration-linked' : ''}"${linked ? ' data-linked-invitation tabindex="-1"' : ''}>
    <span class="utility-icon upcoming">${icon('user-round-plus', 18)}</span>
    <div class="row-text"><b>${esc(invite.title)}</b>
      <small>${scopeLabel[invite.scopeType]} · ${roleLabel(invite.role, invite.scopeType)}${invite.includeDescendants ? ' · รวมงานย่อย' : ''}</small>
      <small>${invitationStatus(invite.status,invite.requiresOwnerApproval)}${owner === 'received' && invite.inviterName ? ` · จาก ${esc(invite.inviterName)}` : ''}${owner !== 'received' ? ` · ${esc(invite.recipientEmail)}` : ''}</small>
      ${invite.reason ? `<small>${esc(invite.reason)}</small>` : ''}
      ${emailMessage ? `<small>${emailMessage}</small>` : ''}</div>
    ${actions.length || link ? `<div class="collaboration-entry-actions">${link ? `<button type="button" class="secondary" data-collaboration-copy="${esc(invite.id)}">${icon('copy', 14)}คัดลอกลิงก์</button>` : ''}${actions.map(action =>
      `<button type="button" class="${['accept', 'approve', 'review'].includes(action) ? 'primary' : 'secondary'}" data-collaboration-action="${action}" data-invitation-id="${esc(invite.id)}" aria-label="${esc(`${actionLabel[action]} · ${invite.title}`)}">${actionLabel[action]}</button>`).join('')}</div>` : ''}</li>`;
}

export function renderCollaborationQueue(queue: CollaborationQueue | null, failed: boolean, linkedId: string | null, loadingLink = false) {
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
  const linkStatus = foundLink || failed ? '' : loadingLink ? contentSkeleton('กำลังค้นหาคำเชิญจากลิงก์…','text')
    : '<p class="form-help collaboration-feedback" role="status">ไม่พบคำเชิญจากลิงก์นี้ในบัญชีที่เข้าสู่ระบบ</p>';
  return `${error}${linkStatus}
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
  const requestingTeamInvite = scopeType === 'team' && Boolean(sourceProjectId || target.requiresOwnerApproval);
  const searchableRecipients = target.searchTeamRecipients || Boolean(target.helperSearchWorkspaceId);
  const request = apiForAccount(target.senderId);
  const key = pendingInvitationPrefix + target.senderId + ':' + JSON.stringify([scopeType, scopeId, sourceProjectId, target.section]);
  let pending = readPendingInvitation(key, roles);
  body.innerHTML = `<p class="share-task-title collaboration-trail">${esc(target.title)}</p>
    <form class="project-share-invite-form share-invite-form" data-collaboration-form>
      ${target.projectJoinLink ? `<div class="project-invite-modes" role="group" aria-label="วิธีเชิญ">
        <button type="button" class="secondary" data-project-invite-mode="account" aria-pressed="true">ค้นหาชื่อเพื่อเชิญ</button>
        <button type="button" class="secondary" data-project-invite-mode="link" aria-pressed="false">สร้างลิงก์เข้าร่วม</button>
      </div>` : ''}
      <div data-invite-recipient>${searchableRecipients ? personPicker('อีเมลหรือชื่อผู้ใช้', true) :
        target.loadTeamCandidates || pending?.draft.recipientId ? personPicker('ค้นหาสมาชิกทีม หรือพิมพ์อีเมลหรือชื่อผู้ใช้', true) :
        '<label class="field">อีเมลหรือชื่อผู้ใช้<input name="identifier" required maxlength="254" autocomplete="off" autocapitalize="none" spellcheck="false"></label>'}
      ${target.loadTeamCandidates || searchableRecipients ? '<div data-invite-candidates hidden></div>' : ''}</div>
      ${roles.length === 1 ? `<input type="hidden" name="role" value="${roles[0]}"><p class="form-help">บทบาท · ${roleLabel(roles[0], scopeType)}</p>` :
        `<label class="field">บทบาท<select name="role">${roles.map(role => `<option value="${role}">${roleLabel(role, scopeType)}</option>`).join('')}</select></label>`}
      ${scopeType === 'task' ? '<label class="collaboration-checkbox"><input type="checkbox" name="includeDescendants">รวมงานย่อยในขอบเขตคำเชิญ</label>' : ''}
      ${target.projectJoinLink ? '<p class="form-help" data-project-invite-help>ผู้รับจะได้รับคำเชิญใน MeTeam และอีเมลโดยอัตโนมัติ</p>' : `
        <label class="field">วิธีส่ง<select name="delivery"><option value="account">คำเชิญใน MeTeam</option><option value="link">สร้างลิงก์เพื่อส่งเอง</option><option value="email" disabled>ส่งทางอีเมล</option></select></label>
        <p class="form-help">ผู้รับต้องใช้บัญชีที่ได้รับคำเชิญ หากเชิญคนนอกด้วยอีเมล ผู้รับต้องยืนยันอีเมลนี้ก่อนตอบรับ</p>`}
      ${target.requiresOwnerApproval ? '<p class="form-help">เจ้าของทีมต้องอนุมัติก่อนผู้รับจะเห็นคำเชิญ</p>' : ''}
      <button class="primary" type="submit">${icon('user-round-plus', 16)}${requestingTeamInvite ? 'ส่งคำขอ' : 'ส่งคำเชิญ'}</button>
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
  const search = picker ? bindPersonPicker(picker, [], true,searchableRecipients) : undefined;
  const identifierInput = form.querySelector<HTMLInputElement>('[name="identifier"]');
  const recipientInput = form.querySelector<HTMLInputElement>('[name="recipientId"]');
  const roleInput = form.querySelector<HTMLSelectElement | HTMLInputElement>('[name="role"]');
  const deliveryInput = form.querySelector<HTMLSelectElement>('[name="delivery"]');
  const descendantsInput = form.querySelector<HTMLInputElement>('[name="includeDescendants"]');
  const candidatesHost = form.querySelector<HTMLElement>('[data-invite-candidates]');
  let creatingJoinLink = false;
  let candidates: ProjectInvitationCandidates | undefined;
  let candidateVersion = 0;
  let selectionRequired = false;
  let recipientNeedsReview:string | undefined;
  const teamIdentifiers = new Map<string,string>();
  function draftFromForm(): InvitationDraft {
    const selected = recipientInput?.value ?? '';
    const teamIdentifier = teamIdentifiers.get(selected);
    return {identifier:teamIdentifier ?? identifierInput.value.trim(), recipientId:searchableRecipients ? '' : selected,
      role:roleInput.value as Role, delivery:(deliveryInput?.value ?? 'account') as Delivery, includeDescendants:Boolean(descendantsInput?.checked),
      ...(teamIdentifier ? {expectedRecipientId:selected} : {})};
  }
  if (pending) {
    const { draft } = pending;
    identifierInput.value = draft.identifier;
    if (recipientInput) {
      if (searchableRecipients && draft.expectedRecipientId) {
        recipientInput.value = draft.expectedRecipientId;
        teamIdentifiers.set(draft.expectedRecipientId,draft.identifier);
      } else if (!target.helperSearchWorkspaceId) recipientInput.value = draft.recipientId;
    }
    roleInput.value = draft.role;
    if (deliveryInput) deliveryInput.value = draft.delivery;
    if (descendantsInput) descendantsInput.checked = draft.includeDescendants;
    result.textContent = 'คำเชิญครั้งก่อนยังรอตรวจผล กดส่งอีกครั้งเพื่อใช้คำขอเดิม';
  }
  function editedDraft() {
    if (recipientNeedsReview && (recipientInput?.value || identifierInput.value.trim() !== recipientNeedsReview)) {
      recipientNeedsReview = undefined;
      error.textContent = '';
    }
    if (selectionRequired) {
      selectionRequired = false;
      error.textContent = '';
    }
    if (pending && JSON.stringify(pending.draft) !== JSON.stringify(draftFromForm())) {
      result.textContent = '';
      error.textContent = '';
    }
  }
  form.addEventListener('input', editedDraft);
  form.addEventListener('change', editedDraft);
  if (searchableRecipients) {
    const endpoint = `/api/workspaces/${encodeURIComponent(target.helperSearchWorkspaceId ?? scopeId)}/invite-recipients`;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    function stopSearch() {
      window.clearTimeout(timer);
      controller?.abort();
    }
    body.closest('dialog')?.addEventListener('close',stopSearch,{once:true});
    identifierInput.addEventListener('input', () => {
      stopSearch();
      teamIdentifiers.clear();
      search.setPeople([]);
      candidatesHost.hidden = true;
      candidatesHost.replaceChildren();
      const query = identifierInput.value.trim();
      const searchingEmail = !query.startsWith('@') && query.includes('@');
      if (searchingEmail ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(query) : query.replace(/^@/,'').length < 2) return;
      const current = controller = new AbortController();
      const isCurrent = () => form.isConnected && !current.signal.aborted && identifierInput.value.trim() === query;
      timer = window.setTimeout(async () => {
        if (!isCurrent()) return;
        const params = new URLSearchParams({q:query});
        if (target.helperSearchWorkspaceId) params.set('projectId',scopeId);
        candidatesHost.hidden = false;
        candidatesHost.innerHTML = contentSkeleton('กำลังค้นหาบัญชี…','text');
        try {
          const response = await fetch(`${endpoint}?${params}`,{credentials:'same-origin',cache:'no-store',signal:current.signal,
            headers:{[expectedAccountHeader]:target.senderId}});
          const {recipients} = await apiJson<{recipients:(Person & {username?:string;emailHint?:string;hasImage:boolean})[]}>(response);
          if (!isCurrent()) return;
          const people = recipients.flatMap(person => {
            const identifier = searchingEmail ? query : person.username && `@${person.username}`;
            if (!identifier) return [];
            teamIdentifiers.set(person.id,identifier);
            return [{...person,suggestionImageUrl:person.hasImage ? `${endpoint}/${encodeURIComponent(person.id)}/image?${params}` : undefined}];
          });
          candidatesHost.hidden = people.length > 0;
          candidatesHost.innerHTML = people.length ? '' : '<p class="form-help" role="status">ไม่พบบัญชีที่เชิญได้จากผลค้นหา</p>';
          search.setPeople(people);
        } catch (failure) {
          if (!isCurrent()) return;
          if (failure.status === 401 || failure.code === expectedAccountConflictCode) { target.onAccountChanged?.(); return; }
          candidatesHost.innerHTML = '<p class="form-help" role="status">ค้นหาบัญชีไม่ได้ สามารถระบุอีเมลเต็มหรือชื่อผู้ใช้ได้</p>';
        }
      },230);
    });
  }
  function applyCandidates() {
    if (!candidates) return;
    const allowed = new Set(candidates[roleInput.value as Role]);
    const identity = new Map(candidates.people?.map(person => [person.id, person]));
    const people = target.teamPeople?.().filter(person => allowed.has(person.id)).map(person => {
      const details = identity.get(person.id);
      return {...person, username:details?.username, emailHint:details?.emailHint};
    }) ?? [];
    const replaying = pending && JSON.stringify(pending.draft) === JSON.stringify(draftFromForm());
    if (search?.setPeople(people,replaying)) result.textContent = 'เลือกสมาชิกคนนี้สำหรับบทบาทนี้ไม่ได้ กรุณาเลือกสมาชิกอีกครั้ง';
  }
  async function reloadCandidates() {
    if (!target.loadTeamCandidates || !body.contains(form)) return;
    const version = ++candidateVersion;
    if (!candidates) {
      candidatesHost.hidden = false;
      candidatesHost.innerHTML = contentSkeleton('กำลังโหลดสมาชิกที่เชิญได้…','text');
    }
    try {
      const latest = await target.loadTeamCandidates();
      if (!form.isConnected || version !== candidateVersion) return;
      candidates = latest;
      candidatesHost.hidden = true;
      candidatesHost.replaceChildren();
      applyCandidates();
    } catch (failure) {
      if (!form.isConnected || version !== candidateVersion) return;
      if ((failure.status === 401 || failure.code === expectedAccountConflictCode) && target.onAccountChanged) {
        target.onAccountChanged();
        return;
      }
      candidatesHost.hidden = false;
      candidatesHost.innerHTML = '<p class="form-help" role="status">โหลดรายชื่อสมาชิกที่เชิญได้ไม่สำเร็จ</p><button type="button" class="secondary">โหลดรายชื่ออีกครั้ง</button>';
      candidatesHost.querySelector('button').onclick = () => void reloadCandidates();
    }
  }
  roleInput.addEventListener('change', applyCandidates);
  function showLink(href: string) {
    linkHost.hidden = false;
    linkHost.innerHTML = `<label class="field">ลิงก์คำเชิญ<input value="${esc(href)}" readonly></label><button class="secondary" type="button">${icon('copy', 16)}คัดลอกลิงก์</button>`;
    const linkInput = linkHost.querySelector('input');
    linkHost.querySelector('button').onclick = async () => {
      try { await navigator.clipboard.writeText(href); result.textContent = 'คัดลอกลิงก์แล้ว'; }
      catch { linkInput.focus(); linkInput.select(); result.textContent = 'เลือกลิงก์แล้ว ใช้คำสั่งคัดลอกของอุปกรณ์'; }
    };
  }
  const modes = form.querySelectorAll<HTMLButtonElement>('[data-project-invite-mode]');
  modes.forEach(mode => mode.onclick = () => {
    if (submit.disabled || mode.getAttribute('aria-pressed') === 'true') return;
    creatingJoinLink = mode.dataset.projectInviteMode === 'link';
    modes.forEach(button => button.setAttribute('aria-pressed',String(button === mode)));
    form.querySelector<HTMLElement>('[data-invite-recipient]').hidden = creatingJoinLink;
    identifierInput.disabled = creatingJoinLink;
    form.querySelector('[data-project-invite-help]').textContent = creatingJoinLink
      ? 'ลิงก์ใช้ได้หนึ่งครั้ง ภายใน 7 วัน' : 'ผู้รับจะได้รับคำเชิญใน MeTeam และอีเมลโดยอัตโนมัติ';
    submit.textContent = creatingJoinLink ? 'สร้างลิงก์' : 'ส่งคำเชิญ';
    result.textContent = !creatingJoinLink && pending ? 'คำเชิญครั้งก่อนยังรอตรวจผล กดส่งอีกครั้งเพื่อใช้คำขอเดิม' : '';
    error.textContent = '';
    linkHost.hidden = true;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (creatingJoinLink) {
      const role = roleInput.value;
      error.textContent = result.textContent = '';
      setButtonLoading(submit, true);
      roleInput.disabled = true;
      try {
        const saved = await request<{link:string;teamOnly:boolean}>(`/api/projects/${encodeURIComponent(scopeId)}/join-code`, 'POST', {role});
        if (!form.isConnected) return;
        showLink(new URL(saved.link,location.origin).href);
        result.textContent = saved.teamOnly ? 'สร้างลิงก์สำหรับสมาชิกทีมแล้ว' : 'สร้างลิงก์เข้าร่วมแล้ว';
      } catch (failure) {
        if (failure.status === 401 || failure.code === expectedAccountConflictCode) target.onAccountChanged?.();
        else error.textContent = failure.message;
      } finally {
        roleInput.disabled = false;
        setButtonLoading(submit, false);
      }
      return;
    }
    const draft = draftFromForm();
    const {identifier, recipientId, role, delivery, includeDescendants, expectedRecipientId} = draft;
    if (!identifier) return identifierInput.focus();
    if (recipientNeedsReview === identifier && !expectedRecipientId) {
      identifierInput.focus();
      return;
    }
    if (search && !recipientId && !identifier.includes('@')) {
      const query = identifier.normalize().toLocaleLowerCase('th');
      if (target.teamPeople?.().some(person => person.name.trim().normalize().toLocaleLowerCase('th').includes(query))) {
        selectionRequired = true;
        result.textContent = '';
        error.textContent = 'เลือกสมาชิกจากผลค้นหา หรือระบุ @ชื่อผู้ใช้หรืออีเมลเต็ม';
        identifierInput.focus();
        return;
      }
    }
    const signature = JSON.stringify(draft);
    if (!pending || JSON.stringify(pending.draft) !== signature) {
      pending = {draft, requestId: createRequestId(), startedAt: Date.now()};
    }
    const { requestId } = pending;
    writePendingInvitation(key, pending);
    const fields = {
      scopeType, scopeId, sourceProjectId, role, ...(recipientId ? {recipientId} : {identifier}), delivery,
      includeDescendants, requestId, ...(expectedRecipientId ? {expectedRecipientId} : {}),
      ...(target.helperSearchWorkspaceId ? {externalOnly:true} : {}),
    };
    result.textContent = '';
    error.textContent = '';
    linkHost.hidden = true;
    setButtonLoading(submit, true);
    let saved: DeliveryResult;
    try {
      saved = await request<DeliveryResult>(collaborationEndpoint, 'POST', fields);
      clearPendingInvitation(key, requestId);
      pending = undefined;
    } catch (failure) {
      if (failure.status === 401 || failure.code === expectedAccountConflictCode) {
        error.textContent = failure.message;
        if (form.isConnected) target.onAccountChanged?.();
      } else if (failure.status && failure.status !== 408 && failure.status < 500) {
        clearPendingInvitation(key, requestId);
        pending = undefined;
        if (form.isConnected && searchableRecipients && failure.code === 'collaboration_recipient_changed' &&
            draftFromForm().expectedRecipientId === expectedRecipientId) {
          search.reset();
          identifierInput.value = identifier;
          recipientNeedsReview = identifier;
          identifierInput.dispatchEvent(new Event('input', {bubbles:true}));
          identifierInput.focus();
        }
        error.textContent = failure.message;
        if (form.isConnected && failure.code === projectAssistRoleConflictCode) {
          void reloadCandidates();
          target.onAssistRoleConflict?.();
        }
      } else {
        error.textContent = 'ยังยืนยันผลการส่งคำเชิญไม่ได้ กดส่งอีกครั้งเพื่อตรวจคำขอเดิม';
      }
      return;
    } finally { setButtonLoading(submit, false); }
    if (body.contains(form) && body.isConnected) {
      target.onChange?.();
      result.textContent = saved.id ? invitationStatus(saved.status,target.requiresOwnerApproval || target.searchTeamRecipients)
        : scopeType === 'team' ? 'ผู้รับเป็นสมาชิกทีมอยู่แล้ว' : 'ผู้รับมีสิทธิ์นี้อยู่แล้ว';
      if (saved.id && JSON.stringify(draftFromForm()) === signature) {
        if (search) {
          search.reset();
          if (searchableRecipients) {
            teamIdentifiers.clear();
            search.setPeople([]);
            candidatesHost.hidden = true;
            candidatesHost.replaceChildren();
          }
        }
        else identifierInput.value = '';
      }
      void reloadCandidates();
      if (saved.deliveryPending || saved.deliveryUnconfirmed) {
        result.textContent += ` · ${invitationEmailMessage(saved)} ตรวจสถานะได้จากรายการคำเชิญที่ส่ง`;
      }
      if (saved.deliveryFailed) error.textContent = 'บันทึกคำเชิญแล้ว ส่งอีเมลอีกครั้งได้จากรายการคำเชิญที่ส่ง';
      if (saved.link) {
        const url = collaborationLink(saved.link);
        if (!url) {
          error.textContent = 'บันทึกคำเชิญแล้ว แต่ลิงก์คำเชิญไม่ถูกต้อง';
        } else showLink(url);
      }
    } else if (saved.id) target.onChange?.();
  });
  body.querySelector('[data-open-view-share]')?.addEventListener('click', () => target.openRead?.());
  const emailOption = form.querySelector<HTMLOptionElement>('option[value="email"]');
  if (emailOption) {
    const availability = target.emailAvailable ?? (() => request<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable));
    void availability().then(enabled => { emailOption.disabled = !enabled; }).catch(() => {});
  }
  void reloadCandidates();
  return {reloadCandidates};
}

export function openCollaborationInvite(target: Target) {
  const { scopeType, sourceProjectId, requiresOwnerApproval } = target;
  const { dialog, close, body } = dialogFor(scopeType === 'team' ? (sourceProjectId || requiresOwnerApproval ? 'ขอเชิญเข้าทีม' : 'เชิญเข้าทีม') : 'เชิญร่วมงาน');
  mountCollaborationForm(body, { ...target,
    openRead: target.openRead && (() => { close(); target.openRead?.(); }),
    onAccountChanged: target.onAccountChanged && (() => { close(); target.onAccountChanged(); }),
  });
  body.querySelector<HTMLElement>('[name="identifier"]')?.setAttribute('autofocus', '');
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

export function confirmInvitationAction(invite: CollaborationEntry, action: InvitationAction, draftReason = '', signal?:AbortSignal): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const mayDuplicateEmail = action === 'resend' && invite.deliveryUnconfirmed;
  if (!confirmsAction.has(action) && !mayDuplicateEmail) return Promise.resolve('');
  const { dialog, close, body } = dialogFor(actionLabel[action]);
  const reason = requiresReason.has(action);
  body.innerHTML = `<p class="share-task-title">${esc(invite.title)}</p><p class="form-help">${esc(statusLabel[invite.status])}</p><form>
    ${mayDuplicateEmail ? '<p class="form-help">ผู้รับอาจได้รับอีเมลฉบับก่อนแล้ว หากส่งอีกครั้งผู้รับอาจได้รับอีเมลซ้ำ</p>' : ''}
    ${reason ? '<label class="field">เหตุผล<textarea name="reason" required maxlength="500" autofocus></textarea></label>' : ''}
    <div class="form-footer"><button class="secondary" type="button" data-cancel${reason ? '' : ' autofocus'}>กลับ</button><button class="primary" type="submit">${actionLabel[action]}</button></div></form>`;
  if (reason) body.querySelector<HTMLTextAreaElement>('textarea').value = draftReason;
  return new Promise(resolve => {
    const abort = () => { resolve(null); close(); };
    signal?.addEventListener('abort',abort,{once:true});
    dialog.addEventListener('close', () => {
      signal?.removeEventListener('abort',abort);
      resolve(null);
    }, { once: true });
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
