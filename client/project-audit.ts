import { auditActions, auditEntities, type AuditValues, type ProjectAudit } from '../shared/project-audit';
import { publicationStatusLabel } from '../shared/project-publication';
import type { Project, Task } from './types';
import { api, contentSkeleton, esc, icon, priorityLabel, statusLabel } from './ui';

export const auditLocationKeys = ['audit','auditEntity','auditAction','auditBefore'] as const;
type AuditFilter = { entity:string; action:string; before:string };
const entities = {project:'โปรเจกต์',work:'งานหลัก',card:'การ์ด',subtask:'งานย่อย',membership:'สมาชิก',sharing:'การแชร์',donate:'Donate'};
const actions = {create:'สร้าง',update:'แก้ไข',move:'ย้าย',delete:'ลบ',restore:'กู้คืน',sequence:'ตั้งลำดับงาน',role:'เปลี่ยนบทบาท',invite:'ส่งคำเชิญ',decision:'เปลี่ยนสถานะคำเชิญ',
  'publish-request':'ขอเผยแพร่', 'publish-approve':'อนุมัติเผยแพร่', 'publish-reject':'ปฏิเสธการเผยแพร่', 'publish-revoke':'เพิกถอนการเผยแพร่',
  'publish-revision-request':'ส่งฉบับแก้', 'publish-revision-approve':'อนุมัติฉบับแก้', 'publish-revision-reject':'ปฏิเสธฉบับแก้'};
const fieldLabels = {name:'ชื่อ',title:'ชื่องาน',status:'สถานะ',priority:'ความสำคัญ',blocked:'ติดปัญหา',startDate:'วันที่เริ่ม',dueDate:'กำหนดส่ง',
  workflow:'กระบวนการ',requiresTest:'ขั้นทดสอบ',color:'สี',projectId:'โปรเจกต์',assigneeIds:'ผู้รับผิดชอบ',detailsEdited:'แก้ไขรายละเอียด',
  description:'คำอธิบายโปรเจกต์',repositoryUrls:'ลิงก์ GitHub',
  parent:'งานหลัก',column:'คอลัมน์',deleted:'ถูกลบ',affectedCount:'จำนวนที่ได้รับผล',role:'บทบาท',executionMode:'รูปแบบการทำงาน',dependencyIds:'งานที่ต้องรอ',
  publicationStatus:'การเผยแพร่',publicationRevisionStatus:'ฉบับแก้',selectedCount:'จำนวนงานที่เลือก',reason:'เหตุผล',
  donateEnabled:'เปิด Donate',donateDestination:'ปลายทาง Donate',donateDestinationChanged:'ยืนยันปลายทางใหม่',
  restricted:'จำกัดสิทธิ์เฉพาะงาน',workMemberIds:'สมาชิกงาน',contributorIds:'ผู้ร่วมงาน',contributionEdited:'ปรับหน้าที่'};
const collaborationStates = {pending_review:'รอทบทวน',pending_approval:'รออนุมัติ',objected:'คัดค้าน',pending_acceptance:'รอตอบรับ',
  accepted:'ตอบรับแล้ว',declined:'ปฏิเสธ',cancelled:'ยกเลิก',revoked:'เพิกถอน',denied:'ไม่อนุมัติ'};
