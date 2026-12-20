import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { atomic, readSnapshot, rows, type Store } from './mongo.ts';
import { currentUser, startSession, signOut, authenticate, createAccount, registrationCredentials, checkRegistrationAvailability, invite, joinGroup, removeMember, leaveTeam, transferTeamOwnership, editProfile, changePassword } from './accounts.ts';
import { editProjectSequence } from './project-sequence.ts';
import { isTaskBoardStatus } from '../shared/task-board.ts';
import { decideProjectMembership, readProjectDiscovery, requestProjectMembership, saveProjectDiscovery } from './project-discovery.ts';
import { listOwnFeedback, readFeedbackReceipt, readOwnFeedback, replyToOwnFeedback, setOwnFeedbackRead, submitFeedback } from './feedback.ts';
import { workspaceEvents, workspaceEventVisible } from './workspace-events.ts';
import { commitProjectImport, previewProjectImport } from './project-import.ts';
import { projectImportCommitPath, projectImportPreviewPath } from '../shared/project-import.ts';
import { applyTrackedBoardMove, readBoardMoveReceipt } from './board-move-receipts.ts';
import { createWorkspace, editTeam, createProject, projectCreationQuota, editProject, editProjectAssignees, reviewProjectWithdrawal, editProjectMember, editTask, editTaskBoard, readBoardColumnTitle, reviewBoardColumnDeletion, editChecklist, readChecklistSubmission, deleteTask, reviewTaskDeletion, restoreTask, addComment, readCommentSubmission, taskDetails, undoField, organizeTaskFolder, deleteProject, reviewProjectDeletion, moveTaskCard, editWorkContribution, reviewTaskProjectMove, moveRootTaskProject } from './tasks.ts';
import { readQuickTaskCreationReceipt, submitTaskCreation, taskCreationInput } from './task-creation.ts';
import { changeProjectFolder, createTaskFolder, deleteTaskFolder, renameTaskFolder } from './task-folders.ts';
import { copyTeamPlan } from './task-plan-copy.ts';
import { moveProject } from './project-move.ts';
import { readProjectOperationReceipt } from './project-operation-receipts.ts';
import { ApiError, choice, stringField } from './tasks.ts';
import { idField, noAccess } from './task-validation.ts';
import { getState } from './state.ts';
import { readMemberProfile } from './member-profiles.ts';
import { readRecentProjects } from './recent-projects.ts';
import { readTeamWorkReport } from './team-work-report.ts';
import { createDemo } from './seed.ts';
import { getReminders, updateReminders } from './reminders.ts';
import { getNotifications, updateNotifications } from './notifications.ts';
import { loadThemeImage, saveTheme } from './theme.ts';
import { changePlanningPoker, readPlanningPoker } from './planning-poker.ts';
import { checkOrigin, readJson } from './request.ts';
import { addTaskAttachments, loadCommentImage, loadFileAttachment, postCommentWithAttachments, removeTaskAttachment, saveTaskWithAttachments, type ImageService } from './comment-files.ts';
import { sendFileAttachment } from './attachments.ts';
import { readJsonResponse } from './read-response.ts';
import { ImageStorageError, redirectImage } from './image-resource.ts';
import * as resource from './resource.ts';
import { cleanupAfterCommit, cleanupQueuedImages, handleEntityImage } from './entity-images.ts';
import { deleteWorkspace } from './workspace-deletion.ts';
import { handleRecovery, issueRecoveryCodes } from './recovery.ts';
import { verificationMail } from './recovery-mail.ts';
import { beginEmailVerification, confirmEmailVerification, resendEmailVerification } from './email-verification.ts';
import { googleAuthOptions, handleGoogleAuth } from './google-auth.ts';
import { googleSetupPath } from '../shared/account.ts';
import { workspacePath } from '../shared/routes.ts';
import { readProjectAudit } from './project-audit.ts';
import { decideProjectPublication, getProjectPublication, getProjectPublicVisibility, previewProjectPublication, readPublicProject, requestProjectPublication, setProjectPublicVisibility } from './project-publication.ts';
import { followPublicProject, readPublicProjectDirectory } from './public-project-directory.ts';
import { copyPublicProject } from './public-project-template.ts';
import { editProjectDonate, getProjectDonate } from './project-donate.ts';
import { publicProjectDirectoryPath, publicProjectKeyPattern, publicProjectPage } from '../shared/project-publication.ts';
import { sendPublicProjectPage } from './public-project-page.ts';
import { handlePublicProjectAsset } from './public-project-assets.ts';
import { editWorkAccess, getWorkAccess, migrateWorkImages } from './work-access.ts';
import { brandingImageDefaults, parseBrandingImagePath } from '../shared/branding.ts';
import { beginCheckout, billingConfig, billingStatus, receiveMeCoinBillingEvent, receiveStripeEvent } from './billing.ts';
import { meCoinConfig } from './me-coin-billing.ts';
import { donationReceipt, getDonateOption, startDonation, teamDonationReport } from './donate-checkout.ts';
import { handleMcp, mcpProjectTokenEndpoint } from './mcp.ts';
import { createProjectMcpConnection, listProjectMcpConnections, revokeProjectMcpConnection } from './mcp-project-tokens.ts';
import { acceptProjectInvite, findProjectInviteRecipients, inviteToProject, listAccountProjectInvites, listProjectShares, revokeProjectShare } from './project-invitations.ts';
import { acceptTaskInvite, findTaskInviteRecipients, inviteToTask, listAccountTaskInvites, listTaskShares, redeemTaskInviteCode, revokeTaskInviteCode, revokeTaskShare, taskShareMail, updateTaskShare } from './task-invitations.ts';
import { findTeamInviteRecipients, teamInviteRecipientImagePath, teamInviteRecipientsPath } from './team-invitation-search.ts';
import { createCollaborationInvitation, createProjectJoinCode, editProjectGuest, listCollaborationInvitations, listPendingProjectInvitations, listProjectGuests, listProjectInvitationCandidates, listProjectPeopleRoster, previewProjectJoinCode, redeemProjectJoinCode, updateCollaborationInvitation } from './collaboration-invitations.ts';
import { pendingProjectInvitationImagePath, readCollaborationId } from '../shared/collaboration.ts';

