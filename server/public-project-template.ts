import { randomUUID } from 'node:crypto';
import type { ChecklistContent } from '../shared/task-checklist.ts';
import { projectDescriptionLimit } from '../shared/project-details.ts';
import { readRequestId } from './creation-request.ts';
import { rows, type Store } from './mongo.ts';
import { resetCopiedChecklist } from './plan-copy-checklist.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { createProject, createTask, projectCreationWorkspace } from './tasks.ts';
import { workspaceOrder } from './workspace-deletion.ts';

type Actor = {id:string; demo:boolean};
type SourceProject = {_id:string;workspaceId:string};
type TemplateChecklist = Pick<ChecklistContent,'title'|'linkedTaskId'>;
type PublicTemplateTask = {_id:string; sourceId:string; parentId:string | null; boardOnly?:true; checklist?:TemplateChecklist[];
  templateId:string; projectId:string; workspaceId:string; position:number};
type PublishedWork = {id:string;title:string};
type CopySource = SourceProject & {publication:{snapshot:{title:string; summary:string; tasks:PublishedWork[]}; templateId:string}};
const options = (store:Store) => ({session:store.session});
const templates = (store:Store) => store.db.collection<PublicTemplateTask>('public_project_template_tasks');

function activeTemplateWork(project:SourceProject,ids:string[]) {
  return {_id:{$in:ids},workspaceId:project.workspaceId,projectId:project._id,deletedBatch:null,workAccessRootId:{$exists:false}};
}

export async function snapshotPublicProjectTemplate(store:Store,project:SourceProject,work:PublishedWork[]) {
  const templateId = randomUUID();
  if (!work.length) return templateId;
  const tasks = await rows(store,'tasks').find(activeTemplateWork(project,work.map(task=>task.id)),{
    ...options(store),projection:{parentId:1,boardOnly:1,'checklist.title':1,'checklist.linkedTaskId':1},
  }).sort({seq:1,_id:1}).toArray();
  const documents = tasks.map((task,position)=>({
    _id:randomUUID(),templateId,projectId:project._id,workspaceId:project.workspaceId,position,
    sourceId:task._id,parentId:task.parentId ?? null,...(task.boardOnly ? {boardOnly:true as const} : {}),
    ...(task.checklist?.length ? {checklist:task.checklist.map(({title,linkedTaskId}:TemplateChecklist)=>
      ({title,...(linkedTaskId ? {linkedTaskId} : {})}))} : {}),
  }));
  if (documents.length) await templates(store).insertMany(documents,options(store));
  return templateId;
}

export async function discardPublicProjectTemplate(store:Store,projectId:string,templateId:string) {
  await templates(store).deleteMany({projectId,templateId},options(store));
}

export function readPublicTemplateStructure(store:Store,project:SourceProject,templateId:string) {
  return templates(store).find({templateId,workspaceId:project.workspaceId,projectId:project._id},options(store))
    .project<Pick<PublicTemplateTask,'sourceId'|'parentId'|'boardOnly'|'checklist'>>({_id:0,sourceId:1,parentId:1,boardOnly:1,checklist:1})
    .toArray();
}

