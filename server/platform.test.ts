import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextStatus } from '../shared/workflow.ts';
import { taskBoardColumn, taskBoardColumnIds } from '../shared/task-board.ts';
import { parseWorkspaceRoute, workspaceRoutePath } from '../shared/routes.ts';
import { openDatabase } from './database.ts';
import { atomic, rows } from './mongo.ts';
import { createServer } from 'node:http';
import { makeApiHandler, makeServer, redirectSignedInHome } from './main.ts';
import { testStore } from './test-mongo.ts';
import { createWorkspace, createProject, createTask, deleteTask, editTask, getTask, restoreTask } from './tasks.ts';
import { projectQuota, teamProjectQuota } from './project-quota.ts';
import type { TaskShareMail } from './task-invitations.ts';
import { accessibleMcpProject } from './mcp-tools.ts';
import { backfillTaskKeys } from './task-keys.ts';

async function fixture(t, getShareMail?:()=>TaskShareMail | null) {
  const store = await testStore(t);
  const server = makeServer(store,undefined,getShareMail);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => { await new Promise(finish => server.close(finish)); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  return () => {
    let cookie = '';
    async function request(method:string, path:string, body?:unknown, headers:Record<string,string> = {}) {
      const res = await fetch(origin + '/api/' + path, {
        method, headers:{'Content-Type':'application/json',Cookie:cookie,...headers}, body:body === undefined ? undefined : JSON.stringify(body)
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return res;
    }
    async function call(method:string, path:string, body?:unknown, expected = 200) {
      const res = await request(method,path,body);
      const data = await res.json();
      assert.equal(res.status, expected, method + ' ' + path + ': ' + JSON.stringify(data));
      return data;
    }
    async function advance(id:string,target:string) {
      for (let step=0; step<9; step++) {
        const task = (await call('GET','state')).tasks.find(row => row.id===id);
        if (task.status === target) return;
        let status;
        if (['done','cancelled','closed'].includes(task.status)) status = 'todo';
        else if (target === 'cancelled' || target === 'closed') status = target;
        else status = nextStatus(task);
        assert.ok(status);
        await call('PATCH','tasks/'+id,{status,version:task.version});
      }
      assert.fail('Could not reach requested status');
    }
    async function acceptCollaboration(scopeId:string, role:string, expected = 200) {
      const inbox = await call('GET','collaboration/invitations');
      const invite = inbox.received.find(entry=>entry.scopeId === scopeId && entry.role === role && entry.status === 'pending_acceptance');
      assert.ok(invite,`Missing pending ${role} invitation for ${scopeId}`);
      return call('PATCH',`collaboration/invitations/${invite.id}`,{action:'accept'},expected);
    }
    async function register(email:string, verified = true) {
      const account = await call('POST','register',{name:'สมาชิก',email,password:'test-pass-1234'});
      if (verified) await rows(store,'users').updateOne({_id:account.id},{$set:{emailVerifiedAt:Date.now()}});
      return account;
    }
    return {store, request, call, advance, acceptCollaboration, state:() => call('GET','state'), register};
  };
}

test('project summaries respect membership, revalidate card updates and isolate personal folders', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), visitor = client();
  await owner.register('board-owner@example.test');
  const memberAccount = await member.register('board-member@example.test');
  await visitor.register('board-visitor@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`,{});
  await member.call('POST','join',{token});
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์ที่เปิด'},201);
  const {id:other} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์อื่น'},201);
  const {id:task} = await owner.call('POST','tasks',{workspaceId,projectId,title:'การ์ดงาน',descriptionHtml:'<p><strong>เนื้อหา</strong></p>'},201);
  const {id:outside} = await owner.call('POST','tasks',{workspaceId,projectId:other,title:'งานที่อยู่นอกบอร์ด'},201);
  const {id:folder} = await member.call('POST','task-folders',{name:'โฟลเดอร์ส่วนตัว'});
  await member.call('PATCH',`tasks/${task}/folder`,{folderId:folder});
  const path = `state?view=summary&deferInvites=1&projectId=${projectId}`;
  const initial = await member.request('GET',path);
  assert.equal(initial.status,200);
  const tag = initial.headers.get('etag');
  assert.ok(tag);
  const snapshot = await initial.json();
  assert.deepEqual(snapshot.tasks.map(task => task.id),[task]);
  assert.equal(snapshot.tasks[0].description,'เนื้อหา');
  assert.equal(snapshot.tasks[0].descriptionHtml,undefined);
  assert.equal(snapshot.taskFolderIds[task],folder);
  assert.equal(snapshot.projects.find(project => project.id === projectId).canCreateTask,false);
  assert.equal((await owner.call('GET',path)).taskFolderIds[task],undefined);
  assert.match((await member.call('GET',`tasks/${task}`)).descriptionHtml,/<strong>/);
  assert.equal((await visitor.request('GET',path,undefined,{'If-None-Match':tag})).status,404);
  const conditional = () => member.request('GET',path,undefined,{'If-None-Match':tag});
  assert.equal((await conditional()).status,304);
  await owner.call('PATCH',`tasks/${outside}`,{version:1,title:'แก้ในโปรเจกต์อื่น'});
  assert.equal((await conditional()).status,304);

  await owner.call('POST',`tasks/${task}/comments`,{body:'ความคิดเห็นแรก'},201);
  const changed = await conditional();
  assert.equal(changed.status,200);
  assert.equal((await changed.json()).tasks[0].commentCount,1);
  await member.call('DELETE',`task-folders/${folder}`);
  assert.deepEqual((await member.call('GET',path)).taskFolderIds,{});

  await owner.call('POST',`workspaces/${workspaceId}/remove-member`,{userId:memberAccount.id});
  assert.equal((await conditional()).status,404);
  await member.call('GET',`tasks/${task}`,undefined,404);
  assert.ok(!(await member.state()).tasks.some(item => item.id === task));
});

test('card keys are stable across retries, project moves and legacy backfill', async t => {
  const client = await fixture(t);
  const owner = client();
  const actor = await owner.register('card-keys@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'me-team'},201);
  const {id:otherProject} = await owner.call('POST','projects',{workspaceId,name:'Me Team'},201);
  const legacy = {id:'legacy-card',_id:'legacy-card',workspaceId,projectId,parentId:null,title:'งานเดิม',
    creatorId:actor.id,seq:1,version:1,status:'todo',manualStatus:'todo',workflow:'normal',requiresTest:0,deletedBatch:null};
  await rows(owner.store,'tasks').insertOne(legacy);
  await backfillTaskKeys(owner.store);
  await backfillTaskKeys(owner.store);
  assert.equal((await owner.call('GET','tasks/legacy-card')).taskKey,'METEAM-1');

  const [main, sibling] = await Promise.all([
    owner.call('POST','tasks',{workspaceId,projectId,title:'งานใหม่'},201),
    owner.call('POST','tasks',{workspaceId,projectId,title:'งานพร้อมกัน'},201),
  ]);
  const {id:subtask} = await owner.call('POST','tasks',{workspaceId,parentId:main.id,title:'งานย่อย'},201);
  const {id:outside} = await owner.call('POST','tasks',{workspaceId,projectId:otherProject,title:'โปรเจกต์ชื่อซ้ำ'},201);
  const {id:standalone} = await owner.call('POST','tasks',{workspaceId,title:'งานนอกโปรเจกต์'},201);
  assert.equal((await owner.call('GET',`tasks/${outside}`)).taskKey,'METEAM2-1');
  assert.equal((await owner.call('GET',`tasks/${standalone}`)).taskKey,'MT-1');

  const scoped = await owner.call('GET',`state?view=summary&projectId=${projectId}`);
  const keys = new Map(scoped.tasks.map(task => [task.id,task.taskKey]));
  assert.deepEqual([...keys.values()].sort(),['METEAM-1','METEAM-2','METEAM-3','METEAM-4']);
  assert.equal(keys.get(subtask),'METEAM-4');
  assert.ok(keys.has(sibling.id));
  const version = scoped.tasks.find(task => task.id === main.id).version;
  await owner.call('PATCH',`tasks/${main.id}`,{projectId:otherProject,version});
  assert.equal((await owner.call('GET',`tasks/${main.id}`)).taskKey,keys.get(main.id));
  assert.equal((await owner.call('GET',`tasks/${subtask}`)).taskKey,'METEAM-4');
});

test('team consent, independent collaboration responsibilities, and scope are enforced through normal API routes', async t => {
  const client = await fixture(t);
  const owner = client(), lead = client(), peer = client(), helper = client(), guest = client();
  const ownerAccount = await owner.register('collaboration-owner@example.test');
  const leadAccount = await lead.register('collaboration-lead@example.test');
  const peerEmail = 'collaboration-peer@example.test';
  const peerAccount = await peer.register(peerEmail);
  const helperEmail = 'collaboration-helper@example.test';
  const guestEmail = 'collaboration-guest@example.test';
  const helperAccount = await helper.register(helperEmail);
  const guestAccount = await guest.register(guestEmail,false);
  const {id:team} = await owner.call('POST','workspaces',{name:'ทีมคำเชิญ',type:'group'},201);
  const invitations = 'collaboration/invitations';
  const invite = (actor:typeof owner, scopeType:string, scopeId:string, role:string, identifier:string, extra = {}) =>
    actor.call('POST',invitations,{scopeType,scopeId,role,identifier,...extra});
  const act = (actor:typeof owner, id:string, action:string, reason?:string, status = 200) =>
    actor.call('PATCH',`${invitations}/${id}`,{action,reason},status);
  const projects = rows(owner.store,'projects');
  const leadEmail = 'collaboration-lead@example.test';
  for (const [email,recipient] of [[leadEmail,lead],[peerEmail,peer]] as const) {
    const named = await invite(owner,'team',team,'member',email);
    assert.equal(named.status,'pending_acceptance');
    assert.ok(!(await recipient.state()).workspaces.some(space=>space.id === team));
    await act(recipient,named.id,'accept');
  }
  const teamDuplicate = await invite(owner,'team',team,'member',peerEmail.toUpperCase());
  assert.deepEqual(teamDuplicate,{id:'',status:'accepted'});
  const {id:project} = await lead.call('POST','projects',{workspaceId:team,name:'คำเชิญระดับโปรเจกต์',assigneeIds:[peerAccount.id]},201);
  assert.deepEqual((await projects.findOne({_id:project})).assigneeIds,[]);
  const proposed = (await peer.call('GET',invitations)).received.find(entry=>entry.scopeId === project);
  assert.equal(proposed.role,'responsible');
  await act(peer,proposed.id,'decline');
  assert.deepEqual((await projects.findOne({_id:project})).assigneeIds,[]);

  const teamRequest = await invite(lead,'team',team,'member',helperEmail,{sourceProjectId:project});
  assert.equal(teamRequest.status,'pending_approval');
  assert.ok(!(await helper.call('GET',invitations)).received.some(entry=>entry.id === teamRequest.id));
  await act(owner,teamRequest.id,'approve');
  await act(helper,teamRequest.id,'accept');
  assert.ok((await helper.state()).workspaces.some(space=>space.id === team));

  await owner.call('POST',invitations,{scopeType:'project',scopeId:project,role:'responsible',recipientId:guestAccount.id},400);
  const added = await peer.call('POST',invitations,{scopeType:'project',scopeId:project,role:'responsible',recipientId:helperAccount.id});
  assert.equal(added.status,'pending_acceptance');
  const retry = await invite(lead,'project',project,'responsible',helperEmail.toUpperCase());
  assert.equal(retry.id,added.id);
  await Promise.all([act(helper,added.id,'accept'),act(helper,added.id,'accept')]);
  assert.deepEqual((await projects.findOne({_id:project})).assigneeIds,[helperAccount.id]);
  assert.equal((await helper.call('GET','billing')).joinedProjects,1);
  const {id:board} = await lead.call('POST','tasks',{workspaceId:team,projectId:project,title:'บอร์ดส่วนตัวของโปรเจกต์'},201);
  const taskPath = (id:string) => `tasks/${id}`;
  const card = async (title:string,parentId = board) =>
    (await lead.call('POST','tasks',{workspaceId:team,projectId:project,parentId,title},201)).id;
  const target = await card('การ์ดที่ให้แก้');
  const child = await card('งานย่อยที่ไม่ได้ให้แก้',target);
  const sibling = await card('การ์ดอีกใบ');
  await peer.call('GET',taskPath(target));
  await peer.call('PATCH',taskPath(target),{title:'ไม่อยู่ในความรับผิดชอบ',version:1},403);
  const internalHelp = await invite(lead,'task',target,'helper',peerEmail);
  await act(peer,internalHelp.id,'accept');
  const editableTask = (await peer.state()).tasks.find(task=>task.id===target);
  assert.equal(editableTask.canEdit,true);
  assert.equal(editableTask.canManageStructure,false);
  await peer.call('PATCH',taskPath(target),{assigneeIds:[peerAccount.id],version:editableTask.version},403);
  assert.equal(await rows(owner.store,'assignments').countDocuments({taskId:target,userId:peerAccount.id}),0);
  await act(lead,internalHelp.id,'revoke');
  const help = await invite(lead,'task',target,'helper',guestEmail);
  assert.equal(help.status,'pending_review');
  await guest.call('GET',taskPath(target),undefined,404);
  await act(lead,help.id,'object','ขอให้ตรวจขอบเขต');
  await act(owner,help.id,'override','ตรวจแล้ว ให้ช่วยเฉพาะการ์ดนี้');
  await act(peer,help.id,'accept',undefined,404);
  assert.ok(!(await guest.call('GET',invitations)).received.some(entry=>entry.id === help.id));
  await rows(owner.store,'users').updateOne({_id:guestAccount.id},{$set:{emailVerifiedAt:Date.now()}});
  await act(guest,help.id,'accept');
  await guest.call('GET',taskPath(target));
  await guest.call('PATCH',taskPath(target),{title:'ช่วยแก้ไขแล้ว',version:(await guest.state()).tasks.find(task=>task.id===target).version});
  for (const id of [board,child,sibling]) await guest.call('GET',taskPath(id),undefined,404);
  assert.deepEqual((await guest.state()).tasks.map(task=>task.id),[target]);
  assert.equal(await rows(owner.store,'assignments').countDocuments({taskId:target,userId:guestAccount.id}),0);
  assert.equal(await rows(owner.store,'members').countDocuments({workspaceId:team,userId:guestAccount.id}),0);
  await owner.call('POST',`${taskPath(target)}/shares`,{role:'edit',identifier:guestEmail,delivery:'account'},409);
  await act(owner,help.id,'revoke');
  await guest.call('GET',taskPath(target),undefined,404);

  const sharedProject = await invite(lead,'project',project,'responsible',guestEmail);
  assert.equal(sharedProject.status,'pending_approval');
  await act(owner,sharedProject.id,'approve');
  await act(guest,sharedProject.id,'accept');
  const projectGuestState = await guest.state();
  assert.ok(projectGuestState.sharedProjects.some(item=>item.id===project));
  assert.ok(!projectGuestState.workspaces.some(item=>item.id===team));
  assert.equal((await guest.call('GET','billing')).joinedProjects,1);
  await guest.call('GET',taskPath(sibling));
  assert.equal(await accessibleMcpProject(owner.store,guestAccount.id,project),null);
  await act(owner,sharedProject.id,'revoke');
  await guest.call('GET',taskPath(sibling),undefined,404);

  const treeHelp = await invite(owner,'task',target,'helper',guestEmail,{includeDescendants:true});
  await act(lead,treeHelp.id,'review');
  await act(owner,treeHelp.id,'approve');
  await act(guest,treeHelp.id,'accept');
  await guest.call('GET',taskPath(child));
  await guest.call('GET',taskPath(sibling),undefined,404);
  await act(owner,treeHelp.id,'revoke');
  await guest.call('GET',taskPath(child),undefined,404);

  const manager = await lead.call('PATCH',`projects/${project}/members`,{userId:peerAccount.id,action:'appoint-manager'});
  assert.equal(manager.status,'pending_acceptance');
  assert.equal((await projects.findOne({_id:project})).managerIds?.includes(peerAccount.id) ?? false,false);
  await act(peer,manager.id,'accept');
  assert.deepEqual((await projects.findOne({_id:project})).managerIds,[peerAccount.id]);
  await owner.call('POST',`workspaces/${team}/remove-member`,{userId:peerAccount.id});
  const current = await projects.findOne({_id:project});
  assert.equal(current.managerIds.includes(peerAccount.id),false);
  assert.equal(current.creatorId,leadAccount.id);
  assert.ok(!(await peer.state()).workspaces.some(space=>space.id === team));
  assert.ok((await owner.state()).workspaces.some(space=>space.id === team && space.memberIds.includes(ownerAccount.id)));
});

test('named collaboration email waits for approval and safe retry uses one invitation', async t => {
  const messages:{email:string;link:string;kind?:string}[] = [];
  let failFirst = true;
  let signalRetry:()=>void;
  let completeRetry:()=>void;
  const retryStarted = new Promise<void>(resolve => { signalRetry = resolve; });
  const releaseRetry = new Promise<void>(resolve => { completeRetry = resolve; });
  const client = await fixture(t,()=>({
    base:new URL('https://meteam.example.test'),
    async send(email, link, kind) {
      messages.push({email,link,kind});
      if (failFirst) {
        failFirst = false;
        throw new Error('fixture mail failure');
      }
      signalRetry();
      await releaseRetry;
    },
  }));
  const owner = client(), creator = client(), guest = client();
  const creatorEmail = 'named-invite-creator@example.test';
  const email = 'named-invite-guest@example.test';
  await owner.register('named-invite-owner@example.test');
  await creator.register(creatorEmail);
  await guest.register(email);
  const {id:team} = await owner.call('POST','workspaces',{name:'ทีมทดสอบอีเมล',type:'group'},201);
  const endpoint = 'collaboration/invitations';
  const teamInvite = {scopeType:'team',scopeId:team,role:'member'};
  const enroll = await owner.call('POST',endpoint,{...teamInvite,identifier:creatorEmail});
  await creator.call('PATCH',endpoint+'/'+enroll.id,{action:'accept'});
  const {id:project} = await creator.call('POST','projects',{workspaceId:team,name:'โปรเจกต์ทดสอบอีเมล'},201);
  const invitation = {...teamInvite,identifier:email,sourceProjectId:project,delivery:'email'};
  const requested = await creator.call('POST',endpoint,invitation);
  assert.equal(requested.status,'pending_approval');
  assert.deepEqual(messages,[]);
  assert.equal((await guest.call('GET',endpoint)).received.some(item=>item.id===requested.id),false);
  const path = endpoint+'/'+requested.id;
  const approved = await owner.call('PATCH',path,{action:'approve'});
  assert.equal(approved.deliveryFailed,true);
  assert.equal(approved.status,'pending_acceptance');
  assert.equal(messages.length,1);
  assert.equal((await creator.call('GET',endpoint)).sent.find(item=>item.id===requested.id).deliveryFailed,true);
  assert.equal((await creator.call('POST',endpoint,{...invitation,delivery:'account'})).id,requested.id);

  const firstRetry = creator.call('PATCH',path,{action:'resend'});
  try {
    await Promise.race([retryStarted,firstRetry.then(()=>{ throw new Error('The retry did not reach the mail transport'); })]);
    assert.equal((await owner.call('PATCH',path,{action:'resend'})).status,'pending_acceptance');
    assert.equal(messages.length,2);
  } finally {
    completeRetry();
    await firstRetry;
  }
  assert.deepEqual(messages[0],messages[1]);
  assert.equal(messages[1].email,email);
  assert.equal(messages[1].kind,'team');
  const link = new URL(messages[1].link);
  assert.equal(link.origin,'https://meteam.example.test');
  assert.equal(link.pathname,'/workspace/shared');
  assert.equal(link.searchParams.get('collaboration'),requested.id);
  assert.ok(!(await creator.call('GET',endpoint)).sent.find(item=>item.id===requested.id).deliveryFailed);
  await guest.call('PATCH',path,{action:'accept'});
  assert.ok((await guest.state()).workspaces.some(workspace=>workspace.id===team));
  await owner.call('PATCH',path,{action:'revoke'});
  assert.ok(!(await guest.state()).workspaces.some(workspace=>workspace.id===team));
  assert.equal((await creator.call('GET',endpoint)).sent.find(item=>item.id===requested.id).status,'revoked');
});

test('feedback accepts valid submissions from real accounts and has no member read route', async t => {
  const createClient = await fixture(t);
  const anonymous = createClient(), demo = createClient(), member = createClient();
  const suggestion = { subject: 'เพิ่มมุมมองงาน', message: 'อยากเลือกดูงานตามสัปดาห์\nและบันทึกตัวกรองไว้ได้' };
  await anonymous.call('POST', 'feedback', suggestion, 401);
  await demo.call('POST', 'demo');
  await demo.call('POST', 'feedback', suggestion, 403);
  const account = await member.register('suggestion@example.test');
  await member.call('POST', 'feedback', { ...suggestion, subject: ' ' }, 400);
  await member.call('POST', 'feedback', { ...suggestion, message: 'x'.repeat(4001) }, 400);
  const { id } = await member.call('POST', 'feedback', { ...suggestion, accountId: 'different-account' }, 201);
  const saved = await rows(member.store, 'feedback').findOne({ _id: id });
  assert.ok(saved);
  const { createdAt, ...content } = saved;
  assert.deepEqual(content, { _id: id, accountId: account.id, ...suggestion });
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.equal(await rows(member.store, 'feedback').countDocuments(), 1);
  await member.call('GET', 'feedback', undefined, 404);
});

test('free creation and membership have separate account-wide limits, including concurrent requests', async t => {
  const createClient = await fixture(t);
  const free = createClient(), paid = createClient();
  const {id:freeId} = await free.register('quota-free@example.test');
  const {id:paidId} = await paid.register('quota-paid@example.test');
  const freeSpace = (await free.state()).workspaces[0].id;
  const {id:company} = await free.call('POST','workspaces',{name:'บริษัท',type:'organization'},201);
  const {id:team} = await paid.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const {id:otherTeam} = await paid.call('POST','workspaces',{name:'ทีมที่สอง',type:'group'},201);
  for (const workspaceId of [team,otherTeam]) {
    const {token} = await paid.call('POST',`workspaces/${workspaceId}/invites`,{});
    await free.call('POST','join',{token});
  }
  const activeUntil = new Date(Date.now() + 86400000).toISOString();
  await rows(paid.store,'users').updateOne({_id:paidId},{$set:{paidUntil:activeUntil}});
  const projects = rows(free.store,'projects');
  const sharedIds = [];
  for (let index = 0; index < 4; index++) {
    const workspaceId = index === 3 ? otherTeam : team;
    const {id} = await paid.call('POST','projects',{workspaceId,name:`โปรเจกต์ที่ได้รับเชิญ ${index}`},201);
    sharedIds.push(id);
  }
  const freeQuota = {plan:'free',createdProjects:0,projectLimit:3,joinedProjects:0,joinedLimit:3,paidUntil:null};
  const add = async (id:string) => {
    const invite = await paid.call('PATCH',`projects/${id}/members`,{action:'add',userId:freeId});
    if (invite.id) await free.call('PATCH',`collaboration/invitations/${invite.id}`,{action:'accept'});
  };
  assert.deepEqual(await projectQuota(free.store,freeId),freeQuota);
  for (const id of sharedIds.slice(0,2)) await add(id);
  const simultaneousJoins = await Promise.allSettled(sharedIds.slice(2).map(id => add(id)));
  assert.equal(simultaneousJoins.filter(result => result.status === 'fulfilled').length,1);
  const refusedJoin = simultaneousJoins.find(result => result.status === 'rejected');
  assert.equal(refusedJoin?.reason.actual,409);
  assert.match(refusedJoin?.reason.message,/เข้าร่วมโปรเจกต์ของผู้อื่นได้สูงสุด 3 โปรเจกต์/);
  const enrolled = (await free.state()).projects.filter(project => sharedIds.includes(project.id));
  assert.equal(enrolled.filter(project => project.memberIds.includes(freeId)).length,3);
  const blockedProject = enrolled.find(project => !project.memberIds.includes(freeId)).id;
  await paid.call('PATCH',`projects/${blockedProject}/members`,{action:'appoint-manager',userId:freeId});
  await free.acceptCollaboration(blockedProject,'manager',409);
  await paid.call('PATCH',`projects/${blockedProject}/assignees`,{assigneeIds:[freeId]});
  await free.acceptCollaboration(blockedProject,'responsible',409);
  const unchanged = (await paid.state()).projects.find(project => project.id === blockedProject);
  assert.deepEqual(unchanged.assigneeIds,[]);
  assert.deepEqual(unchanged.memberIds,[paidId]);
  await paid.call('PATCH',`projects/${sharedIds[0]}/assignees`,{assigneeIds:[freeId]});
  await free.acceptCollaboration(sharedIds[0],'responsible');
  const blockedCreation = {workspaceId:team,name:'ผู้รับผิดชอบเกินโควตา',assigneeIds:[freeId]};
  const {id:createdWithPending} = await paid.call('POST','projects',blockedCreation,201);
  await free.acceptCollaboration(createdWithPending,'responsible',409);
  assert.deepEqual((await projects.findOne({_id:createdWithPending})).assigneeIds,[]);
  await paid.call('DELETE',`projects/${createdWithPending}`);
  await add(sharedIds[0]);
  await paid.call('PATCH',`projects/${sharedIds[0]}/members`,{action:'remove',userId:freeId});
  await add(blockedProject);
  assert.deepEqual(await projectQuota(free.store,freeId),{...freeQuota,joinedProjects:3});
  assert.deepEqual(await projectQuota(paid.store,paidId),{
    plan:'legacy_plus',createdProjects:4,projectLimit:null,joinedProjects:0,joinedLimit:null,paidUntil:activeUntil,
  });

  const legacyId = 'legacy-project';
  await projects.insertOne({_id:legacyId,id:legacyId,workspaceId:freeSpace,name:'โปรเจกต์เดิม',workflow:'easy'});
  assert.deepEqual((await free.state()).projects.find(project => project.id === legacyId).assigneeIds,[]);
  const created = await free.call('POST','projects',{workspaceId:company,name:'โปรเจกต์บริษัท',creatorId:paidId},201);
  assert.equal((await projects.findOne({_id:created.id})).creatorId,freeId);
  assert.equal((await projectQuota(free.store,freeId)).createdProjects,2);
  const concurrent = await Promise.allSettled([
    free.call('POST','projects',{workspaceId:freeSpace,name:'สร้างพร้อมกัน 1'},201),
    free.call('POST','projects',{workspaceId:company,name:'สร้างพร้อมกัน 2'},201),
  ]);
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length,1);
  const rejected = concurrent.find(result => result.status === 'rejected');
  assert.equal(rejected?.reason.actual,409);
  assert.match(rejected?.reason.message,/บัญชีฟรีสร้างได้สูงสุด 3 โปรเจกต์/);
  assert.equal((await projectQuota(free.store,freeId)).createdProjects,3);
  await free.call('DELETE',`projects/${legacyId}`);
  await free.call('POST','projects',{workspaceId:freeSpace,name:'สร้างเมื่อมีโควตาว่าง'},201);
  await rows(free.store,'users').updateOne({_id:freeId},{$set:{individualPaidUntil:activeUntil}});
  await add(sharedIds[0]);
  assert.deepEqual(await projectQuota(free.store,freeId),{
    plan:'individual',createdProjects:3,projectLimit:10,joinedProjects:4,joinedLimit:null,paidUntil:activeUntil,
  });

  const expired = new Date(Date.now() - 1000).toISOString();
  await rows(paid.store,'users').updateOne({_id:paidId},{$set:{paidUntil:expired}});
  await paid.call('POST','projects',{workspaceId:team,name:'หลังหมดอายุ'},409);
  assert.equal((await projectQuota(paid.store,paidId)).plan,'free');
  assert.equal((await projectQuota(paid.store,paidId)).createdProjects,4);
  assert.deepEqual((await paid.state()).projects.map(project=>project.id).sort(),sharedIds.sort());
});

test('team members can create projects with their own quota and lose access when removed', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  await owner.register('member-create-owner@example.test');
  const {id:memberId} = await member.register('member-create@example.test');
  const {id:team} = await owner.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const create = (name:string, expected = 201) => member.call('POST','projects',{workspaceId:team,name},expected);
  await create('ก่อนเข้าทีม',404);
  const {token} = await owner.call('POST',`workspaces/${team}/invites`,{});
  await member.call('POST','join',{token});
  const {id} = await create('โปรเจกต์ที่สมาชิกสร้าง');
  const created = await rows(member.store,'projects').findOne({_id:id});
  assert.equal(created.workspaceId,team);
  assert.equal(created.creatorId,memberId);
  assert.deepEqual(created.memberIds,[memberId]);
  assert.deepEqual(created.assigneeIds,[]);
  assert.ok((await member.state()).projects.some(project => project.id === id));
  assert.ok((await owner.state()).projects.some(project => project.id === id));
  await member.call('PATCH',`projects/${id}`,{workflow:'easy'});
  await member.call('DELETE',`projects/${id}`,undefined,403);
  await owner.call('PATCH',`projects/${id}`,{workflow:'normal'});
  await create('โปรเจกต์ที่สอง');
  await create('โปรเจกต์ที่สาม');
  await create('โควตาบัญชีเต็ม',409);
  assert.equal((await projectQuota(member.store,memberId)).createdProjects,3);
  await owner.call('POST',`workspaces/${team}/remove-member`,{userId:memberId});
  await create('หลังถูกนำออก',404);
  assert.ok((await owner.state()).projects.some(project => project.id === id));
});

test('project creation invites selected workspace assignees and enrolls them after consent', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assignee = createClient();
  const {id:ownerId} = await owner.register('project-assignees-owner@example.test');
  const {id:creatorId} = await creator.register('project-assignees-creator@example.test');
  const {id:assigneeId} = await assignee.register('project-assignees-member@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  await creator.call('POST','join',{token});
  const input = {workspaceId,name:'โปรเจกต์ที่มีผู้รับผิดชอบ'};
  await creator.call('POST','projects',{...input,assigneeIds:null},400);
  await creator.call('POST','projects',{...input,assigneeIds:[assigneeId]},400);
  assert.equal(await rows(owner.store,'projects').countDocuments({workspaceId}),0);

  await assignee.call('POST','join',{token});
  const {id} = await creator.call('POST','projects',{...input,assigneeIds:[creatorId,assigneeId,assigneeId]},201);
  const path = `projects/${id}`;
  const project = async (client:typeof creator) => (await client.state()).projects.find(project => project.id === id);
  assert.deepEqual((await project(assignee)).assigneeIds,[creatorId]);
  await assignee.acceptCollaboration(id,'responsible');
  const selected = await project(assignee);
  assert.equal(selected.creatorId,creatorId);
  assert.deepEqual(selected.assigneeIds,[creatorId,assigneeId].sort());
  assert.deepEqual(selected.memberIds,[creatorId,assigneeId]);
  assert.ok(!selected.memberIds.includes(ownerId));
  assert.deepEqual(selected.managerIds,[]);
  await assignee.call('PATCH',path,{workflow:'easy'},403);
  const {id:taskId} = await creator.call('POST','tasks',{workspaceId,projectId:id,title:'งานแรก',assigneeIds:[assigneeId]},201);
  await assignee.acceptCollaboration(taskId,'responsible');
  assert.deepEqual((await assignee.state()).tasks.find(task => task.id === taskId).assigneeIds,[assigneeId]);

  await creator.call('PATCH',`${path}/members`,{action:'remove',userId:assigneeId});
  assert.deepEqual((await project(creator)).assigneeIds,[creatorId]);
  assert.deepEqual((await project(creator)).memberIds,[creatorId]);
});

test('project owners update responsibility while preserving members, manager roles, and task assignments', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assistant = createClient(), peer = createClient(), outsider = createClient();
  await owner.register('edit-assignees-owner@example.test');
  const {id:creatorId} = await creator.register('edit-assignees-creator@example.test');
  const {id:assistantId} = await assistant.register('edit-assignees-assistant@example.test');
  const {id:peerId} = await peer.register('edit-assignees-peer@example.test');
  const {id:outsiderId} = await outsider.register('edit-assignees-outsider@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  for (const client of [creator,assistant,peer]) await client.call('POST','join',{token});
  const {id} = await creator.call('POST','projects',{workspaceId,name:'โปรเจกต์ที่แก้ผู้รับผิดชอบได้',assigneeIds:[creatorId]},201);
  const path = `projects/${id}`;
  const read = async () => (await owner.state()).projects.find(project => project.id === id);
  const save = (client:typeof creator,assigneeIds:string[],expected = 200) => client.call('PATCH',`${path}/assignees`,{assigneeIds},expected);

  await creator.call('PATCH',`${path}/members`,{action:'appoint-manager',userId:assistantId});
  await assistant.acceptCollaboration(id,'manager');
  await save(assistant,[assistantId],403);
  await save(peer,[peerId],403);
  await save(outsider,[outsiderId],404);
  await save(owner,[peerId,outsiderId],400);
  await owner.call('PATCH',`${path}/assignees`,{},400);
  assert.deepEqual((await read()).assigneeIds,[creatorId]);
  assert.deepEqual((await read()).memberIds,[creatorId,assistantId]);

  assert.deepEqual(await save(creator,[creatorId,peerId,assistantId,peerId]),{ok:true});
  await assistant.acceptCollaboration(id,'responsible');
  await peer.acceptCollaboration(id,'responsible');
  const updated = await read();
  assert.deepEqual(updated.assigneeIds,[creatorId,peerId,assistantId].sort());
  assert.deepEqual(updated.memberIds,[creatorId,assistantId,peerId]);
  assert.deepEqual(updated.managerIds,[assistantId]);
  await save(peer,[peerId],403);
  const {id:taskId} = await creator.call('POST','tasks',{workspaceId,projectId:id,title:'งานที่มอบหมายแล้ว',assigneeIds:[peerId]},201);
  await peer.acceptCollaboration(taskId,'responsible');

  await save(owner,[]);
  const cleared = await read();
  assert.deepEqual(cleared.assigneeIds,[creatorId]);
  assert.deepEqual(cleared.memberIds,updated.memberIds);
  assert.deepEqual(cleared.managerIds,updated.managerIds);
  assert.deepEqual((await peer.state()).tasks.find(task => task.id === taskId).assigneeIds,[peerId]);
  await creator.call('PATCH',`${path}/assignees`,{action:'withdraw'});
  const withdrawn = await read();
  assert.deepEqual(withdrawn.assigneeIds,[]);
  assert.equal(withdrawn.creatorResponsibilityWithdrawn,true);
  assert.ok(withdrawn.memberIds.includes(creatorId));
  await save(owner,[creatorId]);
  assert.deepEqual((await read()).assigneeIds,[]);
  await owner.call('PATCH',`${path}/members`,{action:'set-role',userId:creatorId,role:'member'},403);
  await owner.call('PATCH',`${path}/members`,{action:'set-role',userId:peerId,role:'responsible'});
  await peer.call('PATCH',`${path}/assignees`,{action:'withdraw'});
  assert.deepEqual((await read()).assigneeIds,[]);
  assert.ok((await read()).memberIds.includes(peerId));

  await owner.call('PATCH',`${path}/members`,{action:'remove',userId:creatorId});
  await save(creator,[creatorId],403);
  await save(owner,[peerId]);
  await peer.acceptCollaboration(id,'responsible');
  assert.deepEqual((await read()).assigneeIds,[peerId]);
});

test('project invitations keep advisors outside the team and limit contribution to their own task details',async t=>{
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), advisor = createClient(), internal = createClient();
  const {id:ownerId} = await owner.register('advisor-owner@example.test');
  const {id:creatorId} = await creator.register('advisor-creator@example.test');
  const externalEmail = 'advisor-guest@example.test';
  const {id:guestId} = await advisor.register(externalEmail);
  const {id:internalId} = await internal.register('advisor-internal@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีมเชิญที่ปรึกษา',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  for (const client of [creator,internal]) await client.call('POST','join',{token});
  const {id:projectId} = await creator.call('POST','projects',{workspaceId,name:'งานที่ปรึกษา'},201);
  const {id:original} = await creator.call('POST','tasks',{workspaceId,projectId,title:'งานของผู้สร้าง'},201);
  const {id:otherProjectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์อื่น'},201);
  const {id:otherTask} = await owner.call('POST','tasks',{workspaceId,projectId:otherProjectId,title:'งานของทีมอื่นในขอบเขต'},201);
  const project = `projects/${projectId}`;
  const invitations = 'collaboration/invitations';
  const request = await creator.call('POST',invitations,{scopeType:'project',scopeId:projectId,role:'advisor',identifier:externalEmail});
  assert.equal(request.status,'pending_approval');
  await advisor.call('POST',`${project}/advisor-tasks`,{title:'ยังไม่ได้รับสิทธิ์'},404);
  await owner.call('PATCH',`${invitations}/${request.id}`,{action:'approve'});
  assert.ok(!(await advisor.state()).sharedProjects.some(entry=>entry.id === projectId));
  await advisor.acceptCollaboration(projectId,'advisor');
  const invited = await advisor.state();
  assert.ok(!invited.workspaces.some(entry=>entry.id === workspaceId));
  assert.equal(invited.sharedProjects.find(entry=>entry.id === projectId).advisor,true);
  assert.equal(invited.tasks.find(task=>task.id === original).canEdit,false);
  await advisor.call('GET',`tasks/${otherTask}`,undefined,404);
  await advisor.call('GET',`${project}/guests`,undefined,404);
  await advisor.call('POST',`projects/${otherProjectId}/advisor-tasks`,{title:'ข้ามสิทธิ์'},404);
  await advisor.call('POST',`${project}/advisor-tasks`,{title:'เกินขอบเขต',priority:'high'},403);
  const {id:created} = await advisor.call('POST',`${project}/advisor-tasks`,{title:'งานที่ปรึกษา',description:'บันทึกการประเมิน'},201);
  assert.equal((await advisor.state()).tasks.find(task=>task.id === created).canEditAsAdvisor,true);
  await advisor.call('PATCH',`tasks/${created}/advisor-details`,{version:1,description:'ประเมินแล้ว'});
  await advisor.call('PATCH',`tasks/${created}/advisor-details`,{version:2,status:'doing'},403);
  await advisor.call('PATCH',`tasks/${original}/advisor-details`,{version:1,title:'แก้งานคนอื่น'},403);
  await advisor.call('POST',`tasks/${created}/comments`,{body:'ส่งความคิดเห็น'},403);
  await advisor.call('PATCH',`tasks/${created}`,{version:2,title:'ใช้สิทธิ์แก้ไขทั่วไป'},403);
  await advisor.call('DELETE',`tasks/${created}`,{version:2},403);
  assert.equal((await creator.call('GET',`tasks/${created}`)).description,'ประเมินแล้ว');

  const internalInvite = await creator.call('POST',invitations,{scopeType:'project',scopeId:projectId,role:'advisor',recipientId:internalId});
  await internal.acceptCollaboration(projectId,'advisor');
  const nested = await internal.call('POST',`${project}/advisor-tasks`,{title:'ที่ปรึกษาที่เป็นสมาชิกทีม'},201);
  await internal.call('PATCH',`tasks/${nested.id}/advisor-details`,{version:1,title:'ปรับชื่องาน'});
  await internal.call('POST',`tasks/${nested.id}/comments`,{body:'ขยายสิทธิ์ผ่านผู้สร้างการ์ด'},403);
  await internal.call('POST',invitations,{scopeType:'task',scopeId:nested.id,role:'helper',identifier:externalEmail},403);
  const state = await owner.state();
  assert.deepEqual(state.workspaces.find(entry=>entry.id === workspaceId).ownerIds,[ownerId]);
  assert.deepEqual(state.projects.find(entry=>entry.id === projectId).memberIds,[creatorId]);
  assert.ok(!await rows(owner.store,'members').findOne({workspaceId,userId:guestId}));
  assert.equal((await owner.call('GET',`${project}/guests`)).find(entry=>entry.id === request.id).role,'advisor');
  await creator.call('PATCH',`${project}/guests`,{id:request.id,action:'set-role',role:'helper'},403);
  await owner.call('PATCH',`${project}/guests`,{id:request.id,action:'set-role',role:'helper'});
  assert.equal((await advisor.state()).tasks.find(task=>task.id === original).canEdit,true);
  await owner.call('PATCH',`${project}/guests`,{id:request.id,action:'remove'});
  await advisor.call('GET',`tasks/${created}`,undefined,404);
  await creator.call('PATCH',`${project}/guests`,{id:internalInvite.id,action:'remove'});
  await internal.call('POST',`${project}/advisor-tasks`,{title:'สร้างหลังถอนสิทธิ์'},404);
});

test('project creators can appoint assistants with management limited to their project', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assistant = createClient(), peer = createClient();
  await owner.register('assistant-owner@example.test');
  const {id:creatorId} = await creator.register('assistant-creator@example.test');
  const {id:assistantId} = await assistant.register('assistant-member@example.test');
  const {id:peerId} = await peer.register('assistant-peer@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีม',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  for (const client of [creator,assistant]) await client.call('POST','join',{token});
  const {id} = await creator.call('POST','projects',{workspaceId,name:'โปรเจกต์ทีม'},201);
  const {id:otherId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์อื่น'},201);
  const path = `projects/${id}`;
  const membership = (client:typeof creator, action:string, userId:string, expected = 200) =>
    client.call('PATCH',`${path}/members`,{action,userId},expected);
  const project = async (client:typeof creator) => (await client.state()).projects.find(project => project.id === id);

  assert.equal((await project(creator)).creatorId,creatorId);
  assert.equal((await project(creator)).canManageManagers,true);
  await membership(assistant,'appoint-manager',assistantId,403);
  await membership(creator,'appoint-manager',peerId,400);
  await peer.call('POST','join',{token});
  await membership(creator,'appoint-manager',assistantId);
  await membership(creator,'appoint-manager',assistantId);
  await assistant.acceptCollaboration(id,'manager');
  const appointed = await project(assistant);
  assert.deepEqual(appointed.managerIds,[assistantId]);
  assert.deepEqual(appointed.memberIds,[creatorId,assistantId]);
  assert.equal(appointed.canManage,true);
  assert.equal(appointed.canManageManagers,false);
  assert.equal((await projectQuota(assistant.store,assistantId)).joinedProjects,1);

  await assistant.call('PATCH',path,{workflow:'easy',color:'#3a7d50'});
  assert.equal((await project(owner)).color,'#3a7d50');
  await membership(assistant,'add',peerId);
  await peer.acceptCollaboration(id,'member');
  await membership(assistant,'remove',peerId);
  assert.ok(!(await project(owner)).memberIds.includes(peerId));
  await membership(assistant,'appoint-manager',peerId,403);
  await membership(assistant,'remove-manager',assistantId,403);
  await membership(assistant,'remove',creatorId,403);
  await membership(owner,'appoint-manager',peerId);
  await peer.acceptCollaboration(id,'manager');
  await membership(assistant,'remove',peerId,403);
  await assistant.call('PATCH',`projects/${otherId}`,{workflow:'easy'},403);
  await assistant.call('PATCH',`workspaces/${workspaceId}`,{name:'เปลี่ยนชื่อทีม'},403);
  await assistant.call('DELETE',path,undefined,403);

  await membership(creator,'remove-manager',assistantId);
  const demoted = await project(assistant);
  assert.deepEqual(demoted.managerIds,[peerId]);
  assert.ok(demoted.memberIds.includes(assistantId));
  assert.equal(demoted.canManage,false);
  await assistant.call('PATCH',path,{workflow:'normal'},403);
  await membership(creator,'appoint-manager',assistantId);
  await assistant.acceptCollaboration(id,'manager');
  await membership(creator,'remove',assistantId);
  assert.ok(!(await project(assistant)).memberIds.includes(assistantId));
  assert.deepEqual((await project(owner)).managerIds,[peerId]);
  await owner.call('POST',`workspaces/${workspaceId}/remove-member`,{userId:peerId});
  assert.deepEqual((await project(owner)).managerIds,[]);
  await peer.call('PATCH',path,{workflow:'normal'},404);
  await membership(owner,'appoint-manager',assistantId);
  await assistant.acceptCollaboration(id,'manager');
  await membership(owner,'remove',creatorId);
  assert.equal((await project(creator)).canManageManagers,false);
  await membership(assistant,'add',creatorId,403);
  await membership(creator,'appoint-manager',assistantId,403);
});

test('individual creation frees a slot only at 100% and respects reopened projects', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  const {id:ownerId} = await owner.register('quota-individual@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const individualPaidUntil = new Date(Date.now() + 86400000).toISOString();
  await rows(owner.store,'users').updateOne({_id:ownerId},{$set:{individualPaidUntil}});
  const create = (name:string,expected = 201) => owner.call('POST','projects',{workspaceId,name,workflow:'easy'},expected);
  const {id:projectId} = await create('โปรเจกต์เดิม');
  for (let index=1; index<10; index++) await create(`โปรเจกต์ ${index}`);
  await create('โปรเจกต์ที่ 11',409);
  const {id:parentId} = await owner.call('POST','tasks',{workspaceId,projectId,title:'งานหลัก'},201);
  const {id:childId} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานย่อย'},201);
  await owner.advance(parentId,'done');
  await owner.advance(childId,'cancelled');
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,10);
  await create('งานย่อยยังไม่เสร็จ',409);
  await owner.advance(childId,'done');
  await rows(owner.store,'projects').updateOne({_id:projectId},{$unset:{creatorId:'',incompleteSince:''}});
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,9);
  await create('สร้างหลังงานเดิมเสร็จ');
  await owner.advance(childId,'todo');
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,11);
  await create('งานเดิมเปิดใหม่',409);
  const child = (await owner.state()).tasks.find(task => task.id === childId);
  await owner.call('DELETE',`tasks/${childId}`,{version:child.version});
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,10);
});

