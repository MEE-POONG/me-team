import { rows, type Store } from './mongo.ts';
import { idField, noAccess } from './task-validation.ts';
import { workspaceOrder } from './workspace-deletion.ts';
import { projectAudience } from './project-permissions.ts';
import { collaborationGrantScopes } from './collaboration-access.ts';

type ProjectActivity = {_id:string; lastActivityAt?:string|null};
type RecentProject = {id:string; lastActivityAt:string|null};
const resultLimit = 12;

function latestActivity(...dates:unknown[]):string|null {
  const timestamps = dates.filter((date):date is string=>typeof date === 'string').map(Date.parse).filter(Number.isFinite);
  return timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : null;
}

export async function readRecentProjects(store:Store,accountId:string,workspaceInput:unknown):Promise<{
  accountId:string; workspaceId:string; projects:RecentProject[];
}> {
  const workspaceId = idField(workspaceInput);
  const options = {session:store.session};
  const membership = await rows(store,'members').findOne({workspaceId,userId:accountId},{...options,projection:{role:1}});
  const workspace = membership && await rows(store,'workspaces').findOne({_id:workspaceId,type:{$in:['group','organization']}},
    {...options,projection:{type:1}});
  if (!workspace) throw noAccess();

  const isOwner = membership.role === 'owner';
  const candidates = await rows(store,'projects').find({workspaceId},{...options,projection:{
    createdAt:1,...(isOwner && {lastActivityAt:1}),discovery:1,creatorId:1,memberIds:1,managerIds:1,assigneeIds:1,
  }}).sort(workspaceOrder).toArray();
  const grants = workspace.type === 'group' && membership.role === 'member' && candidates.some(project=>project.discovery)
    ? (await collaborationGrantScopes(store,accountId,[workspaceId])).projectGrants : undefined;
  const projects = candidates.flatMap(project=>{
    const audience = projectAudience(project,accountId,membership.role,workspace.type,grants?.get(project._id)?.workspaceId === workspaceId);
    return audience === 'hidden' ? [] : [project];
  });
  if (!projects.length) return {accountId,workspaceId,projects:[]};
  const projectIds = projects.map(project=>project._id);
  const metadata = await rows(store,'project_audit').aggregate<ProjectActivity>([
    {$match:{workspaceId,projectId:{$in:projectIds},entity:'project',workRootId:{$exists:false},privateRecipientId:{$exists:false}}},
    {$group:{_id:'$projectId',lastActivityAt:{$max:'$createdAt'}}},
  ],options).toArray();

  // The stored project-wide timestamp includes restricted work. Derive visible activity for non-owners.
  const tasks = rows(store,'tasks');
  const readableRoots = isOwner ? [] : await tasks.distinct('_id',{
    workspaceId,parentId:null,'workAccess.revision':{$exists:true},'workAccess.memberIds':accountId,
  },options);
  const taskVisibility = isOwner ? {} : {workAccessRootId:{$in:[null,...readableRoots]}};
  const historyVisibility = {$or:[{workScope:{$exists:false}},
    {'workScope.workspaceId':workspaceId,...(!isOwner && {'workScope.workAccessRootId':{$in:readableRoots}})},
  ]};
  const activity = await tasks.aggregate<ProjectActivity>([
    {$match:{workspaceId,projectId:{$in:projectIds},deletedBatch:null,...taskVisibility}},
    {$project:{projectId:1}},
    {$lookup:{from:'history',localField:'_id',foreignField:'taskId',as:'latestHistory',pipeline:[
      {$match:historyVisibility},{$sort:{createdAt:-1}},{$limit:1},{$project:{_id:0,createdAt:1}},
    ]}},
    {$lookup:{from:'comments',localField:'_id',foreignField:'taskId',as:'latestComment',pipeline:[
      {$sort:{createdAt:-1}},{$limit:1},{$project:{_id:0,createdAt:1}},
    ]}},
    {$group:{_id:'$projectId',history:{$max:{$first:'$latestHistory.createdAt'}},comment:{$max:{$first:'$latestComment.createdAt'}}}},
    {$project:{lastActivityAt:{$max:['$history','$comment']}}},
  ],options).toArray();

  const metadataByProject = new Map(metadata.map(event=>[event._id,event.lastActivityAt]));
  const taskActivityByProject = new Map(activity.map(event=>[event._id,event.lastActivityAt]));
  const recent = projects.map(project=>({id:project._id,lastActivityAt:latestActivity(
    project.createdAt,project.lastActivityAt,metadataByProject.get(project._id),taskActivityByProject.get(project._id),
  )}));
  // The creation order resolves timestamps that tie and projects without recorded dates.
  recent.sort((a,b)=>(b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''));
  return {accountId,workspaceId,projects:recent.slice(0,resultLimit)};
}
