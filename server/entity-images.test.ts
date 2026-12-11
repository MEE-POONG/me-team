import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { digest } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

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
  const send = (actor:string,entity:string,method = 'GET',payload = 'example') => {
    const headers = new Headers();
    if (tokens[actor]) headers.set('cookie','meteam_session=' + tokens[actor]);
    let body:FormData | undefined;
    if (method === 'PUT') {
      body = new FormData();
      body.set('image',new Blob([payload],{type:'image/png'}),'รูป.png');
    }
    return fetch('http://127.0.0.1:' + address.port + '/api/' + entity + '/image',{method,headers,body});
  };
  for (const entity of ['users/owner','workspaces/team','projects/project','tasks/parent','tasks/child']) {
    const task = entity.startsWith('tasks/');
    assert.equal((await send('',entity)).status,401);
    assert.equal((await send('stranger',entity)).status,404);
    assert.equal((await send('owner',entity)).status,404);
    if (!task) assert.equal((await send('member',entity,'PUT')).status,403);
    const uploaded = await send(task ? 'member' : 'owner',entity,'PUT',entity);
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
  assert.equal((await send('member',memberProject,'PUT','initial cover')).status,200);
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
});