export async function copyPublicProject(store:Store,actor:Actor,key:string,input:Record<string,unknown>) {
  if (actor.demo) throw noAccess();
  const requestId = readRequestId(input.requestId,'รหัสคำขอคัดลอกโปรเจกต์ไม่ถูกต้อง');
  if (!requestId) throw new ApiError(400,'กรุณาระบุรหัสคำขอคัดลอกโปรเจกต์');
  const opts = options(store);
  const workspaces = rows(store,'workspaces');
  const memberships = await rows(store,'members').distinct('workspaceId',{userId:actor.id,role:'owner'},opts);
  const personal = await workspaces.findOne({_id:{$in:memberships},type:'personal'},
    {...opts,sort:workspaceOrder,projection:{_id:1}});
  if (!personal) throw new ApiError(409,'ไม่พบพื้นที่ส่วนตัวสำหรับเก็บสำเนาโปรเจกต์');
  const workspaceId = personal._id;
  await projectCreationWorkspace(store,actor.id,workspaceId,true);
  const receipts = rows(store,'project_creation_receipts');
  const receipt = {_id:JSON.stringify(['copy-public-project',actor.id,requestId])};
  const prior = await receipts.findOne(receipt,opts);
  if (prior) {
    if (prior.sourceKey !== key) throw new ApiError(409,'รหัสคำขอนี้ถูกใช้กับโปรเจกต์อื่นแล้ว');
    const project = await rows(store,'projects').findOne({_id:prior.projectId,workspaceId},{...opts,projection:{_id:1}});
    if (!project) throw noAccess();
    return {id:project._id,workspaceId};
  }

  const source = await rows(store,'projects').findOne<CopySource>({
    'publication.key':key,'publication.status':'published','publication.templateId':{$type:'string'},demoSeed:{$ne:true},
  },{...opts,projection:{workspaceId:1,'publication.snapshot':1,'publication.templateId':1}});
  if (!source) throw noAccess();
  const team = await workspaces.updateOne({_id:source.workspaceId,type:'group'},{$inc:{mutationVersion:1}},opts);
  if (!team.matchedCount) throw noAccess();
  const {snapshot,templateId} = source.publication;
  const template = await templates(store).find({templateId,workspaceId:source.workspaceId,projectId:source._id},opts)
    .sort({position:1}).toArray();
  const titles = new Map(snapshot.tasks.map(({id,title})=>[id,title]));
  const tasks = rows(store,'tasks');
  const active = new Set(await tasks.distinct('_id',activeTemplateWork(source,template.map(task=>task.sourceId)),opts));
  const children = new Map<string|null,PublicTemplateTask[]>();
  for (const task of template) {
    if (!active.has(task.sourceId) || !titles.has(task.sourceId)) continue;
    const siblings = children.get(task.parentId);
    if (siblings) siblings.push(task);
    else children.set(task.parentId,[task]);
  }
  const projectId = await createProject(store,actor.id,{workspaceId,name:snapshot.title,
    description:snapshot.summary.slice(0,projectDescriptionLimit)});
  const copies = new Map<string,string>();
  const checklists = new Map<string,TemplateChecklist[]>();
  const queue = (children.get(null) ?? []).map(task=>({task,parentId:undefined as string | undefined,parentIsCard:false}));
  const legacyCards = new Map<string,string>();
  async function legacyCard(parentId:string) {
    const existing = legacyCards.get(parentId);
    if (existing) return existing;
    const id = await createTask(store,actor.id,{workspaceId,projectId,parentId,title:'รายการจากแผนเดิม'});
    legacyCards.set(parentId,id);
    return id;
  }
  for (let position = 0; position < queue.length; position++) {
    const {task,parentId,parentIsCard} = queue[position];
    // Older work could attach a subtask directly to another work item.
    const parent = parentId && !parentIsCard && !task.boardOnly ? await legacyCard(parentId) : parentId;
    const isCard = Boolean(parent && parent === parentId && !parentIsCard);
    const id = await createTask(store,actor.id,{workspaceId,projectId,parentId:parent,title:titles.get(task.sourceId)});
    copies.set(task.sourceId,id);
    if (task.checklist?.length) checklists.set(isCard ? id : await legacyCard(id),task.checklist);
    for (const child of children.get(task.sourceId) ?? []) queue.push({task:child,parentId:id,parentIsCard:isCard});
  }
  for (const [id,items] of checklists) {
    const checklist = resetCopiedChecklist(items,copies);
    if (checklist.length) await tasks.updateOne({_id:id},{$set:{checklist}},opts);
  }
  await receipts.insertOne({...receipt,workspaceId,projectId,sourceKey:key},opts);
  return {id:projectId,workspaceId};
}
