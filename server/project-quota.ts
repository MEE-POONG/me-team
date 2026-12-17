import type { Document } from 'mongodb';
import { accountBillingPlan, activeBillingExpiry, billingPlans, projectCreationQuotaCode, type ProjectCreationQuota } from '../shared/billing-plans.ts';
import { rows, type Store } from './mongo.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';
import { projectShareAccess, projectShareScopes } from './project-share-access.ts';
import { ApiError } from './task-validation.ts';

type ProjectAccount = { _id:string; demo?:boolean | number; individualPaidUntil?:string; paidUntil?:string; projectQuotaVersion?:number };
type QuotaWorkspace = { _id:string; type?:string; paidUntil?:string; teamProLifetime?:boolean };

function hasTeamPlan(workspace:QuotaWorkspace, now:number) {
  return workspace.teamProLifetime === true || Boolean(activeBillingExpiry(workspace.paidUntil,now));
}

async function activeTeamWorkspaceIds(store:Store, workspaceIds:string[], now:number) {
  if (!workspaceIds.length) return [];
  const groups = await rows(store,'workspaces').find<QuotaWorkspace>({
    _id:{$in:workspaceIds},type:'group',$or:[{teamProLifetime:true},{paidUntil:{$type:'string'}}],
  },{session:store.session,projection:{teamProLifetime:1,paidUntil:1}}).toArray();
  return groups.filter(group => hasTeamPlan(group,now)).map(group => group._id);
}

async function projectAccount(store:Store, userId:string, lock = false) {
  const users = store.db.collection<ProjectAccount>('users');
  const filter = {_id:userId};
  const options = {session:store.session,projection:{demo:1,individualPaidUntil:1,paidUntil:1}};
  // Serialize quota increases per account, including invitations to two different workspaces.
  const account = lock
    ? await users.findOneAndUpdate(filter,{$inc:{projectQuotaVersion:1}},options)
    : await users.findOne(filter,options);
  if (!account) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  return account;
}

async function ownedWorkspaceIds(store:Store, userId:string):Promise<string[]> {
  const memberships = await rows(store,'members').find<{workspaceId:string}>({userId,role:'owner'},
    {session:store.session,projection:{_id:0,workspaceId:1}}).toArray();
  return memberships.map(member => member.workspaceId);
}

async function ownProjectFilter(store:Store, userId:string, demo:ProjectAccount['demo'], now:number) {
  const options = {session:store.session};
  const owned = await ownedWorkspaceIds(store,userId);
  const createdIn = await rows(store,'projects').distinct<string>('workspaceId',{creatorId:userId,demoSeed:{$ne:true}},options);
  const teamIds = await activeTeamWorkspaceIds(store,[...new Set([...owned,...createdIn])],now);
  return {
    demoSeed:{$ne:true},
    workspaceId:{$nin:teamIds},
    // Imported projects have no creator. Attribute them to the owner of their workspace.
    ...(demo ? {creatorId:userId} : {$or:[{creatorId:userId},{creatorId:null,workspaceId:{$in:owned}}]}),
  };
}

async function countProjects(store:Store, filter:Document, excludesCompleted:boolean, limit?:number) {
  const projects = rows(store,'projects');
  const options = {session:store.session};
  if (!excludesCompleted) return projects.countDocuments(filter,{...options,limit});
  // A project has 100% progress when it has at least one active task and every
  // active task (including subtasks) is done. This also covers imported projects.
  const list = await projects.find<{_id:string}>(filter,{...options,projection:{_id:1}}).toArray();
  let count = 0;
  for (let offset = 0; offset < list.length; offset += 100) {
    const projectIds = list.slice(offset,offset+100).map(project => project._id);
    const complete = await rows(store,'tasks').aggregate([
      {$match:{projectId:{$in:projectIds},deletedBatch:null,boardOnly:{$ne:true}}},
      {$group:{_id:'$projectId',unfinished:{$max:{$cond:[{$eq:['$status','done']},0,1]}}}},
      {$match:{unfinished:0}},
    ],options).toArray();
    count += projectIds.length - complete.length;
    if (limit !== undefined && count >= limit) return limit;
  }
  return count;
}

async function joinedProjects(store:Store, userId:string, now:number, limit?:number) {
  const owned = await ownedWorkspaceIds(store,userId);
  const shared = await projectShareScopes(store,userId);
  const options = {session:store.session};
  const memberWorkspaceIds = await rows(store,'members').distinct<string>('workspaceId',{userId},options);
  const teamIds = await activeTeamWorkspaceIds(store,memberWorkspaceIds,now);
  const collaborations = await rows(store,'collaboration_invitations').find<{workspaceId:string;scopeId:string}>({
    scopeType:'project',recipientId:userId,status:'accepted',role:{$in:['helper','responsible']},
    $expr:{$eq:['$scopeId','$projectId']},$or:[{requiresMembership:false},{workspaceId:{$in:memberWorkspaceIds}}],
  },{...options,projection:{scopeId:1,workspaceId:1}}).toArray();
  return rows(store,'projects').countDocuments({
    creatorId:{$ne:userId},demoSeed:{$ne:true},workspaceId:{$nin:teamIds},
    $nor:[{workspaceId:{$in:memberWorkspaceIds},teamJoinQuotaExemptUserIds:userId}],
    $and:[
      {$or:[{memberIds:userId},...shared.map(scope=>({workspaceId:scope.workspaceId,_id:{$in:scope.projectIds}})),
        ...collaborations.map(scope=>({workspaceId:scope.workspaceId,_id:scope.scopeId}))]},
      {$or:[{creatorId:{$type:'string'}},{workspaceId:{$nin:owned}}]},
    ],
  },{session:store.session,limit});
}

