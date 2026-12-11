import type { CollaborationRole } from '../shared/collaboration';
import { collaborationEndpoint, mountCollaborationForm, type CollaborationQueue } from './collaboration';
import { confirmAction } from './notice';
import { bindPersonPicker, personPicker } from './person-picker';
import type { AppState, Person, Project, Workspace } from './types';
import { api, assigneeChoices, avatar, esc, icon, setButtonLoading, updateAssigneeCount } from './ui';

export function projectPeopleTabs(project: Project, workspace: Workspace | undefined, user: AppState['user']) {
  if (!workspace) return [];
  const leadership = workspace.role !== 'member';
  return [
    project.canManage && {id: 'members', label: 'สมาชิกโปรเจกต์'},
    project.canManageManagers && {id: 'responsible', label: 'ผู้รับผิดชอบ'},
    (project.canInvite || project.canShare) && {id: 'project-invite', label: project.canInvite ? 'เชิญร่วมงาน' : 'แชร์ให้อ่าน'},
    workspace.type === 'group' && !user.demo && (leadership || project.creatorId === user.id && project.canManageManagers)
      && {id: 'team-invite', label: leadership ? 'เชิญเข้าทีม' : 'ขอเชิญเข้าทีม'},
  ].filter(Boolean) as {id: string; label: string}[];
}

function memberPanel(panel: HTMLElement, project: Project, people: Person[], team: boolean, userId: string) {
  const managers = new Set(project.managerIds);
  const members = new Set(project.memberIds);
  const available = people.filter(person => !members.has(person.id) &&
    (project.canManageManagers || (person.id !== project.creatorId && !managers.has(person.id))));
  const canAppoint = project.canManageManagers
    ? people.filter(person => person.id !== project.creatorId && person.id !== userId && !managers.has(person.id)) : [];
  const candidates = available.length ? available : canAppoint;
  const memberAction = (action: 'remove' | 'remove-manager', person: Person, label: string, ariaLabel: string) =>
    `<form data-project-member-form><input type="hidden" name="action" value="${action}"><input type="hidden" name="userId" value="${esc(person.id)}">
      <button type="submit" class="text-btn${action === 'remove' ? ' danger' : ''}" aria-label="${esc(ariaLabel)}">${label}</button></form>`;
  panel.innerHTML = `${candidates.length ? `<form class="project-member-picker" data-project-member-form>
    <label class="field">บทบาท<select name="action">
      ${available.length ? '<option value="add">สมาชิกโปรเจกต์</option>' : ''}
      ${canAppoint.length ? '<option value="appoint-manager">ผู้ช่วยจัดการโปรเจกต์</option>' : ''}
    </select></label>
    ${personPicker(team ? 'ค้นหาและเลือกสมาชิกทีม' : 'ค้นหาและเลือกสมาชิกพื้นที่ทำงาน')}
    <p class="form-help">ผู้ช่วยจัดการปรับแผนงาน สี และจัดการสมาชิกทั่วไปในโปรเจกต์ได้</p>
    <button class="primary" type="submit">${team ? 'ส่งคำเชิญ' : 'เพิ่มสมาชิก'}</button></form>` : ''}
    <p class="form-help">เมื่อนำสมาชิกออก ระบบจะนำชื่อออกจากงานที่มอบหมายในโปรเจกต์นี้ด้วย</p>
    <div class="picker-list">${people.filter(person => members.has(person.id)).map(person => {
      const creator = person.id === project.creatorId;
      const manager = managers.has(person.id);
      const role = creator ? 'ผู้สร้างโปรเจกต์' : manager ? 'ผู้ช่วยจัดการ' : 'สมาชิกโปรเจกต์';
      const removable = project.canManageManagers ? !(creator && person.id === userId) : !creator && !manager;
      return `<div class="pick-row">${avatar(person)}<span class="row-text"><b>${esc(person.name)}</b><small>${role}</small></span>
        <div class="project-member-actions">
          ${manager && project.canManageManagers ? memberAction('remove-manager', person, 'ถอนสิทธิ์ผู้ช่วย', `ถอนสิทธิ์ผู้ช่วยจัดการของ ${person.name}`) : ''}
          ${removable ? memberAction('remove', person, 'นำออก', `นำ ${person.name} ออกจากโปรเจกต์`) : ''}
        </div></div>`;
    }).join('') || '<p class="form-help">ยังไม่มีสมาชิกโปรเจกต์</p>'}</div>`;
  if (!candidates.length) return;
  const picker = bindPersonPicker(panel.querySelector('[data-person-picker]'), candidates);
  const role = panel.querySelector<HTMLSelectElement>('select[name="action"]');
  role.addEventListener('change', () => picker.setPeople(role.value === 'add' ? available : canAppoint));
}

