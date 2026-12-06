import { avatar, dateLabel, esc, icon, shiftDate, statusLabel, terminal, todayKey } from './ui';
import type { AppState, Task, Workspace } from './types';

export const overviewMetrics = [
  {key:'all', name:'งานหลักทั้งหมด', glyph:'layers'},
  {key:'doing', name:'กำลังทำ', glyph:'activity'},
  {key:'overdue', name:'เลยกำหนด', glyph:'circle-alert'},
  {key:'done', name:'เสร็จแล้ว', glyph:'circle-check-big'},
];

export function matchesOverviewMetric(task:Task, key:string, today = todayKey()) {
  if (task.parentId) return false;
  if (key === 'all') return true;
  if (key === 'overdue') return Boolean(task.dueDate && task.dueDate < today && !terminal.has(task.status));
  return task.status === key;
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

export function renderOverview(tasks:Task[], people:AppState['people'], workspace:Workspace, selectedDate:string) {
  const today = todayKey();
  const cutoff = shiftDate(today,3);
  const roots = tasks.filter(task=>!task.parentId);
  const titles = new Map(tasks.map(task=>[task.id,task.title]));
  const names = new Map(people.map(person=>[person.id,person]));
  const children = new Map<string,{total:number;done:number}>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const progress = children.get(task.parentId) ?? {total:0,done:0};
    progress.total++;
    if (task.status==='done') progress.done++;
    children.set(task.parentId,progress);
  }
  const attention = tasks.filter(task=>task.dueDate && task.dueDate<=cutoff && !terminal.has(task.status)).sort(byDueDate);
  return `<div class="workspace-summary">
    <header class="heading"><div><h1 id="task-page-title" tabindex="-1">ภาพรวมงาน</h1><p>${esc(workspace.name)}</p></div>
      <div class="heading-actions"><button class="secondary" data-page="tasks">${icon('list',16)}รายการงาน</button><button class="primary" data-action="create">${icon('plus',18)}สร้างงาน</button></div></header>
    <div class="stats summary-stats" aria-label="สรุปงานหลัก">${overviewMetrics.map(metric=>
      `<button class="stat stat-${metric.key}" data-metric="${metric.key}">
        <span class="stat-icon">${icon(metric.glyph,19)}</span><span class="summary-stat-copy"><span>${metric.name}</span><strong>${roots.filter(task=>matchesOverviewMetric(task,metric.key,today)).length}</strong></span>${icon('chevron-right',15)}
      </button>`).join('')}</div>
    ${dueWeekChart(tasks,names,today,selectedDate)}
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
