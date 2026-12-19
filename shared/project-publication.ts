import { statusLabel, type Status } from './workflow.ts';
import type { PublicDonateTarget } from './project-donate.ts';
import type { PublicationResultKind } from './notifications.ts';

export const publicationDecisions = ['approve', 'reject', 'revoke'] as const;
export const publicationRecoveryMs = 24 * 60 * 60 * 1000;
export type PublicationDecision = typeof publicationDecisions[number];
export type PublicationStatus = 'pending' | 'published' | 'rejected' | 'revoked';

export const publicationStatusLabel: Record<PublicationStatus,string> = {
  pending:'รออนุมัติเผยแพร่', published:'เผยแพร่แล้ว', rejected:'ไม่อนุมัติ', revoked:'เพิกถอนแล้ว',
};

export type PublicationDraft = {title:string; summary:string; includeStatus:boolean; taskIds?:string[]};
export type PublicProject = {title:string; summary:string; tasks:{title:string; status?:Status}[]; donate?:PublicDonateTarget};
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

export function publicProjectPath(key:string) {
  return `/public/projects/${encodeURIComponent(key)}`;
}

export const publicProjectPage = /^\/public\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/;

const escapes = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
export function escapePublicText(value:string) {
  return value.replace(/[&<>"']/g,character=>escapes[character]);
}

export function renderPublicProject(project:PublicProject, preview = false) {
  const escape = escapePublicText;
  const heading = preview ? 'h3' : 'h1';
  const listHeading = preview ? 'h4' : 'h2';
  return `<div class="public-project-content">
    <${heading}>${escape(project.title)}</${heading}>
    ${project.summary ? `<p class="public-project-summary">${escape(project.summary)}</p>` : ''}
    ${project.tasks.length ? `<section class="public-project-tasks"><${listHeading}>รายการงาน</${listHeading}>
      <ul>${project.tasks.map(task=>`<li><strong>${escape(task.title)}</strong>${task.status ? `<span>${escape(statusLabel[task.status] ?? '')}</span>` : ''}</li>`).join('')}</ul></section>` : ''}
    ${project.donate && !preview ? `<div class="public-project-donate"><a href="${escape(project.donate.url)}" target="_blank" rel="noopener noreferrer">Donate</a>
      <span>${escape(project.donate.label)} · เปิดแท็บใหม่</span></div>` : ''}
  </div>`;
}
