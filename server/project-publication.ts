import { createHash, randomUUID } from 'node:crypto';
import { publicProjectPath, publicationDecisions, publicationRecoveryMs, type PublicationDecision, type PublicationDraft, type PublicationPreview, type PublicationStatus,
  type PublicationSubmission, type PublicationView, type PublicProject, type PublicProjectPerson, type PublicProjectVisibility } from '../shared/project-publication.ts';
import { statusOrder, type Status } from '../shared/workflow.ts';
import type { AuditAction } from '../shared/project-audit.ts';
import { rows, type Store } from './mongo.ts';
import { recordProjectAudit } from './project-audit.ts';
import { publicationNotificationDetails, recordPublicationNotification } from './publication-notifications.ts';
import { publicDonateTarget, type StoredProjectDonate } from './project-donate.ts';
import { isDonateTestProject } from './donate-checkout.ts';
import { updateProjectActivity } from './project-activity.ts';
import { creationRequestHash, readRequestId } from './creation-request.ts';
import { ApiError, choice, idField, noAccess, stringField } from './task-validation.ts';
import { canWorkInProject, projectAudience } from './project-permissions.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';
import { checkProjectWorkspace } from './project-details.ts';
import { discardPublicProjectTemplate, readPublicTemplateStructure, snapshotPublicProjectTemplate } from './public-project-template.ts';
import { isLivePublicWorkspace } from './public-project-scope.ts';
import type { BoardPlacement, TaskBoard } from '../shared/task-board.ts';
import { cleanTaskDescription } from './task-description.ts';
import type { UploadedImage } from './image-resource.ts';
import { publicProjectPerson, readPublicProjectPeople, readPublicProjectPortrait } from './public-project-people.ts';

type PublishedTask = {id:string; title:string; status?:Status};
type Snapshot = {title:string; summary:string; tasks:PublishedTask[]};
type Submission = {revision:string; draft:PublicationDraft; snapshot:Snapshot; submittedAt:string; requestedBy?:string; decisionAt?:string; reason?:string};
type RevisionRequest = Submission & {status:'pending' | 'rejected'};
type Publication = Submission & {key:string; status:PublicationStatus; directoryListed?:true; liveWorkspace?:true;
  templateId?:string; revisionRequest?:RevisionRequest};
type Project = Parameters<typeof projectAudience>[0] & {_id:string; workspaceId:string; name:string;
  description?:string; color?:string; image?:UploadedImage; taskFolders?:{id:string;name:string}[];
  publication?:Publication; donation?:StoredProjectDonate};
type TeamProject = {project:Project; actorId:string; canDecide:boolean; canSubmit:boolean};
type Actor = {id:string; demo:boolean};
const options = (store:Store) => ({session:store.session});
const projectRows = (store:Store) => store.db.collection<Project>('projects');

async function teamProject(store:Store, actor:Actor, id:string, lock = false):Promise<TeamProject> {
  if (actor.demo) throw noAccess();
  const project = await projectRows(store).findOne({_id:id,demoSeed:{$ne:true}},
    {...options(store),projection:{name:1,workspaceId:1,creatorId:1,memberIds:1,managerIds:1,assigneeIds:1,publication:1,discovery:1,donation:1}});
  if (!project) throw noAccess();
  const workspaceId = project.workspaceId;
  const team = await rows(store,'workspaces').findOne({_id:workspaceId,type:'group'},options(store));
  const member = team && await rows(store,'members').findOne({workspaceId,userId:actor.id},options(store));
  if (!member) throw noAccess();
  const audience = projectAudience(project,actor.id,member.role,'group');
  if (audience === 'hidden' && !await hasCollaborationProjectGrant(store,actor.id,workspaceId,id,true)) throw noAccess();
  if (lock) await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},options(store));
  const canDecide = member.role === 'owner';
  const canSubmit = canDecide || project.memberIds?.includes(actor.id) === true && canWorkInProject(project,actor.id,member.role);
  return {project,actorId:actor.id,canDecide,canSubmit};
}

async function publicationRequester(store:Store, project:Project, submission:Submission) {
  if (submission.requestedBy) return submission.requestedBy;
  const event = await rows(store,'project_audit').findOne({projectId:project._id,workspaceId:project.workspaceId,entity:'sharing',
    action:{$in:['publish-request','publish-revision-request']},
    createdAt:{$gte:submission.submittedAt,...(submission.decisionAt ? {$lte:submission.decisionAt} : {})},
  },{...options(store),sort:{seq:1},projection:{actorId:1}});
  return typeof event?.actorId === 'string' ? event.actorId : undefined;
}

