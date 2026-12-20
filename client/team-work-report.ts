import { taskLinkPath, workspaceRoutePath } from '../shared/routes';
import { participationTag, participationTagLabels, type ParticipationTag } from '../shared/collaboration';
import { emptyWorkCounts, latestReportRange, reportAssignmentLimit, reportDate, reportDateBounds, reportDays, reportDayOffset,
  reportDayStart, reportPresets, reportRecentLimit, validReportRange, workCountTotal,
  type ReportActivity, type ReportCompletion, type ReportDateRange, type ReportProject, type ReportTask, type ReportTaskActivity,
  type TeamWorkReport, type WorkCounts } from '../shared/team-work-report';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account';
import type { TeamReportIcon } from '../app/team-report-icons';
import { apiJson, ApiError, avatar, esc, statusLabel } from './ui';

const title = 'รายงานการทำงานของทีม';
const dateFormat = new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',timeZone:'Asia/Bangkok'});
const rangeFormat = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});
const timeFormat = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
const clock = new Intl.DateTimeFormat('th-TH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'});
const countFormat = new Intl.NumberFormat('th-TH');
const categories = [
  ['waiting','รอดำเนินการ'],['active','อยู่ระหว่างทำ'],['done','เสร็จสิ้น'],['stopped','ยกเลิกหรือปิด'],
] as const;
const activityLabels = {create:'สร้างงาน',edit:'แก้ไขงาน',status:'เปลี่ยนสถานะ',checklist:'อัปเดตเช็กลิสต์',
  role:'อัปเดตหน้าที่',comment:'แสดงความคิดเห็น'};
const reportIcon = (name:TeamReportIcon, size = 16) => `<svg class="icon" width="${size}" height="${size}" aria-hidden="true" focusable="false">
  <use href="#team-report-icon-${name}"></use></svg>`;
const statGlyphs = ['layers','done','clock','activity'] as const;
const statsMarkup = (stats?:[string,number][]) => `<div class="stats summary-stats team-report-stats"${stats ? ' aria-label="สรุปงานในทีม"' : ' aria-hidden="true"'}>
  ${(stats ?? Array.from({length:4},()=>null)).map((stat,index)=>`<div class="stat">
    <span class="stat-icon${stat ? '' : ' skeleton'}">${stat ? reportIcon(statGlyphs[index],19) : ''}</span>
    <span class="summary-stat-copy">${stat ? `<span>${stat[0]}</span><strong>${countFormat.format(stat[1])}</strong>`
      : '<span class="skeleton skeleton-medium"></span><strong class="skeleton skeleton-number"></strong>'}</span>
  </div>`).join('')}</div>`;

function reportHeading(id:string, glyph:TeamReportIcon, text:string, description:string) {
  return `<header><h2 id="${id}">${reportIcon(glyph,18)}${text}</h2><p>${description}</p></header>`;
}

function reportSkeletonBody() {
  return `<div aria-hidden="true">
    <div class="summary-panel team-report-skeleton-rows"><header><span class="skeleton skeleton-medium"></span></header>
      ${Array.from({length:3},()=>`<div class="team-report-person">
        <span class="team-report-person-identity"><span class="skeleton skeleton-avatar"></span><span class="skeleton skeleton-medium"></span></span>
        <span class="skeleton skeleton-medium"></span><span class="skeleton team-report-skeleton-count"></span><span class="skeleton team-report-skeleton-arrow"></span>
      </div>`).join('')}
    </div>
    ${statsMarkup()}
    <div class="summary-panel team-report-skeleton-chart"><header><span class="skeleton skeleton-medium"></span></header>
      <div>${[36,61,46,74,31,50,66].map(size=>`<span class="skeleton" style="height:${size}%"></span>`).join('')}</div>
    </div></div>`;
}