test('team quota is per subscribed workspace and blocks moves that exceed either quota', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  const {id:ownerId} = await owner.register('quota-team@example.test');
  const {id:memberId} = await member.register('quota-team-member@example.test');
  const {id:team} = await owner.call('POST','workspaces',{name:'ทีมแบบชำระเงิน',type:'group'},201);
  const {id:company} = await owner.call('POST','workspaces',{name:'บริษัท',type:'organization'},201);
  const {id:otherTeam} = await owner.call('POST','workspaces',{name:'ทีมอีกแห่ง',type:'group'},201);
  const paidUntil = new Date(Date.now() + 86400000).toISOString();
  const workspaces = rows(owner.store,'workspaces');
  await workspaces.updateOne({_id:team},{$set:{paidUntil}});
  const create = (workspaceId:string,name:string,expected = 201) =>
    owner.call('POST','projects',{workspaceId,name,workflow:'easy'},expected);
  const {id:companyProject} = await create(company,'โปรเจกต์บริษัท');
  await create(otherTeam,'โปรเจกต์ทีมแห่งอื่น');
  await create(company,'โปรเจกต์บริษัท 2');
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,3);
  await create(otherTeam,'ทีมแห่งอื่นยังใช้โควตาบัญชี',409);
  const {id:teamProject} = await create(team,'โปรเจกต์ของทีม');
  await rows(owner.store,'projects').insertMany(Array.from({length:48},(_,index) => ({
    _id:`team-existing-${index}`,id:`team-existing-${index}`,workspaceId:team,name:`โปรเจกต์ทีม ${index}`,creatorId:ownerId,memberIds:[ownerId],
  })));
  const {token} = await owner.call('POST',`workspaces/${team}/invites`,{});
  await member.call('POST','join',{token});
  const personal = (await member.state()).workspaces.find(workspace => workspace.type === 'personal').id;
  for (let index=0; index<3; index++) await member.call('POST','projects',{workspaceId:personal,name:`โปรเจกต์ส่วนตัว ${index}`},201);
  const {id:lastProject} = await member.call('POST','projects',{workspaceId:team,name:'โปรเจกต์ที่ 50'},201);
  const teamQuota = () => teamProjectQuota(owner.store,{_id:team,paidUntil});
  assert.deepEqual(await teamQuota(),{createdProjects:50,projectLimit:50,paidUntil,lifetime:false});
  await create(team,'โปรเจกต์ที่ 51',409);
  await member.call('POST','projects',{workspaceId:team,name:'เกินโควตาทีม'},409);
  assert.equal((await projectQuota(member.store,memberId)).createdProjects,3);
  await member.call('POST',`workspaces/${team}/leave`,{});
  assert.equal((await projectQuota(member.store,memberId)).createdProjects,3);
  const move = async (projectId:string,destinationId:string,expected:number) => {
    const path = `projects/${projectId}/move`;
    const {review} = await owner.call('POST',path,{destinationId});
    await owner.call('POST',path,{destinationId,review},expected);
  };
  await move(companyProject,team,409);
  await move(lastProject,company,409);
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId:team,projectId:teamProject,title:'งานที่เสร็จ'},201);
  await owner.advance(taskId,'done');
  assert.equal((await teamQuota()).createdProjects,49);
  await move(companyProject,team,200);
  assert.equal((await teamQuota()).createdProjects,50);
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,2);
  await move(lastProject,company,409);
  await workspaces.updateOne({_id:team},{$set:{paidUntil:new Date(Date.now()-1000).toISOString()}});
  assert.ok((await projectQuota(owner.store,ownerId)).createdProjects > 50);
  assert.equal((await projectQuota(member.store,memberId)).createdProjects,4);
  await create(team,'หลังทีมหมดอายุ',409);
  await workspaces.updateOne({_id:team},{$set:{teamProLifetime:true}});
  assert.equal((await projectQuota(owner.store,ownerId)).createdProjects,2);
  assert.equal((await projectQuota(member.store,memberId)).createdProjects,3);
  await create(team,'เต็มโควตาทีม Pro ถาวร',409);
  await create(otherTeam,'โควตาคงเหลือของบัญชี');
  await create(otherTeam,'เกินโควตาทีมอื่น',409);
  assert.equal((await owner.state()).projects.find(project => project.id === companyProject).workspaceId,team);
});

