import { taskLinkPath, workspaceRoutePath } from '../shared/routes';
import { emptyWorkCounts, reportAssignmentLimit, reportDate, reportDays, reportDayStart, reportRecentLimit, workCountTotal,
  type ReportActivity, type ReportTask, type TeamWorkReport, type WorkCounts } from '../shared/team-work-report';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account';
import { apiJson, ApiError, avatar, esc, icon, statusLabel } from './ui';

const title = 'รายงานการทำงานของทีม';
const dateFormat = new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',timeZone:'Asia/Bangkok'});
const timeFormat = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
const clock = new Intl.DateTimeFormat('th-TH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'});
const countFormat = new Intl.NumberFormat('th-TH');
const categories = [
  ['waiting','รอดำเนินการ'],['active','อยู่ระหว่างทำ'],['done','เสร็จสิ้น'],['stopped','ยกเลิกหรือปิด'],
] as const;
const activityLabels = {create:'สร้างงาน',edit:'แก้ไขงาน',status:'เปลี่ยนสถานะ',checklist:'อัปเดตเช็กลิสต์',
  role:'ปรับผู้ร่วมงาน',comment:'แสดงความคิดเห็น'};
const statGlyphs = ['layers','circle-check-big','clock','activity'] as const;
const statsMarkup = (stats?:[string,number][]) => `<div class="stats summary-stats team-report-stats"${stats ? ' aria-label="สรุปงานในทีม"' : ' aria-hidden="true"'}>
  ${(stats ?? Array.from({length:4},()=>null)).map((stat,index)=>`<div class="stat">
    <span class="stat-icon${stat ? '' : ' skeleton'}">${stat ? icon(statGlyphs[index],19) : ''}</span>
    <span class="summary-stat-copy">${stat ? `<span>${stat[0]}</span><strong>${countFormat.format(stat[1])}</strong>`
      : '<span class="skeleton skeleton-medium"></span><strong class="skeleton skeleton-number"></strong>'}</span>
  </div>`).join('')}</div>`;

function reportSkeletonBody() {
  return `<div aria-hidden="true">${statsMarkup()}
    <div class="summary-panel team-report-skeleton-chart"><header><span class="skeleton skeleton-medium"></span></header>
      <div>${[36,61,46,74,31,50,66].map(size=>`<span class="skeleton" style="height:${size}%"></span>`).join('')}</div>
    </div>
    <div class="summary-panel team-report-skeleton-rows"><header><span class="skeleton skeleton-medium"></span></header>
      ${Array.from({length:3},()=>`<div class="team-report-person">
        <span class="team-report-person-identity"><span class="skeleton skeleton-avatar"></span><span class="skeleton skeleton-medium"></span></span>
        <span class="skeleton skeleton-medium"></span><span class="skeleton team-report-skeleton-count"></span><span class="skeleton team-report-skeleton-arrow"></span>
      </div>`).join('')}
    </div></div>`;
}

export function teamReportSkeleton() {
  return `<div class="workspace-summary team-report" role="status"><span class="skeleton-status">กำลังโหลดรายงานทีม…</span>
    <div aria-hidden="true"><header class="heading"><div class="skeleton-stack"><span class="skeleton skeleton-heading"></span>
    <span class="skeleton skeleton-medium"></span></div><span class="skeleton skeleton-control skeleton-top-action"></span></header>
    <div class="summary-panel team-report-filters">${Array.from({length:3},()=>'<span class="skeleton skeleton-control"></span>').join('')}</div>
    ${reportSkeletonBody()}</div></div>`;
}

export function teamReportUnavailable() {
  return `<div class="workspace-summary team-report"><header class="heading"><h1 tabindex="-1">${title}</h1>
    <a class="secondary" href="${workspaceRoutePath('overview')}" data-page="overview">${icon('arrow-left',16)}ภาพรวมงาน</a></header>
    <section class="summary-panel"><p class="summary-empty">เลือกพื้นที่ทำงานของทีมเพื่อดูรายงานการทำงาน</p></section></div>`;
}

type ProjectActivity = ReportActivity & { project:string; person:string };
type AssignedTask = ReportTask & { project:string };
type PersonReport = TeamWorkReport['people'][number] & {assigned:WorkCounts; activity:number};

function addCounts(target:WorkCounts, counts:WorkCounts) {
  for (const [key] of categories) target[key] += counts[key];
}