function responsiblePanel(panel: HTMLElement, project: Project, people: Person[], team: boolean) {
  panel.innerHTML = `<form data-project-responsible-form>
    <label class="field">ค้นหาสมาชิก<input type="search" data-responsible-search autocomplete="off"></label>
    <fieldset class="td-people project-assignee-picker"><legend>ผู้รับผิดชอบโปรเจกต์</legend>
      <small class="td-assignee-count" data-assignee-count role="status"></small>
      <div class="td-people-options" data-responsible-options>${assigneeChoices(people, project.assigneeIds)}</div>
      <p class="form-help" data-responsible-empty hidden>ไม่พบสมาชิก</p>
      <p class="form-help">${team ? 'ผู้รับผิดชอบที่เพิ่มต้องตอบรับคำเชิญ ส่วนคนที่ยกเลิกการเลือกจะยังเป็นสมาชิกโปรเจกต์' :
        'ผู้ที่เลือกจะเป็นสมาชิกโปรเจกต์ด้วย คนที่ยกเลิกการเลือกจะยังเป็นสมาชิกโปรเจกต์'}</p>
    </fieldset>
    <button class="primary" type="submit">บันทึกผู้รับผิดชอบ</button>
  </form>`;
  const search = panel.querySelector<HTMLInputElement>('[data-responsible-search]');
  const options = Array.from(panel.querySelectorAll<HTMLElement>('[data-responsible-options] label'));
  panel.querySelector('form').addEventListener('change', () => updateAssigneeCount(panel));
  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase('th');
    options.forEach((choice, index) => { choice.hidden = !people[index].name.toLocaleLowerCase('th').includes(query); });
    panel.querySelector<HTMLElement>('[data-responsible-empty]').hidden = options.some(choice => !choice.hidden);
  });
  panel.querySelector<HTMLElement>('[data-responsible-empty]').hidden = Boolean(options.length);
  updateAssigneeCount(panel);
}

type Context = {
  state: () => AppState; refresh: () => Promise<void>; onInvitation: () => void; openRead: () => void;
  restoreFocus: () => void;
};

