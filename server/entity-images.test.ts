import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account.ts';
import { digest } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('public project images follow the current work and publication scope',async t=>{
  const store = await testStore(t);
  const key = '99f12546-4986-4ea9-a89a-38e7befcd09d';
  const image = (resourceId:string)=>({resourceId,mimeType:'image/png',size:resourceId.length});
  await rows(store,'workspaces').insertOne({_id:'public-team',type:'group'});
  await rows(store,'projects').insertOne({_id:'public-project',workspaceId:'public-team',image:image('project image'),
    memberIds:['photo-person','hidden-person','another-person'],
    publication:{key,status:'published',liveWorkspace:true,directoryListed:true,snapshot:{title:'หน้าสาธารณะ',summary:'',tasks:[{id:'public-task'}]}}});
  await rows(store,'users').insertMany([
    {_id:'photo-person',name:'สมาชิกที่แสดงรูป',image:image('member portrait'),email:'member-private@example.test'},
    {_id:'hidden-person',name:'สมาชิกที่ซ่อนรูป',image:image('hidden portrait'),profileDisplay:{showPhoto:false}},
    {_id:'another-person',name:'สมาชิกอีกคน'},
    {_id:'nonmember',name:'คนนอกโปรเจกต์',image:image('nonmember portrait')},
  ]);
  await rows(store,'tasks').insertOne({_id:'public-task',workspaceId:'public-team',projectId:'public-project',image:image('task image')});
  await rows(store,'comments').insertOne({_id:'work-comment',taskId:'public-task'});
  await rows(store,'comment_images').insertOne({_id:'work-comment',taskId:'public-task',...image('comment image')});
  await rows(store,'attachments').insertOne({_id:'work-file',taskId:'public-task',commentId:'work-comment',name:'ประกอบ.png',...image('attached image')});
  const reads:string[] = [];
  const server = makeServer(store,{
    async readImage(id) { reads.push(id); return {bytes:Buffer.from(id),mimeType:'image/png'}; },
    async uploadImage() { throw new Error('unexpected write'); },
    async deleteImage() { throw new Error('unexpected deletion'); },
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise<void>(done=>server.close(()=>done())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/public/projects/${key}`;
  const directory = base.slice(0,-key.length-1);
  const {projects:[project]} = await (await fetch(directory)).json();
  assert.deepEqual(project.people.map(person=>person.name),['สมาชิกที่แสดงรูป','สมาชิกที่ซ่อนรูป','สมาชิกอีกคน']);
  const [member,hidden] = project.people;
  assert.ok(member.imageUrl);
  assert.equal(hidden.imageUrl,undefined);
  assert.doesNotMatch(JSON.stringify(project),/member-private|photo-person|nonmember/);
  const portrait = new URL(member.imageUrl,base);
  assert.equal(await (await fetch(portrait)).text(),'member portrait');
  await rows(store,'users').updateOne({_id:'photo-person'},{$set:{'profileDisplay.showPhoto':false}});
  assert.equal((await fetch(portrait)).status,404);
  await rows(store,'users').updateOne({_id:'photo-person'},{$set:{'profileDisplay.showPhoto':true}});
  await rows(store,'projects').updateOne({_id:'public-project'},{$set:{memberIds:['hidden-person','another-person']}});
  assert.equal((await fetch(portrait)).status,404);
  for (const [path,body] of [['/cover','project image'],['/work/1/cover','task image'],['/work/1/comments/work-comment/image','comment image']]) {
    const response = await fetch(base+path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'image/png');
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal(await response.text(),body);
  }
  const publicAttachment = base+'/work/1/comments/work-comment/files/work-file';
  const downloaded = await fetch(publicAttachment);
  assert.equal(downloaded.status,200);
  assert.match(downloaded.headers.get('content-disposition'),/^attachment/);
  assert.equal(await downloaded.text(),'attached image');
  await rows(store,'tasks').updateOne({_id:'public-task'},{$set:{workAccessRootId:'public-task'}});
  assert.equal((await fetch(base+'/work/1/cover')).status,404);
  assert.equal((await fetch(base+'/work/1/comments/work-comment/image')).status,404);
  assert.equal((await fetch(publicAttachment)).status,404);
  await rows(store,'projects').updateOne({_id:'public-project'},{$set:{'publication.status':'revoked'}});
  assert.equal((await fetch(base+'/cover')).status,404);
  assert.deepEqual(reads,['member portrait','project image','task image','comment image','attached image']);
});

test('entity images follow membership and ownership, handle racing replacements and retry detached-file deletion', async t => {
  const store = await testStore(t);
  const tokens:Record<string,string> = {};
  for (const id of ['owner','member','stranger']) {
    const token = randomBytes(32).toString('hex');
    tokens[id] = token;
    await rows(store,'users').insertOne({_id:id,id,name:id,demo:0});
    await rows(store,'sessions').insertOne({_id:digest(token),userId:id,expiresAt:Date.now()+3600000});
  }
  await rows(store,'workspaces').insertOne({_id:'team',id:'team',type:'group'});
  for (const id of ['owner','member']) {
    await rows(store,'members').insertOne({_id:JSON.stringify(['team',id]),workspaceId:'team',userId:id,role:id});
  }
  await rows(store,'projects').insertOne({_id:'project',id:'project',workspaceId:'team'});
  for (const id of ['parent','child']) {
    await rows(store,'tasks').insertOne({_id:id,id,workspaceId:'team',parentId:id === 'child' ? 'parent' : null,deletedBatch:null,version:1});
  }
  const objects = new Map<string,Buffer>();
  const slots = new Set<string>();
  const models = new Set<string>();
  const deletions:string[] = [];
  let unavailable = '';
  let onUpload = async () => {};
  const service:ImageService = {
    async uploadImage(file,recordId,model) {
      assert.ok(!slots.has(recordId));
      slots.add(recordId);
      models.add(model);
      await onUpload();
      const resourceId = randomBytes(12).toString('hex');
      objects.set(resourceId,Buffer.from(await file.arrayBuffer()));
      return {resourceId,filename:file.name,mimeType:file.type,size:file.size};
    },
    async readImage(id) {
      assert.ok(objects.has(id));
      return {mimeType:'image/png',bytes:objects.get(id)};
    },
    async deleteImage(id) {
      deletions.push(id);
      if (id === unavailable) throw new Error('provider temporarily unavailable');
      objects.delete(id);
    },
  };
  const server = makeServer(store,service);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const send = (actor:string,entity:string,method = 'GET',payload = 'example',expectedPhoto?:string,expectedAccount?:string,expectedWorkspaceId?:string) => {
    const headers = new Headers();
    if (tokens[actor]) headers.set('cookie','meteam_session=' + tokens[actor]);
    if (expectedAccount !== undefined) headers.set(expectedAccountHeader,expectedAccount);
    let body:FormData | undefined;
    if (method === 'PUT') {
      body = new FormData();
      body.set('image',new Blob([payload],{type:'image/png'}),'รูป.png');
    }
    const url = new URL('/api/' + entity + '/image',base);
    if (expectedPhoto !== undefined) url.searchParams.set('expectedPhoto',expectedPhoto);
    if (expectedWorkspaceId !== undefined) url.searchParams.set('expectedWorkspaceId',expectedWorkspaceId);
    return fetch(url,{method,headers,body});
  };
  const wrongAccount = await send('member','tasks/child','PUT','selected in an earlier session',undefined,'owner');
  assert.equal(wrongAccount.status,409);
  assert.equal((await wrongAccount.json()).code,expectedAccountConflictCode);
  assert.equal(slots.size,0);
  assert.equal(objects.size,0);
  assert.equal(deletions.length,0);
  for (const entity of ['users/owner','workspaces/team','projects/project','tasks/parent','tasks/child']) {
    const task = entity.startsWith('tasks/');
    assert.equal((await send('',entity)).status,401);
    assert.equal((await send('stranger',entity)).status,404);
    assert.equal((await send('owner',entity)).status,404);
    if (!task) assert.equal((await send('member',entity,'PUT')).status,403);
    const writer = task ? 'member' : 'owner';
    const uploaded = await send(writer,entity,'PUT',entity,undefined,writer);
    assert.equal(uploaded.status,200);
    assert.deepEqual(await uploaded.json(),{url:'/api/' + entity + '/image'});
    const visible = await send('member',entity);
    assert.equal(visible.status,200);
    assert.match(visible.headers.get('cache-control'),/private.*no-store/);
    assert.equal(await visible.text(),entity);
    assert.equal((await send('stranger',entity)).status,404);
  }
  assert.deepEqual([...models].sort(),['Project','Task','User','Workspace']);
  assert.equal(await rows(store,'history').countDocuments(),2);
  assert.equal((await rows(store,'tasks').findOne({_id:'child'})).version,2);

  await rows(store,'projects').insertOne({_id:'member-project',id:'member-project',workspaceId:'team',creatorId:'member'});
  const memberProject = 'projects/member-project';
  assert.equal((await send('member',memberProject,'DELETE')).status,403);
  assert.equal((await send('member',memberProject,'PUT','initial cover','none')).status,200);
  assert.equal(await (await send('owner',memberProject)).text(),'initial cover');
  assert.equal((await send('member',memberProject,'PUT','replacement')).status,403);
  assert.equal((await send('owner',memberProject,'DELETE')).status,200);
  assert.equal((await send('member',memberProject,'PUT','second cover')).status,403);

  const project = 'projects/project';
  const old = (await rows(store,'projects').findOne({_id:'project'})).image.resourceId;
  unavailable = old;
  assert.equal((await send('owner',project,'PUT','replacement')).status,200);
  assert.ok(await rows(store,'image_cleanup').findOne({_id:old}));
  assert.equal(await (await send('member',project)).text(),'replacement');
  unavailable = '';
  assert.equal((await send('owner','workspaces/team','DELETE')).status,200);
  assert.equal(await rows(store,'image_cleanup').countDocuments(),0);
  assert.equal(objects.has(old),false);
  assert.equal((await send('member','workspaces/team')).status,404);

  // The second writer commits while the first is still uploading.
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  onUpload = async () => { entered.resolve(); await release.promise; };
  const first = send('member','tasks/child','PUT','first');
  await entered.promise;
  onUpload = async () => {};
  const winning = await send('owner','tasks/child','PUT','winner');
  release.resolve();
  assert.equal(winning.status,200);
  assert.equal((await first).status,409);
  assert.equal(await (await send('member','tasks/child')).text(),'winner');
  assert.equal((await rows(store,'tasks').findOne({_id:'child'})).version,3);

  onUpload = async () => {
    await rows(store,'members').deleteOne({workspaceId:'team',userId:'member'});
  };
  const count = objects.size;
  assert.equal((await send('member','tasks/child','PUT','no longer authorized')).status,404);
  assert.equal(objects.size,count);
  assert.equal((await send('member','users/owner')).status,404);
  assert.equal((await send('member','tasks/child')).status,404);
  await rows(store,'tasks').updateOne({_id:'child'},{$set:{deletedBatch:'trash'}});
  assert.equal((await send('owner','tasks/child')).status,404);
  await rows(store,'tasks').updateOne({_id:'child'},{$set:{deletedBatch:null}});
  assert.equal(await (await send('owner','tasks/child')).text(),'winner');

  // Deleting a project cleans up its uploaded cover image.
  const projectCover = (await rows(store,'projects').findOne({_id:'project'})).image.resourceId;
  assert.equal(objects.has(projectCover),true);
  const removed = await fetch('http://127.0.0.1:' + address.port + '/api/projects/project',{
    method:'DELETE',headers:{cookie:'meteam_session=' + tokens.owner},
  });
  assert.equal(removed.status,200);
  assert.equal(objects.has(projectCover),false);
  assert.equal(await rows(store,'image_cleanup').countDocuments(),0);
  assert.equal((await send('owner','projects/project')).status,404);

  await t.test('conditional profile photo changes preserve concurrent updates and accept legacy or empty photos', async () => {
    const portrait = 'users/owner';
    async function displayedRevision() {
      const response = await fetch(base + '/api/state',{headers:{cookie:'meteam_session=' + tokens.owner}});
      assert.equal(response.status,200);
      const {user} = await response.json();
      return user.imageUrl ? new URL(user.imageUrl,base).searchParams.get('v') : 'none';
    }
    async function assertPhotoConflict(response:Response) {
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,'profile_photo_changed');
    }

    // Profile images created before revision stamping have the same expectation as their displayed URL.
    await rows(store,'users').updateOne({_id:'owner'},{$unset:{imageRevision:''}});
    assert.equal(await displayedRevision(),'original');
    assert.equal((await send('owner',portrait,'PUT','photo A','original')).status,200);
    const photoA = await displayedRevision();
    assert.match(photoA,/^[0-9a-f-]{36}$/);
    assert.equal((await send('owner',portrait,'PUT','photo B',photoA)).status,200);
    const photoB = await displayedRevision();
    assert.notEqual(photoB,photoA);

    const uploadsBefore = slots.size;
    const deletesBefore = deletions.length;
    await assertPhotoConflict(await send('owner',portrait,'DELETE',undefined,photoA));
    await assertPhotoConflict(await send('owner',portrait,'PUT','stale replacement',photoA));
    await assertPhotoConflict(await send('owner',portrait,'PUT','stale first photo','none'));
    assert.equal(slots.size,uploadsBefore);
    assert.equal(deletions.length,deletesBefore);
    assert.equal(await (await send('owner',portrait)).text(),'photo B');
    assert.equal((await send('member',portrait,'DELETE',undefined,photoB)).status,403);

    onUpload = async () => {
      onUpload = async () => {};
      assert.equal((await send('owner',portrait,'PUT','photo C',photoB)).status,200);
    };
    await assertPhotoConflict(await send('owner',portrait,'PUT','overlapping upload',photoB));
    assert.equal(await (await send('owner',portrait)).text(),'photo C');
    assert.equal(await rows(store,'image_cleanup').countDocuments(),0);

    assert.equal((await send('owner',portrait,'DELETE',undefined,await displayedRevision())).status,200);
    assert.equal(await displayedRevision(),'none');
    assert.equal((await send('owner',portrait,'PUT','new first photo','none')).status,200);
  });

  await t.test('conditional project cover changes preserve the latest cover and reject moves during upload', async () => {
    const projects = rows(store,'projects');
    const id = 'cover-project';
    const path = `projects/${id}`;
    const destination = 'cover-destination';
    await rows(store,'workspaces').insertOne({_id:destination,id:destination,type:'organization'});
    await rows(store,'members').insertOne({_id:JSON.stringify([destination,'owner']),workspaceId:destination,userId:'owner',role:'owner'});
    await projects.insertOne({_id:id,id,workspaceId:'team',creatorId:'owner',memberIds:['owner']});
    const put = (label:string,photo:string,workspaceId = 'team')=>send('owner',path,'PUT',label,photo,undefined,workspaceId);
    const removeCover = (photo:string,workspaceId = 'team')=>send('owner',path,'DELETE',undefined,photo,undefined,workspaceId);
    const latest = () => projects.findOne({_id:id});
    async function expectConflict(response:Response,code:string) {
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,code);
    }
    assert.equal((await put('cover A','none')).status,200);
    const first = await latest();
    assert.equal((await put('cover B',first.imageRevision)).status,200);
    const second = await latest();
    const uploadedBefore = slots.size;
    const deletedBefore = deletions.length;
    await expectConflict(await put('stale replacement',first.imageRevision),'project_cover_changed');
    await expectConflict(await removeCover(first.imageRevision),'project_cover_changed');
    await expectConflict(await put('wrong space',second.imageRevision,destination),'project_scope_changed');
    await expectConflict(await removeCover(second.imageRevision,destination),'project_scope_changed');
    assert.equal(slots.size,uploadedBefore);
    assert.equal(deletions.length,deletedBefore);
    assert.equal(await (await send('owner',path)).text(),'cover B');

    onUpload = async () => {
      onUpload = async () => {};
      await projects.updateOne({_id:id},{$set:{workspaceId:destination}});
    };
    await expectConflict(await put('upload while moving',second.imageRevision),'project_scope_changed');
    assert.equal(slots.size,uploadedBefore+1);
    assert.equal(deletions.length,deletedBefore+1);
    assert.equal((await latest()).imageRevision,second.imageRevision);
    assert.equal(await (await send('owner',path)).text(),'cover B');
    assert.equal(await rows(store,'image_cleanup').countDocuments(),0);
    assert.equal((await removeCover(second.imageRevision,destination)).status,200);
    assert.equal((await send('owner',path)).status,404);
  });
});
