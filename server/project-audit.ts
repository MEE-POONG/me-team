import { randomUUID } from 'node:crypto';
import { auditActions, auditCursorUnavailable, auditEntities, auditSystemActor, auditWorkEntities, canReadProjectAudit,
  type AuditEvent, type AuditOptions, type AuditValues, type ProjectAudit } from '../shared/project-audit.ts';
import type { WorkContributionChange } from '../shared/work-access.ts';
import type { ChecklistHistoryChange } from '../shared/task-checklist.ts';
import { nextSeq, rows, type Store } from './mongo.ts';
import { ApiError, idField, noAccess } from './task-validation.ts';
import { deniedWorkRoots } from './work-visibility.ts';
import { canWorkInProject } from './project-permissions.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';

type AuditMutation = Pick<AuditEvent, 'entity'|'entityId'|'action'|'title'|'before'|'after'> & {
  projectId: string | null | undefined;
  workspaceId: string;
  actorId: string | null;
  workRootId?: string;
  privateRecipientId?: string;
  contribution?: WorkContributionChange;
  checklistChange?: ChecklistHistoryChange;
  withdrawalReview?: string;
};
const options = (store:Store) => ({session:store.session});

export async function recordProjectAudit(store: Store, change: AuditMutation) {
  if (!change.projectId) return;
  const key = randomUUID();
  await rows(store,'project_audit').insertOne({_id:key,...change,
    createdAt:new Date().toISOString(),seq:nextSeq()},options(store));
  return key;
}

export async function restrictWorkAudit(store:Store, taskIds:string[], workRootId:string) {
  // Task IDs survive project moves. Keep the original scope on events that already have one.
  await rows(store,'project_audit').updateMany({
    entityId:{$in:taskIds},entity:{$in:[...auditWorkEntities,'membership','sharing']},workRootId:{$exists:false},
  },{$set:{workRootId}},options(store));
}

type WorkScope = { id:string; projectId?:string | null; workspaceId:string; parentId?:string | null; title:string; workAccessRootId?:string };

export async function recordWorkAudit(store:Store, task:WorkScope,
  actorId:string | null, action:AuditEvent['action'], before:AuditValues, after:AuditValues, detail?:Pick<AuditMutation,'contribution'|'checklistChange'>) {
  if (!task.projectId) return;
  const parent = task.parentId && await rows(store,'tasks').findOne({_id:task.parentId,workspaceId:task.workspaceId},
    {...options(store),projection:{boardOnly:1}});
  await recordProjectAudit(store,{
    projectId:task.projectId,workspaceId:task.workspaceId,entity:parent ? parent.boardOnly ? 'subtask' : 'card' : 'work',
    entityId:task.id,actorId,action,title:task.title,before,after,...(task.workAccessRootId ? {workRootId:task.workAccessRootId} : {}),
    ...detail,
  });
}

async function projectAuditScope(store:Store, actorId:string, projectId:string) {
  const collection = rows(store,'project_audit');
  const project = await rows(store,'projects').findOne({_id:projectId},options(store));
  const archived = !project && await collection.findOne({projectId,entity:'project',action:'delete'},
    {...options(store),projection:{workspaceId:1}});
  const workspaceId = project?.workspaceId ?? archived?.workspaceId;
  if (!workspaceId) throw noAccess();
  const membership = await rows(store,'members').findOne({workspaceId,userId:actorId},options(store));
  if (!canReadProjectAudit(membership?.role,project?.memberIds,actorId)) throw noAccess();
  if (project && membership.role === 'member') {
    const workspace = await rows(store,'workspaces').findOne({_id:workspaceId},{...options(store),projection:{type:1}});
    if (workspace?.type === 'group' && !canWorkInProject(project,actorId,membership.role)
        && !await hasCollaborationProjectGrant(store,actorId,workspaceId,projectId,true)) throw noAccess();
  }
  const filter:Record<string,unknown> = {projectId,workspaceId};
  const hiddenWork = new Set<string>();
  const readable = membership.role === 'owner' ? [] : await rows(store,'tasks').distinct<string>('_id',{
    workspaceId,projectId,parentId:null,'workAccess.revision':{$exists:true},'workAccess.memberIds':actorId,
  },options(store));
  if (membership.role !== 'owner') {
    // Some older events were recorded in a previous project before the work became restricted.
    const recordedTasks = await collection.distinct<string>('entityId',{
      projectId,workspaceId,entity:{$in:[...auditWorkEntities,'membership','sharing']},
    },options(store));
    const restricted = recordedTasks.length ? await rows(store,'tasks').distinct<string>('_id',{
      _id:{$in:recordedTasks},workAccessRootId:{$exists:true,$nin:readable},
    },options(store)) : [];
    for (const id of restricted) hiddenWork.add(id);
    for (const id of await deniedWorkRoots(store,workspaceId,projectId,actorId,membership.role)) hiddenWork.add(id);
    filter.$and = [{$or:[{workRootId:{$in:readable}},
      {workRootId:{$exists:false},entityId:{$nin:[...hiddenWork]}}]}];
  }
  return {filter,hiddenWork,readable,workspaceId,hasProject:Boolean(project),role:membership.role};
}

