import { copyTaskLink, copyTaskLinkButton, taskCardId } from './task-links';
import { avatar, canMoveAcrossBoardColumns, canReorderBoardCard, creationDestination, dateLabel, esc, icon, priorityLabel, projectColor, terminal, todayKey, waitingNotice } from './ui';
import { entityImageSrc } from './entity-image';
import { positionFieldPopover } from './dropdown';
import { bindBoardCardDrag, boardCardControls } from './board-card-drag';
import type { Person, Project, Task, Workspace } from './types';
import { boardMoveMembershipMessage, taskBoardColumn, taskBoardColumnIds, taskBoardColumnTitle, taskBoardDisplayOrder, type BoardColumn, type TaskBoard } from '../shared/task-board';
import { isDecisionStage, statusLabel, statusOrder, workflowSteps, type Plan, type Status } from '../shared/workflow';
import { requiresCompletedPredecessors } from '../shared/project-sequence';
import { participationTag, participationTagLabels } from '../shared/collaboration';

type View = 'list' | 'board' | 'calendar' | 'timeline' | 'gantt';
export type BoardCardMove = {
  taskId: string;
  sourceColumnId: string;
  expectedPosition: string | null;
  columnId: string;
  anchorId?: string;
  after: boolean;
};
export interface ViewContext {
  view: View;
  listMode: 'card' | 'list';
  flatList?: boolean;
  showSubtasks?: boolean;
  tasks: Task[];
  allTasks: Task[];
  workspaces: Workspace[];
  projects: Project[];
  people: Person[];
  defaultPlan: Plan;
  showProject: boolean;
  showWorkspace: boolean;
  onOpen: (id: string) => void;
  onDetails: (id: string) => void;
  canCreate?: boolean;
  saveDestination?: string;
  taskBoard?: TaskBoard;
  completionCard?: { task: Task; pending: boolean; complete?: () => void };
  boardTools?: HTMLElement;
  onRenameBoardColumn?: (id: string) => void;
  onDeleteBoardColumn?: (id: string) => void;
  onMoveBoardCard?: (id: string) => void;
  onMoveBoardColumnCards?: (columnId: string) => void;
  onMoveToFolder?: (id: string) => void;
  onMoveToProject?: (id: string) => void;
  onCopyTeamPlan?: (id: string) => void;
  onDeleteTask?: (id: string) => void;
  folderNames?: Map<string,string>;
  taskFolderIds?: Record<string,string | undefined>;
  onBoardChange?: (change: Record<string, unknown>) => Promise<void>;
  onPlaceBoardCard?: (move: BoardCardMove) => void;
  onBoardDragEnd?: () => void;
  onMoveMainCard: (id: string, status: Status) => void;
  onCreate: (initial: { dueDate?: string }) => void;
  onQuickCreate: (title: string, columnId?: string) => Promise<void>;
  quickCreateDraft?: (columnId?:string) => {title:string; saving:boolean; pending:boolean; expired:boolean} | undefined;
  onQuickCreateDraft?: (title:string, columnId?:string) => void;
  notify: (message: string) => void;
}
type ViewEnv = ReturnType<typeof scope>;
type TreeEntry = { task: Task; depth: number };
type CardProgress = { total: number; done: number; inDoneColumn: number; started: boolean };

