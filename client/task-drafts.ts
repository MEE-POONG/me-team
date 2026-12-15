import { inlineTaskFields, isInlineTaskField, type InlineTaskField, type TaskFieldExpectation } from '../shared/task-inline-edit.ts';
import { workflowNames, type Workflow } from '../shared/workflow.ts';
import { checklistDescriptionLimit, checklistTitleLimit, type ChecklistContent } from '../shared/task-checklist.ts';

export type PendingTaskComment = {
  requestId: string;
  body: string;
  bodyHtml?: string;
  parentId: string | null;
  withAttachments: boolean;
};

export type TaskCommentDraft = {
  text: string;
  html?: string;
  replyId?: string;
  hadFiles?: boolean;
  pending?: PendingTaskComment;
};

export type PendingChecklistAdd = ChecklistContent & {requestId:string; startedAt:number};
type ChecklistDraft = {text:string; description?:string; linkedTaskId?:string; pending?:PendingChecklistAdd};

export type TaskInlineDraft = {
  field: InlineTaskField;
  version: number;
  expectedField: TaskFieldExpectation;
  value: string | boolean;
  html?: string;
};

export const taskStructureFields = ['assigneeIds','workflow','projectId','parentId'] as const;
export type TaskStructureField = typeof taskStructureFields[number];
export type TaskStructureDraft =
  | {field:'assigneeIds'; baseline:string[]; selected:string[]}
  | {field:'workflow'; workflow:Workflow; requiresTest:boolean}
  | {field:'projectId'; destination:string | null}
  | {field:'parentId'; destination:string};

export function isTaskStructureField(field:unknown): field is TaskStructureField {
  return taskStructureFields.some(option=>option === field);
}

const version = 1;
const lifetime = 24 * 60 * 60 * 1000;
const maxCommentText = 4000;
const maxTitle = 200;
const maxDescriptionText = 10000;
const maxRichHtml = 65536;
// Keep over-limit typing recoverable so the user can shorten it before saving.
const draftHeadroom = 2;

const accountPrefix = (accountId:string) => `meteam-task-draft:${JSON.stringify(accountId)}:`;
const taskPrefix = (accountId:string, taskId:string) => `${accountPrefix(accountId)}${JSON.stringify(taskId)}:`;

function record(value:unknown): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype,null].includes(Object.getPrototypeOf(value));
}

function approvedKeys(value:Record<string,unknown>, keys:string[]) {
  return Object.keys(value).every(key=>keys.includes(key));
}

function textWithin(value:unknown, limit:number) {
  return typeof value === 'string' && value.length <= limit;
}

function validId(value:unknown) {
  return typeof value === 'string' && value.length > 0 && value.length <= 100;
}

function validDate(value:unknown) {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0,10) === value;
}

function validPendingComment(value:unknown): value is PendingTaskComment {
  return record(value) && approvedKeys(value,['requestId','body','bodyHtml','parentId','withAttachments'])
    && typeof value.requestId === 'string' && /^[a-f0-9]{32}$/.test(value.requestId)
    && textWithin(value.body,maxCommentText)
    && (value.bodyHtml === undefined || textWithin(value.bodyHtml,maxRichHtml))
    && (value.parentId === null || validId(value.parentId)) && typeof value.withAttachments === 'boolean';
}

function validComment(value:unknown): value is TaskCommentDraft {
  return record(value) && approvedKeys(value,['text','html','replyId','hadFiles','pending'])
    && textWithin(value.text,maxCommentText * draftHeadroom)
    && (value.html === undefined || textWithin(value.html,maxRichHtml * draftHeadroom))
    && (value.replyId === undefined || validId(value.replyId))
    && (value.hadFiles === undefined || typeof value.hadFiles === 'boolean')
    && (value.pending === undefined || validPendingComment(value.pending));
}

function validChecklist(value:unknown): value is ChecklistDraft {
  if (!record(value) || !approvedKeys(value,['text','description','linkedTaskId','pending'])
    || !textWithin(value.text,checklistTitleLimit)
    || (value.description !== undefined && !textWithin(value.description,checklistDescriptionLimit))
    || (value.linkedTaskId !== undefined && !validId(value.linkedTaskId))) return false;
  const pending = value.pending;
  return pending === undefined || record(pending) && approvedKeys(pending,['title','description','linkedTaskId','requestId','startedAt'])
    && typeof pending.title === 'string' && pending.title === value.text && pending.title.trim() === pending.title && pending.title.length > 0
    && pending.description === value.description && pending.linkedTaskId === value.linkedTaskId
    && typeof pending.requestId === 'string' && /^[a-f0-9]{32}$/.test(pending.requestId)
    && typeof pending.startedAt === 'number' && Number.isSafeInteger(pending.startedAt) && pending.startedAt >= 0;
}

export function canRetryChecklistAdd(attempt:PendingChecklistAdd) {
  const age = Date.now() - attempt.startedAt;
  return age >= 0 && age < lifetime;
}