test('project activity preserves the unfinished period until all active tasks reach done', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  await owner.register('project-activity@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const create = name => owner.call('POST','projects',{workspaceId,name,workflow:'easy'},201);
  const {id:source} = await create('ต้นทาง');
  const {id:destination} = await create('ปลายทาง');
  const projects = rows(owner.store,'projects');
  const project = id => projects.findOne({_id:id});
  const periodStart = '2024-01-01T00:00:00.000Z';
  assert.equal((await project(source)).createdAt,(await project(source)).incompleteSince);
  await projects.updateOne({_id:source},{$set:{lastActivityAt:periodStart,incompleteSince:periodStart}});
  const {id:taskId} = await owner.call('POST','tasks',{title:'งานหลัก',workspaceId,projectId:source},201);
  const {id:childId} = await owner.call('POST','tasks',{title:'งานย่อย',workspaceId,parentId:taskId},201);
  await owner.advance(taskId,'done');
  assert.equal((await project(source)).incompleteSince,periodStart);
  assert.ok((await project(source)).lastActivityAt > periodStart);
  await owner.advance(childId,'done');
  assert.equal((await project(source)).incompleteSince,null);
  await owner.call('POST',`tasks/${childId}/comments`,{body:'ความคิดเห็นหลังเสร็จงาน'},201);
  assert.equal((await project(source)).incompleteSince,null);

  const state = () => owner.state();
  const version = async (id, trash = false) => (await state())[trash ? 'trash' : 'tasks'].find(row=>row.id===id).version;
  await owner.call('PATCH',`tasks/${taskId}`,{version:await version(taskId),projectId:destination});
  assert.equal((await project(destination)).incompleteSince,null);
  assert.ok((await project(source)).incompleteSince > periodStart);
  await owner.call('DELETE',`tasks/${taskId}`,{version:await version(taskId)});
  const emptiedAt = (await project(destination)).incompleteSince;
  assert.ok(emptiedAt > periodStart);
  await owner.call('POST',`tasks/${taskId}/restore`,{version:await version(taskId,true)});
  assert.equal((await project(destination)).incompleteSince,null);
  await owner.advance(childId,'todo');
  assert.ok((await project(destination)).incompleteSince >= emptiedAt);
});