const priorityRank = { low: 0, normal: 1, high: 2 };
const dayMs = 86400000;
const monthLabel = new Intl.DateTimeFormat('th-TH', { month: 'long', year: 'numeric' });
const longDay = new Intl.DateTimeFormat('th-TH', { dateStyle: 'full' });
const shortMonth = new Intl.DateTimeFormat('th-TH', { month: 'short' });
const weekDays = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
const collapsedGroups = new Set<string>();
let calendarMonth = startOfMonth(localDate(todayKey()));
let sortBy = '';
let sortDirection = 1;

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}
function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
function localDate(key: string) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}
function epochDay(key: string) {
  return Date.parse(key + 'T00:00:00Z') / dayMs;
}
function scope(ctx: ViewContext) {
  const projects = new Map(ctx.projects.map(p => [p.id, p]));
  const people = new Map(ctx.people.map(p => [p.id, p]));
  const workspaces = new Map((ctx.workspaces || []).map(w => [w.id, w]));
  const allTasks = ctx.allTasks || ctx.tasks;
  const parentTasks = ctx.showSubtasks ? new Map(allTasks.map(task => [task.id, task])) : undefined;
  const visibleBoardIds = ctx.taskBoard ? taskBoardColumnIds(ctx.taskBoard) : [];
  const boardDisplayOrder = ctx.taskBoard ? taskBoardDisplayOrder(ctx.taskBoard,visibleBoardIds) : [];
  return { ...ctx, projects, people, workspaces, allTasks, parentTasks, visibleBoardIds, boardDisplayOrder, today: todayKey() };
}
function workspaceName(task: Task, env: ViewEnv) {
  return env.showWorkspace ? env.workspaces.get(task.workspaceId)?.name || '' : '';
}
function workspaceRef(task: Task, env: ViewEnv) {
  const name = workspaceName(task, env);
  return name ? `<small class="mt-workspace-ref" title="${esc(name)}">${icon('layers', 11)}<span>${esc(name)}</span></small>` : '';
}
function projectTag(task: Task, env: ViewEnv) {
  const project = env.projects.get(task.projectId);
  return project ? `<span class="mt-tag" style="--project-color:${projectColor(project.color)}" title="${esc(project.name)}"><i></i><span>${esc(project.name)}</span></span>` : '<span class="mt-dash">—</span>';
}
function assigned(task: Task, env: ViewEnv) {
  return [...new Set([...(task.assigneeIds ?? []), ...(task.guestAssigneeIds ?? [])])].map(id => env.people.get(id)).filter(Boolean);
}
function avatarGroup(people: Person[], preview = false) {
  const emptyLabel = preview ? 'ยังไม่มีรายชื่อในบอร์ด' : 'ยังไม่ได้มอบหมาย';
  if (!people.length) return `<span class="mt-dash" aria-label="${emptyLabel}">—</span>`;
  const visible = people.slice(0, 3);
  const remaining = people.length - visible.length;
  const names = (preview ? visible : people).map(person => person.name);
  if (preview && remaining) names.push(`และอีก ${remaining} คน`);
  const label = esc((preview ? 'รายชื่อในบอร์ด · ' : '') + names.join(', '));
  return `<span class="mt-avatars" role="img" title="${label}" aria-label="${label}">${visible.map(person => avatar(person)).join('')}${remaining ? `<span class="mt-overflow">+${remaining}</span>` : ''}</span>`;
}
function avatars(task: Task, env: ViewEnv) {
  return avatarGroup(assigned(task, env));
}
function boardPeople(task:Task, env:ViewEnv) {
  const direct = new Set([...(task.assigneeIds ?? []),...(task.guestAssigneeIds ?? [])]);
  const project = task.workAccessRootId || task.shared ? undefined : env.projects.get(task.projectId);
  const projectResponsible = new Set([...(project?.assigneeIds ?? []),...(project?.guestAssigneeIds ?? [])]);
  const invited = new Set(task.guestContributorIds);
  const members = new Set(env.workspaces.get(task.workspaceId)?.memberIds);
  const ids = new Set([...direct,...(task.workParticipantIds ?? [])]);
  const people = [...ids].flatMap(id=>{
    const person = env.people.get(id);
    if (!person) return [];
    const tag = participationTag(direct.has(id) || projectResponsible.has(id),members.has(id),invited.has(id));
    if (!tag) return [];
    const scope = tag === 'contributor' ? ' · แก้ไขงานที่ได้รับเชิญ'
      : tag === 'responsible' && !direct.has(id) ? ' · ระดับโปรเจกต์' : '';
    return [{person,label:participationTagLabels[tag] + scope,tag}];
  });
  if (!people.length) return '';
  const rosterId = `mt-board-roster-${esc(task.id)}`;
  const count = `${people.length} คน`;
  return `<div class="mt-board-people">
    <span aria-hidden="true">${avatarGroup(people.map(({person})=>person),true)}</span>
    <button type="button" class="mt-board-roster-trigger" popovertarget="${rosterId}" aria-haspopup="dialog"
      aria-label="ดูรายชื่อ ${count} · ${esc(task.title)}" title="ดูรายชื่อ ${count}">ดู</button>
    <div class="mt-board-roster" id="${rosterId}" popover="auto" role="dialog" aria-labelledby="${rosterId}-title">
      <header><strong id="${rosterId}-title">รายชื่อในการ์ด · ${count}</strong>
        <button type="button" class="mt-icon-button" popovertarget="${rosterId}" popovertargetaction="hide"
          aria-label="ปิดรายชื่อ" autofocus>${icon('x',15)}</button></header>
      <template><ul>${people.map(({person,label,tag})=>`
        <li class="mt-board-person" data-participation-tag="${tag}">
          <span class="mt-board-person-avatar" aria-hidden="true">${avatar(person)}</span>
          <span><strong>${esc(person.name)}</strong><small>${esc(label)}</small></span>
        </li>`).join('')}</ul></template>
    </div>
  </div>`;
}
function statusStyle(status: Status) {
  return statusOrder.includes(status) ? status : 'todo';
}
function statusPill(status: Status) {
  return `<span class="mt-status mt-s-${statusStyle(status)}"><i></i>${esc(statusLabel[status] || status)}</span>`;
}
function priority(task: Task) {
  const value = Object.hasOwn(priorityRank, task.priority) ? task.priority : 'normal';
  return `<span class="mt-priority mt-p-${value}"><span class="mt-bars" aria-hidden="true"><i></i><i></i><i></i></span>${esc(priorityLabel[value])}</span>`;
}
function due(task: Task, env: ViewEnv) {
  if (!task.dueDate) return '<span class="mt-dash">—</span>';
  const overdue = task.dueDate < env.today && !terminal.has(task.status);
  return `<time class="mt-date${overdue ? ' mt-overdue' : ''}" datetime="${esc(task.dueDate)}" title="${esc(longDay.format(localDate(task.dueDate)))}">${dateLabel(task.dueDate)}${overdue ? '<span class="mt-sr"> เลยกำหนด</span>' : ''}</time>`;
}
function actionIcon(action: string, label: string, glyph: string) {
  return `<button type="button" class="mt-icon-button" data-action="${action}" aria-label="${esc(label)}" title="${esc(label)}">${icon(glyph, 15)}</button>`;
}
function taskTree(tasks: Task[]) {
  const ids = new Set(tasks.map(task => task.id));
  const roots: Task[] = [];
  const children = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parentId || !ids.has(task.parentId)) roots.push(task);
    else {
      if (!children.has(task.parentId)) children.set(task.parentId, []);
      children.get(task.parentId).push(task);
    }
  }
  return { roots, children };
}
function treeRows(roots: Task[], children: Map<string, Task[]>) {
  const rows: TreeEntry[] = [];
  const visited = new Set<string>();
  const stack = roots.map(task => ({ task, depth: 0 })).reverse();
  while (stack.length) {
    const item = stack.pop()!;
    if (visited.has(item.task.id)) continue;
    visited.add(item.task.id);
    rows.push(item);
    const descendants = children.get(item.task.id) || [];
    for (let i = descendants.length - 1; i >= 0; i--) {
      stack.push({ task: descendants[i], depth: item.depth + 1 });
    }
  }
  return rows;
}
function orderedTasks(env: ViewEnv) {
  if (!sortBy || (sortBy === 'project' && !env.showProject)) return env.tasks;
  function sortValue(task: Task): string | number {
    if (sortBy === 'project') return env.projects.get(task.projectId)?.name || '';
    if (sortBy === 'assignee') return assigned(task, env)[0]?.name || '';
    if (sortBy === 'priority') return priorityRank[task.priority] ?? 1;
    return sortBy === 'dueDate' ? task.dueDate || '' : task.title;
  }
  return [...env.tasks].sort((a, b) => {
    const x = sortValue(a), y = sortValue(b);
    return sortDirection * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'th'));
  });
}

