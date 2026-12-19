import { publicationDecisions, publicationRecoveryMs, type PublicationDecision, type PublicationDraft } from '../shared/project-publication';

export type PublicationMutation =
  | {method:'POST'; fields:PublicationDraft & {previewRevision:string; baseRevision?:string}}
  | {method:'PATCH'; fields:{action:PublicationDecision; reason:string; revision:string}};
export type PendingPublication = PublicationMutation & {requestId:string; startedAt:number};
type SavedPublication = {draft?:PublicationDraft; pending?:PendingPublication};
const prefix = 'meteam-publication-draft:';

function withinLifetime(time:number) {
  return Number.isFinite(time) && Date.now() - time < publicationRecoveryMs;
}

function isDraft(draft:PublicationDraft | undefined):draft is PublicationDraft {
  return typeof draft?.title === 'string' && draft.title.length <= 100 &&
    typeof draft.summary === 'string' && draft.summary.length <= 4000 &&
    typeof draft.includeStatus === 'boolean' && (draft.taskIds === undefined ||
      Array.isArray(draft.taskIds) && draft.taskIds.every(id=>typeof id === 'string'));
}

function isPending(pending:PendingPublication | undefined):pending is PendingPublication {
  if (!pending || typeof pending.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(pending.requestId) ||
      !withinLifetime(pending.startedAt) || !pending.fields) return false;
  if (pending.method === 'POST') {
    const {fields} = pending;
    return isDraft(fields) && /^[a-f0-9]{64}$/.test(fields.previewRevision) &&
      (fields.baseRevision === undefined || typeof fields.baseRevision === 'string');
  }
  return pending.method === 'PATCH' && publicationDecisions.includes(pending.fields.action) &&
    typeof pending.fields.reason === 'string' && pending.fields.reason.length <= 500 &&
    typeof pending.fields.revision === 'string';
}

export function publicationDraftStore(accountId:string, workspaceId:string, projectId:string) {
  const key = `${prefix}${accountId}:${workspaceId}:${projectId}`;
  function write(saved:SavedPublication) {
    try {
      if (saved.draft || saved.pending) sessionStorage.setItem(key,JSON.stringify({...saved,updatedAt:Date.now()}));
      else sessionStorage.removeItem(key);
    } catch { /* Storage can be unavailable. Keep the form usable in memory. */ }
  }
  function read():SavedPublication {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as (SavedPublication & {updatedAt:number}) | null;
      if (saved && withinLifetime(saved.updatedAt)) return {
        draft:isDraft(saved.draft) ? saved.draft : undefined,
        pending:isPending(saved.pending) ? saved.pending : undefined,
      };
      if (saved) sessionStorage.removeItem(key);
    } catch { /* An invalid saved draft must not block the form. */ }
    return {};
  }
  return {read,write};
}

export function clearPublicationDrafts(accountId:string) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(`${prefix}${accountId}:`)) sessionStorage.removeItem(key);
    }
  } catch { /* Continue signing out when storage is unavailable. */ }
}
