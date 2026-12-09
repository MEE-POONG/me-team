import { rows, type Store } from './mongo.ts';

export async function updateProjectActivity(store:Store, projectId:string | null | undefined, progressChanged = false) {
  if (!projectId) return;
  const projects = rows(store,'projects');
  const options = {session:store.session};
  const now = new Date().toISOString();
  if (!progressChanged) {
    await projects.updateOne({_id:projectId},{$max:{lastActivityAt:now}},options);
    return;
  }

  // Match the workspace's percentage: every active task counts, only done tasks
  // contribute, and a project with no active tasks has zero progress.
  const tasks = rows(store,'tasks');
  const active = {projectId,deletedBatch:null};
  const lookup = {...options,projection:{_id:1}};
  const unfinished = await tasks.findOne({...active,status:{$ne:'done'}},lookup);
  const complete = !unfinished && Boolean(await tasks.findOne(active,lookup));
  await projects.updateOne({_id:projectId},[{$set:{
    lastActivityAt:{$max:['$lastActivityAt',now]},
    incompleteSince:complete ? null : {$ifNull:['$incompleteSince',now]},
  }}],options);
}
