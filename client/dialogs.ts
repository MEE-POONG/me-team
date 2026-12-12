import { ApiError, api, apiJson, assigneeChoices, avatar, canMoveAcrossBoardColumns, contentSkeleton, creationDestination, esc, icon, loadingPopup, priorityLabel, projectColor, setLoadingNotice, statusLabel, updateAssigneeCount } from './ui';
import { BoardMoveUnconfirmed, createBoardMove, sendBoardMove, type BoardMoveRequest } from './board-move';
import { planFields, handlePlanFieldChange } from './plan-fields';
import { bindImagePreviews, entityImageSrc, imageEditor, saveEntityImage, validateImageSelection, type ImageEntity } from './entity-image';
import type { Person, Project, Task, Workspace } from './types';
import { memberProfile, memberProfileIdentity, profilePath } from './profile';
import { boardColumnDeleteReviewChangedCode, boardColumnRenameConflictCode, boardMoveMembershipMessage, taskBoardColumn, taskBoardColumnIds, taskBoardColumnTitle, type BoardColumnDeleteReview } from '../shared/task-board';
import { billingMarkup, bindBillingPanel, type BillingReturn } from './billing';
import { projectCreationQuotaMarkup, projectQuotaBlocksSubmit, refreshProjectCreationQuota, syncProjectCreationSubmit } from './project-creation-quota';
import { projectCreationFields, retryingProjectCreation, submitProjectCreation } from './project-creation';
import { projectCreationQuotaCode } from '../shared/billing-plans';
import { projectDeleteReviewChangedCode, projectDetailFields, projectDetailsConflictCode, sameProjectDetail, type ProjectDeleteReview, type ProjectDetails } from '../shared/project-details';
import { taskDeleteReviewChangedCode, type TaskDeleteReview } from '../shared/task-deletion';
import { projectDetailsFields, readProjectDetails, validateProjectRepositories } from './project-details';
import { notificationCategories } from './notifications';
import { notificationPreferences, type NotificationFeed } from '../shared/notifications';
import { mountFeedbackDialog } from './feedback-dialog';
import { canCreateWorkspaceProject } from '../shared/workspace-permissions';
import { themeName } from './theme-editor';
import { openCollaborationInvite } from './collaboration';
import { requiresCompletedPredecessors } from '../shared/project-sequence';
import { statusOrder } from '../shared/workflow';

let context;
let modal: HTMLDialogElement | null;
const wsLabel = { personal: 'ส่วนตัว', group: 'กลุ่ม', organization: 'องค์กร' };
const formLoadingLabels: Record<string, string> = {
  workspace: 'กำลังสร้างพื้นที่ทำงาน…', team: 'กำลังสร้างทีม…', project: 'กำลังสร้างโปรเจกต์…',
  'task-folder-create': 'กำลังสร้างโฟลเดอร์…', 'workspace-delete': 'กำลังลบพื้นที่ทำงาน…',
  'project-delete': 'กำลังลบโปรเจกต์…', 'task-delete': 'กำลังย้ายงานเข้าถังขยะ…',
  'task-folder-delete': 'กำลังลบโฟลเดอร์…', 'task-board-column-delete': 'กำลังลบคอลัมน์…',
  'task-board-column-rename': 'กำลังเปลี่ยนชื่อคอลัมน์…',
  'task-board-card-move': 'กำลังย้ายงาน…', 'task-board-column-move': 'กำลังย้ายงาน…',
};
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
  return (type === 'personal' || type === 'group') && canCreateWorkspaceProject(role, type);
}

function projectMoveDestinations(source: Workspace, workspaces: Workspace[]) {
  if (source.type === 'group') return [];
  return workspaces.filter(workspace => workspace.role === 'owner' && workspace.id !== source.id &&
    (workspace.type === 'organization' || source.type === 'organization'));
}

