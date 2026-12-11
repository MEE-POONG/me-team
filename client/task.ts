import { api, assigneeChoices, avatar, esc, icon, contentSkeleton, loadingPopup, priorityLabel, setLoadingNotice, updateAssigneeCount } from './ui';
import { bindImagePreviews, dialogPreviewUrl, checkImage, entityImageSrc, imageEditor, imageTypes, saveEntityImage, validateImageSelection } from './entity-image';
import { planSummary, statusLabel, workflowNames, workflowSteps } from '../shared/workflow';
import { handlePlanFieldChange, planFields, updatePlanFields } from './plan-fields';
import { confirmAction } from './notice';
import type { createDescriptionEditor } from './description-editor';
import { openProjectShares, openTaskShares } from './task-shares';
import { openCollaborationInvite, taskInvitationTrail } from './collaboration';
import { copyTaskLink, copyTaskLinkButton, taskCardId } from './task-links';
import type { AppState, Task, TaskContext } from './types';
import type { Status, Workflow } from '../shared/workflow';
import { attachmentSelectionError } from '../shared/attachments';
import { attachmentDraftList, attachmentList, fileUploadForm, taskUploadPayload, type ListedAttachment } from './task-attachments';
import { openAttachmentPreview, type AttachmentPreviewCache } from './attachment-preview';

type TaskDefaults = Partial<Pick<Task, 'workspaceId' | 'projectId' | 'parentId' | 'title' | 'priority' | 'assigneeIds' | 'startDate' | 'dueDate'>> & {
  folderId?:string; activity?: { tab:'comments' | 'history'; id:string };
};
type DraftTask = Pick<Task, 'workspaceId' | 'parentId' | 'projectId' | 'title' | 'description' | 'status' | 'workflow' | 'requiresTest' | 'priority' | 'blocked' | 'assigneeIds' | 'startDate' | 'dueDate'> & Partial<Task>;
type Feedback = { part: string, note: string, stage: Status, authorName: string, createdAt: string };
type CommentImage = { url: string, name: string };
type TaskComment = { id: string, authorId?: string, authorName: string, body: string, bodyHtml?: string, parentId?: string, createdAt: string, image?: CommentImage, attachments?: ListedAttachment[] };
type FieldChange = {field: string, before: string | boolean, after: string | boolean, beforeHtml?: string, afterHtml?: string, canUndo: boolean};
type HistoryEvent = {id: string, authorName: string, body: string, createdAt: string, changes?: FieldChange[], reviewFeedback?: Feedback};
type ChecklistItem = {id:string;title:string;done:boolean};
type TaskDetail = {comments: TaskComment[], history: HistoryEvent[], reviewFeedback?: Feedback, checklist?: ChecklistItem[], attachments?: ListedAttachment[], description?: string, descriptionHtml?: string | null, version?: number};

const priorities = ['low', 'normal', 'high'];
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

function action(name: string, label: string, symbol: string | null, style = '', extra = '') {
  return `<button type="button" class="td-btn ${style}" data-act="${name}" ${extra}>${symbol ? icon(symbol, 16) : ''}<span>${esc(label)}</span></button>`;
}

