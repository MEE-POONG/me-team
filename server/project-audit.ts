import { randomUUID } from 'node:crypto';
import { auditActions, auditEntities, canReadProjectAudit, type AuditEvent, type AuditValues, type ProjectAudit } from '../shared/project-audit.ts';
import { nextSeq, rows, type Store } from './mongo.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { deniedWorkRoots } from './work-visibility.ts';

type AuditMutation = Pick<AuditEvent, 'entity'|'entityId'|'action'|'title'|'before'|'after'> & {
  projectId: string | null | undefined;
  workspaceId: string;
  actorId: string | null;
  workRootId?: string;
  privateRecipientId?: string;
};
const options = (store:Store) => ({session:store.session});

export async function recordProjectAudit(store: Store, change: AuditMutation) {
  if (!change.projectId) return;
  const key = randomUUID();
  await rows(store,'project_audit').insertOne({_id:key,...change,
    createdAt:new Date().toISOString(),seq:nextSeq()},options(store));
  return key;
}

type WorkScope = { id:string; projectId?:string | null; workspaceId:string; parentId?:string | null; title:string; workAccessRootId?:string };

export async function recordWorkAudit(store:Store, task:WorkScope,
  actorId:string | null, action:AuditEvent['action'], before:AuditValues, after:AuditValues) {
  if (!task.projectId) return;
  const parent = task.parentId && await rows(store,'tasks').findOne({_id:task.parentId,workspaceId:task.workspaceId},
    {...options(store),projection:{parentId:1}});
  await recordProjectAudit(store,{
    projectId:task.projectId,workspaceId:task.workspaceId,entity:parent ? parent.parentId ? 'subtask' : 'card' : 'work',
    entityId:task.id,actorId,action,title:task.title,before,after,...(task.workAccessRootId ? {workRootId:task.workAccessRootId} : {}),
  });
}

export async function readProjectAudit(store:Store, actorId:string, projectId:string, search:URLSearchParams):Promise<ProjectAudit> {
  const collection = rows(store,'project_audit');
  const project = await rows(store,'projects').findOne({_id:projectId},options(store));
  const archived = !project && await collection.findOne({projectId,entity:'project',action:'delete'},
    {...options(store),projection:{workspaceId:1}});
  const workspaceId = project?.workspaceId ?? archived?.workspaceId;
  if (!workspaceId) throw noAccess();
  const membership = await rows(store,'members').findOne({workspaceId,userId:actorId},options(store));
  if (!canReadProjectAudit(membership?.role,project?.memberIds,actorId)) throw noAccess();
  const filter:Record<string,unknown> = {projectId,workspaceId};
  const denied = await deniedWorkRoots(store,workspaceId,projectId,actorId,membership.role);
  if (denied.length) filter.workRootId = {$nin:denied};
  const hiddenWork = new Set(denied);
  const visibleValues = (values:AuditValues)=>Array.isArray(values.dependencyIds) && hiddenWork.size ?
    {...values,dependencyIds:values.dependencyIds.filter(id=>!hiddenWork.has(id))} : values;
  for (const [field,values] of [['entity',auditEntities],['action',auditActions]] as const) {
    const value = search.get(field);
    if (!value) continue;
    if (!(values as readonly string[]).includes(value)) throw new ApiError(400,'ตัวกรองประวัติไม่ถูกต้อง');
    filter[field] = value;
  }
  const cursor = search.get('before');
  if (cursor) {
    const event = await collection.findOne({...filter,_id:cursor},{...options(store),projection:{seq:1}});
    if (!event) throw new ApiError(400,'เปิดหน้าประวัตินี้ไม่ได้');
    filter.$or = [{seq:{$lt:event.seq}},{seq:event.seq,_id:{$lt:cursor}}];
  }
  const requested = Number(search.get('limit') ?? '25');
  const limit = Number.isInteger(requested) && requested >= 1 ? Math.min(requested,50) : 25;
  const page = await collection.find(filter,options(store)).sort({seq:-1,_id:-1}).limit(limit + 1).toArray();
  const hasNext = page.length > limit;
  if (hasNext) page.pop();
  const userIds = [...new Set<string>(page.map(event=>event.actorId).filter(Boolean))];
  const users = userIds.length ? await rows(store,'users').find({_id:{$in:userIds}},
    {...options(store),projection:{name:1}}).toArray() : [];
  const names = new Map(users.map(user=>[user._id,user.name]));
  function visibleAfter(row:typeof page[number]) {
    const after = visibleValues(row.after);
    if (row.entity !== 'sharing' || !row.action.startsWith('publish-') || membership.role === 'owner' || row.privateRecipientId === actorId) return after;
    const {reason,...visible} = after;
    return visible;
  }
  return {
    events:page.map(row=>({id:row._id,entity:row.entity,entityId:row.entityId,action:row.action,title:row.title,
      createdAt:row.createdAt,actorName:row.actorId ? names.get(row.actorId) ?? 'บัญชีที่ไม่พร้อมใช้งาน' : 'ระบบ',
      before:visibleValues(row.before),after:visibleAfter(row)})),
    next:hasNext ? page.at(-1)._id : null,
  };
}
