import { entityImageSrc, imageEditor } from './entity-image';
import { planFields } from './plan-fields';
import type { AppState, Task } from './types';
import { assigneeChoices, esc, icon, priorityLabel } from './ui';

export type TaskDetailField = 'title' | 'startDate' | 'dueDate' | 'priority' | 'blocked'
  | 'assigneeIds' | 'projectId' | 'workflow' | 'cover';

export const taskDetailLabels: Record<TaskDetailField, string> = {
  title: 'ชื่องาน',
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
  if (field === 'assigneeIds') return !task.shared && task.canManageStructure !== false;
  return true;
}

export function taskAssigneeOptions(state: AppState, workspaceId: string, projectId: string | null, selected: string[]): string {
  const workspace = state.workspaces.find(item => item.id === workspaceId);
  const project = state.projects.find(item => item.id === projectId && item.workspaceId === workspaceId);
  const members = new Set(projectId && workspace?.type !== 'group' ? project?.memberIds : workspace?.memberIds);
  const people = state.people.filter(person => members.has(person.id));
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
        <div data-assignee-options>${taskAssigneeOptions(state, task.workspaceId, task.projectId, task.assigneeIds)}</div>
        ${group ? '<p class="form-help">ผู้ร่วมรับผิดชอบที่เลือกเพิ่มต้องตอบรับคำเชิญ</p>' : ''}</fieldset>`;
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