function emptyList(env: ViewEnv) {
  return `<div class="mt-empty"><span class="mt-empty-icon">${icon('list', 24)}</span><p>ไม่มีงานในรายการนี้</p>
    ${env.canCreate === false ? '' : `<button type="button" class="mt-text-button" data-action="create">${icon('plus', 15)} เพิ่มงาน</button>`}</div>`;
}
function parentTaskRef(task: Task, env: ViewEnv) {
  if (!env.showSubtasks || !task.parentId) return '';
  const parent = env.parentTasks?.get(task.parentId);
  const actionLabel = parent?.boardOnly ? 'เปิดการ์ด' : 'เปิดงานหลัก';
  return `<small class="mt-task-parent">${icon('corner-down-right',13)}${parent
    ? `<span>${parent.boardOnly ? 'งานย่อยของการ์ด' : 'งานย่อยของ'}</span><button type="button" data-action="open-parent" data-id="${esc(parent.id)}" aria-label="${actionLabel} ${esc(parent.title)}" title="${esc(parent.title)}">${esc(parent.title)}</button>`
    : '<span>งานย่อย</span>'}</small>`;
}
function storyPointBadge(task: Task) {
  return task.storyPoints === undefined ? '' : `<span class="mt-story-points" title="${task.storyPoints} Story Points" aria-label="${task.storyPoints} Story Points">${icon('layers', 12)} ${task.storyPoints}</span>`;
}
function detailsButton(task: Task) {
  return `<button type="button" class="mt-task-details" data-action="task-details" data-id="${esc(task.id)}" aria-haspopup="dialog" aria-label="รายละเอียดงาน · ${esc(task.title)}">${icon('clipboard-list', 14)}รายละเอียด</button>`;
}
function taskName(task: Task, env: ViewEnv, showKey = true) {
  const id = esc(task.id), title = esc(task.title);
  const projectLabel = env.showProject ? projectTag(task, env) : '';
  return `<div class="mt-name-stack">${showKey ? `<div class="mt-list-reference">${taskCardId(task.id,task.taskKey)}${detailsButton(task)}</div>` : ''}<div class="mt-title-line"><button type="button" class="mt-title-button" data-action="open" data-id="${id}" title="เปิดบอร์ด · ${title}"><span>${title}</span></button>${task.blocked ? '<span class="mt-blocked" title="ติดปัญหา" aria-label="ติดปัญหา">!</span>' : ''}${storyPointBadge(task)}${task.commentCount > 0 ? `<span class="mt-comment-count">${icon('message-square', 12)} ${Number(task.commentCount)}</span>` : ''}</div>${parentTaskRef(task,env)}${workspaceRef(task, env)}${projectLabel ? `<span class="mt-mobile-meta">${projectLabel}</span>` : ''}${waitingNotice(task)}</div>`;
}
function listRow(task: Task, env: ViewEnv) {
  const id = esc(task.id);
  const projectLabel = env.showProject ? projectTag(task, env) : '';
  return `<tr class="mt-task-row" data-row="${id}">
    <td class="mt-task-cell"><div class="mt-task-name">${taskCover(task,'mt-list-cover')}${taskName(task,env)}${taskActions(task,env)}</div></td>
    ${projectLabel ? `<td class="mt-project-col">${projectLabel}</td>` : ''}<td class="mt-people-col">${avatars(task, env)}</td><td class="mt-due-col">${due(task, env)}</td><td class="mt-priority-col">${priority(task)}</td>
  </tr>`;
}
function taskActions(task: Task, env: ViewEnv) {
  const buttons = [copyTaskLinkButton(task.id)];
  if (env.onCopyTeamPlan && task.teamPlan && !task.shared && !task.workAccessRootId) {
    const label = esc('คัดลอกแผนไปพื้นที่ส่วนตัว · '+task.title);
    buttons.push(`<button type="button" class="mt-icon-button mt-folder-action" data-action="copy-team-plan" data-id="${esc(task.id)}" aria-label="${label}" title="${label}">${icon('copy',15)}</button>`);
  }
  if (env.onMoveToProject && !task.teamPlan && !task.parentId && !task.shared && task.canEdit !== false && task.canManageStructure !== false) {
    const label = esc('ย้ายงานเข้าโปรเจกต์ · '+task.title);
    buttons.push(`<button type="button" class="mt-icon-button mt-folder-action" data-action="move-to-project" data-id="${esc(task.id)}" aria-label="${label}" title="${label}">${icon('layers',15)}</button>`);
  }
  const teamFolders = env.projects.get(task.projectId)?.taskFolders;
  if (env.onMoveToFolder && (teamFolders ? !task.workAccessRootId || task.canEdit : !task.teamPlan)) {
    const label = esc('ย้ายงานเข้าโฟลเดอร์ · '+task.title);
    buttons.push(`<button type="button" class="mt-icon-button mt-folder-action" data-action="move-to-folder" data-id="${esc(task.id)}" aria-label="${label}" title="${label}">${icon('folder',15)}</button>`);
  }
  buttons.push(deleteTaskButton(task, env));
  return `<div class="mt-card-actions">${buttons.join('')}</div>`;
}
function deleteTaskButton(task: Task, env: ViewEnv) {
  if (!env.onDeleteTask || !task.canDelete) return '';
  const label = esc('ย้ายงานเข้าถังขยะ · '+task.title);
  return `<button type="button" class="mt-icon-button mt-folder-action mt-delete-action" data-action="delete-task" data-id="${esc(task.id)}" aria-label="${label}" title="${label}">${icon('trash-2',15)}</button>`;
}
function checklistProgress(task:Task) {
  const progress = task.checklistProgress;
  if (!progress?.total) return '';
  const {done,total} = progress;
  const percent = Math.floor(100*done/total);
  return `<span class="mt-checklist-progress">
    <span class="mt-checklist-progress-label"><span>เช็กลิสต์ · ${done}/${total}</span><strong>${percent}%</strong></span>
    <progress aria-label="เช็กลิสต์ที่ทำเสร็จ" value="${done}" max="${total}"></progress>
  </span>`;
}

function workHasStarted(status: Status) {
  return status === 'doing' || status === 'done' || status === 'rework' || status === 'mixed' || isDecisionStage(status);
}