test('workspace deletion preserves the account workspace and removes access and related data', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), member = createClient(), guest = createClient(), anonymous = createClient();
  const { id: ownerId } = await owner.register('workspace-owner@example.test');
  await member.register('workspace-member@example.test');
  const guestEmail = 'workspace-guest@example.test';
  await guest.register(guestEmail);
  const [personal] = (await owner.state()).workspaces;
  assert.equal(personal.canDelete, false);
  await owner.call('DELETE', `workspaces/${personal.id}`, undefined, 409);

  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมสำหรับทดสอบ', type: 'group' }, 201);
  const path = `workspaces/${workspaceId}`;
  const { token: memberToken } = await owner.call('POST', `${path}/invites`, {});
  const { token: unusedToken } = await owner.call('POST', `${path}/invites`, {});
  await member.call('POST', 'join', { token: memberToken });
  assert.equal((await owner.state()).workspaces.find(workspace => workspace.id === workspaceId).canDelete, true);
  assert.equal((await member.state()).workspaces.find(workspace => workspace.id === workspaceId).canDelete, false);
  await member.call('DELETE', path, undefined, 403);
  await anonymous.call('DELETE', path, undefined, 401);

  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ในทีม' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่แชร์', assigneeIds: [ownerId] }, 201);
  const { id: trashId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานในถังขยะ' }, 201);
  const { id: keepId } = await owner.call('POST', 'tasks', { workspaceId: personal.id, title: 'งานส่วนตัวที่เก็บไว้' }, 201);
  const { version } = (await owner.state()).tasks.find(task => task.id === trashId);
  await owner.call('DELETE', `tasks/${trashId}`, { version });
  const { id: folderId } = await owner.call('POST', 'task-folders', { name: 'โฟลเดอร์ส่วนตัว' });
  await owner.call('PATCH', `tasks/${taskId}/folder`, { folderId });
  await owner.call('POST', `tasks/${taskId}/comments`, { body: 'ความคิดเห็นในทีม' }, 201);
  const { link } = await owner.call('POST', `tasks/${taskId}/shares`, { email: guestEmail, role: 'view', delivery: 'link' });
  await guest.call('POST', 'task-shares/accept', { token: link.split('=')[1] });
  await guest.call('GET', `tasks/${taskId}`);

  await owner.call('DELETE', path);
  await owner.call('DELETE', path, undefined, 404);
  await guest.call('POST', 'join', { token: unusedToken }, 404);
  await guest.call('GET', `tasks/${taskId}`, undefined, 404);
  const state = await owner.state();
  assert.deepEqual(state.workspaces.map(workspace => workspace.id), [personal.id]);
  assert.deepEqual(state.tasks.map(task => task.id), [keepId]);
  assert.deepEqual(state.taskFolders.map(folder => folder.id), [folderId]);
  assert.deepEqual(state.trash, []);
  assert.deepEqual(state.projects, []);
  assert.ok(!(await member.state()).workspaces.some(workspace => workspace.id === workspaceId));
  const ids = { taskId: { $in: [taskId, trashId] } };
  for (const name of ['assignments', 'history', 'comments', 'task_folder_links']) {
    assert.equal(await rows(owner.store, name).countDocuments(ids), 0, name);
  }

  for (const type of ['personal', 'organization']) {
    const { id } = await owner.call('POST', 'workspaces', { name: type, type }, 201);
    assert.equal((await owner.state()).workspaces.find(workspace => workspace.id === id).canDelete, true);
    await owner.call('DELETE', `workspaces/${id}`);
  }
  const demo = createClient();
  await demo.call('POST', 'demo', {});
  assert.ok((await demo.state()).workspaces.every(workspace => !workspace.canDelete));
  await demo.call('DELETE', `workspaces/${(await demo.state()).workspaces[0].id}`, undefined, 403);
});

test('external task sharing is scoped, account-bound and revocable in personal and team projects', async t => {
  const createClient = await fixture(t,() => null);
  const owner = createClient(), guest = createClient(), stranger = createClient();
  await owner.register('share-owner@example.test');
  const guestEmail = 'share-guest@example.test';
  await guest.register(guestEmail);
  await stranger.register('share-stranger@example.test');
  const personalId = (await owner.state()).workspaces[0].id;
  const {id:teamId} = await owner.call('POST','workspaces',{name:'ทีมภายใน',type:'group'},201);

  for (const workspaceId of [personalId,teamId]) {
    const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์ภายใน'},201);
    const create = async (title:string,parentId?:string) => (await owner.call('POST','tasks',{workspaceId,projectId,title,parentId},201)).id;
    const parent = await create('งานแม่ภายใน');
    const shared = await create('งานที่แชร์',parent);
    const sibling = await create('งานอื่นภายใน',parent);
    const child = await create('งานย่อยที่แชร์',shared);
    const sharesPath = `tasks/${shared}/shares`;
    assert.equal((await owner.state()).tasks.find(task => task.id === shared).canShare,true);
    assert.deepEqual(await owner.call('GET',sharesPath),{shares:[],emailAvailable:false});
    const {link} = await owner.call('POST',sharesPath,{email:guestEmail,role:'view',delivery:'link'});
    const token = link.split('=')[1];
    assert.match(link,/^\/workspace#task-invite=[a-f0-9]{64}$/);
    const {shares:[invitation]} = await owner.call('GET',sharesPath);
    assert.equal(invitation.status,'pending');
    assert.equal(JSON.stringify(invitation).includes(token),false);
    await guest.call('GET',`tasks/${shared}`,undefined,404);
    await stranger.call('POST','task-shares/accept',{token},403);
    assert.deepEqual(await guest.call('POST','task-shares/accept',{token}),{taskId:shared});
    await guest.call('POST','task-shares/accept',{token},400);
    const {workspaces,projects,tasks,people} = await guest.state();
    assert.ok(!workspaces.some(space => space.id === workspaceId));
    assert.ok(!projects.some(project => project.id === projectId));
    assert.equal(people.length,1);
    assert.deepEqual(tasks.map(task => task.id),[shared,child]);
    assert.deepEqual(tasks.map(task => task.parentId),[null,shared]);
    assert.ok(tasks.every(task => task.shared && !task.canEdit && !task.canShare && !task.canDelete && !task.workspaceId && task.projectId === null));
    await guest.call('GET',`tasks/${parent}`,undefined,404);
    await guest.call('GET',`tasks/${sibling}`,undefined,404);
    await guest.call('GET',`tasks/${child}`);
    await guest.call('GET',sharesPath,undefined,404);
    await guest.call('PATCH',`tasks/${child}`,{version:tasks[1].version,title:'แก้โดยผู้ดู'},403);
    await guest.call('POST',`tasks/${child}/comments`,{body:'ความคิดเห็น'},403);
    await guest.call('POST','tasks',{parentId:child,title:'งานใหม่'},403);

    const sharePath = `${sharesPath}/${invitation.id}`;
    if (workspaceId === teamId) {
      await owner.call('PATCH',sharePath,{role:'edit'},409);
      await owner.call('DELETE',sharePath,{});
      assert.deepEqual((await guest.state()).tasks,[]);
      continue;
    }
    await owner.call('PATCH',sharePath,{role:'edit'});
    const editable = (await guest.state()).tasks.find(task => task.id === child);
    assert.equal(editable.canEdit,true);
    await guest.call('PATCH',`tasks/${child}`,{version:editable.version,projectId},403);
    await guest.call('PATCH',`tasks/${child}`,{version:editable.version,title:'แก้โดยผู้รับเชิญ'});
    await guest.call('POST',`tasks/${child}/comments`,{body:'ความคิดเห็น'},201);
    const {id:newTask} = await guest.call('POST','tasks',{parentId:child,title:'งานย่อยจากผู้รับเชิญ'},201);
    await guest.call('DELETE',`tasks/${newTask}`,{version:1},403);
    await owner.call('DELETE',sharePath,{});
    assert.deepEqual((await guest.state()).tasks,[]);
    await guest.call('GET',`tasks/${newTask}`,undefined,404);
    await guest.call('POST',`tasks/${child}/comments`,{body:'หลังถอนสิทธิ์'},404);
  }
});

test('personal task boards support account and single-use code invitations scoped to the task hierarchy', async t => {
  const createClient = await fixture(t,()=>null);
  const owner = createClient(), byName = createClient(), byCode = createClient(), outsider = createClient();
  await owner.register('board-invite-owner@example.test');
  await byName.call('POST','register',{name:'เพื่อน',email:'board-invite-name@example.test',username:'board_friend',password:'test-pass-1234'});
  await byCode.register('board-invite-code@example.test');
  await outsider.register('board-invite-other@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:root} = await owner.call('POST','tasks',{workspaceId,title:'บอร์ดที่แชร์'},201);
  const {id:child} = await owner.call('POST','tasks',{workspaceId,parentId:root,title:'งานย่อย'},201);
  const {id:unrelated} = await owner.call('POST','tasks',{workspaceId,title:'งานอื่น'},201);
  assert.equal((await owner.state()).tasks.find(task=>task.id===root).canShare,true);
  const shares = 'tasks/'+root+'/shares';
  const suggestions = 'tasks/'+root+'/invite-recipients?q=';
  await outsider.call('GET',suggestions+'b',undefined,404);
  const {recipients:firstLetter} = await owner.call('GET',suggestions+'b');
  assert.ok(firstLetter.some(recipient=>recipient.username==='board_friend'));
  assert.deepEqual((await owner.call('GET',suggestions+'FRIEND')).recipients,[]);
  assert.deepEqual((await owner.call('GET',suggestions+'example.test')).recipients,[]);
  const {recipients:matches} = await owner.call('GET',suggestions+'BOARD_FR');
  assert.equal(matches.length,1);
  assert.equal(matches[0].username,'board_friend');
  assert.deepEqual((await owner.call('GET',suggestions+encodeURIComponent('@board_fr'))).recipients,matches);
  assert.match(matches[0].emailHint,/^b•••@e•••$/);
  assert.ok(!JSON.stringify(matches).includes('board-invite-name@example.test'));
  assert.deepEqual((await owner.call('GET',suggestions+encodeURIComponent('.*'))).recipients,[]);
  await owner.call('POST',shares,{delivery:'account',recipientId:matches[0].id,role:'edit'});
  assert.equal((await owner.call('GET',shares)).shares[0].recipientLabel,'เพื่อน');
  assert.deepEqual((await owner.call('GET',suggestions+'board_fr')).recipients,[]);
  const [invite] = (await byName.state()).taskInvites;
  assert.equal(invite.title,'บอร์ดที่แชร์');
  assert.deepEqual((await outsider.state()).taskInvites,[]);
  await outsider.call('POST','task-shares/accept',{inviteId:invite.id},400);
  await byName.call('GET','tasks/'+root,undefined,404);
  assert.deepEqual(await byName.call('POST','task-shares/accept',{inviteId:invite.id}),{taskId:root});
  assert.deepEqual((await byName.state()).taskInvites,[]);
  const guestCreated = await byName.call('POST','tasks',{parentId:root,title:'งานร่วมกัน'},201);
  await byName.call('PATCH','tasks/'+root+'/board',{action:'place',taskId:child,columnId:'doing'});
  assert.equal((await owner.state()).tasks.find(task=>task.id===child).status,'doing');
  assert.ok((await owner.state()).tasks.some(task=>task.id===guestCreated.id && task.parentId===root));
  await byName.call('GET','tasks/'+unrelated,undefined,404);

  const {code,codeId} = await owner.call('POST',shares,{delivery:'code',role:'view'});
  assert.match(code,/^MT-[A-F0-9]{32}$/);
  assert.equal((await owner.call('GET',shares)).codes[0].id,codeId);
  assert.ok(!JSON.stringify(await owner.call('GET',shares)).includes(code));
  assert.deepEqual(await byCode.call('POST','join',{token:code.toLowerCase()}),{taskId:root});
  assert.equal((await byCode.state()).tasks.find(task=>task.id===child).canEdit,false);
  await byCode.call('PATCH','tasks/'+root+'/board',{action:'add',title:'ไม่มีสิทธิ์'},403);
  const checklist = 'tasks/'+child+'/checklist';
  const addItem = {action:'add',title:'ตรวจรายการ'};
  assert.deepEqual((await owner.call('GET','tasks/'+child)).checklist,[]);
  await owner.call('PATCH','tasks/'+root+'/checklist',addItem,400);
  await byCode.call('PATCH',checklist,addItem,403);
  const {checklist:[item]} = await byName.call('PATCH',checklist,addItem);
  assert.equal(item.done,false);
  await owner.call('PATCH',checklist,{action:'toggle',itemId:item.id,done:true});
  assert.deepEqual((await byCode.call('GET','tasks/'+child)).checklist,[{...item,done:true}]);
  const sharedCard = (await byCode.state()).tasks.find(task=>task.id===child);
  assert.deepEqual(sharedCard.checklistProgress,{total:1,done:1});
  assert.equal(sharedCard.checklist,undefined);
  await byName.call('PATCH',checklist,{action:'remove',itemId:item.id});
  assert.deepEqual((await owner.call('GET','tasks/'+child)).checklist,[]);
  await outsider.call('POST','join',{token:code},400);
  const revocable = await owner.call('POST',shares,{delivery:'code',role:'edit'});
  await owner.call('DELETE','tasks/'+root+'/invite-codes/'+revocable.codeId);
  await outsider.call('POST','join',{token:revocable.code},400);

  await owner.call('POST',shares,{delivery:'account',identifier:'board-invite-other@example.test',role:'view'});
  assert.equal((await outsider.state()).taskInvites.length,1);
});

test('task email invite can be accepted after registration and failed delivery can be retried', async t => {
  const received:{email:string;link:string}[] = [];
  let failDelivery = true;
  const createClient = await fixture(t,() => ({base:new URL('https://meteam.example/'),async send(email,link) {
    if (failDelivery) throw new Error('SMTP unavailable');
    received.push({email,link});
  }}));
  const owner = createClient(), guest = createClient();
  await owner.register('mail-owner@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์'},201);
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId,projectId,title:'งาน'},201);
  const sharesPath = `tasks/${taskId}/shares`;
  const email = 'new-guest@example.test';
  await owner.call('POST',sharesPath,{email,role:'edit',delivery:'link'},400);
  const invite = {email,role:'edit',delivery:'email'};
  await owner.call('POST',sharesPath,invite,502);
  assert.deepEqual(await owner.call('GET',sharesPath),{shares:[],emailAvailable:true});
  failDelivery = false;
  assert.deepEqual(await owner.call('POST',sharesPath,invite),{ok:true});
  assert.equal(received.length,1);
  assert.equal(received[0].email,email);
  const inviteUrl = new URL(received[0].link);
  assert.equal(inviteUrl.pathname,'/workspace');
  const token = new URLSearchParams(inviteUrl.hash.slice(1)).get('task-invite');
  assert.match(token,/^[a-f0-9]{64}$/);
  await guest.call('POST','task-shares/accept',{token},401);
  await guest.register(email);
  assert.deepEqual(await guest.call('POST','task-shares/accept',{token}),{taskId});
  assert.equal((await guest.state()).tasks[0].canEdit,true);
});

