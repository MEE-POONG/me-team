import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

async function fixture(t:TestContext) {
  const store = await testStore(t);
  const bytes = Buffer.from('image fixture');
  const service:ImageService = {
    async readImage() { return {bytes,mimeType:'image/png'}; },
    async uploadImage() { throw new Error('Unexpected upload'); },
    async deleteImage() {},
  };
  const server = makeServer(store,service,()=>null);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  function client() {
    let cookie = '';
    async function request(method:string,path:string,body?:unknown,headers?:Record<string,string>) {
      const response = await fetch(`${origin}/api/${path}`,{
        method,headers:{'Content-Type':'application/json',Cookie:cookie,...headers},body:body === undefined ? undefined : JSON.stringify(body),
      });
      const session = response.headers.get('set-cookie');
      if (session) cookie = session.split(';')[0];
      return response;
    }
    async function call(method:string,path:string,body?:unknown,expected = 200) {
      const response = await request(method,path,body);
      const result = await response.json();
      assert.equal(response.status,expected,`${method} ${path}: ${JSON.stringify(result)}`);
      return result;
    }
    return {call,request,state:()=>call('GET','state'),register:(email:string)=>call('POST','register',{
      name:email,email,password:'project-share-fixture-password',
    })};
  }
  const image = {resourceId:'fixture-image',mimeType:'image/png',size:bytes.length};
  return {store,client,image,bytes};
}

const tokenFrom = (link:string) => new URLSearchParams(link.split('#')[1]).get('project-invite');

