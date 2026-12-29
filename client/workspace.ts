import { api, apiForAccount, apiJson, ApiError, avatar, canMoveAcrossBoardColumns, canMoveCardsOnBoard, canReorderBoardCard, contentSkeleton, createRequestId, dateLabel, entityImageSrc, esc, icon, projectColor, setButtonLoading, setLoadingNotice, shiftDate, terminal, todayKey, waitingNotice } from './ui';
import { BoardMoveUnconfirmed, createBoardMove, sendBoardMove, type BoardMoveRequest } from './board-move';
import { readWorkspaceData, readWorkspaceNotifications, readWorkspaceSnapshot, readWorkspaceState } from './workspace-state';
import { initialWorkspaceScope, projectScopeForRoute, sharedOverviewScope, type WorkspaceScope } from '../shared/workspace-state';
import { renderWorkspaceProjectHeader } from '../shared/workspace-view-markup';
import { readResetToken } from './recovery';
import { closeTaskDialog, openTask, refreshOpenTaskComments, syncTaskAccess } from './task';
import { clearQuickCreateDrafts, quickCreateDraftKey, quickCreateRequestLifetime, readQuickCreateDrafts, writeQuickCreateDraft,
  type QuickCreateDraft, type QuickCreatePayload, type QuickCreateScope } from './quick-create-drafts';
import { copyTaskLink, copyTaskLinkButton, taskCardId } from './task-links';
import { openProjectShares, openTaskShares, readShareInvite, restoreGoogleShareInvite, type ShareInvite } from './task-shares';
import { openMcpConnections } from './mcp-connections';
import { clearBoardCardDrag, quickCreateTitleSelector, renderViews, setBoardQuickCreateOpen, type BoardCardMove, type ViewContext } from './views';
import { matchesOverviewMetric, overviewMetrics, renderOverview, renderWorkspaceProjects, workspaceProjectsSkeleton } from './workspace-summary';
import { createTeamWorkReportPage, teamReportSkeleton, teamReportUnavailable } from './team-work-report';
import { workspacePackageBadge, workspacePackageLabel } from './billing';
import { showDialog, closeDialog, refreshBoardMoveDialog, setupDialogs, isProjectDestination } from './dialogs';
import { createProfilePage } from './profile';
import { clearProfileDraft } from './profile-draft';
import { clearProjectSettingsDrafts } from './project-settings-draft';
import { clearProjectOperationRecovery, pendingProjectOperations } from './project-operation-recovery';
import { clearTaskDrafts } from './task-drafts';
import { openAdvisorTask } from './advisor-task';
import { openProjectSequence } from './project-sequence';
import { auditLocationKeys, openProjectAudit, writeAuditLocation } from './project-audit';
import { openProjectAccessSettings } from './project-access-settings';
import { createPublicProjectDirectory, publicDirectoryTitle } from './public-project-directory';
import { clearPublicationDrafts } from './publication-draft';
import { clearFeedbackDraft, clearFeedbackReceipt } from './feedback-dialog';
import { createFeedbackPage, readFeedbackThreadLocation } from './feedback-page';
import { changeProjectJoinRequest, openProjectDetails, projectDetailsOverview, projectJoinStatusText } from './project-details';
import type { ProjectSettingsNavigation, ProjectSettingsSection } from './project-settings';
import { clearProjectImportDraft, openProjectImport } from './project-import';
import { projectSkeleton, projectSkeletonKind } from './project-skeleton';
import { openWorkAccess } from './work-access';
import { confirmProjectWithdrawal, openProjectPeople, projectPeopleTabs, projectWithdrawalMessage, saveProjectWithdrawal } from './project-people';
import { googleContinuation, showAuth, startGoogleAuth } from './auth';
import { clearNotices, confirmAction, showNotice } from './notice';
import { initialInboxFilters, notificationItems, notificationsPage, projectInvitationNotifications } from './notifications';
import { forgetTheme, paintTheme, rememberTheme } from './theme';
import { openThemeEditor } from './theme-editor';
import { defaultNotificationPreferences, notificationPreferences, type NotificationFeed } from '../shared/notifications';
import { isDecisionStage, statusLabel, statusOrder, type Status, type Plan } from '../shared/workflow';
import { boardColumnOrderChangedCode, boardMoveMembershipMessage, boardPositionRevisionForMove, canMoveEmptyTaskBoard, emptyTaskBoardStatus, projectTaskBoardProgress, taskBoardColumn, taskBoardColumnIds, taskBoardStatuses, type TaskBoardStatus } from '../shared/task-board';
import { googleTaskBoardLinkKey, googleTaskLinkKey, parseWorkspaceRoute, readTaskBoardLink, readTaskLink,
  taskBoardLinkPath, taskBoardQuery, taskLinkPath, workspacePath, workspaceRoutePath, type WorkspacePage } from '../shared/routes';
import { canCreateWorkspaceProject } from '../shared/workspace-permissions';
import { canEditProjectSequence, requiresCompletedPredecessors } from '../shared/project-sequence';
import { canReadProjectAudit } from '../shared/project-audit';
import { publicProjectCopyPath, publicProjectCopyQuery, readPublicProjectCopy } from '../shared/project-publication';
import { unfinishedSubtasksMessage } from '../shared/task-checklist';
import type { AppState, Project, Task, TaskContext, Workspace } from './types';
import { collaborationStatusChangedCode, projectRoleChangedCode, type CollaborationRole, type ProjectWithdrawalReview } from '../shared/collaboration';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account';
import { clearInvitationDrafts, collaborationCount, collaborationEndpoint, collaborationLink, collaborationQuery, confirmInvitationAction, googleCollaborationKey, invitationEmailMessage, openCollaborationInvite, roleLabel,
  type CollaborationEmailFeedback,
  readCollaborationId, renderCollaborationQueue, taskInvitationTrail, type CollaborationEntry, type CollaborationQueue, type InvitationAction } from './collaboration';

const demoAccountKey = 'meteam-selected-demo';
const publicCopyReturnKey = 'meteam-public-project-copy';
const workspaceCookie = 'meteam_workspace';
type WorkspaceHistoryState = {
  meteamWorkspace?: {userId: string; workspaceId: string};
  meteamProfileReturn?: {userId: string; path: string};
};
let workspaceTraversal: {href: string; entry: WorkspaceHistoryState} | undefined;

function rememberedWorkspace(userId: string) {
  const prefix = `${workspaceCookie}=${encodeURIComponent(userId)}:`;
  try {
    const entry = document.cookie.split(';').map(cookie => cookie.trimStart()).find(cookie => cookie.startsWith(prefix));
    return entry ? decodeURIComponent(entry.slice(prefix.length)) : undefined;
  } catch {
    return undefined;
  }
}

function preferredWorkspace(snapshot: AppState, entry: WorkspaceHistoryState | null = history.state) {
  const saved = entry?.meteamWorkspace;
  const historyId = saved?.userId === snapshot.user.id ? saved.workspaceId : undefined;
  const rememberedId = rememberedWorkspace(snapshot.user.id);
  const workspaces = snapshot.workspaces;
  return workspaces.find(item => item.id === historyId)?.id
    ?? workspaces.find(item => item.id === rememberedId)?.id
    ?? workspaces[0]?.id;
}

function writeWorkspaceCookie(value?: string) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  const expiry = value === undefined ? '; Max-Age=0' : '';
  try {
    document.cookie = `${workspaceCookie}=${value ?? ''}; Path=${workspacePath}; SameSite=Lax${secure}${expiry}`;
  } catch {
    // Workspace switching still works when the browser blocks cookies.
  }
}

type PendingBoardMove = BoardCardMove & { parentId: string; userId: string; revision: string; confirmResponsibility: boolean; saved?: boolean };

function previewBoardMove(tasks: Task[], allTasks: Task[], columns: string[], move: PendingBoardMove) {
  const card = tasks.find(task => task.id === move.taskId);
  if (!card || (card.boardPositionRevision ?? null) !== move.expectedPosition || !columns.includes(move.columnId)) return tasks;
  const lane = tasks.filter(task => task.id !== card.id && taskBoardColumn(task, columns) === move.columnId)
    .sort((a, b) => (a.boardPlacement?.rank ?? Infinity) - (b.boardPlacement?.rank ?? Infinity));
  const anchor = lane.findIndex(task => task.id === move.anchorId);
  if (move.anchorId && anchor === -1) return tasks;

  const status = statusOrder.find(status => status === move.columnId);
  const crossColumn = move.sourceColumnId !== move.columnId;
  const updateStatus = crossColumn && status && !allTasks.some(task => task.parentId === card.id && !task.boardOnly);
  const assigneeIds = crossColumn && move.confirmResponsibility && !card.canMoveProjectCards && !card.shared && !card.assigneeIds.includes(move.userId)
    ? [...card.assigneeIds, move.userId].sort()
    : card.assigneeIds;
  lane.splice(anchor === -1 ? lane.length : anchor + Number(move.after), 0, {
    ...card, assigneeIds, status: updateStatus ? status : card.status, boardPositionRevision:move.revision,
  });
  const placed = new Map(lane.map((task, rank) => [task.id, { ...task, boardPlacement: { column: move.columnId, rank } }]));
  return tasks.map(task => placed.get(task.id) ?? task);
}

function canConnectMcp(state: AppState, project: Project | undefined) {
  if (!project || project.canOpenTasks === false || project.teamPublicationOnly || state.user.demo) return false;
  const workspace = state.workspaces.find(item => item.id === project.workspaceId);
  return Boolean(workspace && (workspace.role === 'owner' || project.memberIds.includes(state.user.id)));
}

