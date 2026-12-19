import type { PublicProjectDirectory } from '../shared/project-publication.ts';
import { rows, type Store } from './mongo.ts';
import { publicDonateTarget, type StoredProjectDonate } from './project-donate.ts';
import { ApiError, noAccess, stringField } from './task-validation.ts';
import { livePublicWorkspaceExpression } from './public-project-scope.ts';
import { publicProjectPerson, readPublicProjectPeople, type PublicProjectPeopleSource } from './public-project-people.ts';

type Actor = {id:string; demo:boolean};
type WorkCounts = {count:number; total:number; done:number; doing:number; featured?:{title:string; rank:number}};
type Entry = PublicProjectPeopleSource & {creatorId?:string; donation?:StoredProjectDonate; key:string; title:string; summary:string;
  publishedAt?:string; taskCount:number; live:boolean; color?:string; cover?:boolean; work:WorkCounts[]; followed?:boolean; canCopy:boolean};
const pageSize = 24;
const publicListing = {'publication.status':'published','publication.directoryListed':true,demoSeed:{$ne:true}};
const options = (store:Store) => ({session:store.session});

export async function readPublicProjectDirectory(store:Store,actor:Actor | null,search:URLSearchParams):Promise<PublicProjectDirectory> {
  if (actor?.demo) throw noAccess();
  const page = Number(search.get('page') ?? '1');
  const skip = (page - 1) * pageSize;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(skip)) throw new ApiError(400,'เลขหน้าไม่ถูกต้อง');
  const query = stringField(search.get('q') ?? '','ข้อความค้นหา',120);
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const searchFields = query ? {$or:['publication.snapshot.title','publicSummary'].map(field=>({[field]:{$regex:literal,$options:'i'}}))} : {};
  const projects = await rows(store,'projects').aggregate<Entry>([
    {$match:publicListing},
    {$set:{live:livePublicWorkspaceExpression}},
    {$set:{publicSummary:{$cond:[{$and:['$live',{$eq:['$publication.snapshot.summary','']}]},
      {$ifNull:['$description','']},'$publication.snapshot.summary']}}},
    ...(query ? [{$match:searchFields}] : []),
    {$sort:{'publication.decisionAt':-1,_id:1}},
    {$project:{workspaceId:1,creatorId:1,donation:1,memberIds:1,assigneeIds:1,color:1,cover:{$eq:[{$type:'$image.resourceId'},'string']},key:'$publication.key',
      title:'$publication.snapshot.title',summary:'$publicSummary',publishedAt:'$publication.decisionAt',live:1,
      publishedTaskIds:{$ifNull:['$publication.snapshot.tasks.id',[]]},canCopy:{$eq:[{$type:'$publication.templateId'},'string']}}},
    {$lookup:{from:'workspaces',localField:'workspaceId',foreignField:'_id',as:'team',
      pipeline:[{$match:{type:'group'}},{$project:{_id:1}}]}},
    {$match:{'team.0':{$exists:true}}},
    ...(actor ? [
      {$set:{followId:{$concat:[actor.id,':','$_id']}}},
      {$lookup:{from:'public_project_follows',localField:'followId',foreignField:'_id',as:'follow',pipeline:[{$project:{_id:1}}]}},
      ...(search.get('followed') === '1' ? [{$match:{'follow.0':{$exists:true}}}] : []),
    ] : []),
    {$skip:skip},{$limit:pageSize+1},
    {$lookup:{from:'tasks',localField:'_id',foreignField:'projectId',let:{workspace:'$workspaceId',live:'$live',ids:'$publishedTaskIds'},as:'work',
      pipeline:[{$match:{deletedBatch:null,workAccessRootId:{$exists:false},
        $expr:{$and:[{$eq:['$workspaceId','$$workspace']},{$or:['$$live',{$in:['$_id','$$ids']}]}]}}},
        {$set:{root:{$and:[{$eq:[{$ifNull:['$parentId',null]},null]},{$ne:['$boardOnly',true]}]}}},
        {$set:{featureRank:{$cond:[{$and:['$root',{$not:[{$in:['$status',['done','cancelled','closed','mixed']]}]}]},
          {$cond:[{$eq:['$status','doing']},2,1]},0]}}},
        {$group:{_id:null,count:{$sum:1},total:{$sum:{$cond:['$root',1,0]}},
          done:{$sum:{$cond:[{$and:['$root',{$eq:['$status','done']}]},1,0]}},
          doing:{$sum:{$cond:[{$and:['$root',{$eq:['$status','doing']}]},1,0]}},
          featured:{$top:{sortBy:{featureRank:-1,seq:1,_id:1},output:{title:'$title',rank:'$featureRank'}}}}}]}},
    {$set:{taskCount:{$ifNull:[{$first:'$work.count'},0]},followed:{$gt:[{$size:{$ifNull:['$follow',[]]}},0]}}},
  ],options(store)).toArray();
  const listed = projects.slice(0,pageSize);
  const people = await readPublicProjectPeople(store,listed.filter(project=>project.live));
  return {page,hasNext:projects.length > pageSize,projects:listed.map(project=>{
    const {total = 0,done = 0,doing = 0,featured} = project.work[0] ?? {};
    return {
      key:project.key,title:project.title,summary:project.summary,publishedAt:project.publishedAt,
      taskCount:project.taskCount,followed:Boolean(project.followed),
      canDonate:Boolean(publicDonateTarget(project)),canCopy:project.canCopy,
      ...(project.live ? {
        color:project.color,...(project.cover ? {cover:true as const} : {}),
        people:people.get(project._id).map(person=>publicProjectPerson(person,project.key)),
        progress:{total,done,doing,...(!project.summary && featured?.rank ? {featured:featured.title,featuredDoing:featured.rank===2} : {})},
      } : {}),
    };
  })};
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
