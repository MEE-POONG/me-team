import type { PublicProjectDirectory } from '../shared/project-publication.ts';
import { rows, type Store } from './mongo.ts';
import { publicDonateTarget, type StoredProjectDonate } from './project-donate.ts';
import { ApiError, noAccess, stringField } from './task-validation.ts';

type Actor = {id:string; demo:boolean};
type Entry = {_id:string; creatorId?:string; donation?:StoredProjectDonate; key:string; title:string; summary:string; followed:boolean; canCopy:boolean};
const pageSize = 24;
const publicListing = {'publication.status':'published','publication.directoryListed':true,demoSeed:{$ne:true}};
const options = (store:Store) => ({session:store.session});

export async function readPublicProjectDirectory(store:Store,actor:Actor,search:URLSearchParams):Promise<PublicProjectDirectory> {
  if (actor.demo) throw noAccess();
  const page = Number(search.get('page') ?? '1');
  const skip = (page - 1) * pageSize;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(skip)) throw new ApiError(400,'เลขหน้าไม่ถูกต้อง');
  const query = stringField(search.get('q') ?? '','ข้อความค้นหา',120);
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const searchFields = query ? {$or:['title','summary'].map(field=>({['publication.snapshot.'+field]:{$regex:literal,$options:'i'}}))} : {};
  const projects = await rows(store,'projects').aggregate<Entry>([
    {$match:{...publicListing,...searchFields}},
    {$sort:{'publication.decisionAt':-1,_id:1}},
    {$project:{workspaceId:1,creatorId:1,donation:1,key:'$publication.key',
      title:'$publication.snapshot.title',summary:'$publication.snapshot.summary',canCopy:{$eq:[{$type:'$publication.templateId'},'string']}}},
    {$lookup:{from:'workspaces',localField:'workspaceId',foreignField:'_id',as:'team',
      pipeline:[{$match:{type:'group'}},{$project:{_id:1}}]}},
    {$match:{'team.0':{$exists:true}}},
    {$set:{followId:{$concat:[actor.id,':','$_id']}}},
    {$lookup:{from:'public_project_follows',localField:'followId',foreignField:'_id',as:'follow',pipeline:[{$project:{_id:1}}]}},
    ...(search.get('followed') === '1' ? [{$match:{'follow.0':{$exists:true}}}] : []),
    {$skip:skip},{$limit:pageSize+1},
    {$set:{followed:{$gt:[{$size:'$follow'},0]}}},
  ],options(store)).toArray();
  return {page,hasNext:projects.length > pageSize,projects:projects.slice(0,pageSize).map(project=>({
    key:project.key,title:project.title,summary:project.summary,followed:project.followed,
    canDonate:Boolean(publicDonateTarget(project)),canCopy:project.canCopy,
  }))};
}

export async function followPublicProject(store:Store,actor:Actor,key:string,followed:unknown) {
  if (actor.demo) throw noAccess();
  if (typeof followed !== 'boolean') throw new ApiError(400,'กรุณาระบุสถานะการติดตาม');
  const project = await rows(store,'projects').findOne({...publicListing,'publication.key':key},
    {...options(store),projection:{workspaceId:1}});
  if (!project) throw noAccess();
  const team = await rows(store,'workspaces').updateOne({_id:project.workspaceId,type:'group'},{$inc:{mutationVersion:1}},options(store));
  if (!team.matchedCount) throw noAccess();
  const entry = {_id:`${actor.id}:${project._id}`};
  const follows = rows(store,'public_project_follows');
  if (followed) {
    await follows.updateOne(entry,{$setOnInsert:{projectId:project._id,workspaceId:project.workspaceId}}, {...options(store),upsert:true});
  } else {
    await follows.deleteOne(entry,options(store));
  }
  return {followed};
}
