import { randomUUID } from 'node:crypto';
import type { ChecklistItem } from '../shared/task-checklist.ts';
import { creationRequestHash, readRequestId } from './creation-request.ts';
import { rows, type Store } from './mongo.ts';
import { submitTaskCreation } from './task-creation.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { createTask, getTask } from './tasks.ts';
import { workspaceOrder } from './workspace-deletion.ts';

type PlanSource = {
  id:string; parentId:string | null; title:string; description?:string; descriptionHtml?:string | null;
  priority?:string; startDate?:string; dueDate?:string; boardOnly?:true; checklist?:ChecklistItem[];
};

function planFields(task:PlanSource) {
  return {
    title:task.title,
    description:task.description ?? '',
    ...(task.descriptionHtml ? {descriptionHtml:task.descriptionHtml} : {}),
    priority:task.priority ?? 'normal',
    startDate:task.startDate ?? '',
    dueDate:task.dueDate ?? '',
  };
}

export async function copyTeamPlan(store:Store,actorId:string,taskId:string,request:unknown) {
  const requestId = readRequestId(request,'รหัสคำขอคัดลอกแผนไม่ถูกต้อง');
  if (!requestId) throw new ApiError(400,'กรุณาระบุรหัสคำขอคัดลอกแผน');
  const task = await getTask(store,actorId,taskId);
  if (task.publishedViewOnly || task.shared || !task.team || !task.projectId || (!task.teamPlan && !task.projectFolderId)) throw noAccess();
  if (task.workAccessRootId) throw new ApiError(403,'แผนที่จำกัดสิทธิ์อยู่ในโปรเจกต์ทีมเท่านั้น');

  const options = {session:store.session};
  const workspaces = rows(store,'workspaces');
  // Coordinate with removal from the team and changes to the source card's access.
  const source = await workspaces.updateOne({_id:task.workspaceId,type:'group'},{$inc:{mutationVersion:1}},options);
  if (!source.matchedCount) throw noAccess();
  const owned = await rows(store,'members').distinct('workspaceId',{userId:actorId,role:'owner'},options);
  const personal = await workspaces.findOne({_id:{$in:owned},type:'personal'},{...options,sort:workspaceOrder,projection:{_id:1}});
  if (!personal) throw new ApiError(409,'ไม่พบพื้นที่ส่วนตัวสำหรับเก็บสำเนาแผน');

  const receipt = {creationRequestId:requestId,creationRequestHash:creationRequestHash(['copy-team-plan',taskId,personal._id])};
  const result = await submitTaskCreation(store,actorId,{receipt,advisorProjectId:undefined,quick:undefined,fields:{
    ...planFields(task),
    workspaceId:personal._id,
    workflow:task.workflow,
    requiresTest:Boolean(task.requiresTest),
  }});
  if (!result.created) return {id:result.id};

  const tasks = rows(store,'tasks');
  const copies = new Map([[taskId,result.id]]);
  const checklists = new Map<string,ChecklistItem[]>();
  const copiedCards = new Set<string>();
  const legacyCards = new Map<string,string>();
  // Older plans allowed checklist items and tasks directly under a task. Group
  // those items on one card in the new copy, without touching the source.
  async function checklistCard(parentId:string) {
    if (copiedCards.has(parentId)) return parentId;
    let card = legacyCards.get(parentId);
    if (!card) {
      card = await createTask(store,actorId,{workspaceId:personal._id,parentId,boardOnly:true,title:'รายการจากแผนเดิม'});
      legacyCards.set(parentId,card);
    }
    return card;
  }
  if (task.checklist?.length) checklists.set(await checklistCard(result.id),task.checklist);
  let parents = [taskId];
  while (parents.length) {
    const children = await tasks.find<PlanSource>({
      workspaceId:task.workspaceId,projectId:task.projectId,parentId:{$in:parents},
      deletedBatch:null,workAccessRootId:null,
    },{...options,projection:{id:1,parentId:1,title:1,description:1,descriptionHtml:1,priority:1,startDate:1,dueDate:1,boardOnly:1,checklist:1}})
      .sort({seq:1,_id:1}).toArray();
    parents = [];
    for (const child of children) {
      if (copies.has(child.id)) continue;
      const parent = copies.get(child.parentId);
      const parentId = child.boardOnly ? parent : await checklistCard(parent);
      const copied = await createTask(store,actorId,{
        ...planFields(child),workspaceId:personal._id,parentId,boardOnly:Boolean(child.boardOnly),
      });
      copies.set(child.id,copied);
      if (child.boardOnly) copiedCards.add(copied);
      if (child.checklist?.length) checklists.set(await checklistCard(copied),child.checklist);
      parents.push(child.id);
    }
  }
  // Reset progress and point checklist entries only at copies in the personal plan.
  for (const [copied,items] of checklists) {
    const checklist = items.flatMap(({title,description,linkedTaskId})=>{
      const newLink = linkedTaskId && copies.get(linkedTaskId);
      if (linkedTaskId && !newLink) return [];
      return [{id:randomUUID(),title,description:description ?? '',done:false,...(newLink && {linkedTaskId:newLink})}];
    });
    if (checklist.length) await tasks.updateOne({_id:copied},{$set:{checklist}},options);
  }
  return {id:result.id};
}
