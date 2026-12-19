import { createHash } from 'node:crypto';
import type { Document } from 'mongodb';
import { emptyWorkCounts, latestReportRange, reportAssignmentLimit, reportDate, reportDateBounds, reportRecentLimit, validReportRange,
  workCountCategory, workCountTotal, type ReportActivity, type ReportMember, type ReportProject, type ReportTask,
  type ReportDateRange, type TeamWorkReport } from '../shared/team-work-report.ts';
import type { Status } from '../shared/workflow.ts';
import { acceptedProjectGuests } from './collaboration-invitations.ts';
import { memberProfileProjection, type MemberProfile } from './member-profiles.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError, idField, noAccess } from './task-validation.ts';
import { collaborationGrantScopes } from './collaboration-access.ts';
import { canReadProjectWork, canReadPublishedProjectWork, projectAudience } from './project-permissions.ts';

const reportVersion = 5;
const snapshotLifetime = 14 * 86_400_000;
const taskBatchSize = 250;

type ProjectSnapshot = Pick<ReportProject,'work'|'unassigned'|'members'|'contributorIds'> & {
  _id:string; revision:string|null; range:ReportDateRange; computedAt:Date; expiresAt:Date;
};
type Project = Parameters<typeof projectAudience>[0] & {_id:string; name:string; boardRevision?:string};
type VisibleTask = {_id:string; boardOnly?:boolean; title:string; status:Status; assigneeIds:string[]; contributorIds:string[]};
type BatchTask = ReportTask & {countedAssignees:string[]};
type ReportEvent = {
  _id:string; taskId:string; authorId:string; createdAt:string; seq?:number;
  body?:string; checklist?:boolean; role?:boolean; transition?:Status;
};

function eventKind(event:ReportEvent, comment:boolean):ReportActivity['kind'] {
  if (comment) return 'comment';
  if (event.transition) return 'status';
  if (event.checklist) return 'checklist';
  if (event.role) return 'role';
  return event.body === 'สร้างงาน' || event.body === 'สร้างการ์ดบนบอร์ด' ? 'create' : 'edit';
}

