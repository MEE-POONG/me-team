import { canEditProjectSequence, executionModes, requiresCompletedPredecessors } from '../shared/project-sequence.ts';
import type { Status } from '../shared/workflow.ts';
import { rows, type Store } from './mongo.ts';
import { updateProjectActivity } from './project-activity.ts';
import { recordProjectAudit, recordWorkAudit } from './project-audit.ts';
import { ApiError, choice, idField, noAccess } from './task-validation.ts';
import { deniedWorkRoots, readWorkRoles } from './work-visibility.ts';
import { canWorkInProject } from './project-permissions.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';

type Work = { _id:string; title:string; parentId?:string | null; dependencyIds?:string[]; workAccessRootId?:string; workspaceId:string };
type TaskScope = { id:string; projectId?:string | null; workspaceId:string; parentId?:string | null; status:Status; shared?:boolean; actorId?:string };
const opts = (store: Store) => ({session:store.session});

export async function editProjectSequence(store: Store, actorId: string, projectId: string, input: Record<string, unknown>) {
  const project = await rows(store,'projects').findOne({_id:projectId},opts(store));
  if (!project) throw noAccess();
  const workspace = await rows(store,'workspaces').findOne({_id:project.workspaceId},opts(store));
  const member = await rows(store,'members').findOne({workspaceId:project.workspaceId,userId:actorId},opts(store));
  if (!member || !workspace) throw noAccess();
  if (!canEditProjectSequence(workspace.type,member.role)) {
    throw new ApiError(403,'เฉพาะหัวหน้าทีมเท่านั้นที่กำหนดลำดับงานได้');
  }
  await rows(store,'workspaces').updateOne({_id:project.workspaceId},{$inc:{mutationVersion:1}},opts(store));
  const changes = input.dependencyChanges as {add?:unknown; remove?:unknown} | null | undefined;
  if (changes !== undefined && (!changes || !Array.isArray(changes.add) || !Array.isArray(changes.remove) ||
      input.taskId === undefined || input.dependencyIds !== undefined)) {
    throw new ApiError(400,'รายการแก้ไขงานที่ต้องรอไม่ถูกต้อง');
  }
  const previousMode = project.executionMode ?? 'parallel';
  const mode = input.executionMode === undefined && changes ? previousMode : choice(input.executionMode,executionModes);
  let changed = false;
  if (input.taskId !== undefined) {
    const id = idField(input.taskId);
    const selected = changes ? changes.add : input.dependencyIds;
    if (!Array.isArray(selected)) throw new ApiError(400,'รายการงานที่ต้องรอไม่ถูกต้อง');
    const requested = selected.map(idField);
    const removed = new Set(changes && Array.isArray(changes.remove) ? changes.remove.map(idField) : []);
    if (requested.some(dependency=>removed.has(dependency))) {
      throw new ApiError(400,'งานเดียวกันไม่สามารถเพิ่มและนำออกพร้อมกันได้');
    }
    const tasks = store.db.collection<Work>('tasks');
    const roots = await tasks.find({workspaceId:project.workspaceId,projectId,parentId:null,deletedBatch:null},
      {...opts(store),projection:{title:1,dependencyIds:1,workAccessRootId:1}}).toArray();
    const byId = new Map(roots.map(task=>[task._id,task]));
    const current = byId.get(id);
    const retained = new Set(current?.dependencyIds);
    if (current?.workAccessRootId && member.role !== 'owner') throw noAccess();
    const hiddenRoots = new Set(await deniedWorkRoots(store,project.workspaceId,projectId,actorId,member.role));
    if (changes && [...requested,...removed].some(dependency=>hiddenRoots.has(dependency))) {
      throw new ApiError(409,'สิทธิ์ของงานที่ต้องรอเปลี่ยนแล้ว กรุณาตรวจรายการอีกครั้ง');
    }
    if (!current || requested.some(dependency=>(!byId.has(dependency) || hiddenRoots.has(dependency)) && !retained.has(dependency))) {
      if (changes) throw new ApiError(409,'งานที่เลือกถูกย้าย ลบ หรือเปลี่ยนสิทธิ์ กรุณาตรวจงานที่ต้องรออีกครั้ง');
      throw new ApiError(400,'เลือกงานหลักในโปรเจกต์เดียวกัน');
    }
    const kept = [...retained].filter(dependency=>changes ? !removed.has(dependency) : hiddenRoots.has(dependency));
    const dependencyIds = [...new Set(changes ? [...kept,...requested] : [...requested,...kept])];
    const visited = new Set<string>();
    const pending = [...dependencyIds];
    while (pending.length) {
      const next = pending.pop()!;
      if (next === id) throw new ApiError(409,'ลำดับงานวนซ้ำ กรุณาเลือกงานที่ต้องรอใหม่');
      if (visited.has(next)) continue;
      visited.add(next);
      for (const dependency of byId.get(next)?.dependencyIds ?? []) pending.push(dependency);
    }
    if (dependencyIds.length !== retained.size || dependencyIds.some(dependency=>!retained.has(dependency))) {
      await tasks.updateOne({_id:id},{$set:{dependencyIds}},opts(store));
      await recordWorkAudit(store,{id,projectId,workspaceId:project.workspaceId,title:current.title,workAccessRootId:current.workAccessRootId},actorId,'sequence',
        {dependencyIds:[...retained]},{dependencyIds});
      changed = true;
    }
  }
  if (previousMode !== mode) {
    await rows(store,'projects').updateOne({_id:projectId},{$set:{executionMode:mode}},opts(store));
    await recordProjectAudit(store,{projectId,workspaceId:project.workspaceId,actorId,entity:'project',entityId:projectId,
      action:'sequence',title:project.name,before:{executionMode:previousMode},after:{executionMode:mode}});
    changed = true;
  }
  if (changed) await updateProjectActivity(store,projectId,true);
  return {ok:true};
}