export function teamReportSkeleton() {
  const filterField = '<div class="team-report-filter-skeleton"><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-control"></span></div>';
  return `<div class="workspace-summary team-report" role="status"><span class="skeleton-status">กำลังโหลดรายงานทีม…</span>
    <div aria-hidden="true"><header class="heading"><div class="skeleton-stack"><span class="skeleton skeleton-heading"></span>
    <span class="skeleton skeleton-medium"></span></div><span class="skeleton skeleton-control skeleton-top-action"></span></header>
    <div class="summary-panel team-report-filters">
      <div class="team-report-range">${filterField.repeat(3)}
        <span class="team-report-updated"><span class="skeleton team-report-updated-skeleton"></span></span>
      </div>${filterField.repeat(2)}</div>
    ${reportSkeletonBody()}</div></div>`;
}

export function teamReportUnavailable() {
  return `<div class="workspace-summary team-report"><header class="heading"><h1 tabindex="-1">${title}</h1>
    <a class="secondary" href="${workspaceRoutePath('overview')}" data-page="overview">${reportIcon('back')}ภาพรวมงาน</a></header>
    <section class="summary-panel"><p class="summary-empty">เลือกพื้นที่ทำงานของทีมเพื่อดูรายงานการทำงาน</p></section></div>`;
}

type ProjectActivity = ReportActivity & { project:string; person:string };
type AssignedTask = ReportTask & { project:string };
type ActiveTask = ReportTaskActivity & {project:string};
type CompletedTask = ReportCompletion & {project:string};
type PersonReport = TeamWorkReport['people'][number] & {
  assigned:WorkCounts; relatedWork:WorkCounts; activityTaskCount:number; activity:number; completed:number; tag?:ParticipationTag;
};

function addCounts(target:WorkCounts, counts:WorkCounts) {
  for (const [key] of categories) target[key] += counts[key];
}

function activityChart(daily:Map<string,number>, range:ReportDateRange) {
  const days = reportDayOffset(range.to,range.from) + 1;
  const daysPerBar = Math.ceil(days / reportDays);
  const start = reportDayStart(range.from);
  const dataset = Array.from({length:Math.ceil(days / daysPerBar)},(_,index)=>{
    const offset = index * daysPerBar;
    const from = reportDate(start,offset);
    const to = reportDate(start,Math.min(days - 1,offset + daysPerBar - 1));
    return {from,to,label:dateFormat.format(reportDayStart(from)),total:0};
  });
  for (const [day,total] of daily) dataset[Math.floor(reportDayOffset(day,range.from) / daysPerBar)].total += total;
  const periodLabel = range.from === range.to ? rangeFormat.format(start) : rangeFormat.formatRange(start,reportDayStart(range.to));
  const grouped = daysPerBar > 1;
  const step = Math.max(1,Math.ceil(Math.max(...dataset.map(day=>day.total)) / 4));
  const peak = step * 4;
  return `<section class="summary-panel team-report-trend" aria-labelledby="report-trend-title">
    ${reportHeading('report-trend-title','chart',grouped ? 'กิจกรรมตามช่วงวัน' : 'กิจกรรมตามวัน',
      `${periodLabel} · เวลาไทย${grouped ? ` · รวมทุก ${daysPerBar} วัน` : ''}`)}
    <div class="team-report-chart" role="group" aria-label="${grouped ? 'จำนวนกิจกรรมตามช่วงวัน' : 'จำนวนกิจกรรมรายวัน'}" style="--report-days:${dataset.length}">
      <div class="team-report-chart-scale" aria-hidden="true">
        ${[4,3,2,1,0].map(tick=>`<span>${countFormat.format(tick * step)}</span>`).join('')}
      </div>
      ${dataset.map(({from,to,label,total},index)=>{
        const interval = from === to ? label : dateFormat.formatRange(reportDayStart(from),reportDayStart(to));
        return `<div class="team-report-day" title="${interval} · ${total} กิจกรรม">
        <span class="skeleton-status">${interval} ${total} กิจกรรม</span>
        <span class="team-report-chart-track" aria-hidden="true"><span class="team-report-chart-bar" style="--report-value:${total / peak * 100}%">
          ${dataset.length <= 7 && total ? `<b>${total}</b>` : ''}</span></span>
        <time datetime="${from}" aria-hidden="true">${dataset.length <= 7 || index % 7 === 0 && index < dataset.length - 3 || index === dataset.length - 1 ? label : ''}</time>
      </div>`;
      }).join('')}
    </div></section>`;
}

