export type QuickCreateScope = {
  workspaceId: string;
  projectId: string | null;
  parentId: string | null;
  folderId: string | null;
  page: string;
  columnId: string | null;
};

export type QuickCreatePayload = {
  title: string;
  workspaceId: string;
  projectId: string | null;
  parentId: string | null;
  boardColumn: string | null;
  boardOnly?: true;
  requestId: string;
  quickCreateAt: number;
  quickCreateParentScope?: string;
  assigneeIds?: string[];
  folderId?: string;
};

export type QuickCreateDraft = {scope:QuickCreateScope; title:string; pending?:QuickCreatePayload};

export const quickCreateRequestLifetime = 24 * 60 * 60 * 1000;
const quickCreateDraftLifetime = 2 * quickCreateRequestLifetime;
const version = 1;
const scopeFields = ['workspaceId','projectId','parentId','folderId','page','columnId'] as const;
const payloadFields = ['title','workspaceId','projectId','parentId','boardColumn','requestId','quickCreateAt',
  'quickCreateParentScope','assigneeIds','folderId','boardOnly'];
const pages = ['overview','tasks','mine','shared','inbox','trash','profile','project'];

const accountPrefix = (accountId:string) => `meteam-quick-create-draft:${JSON.stringify(accountId)}:`;

export function quickCreateDraftKey(accountId:string, scope:QuickCreateScope) {
  return accountPrefix(accountId) + JSON.stringify(scopeFields.map(field => scope[field]));
}

function record(value:unknown): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype,null].includes(Object.getPrototypeOf(value));
}

function onlyFields(value:Record<string,unknown>, fields:readonly string[]) {
  return Object.keys(value).every(key => fields.includes(key));
}

function validId(value:unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 100;
}

function nullableId(value:unknown) {
  return value === null || validId(value);
}

function validScope(value:unknown): value is QuickCreateScope {
  return record(value) && onlyFields(value,scopeFields)
    && validId(value.workspaceId) && nullableId(value.projectId) && nullableId(value.parentId)
    && nullableId(value.folderId) && typeof value.page === 'string' && pages.includes(value.page)
    && nullableId(value.columnId) && (value.parentId !== null || value.columnId === null);
}

function recentTimestamp(value:unknown, now:number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    && value <= now && now - value < quickCreateDraftLifetime;
}

function validPending(value:unknown, draft:QuickCreateDraft, accountId:string, now:number): value is QuickCreatePayload {
  const {scope, title} = draft;
  const boardColumn = scope.parentId ? scope.columnId ?? 'todo' : null;
  if (!record(value) || !onlyFields(value,payloadFields) || value.title !== title.trim() || !value.title
    || typeof value.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(value.requestId)
    || !recentTimestamp(value.quickCreateAt,now) || value.parentId !== scope.parentId || value.boardColumn !== boardColumn
    || value.boardOnly !== undefined && (value.boardOnly !== true || !scope.parentId)) return false;

  const external = value.quickCreateParentScope !== undefined;
  if (external) {
    if (scope.page !== 'shared' || !scope.parentId || value.workspaceId !== '' || value.projectId !== null
      || typeof value.quickCreateParentScope !== 'string' || !/^[a-f0-9]{64}$/.test(value.quickCreateParentScope)) return false;
  } else if (value.workspaceId !== scope.workspaceId || value.projectId !== scope.projectId) return false;

  const folderId = scope.parentId ? undefined : scope.folderId ?? undefined;
  const assignees = value.assigneeIds;
  return value.folderId === folderId && (assignees === undefined
    || !scope.parentId && scope.page === 'mine' && Array.isArray(assignees) && assignees.length === 1 && assignees[0] === accountId);
}

function validDraft(value:unknown, accountId:string, key:string, now:number): value is QuickCreateDraft {
  if (!record(value) || !onlyFields(value,['scope','title','pending']) || !validScope(value.scope)
    || typeof value.title !== 'string' || value.title.length > 200 || key !== quickCreateDraftKey(accountId,value.scope)) return false;
  return value.pending === undefined || validPending(value.pending,{scope:value.scope,title:value.title},accountId,now);
}

function parseSaved(raw:string | null):unknown {
  if (raw === null) return;
  try { return JSON.parse(raw); } catch { return undefined; }
}

export function readQuickCreateDrafts(accountId:string): QuickCreateDraft[] {
  const drafts: QuickCreateDraft[] = [];
  if (!validId(accountId)) return drafts;
  const prefix = accountPrefix(accountId);
  const now = Date.now();
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const saved = parseSaved(sessionStorage.getItem(key));
      if (record(saved) && onlyFields(saved,['version','updatedAt','draft']) && saved.version === version
        && recentTimestamp(saved.updatedAt,now) && validDraft(saved.draft,accountId,key,now)
        && (!saved.draft.pending || saved.draft.pending.quickCreateAt <= saved.updatedAt)) drafts.push(saved.draft);
      else sessionStorage.removeItem(key);
    }
  } catch { /* The active workspace keeps its draft when tab storage is unavailable. */ }
  return drafts;
}

export function writeQuickCreateDraft(accountId:string, scope:QuickCreateScope, draft?:QuickCreateDraft) {
  if (!validId(accountId) || !validScope(scope)) return;
  const key = quickCreateDraftKey(accountId,scope);
  const updatedAt = Date.now();
  try {
    if (draft === undefined) sessionStorage.removeItem(key);
    else if (validDraft(draft,accountId,key,updatedAt)) sessionStorage.setItem(key,JSON.stringify({version,updatedAt,draft}));
  } catch { /* The active workspace keeps its draft when tab storage is unavailable. */ }
}

export function clearQuickCreateDrafts(accountId:string) {
  if (!validId(accountId)) return;
  const prefix = accountPrefix(accountId);
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* Continue resetting the editor when tab storage is unavailable. */ }
}
