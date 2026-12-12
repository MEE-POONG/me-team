import { projectAssistRoleConflictCode, projectAssistRoles, projectGuestRoles, projectRoleChangedCode, type CollaborationRole, type ProjectGuest, type ProjectInvitationCandidates, type ProjectWithdrawalReview } from '../shared/collaboration';
import { expectedAccountConflictCode } from '../shared/request-account';
import { collaborationEndpoint, mountCollaborationForm, roleLabel, type CollaborationQueue } from './collaboration';
import { confirmAction } from './notice';
import { fieldViewportBounds } from './dropdown';
import { bindPersonPicker, personPicker } from './person-picker';
import type { AppState, Person, Project, Workspace } from './types';
import { api, apiForAccount, ApiError, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';

export function projectPeopleTabs(project: Project, workspace: Workspace | undefined, user: AppState['user']) {
  if (!workspace) return [];
  const leadership = workspace.role !== 'member';
  return [
    project.canManage && {id: 'members', label: 'สมาชิกโปรเจกต์'},
    (project.canManageManagers || project.canWithdrawResponsibility || project.canInvite || project.canShare) && {id: 'responsible', label: 'ผู้รับผิดชอบ'},
    workspace.type === 'group' && !user.demo && (leadership || project.canManage || project.assigneeIds.includes(user.id))
      && {id: 'helper-invite', label: 'เชิญผู้ช่วย'},
  ].filter(Boolean) as {id: string; label: string}[];
}

const memberRoles = ['member', 'responsible', 'manager'] as const;

export function confirmProjectWithdrawal(review: ProjectWithdrawalReview) {
  return confirmAction(review.keepsMembership
    ? 'ชื่อของคุณจะถูกนำออกจากผู้รับผิดชอบ คุณยังเป็นสมาชิกโปรเจกต์'
    : 'ชื่อของคุณจะถูกนำออกจากผู้รับผิดชอบ และสิทธิ์ที่ได้รับจากบทบาทนี้จะสิ้นสุด', {
    title:'ถอนตัวจากผู้รับผิดชอบ?',confirmLabel:'ถอนตัว',destructive:true,
  });
}

export async function saveProjectWithdrawal(path: string, review: string, request:typeof api = api) {
  const write = () => request<{status?:string;replayed?:boolean}>(path,'PATCH',{action:'withdraw',review});
  try { return await write(); }
  catch (error) {
    if (error instanceof ApiError && error.status !== 408 && error.status < 500) throw error;
    // A replay of the reviewed scope returns the recorded result, even after access is withdrawn.
    return write();
  }
}

export const projectWithdrawalMessage = (replayed?: boolean) =>
  replayed ? 'ระบบบันทึกการถอนตัวครั้งนี้ไว้แล้ว' : 'ถอนตัวจากผู้รับผิดชอบแล้ว';

function ownerIds(workspace: Workspace, userId: string) {
  return new Set(workspace.ownerIds ?? (workspace.role === 'owner' ? [userId] : []));
}

function peopleAccessKey(project: Project, workspace: Workspace, user: AppState['user']) {
  return JSON.stringify([
    workspace.id, workspace.type, workspace.role, [...ownerIds(workspace,user.id)].sort(), project.creatorId,
    Boolean(project.canManage), Boolean(project.canManageManagers), Boolean(project.canInvite), Boolean(project.canShare),
    projectPeopleTabs(project,workspace,user).map(tab=>tab.id),
  ]);
}

function personRow(person: Person, label: string, control = '') {
  return `<div class="pick-row">${avatar(person)}<span class="row-text"><b>${esc(person.name)}</b><small>${esc(label)}</small></span>${control}</div>`;
}

function roleControl(
  kind: 'members' | 'guests', id: string, name: string,
  current: CollaborationRole, choices: readonly CollaborationRole[], removable: boolean, assistRevision?:string,
) {
  if (!choices.length && !removable) return '';
  const options = assistRevision ? choices : [current, ...choices.filter(role => role !== current)];
  return `<form class="project-person-role" data-people-mutation="${kind}">
    <input type="hidden" name="${kind === 'members' ? 'userId' : 'id'}" value="${esc(id)}">
    <input type="hidden" name="expectedRole" value="${current}">
    ${assistRevision ? `<input type="hidden" name="expectedAssistRevision" value="${esc(assistRevision)}">` : ''}
    <select name="role" data-person-role data-current-role="${assistRevision ? '' : current}" aria-label="${esc('บทบาทของ ' + name)}">
      ${assistRevision ? '<option value="" selected disabled>เลือกบทบาทที่จะใช้</option>' : ''}
      ${options.map(role => `<option value="${role}">${roleLabel(role,'project')}</option>`).join('')}
      ${removable ? '<option value="remove">นำออกจากโปรเจกต์</option>' : ''}
    </select>
    <button type="submit" hidden>บันทึกบทบาท</button></form>`;
}

function memberPanel(panel: HTMLElement, project: Project, workspace: Workspace, people: Person[], userId: string, openInvitations: () => void) {
  const team = workspace.type === 'group';
  const owners = ownerIds(workspace,userId);
  const managers = new Set(project.managerIds);
  const members = new Set(project.memberIds);
  const available = people.filter(person => !members.has(person.id) && person.id !== userId && !owners.has(person.id) &&
    (project.canManageManagers || (person.id !== project.creatorId && !managers.has(person.id))));
  panel.innerHTML = `${team && project.canInvite ? '<button class="secondary" type="button" data-open-invitations>จัดการคำเชิญ</button>' : ''}
    ${!project.canInvite && available.length ? `<form class="project-member-picker" data-people-mutation="members">
    ${personPicker(team ? 'ค้นหาและเลือกสมาชิกทีม' : 'ค้นหาและเลือกสมาชิกพื้นที่ทำงาน')}
    <label class="field">บทบาท<select name="action"><option value="add">สมาชิกโปรเจกต์</option>
      ${project.canManageManagers ? '<option value="appoint-manager">ผู้ช่วยจัดการโปรเจกต์</option>' : ''}</select></label>
    <button class="primary" type="submit">${team ? 'ส่งคำเชิญ' : 'เพิ่มสมาชิก'}</button></form>` : ''}
    <div class="picker-list">${people.filter(person => members.has(person.id)).map(person => {
      const locked = person.id === project.creatorId || owners.has(person.id);
      const role = managers.has(person.id) ? 'manager' : project.assigneeIds.includes(person.id) ? 'responsible' : 'member';
      const label = owners.has(person.id) ? 'เจ้าของทีม' : person.id === project.creatorId ? 'ผู้สร้างโปรเจกต์' : roleLabel(role,'project');
      return personRow(person,label,locked ? '' : roleControl('members',person.id,person.name,role,
        project.canManageManagers ? memberRoles : [],project.canManageManagers || !managers.has(person.id)));
    }).join('') || '<p class="form-help">ยังไม่มีสมาชิกโปรเจกต์</p>'}</div>`;
  panel.querySelector('[data-open-invitations]')?.addEventListener('click',openInvitations);
  const picker = panel.querySelector<HTMLElement>('[data-person-picker]');
  if (picker) bindPersonPicker(picker,available);
}

function responsiblePanel(panel: HTMLElement, project: Project, workspace: Workspace, people: Person[], userId: string) {
  const owners = ownerIds(workspace,userId);
  const active = new Set([...project.assigneeIds, ...(project.guestAssigneeIds ?? [])]);
  const locked = new Set([...owners,project.creatorId]);
  const candidates = project.canManageManagers && !project.canInvite
    ? people.filter(person => !locked.has(person.id) && !active.has(person.id)) : [];
  panel.innerHTML = `${candidates.length ? `<form class="project-member-picker" data-people-mutation="assignees">
    <input type="hidden" name="action" value="invite">
    ${personPicker('ค้นหาและเลือกผู้ร่วมรับผิดชอบ')}
    <button class="primary" type="submit">${workspace.type === 'group' ? 'ส่งคำเชิญ' : 'เพิ่มผู้รับผิดชอบ'}</button></form>` : ''}
    <div class="picker-list">${people.filter(person=>locked.has(person.id) || active.has(person.id)).map(person=>{
      const creator = person.id === project.creatorId;
      const fixed = locked.has(person.id);
      const label = owners.has(person.id) ? 'เจ้าของทีม · ผู้รับผิดชอบ'
        : creator ? `ผู้สร้างโปรเจกต์ · ${project.creatorResponsibilityWithdrawn ? 'ถอนตัวแล้ว' : 'ผู้รับผิดชอบ'}` : 'ผู้ร่วมรับผิดชอบ';
      const canChange = !fixed && project.canManageManagers && project.memberIds.includes(person.id) && person.id !== userId;
      const role = project.managerIds?.includes(person.id) ? 'manager' : 'responsible';
      return personRow(person,label,canChange ? roleControl('members',person.id,person.name,role,memberRoles,true) : '');
    }).join('') || '<p class="form-help">ยังไม่มีผู้รับผิดชอบ</p>'}</div>
    ${project.canWithdrawResponsibility ? '<form class="dialog-actions" data-people-mutation="assignees"><input type="hidden" name="action" value="withdraw"><button class="secondary danger" type="submit">ถอนตัวจากผู้รับผิดชอบ</button></form>' : ''}`;
  if (candidates.length) bindPersonPicker(panel.querySelector('[data-person-picker]'),candidates);
}

type Context = {
  state: () => AppState; refresh: () => Promise<void>; onInvitation: () => void; openRead: () => void;
  onAccountChanged: () => void;
  restoreFocus: () => void; notify: (message: string) => void;
};

export function openProjectPeople(project: Project, workspace: Workspace, context: Context) {
  const user = context.state().user;
  const request = apiForAccount(user.id);
  const tabs = projectPeopleTabs(project, workspace, user);
  if (!tabs.length) return;
  const accessKey = peopleAccessKey(project,workspace,user);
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
  const accountChanged = () => { if (dialog.open) { close(); context.onAccountChanged(); } };
  const viewportEvents = new AbortController();
  const body = dialog.querySelector<HTMLElement>('.dialog-body');
  function resizeToVisibleViewport() {
    const visible = fieldViewportBounds(true);
    const layout = fieldViewportBounds();
    const constrained = visible.height < layout.height - 1 || visible.width < layout.width - 1;
    dialog.toggleAttribute('data-people-visible-viewport', constrained);
    if (!constrained) return;
    dialog.style.setProperty('--people-visible-width', `${Math.max(0,visible.width - 16)}px`);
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
  const path = '/api/projects/' + encodeURIComponent(project.id);
  const invitationForms = new Map<string,ReturnType<typeof mountCollaborationForm>>();
  let applyingWithdrawal = false;
  let guestLoadVersion = 0;
  const loadTeamCandidates = () => request<ProjectInvitationCandidates>(path + '/invitation-candidates?includeIdentity=1');
  const teamPeople = () => {
    const state = context.state();
    const currentWorkspace = state.workspaces.find(item=>item.id === workspace.id);
    const memberIds = new Set(currentWorkspace?.memberIds);
    return state.people.filter(person=>memberIds.has(person.id));
  };
  async function renderGuests(host: HTMLElement) {
    const version = ++guestLoadVersion;
    if (host.hasChildNodes()) host.inert = true;
    else host.innerHTML = contentSkeleton('กำลังโหลดผู้ร่วมงาน…','list');
    host.setAttribute('aria-busy','true');
    try {
      const guests = await request<ProjectGuest[]>(path + '/guests');
      if (!host.isConnected || version !== guestLoadVersion) return;
      host.innerHTML = guests.map(guest => {
        const roles = guest.teamMember || guest.assistRevision ? projectAssistRoles : projectGuestRoles;
        const label = guest.assistRoles?.map(role=>roleLabel(role,'project')).join(' และ ') ?? roleLabel(guest.role,'project');
        return personRow({id:guest.id,name:guest.name},label,
          roleControl('guests',guest.id,guest.name,guest.role,guest.canManage ? roles : [],guest.canRemove && !guest.assistRevision,guest.assistRevision));
      }).join('') || '<p class="form-help">ยังไม่มีผู้ร่วมงานที่รับคำเชิญ</p>';
    } catch (error) {
      if (!host.isConnected || version !== guestLoadVersion) return;
      if (error instanceof ApiError && (error.status === 401 || error.code === expectedAccountConflictCode)) { accountChanged(); return; }
      host.innerHTML = '<p class="form-help" role="status">โหลดรายชื่อผู้ร่วมงานไม่ได้</p><button type="button" class="secondary">ลองอีกครั้ง</button>';
      host.querySelector('button').onclick = () => { void renderGuests(host); };
    } finally {
      if (host.isConnected && version === guestLoadVersion) {
        host.inert = false;
        host.removeAttribute('aria-busy');
      }
    }
  }
  let mail: Promise<boolean> | undefined;
  const emailAvailable = () => mail ??= request<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable);
  const openRead = () => { close(); context.openRead(); };
  const openInvitations = () => activate(tabs.findIndex(tab => tab.id === 'responsible'));
  function renderTab(id: string, panel: HTMLElement, state = context.state()) {
    const memberIds = new Set(workspace.memberIds);
    const people = state.people.filter(person => memberIds.has(person.id) || project.guestAssigneeIds?.includes(person.id));
    if (id === 'members') memberPanel(panel, project, workspace, people.filter(person=>memberIds.has(person.id)), user.id, openInvitations);
    if (id === 'responsible') {
      if (!panel.hasChildNodes()) panel.innerHTML = '<div data-project-responsible></div><div data-project-invitations></div>';
      responsiblePanel(panel.querySelector('[data-project-responsible]'), project, workspace, people, user.id);
      const invitations = panel.querySelector<HTMLElement>('[data-project-invitations]');
      if (invitations.hasChildNodes()) return;
      if (!project.canInvite) {
        if (project.canShare) {
          invitations.innerHTML = '<div class="dialog-actions"><button type="button" class="secondary">แชร์ให้อ่าน</button></div>';
          invitations.querySelector('button').onclick = openRead;
        }
        return;
      }
      const leadership = workspace.role !== 'member';
      const roles: CollaborationRole[] = ['responsible'];
      if (leadership || project.canManage) roles.push('member');
      if (leadership || project.canManageManagers) roles.push('manager');
      invitations.innerHTML = '<h3>เชิญและกำหนดบทบาท</h3><div data-project-invite-form></div>';
      invitationForms.set(id,mountCollaborationForm(invitations.querySelector('[data-project-invite-form]'), {senderId: user.id, scopeType: 'project', scopeId: project.id,
        title: `${workspace.name} › ${project.name}`,
        roles, teamPeople, loadTeamCandidates,
        canShareRead: project.canShare, openRead, onChange: context.onInvitation, onAccountChanged:accountChanged, emailAvailable}));
    }
    if (id === 'helper-invite') {
      if (!panel.hasChildNodes()) {
        panel.innerHTML = '<p class="form-help">ผู้ช่วยแก้ไขงานในโปรเจกต์ได้ ที่ปรึกษาสร้างงานและใส่รายละเอียดงานที่ตนสร้างได้ คนละหนึ่งบทบาทต่อโปรเจกต์</p><div data-helper-form></div>';
        invitationForms.set(id,mountCollaborationForm(panel.querySelector('[data-helper-form]'), {
          senderId: user.id, scopeType: 'project', scopeId: project.id, section: 'guests', title: project.name, roles: [...projectAssistRoles],
          teamPeople, loadTeamCandidates, onChange: context.onInvitation, onAccountChanged:accountChanged, emailAvailable,
          onAssistRoleConflict: () => {
            const guestList = panel.querySelector<HTMLElement>('[data-project-guests]');
            if (guestList && dialog.open && !panel.hidden && !dialog.dataset.saving) void renderGuests(guestList);
          },
        }));
      }
      const guests = panel.querySelector('[data-project-guests-section]');
      if (project.canManage || workspace.role !== 'member') {
        if (!guests) panel.insertAdjacentHTML('beforeend','<div data-project-guests-section><h3>ผู้ร่วมงานที่รับคำเชิญ</h3><div class="picker-list" data-project-guests></div></div>');
        void renderGuests(panel.querySelector('[data-project-guests]'));
      } else guests?.remove();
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
      else if (active) {
        void invitationForms.get(id)?.reloadCandidates();
        const guestList = id === 'helper-invite' && panel.querySelector<HTMLElement>('[data-project-guests]');
        if (guestList && !dialog.dataset.saving) void renderGuests(guestList);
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
  dialog.addEventListener('close', () => { viewportEvents.abort(); dialog.remove(); context.restoreFocus(); }, {once: true});
  function restoreRolePicker(picker:HTMLSelectElement) {
    picker.value = picker.dataset.currentRole;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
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
      const latest = context.state().projects.find(item=>item.id === project.id);
      const latestWorkspace = latest && context.state().workspaces.find(item=>item.id === latest.workspaceId);
      if (!latestWorkspace) { close(); return false; }
      project = latest;
      workspace = latestWorkspace;
      const activeTab = buttons.find(button=>button.getAttribute('aria-selected') === 'true');
      const shownTab = activeTab.id.slice('people-tab-'.length);
      if (!projectPeopleTabs(latest,latestWorkspace,user).some(tab=>tab.id === shownTab)) {
        close();
        return false;
      }
      for (const id of ['members','responsible','helper-invite']) {
        const view = getPanel(id);
        if (!view || id === 'helper-invite' && kind !== 'guests') continue;
        if (view.hidden && id === 'members') view.replaceChildren();
        else renderTab(id,view);
      }
      void invitationForms.get(shownTab)?.reloadCandidates();
      if (panel.id === `people-panel-${shownTab}`) activeTab.focus();
      return true;
    };
    status.textContent = '';
    error.textContent = '';
    setButtonLoading(submit,true);
    form.inert = true;
    try {
      if (!form.dataset.saved) {
        const endpoint = path + '/' + kind;
        let result: {status?:string;replayed?:boolean};
        if (action === 'withdraw') {
          status.textContent = 'กำลังตรวจบทบาทล่าสุด…';
          const review = await request<ProjectWithdrawalReview>(endpoint + '?withdrawalReview=1');
          status.textContent = '';
          if (!dialog.open || !await confirmProjectWithdrawal(review) || !dialog.open || !form.isConnected) return;
          status.textContent = 'กำลังบันทึกการถอนตัว…';
          result = await saveProjectWithdrawal(endpoint,review.review,request);
        } else {
          if (action === 'remove') {
            const confirmed = await confirmAction('ผู้ร่วมงานจะเสียสิทธิ์ที่ได้รับจากบทบาทนี้', {
              title:'นำออกจากโปรเจกต์?',confirmLabel:'นำออก',destructive:true,
            });
            if (!confirmed || !dialog.open) return;
          }
          result = await request<{status?:string}>(endpoint,'PATCH',{...payload,action});
        }
        form.dataset.invitationStatus = result.status ?? '';
        if (result.replayed) form.dataset.withdrawalReplayed = '1';
        form.dataset.saved = 'true';
        context.onInvitation();
      }
      applyingWithdrawal = action === 'withdraw';
      const withdrawalMessage = applyingWithdrawal ? projectWithdrawalMessage(form.dataset.withdrawalReplayed === '1') : '';
      if (!await reloadPeople()) {
        if (withdrawalMessage) context.notify(withdrawalMessage);
        return;
      }
      status.textContent = withdrawalMessage || (action === 'remove' ? 'นำออกแล้ว'
        : invited ? form.dataset.invitationStatus === 'pending_approval' ? 'ส่งคำขอแล้ว · รอหัวหน้าทีมอนุมัติ' : 'ส่งคำเชิญแล้ว · รอผู้รับตอบ'
        : 'บันทึกบทบาทแล้ว');
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 401 || failure.code === expectedAccountConflictCode)) { accountChanged(); return; }
      let message = failure.message;
      const missingResponsibility = action === 'withdraw' && failure instanceof ApiError && failure.status === 404 && !form.dataset.saved;
      if (failure instanceof ApiError && ([projectRoleChangedCode,projectAssistRoleConflictCode].includes(failure.code) || missingResponsibility)) {
        if (missingResponsibility) message = 'บทบาทผู้รับผิดชอบเปลี่ยนแล้ว กรุณาตรวจรายชื่อล่าสุด';
        try {
          if (!await reloadPeople()) {
            if (action === 'withdraw') context.notify(message);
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
      applyingWithdrawal = false;
      delete dialog.dataset.saving;
      form.inert = false;
      setButtonLoading(submit,false);
      if (!form.dataset.saved && rolePicker?.isConnected) restoreRolePicker(rolePicker);
    }
  });
  activate(0, false);
  document.body.append(dialog);
  dialog.showModal();
  window.visualViewport?.addEventListener('resize', resizeToVisibleViewport, {signal:viewportEvents.signal});
  window.visualViewport?.addEventListener('scroll', resizeToVisibleViewport, {signal:viewportEvents.signal});
  resizeToVisibleViewport();
  buttons[0].focus();
  return {
    close,
    allowsLatest(state:AppState, latest:Project) {
      if (!dialog.open) return false;
      const space = state.workspaces.find(item=>item.id === latest.workspaceId);
      if (!space || accessKey !== peopleAccessKey(latest,space,state.user)) {
        if (!applyingWithdrawal) context.notify('สิทธิ์จัดการคนเปลี่ยนแล้ว กรุณาเปิดจัดการคนอีกครั้ง');
        return false;
      }
      if (!dialog.dataset.saving && Boolean(latest.canWithdrawResponsibility) !== Boolean(project.canWithdrawResponsibility)) {
        project = latest;
        workspace = space;
        const panel = getPanel('responsible');
        const responsible = panel?.querySelector('[data-project-responsible]');
        if (responsible) {
          const hadFocus = responsible.contains(document.activeElement);
          renderTab('responsible',panel,state);
          if (hadFocus && !panel.hidden) dialog.querySelector<HTMLElement>('#people-tab-responsible')?.focus();
        }
      }
      return true;
    },
  };
}