function publicationDraft(input:Record<string,unknown>):PublicationDraft {
  if (typeof input.includeStatus !== 'boolean' || input.taskIds !== undefined && !Array.isArray(input.taskIds)) {
    throw new ApiError(400,'ระบุข้อมูลที่จะเผยแพร่ให้ครบถ้วน');
  }
  return {
    title:stringField(input.title,'ชื่อที่จะแสดง',100,true), summary:stringField(input.summary,'คำอธิบายสาธารณะ',4000),
    includeStatus:input.includeStatus,
    ...(Array.isArray(input.taskIds) ? {taskIds:[...new Set(input.taskIds.map(idField))]} : {}),
  };
}

function currentTasks(store:Store,project:Project,taskIds:string[]|undefined, fields:Record<string,1>) {
  const query = rows(store,'tasks').find({
    projectId:project._id,workspaceId:project.workspaceId,deletedBatch:null,workAccessRootId:{$exists:false},
    ...(taskIds ? {_id:{$in:taskIds}} : {}),
  },{...options(store),projection:fields});
  return (taskIds ? query : query.sort({seq:1,_id:1})).toArray();
}

async function snapshotDraft(store:Store, project:Project, draft:PublicationDraft):Promise<Snapshot> {
  const items = draft.taskIds?.length === 0 ? [] : await currentTasks(store,project,draft.taskIds,{title:1,status:1});
  let ordered = items;
  // Older clients and existing approval requests can carry a reviewed subset.
  if (draft.taskIds) {
    if (items.length !== draft.taskIds.length) throw new ApiError(409,'งานที่เลือกบางรายการจำกัดสิทธิ์ ย้าย หรือลบแล้ว กรุณาเลือกและดูตัวอย่างอีกครั้ง');
    const byId = new Map(items.map(task=>[task._id,task]));
    ordered = draft.taskIds.map(id=>byId.get(id));
  }
  return {title:draft.title,summary:draft.summary,tasks:ordered.map(task=>({
    id:task._id,title:task.title,...(draft.includeStatus && statusOrder.includes(task.status) ? {status:task.status} : {}),
  }))};
}

function publicContent(snapshot:Snapshot, available?:Set<string>):PublicProject {
  return {title:snapshot.title,summary:snapshot.summary,tasks:snapshot.tasks.filter(task=>!available || available.has(task.id))
    .map(task=>({title:task.title,...(task.status ? {status:task.status} : {})}))};
}