function personChart(people:Map<string,PersonReport>, selected:string) {
  const peak = Math.max(1,...[...people.values()].map(person=>workCountTotal(person.relatedWork)));
  return `<section class="summary-panel team-report-people" aria-labelledby="report-people-title">
    ${reportHeading('report-people-title','people','งานที่รับผิดชอบและกิจกรรมรายคน',
      'แถบแสดงสถานะปัจจุบันของงานที่มอบหมายหรือมีกิจกรรมในช่วงที่เลือก เลือกชื่อเพื่อดูรายการ')}
    ${people.size ? `<ul class="team-report-legend" aria-label="สถานะงาน">${categories.map(([key,label])=>
      `<li><span data-report-status="${key}"></span>${label}</li>`).join('')}</ul>
      <ul class="team-report-person-list">${[...people].map(([id,person])=>`<li>
        <button type="button" class="team-report-person" data-report-person="${esc(id)}" aria-pressed="${selected === id}">
          <span class="team-report-person-identity"><span aria-hidden="true">${avatar(person)}</span>
            <span class="team-report-person-name"><strong>${esc(person.name)}</strong>${person.tag
              ? `<small data-participation-tag="${person.tag}">${participationTagLabels[person.tag]}${person.tag === 'responsible' && !workCountTotal(person.assigned) ? ' · ระดับโปรเจกต์' : ''}</small>` : ''}</span></span>
          <span><span class="team-report-person-track" aria-hidden="true">${categories.map(([key])=>
            `<span data-report-status="${key}" style="width:${person.relatedWork[key] / peak * 100}%"></span>`).join('')}</span>
          <span class="team-report-person-counts">${[
            ...categories.filter(([key])=>person.relatedWork[key]).map(([key,label])=>`${label} ${countFormat.format(person.relatedWork[key])}`),
            `มอบหมาย ${countFormat.format(workCountTotal(person.assigned))} งาน`,
            ...(person.activityTaskCount ? [`มีกิจกรรมใน ${countFormat.format(person.activityTaskCount)} งาน`] : []),
            ...(person.completed ? [`ปิดงาน ${countFormat.format(person.completed)}`] : []),
          ].join(' · ')}</span></span>
          <span class="team-report-activity-count"><strong>${countFormat.format(person.activity)}</strong> กิจกรรม</span>${reportIcon('next',15)}
        </button></li>`).join('')}</ul>` : '<p class="summary-empty">ยังไม่มีสมาชิกที่จะแสดง</p>'}
    </section>`;
}

