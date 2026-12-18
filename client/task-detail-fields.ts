import { entityImageSrc, imageEditor } from './entity-image';
import { planFields } from './plan-fields';
import type { AppState, Task } from './types';
import type { TaskStructureDraft, TaskStructureField } from './task-drafts';
import { assigneeChoices, esc, icon, priorityLabel } from './ui';
import { planSummary, workflowNames, type Workflow } from '../shared/workflow';

export type TaskDetailField = 'title' | 'startDate' | 'dueDate' | 'priority' | 'blocked' | 'parentId'
  | 'assigneeIds' | 'projectId' | 'workflow' | 'cover';

export const taskDetailLabels: Record<TaskDetailField, string> = {
  title: 'ชื่องาน',
  parentId: 'งานหลัก',
  startDate: 'วันที่เริ่ม',
  dueDate: 'กำหนดส่ง',
  priority: 'ความสำคัญ',
  blocked: 'ป้ายติดปัญหา',
  assigneeIds: 'ผู้รับผิดชอบ',
  projectId: 'โปรเจกต์',
  workflow: 'ขั้นตอนของงาน',
  cover: 'รูปปกงาน',
};

export function canEditTaskDetailField(field: TaskDetailField, task: Task): boolean {
  if (task.canEdit === false) return field === 'title' && task.canEditAsAdvisor === true;
  if (field === 'workflow') return !task.shared && !task.parentId && Boolean(task.canEditWorkflow);
  if (field === 'projectId') return !task.shared && !task.parentId && task.canManageStructure !== false;
  if (field === 'parentId') return !task.shared && task.boardOnly && Boolean(task.parentId && task.projectId) && task.canManageStructure !== false;
  if (field === 'assigneeIds') return !task.shared && task.canManageStructure !== false;
  return true;
}

export function taskParentChoices(task: Task, state: AppState) {
  const parent = state.tasks.find(item=>item.id === task.parentId);
  if (!task.boardOnly || !parent || parent.boardOnly || !parent.canEdit || parent.canManageStructure === false) return [];
  const parents = new Map(state.tasks.map(item=>[item.id,item.parentId]));
  const outsideCard = (id:string) => {
    const seen = new Set<string>();
    while (id) {
      if (id === task.id || seen.has(id)) return false;
      seen.add(id);
      id = parents.get(id);
    }
    return true;
  };
  return state.tasks.filter(item=>item.id !== parent.id && !item.shared && !item.boardOnly && outsideCard(item.id) &&
    item.projectId === task.projectId && item.workspaceId === task.workspaceId && item.canEdit &&
    item.canManageStructure !== false && item.workflow === task.workflow && item.requiresTest === task.requiresTest);
}

export function eligibleTaskPeople(state:AppState,workspaceId:string,projectId:string | null,rootId?:string) {
  const workspace = state.workspaces.find(item => item.id === workspaceId);
  const project = state.projects.find(item => item.id === projectId && item.workspaceId === workspaceId);
  const work = rootId ? state.tasks.find(item=>item.id === rootId) : undefined;
  const members = new Set(rootId ? [...work?.workMemberIds ?? [],...workspace?.ownerIds ?? []] :
    projectId && workspace?.type !== 'group' ? project?.memberIds : workspace?.memberIds);
  return state.people.filter(person => members.has(person.id));
}

export function taskAssigneeOptions(state: AppState, workspaceId: string, projectId: string | null, selected: string[], rootId?:string): string {
  const people = eligibleTaskPeople(state,workspaceId,projectId,rootId);
  return people.length ? assigneeChoices(people, selected)
    : '<p class="form-help">ยังไม่มีสมาชิกให้เลือก</p>';
}

export function taskPriorityOptions(selected: Task['priority']): string {
  return Object.entries(priorityLabel).map(([priority, label]) =>
    `<option value="${priority}"${priority === selected ? ' selected' : ''}>${label}</option>`).join('');
}