test('tasks can be assigned to every project member when the roster exceeds 100', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  const {id:ownerId} = await owner.register('large-project-owner@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{type:'organization',name:'บริษัท'},201);
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์'},201);
  const projectMembers = Array.from({length:100},(_,index) => `project-member-${index}`);
  const workspaceOnlyId = 'workspace-member';
  const additionalMembers = [...projectMembers, workspaceOnlyId];
  await rows(owner.store,'users').insertMany(additionalMembers.map(id => ({_id:id,id,name:id})));
  await rows(owner.store,'members').insertMany(additionalMembers.map(userId => ({
    _id:JSON.stringify([workspaceId,userId]), workspaceId, userId, role:'member',
  })));
  const memberIds = [ownerId,...projectMembers].sort();
  await rows(owner.store,'projects').updateOne({_id:projectId},{$set:{memberIds}});

  const task = {workspaceId,projectId,title:'งานของทุกคนในโปรเจกต์'};
  const {id} = await owner.call('POST','tasks',{...task,assigneeIds:memberIds},201);
  const read = async () => (await owner.state()).tasks.find(task => task.id===id);
  assert.deepEqual((await read()).assigneeIds,memberIds);

  const firstSeven = memberIds.slice(0,7);
  const path = 'tasks/'+id;
  await owner.call('PATCH',path,{version:(await read()).version,assigneeIds:firstSeven});
  const edited = await read();
  assert.deepEqual(edited.assigneeIds,firstSeven);
  await owner.call('PATCH',path,{version:edited.version,assigneeIds:[...memberIds,ownerId]},200);

  const assigned = await read();
  assert.deepEqual(assigned.assigneeIds,memberIds);
  await owner.call('PATCH',path,{version:assigned.version,assigneeIds:[...memberIds,workspaceOnlyId]},400);
  assert.deepEqual((await read()).assigneeIds,memberIds);
});

test('project members are eligible for assignments and confirm before taking a card', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  await owner.register('project-card-owner@example.test');
  const {id:userId} = await member.register('project-card-member@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{type:'group',name:'ทีม'},201);
  const {token} = await owner.call('POST','workspaces/'+workspaceId+'/invites');
  await member.call('POST','join',{token});
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'โปรเจกต์'},201);
  const members = 'projects/'+projectId+'/members';
  const {id:parentId} = await owner.call('POST','tasks',{workspaceId,projectId,title:'งานหลัก'},201);
  const child = {workspaceId,parentId,title:'งานย่อย'};
  const {id:pendingCard} = await owner.call('POST','tasks',{...child,assigneeIds:[userId]},201);
  assert.deepEqual((await owner.state()).tasks.find(task=>task.id===pendingCard).assigneeIds,[]);
  const {id} = await owner.call('POST','tasks',child,201);
  const board = 'tasks/'+parentId+'/board';
  const move = {action:'place',taskId:id,sourceColumnId:'todo',columnId:'doing'};
  await member.call('PATCH',board,{...move,confirmResponsibility:true},403);
  await member.call('PATCH',members,{action:'add',userId},403);
  await owner.call('PATCH',members,{action:'add',userId});
  await member.acceptCollaboration(projectId,'member');
  const read = async () => (await owner.state()).tasks.find(task=>task.id===id);
  await member.call('PATCH',board,move,409);
  assert.equal((await read()).status,'todo');
  assert.deepEqual((await read()).assigneeIds,[]);
  await member.call('PATCH',board,{...move,confirmResponsibility:true});
  assert.equal((await read()).status,'doing');
  assert.deepEqual((await read()).assigneeIds,[userId]);
  await member.call('PATCH',board,{...move,sourceColumnId:'doing',columnId:'done'});
  await owner.call('PATCH',members,{action:'remove',userId});
  assert.equal((await read()).status,'done');
  assert.deepEqual((await read()).assigneeIds,[]);
  assert.ok(!(await owner.state()).projects.find(project=>project.id===projectId).memberIds.includes(userId));
});

test('project moves into and out of an organization preserve nested work and checklists', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  const {id:ownerId} = await owner.register('project-move-owner@example.test');
  const {id:memberId} = await member.register('project-move-member@example.test');
  const {id:group} = await owner.call('POST','workspaces',{type:'group',name:'ทีม'},201);
  const {id:company} = await owner.call('POST','workspaces',{type:'organization',name:'บริษัท'},201);
  const {token} = await owner.call('POST','workspaces/'+group+'/invites');
  await member.call('POST','join',{token});
  const {id:projectId} = await owner.call('POST','projects',{workspaceId:group,name:'โปรเจกต์',assigneeIds:[ownerId,memberId]},201);
  await member.acceptCollaboration(projectId,'responsible');
  await owner.call('PATCH','projects/'+projectId+'/members',{action:'appoint-manager',userId:memberId});
  await member.acceptCollaboration(projectId,'manager');
  const {id:root} = await owner.call('POST','tasks',{workspaceId:group,projectId,title:'งานหลัก',assigneeIds:[ownerId,memberId]},201);
  await member.acceptCollaboration(root,'responsible');
  const {id:child} = await owner.call('POST','tasks',{workspaceId:group,parentId:root,title:'งานย่อย'},201);
  const {id:grandchild} = await owner.call('POST','tasks',{workspaceId:group,parentId:child,title:'งานย่อยชั้นสอง'},201);
  const {checklist:[item]} = await owner.call('PATCH','tasks/'+grandchild+'/checklist',{action:'add',title:'ตรวจเอกสาร'});
  await owner.call('PATCH','tasks/'+grandchild+'/checklist',{action:'toggle',itemId:item.id,done:true});
  const move = 'projects/'+projectId+'/move';
  await member.call('POST',move,{destinationId:company},404);
  const {review:stale} = await owner.call('POST',move,{destinationId:company});
  const {code} = await owner.call('POST','tasks/'+root+'/shares',{role:'view',delivery:'code'});
  await owner.call('POST',move,{destinationId:company,review:stale},409);
  const preview = await owner.call('POST',move,{destinationId:company});
  assert.equal(preview.tasks,1);
  assert.equal(preview.subtasks,2);
  assert.equal(preview.removedAssignments,1);
  assert.deepEqual(preview.removedProjectAssignees,['สมาชิก']);
  assert.equal(preview.revokedShares,4);
  assert.equal(preview.revokedProjectManagers,1);
  await owner.call('POST',move,{destinationId:company,review:preview.review});
  const verify = async destination => {
    const state = await owner.state();
    const project = state.projects.find(project=>project.id===projectId);
    assert.equal(project.workspaceId,destination);
    assert.deepEqual(project.managerIds,[]);
    assert.deepEqual((await rows(owner.store,'projects').findOne({_id:projectId}))?.assigneeIds,[ownerId]);
    const moved = [root,child,grandchild].map(id=>state.tasks.find(task=>task.id===id));
    assert.ok(moved.every(task=>task.workspaceId===destination && task.projectId===projectId));
    assert.deepEqual(moved.map(task=>task.parentId),[null,root,child]);
    assert.deepEqual(moved[0].assigneeIds,[ownerId]);
    assert.deepEqual((await owner.call('GET','tasks/'+grandchild)).checklist,[{...item,done:true}]);
  };
  await verify(company);
  await member.call('GET','tasks/'+root,undefined,404);
  const back = await owner.call('POST',move,{destinationId:group});
  assert.deepEqual(back.removedProjectAssignees,[]);
  await owner.call('POST',move,{destinationId:group,review:back.review});
  await verify(group);
  await member.call('POST','join',{token:code},400);
});

test('workspace route helpers map each section and project to its own path', () => {
  assert.equal(workspaceRoutePath('overview'),'/workspace/overview');
  assert.equal(workspaceRoutePath('tasks'),'/workspace/tasks');
  assert.equal(workspaceRoutePath('mine'),'/workspace/mine');
  assert.equal(workspaceRoutePath('shared'),'/workspace/shared');
  assert.equal(workspaceRoutePath('inbox'),'/workspace/inbox');
  assert.equal(workspaceRoutePath('trash'),'/workspace/trash');
  assert.equal(workspaceRoutePath('project','proj-123'),'/workspace/projects/proj-123');
  assert.deepEqual(parseWorkspaceRoute('/workspace'),{page:'overview',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/overview'),{page:'overview',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/tasks'),{page:'tasks',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/mine/'),{page:'mine',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/shared'),{page:'shared',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/inbox'),{page:'inbox',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/trash'),{page:'trash',projectId:null});
  assert.deepEqual(parseWorkspaceRoute('/workspace/projects/proj-123'),{page:'project',projectId:'proj-123'});
  assert.equal(parseWorkspaceRoute('/workspace/unknown'),null);
  assert.equal(parseWorkspaceRoute('/workspace/projects/'),null);
});

test('signed-in real accounts redirect from / and /register to /workspace while guests and demo visitors stay', async t => {
  const store = await testStore(t);
  const api = makeApiHandler(store);
  const server = createServer((req,res) => {
    if (req.url?.startsWith('/api/')) return void api(req,res);
    void redirectSignedInHome(store,req,res).then(redirected => {
      if (redirected) return;
      res.writeHead(200,{'Content-Type':'text/plain'});
      res.end('landing:' + req.url);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(finish => server.close(() => finish())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  // Anonymous visitor stays on landing page.
  const anon = await fetch(origin + '/',{redirect:'manual'});
  assert.equal(anon.status,200);
  assert.equal(await anon.text(),'landing:/');

  // Signed-in real user redirects from / to /workspace (preserving query string), while /register is untouched.
  const register = await fetch(origin + '/api/register',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'เจ้าของ',email:'home-redirect@example.test',password:'test-pass-1234'}),
  });
  assert.equal(register.status,200);
  const userCookie = register.headers.get('set-cookie').split(';')[0];

  const home = await fetch(origin + '/',{headers:{Cookie:userCookie},redirect:'manual'});
  assert.equal(home.status,302);
  assert.equal(home.headers.get('location'),'/workspace');
  assert.equal(home.headers.get('cache-control'),'no-store');

  const homeQuery = await fetch(origin + '/?auth=google-success',{headers:{Cookie:userCookie},redirect:'manual'});
  assert.equal(homeQuery.status,302);
  assert.equal(homeQuery.headers.get('location'),'/workspace?auth=google-success');

  const registerPage = await fetch(origin + '/register',{headers:{Cookie:userCookie},redirect:'manual'});
  assert.equal(registerPage.status,302);
  assert.equal(registerPage.headers.get('location'),'/workspace');
  assert.equal(registerPage.headers.get('cache-control'),'no-store');

  // After logout, / and /register are accessible again.
  const logout = await fetch(origin + '/api/logout',{method:'POST',headers:{Cookie:userCookie}});
  assert.equal(logout.status,200);
  const afterLogout = await fetch(origin + '/',{headers:{Cookie:userCookie},redirect:'manual'});
  assert.equal(afterLogout.status,200);
  const registerAfterLogout = await fetch(origin + '/register',{headers:{Cookie:userCookie},redirect:'manual'});
  assert.equal(registerAfterLogout.status,200);

  // Demo session can still view / and /register to sign up for a real account.
  const demo = await fetch(origin + '/api/demo',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(demo.status,200);
  const demoCookie = demo.headers.get('set-cookie').split(';')[0];
  const demoHome = await fetch(origin + '/',{headers:{Cookie:demoCookie},redirect:'manual'});
  assert.equal(demoHome.status,200);
  const demoRegister = await fetch(origin + '/register',{headers:{Cookie:demoCookie},redirect:'manual'});
  assert.equal(demoRegister.status,200);
});

test('deleting a project requires ownership, unlinks active and trashed tasks, preserves shares, and works in demo', async t => {
  const createClient = await fixture(t,()=>null);
  const owner = createClient(), member = createClient(), guest = createClient(), stranger = createClient(), anon = createClient(), demo = createClient();
  const {id:ownerId} = await owner.register('project-delete-owner@example.test');
  const {id:memberId} = await member.register('project-delete-member@example.test');
  await guest.register('project-delete-guest@example.test');
  await stranger.register('project-delete-stranger@example.test');
  const {id:groupId} = await owner.call('POST','workspaces',{type:'group',name:'ทีมลบโปรเจกต์'},201);
  const {token} = await owner.call('POST','workspaces/'+groupId+'/invites');
  await member.call('POST','join',{token});
  const {id:projectId} = await owner.call('POST','projects',{workspaceId:groupId,name:'โปรเจกต์ชั่วคราว'},201);
  await owner.call('PATCH','projects/'+projectId+'/members',{action:'add',userId:memberId});
  await member.acceptCollaboration(projectId,'member');
  const {id:root} = await owner.call('POST','tasks',{workspaceId:groupId,projectId,title:'งานหลัก',assigneeIds:[ownerId,memberId]},201);
  await member.acceptCollaboration(root,'responsible');
  const {id:child} = await owner.call('POST','tasks',{workspaceId:groupId,parentId:root,title:'งานย่อย'},201);
  const {id:trashed} = await owner.call('POST','tasks',{workspaceId:groupId,projectId,title:'งานในถังขยะ'},201);
  await owner.call('DELETE','tasks/'+trashed,{version:1});
  const {link} = await owner.call('POST','tasks/'+root+'/shares',{email:'project-delete-guest@example.test',role:'view',delivery:'link'});
  await guest.call('POST','task-shares/accept',{token:link.split('=')[1]});

  await anon.call('DELETE','projects/'+projectId,undefined,401);
  await stranger.call('DELETE','projects/'+projectId,undefined,404);
  await member.call('DELETE','projects/'+projectId,undefined,403);
  const beforeRootVersion = (await owner.state()).tasks.find(task=>task.id===root).version;

  assert.deepEqual(await owner.call('DELETE','projects/'+projectId),{ok:true});
  await owner.call('DELETE','projects/'+projectId,undefined,404);

  const after = await owner.state();
  assert.ok(!after.projects.some(project=>project.id===projectId));
  const afterRoot = after.tasks.find(task=>task.id===root);
  const afterChild = after.tasks.find(task=>task.id===child);
  const afterTrashed = after.trash.find(task=>task.id===trashed);
  assert.equal(afterRoot.projectId,null);
  assert.equal(afterChild.projectId,null);
  assert.equal(afterTrashed.projectId,null);
  assert.equal(afterRoot.version,beforeRootVersion+1);
  assert.deepEqual(afterRoot.assigneeIds,[ownerId]);
  const details = await owner.call('GET','tasks/'+root);
  assert.ok(details.history.some(event=>event.body.includes('โปรเจกต์ชั่วคราว')));

  // Tasks remain fully usable after their project is deleted: restore, edit, subtask, board move, and guest share.
  await owner.call('POST','tasks/'+trashed+'/restore',{version:afterTrashed.version});
  assert.equal((await owner.state()).tasks.find(task=>task.id===trashed).projectId,null);
  await owner.call('PATCH','tasks/'+root,{version:afterRoot.version,title:'งานหลักหลังลบโปรเจกต์'});
  const {id:newSubtask} = await owner.call('POST','tasks',{workspaceId:groupId,parentId:root,title:'งานย่อยใหม่'},201);
  assert.equal((await owner.state()).tasks.find(task=>task.id===newSubtask).projectId,null);
  await member.call('PATCH','tasks/'+root+'/board',{action:'place',taskId:child,sourceColumnId:'todo',columnId:'doing',confirmResponsibility:true});
  assert.equal((await owner.state()).tasks.find(task=>task.id===child).status,'doing');
  assert.deepEqual((await guest.state()).tasks.map(task=>task.id).sort(),[root,child,newSubtask].sort());

  // Demo users can also add and delete a project.
  await demo.call('POST','demo',{});
  const demoWsId = (await demo.state()).workspaces[0].id;
  const {id:demoProjectId} = await demo.call('POST','projects',{workspaceId:demoWsId,name:'โปรเจกต์ทดลอง'},201);
  assert.ok((await demo.state()).projects.some(project=>project.id===demoProjectId));
  assert.deepEqual(await demo.call('DELETE','projects/'+demoProjectId),{ok:true});
  assert.ok(!(await demo.state()).projects.some(project=>project.id===demoProjectId));
});

test('profile updates, password rotation and team membership work across independent sessions', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), otherDevice = createClient(), peer = createClient();
  const email = 'profile-owner@example.test';
  const signup = await owner.register(email);
  assert.equal(signup.recoveryCodes,undefined);
  const backup = await owner.call('POST','profile/recovery-codes',{password:'test-pass-1234'});
  assert.equal(backup.codes.length,6);
  const {id:peerId} = await peer.register('profile-peer@example.test');
  await otherDevice.call('POST','login',{email,password:'test-pass-1234'});
  await owner.call('PATCH','profile',{name:'มิน',bio:'ออกแบบผลิตภัณฑ์'});
  const self = (await otherDevice.state()).user;
  assert.equal(self.name,'มิน');
  assert.equal(self.bio,'ออกแบบผลิตภัณฑ์');
  assert.equal(self.email,email);
  const {id} = await owner.call('POST','workspaces',{type:'group',name:'ทีมเว็บไซต์',description:'ดูแลเว็บ'},201);
  const team = 'workspaces/'+id;
  const {token} = await owner.call('POST',team+'/invites');
  await peer.call('POST','join',{token});
  const visible = (await peer.state()).people.find(person => person.id === signup.id);
  assert.deepEqual(visible,{id:signup.id,name:'มิน',bio:'ออกแบบผลิตภัณฑ์'});
  const profileDetails = [
    {label:'ตำแหน่ง',value:'นักออกแบบ',visible:true},
    {label:'หมายเหตุส่วนตัว',value:'เฉพาะเจ้าของบัญชี',visible:false},
  ];
  const profileDisplay = {showBio:false,showPhoto:false};
  await owner.call('PATCH','profile',{profileDisplay,profileDetails});
  const updatedSelf = (await otherDevice.state()).user;
  assert.equal(updatedSelf.bio,'ออกแบบผลิตภัณฑ์');
  assert.deepEqual(updatedSelf.profileDisplay,profileDisplay);
  assert.deepEqual(updatedSelf.profileDetails,profileDetails);
  const updatedPeer = (await peer.call('GET','state?view=summary')).people.find(person => person.id === signup.id);
  assert.deepEqual(updatedPeer,{id:signup.id,name:'มิน',hideProfilePhoto:true,profileDetails:[profileDetails[0]]});
  await owner.call('PATCH','profile',{profileDetails:[{label:' ',value:'รายละเอียด',visible:true}]},400);
  await peer.call('PATCH',team,{name:'แก้โดยสมาชิก'},403);
  await owner.call('PATCH',team,{name:'ทีมใหม่',description:'โปรเจกต์หน้าเว็บ'});
  const shared = (await peer.state()).workspaces.find(space => space.id===id);
  assert.equal(shared.name,'ทีมใหม่');
  assert.equal(shared.description,'โปรเจกต์หน้าเว็บ');
  const {id:projectId} = await owner.call('POST','projects',{
    workspaceId:id,name:'โปรเจกต์ของทีม',assigneeIds:[signup.id,peerId],
  },201);
  await peer.acceptCollaboration(projectId,'responsible');
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId:id,title:'ส่งมอบ',assigneeIds:[peerId]},201);
  await peer.acceptCollaboration(taskId,'responsible');
  await owner.call('POST',team+'/leave',{},403);
  await peer.call('POST',team+'/leave',{});
  assert.equal((await peer.state()).people.some(person => person.id === signup.id),false);
  assert.deepEqual((await owner.state()).tasks.find(task => task.id===taskId).assigneeIds,[]);
  assert.deepEqual((await rows(owner.store,'projects').findOne({_id:projectId}))?.assigneeIds,[signup.id]);
  const newPassword = 'new-private-password';
  await owner.call('POST','profile/password',{currentPassword:'incorrect',password:newPassword},401);
  const changed = await owner.call('POST','profile/password',{currentPassword:'test-pass-1234',password:newPassword});
  assert.ok(changed.recoveryCodes.length && !backup.codes.includes(changed.recoveryCodes[0]));
  assert.equal((await owner.state()).user.id,signup.id);
  await otherDevice.call('GET','state',undefined,401);
  await otherDevice.call('POST','login',{email,password:'test-pass-1234'},401);
  await otherDevice.call('POST','login',{email,password:newPassword});
});