export async function projectQuota(store:Store, userId:string) {
  const account = await projectAccount(store,userId);
  const now = Date.now();
  const {plan,paidUntil} = accountBillingPlan(account,now);
  const {projectLimit,joinedLimit,excludesCompleted} = billingPlans[plan];
  const filter = await ownProjectFilter(store,userId,account.demo,now);
  return {
    plan,projectLimit,joinedLimit,paidUntil,
    createdProjects:await countProjects(store,filter,excludesCompleted),
    joinedProjects:await joinedProjects(store,userId,now),
  };
}

const teamProjectFilter = (workspaceId:string) => ({workspaceId,demoSeed:{$ne:true}});

function creationPlan(account:ProjectAccount, workspace:QuotaWorkspace | null, now:number) {
  return workspace?.type === 'group' && hasTeamPlan(workspace,now) ? 'team' : accountBillingPlan(account,now).plan;
}

export async function readProjectCreationQuota(store:Store, userId:string, workspace:QuotaWorkspace & {name:string}):Promise<ProjectCreationQuota> {
  const account = await projectAccount(store,userId);
  const now = Date.now();
  const plan = creationPlan(account,workspace,now);
  const {projectLimit,excludesCompleted} = billingPlans[plan];
  const filter = plan === 'team' ? teamProjectFilter(workspace._id) : await ownProjectFilter(store,userId,account.demo,now);
  return {workspaceName:workspace.name,plan,projectLimit,
    createdProjects:await countProjects(store,filter,excludesCompleted),
    lifetime:plan === 'team' && workspace.teamProLifetime === true};
}

export async function teamProjectQuota(store:Store, workspace:QuotaWorkspace) {
  const {projectLimit,excludesCompleted} = billingPlans.team;
  return {
    projectLimit,paidUntil:activeBillingExpiry(workspace.paidUntil),lifetime:workspace.teamProLifetime === true,
    createdProjects:await countProjects(store,teamProjectFilter(workspace._id),excludesCompleted),
  };
}

export async function requireProjectSlot(
  store:Store, userId:string, workspaceId:string, movingProjectId?:string,
) {
  const options = {session:store.session,projection:{type:1,paidUntil:1,teamProLifetime:1}};
  const workspaces = rows(store,'workspaces');
  const workspace = await workspaces.findOne<QuotaWorkspace>({_id:workspaceId},options);
  const account = await projectAccount(store,userId,true);
  const now = Date.now();
  const plan = creationPlan(account,workspace,now);
  const {projectLimit,excludesCompleted,label} = billingPlans[plan];
  if (projectLimit === null) return;
  const filter = plan === 'team' ? teamProjectFilter(workspaceId) : await ownProjectFilter(store,userId,account.demo,now);
  if (movingProjectId) {
    if (await rows(store,'projects').findOne({_id:movingProjectId,...filter},{session:store.session,projection:{_id:1}})) return;
    if (excludesCompleted && !await countProjects(store,{_id:movingProjectId},true)) return;
  }
  const used = await countProjects(store,filter,excludesCompleted,projectLimit);
  if (used >= projectLimit) {
    throw new ApiError(409,account.demo
      ? `โหมดลองใช้สร้างได้สูงสุด ${projectLimit} โปรเจกต์ กรุณาลบโปรเจกต์ที่สร้างไว้เพื่อสร้างรายการใหม่`
      : `${plan === 'free' ? 'บัญชีฟรี' : 'แพ็กเกจ' + label}สร้างได้สูงสุด ${projectLimit} โปรเจกต์${excludesCompleted ? 'ที่ยังไม่เสร็จ' : ''}`,
    projectCreationQuotaCode);
  }
}

export async function requireJoinedProjectSlot(store:Store, userId:string, project:{_id:string;creatorId?:string;workspaceId:string}) {
  if (project.creatorId === userId) return;
  const options = {session:store.session};
  const membership = await rows(store,'members').findOne({workspaceId:project.workspaceId,userId},
    {...options,projection:{role:1}});
  if (!project.creatorId && membership?.role === 'owner') return;
  const account = await projectAccount(store,userId,true);
  const now = Date.now();
  const projectKey = {_id:project._id,workspaceId:project.workspaceId};
  const projects = store.db.collection<{_id:string;workspaceId:string;teamJoinQuotaExemptUserIds?:string[]}>('projects');
  if (membership && (await activeTeamWorkspaceIds(store,[project.workspaceId],now)).length) {
    // Store the waiver with the join so a later expiration does not consume a personal slot.
    await projects.updateOne(projectKey,{$addToSet:{teamJoinQuotaExemptUserIds:userId}},options);
    return;
  }
  if (await projectShareAccess(store,userId,project._id,project.workspaceId) ||
      await hasCollaborationProjectGrant(store,userId,project.workspaceId,project._id,Boolean(membership))) return;
  const {joinedLimit} = billingPlans[accountBillingPlan(account,now).plan];
  if (joinedLimit !== null && await joinedProjects(store,userId,now,joinedLimit) >= joinedLimit) {
    throw new ApiError(409,`บัญชีฟรีเข้าร่วมโปรเจกต์ของผู้อื่นได้สูงสุด ${joinedLimit} โปรเจกต์`);
  }
  // A fresh join after all previous grants ended uses the current plan.
  await projects.updateOne({...projectKey,teamJoinQuotaExemptUserIds:userId},
    {$pull:{teamJoinQuotaExemptUserIds:userId}},options);
}