export function taskDetailFieldInput(field: TaskDetailField, task: Task, state: AppState): string {
  const label = taskDetailLabels[field];
  const labelled = (control: string) => `<label class="td-field"><span>${label}</span>${control}</label>`;
  switch (field) {
    case 'title':
      return labelled(`<input name="title" required maxlength="200" value="${esc(task.title)}" autocomplete="off">`);
    case 'parentId':
      return labelled(`<select name="parentId" required><option value="">เลือกงานหรืองานย่อยปลายทาง</option>
        ${taskParentChoices(task,state).map(item=>`<option value="${esc(item.id)}">${esc(item.title)}</option>`).join('')}</select>`) +
        '<p class="form-help">การ์ดจะย้ายพร้อมงานย่อยและประวัติ คำเชิญที่ผูกกับงานหลักเดิมจะหมดผล</p>';
    case 'startDate':
      return labelled(`<input type="date" name="startDate" max="${esc(task.dueDate ?? '')}" value="${esc(task.startDate ?? '')}">`);
    case 'dueDate':
      return labelled(`<input type="date" name="dueDate" min="${esc(task.startDate ?? '')}" value="${esc(task.dueDate ?? '')}">`);
    case 'priority':
      return labelled(`<select name="priority">${taskPriorityOptions(task.priority)}</select>`);
    case 'blocked':
      return `<label class="td-check td-flag"><input type="checkbox" name="blocked"${task.blocked ? ' checked' : ''}>${icon('flag', 15)} ติดปัญหา</label>`;
    case 'assigneeIds': {
      const group = state.workspaces.some(space => space.id === task.workspaceId && space.type === 'group');
      return `<fieldset class="td-people"><legend>${label}</legend>
        <small class="td-assignee-count" data-assignee-count aria-live="polite"></small>
        <div data-assignee-options>${taskAssigneeOptions(state, task.workspaceId, task.projectId, task.assigneeIds,task.workAccessRootId)}</div>
        ${group && !task.workAccessRootId ? '<p class="form-help">ผู้ร่วมรับผิดชอบที่เลือกเพิ่มต้องตอบรับคำเชิญ</p>' : ''}</fieldset>`;
    }
    case 'projectId': {
      const workspace = state.workspaces.find(item => item.id === task.workspaceId);
      const needsProjectManagement = workspace?.type === 'group' && workspace.role === 'member';
      const projects = state.projects.filter(project => project.workspaceId === task.workspaceId && (
        project.id === task.projectId || (project.canCreateTask !== false && (!needsProjectManagement || project.canManage))
      ));
      const options = projects.map(project => `<option value="${esc(project.id)}"${project.id === task.projectId ? ' selected' : ''}>${esc(project.name)}</option>`);
      if (task.projectId && !projects.some(project => project.id === task.projectId)) {
        options.unshift(`<option value="${esc(task.projectId)}" selected>โปรเจกต์ปัจจุบัน</option>`);
      }
      return labelled(`<select name="projectId"><option value="">ไม่ระบุโปรเจกต์</option>${options.join('')}</select>`);
    }
    case 'workflow':
      return planFields(task.workflow, task.requiresTest);
    case 'cover':
      return imageEditor(label, entityImageSrc('tasks', task.id, task.imageUrl));
  }
}

export function taskDetailFieldChange(field: TaskDetailField, task: Task, formData: FormData): Record<string, unknown> {
  switch (field) {
    case 'cover':
      return {};
    case 'blocked': {
      const blocked = formData.has(field);
      return blocked === task.blocked ? {} : { blocked };
    }
    case 'assigneeIds': {
      const assigneeIds = formData.getAll('assigneeId').map(String).sort();
      const previous = [...task.assigneeIds].sort();
      return assigneeIds.length === previous.length && assigneeIds.every((id, index) => id === previous[index]) ? {} : { assigneeIds };
    }
    case 'workflow': {
      const workflow = formData.get(field);
      if (typeof workflow !== 'string') return {};
      const requiresTest = formData.get('requiresTest') === 'true';
      return workflow === task.workflow && requiresTest === task.requiresTest ? {} : { workflow, requiresTest };
    }
    default: {
      const input = formData.get(field);
      if (typeof input !== 'string') return {};
      const value = field === 'title' ? input.trim() : field === 'projectId' ? input || null : input;
      const previous = task[field] ?? (field === 'projectId' ? null : '');
      return value === previous ? {} : { [field]: value };
    }
  }
}