function renderReport(report:TeamWorkReport, selectedProject:ReportProject | undefined, personId:string, range:ReportDateRange) {
  if (!report.projects.length) return '<section class="summary-panel"><p class="summary-empty">ยังไม่มีโปรเจกต์ในทีมนี้</p></section>';
  const projectRows = selectedProject ? [selectedProject] : report.projects;
  const responsible = new Set(projectRows.flatMap(project=>project.responsibleIds ?? []));
  const contributors = new Set(projectRows.flatMap(project=>project.contributorIds ?? []));
  const {since,before} = reportDateBounds(range);
  const work = emptyWorkCounts();
  const people = new Map<string,PersonReport>(report.people.map(person=>
    [person.id,{...person,assigned:emptyWorkCounts(),relatedWork:emptyWorkCounts(),activityTaskCount:0,activity:0,completed:0}]));
  const daily = new Map<string,number>();
  const recent:ProjectActivity[] = [];
  const selectedTasks:AssignedTask[] = [];
  const selectedActivityTasks:ActiveTask[] = [];
  const selectedCompletions:CompletedTask[] = [];
  let activityCount = 0;
  let unassigned = 0;
  for (const project of projectRows) {
    addCounts(work,project.work);
    unassigned += project.unassigned;
    for (const member of project.members) {
      const person = people.get(member.id);
      if (!person) continue;
      addCounts(person.assigned,member.assigned);
      addCounts(person.relatedWork,member.relatedWork ?? member.assigned);
      person.activityTaskCount += member.activityTaskCount ?? 0;
      const names = {project:project.name,person:person.name};
      const withinFilter = !personId || member.id === personId;
      for (const [day,total] of Object.entries(member.daily)) {
        if (day < range.from || day > range.to) continue;
        person.activity += total;
        if (withinFilter) {
          daily.set(day,(daily.get(day) ?? 0) + total);
          activityCount += total;
        }
      }
      for (const [day,total] of Object.entries(member.completionDays ?? {})) {
        if (day >= range.from && day <= range.to) person.completed += total;
      }
      if (withinFilter) recent.push(...member.recent.filter(event=>event.at >= since && event.at < before).map(event=>({...event,...names})));
      if (personId === member.id) {
        selectedTasks.push(...member.tasks.map(task=>({...task,project:project.name})));
        selectedActivityTasks.push(...(member.activityTasks ?? []).map(task=>({...task,project:project.name})));
        selectedCompletions.push(...(member.completions ?? []).filter(task=>task.at >= since && task.at < before)
          .map(task=>({...task,project:project.name})));
      }
    }
  }
  for (const [id,person] of people) {
    person.tag = participationTag(responsible.has(id) || Boolean(workCountTotal(person.assigned)),person.member,contributors.has(id));
    if (!selectedProject && !person.tag && personId !== id && !person.activity) people.delete(id);
  }
  const selected = people.get(personId);
  const counts = selected?.assigned ?? work;
  const events = recent.sort((left,right)=>right.at.localeCompare(left.at) || right.id.localeCompare(left.id)).slice(0,reportRecentLimit);
  const completed = selectedCompletions.sort((left,right)=>right.at.localeCompare(left.at) || left.taskId.localeCompare(right.taskId))
    .slice(0,reportAssignmentLimit);
  const activityTasks = selectedActivityTasks.sort((left,right)=>right.at.localeCompare(left.at) || left.id.localeCompare(right.id))
    .slice(0,reportAssignmentLimit);
  return `${personChart(people,personId)}
    ${statsMarkup([[personId ? 'งานที่มอบหมาย' : 'งานทั้งหมด',workCountTotal(counts)],
    [personId ? 'งานมอบหมายที่เสร็จสิ้น' : 'เสร็จสิ้น',counts.done],
    [personId ? 'งานมอบหมายที่ยังเปิด' : 'ยังไม่มอบหมาย',personId ? counts.waiting + counts.active : unassigned],
    ['กิจกรรมในช่วงที่เลือก',activityCount]])}
    ${activityChart(daily,range)}
    ${selected && activityTasks.length ? `<section class="summary-panel" aria-labelledby="report-activity-tasks-title">
      ${reportHeading('report-activity-tasks-title','activity',`งานที่ ${esc(selected.name)} มีกิจกรรมในช่วงที่เลือก`,
        `มีกิจกรรมใน ${countFormat.format(selected.activityTaskCount)} งาน · แสดงสูงสุด ${reportAssignmentLimit} งานล่าสุด`)}
      <ul class="team-report-items">${activityTasks.map(task=>`<li><a href="${taskLinkPath(task.id)}">
        <span class="team-report-item-main">${reportIcon('task')}<span class="team-report-item-copy">
          <strong>${esc(task.title)}</strong><small>${esc(task.project)} · ${esc(statusLabel[task.status] ?? task.status)}</small></span></span>
        <time datetime="${esc(task.at)}">${timeFormat.format(new Date(task.at))}</time>${reportIcon('next',15)}</a></li>`).join('')}</ul>
    </section>` : ''}
    ${selected ? `<section class="summary-panel" aria-labelledby="report-assignment-title">
      ${reportHeading('report-assignment-title','assignments',`งานที่ ${esc(selected.name)} รับผิดชอบ`,
        `แสดงสูงสุด ${reportAssignmentLimit} งานจากโปรเจกต์ที่เลือก`)}
      ${selectedTasks.length ? `<ul class="team-report-items">${selectedTasks.slice(0,reportAssignmentLimit).map(task=>
        `<li><a href="${taskLinkPath(task.id)}"><span class="team-report-item-main">${reportIcon('task')}
          <span class="team-report-item-copy"><strong>${esc(task.title)}</strong><small>${esc(task.project)}</small></span></span>
          <span>${esc(statusLabel[task.status] ?? task.status)}</span>${reportIcon('next',15)}</a></li>`).join('')}</ul>`
        : '<p class="summary-empty">ยังไม่มีงานที่มอบหมายให้คนนี้</p>'}</section>` : ''}
    ${selected && completed.length ? `<section class="summary-panel" aria-labelledby="report-completions-title">
      ${reportHeading('report-completions-title','done',`งานที่ ${esc(selected.name)} ปิดในช่วงที่เลือก`,
        `ปิดงาน ${countFormat.format(selected.completed)} งาน · แสดงสูงสุด ${reportAssignmentLimit} งานล่าสุด`)}
      <ul class="team-report-items">${completed.map(task=>`<li><a href="${taskLinkPath(task.taskId)}">
        <span class="team-report-item-main">${reportIcon('done')}<span class="team-report-item-copy">
          <strong>${esc(task.title)}</strong><small>${esc(task.project)}</small></span></span>
        <time datetime="${esc(task.at)}">${timeFormat.format(new Date(task.at))}</time>${reportIcon('next',15)}</a></li>`).join('')}</ul>
    </section>` : ''}
    <section class="summary-panel" aria-labelledby="report-recent-title">
      ${reportHeading('report-recent-title','history',`กิจกรรมล่าสุด${selected ? `ของ ${esc(selected.name)}` : ''}`,
        `แสดง ${reportRecentLimit} รายการล่าสุดในช่วงที่เลือก`)}
      ${events.length ? `<ul class="team-report-items">${events.map(event=>`<li><a href="${taskLinkPath(event.taskId)}">
        <span class="team-report-item-main">${reportIcon('activity')}<span class="team-report-item-copy"><strong>${esc(event.title)}</strong>
        <small>${esc(event.person)} · ${esc(activityLabels[event.kind])}
        ${event.status ? `เป็น ${esc(statusLabel[event.status] ?? event.status)}` : ''} · ${esc(event.project)}</small></span></span>
        <time datetime="${esc(event.at)}">${timeFormat.format(new Date(event.at))}</time>${reportIcon('next',15)}</a></li>`).join('')}</ul>`
        : '<p class="summary-empty">ไม่มีกิจกรรมในช่วงที่เลือก</p>'}</section>
    <p class="team-report-note">ยอดมอบหมายอ้างอิงการมอบหมายปัจจุบัน ยอดปิดงานอ้างอิงผู้เปลี่ยนสถานะเป็นเสร็จสิ้นจากประวัติของงานที่ยังเสร็จสิ้นอยู่
      กิจกรรมอ้างอิงประวัติและความคิดเห็นในงานที่ยังอยู่ในโปรเจกต์
      ยอดงานมอบหมายนับงานและงานย่อย ส่วนงานที่มีกิจกรรมและยอดปิดงานรวมการ์ดด้วย รายการในถังขยะอยู่นอกขอบเขตรายงาน</p>`;
}