test('nested completion preserves its outcomes without changing the root board status', async t => {
  const alice = (await fixture(t))();
  await alice.register('alice@example.test');
  const workspaceId = (await alice.state()).workspaces[0].id;
  async function create(title,parentId,status = 'todo') {
    const {id} = await alice.call('POST','tasks',{workspaceId,title,parentId},201);
    await alice.advance(id,status);
    return id;
  }
  const task = async id => (await alice.state()).tasks.find(row => row.id === id);
  async function edit(id,status,expected = 200) {
    if (expected === 200) await alice.advance(id,status);
    else await alice.call('PATCH','tasks/' + id,{version:(await task(id)).version,status},expected);
  }
  const root = await create('งานหลัก',null);
  const middle = await create('งานระหว่างระดับ',root);
  const first = await create('ใบที่หนึ่ง',middle,'done');
  assert.equal((await task(root)).status,'todo');
  assert.equal((await task(middle)).status,'done');
  const second = await create('ใบที่สอง',middle);
  assert.equal((await task(root)).status,'todo');
  await edit(root,'done',409);
  await edit(root,'doing');
  const stale = (await task(second)).version;
  await edit(second,'cancelled');
  assert.equal((await task(middle)).status,'mixed');
  assert.equal((await task(root)).status,'doing');
  await alice.call('PATCH','tasks/' + second,{version:stale,title:'ค่าเก่า'},409);
  await edit(first,'cancelled');
  assert.equal((await task(middle)).status,'cancelled');
  await edit(first,'closed');
  assert.equal((await task(middle)).status,'mixed');
  await edit(second,'closed');
  assert.equal((await task(middle)).status,'closed');
  await edit(second,'review');
  assert.equal((await task(root)).status,'doing');
  const {history} = await alice.call('GET','tasks/' + middle);
  assert.ok(history.some(event => event.authorName === 'ระบบ' && event.body.includes('ผลลัพธ์ผสม')));
});

test('trash restores only its deletion event with comments, a deadline and an active parent', async t => {
  const client = (await fixture(t))();
  await client.register('trash@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const create = async (title,parentId,status) => {
    const {id} = await client.call('POST','tasks',{workspaceId,title,parentId},201);
    await client.advance(id,status);
    return id;
  };
  const parent = await create('แม่',null,'doing');
  const finished = await create('เสร็จแล้ว',parent,'done');
  const active = await create('ยังไม่เสร็จ',parent,'doing');
  const comment = await client.call('POST','tasks/' + finished + '/comments',{body:'บันทึกจากทีม'},201);
  await client.call('POST','tasks/' + active + '/comments',{body:'ตอบกลับข้ามงาน',parentId:comment.id},404);
  async function remove(id) {
    const {version} = (await client.state()).tasks.find(row => row.id === id);
    await client.call('DELETE','tasks/' + id,{version});
  }
  async function restore(id,expected = 200) {
    const {version,expiresAt} = (await client.state()).trash.find(row => row.id === id);
    assert.ok(Date.parse(expiresAt) > Date.now() + 29 * 86400000);
    await client.call('POST','tasks/' + id + '/restore',{version},expected);
  }
  await remove(active);
  assert.equal((await client.state()).tasks.find(row => row.id === parent).status,'doing');
  await remove(parent);
  assert.equal((await client.state()).trash.find(row => row.id === parent).deletedCount,2);
  await client.call('GET','tasks/' + finished,undefined,404);
  await restore(active,409);
  await restore(parent);
  assert.deepEqual((await client.state()).trash.map(row => row.id),[active]);
  assert.equal((await client.call('GET','tasks/' + finished)).comments[0].body,'บันทึกจากทีม');
  await restore(active);
  assert.equal((await client.state()).tasks.find(row => row.id === parent).status,'doing');
});

test('group invitations can be reused by multiple members, members cannot manage/delete and revocation applies immediately', async t => {
  const newClient = await fixture(t);
  const [owner, member, secondMember] = [newClient(),newClient(),newClient()];
  await owner.register('owner@example.test');
  const {id:memberId} = await member.register('member@example.test');
  await secondMember.register('second-member@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'กลุ่มทดสอบ',type:'group'},201);
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId,title:'งานทีม'},201);
  await member.call('GET','tasks/' + taskId,undefined,404);
  const {token} = await owner.call('POST','workspaces/' + workspaceId + '/invites');
  await member.call('POST','join',{token});
  await member.call('POST','join',{token},409);
  await secondMember.call('POST','join',{token});
  assert.ok((await secondMember.state()).workspaces.some(row => row.id === workspaceId));
  await secondMember.call('POST','join',{token:'invalid-token'},404);
  assert.equal((await member.state()).tasks.find(row => row.id === taskId).canDelete,false);
  const {id:sub} = await member.call('POST','tasks',{workspaceId,parentId:taskId,title:'งานย่อย',assigneeIds:[memberId]},201);
  await member.call('DELETE','tasks/' + sub,{version:1},403);
  await member.call('POST','workspaces/' + workspaceId + '/invites',{},403);
  await member.call('POST','tasks/' + sub + '/comments',{body:'ทำแล้ว'},201);
  await owner.call('POST','workspaces/' + workspaceId + '/remove-member',{userId:memberId});
  await member.call('POST','tasks/' + sub + '/comments',{body:'หลังออกจากกลุ่ม'},404);
  await member.call('GET','tasks/' + sub,undefined,404);
  assert.ok(!(await member.state()).workspaces.some(row => row.id === workspaceId));
  assert.deepEqual((await owner.state()).tasks.find(row => row.id === sub).assigneeIds,[]);
  const {id:org} = await owner.call('POST','workspaces',{name:'องค์กร',type:'organization'},201);
  await owner.call('POST','workspaces/' + org + '/invites',{},403);
});

test('renaming a task folder preserves links and deleting it leaves tasks in the combined list', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), other = newClient();
  const {id:userId} = await owner.register('task-folder-owner@example.test');
  await other.register('task-folder-other@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:folderId} = await owner.call('POST','task-folders',{name:'แผนงานเดิม'});
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId,folderId,title:'งานในโฟลเดอร์',assigneeIds:[userId]},201);
  const path = 'task-folders/' + folderId;
  await other.call('PATCH',path,{name:'เปลี่ยนโดยบัญชีอื่น'},404);
  await other.call('DELETE',path,undefined,404);

  await owner.call('PATCH',path,{name:'แผนงานใหม่'});
  const renamed = await owner.state();
  assert.deepEqual(renamed.taskFolders,[{id:folderId,name:'แผนงานใหม่'}]);
  assert.equal(renamed.taskFolderIds[taskId],folderId);
  await owner.call('DELETE',path);
  const after = await owner.state();
  assert.deepEqual(after.taskFolders,[]);
  assert.deepEqual(after.taskFolderIds,{});
  assert.deepEqual(after.tasks.find(task=>task.id===taskId),renamed.tasks.find(task=>task.id===taskId));
  await owner.call('PATCH','tasks/'+taskId+'/folder',{folderId},404);
});

test('deleting a subtask board column keeps its cards and their workflow status', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  await owner.register('board-column-owner@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:parentId} = await owner.call('POST','tasks',{workspaceId,title:'บอร์ดงานแม่'},201);
  const path = 'tasks/' + parentId + '/board';
  const parent = async () => (await owner.state()).tasks.find(task=>task.id===parentId);
  assert.deepEqual(taskBoardColumnIds((await parent()).board ?? {}),['todo','doing','done']);
  await owner.call('PATCH',path,{action:'add',title:'คอลัมน์จัดเอง'});
  const [column] = (await parent()).board.columns;
  const {id} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานที่ต้องเก็บ',boardColumn:column.id},201);
  const {id:existingId} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานในปลายทาง'},201);
  await owner.call('PATCH',path,{action:'delete',columnId:column.id},400);
  await owner.call('PATCH',path,{action:'delete',columnId:column.id,destinationId:column.id},400);
  await owner.call('PATCH',path,{action:'delete',columnId:column.id,destinationId:'todo'});

  const child = async () => (await owner.state()).tasks.find(task=>task.id===id);
  assert.deepEqual((await child()).boardPlacement,{column:'todo',rank:1});
  assert.deepEqual((await owner.state()).tasks.find(task=>task.id===existingId).boardPlacement,{column:'todo',rank:0});
  assert.equal((await child()).status,'todo');
  await owner.call('PATCH',path,{action:'delete',columnId:'todo',destinationId:'doing'});
  const remaining = taskBoardColumnIds((await parent()).board);
  assert.deepEqual(remaining,['doing','done']);
  assert.equal(taskBoardColumn(await child(),remaining),'doing');
  await owner.call('PATCH',path,{action:'place',columnId:'doing',taskId:id,confirmResponsibility:true});
  assert.equal((await child()).status,'todo');
  await owner.call('PATCH',path,{action:'delete',columnId:'done'});
  await owner.call('PATCH',path,{action:'delete',columnId:'doing'},400);
});

test('moving selected cards between subtask board columns keeps remaining cards and preserves the source column', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  const {id:ownerId} = await owner.register('board-move-owner@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:parentId} = await owner.call('POST','tasks',{workspaceId,title:'งานหลักของฉัน',assigneeIds:[ownerId]},201);
  const path = 'tasks/' + parentId + '/board';
  const parent = async () => (await owner.state()).tasks.find(task=>task.id===parentId);
  const card = async (id:string) => (await owner.state()).tasks.find(task=>task.id===id);

  await owner.call('PATCH',path,{action:'add',title:'คอลัมน์สำรอง'});
  const [custom] = (await parent()).board.columns;
  const {id:firstId} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานที่ 1',assigneeIds:[ownerId],boardColumn:custom.id},201);
  const {id:secondId} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานที่ 2',assigneeIds:[ownerId],boardColumn:custom.id},201);
  const {id:thirdId} = await owner.call('POST','tasks',{workspaceId,parentId,title:'งานที่ 3',assigneeIds:[ownerId],boardColumn:custom.id},201);

  await owner.call('PATCH',path,{action:'move',sourceColumnId:custom.id,columnId:'doing',taskIds:[]},400);
  await owner.call('PATCH',path,{action:'move',sourceColumnId:custom.id,columnId:custom.id,taskIds:[firstId]},400);
  await owner.call('PATCH',path,{action:'move',sourceColumnId:'todo',columnId:'doing',taskIds:[firstId]},409);

  await owner.call('PATCH',path,{action:'move',sourceColumnId:custom.id,columnId:'doing',taskIds:[secondId]});
  const columnsAfterPartial = taskBoardColumnIds((await parent()).board ?? {});
  assert.ok(columnsAfterPartial.includes(custom.id));
  assert.equal(taskBoardColumn(await card(secondId),columnsAfterPartial),'doing');
  assert.equal((await card(secondId)).status,'doing');
  assert.equal(taskBoardColumn(await card(firstId),columnsAfterPartial),custom.id);
  assert.equal(taskBoardColumn(await card(thirdId),columnsAfterPartial),custom.id);
  assert.equal((await card(firstId)).status,'todo');
  assert.equal((await card(thirdId)).status,'todo');

  await owner.call('PATCH',path,{action:'move',sourceColumnId:custom.id,columnId:'done',taskIds:[firstId,thirdId]});
  const columnsAfterAllMoved = taskBoardColumnIds((await parent()).board ?? {});
  assert.ok(columnsAfterAllMoved.includes(custom.id));
  assert.equal(taskBoardColumn(await card(firstId),columnsAfterAllMoved),'done');
  assert.equal(taskBoardColumn(await card(thirdId),columnsAfterAllMoved),'done');
  assert.equal((await card(firstId)).status,'done');
  assert.equal((await card(thirdId)).status,'done');
});