const taskSharePath = /^\/api\/tasks\/([\w-]+)\/shares(?:\/([\w-]+))?$/;
const projectSharePath = /^\/api\/projects\/([\w-]+)\/shares(?:\/([\w-]+))?$/;
const projectDeleteReviewPath = /^\/api\/projects\/([\w-]+)\/delete-review$/;
const projectOperationReceiptPath = /^\/api\/projects\/([\w-]+)\/operation-receipts\/([^/]*)$/;
const taskDeleteReviewPath = /^\/api\/tasks\/([\w-]+)\/delete-review$/;
const taskProjectMoveReviewPath = /^\/api\/tasks\/([\w-]+)\/project-move$/;
const taskCreationReceiptPath = /^\/api\/tasks\/creation-receipts\/([^/]*)$/;
const taskCommentSubmissionPath = /^\/api\/tasks\/([\w-]+)\/comment-submissions\/([^/]*)$/;
const taskChecklistSubmissionPath = /^\/api\/tasks\/([\w-]+)\/checklist-submissions\/([^/]*)$/;
const planningPokerPath = /^\/api\/tasks\/([\w-]+)\/planning-poker$/;
const projectMcpPath = /^\/api\/projects\/([\w-]+)\/mcp-tokens(?:\/([\w-]+))?$/;
const inviteRecipientPath = /^\/api\/(tasks|projects)\/([\w-]+)\/invite-recipients$/;
const collaborationInvitationsPath = '/api/collaboration/invitations';
const collaborationInvitationPath = /^\/api\/collaboration\/invitations\/([\w-]+)$/;
const memberProfilePath = /^\/api\/workspaces\/([\w-]+)\/members\/([\w-]+)\/profile$/;
const recentProjectsPath = /^\/api\/workspaces\/([\w-]+)\/recent-projects$/;
const teamWorkReportPath = /^\/api\/workspaces\/([\w-]+)\/work-report$/;
const publicProjectFollowPath = new RegExp(`^/api/public-projects/(${publicProjectKeyPattern})/follow$`);
const publicProjectCopyApiPath = new RegExp(`^/api/public-projects/(${publicProjectKeyPattern})/copy$`);

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function rateLimiter() {
  const requests = new Map<string, { count: number, until: number }>();
  return (req: IncomingMessage, action: string, limit = action === '/api/login' ? 60 : 30) => {
    const now = Date.now();
    const key = req.socket.remoteAddress + '/' + action;
    const entry = requests.get(key) ?? { count: 0, until: now + 600000 };
    if (entry.until <= now) { entry.count = 0; entry.until = now + 600000; }
    if (++entry.count > limit) throw new ApiError(429, 'กรุณารอสักครู่แล้วลองใหม่อีกครั้ง');
    requests.set(key, entry);
    if (requests.size > 1024) for (const [ip, item] of requests) if (item.until <= now) requests.delete(ip);
  };
}

async function completeRegistration(store: Store, req: IncomingMessage, res: ServerResponse, credentials: Awaited<ReturnType<typeof registrationCredentials>>, verified: boolean) {
  const id = await createAccount(store, { ...credentials, ...(verified ? { emailVerifiedAt: Date.now() } : {}) });
  await startSession(store, req, res, id);
  return { id };
}