export function mountWorkspace(app: HTMLElement, setPageTitle: (title: string) => void,
  initialRead?: ReturnType<typeof readWorkspaceData>, onGuideHost?: (host: HTMLElement | null) => void): () => void {
  // Next.js can remount the workspace and replace custom history state during a Back or Forward traversal.
  if (workspaceTraversal?.href === location.href) {
    const entry = workspaceTraversal.entry;
    history.replaceState({ ...entry, ...history.state }, '');
  }
  workspaceTraversal = undefined;
  const lifetime = new AbortController();
  const listeners = { signal: lifetime.signal };
  const initialRoute = parseWorkspaceRoute(location.pathname) ?? { page: 'overview' as WorkspacePage, projectId: null };
  const ui = { page: initialRoute.page as WorkspacePage, workspaceId: null as string | null, projectId: initialRoute.projectId as string | null, listMode: 'card' as ViewContext['listMode'], query: '', status: '', priority: '', metric: '', menu: false };
  let linkedWorkLocation: URL | undefined = new URL(location.href);
  let taskBoardId: string | null = null;
  let subtaskView: Extract<ViewContext['view'], 'board' | 'calendar' | 'timeline' | 'gantt'> = 'board';
  let listScope = 'all';
  let activeTaskFolder: string | null = null;
  let selectedDueDate = '';
  const sharedPage = 'งานที่แชร์กับฉัน';
  const pageNames = { overview: 'ภาพรวมงาน', 'team-report': 'รายงานการทำงานของทีม', tasks: 'รายการงาน', mine: 'งานของฉัน', shared: sharedPage, 'public-projects':publicDirectoryTitle, inbox: 'การแจ้งเตือน', feedback: 'ข้อเสนอแนะ', trash: 'ถังขยะ', profile: 'แก้ไขโปรไฟล์', project: 'โปรเจกต์', projects: 'โปรเจกต์ทั้งหมด', guide: 'คู่มือการใช้งาน' };
  const subtaskTabs = [
    ['board', 'columns-3', 'บอร์ดงาน'],
    ['calendar', 'calendar-days', 'ปฏิทิน'],
    ['timeline', 'route', 'ไทม์ไลน์'], ['gantt', 'chart-gantt', 'แกนต์'],
  ] as const;
  let state: AppState | null = null;
  let stateTag: string | null = null;
  let stateScope: WorkspaceScope = null;
  let requestedScope: WorkspaceScope = null;
  let scopeError = false;
  let firstCardReady = false;
  let snapshotAbort: AbortController | undefined;
  let notificationVersion = 0;
  let notificationsLoading = false;
  let notificationsReady = false;
  let notificationsFailed = false;
  let feedbackNotificationsPending = false;
  let workspaceConnection: {accountId:string; source:EventSource} | undefined;
  let liveStatePending = false;
  let liveStateTimer: ReturnType<typeof setTimeout> | undefined;
  let feedbackPage:ReturnType<typeof createFeedbackPage> | undefined;
  let notifications: NotificationFeed = { preferences: defaultNotificationPreferences, items: [] };
  const inboxFilters = { ...initialInboxFilters };
  let generation = 0;
  let loading = false;
  let checking = false;
  const progressHost = document.getElementById('workspace-loading');
  const pendingActions = new Map<symbol, string>();
  const boardMoves: PendingBoardMove[] = [];
  const movingEmptyBoards = new Set<string>();
  type QuickCreateEntry = QuickCreateDraft & {saving?:boolean; status?:string};
  const quickCreateDrafts = new Map<string,QuickCreateEntry>();
  let quickCreateAccountId:string | undefined;
  let composingQuickCreate: HTMLInputElement | undefined;
  let quickCreatePollDeferred = false;
  let boardSave: Promise<void> | null = null;
  let boardMoveRevision = 0;
  let boardMoveFailure: { parentId: string; message: string } | undefined;
  let boardNeedsDraw = false;
  let shareInvite: ShareInvite | null = null;
  let joinPreview: {invite:ShareInvite;accountId:string;details?:{title:string;role:CollaborationRole};error?:string;retry?:boolean} | undefined;
  let reportedInvalidInvite: ShareInvite | null = null;
  let acceptingInvite = false;
  let shareDialog: { close: () => void; projectId?: string; taskId?: string; collaboration?: boolean;
    people?: (state:AppState, project:Project) => boolean; audit?: boolean; sequence?: boolean; projectPlan?:boolean; projectDetails?:boolean;
    access?:ReturnType<typeof projectAccessPermissions>; workAccess?: boolean } | undefined;
  let profilePage: ReturnType<typeof createProfilePage> | undefined;
  let guideHost: HTMLElement | undefined;
  const projectListScroll = new Map<string,number>();
  type RecentProject = {id:string;lastActivityAt:string|null};
  type RecentProjectRead = {key:string; projects?:RecentProject[]; request?:AbortController; checkedAt:number; failed?:boolean};
  let recentProjectRead:RecentProjectRead | undefined;
  let teamReportPage:ReturnType<typeof createTeamWorkReportPage> | undefined;
  let publicDirectory:ReturnType<typeof createPublicProjectDirectory> | undefined;
  let closeImport: ReturnType<typeof openProjectImport> | undefined;
  let collaborationQueue: CollaborationQueue | null = null;
  let collaborationError = false;
  let collaborationLoading = false;
  let collaborationVersion = 0;
  let linkedCollaboration = readCollaborationId(new URL(location.href));
  let loadedCollaborationLink: string | null = null;
  let focusedCollaboration: string | null = null;
  const changingInvitations = new Set<string>();
  const invitationReasonDrafts = new Map<string,string>();
  let invitationSession = new AbortController();
  let accountContextInvalid = false;
  let reloadingAccount = false;
  let mcpDialog: { close: () => void; projectId: string } | undefined;
  let closeThemeEditor: (() => void) | undefined;
  const narrowScreen = matchMedia('(max-width: 900px)');
  let lastFocus;
  const taskContext: TaskContext = { getState: () => state, getWorkspaceId: () => ui.workspaceId, refresh, notify,
    confirmBoardMove, saveBoardMove: saveBoardMoveWithRecovery,
    getBoardId: () => taskBoardId,
    onOpenBoard: id => {
      const selected = state.tasks.find(task => task.id === id);
      if (!selected) return;
      if (selected.boardOnly) { openTask(taskContext, id); return; }
      if (taskInBoardRoute(selected)) openTaskBoard(id);
      else if (selected.shared) void openSharedBoard(id);
      else {
        const route = workspaceRoutePath(selected.projectId ? 'project' : 'tasks', selected.projectId);
        history.pushState(history.state, '', route + '?' + new URLSearchParams({[taskBoardQuery]:id}));
        void navigate(selected.projectId ? 'project' : 'tasks', selected.projectId, '', 'none');
      }
    },
    onDeleteTask: (id,onDeleted) => showDialog('task-delete',id,undefined,onDeleted),
    onTaskOpen: id=>{
      const url = new URL(location.href);
      if (readTaskLink(url) === id) return;
      url.searchParams.set('task',id);
      history.pushState(history.state,'',url);
    },
    onTaskDismiss: id=>{
      const url = new URL(location.href);
      if (readTaskLink(url) !== id) return;
      url.searchParams.delete('task');
      history.replaceState(history.state,'',url);
      if (!readTaskBoardLink(url)) queueMicrotask(()=>{
        if (location.href === url.href) restoreSharedOverview();
      });
    },
    onWorkAccess: (id,restoreFocus)=>{
      const task = state.tasks.find(item=>item.id === id);
      if (!task?.canManageWorkAccess) return;
      closeShareDialog();
      const close = openWorkAccess(task,refresh,restoreFocus,apiForAccount(state.user.id));
      shareDialog = {taskId:id,workAccess:true,close};
    },
    onCollaborationChange: () => { void loadCollaborations(true); },
    onAccountChanged: accountId => { void recoverAccount(accountId); } };
  const workspace = () => state.workspaces.find(w => w.id === ui.workspaceId);
  const project = () => state.projects.find(p => p.id === ui.projectId);
  const projectTaskFolders = () => ui.page === 'project' ? project()?.taskFolders : undefined;
  const activeProjectFolder = () => projectTaskFolders()?.some(folder=>folder.id === activeTaskFolder);
  const sharedProject = () => ui.page === 'shared' ? state.sharedProjects?.find(p => p.id === ui.projectId) : undefined;
  const boardTask = () => taskBoardId ? state.tasks.find(task => task.id === taskBoardId) : undefined;
  const canManageBoardStructure = (parent: Task) => parent.canEdit && parent.canManageStructure !== false;
  const canCreateOnBoard = (parent: Task) => parent.canCreateSubtasks || canManageBoardStructure(parent);
  const title = () => ui.page === 'project' ? project()?.name || 'โปรเจกต์' : sharedProject()?.name ?? pageNames[ui.page];
  const workspaceTasks = (includeBoardCards = false) => state.tasks.filter(t => t.workspaceId === ui.workspaceId && (includeBoardCards || !t.boardOnly));
  const teamReportAvailable = () => !state?.user.demo && ['group','organization'].includes(workspace()?.type);
  const projectScope = () => projectScopeForRoute(ui,linkedWorkLocation);
  const unread = () => notifications.items.filter(item => !item.alreadyRead).length;
  const pendingProjectInvites = () => (collaborationQueue?.received ?? []).filter(invite =>
    invite.scopeType === 'project' && invite.status === 'pending_acceptance' && invite.actions.includes('accept'));
  const notificationCount = () => unread() + pendingProjectInvites().length;
  const notificationLabel = () => {
    const pending = pendingProjectInvites().length;
    const label = notificationsReady ? `การแจ้งเตือน ${unread()} รายการที่ยังไม่อ่าน` : 'การแจ้งเตือน';
    return pending ? `${label} และคำเชิญโปรเจกต์ ${pending} รายการที่รอตอบรับ` : label;
  };
  const hasFilters = () => Boolean(ui.status || ui.priority || ui.metric);
  function clearFilters() { ui.status = ''; ui.priority = ''; ui.metric = ''; }

  function notify(message: string, title?: string, onClose?:()=>void) {
    if (!lifetime.signal.aborted) showNotice(message,title,onClose);
  }
  async function withLoading<T>(message: string, operation: () => Promise<T>) {
    const key = Symbol();
    pendingActions.set(key, message);
    setLoadingNotice(progressHost, message);
    try { return await operation(); }
    finally {
      pendingActions.delete(key);
      if (!lifetime.signal.aborted) setLoadingNotice(progressHost, [...pendingActions.values()].at(-1) ?? '');
    }
  }
  function setTheme() {
    const theme = state?.user.theme;
    const imageUrl = state?.user.themeImageUrl;
    paintTheme(document.documentElement, theme, imageUrl);
    if (theme) rememberTheme(theme, imageUrl);
    else forgetTheme();
  }
  function editTheme() {
    if (closeThemeEditor || !state) return;
    const accountId = state.user.id;
    closeThemeEditor = openThemeEditor(state.user, async result => {
      if (state?.user.id !== accountId) return;
      state.user = { ...state.user, theme: result.theme, mode: result.theme.mode, themeVersion: result.version, themeImageUrl: result.themeImageUrl };
      stateTag = null;
      setTheme();
      try { await refresh(); }
      catch { notify('บันทึกธีมแล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ กรุณาลองรีเฟรช'); }
    }, () => {
      closeThemeEditor = undefined;
      app.querySelector<HTMLElement>('[data-action="theme-editor"]')?.focus({ preventScroll: true });
    });
  }
  function syncRouteUrl(mode: 'push' | 'replace' = 'push') {
    const nextPath = workspaceRoutePath(ui.page, ui.projectId);
    const current = new URL(location.href);
    const previous = history.state?.meteamWorkspace;
    const workspaceEntry = state && ui.workspaceId ? {userId:state.user.id, workspaceId:ui.workspaceId} : undefined;
    const sameWorkspace = previous?.userId === workspaceEntry?.userId && previous?.workspaceId === workspaceEntry?.workspaceId;
    const hasNestedView = [taskBoardQuery, 'task', collaborationQuery, 'audit', 'thread', publicProjectCopyQuery].some(key => current.searchParams.has(key));
    if (current.pathname === nextPath && sameWorkspace && !(mode === 'push' && hasNestedView)) return;
    const entry: WorkspaceHistoryState = {...history.state,meteamWorkspace:workspaceEntry};
    if (mode === 'push' || ui.page !== 'profile') delete entry.meteamProfileReturn;
    current.pathname = nextPath;
    if (mode === 'push' || ui.page !== 'feedback') current.searchParams.delete('thread');
    if (mode === 'push' || ui.page !== 'public-projects') current.searchParams.delete(publicProjectCopyQuery);
    if (mode === 'push' || ui.page !== 'project') for (const key of auditLocationKeys) current.searchParams.delete(key);
    if (mode === 'push') {
      workspaceTraversal = undefined;
      current.searchParams.delete(taskBoardQuery);
      current.searchParams.delete('task');
      current.searchParams.delete(collaborationQuery);
      current.hash = '';
      history.pushState(entry, '', current);
    } else {
      history.replaceState(entry, '', current);
    }
  }
  function closeShareDialog() {
    shareDialog?.close();
    shareDialog = undefined;
  }
  function allowsProjectAudit(snapshot:AppState, item?:Project) {
    return Boolean(!snapshot.user.demo && item && item.canOpenTasks !== false && !item.teamPublicationOnly
      && canReadProjectAudit(snapshot.workspaces.find(space=>space.id === item.workspaceId)?.role,item.memberIds,snapshot.user.id));
  }
  function allowsProjectSequence(snapshot:AppState, item:Project) {
    const space = snapshot.workspaces.find(workspace=>workspace.id === item.workspaceId);
    return canEditProjectSequence(space?.type,space?.role);
  }
  function publicationRole(snapshot:AppState, item:Project) {
    const team = snapshot.workspaces.find(space=>space.id === item.workspaceId && space.type === 'group');
    if (snapshot.user.demo || !team) return null;
    if (team.role === 'owner') return 'owner';
    return item.memberIds?.includes(snapshot.user.id) && item.canCreateTask ? 'member' : 'view';
  }
  function projectAccessPermissions(snapshot:AppState,item:Project) {
    return {workspaceId:item.workspaceId,publication:publicationRole(snapshot,item),
      discovery:Boolean(item.canManageDiscovery),share:Boolean(item.canShare)};
  }
  function allowsProjectAccess(snapshot:AppState,item:Project,expected:ReturnType<typeof projectAccessPermissions>) {
    const current = projectAccessPermissions(snapshot,item);
    return item.canOpenTasks !== false && current.workspaceId === expected.workspaceId && current.publication === expected.publication
      && current.discovery === expected.discovery && current.share === expected.share;
  }
  function projectSettingsSections(item:Project, space:Workspace):ProjectSettingsSection[] {
    if (item.canOpenTasks === false || item.teamPublicationOnly) return [];
    const sections:ProjectSettingsSection[] = [];
    if (item.canManage) sections.push('general');
    if (projectPeopleTabs(item,space,state.user).length) sections.push('people');
    const access = projectAccessPermissions(state,item);
    if (access.publication || access.discovery || access.share) sections.push('access');
    return sections;
  }
  function showProjectSettings(projectId:string, fromCard = false, notificationId?:string) {
    const accountId = state.user.id;
    const workspaceId = ui.workspaceId;
    const trigger = fromCard ? `[data-project-id="${CSS.escape(projectId)}"]` : ':not([data-project-id])';
    let version = 0;
    let cover:File | undefined;

    function open(section?:ProjectSettingsSection, reviewId?:string) {
      if (state?.user.id !== accountId || ui.workspaceId !== workspaceId || (!fromCard && ui.projectId !== projectId)) return;
      const selected = state.projects.find(p=>p.id === projectId && p.workspaceId === workspaceId);
      const space = workspace();
      if (!selected || !space) return;
      const sections = projectSettingsSections(selected,space);
      const active = section ?? sections[0];
      if (!sections.includes(active)) return;

      const current = ++version;
      closeShareDialog();
      closeDialog();
      const settings:ProjectSettingsNavigation = {
        projectName:selected.name,sections,active,cover,
        select(next,dialog) {
          if (active === 'general') cover = dialog.querySelector<HTMLInputElement>('[data-image-file]')?.files?.[0];
          open(next);
        },
        restoreFocus() {
          if (current === version && state?.user.id === accountId && ui.workspaceId === workspaceId) {
            app.querySelector<HTMLElement>(`[data-action="project-settings"]${trigger}`)?.focus({preventScroll:true});
          }
        },
      };

      if (active === 'general') {
        const dialog = showDialog('project-plan',projectId,undefined,undefined,settings);
        if (dialog) shareDialog = {projectId,projectPlan:true,close:()=>{if (dialog.open) dialog.close();}};
      } else if (active === 'people') {
        const people = openProjectPeople(selected,space,{
          state:()=>state,refresh,notify,settings,onInvitation:taskContext.onCollaborationChange,
          onAccountChanged:()=>{void recoverAccount(accountId);},
        });
        if (people) shareDialog = {projectId,people:people.allowsLatest,close:people.close};
      } else {
        const access = projectAccessPermissions(state,selected);
        const openReadShare = access.share ? ()=>openProjectShares(selected,notify,undefined,apiForAccount(accountId)) : undefined;
        const close = openProjectAccessSettings(selected,{
          accountId,refresh,settings,openReadShare,notificationId:reviewId,canManageDiscovery:access.discovery,
          canViewPublication:Boolean(access.publication),canManageDonate:access.publication === 'owner',
        });
        shareDialog = {projectId,access,close};
      }
    }
    open(notificationId ? 'access' : undefined,notificationId);
  }
  function showAudit() {
    const selected = project();
    if (ui.page !== 'project' || !allowsProjectAudit(state,selected)) return;
    closeShareDialog();
    closeTaskDialog();
    const current = new URL(location.href);
    const close = openProjectAudit(selected,{
      location:current,
      updateLocation:filters=>{
        const url = new URL(location.href);
        if (url.pathname !== current.pathname) return;
        url.searchParams.delete('task');
        writeAuditLocation(url,filters);
        if (url.href !== location.href) history.replaceState(history.state,'',url);
      },
      restoreFocus:()=>app.querySelector<HTMLElement>('[data-action="project-audit"]')?.focus({preventScroll:true}),
      taskTitle:id=>state.tasks.find(task=>task.id === id && !task.shared)?.title,
      personName:id=>state.people.find(person=>person.id === id)?.name,
      projectName:id=>state.projects.find(item=>item.id === id)?.name,
      openTask:id=>openTask(taskContext,id),
    });
    shareDialog = {projectId:selected.id,close,audit:true};
  }
  function restoreAuditFromLocation() {
    if (new URL(location.href).searchParams.get('audit') === '1') showAudit();
    else if (shareDialog?.audit) closeShareDialog();
  }
  function closeMcpDialog() {
    mcpDialog?.close();
    mcpDialog = undefined;
  }
  async function navigate(page: WorkspacePage = 'overview', projectId: string | null = null, metric = '', historyMode: 'push' | 'replace' | 'none' = 'push', verifyWorkspace = false) {
    const previousCollaboration = linkedCollaboration;
    if (page === 'overview' && ui.page !== 'overview' && recentProjectRead) recentProjectRead.checkedAt = 0;
    if (ui.page !== page || ui.projectId !== projectId || historyMode === 'push' && readTaskLink(new URL(location.href))) closeTaskDialog();
    closeShareDialog();
    closeMcpDialog();
    closeImport?.();
    setTaskBoard(null);
    listScope = 'all';
    activeTaskFolder = null;
    selectedDueDate = '';
    Object.assign(ui, { page, projectId, query: '', menu: false });
    linkedWorkLocation = historyMode === 'push' ? undefined : new URL(location.href);
    clearFilters();
    ui.metric = metric;
    if (historyMode === 'push') { linkedCollaboration = null; focusedCollaboration = null; }
    if (historyMode !== 'none') syncRouteUrl(historyMode);
    if (previousCollaboration !== linkedCollaboration) void loadCollaborations(true);
    closeDialog();
    scopeError = false;
    if (verifyWorkspace) {
      await withLoading('กำลังตรวจพื้นที่ทำงาน…',loadPage);
    } else {
      const needsSnapshot = stateScope !== projectScope() || (loading && requestedScope !== projectScope());
      if (!needsSnapshot && historyMode !== 'push' && restoreTaskBoard()) syncRouteUrl('replace');
      render();
      if (needsSnapshot) await loadPage();
    }
    window.scrollTo(0, 0);
    if (ui.page === page && ui.projectId === projectId && document.activeElement === document.body) {
      const heading = app.querySelector<HTMLElement>('#main h1') ?? guideHost;
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll:true });
      }
    }
  }
  function profileReturnPath() {
    const stored = (history.state as WorkspaceHistoryState | null)?.meteamProfileReturn;
    if (!stored || !state || stored.userId !== state.user.id || typeof stored.path !== 'string' || !stored.path.startsWith(`${workspacePath}/`)) return null;
    const url = new URL(stored.path,location.origin);
    const route = parseWorkspaceRoute(url.pathname);
    if (url.origin !== location.origin || !route || route.page === 'profile') return null;
    return taskBoardLinkPath(url) ?? workspaceRoutePath(route.page,route.projectId);
  }
  function syncProfileReturnLink() {
    profilePage?.element.querySelector('[data-profile-back]')?.setAttribute('href',profileReturnPath() ?? workspaceRoutePath('overview'));
  }
  function openProfile() {
    if (state.user.demo || ui.page === 'profile') return;
    const source = {userId:state.user.id,
      path:taskBoardLinkPath(new URL(location.href)) ?? workspaceRoutePath(ui.page,ui.projectId)};
    void navigate('profile');
    history.replaceState({...history.state,meteamProfileReturn:source},'',location.href);
    syncProfileReturnLink();
  }
  function switchWorkspace(id) {
    if (!state.workspaces.some(w => w.id === id)) return;
    ui.workspaceId = id;
    writeWorkspaceCookie(`${encodeURIComponent(state.user.id)}:${encodeURIComponent(id)}`);
    navigate(ui.page === 'mine' || ui.page === 'team-report' ? ui.page : 'overview');
  }
  function openMovedProject(projectId:string,destinationId:string) {
    const project = state.projects.find(item => item.id === projectId);
    if (project?.workspaceId !== destinationId || !state.workspaces.some(workspace => workspace.id === destinationId)) return false;
    ui.workspaceId = destinationId;
    writeWorkspaceCookie(`${encodeURIComponent(state.user.id)}:${encodeURIComponent(destinationId)}`);
    if (ui.page !== 'project' || ui.projectId !== projectId) void navigate('project',projectId);
    return true;
  }
  function navButton(page:WorkspacePage, name:string, glyph:string) {
    const active = ui.page === page || (page === 'overview' && (ui.page === 'tasks' || ui.page === 'team-report'))
      || (page === 'mine' && (ui.page === 'shared' || ui.page === 'public-projects'));
    return `<button type="button" class="nav-link${active ? ' active' : ''}" data-page="${page}"${active ? ' aria-current="page"' : ''}${page === 'mine' ? collaborationBadgeAttributes(name) : ''}>${icon(glyph, 19)}<span>${name}</span>${page === 'mine' ? collaborationBadge() : ''}</button>`;
  }
  const legacyTaskInvites = () => collaborationQueue?.legacy?.tasks ?? state.taskInvites ?? [];
  const legacyProjectInvites = () => collaborationQueue?.legacy?.projects ?? state.projectInvites ?? [];
  const sharedCount = () => legacyTaskInvites().length + legacyProjectInvites().length + collaborationCount(collaborationQueue);
  const collaborationBadgeLabel = (count:number) => `คำเชิญและคำขอ ${count} รายการ`;
  function collaborationBadgeAttributes(name:string) {
    const count = state.user.demo ? 0 : sharedCount();
    return ` aria-label="${esc(name)}"${count ? ` aria-description="${collaborationBadgeLabel(count)}"` : ''}`;
  }
  function collaborationBadge() {
    if (state.user.demo) return '';
    const count = sharedCount();
    return `<small class="nav-count" data-collaboration-count aria-hidden="true"${count ? '' : ' hidden'}>${count}</small>`;
  }
  function workSections() {
    if (state.user.demo) return '';
    return `<nav class="work-section-nav" data-work-sections aria-label="มุมมองงาน">
      ${(['mine','shared','public-projects'] as const).map(page => `<a href="${workspaceRoutePath(page)}" data-page="${page}"${ui.page === page ? ' aria-current="page"' : ''}${page === 'shared' ? collaborationBadgeAttributes(pageNames[page]) : ''}>${pageNames[page]}${page === 'shared' ? collaborationBadge() : ''}</a>`).join('')}
      </nav>`;
  }
  function sidebar() {
    const ws = workspace();
    const packageLabel = workspacePackageLabel(ws);
    const canCreateProject = canCreateWorkspaceProject(ws.role, ws.type);
    const logo = entityImageSrc('workspaces', ws.id, ws.imageUrl);
    return `<aside class="sidebar" id="sidebar"><a class="brand" href="${workspaceRoutePath('overview')}" data-page="overview"><img width="36" height="36" src="/api/branding/logo" alt=""><span>MeTeam</span></a>
    <button class="ws-picker" data-action="workspaces" aria-haspopup="dialog" aria-label="พื้นที่ทำงานปัจจุบัน: ${esc(ws.name)}${packageLabel ? ` · ${esc(packageLabel)}` : ''} เปิดรายการพื้นที่ทำงาน"><span class="ws-symbol">${logo ? `<img src="${esc(logo)}" alt="">` : icon(ws.type === 'personal' ? 'user-round' : ws.type === 'organization' ? 'building-2' : 'layers', 18)}</span><span class="ws-lines"><b>${esc(ws.name)}</b>${workspacePackageBadge(packageLabel)}</span>${icon('chevrons-up-down', 15)}</button>
    <nav class="side-nav" aria-label="เมนูหลัก"><div class="workspace-nav"><div class="nav-label">พื้นที่ทำงาน</div>
    ${navButton('overview', 'ภาพรวมงาน', 'layout-dashboard')}${navButton('mine', 'งานของฉัน', 'circle-check-big')}
    ${ws.type === 'group' ? `<button type="button" class="nav-link" data-action="members">${icon('users', 19)}<span>ทีมและสมาชิก</span></button>` : ''}
    ${navButton('trash', 'ถังขยะ', 'trash-2')}</div>
    <div class="nav-section"><div class="nav-label">โปรเจกต์ ${canCreateProject ? `<button class="icon-btn small" data-action="project" aria-label="เพิ่มโปรเจกต์">${icon('plus', 15)}</button>` : ''}</div>
    <div class="project-nav-list" data-sidebar-workspace="${esc(ws.id)}" data-sidebar-account="${esc(state.user.id)}">
    ${state.projects.filter(p => p.workspaceId === ws.id && p.canOpenTasks !== false).map(p => {
      const current = ui.page === 'project' && ui.projectId === p.id;
      return `<div class="project-nav-item${current ? ' active' : ''}"><button class="nav-link project-link${current ? ' active' : ''}" data-project="${esc(p.id)}"${current ? ' aria-current="page"' : ''}><i style="--project:${projectColor(p.color)}"></i><span>${esc(p.name)}</span></button>${ws.role === 'owner' ? `<button type="button" class="icon-btn small project-nav-delete" data-action="project-delete" data-project-id="${esc(p.id)}" aria-label="ลบโปรเจกต์ ${esc(p.name)}" title="ลบโปรเจกต์">${icon('trash-2', 14)}</button>` : ''}</div>`;
    }).join('') || (canCreateProject ? '<button class="quiet-action" data-action="project">เพิ่มโปรเจกต์แรก</button>' : '')}</div></div></nav>
    <button class="account" data-action="account">${avatar(state.user)}<span><b>${esc(state.user.name)}</b><small>${state.user.demo ? 'บัญชีทดลอง' : 'บัญชีส่วนตัว'}</small></span>${icon('chevrons-up-down', 15)}</button>
  </aside>`;
  }
  function topbar(onTaskBoard: boolean) {
    const count = notificationCount();
    const inProject = ui.page === 'project';
    const packageLabel = workspacePackageLabel(workspace());
    const back = onTaskBoard && parentBoard() ? 'กลับบอร์ดงานหลัก' : ui.page === 'overview' ? 'กลับภาพรวมงาน' : ui.page === 'mine' ? 'กลับงานของฉัน' : 'กลับไปรายการงาน';
    const navigation = onTaskBoard ? `<button type="button" class="task-board-return" data-action="back-task-board">${icon('arrow-left',15)}<span>${back}</span></button>`
      : inProject ? (project()?.canOpenTasks === false
        ? `<a class="project-overview-link" href="${workspaceRoutePath('projects')}" data-page="projects">${icon('arrow-left',15)}<span>โปรเจกต์ทั้งหมด</span></a>`
        : `<button class="project-overview-link" data-page="overview">${icon('arrow-left', 15)}<span>ภาพรวมงาน</span></button>`) :
      `${ui.page === 'shared' ? '' : `<button data-action="workspaces" aria-label="เลือกพื้นที่ทำงาน"${packageLabel ? ` aria-description="${esc(packageLabel)}"` : ''}>${icon('layers', 16)}<span>${esc(workspace().name)}</span>${packageLabel ? `<span class="mobile-workspace-package" title="${esc(packageLabel)}">${icon('circle-check', 15)}</span>` : ''}</button>${icon('chevron-right', 13)}`}<b>${esc(title())}</b>`;
    const showSearch = stateScope === projectScope() && !scopeError && !boardTask() && !['overview', 'team-report', 'mine', 'tasks', 'project', 'projects', 'guide'].includes(ui.page);
    return `<header class="topbar"><button class="mobile-menu icon-btn" data-action="menu" aria-label="เปิดเมนู" aria-expanded="${ui.menu}" aria-controls="sidebar">${icon('menu')}</button>
    <div class="breadcrumbs">${navigation}</div>
    <div class="top-actions">${showSearch ? taskSearch() : ''}
    <button type="button" class="icon-btn" data-action="theme-editor" aria-label="ปรับแต่งธีม" aria-haspopup="dialog" title="ปรับแต่งธีม">${icon('palette', 19)}</button>
    <button type="button" class="notify icon-btn" data-page="inbox" aria-label="${notificationLabel()}"${ui.page === 'inbox' ? ' aria-current="page"' : ''}>${icon('bell', 19)}<span class="notify-count" aria-hidden="true" data-notify-count${count ? '' : ' hidden'}>${count > 99 ? '99+' : count}</span></button>
    <a class="icon-btn" data-page="guide" href="${workspaceRoutePath('guide')}" aria-label="${pageNames.guide}" title="${pageNames.guide}"${ui.page === 'guide' ? ' aria-current="page"' : ''}>${icon('book-open',19)}</a>
    ${state.user.demo ? '' : `<button type="button" class="icon-btn" data-action="feedback" aria-label="ส่งข้อเสนอแนะ" aria-haspopup="dialog" title="ส่งข้อเสนอแนะ">${icon('message-square', 19)}</button>`}</div></header>`;
  }
  function taskSearch(inList = false) {
    return `<label class="global-search${inList ? ' task-list-search' : ''}">${icon('search', 16)}<input id="global-search" value="${esc(ui.query)}" placeholder="ค้นหางาน..." aria-label="${ui.page === 'project' ? 'ค้นหางานในโปรเจกต์' : 'ค้นหางาน'}"><kbd>Ctrl K</kbd></label>`;
  }
  function taskFolderBar() {
    const shared = projectTaskFolders();
    const canManage = !shared || project()?.canCreateTask;
    const buttons = (shared ?? state.taskFolders ?? []).map(folder => {
      const label = `${shared ? 'โฟลเดอร์โปรเจกต์' : 'โฟลเดอร์ส่วนตัว'} · ${folder.name}`;
      const selected = activeTaskFolder === folder.id;
      return `<button type="button" class="secondary" data-task-folder="${esc(folder.id)}" aria-pressed="${selected}" aria-label="${esc(label)}" title="${esc(label)}">${icon(shared ? 'users' : selected ? 'folder-open' : 'folder', 15)}<span>${esc(folder.name)}</span></button>`;
    }).join('');
    return `<div class="task-folder-bar" role="group" aria-label="โฟลเดอร์งาน">
    <button type="button" class="secondary" data-task-folder="" aria-pressed="${activeTaskFolder === null}">${icon('layout-grid', 15)}ทุกโฟลเดอร์</button>
    ${buttons}
    ${activeTaskFolder && canManage ? `<button type="button" class="secondary" data-action="task-folder-manage">${icon('settings', 15)}จัดการโฟลเดอร์</button>` : ''}
    ${ui.page === 'mine' || !canManage ? '' : `<button type="button" class="secondary task-folder-new" data-action="task-folder-create">${icon('folder-plus', 16)}สร้างโฟลเดอร์${shared ? 'ทีม' : ''}</button>`}
  </div>`;
  }
  function scopeTasks() {
    const tasks = workspaceTasks();
    if (ui.page === 'mine') return state.tasks.filter(t => !t.boardOnly && (t.workspaceId === ui.workspaceId || t.shared) && t.assigneeIds.includes(state.user.id));
    return ui.page === 'project' ? tasks.filter(t => t.projectId === ui.projectId) : tasks;
  }
  function leafTasks(tasks) {
    const cardParents = new Map(state.tasks.filter(t=>t.boardOnly).map(t=>[t.id,t.parentId]));
    const parents = new Set(state.tasks.filter(t=>!t.boardOnly && t.parentId).map(t=>cardParents.get(t.parentId) ?? t.parentId));
    return tasks.filter(t => !parents.has(t.id));
  }
  const myMetrics = [
    { key: 'done', name: 'งานที่เสร็จสิ้น', glyph: 'circle-check-big' },
    { key: 'doing', name: 'งานที่กำลังทำ', glyph: 'activity' },
    { key: 'soon', name: 'ใกล้ครบกำหนด', glyph: 'calendar-days' },
    { key: 'todo', name: 'รอดำเนินการ', glyph: 'clock-3' },
  ];
  function matchesMetric(t, key) {
    if (key === 'soon') return !terminal.has(t.status) && t.dueDate >= todayKey() && t.dueDate <= shiftDate(todayKey(), 3);
    return t.status === key;
  }
  function microChart(items, metric, total) {
    if (metric === 'todo') return `<div aria-hidden="true" class="micro-ring" style="--portion:${total ? Math.round(100 * items.length / total) : 0}%"></div>`;
    const days = Array.from({ length: 7 }, (_, i) => shiftDate(todayKey(), i - 2));
    const counts = days.map(day => items.filter(t => t.dueDate === day).length);
    const max = Math.max(1, ...counts);
    const pts = counts.map((c, i) => [3 + i * 12, 30 - 19 * c / max]);
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i - 1], [x, y] = pts[i];
      d += ` C${px + 6} ${py} ${x - 6} ${y} ${x} ${y}`;
    }
    return `<svg class="spark" viewBox="0 0 80 40" aria-hidden="true"><path d="${d} L75 39 H3 Z" fill="currentColor" opacity=".09"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/><circle cx="75" cy="${pts[6][1]}" r="2.8" fill="currentColor"/></svg>`;
  }
  function myStats() {
    const tasks = scopeTasks();
    const leaves = leafTasks(tasks);
    return `<div class="stats" role="group" aria-label="สรุปสถานะงาน">${myMetrics.map(m => {
      const items = leaves.filter(t => matchesMetric(t, m.key));
      const glyph = `<span class="stat-icon">${icon(m.glyph, 17)}</span>`;
      const content = `<span class="stat-top">${glyph}<span>${m.name}</span></span><span class="stat-data"><strong>${items.length}</strong>${microChart(items, m.key, leaves.length)}</span>`;
      return `<button class="stat stat-${m.key} ${ui.metric === m.key ? 'chosen' : ''}" data-metric="${m.key}" aria-pressed="${ui.metric === m.key}" title="กรอง${m.name}เฉพาะงานที่ไม่มีงานย่อย">${content}</button>`;
    }).join('')}</div>`;
  }
  function myProjects(workspaceId: string) {
    const projects = state.projects.filter(p => p.workspaceId === workspaceId && p.memberIds.includes(state.user.id));
    return `<section class="my-projects" aria-labelledby="my-projects-title">
      <div class="section-title"><h2 id="my-projects-title">โปรเจกต์ที่ฉันเข้าร่วม</h2><span class="task-total">${projects.length}</span></div>
      ${projects.length ? `<ul class="my-project-list">${projects.map(p => `<li>
        <a class="my-project-link" href="${workspaceRoutePath('project', p.id)}" data-project="${esc(p.id)}">
          <span class="project-symbol" style="--project:${projectColor(p.color)}" aria-hidden="true">${icon('folder', 16)}</span>
          <strong>${esc(p.name)}</strong>${icon('chevron-right', 15)}
        </a></li>`).join('')}</ul>` : '<p class="form-help">คุณยังไม่ได้เข้าร่วมโปรเจกต์ในพื้นที่นี้</p>'}
    </section>`;
  }
  function filters() {
    const tokens = [['status', statusLabel[ui.status]],
    ['priority', { low: 'ความสำคัญต่ำ', normal: 'ความสำคัญปกติ', high: 'ความสำคัญสูง' }[ui.priority]],
    ['metric', (ui.page === 'mine' ? myMetrics : overviewMetrics).find(m => m.key === ui.metric)?.name]];
    return tokens.filter(([, name]) => name).map(([key, name]) => `<button class="filter-tag" data-unfilter="${key}">${esc(name)} ${icon('x', 12)}</button>`).join('');
  }
  function taskPage() {
    const ws = workspace();
    const tasks = scopeTasks();
    const count = ui.metric && ui.page !== 'mine' ? tasks.filter(task => matchesOverviewMetric(task, ui.metric)).length
      : tasks.length;
    const p = ui.page === 'project' ? project() : null;
    const createButton = p?.canCreateTask === false ? (p.canCreateAsAdvisor
      ? `<button type="button" class="primary" data-action="advisor-task">${icon('plus', 18)}สร้างงาน</button>` : '')
      : `<button class="primary" data-action="create">${icon('plus', 18)}สร้างงาน</button>`;
    let header: string;
    let sectionTitle = '';
    if (p) {
      const cover = entityImageSrc('projects', p.id, p.imageUrl);
      const pending = p.joinRequestStatus === 'pending';
      const joinControl = pending || p.canRequestJoin ? `<button type="button" class="${pending ? 'secondary' : 'primary'}"
        data-action="project-join-request" data-join-action="${pending ? 'cancel' : 'request'}">${pending ? 'ยกเลิกคำขอ' : 'ขอเข้าร่วมโปรเจกต์'}</button>` : '';
      const joinStatus = projectJoinStatusText(p);
      if (p.canOpenTasks === false) {
        const description = p.canReadDetails === false ? 'โปรเจกต์นี้จำกัดสิทธิ์อ่านรายละเอียด' : 'สิทธิ์ของคุณเปิดอ่านรายละเอียดโปรเจกต์ได้';
        return `<header class="project-heading team-project-heading"><div class="project-identity">
        <span class="project-symbol" style="--project:${projectColor(p.color)}">${cover ? `<img src="${esc(cover)}" alt="">` : icon('folder',22)}</span>
        <div><h1 id="task-page-title" tabindex="-1">${esc(p.name)}</h1><p class="form-help">${description}</p>
        ${joinStatus ? `<p class="form-help" role="status">${joinStatus}</p>` : ''}</div>
        </div>${joinControl ? `<div class="heading-actions">${joinControl}</div>` : ''}</header>
        ${p.canReadDetails === false ? '' : projectDetailsOverview(p) || '<p class="form-help">ยังไม่มีคำอธิบายหรือลิงก์โปรเจกต์</p>'}`;
      }
      const assigneeIds = new Set([...p.assigneeIds, ...(p.guestAssigneeIds ?? [])]);
      const assignees = state.people.filter(person => assigneeIds.has(person.id));
      const publicationPending = ws.role === 'owner' && (p.publicationStatus === 'pending' || p.publicationRevisionPending);
      const settingsNotice = (p.pendingJoinRequestCount ?? 0) + Number(Boolean(publicationPending));
      const settingsControl = projectSettingsSections(p,ws).length
        ? `<button type="button" class="secondary project-plan-button" data-action="project-settings" aria-haspopup="dialog">
          ${icon('settings',15)}ตั้งค่าโปรเจกต์${settingsNotice ? `<span class="task-total" aria-label="${settingsNotice} รายการรออนุมัติ">${settingsNotice}</span>` : ''}</button>` : '';
      const deleteControl = ws.role === 'owner'
        ? `<button class="secondary danger project-delete-button" data-action="project-delete" data-project-id="${esc(p.id)}" aria-label="ลบโปรเจกต์ ${esc(p.name)}">${icon('trash-2', 15)}ลบโปรเจกต์</button>` : '';
      const mcpControl = canConnectMcp(state, p)
        ? `<button type="button" class="secondary" data-action="project-mcp">${icon('sparkles', 16)}เชื่อม AI</button>` : '';
      const canSetSequence = canEditProjectSequence(ws.type,ws.role);
      const sequenceControl = canSetSequence ? `<button type="button" class="secondary" data-action="project-sequence" aria-haspopup="dialog">${icon('route',16)}ลำดับงาน</button>` : '';
      const auditControl = allowsProjectAudit(state,p) ? `<button type="button" class="secondary" data-action="project-audit" aria-haspopup="dialog">${icon('history',16)}ประวัติโปรเจกต์</button>` : '';
      header = renderWorkspaceProjectHeader({
      symbol:`<span class="project-symbol" style="--project:${projectColor(p.color)}">${cover ? `<img src="${esc(cover)}" alt="">` : icon('folder',22)}</span>`,
      identity:`<h1 id="task-page-title" tabindex="-1">${esc(p.name)}</h1>
      ${p.teamPublicationOnly ? '<p class="form-help">เปิดให้สมาชิกในทีมอ่าน</p>' : ''}
      ${joinStatus ? `<p class="form-help" role="status">${joinStatus}</p>` : ''}
      <div class="project-completion"></div>${assignees.length ? `<p class="project-assignees"><b>ผู้รับผิดชอบ</b> ${esc(assignees.map(person => person.name).join(', '))}</p>` : ''}`,
      actions:`${sequenceControl}${auditControl}${mcpControl}${settingsControl}${deleteControl}${joinControl}<div class="heading-actions project-work-actions">${createButton}</div>`,
    })+projectDetailsOverview(p);
    } else if (ui.page === 'mine') {
      const day = new Intl.DateTimeFormat('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' }).format(new Date());
      const createProject = state.workspaces.some(isProjectDestination)
        ? `<button type="button" class="primary" data-action="project-choose-workspace" aria-haspopup="dialog">${icon('plus', 18)}สร้างโปรเจกต์</button>` : '';
      const importProject = state.workspaces.some(workspace=>canCreateWorkspaceProject(workspace.role,workspace.type))
        ? `<button type="button" class="secondary" data-action="project-import" aria-haspopup="dialog">${icon('download',16)}นำเข้า GitHub</button>` : '';
      header = `<div class="heading"><div><div class="day">${icon('calendar-days', 15)}${esc(day)}</div>
       <h1 id="task-page-title" tabindex="-1">งานของฉัน</h1><p>งานที่คุณรับผิดชอบใน ${esc(ws.name)}${tasks.some(task => task.shared) ? ' และงานจากคำเชิญ' : ''}</p></div><div class="heading-actions">${createProject}${importProject}</div></div>${workSections()}${myStats()}${myProjects(ws.id)}`;
      sectionTitle = `<div class="section-title"><h2>รายการงาน</h2><span class="task-total">${count}</span></div>`;
    } else {
      header = `<div class="heading"><div><h1 id="task-page-title" tabindex="-1">รายการงาน</h1><p>${esc(ws.name)}</p></div>
      <div class="heading-actions"><button class="secondary" data-page="overview">${icon('layout-dashboard', 16)}ภาพรวมงาน</button>${createButton}</div></div>`;
      sectionTitle = `<div class="section-title"><span class="task-total">${count} งาน</span>
      <button data-action="members" class="member-stack" aria-label="ดูสมาชิกพื้นที่ทำงาน">${ws.memberIds.slice(0, 3).map(id => avatar(state.people.find(p => p.id === id))).join('')}<span>${ws.memberIds.length} สมาชิก</span></button></div>`;
    }
    const viewModes = `<div class="list-mode" role="group" aria-label="รูปแบบรายการ">${[['card', 'layout-grid', 'การ์ด'], ['list', 'list', 'ลิสต์']].map(([mode, glyph, label]) => `<button type="button" data-list-mode="${mode}" aria-pressed="${ui.listMode === mode}" aria-label="${label}" title="${label}">${icon(glyph, 15)}<span>${label}</span></button>`).join('')}</div>`;
    const filterButton = `<button class="secondary filter-btn ${hasFilters() ? 'on' : ''}" data-action="filters" aria-label="ตัวกรอง">${icon('sliders-horizontal', 15)}<span>ตัวกรอง</span>${icon('chevron-down', 12)}</button>`;
    return `${header}<section class="tasks-section${p ? ' project-tasks' : ''}${ui.page !== 'mine' ? ' task-list-page' : ''}" aria-label="${p ? 'รายการงานในโปรเจกต์' : 'รายการงาน'}">${sectionTitle}
    ${taskFolderBar()}<div class="task-list-toolbar">
      ${taskSearch(true)}
      <div class="list-mode task-list-scope" role="group" aria-label="ขอบเขตงาน">${[['all', 'งานทั้งหมด'], ['own', 'ของฉัน'], ['involved', 'ส่วนร่วม']].map(([key, label]) => `<button type="button" data-list-scope="${key}" aria-pressed="${listScope === key}">${label}</button>`).join('')}</div>
      ${viewModes}${filterButton}
    </div>
    <div class="active-filters">${filters()}</div><div id="view"></div></section>`;
  }
  function taskBoardPage(parent: Task) {
    return `<div class="task-board-page">
    <header class="project-heading task-board-heading">
      <div class="task-board-identity"><span class="task-board-symbol" aria-hidden="true">${icon('columns-3', 22)}</span><div>
        <h1 id="task-page-title" tabindex="-1">${esc(parent.title)}</h1>
        ${waitingNotice(parent)}
        <div class="task-board-progress"></div>
      </div></div>
      <div class="heading-actions">
        ${canCreateOnBoard(parent) ? `<button type="button" class="primary" data-action="create" aria-haspopup="dialog">${icon('plus', 18)}เพิ่มการ์ด</button>` : ''}
        ${parent.canManageWorkAccess ? `<button type="button" class="secondary" data-action="work-access" aria-haspopup="dialog">${icon('users',16)}สมาชิกงาน</button>` : ''}
        ${parent.canInvite || parent.canShare ? `<button type="button" class="secondary" data-action="board-invite" aria-haspopup="dialog">${icon('user-round-plus', 16)}${parent.canInvite ? 'เชิญร่วมงาน' : parent.projectId ? 'แชร์โปรเจกต์' : 'เชิญเพื่อน'}</button>` : ''}
        <button type="button" class="secondary" data-action="task-board-details">${icon('clipboard-list', 15)}รายละเอียดงาน</button>
      </div>
    </header>
    <section class="tasks-section" aria-label="${subtaskView === 'board' ? 'บอร์ดงาน' : 'มุมมองการ์ด'}">
      <div class="viewbar subtask-viewbar">
        <div class="tabs" role="group" aria-label="เลือกมุมมองการ์ด">${subtaskTabs.map(([id, g, label]) => `<button type="button" data-view="${id}" class="view-tab ${subtaskView === id ? 'selected' : ''}" aria-pressed="${subtaskView === id}">${icon(g, 16)}${label}</button>`).join('')}</div>
        <div class="mt-board-tools" data-board-tools></div>
      </div><div class="form-help" role="status" data-board-move-status></div><div id="view"></div></section>
  </div>`;
  }
  function setTaskBoard(id: string | null) {
    if (id === taskBoardId) return false;
    taskBoardId = id;
    subtaskView = 'board';
    return true;
  }
  function taskInBoardRoute(task: Task) {
    if (task.boardOnly) return false;
    if (ui.page === 'project') return project()?.canOpenTasks !== false && !task.shared && task.projectId === ui.projectId && task.workspaceId === ui.workspaceId;
    if (ui.page === 'shared' && ui.projectId) return task.shared && task.projectId === ui.projectId;
    if (ui.page === 'shared' && task.shared) return true;
    return ['overview', 'tasks', 'mine', 'shared'].includes(ui.page)
      && !task.shared && state.workspaces.some(space => space.id === task.workspaceId);
  }
  function restoreTaskBoard() {
    if (ui.page === 'guide' || ui.page === 'projects') return setTaskBoard(null);
    const url = new URL(location.href);
    const id = readTaskBoardLink(url);
    const selected = id && state.tasks.find(task => task.id === id);
    const board = selected && taskInBoardRoute(selected) ? selected : null;
    if (!board && url.searchParams.has(taskBoardQuery)) {
      url.searchParams.delete(taskBoardQuery);
      if (selected?.boardOnly) url.searchParams.set('task',selected.id);
      else {
        url.searchParams.delete('task');
        closeTaskDialog();
        notify('ไม่พบบอร์ดงานนี้ หรือบัญชีนี้ไม่มีสิทธิ์เข้าถึง');
      }
      history.replaceState(history.state, '', url);
    }
    if (board && !board.shared) ui.workspaceId = board.workspaceId;
    return setTaskBoard(board ? board.id : null);
  }
  function pushTaskBoardUrl(id: string | null) {
    const url = new URL(location.href);
    if (id) url.searchParams.set(taskBoardQuery, id);
    else url.searchParams.delete(taskBoardQuery);
    url.searchParams.delete('task');
    history.pushState(history.state, '', url);
  }
  function openTaskBoard(id: string) {
    const task = state.tasks.find(task => task.id === id && taskInBoardRoute(task));
    if (!task || !setTaskBoard(id)) return;
    pushTaskBoardUrl(id);
    if (!task.shared && ui.workspaceId !== task.workspaceId) {
      ui.workspaceId = task.workspaceId;
      syncRouteUrl('replace');
    }
    render();
    window.scrollTo(0, 0);
    app.querySelector<HTMLElement>('#task-page-title')?.focus({ preventScroll: true });
  }
  function parentBoard() {
    const parent = state.tasks.find(task=>task.id === boardTask()?.parentId);
    const parentId = parent?.boardOnly ? parent.parentId : parent?.id;
    return parentId && state.tasks.find(task => task.id === parentId && taskInBoardRoute(task));
  }
  function closeTaskBoard() {
    const id = taskBoardId;
    if (!id) return;
    const parent = parentBoard();
    if (parent) { openTaskBoard(parent.id); return; }
    setTaskBoard(null);
    pushTaskBoardUrl(null);
    if (restoreSharedOverview(()=>focusBoardSource(id))) return;
    render();
    focusBoardSource(id);
  }
  function restoreSharedOverview(focus?: ()=>void) {
    if (ui.page !== 'shared' || ui.projectId || projectScope() !== null) return false;
    linkedWorkLocation = undefined;
    render();
    void loadPage().then(focus);
    return true;
  }
  function focusBoardSource(id: string | null) {
    const key = CSS.escape(id ?? '');
    const source = app.querySelector<HTMLElement>(`button:is([data-action="open"],[data-action="summary-task"])[data-id="${key}"], button[data-shared-task="${key}"]`);
    const heading = app.querySelector<HTMLElement>('#main h1');
    if (heading) heading.tabIndex = -1;
    (source ?? heading)?.focus({ preventScroll: true });
  }
  function quickCreateFocus() {
    const input = document.activeElement;
    if (!(input instanceof HTMLInputElement) || !app.contains(input) || !input.matches(quickCreateTitleSelector)) return;
    return {
      scope: input.closest<HTMLElement>('#view')?.dataset.quickCreateScope,
      columnId: input.form.dataset.columnId,
      start: input.selectionStart,
      end: input.selectionEnd,
      direction: input.selectionDirection,
    };
  }
  function quickCreateInput(container: HTMLElement, columnId?:string) {
    return Array.from(container.querySelectorAll<HTMLInputElement>(quickCreateTitleSelector))
      .find(input => input.form.dataset.columnId === columnId);
  }
  function boardScrollPosition() {
    const board = app.querySelector<HTMLElement>('.mt-subtask-board');
    return board ? {scope:board.closest<HTMLElement>('#view')?.dataset.quickCreateScope,left:board.scrollLeft} : undefined;
  }
  function drawView(focus = quickCreateFocus(), boardScroll = boardScrollPosition()) {
    const target = document.getElementById('view');
    if (!target) return;
    const scope = target.dataset.quickCreateScope = quickCreateKey();
    function renderTaskView(context: ViewContext) {
      renderViews(target, context);
      syncQuickCreateRecovery();
      const board = target.querySelector<HTMLElement>('.mt-subtask-board');
      if (board && boardScroll?.scope === scope) board.scrollLeft = boardScroll.left;
      if (focus?.scope !== scope) return;
      const input = quickCreateInput(target, focus.columnId);
      if (!input) return;
      setBoardQuickCreateOpen(input.form,true);
      input.focus({preventScroll:true});
      input.setSelectionRange(focus.start,focus.end,focus.direction ?? 'none');
    }
    const parent = boardTask();
    if (parent) {
      drawBoardMoveStatus(parent.id);
      const board = parent.board ?? {};
      const columns = taskBoardColumnIds(board);
      // A task board also contains direct children saved before boardOnly was introduced.
      let tasks = state.tasks.filter(task => task.parentId === parent.id);
      for (const move of boardMoves) {
        if (move.parentId === parent.id && move.userId === state.user.id) tasks = previewBoardMove(tasks, state.tasks, columns, move);
      }
      const completionCard = tasks.length ? undefined : {
        task:parent, status:emptyTaskBoardStatus(parent), pending:movingEmptyBoards.has(parent.id),
        targets:taskBoardStatuses.filter(status => columns.includes(status) && canMoveBoardTask(parent,status)),
        move:(status:TaskBoardStatus) => { void moveEmptyBoard(parent,status); },
      };
      const boardStatus = completionCard?.status ?? parent.status;
      const total = tasks.length || 1;
      const done = completionCard ? Number(boardStatus === 'done') : tasks.filter(task => task.status === 'done').length;
      const progress = `<span>การ์ดเสร็จแล้ว ${done}/${total}</span><progress aria-label="การ์ดที่เสร็จแล้ว" value="${done}" max="${total}"></progress>`;
      app.querySelector('.task-board-progress').innerHTML = taskCardId(parent.id,parent.taskKey)
        + `<span>สถานะงาน · ${esc(statusLabel[boardStatus])}</span>` + progress;
      const ids = new Set(tasks.map(task => task.id));
      const grandchildren = state.tasks.filter(task => task.parentId && ids.has(task.parentId));
      const canManageStructure = canManageBoardStructure(parent);
      const canMoveCards = canMoveCardsOnBoard(parent,state);
      renderTaskView({
        view: subtaskView, listMode: ui.listMode, tasks, allTasks: [...tasks, ...grandchildren], projects: state.projects,
        people: state.people, workspaces: state.workspaces, showProject: false, showWorkspace: false, defaultPlan: parent,
        canCreate: canCreateOnBoard(parent), taskBoard: board,
        completionCard,
        boardTools: app.querySelector<HTMLElement>('[data-board-tools]'),
        onRenameBoardColumn: canManageStructure ? id => showDialog('task-board-column-rename', id) : undefined,
        onDeleteBoardColumn: canManageStructure ? id => showDialog('task-board-column-delete', id) : undefined,
        onMoveBoardCard: canMoveCards ? id => showDialog('task-board-card-move', id) : undefined,
        onDeleteTask: id => showDialog('task-delete', id),
        onMoveBoardColumnCards: canManageStructure || parent.canManageBoardCards ? columnId => showDialog('task-board-column-move', columnId) : undefined,
        onBoardChange: canManageStructure ? change => changeTaskBoard(parent.id, change) : undefined,
        onPlaceBoardCard: canMoveCards ? move => placeBoardCard(parent.id, move) : undefined,
        onBoardDragEnd: finishBoardDrag, notify,
        onOpen: id => openTask(taskContext, id),
        onDetails: id => openTask(taskContext, id),
        saveDestination: parent.shared ? 'งานที่แชร์กับฉัน' : state.workspaces.find(space=>space.id === parent.workspaceId)?.name,
        onMoveMainCard: moveMainCard, onCreate: createTask, onQuickCreate: quickCreateTask, quickCreateDraft, onQuickCreateDraft: storeQuickCreateDraft
      });
      return;
    }
    const scoped = scopeTasks(), q = ui.query.trim().toLocaleLowerCase('th');
    const mine = ui.page === 'mine';
    const inProject = ui.page === 'project';
    const allTasks = inProject ? state.tasks.filter(t => t.workspaceId === ui.workspaceId && t.projectId === ui.projectId) : mine ? workspaceTasks() : scoped;
    let projectBoardProgress: ViewContext['projectBoardProgress'];
    if (inProject) {
      projectBoardProgress = projectTaskBoardProgress(allTasks);
      const done = [...projectBoardProgress.values()].filter(progress => progress.status === 'done').length;
      const total = projectBoardProgress.size;
      const percent = total ? Math.floor(100 * done / total) : 0;
      const summary = app.querySelector('.project-completion');
      if (summary) summary.innerHTML = `<span>เสร็จ ${done} จาก ${total} งาน</span><strong>${percent}%</strong>
        ${total ? `<progress aria-label="งานในโปรเจกต์ที่เสร็จแล้ว" value="${done}" max="${total}"></progress>` : ''}`;
    }
    const viewTasks = mine && ui.metric ? leafTasks(scoped) : scoped;
    const showProject = ui.page === 'tasks';
    const matchesSelectedMetric = mine ? matchesMetric : matchesOverviewMetric;
    const teamFolders = projectTaskFolders();
    const tasks = viewTasks.filter(t => {
      const status = projectBoardProgress?.get(t.id)?.status ?? t.status;
      if (ui.status && status !== ui.status || ui.priority && t.priority !== ui.priority || ui.metric && !matchesSelectedMetric(t, ui.metric)) return false;
      if (listScope === 'own' && t.creatorId !== state.user.id) return false;
      if (listScope === 'involved' && (t.creatorId === state.user.id || !t.assigneeIds.includes(state.user.id))) return false;
      if (activeTaskFolder && (teamFolders ? t.projectFolderId : state.taskFolderIds?.[t.id]) !== activeTaskFolder) return false;
      if (!q) return true;
      const projectName = ui.page === 'project' ? undefined : state.projects.find(p => p.id === t.projectId)?.name;
      return [t.taskKey, t.title, t.description, projectName, ...[...t.assigneeIds, ...(t.guestAssigneeIds ?? [])].map(id => state.people.find(p => p.id === id)?.name)].some(s => s?.toLocaleLowerCase('th').includes(q));
    });
    const defaultPlan: Plan = (ui.page === 'project' && project()) || { workflow: 'normal', requiresTest: false };
    renderTaskView({
      view: 'list', listMode: ui.listMode, tasks, allTasks, projectBoardProgress, projects: state.projects, people: state.people,
      flatList: !mine && ui.metric === 'doing',
      showSubtasks: inProject,
      onDetails: id => openTask(taskContext, id),
      workspaces: state.workspaces, showProject, showWorkspace: mine, defaultPlan, canCreate: !mine && project()?.canCreateTask !== false, notify,
      onOpen: taskContext.onOpenBoard,
      onMoveToFolder: !teamFolders || project()?.canCreateTask && teamFolders.length
        ? id => showDialog('task-folder-move', id) : undefined,
      onMoveToProject: id => showDialog('task-project-move', id),
      onCopyTeamPlan: id => showDialog('task-plan-copy', id),
      onDeleteTask: id => showDialog('task-delete', id),
      folderNames: new Map((teamFolders ?? state.taskFolders ?? []).map(folder => [folder.id, folder.name])),
      taskFolderIds: teamFolders ? undefined : state.taskFolderIds,
      saveDestination: workspace().name, onMoveMainCard: moveMainCard, onCreate: createTask,
      onQuickCreate: quickCreateTask, quickCreateDraft, onQuickCreateDraft: storeQuickCreateDraft
    });
  }
  async function loadJoinPreview(invite: ShareInvite) {
    const accountId = state.user.id;
    const preview: NonNullable<typeof joinPreview> = {invite,accountId};
    joinPreview = preview;
    try {
      preview.details = await apiForAccount(accountId)<{title:string;role:CollaborationRole}>('/api/project-join-code/preview','POST',{token:invite.token});
    } catch (error) {
      if (joinPreview !== preview || shareInvite !== invite || state.user.id !== accountId) return;
      if (invitationAccountChanged(error)) { await recoverAccount(accountId); return; }
      preview.error = error.message;
      preview.retry = !error.status || error.status >= 500;
    }
    if (joinPreview === preview && shareInvite === invite && state.user.id === accountId) {
      const host = app.querySelector<HTMLElement>('[data-invite-prompt]');
      if (host) host.innerHTML = invitePrompt();
    }
  }
  function invitePrompt() {
    if (!shareInvite) return '';
    if (!shareInvite.token && reportedInvalidInvite !== shareInvite) {
      reportedInvalidInvite = shareInvite;
      notify('ลิงก์คำเชิญนี้ไม่ถูกต้อง');
    }
    const joining = shareInvite.kind === 'project-join';
    if (joining && shareInvite.token && (joinPreview?.invite !== shareInvite || joinPreview.accountId !== state.user.id)) void loadJoinPreview(shareInvite);
    const details = joining ? joinPreview?.details : undefined;
    const title = joining ? 'คำเชิญเข้าร่วมโปรเจกต์' : `คำเชิญเข้าถึง${shareInvite.kind === 'project' ? 'โปรเจกต์' : 'งาน'}`;
    const joinStatus = details ? `<p><b>${esc(details.title)}</b> · ${esc(roleLabel(details.role,'project'))}</p>`
      : joinPreview?.error ? `<p role="alert">${esc(joinPreview.error)}</p>` : contentSkeleton('กำลังโหลดรายละเอียดคำเชิญ…','text');
    return `<section class="invite-prompt" aria-labelledby="share-invite-title"><div><h2 id="share-invite-title">${title}</h2>
    ${joining && shareInvite.token ? joinStatus : ''}
    <p class="form-help">คุณเข้าสู่ระบบด้วย ${esc(state.user.email)}${joining ? '' : ' โปรดใช้อีเมลเดียวกับที่ได้รับคำเชิญ'}</p></div>
    <div class="invite-actions">${!shareInvite.token ? '' : `${!joining || details ? `<button class="primary" data-action="invite-accept"${acceptingInvite ? ' disabled data-button-loading aria-busy="true" aria-label="กำลังรับคำเชิญ…"' : ''}>${icon('check', 16)}รับคำเชิญ</button>` : ''}
    ${joining && joinPreview?.retry ? '<button class="secondary" data-action="invite-preview-retry">ลองโหลดรายละเอียดอีกครั้ง</button>' : ''}
    <button class="secondary" data-action="invite-switch"${acceptingInvite ? ' disabled' : ''}>เปลี่ยนบัญชี</button>`}
    <button class="text-btn" data-action="invite-dismiss"${acceptingInvite ? ' disabled' : ''}>ปิดคำเชิญ</button></div></section>`;
  }
  function sharedTasks() {
    const query = ui.query.trim().toLocaleLowerCase('th');
    const selected = sharedProject();
    const shared = state.tasks.filter(task => task.shared && !task.boardOnly && task.projectId === (selected?.id ?? null));
    const names = new Map(shared.map(task => [task.id, task.title]));
    const items = shared.filter(task => query
      ? [task.taskKey, task.title, task.description].some(text => text?.toLocaleLowerCase('th').includes(query))
      : selected || !task.parentId);
    return `<div class="utility-list" aria-label="รายการงานที่แชร์">${items.length ? items.map(task => {
      const parent = names.get(task.parentId);
      return `<div class="shared-task-entry"><button type="button" class="utility-row shared-task-row" data-shared-task="${esc(task.id)}">
      <span class="utility-icon upcoming">${icon(task.canEdit ? 'pencil' : 'eye', 18)}</span>
      <span class="row-text">${taskCardId(task.id,task.taskKey)}<b>${esc(task.title)}</b><small>${esc([parent, statusLabel[task.status], task.dueDate ? 'ครบกำหนด ' + dateLabel(task.dueDate) : ''].filter(Boolean).join(' · '))}</small></span>
      <span class="shared-task-role">${task.assigneeIds.includes(state.user.id) ? 'รับผิดชอบ' : task.canEdit ? 'แก้ไขได้' : 'ดูได้'}</span>${icon('chevron-right', 16)}</button>${copyTaskLinkButton(task.id)}</div>`;
    }).join('') : `<div class="empty-panel"><span>${icon(query ? 'search' : 'user-round-plus', 25)}</span>
      <h2>${query ? 'ไม่พบงานที่ค้นหา' : selected ? 'โปรเจกต์นี้ยังไม่มีงาน' : 'ยังไม่มีงานที่แชร์กับคุณ'}</h2></div>`}</div>`;
  }
  function sharedPageContent() {
    const selected = sharedProject();
    const cover = selected && entityImageSrc('projects', selected.id, selected.imageUrl);
    if (selected) return `<button type="button" class="secondary task-board-back" data-page="shared">${icon('arrow-left', 15)}${sharedPage}</button>
    <header class="project-heading"><div class="project-identity"><span class="project-symbol" style="--project:${projectColor(selected.color)}" aria-hidden="true">${cover ? `<img src="${esc(cover)}" alt="">` : icon('folder', 22)}</span>
    <div><h1 id="task-page-title" tabindex="-1">${esc(selected.name)}</h1></div></div>
    <div class="heading-actions">
      ${selected.advisor ? `<button type="button" class="primary" data-action="advisor-task">${icon('plus', 18)}สร้างงาน</button>` : ''}
      ${selected.responsible ? '<button type="button" class="secondary" data-action="withdraw-project-responsibility">ยกเลิกการรับผิดชอบโปรเจกต์</button>' : ''}
    </div></header>
    <div data-shared-list>${sharedTasks()}</div>`;
    const projects = (state.sharedProjects ?? []).map(p => `<a class="utility-row shared-project-row" href="${workspaceRoutePath('shared', p.id)}" data-shared-project="${esc(p.id)}">
      <span class="project-symbol" style="--project:${projectColor(p.color)}" aria-hidden="true">${icon('folder', 18)}</span><span class="row-text"><b>${esc(p.name)}</b><small>${p.responsible ? 'รับผิดชอบ' : p.advisor ? 'ที่ปรึกษา' : p.canEdit || state.tasks.some(task => task.projectId === p.id && task.canEdit) ? 'ร่วมงานได้' : 'ดูได้'}</small></span>${icon('chevron-right', 16)}</a>`).join('');
    return `<div class="heading basic"><div><h1>${sharedPage}</h1><p>เปิดโปรเจกต์และงานที่ได้รับสิทธิ์</p></div></div>${workSections()}
    <div data-invite-prompt>${invitePrompt()}</div>
    <div data-collaboration-queue>${renderCollaborationQueue(collaborationQueue, collaborationError, linkedCollaboration, linkedCollaboration !== loadedCollaborationLink)}</div>
    <div data-legacy-invites>${renderLegacyInvites()}</div>
    ${projects ? `<section class="shared-invitations"><h2>โปรเจกต์ที่แชร์กับคุณ</h2><div class="utility-list">${projects}</div></section>` : ''}
    <div data-shared-list${projects && !state.tasks.some(task => task.shared && !task.projectId) ? ' hidden' : ''}>${sharedTasks()}</div>`;
  }
  function renderLegacyInvites() {
    const invites = [...legacyProjectInvites().map(invite => ({ ...invite, kind: 'project' })),
      ...legacyTaskInvites().map(invite => ({ ...invite, kind: 'task' }))];
    const invitations = invites.map(invite => `<div class="utility-row">
    <span class="utility-icon upcoming">${icon('user-round-plus', 18)}</span><span class="row-text"><b>${esc(invite.title)}</b><small>${invite.kind === 'project' ? 'โปรเจกต์ · ดูได้' : invite.role === 'edit' ? 'แก้ไขได้' : 'ดูได้'}</small></span>
    <button type="button" class="secondary" data-account-invite="${esc(invite.id)}" data-invite-kind="${invite.kind}">รับคำเชิญ</button></div>`).join('');
    return invitations ? `<section class="shared-invitations"><h2>คำเชิญแชร์ที่รอการตอบรับ</h2><div class="utility-list">${invitations}</div></section>` : '';
  }
  function focusLinkedCollaboration() {
    if (!linkedCollaboration || linkedCollaboration === focusedCollaboration) return;
    const row = app.querySelector<HTMLElement>('[data-linked-invitation]');
    if (!row) return;
    row.focus();
    focusedCollaboration = linkedCollaboration;
  }
  function updateCollaborationQueue() {
    updateNotificationBadge();
    drawInboxInvitations();
    const holder = app.querySelector<HTMLElement>('[data-collaboration-queue]');
    if (holder) {
      const expanded = ['collaboration-sent', 'collaboration-review'].filter(name => holder.querySelector<HTMLDetailsElement>(`details.${name}`)?.open);
      const focused = holder.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : undefined;
      holder.innerHTML = renderCollaborationQueue(collaborationQueue, collaborationError, linkedCollaboration, linkedCollaboration !== loadedCollaborationLink);
      for (const name of expanded) holder.querySelector<HTMLDetailsElement>(`details.${name}`)?.setAttribute('open', '');
      if (focused?.invitationId) {
        const entryButton = [...holder.querySelectorAll<HTMLButtonElement>('[data-invitation-id]')].find(button =>
          button.dataset.invitationId === focused.invitationId && button.dataset.collaborationAction === focused.collaborationAction);
        (entryButton ?? holder.querySelector<HTMLElement>('#collaboration-received'))?.focus({ preventScroll: true });
      }
      focusLinkedCollaboration();
    }
    const legacy = app.querySelector<HTMLElement>('[data-legacy-invites]');
    if (legacy) {
      const focused = legacy.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.accountInvite : undefined;
      legacy.innerHTML = renderLegacyInvites();
      if (focused) legacy.querySelector<HTMLElement>(`[data-account-invite="${CSS.escape(focused)}"]`)?.focus({ preventScroll:true });
    }
    const count = sharedCount();
    for (const badge of app.querySelectorAll<HTMLElement>('[data-collaboration-count]')) {
      badge.textContent = String(count);
      badge.hidden = !count;
      if (count) badge.parentElement.setAttribute('aria-description',collaborationBadgeLabel(count));
      else badge.parentElement.removeAttribute('aria-description');
    }
  }
  function resetInvitations() {
    invitationSession.abort();
    invitationSession = new AbortController();
    changingInvitations.clear();
    invitationReasonDrafts.clear();
    acceptingInvite = false;
    collaborationQueue = null;
    loadedCollaborationLink = null;
    focusedCollaboration = null;
    collaborationError = false;
    collaborationLoading = false;
    collaborationVersion++;
  }

  function invitationAccountChanged(error:unknown) {
    return error instanceof ApiError && (error.status === 401 || error.code === expectedAccountConflictCode);
  }

  async function recoverAccount(accountId:string) {
    if (state?.user.id !== accountId || reloadingAccount || lifetime.signal.aborted) return;
    reloadingAccount = true;
    accountContextInvalid = true;
    resetInvitations();
    closeShareDialog();
    closeMcpDialog();
    closeDialog();
    closeImport?.();
    closeThemeEditor?.();
    profilePage?.dispose();
    profilePage = undefined;
    syncTaskAccess(null);
    clearNotices();
    render();
    try {
      await refresh(false,undefined,true);
      if (!accountContextInvalid && state?.user.id !== accountId) notify('บัญชีที่เปิดอยู่ในแท็บนี้เปลี่ยนแล้ว กรุณาเปิดรายการอีกครั้ง');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) await loginPage();
    } finally {
      reloadingAccount = false;
      if (accountContextInvalid) render();
    }
  }

  async function loadCollaborations(urgent = false) {
    if (!state || accountContextInvalid || state.user.demo || lifetime.signal.aborted || collaborationLoading && !urgent) return;
    const accountId = state.user.id;
    const lookup = linkedCollaboration;
    const version = ++collaborationVersion;
    collaborationLoading = true;
    try {
      const params = new URLSearchParams({includeLegacy:'1',includeAccount:'1'});
      if (lookup) params.set(collaborationQuery,lookup);
      const response = await fetch(`${collaborationEndpoint}?${params}`, {
        credentials:'same-origin', headers:{[expectedAccountHeader]:accountId}, signal:lifetime.signal,
        priority:urgent || ui.page === 'shared' ? 'auto' : 'low',
      });
      const {accountId:owner,...queue} = await apiJson<CollaborationQueue & {accountId:string}>(response);
      if (lifetime.signal.aborted || state?.user.id !== accountId || version !== collaborationVersion || lookup !== linkedCollaboration) return;
      if (owner !== accountId) { if (owner) await recoverAccount(accountId); return; }
      if (invitationReasonDrafts.size) {
        const actions = new Set([...queue.received,...queue.review,...queue.sent].flatMap(invite=>invite.actions.map(action=>`${invite.id}:${action}`)));
        for (const key of invitationReasonDrafts.keys()) if (!actions.has(key)) invitationReasonDrafts.delete(key);
      }
      const linkChanged = loadedCollaborationLink !== lookup;
      loadedCollaborationLink = lookup;
      if (collaborationError || linkChanged || JSON.stringify(collaborationQueue) !== JSON.stringify(queue)) {
        collaborationQueue = queue;
        collaborationError = false;
        updateCollaborationQueue();
      }
    } catch (error) {
      if (invitationAccountChanged(error) && version === collaborationVersion) {
        await recoverAccount(accountId);
        return;
      }
      if (!lifetime.signal.aborted && state?.user.id === accountId && version === collaborationVersion && lookup === linkedCollaboration && (!collaborationQueue || urgent || loadedCollaborationLink !== lookup)) {
        collaborationError = true;
        updateCollaborationQueue();
      }
    } finally { if (version === collaborationVersion) collaborationLoading = false; }
  }
  async function updateCollaborationInvite(button: HTMLButtonElement) {
    const { invitationId, collaborationAction } = button.dataset;
    const action = collaborationAction as InvitationAction;
    const invite = collaborationQueue && [...collaborationQueue.received, ...collaborationQueue.review, ...collaborationQueue.sent]
      .find(item => item.id === invitationId && item.actions.includes(action));
    if (!invite || changingInvitations.has(invite.id)) return;
    const accountId = state.user.id;
    const request = apiForAccount(accountId);
    const signal = invitationSession.signal;
    const currentActor = () => !signal.aborted && state?.user.id === accountId;
    const reasonKey = `${invite.id}:${action}`;
    let reason = '';
    changingInvitations.add(invite.id);
    try {
      const confirmed = await confirmInvitationAction(invite,action,invitationReasonDrafts.get(reasonKey),signal);
      if (!currentActor() || ui.page !== 'shared') return;
      if (confirmed === null) { invitationReasonDrafts.delete(reasonKey); return; }
      reason = confirmed;
      if (!button.isConnected) throw new ApiError('สถานะคำเชิญเปลี่ยนแล้ว กรุณาตรวจรายการล่าสุดก่อนดำเนินการอีกครั้ง',409,collaborationStatusChangedCode);
      setButtonLoading(button, true);
      const update = { action, reason, expectedStatus:invite.status, ...(action === 'resend' ? {
        emailAttemptId: invite.emailAttemptId ?? null, confirmUnconfirmed: invite.deliveryUnconfirmed === true,
      } : {}) };
      const feedback = await request<CollaborationEmailFeedback>(`${collaborationEndpoint}/${encodeURIComponent(invite.id)}`, 'PATCH', update);
      if (!currentActor()) return;
      invitationReasonDrafts.delete(reasonKey);
      await loadCollaborations(true);
      if (!currentActor()) return;
      if (action === 'accept' || action === 'revoke') {
        try { await refresh(); }
        catch { if (currentActor()) notify('บันทึกคำตอบแล้ว แต่ยังโหลดสิทธิ์ล่าสุดไม่ได้ กรุณารีเฟรช'); return; }
      }
      if (!currentActor()) return;
      if (action === 'accept') openCollaborationTarget(invite);
      notify(invitationEmailMessage(feedback) || (action === 'accept' ? 'ตอบรับคำเชิญแล้ว' : 'บันทึกสถานะคำเชิญแล้ว'));
    } catch (error) {
      if (!currentActor()) return;
      if (invitationAccountChanged(error)) { await recoverAccount(accountId); return; }
      if (!(error instanceof ApiError) || error.code !== collaborationStatusChangedCode) throw error;
      if (reason) invitationReasonDrafts.set(reasonKey,reason);
      await loadCollaborations(true);
      if (!currentActor() || ui.page !== 'shared') return;
      notify(collaborationError ? 'สถานะคำเชิญเปลี่ยนแล้ว โหลดรายการล่าสุดไม่ได้ กรุณากดลองอีกครั้ง' : error.message);
    } finally {
      if (!signal.aborted) changingInvitations.delete(invite.id);
      setButtonLoading(button, false);
    }
  }
  function openCollaborationTarget(invite: CollaborationEntry) {
    const member = state.workspaces.some(workspace => workspace.id === invite.workspaceId);
    if (invite.scopeType === 'team') { if (member) switchWorkspace(invite.workspaceId); return; }
    if (invite.scopeType === 'project') {
      if (member && state.projects.some(item => item.id === invite.scopeId)) {
        ui.workspaceId = invite.workspaceId;
        navigate('project', invite.scopeId);
      } else openRedeemedShare({ projectId: invite.scopeId });
      return;
    }
    const task = state.tasks.find(item => item.id === invite.scopeId);
    if (!task) { void openSharedWorkLink('task',invite.scopeId); return; }
    if (member && !task.shared && ui.workspaceId !== task.workspaceId) switchWorkspace(task.workspaceId);
    openTask(taskContext, task.id);
  }
  async function openSharedWorkLink(key: 'task' | typeof taskBoardQuery, taskId: string) {
    const url = new URL(workspaceRoutePath('shared'),location.origin);
    url.searchParams.set(key,taskId);
    history.pushState(history.state,'',url);
    await navigate('shared',null,'','none');
    if (key === 'task' && location.href === url.href && !scopeError) await openLinkedTask();
  }
  async function openSharedBoard(taskId: string) {
    if (ui.page === 'shared' && !ui.projectId && stateScope === projectScope() && state.tasks.some(task=>task.id === taskId)) {
      openTaskBoard(taskId);
    } else await openSharedWorkLink(taskBoardQuery,taskId);
  }
  async function redeemShare(accountId:string, kind: ShareInvite['kind'], input: { token: string } | { inviteId: string }) {
    const path = kind === 'project-join' ? '/api/project-join-code/accept' : `/api/${kind}-shares/accept`;
    return apiForAccount(accountId)<{ taskId?: string; projectId?: string }>(path, 'POST', input);
  }
  function openRedeemedShare(result: { taskId?: string; projectId?: string }) {
    if (result.projectId && state.sharedProjects?.some(p => p.id === result.projectId)) {
      navigate('shared', result.projectId);
    } else if (result.taskId) openSharedBoard(result.taskId);
  }
  async function acceptShareInvite() {
    const invite = shareInvite;
    if (!invite?.token || acceptingInvite || state.user.demo || invite.kind === 'project-join' && !joinPreview?.details) return;
    const accountId = state.user.id;
    const signal = invitationSession.signal;
    const currentActor = () => !signal.aborted && state?.user.id === accountId;
    const updatePrompt = () => {
      const host = app.querySelector<HTMLElement>('[data-invite-prompt]');
      if (host) host.innerHTML = invitePrompt();
    };
    acceptingInvite = true;
    updatePrompt();
    try {
      const result = await redeemShare(accountId, invite.kind, { token: invite.token });
      if (shareInvite !== invite || !currentActor()) return;
      shareInvite = null;
      updatePrompt();
      try {
        await refresh();
      } catch (error) {
        if (currentActor()) notify('รับคำเชิญแล้ว แต่โหลดรายการงานไม่ได้ กรุณาลองรีเฟรช');
        return;
      }
      if (!currentActor()) return;
      if (invite.kind === 'project-join' && state.projects.some(project => project.id === result.projectId)) {
        await navigate('project',result.projectId);
      } else openRedeemedShare(result);
      notify('รับคำเชิญแล้ว');
    } catch (error) {
      if (shareInvite !== invite || !currentActor()) return;
      if (invitationAccountChanged(error)) { await recoverAccount(accountId); return; }
      notify(error.message);
    } finally {
      if (!signal.aborted) { acceptingInvite = false; if (state) updatePrompt(); }
    }
  }
  function taskDefaults() {
    const parent = boardTask();
    if (parent) return { parentId: parent.id, projectId: parent.projectId, workspaceId: parent.workspaceId, boardOnly: true as const };
    return {
      ...(ui.page === 'project' ? { projectId: ui.projectId } : {}),
      ...(ui.page === 'mine' ? { assigneeIds: [state.user.id] } : {}),
      ...(activeTaskFolder ? activeProjectFolder() ? {projectFolderId:activeTaskFolder} : {folderId:activeTaskFolder} : {}),
    };
  }
  function createTask(initial = {}) {
    openTask(taskContext, null, { ...taskDefaults(), ...initial });
  }
  function quickCreateScope(columnId?:string):QuickCreateScope {
    const parent = boardTask();
    return {workspaceId:parent?.workspaceId || ui.workspaceId,projectId:parent ? parent.projectId ?? null : ui.page === 'project' ? ui.projectId : null,
      parentId:parent?.id ?? null,folderId:parent || activeProjectFolder() ? null : activeTaskFolder, page:ui.page,columnId:columnId ?? null};
  }
  function quickCreateKey(columnId?:string) {
    return quickCreateDraftKey(state.user.id,quickCreateScope(columnId));
  }
  function loadQuickCreateDrafts() {
    if (!state || quickCreateAccountId === state.user.id) return;
    quickCreateDrafts.clear();
    quickCreateAccountId = state.user.id;
    for (const draft of readQuickCreateDrafts(quickCreateAccountId)) {
      quickCreateDrafts.set(quickCreateDraftKey(quickCreateAccountId,draft.scope),draft);
    }
  }
  function persistQuickCreate(entry:QuickCreateEntry) {
    const {scope,title,pending} = entry;
    writeQuickCreateDraft(state.user.id,scope,{scope,title,pending});
  }
  function forgetQuickCreate(key:string, entry:QuickCreateEntry) {
    if (quickCreateDrafts.get(key) !== entry) return;
    quickCreateDrafts.delete(key);
    writeQuickCreateDraft(state.user.id,entry.scope);
  }
  function quickCreateExpired(pending:QuickCreatePayload) {
    return Date.now() - pending.quickCreateAt >= quickCreateRequestLifetime;
  }
  function quickCreateDraft(columnId?:string) {
    const draft = quickCreateDrafts.get(quickCreateKey(columnId));
    if (!draft) return;
    return {title:draft.title,saving:Boolean(draft.saving),pending:Boolean(draft.pending),
      expired:Boolean(draft.pending && quickCreateExpired(draft.pending))};
  }
  function storeQuickCreateDraft(title:string, columnId?:string) {
    const key = quickCreateKey(columnId);
    const draft = quickCreateDrafts.get(key) ?? {scope:quickCreateScope(columnId),title};
    if (draft.saving || draft.pending) return draft;
    draft.title = title;
    if (title) {
      quickCreateDrafts.set(key,draft);
      persistQuickCreate(draft);
    } else forgetQuickCreate(key,draft);
    return draft;
  }
  function quickCreateOwnership(accountId:string) {
    return !lifetime.signal.aborted && !accountContextInvalid && state?.user.id === accountId;
  }
  function quickCreateReplacement() {
    const target = document.getElementById('view');
    if (!target) return;
    return Array.from(target.querySelectorAll<HTMLInputElement>(quickCreateTitleSelector)).find(input =>
      !input.readOnly && !input.value && !quickCreateDrafts.has(quickCreateKey(input.form.dataset.columnId)));
  }
  function quickCreateRecoveryEntries() {
    const scope = quickCreateScope();
    const parent = boardTask();
    const lanes = parent ? taskBoardColumnIds(parent.board ?? {}) : [];
    return [...quickCreateDrafts].filter(([,entry]) => entry.scope.workspaceId === scope.workspaceId &&
      (entry.pending || parent && parent.id === entry.scope.parentId &&
        (entry.scope.projectId !== scope.projectId || !lanes.includes(entry.scope.columnId ?? 'todo'))));
  }
  function syncQuickCreateRecovery() {
    const holder = app.querySelector<HTMLElement>('[data-quick-create-recovery]');
    if (!holder || !state || accountContextInvalid) return;
    const scope = quickCreateScope();
    const replacement = quickCreateReplacement();
    const focused = document.activeElement instanceof HTMLButtonElement && holder.contains(document.activeElement) ? document.activeElement.dataset : undefined;
    holder.innerHTML = quickCreateRecoveryEntries().map(([key,entry]) => {
      const sameBoard = entry.scope.parentId === scope.parentId && entry.scope.projectId === scope.projectId;
      const status = entry.status ?? (entry.pending ? 'รอตรวจผลการสร้างงานด่วน' : 'ตำแหน่งเดิมใช้ไม่ได้แล้ว');
      const action = (kind:string,label:string) => `<button type="button" class="secondary" data-action="quick-create-${kind}" data-key="${esc(key)}"${entry.saving ? ' disabled' : ''}>${label}</button>`;
      return `<div class="quick-create-recovery-row">
        <div>${sameBoard || !entry.pending ? `<strong>${esc(entry.title)}</strong>` : ''}<p class="form-help" role="status">${esc(status)}</p></div>
        <div class="quick-create-recovery-actions">${entry.pending ? action('check','ตรวจผล')
          : replacement ? action('relocate','ใช้ชื่อในตำแหน่งใหม่') : ''}${action('dismiss','นำออกจากรายการ')}</div>
      </div>`;
    }).join('');
    if (focused) Array.from(holder.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      .find(button => button.dataset.action === focused.action && button.dataset.key === focused.key)?.focus({preventScroll:true});
  }
  async function checkQuickCreate(key:string,entry:QuickCreateEntry) {
    const attempt = entry.pending;
    if (!attempt || entry.saving) return;
    const accountId = state.user.id;
    const request = apiForAccount(accountId);
    entry.saving = true;
    entry.status = 'กำลังตรวจผลการสร้างงาน…';
    syncQuickCreateRecovery();
    try {
      const result = await request<{accountId:string;saved:boolean}>(`/api/tasks/creation-receipts/${encodeURIComponent(attempt.requestId)}`);
      if (!quickCreateOwnership(accountId) || quickCreateDrafts.get(key) !== entry) return;
      if (result.accountId !== accountId) { await recoverAccount(accountId); return; }
      if (!result.saved) {
        entry.status = quickCreateExpired(attempt) ? 'ไม่พบหลักฐานในช่วงที่เก็บผล กรุณาตรวจรายการงานล่าสุด'
          : 'ยังไม่พบผลการสร้างงาน คุณสามารถตรวจอีกครั้งได้';
        return;
      }
      forgetQuickCreate(key,entry);
      if (await refresh().then(()=>true,()=>false)) {
        if (quickCreateOwnership(accountId)) notify('ตรวจพบว่าสร้างงานแล้ว');
      } else if (quickCreateOwnership(accountId)) notify('ตรวจพบว่าสร้างงานแล้ว แต่โหลดรายการล่าสุดไม่ได้');
    } catch (error) {
      if (!quickCreateOwnership(accountId)) return;
      if (error instanceof ApiError && (error.code === expectedAccountConflictCode || error.status === 401)) await recoverAccount(accountId);
      else entry.status = 'ตรวจผลการสร้างงานไม่ได้ กรุณาลองอีกครั้ง';
    } finally {
      entry.saving = false;
      if (quickCreateOwnership(accountId)) {
        drawView();
        syncQuickCreateRecovery();
        if (document.activeElement === document.body && quickCreateDrafts.get(key) === entry) {
          Array.from(app.querySelectorAll<HTMLButtonElement>('[data-action="quick-create-check"]')).find(button=>button.dataset.key === key)?.focus({preventScroll:true});
        }
      }
    }
  }
  async function quickCreateTask(title: string, boardColumn?: string) {
    const key = quickCreateKey(boardColumn);
    const accountId = state.user.id;
    const currentAccount = () => quickCreateOwnership(accountId);
    const draft = storeQuickCreateDraft(title,boardColumn);
    if (draft.saving || draft.pending && quickCreateExpired(draft.pending)) return;
    draft.saving = true;
    const parent = boardTask(), scope = draft.scope;
    const subject = parent ? 'การ์ด' : 'งาน';
    const request = apiForAccount(accountId);
    try {
      await withLoading(`กำลังสร้าง${subject}…`, async () => {
        if (!draft.pending) {
          let quickCreateParentScope:string | undefined;
          if (parent?.shared) {
            const result = await request<{accountId:string;draftScope:string}>(`/api/tasks/${encodeURIComponent(parent.id)}?includeDraftContext=1`);
            if (!currentAccount() || key !== quickCreateKey(boardColumn)) return;
            if (result.accountId !== accountId) { await recoverAccount(accountId); return; }
            if (!result.draftScope) throw new Error('ตรวจจุดบันทึกงานไม่ได้ กรุณาลองอีกครั้ง');
            quickCreateParentScope = result.draftScope;
          }
          draft.pending = {title,workspaceId:parent?.shared ? '' : scope.workspaceId,projectId:parent?.shared ? null : scope.projectId,parentId:scope.parentId,
            boardColumn:parent ? boardColumn ?? 'todo' : null,requestId:createRequestId(),quickCreateAt:Date.now(),
            ...(parent ? {boardOnly:true as const} : {}),
            ...(quickCreateParentScope ? {quickCreateParentScope} : {}),
            ...(!parent && ui.page === 'mine' ? {assigneeIds:[accountId]} : {}),
            ...(scope.folderId ? {folderId:scope.folderId} : {})};
          persistQuickCreate(draft);
          syncQuickCreateRecovery();
        }
        const {id} = await request<{id:string}>('/api/tasks','POST',draft.pending);
        if (!currentAccount()) return;
        forgetQuickCreate(key,draft);
        try {
          await refresh();
          if (!currentAccount()) return;
          if (key === quickCreateKey(boardColumn) && !quickCreateDrafts.has(key)) {
            app.querySelector<HTMLElement>(`.mt-board-open[data-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
          }
          notify(`เพิ่ม${subject}แล้ว`);
        } catch {
          if (currentAccount()) notify(`เพิ่ม${subject}แล้ว แต่โหลดบอร์ดล่าสุดไม่สำเร็จ`);
        }
      });
    } catch (error) {
      if (!currentAccount()) return;
      if (error instanceof ApiError && (error.code === expectedAccountConflictCode || error.status === 401)) {
        await recoverAccount(accountId);
      } else if (draft.pending && (!(error instanceof ApiError) || [408,429].includes(error.status) || error.status >= 500)) {
        draft.status = 'ยังยืนยันผลไม่ได้ กรุณาตรวจผลหรือลองส่งคำขอเดิม';
      } else if (draft.pending && error instanceof ApiError && ['task_quick_create_expired','task_quick_create_request_changed'].includes(error.code)) {
        draft.status = error.message;
      } else {
        delete draft.pending;
        draft.status = error.message;
        persistQuickCreate(draft);
        throw error;
      }
    } finally {
      draft.saving = false;
      if (currentAccount()) {
        if (key === quickCreateKey(boardColumn)) drawView();
        syncQuickCreateRecovery();
      }
    }
  }
  async function changeTaskBoard(parentId: string, change: Record<string, unknown>) {
    const accountId = state.user.id;
    const request = apiForAccount(accountId);
    const reorder = change.action === 'reorder';
    const currentBoard = () => state?.user.id === accountId && boardTask()?.id === parentId;
    const left = reorder ? app.querySelector('.mt-subtask-board')?.scrollLeft : undefined;
    const restoreColumnPosition = () => {
      const board = app.querySelector('.mt-subtask-board');
      if (!board) return;
      if (left !== undefined) board.scrollLeft = left;
      board.querySelector<HTMLElement>(`[data-column-menu-trigger="${CSS.escape(String(change.columnId))}"]`)?.focus();
    };
    await withLoading(change.action === 'add' ? 'กำลังสร้างคอลัมน์…' : 'กำลังบันทึกบอร์ด…', async () => {
      try {
        await request('/api/tasks/' + encodeURIComponent(parentId) + '/board', 'PATCH', change);
      } catch (error) {
        if (!reorder) throw error;
        if (!currentBoard()) return;
        const conflict = error instanceof ApiError && error.code === boardColumnOrderChangedCode;
        if (conflict || !(error instanceof ApiError)) {
          try {
            await refresh();
            if (currentBoard()) restoreColumnPosition();
          } catch {
            throw new Error('โหลดลำดับคอลัมน์ล่าสุดไม่สำเร็จ กรุณาโหลดหน้าใหม่');
          }
        }
        if (currentBoard()) throw error instanceof ApiError ? error : new Error('การเชื่อมต่อขัดข้อง กรุณาตรวจลำดับคอลัมน์ล่าสุดบนบอร์ด');
        return;
      }
      if (reorder && !currentBoard()) return;
      try {
        await refresh();
        if (!currentBoard()) return;
        if (reorder) restoreColumnPosition();
        if (change.action === 'add') {
          app.querySelector<HTMLElement>('.mt-subtask-board .mt-column:last-child [data-column-menu-trigger]')?.focus();
          notify('เพิ่มคอลัมน์แล้ว');
        }
      } catch {
        if (currentBoard()) notify('บันทึกบอร์ดแล้ว แต่โหลดข้อมูลล่าสุดไม่สำเร็จ');
      }
    });
  }
  function boardIsDragging() {
    return Boolean(app.querySelector('[data-board-dragging], .mt-touch-moving'));
  }
  function drawBoardMoveStatus(parentId: string) {
    const status = app.querySelector<HTMLElement>('[data-board-move-status]');
    if (status) status.textContent = boardMoveFailure?.parentId === parentId ? boardMoveFailure.message : '';
  }
  function drawBoardAfterMove() {
    if (boardIsDragging()) {
      boardNeedsDraw = true;
      return;
    }
    boardNeedsDraw = false;
    const left = app.querySelector('.mt-board')?.scrollLeft;
    drawView();
    if (left !== undefined) app.querySelector('.mt-board')?.scrollTo({ left });
  }
  function finishBoardDrag() {
    if (boardNeedsDraw && state) drawBoardAfterMove();
    if (boardMoves.some(move => move.saved)) void checkChanges();
  }
  function discardBoardMove(move: PendingBoardMove) {
    const index = boardMoves.indexOf(move);
    if (index >= 0) boardMoves.splice(index, 1);
  }
  async function saveBoardMoveWithRecovery(request: BoardMoveRequest, userId: string) {
    let retry = false;
    while (!lifetime.signal.aborted && state?.user.id === userId) {
      try {
        if (retry) await withLoading('กำลังตรวจผลการย้าย…',()=>sendBoardMove(request,true));
        else await sendBoardMove(request);
        return true;
      } catch (error) {
        if (!(error instanceof BoardMoveUnconfirmed)) throw error;
        if (lifetime.signal.aborted || state?.user.id !== userId) break;
        retry = await confirmAction(error.message, { title:'ตรวจผลการย้ายงาน', confirmLabel:'ตรวจผลและลองใหม่' });
        if (!retry) break;
      }
    }
    return false;
  }
  function placeBoardCard(parentId: string, change: BoardCardMove) {
    const card = state.tasks.find(task => task.id === change.taskId && task.parentId === parentId);
    if (!card || boardTask()?.id !== parentId) return;
    const crossColumn = change.sourceColumnId !== change.columnId;
    if (!(crossColumn ? canMoveAcrossBoardColumns(card) : canReorderBoardCard(card))) return;
    const targetStatus = statusOrder.find(status=>status === change.columnId);
    if (crossColumn && targetStatus === 'done' && card.hasUnfinishedSubtasks) {
      notify(unfinishedSubtasksMessage);
      return;
    }
    if (crossColumn && card.waitingFor?.length && requiresCompletedPredecessors(targetStatus,card.status)) {
      notify('รอให้งานก่อนหน้าเสร็จก่อน · ' + card.waitingFor.map(task=>task.title).join(', '));
      return;
    }
    const userId = state.user.id;
    const confirmResponsibility = crossColumn && !card.shared && !card.canMoveProjectCards && !card.assigneeIds.includes(userId);
    const request = createBoardMove(parentId,'board',userId,{ action: 'place', ...change, confirmResponsibility });
    const move: PendingBoardMove = { ...change, parentId, userId, confirmResponsibility,
      revision:boardPositionRevisionForMove(userId,request.body.moveId) };
    boardMoveFailure = undefined;
    drawBoardMoveStatus(parentId);
    boardMoves.push(move);
    boardMoveRevision++;
    drawBoardAfterMove();
    // A move can change the source or anchor of the next drop, so persist in drop order.
    const save = (boardSave ?? Promise.resolve()).then(async () => {
      if (lifetime.signal.aborted || state?.user.id !== userId) return;
      try {
        if (await saveBoardMoveWithRecovery(request,userId)) {
          move.saved = true;
          return;
        }
      } catch (error) {
        if (!lifetime.signal.aborted && state?.user.id === userId && boardTask()?.id === parentId) {
          boardMoveFailure = {parentId,message:error instanceof ApiError ? error.message : 'ย้ายการ์ดไม่สำเร็จ กรุณาลองอีกครั้ง'};
          drawBoardMoveStatus(parentId);
        }
      }
      discardBoardMove(move);
      if (!lifetime.signal.aborted && state?.user.id === userId && boardTask()?.id === parentId) drawBoardAfterMove();
    }).finally(() => {
      if (boardSave !== save) return;
      boardSave = null;
      void checkChanges();
    });
    boardSave = save;
  }
  async function confirmBoardMove(cards: Task[], target?:Status): Promise<boolean | null> {
    const userId = state.user.id;
    const workspaceId = ui.workspaceId;
    const route = location.pathname;
    const parentId = boardTask()?.id;
    if (cards.some(task=>task.boardMoveBlockedByMembership)) {
      notify(boardMoveMembershipMessage);
      return null;
    }
    if (!cards.every(canMoveAcrossBoardColumns)) {
      notify('คุณไม่มีสิทธิ์ย้ายการ์ดที่เลือก');
      return null;
    }
    const unassigned = cards.filter(task => !task.shared && !task.canMoveProjectCards && !task.assigneeIds.includes(userId));
    if (!unassigned.length) return false;
    const message = target ? `รับผิดชอบงาน “${cards[0].title}” และเปลี่ยนสถานะเป็น “${statusLabel[target]}” หรือไม่?` : cards.length === 1
      ? `ยืนยันรับผิดชอบงาน “${cards[0].title}” และย้ายการ์ดหรือไม่?`
      : `ยืนยันรับผิดชอบงานที่เลือก ${unassigned.length} งาน และย้ายการ์ดหรือไม่?`;
    const confirmed = await confirmAction(message, target
      ? { title:'ยืนยันการเปลี่ยนสถานะ', confirmLabel:'รับผิดชอบและเปลี่ยนสถานะ' }
      : { title:'ยืนยันการย้ายงาน', confirmLabel:'ย้ายและรับผิดชอบ' });
    if (!confirmed || lifetime.signal.aborted || state?.user.id !== userId || ui.workspaceId !== workspaceId
      || location.pathname !== route || boardTask()?.id !== parentId) return null;
    return true;
  }
  async function moveMainCard(id: string, status: Status) {
    const t = state.tasks.find(t => t.id === id);
    if (!t || !canMoveAcrossBoardColumns(t)) return;
    if (status === 'done' && t.hasUnfinishedSubtasks) { notify(unfinishedSubtasksMessage); return; }
    const userId = state.user.id;
    const confirmed = await confirmBoardMove([t]);
    if (confirmed === null) return;
    const request = createBoardMove(id,'board-status',userId,{status,version:t.version,confirmResponsibility:confirmed});
    let saved = false;
    try { saved = await saveBoardMoveWithRecovery(request,userId); }
    catch (error) { notify(error.message); }
    try { await refresh(); }
    catch {
      if (saved) notify('ย้ายงานแล้ว แต่โหลดบอร์ดล่าสุดไม่ได้');
      return;
    }
  }
  function canMoveBoardTask(task: Task, status: TaskBoardStatus) {
    return canMoveEmptyTaskBoard(task,status) && canMoveAcrossBoardColumns(task)
      && !(task.waitingFor?.length && requiresCompletedPredecessors(status,task.status)) && !(status === 'done' && task.hasUnfinishedSubtasks)
      && !(task.status === 'approval' && !task.canApprove)
      && !(isDecisionStage(task.status) && task.projectId && task.canManageStructure === false);
  }
  async function moveEmptyBoard(task: Task, status: TaskBoardStatus) {
    if (movingEmptyBoards.has(task.id) || !canMoveBoardTask(task,status) || state.tasks.some(card => card.parentId === task.id)) return;
    const userId = state.user.id;
    const sameAccount = () => !lifetime.signal.aborted && state?.user.id === userId;
    const focus = document.activeElement?.matches('[data-action="move-empty-board"]');
    movingEmptyBoards.add(task.id);
    try {
      const confirmed = task.status === status ? false : await confirmBoardMove([task]);
      if (confirmed === null) return;
      drawBoardAfterMove();
      const request = createBoardMove(task.id,'board',userId,{
        action:'move-empty-board',columnId:status,version:task.version,confirmResponsibility:confirmed,
      });
      let saved = false;
      try { saved = await saveBoardMoveWithRecovery(request,userId); }
      catch (error) { if (sameAccount()) notify(error.message); }
      if (!sameAccount()) return;
      try { await refresh(); }
      catch {
        if (saved && sameAccount()) notify('ย้ายการ์ดแล้ว แต่โหลดบอร์ดล่าสุดไม่ได้');
        return;
      }
    } finally {
      movingEmptyBoards.delete(task.id);
      if (sameAccount() && boardTask()?.id === task.id) {
        drawBoardAfterMove();
        if (focus) (app.querySelector<HTMLElement>('[data-action="move-empty-board"]')
          ?? app.querySelector<HTMLElement>('#task-page-title'))?.focus({preventScroll:true});
      }
    }
  }
  function trashPage() {
    const items = state.trash.filter(t => t.workspaceId === ui.workspaceId);
    return `<div class="heading basic"><div><h1>${esc(title())}</h1><p>กู้คืนงานที่ลบในพื้นที่ทำงานนี้ได้ภายในวันที่ระบุ</p></div></div>
    <div class="utility-list">${items.length ? items.map(item =>
      `<div class="utility-row"><span class="utility-icon">${icon('trash-2', 20)}</span><span class="row-text"><b>${esc(item.title)}</b><small>กู้คืนได้ถึง ${esc(new Date(item.expiresAt).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }))} น. · ${Number(item.deletedCount) || 1} งาน</small></span>${Date.parse(item.expiresAt) <= Date.now() ? '<small>หมดเวลากู้คืน</small>' : `<button class="secondary" data-restore="${esc(item.id)}">${icon('rotate-ccw', 15)}กู้คืน</button>`}</div>`).join('') :
      `<div class="empty-panel"><span>${icon('trash-2', 25)}</span><h2>ถังขยะว่างอยู่</h2><p>งานที่ย้ายเข้าถังขยะจะปรากฏที่นี่</p></div>`}</div>`;
  }
  function inboxItems() {
    if (notificationsReady) return notificationItems(notifications,inboxFilters);
    if (notificationsFailed) return '<button type="button" class="secondary" data-action="retry-notifications">ลองโหลดการแจ้งเตือนอีกครั้ง</button>';
    return contentSkeleton('กำลังโหลดการแจ้งเตือน…','list');
  }
  function drawInboxItems() {
    const list = app.querySelector<HTMLElement>('[data-inbox-items]');
    if (list) list.innerHTML = inboxItems();
  }
  function inboxInvitations() {
    if (state.user.demo) return '';
    if (collaborationQueue) return projectInvitationNotifications(pendingProjectInvites());
    if (collaborationError) return '<button type="button" class="secondary" data-collaboration-retry>ลองโหลดคำเชิญอีกครั้ง</button>';
    return contentSkeleton('กำลังโหลดคำเชิญโปรเจกต์…', 'list');
  }
  function drawInboxInvitations() {
    const host = app.querySelector<HTMLElement>('[data-inbox-invitations]');
    if (!host) return;
    const focused = host.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    host.innerHTML = inboxInvitations();
    if (focused) ([...host.querySelectorAll('a')].find(link => link.getAttribute('href') === focused)
      ?? app.querySelector<HTMLElement>('[data-inbox-read="all"]'))?.focus({preventScroll:true});
  }
  function updateNotificationBadge() {
    const count = notificationCount();
    const top = app.querySelector<HTMLElement>('.notify[data-page="inbox"]');
    top?.setAttribute('aria-label',notificationLabel());
    const badge = top?.querySelector<HTMLElement>('[data-notify-count]');
    if (badge) { badge.hidden = count === 0; badge.textContent = count > 99 ? '99+' : String(count); }
  }
  function resetNotifications() {
    workspaceConnection?.source.close();
    workspaceConnection = undefined;
    clearTimeout(liveStateTimer);
    liveStateTimer = undefined;
    liveStatePending = false;
    clearFeedbackPage();
    clearTeamReportPage();
    clearPublicDirectory();
    feedbackNotificationsPending = false;
    ++notificationVersion;
    notifications = {preferences:defaultNotificationPreferences,items:[]};
    notificationsReady = notificationsFailed = notificationsLoading = false;
  }
  function updateNotifications(feed:NotificationFeed) {
    ++notificationVersion;
    notificationsLoading = false;
    const changed = !notificationsReady || JSON.stringify(feed) !== JSON.stringify(notifications);
    notificationsReady = true;
    notificationsFailed = false;
    notifications = feed;
    if (!changed) return;
    const count = unread();
    updateNotificationBadge();
    for (const value of app.querySelectorAll<HTMLElement>('[data-notification-count]')) {
      value.hidden = count === 0;
      value.textContent = String(count);
    }
    const readAll = app.querySelector<HTMLButtonElement>('[data-action="read-all"]');
    if (readAll) readAll.disabled = count === 0;
    drawInboxItems();
  }
  async function loadNotifications(initial?: ReturnType<typeof readWorkspaceNotifications>) {
    if (!state || (notificationsLoading && !initial)) return;
    const accountId = state.user.id;
    const version = ++notificationVersion;
    notificationsLoading = true;
    if (notificationsFailed) { notificationsFailed = false; drawInboxItems(); }
    const current = () => !lifetime.signal.aborted && version === notificationVersion && state?.user.id === accountId;
    try {
      const {accountId:owner,...feed} = await (initial ?? readWorkspaceNotifications(lifetime.signal,ui.page === 'inbox' ? 'auto' : 'low'));
      if (current() && owner === accountId) updateNotifications(feed);
    } catch {
      if (current() && !notificationsReady) { notificationsFailed = true; drawInboxItems(); }
    } finally {
      if (current()) notificationsLoading = false;
      if (feedbackNotificationsPending && !notificationsLoading && state?.user.id === accountId && !lifetime.signal.aborted) {
        feedbackNotificationsPending = false;
        void loadNotifications();
      }
    }
  }
  function clearFeedbackPage() {
    feedbackPage?.dispose();
    feedbackPage = undefined;
  }
  function clearTeamReportPage() {
    teamReportPage?.dispose();
    teamReportPage = undefined;
  }
  function clearPublicDirectory() {
    publicDirectory?.dispose();
    publicDirectory = undefined;
  }
  function connectWorkspaceEvents(accountId:string) {
    if (workspaceConnection?.accountId === accountId || typeof EventSource === 'undefined') return;
    workspaceConnection?.source.close();
    const source = new EventSource('/api/workspace/events?' + new URLSearchParams({account:accountId}));
    workspaceConnection = {accountId,source};
    const current = () => workspaceConnection?.source === source && state?.user.id === accountId && !accountContextInvalid;
    function inbox() {
      if (notificationsLoading) feedbackNotificationsPending = true;
      else void loadNotifications();
    }
    function work() {
      liveStatePending = true;
      if (!liveStateTimer && !document.hidden) void checkChanges();
      if (!document.hidden) teamReportPage?.invalidate();
    }
    const subscribe = (name:string, callback:()=>void) => source.addEventListener(name,()=>{
      if (current()) callback();
    });
    subscribe('inbox',()=>{
      inbox();
      if (!changingInvitations.size && !document.hidden) void loadCollaborations();
    });
    subscribe('work',work);
    subscribe('detail',()=>{
      if (!document.hidden) {
        refreshOpenTaskComments();
        teamReportPage?.invalidate();
      }
    });
    subscribe('poker',()=>document.dispatchEvent(new Event('planning-poker-changed')));
    subscribe('feedback',()=>{
      inbox();
      if (!document.hidden) void feedbackPage?.refresh();
    });
    subscribe('sync',()=>{
      inbox();
      work();
      if (!document.hidden) {
        refreshOpenTaskComments();
        void feedbackPage?.refresh();
        if (!changingInvitations.size) void loadCollaborations();
      }
      document.dispatchEvent(new Event('planning-poker-changed'));
    });
    subscribe('session-ended',()=>{
      source.close();
      if (!document.hidden) void recoverAccount(accountId);
    });
  }
  function projectOperationEntry() {
    const count = !state || state.user.demo ? 0 : pendingProjectOperations(state.user.id).length;
    return count ? `<button class="secondary" type="button" data-action="project-operation-recovery" aria-haspopup="dialog">${icon('history',16)} ตรวจผลการย้ายและลบโปรเจกต์ (${count})</button>` : '';
  }
  function syncProjectOperationRecovery() {
    const entry = app.querySelector<HTMLElement>('[data-project-operation-entry]');
    if (entry) entry.innerHTML = projectOperationEntry();
  }
  function focusProjectOperationRecovery() {
    const target = app.querySelector<HTMLElement>('[data-action="project-operation-recovery"]')
      ?? app.querySelector<HTMLElement>('#main h1, main.startup h1');
    if (!target) return;
    if (target.tagName === 'H1') target.tabIndex = -1;
    target.focus({preventScroll:true});
  }
  function clearGuideHost() {
    if (!guideHost) return;
    guideHost.remove();
    guideHost = undefined;
    onGuideHost?.(null);
  }
  function currentRecentProjectScope() {
    if (!state || state.user.demo || accountContextInvalid || scopeError || stateScope !== projectScope() || ui.page !== 'overview' || boardTask()) return;
    const space = workspace();
    if (!space || space.type === 'personal') return;
    const accountId = state.user.id;
    return {accountId,workspaceId:space.id,key:JSON.stringify([accountId,space.id,space.role])};
  }
  function workspaceProjects() {
    const workspaceId = workspace()?.id;
    return state.projects.filter(project => project.workspaceId === workspaceId);
  }
  function recentWorkspaceProjectsMarkup() {
    const scope = currentRecentProjectScope();
    if (!scope) return '';
    const read = recentProjectRead?.key === scope.key ? recentProjectRead : undefined;
    if (!read?.failed) return renderWorkspaceProjects(workspaceProjects(),workspaceTasks(true),state.people,read?.projects);
    const retry = '<button type="button" class="secondary" data-action="retry-workspace-projects">ลองโหลดอีกครั้ง</button>';
    if (read.projects) return `${renderWorkspaceProjects(workspaceProjects(),workspaceTasks(true),state.people,read.projects)}
      <div class="workspace-projects-feedback"><p class="form-help" role="status">โหลดกิจกรรมล่าสุดไม่ได้</p>${retry}</div>`;
    return `<section class="summary-panel workspace-projects" aria-label="โปรเจกต์ที่เคลื่อนไหวล่าสุด">
      <header class="workspace-projects-header"><h2>โปรเจกต์ล่าสุด</h2><a class="secondary" href="${workspaceRoutePath('projects')}" data-page="projects">ดูโปรเจกต์ทั้งหมด</a></header>
      <div class="workspace-projects-feedback"><p class="form-help" role="status">โหลดรายการโปรเจกต์ไม่ได้</p>${retry}</div></section>`;
  }
  function showRecentWorkspaceProjects() {
    const holder = app.querySelector<HTMLElement>('[data-recent-workspace-projects]');
    if (!holder) return;
    const active = holder.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focused = active?.dataset;
    const roster = focused?.projectRoster ?? active?.closest('.workspace-project-roster')?.id;
    holder.innerHTML = recentWorkspaceProjectsMarkup();
    if (focused) {
      const links = Array.from(holder.querySelectorAll<HTMLElement>('a,button'));
      const target = links.find(link => roster ? link.dataset.projectRoster === roster
        : focused.project ? link.dataset.project === focused.project
        : focused.page ? link.dataset.page === focused.page
        : link.dataset.action === focused.action && link.dataset.projectId === focused.projectId)
        ?? links.find(link => link.dataset.page === 'projects');
      target?.focus({preventScroll:true});
    }
  }
  function stopRecentProjectRead() {
    recentProjectRead?.request?.abort();
    if (recentProjectRead) recentProjectRead.request = undefined;
  }
  async function loadRecentWorkspaceProjects(force = false) {
    const scope = currentRecentProjectScope();
    if (!scope) return;
    if (recentProjectRead?.key !== scope.key) {
      stopRecentProjectRead();
      recentProjectRead = {key:scope.key,checkedAt:0};
    }
    const read = recentProjectRead;
    if (read.request || !force && Date.now() - read.checkedAt < 15000) return;
    const controller = read.request = new AbortController();
    read.checkedAt = Date.now();
    if (force) { read.failed = false; showRecentWorkspaceProjects(); }
    const current = () => !controller.signal.aborted && !lifetime.signal.aborted && currentRecentProjectScope()?.key === scope.key;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(scope.workspaceId)}/recent-projects`, {
        credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{[expectedAccountHeader]:scope.accountId},
      });
      const result = await apiJson<{accountId:string;workspaceId:string;projects:RecentProject[]}>(response);
      if (!current()) return;
      if (result.accountId !== scope.accountId) { await recoverAccount(scope.accountId); return; }
      if (result.workspaceId !== scope.workspaceId || !Array.isArray(result.projects)) throw new Error('โหลดรายการโปรเจกต์ไม่ได้');
      const changed = read.failed || read.projects?.length !== result.projects.length || result.projects.some((project,index) =>
        project.id !== read.projects[index].id || project.lastActivityAt !== read.projects[index].lastActivityAt);
      read.projects = result.projects;
      read.failed = false;
      if (changed) showRecentWorkspaceProjects();
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && (error.code === expectedAccountConflictCode || error.status === 401)) await recoverAccount(scope.accountId);
      else { read.failed = true; showRecentWorkspaceProjects(); }
    } finally {
      if (read.request === controller) read.request = undefined;
    }
  }
  function render() {
    if (!state) return;
    clearBoardCardDrag();
    if (accountContextInvalid) {
      clearFeedbackPage();
      clearTeamReportPage();
      clearPublicDirectory();
      clearGuideHost();
      stopRecentProjectRead();
      setPageTitle('โหลดบัญชีล่าสุด');
      app.innerHTML = `<main class="startup"><h1>บัญชีที่เปิดอยู่เปลี่ยนแล้ว</h1>${reloadingAccount
        ? contentSkeleton('กำลังโหลดข้อมูลของบัญชีล่าสุด…','detail')
        : '<button class="secondary" type="button" data-action="retry-account">โหลดบัญชีล่าสุดอีกครั้ง</button>'}</main>`;
      if (!reloadingAccount) app.querySelector<HTMLElement>('[data-action="retry-account"]')?.focus();
      return;
    }
    loadQuickCreateDrafts();
    if (ui.page !== 'profile' || profilePage?.userId !== state.user.id) {
      profilePage?.dispose();
      profilePage = undefined;
    }
    if (!workspace()) {
      clearFeedbackPage();
      clearTeamReportPage();
      clearPublicDirectory();
      clearGuideHost();
      stopRecentProjectRead();
      setTheme();
      setPageTitle('พื้นที่ทำงาน');
      app.innerHTML = `<main class="startup"><h1>ยังไม่มีพื้นที่ทำงาน</h1><div data-project-operation-entry>${projectOperationEntry()}</div><button type="button" class="primary" data-action="workspaces">${icon('layers', 16)}เปิดเมนูพื้นที่ทำงาน</button></main>`;
      return;
    }
    const switching = scopeError || stateScope !== projectScope();
    const showingGuide = !switching && ui.page === 'guide';
    const showingFeedback = !switching && ui.page === 'feedback' && !state.user.demo;
    const showingTeamReport = !switching && ui.page === 'team-report' && teamReportAvailable();
    const showingPublicDirectory = !switching && ui.page === 'public-projects' && !state.user.demo;
    const publicCopyKey = showingPublicDirectory ? readPublicProjectCopy(new URL(location.href)) : null;
    if (!showingFeedback) clearFeedbackPage();
    if (!showingTeamReport || teamReportPage?.accountId !== state.user.id || teamReportPage?.workspaceId !== workspace().id) clearTeamReportPage();
    if (!showingPublicDirectory || publicDirectory?.accountId !== state.user.id || publicDirectory.copyKey !== publicCopyKey) clearPublicDirectory();
    if (!showingGuide) clearGuideHost();
    const showRecentProjects = Boolean(currentRecentProjectScope());
    if (!showRecentProjects) stopRecentProjectRead();
    const parent = switching ? null : boardTask();
    const loadingProject = switching && !scopeError && projectSkeletonKind(ui,
      Boolean(linkedWorkLocation && readTaskBoardLink(linkedWorkLocation)));
    const content = switching ? (scopeError
      ? '<button class="secondary" data-action="retry-page">ลองโหลดหน้านี้อีกครั้ง</button>'
      : loadingProject ? `<div class="project-skeleton" role="status"><span class="skeleton-status">กำลังโหลดรายการงาน…</span><div aria-hidden="true" inert>${projectSkeleton(loadingProject)}</div></div>`
      : ui.page === 'projects' ? workspaceProjectsSkeleton(workspaceProjects().length)
      : ui.page === 'team-report' ? teamReportSkeleton()
      : ui.page === 'profile' ? contentSkeleton('กำลังโหลดโปรไฟล์…','form') : contentSkeleton('กำลังโหลดรายการงาน…','detail'))
      : showingPublicDirectory ? workSections()
      : ui.page === 'profile' || showingGuide || showingFeedback || showingTeamReport ? '' : parent ? taskBoardPage(parent)
      : ui.page === 'overview' ? renderOverview(state.tasks.filter(t=>t.workspaceId === ui.workspaceId), state.people, workspace(), selectedDueDate,
          showRecentProjects ? `<div data-recent-workspace-projects>${recentWorkspaceProjectsMarkup()}</div>` : '',teamReportAvailable())
        : ui.page === 'team-report' ? teamReportUnavailable()
        : ui.page === 'projects' ? renderWorkspaceProjects(workspaceProjects(),workspaceTasks(true),state.people,undefined,true)
        : ui.page === 'shared' ? sharedPageContent()
          : ui.page === 'inbox' ? notificationsPage(inboxFilters, unread(), inboxItems(), inboxInvitations(), !state.user.demo)
            : ui.page === 'trash' ? trashPage() : taskPage();
    setTheme();
    setPageTitle(scopeError ? 'โหลดหน้านี้ไม่ได้' : parent?.title ?? title());
    const profileFocus = profilePage?.element.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const guideFocus = guideHost?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const feedbackFocus = feedbackPage?.element.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const reportFocus = teamReportPage?.element.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const publicFocus = publicDirectory?.element.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const boardCreateFocus = quickCreateFocus();
    const boardScroll = boardScrollPosition();
    const oldProjectList = app.querySelector<HTMLElement>('.project-nav-list');
    if (oldProjectList?.dataset.sidebarAccount === state.user.id) projectListScroll.set(oldProjectList.dataset.sidebarWorkspace,oldProjectList.scrollTop);
    app.innerHTML = `<div class="shell ${ui.menu ? 'menu-open' : ''}">${sidebar()}${ui.menu ? '<button class="scrim" data-action="menu" aria-label="ปิดเมนู"></button>' : ''}
    <div class="workspace"${parent ? ' data-task-board' : ''}>${topbar(Boolean(parent))}<main id="main"><div data-project-operation-entry>${projectOperationEntry()}</div><div data-quick-create-recovery></div>${content}</main></div></div>`;
    const newProjectList = app.querySelector<HTMLElement>('.project-nav-list');
    newProjectList.scrollTop = projectListScroll.get(newProjectList.dataset.sidebarWorkspace) ?? 0;
    if (showingGuide) {
      if (!guideHost) {
        guideHost = document.createElement('section');
        guideHost.dataset.workspaceGuide = '';
        guideHost.setAttribute('aria-label',pageNames.guide);
        guideHost.tabIndex = -1;
        app.querySelector('#main').append(guideHost);
        onGuideHost?.(guideHost);
      } else app.querySelector('#main').append(guideHost);
      guideFocus?.focus({preventScroll:true});
    }
    if (showingFeedback) {
      const threadId = readFeedbackThreadLocation();
      if (feedbackPage?.threadId !== threadId) clearFeedbackPage();
      if (!feedbackPage) {
        feedbackPage = createFeedbackPage(state.user.id,threadId);
        app.querySelector('#main').append(feedbackPage.element);
        void feedbackPage.refresh();
      } else {
        app.querySelector('#main').append(feedbackPage.element);
        feedbackFocus?.focus({preventScroll:true});
      }
    }
    if (showingTeamReport) {
      if (!teamReportPage) {
        const accountId = state.user.id;
        teamReportPage = createTeamWorkReportPage(accountId,workspace().id,workspace().name,()=>recoverAccount(accountId));
      }
      teamReportPage.updateName(workspace().name);
      app.querySelector('#main').append(teamReportPage.element);
      reportFocus?.focus({preventScroll:true});
      void teamReportPage.refresh();
    }
    if (showingPublicDirectory) {
      const firstLoad = !publicDirectory;
      publicDirectory ??= createPublicProjectDirectory(state.user.id,publicCopyKey);
      app.querySelector('#main').append(publicDirectory.element);
      publicFocus?.focus({preventScroll:true});
      if (firstLoad) publicDirectory.refresh();
    }
    if (!switching && ui.page === 'profile') {
      profilePage ??= createProfilePage(state.user, async () => {
        await refresh();
        return state?.user;
      }, profileReturnPath() ?? workspaceRoutePath('overview'));
      syncProfileReturnLink();
      app.querySelector('#main').append(profilePage.element);
      profileFocus?.focus({ preventScroll: true });
    }
    if (!switching) drawView(boardCreateFocus,boardScroll);
    if (showRecentProjects) void loadRecentWorkspaceProjects();
    if (switching || !app.querySelector('#view')) syncQuickCreateRecovery();
    if (!firstCardReady && !switching && app.querySelector('.mt-list-card .mt-title-button')) {
      firstCardReady = true;
      performance.mark('meteam-first-card-ready');
    }
    syncNavigation();
  }
  function syncNavigation() {
    const sidebar = document.getElementById('sidebar');
    const content = app.querySelector<HTMLElement>('.workspace');
    if (sidebar) sidebar.inert = narrowScreen.matches && !ui.menu;
    if (content) content.inert = narrowScreen.matches && ui.menu;
  }
  narrowScreen.addEventListener('change', () => { if (ui.menu) { ui.menu = false; render(); } else syncNavigation(); }, listeners);
  function applyState(next: AppState) {
    const differentUser = state && state.user.id !== next.user.id;
    accountContextInvalid = false;
    const currentProject = stateScope && ui.page === 'project' && next.projects.find(item => item.id === ui.projectId);
    if (!differentUser && currentProject) ui.workspaceId = currentProject.workspaceId;
    const lostWorkspace = ui.workspaceId && !next.workspaces.some(w => w.id === ui.workspaceId);
    if (shareDialog && (differentUser || lostWorkspace || (shareDialog.projectId
      ? !next.projects.some(p => p.id === shareDialog.projectId && (shareDialog.access
        ? allowsProjectAccess(next,p,shareDialog.access)
        : shareDialog.audit ? allowsProjectAudit(next,p) : shareDialog.people
        ? shareDialog.people(next,p)
        : shareDialog.sequence ? allowsProjectSequence(next,p)
        : shareDialog.projectPlan ? p.canManage
        : shareDialog.projectDetails ? p.canOpenTasks === false && p.canReadDetails !== false
        : shareDialog.collaboration ? p.canInvite : p.canShare))
      : shareDialog.taskId && !next.tasks.some(task => task.id === shareDialog.taskId && (shareDialog.workAccess ? task.canManageWorkAccess : shareDialog.collaboration ? task.canInvite : task.canShare))))) closeShareDialog();
    if (mcpDialog && (differentUser || lostWorkspace || !canConnectMcp(next,
      next.projects.find(p => p.id === mcpDialog.projectId && p.workspaceId === ui.workspaceId)))) closeMcpDialog();
    if (differentUser || lostWorkspace) {
      closeDialog();
      closeImport?.();
      setTaskBoard(null);
      activeTaskFolder = null;
      selectedDueDate = '';
      if (differentUser) ui.page = !next.user.demo && (linkedCollaboration || shareInvite) ? 'shared' : 'overview';
      else if (ui.page !== 'profile' && ui.page !== 'team-report') ui.page = 'overview';
      ui.projectId = null; ui.workspaceId = null; ui.query = ''; ui.menu = false; clearFilters();
      if (differentUser) {
        projectListScroll.clear();
        stopRecentProjectRead();
        recentProjectRead = undefined;
        resetInvitations();
        clearProjectImportDraft(state.user.id);
        clearPublicationDrafts(state.user.id);
        clearFeedbackDraft(state.user.id);
        clearProfileDraft(state.user.id);
        clearProjectSettingsDrafts(state.user.id);
        clearProjectOperationRecovery(state.user.id);
        clearTaskDrafts(state.user.id);
        clearQuickCreateDrafts(state.user.id);
        quickCreateDrafts.clear();
        resetNotifications();
        closeThemeEditor?.();
        Object.assign(inboxFilters, initialInboxFilters);
        boardMoves.length = 0;
        boardMoveFailure = undefined;
        syncTaskAccess(null);
        clearNotices();
      }
    }
    state = next;
    if (activeTaskFolder && !(projectTaskFolders() ?? next.taskFolders)?.some(folder => folder.id === activeTaskFolder)) activeTaskFolder = null;
    if (!ui.workspaceId && ui.page === 'project' && ui.projectId) {
      const matchedProject = next.projects.find(p => p.id === ui.projectId);
      if (matchedProject && next.workspaces.some(w => w.id === matchedProject.workspaceId)) {
        ui.workspaceId = matchedProject.workspaceId;
      }
    }
    if (!ui.workspaceId) ui.workspaceId = preferredWorkspace(next);
    if (next.user.demo && (ui.page === 'shared' || ui.page === 'profile' || ui.page === 'feedback' || ui.page === 'public-projects')) ui.page = 'overview';
    if (!next.user.demo) connectWorkspaceEvents(next.user.id);
    const hasProject = ui.page === 'shared' ? Boolean(sharedProject())
      : next.projects.some(p => p.id === ui.projectId && p.workspaceId === ui.workspaceId);
    if (ui.projectId && !hasProject) {
      closeDialog();
      activeTaskFolder = null;
      selectedDueDate = '';
      if (ui.page === 'project') ui.page = 'overview';
      ui.projectId = null;
      ui.query = '';
      ui.menu = false;
      clearFilters();
    }
    restoreTaskBoard();
    syncRouteUrl('replace');
    syncTaskAccess(state);
    refreshBoardMoveDialog();
    const search = document.activeElement?.id === 'global-search';
    const position = search ? (document.activeElement as HTMLInputElement).selectionStart : 0;
    const boardOffset = app.querySelector('.mt-board')?.scrollLeft;
    boardNeedsDraw = false;
    render();
    focusLinkedCollaboration();
    if (!collaborationQueue && !collaborationError) void loadCollaborations();
    if (boardOffset !== undefined) app.querySelector('.mt-board')?.scrollTo({ left: boardOffset });
    if (search) {
      const field = document.querySelector<HTMLInputElement>('#global-search');
      field?.focus({ preventScroll: true }); field?.setSelectionRange(position, position);
    }
  }
  function requireWorkspaceAccess(next: AppState, requireAccount = false) {
    if (next.user.demo && (requireAccount || shareInvite !== null || linkedCollaboration !== null || sessionStorage.getItem(demoAccountKey) !== next.user.id)) {
      throw new ApiError('กรุณาเข้าสู่ระบบ', 401);
    }
  }
  async function loadPage() {
    const route = projectScope();
    try { await refresh(); }
    catch (error) {
      if (lifetime.signal.aborted || route !== projectScope()) return;
      if (error instanceof ApiError && error.status === 401) { await loginPage(); return; }
      scopeError = true;
      render();
      app.querySelector<HTMLElement>('[data-action="retry-page"]')?.focus({preventScroll:true});
      notify(error.message,'โหลดหน้านี้ไม่ได้');
    }
  }
  function fallBackFromUnavailableProject(requested: WorkspaceScope, received: WorkspaceScope) {
    if (!requested || requested === received || !ui.projectId) return false;
    if (ui.page === 'project') ui.page = 'overview';
    ui.projectId = null;
    linkedWorkLocation = undefined;
    return true;
  }
  function hasWorkLink() {
    const url = new URL(location.href);
    return url.searchParams.has(taskBoardQuery) || Boolean(readTaskLink(url));
  }
  function notifyUnavailableProject(projectId:string | null) {
    if (projectId && pendingProjectOperations(state.user.id).some(entry => entry.projectId === projectId)) return;
    notify('โปรเจกต์นี้อาจถูกย้าย ลบ หรือบัญชีนี้ไม่มีสิทธิ์เปิด', 'เปิดโปรเจกต์ไม่ได้');
  }
  function mustLoadFullSnapshot(next: AppState) {
    return (state && next.user.id !== state.user.id) || (next.user.demo && ui.page === 'shared');
  }
  async function refresh(requireAccount = false, startup?: ReturnType<typeof readWorkspaceData>, quietUnavailableProject = false) {
    const ticket = ++generation;
    const scope = requestedScope = projectScope();
    snapshotAbort?.abort();
    const controller = snapshotAbort = new AbortController();
    const signal = AbortSignal.any([lifetime.signal,controller.signal]);
    const savedMoves = boardMoves.filter(move => move.saved);
    loading = true;
    try {
      let snapshot = await (startup?.snapshot ?? readWorkspaceState(scope,null,signal));
      if (snapshot.scope && snapshot.next && mustLoadFullSnapshot(snapshot.next)) snapshot = await readWorkspaceSnapshot(null,null,signal);
      if (!signal.aborted && ticket === generation && snapshot.next) {
        requireWorkspaceAccess(snapshot.next, requireAccount);
        savedMoves.forEach(discardBoardMove);
        const linkedWork = hasWorkLink();
        const projectId = ui.projectId;
        const unavailableProject = fallBackFromUnavailableProject(scope, snapshot.scope);
        stateScope = snapshot.scope;
        stateTag = snapshot.tag;
        scopeError = false;
        applyState(snapshot.next);
        if (unavailableProject && !linkedWork && !quietUnavailableProject) notifyUnavailableProject(projectId);
        if (startup || !notificationsReady) void loadNotifications(startup?.notifications);
      }
    } catch (error) {
      if (!signal.aborted && ticket === generation) throw error;
    } finally { if (ticket === generation) loading = false; }
  }
  function clearSignInRequest() {
    const url = new URL(location.href);
    if (url.searchParams.get('signin') !== '1') return;
    url.searchParams.delete('signin');
    history.replaceState(history.state, '', url);
  }
  function openBillingReturn() {
    if (!state || state.user.demo) return;
    const url = new URL(location.href);
    const outcome = url.searchParams.get('billing');
    if (outcome !== 'success' && outcome !== 'cancelled') return;
    const sessionId = url.searchParams.get('session_id');
    const workspaceId = url.searchParams.get('workspace_id');
    const clear = () => {
      const current = new URL(location.href);
      if (current.searchParams.get('billing') !== outcome || current.searchParams.get('session_id') !== sessionId
        || current.searchParams.get('workspace_id') !== workspaceId) return;
      current.searchParams.delete('billing');
      current.searchParams.delete('session_id');
      current.searchParams.delete('workspace_id');
      history.replaceState(history.state, '', current);
    };
    showDialog('billing', undefined, {
      outcome, sessionId: /^cs_(?:test|live)_[a-zA-Z0-9]{1,200}$/.test(sessionId ?? '') ? sessionId : null,
      workspaceId: workspaceId ?? undefined, clear,
    });
  }
  async function openLinkedTask(fromHistory = false) {
    const id = readTaskLink(new URL(location.href));
    if (!id || !state) { if (fromHistory) closeTaskDialog(); return; }
    const accountId = state.user.id;
    let task = state.tasks.find(item => item.id === id);
    const board = boardTask();
    if (task?.shared && !(board?.shared && board.projectId === task.projectId)) {
      const sharedProjectId = state.sharedProjects?.find(item => item.id === task.projectId)?.id ?? null;
      if (ui.page !== 'shared' || ui.projectId !== sharedProjectId) {
        await navigate('shared', sharedProjectId, '', 'replace');
        if (state?.user.id !== accountId || readTaskLink(new URL(location.href)) !== id || scopeError) return;
        task = state.tasks.find(item => item.id === id);
      }
    }
    if (!task) {
      closeTaskDialog();
      taskContext.onTaskDismiss(id);
      notify('ไม่พบงานนี้ หรือบัญชีนี้ไม่มีสิทธิ์เข้าถึง');
      return;
    }
    if (!task.shared && ui.workspaceId !== task.workspaceId) {
      ui.workspaceId = task.workspaceId;
      syncRouteUrl('replace');
      render();
    }
    openTask(taskContext, task.id);
  }

  function restorePublicCopyHandoff() {
    const key = sessionStorage.getItem(publicCopyReturnKey);
    if (!key) return;
    const url = new URL(location.href);
    if (url.pathname !== workspacePath && url.pathname !== workspaceRoutePath('public-projects')) return;
    sessionStorage.removeItem(publicCopyReturnKey);
    const target = new URL(publicProjectCopyPath(key),url.origin);
    if (!readPublicProjectCopy(target) || readPublicProjectCopy(url)) return;
    url.pathname = target.pathname;
    url.searchParams.set(publicProjectCopyQuery,key);
    history.replaceState(history.state,'',url);
    ui.page = 'public-projects';
  }
  async function enter(requireAccount = false) {
    restorePublicCopyHandoff();
    setTaskBoard(null);
    listScope = 'all';
    activeTaskFolder = null;
    const route = parseWorkspaceRoute(location.pathname) ?? { page: 'overview' as WorkspacePage, projectId: null };
    Object.assign(ui, { page: route.page, projectId: route.projectId, workspaceId: null, listMode: 'card', query: '', menu: false });
    linkedWorkLocation = new URL(location.href);
    clearFilters();
    await withLoading('กำลังโหลดพื้นที่ทำงาน…', () => refresh(requireAccount));
    if (!state || lifetime.signal.aborted) return;
    clearSignInRequest();
    if (shareInvite && !state?.user.demo) navigate('shared', null, '', 'replace');
    else if (linkedCollaboration && !state?.user.demo && ui.page !== 'shared') navigate('shared', null, '', 'replace');
    await openLinkedTask();
    openBillingReturn();
  }
  async function enterDemo() {
    const { id } = await api<{ id: string }>('/api/demo', 'POST', {});
    sessionStorage.setItem(demoAccountKey, id);
    await enter();
  }
  async function loginPage(resetToken: string | null = null, message = '', googleSetup = false, forgotPassword = false) {
    const copyKey = readPublicProjectCopy(new URL(location.href));
    if (copyKey) sessionStorage.setItem(publicCopyReturnKey,copyKey);
    clearBoardCardDrag();
    quickCreateDrafts.clear();
    quickCreateAccountId = undefined;
    projectListScroll.clear();
    clearGuideHost();
    stopRecentProjectRead();
    recentProjectRead = undefined;
    ++generation;
    snapshotAbort?.abort();
    state = null;
    stateTag = null;
    accountContextInvalid = false;
    resetInvitations();
    closeThemeEditor?.();
    setTheme();
    resetNotifications();
    stateScope = null;
    Object.assign(inboxFilters, initialInboxFilters);
    loading = false;
    boardMoves.length = 0;
    boardMoveFailure = undefined;
    boardNeedsDraw = false;
    clearNotices();
    syncTaskAccess(null);
    closeShareDialog();
    closeMcpDialog();
    closeDialog();
    closeImport?.();
    profilePage?.dispose();
    profilePage = undefined;
    sessionStorage.removeItem(demoAccountKey);
    showAuth(app, enter, { resetToken, forgotPassword, invite: shareInvite, message: message || (linkedCollaboration ? 'เข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญร่วมงาน' : ''),
      googleSetup, onDemo: enterDemo, setPageTitle });
    if (location.hash === '#demo-enter') app.querySelector<HTMLButtonElement>('#demo-enter')?.focus();
  }
  async function signedOut({ goHome = false } = {}) {
    const senderId = state?.user.id;
    const request = senderId ? apiForAccount(senderId) : api;
    await request('/api/logout', 'POST', {});
    if (senderId) {
      clearInvitationDrafts(senderId);
      clearPublicationDrafts(senderId);
      clearFeedbackDraft(senderId);
      clearProfileDraft(senderId);
      clearProjectSettingsDrafts(senderId);
      clearProjectOperationRecovery(senderId);
      clearTaskDrafts(senderId);
      clearQuickCreateDrafts(senderId);
      clearProjectImportDraft(senderId);
    }
    writeWorkspaceCookie();
    await loginPage();
    if (goHome) location.replace('/');
  }
  setupDialogs({
    state: () => state, workspace, ui, notifications: () => notifications, updateNotifications, refresh, notify, navigate, switchWorkspace,
    refreshProjectOperation: () => refresh(false,undefined,true), openMovedProject, syncProjectOperationRecovery, focusProjectOperationRecovery,
    openProfile,
    boardTask, openSharedBoard, confirmBoardMove, editTheme,
    onCollaborationChange: taskContext.onCollaborationChange,
    onAccountChanged: recoverAccount,
    selectTaskFolder: (id: string) => { activeTaskFolder = id; render(); },
    signedOut, loginPage, enter, render, focusReturn: () => lastFocus
  });
  app.addEventListener('click', async event => {
    const b = (event.target as Element).closest<HTMLButtonElement | HTMLAnchorElement>('[data-page],[data-action],[data-project],[data-profile-back],[data-view],[data-list-mode],[data-list-scope],[data-task-folder],[data-metric],[data-unfilter],[data-restore],[data-notification-open],[data-notification-toggle],[data-inbox-read],[data-shared-project],[data-shared-task],[data-account-invite],[data-collaboration-action],[data-collaboration-retry],[data-collaboration-copy]');
    if (!b || !state) return;
    if (b instanceof HTMLAnchorElement && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    lastFocus = b;
    const d = b.dataset;
    const clickedAccountId = state.user.id;
    try {
      if (d.action === 'retry-account') { await recoverAccount(state.user.id); return; }
      if (d.action === 'quick-create-check' || d.action === 'quick-create-relocate' || d.action === 'quick-create-dismiss') {
        const entry = quickCreateRecoveryEntries().find(([key]) => key === d.key)?.[1];
        if (!entry || entry.saving) return;
        if (d.action === 'quick-create-check') { await checkQuickCreate(d.key,entry); return; }
        if (d.action === 'quick-create-relocate') {
          const input = !entry.pending && quickCreateReplacement();
          if (!input) return;
          const columnId = input.form.dataset.columnId;
          storeQuickCreateDraft(entry.title,columnId);
          forgetQuickCreate(d.key,entry);
          drawView();
          quickCreateInput(app,columnId)?.focus({preventScroll:true});
          return;
        }
        forgetQuickCreate(d.key,entry);
        drawView();
        syncQuickCreateRecovery();
        const button = app.querySelector<HTMLElement>('[data-quick-create-recovery] button');
        const heading = app.querySelector<HTMLElement>('#main h1');
        if (!button && heading) heading.tabIndex = -1;
        (button ?? heading)?.focus({preventScroll:true});
        return;
      }
      if ('profileBack' in d) {
        if (ui.page !== 'profile') return;
        if (profileReturnPath() && history.length > 1) {
          b.inert = true;
          history.back();
        } else await navigate('overview');
        return;
      }
      if (d.action === 'retry-page') { scopeError = false; render(); await loadPage(); return; }
      if (d.action === 'retry-notifications') { void loadNotifications(); return; }
      if (d.action === 'feedback' && 'newFeedback' in d) clearFeedbackReceipt(state.user.id);
      if (d.action === 'retry-workspace-projects') { void loadRecentWorkspaceProjects(true); return; }
      if (d.action === 'theme-editor') { editTheme(); return; }
      if (d.action === 'copy-task-link' && state.tasks.some(task => task.id === d.id)) {
        await copyTaskLink(d.id, notify);
        return;
      }
      if (d.project || (ui.page === 'project' && d.page === 'overview')) {
        await navigate(d.project ? 'project' : 'overview', d.project ?? null);
        return;
      }
      if (d.page) {
        navigate(d.page as WorkspacePage);
        if (d.page === 'shared' || d.page === 'inbox') void loadCollaborations();
        return;
      }
      if (b instanceof HTMLButtonElement && d.collaborationAction) { await updateCollaborationInvite(b); return; }
      if ('collaborationRetry' in d) { await loadCollaborations(true); return; }
      if (d.collaborationCopy) {
        const link = collaborationLink(collaborationQueue?.sent.find(invite => invite.id === d.collaborationCopy)?.link);
        if (link) {
          try { await navigator.clipboard.writeText(link); notify('คัดลอกลิงก์แล้ว'); }
          catch { notify(link, 'คัดลอกลิงก์คำเชิญ'); }
        }
        return;
      }
      if (d.sharedProject) { openRedeemedShare({ projectId: d.sharedProject }); return; }
      if (d.sharedTask) {
        const shared = state.tasks.find(task => task.shared && task.id === d.sharedTask);
        if (shared && (shared.projectId === sharedProject()?.id || !shared.projectId)) openTask(taskContext, shared.id);
        return;
      }
      if (d.accountInvite) {
        if (!(b instanceof HTMLButtonElement) || b.disabled) return;
        const accountId = state.user.id;
        const signal = invitationSession.signal;
        const currentActor = () => !signal.aborted && state?.user.id === accountId;
        b.disabled = true;
        try {
          const result = await redeemShare(accountId, d.inviteKind === 'project' ? 'project' : 'task', { inviteId: d.accountInvite });
          if (!currentActor()) return;
          await refresh();
          if (!currentActor()) return;
          void loadCollaborations(true);
          openRedeemedShare(result);
          notify('รับคำเชิญแล้ว');
        } catch (error) {
          if (!currentActor()) return;
          if (invitationAccountChanged(error)) { await recoverAccount(accountId); return; }
          throw error;
        } finally { b.disabled = false; }
        return;
      }
      if (d.action === 'invite-accept') { await acceptShareInvite(); return; }
      if (d.action === 'invite-preview-retry' && shareInvite?.kind === 'project-join') {
        const loading = loadJoinPreview(shareInvite);
        const host = app.querySelector<HTMLElement>('[data-invite-prompt]');
        if (host) host.innerHTML = invitePrompt();
        await loading;
        return;
      }
      if (d.action === 'invite-switch') { await signedOut(); return; }
      if (d.action === 'invite-dismiss') { shareInvite = null; render(); return; }
      const selectedView = subtaskTabs.find(([id]) => id === d.view)?.[0];
      if (selectedView && boardTask()) {
        subtaskView = selectedView;
        render();
        app.querySelector<HTMLElement>(`[data-view="${selectedView}"]`)?.focus({ preventScroll: true });
        return;
      }
      if (d.taskFolder !== undefined) {
        activeTaskFolder = d.taskFolder || null;
        render();
        app.querySelector<HTMLElement>(`[data-task-folder="${CSS.escape(d.taskFolder)}"]`)?.focus({ preventScroll: true });
        return;
      }
      if (d.listScope) {
        listScope = d.listScope;
        app.querySelectorAll<HTMLElement>('[data-list-scope]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.listScope === listScope)));
        drawView();
        return;
      }
      if (d.listMode === 'card' || d.listMode === 'list') {
        ui.listMode = d.listMode;
        app.querySelectorAll<HTMLElement>('[data-list-mode]').forEach(button => {
          button.setAttribute('aria-pressed', String(button.dataset.listMode === ui.listMode));
        });
        drawView();
        return;
      }
      if (d.metric) {
        if (ui.page === 'mine') {
          ui.metric = ui.metric === d.metric ? '' : d.metric;
          ui.status = '';
          render();
          app.querySelector<HTMLElement>(`[data-metric="${CSS.escape(d.metric)}"]`)?.focus({ preventScroll: true });
          return;
        }
        navigate('tasks', null, d.metric);
        app.querySelector<HTMLElement>('#task-page-title')?.focus({ preventScroll: true });
        return;
      }
      if (d.action === 'due-week-day' && d.date) {
        selectedDueDate = d.date;
        render();
        app.querySelector<HTMLElement>(`[data-action="due-week-day"][data-date="${CSS.escape(d.date)}"]`)?.focus({ preventScroll: true });
        return;
      }
      if (d.action === 'summary-task') {
        const task = state.tasks.find(task => task.id === d.id);
        if (task?.boardOnly) openTask(taskContext, task.id);
        else if (task) openTaskBoard(task.id);
        return;
      }
      if (d.unfilter) { ui[d.unfilter] = ''; render(); return; }
      if (d.restore) {
        const t = state.trash.find(t => t.id === d.restore);
        if (!t || !(b instanceof HTMLButtonElement) || b.disabled) return;
        const request = apiForAccount(state.user.id);
        b.disabled = true;
        try {
          await withLoading('กำลังกู้คืนงาน…', async () => {
            await request('/api/tasks/' + t.id + '/restore', 'POST', { version: t.version });
            await refresh();
            notify('กู้คืนงานแล้ว');
          });
        } finally { b.disabled = false; }
        return;
      }
      if (d.inboxRead) {
        inboxFilters.unreadOnly = d.inboxRead === 'unread';
        inboxFilters.limit = initialInboxFilters.limit;
        for (const tab of app.querySelectorAll<HTMLButtonElement>('[data-inbox-read]')) {
          tab.setAttribute('aria-pressed', String(tab === b));
        }
        drawInboxItems();
        return;
      }
      if (d.action === 'inbox-more') {
        const visible = new Set([...app.querySelectorAll<HTMLButtonElement>('[data-notification-open]')].map(button => button.dataset.notificationOpen));
        inboxFilters.limit += initialInboxFilters.limit;
        drawInboxItems();
        [...app.querySelectorAll<HTMLButtonElement>('[data-notification-open]')]
          .find(button => !visible.has(button.dataset.notificationOpen))?.focus();
        return;
      }
      if (d.notificationOpen || d.notificationToggle || d.action === 'read-all') {
        if (!(b instanceof HTMLButtonElement) || b.disabled) return;
        const accountId = state.user.id;
        const item = notifications.items.find(entry => entry.id === (d.notificationOpen ?? d.notificationToggle));
        if (!item && d.action !== 'read-all') return;
        const update = item ? { id: item.id, read: Boolean(d.notificationOpen) || !item.alreadyRead } : { readAll: true };
        b.disabled = true;
        try {
          const opening = item && 'projectId' in item ? 'กำลังเปิดการเผยแพร่…' : 'กำลังเปิดงาน…';
          await withLoading(d.notificationOpen ? opening : 'กำลังบันทึกการแจ้งเตือน…', async () => {
            const feed = await api<NotificationFeed>('/api/notifications', 'PATCH', update);
            if (state?.user.id !== accountId) return;
            updateNotifications(feed);
            if (d.notificationOpen) await refresh();
          });
          if (ui.page !== 'inbox' || state?.user.id !== accountId) return;
          const current = notifications.items.find(entry => entry.id === item?.id);
          const focus = item ? app.querySelector<HTMLElement>(`[${d.notificationOpen ? 'data-notification-open' : 'data-notification-toggle'}="${CSS.escape(item.id)}"]`) : null;
          (focus ?? app.querySelector<HTMLElement>('.inbox-tabs [aria-pressed="true"]'))?.focus({ preventScroll: true });
          if (d.notificationOpen) {
            if (current?.kind === 'access-invited' || current?.kind === 'access-approved' || current?.kind === 'access-granted') {
              if (current.invitationId) {
                location.assign(`${workspaceRoutePath('shared')}?${collaborationQuery}=${encodeURIComponent(current.invitationId)}`);
              } else {
                const selected = state.projects.find(project=>project.id === current.accessProjectId);
                if (selected) {
                  ui.workspaceId = selected.workspaceId;
                  await navigate('project',selected.id);
                } else notify('รายการนี้ไม่พร้อมใช้งานแล้ว');
              }
              return;
            }
            if (current && 'projectId' in current) {
              const selected = state.projects.find(project=>project.id === current.projectId);
              const role = selected && publicationRole(state,selected);
              if (!role || role === 'view' || (current.kind === 'publication-request' && role !== 'owner')) {
                notify('รายการนี้ไม่พร้อมใช้งานแล้ว');
                return;
              }
              ui.workspaceId = selected.workspaceId;
              await navigate('project',selected.id);
              if (state?.user.id === accountId && project()?.id === selected.id) showProjectSettings(selected.id,false,current.id);
              return;
            }
            if (!current || !('taskId' in current) || !state.tasks.some(task => task.id === current.taskId)) {
              notify('รายการนี้ไม่พร้อมใช้งานแล้ว');
              return;
            }
            const activity = 'commentId' in current ? { tab: 'comments' as const, id: current.commentId }
              : current.kind === 'changed' ? { tab: 'history' as const, id: current.historyId } : undefined;
            openTask(taskContext, current.taskId, { activity });
          }
        } finally { b.disabled = false; }
        return;
      }
      if (d.action === 'menu') { ui.menu = !ui.menu; render(); app.querySelector<HTMLElement>(ui.menu ? '.ws-picker' : '.mobile-menu')?.focus(); return; }
      if (d.action === 'back-task-board') { closeTaskBoard(); return; }
      if (d.action === 'task-board-details') { const parent = boardTask(); if (parent) openTask(taskContext, parent.id); return; }
      if (d.action === 'work-access') {
        const current = boardTask();
        if (current) taskContext.onWorkAccess(current.id,()=>app.querySelector<HTMLElement>('[data-action="work-access"]')?.focus({preventScroll:true}));
        return;
      }
      if (d.action === 'project-sequence') {
        const selected = project();
        const space = workspace();
        if (!selected || !canEditProjectSequence(space?.type,space?.role)) return;
        closeShareDialog();
        const close = openProjectSequence(selected,state.tasks,{
          accountId:state.user.id,
          owner:space.role === 'owner',
          changed:async ()=>{
            await refresh();
            notify('บันทึกลำดับงานแล้ว');
          },
          restoreFocus:()=>app.querySelector<HTMLElement>('[data-action="project-sequence"]')?.focus({preventScroll:true}),
        });
        shareDialog = {close,projectId:selected.id,sequence:true};
        return;
      }
      if (d.action === 'project-audit') { showAudit(); return; }
      if (d.action === 'project-details') {
        const selected = state.projects.find(p=>p.id === d.projectId && p.workspaceId === ui.workspaceId);
        if (selected?.canOpenTasks !== false || selected.canReadDetails === false) return;
        closeShareDialog();
        const close = openProjectDetails(selected,clickedAccountId,()=>refresh(),()=>{
          if (state?.user.id === clickedAccountId && ui.workspaceId === selected.workspaceId) {
            app.querySelector<HTMLElement>(`[data-action="project-details"][data-project-id="${CSS.escape(selected.id)}"]`)?.focus({preventScroll:true});
          }
        });
        shareDialog = {projectId:selected.id,projectDetails:true,close};
        return;
      }
      if (d.action === 'project-settings') {
        const id = d.projectId ?? ui.projectId;
        if (id) showProjectSettings(id,Boolean(d.projectId));
        return;
      }
      if (d.action === 'project-join-request') {
        const selected = project();
        const action = d.joinAction;
        if (!selected || (action !== 'request' && action !== 'cancel')
          || (action === 'cancel' ? selected.joinRequestStatus !== 'pending' : !selected.canRequestJoin)) return;
        b.setAttribute('disabled','');
        b.setAttribute('aria-busy','true');
        try {
          await changeProjectJoinRequest(selected,action,apiForAccount(clickedAccountId));
          if (state.user.id !== clickedAccountId) return;
          await refresh();
          if (ui.projectId === selected.id) {
            const nextControl = app.querySelector<HTMLElement>('[data-action="project-join-request"]') ?? app.querySelector<HTMLElement>('#task-page-title');
            nextControl?.focus();
          }
        } finally {
          b.removeAttribute('disabled');
          b.removeAttribute('aria-busy');
        }
        return;
      }
      if (d.action === 'advisor-task') {
        const selected = sharedProject() ?? project();
        if (!selected || !('advisor' in selected ? selected.advisor : 'canCreateAsAdvisor' in selected && selected.canCreateAsAdvisor)) return;
        closeShareDialog();
        const close = openAdvisorTask(selected, async id => {
          await refresh();
          if (ui.projectId === selected.id && state.tasks.some(task => task.id === id)) {
            closeShareDialog();
            openTask(taskContext,id);
          }
        });
        shareDialog = {close};
        return;
      }
      if (d.action === 'withdraw-project-responsibility') {
        const selected = sharedProject();
        if (!(b instanceof HTMLButtonElement) || b.disabled || !selected?.responsible) return;
        const actorId = state.user.id;
        const request = apiForAccount(actorId);
        const endpoint = '/api/projects/' + encodeURIComponent(selected.id) + '/assignees';
        const current = () => b.isConnected && state?.user.id === actorId && sharedProject()?.id === selected.id;
        setButtonLoading(b,true);
        try {
          if (!b.dataset.withdrawalSaved) {
            const review = await withLoading('กำลังตรวจบทบาทล่าสุด…',()=>request<ProjectWithdrawalReview>(endpoint + '?withdrawalReview=1'));
            if (!current() || !await confirmProjectWithdrawal(review) || !current()) return;
            const result = await withLoading('กำลังบันทึกการถอนตัว…',()=>saveProjectWithdrawal(endpoint,review.review,request));
            if (!current()) return;
            b.dataset.withdrawalSaved = projectWithdrawalMessage(result.replayed);
            b.textContent = 'โหลดข้อมูลล่าสุด';
            taskContext.onCollaborationChange();
          }
          try { await refresh(false,undefined,true); }
          catch { throw new Error('บันทึกการถอนตัวแล้ว กรุณากดโหลดข้อมูลล่าสุดอีกครั้ง'); }
          if (state?.user.id === actorId) notify(b.dataset.withdrawalSaved);
        } catch (error) {
          if (!(error instanceof ApiError) || (error.code !== projectRoleChangedCode && error.status !== 404)) throw error;
          if (!current()) return;
          await refresh(false,undefined,true).catch(()=>{});
          if (state?.user.id === actorId) notify(error.status === 404 ? 'บทบาทผู้รับผิดชอบเปลี่ยนแล้ว' : error.message);
        } finally { setButtonLoading(b,false); }
        return;
      }
      if (d.action === 'project-mcp') {
        const selected = project();
        if (selected && canConnectMcp(state, selected)) {
          closeMcpDialog();
          mcpDialog = { projectId: selected.id, close: openMcpConnections(selected) };
        }
        return;
      }
      if (d.action === 'board-invite') {
        const parent = boardTask();
        const request = apiForAccount(clickedAccountId);
        const openRead = () => {
          closeShareDialog();
          const group = state.workspaces.some(space => space.id === parent.workspaceId && space.type === 'group');
          shareDialog = { taskId: parent.id, close: openTaskShares(parent, notify, !group, group, request) };
        };
        if (parent?.canInvite) {
          closeShareDialog();
          shareDialog = { taskId: parent.id, collaboration: true, close: openCollaborationInvite({ senderId: clickedAccountId, scopeType: 'task', scopeId: parent.id,
            title: taskInvitationTrail(state, parent), roles: ['helper', 'responsible'], canShareRead: parent.canShare, openRead,
            onChange: taskContext.onCollaborationChange, onAccountChanged: () => { void recoverAccount(clickedAccountId); } }) };
        } else if (parent?.canShare) {
          const group = state.workspaces.some(space => space.id === parent.workspaceId && space.type === 'group');
          const project = !group && parent.projectId && state.projects.find(item => item.id === parent.projectId);
          if (project) {
            if (project.canShare) {
              closeShareDialog();
              shareDialog = { projectId: project.id, close: openProjectShares(project, notify, parent, request) };
            }
          } else openRead();
        }
        return;
      }
      if (d.action === 'task-folder-manage') { if (activeTaskFolder) showDialog(d.action, activeTaskFolder); return; }
      if (d.action === 'project-import') {
        const destinations = state.workspaces.filter(workspace=>canCreateWorkspaceProject(workspace.role,workspace.type));
        if (destinations.length) {
          closeImport?.();
          const close = openProjectImport(state.user.id,destinations,refresh,()=>{
            if (closeImport !== close) return;
            closeImport = undefined;
            app.querySelector<HTMLButtonElement>('[data-action="project-import"]')?.focus();
          },()=>{void loginPage();});
          closeImport = close;
        }
        return;
      }
      if (d.action === 'project-delete') {
        showDialog('project-delete', d.projectId);
        return;
      }
      if (d.action === 'create') {
        const parent = boardTask();
        if (parent ? canCreateOnBoard(parent) : ui.page !== 'shared' && project()?.canCreateTask !== false) createTask();
        return;
      }
      showDialog(d.action);
    } catch (error) {
      if (state?.user.id !== clickedAccountId) return;
      if (error instanceof ApiError && error.code === expectedAccountConflictCode) await recoverAccount(clickedAccountId);
      else notify(error.message);
    }
  }, listeners);
  app.addEventListener('change', event => {
    const field = event.target;
    if (!(field instanceof HTMLSelectElement) || !field.hasAttribute('data-notification-category')) return;
    inboxFilters.category = field.value === 'feedback' ? 'feedback' : notificationPreferences.find(key => key === field.value) ?? 'all';
    inboxFilters.limit = initialInboxFilters.limit;
    drawInboxItems();
  }, listeners);
  app.addEventListener('input', event => {
    if (!(event.target instanceof HTMLInputElement) || event.target.id !== 'global-search') return;
    ui.query = event.target.value;
    if (['inbox', 'feedback', 'trash'].includes(ui.page)) {
      ui.page = 'tasks'; syncRouteUrl('push'); render(); const field = document.querySelector<HTMLInputElement>('#global-search'); field.focus(); field.setSelectionRange(ui.query.length, ui.query.length);
    } else if (ui.page === 'shared') {
      app.querySelector<HTMLElement>('[data-shared-list]').innerHTML = sharedTasks();
    } else drawView();
  }, listeners);
  app.addEventListener('compositionstart', event => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.matches(quickCreateTitleSelector)) composingQuickCreate = input;
  }, listeners);
  app.addEventListener('compositionend', event => {
    if (event.target !== composingQuickCreate) return;
    composingQuickCreate = undefined;
    if (quickCreatePollDeferred) {
      quickCreatePollDeferred = false;
      void checkChanges();
    }
  }, listeners);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && state && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      if (ui.page === 'overview' && !boardTask()) navigate('tasks');
      document.getElementById('global-search')?.focus();
    }
    if (e.key === 'Escape' && ui.menu && !document.querySelector('dialog[open]')) { ui.menu = false; render(); app.querySelector<HTMLElement>('.mobile-menu')?.focus(); }
  }, listeners);
  // Discard background results if a newer interactive operation has started.
  function retryLiveState() {
    if (!liveStatePending || liveStateTimer || !state || document.hidden || lifetime.signal.aborted) return;
    liveStateTimer = setTimeout(()=>{
      liveStateTimer = undefined;
      if (liveStatePending) void checkChanges();
    },400);
  }
  async function checkChanges() {
    const ticket = generation;
    const boardTicket = boardMoveRevision;
    const busy = () => {
      if (lifetime.signal.aborted || !state || pendingActions.size || boardSave || boardIsDragging() || document.querySelector('.notice-dialog[open]')) return true;
      if (composingQuickCreate !== document.activeElement) return false;
      quickCreatePollDeferred = true;
      return true;
    };
    if (document.hidden || loading || checking || busy()) { retryLiveState(); return; }
    const liveRead = liveStatePending;
    liveStatePending = false;
    void loadRecentWorkspaceProjects(liveRead);
    const savedMoves = boardMoves.filter(move => move.saved);
    checking = true;
    try {
      const scope = projectScope();
      let snapshot = await readWorkspaceState(scope,stateScope === scope ? stateTag : null,lifetime.signal);
      if (snapshot.scope && snapshot.next && mustLoadFullSnapshot(snapshot.next)) {
        snapshot = await readWorkspaceSnapshot(null,null,lifetime.signal);
      }
      if (ticket !== generation || boardTicket !== boardMoveRevision || busy()) {
        liveStatePending ||= liveRead;
        return;
      }
      const next = snapshot.next ?? state;
      requireWorkspaceAccess(next);
      savedMoves.forEach(discardBoardMove);
      const stateChanged = snapshot.next && (snapshot.tag ? snapshot.tag !== stateTag : JSON.stringify(next) !== JSON.stringify(state));
      if (savedMoves.length || boardNeedsDraw || stateChanged) {
        const linkedWork = hasWorkLink();
        const projectId = ui.projectId;
        const unavailableProject = fallBackFromUnavailableProject(scope, snapshot.scope);
        stateScope = snapshot.scope;
        applyState(next);
        if (unavailableProject && !linkedWork) notifyUnavailableProject(projectId);
        if (!notificationsReady) void loadNotifications();
      }
      if (snapshot.next) stateTag = snapshot.tag;
    } catch (e) {
      if (e.status === 401 && ticket === generation && boardTicket === boardMoveRevision && !busy()) await loginPage();
    } finally {
      checking = false;
      retryLiveState();
      if (boardTicket !== boardMoveRevision) void checkChanges();
    }
  }
  function pollWorkspace() {
    if (lifetime.signal.aborted || document.hidden || !state) return;
    // Inbox feeds can finish while the board is still loading or reconciling an edit.
    void loadNotifications();
    refreshOpenTaskComments();
    if (ui.page === 'feedback') void feedbackPage?.refresh();
    if (ui.page === 'team-report') void teamReportPage?.refresh();
    if (ui.page === 'public-projects') publicDirectory?.refresh();
    if (!changingInvitations.size) void loadCollaborations();
    void checkChanges();
  }
  const pollTimer = setInterval(pollWorkspace, 15000);
  window.addEventListener('focus', pollWorkspace, listeners);
  document.addEventListener('visibilitychange', pollWorkspace, listeners);
  async function start() {
    restorePublicCopyHandoff();
    const resetToken = readResetToken();
    if (resetToken) return loginPage(resetToken);
    const url = new URL(location.href);
    if (url.searchParams.get('forgot') === '1') {
      url.searchParams.delete('forgot');
      history.replaceState(history.state, '', url);
      return loginPage(null, '', false, true);
    }
    shareInvite = readShareInvite();
    if (new URLSearchParams(url.hash.slice(1)).get(googleContinuation) === '1') {
      url.hash = '';
      history.replaceState(history.state, '', url);
      return startGoogleAuth(shareInvite);
    }
    const signInRequested = url.searchParams.get('signin') === '1';
    const googleResult = url.searchParams.get('auth');
    if (googleResult === 'google-success' || googleResult === 'google-error' || googleResult === 'google-setup') {
      shareInvite ??= restoreGoogleShareInvite(sessionStorage.getItem('meteam-google-invite'));
      const savedCollaboration = sessionStorage.getItem(googleCollaborationKey);
      sessionStorage.removeItem(googleCollaborationKey);
      if (savedCollaboration && !linkedCollaboration) {
        url.searchParams.set(collaborationQuery, savedCollaboration);
        linkedCollaboration = readCollaborationId(url);
        if (linkedCollaboration) { url.pathname = workspaceRoutePath('shared'); ui.page = 'shared'; }
        else url.searchParams.delete(collaborationQuery);
        history.replaceState(history.state, '', url);
      }
      const taskId = sessionStorage.getItem(googleTaskLinkKey);
      sessionStorage.removeItem(googleTaskLinkKey);
      const boardPath = sessionStorage.getItem(googleTaskBoardLinkKey);
      sessionStorage.removeItem(googleTaskBoardLinkKey);
      const boardUrl = boardPath?.startsWith(workspacePath) ? new URL(boardPath, url.origin) : null;
      const boardId = boardUrl && readTaskBoardLink(boardUrl);
      if (boardId) {
        const route = parseWorkspaceRoute(boardUrl.pathname);
        url.pathname = workspaceRoutePath(route.page, route.projectId);
        url.searchParams.set(taskBoardQuery, boardId);
        const linkedTask = readTaskLink(boardUrl);
        if (linkedTask) url.searchParams.set('task', linkedTask);
        else url.searchParams.delete('task');
        Object.assign(ui, route);
        history.replaceState(history.state, '', url);
      } else if (taskId && /^[\w-]{1,128}$/.test(taskId)) {
        const taskUrl = new URL(taskLinkPath(taskId), url.origin);
        url.pathname = taskUrl.pathname;
        url.searchParams.set('task', taskId);
        ui.page = 'tasks';
        history.replaceState(history.state, '', url);
      }
      if (googleResult === 'google-setup') return loginPage(null, '', true);
      sessionStorage.removeItem('meteam-google-invite');
      const reason = url.searchParams.get('reason');
      url.searchParams.delete('auth'); url.searchParams.delete('reason');
      history.replaceState(history.state, '', url);
      if (googleResult === 'google-error') {
        const message = reason === 'email' ? 'เลือกบัญชี Gmail หรือ Google Workspace ที่ยืนยันอีเมลแล้ว' :
          reason === 'existing' ? 'Google ที่เลือกเชื่อมกับบัญชี MeTeam นี้ไม่ได้ กรุณาใช้ Google ที่เคยเชื่อมหรือเข้าสู่ระบบด้วยรหัสผ่าน MeTeam' :
            'MeTeam ยืนยันการเข้าสู่ระบบด้วย Google ไม่สำเร็จ กรุณากดปุ่ม Google เพื่อเริ่มใหม่';
        return loginPage(null, message);
      }
    }
    linkedWorkLocation = new URL(location.href);
    try { await refresh(signInRequested, initialRead); }
    catch (e) {
      if (e.status !== 401) throw e;
      return loginPage();
    }
    if (!state) return;
    if (signInRequested) clearSignInRequest();
    if (shareInvite) navigate('shared');
    else if (linkedCollaboration && ui.page !== 'shared') navigate('shared', null, '', 'replace');
    await openLinkedTask();
    restoreAuditFromLocation();
    openBillingReturn();
  }
  window.addEventListener('popstate', async event => {
    const destination = new URL(location.href);
    workspaceTraversal = {
      href: destination.href,
      entry: {meteamWorkspace:event.state?.meteamWorkspace,meteamProfileReturn:event.state?.meteamProfileReturn},
    };
    const nextCollaboration = readCollaborationId(destination);
    const sameCollaboration = linkedCollaboration === nextCollaboration;
    linkedCollaboration = nextCollaboration;
    focusedCollaboration = null;
    if (!state) {
      // This tab may have seen sign-out before a new account signed in elsewhere.
      if (initialWorkspaceScope(destination) === undefined || !app.querySelector('.login-page')) return;
      try { await enter(true); }
      catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) notify(error.message,'เปิดพื้นที่ทำงานไม่ได้');
      }
      return;
    }
    const route = parseWorkspaceRoute(destination.pathname);
    if (!route) return navigate('overview', null, '', 'replace');
    if ((route.page === 'shared' || route.page === 'profile' || route.page === 'feedback' || route.page === 'public-projects') && state.user.demo) return navigate('overview', null, '', 'replace');
    if (!sameCollaboration) void loadCollaborations(true);
    const matched = route.page === 'project' && route.projectId ? state.projects.find(p => p.id === route.projectId) : undefined;
    const nextWorkspace = matched && state.workspaces.some(w => w.id === matched.workspaceId)
      ? matched.workspaceId : preferredWorkspace(state,event.state);
    const sameWorkspace = nextWorkspace === ui.workspaceId;
    const nextScope = projectScopeForRoute(route,destination);
    const sharedWorkAlreadyLoaded = stateScope === sharedOverviewScope && nextScope === null && route.page === 'shared'
      && [readTaskBoardLink(destination),readTaskLink(destination)].every(id=>!id || state.tasks.some(task=>task.id === id));
    if (route.page === ui.page && route.projectId === ui.projectId && sameWorkspace && sameCollaboration && (stateScope === nextScope || sharedWorkAlreadyLoaded)) {
      if (scopeError) return;
      if (ui.page === 'feedback') { render(); return; }
      if (ui.page === 'profile') syncProfileReturnLink();
      const previousBoard = taskBoardId;
      if (restoreTaskBoard()) {
        closeTaskDialog();
        syncRouteUrl('replace');
        render();
        focusBoardSource(taskBoardId ? null : previousBoard);
      }
      await openLinkedTask(true);
      restoreAuditFromLocation();
      return;
    }
    const verifyWorkspace = !sameWorkspace || ui.page === 'profile' && route.page !== 'profile';
    if (!sameWorkspace) closeTaskDialog();
    ui.workspaceId = nextWorkspace;
    if (route.page === 'project' && route.projectId && matched && state.workspaces.some(w => w.id === matched.workspaceId)) {
      await navigate('project', matched.id, '', 'none', verifyWorkspace);
    } else if (route.page === 'project') {
      destination.pathname = workspaceRoutePath('overview');
      for (const key of auditLocationKeys) destination.searchParams.delete(key);
      await navigate('overview', null, '', 'replace', verifyWorkspace);
    } else {
      await navigate(route.page, route.projectId, '', 'none', verifyWorkspace);
    }
    if (location.href === destination.href && state && !scopeError && stateScope === projectScope()) {
      focusLinkedCollaboration(); await openLinkedTask(true); restoreAuditFromLocation();
    }
  }, listeners);
  window.addEventListener('hashchange', () => {
    const token = readResetToken();
    if (token) { void loginPage(token); return; }
    const incoming = readShareInvite();
    if (incoming === null) return;
    shareInvite = incoming;
    if (!state || state.user.demo) void loginPage();
    else navigate('shared');
  }, listeners);
  start().catch(e => {
    if (lifetime.signal.aborted) return;
    setPageTitle('เปิดพื้นที่ทำงานไม่ได้');
    app.innerHTML = '<main class="startup"><img src="/api/branding/logo" alt="" width="40" height="40"><p>เปิดพื้นที่ทำงานไม่ได้</p><button class="secondary">ลองใหม่</button></main>';
    app.querySelector('button').onclick = () => location.reload();
    app.querySelector('button').focus();
    notify(e.message, 'เปิดพื้นที่ทำงานไม่ได้');
  });
  return () => {
    ++generation;
    lifetime.abort();
    clearBoardCardDrag();
    resetNotifications();
    invitationSession.abort();
    clearInterval(pollTimer);
    clearNotices();
    setLoadingNotice(progressHost);
    syncTaskAccess(null);
    closeShareDialog();
    closeMcpDialog();
    closeDialog();
    closeImport?.();
    profilePage?.dispose();
    clearGuideHost();
    stopRecentProjectRead();
    closeThemeEditor?.();
    paintTheme(document.documentElement);
  };
}