function statusChip(status: Status) {
  return `<span class="td-status td-status-${esc(status)}"><i></i>${esc(statusLabel[status] || status)}</span>`;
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

function linkedText(body: string) {
  // Only HTTP(S) links are interactive. Escape each part, including the link text.
  return String(body || '').split(/(https?:\/\/[^\s<>"']+)/igu).map((part, index) => {
    if (index % 2 === 0) return esc(part);
    try {
      const url = new URL(part);
      return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>`;
    } catch {
      return esc(part);
    }
  }).join('');
}

function options(keys: readonly string[], labels: Record<string, string>, value: string) {
  return keys.map(key => `<option value="${esc(key)}"${key === value ? ' selected' : ''}>${esc(labels[key] || key)}</option>`).join('');
}

function taskFamily(task: DraftTask, tasks: Task[]) {
  const childrenByParent = new Map<string, Task[]>();
  for (const child of tasks) {
    if (!childrenByParent.has(child.parentId)) childrenByParent.set(child.parentId, []);
    childrenByParent.get(child.parentId).push(child);
  }
  const children = childrenByParent.get(task.id) || [];
  const leaves: Task[] = [];
  const pending = [...children];
  const visited = new Set([task.id]);
  while (pending.length) {
    const item = pending.pop();
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    const nested = childrenByParent.get(item.id);
    if (nested?.length) {
      for (const child of nested) pending.push(child);
    } else {
      leaves.push(item);
    }
  }
  return { children, leaves, descendantCount: visited.size - 1 };
}

function property(label: string, value: string) {
  return `<div class="td-property"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
}

function commentImage(comment: TaskComment, taskId: string) {
  const image = comment.image;
  const path = `/api/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(comment.id)}/image`;
  if (!image || image.url !== path) return '';
  const href = esc(path);
  return `<a class="td-comment-image" href="${href}" target="_blank" rel="noopener noreferrer"><img src="${href}" alt="${esc(image.name || 'รูปแนบ')}" loading="lazy"></a>`;
}

function threadHtml(comments: TaskComment[], taskId: string, people: AppState['people'], canReply: boolean) {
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
    html.push(`<article class="td-comment${depth ? ' td-reply' : ''}" data-depth="${Math.min(3, depth)}" data-task-activity="${esc(comment.id)}" tabindex="-1">
      <header>${avatar(authors.get(comment.authorId) ?? {name:comment.authorName})}<strong>${esc(comment.authorName)}</strong><time>${esc(readableTime(comment.createdAt))}</time></header>
      ${comment.bodyHtml ? `<div class="td-rich-content td-comment-content">${comment.bodyHtml}</div>` : comment.body ? `<p>${linkedText(comment.body)}</p>` : ''}${commentImage(comment, taskId)}
      ${attachmentList(comment.attachments, taskId, comment.id)}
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
    shared: parent?.shared,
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

function workflowEditor(task: DraftTask, editable: boolean) {
  const workflow = task.workflow || 'normal';
  if (!editable) return `<div class="td-plan-summary td-wide"><strong>ขั้นตอนของงาน · ${esc(workflowNames[workflow])}</strong><p>${esc(planSummary(workflow, task.requiresTest))}</p>${task.parentId ? '<small>ใช้ขั้นตอนเดียวกับงานแม่</small>' : ''}</div>`;
  return `<div class="td-wide">${planFields(workflow, task.requiresTest)}</div>`;
}

export function openTask(ctx: TaskContext, id: string | null = null, initial: TaskDefaults = {}) {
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
  bindImagePreviews(dialog);
  const commentPreview = dialogPreviewUrl(dialog);
  let selectedImage: File | null = null;
  let commentFiles: File[] = [];
  let taskFileDraft: File[] = [];
  let descriptionEditor: ReturnType<typeof createDescriptionEditor> | undefined;
  let commentEditor: ReturnType<typeof createDescriptionEditor> | undefined;
  let retryEditor: HTMLFieldSetElement | null = null;
  let busy = false;
  let deletedHere = false;
  let loadEpoch = 0;
  let loadError = '';
  let authorizedId = null;
  let closeShares: (() => void) | undefined;
  let closePreview: (() => void) | undefined;
  const previewCache: AttachmentPreviewCache = {};
  const accountId = ctx.getState().user?.id;
  const originalWorkspaceId = initial.workspaceId || ctx.getWorkspaceId();
  const protectedId = () => mode === 'create' ? defaults.parentId : taskId;
  const creatingInProject = () => mode === 'create' && Boolean(defaults.projectId);
  const endpoint = () => `/api/tasks/${encodeURIComponent(taskId)}`;
  const canUploadFiles = () => !ctx.getState().user.demo && task.canEdit !== false;
  const current = () => activeDialog === dialog && dialog.isConnected && dialog.open;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector);

  function closeForAccessChange() {
    closeShares?.();
    closePreview?.();
    previewCache.current = undefined;
    destroyDescriptionEditor();
    destroyCommentEditor();
    loadEpoch++;
    dialog.replaceChildren();
    dialog.close();
    dialog.remove();
    if (activeDialog === dialog) {
      activeDialog = null;
      checkOpenTaskAccess = null;
    }
    ctx.notify('งานหรือพื้นที่นี้ไม่อยู่ในรายการที่คุณเข้าถึงได้แล้ว');
  }

  checkOpenTaskAccess = state => {
    if (!current()) return;
    const target = protectedId();
    const entry = target && state?.tasks.find(item => item.id === target);
    const workspaceId = entry?.workspaceId ?? originalWorkspaceId;
    if (!state?.user || state.user.id !== accountId || (!entry?.shared && !state.workspaces.some(item => item.id === workspaceId))
      || (target && !entry && !deletedHere) || (mode === 'delete' && entry?.canDelete === false)
      || (['create', 'edit', 'cover-retry'].includes(mode) && entry?.canEdit === false)) {
      closeForAccessChange();
      return;
    }
    if (!entry?.canShare && !entry?.canInvite) closeShares?.();
    if (mode === 'detail' && entry && task
        && (entry.canEdit !== task.canEdit || entry.canShare !== task.canShare || entry.canDelete !== task.canDelete
          || entry.canApprove !== task.canApprove || entry.canInvite !== task.canInvite || entry.canManageStructure !== task.canManageStructure
          || entry.shared !== task.shared || entry.parentId !== task.parentId || entry.projectId !== task.projectId)) render();
  };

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
    if (!busy) dialog.close();
  }

  const fullscreenLabel = () => fullScreen ? 'ออกจากเต็มจอ' : 'เต็มจอ';
  const fullscreenContent = () => `${icon(fullScreen ? 'minimize' : 'maximize', 17)}<span>${fullscreenLabel()}</span>`;

  function toggleFullscreen() {
    const scroll = $<HTMLElement>('.td-scroll');
    const top = scroll.scrollTop;
    const viewportTop = scroll.getBoundingClientRect().top;
    const anchor = top > 0 ? [...scroll.querySelectorAll('.td-section > .td-rich-content > *, .td-section > .td-prose')].find(block => {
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
    commentEditor?.setEditable(!value);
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
    if (taskId !== nextId) previewCache.current = undefined;
    taskId = nextId;
    mode = 'detail';
    tab = nextTab;
    details = null;
    commentDraft = '';
    commentDraftHtml = '';
    selectedImage = null;
    commentFiles = [];
    taskFileDraft = [];
    replyId = null;
    initialActivityId = undefined;
    authorizedId = null;
    loadError = '';
    render();
    void loadDetail();
  }

  async function loadDetail() {
    const epoch = ++loadEpoch;
    const target = protectedId();
    const opening = authorizedId !== target;
    if (opening && loadError) { loadError = ''; render(); }
    try {
      const result = await api(`/api/tasks/${encodeURIComponent(target)}`);
      if (!current() || epoch !== loadEpoch) return;
      authorizedId = target;
      details = result;
      loadError = '';
    } catch (error) {
      if (!current() || epoch !== loadEpoch) return;
      if (accessDenied(error)) return;
      loadError = error.message || 'โหลดบทสนทนาและประวัติไม่ได้';
      ctx.notify(loadError);
    }
    if (opening) render();
    else if (mode === 'detail') { renderActivity(); renderChecklist(); renderTaskAttachments(); }
    if (!loadError && initialActivityId) {
      const item = $(`[data-task-activity="${CSS.escape(initialActivityId)}"]`);
      initialActivityId = undefined;
      if (item) {
        item.classList.add('td-activity-target');
        item.focus({ preventScroll: true });
        item.scrollIntoView({ block: 'nearest' });
      }
    }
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
      : creatingInProject() ? state.projects.find(item => item.id === task.projectId) : undefined;
    const projectTrail = project ? `${icon('chevron-right', 13)}<span>${esc(project.name)}</span>` : '';
    return `<nav class="td-trail" aria-label="เส้นทางงาน"><span>${esc(task.shared ? 'งานที่แชร์กับฉัน' : space?.name || 'พื้นที่ทำงาน')}</span>${projectTrail}${ancestors.reverse().map(item => `${icon('chevron-right', 13)}${item}`).join('')}</nav>`;
  }

  function subtasks(state: AppState) {
    const { children, leaves } = taskFamily(task, state.tasks);
    if (task.parentId && !children.length) return '';
    const endedCount = leaves.filter(item => ended.has(item.status)).length;
    const totals = ['done', 'cancelled', 'closed'].map(key => {
      const count = leaves.filter(item => item.status === key).length;
      return count ? `<span>${esc(statusLabel[key])} ${count}</span>` : '';
    }).join('');
    return `<section class="td-section"><div class="td-section-head"><h3>งานย่อย <small>${children.length}</small></h3>
      ${task.canEdit === false || task.canManageStructure === false ? '' : action('child', 'เพิ่มงานย่อย', 'plus', 'td-btn-plain')}</div>
      ${children.length ? `<div class="td-subtasks">${children.map(child => `<div class="td-subtask-row"><button type="button" data-act="open" data-id="${esc(child.id)}"><span>${icon('corner-down-right', 14)}${esc(child.title)} ${taskCardId(child.id)}</span>${task.parentId ? '' : statusChip(child.status)}${icon('chevron-right', 14)}</button>${copyTaskLinkButton(child.id, 'data-act')}</div>`).join('')}</div>
      ${task.parentId ? '' : `<div class="td-outcomes"><span>สิ้นสุดแล้ว ${endedCount} จาก ${leaves.length} งานระดับสุดท้าย</span>${totals}</div>`}` : '<p class="td-empty-mini">ยังไม่มีงานย่อย</p>'}</section>`;
  }

  function workflowPanel() {
    const workflow = task.workflow || 'normal';
    const steps = workflowSteps(workflow, task.requiresTest);
    if (task.status === 'rework' && !steps.includes('rework')) steps.splice(1, 0, 'rework');
    const index = steps.indexOf(task.status);
    return `<section class="td-workflow" aria-labelledby="td-workflow-heading"><div class="td-workflow-heading"><h3 id="td-workflow-heading">ขั้นตอนของงาน</h3><span>${esc(workflowNames[workflow])}</span></div>
      <ol class="td-step-list">${steps.map((step, i) => `<li${step === task.status ? ' aria-current="step"' : ''} class="${i < index ? 'td-step-done' : ''}"><i aria-hidden="true"></i>${esc(statusLabel[step])}</li>`).join('')}</ol>
      ${feedbackBlock(details?.reviewFeedback)}
      ${task.canEdit && task.canManageStructure !== false && !task.shared ? '<p class="td-workflow-note">ลากการ์ดบนบอร์ดรวมเพื่อเปลี่ยนสถานะ</p>' : ''}
    </section>`;
  }

  function checklistBody() {
    const items = details?.checklist ?? [];
    const editable = task.canEdit !== false;
    return `<div class="td-section-head"><h3 id="td-checklist-title">เช็กลิสต์ <small aria-live="polite">${items.filter(item=>item.done).length}/${items.length}</small></h3></div>
      ${items.length ? `<ul class="td-checklist-items">${items.map(item=>`<li>
        <label><input type="checkbox" data-checklist-item="${esc(item.id)}"${item.done?' checked':''}${editable?'':' disabled'}><span>${esc(item.title)}</span></label>
        ${editable ? `<button type="button" class="td-icon-btn" data-act="remove-checklist" data-id="${esc(item.id)}" aria-label="ลบรายการ ${esc(item.title)}">${icon('trash-2',15)}</button>` : ''}
      </li>`).join('')}</ul>` : editable ? '' : '<p class="td-empty-mini">ยังไม่มีรายการ</p>'}
      ${editable ? `<form class="td-checklist-form" data-form="checklist">
        <input name="checklistTitle" aria-label="ชื่อรายการเช็กลิสต์" placeholder="เพิ่มรายการเช็กลิสต์" maxlength="200" required>
        <button type="submit" class="td-btn td-btn-secondary">${icon('plus',16)} เพิ่ม</button>
      </form>` : ''}`;
  }

  function renderChecklist() {
    const section = $('.td-checklist');
    if (section) section.innerHTML = checklistBody();
  }

  function taskAttachmentsBody() {
    const files = details?.attachments ?? [];
    if (!files.length && !canUploadFiles()) return '';
    return `<div class="td-section-head"><h3>ไฟล์แนบของงาน</h3>
      ${canUploadFiles() ? `${action('attach-task-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-label="แนบไฟล์ในรายละเอียดงาน"')}<input type="file" name="task-files" multiple hidden>` : ''}</div>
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
      await api(`${endpoint()}/files`, 'POST', fileUploadForm(files));
      if (current()) {
        await loadDetail();
        ctx.notify('แนบไฟล์ในงานแล้ว');
      }
    } catch (error) { handleError(error); }
    finally { setBusy(false); }
  }

  async function deleteTaskFile(fileId: string) {
    const file = details?.attachments?.find(item => item.id === fileId);
    if (!file || !canUploadFiles()) return;
    const confirmed = await confirmAction(`ลบไฟล์ “${file.name}” ออกจากงานนี้หรือไม่?`, {
      title: 'ลบไฟล์แนบ', confirmLabel: 'ลบไฟล์', destructive: true,
    });
    if (!confirmed || !current() || busy || mode !== 'detail') return;
    setBusy(true, 'กำลังลบไฟล์แนบ…');
    try {
      await api(`${endpoint()}/files/${encodeURIComponent(file.id)}`, 'DELETE');
      if (current()) await loadDetail();
    } catch (error) { handleError(error); }
    finally { setBusy(false); }
  }

  async function saveChecklist(change: {action:'add';title:string} | {action:'toggle';itemId:string;done:boolean} | {action:'remove';itemId:string}) {
    if (busy || !details || task.canEdit === false) return;
    setBusy(true);
    try {
      const {checklist} = await api<{checklist:ChecklistItem[]}>(`${endpoint()}/checklist`,'PATCH',change);
      if (!current()) return;
      const draft = change.action==='add' ? '' : $<HTMLInputElement>('[name="checklistTitle"]')?.value ?? '';
      details.checklist = checklist;
      renderChecklist();
      const input = $<HTMLInputElement>('[name="checklistTitle"]');
      if (input) input.value = draft;
      const checkbox = change.action==='toggle' && $<HTMLInputElement>(`[data-checklist-item="${CSS.escape(change.itemId)}"]`);
      (checkbox || input)?.focus({preventScroll:true});
      try { await ctx.refresh(); }
      catch { ctx.notify('บันทึกเช็กลิสต์แล้ว แต่โหลดความคืบหน้าล่าสุดบนการ์ดไม่ได้'); }
    } catch (error) {
      if (change.action==='toggle') {
        const checkbox = $<HTMLInputElement>(`[data-checklist-item="${CSS.escape(change.itemId)}"]`);
        if (checkbox) checkbox.checked = !change.done;
      }
      handleError(error,error.status===409);
    } finally { setBusy(false); }
  }

  function detailBody(state: AppState) {
    const project = state.projects.find(item => item.id === task.projectId);
    const assigneeIds = new Set([...(task.assigneeIds ?? []), ...(task.guestAssigneeIds ?? [])]);
    const assignees = state.people.filter(person => assigneeIds.has(person.id));
    const cover = entityImageSrc('tasks',task.id,task.imageUrl);
    const compact = Boolean(task.parentId);
    const badges = `${compact ? '' : statusChip(task.status)}${task.shared ? `<span class="td-access-note">${icon(task.canEdit ? 'pencil' : 'eye', 14)}${task.canEdit ? 'แก้ไขได้' : 'ดูได้'}</span>` : ''}${task.blocked ? `<span class="td-blocked">${icon('flag', 13)}ติดปัญหา</span>` : ''}`;
    const meta = [
      !compact && !task.shared ? property('โปรเจกต์', project ? esc(project.name) : 'ไม่ได้ระบุ') : '',
      !compact || task.priority !== 'normal' ? property('ความสำคัญ', esc(priorityLabel[task.priority])) : '',
      !compact || task.startDate ? property('วันที่เริ่ม', dueDate(task.startDate)) : '',
      !compact || task.dueDate ? property('กำหนดส่ง', dueDate(task.dueDate)) : '',
      (!task.shared && (!compact || assignees.length)) || (task.shared && task.assigneeIds.includes(state.user.id)) ? `<div class="td-property td-wide"><dt>ผู้รับผิดชอบ</dt><dd class="td-assignee-names">${task.shared ? 'คุณ' : assignees.length ? assignees.map(person => `<span>${avatar(person)}${esc(person.name)}</span>`).join('') : 'ยังไม่ได้มอบหมาย'}</dd></div>` : '',
    ].join('');
    return `<div class="td-intro"><div class="td-heading-row">${taskCardId(task.id)}${badges}</div><h2 id="td-title" tabindex="-1">${esc(task.title)}</h2></div>
      ${cover ? `<a class="td-cover-link" href="${esc(cover)}" target="_blank" rel="noopener noreferrer"><img class="td-cover" src="${esc(cover)}" alt="รูปปกงาน ${esc(task.title)}"></a>` : ''}
      ${compact ? feedbackBlock(details?.reviewFeedback) : workflowPanel()}
      ${meta ? `<dl class="td-meta">${meta}</dl>` : ''}
      ${task.descriptionHtml || task.description || !compact ? `<section class="td-section"><h3>รายละเอียด</h3>${task.descriptionHtml ? `<div class="td-rich-content">${task.descriptionHtml}</div>` : task.description ? `<p class="td-prose">${linkedText(task.description)}</p>` : '<p class="td-empty-mini">ยังไม่มีรายละเอียด</p>'}</section>` : ''}
      <section class="td-section td-task-attachments" data-task-files-panel>${taskAttachmentsBody()}</section>
      ${subtasks(state)}
      ${compact ? `<section class="td-section td-checklist" aria-labelledby="td-checklist-title">${checklistBody()}</section>` : ''}
      <section class="td-section td-activity"><div class="td-tabbar" aria-label="กิจกรรมของงาน">${['comments', 'history'].map(item => `<button type="button" data-act="tab" data-tab="${item}" aria-pressed="${tab === item}">${icon(item === 'comments' ? 'message-square' : 'history', 16)}${item === 'comments' ? 'ความคิดเห็น' : 'ประวัติ'}</button>`).join('')}</div><div class="td-activity-panel"></div></section>`;
  }

  function eventChanges(item: HistoryEvent) {
    return (item.changes || []).filter(change => Object.hasOwn(fieldNames, change.field)).map(change => {
      const label = fieldNames[change.field];
      const target = `data-history="${esc(item.id)}" data-field="${esc(change.field)}"`;
      const allowed = task.canEdit !== false && change.canUndo;
      const undo = allowed ? action('undo', 'ย้อนค่าช่องนี้', 'history', 'td-btn-plain td-undo-trigger', `${target} aria-label="ย้อนค่า${esc(label)}"`) : '';
      return `<section class="td-change"><h4>${esc(label)}</h4><dl><div><dt>ก่อนแก้ไข</dt><dd>${comparisonValue(change.field, change.before, change.beforeHtml)}</dd></div><div><dt>หลังแก้ไข</dt><dd>${comparisonValue(change.field, change.after, change.afterHtml)}</dd></div></dl>${undo}</section>`;
    }).join('');
  }

  function destroyCommentEditor() {
    commentEditor?.destroy();
    commentEditor = undefined;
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
          const members = state.workspaces.find(workspace => workspace.id === task.workspaceId)?.memberIds ?? [];
          const eligible = new Set(members);
          return state.people.filter(person => person.id !== state.user.id && eligible.has(person.id));
        },
        onUpdate({html, text}) { commentDraftHtml = html; commentDraft = text; },
      });
      if (busy) commentEditor.setEditable(false);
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
    panel.innerHTML = `<div class="td-comments">${details.comments.length ? threadHtml(details.comments, taskId,ctx.getState().people,task.canEdit !== false) : '<p class="td-empty-mini">ยังไม่มีความคิดเห็น</p>'}</div>
      ${task.canEdit === false ? '' : `<form class="td-compose" data-form="comment">
        ${target ? `<div class="td-reply-to">ตอบกลับ ${esc(target.authorName)} ${action('cancel-reply', 'ยกเลิก', '', 'td-btn-plain')}</div>` : ''}
        <span class="td-sr" id="td-comment-label">ความคิดเห็น</span>
        <div class="td-description-editor td-comment-editor" data-comment-editor aria-busy="true">${contentSkeleton('กำลังเตรียมตัวแก้ไขความคิดเห็น…', 'form')}</div>
        <div class="td-compose-actions">
          <div class="td-attach-actions">
            ${action('attach-image', 'แนบรูป', 'plus', 'td-btn-secondary', 'aria-describedby="td-image-help"')}
            <input name="image" type="file" accept="${imageTypes.join(',')}" hidden>
            ${canUploadFiles() ? `${action('attach-comment-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-label="แนบไฟล์ในความคิดเห็น" aria-describedby="td-image-help"')}
              <input name="comment-files" type="file" multiple hidden>` : ''}
          </div>
          <button type="submit" class="td-btn td-btn-primary" disabled>${icon('send', 14)} <span>ส่งความคิดเห็น</span></button>
        </div>
        <small id="td-image-help">${canUploadFiles() ? 'แนบได้สูงสุด 10 ไฟล์ รวมกันไม่เกิน 20 MB · ' : 'รูปไม่เกิน 20 MB · '}รูป JPG, PNG, GIF หรือ WebP เปิดได้ด้วยลิงก์รูป</small>
        <div class="td-image-selection" aria-live="polite"></div>
        <div data-comment-file-draft aria-live="polite"></div>
      </form>`}`;
    renderCommentFileDraft();
    void mountCommentEditor(focusComment);
  }

  function renderCommentFileDraft() {
    const url = commentPreview(selectedImage ?? undefined);
    const selection = $('.td-image-selection');
    if (selection) selection.innerHTML = selectedImage
      ? `<img class="entity-image-preview" src="${esc(url)}" alt="ตัวอย่างรูปแนบ"><span>${esc(selectedImage.name)}</span>${action('remove-image', 'เอารูปออก', 'x', 'td-btn-plain')}` : '';
    const list = $('[data-comment-file-draft]');
    if (list) list.innerHTML = attachmentDraftList(commentFiles,'comment');
  }

  function renderTaskFileDraft() {
    const list = $('[data-task-file-draft]');
    if (list) list.innerHTML = attachmentDraftList(taskFileDraft,'task');
  }

  function assigneeOptions(state:AppState, projectId:string | null, selected:string[]) {
    const space = state.workspaces.find(item => item.id === task.workspaceId);
    const members = new Set(projectId ? state.projects.find(item=>item.id===projectId)?.memberIds : space?.memberIds);
    const people = state.people.filter(person=>members.has(person.id));
    return people.length ? assigneeChoices(people, selected)
      : '<p class="form-help">ยังไม่มีสมาชิกให้เลือก เพิ่มสมาชิกในการตั้งค่าโปรเจกต์ก่อน</p>';
  }

  function editBody(state: AppState) {
    const projects = state.projects.filter(project => project.workspaceId === task.workspaceId && (project.canCreateTask !== false || project.id === task.projectId));
    const title = mode === 'edit' ? 'แก้ไขงาน' : (task.parentId ? 'สร้างงานย่อย' : 'สร้างงาน');
    const inheritsPlan = Boolean(task.parentId) || creatingInProject();
    const group = state.workspaces.some(space => space.id === task.workspaceId && space.type === 'group');
    const manageStructure = !task.shared && task.canManageStructure !== false;
    return `<h2 id="td-title" tabindex="-1">${title}</h2><form id="td-edit-form" data-form="edit" class="td-edit">
      <label class="td-field td-wide"><span>ชื่องาน <em>*</em></span><input name="title" required maxlength="200" value="${esc(task.title)}" placeholder="ระบุชื่องาน" autocomplete="off"></label>
      <div class="td-field td-wide"><span id="td-description-label">รายละเอียด</span>
        <div class="td-description-editor" data-description-editor aria-busy="true">
          <div role="status"><span class="skeleton-status">กำลังเตรียมตัวแก้ไขรายละเอียด…</span><span class="skeleton skeleton-block" aria-hidden="true"></span></div>
        </div>
      </div>
      ${canUploadFiles() ? `<fieldset class="td-task-file-editor td-wide"><legend>ไฟล์แนบของงาน</legend>
        ${task.id ? attachmentList(details?.attachments, task.id) : ''}
        <div class="td-attach-actions">${action('attach-task-files', 'แนบไฟล์', 'folder-open', 'td-btn-secondary', 'aria-describedby="td-task-file-help"')}<input type="file" name="task-files" multiple hidden>
        <small id="td-task-file-help">สูงสุด 10 ไฟล์ รวมไม่เกิน 20 MB ต่อครั้ง</small></div>
        <div data-task-file-draft aria-live="polite">${attachmentDraftList(taskFileDraft,'task')}</div>
      </fieldset>` : ''}
      ${imageEditor('รูปปกงาน',task.id ? entityImageSrc('tasks',task.id,task.imageUrl) : '')}
      ${!manageStructure || inheritsPlan ? '' : `<label class="td-field"><span>โปรเจกต์</span><select name="projectId"><option value="">ไม่ระบุโปรเจกต์</option>${projects.map(project => `<option value="${esc(project.id)}"${project.id === task.projectId ? ' selected' : ''}>${esc(project.name)}</option>`).join('')}</select></label>`}
      ${inheritsPlan ? '' : workflowEditor(task, mode === 'create' || task.canEditWorkflow)}
      <label class="td-field"><span>วันที่เริ่ม</span><input type="date" name="startDate" value="${esc(task.startDate || '')}"></label>
      <label class="td-field"><span>กำหนดส่ง</span><input type="date" name="dueDate" min="${esc(task.startDate || '')}" value="${esc(task.dueDate || '')}"></label>
      <label class="td-field"><span>ความสำคัญ</span><select name="priority">${options(priorities, priorityLabel, task.priority)}</select></label>
      <label class="td-check td-flag"><input type="checkbox" name="blocked"${task.blocked ? ' checked' : ''}>${icon('flag', 15)} ติดปัญหา</label>
      ${!manageStructure ? '' : `<fieldset class="td-people td-wide"><legend>ผู้รับผิดชอบ</legend><small class="td-assignee-count" data-assignee-count aria-live="polite"></small><div data-assignee-options>${assigneeOptions(state,task.projectId,task.assigneeIds)}</div>${group ? '<p class="form-help">ผู้ร่วมรับผิดชอบที่เลือกเพิ่มต้องตอบรับคำเชิญ</p>' : ''}</fieldset>`}
      </form>`;
  }

  function destroyDescriptionEditor() {
    descriptionEditor?.destroy();
    descriptionEditor = undefined;
  }

  async function mountDescriptionEditor() {
    const root = $('[data-description-editor]');
    const submit = $<HTMLButtonElement>('button[form="td-edit-form"]');
    const { description, descriptionHtml } = task;
    submit.disabled = true;
    try {
      const { createDescriptionEditor } = await import('./description-editor');
      if (!current() || !root.isConnected) return;
      const content = descriptionHtml || `<p>${linkedText(description).replace(/\r?\n/g, '<br>')}</p>`;
      descriptionEditor = createDescriptionEditor(root, content);
    } catch {
      if (!current() || !root.isConnected) return;
      root.innerHTML = `<textarea name="description" aria-labelledby="td-description-label" maxlength="10000" rows="3" placeholder="เพิ่มรายละเอียดของงาน">${esc(description)}</textarea>`;
      ctx.notify('เปิดตัวแก้ไขแบบจัดรูปแบบไม่ได้ คุณยังกรอกรายละเอียดเป็นข้อความได้');
    } finally {
      if (current() && root.isConnected) {
        root.removeAttribute('aria-busy');
        submit.disabled = false;
      }
    }
  }

  function render() {
    closePreview?.();
    destroyDescriptionEditor();
    destroyCommentEditor();
    dialog.toggleAttribute('data-fullscreen', fullScreen && mode !== 'delete');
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
    const isDelete = mode === 'delete';
    dialog.dataset.mode = mode;
    dialog.toggleAttribute('data-subtask', Boolean(task.parentId));
    dialog.innerHTML = `<header class="td-top">${trail(state)}
      <div class="td-window-actions">${isDetail ? copyTaskLinkButton(task.id, 'data-act') : ''}${isDelete ? '' : `<button type="button" class="td-icon-btn td-fullscreen-btn" data-act="fullscreen" aria-label="${fullscreenLabel()}" title="${fullscreenLabel()}">${fullscreenContent()}</button>`}
      <button type="button" class="td-icon-btn" data-act="close" aria-label="ปิดหน้าต่าง">${icon('x', 19)}</button></div></header>
      <div class="td-scroll">${action('reload', 'โหลดข้อมูลล่าสุด', null, 'td-btn-secondary td-reload', 'hidden')}${isDetail ? detailBody(state) : isDelete ? `<h2 id="td-title" tabindex="-1">ย้ายงานเข้าถังขยะ?</h2><p class="td-delete-note">งาน “${esc(task.title)}” และงานย่อย ${taskFamily(task, state.tasks).descendantCount} งาน รวมถึงความคิดเห็นและประวัติของงานเหล่านี้ จะถูกย้ายไปพร้อมกัน คุณกู้คืนได้จากถังขยะภายในเวลาที่กำหนด</p>` : editBody(state)}</div>
      <footer class="td-footer">${isDetail ? `${task.canDelete === false ? '' : action('delete', 'ย้ายเข้าถังขยะ', 'trash-2', 'td-btn-danger-plain')}<div class="td-push"></div>${task.canShare || task.canInvite ? action('share', task.canInvite ? 'เชิญร่วมงาน' : task.projectId ? 'แชร์โปรเจกต์' : 'แชร์งาน', 'user-plus', 'td-btn-secondary') : ''}${task.canEdit === false ? '' : action('edit', 'แก้ไขงาน', 'pencil', 'td-btn-primary')}` : `${action('cancel', 'ยกเลิก', '', 'td-btn-secondary')} ${isDelete ? action('confirm-delete', 'ย้ายเข้าถังขยะ', 'trash-2', 'td-btn-danger') : `<button type="submit" form="td-edit-form" class="td-btn td-btn-primary">${icon(mode === 'create' ? 'plus' : 'check', 16)} ${mode === 'create' ? (task.parentId ? 'สร้างงานย่อย' : 'สร้างงาน') : 'บันทึก'}</button>`}`}</footer>`;
    if (isDetail) renderActivity();
    else if (!isDelete) {
      updateAssigneeCount(dialog);
      void mountDescriptionEditor();
    }
    dialog.insertAdjacentHTML('beforeend', loadingPopup());
    if (dialog.open) {
      const focus = isDetail || isDelete ? $('#td-title') : $('[name="title"]');
      focus?.focus({ preventScroll:true });
    }
  }

  async function synchronizeAfterSave(next: () => void) {
    setLoadingNotice(dialog, 'กำลังโหลดข้อมูลล่าสุด…');
    try {
      await ctx.refresh();
    } catch (error) {
      if (current()) dialog.close();
      ctx.notify(`บันทึกแล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ (${error.message})`);
      return;
    }
    if (current()) next();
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
    else if (mode === 'create' && task?.parentId) resetDetail(task.parentId);
    else if (mode === 'create') dismiss();
    else { taskFileDraft = []; mode = 'detail'; render(); }
  }

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (busy) return;
    if (dialog.hasAttribute('data-fullscreen')) {
      toggleFullscreen();
      $('[data-act="fullscreen"]')?.focus({preventScroll: true});
      return;
    }
    if (mode === 'detail') dismiss(); else cancel();
  });
  dialog.addEventListener('close', () => {
    closeShares?.();
    closePreview?.();
    previewCache.current = undefined;
    destroyDescriptionEditor();
    destroyCommentEditor();
    loadEpoch++;
    if (activeDialog === dialog) { activeDialog = null; checkOpenTaskAccess = null; }
    dialog.remove();
  }, { once: true });
  dialog.addEventListener('input', event => {
    const input = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (input.name === 'body') { commentDraft = input.value; commentDraftHtml = ''; }
    if (input.name === 'title') input.setCustomValidity('');
    if (['startDate', 'dueDate'].includes(input.name)) {
      const startDate = input.form.elements.namedItem('startDate') as HTMLInputElement;
      const dueDate = input.form.elements.namedItem('dueDate') as HTMLInputElement;
      dueDate.min = startDate.value;
    }
  });

  dialog.addEventListener('change', event => {
    const picker = event.target;
    if (picker instanceof HTMLInputElement && picker.dataset.checklistItem) {
      void saveChecklist({action:'toggle',itemId:picker.dataset.checklistItem,done:picker.checked});
      return;
    }
    if (picker instanceof HTMLInputElement && picker.name === 'assigneeId') {
      updateAssigneeCount(dialog);
      return;
    }
    if (picker instanceof HTMLInputElement && picker.name === 'image') {
      const file = picker.files?.[0];
      picker.value = '';
      if (!file) return;
      const error = checkImage(file) || attachmentSelectionError([file,...commentFiles])?.message;
      if (error) { ctx.notify(error); return; }
      selectedImage = file;
      renderCommentFileDraft();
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
        renderCommentFileDraft();
      } else if (mode === 'detail') {
        void uploadTaskFiles(files);
      } else {
        taskFileDraft = next;
        renderTaskFileDraft();
      }
      return;
    }
    handlePlanFieldChange(event);
    const input = event.target as HTMLSelectElement;
    if (input.name !== 'projectId' || task.parentId) return;
    const state = ctx.getState();
    const selected = [...dialog.querySelectorAll<HTMLInputElement>('input[name="assigneeId"]:checked')].map(input=>input.value);
    const holder = $('[data-assignee-options]');
    if (holder) holder.innerHTML = assigneeOptions(state,input.value || null,selected);
    updateAssigneeCount(dialog);
    if (mode !== 'create') return;
    const project = state.projects.find(item => item.id === input.value);
    const fieldset = $('select[name="workflow"]')?.closest('fieldset');
    if (fieldset) updatePlanFields(fieldset, project?.workflow || 'normal', project?.requiresTest ?? false);
  });

  dialog.addEventListener('click', async event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!button || busy) return;
    switch (button.dataset.act) {
      case 'close': dismiss(); break;
      case 'fullscreen': toggleFullscreen(); break;
      case 'copy-task-link': await copyTaskLink(button.dataset.id, ctx.notify); break;
      case 'remove-checklist': await saveChecklist({action:'remove',itemId:button.dataset.id}); break;
      case 'cancel': cancel(); break;
      case 'finish-cover':
        setBusy(true, 'กำลังโหลดข้อมูลล่าสุด…');
        try { await finishCover(); } finally { setBusy(false); }
        break;
      case 'retry-cover':
        setBusy(true, 'กำลังบันทึกรูปปก…');
        try {
          await saveEntityImage('tasks',taskId,retryEditor);
          await finishCover();
        } catch (error) { handleError(error); }
        finally { setBusy(false); }
        break;
      case 'open': resetDetail(button.dataset.id); break;
      case 'tab': tab = button.dataset.tab; renderActivity(); break;
      case 'attach-image': $('input[name="image"]').click(); break;
      case 'attach-task-files': $('input[name="task-files"]')?.click(); break;
      case 'attach-comment-files': $('input[name="comment-files"]')?.click(); break;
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
      case 'delete-task-file': await deleteTaskFile(button.dataset.id); break;
      case 'remove-file-draft': {
        const inComment = button.dataset.scope === 'comment';
        const draft = inComment ? commentFiles : taskFileDraft;
        draft.splice(Number(button.dataset.index),1);
        if (inComment) renderCommentFileDraft();
        else renderTaskFileDraft();
        $(`[data-act="attach-${inComment ? 'comment' : 'task'}-files"]`)?.focus({preventScroll:true});
        break;
      }
      case 'remove-image':
        selectedImage = null;
        $<HTMLInputElement>('input[name="image"]').value = '';
        renderCommentFileDraft();
        $('[data-act="attach-image"]').focus();
        break;
      case 'reply':
      case 'cancel-reply': replyId = button.dataset.id || null; renderActivity(true); break;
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
          await api(`${endpoint()}/undo`, 'POST', { historyId, field, version });
          await synchronizeAfterSave(() => { ctx.notify(`ย้อนค่า${label}แล้ว`); resetDetail(taskId, 'history'); });
        } catch (error) { handleError(error, error.status === 409); }
        finally { setBusy(false); }
        break;
      }
      case 'child':
        if (!task.canEdit || task.canManageStructure === false) break;
        defaults = { parentId: task.id }; mode = 'create'; render(); break;
      case 'share': {
        if ((!task.canShare && !task.canInvite) || !task.id) break;
        const state = ctx.getState();
        const target = { id: task.id, title: task.title };
        const group = state.workspaces.some(space => space.id === task.workspaceId && space.type === 'group');
        const openRead = () => { closeShares = openTaskShares(target, ctx.notify, false, group); };
        if (task.canInvite) {
          closeShares = openCollaborationInvite({ scopeType: 'task', scopeId: task.id, title: taskInvitationTrail(state, task),
            roles: ['helper', 'responsible'], canShareRead: task.canShare, openRead, onChange: ctx.onCollaborationChange });
        } else if (!group && task.projectId) {
          const project = state.projects.find(item => item.id === task.projectId);
          if (project?.canShare) closeShares = openProjectShares(project, ctx.notify, target);
        } else openRead();
        break;
      }
      case 'edit': {
        const entry = ctx.getState().tasks.find(item => item.id === taskId);
        if (entry && Number.isSafeInteger(details?.version) && details.version !== entry.version) {
          setBusy(true, 'กำลังโหลดรายละเอียดงานล่าสุด…');
          try {
            if (details.version > entry.version) await ctx.refresh();
            if (current()) await loadDetail();
          } catch (error) {
            handleError(error);
            break;
          } finally { setBusy(false); }
        }
        if (current() && !loadError && task.canEdit !== false) { mode = 'edit'; render(); }
        break;
      }
      case 'delete': mode = 'delete'; render(); break;
      case 'reload':
        setBusy(true, 'กำลังโหลดข้อมูลล่าสุด…');
        try { await ctx.refresh(); if (current()) resetDetail(taskId, mode === 'detail' ? tab : 'comments'); }
        catch (error) { handleError(error, true); }
        finally { setBusy(false); }
        break;
      case 'confirm-delete':
        setBusy(true, 'กำลังย้ายงานเข้าถังขยะ…');
        try {
          await api(endpoint(), 'DELETE', { version: base.version });
          deletedHere = true;
          setLoadingNotice(dialog, 'กำลังโหลดข้อมูลล่าสุด…');
          try { await ctx.refresh(); ctx.notify('ย้ายงานเข้าถังขยะแล้ว'); }
          catch { ctx.notify('ย้ายงานเข้าถังขยะแล้ว แต่โหลดข้อมูลล่าสุดไม่สำเร็จ'); }
          finally { if (dialog.open) dialog.close(); }
        } catch (error) { if (current()) handleError(error, error.status === 409); else ctx.notify(error.message); }
        finally { setBusy(false); }
        break;
    }
  });

  dialog.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    if (form.dataset.form === 'checklist') {
      const input = form.elements.namedItem('checklistTitle') as HTMLInputElement;
      const title = input.value.trim();
      if (!title) { input.focus(); return; }
      await saveChecklist({action:'add',title});
      return;
    }
    if (form.dataset.form === 'comment') {
      if (form.querySelector('[data-comment-editor][aria-busy="true"]')) return;
      const rich = commentEditor?.content();
      const body = (rich?.text ?? String(data.get('body') || '')).trim();
      const bodyHtml = rich && !rich.empty ? rich.html : undefined;
      const hasAttachments = Boolean(selectedImage || commentFiles.length);
      if (!body && !bodyHtml && !hasAttachments) { $('#td-comment')?.focus(); ctx.notify('กรุณาเขียนความคิดเห็นหรือแนบไฟล์ก่อนส่ง'); return; }
      setBusy(true, hasAttachments ? 'กำลังส่งความคิดเห็นและไฟล์แนบ…' : 'กำลังส่งความคิดเห็น…');
      try {
        if (hasAttachments) {
          const upload = fileUploadForm(commentFiles);
          upload.set('body', body);
          if (bodyHtml) upload.set('bodyHtml', bodyHtml);
          if (selectedImage) upload.set('image', selectedImage);
          if (replyId) upload.set('parentId', replyId);
          await api(`${endpoint()}/comments`, 'POST', upload);
        } else {
          await api(`${endpoint()}/comments`, 'POST', { body, ...(bodyHtml ? {bodyHtml} : {}), parentId: replyId });
        }
        commentDraft = ''; commentDraftHtml = ''; replyId = null;
        selectedImage = null;
        commentFiles = [];
        await synchronizeAfterSave(() => { ctx.notify('ส่งความคิดเห็นแล้ว'); });
        if (current()) await loadDetail();
      } catch (error) {
        if (current() && !accessDenied(error)) ctx.notify(error.message || 'ส่งความคิดเห็นไม่ได้ กรุณาลองอีกครั้ง');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (form.querySelector('[data-description-editor][aria-busy="true"]')) return;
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
    setBusy(true, mode === 'create' ? (base.parentId ? 'กำลังสร้างงานย่อย…' : 'กำลังสร้างงาน…') : 'กำลังบันทึกงาน…');
    try {
      const editor = form.querySelector<HTMLFieldSetElement>('.entity-image-editor');
      const file = editor.querySelector<HTMLInputElement>('[data-image-file]').files?.[0];
      const remove = editor.querySelector<HTMLInputElement>('[data-image-remove]')?.checked;
      await validateImageSelection(editor);
      if (!current()) return;
      const creating = mode === 'create';
      const hasInvitedAssignees = ctx.getState().workspaces.some(space => space.id === base.workspaceId && space.type === 'group')
        && (edit.assigneeIds ?? []).some(id => id !== ctx.getState().user.id && !base.assigneeIds.includes(String(id)));
      const parentId = base.parentId;
      let savedId = taskId;
      if (mode === 'create') {
        const settings = { ...edit, ...(!base.shared ? {workspaceId:base.workspaceId} : {}), parentId: base.parentId, folderId:defaults.folderId };
        const result = await api('/api/tasks', 'POST', taskUploadPayload(settings, taskFileDraft));
        savedId = result.id;
      } else {
        const changes = Object.fromEntries(Object.entries(edit).filter(([key, value]) => key === 'assigneeIds' ? JSON.stringify(value) !== JSON.stringify([...base.assigneeIds].sort()) : value !== base[key]));
        if (Object.keys(changes).length || taskFileDraft.length) {
          await api(endpoint(), 'PATCH', taskUploadPayload({ ...changes, version: base.version }, taskFileDraft));
        }
      }
      taskFileDraft = [];
      if (file || remove) {
        if (!current()) return;
        try { await saveEntityImage('tasks',savedId,editor); }
        catch (error) {
          if (current() && !accessDenied(error)) retryCover(savedId,editor,error);
          return;
        }
      }
      await synchronizeAfterSave(() => {
        if (hasInvitedAssignees) ctx.onCollaborationChange?.();
        const savedMessage = creating ? (parentId ? 'สร้างงานย่อยแล้ว' : 'สร้างงานแล้ว') : 'บันทึกงานแล้ว';
        ctx.notify(hasInvitedAssignees ? `${savedMessage} ผู้ร่วมรับผิดชอบที่เพิ่มใหม่รอตอบรับ` : savedMessage);
        resetDetail(creating && parentId ? parentId : savedId);
      });
    } catch (error) {
      handleError(error, mode === 'edit' && error.status === 409);
    } finally { setBusy(false); }
  });

  render();
  dialog.showModal();
  ($('[name="title"]') || $('#td-title'))?.focus({ preventScroll: true });
  if (protectedId()) void loadDetail();
}
