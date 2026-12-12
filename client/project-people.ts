import { projectGuestRoles, projectRoleChangedCode, type CollaborationRole, type ProjectGuest, type ProjectInvitationCandidates, type ProjectWithdrawalReview } from '../shared/collaboration';
import { collaborationEndpoint, mountCollaborationForm, roleLabel, type CollaborationQueue } from './collaboration';
import { confirmAction } from './notice';
import { bindPersonPicker, personPicker } from './person-picker';
import type { AppState, Person, Project, Workspace } from './types';
import { api, ApiError, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';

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

export async function saveProjectWithdrawal(path: string, review: string) {
  const write = () => api<{status?:string;replayed?:boolean}>(path,'PATCH',{action:'withdraw',review});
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

function personRow(person: Person, label: string, control = '') {
  return `<div class="pick-row">${avatar(person)}<span class="row-text"><b>${esc(person.name)}</b><small>${esc(label)}</small></span>${control}</div>`;
}

function roleControl(
  kind: 'members' | 'guests', id: string, name: string,
  current: CollaborationRole, choices: readonly CollaborationRole[], removable: boolean,
) {
  if (!choices.length && !removable) return '';
  const options = [current, ...choices.filter(role => role !== current)];
  return `<form class="project-person-role" data-people-mutation="${kind}">
    <input type="hidden" name="${kind === 'members' ? 'userId' : 'id'}" value="${esc(id)}">
    <select name="role" data-person-role data-current-role="${current}" aria-label="${esc('บทบาทของ ' + name)}">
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
      const label = creator && project.creatorResponsibilityWithdrawn ? 'ผู้สร้างโปรเจกต์ · ถอนตัวแล้ว'
        : fixed ? `${owners.has(person.id) ? 'เจ้าของทีม' : 'ผู้สร้างโปรเจกต์'} · ผู้รับผิดชอบ` : 'ผู้ร่วมรับผิดชอบ';
      const canChange = !fixed && project.canManageManagers && project.memberIds.includes(person.id) && person.id !== userId;
      const role = project.managerIds?.includes(person.id) ? 'manager' : 'responsible';
      return personRow(person,label,canChange ? roleControl('members',person.id,person.name,role,memberRoles,true) : '');
    }).join('') || '<p class="form-help">ยังไม่มีผู้รับผิดชอบ</p>'}</div>
    ${project.canWithdrawResponsibility ? '<form class="dialog-actions" data-people-mutation="assignees"><input type="hidden" name="action" value="withdraw"><button class="secondary danger" type="submit">ถอนตัวจากผู้รับผิดชอบ</button></form>' : ''}`;
  if (candidates.length) bindPersonPicker(panel.querySelector('[data-person-picker]'),candidates);
}

type Context = {
  state: () => AppState; refresh: () => Promise<void>; onInvitation: () => void; openRead: () => void;
  restoreFocus: () => void; notify: (message: string) => void;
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
  const path = '/api/projects/' + encodeURIComponent(project.id);
  const invitationForms = new Map<string,ReturnType<typeof mountCollaborationForm>>();
  const loadTeamCandidates = () => api<ProjectInvitationCandidates>(path + '/invitation-candidates');
  const teamPeople = () => {
    const state = context.state();
    const currentWorkspace = state.workspaces.find(item=>item.id === workspace.id);
    const memberIds = new Set(currentWorkspace?.memberIds);
    return state.people.filter(person=>memberIds.has(person.id));
  };
  async function renderGuests(host: HTMLElement) {
    host.innerHTML = contentSkeleton('กำลังโหลดผู้ร่วมงาน…','list');
    try {
      const guests = await api<ProjectGuest[]>(path + '/guests');
      if (!host.isConnected) return;
      host.innerHTML = guests.map(guest => {
        const roles = guest.teamMember ? ['helper', 'advisor'] as const : projectGuestRoles;
        return personRow({id:guest.id,name:guest.name},roleLabel(guest.role,'project'),
          roleControl('guests',guest.id,guest.name,guest.role,guest.canManage ? roles : [],guest.canRemove));
      }).join('') || '<p class="form-help">ยังไม่มีผู้ร่วมงานที่รับคำเชิญ</p>';
    } catch {
      if (!host.isConnected) return;
      host.innerHTML = '<p class="form-help" role="status">โหลดรายชื่อผู้ร่วมงานไม่ได้</p><button type="button" class="secondary">ลองอีกครั้ง</button>';
      host.querySelector('button').onclick = () => { void renderGuests(host); };
    }
  }
  let mail: Promise<boolean> | undefined;
  const emailAvailable = () => mail ??= api<CollaborationQueue>(collaborationEndpoint).then(queue => queue.emailAvailable);
  const openRead = () => { close(); context.openRead(); };
  const openInvitations = () => activate(tabs.findIndex(tab => tab.id === 'responsible'));
  function renderTab(id: string, panel: HTMLElement) {
    const memberIds = new Set(workspace.memberIds);
    const people = context.state().people.filter(person => memberIds.has(person.id) || project.guestAssigneeIds?.includes(person.id));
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
        canShareRead: project.canShare, openRead, onChange: context.onInvitation, emailAvailable}));
    }
    if (id === 'helper-invite') {
      if (!panel.hasChildNodes()) {
        panel.innerHTML = '<p class="form-help">ผู้ช่วยแก้ไขงานในโปรเจกต์ได้ ที่ปรึกษาสร้างงานและใส่รายละเอียดงานที่ตนสร้างได้ สิทธิ์ทั้งสองใช้เฉพาะโปรเจกต์นี้</p><div data-helper-form></div>';
        invitationForms.set(id,mountCollaborationForm(panel.querySelector('[data-helper-form]'), {
          senderId: user.id, scopeType: 'project', scopeId: project.id, section: 'guests', title: project.name, roles: ['helper', 'advisor'],
          teamPeople, loadTeamCandidates, onChange: context.onInvitation, emailAvailable,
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
      else if (active) void invitationForms.get(id)?.reloadCandidates();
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
  dialog.addEventListener('change', event => {
    const picker = event.target as HTMLSelectElement;
    if (picker.matches('[data-person-role]') && picker.value !== picker.dataset.currentRole) picker.form.requestSubmit();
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
          const review = await api<ProjectWithdrawalReview>(endpoint + '?withdrawalReview=1');
          status.textContent = '';
          if (!dialog.open || !await confirmProjectWithdrawal(review) || !dialog.open || !form.isConnected) return;
          status.textContent = 'กำลังบันทึกการถอนตัว…';
          result = await saveProjectWithdrawal(endpoint,review.review);
        } else {
          if (action === 'remove') {
            const confirmed = await confirmAction('ผู้ร่วมงานจะเสียสิทธิ์ที่ได้รับจากบทบาทนี้', {
              title:'นำออกจากโปรเจกต์?',confirmLabel:'นำออก',destructive:true,
            });
            if (!confirmed || !dialog.open) return;
          }
          result = await api<{status?:string}>(endpoint,'PATCH',{
            ...payload,action,...(rolePicker ? {expectedRole:rolePicker.dataset.currentRole} : {}),
          });
        }
        form.dataset.invitationStatus = result.status ?? '';
        if (result.replayed) form.dataset.withdrawalReplayed = '1';
        form.dataset.saved = 'true';
        context.onInvitation();
      }
      const withdrawalMessage = action === 'withdraw' ? projectWithdrawalMessage(form.dataset.withdrawalReplayed === '1') : '';
      if (!await reloadPeople()) {
        if (withdrawalMessage) context.notify(withdrawalMessage);
        return;
      }
      status.textContent = withdrawalMessage || (action === 'remove' ? 'นำออกแล้ว'
        : invited ? form.dataset.invitationStatus === 'pending_approval' ? 'ส่งคำขอแล้ว · รอหัวหน้าทีมอนุมัติ' : 'ส่งคำเชิญแล้ว · รอผู้รับตอบ'
        : 'บันทึกบทบาทแล้ว');
    } catch (failure) {
      let message = failure.message;
      const missingResponsibility = action === 'withdraw' && failure instanceof ApiError && failure.status === 404 && !form.dataset.saved;
      if (failure instanceof ApiError && (failure.code === projectRoleChangedCode || missingResponsibility)) {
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
      delete dialog.dataset.saving;
      form.inert = false;
      setButtonLoading(submit,false);
      if (!form.dataset.saved && rolePicker?.isConnected) {
        rolePicker.value = rolePicker.dataset.currentRole;
        rolePicker.dispatchEvent(new Event('change',{bubbles:true}));
      }
    }
  });
  activate(0, false);
  document.body.append(dialog);
  dialog.showModal();
  buttons[0].focus();
  return close;
}
