import { ApiError, api, assigneeChoices, avatar, esc, icon, loadingPopup, priorityLabel, projectColor, setLoadingNotice, statusLabel, updateAssigneeCount } from './ui';
import { planFields, handlePlanFieldChange } from './plan-fields';
import { bindImagePreviews, entityImageSrc, imageEditor, saveEntityImage, validateImageSelection, type ImageEntity } from './entity-image';
import type { Person, Project, Task, Workspace } from './types';
import { usernameHint, usernamePattern } from '../shared/account';
import { taskBoardColumn, taskBoardColumnIds } from '../shared/task-board';
import { billingMarkup, bindBillingPanel, type BillingReturn } from './billing';
import { confirmAction } from './notice';
import { notificationCategories } from './notifications';
import { notificationPreferences } from '../shared/notifications';
import { canCreateWorkspaceProject } from '../shared/workspace-permissions';
import { themeName } from './theme-editor';
import { openCollaborationInvite } from './collaboration';

let context;
let modal: HTMLDialogElement | null;
const wsLabel = { personal: 'ส่วนตัว', group: 'กลุ่ม', organization: 'องค์กร' };
const formLoadingLabels: Record<string, string> = {
  workspace: 'กำลังสร้างพื้นที่ทำงาน…', team: 'กำลังสร้างทีม…', project: 'กำลังสร้างโปรเจกต์…',
  'task-folder-create': 'กำลังสร้างโฟลเดอร์…', 'workspace-delete': 'กำลังลบพื้นที่ทำงาน…',
  'project-delete': 'กำลังลบโปรเจกต์…', 'task-delete': 'กำลังย้ายงานเข้าถังขยะ…',
  'project-assignees': 'กำลังบันทึกผู้รับผิดชอบ…',
  profile: 'กำลังบันทึกโปรไฟล์…',
  'task-folder-delete': 'กำลังลบโฟลเดอร์…', 'task-board-column-delete': 'กำลังลบคอลัมน์…',
  'task-board-column-rename': 'กำลังเปลี่ยนชื่อคอลัมน์…',
  'task-board-card-move': 'กำลังย้ายงาน…', 'task-board-column-move': 'กำลังย้ายงาน…',
  feedback: 'กำลังส่งข้อเสนอแนะ…',
};
export function setupDialogs(value) { context = value; }
export function closeDialog() { if (modal?.open) modal.close(); }
const input = (label, name, opts = '') => `<label class="field">${label}<input name="${name}" ${opts}></label>`;
const options = (choices, current) => Object.entries(choices).map(([key, val]) => `<option value="${esc(key)}" ${key === current ? 'selected' : ''}>${esc(val)}</option>`).join('');
const footer = (text) => `<div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button><button class="primary" type="submit">${text}</button></div>`;
const bioField = (label: string, name: string, value = '') => `<label class="field">${label}<textarea name="${name}" rows="3" maxlength="500">${esc(value)}</textarea></label>`;
const currentPassword = () => input('รหัสผ่านปัจจุบัน', 'currentPassword', 'type="password" required maxlength="256" autocomplete="current-password"');

export function isProjectDestination({ role, type }: Workspace) {
  return (type === 'personal' || type === 'group') && canCreateWorkspaceProject(role, type);
}

