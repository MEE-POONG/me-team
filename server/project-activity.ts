import { randomUUID } from 'node:crypto';
import { rows, type Store } from './mongo.ts';

export async function invalidateProjectBoards(store:Store, projectIds:string[]) {
  if (!projectIds.length) return;
  await rows(store,'projects').updateMany({_id:{$in:projectIds}},{$set:{boardRevision:randomUUID()}},{session:store.session});
}

export async function updateProjectActivity(store:Store, projectId:string | null | undefined, progressChanged = false) {
  if (!projectId) return;
  const projects = rows(store,'projects');
  const options = {session:store.session};
  const now = new Date().toISOString();
  const boardRevision = randomUUID();
  if (!progressChanged) {
    await projects.updateOne({_id:projectId},{$max:{lastActivityAt:now},$set:{boardRevision}},options);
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
    boardRevision,
    lastActivityAt:{$max:['$lastActivityAt',now]},
    incompleteSince:complete ? null : {$ifNull:['$incompleteSince',now]},
  }}],options);
}
