import { createHash } from 'node:crypto';
import { notificationRetentionSeconds, type PublicationNotification, type PublicationNotificationKind } from '../shared/notifications.ts';
import { rows, type Store } from './mongo.ts';
import { noAccess } from './task-validation.ts';

type Scope = { projectId:string; workspaceId:string };
type PublicationEvent = Scope & { kind:PublicationNotificationKind; requestRevision:string; auditId?:string };
type StoredEvent = PublicationEvent & { _id:string; userId:string; createdAt:Date; alreadyRead:boolean };
const options = (store:Store) => ({session:store.session});
const cutoff = () => new Date(Date.now() - notificationRetentionSeconds * 1000);

export async function recordPublicationNotification(store:Store, event:PublicationEvent, submitter?:string) {
  const recipients:string[] = event.kind === 'publication-request'
    ? await rows(store,'members').distinct('userId',{workspaceId:event.workspaceId,role:'owner'},options(store))
    : submitter ? [submitter] : [];
  if (!recipients.length) return;
  const muted = new Set(await rows(store,'reminder_settings').distinct('userId',{
    _id:{$in:recipients},'activity.publication':false,
  },options(store)));
  const writes = recipients.filter(userId=>!muted.has(userId)).map(userId=>{
    const _id = createHash('sha256').update(JSON.stringify([userId,event.projectId,event.requestRevision,event.kind])).digest('hex');
    return {updateOne:{filter:{_id},update:{$setOnInsert:{...event,userId,createdAt:new Date(),alreadyRead:false}},upsert:true}};
  });
  if (writes.length) await rows(store,'project_notifications').bulkWrite(writes,options(store));
}

export async function visiblePublicationNotifications(store:Store, userId:string):Promise<PublicationNotification[]> {
  const events = await rows(store,'project_notifications').find<StoredEvent>({userId,createdAt:{$gt:cutoff()}},options(store)).toArray();
  if (!events.length) return [];
  const workspaceIds = [...new Set(events.map(event=>event.workspaceId))];
  const teams = await rows(store,'workspaces').find({_id:{$in:workspaceIds},type:'group'},
    {...options(store),projection:{name:1}}).toArray();
  const teamNames = new Map(teams.map(team=>[team._id,team.name]));
  const memberships = await rows(store,'members').find({userId,workspaceId:{$in:[...teamNames.keys()]}},options(store)).toArray();
  const roles = new Map(memberships.map(member=>[member.workspaceId,member.role]));
  if (!roles.size) return [];
  const projects = await rows(store,'projects').find({_id:{$in:[...new Set(events.map(event=>event.projectId))]},
    workspaceId:{$in:[...roles.keys()]},demoSeed:{$ne:true}}, {...options(store),projection:{workspaceId:1,name:1,memberIds:1}}).toArray();
  const byId = new Map(projects.map(project=>[project._id,project]));
  return events.flatMap(event=>{
    const project = byId.get(event.projectId);
    const owner = roles.get(event.workspaceId) === 'owner';
    if (project?.workspaceId !== event.workspaceId || (!owner && (event.kind === 'publication-request' || !project.memberIds?.includes(userId)))) return [];
    return [{id:event._id,projectId:event.projectId,kind:event.kind,title:project.name,
      workspaceName:teamNames.get(event.workspaceId),createdAt:event.createdAt.toISOString(),alreadyRead:event.alreadyRead}];
  });
}

export async function publicationNotificationDetails(store:Store, scope:Scope, userId:string, owner:boolean, id:string) {
  const event = await rows(store,'project_notifications').findOne<StoredEvent>({
    _id:id,userId,...scope,createdAt:{$gt:cutoff()},
  },options(store));
  if (!event || (event.kind === 'publication-request' && !owner)) throw noAccess();
  if (event.kind === 'publication-request') return {kind:event.kind,requestRevision:event.requestRevision};
  const audit = event.auditId && await rows(store,'project_audit').findOne({_id:event.auditId,...scope},options(store));
  const reason = audit && audit.after?.reason;
  return {kind:event.kind,reason:typeof reason === 'string' ? reason : undefined};
}