function fieldValue(field:InlineTaskField,value:unknown,baseline = false) {
  const headroom = baseline ? 1 : draftHeadroom;
  switch (field) {
    case 'title': return textWithin(value,maxTitle * headroom);
    case 'description': return baseline ? typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
      : textWithin(value,maxDescriptionText * headroom);
    case 'startDate':
    case 'dueDate': return validDate(value);
    case 'priority': return value === 'low' || value === 'normal' || value === 'high';
    case 'blocked': return typeof value === 'boolean';
  }
}

function validInline(value:unknown, field:InlineTaskField): value is TaskInlineDraft {
  if (!record(value) || !approvedKeys(value,['field','version','expectedField','value','html']) || value.field !== field
    || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 0) return false;
  const expected = value.expectedField;
  return record(expected) && approvedKeys(expected,['field','value']) && expected.field === field
    && fieldValue(field,expected.value,true) && fieldValue(field,value.value)
    && (value.html === undefined || field === 'description' && textWithin(value.html,maxRichHtml * draftHeadroom));
}

function validStructure(value:unknown, field:TaskStructureField): value is TaskStructureDraft {
  if (!record(value) || value.field !== field) return false;
  switch (field) {
    case 'assigneeIds':
      return approvedKeys(value,['field','baseline','selected']) && Array.isArray(value.baseline) && value.baseline.every(validId)
        && Array.isArray(value.selected) && value.selected.every(validId);
    case 'workflow':
      return approvedKeys(value,['field','workflow','requiresTest']) && typeof value.workflow === 'string'
        && Object.hasOwn(workflowNames,value.workflow) && typeof value.requiresTest === 'boolean'
        && (value.workflow !== 'easy' || !value.requiresTest);
    case 'projectId':
    case 'parentId':
      return approvedKeys(value,['field','destination']) && (validId(value.destination) || field === 'projectId' && value.destination === null);
  }
}

type Validator<Draft> = (value:unknown) => value is Draft;

function decode(raw:string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function readSlot<Draft>(key:string, valid:Validator<Draft>): Draft | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return;
    const saved = decode(raw);
    if (record(saved) && approvedKeys(saved,['version','updatedAt','draft']) && saved.version === version
      && typeof saved.updatedAt === 'number' && Number.isSafeInteger(saved.updatedAt)) {
      const age = Date.now() - saved.updatedAt;
      if (age >= 0 && age < lifetime && valid(saved.draft)) return saved.draft;
    }
    sessionStorage.removeItem(key);
  } catch { /* The current editor still works when tab storage is unavailable. */ }
}

function writeSlot<Draft>(key:string, valid:Validator<Draft>, draft?:Draft) {
  try {
    if (draft === undefined) sessionStorage.removeItem(key);
    else if (valid(draft)) sessionStorage.setItem(key,JSON.stringify({version,updatedAt:Date.now(),draft}));
  } catch { /* The current editor still works when tab storage is unavailable. */ }
}

export function taskDraftStore(accountId:string, taskId:string, scope:string) {
  const prefix = `${taskPrefix(accountId,taskId)}${JSON.stringify(scope)}:`;
  const commentKey = `${prefix}comment`;
  const checklistKey = `${prefix}checklist`;
  const inlineKey = (field:InlineTaskField) => `${prefix}inline:${field}`;

  function readComment(): TaskCommentDraft | undefined { return readSlot(commentKey,validComment); }
  function writeComment(draft?:TaskCommentDraft) { writeSlot(commentKey,validComment,draft); }
  function readChecklist() { return readSlot(checklistKey,validChecklist); }
  function writeChecklist(draft?:ChecklistDraft) { writeSlot(checklistKey,validChecklist,draft); }

  function readInline(): TaskInlineDraft[] {
    return inlineTaskFields.flatMap(field => {
      const draft = readSlot<TaskInlineDraft>(inlineKey(field),value=>validInline(value,field));
      return draft ? [draft] : [];
    });
  }

  function writeInline(field:InlineTaskField, draft?:TaskInlineDraft) {
    if (isInlineTaskField(field)) writeSlot(inlineKey(field),value=>validInline(value,field),draft);
  }

  const structureKey = (field:TaskStructureField) => `${prefix}structure:${field}`;
  function readStructure(field:TaskStructureField) {
    return readSlot<TaskStructureDraft>(structureKey(field),value=>validStructure(value,field));
  }
  function writeStructure(field:TaskStructureField, draft?:TaskStructureDraft) {
    writeSlot(structureKey(field),value=>validStructure(value,field),draft);
  }

  return {readComment,writeComment,readChecklist,writeChecklist,readInline,writeInline,readStructure,writeStructure};
}

// Clear all scopes for one invalidated task, or every draft when the account signs out.
export function clearTaskDrafts(accountId:string, taskId?:string) {
  const prefix = taskId === undefined ? accountPrefix(accountId) : taskPrefix(accountId,taskId);
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* Continue signing out when tab storage is unavailable. */ }
}
