import { ApiError, api, apiForAccount, apiJson, assigneeChoices, avatar, canMoveAcrossBoardColumns, canMoveCardsOnBoard, contentSkeleton, createRequestId, creationDestination, esc, icon, loadingPopup, priorityLabel, projectColor, setLoadingNotice, statusLabel, updateAssigneeCount } from './ui';
import { expectedAccountConflictCode } from '../shared/request-account';
import { taskLinkPath, workspaceRoutePath } from '../shared/routes';
import { BoardMoveUnconfirmed, createBoardMove, sendBoardMove, type BoardMoveRequest } from './board-move';
import { planFields, handlePlanFieldChange } from './plan-fields';
import { bindImagePreviews, entityImageSrc, imageEditor, saveEntityImage, validateImageSelection, type ImageEntity } from './entity-image';
import type { Person, Project, Task, Workspace } from './types';
import { memberProfile, memberProfileIdentity, profilePath } from './profile';
import { boardColumnDeleteReviewChangedCode, boardColumnRenameConflictCode, boardMoveMembershipMessage, taskBoardColumn, taskBoardColumnIds, taskBoardColumnTitle, taskBoardStatuses, type BoardColumnDeleteReview } from '../shared/task-board';
import { billingMarkup, bindBillingPanel, type BillingReturn } from './billing';
import { projectCreationQuotaMarkup, projectQuotaBlocksSubmit, refreshProjectCreationQuota, syncProjectCreationSubmit } from './project-creation-quota';
import { projectCreationFields, retryingProjectCreation, submitProjectCreation } from './project-creation';
import { projectCreationQuotaCode } from '../shared/billing-plans';
import { projectDeleteReviewChangedCode, projectDetailsConflictCode, sameProjectDetail, type ProjectDeleteReview } from '../shared/project-details';
import { taskDeleteReviewChangedCode, type TaskDeleteReview } from '../shared/task-deletion';
import { taskProjectMoveScopeChangedCode, taskProjectMoveSourceChangedCode, type TaskProjectMoveReview } from '../shared/task-project-move';
import { projectDetailsFields, validateProjectRepositories } from './project-details';
import { checkProjectOperation, forgetProjectOperation, markProjectOperationSaved, pendingProjectOperations, projectOperationLifetime, rememberProjectOperation,
  type PendingProjectOperation } from './project-operation-recovery';
import { mountProjectSettingsDraft } from './project-settings-draft';
import { mountProjectSettingsNavigation, type ProjectSettingsNavigation } from './project-settings';
import { confirmAction } from './notice';
import { notificationCategories } from './notifications';
import { notificationPreferences, type NotificationFeed } from '../shared/notifications';
import { mountFeedbackDialog } from './feedback-dialog';
import { canCreateWorkspaceProject, canReceiveMovedProject, projectCreationDenied, supportsProjectMove } from '../shared/workspace-permissions';
import { themeName } from './theme-editor';
import { openCollaborationInvite } from './collaboration';
import { requiresCompletedPredecessors } from '../shared/project-sequence';
import { statusOrder } from '../shared/workflow';
import { unfinishedSubtasksMessage } from '../shared/task-checklist';

let context;
let modal: HTMLDialogElement | null;
const wsLabel = { personal: 'ส่วนตัว', group: 'กลุ่ม', organization: 'องค์กร' };
const formLoadingLabels: Record<string, string> = {
  workspace: 'กำลังสร้างพื้นที่ทำงาน…', team: 'กำลังสร้างทีม…', project: 'กำลังสร้างโปรเจกต์…',
  'transfer-ownership':'กำลังโอนสิทธิ์หัวหน้าทีม…',
  'task-folder-create': 'กำลังสร้างโฟลเดอร์…', 'workspace-delete': 'กำลังลบพื้นที่ทำงาน…',
  'task-plan-copy': 'กำลังคัดลอกแผน…',
  'project-delete': 'กำลังลบโปรเจกต์…', 'task-delete': 'กำลังย้ายงานเข้าถังขยะ…',
  'task-folder-delete': 'กำลังลบโฟลเดอร์…', 'task-board-column-delete': 'กำลังลบคอลัมน์…',
  'task-board-column-rename': 'กำลังเปลี่ยนชื่อคอลัมน์…',
  'task-board-card-move': 'กำลังย้ายงาน…', 'task-board-column-move': 'กำลังย้ายงาน…',
  'project-move-preview': 'กำลังตรวจผลกระทบ…', 'project-move-confirm': 'กำลังย้ายโปรเจกต์…',
  'task-project-move': 'กำลังย้ายงาน…',
};
type ProjectMoveReview = {
  review: string;
  projectName: string;
  sourceName: string;
  destinationName: string;
  tasks: number;
  cards: number;
  subtasks: number;
  trash: number;
  removedProjectAssignees: string[];
  removedAssignees: string[];
  removedAssignments: number;
  revokedShares: number;
  revokedProjectManagers: number;
};
type ProjectOperation = {
  body: { requestId: string; expectedWorkspaceId: string; review: string; destinationId?: string };
  expiresAt: number;
  saved: boolean;
  uncertain: boolean;
};
const projectOperationCheck = '<button type="button" class="secondary" data-project-operation-check hidden>ตรวจผลการบันทึก</button>';
const projectOperationTitle = 'ตรวจผลการย้ายและลบโปรเจกต์';
export function setupDialogs(value) { context = value; }
export function closeDialog() { if (modal?.open) modal.close(); }
const input = (label, name, opts = '') => `<label class="field">${label}<input name="${name}" ${opts}></label>`;
const options = (choices, current) => Object.entries(choices).map(([key, val]) => `<option value="${esc(key)}" ${key === current ? 'selected' : ''}>${esc(val)}</option>`).join('');
function boardMoveBlockers(cards: Task[], columnId: string) {
  const status = statusOrder.find(item=>item === columnId);
  const blockers = cards.flatMap(card=>requiresCompletedPredecessors(status,card.status) ? card.waitingFor ?? [] : []);
  return [...new Set(blockers.map(item=>item.title))];
}
function lockBoardMoveFields(form: HTMLFormElement, locked: boolean) {
  form.querySelector<HTMLSelectElement>('select[name="destinationId"]').disabled = locked;
  const cards = form.querySelector<HTMLFieldSetElement>('.board-move-fieldset');
  if (cards) cards.disabled = locked;
}
const footer = (text: string, descriptionId?: string) => `<div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button><button class="primary" type="submit"${descriptionId ? ` aria-describedby="${descriptionId}"` : ''}>${text}</button></div>`;
const bioField = (label: string, name: string, value = '') => `<label class="field">${label}<textarea name="${name}" rows="3" maxlength="500">${esc(value)}</textarea></label>`;
const currentPassword = () => input('รหัสผ่านปัจจุบัน', 'currentPassword', 'type="password" required maxlength="256" autocomplete="current-password"');

export function isProjectDestination({ role, type }: Workspace) {
  return canCreateWorkspaceProject(role, type);
}

function projectMoveDestinations(source: Workspace, workspaces: Workspace[]) {
  if (source.type === 'group') return [];
  return workspaces.filter(workspace => workspace.id !== source.id &&
    canReceiveMovedProject(source.type, workspace.type, workspace.role) &&
    supportsProjectMove(source.type, workspace.type));
}

function projectDestinationField(workspaces: Workspace[], current?: Workspace) {
  const group = (type: Workspace['type'], label: string) => {
    const choices = workspaces.filter(w => w.type === type).map(w => {
      const allowed = isProjectDestination(w);
      return `<option value="${esc(w.id)}"${w.id === current?.id ? ' selected' : ''}${allowed ? '' : ' disabled'}>${esc(w.name)}${allowed ? '' : ' · ' + projectCreationDenied}</option>`;
    }).join('');
    return choices ? `<optgroup label="${label}">${choices}</optgroup>` : '';
  };
  return `<label class="field">สร้างโปรเจกต์ไว้ที่<select name="workspaceId" required autofocus>
    <option value="" disabled${current ? '' : ' selected'}>เลือกพื้นที่ทำงาน</option>${group('personal', 'พื้นที่ส่วนตัว')}${group('group', 'ทีมที่ร่วมงาน')}${group('organization', 'องค์กร')}
  </select></label>`;
}

const projectAssigneesByDestination = new WeakMap<HTMLFormElement, Map<string, string[]>>();

function projectAssigneeFields(help: string) {
  return `<fieldset class="td-people project-assignee-picker"><legend>ผู้รับผิดชอบ</legend>
    <small class="td-assignee-count" data-assignee-count role="status"></small><div data-project-assignee-options></div>
    <p class="form-help" data-project-assignee-help>${help}</p>
  </fieldset>`;
}

function fillProjectAssignees(form: HTMLFormElement, workspace?: Workspace, selected: string[] = []) {
  const members = new Set(workspace?.memberIds);
  const people: Person[] = context.state().people.filter((person: Person) => members.has(person.id));
  form.querySelector('[data-project-assignee-options]').innerHTML = assigneeChoices(people, selected);
  const help = form.querySelector<HTMLElement>('[data-project-assignee-help]');
  help.hidden = !people.length;
  if (form.dataset.form === 'project') help.textContent = workspace?.type === 'group'
    ? 'ผู้ร่วมรับผิดชอบที่เลือกต้องตอบรับคำเชิญเพื่อเข้าร่วมโปรเจกต์'
    : 'ผู้ที่เลือกจะเป็นสมาชิกโปรเจกต์ด้วย';
  if (people.length) updateAssigneeCount(form);
  else form.querySelector('[data-assignee-count]').textContent = workspace
    ? 'ไม่มีสมาชิกในพื้นที่ทำงานนี้ให้เลือก' : 'เลือกพื้นที่ทำงานเพื่อดูรายชื่อสมาชิก';
}

const defaultProjectColor = '#008761';
const projectColors = {
  [defaultProjectColor]: 'เขียว', '#638ec5': 'น้ำเงิน', '#9271bf': 'ม่วง', '#c9894e': 'ส้ม',
  '#c47689': 'ชมพู', '#c76161': 'แดง', '#ca9b35': 'เหลืองทอง', '#759747': 'เขียวมะกอก',
  '#388e9c': 'ฟ้าอมเขียว', '#5275b5': 'คราม', '#a05287': 'ม่วงอมชมพู', '#697687': 'เทาอมฟ้า',
};
function projectColorFields(value: string) {
  const color = projectColor(value).toLowerCase();
  const presets = Object.entries(projectColors).map(([hex, name]) =>
    `<button type="button" class="project-swatch" data-project-color="${hex}" style="--swatch:${hex}" aria-label="${name}" aria-pressed="${hex === color}" title="${name}">${icon('check', 15)}</button>`
  ).join('');
  return `<fieldset class="project-color-picker"><legend>สีประจำโปรเจกต์</legend>
    <div class="project-swatches" role="group" aria-label="สีสำเร็จรูป">${presets}</div>
    <label class="project-custom-color"><input type="color" name="color" value="${color}"> เลือกสีเอง</label>
  </fieldset>`;
}

function syncProjectSwatches(picker: HTMLInputElement) {
  const field = picker.closest('.project-color-picker');
  if (!field) return;
  for (const button of field.querySelectorAll<HTMLButtonElement>('[data-project-color]')) {
    button.setAttribute('aria-pressed', String(button.dataset.projectColor === picker.value.toLowerCase()));
  }
}

type EditValues = Record<string, string>;
const savedValues = new WeakMap<HTMLFormElement, EditValues>();
const projectSettingsDrafts = new WeakMap<HTMLFormElement,ReturnType<typeof mountProjectSettingsDraft>>();
function editValues(form: HTMLFormElement): EditValues {
  const data = new FormData(form);
  return { name: String(data.get('name') ?? '').trim(), description: String(data.get('description') ?? '').trim() };
}