test('project share opens complete in-scope task details for its bound account and revokes access',async t => {
  const {store,client,image,bytes} = await fixture(t);
  const owner = client(), guest = client(), stranger = client();
  const email = 'project-reader@example.test';
  await owner.register('project-sharer@example.test');
  await guest.register(email);
  await stranger.register('project-stranger@example.test');
  const {id:workspaceId} = (await owner.state()).workspaces[0];
  const {id:projectId} = await owner.call('POST','projects',{workspaceId,name:'Shared project'},201);
  const {id:otherId} = await owner.call('POST','projects',{workspaceId,name:'Unshared project'},201);
  const sharesPath = `projects/${projectId}/shares`;
  const sharedBoard = `state?view=summary&sharedProjectId=${projectId}`;
  const sharedOverview = 'state?view=summary&sharedOverview=1';
  const create = (title:string, project = projectId, parentId?:string) => owner.call('POST','tasks',{
    workspaceId,projectId:project,parentId,title,descriptionHtml:`<p>Details for <strong>${title}</strong></p>`,
  },201);
  const {id:taskId} = await create('Visible');
  const {id:childId} = await create('Visible child',projectId,taskId);
  const {id:deletedId} = await create('Trashed');
  const {id:otherTask} = await create('Unshared task',otherId);
  await owner.call('DELETE',`tasks/${deletedId}`,{version:1});
  const {id:commentId} = await owner.call('POST',`tasks/${taskId}/comments`,{body:'Visible comment'},201);
  await rows(store,'projects').updateOne({_id:projectId},{$set:{image}});
  await rows(store,'comments').updateOne({_id:commentId},{$set:{imageName:'attachment.png'}});
  await rows(store,'comment_images').insertOne({_id:commentId,taskId,...image});

  const ownerState = await owner.state();
  assert.equal(ownerState.projects.find(project=>project.id === projectId).canShare,true);
  await guest.call('GET',sharedBoard,undefined,404);
  await owner.call('GET',sharedBoard,undefined,404);
  await guest.call('GET',`tasks/${taskId}`,undefined,404);
  await guest.call('GET',sharesPath,undefined,404);
  const {link} = await owner.call('POST',sharesPath,{identifier:email,delivery:'link'});
  const token = tokenFrom(link);
  assert.match(token,/^[a-f0-9]{64}$/);
  await stranger.call('POST','project-shares/accept',{token},403);
  assert.deepEqual(await guest.call('POST','project-shares/accept',{token}),{projectId});
  await guest.call('POST','project-shares/accept',{token},400);

  const state = await guest.state();
  assert.equal(state.workspaces.some(workspace=>workspace.id === workspaceId),false);
  assert.deepEqual(state.sharedProjects,[{id:projectId,name:'Shared project',color:'green',imageUrl:`/api/projects/${projectId}/image?v=original`}]);
  assert.deepEqual(state.tasks.map(task=>[task.id,task.projectId,task.parentId]),[
    [taskId,projectId,null],[childId,projectId,taskId],
  ]);
  assert.ok(state.tasks.every(task=>task.shared && task.workspaceId === '' && !task.canEdit && !task.canDelete && !task.canShare));
  assert.equal(state.tasks[0].description,'Details for Visible');
  assert.equal(state.trash.length,0);
  const detail = await guest.call('GET',`tasks/${taskId}`);
  assert.match(detail.descriptionHtml,/<strong>Visible<\/strong>/);
  assert.equal(detail.comments[0].body,'Visible comment');
  assert.ok(detail.history.length);
  for (const path of [`projects/${projectId}/image`,`tasks/${taskId}/comments/${commentId}/image`]) {
    const response = await guest.request('GET',path);
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  }
  await guest.call('GET',`tasks/${otherTask}`,undefined,404);
  await guest.call('GET',`tasks/${deletedId}`,undefined,404);
  await guest.call('POST',`tasks/${taskId}/comments`,{body:'Denied'},403);
  await guest.call('PATCH',`tasks/${taskId}`,{title:'Denied',version:1},403);
  await guest.call('POST','tasks',{workspaceId,projectId,title:'Denied'},404);

  const personal = (await guest.state()).workspaces[0];
  const {id:personalTask} = await guest.call('POST','tasks',{workspaceId:personal.id,title:'Personal task'},201);
  const taskShares = `tasks/${taskId}/shares`;
  const {link:taskLink} = await owner.call('POST',taskShares,{identifier:email,delivery:'link',role:'edit'});
  const taskToken = new URLSearchParams(taskLink.split('#')[1]).get('task-invite');
  await guest.call('POST','task-shares/accept',{token:taskToken});
  const {id:otherChild} = await create('Individually shared child',otherId,otherTask);
  const {link:individualLink} = await owner.call('POST',`tasks/${otherTask}/shares`,{identifier:email,delivery:'link',role:'view'});
  const individualToken = new URLSearchParams(individualLink.split('#')[1]).get('task-invite');
  await guest.call('POST','task-shares/accept',{token:individualToken});
  const pendingTask = await create('Pending individual invitation',otherId);
  await owner.call('POST',`tasks/${pendingTask.id}/shares`,{identifier:email,delivery:'account',role:'view'});
  const overview = await guest.call('GET',sharedOverview);
  assert.deepEqual(overview.sharedProjects,[{...state.sharedProjects[0],canEdit:true}]);
  assert.deepEqual(overview.tasks.map(task=>[task.id,task.projectId,task.parentId]),[[otherTask,null,null],[otherChild,null,otherTask]]);
  assert.equal(overview.tasks[0].description,'Details for Unshared task');
  assert.equal(overview.trash.length,0);
  assert.ok(overview.taskInvites.some(invite=>invite.title === 'Pending individual invitation'));
  assert.deepEqual((await guest.call('GET',`${sharedOverview}&deferInvites=1`)).taskInvites,[]);
  assert.deepEqual((await owner.call('GET',sharedOverview)).tasks,[]);
  const initial = await guest.request('GET',sharedBoard);
  assert.equal(initial.status,200);
  const tag = initial.headers.get('etag');
  assert.ok(tag);
  const scoped = await initial.json();
  assert.deepEqual(scoped.tasks.map(task=>[task.id,task.parentId,task.canEdit]),[[taskId,null,true],[childId,taskId,true]]);
  assert.deepEqual(scoped.sharedProjects,state.sharedProjects);
  assert.deepEqual(scoped.trash,[]);
  assert.equal(scoped.tasks[0].description,'Details for Visible');
  assert.equal(scoped.tasks[0].comments,undefined);
  assert.equal(scoped.tasks[0].descriptionHtml,undefined);
  assert.ok((await guest.state()).tasks.some(task=>task.id === personalTask));
  const conditional = (screen = guest) => screen.request('GET',sharedBoard,undefined,{'If-None-Match':tag});
  assert.equal((await conditional()).status,304);
  assert.equal((await conditional(stranger)).status,404);
  assert.equal((await conditional(owner)).status,404);
  const otherVersion = (await owner.call('GET',`tasks/${otherTask}`)).version;
  await owner.call('PATCH',`tasks/${otherTask}`,{version:otherVersion,title:'Unrelated change'});
  assert.equal((await conditional()).status,304);

  const {id:next} = await create('Created after sharing');
  await guest.call('GET',`tasks/${next}`);
  const updated = await conditional();
  assert.equal(updated.status,200);
  const updatedTag = updated.headers.get('etag');
  assert.ok((await updated.json()).tasks.some(task=>task.id === next));
  const overviewBeforeRevocation = await guest.request('GET',sharedOverview);
  const overviewBeforeRevocationTag = overviewBeforeRevocation.headers.get('etag');
  assert.ok(overviewBeforeRevocationTag);
  assert.deepEqual((await overviewBeforeRevocation.json()).sharedProjects,overview.sharedProjects);
  assert.equal((await guest.request('GET',sharedOverview,undefined,{'If-None-Match':overviewBeforeRevocationTag})).status,304);

  const {shares:[grant]} = await owner.call('GET',sharesPath);
  assert.equal(grant.status,'accepted');
  assert.equal((await guest.call('GET','billing')).joinedProjects,1);
  await owner.call('DELETE',`${sharesPath}/${grant.id}`);
  assert.equal((await guest.request('GET',sharedBoard,undefined,{'If-None-Match':updatedTag!})).status,404);
  const revisedOverview = await guest.request('GET',sharedOverview,undefined,{'If-None-Match':overviewBeforeRevocationTag});
  assert.equal(revisedOverview.status,200);
  const afterRevocation = await revisedOverview.json();
  assert.deepEqual(afterRevocation.sharedProjects,[]);
  assert.ok(afterRevocation.tasks.some(task=>task.id === taskId && task.projectId === null && task.canEdit));
  await guest.call('GET',`tasks/${taskId}`);
  const {shares:[taskGrant]} = await owner.call('GET',taskShares);
  await owner.call('DELETE',`${taskShares}/${taskGrant.id}`);
  await guest.call('GET',`tasks/${taskId}`,undefined,404);
  await guest.call('GET',`projects/${projectId}/image`,undefined,404);
  assert.deepEqual((await guest.state()).sharedProjects,[]);
  assert.equal((await guest.call('GET','billing')).joinedProjects,0);
});

