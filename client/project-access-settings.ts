import { publicationStatusLabel } from '../shared/project-publication';
import { mountProjectDiscovery } from './project-discovery';
import { mountProjectDonate } from './project-donate';
import { mountProjectPublication } from './project-publication';
import { mountProjectPublicVisibility } from './project-public-visibility';
import { mountProjectSettingsNavigation, type ProjectSettingsNavigation } from './project-settings';
import type { Project } from './types';
import { apiForAccount, icon } from './ui';

type Context = {
  accountId:string;
  refresh:()=>Promise<void>;
  settings:ProjectSettingsNavigation;
  canManageDiscovery:boolean;
  canViewPublication:boolean;
  canManageDonate:boolean;
  notificationId?:string;
  openReadShare?:()=>()=>void;
};

function accessHeading(label:string, description:string, glyph:string) {
  return `<span class="project-access-icon" aria-hidden="true">${icon(glyph,18)}</span>
    <span class="project-access-label"><strong>${label}</strong><small>${description}</small></span>`;
}

export function openProjectAccessSettings(project:Project,context:Context) {
  const request = apiForAccount(context.accountId);
  const dialog = document.createElement('dialog');
  const pending = project.pendingJoinRequestCount ?? 0;
  const publicStatus = project.publicationRevisionPending ? 'ฉบับแก้รออนุมัติ'
    : publicationStatusLabel[project.publicationStatus] ?? 'ยังไม่ได้เผยแพร่';
  const chevron = icon('chevron-down',16);
  dialog.className = 'app-dialog';
  dialog.innerHTML = `<div class="dialog-head"><button class="icon-btn" type="button" aria-label="ปิด" data-close-access>${icon('x',18)}</button></div>
    <div class="dialog-body project-access-list">
      ${context.canManageDiscovery ? `<details class="project-access-item" data-access-team${pending && !context.notificationId ? ' open' : ''}>
        <summary>${accessHeading('สมาชิกในทีม','ตั้งค่าสำหรับสมาชิกที่ยังไม่ได้เข้าร่วมโปรเจกต์','users')}
          <span class="project-access-badge" data-join-count${pending ? '' : ' hidden'}>${pending} คำขอ</span>${chevron}</summary>
        <div class="project-access-content"></div></details>` : ''}
      ${context.openReadShare ? `<section class="project-access-item project-access-recipient" aria-label="เฉพาะคนที่เลือก">
        ${accessHeading('เฉพาะคนที่เลือก','ให้บัญชี MeTeam ที่ระบุอ่านรายละเอียดงานในโปรเจกต์','user-round')}
        <button type="button" class="secondary" data-open-project-read-share aria-haspopup="dialog">จัดการการแชร์</button></section>` : ''}
      ${context.canViewPublication ? `<section class="project-access-item" data-access-public-settings>
        <div class="project-access-recipient">${accessHeading('หน้าสาธารณะ','ทุกคนเปิดลิงก์ได้ และผู้มีบัญชี MeTeam คัดลอกโครงสร้างงาน การ์ด และหัวข้อเช็กลิสต์ที่เผยแพร่ได้','link')}</div>
        <div class="project-access-content">
          <div data-public-controls class="dialog-actions"></div><p class="form-help public-link-status" role="status"></p>
          <p class="collaboration-error" role="alert"></p>
        </div></section>` : ''}
      ${context.canViewPublication && context.notificationId ? `<details class="project-access-item" data-access-public open>
        <summary>${accessHeading('หน้าเผยแพร่ข้อมูลโปรเจกต์','ทุกคนที่มีลิงก์เปิดดูได้หลังอนุมัติ','link')}
          <span class="project-access-badge" data-publication-summary-status>${publicStatus}</span>${chevron}</summary>
        <div class="project-access-content"></div></details>` : ''}
      ${context.canManageDonate ? `<section class="project-access-item" data-access-donate>
        <div class="project-access-recipient">${accessHeading('Donate','เปิดได้หลังเผยแพร่สาธารณะ','heart')}
          <button type="button" class="secondary" data-open-donate aria-expanded="false" aria-controls="project-donate-content" disabled>เปิด Donate</button></div>
        <div id="project-donate-content" class="project-access-content" data-donate-content hidden>
          <div data-donate-form></div><p class="form-help" role="status"></p><p class="collaboration-error" role="alert"></p>
        </div></section>` : ''}
    </div>`;

  let closeReadShare:(()=>void) | undefined;
  const sharing = dialog.querySelector<HTMLButtonElement>('[data-open-project-read-share]');
  sharing?.addEventListener('click',()=>{
    sharing.focus({preventScroll:true});
    closeReadShare = context.openReadShare();
  });
  dialog.querySelector('[data-close-access]').addEventListener('click',()=>{
    if (!dialog.querySelector('[data-saving]')) dialog.close();
  });
  dialog.addEventListener('cancel',event=>{
    if (dialog.querySelector('[data-saving]')) event.preventDefault();
  });
  dialog.addEventListener('close',()=>{
    closeReadShare?.();
    dialog.remove();
    context.settings.restoreFocus();
  },{once:true});
  mountProjectSettingsNavigation(dialog,context.settings);
  document.body.append(dialog);
  dialog.showModal();

  const team = dialog.querySelector<HTMLDetailsElement>('[data-access-team]');
  if (team) mountProjectDiscovery(team,project,request,context.refresh);
  const donate = dialog.querySelector<HTMLElement>('[data-access-donate]');
  const syncDonate = donate ? mountProjectDonate(donate,`/api/projects/${encodeURIComponent(project.id)}/donate`,request) : ()=>{};
  const controls = dialog.querySelector<HTMLElement>('[data-access-public-settings]');
  const reloadPublic = controls && mountProjectPublicVisibility(controls,project,request,context.canManageDonate,syncDonate,context.refresh);
  const publication = dialog.querySelector<HTMLDetailsElement>('[data-access-public]');
  if (publication) mountProjectPublication(publication,project,request,{...context,
    refresh:async ()=>{ await Promise.all([context.refresh(),reloadPublic?.()]); }});

  return ()=>{if (dialog.open) dialog.close();};
}
