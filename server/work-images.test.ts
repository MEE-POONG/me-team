import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { digest } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { ApiError } from './task-validation.ts';
import { testStore } from './test-mongo.ts';

test('a work owner can resume copying and retiring old image links without losing authorized reads',async t=>{
  const store = await testStore(t);
  const tokens = new Map<string,string>();
  for (const id of ['owner','member','other']) {
    const token = randomBytes(32).toString('hex');
    tokens.set(id,token);
    await rows(store,'users').insertOne({_id:id,id,name:id,demo:false});
    await rows(store,'sessions').insertOne({_id:digest(token),userId:id,expiresAt:Date.now()+3600000});
    await rows(store,'members').insertOne({_id:id,workspaceId:'team',userId:id,role:id === 'owner' ? 'owner' : 'member'});
  }
  const coverId = randomBytes(12).toString('hex'), commentId = randomBytes(12).toString('hex');
  const legacy = new Map([[coverId,Buffer.from('old cover')],[commentId,Buffer.from('old comment image')]]);
  const cover = {resourceId:coverId,filename:'cover.png',mimeType:'image/png',size:9,publicUrl:`https://images.example.test/${coverId}/public`};
  const comment = {resourceId:commentId,filename:'comment.png',mimeType:'image/png',size:17,publicUrl:`https://images.example.test/${commentId}/public`};
  await rows(store,'workspaces').insertOne({_id:'team',id:'team',type:'group'});
  await rows(store,'projects').insertOne({_id:'project',id:'project',workspaceId:'team',memberIds:['owner','member']});
  await rows(store,'tasks').insertMany([
    {_id:'work',id:'work',title:'งานหลัก',workspaceId:'team',projectId:'project',parentId:null,version:1},
    {_id:'card',id:'card',title:'การ์ด',workspaceId:'team',projectId:'project',parentId:'work',version:1,image:cover},
  ]);
  await rows(store,'comment_images').insertOne({_id:'comment',taskId:'card',...comment});

  const privateFiles = new Map<string,Buffer>();
  const publicDeletes:string[] = [];
  let corruptVerification = true;
  let failDelete = true;
  let edgeCached = true;
  let onLegacyRead = async ()=>{};
  let releaseReaders = ()=>{};
  const service:ImageService = {
    async readImage(id,url) {
      if (url) await onLegacyRead();
      const bytes = url ? legacy.get(id) : privateFiles.get(id);
      if (!bytes) throw new ApiError(502,'missing image from test provider');
      return {mimeType:'image/png',bytes:!url && corruptVerification ? Buffer.alloc(bytes.length) : bytes};
    },
    async uploadImage(file,recordId,model,field,visibility) {
      assert.equal(visibility,'PRIVATE');
      assert.equal(field,'image');
      assert.equal(model,recordId === 'card' ? 'Task' : 'TaskComment');
      const resourceId = randomBytes(12).toString('hex');
      privateFiles.set(resourceId,Buffer.from(await file.arrayBuffer()));
      return {resourceId,filename:file.name,mimeType:file.type,size:file.size};
    },
    async deleteImage(id) {
      if (privateFiles.delete(id)) return;
      if (failDelete) throw new ApiError(502,'test provider unavailable');
      publicDeletes.push(id);
      legacy.delete(id);
    },
    async publicImageGone(url) {
      const id = new URL(url).pathname.split('/')[1];
      return !edgeCached && !legacy.has(id);
    },
  };
  const server = makeServer(store,service);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>{releaseReaders();server.close(()=>resolve());}));
  const port = (server.address() as {port:number}).port;
  const send = (id:string,path:string,method='GET',body?:unknown)=>fetch(`http://127.0.0.1:${port}/api/tasks/${path}`,{
    method,headers:{cookie:`meteam_session=${tokens.get(id)}`,'content-type':'application/json'},
    ...(body === undefined ? {} : {body:JSON.stringify(body)}),
  });
  const reviewPath = 'work/work-access';
  const review = ()=>send('owner',reviewPath).then(res=>res.json());
  const advance = (imageReview:string,id='owner')=>send(id,`${reviewPath}/images`,'POST',{imageReview});
  const assertImage = async (path:string,body:string)=>{
    const result = await send('member',path);
    assert.equal(result.status,200);
    assert.equal(result.headers.get('location'),null);
    assert.match(result.headers.get('cache-control'),/private.*no-store/);
    assert.equal(await result.text(),body);
  };
  const initial = await review();
  assert.equal(initial.publicImages,2);
  assert.equal((await advance(initial.imageReview)).status,409);
  assert.equal((await send('owner',reviewPath,'PATCH',{revision:initial.revision,memberIds:['member']})).status,200);
  assert.equal((await advance(initial.imageReview,'other')).status,403);
  assert.equal((await advance('stale')).status,409);
  await assertImage('card/image','old cover');
  await assertImage('card/comments/comment/image','old comment image');

  assert.equal((await advance(initial.imageReview)).status,502);
  assert.equal(privateFiles.size,0);
  assert.equal(legacy.size,2);
  assert.equal(await rows(store,'work_image_retirements').countDocuments(),0);
  corruptVerification = false;
  let ready = ()=>{};
  const reading = new Promise<void>(resolve=>{ready = resolve;});
  const held = new Promise<void>(resolve=>{releaseReaders = resolve;});
  let readCount = 0;
  onLegacyRead = async ()=>{
    const count = ++readCount;
    if (count === 2) ready();
    if (count <= 2) await held;
  };
  const inFlight = [assertImage('card/image','old cover'),assertImage('card/comments/comment/image','old comment image')];
  await reading;
  let snapshot = await review();
  for (const remaining of [1,0]) {
    const response = await advance(snapshot.imageReview);
    assert.equal(response.status,200);
    snapshot = await response.json();
    assert.equal(snapshot.publicImages,remaining);
    assert.equal(snapshot.retiringImages,2-remaining);
  }
  assert.equal(legacy.size,2);
  assert.equal(privateFiles.size,2);
  await assertImage('card/image','old cover');
  await assertImage('card/comments/comment/image','old comment image');
  assert.equal((await send('other','card/image')).status,404);
  assert.equal((await send('other','card/comments/comment/image')).status,404);

  assert.equal((await advance(snapshot.imageReview)).status,502);
  assert.equal((await review()).retiringImages,2);
  assert.deepEqual(publicDeletes,[]);
  failDelete = false;
  assert.equal((await advance(snapshot.imageReview)).status,502);
  assert.equal(publicDeletes.length,1);
  assert.equal((await review()).retiringImages,2);
  edgeCached = false;
  snapshot = await (await advance(snapshot.imageReview)).json();
  assert.equal(snapshot.retiringImages,1);
  assert.equal(publicDeletes.length,1);
  snapshot = await (await advance(snapshot.imageReview)).json();
  assert.equal(snapshot.retiringImages,0);
  assert.deepEqual([...publicDeletes].sort(),[coverId,commentId].sort());
  assert.equal(legacy.size,0);
  releaseReaders();
  await Promise.all(inFlight);
  await assertImage('card/image','old cover');
  await assertImage('card/comments/comment/image','old comment image');
  assert.equal((await advance(snapshot.imageReview)).status,200);
});
