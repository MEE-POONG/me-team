import { randomUUID } from 'node:crypto';
import type { ProjectDonate, PublicDonateTarget } from '../shared/project-donate.ts';
import { rows, type Store } from './mongo.ts';
import { recordProjectAudit } from './project-audit.ts';
import { updateProjectActivity } from './project-activity.ts';
import { ApiError, noAccess } from './task-validation.ts';

type Target = PublicDonateTarget & {id:string; projectId?:string; creatorId?:string};
export type StoredProjectDonate = {enabled:boolean; destinationId:string | null; url?:string; revision:string};
type Project = {_id:string; name:string; workspaceId:string; creatorId?:string; donation?:StoredProjectDonate};
type Actor = {id:string; demo:boolean};
const options = (store:Store) => ({session:store.session});

function approvedTargets(project:Pick<Project,'_id'|'creatorId'>):Target[] {
  const source = process.env.PROJECT_DONATE_DESTINATIONS;
  if (!source) return [];
  let data:unknown;
  try { data = JSON.parse(source); }
  catch { return []; }
  if (!Array.isArray(data)) return [];
  const ids = new Map<string,number>();
  for (const item of data) if (typeof item?.id === 'string') ids.set(item.id,(ids.get(item.id) ?? 0) + 1);
  return data.flatMap((item:Partial<Target>)=>{
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.get(item.id) !== 1 ||
      typeof item.label !== 'string' || !item.label.trim() || typeof item.url !== 'string') return [];
    const projectTarget = typeof item.projectId === 'string' && !item.creatorId && item.projectId === project._id;
    const creatorTarget = typeof item.creatorId === 'string' && !item.projectId && item.creatorId === project.creatorId;
    if (!projectTarget && !creatorTarget) return [];
    const url = URL.parse(item.url);
    if (!url || url.protocol !== 'https:' || url.username || url.password) return [];
    return [{id:item.id,label:item.label.trim(),url:url.href}];
  });
}

export function publicDonateTarget(project:Pick<Project,'_id'|'creatorId'|'donation'>):PublicDonateTarget | undefined {
  if (!project.donation?.enabled) return undefined;
  const target = approvedTargets(project).find(item=>item.id === project.donation.destinationId && item.url === project.donation.url);
  return target ? {label:target.label,url:target.url} : undefined;
}

async function ownerProject(store:Store,actor:Actor,id:string,lock = false) {
  if (actor.demo) throw noAccess();
  const projects = store.db.collection<Project>('projects');
  const project = await projects.findOne({_id:id,demoSeed:{$ne:true}},{...options(store),projection:{name:1,workspaceId:1,creatorId:1,donation:1}});
  if (!project) throw noAccess();
  const workspaceId = project.workspaceId;
  const team = await rows(store,'workspaces').findOne({_id:workspaceId,type:'group'},options(store));
  const member = team && await rows(store,'members').findOne({workspaceId,userId:actor.id},options(store));
  if (!member) throw noAccess();
  if (member.role !== 'owner') throw new ApiError(403,'เฉพาะเจ้าของทีมเท่านั้นที่ตั้งค่า Donate ได้');
  if (lock) await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},options(store));
  return {projects,project};
}

function view(project:Project):ProjectDonate {
  const settings = project.donation;
  const targets = approvedTargets(project);
  return {enabled:settings?.enabled ?? false,destinationId:settings?.destinationId ?? null,revision:settings?.revision ?? null,
    active:Boolean(settings?.enabled && targets.some(target=>target.id === settings.destinationId && target.url === settings.url)),
    destinations:targets.map(({id,label,url})=>({id,label,url}))};
}

export async function getProjectDonate(store:Store,actor:Actor,id:string) {
  return view((await ownerProject(store,actor,id)).project);
}

export async function editProjectDonate(store:Store,actor:Actor,id:string,input:Record<string,unknown>) {
  const {projects,project} = await ownerProject(store,actor,id,true);
  if (typeof input.enabled !== 'boolean' || (input.destinationId !== null && typeof input.destinationId !== 'string')) {
    throw new ApiError(400,'ตรวจสอบการเปิด Donate และปลายทางที่เลือก');
  }
  const target = approvedTargets(project).find(item=>item.id === input.destinationId);
  if (!target && (input.enabled || input.destinationId !== null)) throw new ApiError(400,'เลือกปลายทาง HTTPS ที่อนุมัติสำหรับโปรเจกต์นี้');
  const previous = project.donation;
  const donation:StoredProjectDonate = {enabled:input.enabled,destinationId:target?.id ?? null,...(target ? {url:target.url} : {}),revision:randomUUID()};
  if (donation.enabled === (previous?.enabled ?? false) && donation.destinationId === (previous?.destinationId ?? null) && donation.url === previous?.url) return view(project);
  if (input.revision !== (previous?.revision ?? null)) throw new ApiError(409,'การตั้งค่า Donate เปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  await projects.updateOne({_id:id},{$set:{donation}},options(store));
  await recordProjectAudit(store,{projectId:id,workspaceId:project.workspaceId,actorId:actor.id,entity:'donate',entityId:id,action:'update',title:project.name,
    before:{donateEnabled:previous?.enabled ?? false,donateDestination:previous?.destinationId ?? null},
    after:{donateEnabled:donation.enabled,donateDestination:donation.destinationId,...(target && previous?.url !== target.url ? {donateDestinationChanged:true} : {})}});
  await updateProjectActivity(store,id);
  return view({...project,donation});
}
