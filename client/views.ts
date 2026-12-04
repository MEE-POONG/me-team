import { avatar, dateLabel, esc, icon, priorityLabel, projectColor, terminal, todayKey } from './ui';
import { entityImageSrc } from './entity-image';
import type { Person, Project, Task, Workspace } from './types';
import { actionLabel, isDecisionStage, nextStatus, statusLabel, statusOrder, workflowSteps, type Plan, type Status } from '../shared/workflow';

type View = 'list' | 'board' | 'calendar' | 'timeline' | 'gantt';
export interface ViewContext {
  view: View;
  tasks: Task[];
  allTasks: Task[];
  workspaces: Workspace[];
  projects: Project[];
  people: Person[];
  defaultPlan: Plan;
  showProject: boolean;
  showWorkspace: boolean;
  onOpen: (id: string) => void;
  onStatus: (id: string, status: Status) => void;
  onDecision: (id: string) => void;
  onCreate: (initial: { dueDate?: string }) => void;
  toast: (message: string) => void;
}
type ViewEnv = ReturnType<typeof scope>;
type TreeEntry = { task: Task; depth: number };

const priorityRank = { low: 0, normal: 1, high: 2 };
const dayMs = 86400000;
const monthLabel = new Intl.DateTimeFormat('th-TH', { month: 'long', year: 'numeric' });
const longDay = new Intl.DateTimeFormat('th-TH', { dateStyle: 'full' });
const shortMonth = new Intl.DateTimeFormat('th-TH', { month: 'short' });
const weekDays = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
const collapsedGroups = new Set<string>();
const expandedTasks = new Set<string>();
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
  const parentIds = new Set(allTasks.map(task => task.parentId).filter(Boolean));
  return { ...ctx, projects, people, workspaces, allTasks, parentIds, today: todayKey() };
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
  return (task.assigneeIds || []).map(id => env.people.get(id)).filter(Boolean);
}
function avatars(task: Task, env: ViewEnv) {
  const people = assigned(task, env);
  if (!people.length) return '<span class="mt-dash" aria-label="ยังไม่ได้มอบหมาย">—</span>';
  const nameList = esc(people.map(person => person.name).join(', '));
  return `<span class="mt-avatars" role="img" title="${nameList}" aria-label="${nameList}">${people.slice(0, 3).map(person => avatar(person)).join('')}${people.length > 3 ? `<span class="mt-overflow">+${people.length - 3}</span>` : ''}</span>`;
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
function treeRows(roots: Task[], children: Map<string, Task[]>, onlyExpanded: boolean) {
  const rows: TreeEntry[] = [];
  const visited = new Set<string>();
  const stack = roots.map(task => ({ task, depth: 0 })).reverse();
  while (stack.length) {
    const item = stack.pop()!;
    if (visited.has(item.task.id)) continue;
    visited.add(item.task.id);
    rows.push(item);
    if (!onlyExpanded || expandedTasks.has(item.task.id)) {
      const descendants = children.get(item.task.id) || [];
      for (let i = descendants.length - 1; i >= 0; i--) {
        stack.push({ task: descendants[i], depth: item.depth + 1 });
      }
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

function emptyList() {
  return `<div class="mt-empty"><span class="mt-empty-icon">${icon('list', 24)}</span><p>ไม่มีงานในรายการนี้</p><button type="button" class="mt-text-button" data-action="create">${icon('plus', 15)} เพิ่มงาน</button></div>`;
}
function rowAction(task: Task, env: ViewEnv) {
  let action = 'open', label = 'ดูรายละเอียดงาน', glyph = 'arrow-up-right';
  if (env.parentIds.has(task.id)) {
    label = 'ดูความคืบหน้าจากงานย่อย';
    glyph = 'list-tree';
  } else if (task.canEdit !== false) {
    if (task.status === 'done') {
      action = 'reopen';
      label = 'เปิดงานอีกครั้งเป็นรอดำเนินการ';
      glyph = 'rotate-ccw';
    } else if (isDecisionStage(task.status)) {
      const authorized = task.status !== 'approval' || task.canApprove !== false;
      action = authorized ? 'decision' : 'open';
      label = { review: 'บันทึกผลการตรวจสอบ', testing: 'บันทึกผลการทดสอบ', approval: authorized ? 'พิจารณาอนุมัติงาน' : 'ดูสถานะการอนุมัติ' }[task.status];
      glyph = 'clipboard-list';
    } else if (nextStatus(task)) {
      action = 'advance';
      label = actionLabel(task) + ' → ' + statusLabel[nextStatus(task)];
      glyph = 'arrow-right';
    }
  }
  const description = esc(label + ' · ' + task.title);
  return `<button type="button" class="mt-step mt-s-${statusStyle(task.status)}" data-action="${action}" data-id="${esc(task.id)}" aria-label="${description}" title="${description}">${icon(glyph, 14)}</button>`;
}
function listRow(task: Task, depth: number, children: Map<string, Task[]>, env: ViewEnv) {
  const id = esc(task.id), title = esc(task.title), status = statusStyle(task.status);
  const hasChildren = children.has(task.id);
  const isExpanded = expandedTasks.has(task.id);
  const expand = hasChildren ? `<button type="button" class="mt-fold" data-action="branch" data-id="${id}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'พับ' : 'ขยาย'}งานย่อย ${title}">${icon(isExpanded ? 'chevron-down' : 'chevron-right', 12)}</button>` : '';
  const projectLabel = env.showProject ? projectTag(task, env) : '';
  return `<tr class="mt-task-row" data-row="${id}">
    <td class="mt-task-cell"><div class="mt-task-name" style="--depth:${Math.min(depth, 5)}">${rowAction(task, env)}${taskCover(task,'mt-list-cover')}<div class="mt-name-stack"><div class="mt-title-line">${expand}<button type="button" class="mt-title-button" data-action="open" data-id="${id}" title="${title}">${title}</button>${task.blocked ? '<span class="mt-blocked" title="ติดปัญหา" aria-label="ติดปัญหา">!</span>' : ''}${depth > 0 ? statusPill(status) : ''}${task.commentCount > 0 ? `<span class="mt-comment-count">${icon('message-square', 12)} ${Number(task.commentCount)}</span>` : ''}</div>${workspaceRef(task, env)}${projectLabel ? `<span class="mt-mobile-meta">${projectLabel}</span>` : ''}</div></div></td>
    ${projectLabel ? `<td class="mt-project-col">${projectLabel}</td>` : ''}<td class="mt-people-col">${avatars(task, env)}</td><td class="mt-due-col">${due(task, env)}</td><td class="mt-priority-col">${priority(task)}</td>
  </tr>`;
}
function list(env: ViewEnv) {
  if (!env.tasks.length) return emptyList();
  const { roots, children } = taskTree(orderedTasks(env));
  const headers = [
    ['title', 'ชื่องาน', 'mt-task-col'],
    ...(env.showProject ? [['project', 'โปรเจกต์', 'mt-project-col']] : []),
    ['assignee', 'ผู้รับผิดชอบ', 'mt-people-col'], ['dueDate', 'กำหนดส่ง', 'mt-due-col'],
    ['priority', 'ความสำคัญ', 'mt-priority-col']
  ];
  const head = headers.map(([key, label, cls]) => `<th scope="col" class="${cls}"${sortBy === key ? ` aria-sort="${sortDirection === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="mt-sort" data-action="sort" data-key="${key}" aria-label="เรียงตาม${label}">${label}${sortBy === key ? `<span aria-hidden="true">${sortDirection === 1 ? '↑' : '↓'}</span>` : ''}</button></th>`).join('');
  const bands = statusOrder.map(status => {
    const group = roots.filter(task => task.status === status);
    if (!group.length) return '';
    const folded = collapsedGroups.has(status);
    const rows = folded ? '' : treeRows(group, children, true).map(({ task, depth }) => listRow(task, depth, children, env)).join('');
    return `<tbody><tr class="mt-group-row mt-s-${status}"><th colspan="${headers.length}" scope="rowgroup"><div class="mt-group-line"><button type="button" class="mt-group-toggle" data-action="group" data-status="${status}" aria-expanded="${!folded}">${icon(folded ? 'chevron-right' : 'chevron-down', 14)}${statusPill(status)}<span class="mt-group-count">${group.length}</span></button>${status === 'todo' ? actionIcon('create', 'เพิ่มงานรอดำเนินการ', 'plus') : ''}</div></th></tr>${rows}</tbody>`;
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
  const columns = boardColumns(env);
  return `<div class="mt-board" aria-label="บอร์ดงาน">${columns.map(status => {
    const tasks = env.tasks.filter(task => task.status === status);
    return `<section class="mt-column mt-s-${status}" data-lane="${status}"><div class="mt-column-head">${statusPill(status)}<span class="mt-group-count">${tasks.length}</span>${status === 'todo' ? actionIcon('create', 'เพิ่มงานรอดำเนินการ', 'plus') : ''}</div><div class="mt-card-list">${tasks.map(task => `<button type="button" class="mt-card" draggable="true" data-drag="${esc(task.id)}" data-action="open" data-id="${esc(task.id)}">${taskCover(task,'mt-card-cover')}<span class="mt-card-tags">${env.showProject && task.projectId ? projectTag(task, env) : ''}${priority(task)}</span><span><strong>${esc(task.title)}${task.blocked ? ' <span class="mt-blocked" title="ติดปัญหา">!</span>' : ''}</strong>${workspaceRef(task, env)}</span><span class="mt-card-foot">${avatars(task, env)}<span>${task.dueDate ? icon('calendar', 13) : ''}${due(task, env)}</span></span></button>`).join('')}</div></section>`;
  }).join('')}</div>`;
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
    return `<div class="mt-day${date.getMonth() !== month ? ' mt-off-month' : ''}${key === today ? ' mt-today' : ''}"><button type="button" class="mt-day-number" data-action="create" data-date="${key}" aria-label="เพิ่มงาน ${esc(longDay.format(date))}">${date.getDate()}</button>${tasks.slice(0, 3).map(t => taskEvent(t, env)).join('')}${tasks.length > 3 ? `<details><summary>อีก ${tasks.length - 3} งาน</summary>${tasks.slice(3).map(t => taskEvent(t, env)).join('')}</details>` : ''}</div>`;
  }).join('');
  return `<section class="mt-calendar"><header class="mt-view-head"><h3>${esc(monthLabel.format(calendarMonth))}</h3><div class="mt-month-nav">${actionIcon('prev-month', 'เดือนก่อนหน้า', 'chevron-left')}<button type="button" class="mt-today-btn" data-action="this-month">วันนี้</button>${actionIcon('next-month', 'เดือนถัดไป', 'chevron-right')}</div></header><div class="mt-cal-scroll"><div class="mt-cal-grid">${weekDays.map(day => `<span class="mt-week-day">${day}</span>`).join('')}${cells}</div></div></section>${unscheduled(undated, env)}`;
}

function timeline(env: ViewEnv) {
  if (!env.tasks.length) return emptyList();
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
  if (!env.tasks.length) return emptyList();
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
  const rows = treeRows(roots, children, false).map(({ task, depth }) => {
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
  return `<div class="mt-gantt-scroll"><div class="mt-gantt" style="--ticks:${tickCount};--today:${today}%;--today-opacity:${today >= 0 && today <= 100 ? 1 : 0}"><div class="mt-gantt-head">ชื่องาน</div><div class="mt-axis">${ticks}</div>${rows}</div></div>`;
}

const views = { list, board, calendar, timeline, gantt };

type DropAction = 'none' | 'details' | 'status' | 'decision' | 'blocked';
function dropAction(task: Task, target: Status, env: ViewEnv): DropAction {
  if (target === task.status) return 'none';
  if (env.parentIds.has(task.id) || task.canEdit === false || task.status === 'mixed') return 'details';
  if (terminal.has(task.status)) return target === 'todo' ? 'status' : 'blocked';
  if (target === 'cancelled' || target === 'closed') return 'status';
  const next = nextStatus(task);
  if (isDecisionStage(task.status) && (target === 'rework' || target === next)) {
    return task.status === 'approval' && task.canApprove === false ? 'details' : 'decision';
  }
  return target === next ? 'status' : 'blocked';
}
function blockedMessage(task: Task): string {
  if (terminal.has(task.status)) return 'เปิดงานอีกครั้งโดยย้ายไปยังรอดำเนินการ';
  const next = nextStatus(task);
  return next ? `ขั้นถัดไปของงานนี้คือ “${statusLabel[next]}”` : 'เปิดรายละเอียดเพื่อตรวจสอบขั้นตอนของงาน';
}
function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(selector) : null;
}
export function renderViews(container: HTMLElement, ctx: ViewContext) {
  const env = scope(ctx);
  container.innerHTML = `<div class="mt-view">${(views[ctx.view] || list)(env)}</div>`;
  function refresh(button: HTMLElement) {
    renderViews(container, ctx);
    const target = Array.from(container.querySelectorAll<HTMLElement>('[data-action]')).find(el =>
      el.dataset.action === button.dataset.action && el.dataset.id === button.dataset.id &&
      el.dataset.key === button.dataset.key && el.dataset.status === button.dataset.status);
    target?.focus({ preventScroll: true });
  }
  container.onclick = event => {
    const button = closest(event.target, '[data-action]');
    if (!button) {
      const row = closest(event.target, '[data-row]');
      if (row) ctx.onOpen(row.dataset.row);
      return;
    }
    const { action, id, key, status, date } = button.dataset;
    event.stopPropagation();
    switch (action) {
      case 'open': ctx.onOpen(id); return;
      case 'create': ctx.onCreate(date ? { dueDate: date } : {}); return;
      case 'decision': ctx.onDecision(id); return;
      case 'reopen': ctx.onStatus(id, 'todo'); return;
      case 'advance': {
        const task = ctx.tasks.find(t => t.id === id);
        const next = task && nextStatus(task);
        if (next) ctx.onStatus(id, next);
        return;
      }
      case 'group':
        if (collapsedGroups.has(status)) collapsedGroups.delete(status); else collapsedGroups.add(status);
        break;
      case 'branch':
        if (expandedTasks.has(id)) expandedTasks.delete(id); else expandedTasks.add(id);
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
  let dragging: Task | undefined;
  const highlights = ['mt-drop', 'mt-drop-blocked'];
  function clearDrop() { container.querySelectorAll('.mt-drop, .mt-drop-blocked').forEach(el => el.classList.remove(...highlights)); }
  container.ondragstart = event => {
    const card = closest(event.target, '[data-drag]');
    if (!card || !event.dataTransfer) return;
    dragging = ctx.tasks.find(task => task.id === card.dataset.drag);
    if (!dragging) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragging.id);
  };
  container.ondragover = event => {
    const lane = closest(event.target, '[data-lane]');
    if (!dragging || !lane) return;
    event.preventDefault();
    const action = dropAction(dragging, lane.dataset.lane as Status, env);
    const highlight = action === 'blocked' ? 'mt-drop-blocked' : 'mt-drop';
    if (!lane.classList.contains(highlight)) { clearDrop(); lane.classList.add(highlight); }
  };
  container.ondragleave = event => {
    const lane = closest(event.target, '[data-lane]');
    if (lane && !(event.relatedTarget instanceof Node && lane.contains(event.relatedTarget))) lane.classList.remove(...highlights);
  };
  container.ondrop = event => {
    const lane = closest(event.target, '[data-lane]');
    if (!dragging || !lane) return;
    event.preventDefault();
    clearDrop();
    const task = dragging;
    dragging = undefined;
    const target = lane.dataset.lane as Status;
    switch (dropAction(task, target, env)) {
      case 'status': ctx.onStatus(task.id, target); return;
      case 'decision': ctx.onDecision(task.id); return;
      case 'details': ctx.onOpen(task.id); return;
      case 'blocked': ctx.toast(blockedMessage(task)); return;
    }
  };
  container.ondragend = () => { dragging = undefined; clearDrop(); };
}
