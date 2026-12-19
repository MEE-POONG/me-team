import { collaborationStatusChangedCode, participationTagLabels, projectAssistRoleConflictCode, projectAssistRoles, projectGuestRoles, projectRoleChangedCode, type CollaborationRole, type PendingProjectInvitation, type ProjectGuest, type ProjectInvitationCandidates, type ProjectPeopleRoster, type ProjectWithdrawalReview } from '../shared/collaboration';
import { expectedAccountConflictCode } from '../shared/request-account';
import { collaborationEndpoint, invitationStatus, mountCollaborationForm, roleLabel, type CollaborationQueue } from './collaboration';
import { confirmAction } from './notice';
import { fieldViewportBounds } from './dropdown';
import { bindPersonPicker, personPicker } from './person-picker';
import type { AppState, Person, Project, Workspace } from './types';
import { api, apiForAccount, ApiError, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';
import { mountProjectSettingsNavigation, type ProjectSettingsNavigation } from './project-settings';

export function projectPeopleTabs(project: Project, workspace: Workspace | undefined, user: AppState['user']) {
  if (!workspace) return [];
  const leadership = workspace.role !== 'member';
  return [
    (project.canManage || leadership && project.canInvite || project.memberIds.includes(user.id)) && { id: 'members', label: 'สมาชิกโปรเจกต์' },
    (project.canManageManagers || project.canWithdrawResponsibility || project.canInvite) && {
      id: 'responsible', label: project.canInvite ? 'กำหนดบทบาท' : 'ผู้รับผิดชอบ',
    },
    workspace.type === 'group' && !user.demo && (leadership || project.canManage || project.assigneeIds.includes(user.id))
    && { id: 'helper-invite', label: 'เชิญผู้มีส่วนร่วม' },
    project.canInvite && { id: 'pending', label: 'กำลังรอ' },
  ].filter(Boolean) as { id: string; label: string }[];
}

const memberRoles = ['member', 'responsible', 'manager'] as const;

export function confirmProjectWithdrawal(review: ProjectWithdrawalReview) {
  return confirmAction(review.keepsMembership
    ? 'ชื่อของคุณจะถูกนำออกจากผู้รับผิดชอบ คุณยังเป็นสมาชิกโปรเจกต์'
    : 'ชื่อของคุณจะถูกนำออกจากผู้รับผิดชอบ และสิทธิ์ที่ได้รับจากบทบาทนี้จะสิ้นสุด', {
    title: 'ยกเลิกการรับผิดชอบโปรเจกต์?', confirmLabel: 'ยกเลิกการรับผิดชอบ', destructive: true,
  });
}

export async function saveProjectWithdrawal(path: string, review: string, request: typeof api = api) {
  const write = () => request<{ status?: string; replayed?: boolean }>(path, 'PATCH', { action: 'withdraw', review });
  try { return await write(); }
  catch (error) {
    if (error instanceof ApiError && error.status !== 408 && error.status < 500) throw error;
    // A replay of the reviewed scope returns the recorded result, even after access is withdrawn.
    return write();
  }
}

export const projectWithdrawalMessage = (replayed?: boolean) =>
  replayed ? 'ระบบบันทึกการเปลี่ยนผู้รับผิดชอบไว้แล้ว' : 'ยกเลิกการรับผิดชอบแล้ว';

function ownerIds(workspace: Workspace, userId: string) {
  return new Set(workspace.ownerIds ?? (workspace.role === 'owner' ? [userId] : []));
}

function peopleAccessKey(project: Project, workspace: Workspace, user: AppState['user']) {
  return JSON.stringify([
    workspace.id, workspace.type, workspace.role, [...ownerIds(workspace, user.id)].sort(), project.creatorId,
    Boolean(project.canManage), Boolean(project.canManageManagers), Boolean(project.canInvite), Boolean(project.canShare),
    projectPeopleTabs(project, workspace, user).map(tab => tab.id),
  ]);
}

function personRow(person: Person, label: string, control = '', photo?: string) {
  return `<div class="pick-row">${photo ? `<span class="avatar" data-invitation-photo="${esc(person.name)}"><img alt="" src="${esc(photo)}"></span>` : avatar(person)}<span class="row-text"><b>${esc(person.name)}</b><small>${esc(label)}</small></span>${control}</div>`;
}

function roleControl(
  kind: 'members' | 'guests', id: string, name: string,
  current: CollaborationRole, choices: readonly CollaborationRole[], removable: boolean, assistRevision?: string, rolePrefix = 'บทบาทของ ',
) {
  if (!choices.length && !removable) return '';
  const options = assistRevision ? choices : [current, ...choices.filter(role => role !== current)];
  return `<form class="project-person-role" data-people-mutation="${kind}">
    <input type="hidden" name="${kind === 'members' ? 'userId' : 'id'}" value="${esc(id)}">
    <input type="hidden" name="expectedRole" value="${current}">
    ${assistRevision ? `<input type="hidden" name="expectedAssistRevision" value="${esc(assistRevision)}">` : ''}
    <select name="role" data-person-role data-current-role="${assistRevision ? '' : current}" aria-label="${esc(rolePrefix + name)}">
      ${assistRevision ? '<option value="" selected disabled>เลือกบทบาทที่จะใช้</option>' : ''}
      ${options.map(role => `<option value="${role}">${roleLabel(role, 'project')}</option>`).join('')}
      ${removable ? '<option value="remove">นำออกจากโปรเจกต์</option>' : ''}
    </select>
    <button type="submit" hidden>บันทึกบทบาท</button></form>`;
}

function memberPanel(panel: HTMLElement, project: Project, workspace: Workspace, people: Person[], user: AppState['user'], roster?: ProjectPeopleRoster) {
  const team = workspace.type === 'group';
  const owners = ownerIds(workspace, user.id);
  const managers = new Set(project.managerIds);
  const members = new Set(project.memberIds);
  const available = people.filter(person => !members.has(person.id) && person.id !== user.id && !owners.has(person.id) &&
    (project.canManageManagers || (person.id !== project.creatorId && !managers.has(person.id))));
  const accepted = new Set(roster?.acceptedMemberIds);
  const guests = new Map<string, ProjectGuest[]>();
  for (const guest of roster?.guests ?? []) {
    const id = guest.recipientId ?? guest.id;
    const entries = guests.get(id) ?? [];
    entries.push(guest);
    guests.set(id, entries);
  }
  const guestLabel = (entries: ProjectGuest[]) => {
    const responsible = entries.some(entry=>entry.role === 'responsible');
    if (responsible) return participationTagLabels.responsible;
    if (entries.some(entry=>entry.teamMember)) return participationTagLabels.member;
    const canEdit = entries.some(entry=>(entry.assistRoles ?? [entry.role]).includes('helper'));
    return `${participationTagLabels.contributor} · ${canEdit ? 'แก้ไขงาน' : 'ที่ปรึกษา'}`;
  };
  const guestControls = (entries: ProjectGuest[], rolePrefix?: string) => entries.map(guest => {
    const roles = guest.requiresMembership || guest.assistRevision ? projectAssistRoles : projectGuestRoles;
    return roleControl('guests', guest.id, guest.name, guest.role, guest.canManage ? roles : [], guest.canRemove && !guest.assistRevision, guest.assistRevision, rolePrefix);
  }).join('');
  const rows = people.filter(person => members.has(person.id)).map(person => {
    const owner = owners.has(person.id);
    const creator = person.id === project.creatorId;
    const role = managers.has(person.id) ? 'manager' : project.assigneeIds.includes(person.id) ? 'responsible' : 'member';
    const entries = guests.get(person.id) ?? [];
    guests.delete(person.id);
    const responsible = project.assigneeIds.includes(person.id) || entries.some(entry=>entry.role === 'responsible');
    const label = responsible ? participationTagLabels.responsible : owner ? 'เจ้าของทีม' : creator ? 'ผู้สร้างโปรเจกต์' : roleLabel(role, 'project');
    const labels = [label];
    if (accepted.has(person.id) || entries.length) labels.push('ตอบรับแล้ว');
    let control = '';
    const managesOwnerParticipation = team && owner && workspace.role === 'owner' && project.canManage;
    if (person.id === user.id && !user.demo && (team || !owner)) {
      control = `<form data-people-mutation="members" data-team-owner="${team && owner}"><input type="hidden" name="action" value="leave">
          <input type="hidden" name="expectedRole" value="${role}">
          <input type="hidden" name="expectedWorkspaceId" value="${esc(workspace.id)}">
          <button class="secondary danger" type="submit">ถอนตัวจากโปรเจกต์</button></form>`;
    } else if (managesOwnerParticipation || !owner && !creator && project.canManage && person.id !== user.id) {
      control = roleControl('members', person.id, person.name, role,
        project.canManageManagers ? memberRoles : [], project.canManageManagers || !managers.has(person.id));
    }
    const controls = control + guestControls(entries, 'บทบาทผู้ร่วมงานของ ');
    return personRow(person, labels.join(' · '), controls && `<div class="project-member-controls">${controls}</div>`);
  });
  for (const [id, entries] of guests) {
    const person = people.find(person => person.id === id) ?? {id,name:entries[0].name};
    const labels = [guestLabel(entries),'ตอบรับแล้ว'];
    const controls = guestControls(entries);
    rows.push(personRow(person, labels.join(' · '), controls && `<div class="project-member-controls">${controls}</div>`));
  }
  panel.innerHTML = `${project.canManage && !project.canInvite && available.length ? `<form class="project-member-picker" data-people-mutation="members">
    ${personPicker(team ? 'ค้นหาและเลือกสมาชิกทีม' : 'ค้นหาและเลือกสมาชิกพื้นที่ทำงาน')}
    <label class="field">บทบาท<select name="action"><option value="add">${roleLabel('member','project')}</option>
      ${project.canManageManagers ? '<option value="appoint-manager">ผู้ช่วยจัดการโปรเจกต์</option>' : ''}</select></label>
    <button class="primary" type="submit">${team ? 'ส่งคำเชิญ' : 'เพิ่มสมาชิก'}</button></form>` : ''}
    <div class="picker-list">${rows.join('') || '<p class="form-help">ยังไม่มีสมาชิกโปรเจกต์</p>'}</div>`;
  const picker = panel.querySelector<HTMLElement>('[data-person-picker]');
  if (picker) bindPersonPicker(picker, available);
}

function responsiblePanel(panel: HTMLElement, project: Project, workspace: Workspace, people: Person[], userId: string) {
  const owners = ownerIds(workspace, userId);
  const active = new Set([...project.assigneeIds, ...(project.guestAssigneeIds ?? [])]);
  const locked = new Set<string>();
  if (!project.creatorResponsibilityWithdrawn && project.memberIds.includes(project.creatorId)) locked.add(project.creatorId);
  const candidates = project.canManageManagers && !project.canInvite
    ? people.filter(person => !owners.has(person.id) && !locked.has(person.id) && !active.has(person.id)) : [];
  panel.innerHTML = `${candidates.length ? `<form class="project-member-picker" data-people-mutation="assignees">
    <input type="hidden" name="action" value="invite">
    ${personPicker('ค้นหาและเลือกผู้ร่วมรับผิดชอบ')}
    <button class="primary" type="submit">${workspace.type === 'group' ? 'ส่งคำเชิญ' : 'เพิ่มผู้รับผิดชอบ'}</button></form>` : ''}
    <div class="picker-list">${people.filter(person => locked.has(person.id) || active.has(person.id)).map(person => {
    const creator = person.id === project.creatorId;
    const fixed = locked.has(person.id);
    const label = creator ? 'ผู้สร้างโปรเจกต์ · ผู้รับผิดชอบ' : 'ผู้รับผิดชอบ';
    const canChange = !fixed && project.canManageManagers && project.memberIds.includes(person.id) && person.id !== userId;
    const role = project.managerIds?.includes(person.id) ? 'manager' : 'responsible';
    return personRow(person, label, canChange ? roleControl('members', person.id, person.name, role, memberRoles, true) : '');
  }).join('') || '<p class="form-help">ยังไม่มีผู้รับผิดชอบ</p>'}</div>
    ${project.canWithdrawResponsibility ? '<form class="dialog-actions" data-people-mutation="assignees"><input type="hidden" name="action" value="withdraw"><button class="secondary" type="submit">ยกเลิกการรับผิดชอบโปรเจกต์</button></form>' : ''}`;
  if (candidates.length) bindPersonPicker(panel.querySelector('[data-person-picker]'), candidates);
}

type Context = {
  state: () => AppState; refresh: () => Promise<void>; onInvitation: () => void;
  onAccountChanged: () => void;
  settings: ProjectSettingsNavigation; notify: (message: string) => void;
};

export function openProjectPeople(project: Project, workspace: Workspace, context: Context) {
  const user = context.state().user;
  const request = apiForAccount(user.id);
  const tabs = projectPeopleTabs(project, workspace, user);
  if (!tabs.length) return;
  const accessKey = peopleAccessKey(project, workspace, user);
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog project-people-dialog';
  dialog.innerHTML = `<header class="dialog-head">
    <button type="button" class="icon-btn" aria-label="ปิด" data-people-close>${icon('x', 18)}</button></header>
    <div class="dialog-body"><div class="project-people-tabs" role="tablist" aria-label="จัดการคน">
    ${tabs.map(({ id, label }, index) => `<button type="button" role="tab" id="people-tab-${id}" aria-controls="people-panel-${id}"
      aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${label}</button>`).join('')}</div>
    ${tabs.map(({ id }, index) => `<section role="tabpanel" id="people-panel-${id}" aria-labelledby="people-tab-${id}" tabindex="0"${index ? ' hidden' : ''}></section>`).join('')}
    <p class="form-help collaboration-feedback" role="status" data-people-status></p>
    <p class="collaboration-error" role="alert" data-people-error></p></div>`;
  const close = () => { if (dialog.open) dialog.close(); };
  const accountChanged = () => { if (dialog.open) { close(); context.onAccountChanged(); } };
  const viewportEvents = new AbortController();
  const body = dialog.querySelector<HTMLElement>('.dialog-body');
  function resizeToVisibleViewport() {
    const visible = fieldViewportBounds(true);
    const layout = fieldViewportBounds();
    const constrained = visible.height < layout.height - 1 || visible.width < layout.width - 1;
    dialog.toggleAttribute('data-people-visible-viewport', constrained);
    if (!constrained) return;
    dialog.style.setProperty('--people-visible-width', `${Math.max(0, visible.width - 16)}px`);
    dialog.style.setProperty('--people-visible-height', `${visible.height * 0.96}px`);
    dialog.style.setProperty('--people-visible-center-x', `${visible.left + visible.width / 2}px`);
    dialog.style.setProperty('--people-visible-center-y', `${visible.top + visible.height / 2}px`);
    const focused = body.querySelector(':focus');
    if (!focused) return;
    const field = focused.getBoundingClientRect();
    const area = body.getBoundingClientRect();
    if (field.top < area.top) body.scrollTop += field.top - area.top;
    else if (field.bottom > area.bottom) body.scrollTop += field.bottom - area.bottom;
  }
  const tabList = dialog.querySelector<HTMLElement>('[role="tablist"]');
  const buttons = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const getPanel = (id: string) => dialog.querySelector<HTMLElement>(`#people-panel-${id}`);
  const status = dialog.querySelector('[data-people-status]');
  const error = dialog.querySelector('[data-people-error]');
  const team = workspace.type === 'group';
  const showsRoster = team && !user.demo;
  const path = '/api/projects/' + encodeURIComponent(project.id);
  const invitationForms = new Map<string, ReturnType<typeof mountCollaborationForm>>();
  let applyingDeparture = false;
  let rosterVersion = 0;
  let roster: ProjectPeopleRoster;
  let pendingKey: string;
  let pendingVersion = 0;
  async function renderPending(panel: HTMLElement, force = false) {
    if (!force && panel.hasAttribute('aria-busy')) return;
    const version = ++pendingVersion;
    if (!panel.hasChildNodes()) panel.innerHTML = contentSkeleton('กำลังโหลดรายชื่อผู้ได้รับคำเชิญ…', 'list');
    panel.setAttribute('aria-busy', 'true');
    const feedback = panel.querySelector('[data-pending-error]');
    try {
      const invitations = await request<PendingProjectInvitation[]>(path + '/pending-invitations');
      if (!dialog.open || !panel.isConnected || version !== pendingVersion || !force && dialog.dataset.saving) return;
      const key = JSON.stringify(invitations);
      if (key === pendingKey && !feedback) return;
      pendingKey = key;
      const hadFocus = panel.contains(document.activeElement);
      panel.innerHTML = invitations.length ? `<div class="picker-list">${invitations.map(invite =>
        personRow({id:invite.id,name:invite.name}, `${roleLabel(invite.role,'project')} · ${invitationStatus(invite.status,invite.requiresOwnerApproval)}`,
          invite.canCancel ? `<button class="secondary danger" type="button" data-cancel-invite="${esc(invite.id)}"
            data-invite-status="${esc(invite.status)}" data-invite-name="${esc(invite.name)}" aria-label="${esc(`ยกเลิกคำเชิญของ ${invite.name}`)}">ยกเลิก</button>` : '',
          invite.hasPhoto ? `${path}/pending-invitations/${encodeURIComponent(invite.id)}/image` : undefined)).join('')}</div>`
        : '<p class="form-help" role="status">ไม่มีคำเชิญโปรเจกต์ที่กำลังรอ</p>';
      if (hadFocus && !panel.hidden) panel.focus();
    } catch (failure) {
      if (!dialog.open || !panel.isConnected || version !== pendingVersion) return;
      if (failure instanceof ApiError && (failure.status === 401 || failure.code === expectedAccountConflictCode)) { accountChanged(); return; }
      if (failure instanceof ApiError && [403, 404].includes(failure.status)) panel.replaceChildren();
      panel.querySelector('.content-skeleton')?.remove();
      if (!panel.querySelector('[data-pending-error]')) {
        panel.insertAdjacentHTML('beforeend', '<div data-pending-error><p class="form-help" role="status">โหลดรายชื่อผู้ได้รับคำเชิญไม่ได้</p><button type="button" class="secondary">ลองอีกครั้ง</button></div>');
        panel.querySelector<HTMLButtonElement>('[data-pending-error] button').onclick = () => { void renderPending(panel); };
      }
    } finally { if (version === pendingVersion) panel.removeAttribute('aria-busy'); }
  }
  const loadTeamCandidates = () => request<ProjectInvitationCandidates>(path + '/invitation-candidates?includeIdentity=1');
  const teamPeople = () => {
    const state = context.state();
    const currentWorkspace = state.workspaces.find(item => item.id === workspace.id);
    const memberIds = new Set(currentWorkspace?.memberIds);
    return state.people.filter(person => memberIds.has(person.id));
  };
  const renderMembers = (panel: HTMLElement, state = context.state()) => {
    const memberIds = new Set(workspace.memberIds);
    memberPanel(panel,project,workspace,state.people.filter(person => memberIds.has(person.id)),user,roster);
  };
  async function loadRoster(panel: HTMLElement, redraw = false) {
    const version = ++rosterVersion;
    panel.querySelector('[data-roster-feedback]')?.remove();
    if (!roster) panel.insertAdjacentHTML('beforeend', `<div data-roster-feedback>${contentSkeleton('กำลังโหลดผู้ร่วมงาน…', 'list')}</div>`);
    panel.setAttribute('aria-busy','true');
    try {
      const latest = await request<ProjectPeopleRoster>(path + '/people-roster');
      if (!dialog.open || version !== rosterVersion || !redraw && dialog.dataset.saving) return;
      const changed = JSON.stringify(roster) !== JSON.stringify(latest);
      roster = latest;
      if (changed || redraw) {
        const hadFocus = panel.contains(document.activeElement);
        renderMembers(panel);
        if (hadFocus && !panel.hidden) panel.focus();
      }
    } catch (error) {
      if (!dialog.open || version !== rosterVersion) return;
      if (error instanceof ApiError && (error.status === 401 || error.code === expectedAccountConflictCode)) { accountChanged(); return; }
      if (error instanceof ApiError && [403,404].includes(error.status)) {
        roster = undefined;
        renderMembers(panel);
      }
      panel.querySelector('[data-roster-feedback]')?.remove();
      panel.insertAdjacentHTML('beforeend', '<div data-roster-feedback><p class="form-help" role="status">โหลดรายชื่อผู้ร่วมงานไม่ได้</p><button type="button" class="secondary">ลองอีกครั้ง</button></div>');
      panel.querySelector<HTMLButtonElement>('[data-roster-feedback] button').onclick = () => { void loadRoster(panel); };
    } finally {
      if (version === rosterVersion) panel.removeAttribute('aria-busy');
    }
  }
  let mail: Promise<boolean> | undefined;
  const emailAvailable = () => mail ??= request<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable);
  function renderTab(id: string, panel: HTMLElement, state = context.state()) {
    const memberIds = new Set(workspace.memberIds);
    const people = state.people.filter(person => memberIds.has(person.id) || project.guestAssigneeIds?.includes(person.id));
    if (id === 'members') renderMembers(panel,state);
    if (id === 'responsible') {
      if (!panel.hasChildNodes()) panel.innerHTML = '<div data-project-responsible></div><div data-project-invitations></div>';
      const responsibility = panel.querySelector<HTMLElement>('[data-project-responsible]');
      if (responsibility) responsiblePanel(responsibility, project, workspace, people, user.id);
      const invitations = panel.querySelector<HTMLElement>('[data-project-invitations]');
      if (invitations.hasChildNodes()) return;
      if (!project.canInvite) return;
      const leadership = workspace.role !== 'member';
      const roles: CollaborationRole[] = ['responsible'];
      if (leadership || project.canManage) roles.push('member');
      if (leadership || project.canManageManagers) roles.push('manager');
      if (leadership || project.canManage || project.assigneeIds.includes(user.id)) roles.push(...projectAssistRoles);
      invitations.innerHTML = '<h3>เชิญและกำหนดบทบาท</h3><div data-project-invite-form></div>';
      invitationForms.set(id, mountCollaborationForm(invitations.querySelector('[data-project-invite-form]'), {
        senderId: user.id, scopeType: 'project', scopeId: project.id,
        title: `${workspace.name} › ${project.name}`,
        roles, teamPeople, loadTeamCandidates, projectJoinLink: true,
        onChange: context.onInvitation, onAccountChanged: accountChanged,
      }));
    }
    if (id === 'helper-invite') {
      if (panel.hasChildNodes()) return;
      panel.innerHTML = '<p class="form-help">เชิญคนนอกพื้นที่ทำงานให้ช่วยเฉพาะโปรเจกต์นี้ ผู้ช่วยแก้ไขงานได้ ที่ปรึกษาสร้างงานและใส่รายละเอียดงานที่ตนสร้างได้</p><div data-helper-form></div>';
      invitationForms.set(id, mountCollaborationForm(panel.querySelector('[data-helper-form]'), {
        senderId: user.id, scopeType: 'project', scopeId: project.id, section: 'guests', title: project.name, roles: [...projectAssistRoles],
        helperSearchWorkspaceId: workspace.id, onChange: context.onInvitation, onAccountChanged: accountChanged, emailAvailable,
      }));
    }
  }
  function activate(index: number, focus = true) {
    tabs.forEach(({ id }, position) => {
      const active = index === position;
      const button = buttons[position];
      const panel = getPanel(id);
      button.tabIndex = active ? 0 : -1;
      button.setAttribute('aria-selected', String(active));
      panel.hidden = !active;
      if (active && id === 'pending') void renderPending(panel);
      else if (active && id === 'members') {
        if (!panel.hasChildNodes()) renderMembers(panel);
        if (showsRoster && dialog.open && !dialog.dataset.saving) void loadRoster(panel);
      }
      else if (active && !panel.hasChildNodes()) renderTab(id, panel);
      else if (active) {
        void invitationForms.get(id)?.reloadCandidates();
      }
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
  dialog.addEventListener('click', async event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-cancel-invite]');
    if (!button || dialog.dataset.saving) return;
    const {cancelInvite,inviteStatus,inviteName} = button.dataset;
    const panel = getPanel('pending');
    dialog.dataset.saving = 'true';
    error.textContent = '';
    status.textContent = '';
    setButtonLoading(button,true);
    try {
      const confirmed = await confirmAction(`ยกเลิกคำเชิญของ ${inviteName}?`, {
        title: 'ยกเลิกคำเชิญ?', confirmLabel: 'ยกเลิกคำเชิญ', destructive: true,
      });
      if (!confirmed || !dialog.open || !button.isConnected) return;
      await request(`${collaborationEndpoint}/${encodeURIComponent(cancelInvite)}`,'PATCH',{action:'cancel',expectedStatus:inviteStatus});
      context.onInvitation();
      if (!dialog.open) return;
      status.textContent = 'ยกเลิกคำเชิญแล้ว';
      await renderPending(panel,true);
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 401 || failure.code === expectedAccountConflictCode)) { accountChanged(); return; }
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure instanceof ApiError && (failure.code === collaborationStatusChangedCode || [403,404].includes(failure.status))) await renderPending(panel,true);
    } finally {
      delete dialog.dataset.saving;
      setButtonLoading(button,false);
      if (dialog.open && !panel.hidden) (button.isConnected ? button : panel).focus();
    }
  });
  function restoreRolePicker(picker: HTMLSelectElement) {
    picker.value = picker.dataset.currentRole;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  }
  dialog.addEventListener('change', event => {
    const picker = event.target;
    if (!(picker instanceof HTMLSelectElement) || !picker.matches('[data-person-role]') || picker.value === picker.dataset.currentRole) return;
    if (dialog.dataset.saving) restoreRolePicker(picker);
    else picker.form?.requestSubmit();
  });
  dialog.addEventListener('submit', async event => {
    const form = event.target as HTMLFormElement;
    const kind = form.dataset.peopleMutation;
    if (!kind) return;
    event.preventDefault();
    if (dialog.dataset.saving) return;
    dialog.dataset.saving = 'true';
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    const rolePicker = form.querySelector<HTMLSelectElement>('[data-person-role]');
    const payload = Object.fromEntries(new FormData(form));
    const action = rolePicker ? payload.role === 'remove' ? 'remove' : 'set-role' : String(payload.action);
    const invited = team && ['add', 'appoint-manager', 'invite'].includes(action);
    const panel = form.closest<HTMLElement>('[role="tabpanel"]');
    const reloadPeople = async () => {
      status.textContent = 'กำลังโหลดรายชื่อล่าสุด…';
      await context.refresh();
      if (!dialog.open) return false;
      const latest = context.state().projects.find(item => item.id === project.id);
      const latestWorkspace = latest && context.state().workspaces.find(item => item.id === latest.workspaceId);
      if (!latestWorkspace) { close(); return false; }
      project = latest;
      workspace = latestWorkspace;
      const activeTab = buttons.find(button => button.getAttribute('aria-selected') === 'true');
      const shownTab = activeTab.id.slice('people-tab-'.length);
      if (!projectPeopleTabs(latest, latestWorkspace, user).some(tab => tab.id === shownTab)) {
        close();
        return false;
      }
      for (const id of ['members', 'responsible']) {
        const view = getPanel(id);
        if (!view || !view.hasChildNodes()) continue;
        if (id === 'members' && showsRoster && !view.hidden) await loadRoster(view,true);
        else renderTab(id, view);
      }
      void invitationForms.get(shownTab)?.reloadCandidates();
      if (panel.id === `people-panel-${shownTab}`) activeTab.focus();
      return true;
    };
    status.textContent = '';
    error.textContent = '';
    setButtonLoading(submit, true);
    form.inert = true;
    try {
      if (!form.dataset.saved) {
        const endpoint = path + '/' + kind;
        let result: { status?: string; replayed?: boolean };
        if (action === 'withdraw') {
          status.textContent = 'กำลังตรวจบทบาทล่าสุด…';
          const review = await request<ProjectWithdrawalReview>(endpoint + '?withdrawalReview=1');
          status.textContent = '';
          if (!dialog.open || !await confirmProjectWithdrawal(review) || !dialog.open || !form.isConnected) return;
          status.textContent = 'กำลังบันทึกผู้รับผิดชอบ…';
          result = await saveProjectWithdrawal(endpoint, review.review, request);
        } else {
          if (action === 'leave' || action === 'remove') {
            const leaving = action === 'leave';
            const confirmed = await confirmAction(leaving
              ? form.dataset.teamOwner === 'true'
                ? 'ชื่อของคุณจะออกจากรายชื่อสมาชิกโปรเจกต์ โปรเจกต์และงานทั้งหมดจะอยู่ต่อ คุณยังเข้าถึงได้ในฐานะหัวหน้าทีม'
                : 'โปรเจกต์และงานทั้งหมดจะอยู่ต่อ สิทธิ์จากการเป็นสมาชิกโปรเจกต์จะสิ้นสุด และชื่อคุณจะถูกนำออกจากงานที่ได้รับมอบหมาย'
              : 'ผู้ร่วมงานจะเสียสิทธิ์ที่ได้รับจากบทบาทนี้', {
              title: leaving ? 'ถอนตัวจากโปรเจกต์?' : 'นำออกจากโปรเจกต์?',
              confirmLabel: leaving ? 'ถอนตัว' : 'นำออก', destructive: true,
            });
            if (!confirmed || !dialog.open || !form.isConnected) return;
          }
          result = await request<{ status?: string }>(endpoint, 'PATCH', { ...payload, action });
        }
        form.dataset.invitationStatus = result.status ?? '';
        if (result.replayed) form.dataset.withdrawalReplayed = '1';
        form.dataset.saved = 'true';
        context.onInvitation();
      }
      applyingDeparture = action === 'leave' || action === 'withdraw';
      const departureMessage = action === 'leave' ? 'ถอนตัวจากโปรเจกต์แล้ว'
        : action === 'withdraw' ? projectWithdrawalMessage(form.dataset.withdrawalReplayed === '1') : '';
      if (!await reloadPeople()) {
        if (departureMessage) context.notify(departureMessage);
        return;
      }
      status.textContent = departureMessage || (action === 'remove' ? 'นำออกแล้ว'
        : invited ? form.dataset.invitationStatus === 'pending_approval' ? 'ส่งคำขอแล้ว · รอหัวหน้าทีมอนุมัติ' : 'ส่งคำเชิญแล้ว · รอผู้รับตอบ'
          : 'บันทึกบทบาทแล้ว');
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 401 || failure.code === expectedAccountConflictCode)) { accountChanged(); return; }
      let message = failure.message;
      const missingResponsibility = action === 'withdraw' && failure instanceof ApiError && failure.status === 404 && !form.dataset.saved;
      if (failure instanceof ApiError && ([projectRoleChangedCode, projectAssistRoleConflictCode].includes(failure.code) || missingResponsibility)) {
        if (missingResponsibility) message = 'บทบาทผู้รับผิดชอบเปลี่ยนแล้ว กรุณาตรวจรายชื่อล่าสุด';
        try {
          if (!await reloadPeople()) {
            if (action === 'withdraw' || action === 'leave') context.notify(message);
            return;
          }
        }
        catch { message = 'บทบาทเปลี่ยนไปแล้ว โหลดรายชื่อล่าสุดไม่ได้ กรุณาเปิดจัดการคนอีกครั้ง'; }
      }
      status.textContent = '';
      error.textContent = message;
      if (form.dataset.saved && form.isConnected) {
        if (rolePicker) rolePicker.disabled = true;
        submit.hidden = false;
        submit.textContent = 'โหลดรายชื่ออีกครั้ง';
      }
    } finally {
      applyingDeparture = false;
      delete dialog.dataset.saving;
      form.inert = false;
      setButtonLoading(submit, false);
      if (!form.dataset.saved && rolePicker?.isConnected) restoreRolePicker(rolePicker);
    }
  });
  activate(0, false);
  mountProjectSettingsNavigation(dialog,context.settings);
  document.body.append(dialog);
  dialog.showModal();
  const pending = getPanel('pending');
  const members = getPanel('members');
  pending?.addEventListener('error', event => {
    if (!(event.target instanceof HTMLImageElement)) return;
    const photo = event.target.closest<HTMLElement>('[data-invitation-photo]');
    if (!photo) return;
    const fallback = document.createElement('template');
    fallback.innerHTML = avatar({name:photo.dataset.invitationPhoto});
    photo.replaceWith(fallback.content);
  },true);
  if (showsRoster && members && !members.hidden) void loadRoster(members);
  const peoplePoll = showsRoster ? setInterval(() => {
    if (!dialog.open || document.hidden || dialog.dataset.saving) return;
    if (pending && !pending.hidden) void renderPending(pending);
    if (members && !members.hidden && !members.hasAttribute('aria-busy')) void loadRoster(members);
  }, 15000) : undefined;
  dialog.addEventListener('close', () => {
    clearInterval(peoplePoll);
    viewportEvents.abort();
    dialog.remove();
    context.settings.restoreFocus();
  }, { once: true });
  window.visualViewport?.addEventListener('resize', resizeToVisibleViewport, { signal: viewportEvents.signal });
  window.visualViewport?.addEventListener('scroll', resizeToVisibleViewport, { signal: viewportEvents.signal });
  resizeToVisibleViewport();
  return {
    close,
    allowsLatest(state: AppState, latest: Project) {
      if (!dialog.open) return false;
      const space = state.workspaces.find(item => item.id === latest.workspaceId);
      if (!space || accessKey !== peopleAccessKey(latest, space, state.user)) {
        if (!applyingDeparture) context.notify('สิทธิ์จัดการคนเปลี่ยนแล้ว กรุณาเปิดจัดการคนอีกครั้ง');
        return false;
      }
      if (!dialog.dataset.saving) {
        const responsibilityChanged = ['canWithdrawResponsibility','creatorResponsibilityWithdrawn','assigneeIds','guestAssigneeIds','memberIds']
          .some(key=>JSON.stringify(latest[key]) !== JSON.stringify(project[key]));
        const peopleChanged = ['memberIds','managerIds','assigneeIds'].some(key=>JSON.stringify(latest[key]) !== JSON.stringify(project[key]));
        project = latest;
        workspace = space;
        const panel = getPanel('responsible');
        const responsible = panel?.querySelector('[data-project-responsible]');
        if (responsible && responsibilityChanged) {
          const hadFocus = responsible.contains(document.activeElement);
          renderTab('responsible', panel, state);
          if (hadFocus && !panel.hidden) dialog.querySelector<HTMLElement>('#people-tab-responsible')?.focus();
        }
        if (members && peopleChanged) renderMembers(members,state);
      }
      return true;
    },
  };
}