async function route(store: Store, req: IncomingMessage, res: ServerResponse, url: URL, body: Record<string, any>, getShareMail: typeof taskShareMail) {
  const path = url.pathname;
  const method = req.method;
  const user = await currentUser(store, req);
  if (method === 'POST' && ['/api/demo', '/api/login'].includes(path)) {
    if (path === '/api/demo' && user?.demo) return { id: user.id };
    const id = path === '/api/demo' ? await createDemo(store) : await authenticate(store, body);
    await startSession(store, req, res, id);
    return { id };
  }
  if (method === 'POST' && path === '/api/logout') { await signOut(store, req, res); return { ok: true }; }
  if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
  if (method === 'PATCH' && path === '/api/profile') return editProfile(store, user, body);
  if (method === 'POST' && path === '/api/profile/password') {
    await changePassword(store, user, body);
    await startSession(store, req, res, user.id);
    return { ok: true, recoveryCodes: await issueRecoveryCodes(store, user.id) };
  }
  const memberProfile = method === 'GET' && memberProfilePath.exec(path);
  if (memberProfile) return readMemberProfile(store,idField(memberProfile[1]),user.id,idField(memberProfile[2]));
  if (method === 'GET' && path === '/api/state') {
    const summary = url.searchParams.get('view') === 'summary';
    const projectId = summary && url.searchParams.get('projectId');
    const sharedProjectId = summary && url.searchParams.get('sharedProjectId');
    const sharedOverview = summary && url.searchParams.get('sharedOverview') === '1';
    const teamReport = summary && url.searchParams.get('teamReport') === '1';
    if ([projectId,sharedProjectId,sharedOverview,teamReport].filter(Boolean).length > 1) throw new ApiError(400,'ระบุขอบเขตงานได้ทีละรายการ');
    return getState(store,user,summary,{
      projectId:projectId ? idField(projectId) : undefined,
      sharedProjectId:sharedProjectId ? idField(sharedProjectId) : undefined,
      sharedOverview,
      teamReport,
      deferInvites:url.searchParams.get('deferInvites') === '1',
      deferProfiles:summary && url.searchParams.get('deferProfiles') === '1',
    });
  }
  if (method === 'GET' && path === collaborationInvitationsPath) {
    const queue = await listCollaborationInvitations(store,user,Boolean(getShareMail()),readCollaborationId(url));
    const feed = url.searchParams.get('includeAccount') === '1' ? {...queue,accountId:user.id} : queue;
    if (user.demo || url.searchParams.get('includeLegacy') !== '1') return feed;
    const tasks = await listAccountTaskInvites(store,user.id);
    const projects = await listAccountProjectInvites(store,user.id);
    return {...feed,legacy:{tasks,projects}};
  }
  if (method === 'GET' && path === '/api/reminders') return getReminders(store, user.id);
  if (method === 'PATCH' && path === '/api/reminders') return updateReminders(store, user.id, body);
  if (method === 'GET' && path === '/api/notifications') {
    const feed = await getNotifications(store,user.id);
    return url.searchParams.get('includeAccount') === '1' ? {...feed,accountId:user.id} : feed;
  }
  if (method === 'PATCH' && path === '/api/notifications') return updateNotifications(store, user.id, body);
  if (method === 'PATCH' && path === '/api/settings') {
    const accent = choice(body.accent ?? user.accent, ['green', 'blue']);
    const mode = choice(body.mode ?? user.mode, ['light', 'dark', 'system']);
    await rows(store, 'users').updateOne({ _id: user.id }, {
      $set: { accent, mode, themeRevision: randomUUID(), ...(body.accent == null ? {} : { 'theme.accent': accent }) },
    }, { session: store.session });
    return { ok: true };
  }
  if (method === 'POST' && path === '/api/workspaces') {
    if (user.demo && body.type === 'group') throw new ApiError(403, 'กรุณาสมัครสมาชิกหรือเข้าสู่ระบบก่อนสร้างทีม');
    return { id: await createWorkspace(store, user.id, body) };
  }
  const recentProjects = method === 'GET' && recentProjectsPath.exec(path);
  if (recentProjects) return readRecentProjects(store,user.id,recentProjects[1]);
  const teamWorkReport = method === 'GET' && teamWorkReportPath.exec(path);
  if (teamWorkReport) {
    if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
    return readTeamWorkReport(store,user.id,teamWorkReport[1],url.searchParams);
  }
  const team = /^\/api\/workspaces\/([\w-]+)$/.exec(path);
  if (method === 'PATCH' && team) {
    if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
    return editTeam(store, user.id, team[1], body);
  }
  if (method === 'POST' && path === '/api/projects') return { id: await createProject(store, user.id, body) };
  const projectDeleteReview = method === 'GET' && projectDeleteReviewPath.exec(path);
  if (projectDeleteReview) return reviewProjectDeletion(store,user.id,projectDeleteReview[1],url.searchParams.get('expectedWorkspaceId') ?? undefined);
  const projectOperation = method === 'GET' && projectOperationReceiptPath.exec(path);
  if (projectOperation) return readProjectOperationReceipt(store,user.id,projectOperation[1],projectOperation[2]);
  const taskDeleteReview = method === 'GET' && taskDeleteReviewPath.exec(path);
  if (taskDeleteReview) return reviewTaskDeletion(store,user.id,taskDeleteReview[1]);
  const creationQuota = /^\/api\/workspaces\/([\w-]+)\/project-quota$/.exec(path);
  if (method === 'GET' && creationQuota) return projectCreationQuota(store,user.id,creationQuota[1]);
  const projectAudit = /^\/api\/projects\/([\w-]+)\/audit$/.exec(path);
  if (projectAudit && method === 'GET' && !user.demo) return readProjectAudit(store,user.id,projectAudit[1],url.searchParams);
  if (path === '/api/public-projects' && method === 'GET') {
    return readSnapshot(store,tx=>readPublicProjectDirectory(tx,user,url.searchParams));
  }
  const publicFollow = method === 'PATCH' && publicProjectFollowPath.exec(path);
  if (publicFollow) return followPublicProject(store,user,publicFollow[1],body.followed);
  const publicCopy = method === 'POST' && publicProjectCopyApiPath.exec(path);
  if (publicCopy) return copyPublicProject(store,user,publicCopy[1],body);
  const publication = /^\/api\/projects\/([\w-]+)\/publication(?:\/(preview|visibility))?$/.exec(path);
  if (publication) {
    const [,projectId,action] = publication;
    if (action === 'visibility' && method === 'GET') return getProjectPublicVisibility(store,user,projectId);
    if (action === 'visibility' && method === 'PATCH') return setProjectPublicVisibility(store,user,projectId,body);
    if (action === 'preview' && method === 'POST') return previewProjectPublication(store,user,projectId,body);
    if (!action && method === 'GET') return getProjectPublication(store,user,projectId,
      url.searchParams.get('notification') ?? undefined,url.searchParams.get('requestId') ?? undefined);
    if (!action && method === 'POST') return requestProjectPublication(store,user,projectId,body);
    if (!action && method === 'PATCH') return decideProjectPublication(store,user,projectId,body);
  }
  const donate = /^\/api\/projects\/([\w-]+)\/donate$/.exec(path);
  if (donate && method === 'GET') return getProjectDonate(store,user,donate[1]);
  if (donate && method === 'PATCH') return editProjectDonate(store,user,donate[1],body);
  const sequence = /^\/api\/projects\/([\w-]+)\/sequence$/.exec(path);
  if (sequence && method === 'PATCH') return editProjectSequence(store,user.id,sequence[1],body);
  const discovery = /^\/api\/projects\/([\w-]+)\/discovery$/.exec(path);
  if (discovery && method === 'GET') return readProjectDiscovery(store,user,discovery[1]);
  if (discovery && method === 'PATCH') return saveProjectDiscovery(store,user,discovery[1],body);
  const joinRequests = /^\/api\/projects\/([\w-]+)\/join-requests$/.exec(path);
  if (joinRequests && method === 'POST') return requestProjectMembership(store,user,joinRequests[1],body);
  if (joinRequests && method === 'PATCH') return decideProjectMembership(store,user,joinRequests[1],body);
  const projectAssignees = /^\/api\/projects\/([\w-]+)\/assignees$/.exec(path);
  if (projectAssignees && method === 'GET' && url.searchParams.get('withdrawalReview') === '1') return reviewProjectWithdrawal(store,user.id,projectAssignees[1]);
  if (projectAssignees && method === 'PATCH') return editProjectAssignees(store, user.id, projectAssignees[1], body);
  const projectMembers = /^\/api\/projects\/([\w-]+)\/members$/.exec(path);
  if (projectMembers && method === 'PATCH') return editProjectMember(store, user.id, projectMembers[1], body);
  const projectGuests = /^\/api\/projects\/([\w-]+)\/guests$/.exec(path);
  const projectJoinCode = /^\/api\/projects\/([\w-]+)\/join-code$/.exec(path);
  if (projectJoinCode && method === 'POST') return createProjectJoinCode(store,user,projectJoinCode[1],body);
  if (method === 'POST' && path === '/api/project-join-code/preview') return previewProjectJoinCode(store,user,body.token);
  const pendingProjectInvitations = /^\/api\/projects\/([\w-]+)\/pending-invitations$/.exec(path);
  if (pendingProjectInvitations && method === 'GET' && !user.demo) return listPendingProjectInvitations(store,user,pendingProjectInvitations[1]);
  const projectPeopleRoster = /^\/api\/projects\/([\w-]+)\/people-roster$/.exec(path);
  if (projectPeopleRoster && method === 'GET' && !user.demo) return listProjectPeopleRoster(store,user.id,projectPeopleRoster[1]);
  const projectInvitationCandidates = /^\/api\/projects\/([\w-]+)\/invitation-candidates$/.exec(path);
  if (projectInvitationCandidates && method === 'GET' && !user.demo) {
    return listProjectInvitationCandidates(store,user.id,projectInvitationCandidates[1],url.searchParams.get('includeIdentity') === '1');
  }
  if (projectGuests && method === 'GET') return listProjectGuests(store,user.id,projectGuests[1]);
  if (projectGuests && method === 'PATCH') return editProjectGuest(store,user.id,projectGuests[1],body);
  const advisorProject = /^\/api\/projects\/([\w-]+)\/advisor-tasks$/.exec(path);
  if (method === 'POST' && (advisorProject || path === '/api/tasks')) {
    const result = await submitTaskCreation(store,user.id,await taskCreationInput(body,advisorProject?.[1],[],!advisorProject));
    return {id:result.id};
  }
  const projectMove = /^\/api\/projects\/([\w-]+)\/move$/.exec(path);
  if (projectMove && method === 'POST') {
    if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
    return moveProject(store,user.id,projectMove[1],body.destinationId,body.review,body.expectedWorkspaceId,body.requestId);
  }
  const project = /^\/api\/projects\/([\w-]+)$/.exec(path);
  if (method === 'PATCH' && project) {
    await editProject(store, user.id, project[1], body);
    return { ok: true };
  }
  const group = /^\/api\/workspaces\/([\w-]+)\/(invites|remove-member|leave|transfer-ownership)$/.exec(path);
  if (method === 'POST' && group) {
    if (group[2] === 'leave') return leaveTeam(store, user, group[1]);
    if (group[2] === 'transfer-ownership') return transferTeamOwnership(store,user,group[1],body);
    return group[2] === 'invites' ? invite(store, user, group[1]) : removeMember(store, user, group[1], body);
  }
  if (method === 'POST' && path === '/api/task-folders') return createTaskFolder(store, user.id, body.name);
  const projectFolder = /^\/api\/projects\/([\w-]+)\/task-folders(?:\/([\w-]+))?$/.exec(path);
  if (projectFolder && (method === 'POST' && !projectFolder[2] || (method === 'PATCH' || method === 'DELETE') && projectFolder[2])) {
    if (user.demo) throw noAccess();
    if (method === 'POST' && Object.keys(body).some(key=>key !== 'name' && key !== 'moveFrom')) {
      throw new ApiError(400,'กรุณาโหลดหน้าโปรเจกต์ล่าสุดก่อนสร้างหรือย้ายโฟลเดอร์');
    }
    return changeProjectFolder(store,user.id,projectFolder[1],projectFolder[2],method,body.name,body.moveFrom);
  }
  const folder = /^\/api\/task-folders\/([\w-]+)$/.exec(path);
  if (folder && method === 'PATCH') {
    await renameTaskFolder(store, user.id, folder[1], body.name);
    return { ok: true };
  }
  if (folder && method === 'DELETE') {
    await deleteTaskFolder(store, user.id, folder[1]);
    return { ok: true };
  }
  if (method === 'POST' && path === '/api/task-shares/accept') return acceptTaskInvite(store, user, body.token, body.inviteId);
  if (method === 'POST' && path === '/api/project-shares/accept') return acceptProjectInvite(store,user,body.token,body.inviteId);
  const projectShare = projectSharePath.exec(path);
  if (projectShare) {
    const [, projectId, shareId] = projectShare;
    if (method === 'GET' && !shareId) return { ...await listProjectShares(store,user,projectId), emailAvailable:Boolean(getShareMail()) };
    if (method === 'DELETE' && shareId) return revokeProjectShare(store,user,projectId,shareId);
  }
  const inviteRecipients = inviteRecipientPath.exec(path);
  if (method === 'GET' && inviteRecipients) {
    const query = new URL(req.url, 'http://localhost').searchParams.get('q');
    const [, kind, id] = inviteRecipients;
    return kind === 'projects' ? findProjectInviteRecipients(store, user, id, query)
      : findTaskInviteRecipients(store, user, id, query);
  }
  const teamInviteRecipients = method === 'GET' && teamInviteRecipientsPath.exec(path);
  if (teamInviteRecipients) {
    const projectId = url.searchParams.get('projectId');
    return findTeamInviteRecipients(store,user,teamInviteRecipients[1],url.searchParams.get('q'),projectId !== null ? idField(projectId) : undefined);
  }
  const inviteCode = /^\/api\/tasks\/([\w-]+)\/invite-codes\/([\w-]+)$/.exec(path);
  if (method === 'DELETE' && inviteCode) return revokeTaskInviteCode(store, user, inviteCode[1], inviteCode[2]);
  const share = taskSharePath.exec(path);
  if (share) {
    const [, taskId, shareId] = share;
    if (method === 'GET' && !shareId) return { ...await listTaskShares(store, user, taskId), emailAvailable: Boolean(getShareMail()) };
    if (method === 'PATCH' && shareId) return updateTaskShare(store, user, taskId, shareId, body);
    if (method === 'DELETE' && shareId) return revokeTaskShare(store, user, taskId, shareId);
  }
  const commentRequest = method === 'GET' && taskCommentSubmissionPath.exec(path);
  if (commentRequest) return readCommentSubmission(store,user.id,commentRequest[1],commentRequest[2]);
  const checklistRequest = method === 'GET' && taskChecklistSubmissionPath.exec(path);
  if (checklistRequest) {
    return readChecklistSubmission(store,user.id,checklistRequest[1],checklistRequest[2],url.searchParams.get('expectedDraftScope') ?? undefined);
  }
  const taskProjectMove = method === 'GET' && taskProjectMoveReviewPath.exec(path);
  if (taskProjectMove) return reviewTaskProjectMove(store,user.id,taskProjectMove[1],url.searchParams.get('expectedWorkspaceId') ?? undefined);
  const taskCreationReceipt = method === 'GET' && taskCreationReceiptPath.exec(path);
  if (taskCreationReceipt) return readQuickTaskCreationReceipt(store,user.id,taskCreationReceipt[1]);
  const poker = planningPokerPath.exec(path);
  if (poker && method === 'GET') return readPlanningPoker(store, user.id, poker[1]);
  if (poker && method === 'POST') return changePlanningPoker(store, user.id, poker[1], body);
  const task = /^\/api\/tasks\/([\w-]+)(?:\/(comments|restore|undo|board|board-status|board-move|folder|copy-plan|checklist|advisor-details|parent|work-access|contributors))?$/.exec(path);
  if (task) {
    const [, id, action] = task;
    if (method === 'GET' && !action) return taskDetails(store,user.id,id,url.searchParams.get('includeDraftContext') === '1');
    if (action === 'work-access' && method === 'GET') return getWorkAccess(store,user,id);
    if (action === 'work-access' && method === 'PATCH') return editWorkAccess(store,user,id,body);
    if (action === 'contributors' && method === 'PATCH') return editWorkContribution(store,user.id,id,body);
    if (method === 'POST' && action === 'comments') {
      const posted = await addComment(store,user.id,id,body);
      return {id:posted.id};
    }
    if (method === 'POST' && action === 'restore') { await restoreTask(store, user.id, id, body.version); return { ok: true }; }
    if (method === 'POST' && action === 'copy-plan') {
      if (user.demo) throw noAccess();
      return copyTeamPlan(store,user.id,id,body.requestId);
    }
    if (method === 'POST' && action === 'undo') { await undoField(store, user.id, id, body); return { ok: true }; }
    if (method === 'GET' && action === 'board-move') return readBoardMoveReceipt(store,user.id,id,url.searchParams.get('moveId'));
    if (method === 'GET' && action === 'board') {
      const column = url.searchParams.get('columnTitle');
      return column !== null ? readBoardColumnTitle(store,user.id,id,column)
        : reviewBoardColumnDeletion(store,user.id,id,url.searchParams.get('deleteColumn') ?? '');
    }
    if (method === 'PATCH' && action === 'board') {
      const apply = () => editTaskBoard(store,user.id,id,body);
      const {action:change,columnId,sourceColumnId,taskId,taskIds,anchorId,after,confirmResponsibility,moveId,expectedPosition} = body;
      if (change === 'place' || change === 'move') {
        await applyTrackedBoardMove(store,user.id,id,moveId,
          {change,columnId,sourceColumnId,taskId,taskIds,anchorId,after,confirmResponsibility,expectedPosition},apply);
      } else if (change === 'complete-empty-board' || change === 'move-empty-board') {
        const {version} = body;
        const status = change === 'complete-empty-board' ? 'done' : columnId;
        if (!isTaskBoardStatus(status)) throw new ApiError(400,'สถานะปลายทางของการ์ดพิเศษไม่ถูกต้อง');
        await applyTrackedBoardMove(store,user.id,id,moveId,{change,version,confirmResponsibility,...(change === 'move-empty-board' && {columnId})},
          () => editTask(store,user.id,id,{status,version,confirmResponsibility},null,'empty'));
      } else await apply();
      return {ok:true};
    }
    if (method === 'PATCH' && action === 'parent') return moveTaskCard(store,user.id,id,body);
    if (method === 'PATCH' && action === 'advisor-details') {
      await editTask(store,user.id,id,body,null,false,true);
      return {ok:true};
    }
    if (method === 'PATCH' && action === 'checklist') return editChecklist(store, user.id, id, body);
    if (method === 'PATCH' && action === 'board-status') {
      const {status,version,confirmResponsibility,moveId} = body;
      await applyTrackedBoardMove(store,user.id,id,moveId,{change:'board-status',status,version,confirmResponsibility},
        () => editTask(store,user.id,id,{status,version,confirmResponsibility},null,'main'));
      return { ok: true };
    }
    if (method === 'PATCH' && action === 'folder') {
      if (user.demo && Object.hasOwn(body,'projectFolderId')) throw noAccess();
      return organizeTaskFolder(store,user.id,id,body);
    }
    if (method === 'PATCH' && !action) {
      if (Object.hasOwn(body,'expectedProjectMove')) await moveRootTaskProject(store,user.id,id,body);
      else await editTask(store,user.id,id,body);
      return {ok:true};
    }
    if (method === 'DELETE' && !action) { await deleteTask(store, user.id, id, body.version, body.review); return { ok: true }; }
  }
  throw new ApiError(404, 'ไม่พบ API ที่เรียกใช้');
}