function taskCard(task: Task, env: ViewEnv, participants: Person[], progress?: CardProgress) {
  const project = env.showProject && task.projectId ? projectTag(task, env) : '';
  const personalFolder = env.folderNames?.get(env.taskFolderIds?.[task.id]);
  const projectFolder = env.folderNames?.get(task.projectFolderId);
  const done = progress ? progress.inDoneColumn === progress.total : task.status === 'done';
  const started = progress?.started ?? workHasStarted(task.status);
  const phase = done ? 'done' : started ? 'doing' : 'todo';
  // The progress colour describes the children. Closing the parent is a separate action.
  const displayedStatus = task.status;
  const phaseLabel = done ? 'การ์ดอยู่คอลัมน์เสร็จสิ้นครบแล้ว' : started ? 'เริ่มทำการ์ดแล้ว' : 'ยังไม่เริ่มทำการ์ด';
  return `<article class="mt-card mt-list-card mt-s-${statusStyle(task.status)}${task.status === 'done' ? ' mt-finished-card' : ''}" data-row="${esc(task.id)}" data-progress-phase="${phase}">
    ${taskCover(task, 'mt-card-cover')}
    <div class="mt-list-card-title">
      <div class="mt-list-card-head">
        ${taskCardId(task.id,task.taskKey)}
        ${taskActions(task,env)}
      </div>
      ${taskName(task,env,false)}
      <div class="mt-list-card-project">${statusPill(displayedStatus)}${detailsButton(task)}${project}${projectFolder ? `<span class="mt-task-folder-tag" title="โฟลเดอร์โปรเจกต์">${icon('users',12)}${esc(projectFolder)}</span>` : ''}${personalFolder ? `<span class="mt-task-folder-tag" title="โฟลเดอร์ส่วนตัว">${icon('folder',12)}${esc(personalFolder)}</span>` : ''}</div>
    </div>
    ${task.description?.trim() ? `<p class="mt-list-card-description">${esc(task.description)}</p>` : ''}
    ${progress ? `<div class="mt-list-card-progress" title="${phaseLabel}">
      <div><span>การ์ดเสร็จแล้ว<span class="mt-sr"> · ${phaseLabel}</span></span><span>${progress.done}/${progress.total}</span></div>
      <progress aria-label="การ์ดเสร็จแล้ว" value="${progress.done}" max="${progress.total}"></progress>
    </div>` : ''}
    ${checklistProgress(task)}
    <div class="mt-list-card-foot">
      <div class="mt-list-card-meta">${task.dueDate ? `<span class="mt-list-card-due">${icon('calendar', 13)}${due(task, env)}</span>` : ''}${priority(task)}</div>
      ${avatarGroup(participants, true)}
    </div>
  </article>`;
}
function list(env: ViewEnv) {
  if (!env.tasks.length) return emptyList(env);
  const ordered = orderedTasks(env);
  const displayed = env.flatList || env.showSubtasks ? ordered : taskTree(ordered).roots;
  if (env.listMode === 'card') {
    const progress = new Map<string,CardProgress>();
    const projectWork = env.allTasks;
    const {children} = taskTree(projectWork);
    const workById = new Map(projectWork.map(task=>[task.id,task]));
    for (const task of projectWork) {
      const parent = workById.get(task.parentId);
      if (!parent || parent.boardOnly) continue;
      const count = progress.get(task.parentId) ?? {total:0,done:0,inDoneColumn:0,started:false};
      const placement = task.boardPlacement?.column;
      // A card with its own subtasks can change columns independently of its workflow status.
      const boardStatus = placement === 'todo' || placement === 'doing' || placement === 'done' ? placement : task.status;
      count.total++;
      if (task.status==='done') count.done++;
      if (boardStatus === 'done') count.inDoneColumn++;
      count.started ||= workHasStarted(boardStatus);
      progress.set(task.parentId,count);
    }
    const cards = statusOrder.flatMap(status=>displayed.filter(task=>task.status===status));
    return `<div class="mt-task-grid">${cards.map(task => {
      const ids = new Set<string>();
      for (const {task: work} of treeRows([task], children)) {
        for (const id of [...work.assigneeIds, ...(work.guestAssigneeIds ?? []), ...(work.workParticipantIds ?? [])]) ids.add(id);
      }
      const participants = [...ids].map(id => env.people.get(id)).filter(Boolean);
      const done = Number(task.status === 'done');
      const completion = progress.get(task.id) ?? (!task.boardOnly
        ? {total:1,done,inDoneColumn:done,started:workHasStarted(task.status)} : undefined);
      return taskCard(task,env,participants,completion);
    }).join('')}</div>`;
  }
  const headers = [
    ['title', 'ชื่องาน', 'mt-task-col'],
    ...(env.showProject ? [['project', 'โปรเจกต์', 'mt-project-col']] : []),
    ['assignee', 'ผู้รับผิดชอบ', 'mt-people-col'], ['dueDate', 'กำหนดส่ง', 'mt-due-col'],
    ['priority', 'ความสำคัญ', 'mt-priority-col']
  ];
  const head = headers.map(([key, label, cls]) => `<th scope="col" class="${cls}"${sortBy === key ? ` aria-sort="${sortDirection === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="mt-sort" data-action="sort" data-key="${key}" aria-label="เรียงตาม${label}">${label}${sortBy === key ? `<span aria-hidden="true">${sortDirection === 1 ? '↑' : '↓'}</span>` : ''}</button></th>`).join('');
  const bands = statusOrder.map(status => {
    const group = displayed.filter(task => task.status === status);
    if (!group.length) return '';
    const folded = collapsedGroups.has(status);
    const groupLine = `<div class="mt-group-line"><button type="button" class="mt-group-toggle" data-action="group" data-status="${status}" aria-expanded="${!folded}">${icon(folded ? 'chevron-right' : 'chevron-down', 14)}${statusPill(status)}<span class="mt-group-count">${group.length}</span></button>${status === 'todo' ? actionIcon('create', 'เพิ่มงานรอดำเนินการ', 'plus') : ''}</div>`;
    const rows = folded ? '' : group.map(task=>listRow(task,env)).join('');
    return `<tbody><tr class="mt-group-row mt-s-${status}"><th colspan="${headers.length}" scope="rowgroup">${groupLine}</th></tr>${rows}</tbody>`;
  }).join('');
  return `<div class="mt-table-wrap"><table class="mt-table"><thead><tr>${head}</tr></thead>${bands}</table></div>`;
}

function taskCover(task:Task,cssClass:string) {
  const src = entityImageSrc('tasks',task.id,task.imageUrl);
  return src ? `<img class="${cssClass}" src="${esc(src)}" alt="" loading="lazy" draggable="false">` : '';
}

function boardColumns(env: ViewEnv) {
  const visible = new Set<Status>(['cancelled', 'closed']);
  function includePlan(plan: Plan) {
    const steps = workflowSteps(plan.workflow, plan.requiresTest);
    for (const step of steps) visible.add(step);
    if (steps.some(isDecisionStage)) visible.add('rework');
  }
  includePlan(env.defaultPlan);
  for (const task of env.allTasks) {
    includePlan(task);
    visible.add(task.status);
  }
  return statusOrder.filter(status => visible.has(status));
}
function board(env: ViewEnv) {
  const visible: BoardColumn[] = env.taskBoard
    ? env.boardDisplayOrder.map(id => ({id,title:taskBoardColumnTitle(env.taskBoard,id) ?? id}))
    : boardColumns(env).map(id => ({id,title:statusLabel[id]}));
  const canReorder = Boolean(env.onBoardChange) && visible.length > 1;
  return `<div class="mt-board${env.taskBoard ? ' mt-subtask-board' : ''}"${env.taskBoard ? ' id="task-board-columns"' : ''} role="region" aria-label="คอลัมน์บอร์ดงาน" tabindex="0">${visible.map((column,index) => {
    const {id,title} = column;
    const tasks = env.tasks.filter(task => cardColumn(task, env) === id)
      .sort((a,b) => (env.taskBoard ? a.boardPlacement?.rank ?? Infinity : 0) - (env.taskBoard ? b.boardPlacement?.rank ?? Infinity : 0));
    const completion = env.completionCard;
    const showCompletion = completion && taskBoardColumn({status:completion.task.status},env.visibleBoardIds) === id;
    const isCustom = !Object.hasOwn(statusLabel,id);
    const columnId = env.taskBoard && id !== 'todo' ? id : undefined;
    const draft = env.quickCreateDraft?.(columnId);
    const canQuickCreate = env.canCreate !== false && (env.taskBoard || id === 'todo');
    const formId = `mt-quick-create-${esc(id)}`;
    const addLabel = env.taskBoard ? 'เพิ่มการ์ด' : 'เพิ่มงาน';
    const titleLabel = env.taskBoard ? 'ชื่อการ์ด' : 'ชื่องาน';
    const canMoveColumnCards = visible.length > 1 && Boolean(env.onMoveBoardColumnCards) && tasks.some(canMoveAcrossBoardColumns);
    return `<section class="mt-column mt-s-${isCustom ? 'todo' : id}" data-lane="${id}">
      <header class="mt-column-head">${canReorder ? `<span class="mt-column-grip" data-column-drag="${esc(id)}" aria-hidden="true" title="ลากเพื่อจัดลำดับคอลัมน์">${icon('grip-vertical',16)}</span>` : ''}
        <span class="mt-status"><i></i>${esc(title)}</span><span class="mt-group-count">${tasks.length + Number(Boolean(showCompletion))}</span>
        <div class="mt-column-actions">
          ${canQuickCreate ? `<button type="button" class="mt-icon-button mt-column-add-trigger" data-action="quick-create"
            aria-controls="${formId}" aria-expanded="${Boolean(draft)}" aria-label="${addLabel} · ${esc(title)}" title="${addLabel}">${icon('plus',16)}</button>` : ''}
          ${env.onRenameBoardColumn || canMoveColumnCards || canReorder ? columnMenu(column,Boolean(env.onRenameBoardColumn),
            visible.length > 1 && Boolean(env.onDeleteBoardColumn),canMoveColumnCards,canReorder && index > 0,
            canReorder && index < visible.length - 1) : ''}
        </div>
      </header>
      ${canQuickCreate ? `<form id="${formId}" class="mt-board-add" data-board-create${columnId ? ` data-column-id="${esc(columnId)}"` : ''}${draft ? '' : ' hidden'}>
        ${env.saveDestination ? creationDestination(env.saveDestination) : ''}<input name="title" aria-label="${titleLabel}" placeholder="${titleLabel}" maxlength="200" value="${esc(draft?.title ?? '')}" required${draft?.saving || draft?.pending ? ' readonly' : ''}>
          <button type="submit" class="primary"${draft?.saving || draft?.expired ? ' disabled' : ''}>${draft?.pending ? 'ลองส่งคำขอเดิม' : 'เพิ่ม'}</button>
      </form>` : ''}
      <div class="mt-card-list">${showCompletion ? completionBoardCard(completion,env.visibleBoardIds.includes('done')) : ''}${tasks.map(task => boardCard(task, env)).join('')}</div>
    </section>`;
  }).join('')}</div>`;
}

function columnEditor() {
  return `<details class="mt-column-editor">
    <summary data-add-board-column aria-label="เพิ่มคอลัมน์" title="เพิ่มคอลัมน์">${icon('plus',15)}<span>เพิ่มคอลัมน์</span></summary>
    <form data-board-create data-column-action="add">
      <input name="title" aria-label="ชื่อคอลัมน์" placeholder="ชื่อคอลัมน์" maxlength="80" required>
      <div class="mt-column-editor-actions">
        <button type="submit" class="primary">เพิ่ม</button>
      </div>
    </form>
  </details>`;
}

function columnMenu(column: BoardColumn, canRename: boolean, canDelete: boolean, canMoveCards: boolean, canMoveLeft: boolean, canMoveRight: boolean) {
  const id = esc(column.id), title = esc(column.title), menuId = `mt-column-menu-${id}`;
  return `<button type="button" class="mt-icon-button mt-column-menu-trigger" data-column-menu-trigger="${id}"
      popovertarget="${menuId}" aria-label="ตัวเลือกคอลัมน์ ${title}" title="ตัวเลือกคอลัมน์">${icon('ellipsis',18)}</button>
    <div class="mt-column-menu" id="${menuId}" popover="auto" role="group" aria-label="ตัวเลือกคอลัมน์ ${title}">
      ${canRename ? `<button type="button" data-action="rename-board-column" data-id="${id}">${icon('pencil',15)}เปลี่ยนชื่อคอลัมน์</button>` : ''}
      ${canMoveLeft ? `<button type="button" data-action="move-column-left" data-id="${id}">${icon('arrow-left',15)}เลื่อนคอลัมน์ไปซ้าย</button>` : ''}
      ${canMoveRight ? `<button type="button" data-action="move-column-right" data-id="${id}">${icon('arrow-right',15)}เลื่อนคอลัมน์ไปขวา</button>` : ''}
      ${canMoveCards ? `<button type="button" data-action="move-board-column-cards" data-id="${id}">${icon('arrow-left-right',15)}ย้ายงานจากคอลัมน์</button>` : ''}
      ${canDelete ? `<button type="button" class="danger" data-action="delete-board-column" data-id="${id}">${icon('trash-2',15)}ลบคอลัมน์</button>` : ''}
    </div>`;
}

function cardColumn(task: Task, env: ViewEnv) {
  return env.taskBoard ? taskBoardColumn(task,env.visibleBoardIds) : task.status;
}

function completionBoardCard({task,pending,complete}: NonNullable<ViewContext['completionCard']>, doneVisible: boolean) {
  const dragId = complete && doneVisible && !pending ? esc(task.id) : '';
  return `<article class="mt-card mt-board-completion-card" data-board-completion-card${dragId ? ` data-board-drag-card="${dragId}"` : ''}>
    <div class="mt-card-tags">${icon('circle-check-big',16)}<span>การ์ดพิเศษ</span>${statusPill(task.status)}</div>
    <strong>${esc(task.title)}</strong>
    ${complete || pending ? `<div class="mt-board-completion-actions">
      <button type="button" class="secondary" data-action="complete-empty-board"${pending ? ' disabled' : ''}>${pending ? 'กำลังบันทึก…' : 'ทำเครื่องหมายว่าเสร็จ'}</button>
      ${dragId ? `<span class="mt-touch-grip" data-touch-drag="${dragId}" aria-hidden="true">${icon('grip-vertical',19)}</span>` : ''}
    </div>` : ''}
  </article>`;
}

function boardCard(task: Task, env: ViewEnv) {
  const id = esc(task.id), title = esc(task.title);
  const canMoveAcross = canMoveAcrossBoardColumns(task);
  const canPlace = env.taskBoard ? Boolean(env.onPlaceBoardCard && (canReorderBoardCard(task) || canMoveAcross))
    : !task.boardOnly && !task.shared && canMoveAcross;
  const membershipNotice = task.boardMoveBlockedByMembership && (task.canChangeStatus ?? task.canEdit)
    && (env.taskBoard ? env.onMoveBoardCard && env.visibleBoardIds.length > 1 : !task.boardOnly);
  const people = boardPeople(task,env);
  return `<article class="mt-card mt-board-card" data-board-card="${id}"${canPlace ? ` data-board-drag-card="${id}"` : ''}>
    <button type="button" class="mt-board-open" title="ดับเบิลคลิกเพื่อดูรายละเอียด · ${title}" aria-haspopup="dialog"${membershipNotice ? ` aria-describedby="mt-move-membership-${id}"` : ''} data-action="board-open" data-id="${id}">
      ${taskCover(task,'mt-card-cover')}<span class="mt-card-tags">${env.showProject && task.projectId ? projectTag(task, env) : ''}${priority(task)}</span>
      <span><strong>${title}${task.blocked ? ' <span class="mt-blocked" title="ติดปัญหา">!</span>' : ''}</strong>${workspaceRef(task, env)}</span>
      ${checklistProgress(task)}
    </button>
    ${people || task.dueDate ? `<div class="mt-card-foot">${people}${task.dueDate ? `<span>${icon('calendar', 13)}${due(task, env)}</span>` : ''}</div>` : ''}
    ${waitingNotice(task)}
    ${membershipNotice ? `<p class="form-help task-dependency" id="mt-move-membership-${id}">${icon('lock-keyhole',14)} ${boardMoveMembershipMessage}</p>` : ''}
    <div class="mt-board-reference">${taskCardId(task.id,task.taskKey)}${detailsButton(task)}${storyPointBadge(task)}
      <span class="mt-board-actions">${copyTaskLinkButton(task.id)}
        ${canMoveAcross && env.taskBoard && env.onMoveBoardCard && env.visibleBoardIds.length > 1 ? `<button type="button" class="mt-icon-button mt-board-move" data-action="move-board-card" data-id="${id}" aria-label="ย้ายงานไปคอลัมน์อื่น · ${title}" title="ย้ายไปคอลัมน์อื่น">${icon('arrow-left-right', 15)}</button>` : ''}
        ${env.taskBoard ? deleteTaskButton(task, env) : ''}
        ${canPlace && env.taskBoard ? `<span class="mt-touch-grip" data-touch-drag="${id}" title="${canMoveAcross ? 'ลากเพื่อย้ายงาน' : 'ลากเพื่อจัดลำดับในคอลัมน์'}">${icon('grip-vertical',19)}</span>` : ''}
      </span>
    </div>
  </article>`;
}

function taskEvent(task: Task, env: ViewEnv) {
  const workspace = workspaceName(task, env);
  const title = [task.title, statusLabel[task.status], workspace].filter(Boolean).join(' · ');
  return `<button type="button" class="mt-event mt-s-${statusStyle(task.status)}" data-action="open" data-id="${esc(task.id)}" title="${esc(title)}"><i></i><span>${esc(task.title)}${workspaceRef(task, env)}</span></button>`;
}
function unscheduled(tasks: Task[], env: ViewEnv) {
  return tasks.length ? `<section class="mt-unscheduled"><h3>ยังไม่ระบุวันที่ <span class="mt-group-count">${tasks.length}</span></h3><div>${tasks.map(task => taskEvent(task, env)).join('')}</div></section>` : '';
}
function calendar(env: ViewEnv) {
  const today = env.today;
  const year = calendarMonth.getFullYear(), month = calendarMonth.getMonth();
  const offset = (calendarMonth.getDay() + 6) % 7;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const cellCount = Math.ceil((offset + lastDay) / 7) * 7;
  const events = new Map<string, Task[]>();
  const undated: Task[] = [];
  for (const task of env.tasks) {
    const key = task.dueDate || task.startDate;
    if (!key) { undated.push(task); continue; }
    if (!events.has(key)) events.set(key, []);
    events.get(key).push(task);
  }
  const cells = Array.from({ length: cellCount }, (_, i) => {
    const date = new Date(year, month, i + 1 - offset), key = dateKey(date);
    const tasks = events.get(key) || [];
    const dayNumber = env.canCreate === false ? `<span class="mt-day-number">${date.getDate()}</span>`
      : `<button type="button" class="mt-day-number" data-action="create" data-date="${key}" aria-label="เพิ่มงาน ${esc(longDay.format(date))}">${date.getDate()}</button>`;
    return `<div class="mt-day${date.getMonth() !== month ? ' mt-off-month' : ''}${key === today ? ' mt-today' : ''}">${dayNumber}${tasks.slice(0, 3).map(t => taskEvent(t, env)).join('')}${tasks.length > 3 ? `<details><summary>อีก ${tasks.length - 3} งาน</summary>${tasks.slice(3).map(t => taskEvent(t, env)).join('')}</details>` : ''}</div>`;
  }).join('');
  return `<section class="mt-calendar"><header class="mt-view-head"><h3>${esc(monthLabel.format(calendarMonth))}</h3><div class="mt-month-nav">${actionIcon('prev-month', 'เดือนก่อนหน้า', 'chevron-left')}<button type="button" class="mt-today-btn" data-action="this-month">วันนี้</button>${actionIcon('next-month', 'เดือนถัดไป', 'chevron-right')}</div></header><div class="mt-cal-scroll" role="region" aria-label="ตารางปฏิทินงาน" tabindex="0"><div class="mt-cal-grid">${weekDays.map(day => `<span class="mt-week-day">${day}</span>`).join('')}${cells}</div></div></section>${unscheduled(undated, env)}`;
}

function timeline(env: ViewEnv) {
  if (!env.tasks.length) return emptyList(env);
  const dates = new Map<string, Task[]>(), undated: Task[] = [];
  for (const task of env.tasks) {
    const start = task.startDate || task.dueDate;
    if (!start) { undated.push(task); continue; }
    if (!dates.has(start)) dates.set(start, []);
    dates.get(start).push(task);
  }
  return `<div class="mt-timeline">${[...dates.keys()].sort().map(key => {
    const date = localDate(key);
    return `<section class="mt-time-group"><div class="mt-time-stamp"><strong>${date.getDate()}</strong><span>${esc(shortMonth.format(date))}</span></div><div class="mt-time-track">${dates.get(key).map(task => `<button type="button" data-action="open" data-id="${esc(task.id)}" class="mt-time-task mt-s-${statusStyle(task.status)}"><span class="mt-time-details"><strong>${esc(task.title)}</strong><span>${env.showProject && task.projectId ? projectTag(task, env) : ''}${statusPill(task.status)}${workspaceRef(task, env)}</span></span><span class="mt-time-range">${icon('calendar', 14)} ${dateLabel(key)}${task.dueDate && task.dueDate !== key ? ' – ' + dateLabel(task.dueDate) : ''}</span></button>`).join('')}</div></section>`;
  }).join('')}</div>${unscheduled(undated, env)}`;
}
function gantt(env: ViewEnv) {
  if (!env.tasks.length) return emptyList(env);
  const dated = env.tasks.filter(task => task.startDate || task.dueDate);
  if (!dated.length) return unscheduled(env.tasks, env);
  let first = Infinity, last = -Infinity;
  for (const task of dated) {
    first = Math.min(first, epochDay(task.startDate || task.dueDate));
    last = Math.max(last, epochDay(task.dueDate || task.startDate));
  }
  const length = Math.max(7, last - first + 1);
  const tickCount = Math.min(7, length);
  const today = (epochDay(env.today) - first + 0.5) * 100 / length;
  const ticks = Array.from({ length: tickCount }, (_, i) => {
    const index = first + Math.floor(i * length / tickCount);
    const key = new Date(index * dayMs).toISOString().slice(0, 10);
    const text = length > 366 ? localDate(key).toLocaleDateString('th-TH', { month: 'short', year: '2-digit' }) : dateLabel(key);
    return `<span>${esc(text)}</span>`;
  }).join('');
  const { roots, children } = taskTree(env.tasks);
  const rows = treeRows(roots, children).map(({ task, depth }) => {
    const start = task.startDate || task.dueDate, end = task.dueDate || task.startDate;
    let bar = '<span class="mt-undated-bar">ยังไม่ระบุวันที่</span>';
    if (start) {
      const left = (epochDay(start) - first) * 100 / length;
      const width = Math.max(1, epochDay(end) - epochDay(start) + 1) * 100 / length;
      const title = `${task.title} · ${statusLabel[task.status]} · ${dateLabel(start)} – ${dateLabel(end)}`;
      bar = `<button type="button" class="mt-bar mt-s-${statusStyle(task.status)}" data-action="open" data-id="${esc(task.id)}" style="left:${left}%;width:${width}%" aria-label="${esc(title)}" title="${esc(title)}"><span>${esc(statusLabel[task.status])}</span></button>`;
    }
    return `<div class="mt-gantt-name"><button type="button" data-action="open" data-id="${esc(task.id)}" style="--depth:${Math.min(depth, 5)}" title="${esc(task.title)}">${depth ? '<span class="mt-indent-mark" aria-hidden="true">↳</span>' : ''}${esc(task.title)}${workspaceRef(task, env)}</button></div><div class="mt-lane">${bar}</div>`;
  }).join('');
  return `<div class="mt-gantt-scroll" role="region" aria-label="แผนภูมิช่วงเวลางาน" tabindex="0"><div class="mt-gantt" style="--ticks:${tickCount};--today:${today}%;--today-opacity:${today >= 0 && today <= 100 ? 1 : 0}"><div class="mt-gantt-head">ชื่องาน</div><div class="mt-axis">${ticks}</div>${rows}</div></div>`;
}

const views = { list, board, calendar, timeline, gantt };

function canMoveMainCard(task: Task, target: Status) {
  return !task.boardOnly && !task.shared && canMoveAcrossBoardColumns(task)
    && target !== task.status && target !== 'mixed' && statusOrder.includes(target)
    && !(target === 'done' && task.hasUnfinishedSubtasks)
    && !(task.waitingFor?.length && requiresCompletedPredecessors(target,task.status));
}
function canPlaceBoardCard(task: Task, target: Status, env: ViewEnv) {
  if (!env.visibleBoardIds.includes(target)) return false;
  if (env.completionCard?.task === task) return target === 'done' && Boolean(env.completionCard.complete);
  if (target === cardColumn(task,env)) return canReorderBoardCard(task);
  const targetStatus = statusOrder.find(status=>status === target);
  return canMoveAcrossBoardColumns(task) && !(targetStatus === 'done' && task.hasUnfinishedSubtasks)
    && !(task.waitingFor?.length && requiresCompletedPredecessors(targetStatus,task.status));
}
function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(selector) : null;
}
export const quickCreateTitleSelector = '[data-board-create]:not([data-column-action]) input[name="title"]';