export function createTeamWorkReportPage(accountId:string, workspaceId:string, workspaceName:string, recover:()=>Promise<void>) {
  const element = document.createElement('div');
  const initialRange = latestReportRange(reportDate(Date.now()));
  element.className = 'workspace-summary team-report';
  element.innerHTML = `<header class="heading"><div><h1 tabindex="-1">${title}</h1><p data-report-workspace>${esc(workspaceName)}</p></div>
    <div class="heading-actions"><a class="secondary" href="${workspaceRoutePath('overview')}" data-page="overview">${reportIcon('back')}ภาพรวมงาน</a>
    <button type="button" class="secondary" data-report-refresh>${reportIcon('refresh')}อัปเดตข้อมูล</button></div></header>
    <div class="summary-panel team-report-filters">
      <div class="team-report-range" role="group" aria-label="ตัวกรองช่วงกิจกรรม">
        <label><span>${reportIcon('calendar',15)}ช่วงกิจกรรม</span><select data-report-period disabled>
          ${reportPresets.map(days=>`<option value="${days}"${days===reportDays ? ' selected' : ''}>${days} วันล่าสุด</option>`).join('')}
          <option value="custom">กำหนดช่วงวันที่เอง</option></select></label>
        <label>วันเริ่ม<input type="date" name="from" value="${initialRange.from}" data-native-date disabled></label>
        <label>วันสิ้นสุด<input type="date" name="to" value="${initialRange.to}" data-native-date disabled></label>
        <span class="team-report-updated" data-report-updated></span>
        <p class="team-report-range-error danger" data-report-range-error role="status" hidden></p>
      </div>
      <label><span>${reportIcon('project',15)}โปรเจกต์</span><select data-report-project disabled><option value="">ทุกโปรเจกต์</option></select></label>
      <label><span>${reportIcon('people',15)}สมาชิก</span><select data-report-member disabled><option value="">ทุกคน</option></select></label>
    </div>
    <section class="summary-panel team-report-section" data-team-donations hidden></section>
    <p class="team-report-error" role="status" hidden></p><span class="skeleton-status" role="status" data-report-status-text></span>
    <div class="team-report-content" aria-busy="true">${reportSkeletonBody()}</div>`;
  const selectProject = element.querySelector<HTMLSelectElement>('[data-report-project]')!;
  const selectMember = element.querySelector<HTMLSelectElement>('[data-report-member]')!;
  const selectPeriod = element.querySelector<HTMLSelectElement>('[data-report-period]')!;
  const fromInput = element.querySelector<HTMLInputElement>('[name=from]')!;
  const toInput = element.querySelector<HTMLInputElement>('[name=to]')!;
  const rangeError = element.querySelector<HTMLElement>('[data-report-range-error]')!;
  const refreshButton = element.querySelector<HTMLButtonElement>('[data-report-refresh]')!;
  const updated = element.querySelector<HTMLElement>('[data-report-updated]')!;
  const error = element.querySelector<HTMLElement>('.team-report-error')!;
  const status = element.querySelector<HTMLElement>('[data-report-status-text]')!;
  const body = element.querySelector<HTMLElement>('.team-report-content')!;
  const donations = element.querySelector<HTMLElement>('[data-team-donations]')!;
  const donationMoney = new Intl.NumberFormat('th-TH', { style:'currency', currency:'THB' });
  let donationRequest = 0;
  const lifetime = new AbortController();
  const listeners = {signal:lifetime.signal};
  let report:TeamWorkReport | undefined;
  let tag:string | null = null;
  let preset = reportDays;
  let requestedRange:ReportDateRange | undefined;
  let loadedQuery = '';
  let active:{query:string;controller:AbortController} | undefined;
  let checkedAt = 0;
  let invalidated = false;

  function showPresetDates(today:string) {
    const {from,to} = latestReportRange(today,preset);
    fromInput.value = from;
    toInput.value = to;
  }

  function draw(updateMembers = false) {
    if (!report) return;
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
    const person = focused?.dataset.reportPerson;
    const href = focused?.closest('a')?.getAttribute('href');
    const range = report.range;
    const project = report.projects.find(item=>item.id === selectProject.value);
    const participants = project && new Set(project.participantIds);
    const people = participants ? report.people.filter(person=>participants.has(person.id)) : report.people;
    if (updateMembers) replaceOptions(selectMember,'ทุกคน',people);
    body.innerHTML = renderReport({...report,people},project,selectMember.value,range);
    if (person || href) {
      [...body.querySelectorAll<HTMLElement>('button,a')].find(item=>
        person ? item.dataset.reportPerson === person : item.getAttribute('href') === href)?.focus({preventScroll:true});
    }
  }
  function replaceOptions(select:HTMLSelectElement, all:string, choices:{id:string;name:string}[]) {
    const selected = select.value;
    select.replaceChildren(new Option(all,''),...choices.map(choice=>new Option(choice.name,choice.id)));
    select.value = choices.some(choice=>choice.id === selected) ? selected : '';
    select.disabled = !choices.length;
  }
  function invalidate() {
    invalidated = true;
    if (!active) void refresh();
  }

  async function refresh(force = false) {
    const range = selectPeriod.value === 'custom' ? requestedRange
      : preset === reportDays ? undefined : latestReportRange(reportDate(Date.now()),preset);
    const query = range ? `?${new URLSearchParams(range)}` : '';
    if (active?.query === query || lifetime.signal.aborted || !force && !invalidated && Date.now() - checkedAt < 60_000) return;
    invalidated = false;
    active?.controller.abort();
    const request = {query,controller:new AbortController()};
    active = request;
    const signal = AbortSignal.any([lifetime.signal,request.controller.signal]);
    checkedAt = Date.now();
    refreshButton.setAttribute('aria-disabled','true');
    body.setAttribute('aria-busy','true');
    if (!report) {
      body.innerHTML = reportSkeletonBody();
      status.textContent = 'กำลังโหลดรายงานทีม';
    } else if (force) status.textContent = query === loadedQuery ? 'กำลังตรวจข้อมูลล่าสุด' : 'กำลังโหลดช่วงกิจกรรม';
    if (force) error.hidden = true;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/work-report${query}`,{
        cache:'no-store',signal,headers:{[expectedAccountHeader]:accountId,...(query === loadedQuery && tag && {'If-None-Match':tag})},
      });
      if (signal.aborted) return;
      if (response.status !== 304) {
        const data = await apiJson<TeamWorkReport>(response);
        if (signal.aborted) return;
        if (data.accountId !== accountId) { await recover(); return; }
        if (data.workspaceId !== workspaceId) throw new Error('เปิดรายงานของทีมนี้ไม่ได้');
        const firstRead = !report;
        report = data;
        loadedQuery = query;
        tag = response.headers.get('etag');
        replaceOptions(selectProject,'ทุกโปรเจกต์',report.projects);
        selectPeriod.disabled = fromInput.disabled = toInput.disabled = !report.projects.length;
        fromInput.max = toInput.max = report.today;
        if (selectPeriod.value !== 'custom') {
          fromInput.value = report.range.from;
          toInput.value = report.range.to;
        }
        draw(true);
        if (firstRead) status.textContent = 'โหลดรายงานแล้ว';
      }
      error.hidden = true;
      updated.textContent = `ตรวจข้อมูลล่าสุด ${clock.format(new Date())} น.`;
      if (force) status.textContent = response.status === 304 ? 'ข้อมูลเป็นปัจจุบัน' : 'อัปเดตรายงานแล้ว';
      void refreshDonations(signal);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof ApiError && (failure.status === 401 || failure.code === expectedAccountConflictCode)) {
        await recover();
        return;
      }
      if (failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) {
        report = undefined;
        tag = null;
        updated.textContent = '';
        replaceOptions(selectProject,'ทุกโปรเจกต์',[]);
        replaceOptions(selectMember,'ทุกคน',[]);
        selectPeriod.disabled = fromInput.disabled = toInput.disabled = true;
      }
      if (!report) body.innerHTML = '';
      status.textContent = '';
      error.hidden = false;
      error.textContent = report ? 'อัปเดตไม่ได้ กำลังแสดงข้อมูลที่โหลดไว้ ลองกดอัปเดตข้อมูลอีกครั้ง'
        : 'เปิดรายงานไม่ได้ ลองกดอัปเดตข้อมูลอีกครั้ง';
    } finally {
      if (active === request) {
        active = undefined;
        body.setAttribute('aria-busy','false');
        refreshButton.removeAttribute('aria-disabled');
        if (invalidated) void refresh();
      }
    }
  }

  async function refreshDonations(signal:AbortSignal) {
    const revision = ++donationRequest;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/donations`, {
        signal, cache:'no-store', headers:{[expectedAccountHeader]:accountId},
      });
      const data = await apiJson<{enabled:boolean;projects:{projectId:string;name:string;payments:number;amountSatang:number;transferredSatang:number}[]}>(response);
      if (signal.aborted || revision !== donationRequest) return;
      donations.hidden = !data.enabled;
      if (!data.enabled) { donations.replaceChildren(); return; }
      donations.innerHTML = `<h2>Donate แยกตามโปรเจกต์</h2><p class="team-report-note">ยอดทดสอบสะสมหลังหักยอดคืน</p>
        ${data.projects.length ? `<ul class="team-report-list">${data.projects.map(project =>
          `<li><a href="${esc(workspaceRoutePath('project', project.projectId))}">${esc(project.name)}</a>
          <strong>${donationMoney.format(project.amountSatang / 100)}</strong> · ${project.payments} รายการ
          <span>บันทึกโอนต่อแล้ว ${donationMoney.format(project.transferredSatang / 100)}</span></li>`).join('')}</ul>`
          : '<p>ยังไม่มีรายการ Donate ที่ยืนยันแล้ว</p>'}`;
    } catch (failure) {
      if (signal.aborted || revision !== donationRequest) return;
      if (!donations.hidden && !(failure instanceof ApiError && [401,403,404,409].includes(failure.status))) {
        if (!donations.querySelector('[data-donate-refresh-error]'))
          donations.insertAdjacentHTML('beforeend','<p data-donate-refresh-error role="status">อัปเดตยอด Donate ไม่สำเร็จ กำลังแสดงยอดล่าสุดที่โหลดไว้</p>');
        return;
      }
      donations.hidden = true;
      donations.replaceChildren();
    }
  }

  selectProject.addEventListener('change',()=>draw(true),listeners);
  selectMember.addEventListener('change',()=>draw(),listeners);
  selectPeriod.addEventListener('change',()=>{
    if (!report) return;
    rangeError.hidden = true;
    if (selectPeriod.value === 'custom') {
      const range = {from:fromInput.value,to:toInput.value};
      if (!validReportRange(range.from,range.to,report.today)) {
        rangeError.textContent = !range.from || !range.to ? 'เลือกวันเริ่มและวันสิ้นสุด' :
          'วันสิ้นสุดต้องตรงกับหรืออยู่หลังวันเริ่ม และไม่เกินวันนี้';
        rangeError.hidden = false;
        return;
      }
      requestedRange = range;
      void refresh(true);
      return;
    }
    preset = Number(selectPeriod.value);
    requestedRange = undefined;
    showPresetDates(report.today);
    void refresh(true);
  },listeners);
  for (const input of [fromInput,toInput]) input.addEventListener('change',()=>{
    selectPeriod.value = 'custom';
    selectPeriod.dispatchEvent(new Event('change',{bubbles:true}));
  },listeners);
  refreshButton.addEventListener('click',()=>void refresh(true),listeners);
  body.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-report-person]');
    if (!button) return;
    selectMember.value = selectMember.value === button.dataset.reportPerson ? '' : button.dataset.reportPerson!;
    selectMember.dispatchEvent(new Event('change',{bubbles:true}));
  },listeners);
  return {element,workspaceId,accountId,refresh,invalidate,dispose:()=>lifetime.abort(),
    updateName:(name:string)=>{ element.querySelector<HTMLElement>('[data-report-workspace]')!.textContent = name; }};
}
