import { api, apiForAccount, avatar, canMoveAcrossBoardColumns, canMoveCardsOnBoard, createRequestId, creationDestination, esc, icon, contentSkeleton, loadingPopup, priorityLabel, setLoadingNotice, updateAssigneeCount, waitingNotice } from './ui';
import { bindImagePreviews, dialogPreviewUrl, checkImage, entityImageSrc, imageEditor, imageTypes, saveEntityImage, validateImageSelection } from './entity-image';
import { actionLabel, isDecisionStage, nextStatus, planSummary, statusLabel, workflowNames, workflowSteps } from '../shared/workflow';
import { boardMoveMembershipMessage, taskBoardColumn, taskBoardColumnIds } from '../shared/task-board';
import { createBoardMove } from './board-move';
import { handlePlanFieldChange, planFields, updatePlanFields } from './plan-fields';
import { confirmAction } from './notice';
import type { createDescriptionEditor } from './description-editor';
import { openProjectShares, openTaskShares } from './task-shares';
import { openCollaborationInvite, taskInvitationTrail } from './collaboration';
import { copyTaskLink, copyTaskLinkButton, taskCardId } from './task-links';
import type { AppState, Task, TaskContext } from './types';
import type { Status, Workflow } from '../shared/workflow';
import { attachmentPath, attachmentSelectionError, commentImagePath } from '../shared/attachments';
import { attachmentDraftList, attachmentList, bindAttachmentThumbnails, fileUploadForm, type ListedAttachment } from './task-attachments';
import { creationRequest } from './creation-request';
import { openAttachmentPreview, type AttachmentPreviewCache } from './attachment-preview';
import { canEditTaskDetailField, eligibleTaskPeople, reviewTaskStructureField, taskAssigneeOptions,
  taskDetailFieldChange, taskDetailFieldInput, taskDetailLabels, taskParentChoices, taskPriorityOptions, taskStructureDraft, type TaskDetailField } from './task-detail-fields';
import { drawWorkContributions, type WorkContributionEditor } from './work-contributions';
import { workResponsibilityLabel, type WorkContribution, type WorkContributionAudit } from '../shared/work-access';
import { isInlineTaskField, taskFieldConflictCode, taskFieldValue, type TaskFieldExpectation } from '../shared/task-inline-edit';
import { checklistChangedCode, checklistDescriptionLimit, checklistStateLabel, checklistTitleLimit, checklistToggleForbiddenCode, type ChecklistContent,
  type ChecklistHistoryChange, type ChecklistItem } from '../shared/task-checklist';
import { canRetryChecklistAdd, isTaskStructureField, taskDraftStore, taskStructureFields, type PendingChecklistAdd, type PendingTaskComment, type TaskInlineDraft,
  type TaskStructureDraft } from './task-drafts';
import { expectedAccountConflictCode } from '../shared/request-account';
import type { StoryPoints } from '../shared/planning-poker';
import { linkedWorkspaceText as linkedText, renderWorkspaceTaskDocument } from '../shared/workspace-view-markup';

type TaskDefaults = Partial<Pick<Task, 'workspaceId' | 'projectId' | 'parentId' | 'boardOnly' | 'title' | 'priority' | 'assigneeIds' | 'startDate' | 'dueDate'>> & {
  folderId?:string; projectFolderId?:string; activity?: { tab:'comments' | 'history'; id:string };
};
type DraftTask = Pick<Task, 'workspaceId' | 'parentId' | 'projectId' | 'title' | 'description' | 'status' | 'workflow' | 'requiresTest' | 'priority' | 'blocked' | 'assigneeIds' | 'startDate' | 'dueDate'> & Partial<Task>;
type Feedback = { part: string, note: string, stage: Status, authorName: string, createdAt: string };
type CommentImage = { url: string, name: string };
type TaskComment = { id: string, authorId?: string, authorName: string, body: string, bodyHtml?: string, parentId?: string, createdAt: string, image?: CommentImage, attachments?: ListedAttachment[] };
type FieldChange = {field: string, before: string | boolean, after: string | boolean, beforeHtml?: string, afterHtml?: string, canUndo: boolean};
type HistoryEvent = {id: string, authorName: string, body: string, createdAt: string, changes?: FieldChange[], reviewFeedback?: Feedback,
  contribution?: WorkContributionAudit, checklistChange?: ChecklistHistoryChange};
type TaskDetail = {comments: TaskComment[], history: HistoryEvent[], reviewFeedback?: Feedback, checklist?: ChecklistItem[], canToggleChecklist?: boolean, attachments?: ListedAttachment[], description?: string, descriptionHtml?: string | null, descriptionRevision?: string, version?: number; workContributions?:WorkContribution[]; accountId?:string; draftScope?:string; storyPoints?:StoryPoints};
type ChecklistChange = ({action:'add'} & ChecklistContent) | {action:'toggle';itemId:string;done:boolean}
  | {action:'remove';itemId:string;expectedDone:boolean};

type InlineField = TaskDetailField | 'description';
const fieldNames = { title: 'ชื่องาน', description: 'รายละเอียด', startDate: 'วันที่เริ่ม', dueDate: 'กำหนดส่ง', priority: 'ความสำคัญ', blocked: 'ป้ายติดปัญหา' };
const ended = new Set(['done', 'cancelled', 'closed', 'mixed']);
const timeFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
const fullDate = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'Asia/Bangkok' });
let activeDialog: HTMLDialogElement;
let checkOpenTaskAccess: (state: AppState | null) => void;

export function syncTaskAccess(state: AppState | null) {
  checkOpenTaskAccess?.(state);
}

export function closeTaskDialog() {
  activeDialog?.close();
}

export function refreshOpenTaskComments() {
  activeDialog?.dispatchEvent(new Event('task-comments-changed'));
}

function action(name: string, label: string, symbol: string | null, style = '', extra = '') {
  return `<button type="button" class="td-btn ${style}" data-act="${name}" ${extra}>${symbol ? icon(symbol, 16) : ''}<span>${esc(label)}</span></button>`;
}

function statusChip(status: Status) {
  return `<span class="td-status td-status-${esc(status)}"><i></i>${esc(statusLabel[status] || status)}</span>`;
}

// The board handles completion where a card can move into the done column.
// Keep reopening and workflow actions available from the details.
export function statusControl(entry: Task, state: AppState) {
  if (entry.parentId && state.tasks.some(child => child.parentId === entry.id && !child.boardOnly)) {
    return {note:'สถานะเปลี่ยนตามงานย่อยด้านใน'};
  }
  if (!entry.canEdit) return {};
  if (entry.status === 'approval' && !entry.canApprove) return {note:'รอผู้มีสิทธิ์อนุมัติงาน'};
  if (entry.canChangeStatus === false) return {};
  if (isDecisionStage(entry.status) && entry.canManageStructure === false && entry.projectId) return {note:'รอผู้ดูแลงานตรวจสอบ'};
  if (!canMoveAcrossBoardColumns(entry)) return {note:boardMoveMembershipMessage};
  const reopen = ended.has(entry.status);
  if (!reopen && entry.hasUnfinishedSubtasks) return {note:'ทำงานย่อยให้เสร็จครบก่อนปิดงานนี้'};
  if (!reopen && entry.waitingFor?.length) return {};
  const target = reopen ? 'todo' : 'done';
  const label = 'เปิดงานอีกครั้ง';
  if (!isDecisionStage(entry.status)) {
    if (!entry.boardOnly && !entry.shared) return reopen ? {kind:'main',target,label} as const : {};
    const parent = state.tasks.find(item => item.id === entry.parentId);
    if (entry.boardOnly && parent && canMoveCardsOnBoard(parent,state)) {
      const columns = taskBoardColumnIds(parent.board ?? {});
      const source = taskBoardColumn(entry,columns);
      if (columns.includes(target) && source !== target) return reopen ? {kind:'card',target,label,source} as const : {};
    }
  }
  const next = reopen ? 'todo' : nextStatus(entry);
  return next ? {kind:'workflow',target:next,label:reopen ? label : actionLabel(entry)} as const : {};
}

function readableTime(value: string) {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? '' : timeFormat.format(time);
}

function dueDate(value: string) {
  return value ? esc(fullDate.format(new Date(value + 'T00:00:00+07:00'))) : 'ไม่ได้ระบุ';
}

function comparisonValue(field: string, value: FieldChange['before'], html?: string) {
  if (field === 'blocked') return value ? 'ติดปัญหา' : 'ไม่มีป้ายติดปัญหา';
  if (typeof value !== 'string') return '';
  if (field === 'priority') return esc(priorityLabel[value] || value);
  if (field === 'startDate' || field === 'dueDate') return dueDate(value);
  if (!value) return 'ไม่ได้ระบุ';
  const content = html ? `<div class="td-rich-content">${html}</div>` : esc(value);
  if (value.length <= 120) return content;
  return `<details><summary>${esc(Array.from(value).slice(0, 110).join(''))}… <span>อ่านทั้งหมด</span></summary>${html ? content : `<p>${content}</p>`}</details>`;
}

function taskDescendants(task: DraftTask, tasks: Task[]) {
  const childrenByParent = new Map<string, Task[]>();
  for (const child of tasks) {
    if (!childrenByParent.has(child.parentId)) childrenByParent.set(child.parentId, []);
    childrenByParent.get(child.parentId).push(child);
  }
  const children = childrenByParent.get(task.id) || [];
  const descendants: Task[] = [];
  const pending = [...children];
  const visited = new Set([task.id]);
  while (pending.length) {
    const item = pending.pop();
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    descendants.push(item);
    const nested = childrenByParent.get(item.id);
    if (nested) for (const child of nested) pending.push(child);
  }
  return descendants;
}

function property(label: string, symbol: string, value: string, wide = false) {
  return `<div class="td-property${wide ? ' td-wide' : ''}"><dt>${icon(symbol, 15)}${esc(label)}</dt><dd>${value}</dd></div>`;
}

function commentImage(comment: TaskComment, taskId: string, removable: boolean) {
  const image = comment.image;
  const path = commentImagePath(taskId, comment.id);
  if (!image || image.url !== path) return '';
  const href = esc(path);
  return `<div class="td-comment-media"><a class="td-comment-image" href="${href}" target="_blank" rel="noopener noreferrer"><img src="${href}" alt="${esc(image.name || 'รูปแนบ')}" loading="lazy"></a>
    ${removable ? `<button type="button" class="td-icon-btn" data-act="delete-task-media" data-comment-id="${esc(comment.id)}" aria-label="ลบรูป ${esc(image.name)}" title="ลบรูป">${icon('trash-2', 16)}</button>` : ''}</div>`;
}

function threadHtml(comments: TaskComment[], taskId: string, people: AppState['people'], canReply: boolean, accountId: string) {
  const authors = new Map(people.map(person => [person.id,person]));
  const byParent = new Map<string | null, TaskComment[]>();
  const knownIds = new Set(comments.map(comment => comment.id));
  for (const comment of comments) {
    const key = knownIds.has(comment.parentId) ? comment.parentId : null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(comment);
  }
  const pending = (byParent.get(null) || []).slice().reverse().map(comment => ({ comment, depth: 0 }));
  const html = [];
  while (pending.length) {
    const { comment, depth } = pending.pop();
    const removable = canReply && comment.authorId === accountId;
    const image = commentImage(comment, taskId, removable);
    const files = attachmentList(comment.attachments, taskId, comment.id, removable);
    const content = comment.bodyHtml ? `<div class="td-rich-content td-comment-content">${comment.bodyHtml}</div>`
      : comment.body ? `<p>${linkedText(comment.body)}</p>` : '';
    html.push(`<article class="td-comment${depth ? ' td-reply' : ''}" data-depth="${Math.min(3, depth)}" data-task-activity="${esc(comment.id)}" tabindex="-1">
      <header>${avatar(authors.get(comment.authorId) ?? {name:comment.authorName})}<strong>${esc(comment.authorName)}</strong><time>${esc(readableTime(comment.createdAt))}</time></header>
      ${content}${image}${files}${content || image || files ? '' : '<p class="td-empty-mini">นำไฟล์แนบออกแล้ว</p>'}
      ${canReply ? `<button type="button" class="td-text-btn td-reply-btn" data-act="reply" data-id="${esc(comment.id)}">ตอบกลับ</button>` : ''}</article>`);
    const replies = byParent.get(comment.id) || [];
    for (let i = replies.length - 1; i >= 0; i--) pending.push({ comment: replies[i], depth: depth + 1 });
  }
  return html.join('');
}

function blankTask(state: AppState, workspaceId: string, initial: TaskDefaults): DraftTask {
  const parent = state.tasks.find(task => task.id === initial.parentId);
  const project = state.projects.find(project => project.id === initial.projectId);
  const plan = parent || project;
  return {
    workspaceId: parent?.workspaceId ?? initial.workspaceId ?? workspaceId,
    parentId: parent?.id || null,
    projectId: parent?.projectId || initial.projectId || null,
    boardOnly: parent ? initial.boardOnly : undefined,
    shared: parent?.shared,
    workAccessRootId:parent?.workAccessRootId,
    title: initial.title || '', description: '',
    status: 'todo', workflow: plan?.workflow || 'normal', requiresTest: plan?.requiresTest ?? false,
    priority: initial.priority || 'normal', blocked: false,
    assigneeIds: initial.assigneeIds || [], startDate: initial.startDate || '', dueDate: initial.dueDate || '',
  };
}

function feedbackBlock(feedback?: Feedback) {
  if (!feedback) return '';
  return `<section class="td-feedback"><h4>ข้อแก้ไขจากขั้น${esc(statusLabel[feedback.stage] || feedback.stage)}</h4>
    <dl><div><dt>ส่วนที่ไม่ผ่าน</dt><dd>${esc(feedback.part)}</dd></div><div><dt>สิ่งที่ต้องแก้</dt><dd>${linkedText(feedback.note)}</dd></div></dl>
    <small>${esc(feedback.authorName)} · ${esc(readableTime(feedback.createdAt))}</small></section>`;
}

