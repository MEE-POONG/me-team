import { projectGuestRoles, type CollaborationRole, type ProjectGuest } from '../shared/collaboration';
import { collaborationEndpoint, mountCollaborationForm, roleLabel, type CollaborationQueue } from './collaboration';
import { confirmAction } from './notice';
import { bindPersonPicker, personPicker } from './person-picker';
import type { AppState, Person, Project, Workspace } from './types';
import { api, avatar, contentSkeleton, esc, icon, setButtonLoading } from './ui';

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
      return personRow(person,label,canChange ? roleControl('members',person.id,person.name,'responsible',memberRoles,true) : '');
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
  const memberIds = new Set(workspace.memberIds);
  const people = context.state().people.filter(person => memberIds.has(person.id) || project.guestAssigneeIds?.includes(person.id));
  const teamPeople = people.filter(person=>memberIds.has(person.id));
  const path = '/api/projects/' + encodeURIComponent(project.id);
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
    if (id === 'members') memberPanel(panel, project, workspace, teamPeople, user.id, openInvitations);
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
      mountCollaborationForm(invitations.querySelector('[data-project-invite-form]'), {scopeType: 'project', scopeId: project.id,
        title: `${workspace.name} › ${project.name}`,
        roles, teamCandidates: teamPeople.filter(person => person.id !== user.id && !ownerIds(workspace,user.id).has(person.id) && person.id !== project.creatorId),
        canShareRead: project.canShare, openRead, onChange: context.onInvitation, emailAvailable});
    }
    if (id === 'helper-invite') {
      panel.innerHTML = '<p class="form-help">ผู้ช่วยแก้ไขงานในโปรเจกต์ได้ ที่ปรึกษาสร้างงานและใส่รายละเอียดงานที่ตนสร้างได้ สิทธิ์ทั้งสองใช้เฉพาะโปรเจกต์นี้</p><div data-helper-form></div>';
      mountCollaborationForm(panel.querySelector('[data-helper-form]'), {
        scopeType: 'project', scopeId: project.id, title: project.name, roles: ['helper', 'advisor'],
        teamCandidates: teamPeople.filter(person=>person.id !== user.id), onChange: context.onInvitation, emailAvailable,
      });
      if (project.canManage || workspace.role !== 'member') {
        panel.insertAdjacentHTML('beforeend','<h3>ผู้ร่วมงานที่รับคำเชิญ</h3><div class="picker-list" data-project-guests></div>');
        void renderGuests(panel.querySelector('[data-project-guests]'));
      }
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
  dialog.addEventListener('change', event => {
    const picker = event.target as HTMLSelectElement;
    if (picker.matches('[data-person-role]')) picker.form.requestSubmit();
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
    status.textContent = '';
    error.textContent = '';
    setButtonLoading(submit,true);
    form.inert = true;
    try {
      if (!form.dataset.saved) {
        if (action === 'remove' || action === 'withdraw') {
          const withdraw = action === 'withdraw';
          const confirmed = await confirmAction(withdraw ? 'ชื่อของคุณจะถูกนำออกจากผู้รับผิดชอบโปรเจกต์' : 'ผู้ร่วมงานจะเสียสิทธิ์ที่ได้รับจากบทบาทนี้', {
            title: withdraw ? 'ถอนตัวจากผู้รับผิดชอบ?' : 'นำออกจากโปรเจกต์?',
            confirmLabel: withdraw ? 'ถอนตัว' : 'นำออก', destructive:true,
          });
          if (!confirmed || !dialog.open) return;
        }
        const result = await api<{status?: string}>(path + '/' + kind,'PATCH',{...payload,action});
        form.dataset.invitationStatus = result.status ?? '';
        form.dataset.saved = 'true';
        context.onInvitation();
      }
      status.textContent = 'กำลังโหลดรายชื่อล่าสุด…';
      await context.refresh();
      if (!dialog.open) return;
      const latest = context.state().projects.find(item=>item.id === project.id);
      if (!latest) { close(); return; }
      project = latest;
      const activeId = panel.id.slice('people-panel-'.length);
      const activeTab = buttons.find(button=>button.getAttribute('aria-selected') === 'true');
      const shownTab = activeTab.id.slice('people-tab-'.length);
      const nextTabs = projectPeopleTabs(latest,workspace,user);
      if (!nextTabs.some(tab=>tab.id === shownTab)) {
        close();
        if (action === 'withdraw') context.notify('ถอนตัวจากผู้รับผิดชอบแล้ว');
        return;
      }
      for (const id of ['members','responsible','helper-invite']) {
        const view = getPanel(id);
        if (!view || id === 'helper-invite' && kind !== 'guests') continue;
        if (view.hidden && id !== 'responsible') view.replaceChildren();
        else renderTab(id,view);
      }
      if (shownTab === activeId) activeTab.focus();
      status.textContent = action === 'withdraw' ? 'ถอนตัวจากผู้รับผิดชอบแล้ว' : action === 'remove' ? 'นำออกแล้ว'
        : invited ? form.dataset.invitationStatus === 'pending_approval' ? 'ส่งคำขอแล้ว · รอหัวหน้าทีมอนุมัติ' : 'ส่งคำเชิญแล้ว · รอผู้รับตอบ'
        : 'บันทึกบทบาทแล้ว';
    } catch (failure) {
      status.textContent = '';
      error.textContent = failure.message;
      if (form.dataset.saved && form.isConnected) {
        if (rolePicker) rolePicker.disabled = true;
        submit.hidden = false;
        submit.textContent = 'โหลดรายชื่ออีกครั้ง';
      }
    } finally {
      delete dialog.dataset.saving;
      form.inert = false;
      setButtonLoading(submit,false);
      if (!form.dataset.saved && rolePicker) {
        rolePicker.value = rolePicker.dataset.currentRole;
        rolePicker.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }
  });
  activate(0, false);
  document.body.append(dialog);
  dialog.showModal();
  buttons[0].focus();
  return close;
}