function projectDestinationField(workspaces: Workspace[], current?: Workspace) {
  const destinations = workspaces.filter(workspace => isProjectDestination(workspace) || workspace.id === current?.id);
  const group = (type: Workspace['type'], label: string) => {
    const choices = destinations.filter(w => w.type === type).map(w => `<option value="${esc(w.id)}"${w.id === current?.id ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
    return choices ? `<optgroup label="${label}">${choices}</optgroup>` : '';
  };
  return `<label class="field">สร้างโปรเจกต์ไว้ที่<select name="workspaceId" required${current ? '' : ' autofocus'}>
    <option value="" disabled${current ? '' : ' selected'}>เลือกพื้นที่ทำงาน</option>${group('personal', 'พื้นที่ส่วนตัว')}${group('group', 'ทีมที่ร่วมงาน')}${group('organization', 'องค์กร')}
  </select></label>`;
}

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

type EditValues = Record<string, string | boolean | string[]>;
const savedValues = new WeakMap<HTMLFormElement, EditValues>();
function editValues(form: HTMLFormElement): EditValues {
  const data = new FormData(form);
  if (form.dataset.form === 'project-plan') return { ...readProjectDetails(data), color: String(data.get('color')), workflow: String(data.get('workflow')), requiresTest: data.get('requiresTest') === 'true' };
  return { name: String(data.get('name') ?? '').trim(), description: String(data.get('description') ?? '').trim() };
}

const projectDetailLabels = {name:'ชื่อโปรเจกต์',description:'คำอธิบายโปรเจกต์',repositoryUrls:'ลิงก์ GitHub'};
async function loadCurrentProjectDetails(form: HTMLFormElement) {
  const panel = form.querySelector<HTMLElement>('[data-project-conflict]');
  const status = panel.querySelector<HTMLElement>('[data-project-conflict-message]');
  const list = panel.querySelector<HTMLDListElement>('dl');
  const reload = panel.querySelector<HTMLButtonElement>('button');
  const old = savedValues.get(form);
  reload.disabled = true;
  status.textContent = 'กำลังโหลดข้อมูลล่าสุด…';
  try {
    await context.refresh();
    if (!form.isConnected) return;
    const latest = findWorkspaceProject(form.dataset.id);
    if (!latest?.canManage) throw new Error('บัญชีนี้ไม่มีสิทธิ์แก้ไขโปรเจกต์แล้ว');
    const values: ProjectDetails = {name:latest.name,description:latest.description ?? '',repositoryUrls:latest.repositoryUrls ?? []};
    const draft = readProjectDetails(new FormData(form));
    const changed = projectDetailFields.filter(field => !sameProjectDetail(values[field],old[field]));
    const asText = (value:string | string[]) => Array.isArray(value) ? value.join('\n') : value;
    for (const field of changed) {
      if (sameProjectDetail(draft[field],old[field])) {
        form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"]`).value = asText(values[field]);
      }
    }
    savedValues.set(form,{...old,...values});
    list.innerHTML = changed.map(field => `<dt>${projectDetailLabels[field]}</dt><dd>${esc(asText(values[field]) || 'ไม่ได้ระบุ')}</dd>`).join('');
    list.hidden = !changed.length;
    status.textContent = 'โหลดข้อมูลล่าสุดแล้ว ค่าที่คุณแก้ยังอยู่ในฟอร์ม ตรวจเทียบก่อนกดบันทึก';
    delete form.dataset.projectConflict;
    form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = false;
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
  const form = modal.querySelector<HTMLFormElement>('form[data-form="project-plan"], form[data-form="team-settings"]');
  if (form) savedValues.set(form, editValues(form));
}
function spaceIcon(w: Workspace) {
  const logo = entityImageSrc('workspaces', w.id, w.imageUrl);
  return `<span class="utility-icon">${logo ? `<img class="space-logo" src="${esc(logo)}" alt="">` : icon(w.type === 'personal' ? 'user-round' : w.type === 'organization' ? 'building-2' : 'layers', 18)}</span>`;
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
function members() {
  const ws = context.workspace(), state = context.state(), owner = ws.role === 'owner' && !state.user.demo && ws.type === 'group';
  const managesLogo = ws.role === 'owner' && ws.type !== 'group';
  content('สมาชิกในพื้นที่ทำงาน', `<div class="account-summary">${spaceIcon(ws)}<div><b>${esc(ws.name)}</b><p>${ws.memberIds.length} คน</p></div></div>
    ${ws.description ? `<p class="team-description">${esc(ws.description)}</p>` : ''}
    <div class="picker-list">${ws.memberIds.map(id => {
    const person = state.people.find(p => p.id === id);
    return `<div class="pick-row"><button class="member-profile-link" data-person="${esc(id)}">${avatar(person)}<span class="row-text">${esc(person?.name)}${state.user.id === id ? ' (คุณ)' : ''}</span></button>${owner && id !== state.user.id ? `<button type="button" class="text-btn danger" data-remove="${esc(id)}">นำออก</button>` : ''}</div>`;
  }).join('')}</div>${ws.type === 'group' && !state.user.demo && (ws.role === 'owner' || ws.role === 'manager')
    ? `<div class="dialog-actions"><button type="button" class="primary" data-team-invite>${icon('user-plus', 16)}เชิญเข้าทีม</button>${owner ? `<button class="secondary" data-panel="team-settings">${icon('settings', 16)}ตั้งค่าทีม</button>` : ''}</div>` : ''}
    ${managesLogo ? '<div class="dialog-actions"><button class="secondary" data-panel="workspace-logo">รูปพื้นที่ทำงาน</button></div>' : ''}
    ${ws.type === 'group' && ws.role !== 'owner' && !state.user.demo ? '<div class="dialog-actions"><button class="text-btn danger" data-panel="leave">ออกจากทีมนี้</button></div>' : ''}`);
}
async function loadMemberProfile(dialog:HTMLDialogElement, personId:string, signal:AbortSignal) {
  const workspace: Workspace = context.workspace();
  const {user,people} = context.state();
  const person: Person = people.find(item=>item.id === personId);
  if (!person || !workspace?.memberIds.includes(personId)) return;
  const identity = memberProfileIdentity(person);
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
  content('บัญชีผู้ใช้', `<div class="account-summary">${avatar(u)}<div><b>${esc(u.name)}</b><p>${u.demo ? 'บัญชีทดลองส่วนตัว' : esc(u.email)}</p>${u.username ? `<p>ชื่อผู้ใช้ · ${esc(u.username)}</p>` : ''}${u.emailVerified ? '<small class="account-verified">ยืนยันอีเมลแล้ว</small>' : ''}</div></div>${u.demo ? `<p class="form-help">ข้อมูลตัวอย่างนี้แยกเฉพาะเบราว์เซอร์ของคุณ สมัครบัญชีเพื่อเริ่มพื้นที่ของตัวเองและเชิญเพื่อนเข้ากลุ่ม</p>${accountActions}` : `
    ${u.bio ? `<p class="team-description">${esc(u.bio)}</p>` : ''}
    <div class="account-menu">
      <button type="button" class="pick-row" data-panel="billing">${icon('layers', 18)}<span class="row-text">แพ็กเกจและโควตาโปรเจกต์</span>${icon('chevron-right', 16)}</button>
      <a class="pick-row" href="${profilePath}" data-open-profile>${icon('user-round', 18)}<span class="row-text">แก้ไขโปรไฟล์</span>${icon('chevron-right', 16)}</a>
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
  if ('workflow' in changes) changes.requiresTest = values.requiresTest;
  if (Object.keys(changes).length) {
    const expectedDetails = saved && form.dataset.form === 'project-plan'
      ? Object.fromEntries(projectDetailFields.filter(field => field in changes).map(field => [field,saved[field]])) : undefined;
    await api(path, 'PATCH', { ...changes, ...(expectedDetails && Object.keys(expectedDetails).length ? {expectedDetails} : {}) });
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
    ${u.demo ? '' : '<div class="dialog-actions"><button type="button" class="secondary" data-panel="billing">แพ็กเกจและโควตาโปรเจกต์</button></div>'}`);
}
function findWorkspaceProject(projectId?: string | null): Project | undefined {
  const ws: Workspace = context.workspace();
  if (!ws || !projectId) return;
  return context.state().projects.find((p: Project) => p.id === projectId && p.workspaceId === ws.id);
}
function findOwnedProject(projectId?: string | null): Project | undefined {
  return context.workspace()?.role === 'owner' ? findWorkspaceProject(projectId) : undefined;
}

async function loadDeleteReview(form:HTMLFormElement) {
  const summary = form.querySelector<HTMLElement>('[data-delete-summary]');
  const status = form.querySelector<HTMLElement>('[data-delete-status]');
  const reload = form.querySelector<HTMLButtonElement>('[data-delete-review-reload]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const isTask = form.dataset.form === 'task-delete';
  const columnId = form.dataset.columnId;
  const restoreFocus = document.activeElement === reload;
  delete form.dataset.deleteReview;
  submit.disabled = true;
  reload.disabled = true;
  form.setAttribute('aria-busy','true');
  if (!reload.hidden) status.textContent = 'กำลังตรวจผลกระทบล่าสุด…';
  try {
    const id = encodeURIComponent(form.dataset.id);
    const path = columnId ? `/api/tasks/${id}/board?deleteColumn=${encodeURIComponent(columnId)}`
      : `/api/${isTask ? 'tasks' : 'projects'}/${id}/delete-review`;
    const review = await api<ProjectDeleteReview | TaskDeleteReview | BoardColumnDeleteReview>(path);
    if (!form.isConnected) return;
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
      summary.innerHTML = `<p>งาน <strong>${esc(title)}</strong>${descendants ? ` และงานย่อย ${descendants} งาน` : ''} จะย้ายเข้าถังขยะพร้อมความคิดเห็นและประวัติ</p>
        <p class="form-help">คุณสามารถกู้คืนงานได้จากหน้าถังขยะภายใน 30 วัน</p>`;
      form.dataset.reviewVersion = String(version);
    } else {
      const {name,active,trash} = review;
      summary.innerHTML = `<p>ยืนยันการลบโปรเจกต์ <strong>${esc(name)}</strong> หรือไม่?</p>
        <p class="form-help">โปรเจกต์ที่ลบแล้วกู้คืนไม่ได้${active ? ` งาน ${active} รายการจะย้ายไปที่รายการงานรวมของพื้นที่ทำงาน` : ''}</p>
        ${trash ? `<p class="form-help">งานในถังขยะ ${trash} รายการจะกู้คืนไปยังรายการงานรวมได้ตามปกติ</p>` : ''}`;
      form.dataset.taskCount = String(active);
    }
    form.dataset.deleteReview = review.review;
    status.textContent = '';
    reload.hidden = true;
    submit.disabled = false;
    if (restoreFocus) form.querySelector<HTMLButtonElement>('[data-close]')?.focus();
  } catch (error) {
    if (!form.isConnected) return;
    summary.querySelector('[data-delete-skeleton]')?.remove();
    status.textContent = error.message;
    reload.hidden = false;
  } finally {
    form.removeAttribute('aria-busy');
    reload.disabled = false;
  }
}

function deleteReviewDialog(kind:'task-delete'|'project-delete'|'task-board-column-delete', id:string, name:string, columnId?:string) {
  const task = kind === 'task-delete';
  const title = task ? 'ย้ายงานเข้าถังขยะ' : columnId ? 'ลบคอลัมน์' : 'ลบโปรเจกต์';
  const summary = task ? `ย้ายงาน <strong>${esc(name)}</strong> เข้าถังขยะ` : `${title} <strong>${esc(name)}</strong> หรือไม่?`;
  content(title, `<form data-form="${kind}" data-id="${esc(id)}"${columnId ? ` data-column-id="${esc(columnId)}"` : ''}>
      <div data-delete-summary><p>${summary}</p>
        <div data-delete-skeleton>${contentSkeleton(`กำลังตรวจผลกระทบก่อน${title}…`,'text')}</div></div>
      <div data-delete-status class="form-help" role="status"></div>
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="button" class="secondary" data-delete-review-reload hidden>ตรวจผลกระทบล่าสุด</button>
        <button class="danger-btn" type="submit" disabled>${icon('trash-2', 15)}${task ? 'ย้ายเข้าถังขยะ' : title}</button></div>
    </form>`);
  void loadDeleteReview(modal.querySelector(`form[data-form="${kind}"]`));
}

function projectDelete(projectId?: string | null) {
  const project = findOwnedProject(projectId ?? context.ui.projectId);
  if (project) deleteReviewDialog('project-delete',project.id,project.name);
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

function panel(type, returned?: BillingReturn, projectWorkspaceId?: string) {
  const ui = context.ui;
  const user = context.state().user;
  if (type === 'account') return account();
  if (type === 'settings') return settings();
  if (type === 'billing') {
    if (user.demo) return account();
    content('แพ็กเกจและโควตาโปรเจกต์', billingMarkup);
    return bindBillingPanel(modal, context.state().workspaces, context.workspace()?.id, returned);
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
  if (type === 'leave') {
    const ws = context.workspace();
    return content('ออกจากทีม', `<form data-form="leave" data-id="${esc(ws.id)}"><p>ยืนยันการออกจาก ${esc(ws.name)}? คุณจะเข้าถึงงานของทีมนี้ได้อีกครั้งเมื่อเข้าร่วมด้วยรหัสเชิญใหม่</p>${footer('ยืนยันออกจากทีม')}</form>`);
  }
  if (type === 'workspace') return content('สร้างพื้นที่ทำงาน', `<form data-form="workspace">${input('ชื่อพื้นที่ทำงาน', 'name', 'required maxlength="100" autocomplete="off" autofocus')}<label class="field">ประเภทพื้นที่<select name="type">${options({ personal: 'ส่วนตัว', organization: 'องค์กร' }, 'personal')}</select></label>${imageEditor('โลโก้พื้นที่ทำงาน')}${footer('สร้างพื้นที่')}</form>`);
  if (type === 'project' || type === 'project-choose-workspace') {
    const chooseWorkspace = type === 'project-choose-workspace';
    const ws: Workspace | undefined = projectWorkspaceId
      ? context.state().workspaces.find((item: Workspace) => item.id === projectWorkspaceId) : context.workspace();
    if (!chooseWorkspace && !canCreateWorkspaceProject(ws?.role, ws?.type)) return;
    const destination = projectDestinationField(context.state().workspaces, chooseWorkspace ? undefined : ws);
    const nameAttributes = `required maxlength="100" autocomplete="off"${chooseWorkspace ? '' : ' autofocus'}`;
    content('สร้างโปรเจกต์', `<form data-form="project"${user.demo ? ' data-demo' : ''}>${destination}${projectCreationQuotaMarkup}${input('ชื่อโปรเจกต์', 'name', nameAttributes)}${projectDetailsFields()}
      ${projectAssigneeFields('ผู้ที่เลือกจะเป็นสมาชิกโปรเจกต์ด้วย')}${projectColorFields(defaultProjectColor)}${planFields()}${imageEditor('ภาพปกโปรเจกต์')}
      ${creationDestination(chooseWorkspace ? 'เลือกพื้นที่ทำงาน' : ws.name,'project-save-destination')}${footer('สร้างโปรเจกต์','project-save-destination')}</form>`);
    const form = modal.querySelector<HTMLFormElement>('form[data-form="project"]');
    fillProjectAssignees(form, chooseWorkspace ? undefined : ws);
    void refreshProjectCreationQuota(form);
    return;
  }
  if (type === 'project-plan') {
    const project = findWorkspaceProject(ui.projectId);
    if (!project?.canManage) return;
    const owner = context.workspace()?.role === 'owner';
    return content('ตั้งค่าโปรเจกต์', `<form data-form="project-plan" data-id="${esc(project.id)}">
      ${input('ชื่อโปรเจกต์','name',`required maxlength="100" autocomplete="off" autofocus value="${esc(project.name)}"`)}${projectDetailsFields(project)}
      <div class="billing-account project-detail-conflict" data-project-conflict hidden>
        <p class="form-help" data-project-conflict-message role="status" tabindex="-1"></p>
        <dl hidden></dl><button type="button" class="secondary" data-reload-project-details>ดูข้อมูลล่าสุด</button>
      </div>
      ${projectColorFields(project.color)}<p class="form-help plan-note">ขั้นตอนสำหรับงานใหม่ในโปรเจกต์นี้</p>${planFields(project.workflow, project.requiresTest)}${owner ? imageEditor('ภาพปกโปรเจกต์', entityImageSrc('projects', project.id, project.imageUrl)) : ''}${footer('บันทึกโปรเจกต์')}</form>
      <div class="dialog-actions">${owner && !user.demo && projectMoveDestinations(context.workspace(), context.state().workspaces).length ? `<button type="button" class="secondary" data-panel="project-move">${icon('arrow-right', 16)}ย้ายโปรเจกต์</button>` : ''}
      ${owner ? `<button type="button" class="text-btn danger" data-panel="project-delete">${icon('trash-2', 16)}ลบโปรเจกต์</button>` : ''}</div>`);
  }
  if (type === 'project-move') {
    const project = findOwnedProject(ui.projectId);
    const source: Workspace = context.workspace();
    if (!project || source.role !== 'owner' || user.demo) return;
    const destinations = projectMoveDestinations(source, context.state().workspaces);
    return content('ย้ายโปรเจกต์', destinations.length ? `<form data-form="project-move-preview" data-id="${esc(project.id)}">
      <p class="form-help">ย้าย ${esc(project.name)} จาก ${esc(source.name)} พร้อมงาน งานย่อย และเช็กลิสต์</p>
      <label class="field">พื้นที่ปลายทาง<select name="destinationId" required autofocus><option value="">เลือกพื้นที่</option>
      ${destinations.map((w: Workspace) => `<option value="${esc(w.id)}">${esc(w.name)} · ${wsLabel[w.type]}</option>`).join('')}</select></label>
      ${footer('ตรวจสอบก่อนย้าย')}</form>` : '<p>ยังไม่มีพื้นที่ปลายทางที่ย้ายได้ คุณต้องเป็นเจ้าของทั้งสองพื้นที่ และอย่างน้อยหนึ่งพื้นที่ต้องเป็นพื้นที่บริษัท</p>');
  }
  if (type === 'project-delete') return projectDelete(ui.projectId);
  if (type === 'join') return content('ใช้รหัสเชิญ', `<form data-form="join">${input('รหัสเชิญ', 'token', 'required maxlength="128" spellcheck="false" autocomplete="off" autofocus')}${footer('เข้าร่วม')}</form>`);
  if (type === 'filters') return content('ตัวกรองงาน', `<form data-form="filters"><label class="field">สถานะ<select name="status">${options({ '': 'ทุกสถานะ', ...statusLabel }, ui.status)}</select></label><label class="field">ความสำคัญ<select name="priority">${options({ '': 'ทุกระดับ', ...priorityLabel }, ui.priority)}</select></label><div class="form-footer"><button type="button" class="secondary" data-clear>ล้างตัวกรอง</button><button class="primary" type="submit">แสดงงาน</button></div></form>`);
}
export function showDialog(type, itemId?: string, returned?: BillingReturn, onTaskDeleted?:()=>void) {
  const columnAction = ['task-board-column-rename', 'task-board-column-delete', 'task-board-column-move'].includes(type);
  if (!columnAction && !['account', 'settings', 'billing', 'feedback', 'workspaces', 'workspace', 'team', 'team-settings', 'project', 'project-choose-workspace', 'project-plan', 'project-delete', 'join', 'filters', 'members', 'task-folder-create', 'task-folder-move', 'task-folder-manage', 'task-project-move', 'task-delete', 'task-board-card-move'].includes(type)) return;
  if (type === 'project-choose-workspace' && !context.state().workspaces.some(isProjectDestination)) return;
  if (type === 'project') {
    const ws: Workspace | undefined = context.workspace();
    if (!canCreateWorkspaceProject(ws?.role, ws?.type)) return;
  }
  const targetProject = type === 'project-delete' ? findOwnedProject(itemId ?? context.ui.projectId) : null;
  if (type === 'project-delete' && !targetProject) return;
  if (type === 'project-plan' && !findWorkspaceProject(context.ui.projectId)?.canManage) return;
  const task = ['task-folder-move', 'task-project-move', 'task-delete', 'task-board-card-move'].includes(type) ? context.state().tasks.find(item => item.id === itemId) : null;
  const folder = type === 'task-folder-manage' ? context.state().taskFolders?.find(item => item.id === itemId) : null;
  const boardParent = columnAction || type === 'task-board-card-move' ? context.boardTask() : null;
  const boardColumnName = (columnId?: string) => boardParent && columnId ? taskBoardColumnTitle(boardParent.board ?? {},columnId) : null;
  const columnName = columnAction ? boardColumnName(itemId) : null;
  function focusColumn(columnId = itemId) {
    if (!boardParent || context.boardTask()?.id !== boardParent.id) return;
    const trigger = columnId ? document.querySelector<HTMLElement>(`[data-column-menu-trigger="${CSS.escape(columnId)}"]`) : null;
    (trigger ?? document.querySelector<HTMLElement>('[data-add-board-column]'))?.focus();
  }
  if (type === 'task-folder-move' && !task) return;
  if (type === 'task-project-move' && (!task || task.parentId || task.shared || task.canEdit === false || task.canManageStructure === false)) return;
  if (type === 'task-delete' && (!task || !task.canDelete)) return;
  if (type === 'task-folder-manage' && !folder) return;
  const moveBoardCards = type === 'task-board-column-move' && boardParent?.canManageBoardCards;
  if (columnAction && (!columnName || !moveBoardCards && (!boardParent?.canEdit || boardParent.canManageStructure === false))) return;
  if (type === 'task-board-card-move' && (!boardParent || !(boardParent.canManageBoardCards || (boardParent.canChangeStatus ?? boardParent.canEdit)) || !task || task.parentId !== boardParent.id || !canMoveAcrossBoardColumns(task))) return;
  closeDialog();
  const el = document.createElement('dialog');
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
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-action="feedback"]')?.focus({preventScroll:true});
      },
    });
    return;
  }
  let boardMove: { request: BoardMoveRequest; count: number } | undefined;
  function explainBoardMove(sourceId: string, cards: Task[]) {
    const form = el.querySelector<HTMLFormElement>('[data-form^="task-board-"]');
    const select = form.querySelector<HTMLSelectElement>('[name="destinationId"]');
    const explanation = form.querySelector('[data-board-move-waiting]');
    function update() {
      if (form.dataset.moveSaved || select.disabled) return;
      const selected = new Set(new FormData(form).getAll('taskId'));
      const active = form.dataset.form === 'task-board-card-move' ? cards : cards.filter(card=>selected.has(card.id));
      const names = new Set<string>();
      for (const option of select.options) {
        if (!option.value || option.value === sourceId) continue;
        const blockers = boardMoveBlockers(active,option.value);
        option.disabled = blockers.length > 0;
        for (const name of blockers) names.add(name);
      }
      if (select.selectedOptions[0]?.disabled) select.value = '';
      explanation.textContent = names.size ? `บางสถานะยังย้ายไม่ได้ · รอให้ ${[...names].join(', ')} เสร็จก่อน` : '';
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
    content('สร้างโฟลเดอร์', `<form data-form="task-folder-create">${input('ชื่อโฟลเดอร์', 'name', 'required maxlength="80" autofocus')}${footer('สร้างโฟลเดอร์')}</form>`);
  } else if (folder) {
    content('จัดการโฟลเดอร์', `<form data-form="task-folder-rename" data-id="${esc(folder.id)}">
      ${input('ชื่อโฟลเดอร์', 'name', `required maxlength="80" autofocus value="${esc(folder.name)}"`)}
      ${footer('บันทึกชื่อ')}</form>
      <div class="dialog-actions"><button type="button" class="text-btn danger" data-confirm-folder-delete>${icon('trash-2', 16)}ลบโฟลเดอร์</button></div>`);
  } else if (type === 'task-project-move' && task) {
    const state = context.state();
    const projects = state.projects.filter((p: Project) => p.workspaceId === task.workspaceId);
    const ws = state.workspaces.find((w: Workspace) => w.id === task.workspaceId);
    if (!projects.length) {
      content('ย้ายงานเข้าโปรเจกต์', `<p class="form-help">${esc(task.title)}</p><p>ยังไม่มีโปรเจกต์ในพื้นที่ทำงานนี้</p>
        <div class="dialog-actions">${ws && canCreateWorkspaceProject(ws.role, ws.type) ? `<button type="button" class="primary" data-panel="project" data-workspace-id="${esc(ws.id)}">${icon('plus', 16)}สร้างโปรเจกต์</button>` : ''}<button type="button" class="secondary" data-close>ปิด</button></div>`);
    } else {
      const selected = task.projectId ?? '';
      const destinations = Object.fromEntries([['', 'ไม่ระบุโปรเจกต์'], ...projects.map((p: Project) => [p.id, p.name])]);
      content('ย้ายงานเข้าโปรเจกต์', `<p class="form-help">${esc(task.title)}</p><form data-form="task-project-move" data-id="${esc(task.id)}">
        <label class="field">โปรเจกต์<select name="projectId" autofocus>${options(destinations, selected)}</select></label>${footer('บันทึก')}
      </form>`);
    }
  } else if (type === 'task-delete' && task) {
    deleteReviewDialog('task-delete',task.id,task.title);
  } else if (task) {
    const state = context.state();
    const selected = state.taskFolderIds?.[task.id] ?? '';
    const destinations = Object.fromEntries([['', 'ไม่มีโฟลเดอร์'], ...(state.taskFolders ?? []).map(folder => [folder.id, folder.name])]);
    content('ย้ายงานเข้าโฟลเดอร์', `<p class="form-help">${esc(task.title)}</p><form data-form="task-folder-move" data-id="${esc(task.id)}">
      <label class="field">โฟลเดอร์<select name="folderId" autofocus>${options(destinations, selected)}</select></label>${footer('บันทึก')}
    </form>`);
  } else if (type === 'project-delete' && targetProject) {
    projectDelete(targetProject.id);
  } else panel(type === 'feedback' ? 'account' : type, returned);
  el.setAttribute('aria-label', el.querySelector('h2').textContent);
  bindImagePreviews(el);
  el.showModal();
  if (type === 'project-delete' || type === 'task-delete' || type === 'task-board-column-delete') el.querySelector<HTMLElement>('.form-footer [data-close]')?.focus();
  el.addEventListener('change', handlePlanFieldChange);
  el.addEventListener('change', event => {
    const field = event.target;
    if (field instanceof HTMLInputElement && field.name === 'assigneeId' && field.form) updateAssigneeCount(field.form);
    if (field instanceof HTMLSelectElement && field.name === 'workspaceId' && field.form?.dataset.form === 'project') {
      const workspace = context.state().workspaces.find((item: Workspace) => item.id === field.value);
      field.form.querySelector('#project-save-destination strong').textContent = workspace?.name ?? 'เลือกพื้นที่ทำงาน';
      fillProjectAssignees(field.form, workspace);
      void refreshProjectCreationQuota(field.form);
    }
  });
  el.addEventListener('input', event => {
    const picker = event.target;
    if (picker instanceof HTMLInputElement && picker.name === 'color') syncProjectSwatches(picker);
    if (picker instanceof HTMLTextAreaElement && picker.name === 'repositoryUrls') {
      picker.removeAttribute('aria-invalid');
      picker.form.querySelector('#project-repository-error').textContent = '';
    }
    if ((picker instanceof HTMLInputElement || picker instanceof HTMLTextAreaElement || picker instanceof HTMLSelectElement) &&
        picker.form?.dataset.form === 'project') syncProjectCreationSubmit(picker.form);
  });
  el.addEventListener('cancel', e => { if (el.dataset.saving) e.preventDefault(); });
  el.addEventListener('close', () => {
    memberProfileRequest?.abort();
    el.remove();
    returned?.clear();
    if (modal !== el) return;
    modal = null;
    if (columnAction && document.activeElement === document.body) focusColumn();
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
        return;
      }
      if ('close' in d) { el.close(); return; }
      if ('creationQuotaRetry' in d) { void refreshProjectCreationQuota(b.form); return; }
      if ('reloadProjectDetails' in d) { void loadCurrentProjectDetails(b.form); return; }
      if ('columnTitleReload' in d) { void loadBoardColumnTitle(b.form); return; }
      if ('deleteReviewReload' in d) { void loadDeleteReview(b.form); return; }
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
      if (d.panel) { panel(d.panel, undefined, d.workspaceId); el.setAttribute('aria-label', el.querySelector('h2').textContent); el.querySelector<HTMLElement>(['project-delete', 'billing'].includes(d.panel) ? '[data-close]' : '[autofocus]')?.focus(); return; }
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
        const team: Workspace = context.workspace();
        if (team?.type !== 'group' || !['owner', 'manager'].includes(team.role) || context.state().user.demo) return;
        const closeInvite = openCollaborationInvite({ senderId: context.state().user.id, scopeType: 'team', scopeId: team.id,
          title: team.name, roles: ['member'], onChange: context.onCollaborationChange });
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
        const person = context.state().people.find(p => p.id === d.remove);
        content('นำสมาชิกออกจากกลุ่ม', `<p>ยืนยันการนำ ${esc(person?.name)} ออกจาก ${esc(context.workspace().name)}? สมาชิกจะเสียสิทธิ์เข้าถึงงานของกลุ่มทันที</p><form data-form="remove"><input type="hidden" name="userId" value="${esc(d.remove)}">${footer('นำออกจากกลุ่ม')}</form>`);
      }
    } catch (error) { b.disabled = false; if (el.open) context.notify(error.message); }
  });
  el.addEventListener('submit', async e => {
    e.preventDefault();
    if (el.dataset.saving) return;
    const f = e.target as HTMLFormElement, formData = new FormData(f), data = Object.fromEntries(formData);
    const deletion = f.dataset.form === 'project-delete' || f.dataset.form === 'task-delete' || f.dataset.form === 'task-board-column-delete';
    if (f.dataset.columnConflict || deletion && !f.dataset.deleteReview) return;
    if (f.dataset.form === 'project' && projectQuotaBlocksSubmit(f,retryingProjectCreation(f,formData))) return;
    const editsDetails = f.dataset.form === 'project' || f.dataset.form === 'project-plan';
    if (editsDetails && (f.dataset.projectConflict || !f.dataset.createdId && !validateProjectRepositories(f,formData))) return;
    const waitingForConfirmation = ['task-board-card-move', 'task-board-column-move'].includes(f.dataset.form);
    el.dataset.saving = '1'; f.inert = true; f.setAttribute('aria-busy', 'true');
    const button = f.querySelector<HTMLButtonElement>('[type="submit"]'); button.disabled = true;
    const closeButton = el.querySelector<HTMLButtonElement>('.dialog-head [data-close]'); closeButton.disabled = true;
    if (!waitingForConfirmation) setLoadingNotice(el, f.dataset.deleted || f.dataset.imageSaved || f.dataset.columnSaved ? 'กำลังโหลดข้อมูลล่าสุด…' : f.dataset.createdId ? 'กำลังบันทึกรูป…' : formLoadingLabels[f.dataset.form] ?? 'กำลังบันทึกข้อมูล…');
    try {
      await validateImageSelection(f);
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
        case 'project-move-preview': {
          const destination: Workspace = context.state().workspaces.find(w => w.id === data.destinationId);
          const { review, tasks, subtasks, removedAssignees, removedAssignments, revokedShares, revokedProjectManagers, removedProjectAssignees = [] } = await api<{
            review: string; tasks: number; subtasks: number; removedAssignees: string[]; removedAssignments: number; revokedShares: number;
            revokedProjectManagers: number; removedProjectAssignees?: string[];
          }>('/api/projects/' + encodeURIComponent(f.dataset.id) + '/move', 'POST', data);
          if (!el.open) return;
          content('ยืนยันย้ายโปรเจกต์', `<form data-form="project-move-confirm" data-id="${esc(f.dataset.id)}">
            <input type="hidden" name="destinationId" value="${esc(destination.id)}"><input type="hidden" name="review" value="${esc(review)}">
            <p>ย้ายไป <strong>${esc(destination.name)}</strong> พร้อมงานหลัก ${tasks} งาน งานย่อย ${subtasks} งาน และเช็กลิสต์ทั้งหมด</p>
            <p class="form-help">สมาชิกพื้นที่ปลายทางจะเข้าถึงโปรเจกต์นี้ตามสิทธิ์ของพื้นที่</p>
            ${removedProjectAssignees.length ? `<p class="form-help">นำ ${esc(removedProjectAssignees.join(', '))} ออกจากรายชื่อผู้รับผิดชอบโปรเจกต์ เนื่องจากไม่ได้อยู่ในพื้นที่ปลายทาง</p>` : ''}
            ${removedAssignments ? `<p class="form-help">นำผู้รับผิดชอบที่อยู่นอกพื้นที่ปลายทางออกจากงาน ${removedAssignments} การมอบหมาย${removedAssignees.length ? ` (${esc(removedAssignees.join(', '))})` : ''}</p>` : ''}
            ${revokedShares ? `<p class="form-help">ยกเลิกสิทธิ์แชร์และคำเชิญเดิมรวม ${revokedShares} รายการ</p>` : ''}
            ${revokedProjectManagers ? `<p class="form-help">ถอนสิทธิ์ผู้ช่วยจัดการ ${revokedProjectManagers} คนเมื่อย้ายพื้นที่</p>` : ''}
            ${footer('ยืนยันการย้าย')}<button type="button" class="text-btn" data-panel="project-move">เลือกพื้นที่อีกครั้ง</button></form>`);
          el.setAttribute('aria-label', 'ยืนยันย้ายโปรเจกต์');
          el.querySelector<HTMLElement>('[data-close]')?.focus();
          break;
        }
        case 'project-move-confirm': {
          const projectId = f.dataset.id;
          await api('/api/projects/' + encodeURIComponent(projectId) + '/move', 'POST', data);
          await context.refresh();
          context.switchWorkspace(data.destinationId);
          context.navigate('project', projectId);
          context.notify('ย้ายโปรเจกต์แล้ว');
          break;
        }
        case 'project-delete': {
          const projectId = f.dataset.id;
          const hadTasks = Number(f.dataset.taskCount) > 0;
          if (!f.dataset.deleted) {
            await api('/api/projects/' + encodeURIComponent(projectId), 'DELETE', {review:f.dataset.deleteReview});
            f.dataset.deleted = '1';
          }
          await context.refresh();
          if (el.open) el.close();
          context.notify(hadTasks ? 'ลบโปรเจกต์แล้ว งานในโปรเจกต์ย้ายไปรายการรวม' : 'ลบโปรเจกต์แล้ว');
          break;
        }
        case 'task-folder-create': {
          if (!f.dataset.createdId) {
            const result = await api<{ id: string }>('/api/task-folders', 'POST', data);
            f.dataset.createdId = result.id;
          }
          await context.refresh();
          if (el.open) { el.close(); context.selectTaskFolder(f.dataset.createdId); }
          context.notify('สร้างโฟลเดอร์แล้ว');
          break;
        }
        case 'task-folder-move':
          await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/folder', 'PATCH', { folderId: data.folderId || null });
          await context.refresh(); el.close(); context.notify(data.folderId ? 'ย้ายงานเข้าโฟลเดอร์แล้ว' : 'นำงานออกจากโฟลเดอร์แล้ว'); break;
        case 'task-project-move': {
          const current = context.state().tasks.find((item: Task) => item.id === f.dataset.id);
          if (!current) throw new Error('ไม่พบงานนี้แล้ว กรุณาลองอีกครั้ง');
          await api('/api/tasks/' + encodeURIComponent(current.id), 'PATCH', { version: current.version, projectId: data.projectId || null });
          await context.refresh();
          if (el.open) el.close();
          context.notify(data.projectId ? 'ย้ายงานเข้าโปรเจกต์แล้ว' : 'นำงานออกจากโปรเจกต์แล้ว');
          break;
        }
        case 'task-delete': {
          if (!f.dataset.deleted) {
            await api('/api/tasks/' + encodeURIComponent(f.dataset.id), 'DELETE', {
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
          await api('/api/task-folders/' + encodeURIComponent(f.dataset.id), 'PATCH', { name: data.name });
          await context.refresh(); el.close(); context.notify('เปลี่ยนชื่อโฟลเดอร์แล้ว'); break;
        case 'task-folder-delete':
          if (!f.dataset.deleted) {
            await api('/api/task-folders/' + encodeURIComponent(f.dataset.id), 'DELETE');
            f.dataset.deleted = '1';
          }
          await context.refresh(); el.close(); context.notify('ลบโฟลเดอร์แล้ว งานกลับไปอยู่ในรายการรวม'); break;
        case 'task-board-column-rename': {
          if (!f.dataset.columnSaved) {
            const title = String(data.title ?? '').trim();
            if (!title) throw new Error('กรุณากรอกชื่อคอลัมน์');
            await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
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
              const waiting = boardMoveBlockers(cards,destination);
              if (waiting.length) throw new Error(`รอให้งานก่อนหน้าเสร็จก่อน · ${waiting.join(', ')}`);
              const confirmed = await context.confirmBoardMove(cards);
              if (confirmed === null || !el.open || !f.isConnected) break;
              const change = bulk ? {action:'move',taskIds,sourceColumnId:f.dataset.columnId}
                : {action:'place',taskId:f.dataset.taskId,sourceColumnId:f.dataset.sourceColumnId};
              const request = createBoardMove(f.dataset.id,'board',{...change,columnId:destination,confirmResponsibility:confirmed});
              boardMove = {request,count:taskIds.length};
            }
            setLoadingNotice(el, formLoadingLabels[f.dataset.form]);
            try {
              await sendBoardMove(boardMove.request,retry,()=>setLoadingNotice(el,'กำลังตรวจผลการย้าย…'));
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
          const count = boardMove.count;
          context.notify(count === 1 ? 'ย้ายงานแล้ว' : `ย้ายงานแล้ว ${count} งาน`);
          break;
        }
        case 'task-board-column-delete':
          if (!f.dataset.deleted) {
            await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
              action:'delete',columnId:f.dataset.columnId,destinationId:data.destinationId,review:f.dataset.deleteReview,
            });
            f.dataset.deleted = '1';
            button.textContent = 'โหลดข้อมูลล่าสุด';
          }
          await context.refresh(); el.close(); focusColumn(data.destinationId?.toString()); context.notify('ลบคอลัมน์แล้ว'); break;
        case 'filters':
          Object.assign(context.ui, { status: data.status, priority: data.priority, metric: '' }); el.close(); context.render(); break;
        case 'join': {
          const result = await api('/api/join', 'POST', data);
          await context.refresh();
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
          await updateWithImage(f, 'projects', f.dataset.id, '/api/projects/' + f.dataset.id, 'แผนโปรเจกต์');
          await context.refresh(); el.close(); context.notify('บันทึกโปรเจกต์แล้ว'); break;
        case 'team-settings':
          await updateWithImage(f, 'workspaces', f.dataset.id, '/api/workspaces/' + f.dataset.id, 'ข้อมูลทีม');
          await context.refresh(); if (el.open) members(); context.notify('บันทึกข้อมูลทีมแล้ว'); break;
        case 'leave':
          await api('/api/workspaces/' + f.dataset.id + '/leave', 'POST', {});
          await context.refresh(); el.close(); context.notify('ออกจากทีมแล้ว'); break;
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
          await api('/api/workspaces/' + context.workspace().id + '/remove-member', 'POST', data); await context.refresh(); members(); context.notify('นำสมาชิกออกแล้ว'); break;
      }
    } catch (error) {
      if (el.open && f.dataset.form === 'project' && !f.dataset.createdId && error instanceof ApiError &&
          (error.code === projectCreationQuotaCode || [401, 403, 404].includes(error.status))) {
        void refreshProjectCreationQuota(f, error);
        f.inert = false;
        f.querySelector<HTMLElement>('[data-creation-quota-status]')?.focus();
      } else if (el.open && f.dataset.form === 'project' && !f.dataset.createdId && retryingProjectCreation(f)) {
        void refreshProjectCreationQuota(f);
        context.notify(error.message);
      } else if (el.open && error instanceof ApiError && error.code === projectDetailsConflictCode && f.dataset.form === 'project-plan') {
        f.dataset.projectConflict = '1';
        const panel = f.querySelector<HTMLElement>('[data-project-conflict]');
        const status = panel.querySelector<HTMLElement>('[data-project-conflict-message]');
        panel.hidden = false;
        panel.querySelector('dl').hidden = true;
        status.textContent = error.message;
        f.inert = false;
        status.focus();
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
      } else if (el.open && deletion && error instanceof ApiError && [projectDeleteReviewChangedCode,taskDeleteReviewChangedCode,boardColumnDeleteReviewChangedCode].includes(error.code)) {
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
      else button.disabled = Boolean(f.dataset.projectConflict || f.dataset.columnConflict) || deletion && !f.dataset.deleteReview;
      closeButton.disabled = false;
      if (el.open && f.isConnected && !el.contains(document.activeElement)) button.focus({ preventScroll: true });
    }
  });
}