export function openTask(ctx: TaskContext, id: string | null = null, initial: TaskDefaults = {}) {
  const accountId = ctx.getState().user.id;
  const request = apiForAccount(accountId);
  activeDialog?.close();
  const dialog = document.createElement('dialog');
  dialog.className = 'td-dialog';
  dialog.setAttribute('aria-labelledby', 'td-title');
  document.body.append(dialog);
  activeDialog = dialog;

  let taskId = id;
  let mode = id ? 'detail' : 'create';
  let fullScreen = false;
  let defaults = initial;
  let task: DraftTask;
  let base: DraftTask;
  let details: TaskDetail;
  let tab: string = initial.activity?.tab ?? 'comments';
  let initialActivityId = initial.activity?.id;
  let replyId = null;
  let commentDraft = '';
  let commentDraftHtml = '';
  let pendingComment: PendingTaskComment | undefined;
  let commentHadFiles = false;
  let commentStatus = '';
  let commentHydrated = false;
  let drafts: ReturnType<typeof taskDraftStore> | undefined;
  let draftScope: string | undefined;
  bindImagePreviews(dialog);
  const commentPreview = dialogPreviewUrl(dialog);
  const draftThumbnails = bindAttachmentThumbnails(dialog);
  let selectedImage: File | null = null;
  let commentFiles: File[] = [];
  let taskFileDraft: File[] = [];
  const submitTaskCreation = creationRequest('งาน', request).send;
  let descriptionEditor: ReturnType<typeof createDescriptionEditor> | undefined;
  let inlineEdit: { field: InlineField; version: number; state: 'editing' | 'conflict' | 'saved' | 'blocked';
    expectedField?: TaskFieldExpectation; reviewed?: boolean; restored?: TaskInlineDraft; structure?:TaskStructureDraft;
    notice?: string } | undefined;
  let commentEditor: ReturnType<typeof createDescriptionEditor> | undefined;
  let retryEditor: HTMLFieldSetElement | null = null;
  let busy = false;
  let loadEpoch = 0;
  let loadError = '';
  let checklistDraft = '';
  let checklistDescription = '';
  let checklistOpen = false;
  let checklistChildrenKey = '';
  let checklistHydrated = false;
  let checklistStatus = '';
  let pendingChecklistAdd:PendingChecklistAdd | undefined;
  let checklistHistoryDirty = false;
  let subtaskMarkup = '';
  let lastStatusMarkup = '';
  let subtaskLinkOpen = false;
  let subtaskLinkChoice:Pick<Task,'id' | 'parentId' | 'version'> | undefined;
  let subtaskLinkStatus = '';
  let authorizedId = null;
  let closeShares: (() => void) | undefined;
  let closePreview: (() => void) | undefined;
  let closePoker: (() => void) | undefined;
  let rosterKey = '';
  let contributionEditor:WorkContributionEditor = {};
  const previewCache: AttachmentPreviewCache = {};
  const originalWorkspaceId = initial.workspaceId || ctx.getWorkspaceId();
  const protectedId = () => mode === 'create' ? defaults.parentId : taskId;
  const creatingInProject = () => mode === 'create' && Boolean(defaults.projectId);
  const endpoint = () => `/api/tasks/${encodeURIComponent(taskId)}`;
  const canUploadFiles = () => !ctx.getState().user.demo && task.canEdit !== false;
  const current = () => activeDialog === dialog && dialog.isConnected && dialog.open;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector);

  function closeForAccessChange(message = 'งานหรือพื้นที่นี้ไม่อยู่ในรายการที่คุณเข้าถึงได้แล้ว') {
    closeShares?.();
    closePreview?.();
    closePoker?.();
    previewCache.current = undefined;
    destroyDescriptionEditor();
    destroyCommentEditor();
    loadEpoch++;
    if (taskId) ctx.onTaskDismiss(taskId);
    dialog.replaceChildren();
    dialog.close();
    dialog.remove();
    if (activeDialog === dialog) {
      activeDialog = null;
      checkOpenTaskAccess = null;
    }
    ctx.notify(message);
  }

  checkOpenTaskAccess = state => {
    if (!current()) return;
    const target = protectedId();
    const entry = target && state?.tasks.find(item => item.id === target);
    const workspaceId = entry?.workspaceId ?? originalWorkspaceId;
    if (!entry && target && state?.user.id === accountId && inlineEdit?.field === 'projectId' && inlineEdit.state === 'saved') {
      closeForAccessChange('ย้ายงานแล้ว');
      return;
    }
    if (!state?.user || state.user.id !== accountId || (!entry?.shared && !state.workspaces.some(item => item.id === workspaceId))
      || (target && !entry)
      || (mode === 'cover-retry' && entry?.canEdit === false) || (mode === 'create' && entry?.canEdit === false && !entry.canCreateSubtasks)) {
      closeForAccessChange();
      return;
    }
    if (!entry?.canShare && !entry?.canInvite) closeShares?.();
    const moved = entry && task && (entry.workspaceId !== task.workspaceId || entry.projectId !== task.projectId ||
      entry.parentId !== task.parentId || entry.workAccessRootId !== task.workAccessRootId || entry.shared !== task.shared);
    if (mode === 'detail' && moved && inlineEdit?.state !== 'saved' && (inlineEdit || hasCommentDraft() || hasChecklistDraft())) {
      closeForAccessChange('ขอบเขตของงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
      return;
    }
    if (mode === 'create') updateSaveDestination(state);
    if (mode === 'detail') {
      if (moved) closePoker?.();
      if (entry && authorizedId === entry.id && !busy) refreshStatus(entry,state);
      if (entry && entry.version >= (details?.version ?? 0)) paintStoryPoints(entry.storyPoints);
      renderSubtasks(state);
      if (checklistChildrenKey !== checklistChildKey(state)) renderChecklist();
    }
    if (inlineEdit && entry && entry.workspaceId === task.workspaceId && entry.shared === task.shared
      && (entry.workAccessRootId === task.workAccessRootId || inlineEdit.field === 'parentId' && inlineEdit.state === 'saved')
      && (entry.parentId === task.parentId || inlineEdit.field === 'parentId')
      && (entry.projectId === task.projectId || inlineEdit.field === 'projectId')) {
      const field = inlineEdit.field;
      if (field === 'description' ? entry.canEdit !== false || entry.canEditAsAdvisor : canEditTaskDetailField(field,entry)
        || field === 'workflow' && canInspectWorkflowDraft(entry,state)) return;
      render();
      return;
    }
    if (mode === 'detail' && entry && task
        && (entry.canEdit !== task.canEdit || entry.canEditAsAdvisor !== task.canEditAsAdvisor || entry.canShare !== task.canShare || entry.canDelete !== task.canDelete
          || entry.canApprove !== task.canApprove || entry.canInvite !== task.canInvite || entry.canManageStructure !== task.canManageStructure
          || entry.shared !== task.shared || entry.parentId !== task.parentId || entry.projectId !== task.projectId || entry.boardOnly !== task.boardOnly
          || entry.workAccessRootId !== task.workAccessRootId || entry.canManageWorkAccess !== task.canManageWorkAccess
          || JSON.stringify(entry.waitingFor) !== JSON.stringify(task.waitingFor))) render();
    if (mode === 'detail' && entry && !entry.shared && details) {
      if (rosterKey !== workRosterKey(state,entry)) renderWorkContributions();
      if (entry.version > details.version && !contributionEditor.busy && !busy) void loadDetail(false);
    }
  };

  function workParticipants(state:AppState,entry:DraftTask) {
    const ids = new Set([entry,...taskDescendants(entry,state.tasks)].flatMap(item=>[
      ...item.assigneeIds, ...item.guestAssigneeIds ?? [], ...item.workParticipantIds ?? [],
    ]));
    return state.people.filter(person=>ids.has(person.id));
  }

  function workRosterKey(state:AppState,entry:DraftTask) {
    const people = eligibleTaskPeople(state,entry.workspaceId,entry.projectId,entry.workAccessRootId);
    const roster = [people,workParticipants(state,entry)].map(group=>group.map(({id,name,imageUrl})=>[id,name,imageUrl]));
    const project = state.projects.find(item=>item.id === entry.projectId);
    return JSON.stringify([roster,entry.assigneeIds,entry.guestAssigneeIds,entry.guestContributorIds,
      project?.assigneeIds,project?.guestAssigneeIds,
      state.workspaces.find(space=>space.id === entry.workspaceId)?.memberIds]);
  }

  function accessDenied(error) {
    if (![401, 403, 404].includes(error.status)) return false;
    closeForAccessChange();
    void ctx.refresh().catch(() => {});
    return true;
  }

  function handleError(error, retry = false) {
    if (!current() || (!(mode === 'create' && error.status === 403) && accessDenied(error))) return;
    const reload = $('[data-act="reload"]');
    if (retry && reload) reload.hidden = false;
    ctx.notify(error.message);
  }

  function dismiss() {
    if (busy) return;
    if (taskId) ctx.onTaskDismiss(taskId);
    dialog.close();
  }

  const fullscreenLabel = () => fullScreen ? 'ออกจากเต็มจอ' : 'เต็มจอ';
  const fullscreenContent = () => `${icon(fullScreen ? 'minimize' : 'maximize', 17)}<span>${fullscreenLabel()}</span>`;

  function toggleFullscreen() {
    const scroll = $<HTMLElement>('.td-scroll');
    const top = scroll.scrollTop;
    const viewportTop = scroll.getBoundingClientRect().top;
    const anchor = top > 0 ? [...scroll.querySelectorAll('[data-description-view].td-rich-content > *, [data-description-view].td-prose')].find(block => {
      const bounds = block.getBoundingClientRect();
      return bounds.top <= viewportTop && bounds.bottom > viewportTop;
    }) : undefined;
    const before = anchor?.getBoundingClientRect();
    const offset = before ? (viewportTop - before.top) / before.height : 0;
    fullScreen = !fullScreen;
    dialog.toggleAttribute('data-fullscreen', fullScreen);
    const button = $<HTMLButtonElement>('[data-act="fullscreen"]');
    if (button) {
      button.setAttribute('aria-label', fullscreenLabel());
      button.title = fullscreenLabel();
      button.innerHTML = fullscreenContent();
    }
    const after = anchor?.getBoundingClientRect();
    scroll.scrollTop = after
      ? scroll.scrollTop + after.top + after.height * offset - scroll.getBoundingClientRect().top
      : top;
  }

  function setBusy(value: boolean, label = 'กำลังบันทึกข้อมูล…') {
    busy = value;
    descriptionEditor?.setEditable(!value);
    commentEditor?.setEditable(!value && !pendingComment);
    dialog.toggleAttribute('data-saving', value);
    dialog.querySelector('.td-scroll')?.setAttribute('aria-busy', String(value));
    setLoadingNotice(dialog, value ? label : '');
    for (const element of dialog.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement | HTMLSelectElement>('button, input, select, textarea')) {
      if (value && !element.disabled) {
        element.dataset.pending = 'true';
        element.disabled = true;
      } else if (!value && element.dataset.pending) {
        element.disabled = false;
        delete element.dataset.pending;
      }
    }
  }

  function resetDetail(nextId: string, nextTab = 'comments') {
    closePoker?.();
    if (taskId !== nextId) {
      previewCache.current = undefined;
      resetChecklistDraft();
      checklistHydrated = false;
      contributionEditor = {};
      drafts = undefined;
      draftScope = undefined;
      commentHydrated = false;
      clearCommentState();
      subtaskLinkOpen = false;
      subtaskLinkChoice = undefined;
      subtaskLinkStatus = '';
    }
    taskId = nextId;
    mode = 'detail';
    tab = nextTab;
    details = null;
    checklistHistoryDirty = false;
    taskFileDraft = [];
    initialActivityId = undefined;
    authorizedId = null;
    loadError = '';
    ctx.onTaskOpen(nextId);
    render();
    void loadDetail();
  }

  async function loadDetail(reportError = true) {
    const epoch = ++loadEpoch;
    const target = protectedId();
    const opening = authorizedId !== target;
    if (opening && loadError) { loadError = ''; render(); }
    try {
      const result = await api<TaskDetail>(`/api/tasks/${encodeURIComponent(target)}?includeDraftContext=1`);
      if (!current() || epoch !== loadEpoch) return;
      if ((result.accountId && result.accountId !== accountId) || ctx.getState()?.user.id !== accountId) {
        closeForAccessChange('บัญชีที่เปิดงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
        return false;
      }
      if (draftScope && !result.draftScope) {
        if (reportError) ctx.notify('ตรวจขอบเขตงานล่าสุดไม่ได้ ข้อมูลที่แก้ไว้ยังอยู่');
        return false;
      }
      if (mode === 'detail' && draftScope && result.draftScope !== draftScope && inlineEdit?.state !== 'saved' && (inlineEdit || hasCommentDraft() || hasChecklistDraft())) {
        closeForAccessChange('ขอบเขตของงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
        return false;
      }
      authorizedId = target;
      details = result;
      if (mode === 'detail' && result.draftScope !== draftScope) {
        clearCommentState();
        commentHydrated = false;
        resetChecklistDraft();
        checklistHydrated = false;
        draftScope = result.draftScope;
        drafts = draftScope ? taskDraftStore(accountId, target, draftScope) : undefined;
      }
      checklistHistoryDirty = false;
      loadError = '';
    } catch (error) {
      if (!current() || epoch !== loadEpoch) return;
      if (accessDenied(error)) return;
      if (!reportError) return false;
      loadError = error.message || 'โหลดบทสนทนาและประวัติไม่ได้';
      ctx.notify(loadError);
    }
    if (opening) render();
    else if (mode === 'detail') {
      paintStoryPoints(details?.storyPoints ?? task.storyPoints);
      hydrateCommentDraft();
      hydrateChecklistDraft();
      refreshInlineDraftControls();
      renderActivity(); renderChecklist(); renderTaskAttachments(); renderWorkContributions();
    }
    if (!loadError && initialActivityId) {
      const item = $(`[data-task-activity="${CSS.escape(initialActivityId)}"]`);
      initialActivityId = undefined;
      if (item) {
        item.classList.add('td-activity-target');
        item.focus({ preventScroll: true });
        item.scrollIntoView({ block: 'nearest' });
      }
    }
    return !loadError;
  }

  function trail(state: AppState) {
    const ancestors = [];
    const seen = new Set();
    let parentId = task.parentId;
    while (parentId && !seen.has(parentId)) {
      const parent = state.tasks.find(item => item.id === parentId);
      if (!parent) break;
      seen.add(parentId);
      ancestors.push(`<button type="button" data-act="open" data-id="${esc(parent.id)}">${esc(parent.title)}</button>`);
      parentId = parent.parentId;
    }
    const space = state.workspaces.find(item => item.id === task.workspaceId);
    const project = task.shared ? state.sharedProjects?.find(item => item.id === task.projectId)
      : state.projects.find(item => item.id === task.projectId);
    const projectTrail = project ? `${icon('chevron-right', 13)}<span>${esc(project.name)}</span>` : '';
    return `<nav class="td-trail" aria-label="เส้นทางงาน"><span>${esc(task.shared ? 'งานที่แชร์กับฉัน' : space?.name || 'พื้นที่ทำงาน')}</span>${projectTrail}${ancestors.reverse().map(item => `${icon('chevron-right', 13)}${item}`).join('')}</nav>`;
  }

  function saveDestination(state: AppState, projectId = task.projectId) {
    const workspace = state.workspaces.find(item => item.id === task.workspaceId);
    const project = task.shared ? state.sharedProjects?.find(item => item.id === projectId) : state.projects.find(item => item.id === projectId);
    return [task.shared ? 'งานที่แชร์กับฉัน' : workspace?.name,project?.name].filter(Boolean).join(' › ') || 'พื้นที่ทำงาน';
  }

  function updateSaveDestination(state: AppState) {
    const display = $('#td-save-destination strong');
    if (!display) return;
    const project = $<HTMLSelectElement>('#td-edit-form [name="projectId"]');
    const destination = saveDestination(state,project ? project.value || null : task.projectId);
    if (display.textContent !== destination) display.textContent = destination;
  }

  function canDetach(child:Task, state:AppState) {
    if (!task.canEdit || task.canManageStructure === false || task.shared || child.shared ||
      !child.canEdit || child.canManageStructure === false || child.boardOnly || child.parentId !== task.id) return false;
    if (task.workAccessRootId) return state.workspaces.some(space=>space.id === task.workspaceId && space.role === 'owner');
    return state.projects.find(project=>project.id === task.projectId)?.canCreateTask !== false;
  }

  function unlinkButton(child:Task,state:AppState) {
    return canDetach(child,state) ? action('unlink-subtask','ตัดการเชื่อมโยง',null,'td-btn-plain td-unlink-subtask',
      `data-id="${esc(child.id)}" aria-label="ตัดการเชื่อมโยง ${esc(child.title)}"`) : '';
  }

  function subtasks(state: AppState) {
    if (!task.boardOnly) {
      // Keep pre-existing direct children reachable without offering new direct nesting.
      const legacy = state.tasks.filter(child=>child.parentId === task.id && !child.boardOnly);
      return legacy.length ? `<section class="td-section"><h3>งานย่อยเดิม</h3><div class="td-subtasks">${legacy.map(child=>
        `<div class="td-subtask-row"><button type="button" data-act="open" data-id="${esc(child.id)}"><span>${esc(child.title)}</span>${statusChip(child.status)}</button>${unlinkButton(child,state)}</div>`).join('')}</div></section>` : '';
    }
    const canAddChild = task.canCreateSubtasks || task.canEdit !== false && task.canManageStructure !== false;
    const canLink = task.canEdit !== false && task.canManageStructure !== false && !task.shared && !task.workAccessRootId;
    if (!canAddChild && !canLink) return '';
    return `<section class="td-section td-subtask-create" aria-label="งานย่อย">
      <div class="td-subtasks-actions">
        ${canAddChild ? action('child','เพิ่มงานย่อย','plus','td-btn-secondary') : ''}
        ${canLink ? action('link-subtask','เชื่อมงานที่มีอยู่','link','td-btn-plain',`aria-expanded="${subtaskLinkOpen}"`) : ''}
      </div>
      <p class="form-help">งานย่อยมีบอร์ดของตัวเองและจะแสดงในเช็กลิสต์ของการ์ดนี้</p>
      ${canLink && subtaskLinkOpen ? subtaskLinkForm(state) : ''}
      ${subtaskLinkStatus ? `<p class="form-help" role="status">${esc(subtaskLinkStatus)}</p>` : ''}
    </section>`;
  }

  async function unlinkSubtask(button:HTMLButtonElement) {
    const state = ctx.getState();
    const child = state.tasks.find(item=>item.id === button.dataset.id);
    if (!child || !canDetach(child,state)) return;
    const confirmed = await confirmAction(`“${child.title}” จะเป็นงานอิสระใน${task.projectId ? 'โปรเจกต์' : 'พื้นที่'}เดิม โดยเก็บบอร์ด การ์ด และประวัติไว้ คำเชิญที่ผูกกับงานแม่เดิมจะหมดผล`,{
      title:'ตัดการเชื่อมโยงงานย่อย',confirmLabel:'ตัดการเชื่อมโยง',
    });
    if (!confirmed || !current() || busy || !button.isConnected) return;
    setBusy(true,'กำลังตัดการเชื่อมโยง…');
    try {
      await request(`/api/tasks/${encodeURIComponent(child.id)}/parent`,'PATCH',{
        parentId:null,expectedParentId:task.id,version:child.version,
      });
      await synchronizeAfterSave(()=>{ ctx.notify('แยกเป็นงานอิสระแล้ว'); renderSubtasks(); renderChecklist(); });
    } catch (error) { handleError(error,error.status === 409); }
    finally { setBusy(false); }
  }

  function renderSubtasks(state = ctx.getState()) {
    const section = $('[data-task-subtasks]');
    if (!section) return false;
    const html = subtasks(state);
    if (html === subtaskMarkup) return false;
    const wasChoosing = document.activeElement?.matches('[name="existingSubtask"]') && section.contains(document.activeElement);
    section.innerHTML = html;
    subtaskMarkup = html;
    if (wasChoosing) $('[name="existingSubtask"]')?.focus({preventScroll:true});
    return true;
  }

  function taskOption(candidate:Task,selected?:string) {
    return `<option value="${esc(candidate.id)}"${candidate.id === selected ? ' selected' : ''}>${esc([candidate.taskKey,candidate.title].filter(Boolean).join(' · '))}</option>`;
  }

  function linkableTasks(state:AppState) {
    if (!task.boardOnly) return [];
    const byId = new Map(state.tasks.map(item=>[item.id,item]));
    const ancestors = new Set<string>();
    for (let id = task.id; id && !ancestors.has(id); id = byId.get(id)?.parentId) ancestors.add(id);
    return state.tasks.filter(candidate=>!ancestors.has(candidate.id) && !candidate.parentId && !candidate.boardOnly
      && candidate.workspaceId === task.workspaceId && (candidate.projectId ?? null) === (task.projectId ?? null)
      && (candidate.workAccessRootId ?? null) === (task.workAccessRootId ?? null)
      && !candidate.shared && candidate.canEdit && candidate.canManageStructure !== false
      && candidate.workflow === task.workflow && candidate.requiresTest === task.requiresTest
      && !candidate.dependencyIds?.length);
  }

  function subtaskLinkForm(state:AppState) {
    const tasks = linkableTasks(state);
    return `<div class="td-subtask-link">
      ${tasks.length ? `<form class="td-subtask-link-form" data-form="link-subtask">
        <label class="td-field"><span>เลือกงานที่มีอยู่</span>
          <select name="existingSubtask" required><option value="">เลือกงาน</option>${tasks.map(candidate=>
            taskOption(candidate,subtaskLinkChoice?.id)).join('')}</select>
        </label>
        <button type="submit" class="td-btn td-btn-secondary">เชื่อมเป็นงานย่อย</button>
        <p class="form-help">งานที่เลือกจะกลายเป็นงานย่อยและเชื่อมกับเช็กลิสต์ของการ์ดนี้ คำเชิญเดิมจะหมดผล</p>
      </form>` : '<p class="form-help">ไม่มีงานที่เชื่อมเป็นงานย่อยได้</p>'}
    </div>`;
  }

  async function linkSubtask(id:string) {
    const candidate = subtaskLinkChoice?.id === id ? subtaskLinkChoice : undefined;
    if (!candidate) {
      subtaskLinkStatus = 'งานนี้ไม่พร้อมให้เชื่อม กรุณาเลือกอีกครั้ง';
      renderSubtasks();
      return;
    }
    setBusy(true,'กำลังเชื่อมงาน…');
    try {
      await request(`/api/tasks/${encodeURIComponent(candidate.id)}/parent`,'PATCH',{
        parentId:task.id,expectedParentId:candidate.parentId,version:candidate.version,
      });
      subtaskLinkOpen = false;
      subtaskLinkChoice = undefined;
      subtaskLinkStatus = 'เชื่อมงานเป็นงานย่อยแล้ว';
      try { await ctx.refresh(); }
      catch { subtaskLinkStatus = 'เชื่อมงานแล้ว แต่โหลดรายการงานย่อยล่าสุดไม่ได้'; }
    } catch (error) {
      if (!current()) return;
      if (error.code === expectedAccountConflictCode || error.status === 401) {
        closeForAccessChange('กรุณาเปิดงานอีกครั้งด้วยบัญชีที่ใช้งานอยู่');
        return;
      }
      subtaskLinkStatus = error.message || 'เชื่อมงานไม่ได้ กรุณาลองอีกครั้ง';
      if ([403,404,409].includes(error.status)) {
        subtaskLinkChoice = undefined;
        await ctx.refresh().catch(()=>{});
      }
    } finally {
      setBusy(false);
      if (current()) {
        renderSubtasks();
        renderChecklist();
        ($('[name="existingSubtask"]') ?? $('[data-act="link-subtask"]'))?.focus({preventScroll:true});
      }
    }
  }

  function workflowPanel() {
    const workflow = task.workflow || 'normal';
    const steps = workflowSteps(workflow, task.requiresTest);
    if (task.status === 'rework' && !steps.includes('rework')) steps.splice(1, 0, 'rework');
    const index = steps.indexOf(task.status);
    return `<section class="td-workflow" aria-labelledby="td-workflow-heading"><div class="td-workflow-heading"><h3 id="td-workflow-heading">${icon('workflow', 16)}ขั้นตอนของงาน</h3>${taskFieldSlot('workflow', esc(workflowNames[workflow]))}</div>
      <ol class="td-step-list">${steps.map((step, i) => `<li${step === task.status ? ' aria-current="step"' : ''} class="${i < index ? 'td-step-done' : ''}"><i aria-hidden="true"></i>${esc(statusLabel[step])}</li>`).join('')}</ol>
      ${feedbackBlock(details?.reviewFeedback)}
    </section>`;
  }

  function checklistChildKey(state: AppState) {
    return JSON.stringify(state.tasks.filter(item=>item.parentId === task.id && !item.boardOnly).map(({id,title,taskKey,status})=>[id,title,taskKey,status]));
  }

  const canToggleChecklist = () => details?.canToggleChecklist ?? (task.canEdit !== false);

  function checklistBody() {
    const state = ctx.getState();
    // Live child state below is authoritative for generated links, including
    // removals while the details panel is still open.
    const items = (details?.checklist ?? []).filter(item=>item.id !== item.linkedTaskId);
    const editable = task.canEdit !== false;
    const toggleable = canToggleChecklist();
    const canSubmit = !pendingChecklistAdd || canRetryChecklistAdd(pendingChecklistAdd);
    const children = task.boardOnly ? state.tasks.filter(item=>item.parentId === task.id && !item.boardOnly) : [];
    checklistChildrenKey = checklistChildKey(state);
    const linkedItems = new Map<string,ChecklistItem[]>();
    for (const item of items) if (item.linkedTaskId) {
      const notes = linkedItems.get(item.linkedTaskId) ?? [];
      notes.push(item);
      linkedItems.set(item.linkedTaskId,notes);
    }
    const childIds = new Set(children.map(item=>item.id));
    const manual = items.filter(item=>!childIds.has(item.linkedTaskId));
    const done = manual.filter(item=>item.done).length + children.filter(item=>item.status === 'done').length;
    const total = manual.length + children.length;
    if (!task.boardOnly && !total) return '';
    return `<div class="td-section-head" data-checklist-heading><h3 id="td-checklist-title">${icon('list-checks', 18)}เช็กลิสต์ <small aria-live="polite">${done}/${total}</small></h3>
      ${task.boardOnly && editable ? action('add-checklist','เพิ่มเช็กลิสต์','plus','td-btn-plain',`aria-expanded="${checklistOpen}" aria-controls="td-checklist-entry"`) : ''}</div>
      ${total ? `<ul class="td-checklist-items">${children.map(child=>`<li>
        <div class="td-checklist-item-content">
          <div class="td-checklist-child"><input type="checkbox" disabled${child.status === 'done' ? ' checked' : ''} aria-label="${esc('สถานะงานย่อย '+child.title)}">
            <button type="button" class="td-checklist-link" data-act="open" data-id="${esc(child.id)}">${esc(child.title)} ${taskCardId(child.id,child.taskKey)}</button>
            <div class="td-checklist-child-actions">
              ${action('open-board','เปิดบอร์ด','columns-3','td-btn-plain td-checklist-board',
                `data-id="${esc(child.id)}" aria-label="เปิดบอร์ด ${esc(child.title)}"`)}
              ${statusChip(child.status)}${unlinkButton(child,state)}
            </div>
          </div>
          ${(linkedItems.get(child.id) ?? []).map(item=>{
            const note = [item.title !== child.title ? item.title : '',item.description].filter(Boolean).join('\n');
            return note ? `<div class="td-checklist-note"><p>${esc(note)}</p>${editable ? removeChecklistButton(item) : ''}</div>` : '';
          }).join('')}
        </div></li>`).join('')}${manual.map(item=>`<li>
        <div class="td-checklist-item-content">
          <label><input type="checkbox" data-checklist-item="${esc(item.id)}"${item.done?' checked':''}${toggleable?'':' disabled'}><span>${esc(item.title)}</span></label>
          ${item.description ? `<p>${esc(item.description)}</p>` : ''}
        </div>
        ${editable ? removeChecklistButton(item) : ''}
      </li>`).join('')}</ul>` : '<p class="td-empty-mini">ยังไม่มีรายการ</p>'}
      <div id="td-checklist-entry">${editable && checklistOpen ? `<form class="td-checklist-form" data-form="checklist">
        <label class="td-field"><span>หัวข้อ</span>
          <input name="checklistTitle" aria-label="ชื่อรายการเช็กลิสต์" aria-describedby="td-checklist-draft-status" placeholder="เพิ่มรายการเช็กลิสต์" value="${esc(checklistDraft)}" maxlength="${checklistTitleLimit}" required${pendingChecklistAdd ? ' readonly' : ''}>
        </label>
        <label class="td-field"><span>รายละเอียด</span><textarea name="checklistDescription" rows="2" maxlength="${checklistDescriptionLimit}"${pendingChecklistAdd ? ' readonly' : ''}>${esc(checklistDescription)}</textarea></label>
        <button type="submit" class="td-btn td-btn-secondary" aria-describedby="td-checklist-draft-status"${canSubmit ? '' : ' disabled'}>${pendingChecklistAdd ? 'ลองเพิ่มอีกครั้ง' : `${icon('plus',16)} เพิ่ม`}</button>
      </form>` : ''}</div>`;
  }

  function removeChecklistButton(item:ChecklistItem) {
    return `<button type="button" class="td-icon-btn td-btn-danger-plain" data-act="remove-checklist" data-id="${esc(item.id)}" data-expected-done="${item.done}" aria-label="ลบรายการ ${esc(item.title)}">${icon('trash-2',15)}</button>`;
  }

  function checklistDraftActions() {
    return pendingChecklistAdd && task.canEdit !== false
      ? `${action('check-checklist-draft','ตรวจผลการเพิ่ม',null,'td-btn-secondary','aria-describedby="td-checklist-draft-status"')}
        ${action('discard-checklist-draft','ล้างร่าง',null,'td-btn-plain')}` : '';
  }

  function updateChecklistStatus() {
    const status = $('#td-checklist-draft-status');
    if (status) status.textContent = task.canEdit !== false ? checklistStatus : '';
  }

  function renderChecklist() {
    const body = $('[data-checklist-body]');
    if (!body) return;
    const active = document.activeElement;
    const field = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement ? active : null;
    const name = field && body.contains(field) ? field.name : '';
    const selection = name && (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
      ? [field.selectionStart,field.selectionEnd] : null;
    body.innerHTML = checklistBody();
    body.closest('section').hidden = !body.innerHTML;
    if (name) {
      const field = $<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${CSS.escape(name)}"]`);
      field?.focus({preventScroll:true});
      if (selection?.[0] !== null && selection?.[0] !== undefined &&
          (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
        field.setSelectionRange(selection[0],selection[1]);
      }
    }
    $('[data-checklist-draft-actions]').innerHTML = checklistDraftActions();
    updateChecklistStatus();
  }

  function hasChecklistDraft() {
    return Boolean(checklistDraft || checklistDescription || pendingChecklistAdd);
  }

  function resetChecklistDraft(status = '') {
    checklistDraft = '';
    checklistDescription = '';
    checklistOpen = false;
    pendingChecklistAdd = undefined;
    checklistStatus = status;
  }

  function hydrateChecklistDraft() {
    if (checklistHydrated || !drafts || task.canEdit === false) return;
    checklistHydrated = true;
    const saved = drafts.readChecklist();
    if (!saved) return;
    checklistDraft = saved.text;
    checklistDescription = saved.description ?? '';
    checklistOpen = true;
    pendingChecklistAdd = saved.pending;
    checklistStatus = pendingChecklistAdd ? 'คืนร่างเช็กลิสต์ที่ยังรอตรวจผลการเพิ่มแล้ว' : 'คืนร่างเช็กลิสต์แล้ว';
  }

  function writeChecklistDraft() {
    drafts?.writeChecklist(hasChecklistDraft() ? {text:checklistDraft,description:checklistDescription || undefined,
      pending:pendingChecklistAdd} : undefined);
  }

  function clearChecklistAttempt(store:typeof drafts, attempt:PendingChecklistAdd) {
    if (store?.readChecklist()?.pending?.requestId === attempt.requestId) store.writeChecklist();
  }

  function checklistAccessChanged(error) {
    if (error.code === 'task_draft_scope_changed') {
      closeForAccessChange('ขอบเขตของงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
      return true;
    }
    if (error.code === expectedAccountConflictCode) {
      closeForAccessChange('บัญชีที่เปิดงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
      return true;
    }
    return accessDenied(error);
  }

  async function checkChecklistDraft() {
    const attempt = pendingChecklistAdd;
    if (!attempt || task.canEdit === false) return;
    const store = drafts;
    const query = draftScope ? `?expectedDraftScope=${encodeURIComponent(draftScope)}` : '';
    setBusy(true,'กำลังตรวจผลการเพิ่มเช็กลิสต์…');
    try {
      const result = await api<{accountId:string;saved:boolean;present?:boolean}>(`${endpoint()}/checklist-submissions/${attempt.requestId}${query}`);
      if (result.accountId !== accountId) {
        if (current()) closeForAccessChange('บัญชีที่เปิดงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง');
        return;
      }
      if (result.saved) clearChecklistAttempt(store,attempt);
      if (!current() || pendingChecklistAdd !== attempt) return;
      if (!result.saved) {
        checklistStatus = canRetryChecklistAdd(attempt) ? 'ยังยืนยันผลจากคำขอนี้ไม่ได้ กดลองเพิ่มอีกครั้งเพื่อใช้คำขอเดิม'
          : 'พ้นเวลาที่ส่งคำขอเดิมซ้ำได้แล้ว กรุณาตรวจเช็กลิสต์และประวัติ';
        return;
      }
      resetChecklistDraft(result.present === false ? 'ตรวจพบว่าเคยเพิ่มรายการนี้แล้ว แต่รายการถูกนำออกภายหลัง'
        : 'ตรวจพบว่าเพิ่มรายการเช็กลิสต์แล้ว');
      const loaded = await loadDetail(false);
      const refreshed = loaded && await ctx.refresh().then(()=>true,()=>false);
      if (current() && !refreshed) checklistStatus += ' · โหลดรายการล่าสุดไม่ได้';
    } catch (error) {
      if (!current() || checklistAccessChanged(error)) return;
      checklistStatus = error.message || 'ตรวจผลการเพิ่มไม่ได้ กรุณาลองอีกครั้ง';
    } finally {
      setBusy(false);
      if (current()) { renderChecklist(); ($('[data-act="check-checklist-draft"]') ?? $('[name="checklistTitle"]'))?.focus({preventScroll:true}); }
    }
  }

  function taskAttachmentsBody() {
    const files = details?.attachments ?? [];
    if (!files.length && !canUploadFiles()) return '';
    return `<div class="td-section-head"><h3 id="td-files-title">${icon('folder-open', 18)}ไฟล์แนบของงาน</h3>
      ${canUploadFiles() ? `${action('attach-task-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-label="แนบไฟล์ในรายละเอียดงาน" aria-describedby="td-task-file-help"')}<input type="file" name="task-files" multiple hidden>` : ''}</div>
      ${canUploadFiles() ? '<p class="form-help" id="td-task-file-help">สูงสุด 10 ไฟล์ รวมไม่เกิน 20 MB ต่อครั้ง · รูป JPG, PNG, GIF หรือ WebP</p>' : ''}
      ${attachmentList(files, taskId, undefined, canUploadFiles()) || '<p class="td-empty-mini">ยังไม่มีไฟล์แนบ</p>'}`;
  }

  function renderTaskAttachments() {
    const section = $('[data-task-files-panel]');
    if (section) section.innerHTML = taskAttachmentsBody();
  }

  async function uploadTaskFiles(files: File[]) {
    if (busy || !canUploadFiles()) return;
    setBusy(true, 'กำลังแนบไฟล์ในงาน…');
    try {
      await request(`${endpoint()}/files`, 'POST', fileUploadForm(files));
      if (current()) {
        await loadDetail();
        ctx.notify('แนบไฟล์ในงานแล้ว');
      }
    } catch (error) { handleError(error); }
    finally { setBusy(false); }
  }

  async function deleteTaskMedia(fileId?: string, commentId?: string) {
    const comment = commentId ? details?.comments.find(item => item.id === commentId) : undefined;
    const removable = commentId ? comment?.authorId === accountId && task.canEdit !== false : canUploadFiles();
    if (!removable) return;
    const file = fileId ? (comment ? comment.attachments : details?.attachments)?.find(item => item.id === fileId) : comment?.image;
    if (!file) return;
    const currentTaskId = taskId;
    const path = fileId ? attachmentPath(currentTaskId, fileId, commentId) : commentImagePath(currentTaskId, commentId);
    if (file.url !== path) return;
    const confirmed = await confirmAction(`ลบ “${file.name}” ออกจาก${commentId ? 'ความคิดเห็น' : 'งานนี้'}หรือไม่?`, {
      title: 'ลบไฟล์แนบ', confirmLabel: 'ลบไฟล์', destructive: true,
    });
    if (!confirmed || !current() || busy || mode !== 'detail' || taskId !== currentTaskId) return;
    setBusy(true, 'กำลังลบไฟล์แนบ…');
    try {
      await request(path, 'DELETE');
      if (previewCache.current?.url === path) previewCache.current = undefined;
      if (current() && await loadDetail()) {
        $(`[data-act="attach-${commentId ? 'comment' : 'task'}-files"]`)?.focus({preventScroll:true});
      }
    } catch (error) {
      if (error.status === 404 && current()) await loadDetail();
      else handleError(error);
    }
    finally { setBusy(false); }
  }

  function openChecklist() {
    if (!task.boardOnly || mode !== 'detail' || !details || task.canEdit === false) return;
    checklistOpen = true;
    renderChecklist();
    $('[name="checklistTitle"]')?.focus({preventScroll:true});
  }

  function submitChecklist(form:HTMLFormElement, focus = true) {
    const title = (form.elements.namedItem('checklistTitle') as HTMLInputElement).value.trim();
    const description = (form.elements.namedItem('checklistDescription') as HTMLTextAreaElement).value.trim();
    if (title) void saveChecklist({action:'add',title,description:description || undefined},focus);
  }

  async function saveChecklist(change: ChecklistChange, focus = true) {
    if (busy || !details || (change.action === 'toggle' ? !canToggleChecklist() : task.canEdit === false)) return;
    if (change.action === 'add' && !task.boardOnly) return;
    const firstAttempt = change.action === 'add' && !pendingChecklistAdd;
    if (change.action === 'add' && !pendingChecklistAdd) {
      const {title,description} = change;
      pendingChecklistAdd = {title,description,requestId:createRequestId(),startedAt:Date.now()};
      checklistDraft = title;
      checklistDescription = description ?? '';
      writeChecklistDraft();
    }
    const attempt = change.action === 'add' ? pendingChecklistAdd : undefined;
    if (attempt && !canRetryChecklistAdd(attempt)) {
      checklistStatus = 'พ้นเวลาที่ส่งคำขอเดิมซ้ำได้แล้ว กรุณาตรวจเช็กลิสต์และประวัติ';
      renderChecklist();
      $('[data-act="check-checklist-draft"]')?.focus({preventScroll:true});
      return;
    }
    const store = drafts;
    const payload = {...change,...(attempt ? {title:attempt.title,description:attempt.description,linkedTaskId:attempt.linkedTaskId,requestId:attempt.requestId} : {}),
      ...(draftScope ? {expectedDraftScope:draftScope} : {})};
    setBusy(true, 'กำลังบันทึกเช็กลิสต์…');
    try {
      const {checklist} = await request<{checklist:ChecklistItem[]}>(`${endpoint()}/checklist`,'PATCH',payload);
      if (attempt) clearChecklistAttempt(store,attempt);
      if (!current()) return;
      ++loadEpoch;
      details.checklist = checklist;
      checklistHistoryDirty = true;
      if (attempt && pendingChecklistAdd === attempt) resetChecklistDraft(firstAttempt ? 'เพิ่มรายการเช็กลิสต์แล้ว' : 'ตรวจคำขอเพิ่มเช็กลิสต์แล้ว');
      try { await ctx.refresh(); }
      catch { ctx.notify('บันทึกเช็กลิสต์แล้ว แต่โหลดความคืบหน้าล่าสุดบนการ์ดไม่ได้'); }
      await refreshChecklistHistory();
    } catch (error) {
      if (current() && error.code === checklistToggleForbiddenCode) {
        if (await loadDetail(false)) ctx.notify(error.message);
        return;
      }
      if (!current() || checklistAccessChanged(error)) return;
      if (attempt && pendingChecklistAdd === attempt) {
        if (!error.status || [408,429].includes(error.status) || error.status >= 500) {
          checklistStatus = 'ยังตรวจผลการเพิ่มเช็กลิสต์ไม่ได้ ลองตรวจผลหรือเพิ่มอีกครั้งด้วยคำขอเดิม';
          return;
        }
        if (firstAttempt) {
          pendingChecklistAdd = undefined;
          writeChecklistDraft();
        }
        checklistStatus = error.message || 'เพิ่มรายการเช็กลิสต์ไม่ได้';
        return;
      }
      const changed = error.code === checklistChangedCode;
      const refreshed = changed && await loadDetail(false);
      handleError(error,changed && !refreshed);
    } finally {
      setBusy(false);
      if (current()) {
        renderChecklist();
        const target = change.action !== 'add' && $<HTMLInputElement>(`[data-checklist-item="${CSS.escape(change.itemId)}"]`);
        if (focus) (target || $('[data-act="check-checklist-draft"]') || $('[name="checklistTitle"]') || $('[data-act="add-checklist"]'))?.focus({preventScroll:true});
      }
    }
  }

  async function refreshChecklistHistory() {
    if (!current() || tab !== 'history' || !checklistHistoryDirty) return;
    if (await loadDetail(false) === false && current()) ctx.notify('โหลดประวัติเช็กลิสต์ล่าสุดไม่สำเร็จ');
  }

  function descriptionView() {
    if (task.descriptionHtml) return `<div class="td-rich-content" data-description-view>${task.descriptionHtml}</div>`;
    if (task.description) return `<p class="td-prose" data-description-view>${linkedText(task.description)}</p>`;
    return '<p class="td-empty-mini" data-description-view>ยังไม่มีรายละเอียด</p>';
  }

  function descriptionSection(compact: boolean) {
    const editable = task.canEdit !== false || task.canEditAsAdvisor;
    if (!editable && compact && !task.descriptionHtml && !task.description) return '';
    return `<section class="td-section td-document-description${editable ? ' td-description-editable' : ''}" aria-labelledby="td-description-label">
      <div class="td-section-head"><h3 id="td-description-label">${icon('clipboard-list', 18)}รายละเอียด</h3>
        ${editable ? action('edit-description', 'แก้ไขรายละเอียด', 'pencil', 'td-btn-plain') : ''}</div>
      <div data-description-panel>${descriptionView()}</div>
      <p data-description-status class="td-description-status" role="status"></p>
    </section>`;
  }

  function taskFieldSlot(field: TaskDetailField, value: string, hasChoices = true) {
    const editable = hasChoices && canEditTaskDetailField(field, task as Task);
    const compact = ['startDate', 'dueDate', 'priority', 'blocked'].includes(field);
    const trigger = editable ? `<button type="button" class="td-icon-btn td-inline-trigger" data-act="edit-task-field" data-field="${field}" aria-label="แก้ไข${taskDetailLabels[field]}" title="แก้ไข${taskDetailLabels[field]}">${icon('pencil', 14)}</button>` : '';
    return `<div class="td-inline-field${editable ? ' td-inline-editable' : ''}${compact ? ' td-meta-compact' : ''}" data-task-field="${field}">
      ${field === 'title' ? `<h2 id="td-title" tabindex="-1" data-task-field-value>${value}</h2>` : `<div data-task-field-value>${value}</div>`}${trigger}</div>`;
  }

  function storyPointLabel(points?: StoryPoints) {
    return points === undefined ? 'Planning Poker' : `${points} คะแนน`;
  }

  function paintStoryPoints(points?: StoryPoints) {
    const label = $('[data-story-point-label]');
    if (!label) return;
    label.textContent = storyPointLabel(points);
  }

  async function showPlanningPoker() {
    const target = taskId;
    if (closePoker || mode !== 'detail') return;
    try {
      const { openPlanningPoker } = await import('./planning-poker');
      if (!current() || taskId !== target || mode !== 'detail' || closePoker) return;
      closePoker = openPlanningPoker({
        taskId: target, accountId, title: task.title, storyPoints: details?.storyPoints ?? task.storyPoints,
        onEstimate(points) {
          if (!current() || taskId !== target) return;
          if (details) details.storyPoints = points;
          paintStoryPoints(points);
          void loadDetail(false);
          void ctx.refresh().catch(() => {});
        },
        onAccessError(error) {
          if (!current() || taskId !== target) return;
          if (error.code === expectedAccountConflictCode) closeForAccessChange(error.message);
          else handleError(error);
        },
        onClose() { closePoker = undefined; },
      });
    } catch (error) { handleError(error); }
  }

  function taskOverview(state: AppState) {
    const project = state.projects.find(item => item.id === task.projectId);
    const parent = state.tasks.find(item => item.id === task.parentId);
    const assigneeIds = new Set([...(task.assigneeIds ?? []), ...(task.guestAssigneeIds ?? [])]);
    const compact = Boolean(task.parentId);
    lastStatusMarkup = statusMarkup(task as Task,state);
    const editable = task.canEdit !== false;
    const hasParentChoices = task.boardOnly && Boolean(parent) && taskParentChoices(task as Task,state).length > 0;
    const badges = task.shared ? `<span class="td-access-note">${icon(task.canEdit ? 'pencil' : 'eye', 14)}${task.canEdit ? 'แก้ไขได้' : 'ดูได้'}</span>` : '';
    const meta = [
      !task.shared && (!compact || project) ? property('โปรเจกต์', 'folder', taskFieldSlot('projectId', project ? esc(project.name) : 'ไม่ได้ระบุ')) : '',
      task.parentId ? property(task.boardOnly ? 'บอร์ดงาน' : parent?.boardOnly ? 'การ์ดต้นทาง' : 'งานหลัก', 'list-tree', taskFieldSlot('parentId',parent
        ? `<button type="button" class="td-parent-link" data-act="open" data-id="${esc(parent.id)}">${esc(parent.title)} ${taskCardId(parent.id,parent.taskKey)}</button>`
        : 'งานหลักปัจจุบัน',hasParentChoices)) : '',
      editable || !compact || task.startDate ? property('วันที่เริ่ม', 'calendar', taskFieldSlot('startDate', dueDate(task.startDate))) : '',
      editable || !compact || task.dueDate ? property('กำหนดส่ง', 'calendar-check', taskFieldSlot('dueDate', dueDate(task.dueDate))) : '',
      editable || !compact || task.priority !== 'normal' ? property('ความสำคัญ', 'activity', taskFieldSlot('priority', esc(priorityLabel[task.priority]))) : '',
      property('Story Points', 'layers', `<button type="button" class="td-story-points" data-act="planning-poker" title="เปิด Planning Poker"><span data-story-point-label>${storyPointLabel(details?.storyPoints ?? task.storyPoints)}</span>${icon('chevron-right', 14)}</button>`),
      editable || !compact || task.blocked ? property('ป้ายติดปัญหา', 'flag', taskFieldSlot('blocked', task.blocked ? `<span class="td-blocked">${icon('flag', 13)}ติดปัญหา</span>` : 'ไม่มีป้าย')) : '',
      (!task.shared && (editable || !compact || assigneeIds.size)) || (task.shared && task.assigneeIds.includes(state.user.id))
        ? property('ผู้รับผิดชอบงานนี้', 'users', taskFieldSlot('assigneeIds', task.shared ? 'คุณ' : assigneeIds.size
          ? `<a href="#work-contribution-title">${assigneeIds.size} คน</a>`
          : 'ยังไม่ได้มอบหมายงานนี้'), true) : '',
    ].join('');
    return `<header class="td-intro"><div class="td-heading-row">${taskCardId(task.id,task.taskKey)}${badges}<div class="td-task-status" data-task-status>${lastStatusMarkup}</div></div>${taskFieldSlot('title', esc(task.title))}${waitingNotice(task)}</header>
      ${meta ? `<dl class="td-meta" aria-label="ข้อมูลงาน">${meta}</dl>` : ''}
      ${compact ? feedbackBlock(details?.reviewFeedback) : workflowPanel()}`;
  }

  function statusMarkup(entry:Task,state:AppState) {
    const control = statusControl(entry,state);
    const board = !entry.boardOnly && entry.id !== ctx.getBoardId() ? action('open-board','เปิดบอร์ด','columns-3','td-btn-secondary') : '';
    const change = control.kind ? action('change-status', control.label, control.target === 'todo' ? 'rotate-ccw' : 'circle-check-big',
      control.target === 'todo' ? 'td-btn-secondary' : 'td-btn-primary', `data-target="${control.target}"`) : '';
    return `${statusChip(entry.status)}${control.note ? `<span class="td-access-note">${esc(control.note)}</span>` : ''}
      ${board || change ? `<div class="td-status-actions">${board}${change}</div>` : ''}`;
  }

  function refreshStatus(entry:Task,state:AppState) {
    const host = $('[data-task-status]');
    if (!host) return;
    const html = statusMarkup(entry,state);
    if (lastStatusMarkup !== html) {
      host.innerHTML = html;
      lastStatusMarkup = html;
    }
  }

  async function changeStatus(button:HTMLButtonElement) {
    const state = ctx.getState();
    const entry = state.tasks.find(item=>item.id === taskId);
    if (!entry || mode !== 'detail') return;
    const control = statusControl(entry,state);
    if (!control.kind || control.target !== button.dataset.target) { refreshStatus(entry,state); return; }
    if (inlineEdit) { ctx.notify('บันทึกหรือยกเลิกการแก้ไขก่อนเปลี่ยนสถานะ'); return; }
    const confirmed = await ctx.confirmBoardMove([entry],control.target);
    if (confirmed === null || !current() || !button.isConnected || busy) return;
    setBusy(true,'กำลังเปลี่ยนสถานะ…');
    try {
      if (control.kind === 'workflow') {
        await request(endpoint(),'PATCH',{status:control.target,version:entry.version,boardMove:true,confirmResponsibility:confirmed,
          ...(draftScope ? {expectedDraftScope:draftScope} : {})});
      } else {
        const move = control.kind === 'main'
          ? createBoardMove(entry.id,'board-status',accountId,{status:control.target,version:entry.version,confirmResponsibility:confirmed})
          : createBoardMove(entry.parentId,'board',accountId,{action:'place',taskId:entry.id,sourceColumnId:control.source,
            columnId:control.target,expectedPosition:entry.boardPositionRevision ?? null,confirmResponsibility:confirmed});
        if (!await ctx.saveBoardMove(move,accountId)) return;
      }
      await synchronizeAfterSave(async () => {
        const loaded = await loadDetail(false);
        if (!current() || taskId !== entry.id) return;
        const latest = ctx.getState().tasks.find(item=>item.id === taskId);
        if (!latest) return;
        task = {...latest, description: details.description ?? task.description, descriptionHtml: details.descriptionHtml};
        base = {...task,version:Math.min(task.version,details.version ?? task.version)};
        $('[data-task-overview]').innerHTML = taskOverview(ctx.getState());
        if (!loaded) {
          $('[data-act="reload"]').hidden = false;
          ctx.notify('บันทึกสถานะแล้ว แต่โหลดรายละเอียดล่าสุดไม่ได้');
        } else if (latest.status !== control.target) {
          ctx.notify(`สถานะล่าสุดของงานคือ “${statusLabel[latest.status]}”`);
        }
      });
    } catch (error) {
      if (error.status === 403) ctx.notify(error.message);
      else handleError(error,error.status === 409);
    } finally { setBusy(false); }
  }

  function taskCover() {
    const cover = entityImageSrc('tasks', task.id, task.imageUrl);
    if (!cover) return canEditTaskDetailField('cover', task as Task)
      ? `<div class="td-inline-field" data-task-field="cover">${action('edit-task-field', 'เพิ่มรูปปก', 'plus', 'td-btn-plain td-cover-add', 'data-field="cover"')}</div>`
      : '';
    return taskFieldSlot('cover', `<a class="td-cover-link" href="${esc(cover)}" target="_blank" rel="noopener noreferrer" aria-label="เปิดรูปปกงาน">
      <img class="td-cover" src="${esc(cover)}" alt="รูปปกงาน ${esc(task.title)}" decoding="async"></a>`);
  }

  function detailBody(state: AppState) {
    const compact = Boolean(task.parentId);
    subtaskMarkup = subtasks(state);
    const checklist = checklistBody();
    return renderWorkspaceTaskDocument({
      cover:`<div class="td-document-cover" data-task-cover>${taskCover()}</div>`,
      intro:`<div data-task-overview>${taskOverview(state)}</div>`,
      sections:`
      ${!task.shared ? '<section class="td-section" data-work-contributions aria-labelledby="work-contribution-title"></section>' : ''}
      <p class="td-description-status" data-task-field-status role="status"></p>
      ${descriptionSection(compact)}
      <section class="td-section td-task-attachments" data-task-files-panel aria-labelledby="td-files-title">${taskAttachmentsBody()}</section>
      <section class="td-section td-checklist" aria-labelledby="td-checklist-title"${checklist ? '' : ' hidden'}>
        <div data-checklist-body>${checklist}</div>
        <p id="td-checklist-draft-status" class="td-description-status" role="status">${task.canEdit !== false ? esc(checklistStatus) : ''}</p>
        <div class="td-attach-actions" data-checklist-draft-actions>${checklistDraftActions()}</div>
      </section>
      <div data-task-subtasks>${subtaskMarkup}</div>
      <section class="td-section td-activity" aria-label="กิจกรรมของงาน"><div class="td-tabbar">${['comments', 'history'].map(item => `<button type="button" data-act="tab" data-tab="${item}" aria-pressed="${tab === item}">${icon(item === 'comments' ? 'message-square' : 'history', 16)}${item === 'comments' ? 'ความคิดเห็น' : 'ประวัติ'}</button>`).join('')}</div><div class="td-activity-panel"></div></section>
    `,
    });
  }

  function renderWorkContributions() {
    const host = $<HTMLElement>('[data-work-contributions]');
    if (!host) return;
    const state = ctx.getState();
    const entry = state.tasks.find(item=>item.id === taskId) ?? task;
    const project = state.projects.find(item=>item.id === entry.projectId);
    rosterKey = workRosterKey(state,entry);
    const contributionTask = taskId;
    const stillEditing = () => current() && contributionTask === taskId;
    drawWorkContributions(host,taskId,details?.workContributions ?? [],contributionEditor,{
      request,
      people:eligibleTaskPeople(state,entry.workspaceId,entry.projectId,entry.workAccessRootId),
      participants:workParticipants(state,entry),
      responsible:new Set([...entry.assigneeIds,...entry.guestAssigneeIds ?? []]),
      projectResponsible:new Set(entry.workAccessRootId ? [] : [...project?.assigneeIds ?? [],...project?.guestAssigneeIds ?? []]),
      teamMembers:new Set(state.workspaces.find(space=>space.id === entry.workspaceId)?.memberIds),
      invitedContributors:new Set(entry.guestContributorIds),
      editable:entry.canEdit !== false,
      changed:async (items,version)=>{
        if (!stillEditing()) return;
        ++loadEpoch;
        details = {...details,workContributions:items,version};
        task = {...task,version};
        base = {...base,version};
        await ctx.refresh();
      },
      refresh:async ()=>{
        await ctx.refresh();
        if (!stillEditing()) return;
        const loaded = await loadDetail(false);
        if (!stillEditing()) return;
        if (!loaded) throw new Error('โหลดหน้าที่ล่าสุดไม่สำเร็จ กรุณาลองอีกครั้ง');
        return details?.workContributions ?? [];
      },
      redraw:()=>{if (stillEditing()) renderWorkContributions();},
      accessDenied,
    });
  }

  function eventChanges(item: HistoryEvent) {
    const fields = (item.changes || []).filter(change => Object.hasOwn(fieldNames, change.field)).map(change => {
      const label = fieldNames[change.field];
      const target = `data-history="${esc(item.id)}" data-field="${esc(change.field)}"`;
      const allowed = task.canEdit !== false && change.canUndo;
      const undo = allowed ? action('undo', 'ย้อนค่าช่องนี้', 'history', 'td-btn-plain td-undo-trigger', `${target} aria-label="ย้อนค่า${esc(label)}"`) : '';
      return `<section class="td-change"><h4>${esc(label)}</h4><dl><div><dt>ก่อนแก้ไข</dt><dd>${comparisonValue(change.field, change.before, change.beforeHtml)}</dd></div><div><dt>หลังแก้ไข</dt><dd>${comparisonValue(change.field, change.after, change.afterHtml)}</dd></div></dl>${undo}</section>`;
    }).join('');
    const contribution = item.contribution;
    const checklist = item.checklistChange;
    const change = contribution ? {title:`หน้าที่ของ ${contribution.personName}`,
      before:workResponsibilityLabel(contribution.before),after:workResponsibilityLabel(contribution.after)}
      : checklist ? {title:`รายการเช็กลิสต์ · ${checklist.title}`,before:checklistStateLabel(checklist.before),after:checklistStateLabel(checklist.after)} : null;
    return fields + (change ? `<section class="td-change"><h4>${esc(change.title)}</h4><dl>
      <div><dt>ก่อนแก้ไข</dt><dd>${comparisonValue('text',change.before)}</dd></div>
      <div><dt>หลังแก้ไข</dt><dd>${comparisonValue('text',change.after)}</dd></div></dl></section>` : '');
  }

  function destroyCommentEditor() {
    commentEditor?.destroy();
    commentEditor = undefined;
  }

  function clearCommentState() {
    commentDraft = '';
    commentDraftHtml = '';
    commentStatus = '';
    commentHadFiles = false;
    pendingComment = undefined;
    selectedImage = null;
    commentFiles = [];
    replyId = null;
  }

  function hasCommentDraft() {
    return Boolean(commentDraft.trim() || commentDraftHtml && commentDraftHtml !== '<p></p>' || replyId || commentHadFiles || pendingComment);
  }

  function hydrateCommentDraft() {
    if (commentHydrated || !drafts || task?.canEdit === false) return;
    commentHydrated = true;
    const saved = drafts.readComment();
    if (!saved) return;
    commentDraft = saved.text;
    commentDraftHtml = saved.html ?? '';
    replyId = saved.replyId ?? null;
    commentHadFiles = Boolean(saved.hadFiles);
    pendingComment = saved.pending;
    commentStatus = pendingComment ? 'คืนร่างความคิดเห็นที่ยังรอตรวจผลการส่ง' : 'คืนร่างความคิดเห็นแล้ว';
  }

  function updateCommentDraftControls() {
    const status = $('[data-comment-draft-status]');
    if (!status) return;
    const missingFiles = commentHadFiles && !selectedImage && !commentFiles.length;
    status.textContent = [commentStatus, missingFiles ? 'เลือกไฟล์แนบใหม่ก่อนส่ง' : ''].filter(Boolean).join(' · ');
    status.hidden = !status.textContent;
    $('[data-comment-draft-actions]').hidden = !hasCommentDraft();
    $('[data-act="check-comment-draft"]').hidden = !pendingComment;
    $('[data-act="comment-text-only"]').hidden = !missingFiles || Boolean(pendingComment);
    $('[data-act="discard-comment-draft"]').hidden = !hasCommentDraft();
    const plainEditor = $<HTMLTextAreaElement>('textarea[name="body"]');
    if (plainEditor) plainEditor.readOnly = Boolean(pendingComment);
  }

  function writeCommentDraft() {
    drafts?.writeComment(hasCommentDraft() ? {
      text:pendingComment?.body ?? commentDraft,
      html:pendingComment ? pendingComment.bodyHtml : commentDraftHtml || undefined,
      replyId:pendingComment ? pendingComment.parentId ?? undefined : replyId ?? undefined,
      hadFiles:commentHadFiles, pending:pendingComment,
    } : undefined);
    updateCommentDraftControls();
  }

  function selectCommentFiles(value: boolean) {
    commentHadFiles = value;
    renderCommentFileDraft();
    writeCommentDraft();
  }

  async function checkCommentDraft() {
    const attempt = pendingComment;
    if (!attempt) return;
    setBusy(true, 'กำลังตรวจผลการส่งความคิดเห็น…');
    try {
      const {saved} = await api<{saved:boolean}>(`${endpoint()}/comment-submissions/${attempt.requestId}`);
      if (!current() || pendingComment !== attempt) return;
      if (saved) {
        clearCommentState();
        drafts?.writeComment();
        commentStatus = 'ตรวจพบว่าส่งความคิดเห็นแล้ว';
        renderActivity();
        await loadDetail(false);
      } else {
        commentStatus = 'ยังไม่พบความคิดเห็นจากคำขอนี้ กดส่งอีกครั้งเพื่อใช้คำขอเดิม';
        updateCommentDraftControls();
      }
    } catch (failure) {
      if (!current() || accessDenied(failure)) return;
      commentStatus = failure.message || 'ตรวจผลความคิดเห็นไม่ได้ กรุณาลองอีกครั้ง';
      updateCommentDraftControls();
    } finally { setBusy(false); }
  }

  async function mountCommentEditor(focus: boolean) {
    const root = $('[data-comment-editor]');
    if (!root) return;
    const submit = root.closest('form').querySelector<HTMLButtonElement>('button[type="submit"]');
    try {
      const {createDescriptionEditor} = await import('./description-editor');
      if (!current() || !root.isConnected) return;
      const content = commentDraftHtml || `<p>${linkedText(commentDraft).replace(/\r?\n/g, '<br>')}</p>`;
      commentEditor = createDescriptionEditor(root, content, {
        field: 'comment',
        mentionPeople: task.shared ? undefined : () => {
          const state = ctx.getState();
          const people = task.workAccessRootId ? eligibleTaskPeople(state,task.workspaceId,task.projectId,task.workAccessRootId) :
            state.people.filter(person=>state.workspaces.find(workspace=>workspace.id === task.workspaceId)?.memberIds.includes(person.id));
          return people.filter(person=>person.id !== state.user.id);
        },
        onUpdate({html, text}) {
          if (busy || pendingComment) return;
          commentDraftHtml = html;
          commentDraft = text;
          writeCommentDraft();
        },
      });
      if (busy || pendingComment) commentEditor.setEditable(false);
      else if (focus) commentEditor.focus();
    } catch {
      if (!current() || !root.isConnected) return;
      root.innerHTML = `<textarea id="td-comment" name="body" aria-labelledby="td-comment-label" maxlength="4000" rows="2" placeholder="เขียนความคิดเห็น…">${esc(commentDraft)}</textarea>`;
      if (focus) root.querySelector('textarea').focus();
    } finally {
      if (current() && root.isConnected) {
        root.removeAttribute('aria-busy');
        submit.disabled = busy;
        if (busy) submit.dataset.pending = 'true';
        updateCommentDraftControls();
      }
    }
  }

  function renderActivity(focusComment = false) {
    const panel = $('.td-activity-panel');
    if (!panel) return;
    destroyCommentEditor();
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-act="tab"]')) button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    if (!details || loadError) {
      panel.innerHTML = loadError ? action('reload-detail', 'โหลดข้อมูลกิจกรรมอีกครั้ง', '', 'td-btn-plain') : contentSkeleton('กำลังโหลดข้อมูลกิจกรรม…', 'list');
      return;
    }
    if (tab === 'history') {
      panel.innerHTML = details.history.length ? `<ol class="td-history">${details.history.map(item => `<li data-task-activity="${esc(item.id)}" tabindex="-1"><div><strong>${esc(item.authorName)}</strong><time>${esc(readableTime(item.createdAt))}</time></div><p>${esc(item.body)}</p>${feedbackBlock(item.reviewFeedback)}${eventChanges(item)}</li>`).join('')}</ol>` : '<p class="td-empty-mini">ยังไม่มีประวัติการเปลี่ยนแปลง</p>';
      return;
    }
    const target = details.comments.find(comment => comment.id === replyId);
    panel.innerHTML = `<div class="td-comments">${details.comments.length ? threadHtml(details.comments, taskId,ctx.getState().people,task.canEdit !== false,accountId) : '<p class="td-empty-mini">ยังไม่มีความคิดเห็น</p>'}</div>
      ${task.canEdit === false ? '' : `<form class="td-compose" data-form="comment">
        ${replyId ? `<div class="td-reply-to">${target ? `ตอบกลับ ${esc(target.authorName)}` : 'ความคิดเห็นที่ตอบกลับไม่อยู่แล้ว'} ${action('cancel-reply', 'ยกเลิกการตอบกลับ', '', 'td-btn-plain')}</div>` : ''}
        <span class="td-sr" id="td-comment-label">ความคิดเห็น</span>
        <div class="td-description-editor td-comment-editor" data-comment-editor aria-busy="true">${contentSkeleton('กำลังเตรียมตัวแก้ไขความคิดเห็น…', 'form')}</div>
        <p class="form-help" data-comment-draft-status role="status" hidden></p>
        <div class="td-attach-actions" data-comment-draft-actions hidden>
          ${action('check-comment-draft','ตรวจผลการส่ง',null,'td-btn-secondary','hidden')}
          ${action('comment-text-only','ใช้ร่างโดยไม่แนบไฟล์',null,'td-btn-secondary','hidden')}
          ${action('discard-comment-draft','ล้างร่างความคิดเห็น',null,'td-btn-plain','hidden')}
        </div>
        <div class="td-compose-actions">
          <div class="td-attach-actions">
            ${action('attach-image', 'แนบรูป', 'plus', 'td-btn-secondary', 'aria-describedby="td-image-help"')}
            <input name="image" type="file" accept="${imageTypes.join(',')}" hidden>
            ${canUploadFiles() ? `${action('attach-comment-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-label="แนบไฟล์ในความคิดเห็น" aria-describedby="td-image-help"')}
              <input name="comment-files" type="file" multiple hidden>` : ''}
          </div>
          <button type="submit" class="td-btn td-btn-primary" disabled>${icon('send', 14)} <span>${pendingComment ? 'ลองส่งอีกครั้ง' : 'ส่งความคิดเห็น'}</span></button>
        </div>
        <small id="td-image-help">${canUploadFiles() ? 'แนบได้สูงสุด 10 ไฟล์ รวมกันไม่เกิน 20 MB · ' : 'รูปไม่เกิน 20 MB · '}รูป JPG, PNG, GIF หรือ WebP${task.workAccessRootId ? '' : ' · รูปที่แสดงในความคิดเห็นเปิดได้ด้วยลิงก์รูป'}</small>
        <div class="td-image-selection" aria-live="polite"></div>
        <div data-comment-file-draft aria-live="polite"></div>
      </form>`}`;
    renderCommentFileDraft();
    updateCommentDraftControls();
    void mountCommentEditor(focusComment);
  }

  function renderCommentFileDraft() {
    draftThumbnails.retain([...commentFiles, ...taskFileDraft]);
    const url = commentPreview(selectedImage ?? undefined);
    const selection = $('.td-image-selection');
    if (selection) selection.innerHTML = selectedImage
      ? `<img class="entity-image-preview" src="${esc(url)}" alt="ตัวอย่างรูปแนบ"><span>${esc(selectedImage.name)}</span>${action('remove-image', 'เอารูปออก', 'x', 'td-btn-plain')}` : '';
    const list = $('[data-comment-file-draft]');
    if (list) list.innerHTML = attachmentDraftList(commentFiles,'comment',draftThumbnails.url);
  }

  function renderTaskFileDraft() {
    draftThumbnails.retain([...commentFiles, ...taskFileDraft]);
    const list = $('[data-task-file-draft]');
    if (list) list.innerHTML = attachmentDraftList(taskFileDraft,'task',draftThumbnails.url);
  }

  function creationSubject(task: DraftTask) {
    return task.boardOnly ? 'การ์ด' : task.parentId ? 'งานย่อย' : 'งาน';
  }

  function createBody(state: AppState) {
    const projects = state.projects.filter(project => project.workspaceId === task.workspaceId && (project.canCreateTask !== false || project.id === task.projectId));
    const title = `สร้าง${creationSubject(task)}`;
    const inheritsPlan = Boolean(task.parentId) || creatingInProject();
    const group = state.workspaces.some(space => space.id === task.workspaceId && space.type === 'group');
    const manageStructure = !task.shared && task.canManageStructure !== false;
    return `<h2 id="td-title" tabindex="-1">${title}</h2><form id="td-edit-form" data-form="edit" class="td-edit">
      <label class="td-field td-wide"><span>${task.boardOnly ? 'ชื่อการ์ด' : 'ชื่องาน'} <em>*</em></span><input name="title" required maxlength="200" value="${esc(task.title)}" placeholder="${task.boardOnly ? 'ระบุชื่อการ์ด' : 'ระบุชื่องาน'}" autocomplete="off"></label>
      <div class="td-field td-wide"><span id="td-description-label">รายละเอียด</span>
        <div class="td-description-editor" data-description-editor aria-busy="true">
          <div role="status"><span class="skeleton-status">กำลังเตรียมตัวแก้ไขรายละเอียด…</span><span class="skeleton skeleton-block" aria-hidden="true"></span></div>
        </div>
      </div>
      ${canUploadFiles() ? `<fieldset class="td-task-file-editor td-wide"><legend>ไฟล์แนบของงาน</legend>
        ${task.id ? attachmentList(details?.attachments, task.id) : ''}
        <div class="td-attach-actions">${action('attach-task-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-describedby="td-task-file-help"')}<input type="file" name="task-files" multiple hidden>
        <small id="td-task-file-help">สูงสุด 10 ไฟล์ รวมไม่เกิน 20 MB ต่อครั้ง · รูป JPG, PNG, GIF หรือ WebP</small></div>
        <div data-task-file-draft aria-live="polite">${attachmentDraftList(taskFileDraft,'task',draftThumbnails.url)}</div>
      </fieldset>` : ''}
      ${imageEditor('รูปปกงาน',task.id ? entityImageSrc('tasks',task.id,task.imageUrl) : '')}
      ${!manageStructure || inheritsPlan ? '' : `<label class="td-field"><span>โปรเจกต์</span><select name="projectId"><option value="">ไม่ระบุโปรเจกต์</option>${projects.map(project => `<option value="${esc(project.id)}"${project.id === task.projectId ? ' selected' : ''}>${esc(project.name)}</option>`).join('')}</select></label>`}
      ${inheritsPlan ? '' : `<div class="td-wide">${planFields(task.workflow, task.requiresTest)}</div>`}
      <label class="td-field"><span>วันที่เริ่ม</span><input type="date" name="startDate" value="${esc(task.startDate || '')}"></label>
      <label class="td-field"><span>กำหนดส่ง</span><input type="date" name="dueDate" min="${esc(task.startDate || '')}" value="${esc(task.dueDate || '')}"></label>
      <label class="td-field"><span>ความสำคัญ</span><select name="priority">${taskPriorityOptions(task.priority)}</select></label>
      <label class="td-check td-flag"><input type="checkbox" name="blocked"${task.blocked ? ' checked' : ''}>${icon('flag', 15)} ติดปัญหา</label>
      ${!manageStructure ? '' : `<fieldset class="td-people td-wide"><legend>ผู้รับผิดชอบ</legend><small class="td-assignee-count" data-assignee-count aria-live="polite"></small><div data-assignee-options>${taskAssigneeOptions(state,task.workspaceId,task.projectId,task.assigneeIds,task.workAccessRootId)}</div>${group && !task.workAccessRootId ? '<p class="form-help">ผู้ร่วมรับผิดชอบที่เลือกเพิ่มต้องตอบรับคำเชิญ</p>' : ''}</fieldset>`}
      </form>`;
  }

  function destroyDescriptionEditor() {
    descriptionEditor?.destroy();
    descriptionEditor = undefined;
  }

  const inlineLabel = (field: InlineField) => field === 'description' ? 'รายละเอียด' : taskDetailLabels[field];
  const editableField = (field: InlineField) => field === 'description'
    ? task.canEdit !== false || task.canEditAsAdvisor : canEditTaskDetailField(field, task as Task);

  function canInspectWorkflowDraft(entry: DraftTask, state: AppState) {
    return !entry.shared && !entry.parentId && entry.canEdit !== false && (entry.creatorId === accountId
      || state.workspaces.some(workspace=>workspace.id === entry.workspaceId && workspace.role === 'owner'));
  }

  function refreshInlineDraftControls() {
    const host = $<HTMLElement>('[data-inline-drafts]');
    if (!host) return;
    const fields = !inlineEdit && drafts ? [
      ...drafts.readInline().map(item=>item.field).filter(editableField),
      ...taskStructureFields.filter(field=>drafts.readStructure(field)
        && (editableField(field) || field === 'workflow' && canInspectWorkflowDraft(task,ctx.getState()))),
    ] : [];
    host.hidden = !fields.length;
    host.innerHTML = fields.map(field => action('resume-inline-draft', `เปิดฉบับร่าง · ${inlineLabel(field)}`, null, 'td-btn-secondary', `data-field="${field}"`)).join('');
  }

  function rememberInlineValue(value: string | boolean, html?: string) {
    const draft = inlineEdit;
    if (!draft?.expectedField || !isInlineTaskField(draft.field) || draft.state === 'saved') return;
    const {field,version,expectedField} = draft;
    const normalized = field === 'title' && typeof value === 'string' ? value.trim() : value;
    if (field !== 'description' && normalized === expectedField.value) drafts?.writeInline(field);
    else drafts?.writeInline(field,{field,version,expectedField,value,html});
  }

  function restoreInlineField(form: HTMLFormElement) {
    if (!inlineEdit) return;
    const saved = drafts?.readInline().find(item => item.field === inlineEdit.field);
    if (!saved || !inlineEdit.expectedField) return;
    const {field} = saved;
    const changed = saved.expectedField.value !== inlineEdit.expectedField.value;
    inlineEdit = {...inlineEdit, version:saved.version, expectedField:saved.expectedField, restored:saved,
      state:changed ? 'conflict' : 'editing'};
    if (field !== 'description') {
      const input = form.elements.namedItem(field) as HTMLInputElement | HTMLSelectElement;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = Boolean(saved.value);
      else if (input) input.value = String(saved.value);
    }
    form.querySelector('[data-description-error]').textContent = changed
      ? 'คืนฉบับร่างแล้ว · งานช่องนี้เปลี่ยนไป กรุณาดูค่าล่าสุดก่อนบันทึก' : 'คืนฉบับร่างที่ยังไม่ได้บันทึกแล้ว';
    if (changed) {
      const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
      submit.formNoValidate = true;
      submit.textContent = 'ดูค่าล่าสุด';
    }
  }

  function rememberStructureField(form: HTMLFormElement, data = new FormData(form)) {
    const draft = inlineEdit;
    if (!draft || !isTaskStructureField(draft.field) || draft.state === 'saved' || draft.state === 'blocked'
      || form.querySelector<HTMLElement>('[data-inline-inputs]').inert) return;
    const invalid = form.querySelector<HTMLSelectElement>('select:invalid');
    if (invalid) return;
    const field = draft.field;
    draft.structure = taskStructureDraft(field,task as Task,data);
    drafts?.writeStructure(field,Object.keys(taskDetailFieldChange(field,task as Task,data)).length ? draft.structure : undefined);
  }

  function showStructureReview(form: HTMLFormElement, latest: Task, saved: TaskStructureDraft) {
    const holder = form.querySelector<HTMLElement>('[data-inline-inputs]');
    const review = reviewTaskStructureField(holder,latest,ctx.getState(),saved);
    if (saved.field === 'assigneeIds') updateAssigneeCount(holder);
    const preview = form.querySelector<HTMLElement>('[data-conflict-preview]');
    const draftPlan = saved.field === 'workflow' && !canEditTaskDetailField(saved.field,latest)
      ? `<div><strong>ขั้นตอนในฉบับร่าง</strong></div><div>${esc(`${workflowNames[saved.workflow]} · ${planSummary(saved.workflow,saved.requiresTest)}`)}</div>` : '';
    preview.innerHTML = `<div><strong>${taskDetailLabels[saved.field]}ล่าสุด</strong></div><div>${esc(review.current)}</div>${draftPlan}`;
    preview.hidden = false;
    return review.notice;
  }

  async function mountDescriptionEditor(focus = false) {
    const root = $('[data-description-editor]');
    const submit = $<HTMLButtonElement>(focus ? '[data-form="description"] button[type="submit"]' : 'button[form="td-edit-form"]');
    const saved = focus ? inlineEdit?.restored : undefined;
    const description = saved ? String(saved.value) : task.description;
    const descriptionHtml = saved ? saved.html : task.descriptionHtml;
    submit.disabled = true;
    try {
      const { createDescriptionEditor } = await import('./description-editor');
      if (!current() || !root.isConnected) return;
      const content = descriptionHtml || `<p>${linkedText(description).replace(/\r?\n/g, '<br>')}</p>`;
      const onEscape = focus ? () => {
        if (current() && root.isConnected && !busy) finishInlineEdit();
      } : undefined;
      descriptionEditor = createDescriptionEditor(root, content, { onEscape,
        ...(focus && {onUpdate({html,text}) { if (!busy) rememberInlineValue(text,html); }}),
      });
    } catch {
      if (!current() || !root.isConnected) return;
      root.innerHTML = `<textarea name="description" aria-labelledby="td-description-label" maxlength="10000" rows="3" placeholder="เพิ่มรายละเอียดของงาน">${esc(description)}</textarea>`;
      ctx.notify('เปิดตัวแก้ไขแบบจัดรูปแบบไม่ได้ คุณยังกรอกรายละเอียดเป็นข้อความได้');
    } finally {
      if (current() && root.isConnected) {
        root.removeAttribute('aria-busy');
        submit.disabled = false;
        if (focus) {
          if (descriptionEditor) descriptionEditor.focus();
          else root.querySelector('textarea')?.focus({ preventScroll: true });
        }
      }
    }
  }

  function startInlineDescription() {
    if (busy || mode !== 'detail' || inlineEdit || task.canEdit === false && !task.canEditAsAdvisor) return;
    const panel = $('[data-description-panel]');
    if (!panel) return;
    inlineEdit = { field: 'description', version: details?.version ?? base.version, state: 'editing',
      expectedField: details?.descriptionRevision ? {field: 'description', value: details.descriptionRevision} : undefined };
    $('[data-description-status]').textContent = '';
    $<HTMLButtonElement>('[data-act="edit-description"]').hidden = true;
    panel.innerHTML = `<form class="td-description-form" data-form="description">
      <div class="td-description-editor" data-description-editor aria-busy="true">${contentSkeleton('กำลังเตรียมตัวแก้ไขรายละเอียด…', 'form')}</div>
      <p class="td-description-error" data-description-error role="alert"></p>
      <div class="td-conflict-preview" data-conflict-preview hidden></div>
      <div class="td-description-actions">${action('cancel-task-field', 'ยกเลิก', null, 'td-btn-secondary')}
        <button type="submit" class="td-btn td-btn-primary">บันทึกรายละเอียด</button></div>
    </form>`;
    restoreInlineField(panel.querySelector('form'));
    refreshInlineDraftControls();
    $<HTMLButtonElement>('[data-act="cancel-task-field"]').focus({ preventScroll: true });
    void mountDescriptionEditor(true);
  }

  function startInlineTaskField(field: TaskDetailField) {
    if (busy || mode !== 'detail' || inlineEdit) return;
    const structure = isTaskStructureField(field) ? drafts?.readStructure(field) : undefined;
    const editable = canEditTaskDetailField(field, task as Task);
    if (!editable && !(structure && field === 'workflow' && canInspectWorkflowDraft(task,ctx.getState()))) return;
    const slot = $(`[data-task-field="${field}"]`);
    if (!slot) return;
    inlineEdit = { field, version: base.version, state: structure ? (editable ? 'conflict' : 'blocked') : 'editing', structure,
      expectedField: isInlineTaskField(field) ? {field, value: taskFieldValue(field, task)} : undefined };
    $('[data-task-field-status]').textContent = '';
    slot.innerHTML = `${field === 'title' ? `<h2 class="skeleton-status" id="td-title">${esc(task.title)}</h2>` : ''}
      <form class="td-description-form td-inline-form" data-form="task-field" aria-label="แก้ไข${taskDetailLabels[field]}">
        <div data-inline-inputs>${taskDetailFieldInput(field, task as Task, ctx.getState())}</div>
        <p class="td-description-error" data-description-error role="alert"></p>
        <div class="td-conflict-preview" data-conflict-preview hidden></div>
        <div class="td-description-actions">${action('cancel-task-field', 'ยกเลิก', null, 'td-btn-secondary')}
          <button type="submit" class="td-btn td-btn-primary">บันทึก</button></div>
      </form>`;
    const form = slot.querySelector<HTMLFormElement>('form');
    if (structure) {
      const notice = showStructureReview(form,task as Task,structure);
      form.querySelector<HTMLElement>('[data-inline-inputs]').inert = true;
      const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
      submit.disabled = !editable;
      submit.formNoValidate = true;
      submit.textContent = 'ดูค่าล่าสุด';
      form.querySelector('[data-description-error]').textContent = editable
        ? ['คืนฉบับร่างแล้ว กรุณาดูค่าล่าสุดก่อนบันทึก',notice].filter(Boolean).join(' · ')
        : 'งานอยู่ในสถานะที่แก้ช่องนี้ไม่ได้แล้ว ร่างยังแสดงเพื่อให้ตรวจได้';
      (editable ? submit : form.querySelector<HTMLButtonElement>('[data-act="cancel-task-field"]')).focus({preventScroll:true});
    } else {
      restoreInlineField(form);
      slot.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea')?.focus({ preventScroll: true });
    }
    refreshInlineDraftControls();
    if (field === 'assigneeIds' && !structure) updateAssigneeCount(slot);
  }

  function finishInlineEdit(message = '', discardDraft = true) {
    const draft = inlineEdit;
    if (!draft) return;
    if (discardDraft) {
      if (isInlineTaskField(draft.field)) drafts?.writeInline(draft.field);
      else if (isTaskStructureField(draft.field)) drafts?.writeStructure(draft.field);
    }
    inlineEdit = undefined;
    refreshInlineDraftControls();
    const state = ctx.getState();
    $('[data-task-overview]').innerHTML = taskOverview(state);
    if (draft.field === 'description') {
      destroyDescriptionEditor();
      $('[data-description-panel]').innerHTML = descriptionView();
      $('[data-description-status]').textContent = message;
      const button = $<HTMLButtonElement>('[data-act="edit-description"]');
      if (button) { button.hidden = false; button.focus({ preventScroll: true }); }
      return;
    }
    const description = $('[data-description-panel]');
    if (description) description.innerHTML = descriptionView();
    $('[data-task-cover]').innerHTML = taskCover();
    if (draft.field === 'projectId' || draft.field === 'parentId') $('.td-trail').outerHTML = trail(state);
    $('[data-task-field-status]').textContent = message;
    ($(`[data-task-field="${draft.field}"] [data-act="edit-task-field"]`) ?? $('#td-title'))?.focus({ preventScroll: true });
  }

  async function submitInlineEdit(form: HTMLFormElement) {
    const draft = inlineEdit;
    if (!draft || draft.state === 'blocked' || form.querySelector('[aria-busy="true"]')) return;
    const { field } = draft;
    if (field === 'description' ? task.canEdit === false && !task.canEditAsAdvisor : !canEditTaskDetailField(field, task as Task)) return;
    const label = field === 'description' ? 'รายละเอียด' : taskDetailLabels[field];
    const reloadLabel = field === 'description' ? 'โหลดรายละเอียดล่าสุด' : 'โหลดข้อมูลล่าสุด';
    const reviewable = Boolean(draft.expectedField) || isTaskStructureField(field);
    const reviewLabel = reviewable ? 'ดูค่าล่าสุด' : reloadLabel;
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    const feedback = form.querySelector<HTMLElement>('[data-description-error]');
    if (draft.state === 'conflict' && !reviewable) {
      const confirmed = await confirmAction('ทิ้งข้อมูลที่ยังไม่ได้บันทึกและโหลดข้อมูลล่าสุดหรือไม่?', {
        title: reloadLabel, confirmLabel: reloadLabel,
      });
      if (!confirmed || !current() || !form.isConnected || busy) return;
    }
    feedback.textContent = '';
    const data = new FormData(form);
    if (isTaskStructureField(field) && (draft.state === 'editing' || !draft.structure)) rememberStructureField(form,data);
    setBusy(true, draft.state === 'editing' ? `กำลังบันทึก${label}…` : 'กำลังโหลดข้อมูลล่าสุด…');
    try {
      if (draft.state === 'editing') {
        if (field === 'cover') {
          const file = form.querySelector<HTMLInputElement>('[data-image-file]')?.files?.[0];
          if (!file && !form.querySelector<HTMLInputElement>('[data-image-remove]')?.checked) {
            setBusy(false);
            finishInlineEdit();
            return true;
          }
          await saveEntityImage('tasks', taskId, form, {request});
        } else {
          const html = descriptionEditor ? (draft.reviewed || draft.restored ? descriptionEditor.content().html : descriptionEditor.changedHtml())
            : draft.restored?.html;
          const text = data.get('description');
          const description = typeof text === 'string' ? text.trim() : undefined;
          const change = field !== 'description' ? taskDetailFieldChange(field, task as Task, data)
            : html !== undefined ? { descriptionHtml: html }
            : description !== undefined && description !== (task.description ?? '').trim() ? { description } : {};
          if (!Object.keys(change).length) {
            setBusy(false);
            finishInlineEdit();
            return true;
          }
          const path = field === 'parentId' ? endpoint() + '/parent'
            : task.canEdit === false && task.canEditAsAdvisor ? endpoint() + '/advisor-details' : endpoint();
          const store = drafts;
          const stored = store?.readInline().find(item => item.field === field);
          const storedStructure = isTaskStructureField(field) ? store?.readStructure(field) : undefined;
          await request(path, 'PATCH', { ...change, version: draft.version, expectedField: draft.expectedField,
            ...((isInlineTaskField(field) || isTaskStructureField(field)) && draftScope ? {expectedDraftScope:draftScope} : {}) });
          if (stored && isInlineTaskField(field) && JSON.stringify(store.readInline().find(item => item.field === field)) === JSON.stringify(stored)) {
            store.writeInline(field);
          }
          if (storedStructure && isTaskStructureField(field) && JSON.stringify(store.readStructure(field)) === JSON.stringify(storedStructure)) {
            store.writeStructure(field);
          }
          const invites = field === 'assigneeIds' && !task.workAccessRootId && ctx.getState().workspaces.some(space => space.id === task.workspaceId && space.type === 'group')
            && (change.assigneeIds as string[])?.some(id => id !== accountId && !task.assigneeIds.includes(id));
          if (invites) {
            ctx.onCollaborationChange?.();
            draft.notice = 'บันทึกแล้ว ผู้ร่วมรับผิดชอบที่เพิ่มใหม่รอตอบรับ';
          }
        }
        draft.state = 'saved';
        setLoadingNotice(dialog, 'กำลังโหลดข้อมูลล่าสุด…');
      }
      const loaded = await loadDetail(false);
      const refreshed = loaded && await ctx.refresh().then(() => true, () => false);
      if (!current() || !form.isConnected) return;
      if (!loaded || (field !== 'description' && !refreshed)) {
        submit.textContent = draft.state === 'conflict' ? reviewLabel : reloadLabel;
        feedback.textContent = draft.state === 'saved'
          ? `บันทึก${label}แล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ กรุณาลองโหลดอีกครั้ง`
          : 'โหลดข้อมูลล่าสุดไม่ได้ ข้อมูลที่แก้ไว้ยังอยู่ กรุณาลองโหลดอีกครั้ง';
        return;
      }
      const latest = ctx.getState().tasks.find(item => item.id === taskId);
      task = { ...(latest ?? task),
        description: details.description ?? task.description, descriptionHtml: details.descriptionHtml };
      base = { ...task, version: Math.min(task.version, details.version ?? task.version) };
      if (draft.state === 'conflict' && isTaskStructureField(field)) {
        if (!latest || !draft.structure) {
          feedback.textContent = 'ตรวจข้อมูลล่าสุดไม่ได้ ข้อมูลที่แก้ไว้ยังอยู่';
          return;
        }
        const holder = form.querySelector<HTMLElement>('[data-inline-inputs]');
        const notice = showStructureReview(form,latest,draft.structure);
        if (!canEditTaskDetailField(field,latest)) {
          draft.state = 'blocked';
          holder.inert = true;
          feedback.textContent = 'งานอยู่ในสถานะที่แก้ช่องนี้ไม่ได้แล้ว ร่างยังแสดงเพื่อให้ตรวจได้';
          return;
        }
        draft.state = 'editing';
        draft.version = base.version;
        holder.inert = false;
        submit.formNoValidate = false;
        feedback.textContent = notice ?? 'ตรวจค่าที่บันทึกล่าสุดแล้วเลือกบันทึกค่าของคุณหรือยกเลิก';
        submit.textContent = 'บันทึกค่าของฉัน';
        return;
      }
      if (draft.state === 'conflict' && draft.expectedField) {
        const expected = draft.expectedField;
        const value = expected.field === 'description' ? details.descriptionRevision : taskFieldValue(expected.field, task);
        const version = expected.field === 'description' ? details.version : latest?.version;
        if (value === undefined || version === undefined) {
          feedback.textContent = 'โหลดค่าล่าสุดไม่ได้ ข้อมูลที่แก้ไว้ยังอยู่ กรุณาลองอีกครั้ง';
          return;
        }
        draft.expectedField = {field: expected.field, value};
        draft.version = version;
        draft.state = 'editing';
        draft.reviewed = true;
        submit.formNoValidate = false;
        const prior = drafts?.readInline().find(item => item.field === field);
        if (prior) drafts?.writeInline(prior.field,{...prior,expectedField:draft.expectedField,version});
        const preview = form.querySelector<HTMLElement>('[data-conflict-preview]');
        const current = expected.field === 'description' ? task.description ?? '' : value;
        const html = expected.field === 'description' ? task.descriptionHtml : undefined;
        const start = form.querySelector<HTMLInputElement>('[name="startDate"]');
        const due = form.querySelector<HTMLInputElement>('[name="dueDate"]');
        if (start) start.max = task.dueDate ?? '';
        if (due) due.min = task.startDate ?? '';
        const range = start ? `<p>กำหนดส่งล่าสุด ${dueDate(task.dueDate)}</p>` : due ? `<p>วันที่เริ่มล่าสุด ${dueDate(task.startDate)}</p>` : '';
        preview.innerHTML = `<div><strong>${label}ล่าสุด</strong></div><div>${comparisonValue(field, current, html)}</div>${range}`;
        preview.hidden = false;
        feedback.textContent = 'ตรวจค่าที่บันทึกล่าสุดแล้วเลือกบันทึกค่าของคุณหรือยกเลิก';
        submit.textContent = 'บันทึกค่าของฉัน';
        return;
      }
      const message = draft.state === 'conflict' ? `${reloadLabel}แล้ว` : draft.notice ?? `บันทึก${label}แล้ว`;
      setBusy(false);
      finishInlineEdit(refreshed ? message : `${message} แต่ยังโหลดรายการงานล่าสุดไม่ได้`,draft.state !== 'saved');
      return true;
    } catch (error) {
      if (!current() || !form.isConnected) return;
      if (error.code === 'task_draft_scope_changed') { closeForAccessChange('ขอบเขตของงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง'); return; }
      const destinationDenied = (field === 'projectId' || field === 'parentId') && [403,404].includes(error.status);
      const selectionStale = (field === 'parentId' && error.code === 'task_parent_incompatible')
        || (field === 'assigneeIds' && error.code === 'task_assignee_ineligible');
      // A move can fail because of its destination while the card itself is still readable.
      if (destinationDenied) {
        await loadDetail(false);
        if (!current() || !form.isConnected) return;
      } else if (accessDenied(error)) return;
      if (error.status === 409 || destinationDenied || selectionStale) {
        draft.state = 'conflict';
        submit.formNoValidate = true;
        form.querySelector<HTMLElement>('[data-conflict-preview]').hidden = true;
        if (selectionStale) form.querySelector<HTMLElement>('[data-inline-inputs]').inert = true;
        submit.textContent = reviewLabel;
        feedback.textContent = destinationDenied ? 'ย้ายไปปลายทางที่เลือกไม่ได้ กรุณาดูตัวเลือกล่าสุด'
          : isTaskStructureField(field) || error.code === taskFieldConflictCode ? error.message
          : 'งานมีการเปลี่ยนแปลงระหว่างแก้ไข ข้อมูลที่แก้ไว้ยังอยู่ กรุณาโหลดข้อมูลล่าสุดก่อนแก้ใหม่';
      } else feedback.textContent = error.message || `บันทึก${label}ไม่ได้ กรุณาลองอีกครั้ง`;
    } finally {
      if (busy) setBusy(false);
      if (form.isConnected && draft.state === 'saved') {
        descriptionEditor?.setEditable(false);
        for (const input of form.querySelectorAll<HTMLInputElement>('input, textarea, select')) input.disabled = true;
      }
      if (form.isConnected) {
        if (draft.state === 'blocked') {
          submit.disabled = true;
          form.querySelector<HTMLElement>('[data-act="cancel-task-field"]').focus({preventScroll:true});
        } else submit.focus({ preventScroll: true });
      }
    }
  }

  async function switchInlineEditor(field: InlineField) {
    if (busy || mode !== 'detail' || inlineEdit?.field === field || !editableField(field)) return;
    if (inlineEdit) {
      if (inlineEdit.state === 'conflict' || inlineEdit.state === 'blocked') return;
      const form = $<HTMLFormElement>('form[data-form="task-field"], form[data-form="description"]');
      if (!form || !form.reportValidity()) return;
      const editingTaskId = taskId;
      if (!await submitInlineEdit(form) || !current() || taskId !== editingTaskId) return;
    }
    if (field === 'description') startInlineDescription();
    else startInlineTaskField(field);
  }

  function render() {
    draftThumbnails.retain([...commentFiles, ...taskFileDraft]);
    closePreview?.();
    inlineEdit = undefined;
    destroyDescriptionEditor();
    destroyCommentEditor();
    dialog.toggleAttribute('data-fullscreen', fullScreen);
    const state = ctx.getState();
    if (protectedId() && authorizedId !== protectedId()) {
      dialog.dataset.mode = 'loading';
      dialog.innerHTML = `<div class="td-scroll"><h2 id="td-title" tabindex="-1">รายละเอียดงาน</h2>${loadError ? action('reload-detail', 'โหลดรายละเอียดงานอีกครั้ง', '', 'td-btn-secondary') : contentSkeleton('กำลังโหลดรายละเอียดงาน…', 'detail')}</div><footer class="td-footer">${action('close', 'ปิด', '', 'td-btn-secondary')}</footer>`;
      if (dialog.open && loadError) $('[data-act="reload-detail"]')?.focus({ preventScroll: true });
      return;
    }
    task = mode === 'create' ? blankTask(state, originalWorkspaceId, defaults) : state.tasks.find(item => item.id === taskId);
    if (!task) {
      ctx.notify('งานนี้ไม่มีอยู่ในรายการที่คุณเข้าถึงได้');
      dialog.close();
      return;
    }
    if (mode !== 'create' && details?.description !== undefined) {
      task = { ...task, description: details.description, descriptionHtml: details.descriptionHtml };
    }
    // A write must still conflict if either the list or the description is older.
    base = mode !== 'create' && Number.isSafeInteger(details?.version)
      ? { ...task, version: Math.min(task.version, details.version) } : task;
    const isDetail = mode === 'detail';
    if (isDetail) hydrateChecklistDraft();
    dialog.dataset.mode = mode;
    dialog.toggleAttribute('data-subtask', Boolean(task.parentId));
    dialog.innerHTML = `<header class="td-top">${trail(state)}
      <div class="td-window-actions">${isDetail ? copyTaskLinkButton(task.id, 'data-act') : ''}
      ${isDetail && task.parentId && task.canDelete ? `<button type="button" class="td-icon-btn td-btn-danger-plain" data-act="delete" aria-label="ย้าย${creationSubject(task)}เข้าถังขยะ" title="ย้าย${creationSubject(task)}เข้าถังขยะ">${icon('trash-2', 16)}</button>` : ''}
      <button type="button" class="td-icon-btn td-fullscreen-btn" data-act="fullscreen" aria-label="${fullscreenLabel()}" title="${fullscreenLabel()}">${fullscreenContent()}</button>
      <button type="button" class="td-icon-btn" data-act="close" aria-label="ปิดหน้าต่าง">${icon('x', 19)}</button></div></header>
      <div class="td-scroll">${action('reload', 'โหลดข้อมูลล่าสุด', null, 'td-btn-secondary td-reload', 'hidden')}${isDetail ? `<div class="td-attach-actions" data-inline-drafts hidden></div>${detailBody(state)}` : createBody(state)}</div>
      <footer class="td-footer">${isDetail ? `${!task.parentId && task.canDelete ? action('delete', 'ย้ายเข้าถังขยะ', 'trash-2', 'td-btn-danger-plain') : ''}<div class="td-push"></div>${task.canManageWorkAccess ? action('work-access','สมาชิกงาน','users','td-btn-secondary') : ''}${task.canShare || task.canInvite ? action('share', task.canInvite ? 'เชิญร่วมงาน' : task.projectId ? 'แชร์โปรเจกต์' : 'แชร์งาน', 'user-plus', 'td-btn-secondary') : ''}` : `${creationDestination(saveDestination(state),'td-save-destination')}${action('cancel', 'ยกเลิก', '', 'td-btn-secondary')} <button type="submit" form="td-edit-form" class="td-btn td-btn-primary" aria-describedby="td-save-destination">${icon('plus', 16)} สร้าง${creationSubject(task)}</button>`}</footer>`;
    if (isDetail) { hydrateCommentDraft(); refreshInlineDraftControls(); renderActivity(); renderWorkContributions(); }
    else {
      updateAssigneeCount(dialog);
      void mountDescriptionEditor();
    }
    dialog.insertAdjacentHTML('beforeend', loadingPopup());
    if (dialog.open) {
      const focus = isDetail ? $('#td-title') : $('[name="title"]');
      focus?.focus({ preventScroll:true });
    }
  }

  async function synchronizeAfterSave(next: () => void | Promise<void>) {
    setLoadingNotice(dialog, 'กำลังโหลดข้อมูลล่าสุด…');
    try {
      await ctx.refresh();
    } catch (error) {
      if (current()) dialog.close();
      ctx.notify(`บันทึกแล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ (${error.message})`);
      return;
    }
    if (current()) await next();
  }

  function retryCover(savedId:string,editor:HTMLFieldSetElement,error:Error) {
    // The task has committed. Keep the original file input, and restrict retries to the image endpoint.
    destroyDescriptionEditor();
    ++loadEpoch;
    taskId = savedId;
    mode = 'cover-retry';
    dialog.removeAttribute('data-fullscreen');
    retryEditor = editor;
    dialog.dataset.mode = mode;
    dialog.innerHTML = `<div class="td-scroll"><h2 id="td-title" tabindex="-1">บันทึกงานแล้ว</h2>
      <div data-cover-slot></div></div>
      <footer class="td-footer">${action('finish-cover','กลับไปที่งาน',null,'td-btn-secondary')}${action('retry-cover','ลองบันทึกรูปปกอีกครั้ง',null,'td-btn-primary')}</footer>`;
    dialog.insertAdjacentHTML('beforeend', loadingPopup());
    $('[data-cover-slot]').append(editor);
    ctx.notify('บันทึกรูปปกไม่สำเร็จ · '+error.message);
    $('#td-title').focus();
  }

  async function finishCover() {
    retryEditor = null;
    await synchronizeAfterSave(() => resetDetail(taskId));
  }

  function cancel() {
    if (mode === 'cover-retry') void finishCover();
    else if (mode === 'create' && task?.parentId && taskId) resetDetail(task.parentId);
    else if (mode === 'create') dismiss();
    else { taskFileDraft = []; mode = 'detail'; render(); }
  }

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (busy) return;
    if (inlineEdit) { finishInlineEdit(); return; }
    if (dialog.hasAttribute('data-fullscreen')) {
      toggleFullscreen();
      $('[data-act="fullscreen"]')?.focus({preventScroll: true});
      return;
    }
    if (mode === 'detail') dismiss(); else cancel();
  });
  let readingComments = false;
  let commentsChanged = false;
  async function readLiveComments() {
    const thread = $('.td-comments');
    if (readingComments || !thread || !details || mode !== 'detail' || authorizedId !== taskId || busy ||
        tab !== 'comments' || thread.contains(document.activeElement)) return;
    commentsChanged = false;
    readingComments = true;
    const epoch = loadEpoch;
    try {
      const result = await request<TaskDetail>(endpoint() + '?includeDraftContext=1');
      if (!current() || epoch !== loadEpoch || !details || $('.td-comments') !== thread ||
          thread.contains(document.activeElement) || result.accountId !== accountId || tab !== 'comments' || busy) return;
      if (JSON.stringify(details.comments) === JSON.stringify(result.comments)) return;
      details.comments = result.comments;
      thread.innerHTML = details.comments.length
        ? threadHtml(details.comments,taskId,ctx.getState().people,task.canEdit !== false,accountId)
        : '<p class="td-empty-mini">ยังไม่มีความคิดเห็น</p>';
    } catch (error) {
      if (current() && epoch === loadEpoch) accessDenied(error);
    } finally {
      readingComments = false;
      if (commentsChanged && current()) void readLiveComments();
    }
  }
  dialog.addEventListener('task-comments-changed',()=>{
    commentsChanged = true;
    void readLiveComments();
  });
  dialog.addEventListener('close', () => {
    closeShares?.();
    closePreview?.();
    closePoker?.();
    previewCache.current = undefined;
    destroyDescriptionEditor();
    destroyCommentEditor();
    loadEpoch++;
    if (activeDialog === dialog) { activeDialog = null; checkOpenTaskAccess = null; }
    dialog.remove();
  }, { once: true });
  dialog.addEventListener('input', event => {
    const input = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (input.name === 'body' && !pendingComment) {
      commentDraft = input.value;
      commentDraftHtml = '';
      writeCommentDraft();
    }
    if (inlineEdit?.field === input.name && input.closest('form[data-form="task-field"],form[data-form="description"]')) {
      if (input.name === 'description' && inlineEdit.restored?.html !== undefined && !descriptionEditor) {
        inlineEdit.restored = {...inlineEdit.restored,html:undefined};
        ctx.notify('บันทึกการแก้ครั้งนี้เป็นข้อความธรรมดา');
      }
      rememberInlineValue(input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.value);
    }
    if (['checklistTitle','checklistDescription'].includes(input.name) && !pendingChecklistAdd) {
      if (input.name === 'checklistTitle') checklistDraft = input.value;
      else checklistDescription = input.value;
      checklistStatus = '';
      updateChecklistStatus();
      writeChecklistDraft();
    }
    if (input.name === 'title') input.setCustomValidity('');
    if (mode === 'create' && ['startDate', 'dueDate'].includes(input.name)) {
      const startDate = input.form.elements.namedItem('startDate') as HTMLInputElement;
      const dueDate = input.form.elements.namedItem('dueDate') as HTMLInputElement;
      dueDate.min = startDate.value;
    }
  });

  dialog.addEventListener('change', event => {
    const picker = event.target;
    if (picker instanceof HTMLSelectElement && picker.name === 'existingSubtask') {
      const card = linkableTasks(ctx.getState()).find(option=>option.id === picker.value);
      subtaskLinkChoice = card ? {id:card.id,parentId:card.parentId ?? null,version:card.version} : undefined;
    }
    if (picker instanceof HTMLInputElement && picker.dataset.checklistItem) {
      void saveChecklist({action:'toggle',itemId:picker.dataset.checklistItem,done:picker.checked});
      return;
    }
    if (picker instanceof HTMLInputElement && picker.name === 'assigneeId') {
      updateAssigneeCount(dialog);
      if (picker.form?.dataset.form === 'task-field') rememberStructureField(picker.form);
      return;
    }
    if (picker instanceof HTMLInputElement && picker.name === 'image') {
      const file = picker.files?.[0];
      picker.value = '';
      if (!file) return;
      const error = checkImage(file) || attachmentSelectionError([file,...commentFiles])?.message;
      if (error) { ctx.notify(error); return; }
      selectedImage = file;
      selectCommentFiles(true);
      return;
    }
    if (picker instanceof HTMLInputElement && ['task-files','comment-files'].includes(picker.name)) {
      const files = [...(picker.files ?? [])];
      picker.value = '';
      if (!files.length) return;
      const inComment = picker.name === 'comment-files';
      const draft = inComment ? commentFiles : taskFileDraft;
      const next = [...draft,...files];
      const problem = attachmentSelectionError(inComment && selectedImage ? [selectedImage,...next] : next);
      if (problem) { ctx.notify(problem.message); return; }
      if (inComment) {
        commentFiles = next;
        selectCommentFiles(true);
      } else if (mode === 'detail') {
        void uploadTaskFiles(files);
      } else {
        taskFileDraft = next;
        renderTaskFileDraft();
      }
      return;
    }
    handlePlanFieldChange(event);
    if (picker instanceof HTMLSelectElement && picker.form?.dataset.form === 'task-field' && isTaskStructureField(picker.name)) {
      rememberStructureField(picker.form);
    }
    const input = event.target as HTMLSelectElement;
    if (mode !== 'create' || input.name !== 'projectId' || task.parentId) return;
    const state = ctx.getState();
    updateSaveDestination(state);
    const selected = [...dialog.querySelectorAll<HTMLInputElement>('input[name="assigneeId"]:checked')].map(input=>input.value);
    const holder = $('[data-assignee-options]');
    if (holder) holder.innerHTML = taskAssigneeOptions(state,task.workspaceId,input.value || null,selected);
    updateAssigneeCount(dialog);
    const project = state.projects.find(item => item.id === input.value);
    const fieldset = $('select[name="workflow"]')?.closest('fieldset');
    if (fieldset) updatePlanFields(fieldset, project?.workflow || 'normal', project?.requiresTest ?? false);
  });

  dialog.addEventListener('dblclick', event => {
    if (!(event.target instanceof Element) || event.target.closest('a, button, input, form')) return;
    if (event.target.closest('[data-description-view]')) { void switchInlineEditor('description'); return; }
    if (event.target.closest('[data-checklist-heading]')) { openChecklist(); return; }
    const slot = event.target.closest<HTMLElement>('.td-inline-editable')
      ?? event.target.closest('.td-property')?.querySelector<HTMLElement>('.td-inline-editable');
    if (slot) void switchInlineEditor(slot.dataset.taskField as TaskDetailField);
  });

  dialog.addEventListener('click', async event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!button || busy) return;
    switch (button.dataset.act) {
      case 'close': dismiss(); break;
      case 'add-checklist': openChecklist(); break;
      case 'check-checklist-draft': await checkChecklistDraft(); break;
      case 'discard-checklist-draft': {
        const attempt = pendingChecklistAdd;
        if (!attempt) break;
        const confirmed = await confirmAction('รายการนี้อาจเพิ่มไปแล้ว การล้างจะลบเฉพาะร่างในแท็บนี้', {
          title:'ล้างร่างเช็กลิสต์',confirmLabel:'ล้างร่าง',destructive:true,
        });
        if (!confirmed || !current() || !button.isConnected || busy || pendingChecklistAdd !== attempt) break;
        clearChecklistAttempt(drafts,attempt);
        resetChecklistDraft();
        renderChecklist();
        $('[data-act="add-checklist"]')?.focus({preventScroll:true});
        break;
      }
      case 'resume-inline-draft': {
        const field = button.dataset.field;
        if (field === 'description') startInlineDescription();
        else if (isTaskStructureField(field)) startInlineTaskField(field);
        else if (isInlineTaskField(field) && field !== 'description') startInlineTaskField(field);
        break;
      }
      case 'fullscreen': toggleFullscreen(); break;
      case 'planning-poker': await showPlanningPoker(); break;
      case 'copy-task-link': await copyTaskLink(button.dataset.id, ctx.notify); break;
      case 'remove-checklist':
        await saveChecklist({action:'remove',itemId:button.dataset.id,expectedDone:button.dataset.expectedDone === 'true'});
        break;
      case 'cancel': cancel(); break;
      case 'finish-cover':
        setBusy(true, 'กำลังโหลดข้อมูลล่าสุด…');
        try { await finishCover(); } finally { setBusy(false); }
        break;
      case 'retry-cover':
        setBusy(true, 'กำลังบันทึกรูปปก…');
        try {
          await saveEntityImage('tasks',taskId,retryEditor,{request});
          await finishCover();
        } catch (error) { handleError(error); }
        finally { setBusy(false); }
        break;
      case 'open': resetDetail(button.dataset.id); break;
      case 'tab':
        tab = button.dataset.tab;
        renderActivity();
        await refreshChecklistHistory();
        break;
      case 'attach-image':
      case 'attach-comment-files':
        if (pendingComment && !pendingComment.withAttachments) ctx.notify('ตรวจผลการส่งร่างนี้ก่อนเพิ่มไฟล์');
        else $(button.dataset.act === 'attach-image' ? 'input[name="image"]' : 'input[name="comment-files"]')?.click();
        break;
      case 'attach-task-files': $('input[name="task-files"]')?.click(); break;
      case 'preview-file': {
        const comment = button.dataset.commentId;
        const files = comment ? details?.comments.find(item => item.id === comment)?.attachments : details?.attachments;
        const file = files?.find(item => item.id === button.dataset.id);
        if (file) closePreview = openAttachmentPreview(file, previewCache);
        break;
      }
      case 'preview-file-draft': {
        const files = button.dataset.scope === 'comment' ? commentFiles : taskFileDraft;
        const file = files[Number(button.dataset.index)];
        if (file) closePreview = openAttachmentPreview(file, previewCache);
        break;
      }
      case 'delete-task-media': await deleteTaskMedia(button.dataset.id,button.dataset.commentId || undefined); break;
      case 'remove-file-draft': {
        const inComment = button.dataset.scope === 'comment';
        const draft = inComment ? commentFiles : taskFileDraft;
        draft.splice(Number(button.dataset.index),1);
        if (inComment) selectCommentFiles(Boolean(selectedImage || commentFiles.length || pendingComment?.withAttachments));
        else renderTaskFileDraft();
        $(`[data-act="attach-${inComment ? 'comment' : 'task'}-files"]`)?.focus({preventScroll:true});
        break;
      }
      case 'remove-image':
        selectedImage = null;
        $<HTMLInputElement>('input[name="image"]').value = '';
        selectCommentFiles(Boolean(commentFiles.length || pendingComment?.withAttachments));
        $('[data-act="attach-image"]').focus();
        break;
      case 'reply':
      case 'cancel-reply':
        if (pendingComment) { ctx.notify('ตรวจผลการส่งร่างนี้ก่อนเปลี่ยนข้อความที่ตอบกลับ'); break; }
        replyId = button.dataset.id || null;
        writeCommentDraft();
        renderActivity(true);
        break;
      case 'check-comment-draft': await checkCommentDraft(); break;
      case 'comment-text-only':
        if (!pendingComment) {
          commentHadFiles = false;
          writeCommentDraft();
        }
        break;
      case 'discard-comment-draft': {
        const confirmed = await confirmAction(pendingComment ? 'ความคิดเห็นอาจส่งแล้ว ร่างในแท็บนี้จะถูกล้าง' : 'ทิ้งฉบับร่างความคิดเห็นในแท็บนี้?', {
          title:'ล้างร่างความคิดเห็น',confirmLabel:'ล้างร่าง',destructive:true,
        });
        if (!confirmed || !current() || !button.isConnected || busy) break;
        clearCommentState();
        drafts?.writeComment();
        renderActivity(true);
        break;
      }
      case 'reload-detail':
        if (authorizedId !== protectedId()) { await loadDetail(); break; }
        setBusy(true, 'กำลังโหลดรายละเอียดงาน…');
        try { await loadDetail(); } finally { setBusy(false); }
        break;
      case 'undo': {
        const { history: historyId, field } = button.dataset;
        const label = fieldNames[field];
        const version = base.version;
        const confirmed = await confirmAction(`คืนค่า${label}เป็นค่าก่อนแก้ไขหรือไม่?`, {
          title: 'ยืนยันการย้อนค่า', confirmLabel: 'ยืนยันย้อนค่า',
        });
        if (!current() || busy || !button.isConnected) break;
        if (!confirmed) { button.focus({ preventScroll: true }); break; }
        setBusy(true);
        try {
          await request(`${endpoint()}/undo`, 'POST', { historyId, field, version });
          await synchronizeAfterSave(() => { ctx.notify(`ย้อนค่า${label}แล้ว`); resetDetail(taskId, 'history'); });
        } catch (error) { handleError(error, error.status === 409); }
        finally { setBusy(false); }
        break;
      }
      case 'unlink-subtask': await unlinkSubtask(button); break;
      case 'child':
        if (!task.boardOnly) break;
        if (!task.canCreateSubtasks && (!task.canEdit || task.canManageStructure === false)) break;
        defaults = { parentId: task.id }; mode = 'create'; render(); break;
      case 'open-board': {
        const childId = button.dataset.id;
        if (childId && !ctx.getState().tasks.some(child=>child.id === childId && child.parentId === taskId && !child.boardOnly)) break;
        dismiss();
        ctx.onOpenBoard(childId ?? taskId);
        break;
      }
      case 'change-status': await changeStatus(button); break;
      case 'link-subtask':
        if (!task.boardOnly) break;
        subtaskLinkOpen = !subtaskLinkOpen;
        subtaskLinkChoice = undefined;
        subtaskLinkStatus = '';
        renderSubtasks();
        ($('[name="existingSubtask"]') ?? $('[data-act="link-subtask"]'))?.focus({preventScroll:true});
        break;
      case 'work-access':
        if (task.canManageWorkAccess) ctx.onWorkAccess(task.id,()=>$('[data-act="work-access"]')?.focus({preventScroll:true}));
        break;
      case 'share': {
        if ((!task.canShare && !task.canInvite) || !task.id) break;
        const state = ctx.getState();
        const target = { id: task.id, title: task.title };
        const group = state.workspaces.some(space => space.id === task.workspaceId && space.type === 'group');
        const openRead = () => { closeShares = openTaskShares(target, ctx.notify, false, group, request); };
        if (task.canInvite) {
          closeShares = openCollaborationInvite({ senderId: accountId, scopeType: 'task', scopeId: task.id, title: taskInvitationTrail(state, task),
            roles: ['helper', 'responsible'], canShareRead: task.canShare, openRead, onChange: ctx.onCollaborationChange,
            onAccountChanged: () => ctx.onAccountChanged?.(accountId) });
        } else if (!group && task.projectId) {
          const project = state.projects.find(item => item.id === task.projectId);
          if (project?.canShare) closeShares = openProjectShares(project, ctx.notify, target, request);
        } else openRead();
        break;
      }
      case 'edit-description': await switchInlineEditor('description'); break;
      case 'edit-task-field': await switchInlineEditor(button.dataset.field as TaskDetailField); break;
      case 'cancel-task-field': finishInlineEdit(); break;
      case 'delete': {
        const deleteId = button.dataset.id ?? task.id;
        ctx.onDeleteTask(deleteId,()=>{if (current() && taskId === deleteId) dismiss();});
        break;
      }
      case 'reload':
        setBusy(true, 'กำลังโหลดข้อมูลล่าสุด…');
        try { await ctx.refresh(); if (current()) resetDetail(taskId, mode === 'detail' ? tab : 'comments'); }
        catch (error) { handleError(error, true); }
        finally { setBusy(false); }
        break;
    }
  });

  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) || input.form?.dataset.form !== 'checklist') return;
    event.preventDefault();
    submitChecklist(input.form);
  });

  dialog.addEventListener('focusout', event => {
    const form = (event.target as HTMLElement).closest<HTMLFormElement>('[data-form="checklist"]');
    if (!form || pendingChecklistAdd || form.contains(event.relatedTarget as Node)) return;
    submitChecklist(form,false);
  });

  dialog.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const form = event.target as HTMLFormElement;
    if (form.dataset.form === 'description' || form.dataset.form === 'task-field') { await submitInlineEdit(form); return; }
    const data = new FormData(form);
    if (form.dataset.form === 'link-subtask') {
      await linkSubtask(String(data.get('existingSubtask') || ''));
      return;
    }
    if (form.dataset.form === 'checklist') {
      submitChecklist(form);
      return;
    }
    if (form.dataset.form === 'comment') {
      if (form.querySelector('[data-comment-editor][aria-busy="true"]')) return;
      const rich = commentEditor?.content();
      const hasAttachments = Boolean(selectedImage || commentFiles.length);
      if (commentHadFiles && !hasAttachments) { ctx.notify('เลือกไฟล์แนบใหม่ก่อนส่งความคิดเห็น'); return; }
      if (!pendingComment) {
        if (replyId && !details.comments.some(comment => comment.id === replyId)) {
          ctx.notify('เลือกความคิดเห็นที่จะตอบกลับ หรือยกเลิกการตอบกลับก่อนส่ง'); return;
        }
        const body = (rich?.text ?? String(data.get('body') || '')).trim();
        const bodyHtml = rich ? (!rich.empty ? rich.html : undefined) : commentDraftHtml || undefined;
        if (!body && !bodyHtml && !hasAttachments) { $('#td-comment')?.focus(); ctx.notify('กรุณาเขียนความคิดเห็นหรือแนบไฟล์ก่อนส่ง'); return; }
        if (body.length > 4000 || (bodyHtml?.length ?? 0) > 65536) { ctx.notify('ความคิดเห็นยาวเกินกำหนด กรุณาย่อข้อความก่อนส่ง'); return; }
        pendingComment = {body,bodyHtml,parentId:replyId,withAttachments:hasAttachments,requestId:createRequestId()};
      }
      const attempt = pendingComment;
      const {body,bodyHtml,parentId,requestId,withAttachments} = attempt;
      if (withAttachments !== hasAttachments) { ctx.notify('เลือกไฟล์แนบเดิมให้ครบก่อนลองส่งอีกครั้ง'); return; }
      const sentStore = drafts;
      writeCommentDraft();
      setBusy(true, hasAttachments ? 'กำลังส่งความคิดเห็นและไฟล์แนบ…' : 'กำลังส่งความคิดเห็น…');
      try {
        if (hasAttachments) {
          const upload = fileUploadForm(commentFiles);
          upload.set('body', body);
          upload.set('requestId',requestId);
          if (bodyHtml) upload.set('bodyHtml', bodyHtml);
          if (selectedImage) upload.set('image', selectedImage);
          if (parentId) upload.set('parentId', parentId);
          if (draftScope) upload.set('expectedDraftScope',draftScope);
          await request(`${endpoint()}/comments`, 'POST', upload);
        } else {
          await request(`${endpoint()}/comments`, 'POST', { body, ...(bodyHtml ? {bodyHtml} : {}), parentId, requestId,
            ...(draftScope ? {expectedDraftScope:draftScope} : {}) });
        }
        if (sentStore?.readComment()?.pending?.requestId === requestId) sentStore.writeComment();
        if (!current() || pendingComment !== attempt) return;
        clearCommentState();
        await synchronizeAfterSave(() => { ctx.notify('ส่งความคิดเห็นแล้ว'); });
        if (current()) await loadDetail();
      } catch (error) {
        if (current() && error.code === 'task_draft_scope_changed') { closeForAccessChange('ขอบเขตของงานเปลี่ยนแล้ว กรุณาเปิดงานอีกครั้ง'); return; }
        if (current() && !accessDenied(error)) {
          if (error.status && error.status < 500 && ![408,409].includes(error.status)) {
            pendingComment = undefined;
            commentStatus = error.message || 'ส่งความคิดเห็นไม่ได้ กรุณาลองอีกครั้ง';
          } else {
            const reason = error.status && error.message || 'ยังยืนยันผลส่งความคิดเห็นไม่ได้';
            commentStatus = `${reason} · ตรวจผลหรือกดส่งอีกครั้งเพื่อใช้คำขอเดิม`;
          }
          writeCommentDraft();
          const label = form.querySelector('button[type="submit"] span');
          if (label) label.textContent = pendingComment ? 'ลองส่งอีกครั้ง' : 'ส่งความคิดเห็น';
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    if (mode !== 'create' || form.querySelector('[data-description-editor][aria-busy="true"]')) return;
    const title = String(data.get('title') || '').trim();
    if (!title) {
      (form.elements.namedItem('title') as HTMLInputElement).setCustomValidity('กรุณาระบุชื่องาน');
      form.reportValidity();
      return;
    }
    const descriptionHtml = descriptionEditor?.changedHtml();
    const description = data.get('description');
    const edit = {
      title,
      ...(descriptionHtml !== undefined ? {descriptionHtml}
        : typeof description === 'string' && description !== base.description ? {description: description.trim()} : {}),
      priority: data.get('priority'),
      ...(data.has('workflow') ? { workflow: String(data.get('workflow')) as Workflow, requiresTest: data.get('requiresTest')==='true' } : {}),
      startDate: data.get('startDate'), dueDate: data.get('dueDate'),
      ...(!base.shared && base.canManageStructure !== false ? {
        projectId: base.parentId || creatingInProject() ? base.projectId : (data.get('projectId') || null),
        assigneeIds: data.getAll('assigneeId').sort(),
      } : {}),
      blocked: data.has('blocked'),
    };
    if (edit.startDate && edit.dueDate && edit.startDate > edit.dueDate) {
      (form.elements.namedItem('dueDate') as HTMLInputElement).min = String(edit.startDate);
      form.reportValidity();
      return;
    }
    const subject = creationSubject(base);
    setBusy(true, `กำลังสร้าง${subject}…`);
    try {
      const editor = form.querySelector<HTMLFieldSetElement>('.entity-image-editor');
      const file = editor.querySelector<HTMLInputElement>('[data-image-file]').files?.[0];
      const remove = editor.querySelector<HTMLInputElement>('[data-image-remove]')?.checked;
      await validateImageSelection(editor);
      if (!current()) return;
      const hasInvitedAssignees = !base.workAccessRootId && ctx.getState().workspaces.some(space => space.id === base.workspaceId && space.type === 'group')
        && (edit.assigneeIds ?? []).some(id => id !== ctx.getState().user.id && !base.assigneeIds.includes(String(id)));
      const parentId = base.parentId;
      const settings = { ...edit, ...(!base.shared ? {workspaceId:base.workspaceId} : {}), parentId,
        ...(parentId ? {boardOnly:Boolean(base.boardOnly)} : {}), folderId:defaults.folderId, projectFolderId:defaults.projectFolderId };
      const {id:savedId} = await submitTaskCreation('/api/tasks',settings,taskFileDraft);
      taskFileDraft = [];
      if (file || remove) {
        if (!current()) return;
        try { await saveEntityImage('tasks',savedId,editor,{request}); }
        catch (error) {
          if (current() && !accessDenied(error)) retryCover(savedId,editor,error);
          return;
        }
      }
      await synchronizeAfterSave(() => {
        if (hasInvitedAssignees) ctx.onCollaborationChange?.();
        const savedMessage = `สร้าง${subject}แล้ว`;
        ctx.notify(hasInvitedAssignees ? `${savedMessage} ผู้ร่วมรับผิดชอบที่เพิ่มใหม่รอตอบรับ` : savedMessage);
        // Only return to parent details if that dialog was open before creating the subtask.
        if (parentId && !taskId) dialog.close();
        else resetDetail(parentId ?? savedId);
      });
    } catch (error) {
      handleError(error);
    } finally { setBusy(false); }
  });

  render();
  dialog.showModal();
  if (id) ctx.onTaskOpen(id);
  ($('[name="title"]') || $('#td-title'))?.focus({ preventScroll: true });
  if (protectedId()) void loadDetail();
}