export function taskStructureDraft(field: TaskStructureField, task: Task, data: FormData): TaskStructureDraft | undefined {
  switch (field) {
    case 'assigneeIds': return {field,baseline:[...task.assigneeIds].sort(),selected:data.getAll('assigneeId').map(String).sort()};
    case 'workflow': {
      const workflow = data.get(field);
      if (typeof workflow === 'string' && Object.hasOwn(workflowNames,workflow)) {
        return {field,workflow:workflow as Workflow,requiresTest:data.get('requiresTest') === 'true'};
      }
      return;
    }
    case 'projectId': {
      const destination = data.get(field);
      if (typeof destination === 'string') return {field,destination:destination || null};
      return;
    }
    case 'parentId': {
      const destination = data.get(field);
      if (typeof destination === 'string' && destination) return {field,destination};
      return;
    }
  }
}

export function reviewTaskStructureField(holder: HTMLElement, latest: Task, state: AppState,
  draft: TaskStructureDraft): {current: string; notice?: string} {
  const {field} = draft;
  if (field === 'assigneeIds') {
    const baseline = new Set(draft.baseline);
    const requested = new Set(draft.selected);
    const names = new Map(state.people.map(person => [person.id, person.name]));
    const available = new Set(eligibleTaskPeople(state,latest.workspaceId,latest.projectId,latest.workAccessRootId).map(person => person.id));
    const additions = [...requested].filter(id => !baseline.has(id));
    const selected = [...new Set([...latest.assigneeIds.filter(id => !baseline.has(id) || requested.has(id)), ...additions])];
    holder.innerHTML = taskDetailFieldInput(field,{...latest,assigneeIds:selected},state);
    const current = latest.assigneeIds.map(id => names.get(id) ?? 'สมาชิกที่แสดงชื่อไม่ได้').join(', ') || 'ยังไม่ได้มอบหมาย';
    return {current, notice: selected.some(id => !available.has(id)) ? 'บางคนในรายการที่เลือกไว้ใช้ไม่ได้แล้ว กรุณาตรวจรายชื่อก่อนบันทึก' : undefined};
  }
  if (field === 'workflow') {
    holder.innerHTML = planFields(draft.workflow,draft.requiresTest);
    return {current: `${workflowNames[latest.workflow]} · ${planSummary(latest.workflow,latest.requiresTest)}`};
  }

  holder.innerHTML = taskDetailFieldInput(field,latest,state);
  const select = holder.querySelector<HTMLSelectElement>('select');
  const requested = draft.destination ?? '';
  const current = field === 'parentId' ? state.tasks.find(item => item.id === latest.parentId)?.title ?? 'งานหลักปัจจุบัน'
    : state.projects.find(item => item.id === latest.projectId)?.name ?? (latest.projectId ? 'โปรเจกต์ปัจจุบัน' : 'ไม่ได้ระบุ');
  if (field === 'parentId' && requested === latest.parentId) {
    return {current, notice:'งานอยู่ที่งานหลักที่เลือกไว้แล้ว หากต้องการย้ายอีกครั้ง ให้เลือกปลายทางใหม่'};
  }
  select.value = requested;
  if (select.selectedIndex !== -1) return {current};

  const placeholder = new Option('เลือกปลายทางใหม่','',true,true);
  placeholder.disabled = true;
  select.prepend(placeholder);
  select.selectedIndex = 0;
  select.setCustomValidity('ปลายทางเดิมใช้ไม่ได้แล้ว กรุณาเลือกปลายทางใหม่');
  select.addEventListener('change', () => select.setCustomValidity(''), {once:true});
  return {current, notice:'ปลายทางจากร่างใช้ไม่ได้แล้ว กรุณาเลือกปลายทางใหม่'};
}
