import { avatar, dateLabel, entityImageSrc, esc, icon, projectColor, shiftDate, statusLabel, terminal, todayKey } from './ui';
import { workspaceRoutePath } from '../shared/routes';
import { projectTaskBoardProgress, type TaskBoardStatus } from '../shared/task-board';
import { renderWorkspaceProjectCard, renderWorkspaceProjectProgress, renderWorkspaceProjectRoster } from '../shared/workspace-view-markup';
import type { AppState, Person, Project, Task, Workspace } from './types';

export const overviewMetrics = [
  {key:'all', name:'งานหลักทั้งหมด', glyph:'layers'},
  {key:'doing', name:'งานที่กำลังทำ', glyph:'activity'},
  {key:'overdue', name:'เลยกำหนด', glyph:'circle-alert'},
  {key:'done', name:'เสร็จแล้ว', glyph:'circle-check-big'},
];

export function matchesOverviewMetric(task:Task, key:string, today = todayKey()) {
  if (key === 'doing') return task.status === 'doing';
  if (task.parentId) return false;
  if (key === 'all') return true;
  if (key === 'overdue') return Boolean(task.dueDate && task.dueDate < today && !terminal.has(task.status));
  return task.status === key;
}

const recentProjectLimit = 12;

function workspaceProjectPanel(content:string, all:boolean, projectCount?:number) {
  const heading = all ? '<h1 id="workspace-projects-title" tabindex="-1">โปรเจกต์ทั้งหมด</h1>'
    : '<h2 id="workspace-projects-title">โปรเจกต์ล่าสุด</h2>';
  const headerEnd = !all ? `<a class="secondary workspace-projects-all" data-page="projects" href="${workspaceRoutePath('projects')}">ดูโปรเจกต์ทั้งหมด ${icon('arrow-right',15)}</a>`
    : projectCount === undefined ? '<span class="workspace-project-count skeleton" aria-hidden="true"></span>'
    : `<span class="workspace-project-count task-total">${projectCount.toLocaleString('th-TH')} โปรเจกต์</span>`;
  return `<section class="summary-panel workspace-projects" aria-labelledby="workspace-projects-title">
    <header class="workspace-projects-header">${heading}${headerEnd}</header>${content}</section>`;
}

export function workspaceProjectsSkeleton(count:number, all = true) {
  const message = all ? 'กำลังโหลดโปรเจกต์ทั้งหมด…' : 'กำลังโหลดโปรเจกต์ล่าสุด…';
  const card = `<li class="workspace-project-card">
    <span class="workspace-project-card-head"><span class="project-symbol skeleton"></span>
      <span class="workspace-project-name"><span class="skeleton skeleton-medium"></span>${all ? '' : '<span class="skeleton skeleton-short"></span>'}</span></span>
    <span class="skeleton-stack"><span class="skeleton"></span><span class="skeleton skeleton-medium"></span></span>
    <span class="workspace-project-work"><span class="skeleton skeleton-short"></span><span class="skeleton workspace-project-meter"></span></span>
    <span class="workspace-project-people"><span class="skeleton"></span><span class="skeleton"></span></span>
  </li>`;
  return workspaceProjectPanel(`<div role="status"><span class="skeleton-status">${message}</span>
    <ul class="my-project-list workspace-projects-list" aria-hidden="true">${card.repeat(Math.max(1,Math.min(recentProjectLimit,count)))}</ul></div>`,all);
}

function projectWorkSummary(tasks:readonly Task[]) {
  const progress = projectTaskBoardProgress(tasks);
  let done = 0, doing = 0;
  let featured: {task:Task; status:TaskBoardStatus} | undefined;
  for (const task of tasks) {
    const status = progress.get(task.id)?.status;
    if (!status) continue;
    if (status === 'done') done++;
    if (status === 'doing') doing++;
    if (!task.parentId && status !== 'done' && !terminal.has(task.status) &&
        (!featured || status === 'doing' && featured.status !== 'doing')) featured = {task,status};
  }
  return {total:progress.size,done,doing,featured};
}