export function setBoardQuickCreateOpen(form: HTMLFormElement, open: boolean) {
  form.hidden = !open;
  form.closest('.mt-column')?.querySelector('[data-action="quick-create"]')?.setAttribute('aria-expanded',String(open));
}

let disposeBoardCardDrag:(()=>void) | undefined;
export function clearBoardCardDrag() {
  disposeBoardCardDrag?.();
  disposeBoardCardDrag = undefined;
}

export function renderViews(container: HTMLElement, ctx: ViewContext) {
  clearBoardCardDrag();
  const env = scope(ctx);
  container.innerHTML = `<div class="mt-view">${(views[ctx.view] || list)(env)}</div>`;
  const tools = ctx.boardTools;
  if (tools) {
    if (ctx.view === 'board' && ctx.onBoardChange) {
      if (!tools.firstElementChild) tools.innerHTML = columnEditor();
    } else tools.replaceChildren();
  }
  const board = container.querySelector<HTMLElement>('.mt-board');
  let reordering = false;
  async function moveColumn(columnId: string, targetColumnId: string | undefined) {
    if (!ctx.onBoardChange || reordering || !targetColumnId || columnId === targetColumnId) return;
    reordering = true;
    board.setAttribute('aria-busy','true');
    try {
      await ctx.onBoardChange({action:'reorder',columnId,targetColumnId,expectedOrder:env.boardDisplayOrder});
    } catch (error) {
      ctx.notify(error.message);
    } finally {
      reordering = false;
      board.removeAttribute('aria-busy');
    }
  }
  if (!CSS.supports('position-area', 'block-end span-inline-start')) {
    for (const menu of container.querySelectorAll<HTMLElement>('.mt-column-menu')) {
      const trigger = menu.previousElementSibling as HTMLButtonElement;
      menu.ontoggle = () => {
        if (menu.matches(':popover-open')) positionFieldPopover(trigger, menu, 170, 240);
      };
    }
  }
  for (const roster of container.querySelectorAll<HTMLElement>('.mt-board-roster')) {
    const trigger = roster.previousElementSibling as HTMLButtonElement;
    roster.onbeforetoggle = event => {
      if (event.newState !== 'open') return;
      const content = roster.querySelector('template');
      if (content) content.replaceWith(content.content);
    };
    roster.ontoggle = () => {
      if (roster.matches(':popover-open')) positionFieldPopover(trigger,roster,224,340);
    };
  }
  function refresh(button: HTMLElement) {
    renderViews(container, ctx);
    const target = Array.from(container.querySelectorAll<HTMLElement>('[data-action]')).find(el =>
      el.dataset.action === button.dataset.action && el.dataset.id === button.dataset.id &&
      el.dataset.key === button.dataset.key && el.dataset.status === button.dataset.status);
    target?.focus({ preventScroll: true });
  }
  container.ondblclick = event => {
    const card = closest(event.target,'[data-board-card]');
    if (!card || closest(event.target,boardCardControls) || closest(event.target,'[data-touch-drag]')) return;
    ctx.onOpen(card.dataset.boardCard);
  };
  container.onclick = event => {
    const touch = event instanceof PointerEvent && event.pointerType === 'touch';
    const button = closest(event.target, '[data-action]');
    if (!button) {
      if (closest(event.target, 'button, a, input, select, textarea, [popover], [data-touch-drag]')) return;
      const row = closest(event.target,touch ? '[data-row], [data-board-card]' : '[data-row]');
      if (row) ctx.onOpen(row.dataset.row ?? row.dataset.boardCard);
      return;
    }
    const { action, id, key, status, date } = button.dataset;
    event.stopPropagation();
    const columnMenu = button.closest<HTMLElement>('.mt-column-menu');
    if (columnMenu) {
      columnMenu.hidePopover();
      (columnMenu.previousElementSibling as HTMLButtonElement).focus({ preventScroll: true });
    }
    switch (action) {
      case 'complete-empty-board': ctx.completionCard?.complete?.(); return;
      case 'board-open':
        if (event.detail === 0 || touch) ctx.onOpen(id);
        return;
      case 'open-parent':
      case 'open': ctx.onOpen(id); return;
      case 'task-details': ctx.onDetails(id); return;
      case 'copy-task-link': void copyTaskLink(id, ctx.notify); return;
      case 'move-to-folder': ctx.onMoveToFolder?.(id); return;
      case 'move-to-project': ctx.onMoveToProject?.(id); return;
      case 'copy-team-plan': ctx.onCopyTeamPlan?.(id); return;
      case 'delete-task': ctx.onDeleteTask?.(id); return;
      case 'rename-board-column': ctx.onRenameBoardColumn?.(id); return;
      case 'delete-board-column': ctx.onDeleteBoardColumn?.(id); return;
      case 'move-column-left':
      case 'move-column-right': {
        const position = env.boardDisplayOrder.indexOf(id);
        void moveColumn(id,env.boardDisplayOrder[position + (action === 'move-column-left' ? -1 : 1)]);
        return;
      }
      case 'move-board-card': ctx.onMoveBoardCard?.(id); return;
      case 'move-board-column-cards': ctx.onMoveBoardColumnCards?.(id); return;
      case 'quick-create': {
        const form = button.closest('.mt-column')?.querySelector<HTMLFormElement>('.mt-board-add');
        if (!form) return;
        const open = form.hidden;
        setBoardQuickCreateOpen(form,open);
        if (open) form.querySelector<HTMLInputElement>(quickCreateTitleSelector)?.focus({preventScroll:true});
        return;
      }
      case 'create': ctx.onCreate(date ? { dueDate: date } : {}); return;
      case 'group':
        if (collapsedGroups.has(status)) collapsedGroups.delete(status); else collapsedGroups.add(status);
        break;
      case 'sort':
        sortDirection = sortBy === key ? -sortDirection : 1;
        sortBy = key;
        break;
      case 'this-month': calendarMonth = startOfMonth(localDate(todayKey())); break;
      case 'prev-month':
      case 'next-month':
        calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + (action === 'prev-month' ? -1 : 1), 1);
        break;
      default: return;
    }
    refresh(button);
  };
  function moveCard(task: Task, target: Status, anchorId?:string, after = false) {
    if (ctx.taskBoard) {
      if (anchorId === task.id || !canPlaceBoardCard(task,target,env)) return;
      if (ctx.completionCard?.task === task) { ctx.completionCard.complete?.(); return; }
      ctx.onPlaceBoardCard?.({taskId:task.id,sourceColumnId:cardColumn(task,env),columnId:target,
        expectedPosition:task.boardPositionRevision ?? null,anchorId,after});
      return;
    }
    if (canMoveMainCard(task,target)) ctx.onMoveMainCard(task.id,target);
  }
  const submitBoardForm = async (event: SubmitEvent) => {
    const form = closest(event.target, '[data-board-create]') as HTMLFormElement | null;
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector<HTMLInputElement>('input')!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    if (submit.disabled) return;
    const title = input.value.trim();
    if (!title) {
      input.focus();
      ctx.notify(form.dataset.columnAction ? 'กรุณากรอกชื่อคอลัมน์' : 'กรุณากรอกชื่องาน');
      return;
    }
    submit.disabled = true;
    input.readOnly = true;
    try {
      if (form.dataset.columnAction) {
        await ctx.onBoardChange({action:form.dataset.columnAction,columnId:form.dataset.columnId,title});
        form.reset();
      } else {
        await ctx.onQuickCreate(title,form.dataset.columnId);
      }
    } catch (error) {
      ctx.notify(error.message);
    } finally {
      submit.disabled = false;
      input.readOnly = false;
    }
  };
  container.onsubmit = submitBoardForm;
  if (tools) tools.onsubmit = submitBoardForm;
  container.oninput = event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches(quickCreateTitleSelector)) return;
    ctx.onQuickCreateDraft?.(input.value,input.form.dataset.columnId);
  };
  function draggableTask(id: string | undefined) {
    if (!id) return undefined;
    const completion = ctx.completionCard?.task;
    return completion?.id === id ? completion : ctx.tasks.find(task => task.id === id);
  }
  if (!board) return;
  if (board.querySelector('[data-board-drag-card]')) {
    disposeBoardCardDrag = bindBoardCardDrag(board,{
      canPlace(id,column) {
        const task = draggableTask(id);
        return Boolean(task && (ctx.taskBoard ? canPlaceBoardCard(task,column as Status,env) : canMoveMainCard(task,column as Status)));
      },
      place(id,column,anchorId,after) {
        const task = draggableTask(id);
        if (task) moveCard(task,column as Status,anchorId,after);
      },
      cancel() {
        const scroll = board.scrollLeft;
        renderViews(container,ctx);
        container.querySelector('.mt-board')?.scrollTo({left:scroll});
        ctx.onBoardDragEnd?.();
      },
      ended:ctx.onBoardDragEnd,
    });
  }
  if (!ctx.onBoardChange) return;
  const highlights = ['mt-column-before', 'mt-column-after'];
  function clearDrop() { board.querySelectorAll('.mt-column-before,.mt-column-after').forEach(lane=>lane.classList.remove(...highlights)); }
  board.onpointerdown = event => {
    const grip = closest(event.target,'[data-column-drag]');
    if (!grip || !event.isPrimary || event.button !== 0 || reordering || board.hasAttribute('data-board-dragging')) return;
    const columnId = grip.dataset.columnDrag;
    event.preventDefault();
    const pointerId = event.pointerId;
    const origin = closest(grip,'[data-lane]');
    const startX = event.clientX, startY = event.clientY;
    let x = startX, y = startY;
    let preview: HTMLElement | undefined;
    let frame = 0;
    const listeners = new AbortController();
    grip.setPointerCapture(pointerId);
    function hitTest() {
      const hit = document.elementFromPoint(x,y);
      const lane = closest(hit,'[data-lane]');
      if (!lane || !board.contains(lane) || lane === origin) return;
      return {lane,after:env.boardDisplayOrder.indexOf(columnId) < env.boardDisplayOrder.indexOf(lane.dataset.lane)};
    }
    function paint() {
      if (!board.isConnected) { finish(); return; }
      const rect = board.getBoundingClientRect();
      const left = Math.max(0,rect.left), right = Math.min(innerWidth,rect.right);
      const edge = Math.min(56,(right-left)/4);
      if (y >= rect.top-24 && y <= rect.bottom+24) {
        if (x < left+edge) board.scrollLeft -= Math.min(18,(left+edge-x)/3);
        if (x > right-edge) board.scrollLeft += Math.min(18,(x-right+edge)/3);
      }
      preview.style.transform = `translate(${Math.min(x+12,innerWidth-preview.offsetWidth-8)}px,${Math.max(4,y-preview.offsetHeight-12)}px)`;
      clearDrop();
      const hit = hitTest();
      if (hit) hit.lane.classList.add(hit.after ? 'mt-column-after' : 'mt-column-before');
      frame = requestAnimationFrame(paint);
    }
    function finish(event?:PointerEvent) {
      if (event && event.pointerId !== pointerId) return;
      if (event) { x = event.clientX; y = event.clientY; }
      const hit = preview && event?.type==='pointerup' ? hitTest() : undefined;
      listeners.abort();
      cancelAnimationFrame(frame);
      preview?.remove();
      origin.classList.remove('mt-touch-origin');
      board.classList.remove('mt-touch-moving');
      clearDrop();
      queueMicrotask(() => ctx.onBoardDragEnd?.());
      if (hit) void moveColumn(columnId,hit.lane.dataset.lane);
    }
    grip.addEventListener('pointermove',move=>{
      if (move.pointerId !== pointerId) return;
      x = move.clientX;
      y = move.clientY;
      if (preview || Math.hypot(x-startX,y-startY)<6) return;
      preview = document.createElement('div');
      preview.className = 'mt-touch-preview';
      preview.setAttribute('aria-hidden','true');
      preview.textContent = taskBoardColumnTitle(ctx.taskBoard,columnId);
      document.body.append(preview);
      origin.classList.add('mt-touch-origin');
      board.classList.add('mt-touch-moving');
      paint();
    },{signal:listeners.signal});
    for (const type of ['pointerup','pointercancel','lostpointercapture'] as const) {
      grip.addEventListener(type,finish,{signal:listeners.signal});
    }
  };
}