function activityChart(daily:Map<string,number>, today:string, days:number) {
  const dataset = Array.from({length:days},(_,index)=>{
    const day = reportDate(reportDayStart(today),index + 1 - days);
    return {day,label:dateFormat.format(reportDayStart(day)),total:daily.get(day) ?? 0};
  });
  const step = Math.max(1,Math.ceil(Math.max(...dataset.map(day=>day.total)) / 4));
  const peak = step * 4;
  return `<section class="summary-panel team-report-trend" aria-labelledby="report-trend-title">
    <header><h2 id="report-trend-title">กิจกรรมตามวัน</h2><p>${dataset[0].label} ถึง ${dataset.at(-1)!.label} · เวลาไทย</p></header>
    <div class="team-report-chart" role="group" aria-label="จำนวนกิจกรรมรายวัน" style="--report-days:${days}">
      <div class="team-report-chart-scale" aria-hidden="true">
        ${[4,3,2,1,0].map(tick=>`<span>${countFormat.format(tick * step)}</span>`).join('')}
      </div>
      ${dataset.map(({day,label,total},index)=>`<div class="team-report-day" title="${label} · ${total} กิจกรรม">
        <span class="skeleton-status">${label} ${total} กิจกรรม</span>
        <span class="team-report-chart-track" aria-hidden="true"><span class="team-report-chart-bar" style="--report-value:${total / peak * 100}%">
          ${days === 7 && total ? `<b>${total}</b>` : ''}</span></span>
        <time datetime="${day}" aria-hidden="true">${days === 7 || index % 7 === 0 && index < days - 3 || index === days - 1 ? label : ''}</time>
      </div>`).join('')}
    </div></section>`;
}

function personChart(people:Map<string,PersonReport>, selected:string) {
  const peak = Math.max(1,...[...people.values()].map(person=>workCountTotal(person.assigned)));
  return `<section class="summary-panel team-report-people" aria-labelledby="report-people-title">
    <header><h2 id="report-people-title">งานที่รับผิดชอบและกิจกรรมรายคน</h2>
      <p>งานที่มอบหมายร่วมกันนับให้ทุกผู้รับผิดชอบ เลือกชื่อเพื่อดูงานและกิจกรรมของคนนั้น</p></header>
    ${people.size ? `<ul class="team-report-legend" aria-label="สถานะงาน">${categories.map(([key,label])=>
      `<li><span data-report-status="${key}"></span>${label}</li>`).join('')}</ul>
      <ul class="team-report-person-list">${[...people].map(([id,person])=>`<li>
        <button type="button" class="team-report-person" data-report-person="${esc(id)}" aria-pressed="${selected === id}">
          <span class="team-report-person-identity"><span aria-hidden="true">${avatar(person)}</span>
            <span class="team-report-person-name"><strong>${esc(person.name)}</strong>${person.member ? '' : '<small>นอกทีม</small>'}</span></span>
          <span><span class="team-report-person-track" aria-hidden="true">${categories.map(([key])=>
            `<span data-report-status="${key}" style="width:${person.assigned[key] / peak * 100}%"></span>`).join('')}</span>
          <span class="team-report-person-counts">${categories.filter(([key])=>person.assigned[key]).map(([key,label])=>
            `${label} ${person.assigned[key]}`).join(' · ') || 'ยังไม่มีงานที่มอบหมาย'}</span></span>
          <span class="team-report-activity-count"><strong>${countFormat.format(person.activity)}</strong> กิจกรรม</span>${icon('chevron-right',15)}
        </button></li>`).join('')}</ul>` : '<p class="summary-empty">ยังไม่มีสมาชิกที่จะแสดง</p>'}
    </section>`;
}

