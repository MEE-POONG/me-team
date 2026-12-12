import { rows, type Store } from './mongo.ts';
import type { WorkContribution } from '../shared/work-access.ts';

export type WorkPolicy = {memberIds:string[]; revision:string};
export type WorkAccessFields = {_id:string; workspaceId:string; projectId:string | null; workAccess?:WorkPolicy; workAccessRootId?:string;
  workContributions?:WorkContribution[]; version:number};
export type WorkVisibleTask = {workspaceId:string;workAccessRootId?:string};
type StoredPolicy = {_id:string;workspaceId:string;workAccess:WorkPolicy};

export async function restrictChecklistHistory(store:Store,taskIds:string[],workspaceId:string,workAccessRootId:string) {
  await rows(store,'history').updateMany({
    taskId:{$in:taskIds},checklistChange:{$exists:true},workScope:{$exists:false},
  },{$set:{workScope:{workspaceId,workAccessRootId}}},{session:store.session});
}

export async function workPolicies(store:Store,tasks:WorkVisibleTask[]) {
  const roots = [...new Set(tasks.map(task=>task.workAccessRootId).filter(Boolean))];
  const policyRows = roots.length ? await rows(store,'tasks').find<StoredPolicy>({_id:{$in:roots},parentId:null,'workAccess.revision':{$exists:true}},
    {session:store.session,projection:{workspaceId:1,workAccess:1}}).toArray() : [];
  return new Map(policyRows.map(row=>[row._id,row]));
}

export function canReadWork(task:WorkVisibleTask,userId:string,role:string | undefined,policies:Map<string,StoredPolicy>) {
  if (!task.workAccessRootId || role === 'owner') return true;
  const root = policies.get(task.workAccessRootId);
  return Boolean(role && root?.workspaceId === task.workspaceId && root.workAccess.memberIds.includes(userId));
}

export async function readWorkRoles(store:Store,userId:string,tasks:WorkVisibleTask[]) {
  if (!tasks.some(task=>task.workAccessRootId)) return {visible:(_task:WorkVisibleTask)=>true};
  const members = await rows(store,'members').find({userId,workspaceId:{$in:[...new Set(tasks.map(task=>task.workspaceId))]}},
    {session:store.session,projection:{workspaceId:1,role:1}}).toArray();
  const roles = new Map(members.map(row=>[row.workspaceId,row.role]));
  const policies = await workPolicies(store,tasks);
  return {visible:(task:WorkVisibleTask)=>canReadWork(task,userId,roles.get(task.workspaceId),policies)};
}

export async function deniedWorkRoots(store:Store,workspaceId:string,projectId:string,userId:string,role:string) {
  if (role === 'owner') return [];
  return rows(store,'tasks').distinct('_id',{workspaceId,projectId,parentId:null,'workAccess.revision':{$exists:true},
    'workAccess.memberIds':{$ne:userId}},{session:store.session});
}
