import type { Document, MongoClient } from 'mongodb';
import { rows, type Store } from './mongo.ts';
import { imageUrlFor } from './image-url.ts';
import { shareWorkspaceTypes, taskShareRoles } from './task-shares.ts';
import { listAccountTaskInvites } from './task-invitations.ts';
import { listAccountProjectInvites } from './project-invitations.ts';
import { projectShareScopes } from './project-share-access.ts';
import { canReadProjectWork, canReadPublishedProjectWork, canWorkInProject, isProjectVisitor, projectAudience, projectManagementAccess } from './project-permissions.ts';
import { ownProjectJoinRequests, pendingProjectJoinRequests } from './project-discovery.ts';
import { defaultProjectDiscovery } from '../shared/project-discovery.ts';
import { protectedWorkspaceId, workspaceOrder } from './workspace-deletion.ts';
import { collaborationGrantScopes, taskCollaborationPermissions, type CollaborationAccess, type ProjectCollaborationGrant } from './collaboration-access.ts';

import { noAccess } from './task-validation.ts';
import type { TaskDependency } from '../shared/project-sequence.ts';
import { auditWorkEntities } from '../shared/project-audit.ts';
import { boardMoveNeedsProjectMembership } from '../shared/task-board.ts';
import { canReadWork, workPolicies } from './work-visibility.ts';
import { memberProfileProjection, visibleMemberProfile, type MemberProfile } from './member-profiles.ts';
import { accountBillingPlan, activeBillingExpiry, type WorkspaceSubscription } from '../shared/billing-plans.ts';

type CollaborationParticipant = {
  scopeType:'project'|'task'; scopeId:string; workspaceId:string; projectId:string|null; parentId:string|null; recipientId:string;
  role:'responsible'|'helper'; requiresMembership:boolean;
};

type ProjectBoard = { workspaceId:string; projectId:string; revision:string };
type CachedBoard = { revision:string; cards:Document[]; expires:number };
const projectBoards = new WeakMap<MongoClient, Map<string,CachedBoard>>();
const projectPreviewLimit = 220;

async function readCards(store:Store, userId:string, taskScope:Document, summary:boolean, board?:ProjectBoard) {
  let cache:Map<string,CachedBoard> | undefined;
  const key = board && JSON.stringify([store.db.databaseName,board.workspaceId,board.projectId]);
  if (key && !store.session?.inTransaction()) {
    cache = projectBoards.get(store.db.client);
    if (!cache) projectBoards.set(store.db.client, cache = new Map());
    const hit = cache.get(key);
    if (hit?.revision === board.revision && hit.expires > Date.now()) return hit.cards;
  }
  const data = await rows(store,'tasks').aggregate([
    { $match:taskScope },
    { $sort:workspaceOrder },
    { $project:{
      _id: 0, id: 1, taskKey: 1, workspaceId: 1, projectId: 1, parentId: 1, creatorId: 1, title: 1, advisorCreated:1,
      projectFolderId:1, teamPlan:1,
      description: 1, ...(!summary && {descriptionHtml: 1}), status: 1, blocked: 1, priority: 1, startDate: 1, dueDate: 1, version: 1,
      expiresAt: 1, deletedRoot: 1, deletedBatch: 1, workflow: 1, requiresTest: 1, imageUrl:imageUrlFor('tasks'),
      board: 1, boardOnly:1, boardPlacement: 1, boardPositionRevision: 1, emptyBoardStatus:1, dependencyIds:1, workAccessRootId:1, storyPoints:1,
      contributorIds:'$workContributions.userId',
      checklistLinks:{$map:{
        input:{$filter:{input:{$ifNull:['$checklist',[]]},as:'item',cond:{$ne:[{$ifNull:['$$item.linkedTaskId',null]},null]}}},
        as:'item',in:{linkedTaskId:'$$item.linkedTaskId',done:'$$item.done'},
      }},
      checklistProgress: {$let:{
        vars:{items:{$ifNull:['$checklist',[]]}},
        in:{total:{$size:'$$items'},done:{$size:{$filter:{input:'$$items',as:'item',cond:{$eq:['$$item.done',true]}}}}},
      }},
    } },
    { $lookup:{
      from:'assignments',localField:'id',foreignField:'taskId',as:'assignments',
      pipeline:[{ $sort:workspaceOrder },{ $project:{_id:0,userId:1} }],
    } },
    { $lookup:{
      from:'comments',localField:'id',foreignField:'taskId',as:'commentCounts',
      pipeline:[{ $count:'total' }],
    } },
    { $lookup:{
      from:'project_audit',localField:'id',foreignField:'entityId',as:'workActivity',
      let:{workspaceId:'$workspaceId',projectId:'$projectId',workRootId:{$ifNull:['$workAccessRootId',null]}},
      pipeline:[
        {$match:{entity:{$in:[...auditWorkEntities]},actorId:{$type:'string'},$or:[
          {action:'move','after.column':{$exists:true}},
          {action:'update','after.status':{$exists:true}},
          {action:'update','after.detailsEdited':true},
          {action:'checklist','after.checklistDone':true},
        ],$expr:{$and:[
          {$eq:['$workspaceId','$$workspaceId']},{$eq:['$projectId','$$projectId']},
          {$eq:[{$ifNull:['$workRootId',null]},'$$workRootId']},
        ]}}},
        {$group:{_id:'$actorId',latest:{$max:'$seq'}}},
        {$sort:{latest:-1,_id:1}},
      ],
    } },
    ...(!board ? [{ $lookup:{
      from:'task_folder_links',localField:'id',foreignField:'taskId',as:'folderLinks',
      pipeline:[{ $match:{userId} },{ $project:{_id:0,folderId:1} }],
    } }] : []),
    { $set:{
      assigneeIds:'$assignments.userId',
      activityActorIds:'$workActivity._id',
      commentCount:{ $ifNull:[{ $first:'$commentCounts.total' },0] },
      ...(!board && {folderId:{ $first:'$folderLinks.folderId' }}),
    } },
    { $unset:['assignments','commentCounts','workActivity','folderLinks'] },
  ],{session:store.session,batchSize:256}).toArray();
  // Keep only account-independent card fields. Every request checks membership and reads current permissions.
  if (cache && key && data.length <= 500 && Buffer.byteLength(JSON.stringify(data)) <= 1024 * 1024) {
    cache.delete(key);
    cache.set(key,{revision:board.revision,cards:data,expires:Date.now() + 30000});
    if (cache.size > 12) cache.delete(cache.keys().next().value);
  }
  return data;
}