function previewRevision(snapshot:Snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

const receiptId = (scope:TeamProject, requestId:string) => `${scope.project._id}:${scope.actorId}:${requestId}`;

async function replayedPublicationRequest(store:Store, scope:TeamProject, input:Record<string,unknown>,
  payload:{action:'request' | PublicationDecision; [field:string]:unknown}) {
  const requestId = readRequestId(input.requestId,'รหัสคำขอเผยแพร่ไม่ถูกต้อง');
  if (!requestId) return false;
  const {project} = scope;
  const receipts = rows(store,'publication_receipts');
  const id = receiptId(scope,requestId);
  const hash = creationRequestHash(payload);
  const previous = await receipts.findOne({_id:id},options(store));
  if (previous) {
    if (previous.workspaceId !== project.workspaceId || !project.publication) {
      throw new ApiError(409,'สถานะการเผยแพร่เปลี่ยนแล้ว กรุณาโหลดสถานะล่าสุด');
    }
    if (previous.hash !== hash) throw new ApiError(409,'รหัสคำขอนี้ถูกใช้กับข้อมูลอื่นแล้ว');
    return true;
  }
  // This receipt, the publication, audit and notifications commit in the same locked transaction.
  await receipts.insertOne({_id:id,workspaceId:project.workspaceId,projectId:project._id,hash,action:payload.action,
    expiresAt:new Date(Date.now()+publicationRecoveryMs)},options(store));
  return false;
}

async function view(store:Store, {project,actorId,canDecide,canSubmit}:TeamProject):Promise<PublicationView> {
  const publication = project.publication;
  if (!publication) return {canDecide,canSubmit,publication:null};
  const {status,key,revisionRequest} = publication;
  const ids = [...new Set([...publication.snapshot.tasks,...(revisionRequest?.snapshot.tasks ?? [])].map(task=>task.id))];
  const available = new Set(ids.length ? (await currentTasks(store,project,ids,{_id:1})).map(task=>task._id) : []);
  async function submission(item:Submission, published = false):Promise<PublicationSubmission> {
    const {revision,draft,snapshot,submittedAt,decisionAt,reason} = item;
    const canRead = canDecide || canSubmit && await publicationRequester(store,project,item) === actorId;
    const meta = {revision,submittedAt,decisionAt,...(canRead ? {reason} : {})};
    if (!canRead && !published) return meta;
    const content = publicContent(snapshot,available);
    const unavailableTaskCount = snapshot.tasks.length - content.tasks.length;
    const taskIds = draft.taskIds?.filter(id=>available.has(id));
    return {...meta,...(canSubmit ? {draft:{...draft,...(taskIds ? {taskIds} : {})}} : {}),content,
      ...(unavailableTaskCount ? {unavailableTaskCount} : {})};
  }
  return {canDecide,canSubmit,publication:{...await submission(publication,status === 'published'),status,
    ...(revisionRequest ? {revisionRequest:{...await submission(revisionRequest),status:revisionRequest.status}} : {}),
    ...(status === 'published' ? {path:publicProjectPath(key)} : {})}};
}

export async function getProjectPublication(store:Store, actor:Actor, id:string, notificationId?:string, requestId?:string) {
  const scope = await teamProject(store,actor,id);
  if (!notificationId) {
    const result = await view(store,scope);
    const key = readRequestId(requestId,'รหัสคำขอเผยแพร่ไม่ถูกต้อง');
    if (!key || !scope.canSubmit || !scope.project.publication) return result;
    const receipt = await rows(store,'publication_receipts').findOne(
      {_id:receiptId(scope,key),workspaceId:scope.project.workspaceId,expiresAt:{$gt:new Date()},
        action:{$in:scope.canDecide ? ['request',...publicationDecisions] : ['request']}},
      {...options(store),projection:{_id:1}});
    return receipt ? {...result,requestConfirmed:true as const} : result;
  }
  if (!scope.canSubmit) throw noAccess();
  const context = await publicationNotificationDetails(store,{projectId:id,workspaceId:scope.project.workspaceId},actor.id,scope.canDecide,notificationId);
  const result = await view(store,scope);
  if (context.kind !== 'publication-request') return {...result,notice:{kind:context.kind,reason:context.reason}};
  const current = scope.project.publication;
  const pending = current?.status === 'pending' ? current : current?.revisionRequest;
  return {...result,notice:{kind:context.kind,awaitingReview:pending?.status === 'pending' && pending.revision === context.requestRevision}};
}

function visibility(publication?:Publication):PublicProjectVisibility {
  const published = publication?.status === 'published';
  return {published,listed:published && publication.directoryListed === true,copyable:published && Boolean(publication.templateId),
    revision:publication?.revision ?? null,...(published ? {path:publicProjectPath(publication.key)} : {})};
}

export async function getProjectPublicVisibility(store:Store,actor:Actor,id:string) {
  return visibility((await teamProject(store,actor,id)).project.publication);
}

function disabledDonation(donation?:StoredProjectDonate) {
  return donation?.enabled ? {donation:{...donation,enabled:false,revision:randomUUID()}} : {};
}

export async function setProjectPublicVisibility(store:Store,actor:Actor,id:string,input:Record<string,unknown>) {
  const {project,canDecide} = await teamProject(store,actor,id,true);
  if (!canDecide) throw new ApiError(403,'เฉพาะเจ้าของทีมเท่านั้นที่เปิดหรือปิดการเผยแพร่ได้');
  checkProjectWorkspace(project.workspaceId,input.expectedWorkspaceId);
  if (typeof input.published !== 'boolean') throw new ApiError(400,'กรุณาระบุสถานะการเผยแพร่');
  const current = project.publication;
  const previous = visibility(current);
  const enablingCopy = input.allowCopy === true && input.published && previous.published && !previous.copyable;
  if (input.published === previous.published && (!input.published || previous.listed && !enablingCopy)) return previous;
  if (input.revision !== previous.revision) throw new ApiError(409,'สถานะการเผยแพร่เปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');

  const now = new Date().toISOString();
  const revision = randomUUID();
  const listingExisting = input.published && previous.published;
  const pending = current?.status === 'pending' ? current : current?.revisionRequest?.status === 'pending' ? current.revisionRequest : undefined;
  let publication:Publication;
  if (listingExisting) {
    const templateId = current.templateId ?? await snapshotPublicProjectTemplate(store,project,current.snapshot.tasks);
    publication = {...current,directoryListed:true,templateId,revision};
  } else if (input.published) {
    const lastPublic = current?.status === 'revoked' ? current.draft : undefined;
    const draft = {title:lastPublic?.title ?? project.name,summary:lastPublic?.summary ?? '',includeStatus:lastPublic?.includeStatus ?? false};
    const snapshot = await snapshotDraft(store,project,draft);
    const templateId = await snapshotPublicProjectTemplate(store,project,snapshot.tasks);
    publication = {draft,snapshot,key:randomUUID(),status:'published',directoryListed:true,liveWorkspace:true,revision,
      templateId,submittedAt:now,decisionAt:now,requestedBy:actor.id};
  } else {
    const {revisionRequest,templateId,...active} = current;
    publication = {...active,status:'revoked',revision,decisionAt:now};
  }
  // Restore Donate only through an explicit save after publishing again.
  await projectRows(store).updateOne({_id:id,workspaceId:project.workspaceId},
    {$set:{publication,...(listingExisting ? {} : disabledDonation(project.donation))}},options(store));
  if (current?.templateId && !publication.templateId) await discardPublicProjectTemplate(store,id,current.templateId);
  const reason = input.published ? 'เจ้าของทีมเผยแพร่สาธารณะ' : 'เจ้าของทีมปิดการเผยแพร่สาธารณะ';
  const auditId = await recordProjectAudit(store,{projectId:id,workspaceId:project.workspaceId,actorId:actor.id,entity:'sharing',entityId:id,
    action:input.published ? 'publish' : 'publish-revoke',title:project.name,
    before:{publicationStatus:current?.status ?? null,projectCopyEnabled:previous.copyable},
    after:{publicationStatus:publication.status,projectCopyEnabled:Boolean(publication.templateId),reason,
      ...(input.published ? {selectedCount:publication.snapshot.tasks.length} : {})}});
  if (pending && !listingExisting) await recordPublicationNotification(store,{projectId:id,workspaceId:project.workspaceId,kind:'publication-cancelled',
    requestRevision:pending.revision,auditId},await publicationRequester(store,project,pending));
  await updateProjectActivity(store,id);
  return visibility(publication);
}

export async function previewProjectPublication(store:Store, actor:Actor, id:string, input:Record<string,unknown>):Promise<PublicationPreview> {
  const {project,canSubmit} = await teamProject(store,actor,id);
  if (!canSubmit) throw noAccess();
  const snapshot = await snapshotDraft(store,project,publicationDraft(input));
  return {content:publicContent(snapshot),revision:previewRevision(snapshot)};
}

export async function requestProjectPublication(store:Store, actor:Actor, id:string, input:Record<string,unknown>) {
  const scope = await teamProject(store,actor,id,true);
  if (!scope.canSubmit) throw noAccess();
  const {project} = scope;
  const draft = publicationDraft(input);
  if (await replayedPublicationRequest(store,scope,input,
    {action:'request',draft,baseRevision:input.baseRevision,previewRevision:input.previewRevision})) return view(store,scope);
  const current = project.publication;
  if (current?.status === 'pending' || current?.revisionRequest?.status === 'pending') {
    throw new ApiError(409,'โปรเจกต์มีคำขอที่กำลังรออนุมัติอยู่แล้ว');
  }
  const editing = current?.status === 'published';
  const baseRevision = current?.revisionRequest?.revision ?? current?.revision;
  if (input.baseRevision !== baseRevision) {
    throw new ApiError(409,'สถานะการเผยแพร่เปลี่ยนแล้ว กรุณาโหลดสถานะล่าสุด');
  }
  const snapshot = await snapshotDraft(store,project,draft);
  if (input.previewRevision !== previewRevision(snapshot)) throw new ApiError(409,'ข้อมูลเปลี่ยนไป กรุณาดูตัวอย่างอีกครั้งก่อนส่งคำขอ');
  const request:RevisionRequest = {status:'pending',revision:randomUUID(),draft,snapshot,submittedAt:new Date().toISOString(),requestedBy:actor.id};
  const publication:Publication = editing ? {...current,revisionRequest:request} : {...request,key:randomUUID()};
  await projectRows(store).updateOne({_id:id},{$set:{publication}},options(store));
  await recordProjectAudit(store,{projectId:id,workspaceId:project.workspaceId,actorId:actor.id,entity:'sharing',entityId:id,
    action:editing ? 'publish-revision-request' : 'publish-request',title:project.name,
    before:editing ? {publicationRevisionStatus:current.revisionRequest?.status ?? null} : {publicationStatus:current?.status ?? null},
    after:{[editing ? 'publicationRevisionStatus' : 'publicationStatus']:'pending',selectedCount:snapshot.tasks.length}});
  await recordPublicationNotification(store,{projectId:id,workspaceId:project.workspaceId,kind:'publication-request',requestRevision:request.revision});
  await updateProjectActivity(store,id);
  return view(store,{...scope,project:{...project,publication}});
}

export async function decideProjectPublication(store:Store, actor:Actor, id:string, input:Record<string,unknown>) {
  const scope = await teamProject(store,actor,id,true);
  if (!scope.canDecide) throw new ApiError(403,'เฉพาะเจ้าของทีมเท่านั้นที่ตัดสินคำขอเผยแพร่ได้');
  const {project} = scope;
  const current = project.publication;
  const action = choice(input.action,publicationDecisions);
  const reason = stringField(input.reason,'เหตุผล',500,true);
  if (await replayedPublicationRequest(store,scope,input,{action,revision:input.revision,reason})) return view(store,scope);
  const editing = action !== 'revoke' && current?.status === 'published';
  const reviewed = editing ? current.revisionRequest : current;
  if (!current || !reviewed || reviewed.revision !== input.revision || reviewed.status !== (action === 'revoke' ? 'published' : 'pending')) {
    throw new ApiError(409,'สถานะคำขอเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  }
  if (action === 'approve') {
    const latest = await snapshotDraft(store,project,reviewed.draft);
    if (previewRevision(latest) !== previewRevision(reviewed.snapshot)) {
      throw new ApiError(409,'ข้อมูลที่จะเผยแพร่เปลี่ยนแล้ว กรุณาปฏิเสธคำขอนี้และให้สมาชิกส่งตัวอย่างล่าสุด');
    }
  }
  const status:PublicationStatus = action === 'approve' ? 'published' : action === 'reject' ? 'rejected' : 'revoked';
  const {revisionRequest,templateId,...published} = current;
  const cancelledRevision = action === 'revoke' && revisionRequest?.status === 'pending' ? revisionRequest : undefined;
  // The public key belongs to the publication. Approval replaces its content in the same write.
  const requestedBy = await publicationRequester(store,project,reviewed);
  const decision = {revision:randomUUID(),reason,decisionAt:new Date().toISOString(),...(requestedBy ? {requestedBy} : {})};
  const publication:Publication = editing && action === 'reject'
    ? {...published,templateId,revisionRequest:{...reviewed,...decision,status:'rejected'}}
    : {...published,draft:reviewed.draft,snapshot:reviewed.snapshot,submittedAt:reviewed.submittedAt,...decision,status};
  await projectRows(store).updateOne({_id:id},{$set:{publication,...(action === 'revoke' ? disabledDonation(project.donation) : {})}},options(store));
  if (templateId && !publication.templateId) await discardPublicProjectTemplate(store,id,templateId);
  const auditAction:AuditAction = action === 'approve' ? (editing ? 'publish-revision-approve' : 'publish-approve')
    : action === 'reject' ? (editing ? 'publish-revision-reject' : 'publish-reject') : 'publish-revoke';
  const revisionStatus = editing || Boolean(cancelledRevision);
  const auditId = await recordProjectAudit(store,{projectId:id,workspaceId:project.workspaceId,actorId:actor.id,entity:'sharing',entityId:id,action:auditAction,
    privateRecipientId:requestedBy,
    title:project.name,before:{publicationStatus:current.status,...(revisionStatus ? {publicationRevisionStatus:revisionRequest?.status ?? null} : {})},
    after:{publicationStatus:publication.status,...(revisionStatus ? {publicationRevisionStatus:editing ? status : 'revoked'} : {}),reason}});
  if (action !== 'revoke') await recordPublicationNotification(store,{projectId:id,workspaceId:project.workspaceId,
    kind:action === 'approve' ? 'publication-approved' : 'publication-rejected',requestRevision:reviewed.revision,auditId},requestedBy);
  else if (cancelledRevision) {
    const revisionRequester = await publicationRequester(store,project,cancelledRevision);
    await recordPublicationNotification(store,{projectId:id,workspaceId:project.workspaceId,
      kind:'publication-cancelled',requestRevision:cancelledRevision.revision,auditId},revisionRequester);
  }
  await updateProjectActivity(store,id);
  return view(store,{...scope,project:{...project,publication}});
}

async function publicProjectSource(store:Store,key:string) {
  const project = await projectRows(store).findOne({'publication.key':key,'publication.status':'published'},
    {...options(store),projection:{workspaceId:1,creatorId:1,assigneeIds:1,memberIds:1,name:1,description:1,color:1,image:1,taskFolders:1,donation:1,'publication.snapshot':1,'publication.templateId':1,
      'publication.liveWorkspace':1,'publication.directoryListed':1,'publication.draft.includeStatus':1,'publication.draft.taskIds':1,
      'publication.submittedAt':1,'publication.decisionAt':1}});
  if (!project) return null;
  const team = await rows(store,'workspaces').findOne({_id:project.workspaceId,type:'group'},
    {...options(store),projection:{_id:1}});
  return team ? project : null;
}

function publicProjectMetadata(project:Project) {
  const {title,summary} = project.publication.snapshot;
  const donate = publicDonateTarget(project);
  return {title,summary,...(donate ? {donate} : {}),...(isDonateTestProject(project._id) ? {donateTest:true as const} : {}),
    ...(typeof project.publication.templateId === 'string' ? {copyable:true as const} : {})};
}

export async function readPublicProject(store:Store, key:string):Promise<PublicProject | null> {
  const project = await publicProjectSource(store,key);
  if (!project) return null;
  const snapshot = project.publication.snapshot;
  if (isLivePublicWorkspace(project.publication)) {
    const tasks = await currentTasks(store,project,undefined,{title:1,status:1});
    return {...publicProjectMetadata(project),tasks:tasks.map(({title,status})=>({title,
      ...(project.publication.draft?.includeStatus && statusOrder.includes(status) ? {status} : {}),
    }))};
  }
  const items = snapshot.tasks.length ? await currentTasks(store,project,snapshot.tasks.map(task=>task.id),{_id:1}) : [];
  return {...publicProjectMetadata(project),tasks:publicContent(snapshot,new Set(items.map(item=>item._id))).tasks};
}

export type PublicWorkKey = string;
export type PublicWorkPerson = PublicProjectPerson & {role:'ผู้รับผิดชอบ'|'ผู้ร่วมงาน'|'ผู้สร้างงาน'};
export type PublicProjectWork = {number:PublicWorkKey; parent?:PublicWorkKey; boardOnly:boolean; title:string; status?:Status;
  taskKey?:string; description?:string; cover?:boolean; priority?:'low'|'normal'|'high'; startDate?:string; dueDate?:string;
  blocked?:boolean; storyPoints?:number; board?:TaskBoard; boardPlacement?:BoardPlacement; folder?:string;
  people:PublicWorkPerson[]; checklist:{title:string; description?:string; work?:PublicWorkKey; done?:boolean}[]};
type PublicWorkFile = {id:string;name:string;size:number};
type PublicWorkComment = {id:string;parentId?:string;name?:string;createdAt?:string;body:string;html?:string;image?:boolean;files:PublicWorkFile[]};
type PublicWorkDetails = {key:PublicWorkKey;description?:string;html?:string;files:PublicWorkFile[];comments:PublicWorkComment[]};
export type PublicProjectWorkspace = ReturnType<typeof publicProjectMetadata> & {
  work:PublicProjectWork[]; people:PublicWorkPerson[]; cover?:boolean; color?:string;
  folders?:{id:string;name:string}[]; details?:PublicWorkDetails;
};

function liveWorkAlias(key:string,id:string) {
  return 'w'+createHash('sha256').update(`${key}:${id}`).digest('hex').slice(0,24);
}

export async function readPublicProjectAssetScope(store:Store,key:string,workKey?:PublicWorkKey) {
  const project = await publicProjectSource(store,key);
  if (!project || !isLivePublicWorkspace(project.publication)) return null;
  if (!workKey) return {image:project.image as UploadedImage | undefined};
  const number = Number(workKey);
  const id = Number.isSafeInteger(number) && number >= 1 && String(number) === workKey
    ? project.publication.snapshot.tasks[number-1]?.id : undefined;
  if (!id && !/^w[0-9a-f]{24}$/.test(workKey)) return null;
  const tasks = await currentTasks(store,project,id ? [id] : undefined,{image:1});
  const task = id ? tasks[0] : tasks.find(task=>liveWorkAlias(key,task._id) === workKey);
  return task ? {taskId:task._id as string,image:task.image as UploadedImage | undefined} : null;
}

export async function readPublicProjectPersonImage(store:Store,key:string,personKey:string) {
  const project = await publicProjectSource(store,key);
  if (project && isLivePublicWorkspace(project.publication)) return readPublicProjectPortrait(store,project,key,personKey);
}

async function readPublicWorkDetails(store:Store,key:PublicWorkKey,taskId:string):Promise<PublicWorkDetails> {
  const task = await rows(store,'tasks').findOne({_id:taskId},{...options(store),projection:{description:1,descriptionHtml:1}});
  const files = await rows(store,'attachments').find({taskId},
    {...options(store),projection:{name:1,size:1,commentId:1}}).sort({seq:1,_id:1}).toArray();
  const rawComments = await rows(store,'comments').find({taskId},
    {...options(store),projection:{authorId:1,body:1,bodyHtml:1,parentId:1,createdAt:1,imageName:1}})
    .sort({seq:1,createdAt:1,_id:1}).toArray();
  const authorIds = [...new Set(rawComments.map(row=>row.authorId).filter(Boolean))];
  const authors = await rows(store,'users').find({_id:{$in:authorIds}},{...options(store),projection:{name:1}}).toArray();
  const names = new Map(authors.map(row=>[row._id,row.name]));
  const byComment = new Map<string | null,PublicWorkFile[]>();
  for (const {_id:id,name,size,commentId} of files) {
    const parent = commentId ?? null;
    const item = {id,name,size};
    const group = byComment.get(parent);
    if (group) group.push(item);
    else byComment.set(parent,[item]);
  }
  return {
    key,description:task?.description,html:task?.descriptionHtml ? cleanTaskDescription(task.descriptionHtml).html : undefined,
    files:byComment.get(null) ?? [],
    comments:rawComments.map(({_id:id,authorId,body,bodyHtml,parentId,createdAt,imageName})=>({
      id,parentId,createdAt,name:names.get(authorId),body:body ?? '',
      html:bodyHtml ? cleanTaskDescription(bodyHtml).html : undefined,image:Boolean(imageName),files:byComment.get(id) ?? [],
    })),
  };
}

async function readLiveProjectWorkspace(store:Store,project:Project,key:string,query:URLSearchParams):Promise<PublicProjectWorkspace> {
  const tasks = await currentTasks(store,project,undefined,{title:1,status:1,parentId:1,boardOnly:1,creatorId:1,
    taskKey:1,description:1,'image.resourceId':1,priority:1,startDate:1,dueDate:1,blocked:1,storyPoints:1,
    board:1,boardPlacement:1,projectFolderId:1,contributorIds:1,'workContributions.userId':1,
    'checklist.title':1,'checklist.description':1,'checklist.linkedTaskId':1,'checklist.done':1});
  const ids = tasks.map(task=>task._id);
  const assignments = await rows(store,'assignments').find({taskId:{$in:ids}},{...options(store),projection:{_id:0,taskId:1,userId:1}})
      .sort({seq:1,_id:1}).toArray();
  const grants = await rows(store,'collaboration_invitations').find({
      workspaceId:project.workspaceId,projectId:project._id,status:'accepted',recipientId:{$type:'string'},
      $or:[{scopeType:'task',scopeId:{$in:ids},role:{$in:['helper','responsible']}},{scopeType:'project',scopeId:project._id,role:'responsible'}],
    },{...options(store),projection:{_id:0,scopeType:1,scopeId:1,parentId:1,recipientId:1,role:1}}).toArray();
  const numbers = new Map(project.publication.snapshot.tasks.map((task,index)=>[task.id,String(index+1)]));
  const taskById = new Map(tasks.map(task=>[task._id,task]));
  for (const { _id } of tasks) if (!numbers.has(_id)) {
    numbers.set(_id,liveWorkAlias(key,_id));
  }
  const peopleByTask = new Map<string,Map<string,PublicWorkPerson['role']>>();
  const responsible = new Map<string,PublicWorkPerson['role']>((project.assigneeIds ?? []).map(id=>[id,'ผู้รับผิดชอบ']));
  for (const task of tasks) {
    const roles = new Map<string,PublicWorkPerson['role']>();
    if (task.creatorId) roles.set(task.creatorId,'ผู้สร้างงาน');
    for (const id of [...(task.contributorIds ?? []),...(task.workContributions ?? []).map(row=>row.userId)]) roles.set(id,'ผู้ร่วมงาน');
    peopleByTask.set(task._id,roles);
  }
  for (const {scopeType,scopeId,parentId,recipientId,role} of grants) {
    if (scopeType === 'project' && parentId == null) responsible.set(recipientId,'ผู้รับผิดชอบ');
    else if (scopeType === 'task' && (taskById.get(scopeId)?.parentId ?? null) === (parentId ?? null)) {
      peopleByTask.get(scopeId)?.set(recipientId,role === 'responsible' ? 'ผู้รับผิดชอบ' : 'ผู้ร่วมงาน');
    }
  }
  for (const {taskId,userId} of assignments) peopleByTask.get(taskId)?.set(userId,'ผู้รับผิดชอบ');
  const personIds = new Set([...responsible.keys(),...Array.from(peopleByTask.values()).flatMap(roles=>[...roles.keys()])]);
  const people = await rows(store,'users').find({_id:{$in:[...personIds]},demo:{$ne:1}},
    {...options(store),projection:{name:1}}).toArray();
  const names = new Map(people.map(person=>[person._id,person.name as string]));
  const members = (await readPublicProjectPeople(store,[project])).get(project._id);
  const portraits = new Map(members.map(person=>[person._id,publicProjectPerson(person,key)]));
  const roster = (roles:Map<string,PublicWorkPerson['role']>):PublicWorkPerson[]=>[...roles].flatMap(([id,role])=>{
    const name = names.get(id);
    return name ? [{...(portraits.get(id) ?? {name}),role}] : [];
  });
  const work = tasks.map((task):PublicProjectWork=>({
    number:numbers.get(task._id),
    parent:task.parentId !== task._id && taskById.has(task.parentId) ? numbers.get(task.parentId) : undefined,
    boardOnly:Boolean(task.boardOnly),title:task.title,status:statusOrder.includes(task.status) ? task.status : undefined,
    taskKey:task.taskKey,description:task.description,cover:Boolean(task.image?.resourceId),priority:task.priority,
    startDate:task.startDate,dueDate:task.dueDate,blocked:task.blocked,storyPoints:task.storyPoints,
    board:task.board ?? {},boardPlacement:task.boardPlacement,folder:task.projectFolderId,
    people:roster(peopleByTask.get(task._id)),
    checklist:(task.checklist ?? []).flatMap(entry=>{
      if (!entry.linkedTaskId) return [{title:entry.title,description:entry.description,done:entry.done === true}];
      const linked = taskById.get(entry.linkedTaskId);
      if (!linked || linked === task) return [];
      const description = [entry.title !== linked.title ? entry.title : '',entry.description].filter(Boolean).join('\n');
      return [{title:linked.title,description,work:numbers.get(linked._id),done:linked.status === 'done'}];
    }),
  }));
  const selectedKey = query.get('card') ?? query.get('detail');
  const selected = tasks.find(task=>numbers.get(task._id) === selectedKey);
  const details = selected ? await readPublicWorkDetails(store,selectedKey,selected._id) : undefined;
  const metadata = publicProjectMetadata(project);
  return {...metadata,summary:metadata.summary || project.description || '',cover:Boolean(project.image?.resourceId),
    color:project.color,folders:project.taskFolders ?? [],people:roster(responsible),work,details};
}

export async function readPublicProjectWorkspace(store:Store,key:string,query = new URLSearchParams()):Promise<PublicProjectWorkspace | null> {
  const project = await publicProjectSource(store,key);
  if (!project) return null;
  if (isLivePublicWorkspace(project.publication)) return readLiveProjectWorkspace(store,project,key,query);
  const {snapshot,templateId} = project.publication;
  if (!snapshot.tasks.length) return {...publicProjectMetadata(project),people:[],work:[]};
  const items = await currentTasks(store,project,snapshot.tasks.map(task=>task.id),templateId ? {_id:1} : {_id:1,parentId:1,boardOnly:1});
  const available = new Map(items.map(item=>[item._id,item]));
  const template = templateId ? await readPublicTemplateStructure(store,project,templateId) : [];
  const structure = new Map(template.map(item=>[item.sourceId,item]));
  const published = new Map(snapshot.tasks.flatMap((task,index)=>available.has(task.id) ? [[task.id,{task,number:String(index+1)}] as const] : []));
  const work = Array.from(published.values(),({task,number})=>{
    const item = structure.get(task.id);
    const parentId = templateId ? item?.parentId : available.get(task.id)?.parentId;
    const parent = parentId === task.id ? undefined : published.get(parentId)?.number;
    const checklist = (item?.checklist ?? []).flatMap(entry=>{
      if (!entry.linkedTaskId) return [{title:entry.title}];
      const linked = published.get(entry.linkedTaskId);
      return linked && linked.number !== number ? [{title:linked.task.title,work:linked.number}] : [];
    });
    return {number,parent,boardOnly:Boolean(templateId ? item?.boardOnly : available.get(task.id)?.boardOnly),
      title:task.title,status:task.status,people:[],checklist};
  });
  return {...publicProjectMetadata(project),people:[],work};
}
