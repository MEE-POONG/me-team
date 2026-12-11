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
    async function request(method:string,path:string,body?:unknown) {
      const response = await fetch(`${origin}/api/${path}`,{
        method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body === undefined ? undefined : JSON.stringify(body),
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
  const create = (title:string, project = projectId, parentId?:string) => owner.call('POST','tasks',{
    workspaceId,projectId:project,parentId,title,description:`Details for ${title}`,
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
  const {id:next} = await create('Created after sharing');
  await guest.call('GET',`tasks/${next}`);

  const {shares:[grant]} = await owner.call('GET',sharesPath);
  assert.equal(grant.status,'accepted');
  assert.equal((await guest.call('GET','billing')).joinedProjects,1);
  await owner.call('DELETE',`${sharesPath}/${grant.id}`);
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