function projectDestinationField(workspaces: Workspace[]) {
  const destinations = workspaces.filter(isProjectDestination);
  const group = (type: Workspace['type'], label: string) => {
    const choices = destinations.filter(w => w.type === type).map(w => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('');
    return choices ? `<optgroup label="${label}">${choices}</optgroup>` : '';
  };
  return `<label class="field">สร้างโปรเจกต์ไว้ที่<select name="workspaceId" required autofocus>
    <option value="" disabled selected>เลือกพื้นที่ทำงาน</option>${group('personal', 'พื้นที่ส่วนตัว')}${group('group', 'ทีมที่ร่วมงาน')}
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

type EditValues = Record<string, string | boolean>;
const savedValues = new WeakMap<HTMLFormElement, EditValues>();
function editValues(form: HTMLFormElement): EditValues {
  const data = new FormData(form);
  if (form.dataset.form === 'project-plan') return { color: String(data.get('color')), workflow: String(data.get('workflow')), requiresTest: data.get('requiresTest') === 'true' };
  if (form.dataset.form === 'profile') {
    const username = String(data.get('username') ?? '').trim();
    return { name: String(data.get('name') ?? '').trim(), bio: String(data.get('bio') ?? '').trim(), ...(username ? { username } : {}) };
  }
  return { name: String(data.get('name') ?? '').trim(), description: String(data.get('description') ?? '').trim() };
}
function content(title, body) {
  modal.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" aria-label="ปิด" data-close>${icon('x', 18)}</button></div><div class="dialog-body">${body}</div>${loadingPopup()}`;
  modal.setAttribute('aria-label', title);
  const form = modal.querySelector<HTMLFormElement>('form[data-form="project-plan"], form[data-form="team-settings"], form[data-form="profile"]');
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
const accountActions = '<div class="dialog-actions"><a class="primary" href="/register">สมัครสมาชิก</a><button class="secondary" data-auth="login">เข้าสู่ระบบ</button></div>';
function account() {
  const u = context.state().user;
  content('บัญชีผู้ใช้', `<div class="account-summary">${avatar(u)}<div><b>${esc(u.name)}</b><p>${u.demo ? 'บัญชีทดลองส่วนตัว' : esc(u.email)}</p>${u.username ? `<p>ชื่อผู้ใช้ · ${esc(u.username)}</p>` : ''}${u.emailVerified ? '<small class="account-verified">ยืนยันอีเมลแล้ว</small>' : ''}</div></div>${u.demo ? `<p class="form-help">ข้อมูลตัวอย่างนี้แยกเฉพาะเบราว์เซอร์ของคุณ สมัครบัญชีเพื่อเริ่มพื้นที่ของตัวเองและเชิญเพื่อนเข้ากลุ่ม</p>${accountActions}` : `
    ${u.bio ? `<p class="team-description">${esc(u.bio)}</p>` : ''}
    <div class="account-menu">
      <button type="button" class="pick-row" data-panel="billing">${icon('layers', 18)}<span class="row-text">แพ็กเกจและโควตาโปรเจกต์</span>${icon('chevron-right', 16)}</button>
      <button type="button" class="pick-row" data-panel="profile">${icon('user-round', 18)}<span class="row-text">แก้ไขโปรไฟล์</span>${icon('chevron-right', 16)}</button>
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

async function createWithImage(form: HTMLFormElement, data: Record<string, FormDataEntryValue>, assigneeIds: string[]) {
  const project = form.dataset.form === 'project';
  const noun = project ? 'โปรเจกต์' : form.dataset.form === 'team' ? 'ทีม' : 'พื้นที่ทำงาน';
  const kind = project ? 'projects' : 'workspaces';
  if (!form.dataset.createdId) {
    const workspaceId = String(data.workspaceId ?? form.dataset.workspaceId ?? '');
    const payload = project ? { name: data.name, color: data.color, workflow: data.workflow, workspaceId, requiresTest: data.requiresTest === 'true', assigneeIds } :
      form.dataset.form === 'team' ? { ...data, type: 'group' } : data;
    const { id } = await api('/api/' + kind, 'POST', payload);
    form.dataset.createdId = id;
    if (project) {
      form.dataset.workspaceId = workspaceId;
      if (assigneeIds?.some(assignee => assignee !== context.state().user.id) && context.state().workspaces.some(workspace => workspace.id === workspaceId && workspace.type === 'group')) {
        context.onCollaborationChange?.();
      }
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
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => saved?.[key] !== value));
  if ('workflow' in changes) changes.requiresTest = values.requiresTest;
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
    ${u.demo ? '' : '<div class="dialog-actions"><button type="button" class="secondary" data-panel="billing">แพ็กเกจและโควตาโปรเจกต์</button></div>'}`);
}
function countDescendants(rootId: string, tasks: Task[]): number {
  const byParent = new Map<string, string[]>();
  for (const item of tasks) {
    if (!item.parentId) continue;
    const children = byParent.get(item.parentId);
    if (children) children.push(item.id);
    else byParent.set(item.parentId, [item.id]);
  }
  let count = 0;
  const stack = [rootId];
  const seen = new Set([rootId]);
  while (stack.length) {
    for (const childId of byParent.get(stack.pop()!) ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      count++;
      stack.push(childId);
    }
  }
  return count;
}
function findWorkspaceProject(projectId?: string | null): Project | undefined {
  const ws: Workspace = context.workspace();
  if (!ws || !projectId) return;
  return context.state().projects.find((p: Project) => p.id === projectId && p.workspaceId === ws.id);
}
function findOwnedProject(projectId?: string | null): Project | undefined {
  return context.workspace()?.role === 'owner' ? findWorkspaceProject(projectId) : undefined;
}

function projectMembers(project: Project, workspace: Workspace) {
  const state = context.state(), userId = state.user.id;
  const people: Person[] = state.people.filter(person => workspace.memberIds.includes(person.id));
  const managers = new Set(project.managerIds);
  const members = people.filter(person => project.memberIds.includes(person.id));
  const available = people.filter(person => !project.memberIds.includes(person.id) &&
    (project.canManageManagers || (person.id !== project.creatorId && !managers.has(person.id))));
  const candidates = people.filter(person => person.id !== project.creatorId && person.id !== userId && !managers.has(person.id));

  const personOptions = (list: Person[]) => list.map(person => `<option value="${esc(person.id)}">${esc(person.name)}</option>`).join('');
  const memberAction = (action: 'remove' | 'remove-manager', person: Person, label: string, ariaLabel: string) =>
    `<form data-form="project-member" data-id="${esc(project.id)}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="userId" value="${esc(person.id)}">
      <button type="submit" class="text-btn${action === 'remove' ? ' danger' : ''}" aria-label="${esc(ariaLabel)}">${label}</button></form>`;

  return content('สมาชิกโปรเจกต์', `${project.canManageManagers && candidates.length ? `<form class="project-member-picker" data-form="project-member" data-id="${esc(project.id)}">
      <input type="hidden" name="action" value="appoint-manager">
      <p class="form-help">ผู้ช่วยปรับแผนงาน สี และจัดการสมาชิกทั่วไปในโปรเจกต์นี้ได้</p>
      <label class="field">เลือกสมาชิกทีม<select name="userId" required><option value="">เลือกสมาชิก</option>${personOptions(candidates)}</select></label>
      <button class="primary" type="submit">${workspace.type === 'group' ? 'เชิญเป็นผู้ช่วยจัดการ' : 'เพิ่มผู้ช่วยจัดการ'}</button></form>` : ''}
    <p class="form-help">เลือกผู้รับผิดชอบการ์ดได้จากสมาชิกโปรเจกต์ เมื่อนำสมาชิกออก ระบบจะนำชื่อออกจากงานที่มอบหมายในโปรเจกต์นี้ด้วย</p>
    <div class="picker-list">${members.map(person => {
      const creator = person.id === project.creatorId;
      const manager = managers.has(person.id);
      const role = creator ? 'ผู้สร้างโปรเจกต์' : manager ? 'ผู้ช่วยจัดการ' : '';
      const canRemove = project.canManageManagers ? !(creator && person.id === userId) : !creator && !manager;
      return `<div class="pick-row">${avatar(person)}<span class="row-text"><b>${esc(person.name)}</b>${role ? `<small>${role}</small>` : ''}</span>
        <div class="project-member-actions">
          ${manager && project.canManageManagers ? memberAction('remove-manager', person, 'ถอนสิทธิ์ผู้ช่วย', `ถอนสิทธิ์ผู้ช่วยจัดการของ ${person.name}`) : ''}
          ${canRemove ? memberAction('remove', person, 'นำออก', `นำ ${person.name} ออกจากโปรเจกต์`) : ''}
        </div></div>`;
    }).join('') || '<p class="form-help">ยังไม่มีสมาชิกโปรเจกต์</p>'}</div>
    ${available.length ? `<form class="project-member-picker" data-form="project-member" data-id="${esc(project.id)}"><input type="hidden" name="action" value="add">
      <label class="field">${workspace.type === 'group' ? 'เชิญสมาชิกทีมเข้าโปรเจกต์' : 'เพิ่มสมาชิกจากพื้นที่ทำงาน'}<select name="userId" required><option value="">เลือกสมาชิก</option>${personOptions(available)}</select></label>
      <button class="primary" type="submit">${workspace.type === 'group' ? 'ส่งคำเชิญ' : 'เพิ่มสมาชิก'}</button></form>` : ''}`);
}
function projectDelete(projectId?: string | null) {
  const project = findOwnedProject(projectId ?? context.ui.projectId);
  if (!project) return;
  const state = context.state();
  const activeCount = state.tasks.filter(t => t.workspaceId === project.workspaceId && t.projectId === project.id).length;
  const trashCount = state.trash.filter(t => t.workspaceId === project.workspaceId && t.projectId === project.id).length;
  const note = activeCount
    ? `งานทั้งหมด ${activeCount} รายการในโปรเจกต์นี้จะไม่ถูกลบ และจะย้ายกลับไปอยู่ในรายการงานรวมของพื้นที่ทำงาน`
    : 'โปรเจกต์นี้จะถูกลบออกจากพื้นที่ทำงานทันที และไม่สามารถกู้คืนได้';
  content('ลบโปรเจกต์', `<p>ยืนยันการลบโปรเจกต์ <strong>${esc(project.name)}</strong> หรือไม่?</p>
    <p class="form-help">${note}</p>
    ${trashCount ? '<p class="form-help">งานในถังขยะที่เคยอยู่ในโปรเจกต์นี้จะยังกู้คืนได้ตามปกติโดยไม่ผูกกับโปรเจกต์</p>' : ''}
    <form data-form="project-delete" data-id="${esc(project.id)}" data-task-count="${activeCount}">
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button><button class="danger-btn" type="submit">${icon('trash-2', 15)}ลบโปรเจกต์</button></div>
    </form>`);
}
function panel(type, returned?: BillingReturn, projectWorkspaceId?: string) {
  const ui = context.ui;
  const user = context.state().user;
  if (type === 'account') return account();
  if (type === 'settings') return settings();
  if (type === 'feedback') {
    if (user.demo) return account();
    return content('ส่งข้อเสนอแนะ', `<p class="form-help">เสนอฟีเจอร์ แจ้งปัญหา หรือบอกสิ่งที่อยากให้ทีมพัฒนาปรับปรุง</p>
    <form data-form="feedback">
      ${input('หัวข้อ', 'subject', 'required maxlength="120" autofocus')}
      <label class="field">รายละเอียด<textarea name="message" rows="5" maxlength="4000" required></textarea></label>
      ${footer('ส่งข้อเสนอแนะ')}
    </form>`);
  }
  if (type === 'billing') {
    if (user.demo) return account();
    content('แพ็กเกจและโควตาโปรเจกต์', billingMarkup);
    return bindBillingPanel(modal, context.state().workspaces, context.workspace()?.id, returned);
  }
  if (type === 'workspaces') return workspaces();
  if (type === 'members') return members();
  if (type === 'profile' && user.demo) return account();
  if (type === 'profile') return content('แก้ไขโปรไฟล์', `<form data-form="profile">
    <p class="form-help profile-email">อีเมล · ${esc(user.email)}</p>
    ${input('ชื่อที่แสดง', 'name', `required maxlength="100" autocomplete="name" autofocus value="${esc(user.name)}"`)}
    ${input('ชื่อผู้ใช้', 'username', `${user.username ? 'required' : ''} minlength="3" maxlength="30" autocomplete="username"
      autocapitalize="none" spellcheck="false" pattern="${usernamePattern}" aria-describedby="profile-username-hint" value="${esc(user.username ?? '')}"`)}
    <p class="form-help" id="profile-username-hint">ใช้เข้าสู่ระบบแทนอีเมลได้ ${usernameHint}</p>
    ${bioField('เกี่ยวกับฉัน', 'bio', user.bio)}${imageEditor('รูปโปรไฟล์', entityImageSrc('users', user.id, user.imageUrl))}${footer('บันทึกโปรไฟล์')}</form>`);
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
    const destination = chooseWorkspace ? projectDestinationField(context.state().workspaces) : '';
    const nameAttributes = `required maxlength="100" autocomplete="off"${chooseWorkspace ? '' : ' autofocus'}`;
    content('สร้างโปรเจกต์', `<form data-form="project" data-workspace-id="${chooseWorkspace ? '' : esc(ws.id)}">${destination}${input('ชื่อโปรเจกต์', 'name', nameAttributes)}
      ${projectAssigneeFields('ผู้ที่เลือกจะเป็นสมาชิกโปรเจกต์ด้วย')}${projectColorFields(defaultProjectColor)}${planFields()}${imageEditor('ภาพปกโปรเจกต์')}${footer('สร้างโปรเจกต์')}</form>
      ${user.demo ? '' : '<div class="dialog-actions"><button type="button" class="text-btn" data-panel="billing">ดูแพ็กเกจและโควตาโปรเจกต์</button></div>'}`);
    fillProjectAssignees(modal.querySelector('form[data-form="project"]'), chooseWorkspace ? undefined : ws);
    return;
  }
  if (type === 'project-plan') {
    const project = findWorkspaceProject(ui.projectId);
    if (!project?.canManage) return;
    const owner = context.workspace()?.role === 'owner';
    return content('ตั้งค่าโปรเจกต์', `<form data-form="project-plan" data-id="${esc(project.id)}">${projectColorFields(project.color)}<p class="form-help plan-note">งานใหม่ที่สร้างในโปรเจกต์ ${esc(project.name)} จะใช้ขั้นตอนนี้</p>${planFields(project.workflow, project.requiresTest)}${owner ? imageEditor('ภาพปกโปรเจกต์', entityImageSrc('projects', project.id, project.imageUrl)) : ''}${footer('บันทึกโปรเจกต์')}</form>
      <div class="dialog-actions"><button type="button" class="secondary" data-panel="project-members">${icon('users', 16)}สมาชิกโปรเจกต์</button>
      ${owner && !user.demo ? `<button type="button" class="secondary" data-panel="project-move">${icon('arrow-right', 16)}ย้ายโปรเจกต์</button>` : ''}
      ${owner ? `<button type="button" class="text-btn danger" data-panel="project-delete">${icon('trash-2', 16)}ลบโปรเจกต์</button>` : ''}</div>`);
  }
  if (type === 'project-members') {
    const project = findWorkspaceProject(ui.projectId);
    if (project?.canManage) return projectMembers(project, context.workspace());
    return;
  }
  if (type === 'project-assignees') {
    const project = findWorkspaceProject(ui.projectId);
    if (!project?.canManageManagers) return;
    content('ผู้รับผิดชอบโปรเจกต์', `<form data-form="project-assignees" data-id="${esc(project.id)}">
      ${projectAssigneeFields(context.workspace()?.type === 'group'
        ? 'คนที่เลือกเพิ่มต้องตอบรับคำเชิญ คนที่เอาเครื่องหมายออกจะยังเป็นสมาชิกโปรเจกต์'
        : 'คนที่เลือกเพิ่มจะเข้าร่วมโปรเจกต์ด้วย คนที่เอาเครื่องหมายออกจะยังเป็นสมาชิกโปรเจกต์')}${footer('บันทึกผู้รับผิดชอบ')}</form>`);
    fillProjectAssignees(modal.querySelector('form[data-form="project-assignees"]'), context.workspace(), project.assigneeIds);
    return;
  }
  if (type === 'project-move') {
    const project = findOwnedProject(ui.projectId);
    const source: Workspace = context.workspace();
    if (!project || source.role !== 'owner' || user.demo) return;
    const destinations = context.state().workspaces.filter((w: Workspace) => w.role === 'owner' && w.id !== source.id && (w.type === 'organization' || source.type === 'organization'));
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
export function showDialog(type, itemId?: string, returned?: BillingReturn) {
  const columnAction = ['task-board-column-rename', 'task-board-column-delete', 'task-board-column-move'].includes(type);
  if (!columnAction && !['account', 'settings', 'billing', 'feedback', 'workspaces', 'workspace', 'team', 'team-settings', 'profile', 'project', 'project-choose-workspace', 'project-plan', 'project-members', 'project-assignees', 'project-delete', 'join', 'filters', 'members', 'task-folder-create', 'task-folder-move', 'task-folder-manage', 'task-project-move', 'task-delete', 'task-board-card-move'].includes(type)) return;
  if (type === 'project-choose-workspace' && !context.state().workspaces.some(isProjectDestination)) return;
  if (type === 'project') {
    const ws: Workspace | undefined = context.workspace();
    if (!canCreateWorkspaceProject(ws?.role, ws?.type)) return;
  }
  const targetProject = type === 'project-delete' ? findOwnedProject(itemId ?? context.ui.projectId) : null;
  if (type === 'project-delete' && !targetProject) return;
  if ((type === 'project-plan' || type === 'project-members') && !findWorkspaceProject(context.ui.projectId)?.canManage) return;
  if (type === 'project-assignees' && !findWorkspaceProject(context.ui.projectId)?.canManageManagers) return;
  const task = ['task-folder-move', 'task-project-move', 'task-delete', 'task-board-card-move'].includes(type) ? context.state().tasks.find(item => item.id === itemId) : null;
  const folder = type === 'task-folder-manage' ? context.state().taskFolders?.find(item => item.id === itemId) : null;
  const boardParent = columnAction || type === 'task-board-card-move' ? context.boardTask() : null;
  const boardColumnName = (columnId?: string) => boardParent && columnId ? boardParent.board?.names?.[columnId] ?? boardParent.board?.columns?.find(column => column.id === columnId)?.title ?? statusLabel[columnId] : null;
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
  if (columnAction && (!columnName || !boardParent?.canEdit || boardParent.canManageStructure === false)) return;
  if (type === 'task-board-card-move' && (!boardParent || !(boardParent.canChangeStatus ?? boardParent.canEdit) || !task || task.parentId !== boardParent.id || !(task.canChangeStatus ?? task.canEdit))) return;
  closeDialog();
  const el = document.createElement('dialog');
  modal = el;
  el.className = 'app-dialog';
  document.body.append(el);
  if (type === 'task-board-column-rename' && boardParent && columnName) {
    content('เปลี่ยนชื่อคอลัมน์', `<form data-form="task-board-column-rename" data-id="${esc(boardParent.id)}" data-column-id="${esc(itemId)}">
      ${input('ชื่อคอลัมน์', 'title', `value="${esc(columnName)}" required maxlength="80" autofocus`)}${footer('บันทึก')}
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
        ${footer('ย้ายงาน')}</form>`);
  } else if (type === 'task-board-column-move' && boardParent && columnName) {
    const board = boardParent.board ?? {};
    const ids = taskBoardColumnIds(board);
    const cards = context.state().tasks
      .filter((item: Task) => item.parentId === boardParent.id && taskBoardColumn(item, ids) === itemId)
      .sort((a: Task, b: Task) => (a.boardPlacement?.rank ?? Infinity) - (b.boardPlacement?.rank ?? Infinity));
    const destinations = ids.filter(id => id !== itemId).map(id => `<option value="${esc(id)}">${esc(boardColumnName(id) ?? id)}</option>`).join('');
    content('ย้ายงานจากคอลัมน์', `<p class="form-help">เลือกเฉพาะงานที่ต้องการย้ายจาก <strong>${esc(columnName)}</strong> งานอื่นจะยังอยู่ในคอลัมน์เดิมและคอลัมน์นี้จะไม่ถูกลบ</p>
      <form data-form="task-board-column-move" data-id="${esc(boardParent.id)}" data-column-id="${esc(itemId)}">
        <fieldset class="board-move-fieldset"><legend>เลือกงานที่ต้องการย้าย (${cards.length} งาน)</legend>
          <div class="board-move-list">${cards.map((card: Task) => `<label class="board-move-item"><input type="checkbox" name="taskId" value="${esc(card.id)}"${cards.length === 1 ? ' checked' : ''}><span>${esc(card.title)}</span></label>`).join('')}</div>
        </fieldset>
        <label class="field">ย้ายไปคอลัมน์<select name="destinationId" required autofocus><option value="">เลือกคอลัมน์ปลายทาง</option>${destinations}</select></label>
        ${footer('ย้ายงานที่เลือก')}</form>`);
  } else if (columnName) {
    const board = boardParent.board ?? {};
    const ids = taskBoardColumnIds(board);
    const count = context.state().tasks.filter(task => task.parentId === boardParent.id && taskBoardColumn(task, ids) === itemId).length;
    const destinations = ids.filter(id => id !== itemId).map(id => {
      const name = board.names?.[id] ?? board.columns?.find(column => column.id === id)?.title ?? statusLabel[id];
      return `<option value="${esc(id)}">${esc(name)}</option>`;
    }).join('');
    content('ลบคอลัมน์', `<p>ลบคอลัมน์ <strong>${esc(columnName)}</strong> หรือไม่?</p>
      <form data-form="task-board-column-delete" data-id="${esc(boardParent.id)}" data-column-id="${esc(itemId)}">
        ${count ? `<p class="form-help">การ์ด ${count} ใบจะย้ายไปคอลัมน์ที่เลือกและคงสถานะเดิม</p>
          <label class="field">ย้ายการ์ดไปที่<select name="destinationId" required autofocus><option value="">เลือกคอลัมน์ปลายทาง</option>${destinations}</select></label>` : ''}
        ${footer(count ? 'ย้ายการ์ดและลบคอลัมน์' : 'ลบคอลัมน์')}</form>`);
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
    const descendants = countDescendants(task.id, context.state().tasks);
    const summary = descendants
      ? `งาน <strong>${esc(task.title)}</strong> และงานย่อย ${descendants} งาน รวมถึงความคิดเห็นและประวัติของงานเหล่านี้ จะถูกย้ายเข้าถังขยะพร้อมกัน`
      : `ยืนยันการย้ายงาน <strong>${esc(task.title)}</strong> เข้าถังขยะหรือไม่?`;
    content('ย้ายงานเข้าถังขยะ', `<p>${summary}</p><p class="form-help">คุณสามารถกู้คืนงานได้จากหน้าถังขยะภายใน 30 วัน</p>
      <form data-form="task-delete" data-id="${esc(task.id)}">
        <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button><button class="danger-btn" type="submit">${icon('trash-2', 15)}ย้ายเข้าถังขยะ</button></div>
      </form>`);
  } else if (task) {
    const state = context.state();
    const selected = state.taskFolderIds?.[task.id] ?? '';
    const destinations = Object.fromEntries([['', 'ไม่มีโฟลเดอร์'], ...(state.taskFolders ?? []).map(folder => [folder.id, folder.name])]);
    content('ย้ายงานเข้าโฟลเดอร์', `<p class="form-help">${esc(task.title)}</p><form data-form="task-folder-move" data-id="${esc(task.id)}">
      <label class="field">โฟลเดอร์<select name="folderId" autofocus>${options(destinations, selected)}</select></label>${footer('บันทึก')}
    </form>`);
  } else if (type === 'project-delete' && targetProject) {
    projectDelete(targetProject.id);
  } else panel(type, returned);
  el.setAttribute('aria-label', el.querySelector('h2').textContent);
  bindImagePreviews(el);
  el.showModal();
  if (type === 'project-delete' || type === 'task-delete') el.querySelector<HTMLElement>('[data-close]')?.focus();
  el.addEventListener('change', handlePlanFieldChange);
  el.addEventListener('change', event => {
    const field = event.target;
    if (field instanceof HTMLInputElement && field.name === 'assigneeId' && field.form) updateAssigneeCount(field.form);
    if (field instanceof HTMLSelectElement && field.name === 'workspaceId' && field.form?.dataset.form === 'project') {
      const workspace = context.state().workspaces.find((item: Workspace) => item.id === field.value);
      fillProjectAssignees(field.form, workspace);
    }
  });
  el.addEventListener('input', event => {
    const picker = event.target;
    if (picker instanceof HTMLInputElement && picker.name === 'color') syncProjectSwatches(picker);
  });
  el.addEventListener('cancel', e => { if (el.dataset.saving) e.preventDefault(); });
  el.addEventListener('close', () => {
    el.remove();
    returned?.clear();
    if (modal !== el) return;
    modal = null;
    if (columnAction && document.activeElement === document.body) focusColumn();
    if (type === 'feedback' && document.activeElement === document.body) {
      document.querySelector<HTMLElement>('[data-action="feedback"]')?.focus({ preventScroll: true });
    }
  });
  el.addEventListener('click', async e => {
    if (el.dataset.saving) return;
    if (e.target === el) { const r = el.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) el.close(); return; }
    const b = (e.target as Element).closest('button');
    if (!b) return;
    const d = b.dataset;
    if (b.form && b.type === 'submit') return;
    try {
      if (d.projectColor) {
        const picker = b.closest('.project-color-picker').querySelector<HTMLInputElement>('input[name="color"]');
        picker.value = d.projectColor;
        syncProjectSwatches(picker);
        return;
      }
      if ('close' in d) { el.close(); return; }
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
      if (d.person) {
        const person = context.state().people.find(p => p.id === d.person);
        if (!person || !context.workspace().memberIds.includes(person.id)) return;
        content('โปรไฟล์สมาชิก', `<div class="account-summary member-profile">${avatar(person)}<div><b>${esc(person.name)}</b></div></div>
          <p class="team-description">${esc(person.bio || 'ยังไม่ได้เขียนแนะนำตัว')}</p><div class="dialog-actions"><button class="secondary" data-panel="members">กลับไปที่สมาชิก</button>${person.id === context.state().user.id && !context.state().user.demo ? '<button class="primary" data-panel="profile">แก้ไขโปรไฟล์</button>' : ''}</div>`);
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
          await api('/api/notifications', 'PATCH', { preference, enabled: b.getAttribute('aria-checked') !== 'true' });
          await context.refresh();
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
        const closeInvite = openCollaborationInvite({ scopeType: 'team', scopeId: team.id, title: team.name, roles: ['member'], onChange: context.onCollaborationChange });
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
    const waitingForConfirmation = (f.dataset.form === 'project-member' && data.action === 'remove')
      || ['task-board-card-move', 'task-board-column-move'].includes(f.dataset.form);
    el.dataset.saving = '1'; f.inert = true; f.setAttribute('aria-busy', 'true');
    const button = f.querySelector<HTMLButtonElement>('[type="submit"]'); button.disabled = true;
    const closeButton = el.querySelector<HTMLButtonElement>('.dialog-head [data-close]'); closeButton.disabled = true;
    if (!waitingForConfirmation) setLoadingNotice(el, f.dataset.deleted || f.dataset.imageSaved || f.dataset.columnSaved ? 'กำลังโหลดข้อมูลล่าสุด…' : f.dataset.createdId ? 'กำลังบันทึกรูป…' : formLoadingLabels[f.dataset.form] ?? 'กำลังบันทึกข้อมูล…');
    try {
      await validateImageSelection(f);
      switch (f.dataset.form) {
        case 'feedback':
          await api('/api/feedback', 'POST', { subject: data.subject, message: data.message });
          el.close(); context.notify('ส่งข้อเสนอแนะถึงทีมพัฒนาแล้ว'); break;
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
        case 'project-member': {
          if (data.action === 'remove') {
            const confirmed = await confirmAction('สมาชิกจะถูกนำออกจากโปรเจกต์และจากงานที่มอบหมายให้คนนี้', {
              title: 'นำสมาชิกออกจากโปรเจกต์?', confirmLabel: 'นำสมาชิกออก', destructive: true,
            });
            if (!confirmed || !el.open || !f.isConnected) break;
            setLoadingNotice(el, 'กำลังนำสมาชิกออก…');
          }
          await api('/api/projects/' + encodeURIComponent(f.dataset.id) + '/members', 'PATCH', data);
          const invited = context.workspace()?.type === 'group' && ['add', 'appoint-manager'].includes(String(data.action));
          if (invited) context.onCollaborationChange?.();
          await context.refresh();
          if (el.open) {
            const project = findWorkspaceProject(context.ui.projectId);
            if (project?.canManage) {
              projectMembers(project, context.workspace());
              el.querySelector<HTMLElement>('.dialog-head [data-close]')?.focus({ preventScroll: true });
            } else el.close();
          }
          context.notify(invited ? 'ส่งคำเชิญแล้ว · รอผู้รับตอบ' : { add: 'เพิ่มสมาชิกโปรเจกต์แล้ว', remove: 'นำสมาชิกออกจากโปรเจกต์แล้ว',
            'appoint-manager': 'เพิ่มผู้ช่วยจัดการแล้ว', 'remove-manager': 'ถอนสิทธิ์ผู้ช่วยจัดการแล้ว' }[String(data.action)]);
          break;
        }
        case 'project-assignees': {
          if (!f.dataset.metadataSaved) {
            const assigneeIds = formData.getAll('assigneeId').map(String);
            const previous = findWorkspaceProject(f.dataset.id)?.assigneeIds ?? [];
            await api('/api/projects/' + encodeURIComponent(f.dataset.id) + '/assignees', 'PATCH', { assigneeIds });
            if (context.workspace()?.type === 'group' && assigneeIds.some(id => id !== context.state().user.id && !previous.includes(id))) {
              f.dataset.invited = '1';
              context.onCollaborationChange?.();
            }
            f.dataset.metadataSaved = '1';
            f.querySelector<HTMLFieldSetElement>('.project-assignee-picker').disabled = true;
          }
          setLoadingNotice(el, 'กำลังโหลดข้อมูลล่าสุด…');
          try { await context.refresh(); }
          catch {
            button.textContent = 'โหลดรายชื่ออีกครั้ง';
            throw new Error('บันทึกผู้รับผิดชอบแล้ว แต่ยังโหลดรายชื่อล่าสุดไม่ได้ กรุณาลองโหลดอีกครั้ง');
          }
          if (el.open) {
            el.close();
            if (context.ui.projectId === f.dataset.id) {
              document.querySelector<HTMLElement>('.project-heading [data-action="project-assignees"]')?.focus({ preventScroll: true });
            }
          }
          context.notify(f.dataset.invited ? 'บันทึกแล้ว ผู้ร่วมรับผิดชอบที่เพิ่มใหม่รอตอบรับ' : 'บันทึกผู้รับผิดชอบโปรเจกต์แล้ว');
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
            await api('/api/projects/' + encodeURIComponent(projectId), 'DELETE');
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
            const current = context.state().tasks.find((item: Task) => item.id === f.dataset.id);
            if (!current) throw new Error('ไม่พบงานนี้แล้ว กรุณาลองอีกครั้ง');
            await api('/api/tasks/' + encodeURIComponent(current.id), 'DELETE', { version: current.version });
            f.dataset.deleted = '1';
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
        case 'task-board-card-move': {
          const card = context.state().tasks.find((item: Task) => item.id === f.dataset.taskId);
          if (!card) throw new Error('ไม่พบงานนี้แล้ว กรุณาลองอีกครั้ง');
          const confirmed = await context.confirmBoardMove([card]);
          if (confirmed === null || !el.open || !f.isConnected) break;
          setLoadingNotice(el, formLoadingLabels[f.dataset.form]);
          await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
            action: 'place', taskId: f.dataset.taskId, sourceColumnId: f.dataset.sourceColumnId,
            columnId: data.destinationId, confirmResponsibility: confirmed,
          });
          await context.refresh();
          if (el.open) el.close();
          context.notify('ย้ายงานแล้ว');
          break;
        }
        case 'task-board-column-rename': {
          if (!f.dataset.columnSaved) {
            const title = String(data.title ?? '').trim();
            if (!title) throw new Error('กรุณากรอกชื่อคอลัมน์');
            await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', { action: 'rename', columnId: f.dataset.columnId, title });
            f.dataset.columnSaved = '1';
            f.querySelector<HTMLInputElement>('[name="title"]').readOnly = true;
            button.textContent = 'โหลดข้อมูลล่าสุด';
          }
          await context.refresh();
          el.close(); focusColumn(); context.notify('เปลี่ยนชื่อคอลัมน์แล้ว'); break;
        }
        case 'task-board-column-move': {
          const taskIds = new FormData(f).getAll('taskId').map(String).filter(Boolean);
          if (!taskIds.length) throw new Error('กรุณาเลือกงานที่ต้องการย้ายอย่างน้อย 1 งาน');
          const selectedCards = taskIds.map(id => context.state().tasks.find((item: Task) => item.id === id)).filter(Boolean);
          if (selectedCards.length !== taskIds.length) throw new Error('ไม่พบงานบางรายการแล้ว กรุณาลองอีกครั้ง');
          const confirmed = await context.confirmBoardMove(selectedCards);
          if (confirmed === null || !el.open || !f.isConnected) break;
          setLoadingNotice(el, formLoadingLabels[f.dataset.form]);
          await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', {
            action: 'move', taskIds, sourceColumnId: f.dataset.columnId,
            columnId: data.destinationId, confirmResponsibility: confirmed,
          });
          await context.refresh();
          if (el.open) el.close();
          focusColumn();
          context.notify(taskIds.length === 1 ? 'ย้ายงานแล้ว' : `ย้ายงานแล้ว ${taskIds.length} งาน`);
          break;
        }
        case 'task-board-column-delete':
          if (!f.dataset.deleted) {
            await api('/api/tasks/' + encodeURIComponent(f.dataset.id) + '/board', 'PATCH', { action: 'delete', columnId: f.dataset.columnId, destinationId: data.destinationId });
            f.dataset.deleted = '1';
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
        case 'project': await createWithImage(f, data, formData.getAll('assigneeId').map(String)); break;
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
        case 'profile': {
          if (!f.dataset.profileSaved) {
            await updateWithImage(f, 'users', context.state().user.id, '/api/profile', 'ข้อมูลโปรไฟล์');
            f.dataset.profileSaved = '1';
          }
          setLoadingNotice(el, 'กำลังโหลดโปรไฟล์ล่าสุด…');
          try { await context.refreshProfile(); }
          catch {
            for (const field of f.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[name], textarea')) field.readOnly = true;
            const imageField = f.querySelector<HTMLFieldSetElement>('.entity-image-editor');
            if (imageField) imageField.disabled = true;
            button.textContent = 'โหลดโปรไฟล์อีกครั้ง';
            throw new Error('บันทึกโปรไฟล์แล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ กรุณากดโหลดโปรไฟล์อีกครั้ง');
          }
          if (el.open) {
            account();
            el.querySelector<HTMLElement>('[data-panel="profile"]')?.focus({ preventScroll: true });
          }
          context.notify('บันทึกโปรไฟล์แล้ว');
          break;
        }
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
    } catch (error) { if (el.open) context.notify(error.message); }
    finally {
      setLoadingNotice(el);
      delete el.dataset.saving;
      f.inert = false;
      f.removeAttribute('aria-busy');
      button.disabled = false;
      closeButton.disabled = false;
      if (el.open && f.isConnected && !el.contains(document.activeElement)) button.focus({ preventScroll: true });
    }
  });
}
