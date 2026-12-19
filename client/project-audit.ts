import { auditActions, auditCursorUnavailable, auditEntities, auditIncompleteRecordNote, legacyTaskHistoryNotice, type AuditOptions, type AuditValues, type ProjectAudit } from '../shared/project-audit';
import { publicationStatusLabel } from '../shared/project-publication';
import { workResponsibilityLabel } from '../shared/work-access';
import { checklistStateLabel } from '../shared/task-checklist';
import { visibleFormControl } from './form-controls';
import type { Project, Task } from './types';
import { api, contentSkeleton, esc, icon, priorityLabel, statusLabel } from './ui';

const auditLocation = {entity:'auditEntity',action:'auditAction',actor:'auditActor',item:'auditItem',
  from:'auditFrom',to:'auditTo',before:'auditBefore'} as const;
export const auditLocationKeys = ['audit',...Object.values(auditLocation)] as const;
type AuditFilter = Record<keyof typeof auditLocation,string>;

export function writeAuditLocation(url:URL, filters:AuditFilter|null) {
  for (const key of auditLocationKeys) url.searchParams.delete(key);
  if (!filters) return;
  url.searchParams.set('audit','1');
  for (const [name,key] of Object.entries(auditLocation)) {
    const value = filters[name as keyof AuditFilter];
    if (value) url.searchParams.set(key,value);
  }
}
const entities = {project:'โปรเจกต์',work:'งานหลัก',card:'การ์ด',subtask:'งานย่อย',membership:'สมาชิก',sharing:'การแชร์',donate:'Donate'};
const actions = {create:'สร้าง',update:'แก้ไข',move:'ย้าย',delete:'ลบ',restore:'กู้คืน',sequence:'ตั้งลำดับงาน',checklist:'เปลี่ยนเช็กลิสต์',
  role:'เปลี่ยนบทบาท',invite:'ส่งคำเชิญ',decision:'เปลี่ยนสถานะคำเชิญ',
  publish:'เผยแพร่สาธารณะ', 'publish-request':'ขอเผยแพร่', 'publish-approve':'อนุมัติเผยแพร่', 'publish-reject':'ปฏิเสธการเผยแพร่', 'publish-revoke':'เพิกถอนการเผยแพร่',
  'publish-revision-request':'ส่งฉบับแก้', 'publish-revision-approve':'อนุมัติฉบับแก้', 'publish-revision-reject':'ปฏิเสธฉบับแก้'};
const fieldLabels = {name:'ชื่อ',title:'ชื่องาน',status:'สถานะ',priority:'ความสำคัญ',blocked:'ติดปัญหา',startDate:'วันที่เริ่ม',dueDate:'กำหนดส่ง',
  projectVisible:'เห็นโปรเจกต์',projectDetailsReadable:'อ่านรายละเอียดโปรเจกต์',projectRequestsAllowed:'ขอเข้าร่วมโปรเจกต์',
  projectTeamPublished:'เผยแพร่ให้สมาชิกในทีม',
  projectCopyEnabled:'เปิดให้คัดลอกโปรเจกต์',
  workflow:'กระบวนการ',requiresTest:'ขั้นทดสอบ',color:'สี',projectId:'โปรเจกต์',assigneeIds:'ผู้รับผิดชอบ',detailsEdited:'แก้ไขรายละเอียด',
  description:'คำอธิบายโปรเจกต์',repositoryUrls:'ลิงก์ GitHub',workspace:'พื้นที่ทำงาน',
  parent:'งานหลัก',column:'คอลัมน์',deleted:'ถูกลบ',affectedCount:'จำนวนที่ได้รับผล',role:'บทบาท',projectResponsibility:'รับผิดชอบโปรเจกต์',executionMode:'รูปแบบการทำงาน',dependencyIds:'งานที่ต้องรอ',
  publicationStatus:'การเผยแพร่',publicationRevisionStatus:'ฉบับแก้',selectedCount:'จำนวนงานในคำขอเผยแพร่',reason:'เหตุผล',
  donateEnabled:'เปิด Donate',donateDestination:'ปลายทาง Donate',donateMethod:'วิธีรับบริจาค',donateDestinationChanged:'ยืนยันปลายทางใหม่',
  restricted:'จำกัดสิทธิ์เฉพาะงาน',workMemberIds:'สมาชิกงาน',contributorIds:'ผู้ร่วมงาน'};
