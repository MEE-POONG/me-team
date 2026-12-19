import { statusLabel, type Status } from './workflow.ts';
import type { PublicDonateTarget } from './project-donate.ts';
import type { PublicationResultKind } from './notifications.ts';
import { workspaceRoutePath } from './routes.ts';

export const publicationDecisions = ['approve', 'reject', 'revoke'] as const;
export const publicationRecoveryMs = 24 * 60 * 60 * 1000;
export type PublicationDecision = typeof publicationDecisions[number];
export type PublicationStatus = 'pending' | 'published' | 'rejected' | 'revoked';

export const publicationStatusLabel: Record<PublicationStatus,string> = {
  pending:'รออนุมัติเผยแพร่', published:'เผยแพร่แล้ว', rejected:'ไม่อนุมัติ', revoked:'เพิกถอนแล้ว',
};

export type PublicationDraft = {title:string; summary:string; includeStatus:boolean; taskIds?:string[]};
export type PublicProject = {title:string; summary:string; tasks:{title:string; status?:Status}[]; donate?:PublicDonateTarget; copyable?:true};
export type PublicationPreview = {content:PublicProject; revision:string};
export type PublicationSubmission = {revision:string; draft?:PublicationDraft; content?:PublicProject; submittedAt:string;
  decisionAt?:string; reason?:string; unavailableTaskCount?:number};
export type PublicationRevisionRequest = PublicationSubmission & {status:'pending' | 'rejected'};
export type PublicationView = {
  canDecide:boolean;
  canSubmit:boolean;
  requestConfirmed?:true;
  publication:null | (PublicationSubmission & {status:PublicationStatus; path?:string; revisionRequest?:PublicationRevisionRequest});
  notice?: {kind:'publication-request'; awaitingReview:boolean} | {kind:PublicationResultKind; reason?:string};
};

export type PublicProjectVisibility = {published:boolean; listed:boolean; copyable:boolean; revision:string | null; path?:string};

export type PublicProjectPerson = {name:string; imageUrl?:string};
export type PublicProjectDirectory = {
  projects:{key:string; title:string; summary:string; publishedAt?:string; taskCount:number;
    color?:string; cover?:true; people?:PublicProjectPerson[]; progress?:{total:number;done:number;doing:number;featured?:string;featuredDoing?:boolean};
    followed:boolean; canDonate:boolean; canCopy:boolean}[];
  page:number;
  hasNext:boolean;
};

export const publicProjectDirectoryPath = '/public/projects';
export const publicProjectKeyPattern = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export const publicProjectCopyQuery = 'copyProject';
const publicProjectKey = new RegExp(`^${publicProjectKeyPattern}$`);

export function publicProjectPath(key:string) {
  return `${publicProjectDirectoryPath}/${encodeURIComponent(key)}`;
}

export const publicProjectPage = new RegExp(`^/public/projects/(${publicProjectKeyPattern})/?$`);

export function publicProjectCopyPath(key:string) {
  return `${workspaceRoutePath('public-projects')}?${new URLSearchParams({[publicProjectCopyQuery]:key})}`;
}

export function readPublicProjectCopy(url:URL) {
  const key = url.searchParams.get(publicProjectCopyQuery);
  return url.pathname === workspaceRoutePath('public-projects') && key && publicProjectKey.test(key) ? key : null;
}

const escapes = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
export function escapePublicText(value:string) {
  return value.replace(/[&<>"']/g,character=>escapes[character]);
}

export function renderPublicDonate(donate:PublicDonateTarget) {
  if ('url' in donate) return `<div id="donate" class="public-project-donate"><a href="${escapePublicText(donate.url)}" target="_blank" rel="noopener noreferrer">Donate</a>
    <span>${escapePublicText(donate.label)} · เปิดแท็บใหม่</span></div>`;
  return `<details id="donate" class="public-project-donate public-bank-donate"><summary>Donate</summary>
    <div class="public-donate-details">
      <p>${donate.kind === 'bank' ? escapePublicText(donate.bankName) : 'พร้อมเพย์'}</p>
      ${donate.accountName ? `<p>ชื่อผู้รับ ${escapePublicText(donate.accountName)}</p>` : ''}
      <p>${donate.kind === 'bank' ? 'เลขบัญชี' : 'หมายเลขพร้อมเพย์'} <strong data-donate-number>${escapePublicText(donate.number)}</strong></p>
      <button type="button" data-copy-donate hidden>คัดลอกเลข</button><span role="status" data-copy-status></span>
      <p>โอนผ่านแอปธนาคารและตรวจชื่อผู้รับก่อนยืนยัน</p>
    </div>
  </details>`;
}

export function renderPublicProject(project:PublicProject, preview = false, copyPath?:string) {
  const escape = escapePublicText;
  const heading = preview ? 'h3' : 'h1';
  const listHeading = preview ? 'h4' : 'h2';
  return `<div class="public-project-content">
    <${heading}>${escape(project.title)}</${heading}>
    ${project.summary ? `<p class="public-project-summary">${escape(project.summary)}</p>` : ''}
    ${copyPath ? `<a class="public-project-copy" href="${escape(copyPath)}">คัดลอกโปรเจกต์</a>` : ''}
    ${project.tasks.length ? `<section class="public-project-tasks"><${listHeading}>รายการงาน</${listHeading}>
      <ul>${project.tasks.map(task=>`<li><strong>${escape(task.title)}</strong>${task.status ? `<span>${escape(statusLabel[task.status] ?? '')}</span>` : ''}</li>`).join('')}</ul></section>` : ''}
    ${project.donate && !preview ? renderPublicDonate(project.donate) : ''}
  </div>`;
}