async function loadCurrentProjectDetails(form: HTMLFormElement) {
  const panel = form.querySelector<HTMLElement>('[data-project-conflict]');
  const status = panel.querySelector<HTMLElement>('[data-project-conflict-message]');
  const reload = panel.querySelector<HTMLButtonElement>('button');
  reload.disabled = true;
  status.textContent = 'กำลังโหลดข้อมูลล่าสุด…';
  try {
    await context.refresh();
    if (!form.isConnected || !form.closest('dialog')?.open) return;
    const latest = findWorkspaceProject(form.dataset.id);
    if (!latest?.canManage || latest.workspaceId !== form.dataset.workspaceId) {
      closeDialog();
      context.notify('พื้นที่หรือสิทธิ์ของโปรเจกต์เปลี่ยนแล้ว กรุณาเปิดโปรเจกต์อีกครั้ง');
      return;
    }
    projectSettingsDrafts.get(form)?.review(latest);
  } catch (error) {
    if (form.isConnected) status.textContent = error.message;
  } finally {
    reload.disabled = false;
    if (form.isConnected) status.focus({preventScroll:true});
  }
}
function content(title, body) {
  modal.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" aria-label="ปิด" data-close>${icon('x', 18)}</button></div><div class="dialog-body">${body}</div>${loadingPopup()}`;
  modal.setAttribute('aria-label', title);
  const form = modal.querySelector<HTMLFormElement>('form[data-form="team-settings"]');
  if (form) savedValues.set(form, editValues(form));
  const settingsForm = modal.querySelector<HTMLFormElement>('form[data-form="project-plan"]');
  if (settingsForm) {
    const project = findWorkspaceProject(settingsForm.dataset.id);
    const dialog = modal;
    const accountId = context.state().user.id;
    const isCurrent = () => dialog.open && modal === dialog && settingsForm.isConnected && context.state()?.user.id === accountId;
    if (project) projectSettingsDrafts.set(settingsForm,mountProjectSettingsDraft(settingsForm,project,accountId,syncProjectSwatches,isCurrent));
  }
}
function spaceIconName(w: Workspace) {
  return w.type === 'personal' ? 'user-round' : w.type === 'organization' ? 'building-2' : 'layers';
}
function spaceIcon(w: Workspace) {
  const logo = entityImageSrc('workspaces', w.id, w.imageUrl);
  return `<span class="utility-icon">${logo ? `<img class="space-logo" src="${esc(logo)}" alt="">` : icon(spaceIconName(w), 18)}</span>`;
}
function workspaces() {
  const state = context.state(), user = state.user, currentId = context.workspace()?.id;
  content('พื้นที่ทำงาน', `<div class="picker-list workspace-picker-list">${state.workspaces.map((w: Workspace) => {
    const current = w.id === currentId, canEdit = !user.demo && w.role === 'owner';
    return `<div class="workspace-picker-row${current ? ' current' : ''}">
      <button type="button" class="pick-row workspace-choice" data-switch="${esc(w.id)}" aria-current="${current ? 'true' : 'false'}">${spaceIcon(w)}<span class="row-text"><b>${esc(w.name)}</b><small>${wsLabel[w.type]}</small></span></button>
      ${canEdit ? `<button type="button" class="workspace-edit" data-edit-workspace="${esc(w.id)}" aria-label="แก้ไขพื้นที่ทำงาน ${esc(w.name)}" title="แก้ไขพื้นที่ทำงาน">${icon('pencil', 16)}<span>แก้ไข</span></button>` : ''}
      ${w.canDelete ? `<button type="button" class="workspace-delete" data-delete-workspace="${esc(w.id)}" aria-label="ลบพื้นที่ทำงาน ${esc(w.name)}" title="ลบพื้นที่ทำงาน">${icon('trash-2', 16)}<span>ลบ</span></button>` : ''}
    </div>`;
  }).join('')}</div>
    <div class="dialog-actions"><button class="primary" data-panel="team">${icon('users', 16)}สร้างทีม</button><button class="secondary" data-panel="workspace">${icon('plus', 16)}สร้างพื้นที่อื่น</button>${user.demo ? '' : `<button class="secondary" data-panel="join">${icon('key-round', 16)}ใช้รหัสเชิญ</button>`}</div>`);
}
function workspaceDelete(id: string) {
  const target = context.state().workspaces.find((w: Workspace) => w.id === id);
  if (!target?.canDelete) return;
  content('ลบพื้นที่ทำงาน', `<p>ยืนยันการลบพื้นที่ทำงาน <strong>${esc(target.name)}</strong> หรือไม่?</p>
    <p class="form-help">โปรเจกต์ งาน งานในถังขยะ และข้อมูลในพื้นที่นี้จะถูกลบถาวร สมาชิกและผู้รับลิงก์แชร์จะเสียสิทธิ์เข้าถึง</p>
    <form data-form="workspace-delete" data-id="${esc(id)}">
      <div class="form-footer"><button type="button" class="secondary" data-back-workspaces="${esc(id)}">ยกเลิก</button><button class="danger-btn" type="submit">${icon('trash-2', 15)}ลบพื้นที่ทำงาน</button></div>
    </form>`);
  modal?.querySelector<HTMLElement>('[data-back-workspaces]')?.focus();
}
function members(message = '') {
  const ws = context.workspace(), state = context.state(), owner = ws.role === 'owner' && !state.user.demo && ws.type === 'group';
  const managesLogo = ws.role === 'owner' && ws.type !== 'group';
  const owners = new Set(ws.ownerIds ?? (ws.role === 'owner' ? [state.user.id] : []));
  content('สมาชิกในพื้นที่ทำงาน', `<div class="account-summary">${spaceIcon(ws)}<div><b>${esc(ws.name)}</b><p>${ws.memberIds.length} คน</p></div></div>
    ${message ? `<p class="form-help" role="status">${esc(message)}</p>` : ''}
    ${ws.description ? `<p class="team-description">${esc(ws.description)}</p>` : ''}
    <div class="picker-list">${ws.memberIds.map(id => {
    const person = state.people.find(p => p.id === id);
    return `<div class="pick-row"><button class="member-profile-link" data-person="${esc(id)}">${avatar(person)}<span class="row-text">${esc(person?.name)}${state.user.id === id ? ' (คุณ)' : ''}${ws.type === 'group' && owners.has(id) ? '<small>หัวหน้าทีม</small>' : ''}</span></button>${owner && id !== state.user.id && !owners.has(id) ? `<button type="button" class="text-btn danger" data-remove="${esc(id)}" data-member-workspace="${esc(ws.id)}">นำออก</button>` : ''}</div>`;
  }).join('')}</div>${ws.type === 'group' && !state.user.demo
    ? `<div class="dialog-actions"><button type="button" class="primary" data-team-invite="${esc(ws.id)}" aria-haspopup="dialog">${icon('user-plus', 16)}เชิญเข้าทีม</button>${owner ? `<button class="secondary" data-panel="team-settings">${icon('settings', 16)}ตั้งค่าทีม</button>` : ''}</div>` : ''}
    ${managesLogo ? '<div class="dialog-actions"><button class="secondary" data-panel="workspace-logo">รูปพื้นที่ทำงาน</button></div>' : ''}
    ${owner && ws.memberIds.some(id=>id !== state.user.id) ? '<div class="dialog-actions"><button class="secondary" data-panel="transfer-ownership">โอนสิทธิ์หัวหน้าทีม</button></div>' : ''}
    ${ws.type === 'group' && ws.role !== 'owner' && !state.user.demo ? '<div class="dialog-actions"><button class="text-btn danger" data-panel="leave">ถอนตัวจากทีม</button></div>' : ''}`);
}
async function loadMemberProfile(dialog:HTMLDialogElement, personId:string, signal:AbortSignal) {
  const workspace: Workspace = context.workspace();
  const {user,people} = context.state();
  const person: Person = people.find(item=>item.id === personId);
  if (!person || !workspace?.memberIds.includes(personId)) return;
  const identity = memberProfileIdentity(person, true);
  content('โปรไฟล์สมาชิก', `<div data-member-profile>${identity}${contentSkeleton('กำลังโหลดโปรไฟล์สมาชิก…','text')}</div>
    <div class="dialog-actions"><button type="button" class="secondary" data-member-profile-back="${esc(personId)}">กลับไปที่สมาชิก</button>${personId === user.id && !user.demo ? `<a class="primary" href="${profilePath}" data-open-profile>แก้ไขโปรไฟล์</a>` : ''}</div>`);
  const host = dialog.querySelector<HTMLElement>('[data-member-profile]');
  const heading = dialog.querySelector<HTMLHeadingElement>('h2');
  heading.tabIndex = -1;
  heading.focus();
  const current = () => !signal.aborted && dialog.open && host.isConnected && context.state()?.user.id === user.id
    && context.workspace()?.id === workspace.id;
  try {
    const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/members/${encodeURIComponent(personId)}/profile`,{
      credentials:'same-origin',cache:'no-store',signal,
    });
    const {accountId,profile} = await apiJson<{accountId:string;profile:Person}>(response);
    if (!current()) return;
    if (accountId !== user.id || !context.workspace().memberIds.includes(personId)) {
      throw new ApiError('ไม่พบโปรไฟล์สมาชิกในพื้นที่นี้',404);
    }
    host.innerHTML = memberProfile(profile);
  } catch (error) {
    if (!current()) return;
    const unavailable = error instanceof ApiError && [401,403,404].includes(error.status);
    const message = unavailable ? error.message : 'โหลดโปรไฟล์สมาชิกไม่ได้';
    host.innerHTML = `<p class="form-help" role="status">${esc(message)}</p>${unavailable ? '' :
      `<button type="button" class="secondary" data-member-profile-retry="${esc(personId)}">ลองโหลดอีกครั้ง</button>`}`;
  }
}
const accountActions = '<div class="dialog-actions"><a class="primary" href="/register">สมัครสมาชิก</a><button class="secondary" data-auth="login">เข้าสู่ระบบ</button></div>';
function account() {
  const u = context.state().user;
  const workspaceOptions = `<button type="button" class="pick-row" data-panel="settings">${icon('settings',18)}<span class="row-text">ตั้งค่า</span>${icon('chevron-right',16)}</button>
    <a class="pick-row" href="${workspaceRoutePath('guide')}" data-open-workspace-guide>${icon('book-open',18)}<span class="row-text">คู่มือการใช้งาน</span>${icon('chevron-right',16)}</a>`;
  content('บัญชีผู้ใช้', `<div class="account-summary">${avatar(u)}<div><b>${esc(u.name)}</b><p>${u.demo ? 'บัญชีทดลองส่วนตัว' : esc(u.email)}</p>${u.username ? `<p>ชื่อผู้ใช้ · ${esc(u.username)}</p>` : ''}${u.emailVerified ? '<small class="account-verified">ยืนยันอีเมลแล้ว</small>' : ''}</div></div>${u.demo ? `<p class="form-help">ข้อมูลตัวอย่างนี้แยกเฉพาะเบราว์เซอร์ของคุณ สมัครบัญชีเพื่อเริ่มพื้นที่ของตัวเองและเชิญเพื่อนเข้ากลุ่ม</p><div class="account-menu">${workspaceOptions}</div>${accountActions}` : `
    ${u.bio ? `<p class="team-description">${esc(u.bio)}</p>` : ''}
    <div class="account-menu">
      <button type="button" class="pick-row" data-panel="billing">${icon('layers', 18)}<span class="row-text">แพ็กเกจและโควตาโปรเจกต์</span>${icon('chevron-right', 16)}</button>
      <a class="pick-row" href="${profilePath}" data-open-profile>${icon('user-round', 18)}<span class="row-text">แก้ไขโปรไฟล์</span>${icon('chevron-right', 16)}</a>
      ${workspaceOptions}
      ${u.hasPassword ? `<button class="pick-row" data-panel="password">${icon('lock-keyhole', 18)}<span class="row-text">เปลี่ยนรหัสผ่าน</span>${icon('chevron-right', 16)}</button>
      <button class="pick-row" data-panel="recovery">${icon('key-round', 18)}<span class="row-text">สร้างรหัสกู้บัญชีชุดใหม่</span>${icon('chevron-right', 16)}</button>` : ''}
    </div><div class="dialog-actions"><button class="secondary" data-logout>ออกจากระบบ</button></div>`}`);
}

function recoveryResult(codes: string[], passwordChanged: boolean) {
  content('เก็บรหัสกู้บัญชี', `<p class="form-help">${passwordChanged ? 'เปลี่ยนรหัสผ่านแล้ว อุปกรณ์อื่นต้องเข้าสู่ระบบใหม่ ' : ''}เก็บรหัสชุดนี้ไว้ในที่ส่วนตัว ระบบแสดงให้ดูครั้งเดียว รหัสมีอายุ 365 วัน เมื่อใช้รหัสใดรหัสหนึ่งกู้บัญชี รหัสที่เหลือในชุดจะหมดอายุทันที</p>
    <label class="field">รหัสกู้บัญชี<textarea id="recovery-codes" class="recovery-codes" rows="6" readonly spellcheck="false">${esc(codes.join('\n'))}</textarea></label>
    <div class="dialog-actions"><button class="primary" data-copy-codes>${icon('copy', 16)}คัดลอกรหัส</button><button class="secondary" data-save-codes>บันทึกไฟล์ .txt</button><button class="text-btn" data-close>ปิด</button></div>`);
}

async function copyText(field: HTMLInputElement | HTMLTextAreaElement) {
  field.select();
  if (navigator.clipboard) await navigator.clipboard.writeText(field.value);
  else if (!document.execCommand('copy')) throw new Error('เลือกข้อความแล้ว กดคัดลอกจากอุปกรณ์ของคุณ');
}

async function openCreated(form: HTMLFormElement) {
  setLoadingNotice(form.closest('dialog'), 'กำลังโหลดข้อมูลล่าสุด…');
  await context.refresh();
  if (form.dataset.form === 'project') {
    if (context.workspace()?.id !== form.dataset.workspaceId) context.switchWorkspace(form.dataset.workspaceId);
    context.navigate('project', form.dataset.createdId);
  } else context.switchWorkspace(form.dataset.createdId);
}

async function createWithImage(form: HTMLFormElement, formData:FormData) {
  const project = form.dataset.form === 'project';
  const noun = project ? 'โปรเจกต์' : form.dataset.form === 'team' ? 'ทีม' : 'พื้นที่ทำงาน';
  const kind = project ? 'projects' : 'workspaces';
  if (!form.dataset.createdId) {
    if (project) {
      const fields = projectCreationFields(form,formData);
      const {id} = await submitProjectCreation(form,fields);
      form.dataset.createdId = id;
      form.dataset.workspaceId = fields.workspaceId;
      if (fields.assigneeIds.some(assignee => assignee !== context.state().user.id) &&
          context.state().workspaces.some(workspace => workspace.id === fields.workspaceId && workspace.type === 'group')) {
        context.onCollaborationChange?.();
      }
    } else {
      const data = Object.fromEntries(formData);
      const {id} = await api('/api/workspaces','POST',form.dataset.form === 'team' ? {...data,type:'group'} : data);
      form.dataset.createdId = id;
    }
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('[name], [data-project-color]')) field.disabled = true;
  }
  if (!form.dataset.imageSaved) {
    try {
      await saveEntityImage(kind, form.dataset.createdId, form);
      form.dataset.imageSaved = '1';
    } catch (error) {
      const footer = form.querySelector('.form-footer');
      footer.querySelector<HTMLElement>('[type=submit]').textContent = 'ลองบันทึกรูปอีกครั้ง';
      if (!footer.querySelector('[data-open-created]')) footer.insertAdjacentHTML('afterbegin', `<button type="button" data-open-created class="secondary">เปิด${noun}</button>`);
      throw new Error(`สร้าง${noun}แล้ว แต่ยังบันทึกรูปไม่ได้ · ${error.message}`);
    }
  }
  try { await openCreated(form); }
  catch (error) {
    form.querySelector<HTMLElement>('.form-footer [type=submit]').textContent = `ลองเปิด${noun}อีกครั้ง`;
    throw new Error(`สร้าง${noun}แล้ว แต่ยังโหลดข้อมูลล่าสุดไม่ได้ · ${error.message}`);
  }
}

async function updateWithImage(form: HTMLFormElement, kind: ImageEntity, id: string, path: string, label: string) {
  const values = editValues(form);
  const saved = savedValues.get(form);
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => !sameProjectDetail(saved?.[key], value)));
  if (Object.keys(changes).length) {
    await api(path, 'PATCH', changes);
    savedValues.set(form, values);
    form.dataset.metadataSaved = '1';
  }
  try { await saveEntityImage(kind, id, form); }
  catch (error) {
    if (form.dataset.metadataSaved) throw new Error(`บันทึก${label}แล้ว แต่ยังบันทึกรูปไม่ได้ · ${error.message}`);
    throw error;
  }
}
function settings() {
  const u = context.state().user;
  const alerts = context.notifications().preferences;
  const alertSettings = notificationPreferences.map(key => {
    const { label, help } = notificationCategories[key];
    return `<div class="reminder-setting"><span><b id="notification-setting-${key}">${label}</b><small id="notification-help-${key}">${help}</small></span>
      <button type="button" class="switch" role="switch" aria-labelledby="notification-setting-${key}" aria-describedby="notification-help-${key}" aria-checked="${alerts[key]}" data-alert-setting="${key}"><i></i></button></div>`;
  }).join('');
  content('ตั้งค่า', `<h3>รูปลักษณ์</h3><div class="theme-entry"><div><b>${themeName(u.theme)}</b><p>ธีมที่ใช้กับบัญชีของคุณ</p></div>
    <button type="button" class="secondary" data-open-theme>${icon('palette', 17)}ปรับแต่งธีม</button></div>
    <section class="setting-row notification-settings"><h3>การแจ้งเตือนในเว็บ</h3>${alertSettings}</section>
    <div class="dialog-actions"><button type="button" class="secondary" data-panel="account">${icon('user-round',16)}บัญชีผู้ใช้</button>
    ${u.demo ? '' : '<button type="button" class="secondary" data-panel="billing">แพ็กเกจและโควตาโปรเจกต์</button>'}</div>`);
}
function findWorkspaceProject(projectId?: string | null): Project | undefined {
  const ws: Workspace = context.workspace();
  if (!ws || !projectId) return;
  return context.state().projects.find((p: Project) => p.id === projectId && p.workspaceId === ws.id);
}
function findOwnedProject(projectId?: string | null): Project | undefined {
  return context.workspace()?.role === 'owner' ? findWorkspaceProject(projectId) : undefined;
}

function projectDeletionAccess(access:ProjectDeleteReview['access']) {
  if (!access) return '';
  const people = [access.helpers ? `ผู้ช่วย ${access.helpers} คน` : '',access.advisors ? `ที่ปรึกษา ${access.advisors} คน` : ''].filter(Boolean);
  const effects = [
    access.pendingInvitations ? `คำเชิญที่ยังดำเนินการอยู่ ${access.pendingInvitations} รายการ` : '',
    access.activeGrants ? `สิทธิ์ร่วมงาน ${access.activeGrants} รายการ${people.length ? ` (รวม${people.join(' และ ')})` : ''}` : '',
    access.pendingViewInvitations ? `คำเชิญให้ดูโปรเจกต์ ${access.pendingViewInvitations} รายการ` : '',
    access.activeViewGrants ? `สิทธิ์ดูโปรเจกต์ที่แชร์ไว้ ${access.activeViewGrants} รายการ` : '',
    access.publicRead ? 'การเปิดโปรเจกต์ให้อ่านแบบสาธารณะ' : '',
  ].filter(Boolean);
  return effects.length ? `<div data-project-delete-access>
    <h3>สิทธิ์และคำเชิญที่จะยกเลิก</h3>
    <ul class="form-help">${effects.map(effect => `<li>${esc(effect)}</li>`).join('')}</ul>
  </div>` : '';
}

async function loadDeleteReview(form:HTMLFormElement) {
  const summary = form.querySelector<HTMLElement>('[data-delete-summary]');
  const status = form.querySelector<HTMLElement>('[data-delete-status]');
  const reload = form.querySelector<HTMLButtonElement>('[data-delete-review-reload]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const isTask = form.dataset.form === 'task-delete';
  const columnId = form.dataset.columnId;
  const {accountId, workspaceId} = form.dataset;
  const dialog = form.closest('dialog');
  const isCurrent = () => dialog?.open && form.isConnected && context.state()?.user.id === accountId;
  const restoreFocus = document.activeElement === reload;
  delete form.dataset.deleteReview;
  submit.disabled = true;
  reload.disabled = true;
  form.setAttribute('aria-busy','true');
  if (!reload.hidden) status.textContent = 'กำลังตรวจผลกระทบล่าสุด…';
  try {
    const id = encodeURIComponent(form.dataset.id);
    const path = columnId ? `/api/tasks/${id}/board?deleteColumn=${encodeURIComponent(columnId)}`
      : `/api/${isTask ? 'tasks' : 'projects'}/${id}/delete-review${workspaceId ? `?expectedWorkspaceId=${encodeURIComponent(workspaceId)}` : ''}`;
    const review = await apiForAccount(accountId)<ProjectDeleteReview | TaskDeleteReview | BoardColumnDeleteReview>(path);
    if (!isCurrent()) return;
    if ('destinations' in review) {
      const {title,cardCount,destinations} = review;
      summary.innerHTML = `<p>ลบคอลัมน์ <strong>${esc(title)}</strong> หรือไม่?</p>${cardCount ? `
        <p class="form-help">การ์ด ${cardCount} ใบจะย้ายไปคอลัมน์ที่เลือกและคงสถานะเดิม</p>
        <label class="field">ย้ายการ์ดไปที่<select name="destinationId" required>
          <option value="">เลือกคอลัมน์ปลายทาง</option>${destinations.map(column=>`<option value="${esc(column.id)}">${esc(column.title)}</option>`).join('')}
        </select></label>` : ''}`;
      submit.textContent = cardCount ? 'ย้ายการ์ดและลบคอลัมน์' : 'ลบคอลัมน์';
    } else if ('descendants' in review) {
      const {title,descendants,version} = review;
      summary.innerHTML = `<p>งาน <strong>${esc(title)}</strong>${descendants ? ` พร้อมการ์ดและงานย่อยรวม ${descendants} รายการ` : ''} จะย้ายเข้าถังขยะพร้อมความคิดเห็นและประวัติ</p>
        <p class="form-help">คุณสามารถกู้คืนงานได้จากหน้าถังขยะภายใน 30 วัน</p>`;
      form.dataset.reviewVersion = String(version);
    } else {
      const {name,active,trash,access} = review;
      summary.innerHTML = `<p>ยืนยันการลบโปรเจกต์ <strong>${esc(name)}</strong> หรือไม่?</p>
        <p class="form-help">โปรเจกต์ที่ลบแล้วกู้คืนไม่ได้${active ? ` งาน ${active} รายการจะย้ายไปที่รายการงานรวมของพื้นที่ทำงาน` : ''}</p>
        ${trash ? `<p class="form-help">งานในถังขยะ ${trash} รายการจะกู้คืนไปยังรายการงานรวมได้ตามปกติ</p>` : ''}
        ${projectDeletionAccess(access)}`;
      form.dataset.taskCount = String(active);
      form.dataset.projectName = name;
    }
    form.dataset.deleteReview = review.review;
    status.textContent = '';
    reload.hidden = true;
    submit.disabled = false;
    if (restoreFocus) form.querySelector<HTMLButtonElement>('[data-close]')?.focus();
  } catch (error) {
    if (!isCurrent()) return;
    if (error instanceof ApiError && error.code === expectedAccountConflictCode) {
      dialog.close();
      await context.onAccountChanged(accountId);
      return;
    }
    summary.querySelector('[data-delete-skeleton]')?.remove();
    status.textContent = error.message;
    reload.hidden = error instanceof ApiError && error.code === 'project_scope_changed';
    if (restoreFocus && reload.hidden) form.querySelector<HTMLButtonElement>('[data-close]')?.focus();
  } finally {
    form.removeAttribute('aria-busy');
    reload.disabled = false;
  }
}

function deleteReviewDialog(kind:'task-delete'|'project-delete'|'task-board-column-delete', id:string, name:string, columnId?:string, workspaceId?:string) {
  const task = kind === 'task-delete';
  const title = task ? 'ย้ายงานเข้าถังขยะ' : columnId ? 'ลบคอลัมน์' : 'ลบโปรเจกต์';
  const summary = task ? `ย้ายงาน <strong>${esc(name)}</strong> เข้าถังขยะ` : `${title} <strong>${esc(name)}</strong> หรือไม่?`;
  content(title, `<form data-form="${kind}" data-id="${esc(id)}" data-account-id="${esc(context.state().user.id)}"${columnId ? ` data-column-id="${esc(columnId)}"` : ''}${workspaceId ? ` data-workspace-id="${esc(workspaceId)}"` : ''}>
      <div data-delete-summary><p>${summary}</p>
        <div data-delete-skeleton>${contentSkeleton(`กำลังตรวจผลกระทบก่อน${title}…`,'text')}</div></div>
      <div data-delete-status class="form-help" role="status"></div>
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="button" class="secondary" data-delete-review-reload hidden>ตรวจผลกระทบล่าสุด</button>
        ${workspaceId ? projectOperationCheck : ''}
        <button class="danger-btn" type="submit" disabled>${icon('trash-2', 15)}${task ? 'ย้ายเข้าถังขยะ' : title}</button></div>
    </form>`);
  void loadDeleteReview(modal.querySelector(`form[data-form="${kind}"]`));
}

function projectDelete(projectId?: string | null) {
  const project = findOwnedProject(projectId ?? context.ui.projectId);
  if (project) deleteReviewDialog('project-delete',project.id,project.name,undefined,project.workspaceId);
}

async function loadBoardColumnTitle(form:HTMLFormElement) {
  const status = form.querySelector<HTMLElement>('[data-column-title-status]');
  const reload = form.querySelector<HTMLButtonElement>('[data-column-title-reload]');
  reload.disabled = true;
  status.textContent = 'กำลังโหลดชื่อคอลัมน์ล่าสุด…';
  try {
    const id = encodeURIComponent(form.dataset.id);
    const column = encodeURIComponent(form.dataset.columnId);
    const {title} = await api<{title:string}>(`/api/tasks/${id}/board?columnTitle=${column}`);
    if (!form.isConnected) return;
    form.dataset.expectedTitle = title;
    delete form.dataset.columnConflict;
    status.textContent = `ชื่อปัจจุบัน “${title}” ชื่อที่คุณพิมพ์ยังอยู่ในช่องด้านบน`;
    reload.hidden = true;
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    submit.textContent = 'บันทึกชื่อของฉัน';
    submit.disabled = false;
  } catch (error) {
    if (form.isConnected) status.textContent = error.message;
  } finally {
    reload.disabled = false;
    if (form.isConnected) status.focus({preventScroll:true});
  }
}

function panel(type, returned?: BillingReturn, projectWorkspaceId?: string, targetProjectId?:string) {
  const ui = context.ui;
  const user = context.state().user;
  if (type === 'account') return account();
  if (type === 'settings') return settings();
  if (type === 'billing') {
    if (user.demo) return account();
    content('แพ็กเกจและโควตาโปรเจกต์', billingMarkup);
    return bindBillingPanel(modal, context.state().workspaces, returned);
  }
  if (type === 'workspaces') return workspaces();
  if (type === 'members') return members();
  if (type === 'password' && !user.demo) return content('เปลี่ยนรหัสผ่าน', `<form data-form="password">${currentPassword()}
    ${input('รหัสผ่านใหม่', 'password', 'type="password" minlength="8" maxlength="256" required autocomplete="new-password"')}
    ${input('ยืนยันรหัสผ่านใหม่', 'confirmation', 'type="password" minlength="8" maxlength="256" required autocomplete="new-password"')}
    <p class="form-help">อุปกรณ์อื่นต้องเข้าสู่ระบบใหม่ คุณจะได้รับรหัสกู้บัญชีชุดใหม่หลังบันทึก</p>${footer('เปลี่ยนรหัสผ่าน')}</form>`);
  if (type === 'recovery' && !user.demo) return content('สร้างรหัสกู้บัญชีชุดใหม่', `<form data-form="recovery">
    <p class="form-help profile-email">ใช้รหัสกู้บัญชีกับอีเมลเมื่อลืมรหัสผ่าน รหัสชุดเดิมจะหมดอายุทันทีที่สร้างชุดใหม่</p>${currentPassword()}${footer('สร้างรหัสชุดใหม่')}</form>`);
  if (type === 'team' && user.demo) return content('สร้างทีม', `<p>เข้าสู่ระบบด้วยบัญชีของคุณเพื่อสร้างทีมและเชิญสมาชิก</p>${accountActions}`);
  if (type === 'team') return content('สร้างทีม', `<form data-form="team">${input('ชื่อทีม', 'name', 'required maxlength="100" autocomplete="off" autofocus')}
    ${bioField('คำอธิบายทีม', 'description')}${imageEditor('โลโก้ทีม')}${footer('สร้างทีม')}</form>`);
  if (type === 'team-settings') {
    const ws = context.workspace();
    if (user.demo || ws.type !== 'group' || ws.role !== 'owner') return members();
    return content('ตั้งค่าทีม', `<form data-form="team-settings" data-id="${esc(ws.id)}">${input('ชื่อทีม', 'name', `required maxlength="100" autofocus value="${esc(ws.name)}"`)}
      ${bioField('คำอธิบายทีม', 'description', ws.description)}${imageEditor('โลโก้ทีม', entityImageSrc('workspaces', ws.id, ws.imageUrl))}${footer('บันทึกข้อมูลทีม')}</form>
      <div class="dialog-actions"><button type="button" class="secondary" data-panel="billing">ดูแพ็กเกจและโควตาทีม</button></div>`);
  }
  if (type === 'workspace-logo') {
    const ws = context.workspace();
    if (ws.role !== 'owner') return members();
    return content('รูปพื้นที่ทำงาน', `<form data-form="workspace-logo" data-id="${esc(ws.id)}">${imageEditor('โลโก้ ' + ws.name, entityImageSrc('workspaces', ws.id, ws.imageUrl))}${footer('บันทึกรูป')}</form>`);
  }
  if (type === 'transfer-ownership') {
    const ws = context.workspace();
    if (user.demo || ws.type !== 'group' || ws.role !== 'owner') return members();
    const candidates = context.state().people.filter((person:Person)=>ws.memberIds.includes(person.id) && person.id !== user.id);
    return content('โอนสิทธิ์หัวหน้าทีม', `<form data-form="transfer-ownership" data-id="${esc(ws.id)}">
      <label class="field">สมาชิกที่จะเป็นหัวหน้าทีม<select name="userId" required>
        <option value="">เลือกสมาชิกทีม</option>${options(Object.fromEntries(candidates.map(person=>[person.id,person.name])), '')}
      </select></label>
      <p class="form-help">สมาชิกที่เลือกจะได้สิทธิ์จัดการทีม คุณจะเป็นสมาชิกทีมและเลือกถอนตัวจากทีมได้</p>
      ${footer('โอนสิทธิ์หัวหน้าทีม')}</form>`);
  }
  if (type === 'leave') {
    const ws = context.workspace();
    if (user.demo || ws.type !== 'group' || ws.role === 'owner') return members();
    return content('ถอนตัวจากทีม', `<form data-form="leave" data-id="${esc(ws.id)}"><p>ยืนยันการถอนตัวจาก ${esc(ws.name)}? คุณจะเข้าถึงงานของทีมนี้ได้อีกครั้งเมื่อเข้าร่วมด้วยรหัสเชิญใหม่</p>${footer('ยืนยันถอนตัวจากทีม')}</form>`);
  }
  if (type === 'workspace') return content('สร้างพื้นที่ทำงาน', `<form data-form="workspace">${input('ชื่อพื้นที่ทำงาน', 'name', 'required maxlength="100" autocomplete="off" autofocus')}<label class="field">ประเภทพื้นที่<select name="type">${options({ personal: 'ส่วนตัว', organization: 'องค์กร' }, 'personal')}</select></label>${imageEditor('โลโก้พื้นที่ทำงาน')}${footer('สร้างพื้นที่')}</form>`);
  if (type === 'project' || type === 'project-choose-workspace') {
    const chooseWorkspace = type === 'project-choose-workspace';
    const ws: Workspace | undefined = projectWorkspaceId
      ? context.state().workspaces.find((item: Workspace) => item.id === projectWorkspaceId) : context.workspace();
    if (!chooseWorkspace && !canCreateWorkspaceProject(ws?.role, ws?.type)) return;
    const destination = projectDestinationField(context.state().workspaces, chooseWorkspace ? undefined : ws);
    content('สร้างโปรเจกต์', `<form data-form="project"${user.demo ? ' data-demo' : ''}>${destination}${projectCreationQuotaMarkup}<div data-project-creation-fields inert>
      ${input('ชื่อโปรเจกต์', 'name', 'required maxlength="100" autocomplete="off"')}${projectDetailsFields()}
      ${projectAssigneeFields('ผู้ที่เลือกจะเป็นสมาชิกโปรเจกต์ด้วย')}${projectColorFields(defaultProjectColor)}${planFields()}${imageEditor('ภาพปกโปรเจกต์')}</div>
      ${creationDestination(chooseWorkspace ? 'เลือกพื้นที่ทำงาน' : ws.name,'project-save-destination')}${footer('สร้างโปรเจกต์','project-save-destination')}</form>`);
    const form = modal.querySelector<HTMLFormElement>('form[data-form="project"]');
    fillProjectAssignees(form, chooseWorkspace ? undefined : ws);
    void refreshProjectCreationQuota(form);
    return;
  }
  if (type === 'project-plan') {
    const project = findWorkspaceProject(targetProjectId ?? ui.projectId);
    if (!project?.canManage) return;
    const owner = context.workspace()?.role === 'owner';
    return content('ตั้งค่าโปรเจกต์', `<form data-form="project-plan" data-id="${esc(project.id)}" data-workspace-id="${esc(project.workspaceId)}">
      <div class="project-settings-fields">
      <p class="form-help" data-project-draft-status role="status"></p>
      <div class="billing-account project-detail-conflict" data-project-conflict hidden>
        <p class="form-help" data-project-conflict-message role="status" tabindex="-1"></p>
        <dl hidden></dl><button type="button" class="secondary" data-reload-project-details>ดูข้อมูลล่าสุด</button>
      </div>
      <section class="project-settings-group"><h3>ข้อมูลโปรเจกต์</h3>
        ${input('ชื่อโปรเจกต์','name',`required maxlength="100" autocomplete="off" value="${esc(project.name)}"`)}${projectDetailsFields(project)}</section>
      <section class="project-settings-group"><h3>${owner ? 'สีและภาพปก' : 'สีโปรเจกต์'}</h3>
        ${projectColorFields(project.color)}${owner ? imageEditor('ภาพปกโปรเจกต์', entityImageSrc('projects', project.id, project.imageUrl)) : ''}
        <div data-project-cover-note hidden><p class="form-help" role="status">เลือกไฟล์รูปปกใหม่ก่อนบันทึกร่าง</p>
          <button type="button" class="secondary" data-skip-project-cover>ใช้เฉพาะร่างข้อมูล</button></div></section>
      <section class="project-settings-group"><h3>ขั้นตอนสำหรับงานใหม่</h3>${planFields(project.workflow, project.requiresTest)}</section>
      ${owner ? `<section class="project-settings-operations"><h3>ย้ายหรือลบโปรเจกต์</h3><div class="dialog-actions">
        ${!user.demo && projectMoveDestinations(context.workspace(), context.state().workspaces).length ? `<button type="button" class="secondary" data-panel="project-move">${icon('arrow-right', 16)}ย้ายโปรเจกต์</button>` : ''}
        <button type="button" class="text-btn danger" data-panel="project-delete">${icon('trash-2', 16)}ลบโปรเจกต์</button>
      </div></section>` : ''}
      </div><div class="form-footer project-settings-save">
        <button type="button" class="text-btn" data-discard-project-draft hidden>ล้างฉบับร่าง</button>
        <button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="submit" class="primary">บันทึกโปรเจกต์</button>
      </div></form>`);
  }
  if (type === 'project-move') {
    const project = findOwnedProject(targetProjectId ?? ui.projectId);
    const source: Workspace = context.workspace();
    if (!project || source.role !== 'owner' || user.demo) return;
    const destinations = projectMoveDestinations(source, context.state().workspaces);
    return content('ย้ายโปรเจกต์', destinations.length ? `<form data-form="project-move-preview" data-id="${esc(project.id)}" data-workspace-id="${esc(project.workspaceId)}">
      <p class="form-help">ย้าย ${esc(project.name)} จาก ${esc(source.name)} พร้อมงาน การ์ด งานย่อย และเช็กลิสต์</p>
      <label class="field">พื้นที่ปลายทาง<select name="destinationId" required autofocus><option value="">เลือกพื้นที่</option>
      ${destinations.map(w => `<option value="${esc(w.id)}" data-option-image="${esc(entityImageSrc('workspaces', w.id, w.imageUrl))}" data-option-icon="${spaceIconName(w)}">${esc(w.name)} · ${wsLabel[w.type]}</option>`).join('')}</select></label>
      ${footer('ตรวจสอบก่อนย้าย')}</form>` : '<p>ยังไม่มีพื้นที่ปลายทางที่ย้ายได้ จากพื้นที่ส่วนตัว คุณสามารถย้ายไปกลุ่มที่คุณมีสิทธิ์สร้างโปรเจกต์ได้</p>');
  }
  if (type === 'project-delete') return projectDelete(targetProjectId ?? ui.projectId);
  if (type === 'join') return content('ใช้รหัสเชิญ', `<form data-form="join">${input('รหัสเชิญ', 'token', 'required maxlength="128" spellcheck="false" autocomplete="off" autofocus')}${footer('เข้าร่วม')}</form>`);
  if (type === 'filters') {
    const statuses = ui.page === 'project' ? Object.fromEntries(taskBoardStatuses.map(status => [status,statusLabel[status]])) : statusLabel;
    return content('ตัวกรองงาน', `<form data-form="filters"><label class="field">สถานะ<select name="status">${options({ '': 'ทุกสถานะ', ...statuses }, ui.status)}</select></label><label class="field">ความสำคัญ<select name="priority">${options({ '': 'ทุกระดับ', ...priorityLabel }, ui.priority)}</select></label><div class="form-footer"><button type="button" class="secondary" data-clear>ล้างตัวกรอง</button><button class="primary" type="submit">แสดงงาน</button></div></form>`);
  }
}
export function showDialog(type, itemId?: string, returned?: BillingReturn, onTaskDeleted?:()=>void, settingsNavigation?:ProjectSettingsNavigation) {
  const columnAction = ['task-board-column-rename', 'task-board-column-delete', 'task-board-column-move'].includes(type);
  if (!columnAction && !['account', 'settings', 'billing', 'feedback', 'workspaces', 'workspace', 'team', 'team-settings', 'project', 'project-choose-workspace', 'project-plan', 'project-delete', 'project-operation-recovery', 'join', 'filters', 'members', 'task-folder-create', 'task-folder-move', 'task-folder-manage', 'task-project-move', 'task-plan-copy', 'task-delete', 'task-board-card-move'].includes(type)) return;
  if (type === 'project-choose-workspace' && !context.state().workspaces.some(isProjectDestination)) return;
  if (type === 'project') {
    const ws: Workspace | undefined = context.workspace();
    if (!canCreateWorkspaceProject(ws?.role, ws?.type)) return;
  }
  const targetProject = type === 'project-delete' ? findOwnedProject(itemId ?? context.ui.projectId) : null;
  if (type === 'project-delete' && !targetProject) return;
  const planProjectId = type === 'project-plan' ? itemId : undefined;
  if (type === 'project-plan') {
    const project = findWorkspaceProject(planProjectId ?? context.ui.projectId);
    if (!project?.canManage) return;
  }
  const task:Task | undefined = ['task-folder-move', 'task-project-move', 'task-plan-copy', 'task-delete', 'task-board-card-move'].includes(type)
    ? context.state().tasks.find(item => item.id === itemId) : undefined;
  const folderProject = context.ui.page === 'project' ? findWorkspaceProject(context.ui.projectId) : undefined;
  const sharedFolders = folderProject?.taskFolders;
  if (type.startsWith('task-folder-') && folderProject && context.workspace()?.type === 'group'
    && !context.state().user.demo && (!sharedFolders || !folderProject.canCreateTask)) return;
  const folder = type === 'task-folder-manage' ? (sharedFolders ?? context.state().taskFolders)?.find(item => item.id === itemId) : null;
  const folderPath = sharedFolders ? `/api/projects/${encodeURIComponent(folderProject.id)}/task-folders` : '/api/task-folders';
  const currentFolderId = task && ((sharedFolders ? task.projectFolderId : context.state().taskFolderIds?.[task.id]) ?? '');
  const boardParent = columnAction || type === 'task-board-card-move' ? context.boardTask() : null;
  const boardColumnName = (columnId?: string) => boardParent && columnId ? taskBoardColumnTitle(boardParent.board ?? {},columnId) : null;
  const columnName = columnAction ? boardColumnName(itemId) : null;
  function focusColumn(columnId = itemId) {
    if (!boardParent || context.boardTask()?.id !== boardParent.id) return;
    const trigger = columnId ? document.querySelector<HTMLElement>(`[data-column-menu-trigger="${CSS.escape(columnId)}"]`) : null;
    (trigger ?? document.querySelector<HTMLElement>('[data-add-board-column]'))?.focus();
  }
  if (type === 'task-folder-move' && (!task || sharedFolders && (!sharedFolders.length || task.projectId !== folderProject.id
    || task.shared || task.workAccessRootId && !task.canEdit))) return;
  if (type === 'task-project-move' && (!task || task.teamPlan || task.parentId || task.shared || task.canEdit === false || task.canManageStructure === false)) return;
  if (type === 'task-plan-copy' && (!task?.teamPlan || task.shared || task.workAccessRootId || task.publishedViewOnly)) return;
  if (type === 'task-delete' && (!task || !task.canDelete)) return;
  if (type === 'task-folder-manage' && !folder) return;
  const moveBoardCards = type === 'task-board-column-move' && boardParent?.canManageBoardCards;
  if (columnAction && (!columnName || !moveBoardCards && (!boardParent?.canEdit || boardParent.canManageStructure === false))) return;
  if (type === 'task-board-card-move' && (!boardParent || !canMoveCardsOnBoard(boardParent,context.state()) || !task || task.parentId !== boardParent.id || !canMoveAcrossBoardColumns(task))) return;
  const accountId = context.state().user.id;
  const recoveryEntries = type === 'project-operation-recovery' ? pendingProjectOperations(accountId) : [];
  if (type === 'project-operation-recovery' && (!recoveryEntries.length || context.state().user.demo)) return;
  const requestTaskChange = apiForAccount(accountId);
  closeDialog();
  const el = document.createElement('dialog');
  const sameAccount = () => context.state()?.user.id === accountId;
  async function handleAccountChange(error:unknown) {
    if (!(error instanceof ApiError) || error.code !== expectedAccountConflictCode) return false;
    if (el.open) el.close();
    if (sameAccount()) await context.onAccountChanged(accountId);
    return true;
  }
  const projectOperations = new WeakMap<HTMLFormElement,ProjectOperation>();
  let taskProjectReview:TaskProjectMoveReview | undefined;
  function canSubmitTaskProjectMove(form:HTMLFormElement) {
    if (form.dataset.taskProjectSaved) return true;
    const select = form.querySelector<HTMLSelectElement>('[name="projectId"]');
    return Boolean(taskProjectReview && !select.disabled && select.selectedOptions.length && !select.selectedOptions[0].disabled
      && (select.value || null) !== taskProjectReview.projectId);
  }
  async function loadTaskProjectReview(form:HTMLFormElement) {
    if (!sameAccount()) return;
    const select = form.querySelector<HTMLSelectElement>('[name="projectId"]');
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    const reload = form.querySelector<HTMLButtonElement>('[data-task-project-review]');
    const status = form.querySelector<HTMLElement>('[data-task-project-status]');
    const skeleton = form.querySelector<HTMLElement>('[data-task-project-loading]');
    const previous = taskProjectReview;
    const requested = previous ? select.value : undefined;
    const compare = previous && requested !== (previous.projectId ?? '');
    const restoreFocus = document.activeElement === reload;
    select.disabled = submit.disabled = reload.disabled = true;
    form.setAttribute('aria-busy','true');
    if (skeleton.hidden) status.textContent = 'กำลังตรวจตำแหน่งล่าสุด…';
    try {
      const path = `/api/tasks/${encodeURIComponent(form.dataset.id)}/project-move?expectedWorkspaceId=${encodeURIComponent(form.dataset.workspaceId)}`;
      const review = await requestTaskChange<TaskProjectMoveReview>(path);
      if (!el.open || !form.isConnected || !sameAccount()) return;
      if (review.accountId !== accountId) { el.close(); await context.onAccountChanged(accountId); return; }
      taskProjectReview = review;
      const options = review.destinations.filter(item => item.id !== review.projectId);
      const sourceName = review.projectName ?? (review.projectId ? 'โปรเจกต์ปัจจุบัน' : 'ไม่ระบุโปรเจกต์');
      form.querySelector('[data-task-project-title]').textContent = review.title;
      form.querySelector('[data-task-current-project]').textContent = sourceName;
      select.replaceChildren(new Option('ไม่ระบุโปรเจกต์',''),
        ...(review.projectId ? [new Option(sourceName,review.projectId)] : []),
        ...options.map(item => new Option(item.name,item.id)));
      select.value = compare ? requested : review.projectId ?? '';
      delete form.dataset.taskProjectDestinationUnavailable;
      if (select.selectedIndex === -1) {
        const placeholder = new Option('เลือกปลายทางใหม่','',true,true);
        placeholder.disabled = true;
        select.prepend(placeholder);
        select.selectedIndex = 0;
        form.dataset.taskProjectDestinationUnavailable = '1';
        status.textContent = 'ปลายทางที่เลือกไว้ใช้ไม่ได้แล้ว กรุณาเลือกใหม่';
      } else if (previous) {
        status.textContent = compare && (requested || null) === review.projectId
          ? 'งานอยู่ที่ปลายทางที่เลือกแล้ว'
          : 'ตรวจตำแหน่งล่าสุดแล้ว กรุณาตรวจปลายทางก่อนบันทึก';
      } else status.textContent = !options.length && !review.projectId ? 'ยังไม่มีโปรเจกต์ปลายทางที่ย้ายได้' : '';
      reload.hidden = true;
      select.disabled = false;
      submit.disabled = !canSubmitTaskProjectMove(form);
      const create = form.querySelector<HTMLElement>('[data-create-task-destination]');
      if (create) create.hidden = Boolean(options.length || review.projectId);
      if (restoreFocus) select.focus({preventScroll:true});
    } catch (error) {
      if (await handleAccountChange(error) || !el.open || !form.isConnected || !sameAccount()) return;
      status.textContent = error.message || 'โหลดตำแหน่งล่าสุดไม่ได้ กรุณาลองอีกครั้ง';
      reload.hidden = error instanceof ApiError && error.code === taskProjectMoveScopeChangedCode;
      if (restoreFocus && reload.hidden) el.querySelector<HTMLButtonElement>('[data-close]')?.focus({preventScroll:true});
    } finally {
      skeleton.hidden = true;
      reload.disabled = false;
      form.removeAttribute('aria-busy');
    }
  }
  const projectPath = (form:HTMLFormElement) => `/api/projects/${encodeURIComponent(form.dataset.id)}`;
  const projectOperationStatus = (form:HTMLFormElement) => form.querySelector<HTMLElement>('[data-project-operation-status], [data-delete-status]');
  async function loadProjectMoveReview(form:HTMLFormElement, destinationId:string) {
    const expectedWorkspaceId = form.dataset.workspaceId;
    const result = await requestTaskChange<ProjectMoveReview>(`${projectPath(form)}/move`, 'POST', {destinationId,expectedWorkspaceId});
    if (!el.open || !form.isConnected || !sameAccount()) return;
    const { review, projectName, sourceName, destinationName, tasks, cards, subtasks, trash, removedAssignees, removedAssignments,
      revokedShares, revokedProjectManagers, removedProjectAssignees } = result;
    content('ยืนยันย้ายโปรเจกต์', `<form data-form="project-move-confirm" data-id="${esc(form.dataset.id)}" data-workspace-id="${esc(expectedWorkspaceId)}" data-project-name="${esc(projectName)}" data-move-review="${esc(review)}">
      <input type="hidden" name="destinationId" value="${esc(destinationId)}">
      <p>ย้าย <strong>${esc(projectName)}</strong> จาก <strong>${esc(sourceName)}</strong> ไป <strong>${esc(destinationName)}</strong> พร้อมงานหลัก ${tasks} งาน การ์ด ${cards} ใบ งานย่อย ${subtasks} งาน และเช็กลิสต์ทั้งหมด</p>
      ${trash ? `<p class="form-help">งานในถังขยะ ${trash} รายการจะย้ายไปพร้อมโปรเจกต์และยังอยู่ในถังขยะ</p>` : ''}
      <p class="form-help">สมาชิกพื้นที่ปลายทางจะเข้าถึงโปรเจกต์นี้ตามสิทธิ์ของพื้นที่</p>
      ${removedProjectAssignees.length ? `<p class="form-help">นำ ${esc(removedProjectAssignees.join(', '))} ออกจากรายชื่อผู้รับผิดชอบโปรเจกต์</p>` : ''}
      ${removedAssignments ? `<p class="form-help">นำผู้รับผิดชอบออกจากงาน ${removedAssignments} การมอบหมาย${removedAssignees.length ? ` (${esc(removedAssignees.join(', '))})` : ''}</p>` : ''}
      ${revokedShares ? `<p class="form-help">ยกเลิกสิทธิ์แชร์และคำเชิญเดิมรวม ${revokedShares} รายการ</p>` : ''}
      ${revokedProjectManagers ? `<p class="form-help">ถอนสิทธิ์ผู้ช่วยจัดการ ${revokedProjectManagers} คนเมื่อย้ายพื้นที่</p>` : ''}
      <div class="form-help" data-project-operation-status role="status"></div>
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="button" class="secondary" data-project-move-review hidden>ตรวจผลกระทบล่าสุด</button>
        ${projectOperationCheck}<button type="submit" class="primary">ยืนยันการย้าย</button></div>
      <button type="button" class="text-btn" data-panel="project-move">เลือกพื้นที่อีกครั้ง</button></form>`);
    el.querySelector<HTMLElement>('.form-footer [data-close]')?.focus();
  }
  async function finishProjectOperation(form:HTMLFormElement, operation:ProjectOperation) {
    operation.saved = true;
    markProjectOperationSaved(accountId,operation.body.requestId);
    delete form.dataset.projectOperationExpired;
    form.querySelector<HTMLButtonElement>('[data-project-operation-check]').hidden = true;
    const choose = form.querySelector<HTMLButtonElement>('[data-panel="project-move"]');
    if (choose) choose.hidden = true;
    form.querySelector<HTMLButtonElement>('[type="submit"]').textContent = 'โหลดข้อมูลล่าสุดอีกครั้ง';
    setLoadingNotice(el, 'กำลังโหลดข้อมูลล่าสุด…');
    const movedTo = operation.body.destinationId;
    try { await context.refreshProjectOperation(); }
    catch {
      projectOperationStatus(form).textContent = `บันทึกการ${movedTo ? 'ย้าย' : 'ลบ'}แล้ว กรุณากดโหลดข้อมูลล่าสุดอีกครั้ง`;
      return;
    }
    if (!sameAccount()) return;
    forgetProjectOperation(accountId,operation.body.requestId);
    context.syncProjectOperationRecovery();
    if (movedTo) {
      const opened = el.open && context.openMovedProject(form.dataset.id,movedTo);
      if (el.open) el.close();
      context.notify(opened ? 'ย้ายโปรเจกต์แล้ว' : 'บันทึกการย้ายแล้ว ดูตำแหน่งปัจจุบันได้จากรายการโปรเจกต์');
    } else {
      if (el.open) el.close();
      context.notify(Number(form.dataset.taskCount) > 0 ? 'ลบโปรเจกต์แล้ว งานในโปรเจกต์ย้ายไปรายการรวม' : 'ลบโปรเจกต์แล้ว');
    }
  }
  function reportUnknownProjectOperation(form:HTMLFormElement, operation:ProjectOperation, checked = false) {
    const expired = Date.now() >= operation.expiresAt;
    projectOperationStatus(form).textContent = expired ? 'หมดเวลาลองส่งคำขอเดิม กรุณาตรวจผลหรือเปิดรายการโปรเจกต์ล่าสุด'
      : checked ? 'ยังไม่พบผลการบันทึก คุณสามารถตรวจอีกครั้งหรือลองส่งคำขอเดิม'
      : 'ยังยืนยันผลการบันทึกไม่ได้ กรุณาตรวจผล หรือลองส่งคำขอเดิม';
    form.querySelector<HTMLButtonElement>('[data-project-operation-check]').hidden = false;
    form.querySelector<HTMLButtonElement>('[type="submit"]').textContent = 'ลองส่งคำขอเดิม';
    if (expired) form.dataset.projectOperationExpired = '1';
    const choose = form.querySelector<HTMLButtonElement>('[data-panel="project-move"]');
    if (choose) choose.hidden = true;
  }
  async function saveProjectOperation(form:HTMLFormElement, data:Record<string,FormDataEntryValue>) {
    const destinationId = form.dataset.form === 'project-move-confirm' ? String(data.destinationId) : undefined;
    let operation = projectOperations.get(form);
    if (!operation) {
      operation = {
        body:{requestId:createRequestId(),expectedWorkspaceId:form.dataset.workspaceId,review:form.dataset.moveReview ?? form.dataset.deleteReview,destinationId},
        expiresAt:Date.now() + projectOperationLifetime,
        saved:false,uncertain:false,
      };
      projectOperations.set(form,operation);
    }
    if (!operation.saved) {
      if (Date.now() >= operation.expiresAt) { reportUnknownProjectOperation(form,operation); return; }
      if (!context.state().user.demo) {
        rememberProjectOperation(accountId,{kind:destinationId ? 'move' : 'delete',projectId:form.dataset.id,
          projectName:(form.dataset.projectName ?? '').slice(0,100),requestId:operation.body.requestId,
          startedAt:operation.expiresAt - projectOperationLifetime});
        context.syncProjectOperationRecovery();
      }
      try {
        const path = destinationId ? `${projectPath(form)}/move` : projectPath(form);
        const result = await requestTaskChange<{ok:boolean}>(path, destinationId ? 'POST' : 'DELETE', operation.body);
        if (!result?.ok) throw new Error('ยังยืนยันผลการบันทึกไม่ได้');
      } catch (error) {
        if (error instanceof ApiError && error.status < 500 && ![408,429].includes(error.status)) {
          if (!operation.uncertain || ['project_scope_changed','project_move_review_changed',projectDeleteReviewChangedCode].includes(error.code)) {
            forgetProjectOperation(accountId,operation.body.requestId);
            if (sameAccount()) context.syncProjectOperationRecovery();
          }
          throw error;
        }
        operation.uncertain = true;
        if (el.open && sameAccount()) reportUnknownProjectOperation(form,operation);
        return;
      }
    }
    if (sameAccount()) await finishProjectOperation(form,operation);
  }
  async function readProjectOperation(form:HTMLFormElement, checkResult:boolean) {
    const operation = projectOperations.get(form);
    if (!sameAccount() || checkResult && !operation) return;
    const status = projectOperationStatus(form);
    const close = el.querySelector<HTMLButtonElement>('.dialog-head [data-close]');
    el.dataset.saving = '1';
    form.inert = close.disabled = true;
    status.textContent = checkResult ? 'กำลังตรวจผลการบันทึก…' : 'กำลังตรวจผลกระทบล่าสุด…';
    try {
      if (!checkResult) {
        await loadProjectMoveReview(form,String(new FormData(form).get('destinationId')));
        return;
      }
      const saved = await checkProjectOperation(accountId,form.dataset.id,operation.body.requestId);
      if (!el.open || !form.isConnected || !sameAccount()) return;
      if (saved) await finishProjectOperation(form,operation);
      else reportUnknownProjectOperation(form,operation,true);
    } catch (error) {
      if (await handleAccountChange(error) || !el.open || !form.isConnected || !sameAccount()) return;
      status.textContent = checkResult ? 'ตรวจผลการบันทึกไม่ได้ กรุณาตรวจอีกครั้ง' : error.message;
      if (!checkResult && error instanceof ApiError && error.code === 'project_scope_changed') {
        form.querySelector<HTMLButtonElement>('[data-project-move-review]').hidden = true;
      }
    } finally {
      form.inert = close.disabled = false;
      form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = Boolean(form.dataset.projectOperationExpired || form.dataset.moveReviewInvalid);
      setLoadingNotice(el);
      delete el.dataset.saving;
      if (el.open && form.isConnected && !el.contains(document.activeElement)) {
        const focus = [...form.querySelectorAll<HTMLButtonElement>('[data-project-operation-check], [data-project-move-review], [type="submit"]')]
          .find(button => !button.hidden && !button.disabled);
        (focus ?? close).focus({preventScroll:true});
      }
    }
  }
  async function checkRecoveredProjectOperation(button:HTMLButtonElement,entry:PendingProjectOperation) {
    const row = button.closest<HTMLLIElement>('[data-project-operation-row]');
    const status = row.querySelector<HTMLElement>('[role="status"]');
    const dismiss = row.querySelector<HTMLButtonElement>('[data-dismiss-project-operation]');
    const isCurrent = () => el.open && row.isConnected && sameAccount();
    button.disabled = dismiss.disabled = true;
    status.textContent = 'กำลังตรวจผลการบันทึก…';
    try {
      const saved = row.dataset.saved === '1' || await checkProjectOperation(accountId,entry.projectId,entry.requestId);
      if (!isCurrent()) return;
      if (saved) {
        row.dataset.saved = '1';
        markProjectOperationSaved(accountId,entry.requestId);
        const result = entry.kind === 'move' ? 'บันทึกการย้ายแล้ว' : 'บันทึกการลบแล้ว';
        status.textContent = `${result} กำลังโหลดข้อมูลล่าสุด…`;
        try {
          await context.refreshProjectOperation();
          if (sameAccount()) {
            forgetProjectOperation(accountId,entry.requestId);
            context.syncProjectOperationRecovery();
          }
          if (isCurrent()) {
            status.textContent = result;
            button.hidden = true;
          }
        } catch {
          if (isCurrent()) status.textContent = `${result} แต่โหลดข้อมูลล่าสุดไม่ได้ กรุณาลองอีกครั้ง`;
        }
        button.textContent = 'โหลดข้อมูลล่าสุดอีกครั้ง';
        button.setAttribute('aria-label',`โหลดข้อมูลล่าสุดอีกครั้ง · ${row.querySelector('h3').textContent}`);
      } else {
        const expired = Date.now() - entry.startedAt >= projectOperationLifetime;
        status.textContent = expired ? 'ไม่พบหลักฐานในช่วงที่เก็บผล กรุณาดูสถานะจากรายการโปรเจกต์'
          : 'ยังไม่พบผลการบันทึก คุณสามารถตรวจอีกครั้งได้';
      }
    } catch (error) {
      if (await handleAccountChange(error) || !isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) {
        await context.onAccountChanged(accountId);
        return;
      }
      status.textContent = 'ตรวจผลการบันทึกไม่ได้ กรุณาลองอีกครั้ง';
    } finally {
      button.disabled = dismiss.disabled = false;
      if (isCurrent() && (document.activeElement === document.body || document.activeElement === button && button.hidden)) {
        (button.hidden ? dismiss : button).focus({preventScroll:true});
      }
    }
  }
  let memberProfileRequest: AbortController | undefined;
  modal = el;
  el.className = 'app-dialog';
  document.body.append(el);
  if (type === 'feedback' && !context.state().user.demo) {
    mountFeedbackDialog(el,{
      accountId:context.state().user.id,
      page:context.ui.page,
      restoreFocus:()=>{
        if (modal !== el) return;
        modal = null;
        if (document.activeElement === document.body)
          (document.querySelector<HTMLElement>('[data-new-feedback]') ?? document.querySelector<HTMLElement>('[data-action="feedback"]'))?.focus({preventScroll:true});
      },
    });
    return;
  }
  let boardMove: BoardMoveRequest | undefined;
  function explainBoardMove(sourceId: string, cards: Task[]) {
    const form = el.querySelector<HTMLFormElement>('[data-form^="task-board-"]');
    const select = form.querySelector<HTMLSelectElement>('[name="destinationId"]');
    const explanation = form.querySelector('[data-board-move-waiting]');
    function update() {
      if (form.dataset.moveSaved || select.disabled) return;
      const selected = new Set(new FormData(form).getAll('taskId'));
      const active = form.dataset.form === 'task-board-card-move' ? cards : cards.filter(card=>selected.has(card.id));
      const names = new Set<string>();
      const hasUnfinished = active.some(card=>card.hasUnfinishedSubtasks) && [...select.options].some(option=>option.value === 'done');
      for (const option of select.options) {
        if (!option.value || option.value === sourceId) continue;
        const blockers = boardMoveBlockers(active,option.value);
        option.disabled = blockers.length > 0 || option.value === 'done' && hasUnfinished;
        for (const name of blockers) names.add(name);
      }
      if (select.selectedOptions[0]?.disabled) select.value = '';
      explanation.textContent = [hasUnfinished ? unfinishedSubtasksMessage : '',
        names.size ? `บางสถานะยังย้ายไม่ได้ · รอให้ ${[...names].join(', ')} เสร็จก่อน` : ''].filter(Boolean).join(' · ');
      form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = !active.length || ![...select.options].some(option=>option.value && !option.disabled);
    }
    form.addEventListener('change',event=>{ if ((event.target as HTMLInputElement).name === 'taskId') update(); });
    update();
  }
  if (type === 'task-board-column-rename' && boardParent && columnName) {
    content('เปลี่ยนชื่อคอลัมน์', `<form data-form="task-board-column-rename" data-id="${esc(boardParent.id)}" data-column-id="${esc(itemId)}" data-expected-title="${esc(columnName)}">
      ${input('ชื่อคอลัมน์', 'title', `value="${esc(columnName)}" required maxlength="80" autofocus`)}
      <div class="billing-account project-detail-conflict" data-column-title-conflict hidden>
        <p class="form-help" data-column-title-status role="status" tabindex="-1"></p>
        <button type="button" class="secondary" data-column-title-reload>ดูชื่อคอลัมน์ล่าสุด</button>
      </div>${footer('บันทึก')}
    </form>`);
  } else if (type === 'task-board-card-move' && boardParent && task) {
    const board = boardParent.board ?? {};
    const ids = taskBoardColumnIds(board);
    const sourceColumnId = taskBoardColumn(task, ids);
    const sourceName = boardColumnName(sourceColumnId) ?? sourceColumnId;
    const destinations = ids.filter(id => id !== sourceColumnId).map(id => `<option value="${esc(id)}">${esc(boardColumnName(id) ?? id)}</option>`).join('');
    content('ย้ายงานไปคอลัมน์อื่น', `<p class="form-help"><strong>${esc(task.title)}</strong> · คอลัมน์ปัจจุบัน: ${esc(sourceName)}</p>
      <p class="form-help">ย้ายเฉพาะงานนี้ งานอื่นจะยังอยู่ในคอลัมน์เดิมและคอลัมน์จะไม่ถูกลบ</p>
      <form data-form="task-board-card-move" data-id="${esc(boardParent.id)}" data-task-id="${esc(task.id)}" data-source-column-id="${esc(sourceColumnId)}">
        <label class="field">ย้ายไปคอลัมน์<select name="destinationId" required autofocus><option value="">เลือกคอลัมน์ปลายทาง</option>${destinations}</select></label>
        <p class="form-help" data-board-move-waiting aria-live="polite"></p>
        ${footer('ย้ายงาน')}</form>`);
    explainBoardMove(sourceColumnId,[task]);
  } else if (type === 'task-board-column-move' && boardParent && columnName) {
    const board = boardParent.board ?? {};
    const ids = taskBoardColumnIds(board);
    const cards = context.state().tasks
      .filter((item: Task) => item.parentId === boardParent.id && taskBoardColumn(item, ids) === itemId)
      .sort((a: Task, b: Task) => (a.boardPlacement?.rank ?? Infinity) - (b.boardPlacement?.rank ?? Infinity));
    const movableCount = cards.filter(canMoveAcrossBoardColumns).length;
    const destinations = ids.filter(id => id !== itemId).map(id => `<option value="${esc(id)}">${esc(boardColumnName(id) ?? id)}</option>`).join('');
    content('ย้ายงานจากคอลัมน์', `<p class="form-help">เลือกเฉพาะงานที่ต้องการย้ายจาก <strong>${esc(columnName)}</strong> งานอื่นจะยังอยู่ในคอลัมน์เดิมและคอลัมน์นี้จะไม่ถูกลบ</p>
      <form data-form="task-board-column-move" data-id="${esc(boardParent.id)}" data-column-id="${esc(itemId)}">
        <fieldset class="board-move-fieldset"><legend>เลือกงานที่ต้องการย้าย (${movableCount} งาน)</legend>
          <div class="board-move-list">${cards.map((card: Task) => {
            const movable = canMoveAcrossBoardColumns(card);
            const reason = card.boardMoveBlockedByMembership ? boardMoveMembershipMessage : 'คุณไม่มีสิทธิ์ย้ายการ์ดนี้';
            return `<label class="board-move-item"><input type="checkbox" name="taskId" value="${esc(card.id)}"${movable ? movableCount === 1 ? ' checked' : '' : ' disabled'}><span>${esc(card.title)}${movable ? '' : `<small class="form-help">${reason}</small>`}</span></label>`;
          }).join('')}</div>
        </fieldset>
        <label class="field">ย้ายไปคอลัมน์<select name="destinationId" required autofocus><option value="">เลือกคอลัมน์ปลายทาง</option>${destinations}</select></label>
        <p class="form-help" data-board-move-waiting aria-live="polite"></p>
        ${footer('ย้ายงานที่เลือก')}</form>`);
    explainBoardMove(itemId,cards);
  } else if (columnName) {
    deleteReviewDialog('task-board-column-delete',boardParent.id,columnName,itemId);
  } else if (type === 'task-folder-create') {
    const state = context.state();
    const sources = sharedFolders && state.taskFolders?.length ? `<label class="field">โฟลเดอร์ต้นทาง<select name="moveFolderId">
      <option value="">สร้างใหม่</option>${state.taskFolders.map(item =>
        `<option value="${esc(item.id)}">ย้ายจากส่วนตัว · ${esc(item.name)}</option>`).join('')}
      </select></label>` : '';
    const title = sharedFolders ? 'สร้างโฟลเดอร์ทีม' : 'สร้างโฟลเดอร์ส่วนตัว';
    content(title, `<form data-form="task-folder-create">
      ${sources}${input(sharedFolders ? 'ชื่อโฟลเดอร์ที่ทีมเห็น' : 'ชื่อโฟลเดอร์', 'name', 'required maxlength="80" autofocus')}
      <p class="form-help">${sharedFolders ? `ทุกคนในทีมที่เปิดโปรเจกต์ <strong>${esc(folderProject.name)}</strong> ได้จะเห็นโฟลเดอร์นี้ งานข้างในยังแสดงตามสิทธิ์เดิม` : 'เฉพาะคุณที่เห็นโฟลเดอร์นี้'}</p>
      <div data-move-folder-tasks aria-live="polite"></div>${footer(title)}</form>`);
    const select = el.querySelector<HTMLSelectElement>('[name="moveFolderId"]');
    const form = el.querySelector<HTMLFormElement>('[data-form="task-folder-create"]');
    function syncFolderMove() {
      const source = state.taskFolders.find(item => item.id === select?.value);
      const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
      submit.textContent = source ? 'ย้ายเข้าโปรเจกต์' : title;
      submit.disabled = Boolean(source?.linkedTaskCount && !form.querySelector('[name="taskId"]:checked'));
    }
    select?.addEventListener('change', () => {
      const source = state.taskFolders.find(item => item.id === select.value);
      const preview = el.querySelector<HTMLElement>('[data-move-folder-tasks]');
      const name = el.querySelector<HTMLInputElement>('[name="name"]');
      name.value = source?.name ?? '';
      const eligible = source ? state.tasks.filter((item:Task) => item.projectId === folderProject.id
        && item.workspaceId === folderProject.workspaceId && state.taskFolderIds[item.id] === source.id
        && !item.projectFolderId && !item.shared && !item.boardOnly && (!item.workAccessRootId || item.canEdit)) : [];
      preview.innerHTML = !source ? '' : eligible.length ? `<h3>เลือกงานที่จะย้ายเข้าโปรเจกต์ (${eligible.length})</h3>
        <div class="folder-move-tasks">${eligible.map((item:Task) => `<label class="choice">
          <input type="checkbox" name="taskId" value="${esc(item.id)}" checked>${esc([item.taskKey,item.title].filter(Boolean).join(' · '))}
        </label>`).join('')}</div>
        <p class="form-help">งานที่เหลือจะอยู่ในโฟลเดอร์ส่วนตัว ถ้าย้ายครบ โฟลเดอร์ส่วนตัวจะหายจากรายการของคุณ</p>`
        : source.linkedTaskCount ? '<p>โฟลเดอร์นี้ไม่มีงานที่ย้ายเข้าโปรเจกต์นี้ได้</p>' : '<p>โฟลเดอร์ว่างจะย้ายเข้าโปรเจกต์นี้</p>';
      syncFolderMove();
    });
    form.addEventListener('change', event => {
      if ((event.target as HTMLInputElement).name === 'taskId') syncFolderMove();
    });
  } else if (folder) {
    content(sharedFolders ? 'จัดการโฟลเดอร์โปรเจกต์' : 'จัดการโฟลเดอร์ส่วนตัว', `<form data-form="task-folder-rename" data-id="${esc(folder.id)}">
      ${input('ชื่อโฟลเดอร์', 'name', `required maxlength="80" autofocus value="${esc(folder.name)}"`)}
      ${footer('บันทึกชื่อ')}</form>
      <div class="dialog-actions"><button type="button" class="text-btn danger" data-confirm-folder-delete>${icon('trash-2', 16)}ลบโฟลเดอร์</button></div>`);
  } else if (type === 'task-plan-copy' && task) {
    content('คัดลอกแผนไปพื้นที่ส่วนตัว', `<form data-form="task-plan-copy" data-id="${esc(task.id)}" data-request-id="${createRequestId()}">
      <p><strong>${esc(task.title)}</strong></p>
      <p class="form-help">สำเนาจะอยู่ในพื้นที่ส่วนตัวของคุณ พร้อมรายละเอียด เช็กลิสต์ และงานย่อยที่คัดลอกได้ สถานะเริ่มใหม่ แผนต้นฉบับจะอยู่ในโปรเจกต์ทีม</p>
      ${footer('คัดลอกแผน')}</form>`);
  } else if (type === 'task-project-move' && task) {
    const ws:Workspace = context.state().workspaces.find((item:Workspace) => item.id === task.workspaceId);
    const source = context.state().projects.find((item:Project) => item.id === task.projectId)?.name;
    content('ย้ายงานเข้าโปรเจกต์', `<form data-form="task-project-move" data-id="${esc(task.id)}" data-workspace-id="${esc(task.workspaceId)}">
      <p><strong data-task-project-title>${esc(task.title)}</strong></p>
      <p class="form-help">ตำแหน่งปัจจุบัน <strong data-task-current-project>${esc(source ?? (task.projectId ? 'โปรเจกต์ปัจจุบัน' : 'ไม่ระบุโปรเจกต์'))}</strong></p>
      <label class="field">ปลายทาง<select name="projectId" disabled>
        <option>${esc(source ?? (task.projectId ? 'โปรเจกต์ปัจจุบัน' : 'ไม่ระบุโปรเจกต์'))}</option></select></label>
      <div data-task-project-loading>${contentSkeleton('กำลังตรวจตำแหน่งและปลายทาง…','text')}</div>
      <p class="form-help" data-task-project-status role="status"></p>
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="button" class="secondary" data-task-project-review hidden>ตรวจตำแหน่งล่าสุด</button>
        ${ws && canCreateWorkspaceProject(ws.role,ws.type) ? `<button type="button" class="secondary" data-create-task-destination hidden data-panel="project" data-workspace-id="${esc(ws.id)}">${icon('plus',16)}สร้างโปรเจกต์</button>` : ''}
        <button type="submit" class="primary" disabled>บันทึก</button></div></form>`);
  } else if (type === 'task-delete' && task) {
    deleteReviewDialog('task-delete',task.id,task.title);
  } else if (task) {
    const state = context.state();
    const destinations = Object.fromEntries([['', 'ไม่มีโฟลเดอร์'], ...(sharedFolders ?? state.taskFolders ?? []).map(folder => [folder.id, folder.name])]);
    content('ย้ายงานเข้าโฟลเดอร์', `<p class="form-help">${esc(task.title)}</p><form data-form="task-folder-move" data-id="${esc(task.id)}">
      <label class="field">${sharedFolders ? 'โฟลเดอร์โปรเจกต์' : 'โฟลเดอร์ส่วนตัว'}<select name="folderId" autofocus>
        ${options(destinations, currentFolderId)}</select></label>${footer('บันทึก')}
    </form>`);
  } else if (type === 'project-delete' && targetProject) {
    projectDelete(targetProject.id);
  } else if (type === 'project-operation-recovery') {
    el.dataset.projectOperationRecovery = '';
    content(projectOperationTitle, `<ul class="project-operation-list">${recoveryEntries.map(entry => {
      const label = `${entry.kind === 'move' ? 'ย้าย' : 'ลบ'}โปรเจกต์${entry.projectName ? ` ${entry.projectName}` : ''}`;
      const action = entry.saved ? 'โหลดข้อมูลล่าสุดอีกครั้ง' : 'ตรวจผล';
      return `<li data-project-operation-row${entry.saved ? ' data-saved="1"' : ''}>
        <h3>${esc(label)}</h3><p class="form-help" role="status">${entry.saved ? `${entry.kind === 'move' ? 'บันทึกการย้ายแล้ว' : 'บันทึกการลบแล้ว'} กรุณาโหลดข้อมูลล่าสุด` : ''}</p>
        <div class="dialog-actions">
          <button type="button" class="secondary" data-check-project-operation="${entry.requestId}" aria-label="${esc(`${action} · ${label}`)}">${action}</button>
          <button type="button" class="text-btn" data-dismiss-project-operation="${entry.requestId}" aria-label="${esc(`นำออกจากรายการ · ${label}`)}">นำออกจากรายการ</button>
        </div></li>`;
    }).join('')}</ul>`);
  } else panel(type === 'feedback' ? 'account' : type, returned, undefined, planProjectId);
  el.setAttribute('aria-label', el.querySelector('h2').textContent);
  if (settingsNavigation) mountProjectSettingsNavigation(el,settingsNavigation);
  bindImagePreviews(el);
  el.showModal();
  if (type === 'task-project-move') void loadTaskProjectReview(el.querySelector('form[data-form="task-project-move"]'));
  if (type === 'project-delete' || type === 'task-delete' || type === 'task-board-column-delete') el.querySelector<HTMLElement>('.form-footer [data-close]')?.focus();
  el.addEventListener('change', handlePlanFieldChange);
  el.addEventListener('change', event => {
    const field = event.target;
    if ((field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.form) {
      const draft = projectSettingsDrafts.get(field.form);
      if (field.matches('[data-image-file], [data-image-remove]')) draft?.changeCover();
      else if (field.name === 'color') draft?.changeColor();
      else draft?.persist();
    }
    if (field instanceof HTMLInputElement && field.name === 'assigneeId' && field.form) updateAssigneeCount(field.form);
    if (field instanceof HTMLSelectElement && field.form?.dataset.form === 'task-project-move') {
      const form = field.form;
      if (form.dataset.taskProjectDestinationUnavailable && !field.selectedOptions[0]?.disabled) {
        delete form.dataset.taskProjectDestinationUnavailable;
        form.querySelector('[data-task-project-status]').textContent = '';
      }
      form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = !canSubmitTaskProjectMove(form);
    }
    if (field instanceof HTMLSelectElement && field.name === 'workspaceId' && field.form?.dataset.form === 'project') {
      const form = field.form;
      const selections = projectAssigneesByDestination.get(form) ?? new Map<string, string[]>();
      if (form.dataset.quotaWorkspace) selections.set(form.dataset.quotaWorkspace, new FormData(form).getAll('assigneeId').map(String));
      projectAssigneesByDestination.set(form, selections);
      const workspace = context.state().workspaces.find((item: Workspace) => item.id === field.value);
      form.querySelector('#project-save-destination strong').textContent = workspace?.name ?? 'เลือกพื้นที่ทำงาน';
      fillProjectAssignees(form, workspace, selections.get(field.value));
      void refreshProjectCreationQuota(form);
    }
  });
  el.addEventListener('input', event => {
    const picker = event.target;
    if (picker instanceof HTMLInputElement && picker.name === 'color') {
      syncProjectSwatches(picker);
      projectSettingsDrafts.get(picker.form)?.changeColor();
    }
    if (picker instanceof HTMLTextAreaElement && picker.name === 'repositoryUrls') {
      picker.removeAttribute('aria-invalid');
      picker.form.querySelector('#project-repository-error').textContent = '';
    }
    if ((picker instanceof HTMLInputElement || picker instanceof HTMLTextAreaElement || picker instanceof HTMLSelectElement) &&
        picker.form?.dataset.form === 'project') syncProjectCreationSubmit(picker.form);
    if ((picker instanceof HTMLInputElement || picker instanceof HTMLTextAreaElement) && picker.form &&
      picker.name !== 'color' && !picker.matches('[data-image-file], [data-image-remove]')) projectSettingsDrafts.get(picker.form)?.persist();
  });
  el.addEventListener('cancel', e => { if (el.dataset.saving) e.preventDefault(); });
  el.addEventListener('close', () => {
    memberProfileRequest?.abort();
    el.remove();
    returned?.clear();
    if (modal !== el) return;
    modal = null;
    settingsNavigation?.restoreFocus();
    if (columnAction && document.activeElement === document.body) focusColumn();
    if (type === 'project-operation-recovery' && document.activeElement === document.body) context.focusProjectOperationRecovery();
  });
  el.addEventListener('click', async e => {
    if (el.dataset.saving) return;
    if (e.target === el) { const r = el.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) el.close(); return; }
    const target = e.target as Element;
    if (target.closest('[data-open-profile]') && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      context.openProfile();
      return;
    }
    if (target.closest('[data-open-workspace-guide]') && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      void context.navigate('guide');
      return;
    }
    const b = target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (b.form && b.type === 'submit') return;
    try {
      if (d.projectColor) {
        const picker = b.closest('.project-color-picker').querySelector<HTMLInputElement>('input[name="color"]');
        picker.value = d.projectColor;
        syncProjectSwatches(picker);
        if (picker.form?.dataset.form === 'project') syncProjectCreationSubmit(picker.form);
        projectSettingsDrafts.get(picker.form)?.changeColor();
        return;
      }
      if ('close' in d) { el.close(); return; }
      if ('creationQuotaRetry' in d) { void refreshProjectCreationQuota(b.form); return; }
      if ('reloadProjectDetails' in d) { void loadCurrentProjectDetails(b.form); return; }
      if ('skipProjectCover' in d) {
        projectSettingsDrafts.get(b.form)?.skipCover();
        b.form.querySelector<HTMLButtonElement>('[type="submit"]')?.focus();
        return;
      }
      if ('discardProjectDraft' in d) {
        const confirmed = await confirmAction('ล้างค่าที่แก้ไว้ในฉบับร่างนี้ใช่ไหม?',{title:'ล้างฉบับร่างโปรเจกต์',confirmLabel:'ล้างฉบับร่าง',destructive:true});
        if (confirmed && el.open && b.isConnected && sameAccount()) {
          projectSettingsDrafts.get(b.form)?.discard();
          el.close();
        }
        return;
      }
      if ('columnTitleReload' in d) { void loadBoardColumnTitle(b.form); return; }
      if ('deleteReviewReload' in d) { void loadDeleteReview(b.form); return; }
      if ('projectMoveReview' in d || 'projectOperationCheck' in d) {
        await readProjectOperation(b.form,'projectOperationCheck' in d);
        return;
      }
      if ('taskProjectReview' in d) { await loadTaskProjectReview(b.form); return; }
      if (d.checkProjectOperation && sameAccount()) {
        const entry = recoveryEntries.find(item => item.requestId === d.checkProjectOperation);
        if (entry) await checkRecoveredProjectOperation(b,entry);
        return;
      }
      if (d.dismissProjectOperation && sameAccount()) {
        const row = b.closest('[data-project-operation-row]');
        const next = row.nextElementSibling ?? row.previousElementSibling;
        forgetProjectOperation(accountId,d.dismissProjectOperation);
        context.syncProjectOperationRecovery();
        row.remove();
        if (next) {
          const focus = next.querySelector<HTMLButtonElement>('[data-check-project-operation]:not([hidden]):not(:disabled)')
            ?? next.querySelector<HTMLButtonElement>('[data-dismiss-project-operation]:not(:disabled)')
            ?? el.querySelector<HTMLButtonElement>('.dialog-head [data-close]');
          focus?.focus({preventScroll:true});
        }
        else el.close();
        return;
      }
      if ('openTheme' in d) { el.close(); context.editTheme(); return; }
      if ('confirmFolderDelete' in d && folder) {
        content('ลบโฟลเดอร์', `<p>ลบโฟลเดอร์ <strong>${esc(folder.name)}</strong> หรือไม่? งานในโฟลเดอร์จะกลับไปอยู่ในรายการรวม</p>
          <form data-form="task-folder-delete" data-id="${esc(folder.id)}">${footer('ลบโฟลเดอร์')}</form>`);
        el.querySelector<HTMLElement>('[data-close]')?.focus();
        return;
      }
      if ('openCreated' in d) {
        el.dataset.saving = '1';
        b.disabled = true;
        try { await openCreated(b.form); }
        finally { b.disabled = false; delete el.dataset.saving; setLoadingNotice(el); }
        return;
      }
      if (d.memberProfileBack) {
        memberProfileRequest?.abort();
        members();
        (el.querySelector<HTMLElement>(`[data-person="${CSS.escape(d.memberProfileBack)}"]`) ?? el.querySelector<HTMLElement>('[data-close]'))?.focus();
        return;
      }
      if (d.person || d.memberProfileRetry) {
        memberProfileRequest?.abort();
        memberProfileRequest = new AbortController();
        await loadMemberProfile(el,d.person ?? d.memberProfileRetry,memberProfileRequest.signal);
        return;
      }
      if ('copyCodes' in d) { await copyText(el.querySelector<HTMLTextAreaElement>('#recovery-codes')); context.notify('คัดลอกรหัสกู้บัญชีแล้ว'); return; }
      if ('saveCodes' in d) {
        const field = el.querySelector<HTMLTextAreaElement>('#recovery-codes');
        const url = URL.createObjectURL(new Blob([field.value + '\n'], { type: 'text/plain;charset=utf-8' }));
        const download = document.createElement('a'); download.href = url; download.download = 'meteam-recovery-codes.txt';
        el.append(download); download.click(); download.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); return;
      }
      if (d.panel) { panel(d.panel, undefined, d.workspaceId, planProjectId); el.setAttribute('aria-label', el.querySelector('h2').textContent); el.querySelector<HTMLElement>(['project-delete', 'billing', 'settings', 'account'].includes(d.panel) ? '[data-close]' : '[autofocus]')?.focus(); return; }
      if (d.switch) { context.switchWorkspace(d.switch); return; }
      if ('clear' in d) { Object.assign(context.ui, { status: '', priority: '', metric: '' }); el.close(); context.render(); return; }
      if (d.auth || 'logout' in d) { await context.signedOut({ goHome: 'logout' in d }); return; }
      const preference = notificationPreferences.find(key => key === d.alertSetting);
      if (preference) {
        if (el.dataset.saving) return;
        el.dataset.saving = '1';
        setLoadingNotice(el, 'กำลังบันทึกการตั้งค่า…');
        try {
          const accountId = context.state().user.id;
          const feed = await api<NotificationFeed>('/api/notifications', 'PATCH', { preference, enabled: b.getAttribute('aria-checked') !== 'true' });
          if (context.state()?.user.id !== accountId) return;
          context.updateNotifications(feed);
          if (el.open) {
            settings();
            el.querySelector<HTMLElement>(`[data-alert-setting="${preference}"]`)?.focus({ preventScroll: true });
          }
        } finally { delete el.dataset.saving; setLoadingNotice(el); }
        return;
      }
      if ('teamInvite' in d) {
        if (!sameAccount()) return;
        const team: Workspace = context.workspace();
        if (team?.id !== d.teamInvite || team.type !== 'group' || context.state().user.demo) return;
        const closeInvite = openCollaborationInvite({ senderId:accountId, scopeType: 'team', scopeId: team.id,
          title: team.name, roles: ['member'], requiresOwnerApproval:team.role !== 'owner', searchTeamRecipients:true,
          onChange: context.onCollaborationChange,
          onAccountChanged: () => { void context.onAccountChanged(accountId); } });
        el.addEventListener('close', closeInvite, { once: true });
        return;
      }
      if (d.editWorkspace) {
        const target = context.state().workspaces.find((w: Workspace) => w.id === d.editWorkspace);
        if (!target || context.state().user.demo || target.role !== 'owner') return;
        context.switchWorkspace(target.id);
        showDialog(target.type === 'group' ? 'team-settings' : 'workspace-logo');
        return;
      }
      if (d.deleteWorkspace) { workspaceDelete(d.deleteWorkspace); return; }
      if (d.backWorkspaces) {
        workspaces();
        el.querySelector<HTMLElement>(`[data-delete-workspace="${CSS.escape(d.backWorkspaces)}"]`)?.focus();
        return;
      }
      if (d.remove) {
        if (!sameAccount()) return;
        const team:Workspace = context.state().workspaces.find((item:Workspace)=>item.id === d.memberWorkspace);
        if (team?.type !== 'group' || team.role !== 'owner' || !team.memberIds.includes(d.remove)) return;
        const person = context.state().people.find(p => p.id === d.remove);
        content('นำสมาชิกออกจากกลุ่ม', `<p>ยืนยันการนำ ${esc(person?.name)} ออกจาก ${esc(team.name)}? สมาชิกจะเสียสิทธิ์เข้าถึงงานของกลุ่มทันที</p><form data-form="remove" data-id="${esc(team.id)}"><input type="hidden" name="userId" value="${esc(d.remove)}">${footer('นำออกจากกลุ่ม')}</form>`);
      }
    } catch (error) { b.disabled = false; if (!await handleAccountChange(error) && el.open && sameAccount()) context.notify(error.message); }
  });
  el.addEventListener('submit', async e => {
    e.preventDefault();
    if (el.dataset.saving || !sameAccount()) return;
    const f = e.target as HTMLFormElement, formData = new FormData(f), data = Object.fromEntries(formData);
    const deletion = f.dataset.form === 'project-delete' || f.dataset.form === 'task-delete' || f.dataset.form === 'task-board-column-delete';
    if (f.dataset.columnConflict || f.dataset.moveReviewInvalid || f.dataset.projectOperationExpired || deletion && !f.dataset.deleteReview) return;
    if (f.dataset.form === 'task-project-move' && !canSubmitTaskProjectMove(f)) return;
    if (f.dataset.form === 'project' && projectQuotaBlocksSubmit(f,retryingProjectCreation(f,formData))) return;
    const editsDetails = f.dataset.form === 'project' || f.dataset.form === 'project-plan';
    if (editsDetails && (f.dataset.projectConflict || !f.dataset.createdId && !validateProjectRepositories(f,formData))) return;
    const projectDraft = projectSettingsDrafts.get(f);
    if (projectDraft?.missingCover()) { f.querySelector<HTMLInputElement>('[data-image-file]')?.focus(); return; }
    const waitingForConfirmation = ['task-board-card-move', 'task-board-column-move'].includes(f.dataset.form);
    el.dataset.saving = '1'; f.inert = true; f.setAttribute('aria-busy', 'true');
    const button = f.querySelector<HTMLButtonElement>('[type="submit"]'); button.disabled = true;
    const closeButton = el.querySelector<HTMLButtonElement>('.dialog-head [data-close]'); closeButton.disabled = true;
    if (!waitingForConfirmation) setLoadingNotice(el, f.dataset.deleted || f.dataset.imageSaved || f.dataset.columnSaved || f.dataset.taskProjectSaved || projectOperations.get(f)?.saved ? 'กำลังโหลดข้อมูลล่าสุด…' : f.dataset.createdId ? 'กำลังบันทึกรูป…' : formLoadingLabels[f.dataset.form] ?? 'กำลังบันทึกข้อมูล…');
    try {
      await validateImageSelection(f);
      if (!el.open || !sameAccount()) return;
      switch (f.dataset.form) {
        case 'workspace-delete': {
          if (!f.dataset.deleted) {
            try {
              await api('/api/workspaces/' + encodeURIComponent(f.dataset.id), 'DELETE');
              f.dataset.deleted = '1';
            } catch (error) {
              if (!(error instanceof ApiError) || error.status !== 404) throw error;
              f.dataset.deleted = 'missing';
            }
          }
          setLoadingNotice(el, 'กำลังโหลดข้อมูลล่าสุด…');
          try { await context.refresh(); }
          catch {
            button.textContent = 'โหลดรายการอีกครั้ง';
            throw new Error('ลบพื้นที่ทำงานแล้ว แต่โหลดรายการล่าสุดไม่ได้ กรุณาลองโหลดรายการอีกครั้ง');
          }
          if (el.open) {
            workspaces();
            el.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
          }
          context.notify(f.dataset.deleted === 'missing' ? 'ไม่พบพื้นที่ทำงานนี้ในรายการแล้ว' : 'ลบพื้นที่ทำงานแล้ว');
          break;
        }
        case 'project-move-preview':
          await loadProjectMoveReview(f,String(data.destinationId));
          break;
        case 'project-move-confirm':
        case 'project-delete':
          await saveProjectOperation(f,data);
          break;
        case 'task-folder-create': {
          const movingFolder = Boolean(data.moveFolderId || f.dataset.movedFolder);
          if (!f.dataset.createdId) {
            const moveFrom = movingFolder ? {folderId:data.moveFolderId,taskIds:formData.getAll('taskId')} : undefined;
            if (movingFolder) setLoadingNotice(el, 'กำลังย้ายโฟลเดอร์เข้าโปรเจกต์…');
            const result = await requestTaskChange<{ id: string }>(folderPath, 'POST', {name:data.name,moveFrom});
            f.dataset.createdId = result.id;
            if (movingFolder) f.dataset.movedFolder = '1';
            f.querySelectorAll('input,select').forEach((field:HTMLInputElement | HTMLSelectElement) => { field.disabled = true; });
          }
          setLoadingNotice(el, 'กำลังโหลดรายการล่าสุด…');
          try { await context.refresh(); }
          catch {
            button.textContent = 'โหลดรายการอีกครั้ง';
            throw new Error(movingFolder ? 'ย้ายโฟลเดอร์แล้ว แต่โหลดรายการล่าสุดไม่ได้ กรุณาลองอีกครั้ง' : 'สร้างโฟลเดอร์แล้ว แต่โหลดรายการล่าสุดไม่ได้ กรุณาลองอีกครั้ง');
          }
          if (el.open) { el.close(); context.selectTaskFolder(f.dataset.createdId); }
          context.notify(movingFolder ? 'ย้ายโฟลเดอร์เข้าโปรเจกต์แล้ว' : sharedFolders ? 'สร้างโฟลเดอร์ทีมแล้ว' : 'สร้างโฟลเดอร์ส่วนตัวแล้ว');
          break;
        }
        case 'task-plan-copy': {
          const {id} = await requestTaskChange<{id:string}>(`/api/tasks/${encodeURIComponent(f.dataset.id)}/copy-plan`, 'POST', {requestId:f.dataset.requestId});
          if (el.open && sameAccount()) {
            content('คัดลอกแผนแล้ว', `<p>สำเนาอยู่ในพื้นที่ส่วนตัวของคุณ</p>
              <div class="dialog-actions"><button type="button" class="secondary" data-close>ปิด</button>
              <a class="primary" href="${esc(taskLinkPath(id))}">เปิดสำเนา</a></div>`);
            el.querySelector<HTMLAnchorElement>('a')?.focus();
          }
          break;
        }
        case 'task-folder-move': {
          if (!f.dataset.folderSaved) {
            if (data.folderId === currentFolderId) { el.close(); break; }
            const change = sharedFolders ? {projectId:folderProject.id,projectFolderId:data.folderId || null} : {folderId:data.folderId || null};
            await requestTaskChange('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/folder','PATCH',change);
            f.dataset.folderSaved = '1';
            f.querySelectorAll('select').forEach(select=>{ select.disabled = true; });
          }
          await context.refresh(); el.close(); context.notify('บันทึกโฟลเดอร์ของงานแล้ว'); break;
        }
        case 'task-project-move': {
          if (!f.dataset.taskProjectSaved) {
            await requestTaskChange('/api/tasks/' + encodeURIComponent(f.dataset.id), 'PATCH', {
              projectId:data.projectId || null,expectedProjectMove:{workspaceId:taskProjectReview.workspaceId,projectId:taskProjectReview.projectId},
            });
            f.dataset.taskProjectSaved = data.projectId ? 'project' : 'unassigned';
            f.querySelector<HTMLSelectElement>('[name="projectId"]').disabled = true;
          }
          setLoadingNotice(el,'กำลังโหลดข้อมูลล่าสุด…');
          try { await context.refresh(); }
          catch {
            button.textContent = 'โหลดข้อมูลล่าสุดอีกครั้ง';
            f.querySelector('[data-task-project-status]').textContent = 'บันทึกตำแหน่งแล้ว แต่โหลดรายการล่าสุดไม่ได้ กรุณาลองอีกครั้ง';
            break;
          }
          if (!sameAccount()) return;
          if (el.open) el.close();
          context.notify(f.dataset.taskProjectSaved === 'project' ? 'บันทึกโปรเจกต์ของงานแล้ว' : 'นำงานออกจากโปรเจกต์แล้ว');
          break;
        }
        case 'task-delete': {
          if (!f.dataset.deleted) {
            await requestTaskChange('/api/tasks/' + encodeURIComponent(f.dataset.id), 'DELETE', {
              version:Number(f.dataset.reviewVersion),review:f.dataset.deleteReview,
            });
            f.dataset.deleted = '1';
            button.textContent = 'โหลดข้อมูลล่าสุด';
            onTaskDeleted?.();
          }
          await context.refresh();
          if (el.open) el.close();
          context.notify('ย้ายงานเข้าถังขยะแล้ว');
          break;
        }
        case 'task-folder-rename':
          await requestTaskChange(folderPath + '/' + encodeURIComponent(f.dataset.id), 'PATCH', { name: data.name });
          await context.refresh(); el.close(); context.notify('เปลี่ยนชื่อโฟลเดอร์แล้ว'); break;
        case 'task-folder-delete':
          if (!f.dataset.deleted) {
            await requestTaskChange(folderPath + '/' + encodeURIComponent(f.dataset.id), 'DELETE');
            f.dataset.deleted = '1';
          }
          await context.refresh(); el.close(); context.notify('ลบโฟลเดอร์แล้ว งานกลับไปอยู่ในรายการรวม'); break;
        case 'task-board-column-rename': {
          if (!f.dataset.columnSaved) {
            const title = String(data.title ?? '').trim();
            if (!title) throw new Error('กรุณากรอกชื่อคอลัมน์');
            await requestTaskChange('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
              action:'rename',columnId:f.dataset.columnId,title,expectedTitle:f.dataset.expectedTitle,
            });
            f.dataset.columnSaved = '1';
            f.querySelector<HTMLInputElement>('[name="title"]').readOnly = true;
            button.textContent = 'โหลดข้อมูลล่าสุด';
          }
          await context.refresh();
          el.close(); focusColumn(); context.notify('เปลี่ยนชื่อคอลัมน์แล้ว'); break;
        }
        case 'task-board-card-move':
        case 'task-board-column-move': {
          const bulk = f.dataset.form === 'task-board-column-move';
          const destination = f.querySelector<HTMLSelectElement>('[name="destinationId"]').value;
          if (!f.dataset.moveSaved) {
            const retry = Boolean(boardMove);
            if (!boardMove) {
              const taskIds = bulk ? formData.getAll('taskId').map(String).filter(Boolean) : [f.dataset.taskId];
              if (!taskIds.length) throw new Error('กรุณาเลือกงานที่ต้องการย้ายอย่างน้อย 1 งาน');
              const cards = taskIds.map(id=>context.state().tasks.find((item: Task)=>item.id === id)).filter(Boolean);
              if (cards.length !== taskIds.length) throw new Error('ไม่พบงานบางรายการแล้ว กรุณาลองอีกครั้ง');
              if (destination === 'done' && cards.some(card=>card.hasUnfinishedSubtasks)) throw new Error(unfinishedSubtasksMessage);
              const waiting = boardMoveBlockers(cards,destination);
              if (waiting.length) throw new Error(`รอให้งานก่อนหน้าเสร็จก่อน · ${waiting.join(', ')}`);
              const confirmed = await context.confirmBoardMove(cards);
              if (confirmed === null || !el.open || !f.isConnected) break;
              const change = bulk ? {action:'move',taskIds,sourceColumnId:f.dataset.columnId}
                : {action:'place',taskId:f.dataset.taskId,sourceColumnId:f.dataset.sourceColumnId};
              boardMove = createBoardMove(f.dataset.id,'board',accountId,{...change,columnId:destination,confirmResponsibility:confirmed});
            }
            setLoadingNotice(el, formLoadingLabels[f.dataset.form]);
            try {
              await sendBoardMove(boardMove,retry,()=>setLoadingNotice(el,'กำลังตรวจผลการย้าย…'));
            } catch (error) {
              const unconfirmed = error instanceof BoardMoveUnconfirmed;
              lockBoardMoveFields(f,unconfirmed);
              if (!unconfirmed) boardMove = undefined;
              button.textContent = unconfirmed ? 'ตรวจผลและลองใหม่' : bulk ? 'ย้ายงานที่เลือก' : 'ย้ายงาน';
              throw error;
            }
            f.dataset.moveSaved = '1';
            lockBoardMoveFields(f,true);
            button.textContent = 'โหลดข้อมูลล่าสุด';
          }
          setLoadingNotice(el, 'กำลังโหลดข้อมูลล่าสุด…');
          try { await context.refresh(); }
          catch { throw new Error('ย้ายงานแล้ว แต่โหลดบอร์ดล่าสุดไม่ได้ กรุณากด “โหลดข้อมูลล่าสุด”'); }
          if (el.open) el.close();
          if (bulk) focusColumn(destination);
          else if (context.boardTask()?.id === f.dataset.id) {
            document.querySelector<HTMLElement>(`.mt-board-open[data-id="${CSS.escape(f.dataset.taskId)}"]`)?.focus();
          }
          break;
        }
        case 'task-board-column-delete':
          if (!f.dataset.deleted) {
            await requestTaskChange('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
              action:'delete',columnId:f.dataset.columnId,destinationId:data.destinationId,review:f.dataset.deleteReview,
            });
            f.dataset.deleted = '1';
            button.textContent = 'โหลดข้อมูลล่าสุด';
          }
          await context.refresh(); el.close(); focusColumn(data.destinationId?.toString()); context.notify('ลบคอลัมน์แล้ว'); break;
        case 'filters':
          Object.assign(context.ui, { status: data.status, priority: data.priority, metric: '' }); el.close(); context.render(); break;
        case 'join': {
          const result = await requestTaskChange('/api/join', 'POST', data);
          await context.refresh();
          if (!sameAccount()) break;
          if (result.taskId) {
            context.openSharedBoard(result.taskId);
            context.notify('เข้าร่วมงานแล้ว');
          } else context.switchWorkspace(result.id);
          break;
        }
        case 'workspace':
        case 'team':
        case 'project':
          await createWithImage(f,formData); break;
        case 'workspace-logo':
          await saveEntityImage('workspaces', f.dataset.id, f);
          await context.refresh(); if (el.open) members(); context.notify('บันทึกรูปพื้นที่ทำงานแล้ว'); break;
        case 'project-plan':
          if (!f.dataset.settingsSaved) {
            if (!await projectDraft?.save(requestTaskChange)) break;
            f.dataset.settingsSaved = '1';
            for (const control of f.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
              'input,textarea,select,[data-project-color],[data-clear-image-file],[data-discard-project-draft],[data-skip-project-cover]',
            )) control.disabled = true;
          }
          try { await context.refresh(); }
          catch {
            button.textContent = 'โหลดข้อมูลล่าสุดอีกครั้ง';
            throw new Error('บันทึกข้อมูลโปรเจกต์แล้ว แต่โหลดข้อมูลล่าสุดไม่ได้');
          }
          if (sameAccount()) {
            el.close();
            context.notify('บันทึกโปรเจกต์แล้ว',undefined,settingsNavigation?.restoreFocus);
          }
          break;
        case 'team-settings':
          await updateWithImage(f, 'workspaces', f.dataset.id, '/api/workspaces/' + f.dataset.id, 'ข้อมูลทีม');
          await context.refresh(); if (el.open) members(); context.notify('บันทึกข้อมูลทีมแล้ว'); break;
        case 'transfer-ownership': {
          if (!f.dataset.transferred) {
            const next = context.state().people.find((person:Person)=>person.id === data.userId);
            if (!next) throw new Error('กรุณาเลือกสมาชิกที่จะรับสิทธิ์หัวหน้าทีม');
            const confirmed = await confirmAction(`โอนสิทธิ์จัดการทีมให้ ${next.name} แล้วเปลี่ยนบทบาทของคุณเป็นสมาชิกทีม?`,{
              title:'ยืนยันโอนสิทธิ์หัวหน้าทีม',confirmLabel:'ยืนยันโอนสิทธิ์',destructive:true,
            });
            if (!confirmed || !sameAccount() || !el.open || !f.isConnected) break;
            await requestTaskChange(`/api/workspaces/${encodeURIComponent(f.dataset.id)}/transfer-ownership`, 'POST', {userId:data.userId});
            f.dataset.transferred = 'true';
          }
          await context.refresh();
          if (sameAccount() && el.open) {
            members('โอนสิทธิ์หัวหน้าทีมแล้ว');
            el.querySelector<HTMLElement>('[data-panel="leave"]')?.focus({preventScroll:true});
          }
          break;
        }
        case 'leave':
          await requestTaskChange(`/api/workspaces/${encodeURIComponent(f.dataset.id)}/leave`, 'POST', {});
          await context.refresh();
          if (sameAccount()) { el.close(); context.notify('ถอนตัวจากทีมแล้ว'); }
          break;
        case 'password': {
          if (data.password !== data.confirmation) throw new Error('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
          const result = await api('/api/profile/password', 'POST', { currentPassword: data.currentPassword, password: data.password });
          if (el.open) recoveryResult(result.recoveryCodes, true);
          break;
        }
        case 'recovery': {
          const { codes } = await api('/api/profile/recovery-codes', 'POST', { password: data.currentPassword });
          if (el.open) recoveryResult(codes, false);
          break;
        }
        case 'remove':
          await requestTaskChange(`/api/workspaces/${encodeURIComponent(f.dataset.id)}/remove-member`, 'POST', data);
          await context.refresh();
          if (sameAccount()) {
            if (el.open && context.workspace()?.id === f.dataset.id) members();
            context.notify('นำสมาชิกออกแล้ว');
          }
          break;
      }
    } catch (error) {
      if (await handleAccountChange(error) || !sameAccount()) return;
      if (el.open && (projectDraft || ['project-move-preview','project-move-confirm','project-delete'].includes(f.dataset.form)) &&
          error instanceof ApiError && error.code === 'project_scope_changed') {
        el.close();
        context.notify(error.message);
      } else if (el.open && f.dataset.form === 'project' && !f.dataset.createdId && error instanceof ApiError &&
          (error.code === projectCreationQuotaCode || [401, 403, 404].includes(error.status))) {
        void refreshProjectCreationQuota(f, error);
        f.inert = false;
        f.querySelector<HTMLElement>('[data-creation-quota-status]')?.focus();
      } else if (el.open && f.dataset.form === 'project' && !f.dataset.createdId && retryingProjectCreation(f)) {
        void refreshProjectCreationQuota(f);
        context.notify(error.message);
      } else if (el.open && projectDraft && error instanceof ApiError && [projectDetailsConflictCode,'project_cover_changed'].includes(error.code)) {
        projectDraft.showConflict(error.message);
        f.inert = false;
        f.querySelector<HTMLElement>('[data-project-conflict-message]').focus();
      } else if (el.open && f.dataset.form === 'task-project-move' && error instanceof ApiError
          && (error.code === taskProjectMoveSourceChangedCode || error.code === taskProjectMoveScopeChangedCode || [403,404].includes(error.status))) {
        const select = f.querySelector<HTMLSelectElement>('[name="projectId"]');
        const reload = f.querySelector<HTMLButtonElement>('[data-task-project-review]');
        select.disabled = true;
        reload.hidden = error.code === taskProjectMoveScopeChangedCode;
        f.querySelector('[data-task-project-status]').textContent = error.code === taskProjectMoveSourceChangedCode
          ? 'ตำแหน่งของงานเปลี่ยนแล้ว กรุณาตรวจตำแหน่งล่าสุดก่อนย้าย'
          : error.message;
        f.inert = false;
        (reload.hidden ? f.querySelector<HTMLButtonElement>('[data-close]') : reload).focus();
      } else if (el.open && f.dataset.form === 'task-board-column-rename' && error instanceof ApiError && error.code === boardColumnRenameConflictCode) {
        f.dataset.columnConflict = '1';
        const panel = f.querySelector<HTMLElement>('[data-column-title-conflict]');
        const status = panel.querySelector<HTMLElement>('[data-column-title-status]');
        const reload = panel.querySelector<HTMLButtonElement>('[data-column-title-reload]');
        panel.hidden = false;
        reload.hidden = false;
        status.textContent = error.message;
        f.inert = false;
        reload.focus();
      } else if (el.open && f.dataset.form === 'project-move-confirm' && error instanceof ApiError && error.code === 'project_move_review_changed') {
        projectOperations.delete(f);
        f.dataset.moveReviewInvalid = '1';
        projectOperationStatus(f).textContent = 'ผลกระทบเปลี่ยนแล้ว กรุณาตรวจรายการล่าสุดก่อนย้าย';
        f.querySelector<HTMLButtonElement>('[data-project-operation-check]').hidden = true;
        const reload = f.querySelector<HTMLButtonElement>('[data-project-move-review]');
        reload.hidden = false;
        f.inert = false;
        reload.focus();
      } else if (el.open && deletion && error instanceof ApiError && [projectDeleteReviewChangedCode,taskDeleteReviewChangedCode,boardColumnDeleteReviewChangedCode].includes(error.code)) {
        projectOperations.delete(f);
        const check = f.querySelector<HTMLButtonElement>('[data-project-operation-check]');
        if (check) {
          check.hidden = true;
          button.innerHTML = `${icon('trash-2',15)}ลบโปรเจกต์`;
        }
        delete f.dataset.deleteReview;
        f.querySelector('[data-delete-status]').textContent = error.message;
        const reload = f.querySelector<HTMLButtonElement>('[data-delete-review-reload]');
        reload.hidden = false;
        f.inert = false;
        reload.focus();
      } else if (el.open) context.notify(error.message);
    }
    finally {
      setLoadingNotice(el);
      delete el.dataset.saving;
      f.inert = false;
      f.removeAttribute('aria-busy');
      if (f.dataset.form === 'project') syncProjectCreationSubmit(f);
      else if (f.dataset.form === 'task-project-move') button.disabled = !canSubmitTaskProjectMove(f);
      else button.disabled = Boolean(f.dataset.projectConflict || f.dataset.columnConflict || f.dataset.moveReviewInvalid || f.dataset.projectOperationExpired) || deletion && !f.dataset.deleteReview;
      closeButton.disabled = false;
      if (el.open && f.isConnected && !el.contains(document.activeElement)) {
        const check = f.querySelector<HTMLButtonElement>('[data-project-operation-check]:not([hidden])');
        (check ?? (button.disabled ? closeButton : button)).focus({preventScroll:true});
      }
    }
  });
  const picker = settingsNavigation?.cover && el.querySelector<HTMLInputElement>('[data-image-file]');
  if (picker) {
    const selection = new DataTransfer();
    selection.items.add(settingsNavigation.cover);
    picker.files = selection.files;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return el;
}