async function hasVisibleLegacyTaskHistory(store:Store, projectId:string, workspaceId:string,
  role:string, readable:string[], hiddenWork:Set<string>, itemId?:string) {
  const taskFilter:Record<string,unknown> = {workspaceId,projectId};
  if (itemId) taskFilter._id = itemId;
  if (role !== 'owner') {
    const scopeClauses:Record<string,unknown>[] = [{$or:[{workAccessRootId:{$exists:false}},{workAccessRootId:{$in:readable}}]}];
    if (hiddenWork.size) scopeClauses.push({_id:{$nin:[...hiddenWork]}});
    taskFilter.$and = scopeClauses;
  }
  const visibleTaskIds = await rows(store,'tasks').distinct<string>('_id',taskFilter,options(store));
  if (!visibleTaskIds.length) return false;
  const audited = await rows(store,'project_audit').aggregate<{_id:string; hasOrigin:number}>([
    {$match:{projectId,workspaceId,entity:{$in:auditWorkEntities},entityId:{$in:visibleTaskIds}}},
    {$group:{_id:'$entityId',hasOrigin:{$max:{$cond:[{$or:[
      {$eq:['$action','create']},
      {$and:[{$eq:['$action','move']},{$eq:['$after.projectId',projectId]}]},
    ]},1,0]}}}},
  ],options(store)).toArray();
  const auditedIds = new Map(audited.map(row=>[row._id,row.hasOrigin === 1]));
  const unrecorded = visibleTaskIds.filter(id=>!auditedIds.has(id));
  const partial = visibleTaskIds.filter(id=>auditedIds.get(id) === false);
  const historyScope = role === 'owner' ? {} : {$or:[{'workScope.workAccessRootId':{$exists:false}},{'workScope.workAccessRootId':{$in:readable}}]};
  if (unrecorded.length && await rows(store,'history').findOne({taskId:{$in:unrecorded},...historyScope},
    {...options(store),projection:{_id:1}})) return true;
  if (partial.length && await rows(store,'history').findOne({taskId:{$in:partial},body:'สร้างงาน',...historyScope},
    {...options(store),projection:{_id:1}})) return true;
  return false;
}

const thaiCalendarHourOffset = 7 * 60 * 60 * 1000;
const calendarDay = 24 * 60 * 60 * 1000;
function thaiMidnight(value:string|null) {
  if (!value) return undefined;
  const instant = new Date(value + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0,10) !== value) {
    throw new ApiError(400,'กรุณาระบุวันที่ของตัวกรองประวัติให้ถูกต้อง');
  }
  return instant.getTime() - thaiCalendarHourOffset;
}

async function auditOptions(store:Store, scope:Record<string,unknown>, actorIds:(string|null)[], names:Map<string,string>):Promise<AuditOptions> {
  const items = await rows(store,'project_audit').aggregate<AuditOptions['items'][number]>([
    {$match:{...scope,entity:{$in:auditWorkEntities}}},
    {$sort:{seq:-1,_id:-1}},
    {$group:{_id:'$entityId',title:{$first:'$title'},entity:{$first:'$entity'}}},
    {$project:{_id:0,id:'$_id',title:1,entity:1}},
  ],options(store)).toArray();
  const actors = actorIds.map(id=>({id:id ?? auditSystemActor,name:id ? names.get(id) ?? 'บัญชีที่ไม่พร้อมใช้งาน' : 'ระบบ'}))
    .sort((a,b)=>a.name.localeCompare(b.name,'th') || a.id.localeCompare(b.id));
  items.sort((a,b)=>a.title.localeCompare(b.title,'th') || a.id.localeCompare(b.id));
  return {actors,items};
}

