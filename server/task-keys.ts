import { atomic, rows, type Store } from './mongo.ts';
import { invalidateProjectBoards } from './project-activity.ts';
import { workspaceOrder } from './workspace-deletion.ts';

type Project = {id:string;name:string};

export async function initializeTaskKeys(store:Store) {
  await rows(store,'task_key_sequences').bulkWrite([
    {updateOne:{filter:{_id:'prefixes'},update:{$setOnInsert:{prefixes:{}}},upsert:true}},
    {updateOne:{filter:{_id:'standalone'},update:{$setOnInsert:{prefix:'MT',sequence:0}},upsert:true}},
  ],{session:store.session});
}

export async function allocateTaskKeys(store:Store, project:Project | null, count:number) {
  const sequences = rows(store,'task_key_sequences');
  const _id = project ? `project:${project.id}` : 'standalone';
  const options = {session:store.session,returnDocument:'after' as const};
  const existing = await sequences.findOneAndUpdate({_id},{$inc:{sequence:count}},options);
  let prefix = existing?.prefix ?? 'MT';
  const sequence = existing?.sequence ?? count;
  if (!existing) {
    if (!project) throw new Error('Task key sequences have not been initialized');
    const letters = project.name.normalize('NFKD').replace(/[^a-z]/gi,'').slice(0,8).toUpperCase();
    const base = letters.length < 2 || letters === 'MT' ? 'PROJ' : letters;
    const allocated = await sequences.findOneAndUpdate({_id:'prefixes'},{$inc:{[`prefixes.${base}`]:1}},options);
    const slot = allocated.prefixes[base];
    prefix = slot === 1 ? base : `${base}${slot}`;
    await sequences.insertOne({_id,prefix,sequence},{session:store.session});
  }
  return Array.from({length:count},(_,index) => `${prefix}-${sequence - count + index + 1}`);
}

export async function backfillTaskKeys(store:Store) {
  const limit = 200;
  const fillBatch = () => atomic(store,async tx => {
    const options = {session:tx.session};
    const tasks = rows(tx,'tasks');
    const batch = await tasks.find({taskKey:{$exists:false}},{...options,projection:{_id:1,projectId:1}})
      .sort(workspaceOrder).limit(limit).toArray();
    if (!batch.length) return false;

    const groups = new Map<string | null,string[]>();
    for (const task of batch) {
      const projectId = task.projectId ?? null;
      const ids = groups.get(projectId);
      if (ids) ids.push(task._id);
      else groups.set(projectId,[task._id]);
    }
    const projectIds = [...groups.keys()].filter(id => id !== null);
    const projects = await rows(tx,'projects').find({_id:{$in:projectIds}},{...options,projection:{_id:1,name:1}}).toArray();
    const byId = new Map(projects.map(project => [project._id,{id:project._id,name:project.name}]));
    const updates = [];
    for (const [projectId,ids] of groups) {
      const keys = await allocateTaskKeys(tx,byId.get(projectId) ?? null,ids.length);
      for (const [index,id] of ids.entries()) updates.push({updateOne:{filter:{_id:id},update:{$set:{taskKey:keys[index]}}}});
    }
    await tasks.bulkWrite(updates,options);
    await invalidateProjectBoards(tx,projectIds);
    return batch.length === limit;
  });
  while (await fillBatch()) { /* Process existing cards in bounded transactions. */ }
}