export function makeApiHandler(store: Store, service: ImageService = resource, getShareMail = () => taskShareMail(store), getBilling = billingConfig,
  shutdown?:AbortSignal, getMeCoin = meCoinConfig) {
  const throttle = rateLimiter();
  const streamWorkspace = workspaceEvents(store,shutdown);
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const method = req.method;
      const publicPage = publicProjectPage.exec(path);
      if (publicPage) return await sendPublicProjectPage(store,req,res,publicPage[1]);
      if (await handlePublicProjectAsset(store,req,res,path,service)) return;
      if (path === `/api${publicProjectDirectoryPath}`) {
        res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
        if (method !== 'GET' && method !== 'HEAD') {
          res.setHeader('Allow','GET, HEAD');
          return json(res,405,{error:'หน้านี้เปิดให้อ่านอย่างเดียว'});
        }
        throttle(req,path,600);
        return json(res,200,await readSnapshot(store,tx=>readPublicProjectDirectory(tx,null,url.searchParams)));
      }
      const publicData = path.startsWith('/api/public/') && publicProjectPage.exec(path.slice('/api'.length));
      if (publicData) {
        res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
        if (method !== 'GET' && method !== 'HEAD') {
          res.setHeader('Allow','GET, HEAD');
          return json(res,405,{error:'หน้านี้เปิดให้อ่านอย่างเดียว'});
        }
        const content = await readSnapshot(store,tx=>readPublicProject(tx,publicData[1]));
        if (!content) throw new ApiError(404,'ไม่พบหน้าโปรเจกต์');
        return json(res,200,content);
      }
      if (await handleMcp(store, req, res, path, throttle)) return;
      if (!path.startsWith('/api/')) throw new ApiError(404, 'ไม่พบ API ที่เรียกใช้');
      const brandingSlot = parseBrandingImagePath(path);
      if (brandingSlot && (method === 'GET' || method === 'HEAD')) {
        const image = await rows(store, 'site_branding').findOne(
          { _id: brandingSlot }, { projection: { publicUrl: 1 } },
        );
        if (brandingSlot === 'workspace-signin-image' && !image?.publicUrl && url.searchParams.get('custom') === '1') {
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          return res.end();
        }
        return redirectImage(res, image?.publicUrl, brandingImageDefaults[brandingSlot]);
      }
      if (path === '/api/health/ready' && (method === 'GET' || method === 'HEAD')) {
        try { await store.db.command({ ping: 1 }, { signal: AbortSignal.timeout(2000) }); }
        catch { return json(res, 503, { ok: false }); }
        return json(res, 200, { ok: true });
      }
      if (method === 'POST' && path === '/api/billing/stripe/webhook') {
        await receiveStripeEvent(store, req, getBilling());
        return json(res, 200, { received: true });
      }
      if (method === 'POST' && path === '/api/billing/mecoin/webhook') {
        await receiveMeCoinBillingEvent(store, req, getMeCoin());
        return json(res, 200, { received: true });
      }
      if (method !== 'GET') checkOrigin(req);
      if (method === 'GET' && path === '/api/donate') {
        throttle(req, '/api/donate', 90);
        const receipt = url.searchParams.get('receipt');
        return json(res, 200, receipt ? await donationReceipt(store, receipt) :
          await getDonateOption(store, getMeCoin(), url.searchParams.get('project')));
      }
      if (method === 'POST' && path === '/api/donate/checkout') {
        throttle(req, path, 15);
        return json(res, 200, await startDonation(store, getMeCoin(), await readJson(req, 4096)));
      }
      const teamDonations = method === 'GET' && /^\/api\/workspaces\/([\w-]+)\/donations$/.exec(path);
      if (teamDonations) {
        const user = await currentUser(store, req);
        if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
        return json(res, 200, await readSnapshot(store, tx => teamDonationReport(tx, user, teamDonations[1])));
      }
      if (method === 'PUT' && path === '/api/theme') return json(res, 200, await saveTheme(store, req, service));
      const themeImage = /^\/api\/theme\/image\/([\da-f-]{36})$/.exec(path);
      if (method === 'GET' && themeImage) return await loadThemeImage(store, req, res, themeImage[1], service);
      const feedbackReceipt = method === 'GET' && /^\/api\/feedback\/submissions\/([\w-]+)$/.exec(path);
      const feedbackThread = /^\/api\/feedback\/threads\/([\w-]{1,128})(\/replies)?$/.exec(path);
      const feedbackStream = method === 'GET' && path === '/api/feedback/events';
      const workspaceStream = method === 'GET' && path === '/api/workspace/events';
      if (feedbackReceipt || feedbackThread || feedbackStream || workspaceStream || path === '/api/feedback') {
        const user = await currentUser(store, req);
        if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
        if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อส่งข้อเสนอแนะ');
        if (feedbackReceipt) return json(res,200,await readFeedbackReceipt(store,user.id,feedbackReceipt[1]));
        if (feedbackStream || workspaceStream) {
          checkOrigin(req);
          if (url.searchParams.has('account') && url.searchParams.get('account') !== user.id)
            throw new ApiError(409,'บัญชีที่เปิดอยู่ในแท็บนี้เปลี่ยนแล้ว กรุณาโหลดหน้าล่าสุด');
          throttle(req,`${path}/${user.id}`,90);
          return streamWorkspace(res,{
            initial:feedbackStream ? 'feedback' : 'sync',
            authorized:async ()=>{
              const viewer = await currentUser(store,req);
              return Boolean(viewer && !viewer.demo && viewer.id === user.id);
            },
            accepts:(topic,change)=>(!feedbackStream || topic === 'feedback') && workspaceEventVisible(store,user.id,topic,change),
          });
        }
        if (feedbackThread) {
          const [,id,replies] = feedbackThread;
          if (method === 'GET' && !replies) return json(res,200,await readOwnFeedback(store,user.id,id));
          if (method === 'POST' && replies) {
            throttle(req,`/api/feedback/replies/${user.id}`,45);
            return json(res,200,await replyToOwnFeedback(store,user.id,id,await readJson(req)));
          }
          if (method === 'PATCH' && !replies) {
            const {through} = await readJson(req);
            await setOwnFeedbackRead(store,user.id,id,through);
            return json(res,200,{ok:true});
          }
        } else if (method === 'GET') {
          return json(res,200,await listOwnFeedback(store,user.id,url.searchParams.get('after')));
        } else if (method === 'POST') {
          const body = await readJson(req);
          const {id,created} = await submitFeedback(store,user.id,body,()=>throttle(req,`${path}/${user.id}`,10));
          return json(res,created ? 201 : 200,{id});
        }
        throw new ApiError(405,'วิธีเรียกใช้ไม่ถูกต้อง');
      }
      if (method === 'POST' && (path === projectImportPreviewPath || path === projectImportCommitPath)) {
        const user = await currentUser(store,req);
        if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
        throttle(req,`${path}/${user.id}`,90);
        const input = await readJson(req,256*1024);
        if (path === projectImportPreviewPath) return json(res,200,await readSnapshot(store,tx=>previewProjectImport(tx,user.id,input)));
        const outcome = await atomic(store,tx=>commitProjectImport(tx,user.id,input));
        return json(res,outcome.state==='review' ? 409 : 200,outcome);
      }
      const checkout = method === 'POST' && path === '/api/billing/checkout';
      if (checkout || (method === 'GET' && path === '/api/billing')) {
        const user = await currentUser(store, req);
        if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
        const config = getBilling();
        const meCoin = getMeCoin();
        if (checkout) {
          throttle(req, `${path}/${user.id}`);
          return json(res, 200, await beginCheckout(store, user, config, await readJson(req), meCoin));
        }
        const result = await atomic(store, tx => billingStatus(tx, user, config,
          url.searchParams.get('session_id'), url.searchParams.get('workspace_id'), meCoin));
        return json(res, 200, result);
      }
      if (method === 'GET' && inviteRecipientPath.test(path)) throttle(req, '/api/tasks/invite-recipients', 150);
      if (method === 'GET' && teamInviteRecipientsPath.test(path)) throttle(req, '/api/workspaces/invite-recipients', 150);
      if (method === 'GET' && teamInviteRecipientImagePath.test(path)) throttle(req, '/api/workspaces/invite-recipients/image', 600);
      if (method === 'GET' && pendingProjectInvitationImagePath.test(path)) throttle(req, '/api/projects/pending-invitations/image', 600);
      if (method === 'POST' && ['/api/login', '/api/demo', '/api/register', '/api/password/forgot', '/api/password/reset',
        '/api/email/verify', '/api/email/resend', '/api/profile/password', '/api/profile/recovery-codes', '/api/join', '/api/task-shares/accept', '/api/project-shares/accept', googleSetupPath].includes(path)) throttle(req, path);
      if (method === 'GET' && path === '/api/auth/options') return json(res, 200, googleAuthOptions(req));
      if (await handleGoogleAuth(store, req, res, path)) return;
      if (await handleRecovery(store, req, res, path)) return;
      if (await handleEntityImage(store, req, res, path, service)) return;
      const fileRoute = /^\/api\/tasks\/([\w-]+)(?:\/comments\/([\w-]+))?\/files(?:\/([\w-]+))?$/.exec(path);
      if (fileRoute) {
        const [, taskId, commentId, fileId] = fileRoute;
        if (method === 'GET' && fileId) {
          const file = await loadFileAttachment(store, req, taskId, commentId ?? null, fileId);
          return sendFileAttachment(res,file);
        }
        if (!commentId && method === 'POST' && !fileId) return json(res, 201, await addTaskAttachments(store, req, taskId));
        if (!commentId && method === 'DELETE' && fileId) return json(res, 200, await removeTaskAttachment(store, req, taskId, fileId));
        throw new ApiError(405, 'วิธีเรียกใช้ไฟล์แนบไม่ถูกต้อง');
      }
      const imageRoute = /^\/api\/tasks\/([\w-]+)\/comments\/([\w-]+)\/image$/.exec(path);
      if (method === 'GET' && imageRoute) {
        const result = await loadCommentImage(store, req, imageRoute[1], imageRoute[2], service);
        if ('publicUrl' in result) return redirectImage(res,result.publicUrl);
        res.writeHead(200, { 'Content-Type': result.mimeType, 'Content-Length': result.bytes.length, 'Cache-Control': 'private, no-store' });
        res.end(result.bytes);
        return;
      }
      const comments = /^\/api\/tasks\/([\w-]+)\/comments$/.exec(path);
      if (/^multipart\/form-data\b/i.test(req.headers['content-type'] ?? '')) {
        if (method === 'POST' && comments) return json(res, 201, await postCommentWithAttachments(store, req, comments[1], service));
        if (method === 'POST' && path === '/api/tasks') return json(res, 201, await saveTaskWithAttachments(store, req));
        const editedTask = method === 'PATCH' && /^\/api\/tasks\/([\w-]+)$/.exec(path);
        if (editedTask) return json(res, 200, await saveTaskWithAttachments(store, req, editedTask[1]));
      }
      const body = method === 'GET' ? {} : await readJson(req, method === 'POST' && comments ? 256 * 1024 : undefined);
      const workImages = /^\/api\/tasks\/([\w-]+)\/work-access\/images$/.exec(path);
      if (method === 'POST' && workImages) return json(res,200,await migrateWorkImages(store,req,workImages[1],body,service));
      if (method === 'POST' && path === collaborationInvitationsPath) {
        throttle(req,collaborationInvitationsPath);
        return json(res,200,await createCollaborationInvitation(store,req,body,getShareMail));
      }
      if (method === 'POST' && path === '/api/project-join-code/accept') {
        throttle(req,path);
        return json(res,200,await redeemProjectJoinCode(store,req,body.token,getShareMail));
      }
      if (method === 'POST' && /^\/api\/projects\/[\w-]+\/join-code$/.test(path)) throttle(req,'/api/projects/join-code');
      if (method === 'POST' && /^\/api\/projects\/[\w-]+\/join-requests$/.test(path)) throttle(req,'/api/projects/join-requests',90);
      if (method === 'POST' && path === '/api/project-join-code/preview') throttle(req,path);
      if (method === 'POST' && path === '/api/join') {
        const code = typeof body.token === 'string' ? body.token.trim() : '';
        const isTaskCode = /^MT-/i.test(code) && code.length === 35;
        const {result,email} = await atomic(store,async tx => {
          const user = await currentUser(tx,req);
          if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
          if (isTaskCode) return {result:await redeemTaskInviteCode(tx,user,code.toUpperCase())};
          return {result:await joinGroup(tx,user,body),email:user.emailVerified ? user.email : undefined};
        });
        const mail = email && getShareMail();
        if (mail?.sendJoined) await mail.sendJoined(email,new URL('/workspace',mail.base).href,'team')
          .catch(()=>console.error('MeTeam team join confirmation delivery failed'));
        return json(res,200,result);
      }
      const collaborationInvite = method === 'PATCH' ? collaborationInvitationPath.exec(path) : null;
      if (collaborationInvite) {
        throttle(req,`${collaborationInvitationsPath}/action`,150);
        return json(res,200,await updateCollaborationInvitation(store,req,collaborationInvite[1],body,getShareMail));
      }
      const projectMcp = projectMcpPath.exec(path);
      if (projectMcp) {
        const [, projectId, tokenId] = projectMcp;
        if (method === 'POST') throttle(req, '/api/projects/mcp-tokens', 60);
        const result = await atomic(store, async tx => {
          const user = await currentUser(tx, req);
          if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
          if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อเชื่อม AI');
          if (method === 'DELETE' && tokenId) return revokeProjectMcpConnection(tx, user.id, projectId, tokenId);
          const endpoint = mcpProjectTokenEndpoint();
          if (!endpoint) throw new ApiError(503, 'ระบบเชื่อม AI ยังไม่เปิดใช้งาน');
          if (method === 'GET' && !tokenId) return { endpoint, connections: await listProjectMcpConnections(tx, user.id, projectId, endpoint) };
          if (method === 'POST' && !tokenId) return createProjectMcpConnection(tx, user.id, projectId, endpoint, body.name);
          throw new ApiError(405, 'วิธีเรียก API นี้ไม่ถูกต้อง');
        });
        return json(res, method === 'POST' ? 201 : 200, result);
      }
      if (method === 'POST' && path === '/api/register') {
        const credentials = await registrationCredentials(body);
        await checkRegistrationAvailability(store, credentials);
        const mail = verificationMail();
        if (mail) return json(res, 200, await beginEmailVerification(store, credentials, mail));
        return json(res, 200, await atomic(store, tx => completeRegistration(tx, req, res, credentials, false)));
      }
      if (method === 'POST' && path === '/api/email/verify') {
        const result = await confirmEmailVerification(store, body.challengeId, body.code,
          (tx, credentials) => completeRegistration(tx, req, res, credentials, true));
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/email/resend') {
        const mail = verificationMail();
        if (!mail) throw new ApiError(503, 'ระบบส่งอีเมลยืนยันยังไม่พร้อมใช้งาน');
        return json(res, 200, await resendEmailVerification(store, body.challengeId, mail));
      }
      const share = taskSharePath.exec(path);
      if (method === 'POST' && share && !share[2]) {
        throttle(req, '/api/tasks/shares');
        return json(res, 200, await inviteToTask(store, req, share[1], body, getShareMail));
      }
      const projectShare = projectSharePath.exec(path);
      if (method === 'POST' && projectShare && !projectShare[2]) {
        throttle(req,'/api/projects/shares');
        return json(res,200,await inviteToProject(store,req,projectShare[1],body,getShareMail));
      }
      const workspaceDelete = method === 'DELETE' ? /^\/api\/workspaces\/([\w-]+)$/.exec(path) : null;
      if (workspaceDelete) {
        const resourceIds = await atomic(store, async tx => {
          const user = await currentUser(tx, req);
          if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
          return deleteWorkspace(tx, user, workspaceDelete[1]);
        });
        void cleanupQueuedImages(store, service, resourceIds);
        return json(res, 200, { ok: true });
      }
      const projectDelete = method === 'DELETE' ? /^\/api\/projects\/([\w-]+)$/.exec(path) : null;
      if (projectDelete) {
        const result = await atomic(store, async tx => {
          const user = await currentUser(tx, req);
          if (!user) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
          return deleteProject(tx,user.id,projectDelete[1],body.review,body.expectedWorkspaceId,body.requestId);
        });
        if (result.image?.resourceId) await cleanupAfterCommit(store,service,result.image);
        return json(res,200,{ok:true,...(result.replayed ? {replayed:true} : {})});
      }
      const stateStarted = method === 'GET' && path === '/api/state' ? performance.now() : null;
      const snapshot = stateStarted !== null || method === 'GET' && (memberProfilePath.test(path) || recentProjectsPath.test(path) || projectDeleteReviewPath.test(path) || projectOperationReceiptPath.test(path)
        || taskDeleteReviewPath.test(path) || taskProjectMoveReviewPath.test(path) || taskCreationReceiptPath.test(path)
        || taskCommentSubmissionPath.test(path) || taskChecklistSubmissionPath.test(path) || planningPokerPath.test(path) || teamInviteRecipientsPath.test(path)
        || /^\/api\/tasks\/[\w-]+\/board$/.test(path));
      const result = await (snapshot ? readSnapshot : atomic)(store, tx => route(tx, req, res, url, body, getShareMail));
      if (stateStarted !== null) res.setHeader('Server-Timing', `state;dur=${(performance.now() - stateStarted).toFixed(1)}`);
      const workReport = method === 'GET' && teamWorkReportPath.test(path);
      if (method === 'GET' && (path === '/api/state' || path === '/api/notifications' || workReport || /^\/api\/tasks\/[\w-]+$/.test(path))) {
        return await readJsonResponse(req, res, result, path === '/api/state' || workReport);
      }
      const created = method === 'POST' && (comments || /^\/api\/projects\/[\w-]+\/advisor-tasks$/.test(path)
        || ['/api/workspaces', '/api/projects', '/api/tasks'].includes(path));
      json(res, created ? 201 : 200, result);
    } catch (error) {
      res.removeHeader('Set-Cookie');
      if (error instanceof ApiError) return json(res, error.status, { error: error.message, code: error.code });
      if (error instanceof ImageStorageError) return json(res, error.status, { error: error.message });
      console.error('MeTeam API error', error.name, error.code);
      json(res, 500, { error: 'เกิดข้อผิดพลาดภายในระบบ' });
    }
  };
}

export async function redirectSignedInHome(store: Store, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/' && url.pathname !== '/register' && url.pathname !== '/register/') return false;
  let user;
  try { user = await currentUser(store, req); }
  catch { return false; }
  if (!user || user.demo) return false;
  res.writeHead(302, {
    Location: workspacePath + (url.pathname === '/' ? url.search : ''),
    'Cache-Control': 'no-store',
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  res.end();
  return true;
}

export function makeServer(store: Store, service: ImageService = resource, getShareMail = () => taskShareMail(store)) {
  return createServer({ requestTimeout: 30000, headersTimeout: 15000 }, makeApiHandler(store, service, getShareMail));
}