test('main board moves bypass workflow steps without modifying subtasks', async t => {
  const owner = (await fixture(t))();
  const {id:userId} = await owner.register('main-board-owner@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:rootId} = await owner.call('POST','tasks',{workspaceId,title:'หัวข้องานหลัก'},201);
  const {id:childId} = await owner.call('POST','tasks',{workspaceId,parentId:rootId,title:'งานย่อยที่ต้องคงเดิม'},201);
  const read = async (id:string) => (await owner.state()).tasks.find(task=>task.id===id);
  const child = await read(childId);
  const path = 'tasks/'+rootId+'/board-status';
  await owner.call('PATCH','tasks/'+childId+'/board-status',{version:child.version,status:'done'},404);
  await owner.call('PATCH','tasks/'+rootId,{version:(await read(rootId)).version,status:'done'},409);
  for (const status of ['done','review','rework','todo']) {
    await owner.call('PATCH',path,{version:(await read(rootId)).version,status,confirmResponsibility:true});
    const root = await read(rootId);
    assert.equal(root.status,status);
    assert.deepEqual(root.assigneeIds,[userId]);
    assert.deepEqual(await read(childId),child);
  }
});

test('subtasks can move directly to any board column without a workflow decision', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  const {id:userId} = await owner.register('direct-board-owner@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:parentId} = await owner.call('POST','tasks',{workspaceId,title:'บอร์ดอิสระ'},201);
  const {id} = await owner.call('POST','tasks',{workspaceId,parentId,title:'ลองย้ายข้ามขั้น'},201);
  const path = 'tasks/' + parentId + '/board';
  const read = async () => (await owner.state()).tasks.find(task=>task.id===id);
  await owner.call('PATCH','tasks/'+id,{version:1,status:'done'},409);
  const move = {action:'place',taskId:id,sourceColumnId:'todo',columnId:'done'};
  await owner.call('PATCH',path,move,409);
  assert.equal((await read()).status,'todo');
  assert.deepEqual((await read()).assigneeIds,[]);
  await owner.call('PATCH',path,{...move,confirmResponsibility:true});
  let card = await read();
  assert.equal(card.status,'done');
  assert.deepEqual(card.boardPlacement,{column:'done',rank:0});
  assert.deepEqual(card.assigneeIds,[userId]);
  await owner.call('PATCH',path,{action:'add',title:'เก็บไว้อ่าน'});
  const parent = (await owner.state()).tasks.find(task=>task.id===parentId);
  const [custom] = parent.board.columns;
  await owner.call('PATCH',path,{action:'place',taskId:id,sourceColumnId:'done',columnId:custom.id});
  card = await read();
  assert.equal(card.status,'done');
  assert.equal(card.boardPlacement.column,custom.id);
  await owner.call('PATCH',path,{action:'place',taskId:id,sourceColumnId:custom.id,columnId:'doing'});
  card = await read();
  assert.equal(card.status,'doing');
  assert.deepEqual(card.boardPlacement,{column:'doing',rank:0});
  assert.deepEqual(card.assigneeIds,[userId]);
});

test('board moves add the signed-in mover once and preserve existing assignees', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), member = newClient();
  const {id:ownerId} = await owner.register('board-owner@example.test');
  const {id:memberId} = await member.register('board-member@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีมบอร์ด',type:'group'},201);
  const {token} = await owner.call('POST','workspaces/' + workspaceId + '/invites');
  await member.call('POST','join',{token});
  const {id} = await owner.call('POST','tasks',{workspaceId,title:'งานบนบอร์ด',workflow:'easy',assigneeIds:[ownerId]},201);
  const path = 'tasks/' + id;
  const read = async () => (await owner.state()).tasks.find(task => task.id === id);

  await member.call('PATCH',path,{status:'done',version:1,boardMove:true},409);
  await member.call('PATCH',path,{status:'todo',version:1,boardMove:true});
  assert.deepEqual((await read()).assigneeIds,[ownerId]);

  await member.call('PATCH',path,{status:'doing',version:1,boardMove:true,confirmResponsibility:true});
  const moved = await read();
  assert.equal(moved.status,'doing');
  assert.deepEqual([...moved.assigneeIds].sort(),[ownerId,memberId].sort());
  await member.call('PATCH',path,{status:'done',version:moved.version,boardMove:true});
  assert.deepEqual([...(await read()).assigneeIds].sort(),[ownerId,memberId].sort());
});

test('demo visitors are isolated and account preferences survive a fresh login', async t => {
  const createClient = await fixture(t);
  const first = createClient(), second = createClient();
  await first.call('GET','state',undefined,401);
  await first.call('POST','demo');
  await second.call('POST','demo');
  const a = await first.state(), b = await second.state();
  assert.ok(a.user.demo);
  assert.equal(a.user.accent,'blue');
  assert.equal(a.user.mode,'light');
  assert.ok(a.tasks.length > 4);
  assert.deepEqual(a.workspaces.map(row => row.type),['group','personal']);
  assert.ok(!a.people.some(p => b.people.find(s => s.id === p.id)));
  await second.call('GET','tasks/' + a.tasks[0].id,undefined,404);
  await first.call('POST','workspaces/' + a.workspaces[0].id + '/invites',{},403);
  await first.register('theme@example.test');
  assert.deepEqual((await first.state()).tasks,[]);
  const {user} = await first.state();
  assert.equal(user.accent,'blue');
  assert.equal(user.mode,'light');
  await first.call('PATCH','settings',{accent:'green',mode:'dark'});
  await first.call('POST','logout');
  await first.call('GET','state',undefined,401);
  await second.call('POST','login',{email:'theme@example.test',password:'incorrect'},401);
  await second.call('POST','login',{email:'THEME@example.test',password:'test-pass-1234'});
  assert.equal((await second.state()).user.mode,'dark');
  assert.equal((await second.state()).user.accent,'green');
});

test('field undo compares current versions, preserves other fields, and records the source event', async t => {
  const client = (await fixture(t))();
  await client.register('history@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const {id} = await client.call('POST','tasks',{workspaceId,title:'ชื่อเดิม'},201);
  const path = 'tasks/' + id;
  const task = async () => (await client.state()).tasks.find(row => row.id === id);
  const edit = async fields => client.call('PATCH',path,{version:(await task()).version,...fields});
  await edit({title:'ชื่อปัจจุบัน',description:'เก็บไว้',blocked:true});
  const {history} = await client.call('GET',path);
  const event = history[0];
  assert.deepEqual(history[1].changes,[]);
  assert.equal(event.changes.length,3);
  assert.ok(event.changes.every(row => row.canUndo));
  await edit({priority:'high'});
  await client.call('POST',path + '/undo',{historyId:event.id,field:'title',version:2},409);
  const undo = async (historyId,field,expected=200) => client.call('POST',path+'/undo',{version:(await task()).version,historyId,field},expected);
  await undo(event.id,'title');
  assert.equal((await task()).title,'ชื่อเดิม');
  assert.equal((await task()).description,'เก็บไว้');
  assert.equal((await task()).priority,'high');
  const latest = (await client.call('GET',path)).history[0];
  assert.equal(latest.changes[0].undoOf,event.id);
  assert.ok(latest.body.includes('ย้อนคืน'));
  await edit({title:'ชื่อปัจจุบัน'});
  await undo(event.id,'title',409);
  await undo(event.id,'blocked');
  assert.equal((await task()).blocked,false);
  await edit({startDate:'2030-07-05',dueDate:'2030-07-14'});
  await edit({startDate:'2030-07-01'});
  const dateEvent = (await client.call('GET',path)).history[0];
  await edit({dueDate:'2030-07-02'});
  await undo(dateEvent.id,'startDate',409);
});

test('rich task descriptions stay searchable and restore formatting with field undo', async t => {
  const client = (await fixture(t))();
  await client.register('rich-description@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const description = 'แผน & งาน\nรายการแรก\nรายการที่สอง\nลิงก์';
  const {id} = await client.call('POST','tasks',{workspaceId,title:'รายละเอียดงาน',description},201);
  const path = 'tasks/' + id;
  const task = async () => (await client.state()).tasks.find(row => row.id === id);
  const edit = async fields => client.call('PATCH',path,{version:(await task()).version,...fields});
  const latest = async () => (await client.call('GET',path)).history[0];
  const undo = async historyId => client.call('POST',path+'/undo',{version:(await task()).version,historyId,field:'description'});

  const html = '<h2>แผน &amp; งาน</h2><ul><li>รายการแรก</li><li>รายการที่สอง</li></ul>' +
    '<p><a href="https://example.test/" target="_blank" rel="noopener noreferrer">ลิงก์</a></p>';
  await edit({descriptionHtml:'<h2 style="color:red">แผน &amp; งาน</h2><ul><li>รายการแรก</li><li>รายการที่สอง</li></ul>' +
    '<p><a href="https://example.test/" class="discard">ลิงก์</a><img src="https://example.test/photo.png"></p>'});
  assert.equal((await task()).description,description);
  assert.equal((await task()).descriptionHtml,html);
  const formatted = await latest();
  assert.equal(formatted.changes.length,1);
  assert.equal(formatted.changes[0].before,description);
  assert.equal(formatted.changes[0].after,description);
  assert.equal(formatted.changes[0].afterHtml,html);
  await undo(formatted.id);
  assert.equal((await task()).descriptionHtml,null);

  await edit({descriptionHtml:html});
  await edit({description});
  const plain = await latest();
  assert.equal(plain.changes[0].beforeHtml,html);
  assert.equal((await task()).descriptionHtml,null);
  await undo(plain.id);
  assert.equal((await task()).descriptionHtml,html);

  await edit({descriptionHtml:'<h5 style="text-align:center;position:fixed">หัวข้อ</h5>' +
    '<div data-callout="warning"><p><span style="color:#164fa0;font-size:99px">เตือน</span> ' +
    '<mark data-color="#fff0a3" style="background-color:#fff0a3">หมายเหตุ</mark></p></div>' +
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><div><p>ทำแล้ว</p></div></li></ul>' +
    '<table><tbody><tr><th colspan="2" rowspan="999">หัวตาราง</th></tr><tr><td>ข้อมูล</td><td>ค่า</td></tr></tbody></table>' +
    '<pre><code class="language-json extra">{"ok":true}</code></pre><hr>'});
  const rich = await task();
  assert.equal(rich.description,'หัวข้อ\nเตือน หมายเหตุ\nทำแล้ว\nหัวตาราง\nข้อมูล\nค่า\n{"ok":true}');
  assert.match(rich.descriptionHtml,/<h5 style="text-align:center">/);
  assert.match(rich.descriptionHtml,/<div data-callout="warning">/);
  assert.match(rich.descriptionHtml,/<mark data-color="#fff0a3" style="background-color:#fff0a3">/);
  assert.match(rich.descriptionHtml,/<li data-type="taskItem" data-checked="true">/);
  assert.match(rich.descriptionHtml,/<th colspan="2">หัวตาราง<\/th>/);
  assert.match(rich.descriptionHtml,/<code class="language-json">/);
  assert.doesNotMatch(rich.descriptionHtml,/position:|font-size:|rowspan|extra/);
  const structures = await latest();
  await edit({descriptionHtml:'<hr><table><tbody><tr><td></td></tr></tbody></table>'});
  assert.equal((await task()).description,'');
  assert.match((await task()).descriptionHtml,/<hr\s*\/>/);
  const emptyText = await latest();
  await undo(emptyText.id);
  assert.equal((await task()).descriptionHtml,rich.descriptionHtml);
  assert.ok(structures.changes[0].afterHtml);
});

test('rich task comments keep formatted replies and legacy plain text', async t => {
  const client = (await fixture(t))();
  await client.register('rich-comment@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const {id} = await client.call('POST','tasks',{workspaceId,title:'งานที่มีความคิดเห็น'},201);
  const path = 'tasks/' + id;
  const legacy = await client.call('POST',path+'/comments',{body:'ข้อความเดิม <b>ตรงตัว</b>'},201);
  await client.call('POST',path+'/comments',{parentId:legacy.id,bodyHtml:'<p style="position:fixed"><strong>คำตอบ</strong></p><ul><li>รายการ</li></ul>'},201);
  await client.call('POST',path+'/comments',{bodyHtml:'<p><br></p>'},400);
  const {comments} = await client.call('GET',path);
  assert.equal(comments[0].body,'ข้อความเดิม <b>ตรงตัว</b>');
  assert.equal(comments[0].bodyHtml,undefined);
  assert.equal(comments[1].parentId,legacy.id);
  assert.equal(comments[1].body,'คำตอบ\nรายการ');
  assert.equal(comments[1].bodyHtml,'<p><strong>คำตอบ</strong></p><ul><li>รายการ</li></ul>');
});

test('comment mentions use current workspace membership and notify once with a link to the reply', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient(), outsider = createClient();
  await owner.register('mention-author@example.test');
  const {id:memberId} = await member.call('POST','register',{
    name:'ทีม & ทดสอบ',email:'mention-member@example.test',password:'test-pass-1234',
  });
  const {id:outsiderId} = await outsider.register('mention-outsider@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทีมกล่าวถึง',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  await member.call('POST','join',{token});
  const {id:taskId} = await owner.call('POST','tasks',{workspaceId,title:'งานสำหรับแท็กเพื่อน'},201);
  const path = 'tasks/'+taskId;
  const comments = path+'/comments';
  const tag = (id:string, label:string) => `<span data-mention-id="${id}">${label}</span>`;
  const {id:parentId} = await member.call('POST',comments,{body:'ช่วยตรวจให้หน่อย'},201);

  const {id} = await owner.call('POST',comments,{
    parentId,bodyHtml:`<p>${tag(memberId,'ชื่อปลอม')} ${tag(outsiderId,'@คนนอก')} และ ${tag(memberId,'<strong>ซ้ำ</strong>')}</p>`,
  },201);
  const [notice] = (await member.call('GET','notifications')).items;
  assert.deepEqual([notice.kind,notice.taskId,notice.commentId,notice.alreadyRead],['mention',taskId,id,false]);
  assert.equal((await member.call('GET','notifications')).items.length,1);
  assert.deepEqual((await outsider.call('GET','notifications')).items,[]);
  const {comments:[,reply]} = await member.call('GET',path);
  assert.equal(reply.body,'@ทีม & ทดสอบ @คนนอก และ @ทีม & ทดสอบ');
  assert.equal(reply.bodyHtml,`<p>${tag(memberId,'@ทีม &amp; ทดสอบ')} <span>@คนนอก</span> และ ${tag(memberId,'@ทีม &amp; ทดสอบ')}</p>`);

  await owner.call('POST',comments,{body:'ข้อความธรรมดา @ทีม & ทดสอบ'},201);
  assert.equal((await member.call('GET','notifications')).items.length,1);
  await member.call('PATCH','notifications',{preference:'comments',enabled:false});
  const {id:muted} = await owner.call('POST',comments,{bodyHtml:`<p>${tag(memberId,'@ทีม &amp; ทดสอบ')}</p>`},201);
  await member.call('PATCH','notifications',{preference:'comments',enabled:true});
  assert.ok(!(await member.call('GET','notifications')).items.some(item => item.commentId === muted));

  await owner.call('POST',`workspaces/${workspaceId}/remove-member`,{userId:memberId});
  const {id:late} = await owner.call('POST',comments,{bodyHtml:`<p>${tag(memberId,'@สมาชิกเก่า')}</p>`},201);
  assert.equal((await owner.call('GET',path)).comments.find(item => item.id === late).bodyHtml,'<p><span>@สมาชิกเก่า</span></p>');
  assert.deepEqual((await member.call('GET','notifications')).items,[]);
  assert.equal(await rows(owner.store,'task_notifications').countDocuments({commentId:late}),0);
});

test('due reminders respect the account, membership, active status and current date after a reschedule', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), member = newClient();
  await owner.register('notify-owner@example.test');
  const {id:memberId} = await member.register('notify-member@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'การแจ้งเตือน',type:'group'},201);
  const {token} = await owner.call('POST','workspaces/' + workspaceId + '/invites');
  await member.call('POST','join',{token});
  const now = Date.now();
  const date = days => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now+days*86400000));
  async function create(title,days,status='todo') {
    const {id} = await owner.call('POST','tasks',{workspaceId,title,dueDate:date(days),assigneeIds:[memberId]},201);
    await member.acceptCollaboration(id,'responsible');
    await owner.advance(id,status);
    return id;
  }
  const late = await create('เลยกำหนด',-1), next = await create('ใกล้ส่ง',2);
  await create('กำหนดเดือนหน้า',30);
  await create('เสร็จแล้ว',1,'done');
  const reminders = () => member.call('GET','reminders');
  assert.deepEqual((await reminders()).items.map(row => [row.taskId,row.kind,row.alreadyRead]),[[late,'overdue',false],[next,'upcoming',false]]);
  assert.deepEqual((await owner.call('GET','reminders')).items,[]);
  await member.call('PATCH','reminders',{taskId:next});
  assert.equal((await reminders()).items[1].alreadyRead,true);
  await member.call('PATCH','reminders',{enabled:false});
  assert.deepEqual(await reminders(),{enabled:false,items:[]});
  await member.call('PATCH','reminders',{enabled:true});
  await owner.call('PATCH','tasks/'+next,{version:(await owner.state()).tasks.find(task=>task.id===next).version,dueDate:date(1)});
  assert.equal((await reminders()).items[1].alreadyRead,false);
  await member.call('PATCH','reminders',{readAll:true});
  assert.ok((await reminders()).items.every(row => row.alreadyRead));
  await owner.call('POST','workspaces/'+workspaceId+'/remove-member',{userId:memberId});
  assert.deepEqual((await reminders()).items,[]);
});