export async function readProjectAudit(store:Store, actorId:string, projectId:string, search:URLSearchParams):Promise<ProjectAudit> {
  const collection = rows(store,'project_audit');
  const {filter:scope,hiddenWork,readable,workspaceId,hasProject,role} = await projectAuditScope(store,actorId,projectId);
  const filter = {...scope};
  const visibleValues = (values:AuditValues)=>Array.isArray(values.dependencyIds) && hiddenWork.size ?
    {...values,dependencyIds:values.dependencyIds.filter(id=>!hiddenWork.has(id))} : values;
  for (const [field,values] of [['entity',auditEntities],['action',auditActions]] as const) {
    const value = search.get(field);
    if (!value) continue;
    if (!(values as readonly string[]).includes(value)) throw new ApiError(400,'ตัวกรองประวัติไม่ถูกต้อง');
    filter[field] = value;
  }
  const byActor = search.get('actor');
  const byItem = search.get('item');
  if (byActor) filter.actorId = byActor === auditSystemActor ? null : idField(byActor);
  if (byItem) filter.entityId = idField(byItem);
  const from = thaiMidnight(search.get('from'));
  const to = thaiMidnight(search.get('to'));
  if (from !== undefined && to !== undefined && from > to) throw new ApiError(400,'วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด');
  if (from !== undefined || to !== undefined) filter.createdAt = {
    ...(from !== undefined ? {$gte:new Date(from).toISOString()} : {}),
    ...(to !== undefined ? {$lt:new Date(to+calendarDay).toISOString()} : {}),
  };
  const cursor = search.get('before');
  if (cursor) {
    const event = await collection.findOne({...filter,_id:cursor},{...options(store),projection:{seq:1}});
    if (!event) throw new ApiError(400,'เปิดหน้าประวัตินี้ไม่ได้',auditCursorUnavailable);
    filter.$or = [{seq:{$lt:event.seq}},{seq:event.seq,_id:{$lt:cursor}}];
  }
  const requested = Number(search.get('limit') ?? '25');
  const limit = Number.isInteger(requested) && requested >= 1 ? Math.min(requested,50) : 25;
  const page = await collection.find(filter,options(store)).sort({seq:-1,_id:-1}).limit(limit + 1).toArray();
  const hasNext = page.length > limit;
  if (hasNext) page.pop();
  const includeOptions = search.get('options') === '1';
  const actorIds = includeOptions ? await collection.distinct<string|null>('actorId',scope,options(store)) : [];
  const userIds = [...new Set<string>([...actorIds,...page.flatMap(event=>[event.actorId,event.contribution?.userId])].filter(Boolean))];
  const users = userIds.length ? await rows(store,'users').find({_id:{$in:userIds}},
    {...options(store),projection:{name:1}}).toArray() : [];
  const names = new Map(users.map(user=>[user._id,user.name]));
  function visibleAfter(row:typeof page[number]) {
    const after = visibleValues(row.after);
    if (row.entity !== 'sharing' || !row.action.startsWith('publish-') || role === 'owner' || row.privateRecipientId === actorId) return after;
    const {reason,...visible} = after;
    return visible;
  }
  const legacyTaskHistory = hasProject && !cursor && !search.get('entity') && !search.get('action') && !byActor
    ? await hasVisibleLegacyTaskHistory(store,projectId,workspaceId,role,readable,hiddenWork,byItem ? idField(byItem) : undefined)
    : false;
  return {
    events:page.map(row=>({id:row._id,entity:row.entity,entityId:row.entityId,action:row.action,title:row.title,
      createdAt:row.createdAt,actorName:row.actorId ? names.get(row.actorId) ?? 'บัญชีที่ไม่พร้อมใช้งาน' : 'ระบบ',
      before:visibleValues(row.before),after:visibleAfter(row),
      ...(row.contribution ? {contribution:{...row.contribution,personName:names.get(row.contribution.userId) ?? 'ผู้ร่วมงานเดิม'}} : {}),
      ...(row.checklistChange ? {checklistChange:row.checklistChange} : {}),
    })),
    next:hasNext ? page.at(-1)._id : null,
    ...(includeOptions ? {options:await auditOptions(store,scope,actorIds,names)} : {}),
    ...(legacyTaskHistory ? {hasLegacyTaskHistory:true} : {}),
  };
}
