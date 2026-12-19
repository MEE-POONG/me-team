import { randomUUID } from 'node:crypto';
import { defaultProjectDiscovery, projectDetailsAreVisible, projectDiscoveryChangedCode, projectDiscoveryFields,
  type ProjectDiscovery, type ProjectJoinRequest, type ProjectJoinStatus } from '../shared/project-discovery.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';
import { rows, type Store } from './mongo.ts';
import { recordAccessNotification } from './notifications.ts';
import { recordProjectAudit } from './project-audit.ts';
import { checkProjectWorkspace } from './project-details.ts';
import { projectManagementAccess, projectAudience } from './project-permissions.ts';
import { requireJoinedProjectSlot } from './project-quota.ts';
import { ApiError, choice, idField, noAccess } from './task-validation.ts';

type Actor = {id:string;demo:boolean};
type Project = Parameters<typeof projectAudience>[0] & {_id:string;workspaceId:string;name:string;discoveryRevision?:string};
type JoinRequest = { _id:string;workspaceId:string;projectId:string;userId:string;requestId:string;status:ProjectJoinStatus;requestedAt:string };
const options = (store:Store) => ({session:store.session});
const requests = (store:Store) => store.db.collection<JoinRequest>('project_join_requests');

export async function ownProjectJoinRequests(store:Store,userId:string,workspaceIds:string[]) {
  const own = await requests(store).find({userId,workspaceId:{$in:workspaceIds}},{...options(store),
    projection:{projectId:1,status:1,requestId:1}}).toArray();
  return new Map(own.map(row=>[row.projectId,row]));
}

export function pendingProjectJoinRequests(store:Store,projectId:string,workspaceId:string,eligibleUserIds:string[]) {
  return requests(store).countDocuments({projectId,workspaceId,status:'pending',userId:{$in:eligibleUserIds}},options(store));
}

async function projectScope(store:Store,actor:Actor,projectId:string,write = false) {
  if (actor.demo) throw noAccess();
  const project = await rows(store,'projects').findOne<Project>({_id:projectId,demoSeed:{$ne:true}},options(store));
  if (!project) throw noAccess();
  const workspaceId = project.workspaceId;
  const membership = await rows(store,'members').findOne({workspaceId,userId:actor.id},options(store));
  const workspace = await rows(store,'workspaces').findOne({_id:workspaceId,type:'group'},options(store));
  if (!workspace || !membership) throw noAccess();
  if (write) await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},options(store));
  return {project,workspaceId,role:membership.role,discovery:project.discovery ?? defaultProjectDiscovery,
    canManage:projectManagementAccess(project,actor.id,membership.role).canManage};
}

export async function readProjectDiscovery(store:Store,actor:Actor,projectId:string) {
  const {project,workspaceId,discovery,canManage} = await projectScope(store,actor,projectId);
  if (!canManage) throw noAccess();
  const pending = await requests(store).find({projectId,workspaceId,status:'pending'},options(store)).sort({requestedAt:1}).toArray();
  const userIds = pending.map(row=>row.userId);
  const members = new Set(await rows(store,'members').distinct<string>('userId',{workspaceId,userId:{$in:userIds}},options(store)));
  const people = await rows(store,'users').find({_id:{$in:[...members]}},{...options(store),projection:{name:1}}).toArray();
  const names = new Map(people.map(person=>[person._id,person.name]));
  const projectMembers = new Set(project.memberIds);
  const items:ProjectJoinRequest[] = pending.flatMap(row=>members.has(row.userId) && !projectMembers.has(row.userId)
    ? [{id:row.requestId,name:names.get(row.userId) ?? 'สมาชิกทีม',requestedAt:row.requestedAt}] : []);
  const visible = projectDetailsAreVisible(discovery);
  return {discovery:{visible,readDetails:visible,allowRequests:visible && discovery.allowRequests,
    teamPublished:visible && discovery.teamPublished === true},
    revision:project.discoveryRevision ?? null,requests:items};
}

function discoveryInput(input:unknown,current:ProjectDiscovery):Required<ProjectDiscovery> {
  if (!input || typeof input !== 'object' || !projectDiscoveryFields.every(field=>typeof input[field] === 'boolean')) {
    throw new ApiError(400,'กรุณาระบุสิทธิ์การเข้าถึงให้ครบ');
  }
  const {visible,readDetails,allowRequests,teamPublished} = input as ProjectDiscovery;
  if (teamPublished !== undefined && typeof teamPublished !== 'boolean') throw new ApiError(400,'สิทธิ์เผยแพร่ให้ทีมไม่ถูกต้อง');
  if (visible !== readDetails) throw new ApiError(400,'สิทธิ์เห็นและอ่านรายละเอียดโปรเจกต์ต้องตั้งค่าพร้อมกัน');
  if (!visible && allowRequests) throw new ApiError(400,'เปิดสิทธิ์เห็นและอ่านรายละเอียดโปรเจกต์ก่อนอนุญาตให้ส่งคำขอ');
  if (!visible && teamPublished) throw new ApiError(400,'เปิดสิทธิ์เห็นและอ่านรายละเอียดโปรเจกต์ก่อนเผยแพร่ให้ทีม');
  return {visible,readDetails,allowRequests,teamPublished:teamPublished ?? (visible && current.teamPublished === true)};
}