function renderReport(report:TeamWorkReport, projectId:string, personId:string, days:number) {
  if (!report.projects.length) return '<section class="summary-panel"><p class="summary-empty">ยังไม่มีโปรเจกต์ในทีมนี้</p></section>';
  const projectRows = report.projects.filter(project=>!projectId || project.id === projectId);
  const firstDay = reportDate(reportDayStart(report.today),1 - days);
  const since = new Date(reportDayStart(firstDay)).toISOString();
  const work = emptyWorkCounts();
  const people = new Map<string,PersonReport>(report.people.map(person=>
    [person.id,{...person,assigned:emptyWorkCounts(),activity:0}]));
  const daily = new Map<string,number>();
  const recent:ProjectActivity[] = [];
  const selectedTasks:AssignedTask[] = [];
  let activityCount = 0;
  let unassigned = 0;
  for (const project of projectRows) {
    addCounts(work,project.work);
    unassigned += project.unassigned;
    for (const member of project.members) {
      const person = people.get(member.id)!;
      addCounts(person.assigned,member.assigned);
      const names = {project:project.name,person:person.name};
      const withinFilter = !personId || member.id === personId;
      for (const [day,total] of Object.entries(member.daily)) {
        if (day < firstDay) continue;
        person.activity += total;
        if (withinFilter) {
          daily.set(day,(daily.get(day) ?? 0) + total);
          activityCount += total;
        }
      }
      if (withinFilter) recent.push(...member.recent.filter(event=>event.at >= since).map(event=>({...event,...names})));
      if (personId === member.id) selectedTasks.push(...member.tasks.map(task=>({...task,project:project.name})));
    }
  }
  for (const [id,person] of people) {
    if (!person.member && personId !== id && !person.activity && !workCountTotal(person.assigned)) people.delete(id);
  }
  const selected = people.get(personId);
  const counts = selected?.assigned ?? work;
  const events = recent.sort((left,right)=>right.at.localeCompare(left.at) || right.id.localeCompare(left.id)).slice(0,reportRecentLimit);
  return `${statsMarkup([[personId ? 'งานที่รับผิดชอบ' : 'งานทั้งหมด',workCountTotal(counts)],
    ['เสร็จสิ้น',counts.done],[personId ? 'งานที่ยังเปิด' : 'ยังไม่มอบหมาย',personId ? counts.waiting + counts.active : unassigned],
    ['กิจกรรมในช่วงที่เลือก',activityCount]])}
    ${activityChart(daily,report.today,days)}
    ${personChart(people,personId)}
    ${selected ? `<section class="summary-panel" aria-labelledby="report-assignment-title"><header>
      <h2 id="report-assignment-title">งานที่ ${esc(selected.name)} รับผิดชอบ</h2>
      <p>แสดงสูงสุด ${reportAssignmentLimit} งานจากโปรเจกต์ที่เลือก</p></header>
      ${selectedTasks.length ? `<ul class="team-report-items">${selectedTasks.slice(0,reportAssignmentLimit).map(task=>
        `<li><a href="${taskLinkPath(task.id)}"><span><strong>${esc(task.title)}</strong><small>${esc(task.project)}</small></span>
          <span>${esc(statusLabel[task.status] ?? task.status)}</span>${icon('chevron-right',15)}</a></li>`).join('')}</ul>`
        : '<p class="summary-empty">ยังไม่มีงานที่มอบหมายให้คนนี้</p>'}</section>` : ''}
    <section class="summary-panel" aria-labelledby="report-recent-title"><header><h2 id="report-recent-title">กิจกรรมล่าสุด${selected ? `ของ ${esc(selected.name)}` : ''}</h2>
      <p>แสดง ${reportRecentLimit} รายการล่าสุดในช่วงที่เลือก</p></header>
      ${events.length ? `<ul class="team-report-items">${events.map(event=>`<li><a href="${taskLinkPath(event.taskId)}">
        <span><strong>${esc(event.title)}</strong><small>${esc(event.person)} · ${esc(activityLabels[event.kind])}
        ${event.status ? `เป็น ${esc(statusLabel[event.status] ?? event.status)}` : ''} · ${esc(event.project)}</small></span>
        <time datetime="${esc(event.at)}">${timeFormat.format(new Date(event.at))}</time>${icon('chevron-right',15)}</a></li>`).join('')}</ul>`
        : '<p class="summary-empty">ไม่มีกิจกรรมในช่วงที่เลือก</p>'}</section>
    <p class="team-report-note">ยอดงานอ้างอิงสถานะและผู้รับผิดชอบปัจจุบัน กิจกรรมอ้างอิงประวัติและความคิดเห็นในงานที่ยังอยู่ในโปรเจกต์
      การ์ดที่แสดงเฉพาะบนบอร์ดและงานในถังขยะอยู่นอกขอบเขตรายงาน</p>`;
}

