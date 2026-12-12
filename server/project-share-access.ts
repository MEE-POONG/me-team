import { rows, type Store } from './mongo.ts';

export const shareWorkspaceTypes = ['personal', 'group'] as const;

export async function projectShareAccess(store:Store, userId:string, projectId:string, workspaceId:string) {
  const options = {session:store.session,projection:{_id:1}};
  const grant = await rows(store,'project_shares').findOne({projectId,workspaceId,userId},options);
  if (!grant) return false;
  const workspace = await rows(store,'workspaces').findOne({_id:workspaceId,type:{$in:shareWorkspaceTypes}},options);
  return Boolean(workspace && await rows(store,'projects').findOne({_id:projectId,workspaceId},options));
}

export async function projectShareScopes(store:Store, userId:string, excludeWorkspaceIds:string[] = [], projectId?:string) {
  const options = {session:store.session};
  const grants = await rows(store,'project_shares').find<{projectId:string;workspaceId:string}>({
    userId,workspaceId:{$nin:excludeWorkspaceIds},...(projectId && {projectId}),
  },{...options,projection:{_id:0,projectId:1,workspaceId:1}}).toArray();
  if (!grants.length) return [];
  const projectIds = new Map<string,string[]>();
  for (const grant of grants) {
    const ids = projectIds.get(grant.workspaceId);
    if (ids) ids.push(grant.projectId);
    else projectIds.set(grant.workspaceId,[grant.projectId]);
  }
  const workspaces = await rows(store,'workspaces').find<{_id:string}>({
    _id:{$in:[...projectIds.keys()]},type:{$in:shareWorkspaceTypes},
  },{...options,projection:{_id:1}}).toArray();
  return workspaces.flatMap(workspace=>{
    const ids = projectIds.get(workspace._id);
    return ids ? [{workspaceId:workspace._id,projectIds:ids}] : [];
  });
}
