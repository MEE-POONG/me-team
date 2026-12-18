import {hasCollaborationProjectGrant} from './collaboration-access.ts';
import {dataEvents, type DataChange} from './data-events.ts';
import {rows, type Store} from './mongo.ts';
import {projectAudience} from './project-permissions.ts';
import {ApiError, getTask} from './tasks.ts';

const topics = {
  feedback:'feedback',
  task_notifications:'inbox', project_notifications:'inbox', access_notifications:'inbox',
  collaboration_invitations:'inbox',
  tasks:'work', comments:'detail', assignments:'work', projects:'work', members:'work',
  planning_poker:'poker',
};
const projectFields = new Set([
  'name','description','repositoryUrls','color','image','imageRevision','workspaceId',
  'discovery','creatorId','memberIds','managerIds','assigneeIds','taskFolders',
  'executionMode','workflow','requiresTest','publication',
]);

export function workspaceEvents(store:Store,shutdown?:AbortSignal) {
  return dataEvents(store.db,topics,shutdown,[
    'accountId','userId','recipientId','inviterId','taskId','workspaceId','deletedBatch',
    'creatorId','memberIds','managerIds','assigneeIds','discovery',
  ]);
}

const audiences = new WeakMap<DataChange,Map<string,Promise<boolean>>>();

export function workspaceEventVisible(store:Store, accountId:string, topic:string, change:DataChange) {
  // Multiple tabs for the same account share the permission lookup for this change.
  let results = audiences.get(change);
  if (!results) audiences.set(change,results = new Map());
  let result = results.get(accountId);
  if (!result) results.set(accountId,result = canReceive(store,accountId,topic,change));
  return result;
}

async function canReceive(store:Store,accountId:string,topic:string,change:DataChange) {
  const document = change.fullDocument;
  const collection = change.ns.coll;
  if (topic === 'feedback') return document?.accountId === accountId;
  if (topic === 'inbox') return document?.userId === accountId || document?.recipientId === accountId || document?.inviterId === accountId;
  if (collection === 'members') return document?.userId === accountId;
  if (collection === 'projects') {
    // Task writes also update the project's activity timestamp and board revision.
    // Project readers may see project metadata without being allowed to see that work.
    const update = change.updateDescription;
    if (change.operationType !== 'insert' && ![...Object.keys(update?.updatedFields ?? {}),...(update?.removedFields ?? [])]
      .some(field=>projectFields.has(field.split('.')[0]))) return false;
    if (typeof document?.workspaceId !== 'string') return false;
    const workspaceId = document.workspaceId;
    const member = await rows(store,'members').findOne({userId:accountId,workspaceId},{projection:{role:1}});
    if (!member) return false;
    const space = await rows(store,'workspaces').findOne({_id:workspaceId},{projection:{type:1}});
    if (!space) return false;
    const project = document as Parameters<typeof projectAudience>[0];
    const audience = projectAudience(project,accountId,member.role,space.type);
    return audience !== 'hidden' || (typeof change.documentKey._id === 'string'
      && await hasCollaborationProjectGrant(store,accountId,workspaceId,change.documentKey._id,true));
  }
  if (collection === 'assignments' && document?.userId === accountId) return true;
  const id = collection === 'tasks' || collection === 'planning_poker' ? change.documentKey._id : document?.taskId;
  if (typeof id !== 'string') return false;
  try {
    await getTask(store,accountId,id,Boolean(collection === 'tasks' && document?.deletedBatch));
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return false;
    throw error;
  }
}