export async function saveProjectDiscovery(store:Store,actor:Actor,projectId:string,input:Record<string,unknown>) {
  const {project,workspaceId,discovery,canManage} = await projectScope(store,actor,projectId,true);
  if (!canManage) throw noAccess();
  checkProjectWorkspace(workspaceId,input.expectedWorkspaceId);
  const next = discoveryInput(input.discovery,discovery);
  if (projectDiscoveryFields.every(field=>next[field] === discovery[field]) && next.teamPublished === (discovery.teamPublished === true)) {
    return readProjectDiscovery(store,actor,projectId);
  }
  if (input.revision !== (project.discoveryRevision ?? null)) {
    throw new ApiError(409,'สิทธิ์โปรเจกต์เปลี่ยนแล้ว กรุณาโหลดการตั้งค่าล่าสุด',projectDiscoveryChangedCode);
  }
  await rows(store,'projects').updateOne({_id:projectId,workspaceId},{$set:{discovery:next,discoveryRevision:randomUUID()}},options(store));
  const audit = (value:ProjectDiscovery) => ({projectVisible:value.visible,projectDetailsReadable:value.readDetails,
    projectRequestsAllowed:value.allowRequests,projectTeamPublished:value.teamPublished === true});
  await recordProjectAudit(store,{projectId,workspaceId,actorId:actor.id,entity:'project',entityId:projectId,
    action:'update',title:project.name,before:audit(discovery),after:audit(next)});
  return readProjectDiscovery(store,actor,projectId);
}

export async function requestProjectMembership(store:Store,actor:Actor,projectId:string,input:Record<string,unknown>) {
  const {project,workspaceId,role,discovery} = await projectScope(store,actor,projectId,true);
  const audience = projectAudience(project,actor.id,role,'group');
  const action = input.action;
  if (audience === 'hidden') throw noAccess();
  checkProjectWorkspace(workspaceId,input.expectedWorkspaceId);
  const key = {_id:JSON.stringify([projectId,actor.id]),workspaceId,projectId,userId:actor.id};
  const current = await requests(store).findOne(key,options(store));
  if (action === 'cancel') {
    const requestId = idField(input.id);
    if (!current || current.requestId !== requestId || !['pending','cancelled'].includes(current.status)) {
      throw new ApiError(409,'คำขอนี้เปลี่ยนสถานะแล้ว กรุณาโหลดรายการล่าสุด');
    }
    await requests(store).updateOne({...key,requestId,status:'pending'},{$set:{status:'cancelled'}},options(store));
    return {status:'cancelled'};
  }
  if (action !== 'request') throw new ApiError(400,'คำสั่งคำขอเข้าร่วมไม่ถูกต้อง');
  if (audience === 'member' || !discovery.allowRequests ||
      await hasCollaborationProjectGrant(store,actor.id,workspaceId,projectId,true)) throw noAccess();
  if (current?.status === 'pending') return {status:'pending'};
  await requests(store).replaceOne(key,{...key,requestId:randomUUID(),status:'pending',requestedAt:new Date().toISOString()},
    {...options(store),upsert:true});
  return {status:'pending'};
}

export async function decideProjectMembership(store:Store,actor:Actor,projectId:string,input:Record<string,unknown>) {
  const {project,workspaceId,discovery,canManage} = await projectScope(store,actor,projectId,true);
  if (!canManage) throw noAccess();
  const status = choice(input.action,['approve','reject'] as const) === 'approve' ? 'approved' : 'rejected';
  const request = await requests(store).findOne({projectId,workspaceId,requestId:idField(input.id)},options(store));
  if (!request) throw noAccess();
  if (request.status === status) return {ok:true};
  if (request.status !== 'pending') throw new ApiError(409,'คำขอนี้เปลี่ยนสถานะแล้ว กรุณาโหลดรายการล่าสุด');
  if (status === 'approved') {
    if (!projectDetailsAreVisible(discovery) || !discovery.allowRequests) throw new ApiError(409,'เปิดให้ส่งคำขอเข้าร่วมก่อนอนุมัติ');
    if (!await rows(store,'members').findOne({workspaceId,userId:request.userId},options(store))) {
      throw new ApiError(409,'ผู้ขอออกจากทีมแล้ว');
    }
    if (!project.memberIds?.includes(request.userId)) {
      await requireJoinedProjectSlot(store,request.userId,project);
      await rows(store,'projects').updateOne({_id:projectId,workspaceId},{$addToSet:{memberIds:request.userId}},options(store));
      await recordProjectAudit(store,{projectId,workspaceId,actorId:actor.id,entity:'membership',entityId:request.userId,
        action:'role',title:project.name,before:{role:null},after:{role:'member'}});
      await recordAccessNotification(store,request.userId,actor.id,{kind:'access-granted',accessProjectId:projectId});
    }
  }
  await requests(store).updateOne({_id:request._id},{$set:{status}},options(store));
  return {ok:true};
}