export async function requireProjectPredecessors(store:Store, task:TaskScope, target:Status | undefined) {
  if (!task.projectId || !requiresCompletedPredecessors(target,task.status)) return;
  const scope = {projectId:task.projectId,workspaceId:task.workspaceId,deletedBatch:null};
  const project = await rows(store,'projects').findOne({_id:task.projectId,workspaceId:task.workspaceId,executionMode:'sequential'},
    {...opts(store),projection:{creatorId:1,memberIds:1,managerIds:1,assigneeIds:1}});
  if (!project) return;
  const tasks = store.db.collection<Work & {status:Status}>('tasks');
  let root = await tasks.findOne({_id:task.parentId ?? task.id,...scope},
    {...opts(store),projection:{parentId:1,dependencyIds:1}});
  const seen = new Set<string>();
  while (root?.parentId && !seen.has(root._id)) {
    seen.add(root._id);
    root = await tasks.findOne({_id:root.parentId,...scope},{...opts(store),projection:{parentId:1,dependencyIds:1}});
  }
  if (!root || root.parentId || !root.dependencyIds?.length) return;
  const complete = await tasks.countDocuments({_id:{$in:root.dependencyIds},...scope,parentId:null,status:'done'},opts(store));
  if (complete === root.dependencyIds.length) return;
  if (task.shared) throw new ApiError(409,'ยังมีงานก่อนหน้าที่ต้องเสร็จก่อน');
  if (task.actorId) {
    const member = await rows(store,'members').findOne({workspaceId:task.workspaceId,userId:task.actorId},
      {...opts(store),projection:{role:1}});
    if (member?.role === 'member' && !canWorkInProject(project,task.actorId,member.role) &&
        await rows(store,'workspaces').findOne({_id:task.workspaceId,type:'group'},{...opts(store),projection:{_id:1}}) &&
        !await hasCollaborationProjectGrant(store,task.actorId,task.workspaceId,task.projectId,true)) {
      throw new ApiError(409,'ยังมีงานก่อนหน้าที่ต้องเสร็จก่อน');
    }
  }
  const open = await tasks.find({_id:{$in:root.dependencyIds},...scope,parentId:null,status:{$ne:'done'}},
    {...opts(store),projection:{title:1,workspaceId:1,workAccessRootId:1}}).toArray();
  const access = task.actorId ? await readWorkRoles(store,task.actorId,open) : null;
  const names = open.map(dependency=>!dependency.workAccessRootId || access?.visible(dependency) ? dependency.title : 'งานที่จำกัดสิทธิ์');
  if (complete + open.length < root.dependencyIds.length) names.push('งานที่ไม่อยู่ในโปรเจกต์');
  throw new ApiError(409,`รอให้งานก่อนหน้าเสร็จก่อน · ${names.join(', ')}`);
}