function projectPeople(project: Project, people: ReadonlyMap<string,Person>) {
  const ids = new Set([...project.assigneeIds, ...(project.guestAssigneeIds ?? [])]);
  if (!project.creatorResponsibilityWithdrawn && project.memberIds.includes(project.creatorId)) ids.add(project.creatorId);
  const responsible = [...ids].map(id => people.get(id)).filter(Boolean);
  const portrait = (person:Person) => avatar(person.hideProfilePhoto ? {...person,imageUrl:undefined} : person);
  return renderWorkspaceProjectRoster(`workspace-project-roster-${project.id}`,`ผู้รับผิดชอบ · ${project.name}`,responsible,portrait,icon('x',15));
}

export function renderWorkspaceProjects(projects: readonly Project[], tasks:readonly Task[], people:readonly Person[],
  recent: readonly {id:string; lastActivityAt:string | null}[] | undefined, all = false) {
  if (!all && projects.length && recent === undefined) return workspaceProjectsSkeleton(projects.length,false);
  const activity = new Map<string,number>();
  for (const {id,lastActivityAt} of recent ?? []) {
    const timestamp = lastActivityAt ? Date.parse(lastActivityAt) : NaN;
    if (Number.isFinite(timestamp) && timestamp > (activity.get(id) ?? -Infinity)) activity.set(id,timestamp);
  }
  const byName = (left:Project, right:Project) => left.name.localeCompare(right.name,'th') || left.id.localeCompare(right.id);
  const shown = all ? [...projects].sort(byName) : projects.filter(project => activity.has(project.id))
    .sort((left,right) => activity.get(right.id) - activity.get(left.id) || byName(left,right)).slice(0,recentProjectLimit);
  const tasksByProject = new Map<string,Task[]>();
  for (const task of tasks) {
    if (!task.projectId) continue;
    const projectTasks = tasksByProject.get(task.projectId);
    if (projectTasks) projectTasks.push(task);
    else tasksByProject.set(task.projectId,[task]);
  }
  const peopleById = new Map(people.map(person => [person.id,person]));
  const rows = shown.map(project => {
    const cover = entityImageSrc('projects',project.id,project.imageUrl);
    const timestamp = activity.get(project.id);
    const {total,done,doing,featured} = projectWorkSummary(tasksByProject.get(project.id) ?? []);
    const projectId = esc(project.id);
    const href = workspaceRoutePath('project',project.id);
    const name = esc(project.name);
    const description = project.descriptionPreview?.trim();
    const detailsOnly = project.canOpenTasks === false;
    const canOpenSettings = project.canManage || project.canManageDiscovery;
    return renderWorkspaceProjectCard({
      symbol:`<span class="project-symbol" style="--project:${projectColor(project.color)}" aria-hidden="true">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" draggable="false">` : icon('folder',18)}</span>`,
      name:detailsOnly ? `<strong>${name}</strong>` : `<a class="workspace-project-open" href="${href}" data-project="${projectId}" aria-label="${name}"><strong>${name}</strong></a>`,
      timestamp,
      settings:canOpenSettings ? `<button type="button" class="icon-btn workspace-project-settings" data-action="project-settings" data-project-id="${projectId}"
        title="ตั้งค่าโปรเจกต์" aria-label="ตั้งค่าโปรเจกต์ ${name}" aria-haspopup="dialog">${icon('settings',17)}</button>` : '',
      excerpt:description ? esc(description)
        : !detailsOnly && featured ? `<small>งานหลัก${featured.status === 'doing' ? 'ที่กำลังทำ' : ''}</small>${esc(featured.task.title)}` : '',
      work:detailsOnly ? `<button type="button" class="workspace-project-read" data-action="project-details" data-project-id="${projectId}" aria-haspopup="dialog"
        aria-label="อ่านรายละเอียดโปรเจกต์ ${name}">${icon('clipboard-list',14)}อ่านรายละเอียดโปรเจกต์</button>
        ${project.joinRequestStatus === 'pending' ? '<small>คำขอเข้าร่วมรออนุมัติ</small>' : ''}` : renderWorkspaceProjectProgress(total,done,doing),
      people:detailsOnly ? '' : projectPeople(project,peopleById),
    });
  }).join('');
  const empty = projects.length ? 'ยังไม่มีข้อมูลกิจกรรมล่าสุดของโปรเจกต์' : 'ยังไม่มีโปรเจกต์ในพื้นที่นี้';
  return workspaceProjectPanel(rows ? `<ul class="my-project-list workspace-projects-list">${rows}</ul>`
    : `<p class="summary-empty">${empty}</p>`,all,shown.length);
}

function byDueDate(a:Task, b:Task) {
  return (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.title.localeCompare(b.title,'th');
}

function taskRow(task:Task, context:string, accessory = '', overdue = false) {
  return `<button type="button" class="summary-task" data-action="summary-task" data-id="${esc(task.id)}">
    <span class="summary-task-copy"><strong>${esc(task.title)}</strong><small>${esc(context)}</small></span>
    ${accessory}
    ${task.dueDate ? `<time class="${overdue?'summary-late':''}" datetime="${esc(task.dueDate)}">${icon('calendar-days',14)}${esc(dateLabel(task.dueDate))}</time>` : ''}
    ${icon('chevron-right',15)}
  </button>`;
}

function dueWeekChart(tasks:Task[], people:Map<string,AppState['people'][number]>, today:string, selectedDate:string) {
  const days = Array.from({length:7},(_,index)=>({date:shiftDate(today,index),tasks:[] as Task[]}));
  const byDate = new Map(days.map(day=>[day.date,day]));
  for (const task of tasks) {
    if (!terminal.has(task.status)) byDate.get(task.dueDate)?.tasks.push(task);
  }
  const selected = byDate.get(selectedDate) ?? days[0];
  const peak = Math.max(1,...days.map(day=>day.tasks.length));
  const step = Math.ceil(peak/4);
  const max = Math.ceil(peak/step)*step;
  const ticks = Array.from({length:max/step+1},(_,index)=>max-index*step);
  return `<section class="summary-panel due-week" aria-labelledby="due-week-title">
    <header><h2 id="due-week-title">งานที่ครบกำหนดใน 7 วัน</h2><p>งานที่ยังเปิดอยู่ · ${esc(dateLabel(today))} ถึง ${esc(dateLabel(days[6].date))}</p></header>
    <div class="due-week-chart" role="group" aria-label="งานครบกำหนดรายวัน">
      <div class="due-week-grid" aria-hidden="true">${ticks.map(value=>`<div><span>${value}</span></div>`).join('')}</div>
      ${days.map(({date,tasks:daily})=>`<button type="button" class="due-week-day" data-action="due-week-day" data-date="${date}"
        aria-pressed="${date===selected.date}" aria-controls="due-week-results" ${date===today?'aria-current="date"':''}
        aria-label="${date===today?'วันนี้ ':''}${esc(dateLabel(date))} ${daily.length} งาน">
        <span class="due-week-track" aria-hidden="true"><span class="due-week-bar" style="--bar-size:${daily.length/max*100}%"><strong>${daily.length}</strong></span></span>
        <span class="due-week-label" aria-hidden="true"><span>${date===today?'วันนี้':esc(dateLabel(date))}</span><span>${date===today?'วันนี้':esc(dateLabel(date).split(' ')[0])}</span></span>
      </button>`).join('')}
    </div>
    <div id="due-week-results" class="due-week-results" role="region" aria-labelledby="due-week-results-title">
      <h3 id="due-week-results-title" aria-live="polite">งานครบกำหนด ${esc(dateLabel(selected.date))}<span class="task-total">${selected.tasks.length} งาน</span></h3>
      ${selected.tasks.length ? [...selected.tasks].sort(byDueDate).map(task=>{
        const assignees = task.assigneeIds.map(id=>people.get(id)?.name).filter(Boolean);
        return taskRow(task,assignees.length ? `ผู้รับผิดชอบ · ${assignees.join(', ')}` : 'ยังไม่ได้มอบหมาย');
      }).join('') : '<p class="summary-empty">ไม่มีงานครบกำหนดในวันนี้</p>'}
    </div>
  </section>`;
}

export function renderOverview(allTasks:Task[], people:AppState['people'], workspace:Workspace, selectedDate:string, recentProjects = '', showTeamReport = false) {
  const today = todayKey();
  const cutoff = shiftDate(today,3);
  const tasks = allTasks.filter(task=>!task.boardOnly);
  const roots = tasks.filter(task=>!task.parentId);
  const titles = new Map(allTasks.map(task=>[task.id,task.title]));
  const cardParents = new Map(allTasks.filter(task=>task.boardOnly).map(task=>[task.id,task.parentId]));
  const names = new Map(people.map(person=>[person.id,person]));
  const children = new Map<string,{total:number;done:number}>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const parentId = cardParents.get(task.parentId) ?? task.parentId;
    const progress = children.get(parentId) ?? {total:0,done:0};
    progress.total++;
    if (task.status==='done') progress.done++;
    children.set(parentId,progress);
  }
  const attention = tasks.filter(task=>task.dueDate && task.dueDate<=cutoff && !terminal.has(task.status)).sort(byDueDate);
  return `<div class="workspace-summary">
    <header class="heading"><div><h1 id="task-page-title" tabindex="-1">ภาพรวมงาน</h1><p>${esc(workspace.name)}</p></div>
      <div class="heading-actions">${showTeamReport ? `<a class="secondary" href="${workspaceRoutePath('team-report')}" data-page="team-report">${icon('chart-column-increasing',16)}รายงานการทำงานของทีม</a>` : ''}
      <button class="secondary" data-page="tasks">${icon('list',16)}รายการงาน</button><button class="primary" data-action="create">${icon('plus',18)}สร้างงาน</button></div></header>
    <div class="stats summary-stats" aria-label="สรุปสถานะงาน">${overviewMetrics.map(metric=>
      `<button class="stat stat-${metric.key}" data-metric="${metric.key}">
        <span class="stat-icon">${icon(metric.glyph,19)}</span><span class="summary-stat-copy"><span>${metric.name}</span><strong>${tasks.filter(task=>matchesOverviewMetric(task,metric.key,today)).length}</strong></span>${icon('chevron-right',15)}
      </button>`).join('')}</div>
    ${dueWeekChart(tasks,names,today,selectedDate)}
    ${recentProjects}
    <section class="summary-panel" aria-labelledby="attention-title">
      <header><h2 id="attention-title">งานที่ต้องติดตาม</h2><p>งานเลยกำหนดและงานที่ครบกำหนดภายใน 3 วัน</p></header>
      ${attention.length ? attention.map(task=>taskRow(task,[task.parentId ? titles.get(task.parentId) : '',task.dueDate<today?'เลยกำหนด':task.dueDate===today?'ครบกำหนดวันนี้':'ใกล้ถึงกำหนด'].filter(Boolean).join(' · '),
        `<span class="summary-assignees">${task.assigneeIds.map(id=>names.get(id)).filter(Boolean).slice(0,3).map(avatar).join('') || '<small>ยังไม่ได้มอบหมาย</small>'}</span>`,task.dueDate<today)).join('') : '<p class="summary-empty">ไม่มีงานที่ต้องติดตาม</p>'}
    </section>
    <section class="summary-panel" aria-labelledby="progress-title">
      <header><h2 id="progress-title">ความคืบหน้าของงานหลัก</h2></header>
      ${roots.length ? `<div class="summary-progress-grid">${roots.map(task=>{
        const {total,done} = children.get(task.id) ?? {total:0,done:0};
        return `<button type="button" class="summary-progress" data-action="summary-task" data-id="${esc(task.id)}">
          <span class="summary-progress-title"><strong>${esc(task.title)}</strong>${icon('chevron-right',15)}</span>
          <span class="summary-progress-meta"><span>${esc(statusLabel[task.status])}</span><span>${total ? `เสร็จ ${done} จาก ${total} งานย่อย` : 'ยังไม่มีงานย่อย'}</span></span>
          ${total ? `<progress aria-label="งานย่อยที่เสร็จแล้ว" value="${done}" max="${total}"></progress>` : ''}
        </button>`;
      }).join('')}</div>` : '<p class="summary-empty">ยังไม่มีงานหลักในพื้นที่นี้</p>'}
    </section>
  </div>`;
}