const collaborationStates = {pending_review:'รอทบทวน',pending_approval:'รออนุมัติ',objected:'คัดค้าน',pending_acceptance:'รอตอบรับ',
  accepted:'ตอบรับแล้ว',declined:'ปฏิเสธ',cancelled:'ยกเลิก',revoked:'เพิกถอน',denied:'ไม่อนุมัติ'};
const roles = {member:'ผู้เยี่ยมชม',manager:'ผู้ช่วยจัดการโปรเจกต์',responsible:'ผู้ร่วมรับผิดชอบ',helper:'ผู้ช่วย',advisor:'ที่ปรึกษา'};
const timeFormat = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});

type Context = {
  location: URL;
  updateLocation: (filters:AuditFilter | null) => void;
  restoreFocus: () => void;
  taskTitle: (id:string) => string | undefined;
  personName: (id:string) => string | undefined;
  projectName: (id:string) => string | undefined;
  openTask: (id:Task['id']) => void;
};

export function openProjectAudit(project:Project, ctx:Context) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog project-audit-dialog';
  dialog.setAttribute('aria-labelledby','project-audit-title');
  const select = (name:string,label:string,values:readonly string[],labels:Record<string,string>,current:string | null) =>
    `<label class="field">${label}<select name="${name}"><option value="">ทั้งหมด</option>${values.map(value=>
      `<option value="${value}"${value === current ? ' selected' : ''}>${labels[value]}</option>`).join('')}</select></label>`;
  const initial = (field:keyof AuditFilter) => ctx.location.searchParams.get(auditLocation[field]) ?? '';
  const choice = (name:'actor'|'item',label:string) => `<div data-audit-choice>
    <label class="field" hidden>${label}<select name="${name}">
      ${initial(name) ? `<option value="${esc(initial(name))}">ตัวเลือกตามลิงก์</option>` : '<option value="">ทั้งหมด</option>'}
    </select></label><div class="field" data-audit-choice-loading aria-hidden="true">${label}
      <span class="skeleton skeleton-control"></span></div></div>`;
  const date = (name:'from'|'to', label:string) =>
    `<label class="field">${label}<input type="date" name="${name}" value="${esc(initial(name))}"></label>`;
  dialog.innerHTML = `<div class="dialog-head"><h2 id="project-audit-title">ประวัติโปรเจกต์ · ${esc(project.name)}</h2>
    <button class="icon-btn" type="button" data-close aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body">
      <form class="project-audit-filters">${select('entity','ประเภท',auditEntities,entities,initial('entity'))}
        ${select('action','การเปลี่ยนแปลง',auditActions,actions,initial('action'))}
        ${choice('actor','ผู้ดำเนินการ')}${choice('item','งานหรือการ์ด')}${date('from','ตั้งแต่วันที่')}${date('to','ถึงวันที่')}
        <div class="project-audit-filter-actions"><span class="form-help">วันที่อิงเวลาไทย</span>
          <button type="button" class="secondary" data-clear-audit-filters hidden>ล้างตัวกรอง</button></div>
      </form>
      <div data-audit-events></div>
      <div class="form-footer"><button type="button" class="secondary" data-first hidden>หน้าแรก</button>
        <button type="button" class="secondary" data-next hidden>หน้าถัดไป</button></div>
    </div>`;
  const form = dialog.querySelector('form');
  const panel = dialog.querySelector('[data-audit-events]');
  const first = dialog.querySelector<HTMLButtonElement>('[data-first]');
  const next = dialog.querySelector<HTMLButtonElement>('[data-next]');
  let cursor = initial('before');
  let nextCursor = '';
  let epoch = 0;
  let populated = false;
  const close = () => { if (dialog.open) dialog.close(); };
  const dismiss = () => {ctx.updateLocation(null); close();};
  const actor = form.querySelector<HTMLSelectElement>('[name="actor"]');
  const item = form.querySelector<HTMLSelectElement>('[name="item"]');
  const clear = form.querySelector<HTMLButtonElement>('[data-clear-audit-filters]');

  function setChoices(field:HTMLSelectElement, values:readonly (readonly [string,string])[]) {
    const picked = field.value;
    const choices = [['','ทั้งหมด'],...values];
    if (picked && !values.some(([id])=>id === picked)) choices.push([picked,'ตัวเลือกนี้ไม่พร้อมใช้งาน']);
    const current = Array.from(field.options,option=>[option.value,option.label]);
    if (JSON.stringify(current) !== JSON.stringify(choices)) {
      field.replaceChildren(...choices.map(([id,label])=>new Option(label,id,false,id === picked)));
    }
    const holder = field.closest<HTMLElement>('[data-audit-choice]');
    holder.querySelector('label').hidden = false;
    holder.querySelector<HTMLElement>('[data-audit-choice-loading]').hidden = true;
  }

  function renderOptions(choices:AuditOptions) {
    setChoices(actor,choices.actors.map(person=>[person.id,person.name]));
    setChoices(item,choices.items.map(record=>[record.id,`${entities[record.entity]} · ${record.title}`]));
  }

  function format(field:string,value:AuditValues[string]) {
    if (value === null || value === '') return '—';
    if (field === 'status') return statusLabel[value as string] ?? collaborationStates[value as string] ?? String(value);
    if (field === 'publicationStatus') return publicationStatusLabel[value as string] ?? String(value);
    if (field === 'publicationRevisionStatus') return ({pending:'รออนุมัติ', published:'อนุมัติแล้ว', rejected:'ไม่อนุมัติ', revoked:'ยกเลิกแล้ว'}[String(value)] ?? String(value));
    if (field === 'priority') return priorityLabel[value as string] ?? String(value);
    if (field === 'role') return roles[value as string] ?? String(value);
    if (field === 'executionMode') return value === 'sequential' ? 'ต่อเนื่อง' : 'คู่ขนาน';
    if (field === 'projectId') return ctx.projectName(String(value)) ?? 'โปรเจกต์ที่ไม่พร้อมใช้งาน';
    if (typeof value === 'boolean') return value ? 'ใช่' : 'ไม่';
    if (!Array.isArray(value)) return String(value);
    if (field === 'repositoryUrls') return value.join(', ') || '—';
    const lookup = ['assigneeIds','workMemberIds','contributorIds'].includes(field) ? ctx.personName : ctx.taskTitle;
    return value.map(id=>lookup(id) ?? 'รายการที่ไม่พร้อมใช้งาน').join(', ') || '—';
  }

  function rows(result:ProjectAudit) {
    const legacyBanner = result.hasLegacyTaskHistory
      ? `<p class="form-help" data-legacy-task-history role="status">${esc(legacyTaskHistoryNotice(result.events.length > 0))}</p>`
      : '';
    if (!result.events.length) return legacyBanner || '<p class="form-help" role="status">ยังไม่มีประวัติที่ตรงกับตัวกรอง</p>';
    return `${legacyBanner}<ol class="project-audit-events">${result.events.map(event=>{
      const fields = new Set([...Object.keys(event.before),...Object.keys(event.after)]);
      fields.delete('contributionEdited');
      const incompleteNote = auditIncompleteRecordNote(event);
      const contribution = event.contribution;
      const checklist = event.checklistChange;
      const change = contribution ? {label:'หน้าที่ของ',name:contribution.personName,
        before:workResponsibilityLabel(contribution.before),after:workResponsibilityLabel(contribution.after)}
        : checklist ? {label:'รายการเช็กลิสต์',name:checklist.title,before:checklistStateLabel(checklist.before),after:checklistStateLabel(checklist.after)} : null;
      const title = `${entities[event.entity]} · ${event.title}`;
      const linkable = ['work','card','subtask'].includes(event.entity) && ctx.taskTitle(event.entityId);
      return `<li><div class="project-audit-event-title"><strong>${linkable ? `<button type="button" class="text-btn" data-task="${esc(event.entityId)}">${esc(title)}</button>` : esc(title)}</strong>
        <time datetime="${esc(event.createdAt)}">${esc(timeFormat.format(new Date(event.createdAt)))}</time></div>
        <p class="form-help">${actions[event.action]} · ${esc(event.actorName)}</p>${change ? `<dl class="project-audit-comparison">
          <dt>${change.label}</dt><dd>${esc(change.name)}</dd>
          <dt>ก่อนแก้ไข</dt><dd>${esc(change.before)}</dd>
          <dt>หลังแก้ไข</dt><dd>${esc(change.after)}</dd></dl>` : fields.size ? `<dl>${[...fields].map(field=>{
          const previous = field in event.before ? format(field,event.before[field]) : '';
          const value = field in event.after ? format(field,event.after[field]) : '—';
          return `<dt>${esc(fieldLabels[field] ?? field)}</dt><dd>${previous ? `${esc(previous)} → ` : ''}${esc(value)}</dd>`;
        }).join('')}</dl>` : ''}
        ${incompleteNote ? `<p class="form-help">${esc(incompleteNote)}</p>` : ''}</li>`;
    }).join('')}</ol>`;
  }

  async function load(record = true) {
    const ticket = ++epoch;
    const filters = new FormData(form);
    const picked = {entity:String(filters.get('entity') ?? ''),action:String(filters.get('action') ?? ''),
      actor:actor.value,item:item.value,from:String(filters.get('from') ?? ''),to:String(filters.get('to') ?? ''),before:cursor};
    clear.hidden = !Object.values(picked).some(Boolean);
    if (record) ctx.updateLocation(picked);
    const query = new URLSearchParams(Object.entries(picked).filter(([,value])=>value));
    query.set('options','1');
    panel.setAttribute('aria-busy','true');
    if (!populated) panel.innerHTML = contentSkeleton('กำลังโหลดประวัติโปรเจกต์…','list');
    next.disabled = first.disabled = true;
    try {
      const data = await api<ProjectAudit>(`/api/projects/${encodeURIComponent(project.id)}/audit?${query}`);
      if (ticket !== epoch || !dialog.open) return;
      renderOptions(data.options ?? {actors:[],items:[]});
      panel.innerHTML = rows(data);
      populated = true;
      nextCursor = data.next ?? '';
      next.hidden = !nextCursor;
      first.hidden = !cursor;
    } catch (failure) {
      if (ticket !== epoch || !dialog.open) return;
      if (cursor && failure.code === auditCursorUnavailable) {
        cursor = '';
        void load();
        return;
      }
      if (failure.status === 404 || failure.status === 403) { panel.replaceChildren(); next.hidden = first.hidden = true; populated = false; }
      nextCursor = '';
      next.hidden = true;
      if (!populated) renderOptions({actors:[],items:[]});
      panel.querySelector('[data-audit-error]')?.remove();
      if (!populated) panel.replaceChildren();
      panel.insertAdjacentHTML('afterbegin',`<div data-audit-error><p role="alert">${esc(failure.message || 'โหลดประวัติไม่ได้')}</p><button type="button" class="secondary" data-retry>ลองใหม่</button></div>`);
    } finally {
      if (ticket === epoch && dialog.open) {panel.removeAttribute('aria-busy'); next.disabled = first.disabled = false;}
    }
  }

  form.addEventListener('change',()=>{cursor = ''; void load();});
  form.addEventListener('submit',event=>event.preventDefault());
  clear.addEventListener('click',()=>{
    const fields = [...form.querySelectorAll<HTMLInputElement|HTMLSelectElement>('input,select')];
    for (const field of fields) field.value = '';
    fields[0].dispatchEvent(new Event('change',{bubbles:true}));
    visibleFormControl(fields[0]).focus({preventScroll:true});
  });
  next.addEventListener('click',()=>{cursor = nextCursor; void load();});
  first.addEventListener('click',()=>{cursor = ''; void load();});
  panel.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (button?.dataset.task) { dismiss(); ctx.openTask(button.dataset.task); }
    else if (button?.hasAttribute('data-retry')) void load(false);
  });
  dialog.querySelector('[data-close]').addEventListener('click',dismiss);
  dialog.addEventListener('cancel',event=>{event.preventDefault(); dismiss();});
  dialog.addEventListener('close',()=>{++epoch; dialog.remove(); ctx.restoreFocus();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return close;
}