export function createTeamWorkReportPage(accountId:string, workspaceId:string, workspaceName:string, recover:()=>Promise<void>) {
  const element = document.createElement('div');
  element.className = 'workspace-summary team-report';
  element.innerHTML = `<header class="heading"><div><h1 tabindex="-1">${title}</h1><p data-report-workspace>${esc(workspaceName)}</p></div>
    <div class="heading-actions"><a class="secondary" href="${workspaceRoutePath('overview')}" data-page="overview">${icon('arrow-left',16)}ภาพรวมงาน</a>
    <button type="button" class="secondary" data-report-refresh>${icon('refresh-cw',16)}อัปเดตข้อมูล</button></div></header>
    <div class="summary-panel team-report-filters">
      <label>โปรเจกต์<select data-report-project disabled><option value="">ทุกโปรเจกต์</option></select></label>
      <label>สมาชิก<select data-report-member disabled><option value="">ทุกคน</option></select></label>
      <label>ช่วงกิจกรรม<select data-report-period disabled><option value="7">7 วันล่าสุด</option><option value="${reportDays}" selected>${reportDays} วันล่าสุด</option></select></label>
      <span class="team-report-updated" data-report-updated></span></div>
    <p class="team-report-error" role="status" hidden></p><span class="skeleton-status" role="status" data-report-status-text></span>
    <div class="team-report-content" aria-busy="true">${reportSkeletonBody()}</div>`;
  const selectProject = element.querySelector<HTMLSelectElement>('[data-report-project]')!;
  const selectMember = element.querySelector<HTMLSelectElement>('[data-report-member]')!;
  const selectPeriod = element.querySelector<HTMLSelectElement>('[data-report-period]')!;
  const refreshButton = element.querySelector<HTMLButtonElement>('[data-report-refresh]')!;
  const updated = element.querySelector<HTMLElement>('[data-report-updated]')!;
  const error = element.querySelector<HTMLElement>('.team-report-error')!;
  const status = element.querySelector<HTMLElement>('[data-report-status-text]')!;
  const body = element.querySelector<HTMLElement>('.team-report-content')!;
  const lifetime = new AbortController();
  const listeners = {signal:lifetime.signal};
  let report:TeamWorkReport | undefined;
  let tag:string | null = null;
  let pending = false;
  let checkedAt = 0;

  function draw() {
    if (!report) return;
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
    const person = focused?.dataset.reportPerson;
    const href = focused?.closest('a')?.getAttribute('href');
    body.innerHTML = renderReport(report,selectProject.value,selectMember.value,Number(selectPeriod.value));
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
  async function refresh(force = false) {
    if (pending || lifetime.signal.aborted || !force && Date.now() - checkedAt < 60_000) return;
    pending = true;
    checkedAt = Date.now();
    refreshButton.setAttribute('aria-disabled','true');
    if (!report) {
      body.innerHTML = reportSkeletonBody();
      body.setAttribute('aria-busy','true');
      status.textContent = 'กำลังโหลดรายงานทีม';
    } else if (force) status.textContent = 'กำลังตรวจข้อมูลล่าสุด';
    if (force) error.hidden = true;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/work-report`,{
        cache:'no-store',signal:lifetime.signal,headers:{[expectedAccountHeader]:accountId,...(tag && {'If-None-Match':tag})},
      });
      if (response.status !== 304) {
        const data = await apiJson<TeamWorkReport>(response);
        if (lifetime.signal.aborted) return;
        if (data.accountId !== accountId) { await recover(); return; }
        if (data.workspaceId !== workspaceId) throw new Error('เปิดรายงานของทีมนี้ไม่ได้');
        const firstRead = !report;
        report = data;
        tag = response.headers.get('etag');
        replaceOptions(selectProject,'ทุกโปรเจกต์',report.projects);
        replaceOptions(selectMember,'ทุกคน',report.people);
        selectPeriod.disabled = !report.projects.length;
        draw();
        if (firstRead) status.textContent = 'โหลดรายงานแล้ว';
      }
      error.hidden = true;
      updated.textContent = `ตรวจข้อมูลล่าสุด ${clock.format(new Date())} น.`;
      if (force) status.textContent = response.status === 304 ? 'ข้อมูลเป็นปัจจุบัน' : 'อัปเดตรายงานแล้ว';
    } catch (failure) {
      if (lifetime.signal.aborted) return;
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
        selectPeriod.disabled = true;
      }
      if (!report) body.innerHTML = '';
      status.textContent = '';
      error.hidden = false;
      error.textContent = report ? 'อัปเดตไม่ได้ กำลังแสดงข้อมูลที่โหลดไว้ ลองกดอัปเดตข้อมูลอีกครั้ง'
        : 'เปิดรายงานไม่ได้ ลองกดอัปเดตข้อมูลอีกครั้ง';
    } finally {
      pending = false;
      body.setAttribute('aria-busy','false');
      refreshButton.removeAttribute('aria-disabled');
    }
  }

  for (const select of [selectProject,selectMember,selectPeriod]) select.addEventListener('change',draw,listeners);
  refreshButton.addEventListener('click',()=>void refresh(true),listeners);
  body.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-report-person]');
    if (!button) return;
    selectMember.value = selectMember.value === button.dataset.reportPerson ? '' : button.dataset.reportPerson!;
    selectMember.dispatchEvent(new Event('change',{bubbles:true}));
  },listeners);
  return {element,workspaceId,accountId,refresh,dispose:()=>lifetime.abort(),
    updateName:(name:string)=>{ element.querySelector<HTMLElement>('[data-report-workspace]')!.textContent = name; }};
}