async function summarizeProject(store:Store, projectId:string, workspaceId:string, roots:string[]|null, range:ReportDateRange,
  scopedWork?:Document) {
  const options = {session:store.session};
  const work = emptyWorkCounts();
  let unassigned = 0;
  const members = new Map<string,ReportMember>();
  const taskContributors = new Set<string>();
  const {since,before} = reportDateBounds(range);
  function forPerson(id:string) {
    let member = members.get(id);
    if (!member) {
      member = {id,assigned:emptyWorkCounts(),tasks:[],relatedWork:emptyWorkCounts(),activityTaskCount:0,activityTasks:[],
        daily:{},recent:[],completionDays:{},completions:[]};
      members.set(id,member);
    }
    return member;
  }
  const tasks = rows(store,'tasks').aggregate<VisibleTask>([
    {$match:{projectId,workspaceId,deletedBatch:null,
      ...(roots && {workAccessRootId:{$in:[null,...roots]}}),...scopedWork}},
    {$sort:{seq:-1,_id:1}},
    {$project:{title:1,status:1,parentId:1,boardOnly:1,workAccessRootId:1}},
    {$lookup:{from:'assignments',localField:'_id',foreignField:'taskId',as:'assignments',
      pipeline:[{$project:{_id:0,userId:1}}]}},
    {$lookup:{from:'collaboration_invitations',localField:'_id',foreignField:'scopeId',as:'guests',
      let:{parentId:{$ifNull:['$parentId',null]}},pipeline:[
        {$match:{workspaceId,projectId,scopeType:'task',role:{$in:['responsible','helper']},status:'accepted',requiresMembership:false,
          recipientId:{$type:'string'},
          $expr:{$eq:[{$ifNull:['$parentId',null]},'$$parentId']}}},
        {$project:{_id:0,recipientId:1,role:1}},
      ]}},
    {$project:{title:1,status:1,boardOnly:1,assigneeIds:{$setUnion:['$assignments.userId',{$cond:[
      {$ifNull:['$workAccessRootId',false]},[],{$map:{input:{$filter:{input:'$guests',cond:{$eq:['$$this.role','responsible']}}},in:'$$this.recipientId'}},
    ]}]},contributorIds:{$cond:[{$ifNull:['$workAccessRootId',false]},[],
      {$map:{input:{$filter:{input:'$guests',cond:{$eq:['$$this.role','helper']}}},in:'$$this.recipientId'}},
    ]}}},
  ],options);

  async function readActivity(batch:Map<string,BatchTask>) {
    if (!batch.size) return;
    const latestTransitions = new Map<string,ReportEvent>();
    const latestActivity = new Map<string,Map<string,string>>();
    const scope = {taskId:{$in:[...batch.keys()]},createdAt:{$gte:since,$lt:before},authorId:{$type:'string'}};
    const visibleHistory = {$or:[{workScope:{$exists:false}},
      {'workScope.workspaceId':workspaceId,...(roots && {'workScope.workAccessRootId':{$in:roots}})}]};
    for (const collection of ['history','comments'] as const) {
      const pipeline:Document[] = collection === 'comments'
        ? [{$match:scope},{$project:{taskId:1,authorId:1,createdAt:1}}]
        : [{$match:{...scope,...visibleHistory}},
          {$lookup:{from:'task_transitions',localField:'_id',foreignField:'_id',as:'transitions',
            pipeline:[{$project:{_id:0,toStatus:1}}]}},
          {$project:{taskId:1,authorId:1,createdAt:1,seq:1,body:1,transition:{$first:'$transitions.toStatus'},
            checklist:{$ne:[{$type:'$checklistChange'},'missing']},role:{$ne:[{$type:'$contribution'},'missing']}}}];
      for await (const event of rows(store,collection).aggregate<ReportEvent>(pipeline,options)) {
        const task = batch.get(event.taskId)!;
        const timestamp = Date.parse(event.createdAt);
        if (!Number.isFinite(timestamp)) continue;
        if (event.transition && task.status === 'done') {
          const latest = latestTransitions.get(task.id);
          if (!latest || event.createdAt > latest.createdAt ||
              (event.createdAt === latest.createdAt && (event.seq ?? 0) > (latest.seq ?? 0))) latestTransitions.set(task.id,event);
        }
        const day = reportDate(timestamp);
        const member = forPerson(event.authorId);
        member.daily[day] = (member.daily[day] ?? 0) + 1;
        let authors = latestActivity.get(task.id);
        if (!authors) {
          authors = new Map();
          latestActivity.set(task.id,authors);
        }
        if (event.createdAt > (authors.get(event.authorId) ?? '')) authors.set(event.authorId,event.createdAt);
        const recent = member.recent;
        if (recent.length === reportRecentLimit && event.createdAt < recent.at(-1)!.at) continue;
        recent.push({id:event._id,taskId:task.id,title:task.title,at:event.createdAt,
          kind:eventKind(event,collection === 'comments'),...(event.transition && {status:event.transition})});
        recent.sort((left,right)=>right.at.localeCompare(left.at) || right.id.localeCompare(left.id));
        if (recent.length > reportRecentLimit) recent.pop();
      }
    }
    for (const [taskId,authors] of latestActivity) {
      const {id,title,status,countedAssignees} = batch.get(taskId)!;
      for (const [authorId,at] of authors) {
        const member = forPerson(authorId);
        member.activityTaskCount++;
        if (!countedAssignees.includes(authorId)) member.relatedWork[workCountCategory(status)]++;
        member.activityTasks.push({id,title,status,at});
        member.activityTasks.sort((left,right)=>right.at.localeCompare(left.at) || left.id.localeCompare(right.id));
        if (member.activityTasks.length > reportAssignmentLimit) member.activityTasks.pop();
      }
    }
    for (const [taskId,event] of latestTransitions) {
      if (event.transition !== 'done') continue;
      const member = forPerson(event.authorId);
      const day = reportDate(Date.parse(event.createdAt));
      member.completionDays[day] = (member.completionDays[day] ?? 0) + 1;
      member.completions.push({taskId,title:batch.get(taskId)!.title,at:event.createdAt});
      member.completions.sort((left,right)=>right.at.localeCompare(left.at) || left.taskId.localeCompare(right.taskId));
      if (member.completions.length > reportAssignmentLimit) member.completions.pop();
    }
  }

  // Finish the task cursor before reading history on the same transaction session.
  const visible = await tasks.toArray();
  const batch = new Map<string,BatchTask>();
  for (const {_id:id,title,status,boardOnly,assigneeIds,contributorIds} of visible) {
    const task = {id,title,status};
    // Only tasks count towards project workload. Board cards contribute through activity.
    if (!boardOnly) {
      const category = workCountCategory(status);
      work[category]++;
      if (!assigneeIds.length) unassigned++;
      for (const memberId of assigneeIds) {
        const member = forPerson(memberId);
        member.assigned[category]++;
        member.relatedWork[category]++;
        if (member.tasks.length < reportAssignmentLimit) member.tasks.push(task);
      }
      for (const userId of contributorIds) taskContributors.add(userId);
    }
    batch.set(id,{...task,countedAssignees:boardOnly ? [] : assigneeIds});
    if (batch.size === taskBatchSize) {
      await readActivity(batch);
      batch.clear();
    }
  }
  await readActivity(batch);
  return {work,unassigned,contributorIds:[...taskContributors].sort(),members:[...members.values()].sort((left,right)=>left.id.localeCompare(right.id))};
}