const roles = {member:'สมาชิก',manager:'ผู้ช่วยจัดการ',responsible:'ผู้รับผิดชอบ',helper:'ผู้ช่วย',advisor:'ที่ปรึกษา'};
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
  dialog.innerHTML = `<div class="dialog-head"><h2 id="project-audit-title">ประวัติโปรเจกต์ · ${esc(project.name)}</h2>
    <button class="icon-btn" type="button" data-close aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body">
      <form class="project-audit-filters">${select('entity','ประเภท',auditEntities,entities,ctx.location.searchParams.get('auditEntity'))}
        ${select('action','การเปลี่ยนแปลง',auditActions,actions,ctx.location.searchParams.get('auditAction'))}</form>
      <div data-audit-events></div>
      <div class="form-footer"><button type="button" class="secondary" data-first hidden>หน้าแรก</button>
        <button type="button" class="secondary" data-next hidden>หน้าถัดไป</button></div>
    </div>`;
  const form = dialog.querySelector('form');
  const panel = dialog.querySelector('[data-audit-events]');
  const first = dialog.querySelector<HTMLButtonElement>('[data-first]');
  const next = dialog.querySelector<HTMLButtonElement>('[data-next]');
  let cursor = ctx.location.searchParams.get('auditBefore') ?? '';
  let nextCursor = '';
  let epoch = 0;
  let populated = false;
  const close = () => { if (dialog.open) dialog.close(); };
  const dismiss = () => {ctx.updateLocation(null); close();};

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
    if (!result.events.length) return '<p class="form-help" role="status">ยังไม่มีประวัติที่ตรงกับตัวกรอง</p>';
    return `<ol class="project-audit-events">${result.events.map(event=>{
      const fields = new Set([...Object.keys(event.before),...Object.keys(event.after)]);
      const title = `${entities[event.entity]} · ${event.title}`;
      const linkable = ['work','card','subtask'].includes(event.entity) && ctx.taskTitle(event.entityId);
      return `<li><div class="project-audit-event-title"><strong>${linkable ? `<button type="button" class="text-btn" data-task="${esc(event.entityId)}">${esc(title)}</button>` : esc(title)}</strong>
        <time datetime="${esc(event.createdAt)}">${esc(timeFormat.format(new Date(event.createdAt)))}</time></div>
        <p class="form-help">${actions[event.action]} · ${esc(event.actorName)}</p>${fields.size ? `<dl>${[...fields].map(field=>{
          const previous = field in event.before ? format(field,event.before[field]) : '';
          const value = field in event.after ? format(field,event.after[field]) : '—';
          return `<dt>${esc(fieldLabels[field] ?? field)}</dt><dd>${previous ? `${esc(previous)} → ` : ''}${esc(value)}</dd>`;
        }).join('')}</dl>` : ''}</li>`;
    }).join('')}</ol>`;
  }

  async function load(record = true) {
    const ticket = ++epoch;
    const filters = new FormData(form);
    const picked = {entity:String(filters.get('entity') ?? ''),action:String(filters.get('action') ?? ''),before:cursor};
    if (record) ctx.updateLocation(picked);
    const query = new URLSearchParams(Object.entries(picked).filter(([,value])=>value));
    panel.setAttribute('aria-busy','true');
    if (!populated) panel.innerHTML = contentSkeleton('กำลังโหลดประวัติโปรเจกต์…','list');
    next.disabled = first.disabled = true;
    try {
      const data = await api<ProjectAudit>(`/api/projects/${encodeURIComponent(project.id)}/audit?${query}`);
      if (ticket !== epoch || !dialog.open) return;
      panel.innerHTML = rows(data);
      populated = true;
      nextCursor = data.next ?? '';
      next.hidden = !nextCursor;
      first.hidden = !cursor;
    } catch (failure) {
      if (ticket !== epoch || !dialog.open) return;
      if (failure.status === 404 || failure.status === 403) { panel.replaceChildren(); next.hidden = first.hidden = true; populated = false; }
      panel.querySelector('[data-audit-error]')?.remove();
      if (!populated) panel.replaceChildren();
      panel.insertAdjacentHTML('afterbegin',`<div data-audit-error><p role="alert">${esc(failure.message || 'โหลดประวัติไม่ได้')}</p><button type="button" class="secondary" data-retry>ลองใหม่</button></div>`);
    } finally {
      if (ticket === epoch && dialog.open) {panel.removeAttribute('aria-busy'); next.disabled = first.disabled = false;}
    }
  }

  form.addEventListener('change',()=>{cursor = ''; void load();});
  form.addEventListener('submit',event=>event.preventDefault());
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