export function openProjectPeople(project: Project, workspace: Workspace, context: Context) {
  const user = context.state().user;
  const tabs = projectPeopleTabs(project, workspace, user);
  if (!tabs.length) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog project-people-dialog';
  dialog.setAttribute('aria-labelledby', 'project-people-title');
  dialog.innerHTML = `<header class="dialog-head"><h2 id="project-people-title">จัดการคน · ${esc(project.name)}</h2>
    <button type="button" class="icon-btn" aria-label="ปิด" data-people-close>${icon('x', 18)}</button></header>
    <div class="dialog-body"><div class="project-people-tabs" role="tablist" aria-label="จัดการคน">
    ${tabs.map(({id,label},index) => `<button type="button" role="tab" id="people-tab-${id}" aria-controls="people-panel-${id}"
      aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${label}</button>`).join('')}</div>
    ${tabs.map(({id},index) => `<section role="tabpanel" id="people-panel-${id}" aria-labelledby="people-tab-${id}" tabindex="0"${index ? ' hidden' : ''}></section>`).join('')}
    <p class="form-help collaboration-feedback" role="status" data-people-status></p>
    <p class="collaboration-error" role="alert" data-people-error></p></div>`;
  const close = () => { if (dialog.open) dialog.close(); };
  const tabList = dialog.querySelector<HTMLElement>('[role="tablist"]');
  const buttons = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const getPanel = (id: string) => dialog.querySelector<HTMLElement>(`#people-panel-${id}`);
  const status = dialog.querySelector('[data-people-status]');
  const error = dialog.querySelector('[data-people-error]');
  const team = workspace.type === 'group';
  const memberIds = new Set(workspace.memberIds);
  const people = context.state().people.filter(person => memberIds.has(person.id));
  let mail: Promise<boolean> | undefined;
  const emailAvailable = () => mail ??= api<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable);
  const openRead = () => { close(); context.openRead(); };
  function renderTab(id: string, panel: HTMLElement) {
    if (id === 'members') memberPanel(panel, project, people, team, user.id);
    if (id === 'responsible') responsiblePanel(panel, project, people, team);
    if (id === 'project-invite') {
      if (!project.canInvite) {
        panel.innerHTML = '<button type="button" class="secondary">เปิดการแชร์ให้อ่าน</button>';
        panel.querySelector('button').onclick = openRead;
        return;
      }
      const leadership = workspace.role !== 'member';
      const roles: CollaborationRole[] = ['responsible'];
      if (leadership || project.canManage || project.assigneeIds.includes(user.id)) roles.push('helper');
      // Team leaders may invite these roles even when project membership is managed by its creator.
      if (leadership && !project.canManage) roles.push('member');
      if (leadership && !project.canManageManagers) roles.push('manager');
      mountCollaborationForm(panel, {scopeType: 'project', scopeId: project.id, title: `${workspace.name} › ${project.name}`,
        roles, teamCandidates: people.filter(person => person.id !== user.id),
        canShareRead: project.canShare, openRead, onChange: context.onInvitation, emailAvailable});
    }
    if (id === 'team-invite') {
      mountCollaborationForm(panel, {scopeType: 'team', scopeId: workspace.id, title: workspace.name, roles: ['member'],
        sourceProjectId: workspace.role === 'member' ? project.id : undefined, onChange: context.onInvitation, emailAvailable});
    }
  }
  function activate(index: number, focus = true) {
    tabs.forEach(({id}, position) => {
      const active = index === position;
      const button = buttons[position];
      const panel = getPanel(id);
      button.tabIndex = active ? 0 : -1;
      button.setAttribute('aria-selected', String(active));
      panel.hidden = !active;
      if (active && !panel.hasChildNodes()) renderTab(id, panel);
    });
    status.textContent = '';
    error.textContent = '';
    if (focus) buttons[index].focus();
  }
  tabList.addEventListener('click', event => {
    const index = buttons.indexOf((event.target as Element).closest<HTMLButtonElement>('[role="tab"]'));
    if (index !== -1) activate(index);
  });
  tabList.addEventListener('keydown', event => {
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && index !== -1) {
      event.preventDefault();
      activate(event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + delta + buttons.length) % buttons.length);
    }
  });
  dialog.querySelector('[data-people-close]').addEventListener('click', close);
  dialog.addEventListener('close', () => { dialog.remove(); context.restoreFocus(); }, {once: true});
  dialog.addEventListener('submit', async event => {
    const form = event.target as HTMLFormElement;
    const member = form.hasAttribute('data-project-member-form');
    if (!member && !form.hasAttribute('data-project-responsible-form')) return;
    event.preventDefault();
    if (dialog.dataset.saving) return;
    dialog.dataset.saving = 'true';
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    const data = new FormData(form);
    const action = String(data.get('action'));
    const ids = data.getAll('assigneeId').map(String);
    const invited = team && (member ? ['add', 'appoint-manager'].includes(action) : ids.some(id => id !== user.id && !project.assigneeIds.includes(id)));
    const panel = form.closest<HTMLElement>('[role="tabpanel"]');
    const path = `/api/projects/${encodeURIComponent(project.id)}`;
    const success = invited ? 'ส่งคำเชิญแล้ว · รอผู้รับตอบ' : member ? {
      add: 'เพิ่มสมาชิกแล้ว', remove: 'นำสมาชิกออกแล้ว', 'appoint-manager': 'เพิ่มผู้ช่วยจัดการแล้ว', 'remove-manager': 'ถอนสิทธิ์ผู้ช่วยแล้ว',
    }[action] : 'บันทึกผู้รับผิดชอบแล้ว';
    error.textContent = '';
    status.textContent = '';
    setButtonLoading(submit, true);
    form.inert = true;
    try {
      if (!form.dataset.saved) {
        if (member && action === 'remove' && !await confirmAction('สมาชิกจะถูกนำออกจากโปรเจกต์และจากงานที่มอบหมายให้คนนี้', {
          title: 'นำสมาชิกออกจากโปรเจกต์?', confirmLabel: 'นำสมาชิกออก', destructive: true,
        })) return;
        if (!dialog.open) return;
        await api(path + (member ? '/members' : '/assignees'), 'PATCH', member ? Object.fromEntries(data) : {assigneeIds: ids});
        if (invited || member && action !== 'add' || !member) context.onInvitation();
        form.dataset.saved = 'true';
      }
      status.textContent = 'กำลังโหลดรายชื่อล่าสุด…';
      try { await context.refresh(); }
      catch { throw new Error('บันทึกแล้ว แต่โหลดรายชื่อล่าสุดไม่ได้ กรุณากดโหลดรายชื่ออีกครั้ง'); }
      if (!dialog.open) return;
      const latest = context.state().projects.find(item => item.id === project.id);
      if (!latest || (member ? !latest.canManage : !latest.canManageManagers)) { close(); return; }
      project = latest;
      const other = getPanel(member ? 'responsible' : 'members');
      if (other?.hidden) other.replaceChildren();
      if (panel.hidden) panel.replaceChildren();
      else {
        renderTab(member ? 'members' : 'responsible', panel);
        buttons.find(button => button.id === panel.getAttribute('aria-labelledby'))?.focus();
      }
      status.textContent = success;
    } catch (failure) {
      status.textContent = '';
      error.textContent = failure.message;
      if (form.dataset.saved) {
        submit.textContent = 'โหลดรายชื่ออีกครั้ง';
        form.querySelectorAll<HTMLElement>('fieldset, label, [data-person-picker]').forEach(field => { field.inert = true; });
      }
    } finally {
      delete dialog.dataset.saving;
      form.inert = false;
      setButtonLoading(submit, false);
    }
  });
  activate(0, false);
  document.body.append(dialog);
  dialog.showModal();
  buttons[0].focus();
  return close;
}