export async function getState(store: Store, user: { id: string, demo?: boolean }, summary = false,
  {projectId,sharedProjectId,sharedOverview,teamReport,deferInvites,deferProfiles}: {
    projectId?:string;sharedProjectId?:string;sharedOverview?:boolean;teamReport?:boolean;deferInvites?:boolean;deferProfiles?:boolean;
  } = {}) {
  const options = { session: store.session };
  const byCreation = workspaceOrder;
  const memberships = await rows(store,'members').aggregate([
    { $match:{userId:user.id} },
    { $lookup:{
      from:'workspaces',localField:'workspaceId',foreignField:'_id',as:'workspace',
      pipeline:[{ $project:{id:1,seq:1,name:1,type:1,description:1,paidUntil:1,teamProLifetime:1,imageUrl:imageUrlFor('workspaces')} }],
    } },
    { $unwind:{path:'$workspace',preserveNullAndEmptyArrays:true} },
    { $sort:{'workspace.seq':1,'workspace._id':1} },
    { $lookup:{
      from:'members',localField:'workspaceId',foreignField:'workspaceId',as:'members',
      pipeline:[{ $sort:byCreation },{ $project:{_id:0,userId:1,role:1} }],
    } },
    { $project:{_id:0,workspaceId:1,role:1,workspace:1,memberIds:'$members.userId',
      ownerIds:{$map:{input:{$filter:{input:'$members',as:'member',cond:{$eq:['$$member.role','owner']}}},
        as:'owner',in:'$$owner.userId'}}} },
  ],options).toArray();
  const workspaceIds = memberships.map(link => link.workspaceId);
  const roles = new Map(memberships.map(link => [link.workspaceId, link.role]));
  const memberIdsByWorkspace = new Map<string,Set<string>>(memberships.map(link => [link.workspaceId,new Set(link.memberIds)]));
  const inWorkspace = { workspaceId: { $in: workspaceIds } };
  const projectRows = await rows(store, 'projects').find(inWorkspace, {
    ...options, projection: { _id: 0, id: 1, workspaceId: 1, name: 1, color: 1, workflow: 1, requiresTest: 1,
      creatorId:1, memberIds:1, managerIds:1, assigneeIds:1, creatorResponsibilityWithdrawn:1, executionMode:1, imageUrl:imageUrlFor('projects'),
      'publication.status':1,'publication.revisionRequest.status':1,discovery:1,
      ...(!projectId && !sharedProjectId && !sharedOverview && {descriptionPreview:{$let:{
        vars:{text:{$trim:{input:{$ifNull:['$description','']}}}},
        in:{$switch:{branches:[
          {case:{$eq:['$$text','']},then:'$$REMOVE'},
          {case:{$gt:[{$strLenCP:'$$text'},projectPreviewLimit]},then:{$concat:[{$substrCP:['$$text',0,projectPreviewLimit]},'…']}},
        ],default:'$$text'}},
      }}}),
      ...(projectId && {boardRevision:1,lastActivityAt:1,
        description:{$cond:[{$eq:['$id',projectId]},'$description','$$REMOVE']},
        repositoryUrls:{$cond:[{$eq:['$id',projectId]},'$repositoryUrls','$$REMOVE']},
        taskFolders:{$cond:[{$eq:['$id',projectId]},'$taskFolders','$$REMOVE']},
      }),
    },
  }).sort(byCreation).toArray();
  const selected = projectId ? projectRows.find(project => project.id === projectId) : undefined;
  if (projectId && (!selected || !memberships.some(link => link.workspace?.id === selected.workspaceId))) throw noAccess();
  const boardScope = selected && {projectId:selected.id,workspaceId:selected.workspaceId};
  const board = boardScope && {...boardScope,revision:JSON.stringify([selected.boardRevision,selected.lastActivityAt])};
  const externalProject = sharedProjectId && !user.demo ? await rows(store,'projects').findOne({
    _id:sharedProjectId,workspaceId:{$nin:workspaceIds},
  },{...options,projection:{workspaceId:1}}) : null;
  if (sharedProjectId && !externalProject) throw noAccess();
  const sharedBoard = externalProject ? {projectId:externalProject._id,workspaceId:externalProject.workspaceId} : undefined;
  const selectedBoard = boardScope ?? sharedBoard;
  const collaborationParticipants = new Map<string,CollaborationParticipant[]>();
  const guestIds = new Set<string>();
  if (!user.demo) {
    const responsible = {scopeType:{$in:['project','task']},requiresMembership:false,role:'responsible'};
    const grants = await rows(store,'collaboration_invitations').find<CollaborationParticipant>({
      status:'accepted',
      $or:[{...responsible,...(selectedBoard ?? {$or:[inWorkspace,{recipientId:user.id}]})},
        {scopeType:'task',role:'helper',...(selectedBoard ?? inWorkspace)}],
    },{...options,projection:{_id:0,scopeType:1,scopeId:1,workspaceId:1,projectId:1,parentId:1,recipientId:1,role:1,requiresMembership:1}})
      .sort({createdAt:1,_id:1}).toArray();
    for (const grant of grants) {
      const existing = collaborationParticipants.get(grant.scopeId);
      if (existing) existing.push(grant);
      else collaborationParticipants.set(grant.scopeId,[grant]);
    }
  }
  const collaborationPeople = (role:CollaborationParticipant['role'], scopeType:CollaborationParticipant['scopeType'],
    id:string, workspaceId:string, projectId:string|null, parentId:string|null) => {
    const grants = collaborationParticipants.get(id) ?? [];
    return [...new Set(grants.filter(grant => grant.role === role && grant.scopeType === scopeType && grant.workspaceId === workspaceId &&
      grant.projectId === projectId && grant.parentId === parentId &&
      (!grant.requiresMembership || memberIdsByWorkspace.get(workspaceId)?.has(grant.recipientId))).map(grant => grant.recipientId))];
  };
  const attachGuestAssignees = (ids:string[]) => {
    for (const id of ids) guestIds.add(id);
    return ids.length ? {guestAssigneeIds:ids} : {};
  };
  const projectScopes = user.demo || board ? [] : await projectShareScopes(store,user.id,workspaceIds,sharedProjectId);
  const { projectGrants, taskGrants } = user.demo ? {
    projectGrants: new Map<string, ProjectCollaborationGrant>(),
    taskGrants: new Map<string,CollaborationAccess>(),
  } : await collaborationGrantScopes(store,user.id,workspaceIds,selectedBoard);
  const externalProjectScopes = [
    ...projectScopes.map(scope=>({workspaceId:scope.workspaceId,_id:{$in:scope.projectIds}})),
    ...[...projectGrants].filter(([, grant])=>!roles.has(grant.workspaceId))
      .map(([projectId, grant])=>({workspaceId:grant.workspaceId,_id:{$in:[projectId]}})),
  ];
  const externalProjects = externalProjectScopes.length ? await rows(store,'projects').find({
    $or:externalProjectScopes,
  },{...options,projection:{_id:1,workspaceId:1,name:1,color:1,imageUrl:imageUrlFor('projects')}}).sort(byCreation).toArray() : [];
  const externalProjectWorkspaces = new Map(externalProjects.map(project=>[project._id,project.workspaceId]));
  if (sharedBoard && externalProjectWorkspaces.get(sharedBoard.projectId) !== sharedBoard.workspaceId) throw noAccess();
  const shareRoles = user.demo || board ? new Map<string, 'view' | 'edit'>() : await taskShareRoles(store,user.id,workspaceIds,sharedBoard);
  const individuallyShared = {_id:{$in:[...new Set([...shareRoles.keys(),...taskGrants.keys()])]},deletedBatch:null};
  const externalTaskScopes:Document[] = externalProjects.map(project=>({workspaceId:project.workspaceId,projectId:project._id,deletedBatch:null}));
  if (individuallyShared._id.$in.length) externalTaskScopes.push(individuallyShared);
  const taskScope = boardScope ?? (sharedBoard ? {...sharedBoard,deletedBatch:null}
    : sharedOverview ? {...individuallyShared,workspaceId:{$nin:workspaceIds}}
      : externalTaskScopes.length ? {$or:[inWorkspace,...externalTaskScopes]} : inWorkspace);
  const account = !user.demo && memberships.some(row => row.workspace?.type === 'personal' && row.role === 'owner')
    ? await rows(store, 'users').findOne({ _id: user.id }, { ...options, projection: { paidUntil: 1, individualPaidUntil: 1 } })
    : null;
  const now = Date.now();
  const accountPlan = account && accountBillingPlan(account, now);
  const available = memberships.flatMap(({ workspace, memberIds, ownerIds }) => {
    if (!workspace) return [];
    const { _id, seq, paidUntil, teamProLifetime, ...profile } = workspace;
    const role = roles.get(profile.id);
    let subscription: WorkspaceSubscription | undefined;
    if (!user.demo && profile.type === 'group') {
      const expiry = activeBillingExpiry(paidUntil, now);
      if (teamProLifetime === true) subscription = { plan: 'team_lifetime' };
      else if (expiry) subscription = { plan: 'team', paidUntil: expiry };
    } else if (profile.type === 'personal' && role === 'owner' && accountPlan && accountPlan.plan !== 'free' && accountPlan.paidUntil) {
      subscription = { plan: accountPlan.plan, paidUntil: accountPlan.paidUntil };
    }
    return [{ ...profile, role, memberIds, ownerIds, ...(subscription && { subscription }) }];
  });
  const protectedId = protectedWorkspaceId(available.map(row => ({ id: row.id, type: row.type, role: row.role })));
  const workspaces = available.map(row => ({ ...row, canDelete: !user.demo && row.role === 'owner' && row.id !== protectedId }));
  const workspaceTypes = new Map(workspaces.map(workspace => [workspace.id, workspace.type]));
  const shareWorkspaces = new Set(workspaces.filter(row => shareWorkspaceTypes.includes(row.type)).map(row => row.id));
  const audienceByProject = new Map(projectRows.map(row=>[row.id,projectAudience(row,user.id,roles.get(row.workspaceId),
    workspaceTypes.get(row.workspaceId),projectGrants.get(row.id)?.workspaceId === row.workspaceId)]));
  const configuredProjects = new Set(projectRows.filter(row=>row.discovery).map(row=>row.id));
  if (projectId && audienceByProject.get(projectId) === 'hidden') throw noAccess();
  const teamIds = workspaces.filter(item=>item.type === 'group').map(item=>item.id);
  const ownRequests = !user.demo && configuredProjects.size && teamIds.length ? await ownProjectJoinRequests(store,user.id,teamIds) : undefined;
  const pendingRequests = selected?.discovery && !user.demo && workspaceTypes.get(selected.workspaceId) === 'group' &&
    projectManagementAccess(selected,user.id,roles.get(selected.workspaceId)).canManage
    ? await pendingProjectJoinRequests(store,selected.id,selected.workspaceId,
      [...(memberIdsByWorkspace.get(selected.workspaceId) ?? [])].filter(id=>!selected.memberIds?.includes(id))) : undefined;
  const projects = projectRows.map(({boardRevision,lastActivityAt,publication,taskFolders,discovery = defaultProjectDiscovery,...row}) => {
    const role = roles.get(row.workspaceId);
    const memberIds:string[] = row.memberIds ?? [];
    const managers = new Set<string>(row.managerIds ?? []);
    const assigneeIds:string[] = row.assigneeIds ?? [];
    const group = workspaceTypes.get(row.workspaceId) === 'group';
    const projectGrant = projectGrants.get(row.id);
    const audience = audienceByProject.get(row.id);
    const ownRequest = ownRequests?.get(row.id);
    const canReadWorkDirectly = canReadProjectWork(row,user.id,role,workspaceTypes.get(row.workspaceId),
      projectGrant?.workspaceId === row.workspaceId ? projectGrant : undefined);
    const teamPublicationOnly = !canReadWorkDirectly && canReadPublishedProjectWork({discovery},role,workspaceTypes.get(row.workspaceId));
    const canOpenTasks = canReadWorkDirectly || teamPublicationOnly;
    const management = projectManagementAccess(row,user.id,role);
    const creator = row.creatorId === user.id && memberIds.includes(user.id);
    const guestAssigneeIds = collaborationPeople('responsible','project',row.id,row.workspaceId,row.id,null);
    return { ...row, requiresTest:Boolean(row.requiresTest), memberIds, assigneeIds, managerIds:memberIds.filter(id=>managers.has(id)),
      canOpenTasks,...(teamPublicationOnly ? {teamPublicationOnly:true} : {}),
      ...(!user.demo && group && canOpenTasks && row.id === projectId ? {taskFolders:taskFolders ?? []} : {}),
      ...management,
      ...(!user.demo && group && management.canManage ? {canManageDiscovery:true} : {}),
      ...(row.id === projectId && pendingRequests !== undefined ? {pendingJoinRequestCount:pendingRequests} : {}),
      ...(!user.demo && group && audience === 'details' && {
        ...(discovery.allowRequests ? {canRequestJoin:true} : {}),
        ...(ownRequest && {joinRequestStatus:ownRequest.status,
          ...(ownRequest.status === 'pending' ? {joinRequestId:ownRequest.requestId} : {})}),
      }),
      canInvite:!user.demo && group && !isProjectVisitor(row,user.id,role),
      ...(!user.demo && group && publication?.status ? {publicationStatus:publication.status} : {}),
      ...(!user.demo && group && publication?.revisionRequest?.status === 'pending' ? {publicationRevisionPending:true} : {}),
      canCreateTask:!group || canWorkInProject(row,user.id,role),
      canCreateAsAdvisor:Boolean(projectGrants.get(row.id)?.advisor),
      canWithdrawResponsibility:creator && !row.creatorResponsibilityWithdrawn ||
        (role !== 'owner' || group) && (assigneeIds.includes(user.id) || guestAssigneeIds.includes(user.id)),
      canShare:!user.demo && shareWorkspaces.has(row.workspaceId) && ['owner','manager'].includes(role),
      ...attachGuestAssignees(guestAssigneeIds),
    };
  });
  const projectsById = new Map(projects.map(project => [project.id,project]));
  const loaded = teamReport ? [] : await readCards(store,user.id,taskScope,summary,board);
  const scopedRows = loaded.flatMap(row=>row.workAccessRootId ? [{workspaceId:row.workspaceId,workAccessRootId:row.workAccessRootId}] : []);
  const policies = await workPolicies(store,scopedRows);
  const hidden = new Map<string,Document>();
  const publishedViewOnly = new Set<string>();
  const data = loaded.filter(row=>{
    const project = projectsById.get(row.projectId);
    const hasTaskAccess = row.workAccessRootId || taskGrants.has(row.id)
      || row.assigneeIds.includes(user.id) || row.contributorIds?.includes(user.id)
      || row.creatorId === user.id && !row.advisorCreated;
    const publishedReader = project?.teamPublicationOnly && !hasTaskAccess;
    const canReadTask = hasTaskAccess || (project?.canOpenTasks !== false && !(publishedReader && row.deletedBatch));
    if (canReadTask && canReadWork(row as {workspaceId:string;workAccessRootId?:string},user.id,roles.get(row.workspaceId),policies)) {
      if (publishedReader) publishedViewOnly.add(row.id);
      return true;
    }
    hidden.set(row.id,row);
    return false;
  });
  const activeCards = new Map(data.filter(task=>!task.deletedBatch).map(task=>[task.id,task]));
  const childStates = new Map<string,Map<string,string>>();
  const unfinishedParents = new Set<string>();
  for (const task of activeCards.values()) {
    if (task.boardOnly || !task.parentId || !activeCards.has(task.parentId)) continue;
    const children = childStates.get(task.parentId) ?? new Map();
    children.set(task.id,task.status);
    childStates.set(task.parentId,children);
    const parent = activeCards.get(task.parentId);
    if (task.status !== 'done' && parent?.boardOnly && parent.parentId) unfinishedParents.add(parent.parentId);
  }
  const blockers = new Map<string,TaskDependency[]>();
  for (const task of activeCards.values()) {
    if (task.parentId || !task.dependencyIds?.length || projectsById.get(task.projectId)?.executionMode !== 'sequential') continue;
    const missing: TaskDependency[] = [];
    for (const id of task.dependencyIds) {
      const previous = activeCards.get(id);
      if (!previous || previous.projectId !== task.projectId || previous.workspaceId !== task.workspaceId || previous.parentId) {
        const inaccessible = hidden.get(id);
        if (inaccessible) {
          if (inaccessible.deletedBatch || inaccessible.status !== 'done') missing.push({id:'',title:'งานที่จำกัดสิทธิ์'});
        } else missing.push({id,title:'งานที่ไม่อยู่ในโปรเจกต์'});
      } else if (previous.status !== 'done') {
        missing.push({id,title:previous.title});
      }
    }
    if (missing.length) blockers.set(task.id,missing);
  }
  function waitingFor(task:Document) {
    if (!blockers.size) return undefined;
    const seen = new Set<string>();
    let current = task;
    while (current?.parentId && !seen.has(current.id)) {
      seen.add(current.id);
      current = activeCards.get(current.parentId);
    }
    return current && current.projectId === task.projectId && current.workspaceId === task.workspaceId ? blockers.get(current.id) : undefined;
  }

  const deletedCounts = new Map<string, number>();
  const parentIds = new Map(data.map(row => [row.id, row.parentId]));
  const projectIds = new Map(data.map(row => [row.id, row.projectId]));
  const startedParents = new Set<string>();
  for (const row of data) {
    if (row.deletedBatch) deletedCounts.set(row.deletedBatch, (deletedCounts.get(row.deletedBatch) ?? 0) + 1);
    if (row.status !== 'todo') {
      let parent = row.parentId;
      while (parent && !startedParents.has(parent)) {
        startedParents.add(parent);
        parent = parentIds.get(parent);
      }
    }
  }

  const tasks = [], trash = [];
  const folderEntries: [string,string][] = [];
  const projectFolderIds = new Set((projectsById.get(projectId)?.taskFolders ?? []).map((folder:{id:string})=>folder.id));
  const editableSharedProjects = new Set<string>();
  for (const { deletedRoot, deletedBatch, expiresAt, folderId, projectFolderId, teamPlan, assigneeIds, creatorId, advisorCreated, dependencyIds,
    contributorIds, activityActorIds, checklistLinks, checklistProgress, ...row } of data) {
    const children = childStates.get(row.id);
    const linked = checklistLinks.filter(item=>children?.has(item.linkedTaskId));
    const doneChildren = children ? [...children.values()].filter(status=>status === 'done').length : 0;
    const item = {
      ...row, blocked: Boolean(row.blocked),
      requiresTest: Boolean(row.requiresTest),
      checklistProgress:{total:checklistProgress.total + (children?.size ?? 0) - linked.length,
        done:checklistProgress.done + doneChildren - linked.filter(item=>item.done).length},
      ...(unfinishedParents.has(row.id) || children && doneChildren < children.size ? {hasUnfinishedSubtasks:true} : {}),
    };
    const share = shareRoles.get(row.id);
    const projectShare = externalProjectWorkspaces.has(row.projectId) && externalProjectWorkspaces.get(row.projectId) === row.workspaceId;
    const taskGrant = taskGrants.get(row.id);
    const projectGrant = projectGrants.get(row.projectId);
    const collaborationEdit = taskGrant === 'edit' || (projectGrant?.workspaceId === row.workspaceId && projectGrant?.access === 'edit');
    const responsibleGrant = projectGrant?.workspaceId === row.workspaceId && projectGrant.responsible === true;
    const canEditAsAdvisor = Boolean(advisorCreated && projectGrant?.workspaceId === row.workspaceId && projectGrant.advisor && creatorId === user.id);
    const role = roles.get(row.workspaceId);
    const responsible = collaborationPeople('responsible','task',row.id,row.workspaceId,row.projectId ?? null,row.parentId ?? null);
    if (!role && (share || taskGrant || projectShare)) {
      const canEdit = share === 'edit' || collaborationEdit;
      if (sharedOverview && projectShare) {
        if (canEdit) editableSharedProjects.add(row.projectId);
        continue;
      }
      if (folderId) folderEntries.push([row.id,folderId]);
      tasks.push({ ...item, shared: true, workspaceId: '', projectId: projectShare ? row.projectId : null,
        parentId: (projectShare ? projectIds.get(row.parentId) === row.projectId : shareRoles.has(row.parentId) || taskGrants.has(row.parentId)) ? row.parentId : null,
        canEdit, canEditAsAdvisor, canManageStructure: share === 'edit',
        canChangeStatus: share === 'edit' || responsibleGrant && row.status !== 'approval', canInvite:false,
        ...(responsibleGrant ? {canMoveProjectCards:true,canManageBoardCards:true} : {}),
        canDelete: false, canApprove: false, canEditWorkflow: false, canShare: false, assigneeIds: responsible.includes(user.id) ? [user.id] : [] });
      continue;
    }
    if (!role) continue;
    const project = projectsById.get(row.projectId);
    const workspaceType = workspaceTypes.get(row.workspaceId);
    const restricted = Boolean(row.workAccessRootId);
    const helpers = !restricted && !deletedBatch
      ? collaborationPeople('helper','task',row.id,row.workspaceId,row.projectId ?? null,row.parentId ?? null) : [];
    helpers.forEach(id => guestIds.add(id));
    const memberIds = memberIdsByWorkspace.get(row.workspaceId);
    const responsibleIds = new Set([...assigneeIds,...responsible,...project?.assigneeIds ?? [],...project?.guestAssigneeIds ?? []]);
    const guestContributorIds = helpers.filter(id=>!memberIds?.has(id) && !responsibleIds.has(id));
    const workParticipantIds = [...new Set([
      ...(contributorIds ?? []).filter((id:string)=>memberIds?.has(id)),
      ...helpers,
      ...activityActorIds.filter((id:string) => memberIds?.has(id) || !restricted &&
        (responsible.includes(id) || project?.guestAssigneeIds?.includes(id))),
    ])];
    const managesWork = role === 'owner' || Boolean(row.parentId);
    const {canMoveProjectCards,...permissions} = restricted ? {canEdit:managesWork,canManageStructure:managesWork,canMoveProjectCards:false,canApprove:role === 'owner',canDelete:managesWork,canInvite:false} :
      taskCollaborationPermissions({id:row.id,workspaceId:row.workspaceId,projectId:row.projectId,parentId:row.parentId,creatorId,advisorCreated},user.id,{
      workspaceType,memberRole:role,project,
      assigned:assigneeIds.includes(user.id),unassigned:!assigneeIds.length && !responsible.length,grantRole:collaborationEdit ? 'edit' : null,responsibleGrant,
    });
    if (deletedBatch && (!permissions.canDelete || row.id !== deletedRoot)) continue;
    const approvalRestricted = workspaceType === 'group' && project && row.status === 'approval' && !permissions.canApprove;
    const boardMoveBlockedByMembership = !canMoveProjectCards && !assigneeIds.includes(user.id)
      && boardMoveNeedsProjectMembership(project,user.id,restricted);
    const pending = waitingFor(row);
    const visibleDependencies = dependencyIds?.filter(id=>!hidden.has(id));
    const memberTask = {
      ...item, creatorId, ...permissions, canEditAsAdvisor:!restricted && canEditAsAdvisor, canInvite:!deletedBatch && !user.demo && permissions.canInvite,
      ...(publishedViewOnly.has(row.id) ? {publishedViewOnly:true} : {}),
      ...(!user.demo && workspaceType === 'group' && project && (teamPlan || projectFolderId) ? {teamPlan:true} : {}),
      ...(visibleDependencies?.length ? {dependencyIds:visibleDependencies} : {}), ...(pending?.length ? {waitingFor:pending} : {}),
      canChangeStatus: !approvalRestricted && (permissions.canManageStructure || canMoveProjectCards),
      ...(boardMoveBlockedByMembership ? {boardMoveBlockedByMembership:true} : {}),
      canEditWorkflow: !row.parentId && row.status === 'todo' && !startedParents.has(row.id) && (role === 'owner' || !restricted && creatorId === user.id && !advisorCreated),
      canShare: !restricted && !deletedBatch && !user.demo && (role === 'owner' || role === 'manager') && shareWorkspaces.has(row.workspaceId),
      ...(!deletedBatch && !row.parentId && !user.demo && role === 'owner' && (restricted || workspaceType === 'group' && row.projectId) ? {canManageWorkAccess:true} : {}),
      ...(restricted ? {canCreateSubtasks:true,canManageBoardCards:true} : {}),
      ...(canMoveProjectCards ? {canMoveProjectCards:true,canManageBoardCards:true} : {}),
      ...(restricted && !row.parentId ? {workMemberIds:policies.get(row.id)?.workAccess.memberIds ?? []} : {}),
      ...(!deletedBatch && workParticipantIds.length ? {workParticipantIds} : {}),
      ...(guestContributorIds.length ? {guestContributorIds} : {}),
      assigneeIds, ...(!restricted ? attachGuestAssignees(responsible) : {}),
    };
    if (!deletedBatch) {
      if (folderId) folderEntries.push([row.id,folderId]);
      tasks.push(projectFolderIds.has(projectFolderId) ? {...memberTask,projectFolderId} : memberTask);
    } else trash.push({ ...memberTask, expiresAt, deletedCount: deletedCounts.get(deletedBatch) });
  }
  const personIds = new Set(memberships.flatMap(link => link.memberIds));
  const people = (await rows(store,'users').find<MemberProfile>({_id:{$in:[...personIds]}},{
    ...options,projection:memberProfileProjection(deferProfiles),
  }).sort(byCreation).toArray()).map(visibleMemberProfile);
  const guestPersonIds = [...guestIds].filter(id=>!personIds.has(id));
  if (guestPersonIds.length) people.push(...await rows(store,'users').find({_id:{$in:guestPersonIds}}, {
    ...options,projection:{_id:0,id:1,name:1},
  }).sort(byCreation).toArray());
  trash.sort((a, b) => b.expiresAt.localeCompare(a.expiresAt));
  const taskFolders = await rows(store,'task_folders').aggregate([
    {$match:{userId:user.id}}, {$sort:{seq:-1}},
    ...(board ? [{ $lookup:{
      from:'task_folder_links',localField:'id',foreignField:'folderId',as:'links',
      pipeline:[{ $match:{userId:user.id} },{ $project:{_id:0,taskId:1} }],
    } }] : []),
    {$project:{_id:0,id:1,name:1,...(board && {links:'$links.taskId'})}},
  ],options).toArray();
  if (board) {
    const activeIds = new Set(tasks.map(task => task.id));
    for (const folder of taskFolders) {
      for (const taskId of folder.links ?? []) if (activeIds.has(taskId)) folderEntries.push([taskId,folder.id]);
      folder.linkedTaskCount = folder.links?.length ?? 0;
      delete folder.links;
    }
  }
  const taskFolderIds = Object.fromEntries(folderEntries);
  const taskInvites = user.demo || deferInvites ? [] : await listAccountTaskInvites(store,user.id);
  const projectInvites = user.demo || deferInvites ? [] : await listAccountProjectInvites(store,user.id);
  const sharedProjects = externalProjects.map(project=>{
    const grant = projectGrants.get(project._id);
    return {id:project._id,name:project.name,color:project.color,imageUrl:project.imageUrl,
      ...(collaborationPeople('responsible','project',project._id,project.workspaceId,project._id,null).includes(user.id) ? {responsible:true} : {}),
      ...(grant?.advisor ? {advisor:true} : {}),
      ...(sharedOverview && (grant?.access === 'edit' || editableSharedProjects.has(project._id)) ? {canEdit:true} : {}),
    };
  });
  const visibleProjects = projects.flatMap(project=>{
    const audience = audienceByProject.get(project.id);
    if (audience === 'hidden') return [];
    // Projects without custom settings keep the existing reader payload.
    if (audience === 'member' || !configuredProjects.has(project.id)) return [project];
    const {id,workspaceId,name,canRequestJoin,joinRequestStatus,joinRequestId} = project;
    return [{id,workspaceId,name,color:project.color,canRequestJoin,joinRequestStatus,joinRequestId,
      canOpenTasks:project.canOpenTasks,teamPublicationOnly:project.teamPublicationOnly,taskFolders:project.taskFolders,
      canReadDetails:true,canManage:false,canManageManagers:false,canShare:false,
      canInvite:false,canCreateTask:false,canWithdrawResponsibility:false,memberIds:[],assigneeIds:[],
      description:project.description,descriptionPreview:project.descriptionPreview,
      repositoryUrls:project.repositoryUrls,imageUrl:project.imageUrl}];
  });
  return { user, workspaces, projects:visibleProjects, sharedProjects, people, tasks, trash, taskFolders, taskFolderIds, taskInvites, projectInvites };
}