test('project invitations count once against the account join quota and a move revokes access',async t => {
  const {store,client} = await fixture(t);
  const owner = client(), guest = client();
  const email = 'quota-project-reader@example.test';
  const {id:ownerId} = await owner.register('quota-project-sharer@example.test');
  const {id:guestId} = await guest.register(email);
  await rows(store,'users').updateOne({_id:ownerId},{$set:{individualPaidUntil:new Date(Date.now()+86400000).toISOString()}});
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'Team',type:'group'},201);
  const {id:companyId} = await owner.call('POST','workspaces',{name:'Company',type:'organization'},201);
  const projects:string[] = [];
  for (let i=1; i<=4; i++) {
    const {id} = await owner.call('POST','projects',{workspaceId,name:`Shared ${i}`},201);
    projects.push(id);
    await owner.call('POST',`projects/${id}/shares`,{delivery:'account',identifier:email});
  }
  const invites = (await guest.state()).projectInvites;
  assert.equal(invites.length,4);
  const invite = (index:number) => ({inviteId:invites.find(value=>value.title === `Shared ${index+1}`).id});
  for (const index of [0,1,2]) {
    assert.deepEqual(await guest.call('POST','project-shares/accept',invite(index)),{projectId:projects[index]});
  }
  await guest.call('POST','project-shares/accept',invite(3),409);
  assert.equal((await guest.call('GET','billing')).joinedProjects,3);
  const {token} = await owner.call('POST',`workspaces/${workspaceId}/invites`,{});
  await guest.call('POST','join',{token});
  const enrollment = await owner.call('PATCH',`projects/${projects[0]}/members`,{userId:guestId,action:'add'});
  await guest.call('PATCH',`collaboration/invitations/${enrollment.id}`,{action:'accept'});
  assert.equal((await guest.call('GET','billing')).joinedProjects,3);
  await guest.call('POST',`workspaces/${workspaceId}/leave`,{});
  const movePath = `projects/${projects[0]}/move`;
  const move = async (destinationId:string,revokedShares:number) => {
    const preview = await owner.call('POST',movePath,{destinationId});
    assert.equal(preview.revokedShares,revokedShares);
    await owner.call('POST',movePath,{destinationId,review:preview.review});
  };
  await move(companyId,1);
  await move(workspaceId,0);
  const current = (await guest.state()).sharedProjects.map(project=>project.id);
  assert.ok(!current.includes(projects[0]));
  assert.deepEqual(await guest.call('POST','project-shares/accept',invite(3)),{projectId:projects[3]});
  await owner.call('DELETE',`projects/${projects[3]}`);
  assert.equal(await rows(store,'project_shares').countDocuments({projectId:projects[3]}),0);
  assert.equal((await guest.call('GET','billing')).joinedProjects,2);
});

test('outside recipients of paid-team shares still use their personal join quota',async t => {
  const {store,client} = await fixture(t);
  const owner = client(), guest = client();
  const email = 'paid-team-outside-reader@example.test';
  await owner.register('paid-team-sharer@example.test');
  await guest.register(email);
  const {id:workspaceId} = await owner.call('POST','workspaces',{name:'Paid team',type:'group'},201);
  await rows(store,'workspaces').updateOne({_id:workspaceId},{$set:{paidUntil:new Date(Date.now()+86400000).toISOString()}});
  for (let index = 0; index < 4; index++) {
    const {id} = await owner.call('POST','projects',{workspaceId,name:`Paid team share ${index}`},201);
    await owner.call('POST',`projects/${id}/shares`,{delivery:'account',identifier:email});
    const [invite] = (await guest.state()).projectInvites;
    await guest.call('POST','project-shares/accept',{inviteId:invite.id},index === 3 ? 409 : 200);
  }
  assert.equal((await guest.call('GET','billing')).joinedProjects,3);
});