test('the notification inbox tracks task activity, read state, and preferences per account', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient(), unrelated = createClient();
  await owner.register('inbox-owner@example.test');
  const {id:memberId} = await member.register('inbox-assignee@example.test');
  await unrelated.register('inbox-unrelated@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ทดสอบกล่องแจ้งเตือน',type:'group'},201);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`);
  await member.call('POST','join',{token});
  const {id:parentId} = await owner.call('POST','tasks',{title:'งานหลัก',workspaceId,workflow:'easy'},201);
  const {id} = await owner.call('POST','tasks',{title:'งานย่อย',workspaceId,parentId,assigneeIds:[memberId],dueDate:'2020-01-01'},201);
  await member.acceptCollaboration(id,'responsible');
  const path = 'tasks/'+id;
  const inbox = (client = member) => client.call('GET','notifications');
  const update = (body: object) => member.call('PATCH','notifications',body);
  const changeTask = async (fields: object) => owner.call('PATCH',path,{
    ...fields, version:(await owner.state()).tasks.find(task => task.id === id).version,
  });
  const {items:[due,assignment]} = await inbox();
  assert.equal(due.kind,'overdue');
  assert.deepEqual([assignment.kind,assignment.taskId,assignment.workspaceName,assignment.alreadyRead],
    ['assigned',id,'ทดสอบกล่องแจ้งเตือน',false]);
  assert.equal(assignment.userId,undefined);
  assert.deepEqual((await inbox(owner)).items,[]);
  assert.deepEqual((await unrelated.call('PATCH','notifications',{id:assignment.id,read:true})).items,[]);
  assert.equal((await inbox()).items[1].alreadyRead,false);

  await update({id:due.id,read:true});
  assert.equal((await member.call('GET','reminders')).items[0].alreadyRead,true);
  await update({id:due.id,read:false});
  assert.equal((await member.call('GET','reminders')).items[0].alreadyRead,false);
  await changeTask({assigneeIds:[memberId],status:'doing',dueDate:'2020-01-02'});
  const changed = (await inbox()).items.find(item => item.kind === 'changed');
  assert.deepEqual(changed.status,{from:'todo',to:'doing'});
  assert.deepEqual(changed.deadline,{from:'2020-01-01',to:'2020-01-02'});
  assert.ok((await member.call('GET',path)).history.some(event => event.id === changed.historyId));
  assert.equal((await inbox()).items.filter(item => item.kind === 'assigned').length,1);
  await owner.call('PATCH',`tasks/${parentId}/board`,{action:'place',taskId:id,columnId:'done',confirmResponsibility:true});
  assert.ok((await inbox()).items.some(item => item.kind === 'changed' && item.status?.to === 'done'));

  const {id:commentId} = await owner.call('POST',path+'/comments',{bodyHtml:'<p><strong>ความคิดเห็น</strong></p>'},201);
  assert.ok((await inbox()).items.some(item => item.kind === 'comment' && item.commentId === commentId));
  const {id:responseId} = await member.call('POST',path+'/comments',{parentId:commentId,body:'ตอบกลับ'},201);
  const [reply] = (await inbox(owner)).items;
  assert.deepEqual([reply.kind,reply.commentId],['reply',responseId]);
  assert.ok(!(await inbox()).items.some(item => item.commentId === responseId));
  await update({preference:'comments',enabled:false});
  assert.deepEqual((await inbox()).preferences,{due:true,assignments:true,comments:false,changes:true});
  const muted = await owner.call('POST',path+'/comments',{body:'ระหว่างปิดการแจ้งเตือน'},201);
  await update({preference:'comments',enabled:true});
  assert.ok(!(await inbox()).items.some(item => item.commentId === muted.id));
  assert.ok((await update({readAll:true})).items.every(item => item.alreadyRead));
  await update({id:assignment.id,read:false});
  assert.deepEqual((await inbox()).items.filter(item => !item.alreadyRead).map(item => item.id),[assignment.id]);

  await update({preference:'assignments',enabled:false});
  const {id:secondTask} = await owner.call('POST','tasks',{title:'งานอีกชิ้น',workspaceId},201);
  await owner.call('PATCH','tasks/'+secondTask,{version:1,assigneeIds:[memberId]});
  await member.acceptCollaboration(secondTask,'responsible');
  const secondVersion = (await owner.state()).tasks.find(task=>task.id===secondTask).version;
  await owner.call('PATCH','tasks/'+secondTask,{version:secondVersion,dueDate:'2099-01-01'});
  const updates = (await inbox()).items.filter(item => item.taskId === secondTask);
  assert.deepEqual(updates.map(item => item.kind),['changed']);
  assert.deepEqual(updates[0].deadline,{from:'',to:'2099-01-01'});

  await owner.call('POST',`workspaces/${workspaceId}/remove-member`,{userId:memberId});
  assert.deepEqual((await inbox()).items,[]);
});

test('reply notifications from inherited task shares disappear when the share is revoked', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), guest = createClient();
  await owner.register('inbox-share-owner@example.test');
  const {id:guestId} = await guest.register('inbox-share-guest@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:root} = await owner.call('POST','tasks',{workspaceId,title:'งานที่แชร์'},201);
  const {id:child} = await owner.call('POST','tasks',{workspaceId,parentId:root,title:'งานย่อยที่แชร์'},201);
  const shares = `tasks/${root}/shares`;
  await owner.call('POST',shares,{delivery:'account',recipientId:guestId,role:'edit'});
  const [invite] = (await guest.state()).taskInvites;
  await guest.call('POST','task-shares/accept',{inviteId:invite.id});
  const comments = `tasks/${child}/comments`;
  const {id:parentId} = await guest.call('POST',comments,{body:'คำถามของผู้ร่วมงาน'},201);
  const {id:replyId} = await owner.call('POST',comments,{parentId,body:'คำตอบ'},201);
  const [reply] = (await guest.call('GET','notifications')).items;
  assert.deepEqual([reply.kind,reply.commentId,reply.taskId,reply.workspaceName],['reply',replyId,child,undefined]);
  const {shares:[share]} = await owner.call('GET',shares);
  await owner.call('DELETE',`${shares}/${share.id}`);
  assert.deepEqual((await guest.call('GET','notifications')).items,[]);
});

test('a deep subtree propagates mixed results, moves projects, and restores by deletion batch', async t => {
  const store = await testStore(t);
  const owner = 'owner';
  await rows(store,'users').insertOne({_id:owner,id:owner,name:'เจ้าของ'});
  const workspaceId = await atomic(store,s => createWorkspace(s,owner,{name:'พื้นที่ทดสอบ',type:'personal'}));
  const projectId = await atomic(store,s => createProject(s,owner,{workspaceId,name:'งานของทีม'}));
  const depth = 1200;
  const collection = rows(store,'tasks');
  const chain = Array.from({length:depth},(_,i) => ({
    _id:String(i),id:String(i),workspaceId,seq:i,projectId:null,parentId:i ? String(i-1) : null,
    creatorId:owner,title:'งานหลายระดับ',description:'',status:'todo',manualStatus:'todo',blocked:0,
    priority:'normal',startDate:'',dueDate:'',workflow:'normal',requiresTest:0,version:1,deletedBatch:null,
    deletedRoot:null,expiresAt:null,deletedAt:null
  }));
  await collection.insertMany(chain);
  const root = (deleted = false) => getTask(store,owner,'0',deleted);
  const nested = () => getTask(store,owner,'1');
  const leafId = String(depth-1);
  for (const [step,status] of ['rework','doing','review','done'].entries()) {
    await atomic(store,s => editTask(s,owner,leafId,{version:step+1,status}));
  }
  assert.equal((await nested()).status,'done');
  const sibling = await atomic(store,async s => {
    const id = await createTask(s,owner,{workspaceId,parentId:String(depth-2),title:'งานยกเลิก'});
    await editTask(s,owner,id,{version:1,status:'cancelled'});
    return id;
  });
  assert.equal((await nested()).status,'mixed');
  const version = (await root()).version;
  await atomic(store,s => editTask(s,owner,'0',{version,projectId}));
  assert.equal(await collection.countDocuments({projectId}),depth+1);

  const siblingVersion = (await getTask(store,owner,sibling)).version;
  await atomic(store,s => deleteTask(s,owner,sibling,siblingVersion));
  const rootVersion = (await root()).version;
  await atomic(store,s => deleteTask(s,owner,'0',rootVersion));
  assert.equal(await collection.countDocuments({deletedBatch:null}),0);
  const trashVersion = (await root(true)).version;
  await atomic(store,s => restoreTask(s,owner,'0',trashVersion));
  assert.equal(await collection.countDocuments({deletedBatch:null}),depth);
  assert.equal((await nested()).status,'done');
  const deletedSibling = await getTask(store,owner,sibling,true);
  await atomic(store,s => restoreTask(s,owner,sibling,deletedSibling.version));
  assert.equal(await collection.countDocuments({deletedBatch:null}),depth+1);
  assert.equal((await nested()).status,'mixed');
  assert.equal((await root()).status,'todo');
});

test('project defaults are prospective and a task hierarchy shares one plan', async t => {
  const client = (await fixture(t))();
  await client.register('plans@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const {id:projectId} = await client.call('POST','projects',{workspaceId,name:'ระบบใหม่',workflow:'hard'},201);
  const create = async (fields={}) => (await client.call('POST','tasks',{workspaceId,projectId,title:'งานใหม่',...fields},201)).id;
  const find = async id => (await client.state()).tasks.find(row => row.id===id);
  const change = async (id,fields,code=200) => client.call('PATCH','tasks/'+id,{version:(await find(id)).version,...fields},code);
  const root = await create();
  const child = await create({parentId:root});
  const grandchild = await create({parentId:child});
  assert.equal((await find(grandchild)).workflow,'hard');
  assert.equal((await find(grandchild)).requiresTest,true);
  await client.call('PATCH','projects/'+projectId,{workflow:'easy'});
  assert.equal((await find(await create())).workflow,'easy');
  const override = await create({workflow:'hard',requiresTest:false});
  assert.equal((await find(override)).workflow,'hard');
  assert.equal((await find(override)).requiresTest,false);
  await client.advance(override,'review');
  await change(override,{status:'testing'},409);
  await change(override,{status:'done'},409);
  await change(override,{status:'approval'});
  await change(override,{status:'done'});
  assert.equal((await find(root)).workflow,'hard');
  await client.call('POST','tasks',{workspaceId,parentId:root,title:'เปลี่ยนแผน',workflow:'easy'},400);
  await client.call('POST','tasks',{workspaceId,title:'ข้ามคิว',status:'doing',demoSeed:true},400);
  await client.call('POST','tasks',{workspaceId,title:'ทดสอบ',workflow:'easy',requiresTest:true},400);
  await change(child,{workflow:'normal'},409);
  await change(root,{workflow:'normal',requiresTest:true});
  assert.equal((await find(grandchild)).workflow,'normal');
  assert.equal((await find(grandchild)).requiresTest,true);
  assert.equal((await find(child)).canEditWorkflow,false);
  await change(root,{status:'done'},409);
  await change(grandchild,{status:'doing'},409);
  await change(grandchild,{status:'rework'});
  assert.equal((await find(root)).canEditWorkflow,false);
  await change(root,{workflow:'easy'},409);
  await change(grandchild,{status:'doing'});
  await change(grandchild,{status:'review'});
  await change(grandchild,{status:'done'},409);
  await change(grandchild,{status:'testing'});
  await change(grandchild,{status:'rework',reviewPart:'แบบฟอร์ม',reviewNote:'กรุณาแสดงวันหมดอายุ'});
  await client.advance(grandchild,'done');
  assert.equal((await find(child)).status,'done');
  assert.equal((await find(root)).status,'todo');
  const easy = await create();
  await change(easy,{status:'review'},409);
  await change(easy,{status:'doing'});
  await change(easy,{status:'done'});
});

test('hard workflow protects testing and approval, retains precise review history and clears feedback on reopening', async t => {
  const createClient = await fixture(t), owner=createClient(), editor=createClient();
  await owner.register('approver@example.test');
  const {id:editorId} = await editor.register('reviewer@example.test');
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'ฝ่ายตรวจ',type:'group'},201);
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'บริการ',workflow:'hard'},201);
  const {token} = await owner.call('POST','workspaces/'+workspaceId+'/invites');
  await editor.call('POST','join',{token});
  await editor.call('PATCH','projects/'+projectId,{workflow:'easy'},403);
  await owner.call('PATCH','projects/'+projectId+'/members',{action:'add',userId:editorId});
  await editor.acceptCollaboration(projectId,'member');
  const {id} = await owner.call('POST','tasks',{workspaceId,projectId,title:'ตรวจงาน',assigneeIds:[editorId],dueDate:'2020-01-01'},201);
  await editor.acceptCollaboration(id,'responsible');
  const path = 'tasks/'+id;
  const find = async c => (await c.state()).tasks.find(task => task.id===id);
  const patch = async (c,fields,code=200) => c.call('PATCH',path,{version:(await find(c)).version,...fields},code);
  assert.equal((await find(editor)).canApprove,false);
  assert.equal((await find(editor)).canEditWorkflow,false);
  await patch(editor,{workflow:'easy'},403);
  await patch(editor,{status:'doing'});
  await patch(owner,{requiresTest:false},409);
  await patch(editor,{status:'review'});
  await patch(editor,{status:'approval'},409);
  await patch(editor,{status:'rework',reviewPart:'   ',reviewNote:'ลองใหม่'},400);
  await patch(editor,{status:'rework',reviewPart:'ขั้นตอนจ่ายเงิน',reviewNote:'ทดสอบรอบใหม่เมื่อข้อมูลบัตรไม่ครบ'});
  const {reviewFeedback} = await editor.call('GET',path);
  assert.equal(reviewFeedback.stage,'review');
  assert.equal(reviewFeedback.part,'ขั้นตอนจ่ายเงิน');
  assert.equal(reviewFeedback.authorName,'สมาชิก');
  assert.ok(reviewFeedback.createdAt);
  assert.equal((await editor.call('GET','reminders')).items[0].taskId,id);
  await editor.advance(id,'testing');
  assert.equal((await editor.call('GET','reminders')).items[0].taskId,id);
  await patch(editor,{status:'approval'});
  assert.equal((await editor.call('GET','reminders')).items[0].taskId,id);
  await patch(editor,{status:'done',canApprove:true},403);
  await patch(editor,{status:'rework',reviewPart:'สรุปยอด',reviewNote:'ตรวจยอดรวม'},403);
  await patch(owner,{status:'rework',reviewPart:'สรุปยอด',reviewNote:'ตรวจยอดรวม'});
  assert.equal((await editor.call('GET',path)).reviewFeedback.stage,'approval');
  await editor.advance(id,'approval');
  const stale = (await find(owner)).version;
  await patch(owner,{status:'done'});
  await owner.call('PATCH',path,{status:'todo',version:stale},409);
  await patch(editor,{status:'todo'});
  const reopened = await editor.call('GET',path);
  assert.equal(reopened.reviewFeedback,null);
  assert.deepEqual(reopened.history.filter(event => event.reviewFeedback).map(event=>event.reviewFeedback.stage),['approval','review']);
  await owner.call('POST','workspaces/'+workspaceId+'/remove-member',{userId:editorId});
  await editor.call('GET',path,undefined,404);
});

test('an existing SQLite file gains default plans on tasks and projects without changing status or history', t => {
  const dir = mkdtempSync(join(tmpdir(),'meteam-workflow-'));
  const file = join(dir,'legacy.sqlite');
  t.after(() => {
    for (const suffix of ['','-shm','-wal']) rmSync(file+suffix,{force:true});
    rmdirSync(dir);
  });
  const old = openDatabase(file);
  const projectId = 'legacy-project', taskId = 'legacy-task';
  old.exec(`
    INSERT INTO users(id,name) VALUES('owner','เจ้าของ');
    INSERT INTO workspaces(id,name,type) VALUES('legacy-workspace','ที่มีอยู่','personal');
    INSERT INTO members(workspaceId,userId,role) VALUES('legacy-workspace','owner','owner');
    INSERT INTO projects(id,workspaceId,name,color) VALUES('legacy-project','legacy-workspace','เดิม','green');
    INSERT INTO tasks(id,workspaceId,projectId,creatorId,title,description,status,manualStatus,blocked,priority,startDate,dueDate,version)
      VALUES('legacy-task','legacy-workspace','legacy-project','owner','งานเดิม','','review','review',0,'normal','','',3);
    INSERT INTO history(id,taskId,authorId,body,createdAt) VALUES('legacy-event','legacy-task','owner','สร้างงาน','2026-01-01');
  `);
  for (const table of ['projects','tasks']) old.exec(`ALTER TABLE ${table} DROP COLUMN workflow; ALTER TABLE ${table} DROP COLUMN requiresTest;`);
  old.exec('DROP TABLE task_transitions');
  old.close();
  for (let pass=0; pass<2; pass++) {
    const db = openDatabase(file);
    assert.deepEqual({...db.prepare('SELECT workflow,requiresTest FROM projects WHERE id=?').get(projectId)},{workflow:'normal',requiresTest:0});
    assert.deepEqual({...db.prepare('SELECT workflow,requiresTest,status,version FROM tasks WHERE id=?').get(taskId)},
      {workflow:'normal',requiresTest:0,status:'review',version:3});
    assert.equal(db.prepare('SELECT count(*) AS n FROM history WHERE taskId=?').get(taskId).n,1);
    db.close();
  }
});