export async function readTeamWorkReport(store:Store, accountId:string, workspace:unknown, dates:URLSearchParams, now = new Date()):Promise<TeamWorkReport> {
  const workspaceId = idField(workspace);
  const options = {session:store.session};
  const roster = await rows(store,'members').find<{userId:string; role:string}>({workspaceId},
    {...options,projection:{_id:0,userId:1,role:1}}).toArray();
  const role = roster.find(member=>member.userId === accountId)?.role;
  const space = await rows(store,'workspaces').findOne({_id:workspaceId,type:{$in:['group','organization']}},
    {...options,projection:{type:1}});
  if (!role || !space) throw noAccess();

  const today = reportDate(now.getTime());
  const from = dates.get('from');
  const to = dates.get('to');
  const custom = from !== null || to !== null;
  if (custom && !validReportRange(from ?? '',to ?? '',today)) {
    throw new ApiError(400,'กรุณาเลือกวันเริ่มและวันสิ้นสุดที่ถูกต้อง โดยวันสิ้นสุดไม่เกินวันนี้');
  }
  const range = custom ? {from:from!,to:to!} : latestReportRange(today);
  const currentMembers = new Set(roster.map(member=>member.userId));
  const peopleIds = new Set(currentMembers);
  const owners = roster.filter(member=>member.role === 'owner').map(member=>member.userId);
  const collaboration = space.type === 'group' && role === 'member'
    ? await collaborationGrantScopes(store,accountId,[workspaceId]) : undefined;
  const candidates = await rows(store,'projects').find<Project>({workspaceId},{...options,projection:{
    name:1,boardRevision:1,memberIds:1,assigneeIds:1,creatorId:1,managerIds:1,discovery:1,
  }})
    .sort({name:1,_id:1}).toArray();
  const projects = candidates.filter(project=>{
    const audience = projectAudience(project,accountId,role,space.type,collaboration?.projectGrants.get(project._id)?.workspaceId === workspaceId);
    return audience === 'member' || audience === 'details';
  });
  // Like Manage People, only show guest rosters to team leaders and members of that project.
  const rosterProjects = projects.filter(project=>role === 'owner' || role === 'manager' || project.memberIds?.includes(accountId));
  const visibleRosters = new Set(rosterProjects.map(project=>project._id));
  const guests = new Map<string,{id:string;responsible:boolean}[]>();
  if (rosterProjects.length) {
    const grants = rows(store,'collaboration_invitations').find({
      ...acceptedProjectGuests(workspaceId),scopeId:{$in:[...visibleRosters]},$expr:{$eq:['$scopeId','$projectId']},
    },{...options,projection:{scopeId:1,recipientId:1,requiresMembership:1,role:1}});
    for await (const grant of grants) {
      if (grant.requiresMembership && !currentMembers.has(grant.recipientId)) continue;
      const entries = guests.get(grant.scopeId) ?? [];
      entries.push({id:grant.recipientId,responsible:grant.role === 'responsible'});
      guests.set(grant.scopeId,entries);
    }
  }
  const roots = role === 'owner' ? null : await rows(store,'tasks').distinct<string>('_id',{
    workspaceId,parentId:null,'workAccess.revision':{$exists:true},'workAccess.memberIds':accountId,
  },options);
  // Readers share snapshots only when their restricted work scopes are identical.
  const visibility = roots ? createHash('sha256').update(JSON.stringify(roots.sort())).digest('hex') : 'owner';
  const scopedProjects = new Set(projects.filter(project=>{
    const grant = collaboration?.projectGrants.get(project._id);
    return !canReadProjectWork(project,accountId,role,space.type,grant?.workspaceId === workspaceId ? grant : undefined)
      && !canReadPublishedProjectWork(project,role,space.type);
  }).map(project=>project._id));
  const assignedIds = scopedProjects.size ? await rows(store,'assignments').distinct<string>('taskId',{userId:accountId},options) : [];
  const scopedIds = [...new Set([...assignedIds,...(collaboration?.taskGrants.keys() ?? [])])].sort();
  const scopedWork = {$or:[{_id:{$in:scopedIds}},...((roots?.length ?? 0) ? [{workAccessRootId:{$in:roots}}] : []),
    {creatorId:accountId,advisorCreated:{$ne:true}},{'workContributions.userId':accountId}]};
  const scopedVisibility = createHash('sha256').update(JSON.stringify([visibility,accountId,scopedIds])).digest('hex');
  // Keep one custom snapshot per visibility scope and project so arbitrary date ranges do not grow the cache.
  const keyFor = (projectId:string) => JSON.stringify([reportVersion,workspaceId,projectId,
    scopedProjects.has(projectId) ? scopedVisibility : visibility,...(custom ? ['custom'] : [])]);
  const snapshots = store.db.collection<ProjectSnapshot>('team_work_report_snapshots');
  const cached = projects.length ? await snapshots.find({
    _id:{$in:projects.map(project=>keyFor(project._id))},expiresAt:{$gt:now},
  },options).toArray() : [];
  const cache = new Map(cached.map(snapshot=>[snapshot._id,snapshot]));
  const report:ReportProject[] = [];
  for (const {_id:id,name,boardRevision,memberIds = [],assigneeIds = []} of projects) {
    const key = keyFor(id);
    const revision = boardRevision ?? null;
    let snapshot = cache.get(key);
    if (snapshot?.revision !== revision || snapshot.range.from !== range.from || snapshot.range.to !== range.to) {
      const data = await summarizeProject(store,id,workspaceId,roots,range,scopedProjects.has(id) ? scopedWork : undefined);
      snapshot = {_id:key,revision,range,computedAt:now,expiresAt:new Date(now.getTime()+snapshotLifetime),...data};
      await snapshots.replaceOne({_id:key},snapshot,{...options,upsert:true});
    }
    // Resolve current participation even on a cache hit. A past event alone does not confer membership.
    const projectGuests = guests.get(id) ?? [];
    const responsible = new Set(assigneeIds.filter(userId=>currentMembers.has(userId)));
    for (const guest of projectGuests) if (guest.responsible) responsible.add(guest.id);
    for (const member of snapshot.members) if (workCountTotal(member.assigned)) responsible.add(member.id);
    const contributors = new Set(projectGuests.filter(guest=>!currentMembers.has(guest.id) && !responsible.has(guest.id)).map(guest=>guest.id));
    if (visibleRosters.has(id)) for (const userId of snapshot.contributorIds) {
      if (!currentMembers.has(userId) && !responsible.has(userId)) contributors.add(userId);
    }
    const participants = new Set([...owners,...memberIds.filter(userId=>currentMembers.has(userId)),...projectGuests.map(guest=>guest.id),
      ...responsible,...contributors]);
    const members = snapshot.members.filter(member=>participants.has(member.id));
    for (const userId of participants) peopleIds.add(userId);
    report.push({id,name,participantIds:[...participants].sort(),responsibleIds:[...responsible].sort(),contributorIds:[...contributors].sort(),
      work:snapshot.work,unassigned:snapshot.unassigned,members});
  }
  const users = peopleIds.size ? await rows(store,'users').find<MemberProfile & {_id:string}>({_id:{$in:[...peopleIds]}},
    {...options,projection:{...memberProfileProjection(true),_id:1}}).toArray() : [];
  const profiles = new Map(users.map(user=>[user._id,user]));
  const people = [...peopleIds].map(id=>{
    const profile = profiles.get(id);
    const member = currentMembers.has(id);
    const imageUrl = member && profile?.profileDisplay?.showPhoto !== false ? profile?.imageUrl : undefined;
    return {id,name:profile?.name ?? 'บัญชีที่ไม่พร้อมใช้งาน',member,...(imageUrl && {imageUrl})};
  })
    .sort((left,right)=>left.name.localeCompare(right.name,'th') || left.id.localeCompare(right.id));
  return {accountId,workspaceId,today,range,projects:report,people};
}
