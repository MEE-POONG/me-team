import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { makeServer } from './main.ts';
import type { ImageService } from './comment-files.ts';
import { ApiError } from './tasks.ts';
import { testStore } from './test-mongo.ts';

test('private comment images follow task access, trash, and transaction outcomes', async t => {
  const store = await testStore(t);
  const images = new Map<string,Buffer>();
  const deleted:string[] = [];
  let duringUpload = async () => {};
  let duringDownload = async () => {};
  let uploads = 0;
  let downloads = 0;
  const service:ImageService = {
    async uploadImage(file) {
      uploads++;
      assert.equal(file.name, 'ภาพทดสอบ.png');
      await duringUpload();
      const resourceId = randomBytes(12).toString('hex');
      images.set(resourceId, Buffer.from(await file.arrayBuffer()));
      return {resourceId, filename:file.name, size:file.size, mimeType:file.type};
    },
    async readImage(id) {
      downloads++;
      assert.ok(images.has(id));
      await duringDownload();
      return {bytes:images.get(id), mimeType:'image/png'};
    },
    async deleteImage(id) {
      assert.ok(images.delete(id));
      deleted.push(id);
    },
  };
  const server = makeServer(store,service);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const bytes = Uint8Array.from([137,80,78,71,13,10,26,10]);

  function client() {
    let cookie = '';
    async function send(path:string, method:string, body?:FormData | object) {
      const headers = new Headers({cookie});
      const multipart = body instanceof FormData;
      if (body && !multipart) headers.set('Content-Type','application/json');
      const response = await fetch(base + path,{
        method, headers, body:multipart ? body : JSON.stringify(body),
      });
      const next = response.headers.get('set-cookie');
      if (next) cookie = next.split(';')[0];
      return response;
    }
    async function json(path:string, method = 'GET', body?:object, status = 200) {
      const response = await send(path,method,body);
      const result = await response.json();
      assert.equal(response.status,status,JSON.stringify(result));
      return result;
    }
    function upload(taskId:string, parentId?:string, bodyHtml?:string) {
      const data = new FormData();
      data.set('image',new Blob([bytes],{type:'image/png'}),'ภาพทดสอบ.png');
      data.set('body','');
      if (bodyHtml) data.set('bodyHtml',bodyHtml);
      if (parentId) data.set('parentId',parentId);
      return send('/api/tasks/' + taskId + '/comments','POST',data);
    }
    return {send,json,upload};
  }
  const owner = client(), member = client(), stranger = client();
  await owner.json('/api/register','POST',{name:'เจ้าของ',email:'images-owner@example.test',password:'test-pass-123'});
  const {id:memberId} = await member.json('/api/register','POST',{name:'สมาชิก',email:'images-member@example.test',password:'test-pass-123'});
  const group = await owner.json('/api/workspaces','POST',{name:'ทีม',type:'group'},201);
  const {id:projectId} = await owner.json('/api/projects','POST',{workspaceId:group.id,name:'โปรเจกต์'},201);
  const task = await owner.json('/api/tasks','POST',{workspaceId:group.id,projectId,title:'รูปแนบ'},201);
  const other = await owner.json('/api/tasks','POST',{workspaceId:group.id,title:'งานอื่น'},201);
  const route = '/api/tasks/' + task.id;
  assert.equal((await stranger.upload(task.id)).status,401);
  assert.equal((await member.upload(task.id)).status,404);
  assert.equal(uploads,0);
  const invitation = await owner.json('/api/workspaces/' + group.id + '/invites','POST');
  await member.json('/api/join','POST',{token:invitation.token});

  const response = await member.upload(task.id, undefined, '<p><strong>คำอธิบายรูป</strong></p>');
  assert.equal(response.status,201);
  const {id:commentId} = await response.json();
  const detail = await owner.json(route);
  assert.equal(detail.comments.length,1);
  assert.deepEqual(detail.comments[0].image,{name:'ภาพทดสอบ.png',url:route + '/comments/' + commentId + '/image'});
  assert.equal(detail.comments[0].body,'คำอธิบายรูป');
  assert.equal(detail.comments[0].bodyHtml,'<p><strong>คำอธิบายรูป</strong></p>');
  const image = detail.comments[0].image.url;
  const download = await owner.send(image,'GET');
  assert.equal(download.status,200);
  assert.equal(download.headers.get('content-type'),'image/png');
  assert.match(download.headers.get('cache-control'),/no-store/);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()),bytes);
  assert.equal((await stranger.send(image,'GET')).status,401);
  assert.equal((await owner.send(image.replace(task.id,other.id),'GET')).status,404);
  assert.equal((await owner.upload(other.id,commentId)).status,404);
  assert.equal(downloads,1);
  assert.equal(uploads,1);

  await owner.json(route,'DELETE',{version:1});
  assert.equal((await owner.send(image,'GET')).status,404);
  const removed = (await owner.json('/api/state')).trash.find(item => item.id === task.id);
  await owner.json(route + '/restore','POST',{version:removed.version});
  assert.equal((await member.send(image,'GET')).status,200);

  duringUpload = async () => { throw new ApiError(503,'บริการรูปภาพไม่พร้อม'); };
  assert.equal((await member.upload(task.id)).status,503);
  assert.equal((await owner.json(route)).comments.length,1);
  assert.equal(deleted.length,0);

  duringUpload = async () => { await owner.json('/api/workspaces/' + group.id + '/remove-member','POST',{userId:memberId}); };
  assert.equal((await member.upload(task.id)).status,404);
  assert.equal(deleted.length,1);
  assert.equal(images.size,1);
  assert.equal((await member.send(image,'GET')).status,404);
  assert.equal((await owner.json(route)).comments.length,1);

  const guestEmail = 'images-guest@example.test';
  await stranger.json('/api/register','POST',{name:'ผู้รับเชิญ',email:guestEmail,password:'test-pass-123'});
  const {link} = await owner.json(route+'/shares','POST',{email:guestEmail,role:'view',delivery:'link'});
  await stranger.json('/api/task-shares/accept','POST',{token:link.split('=')[1]});
  assert.equal((await stranger.send(image,'GET')).status,200);
  assert.equal((await stranger.upload(task.id)).status,403);
  const {shares:[share]} = await owner.json(route+'/shares');
  duringDownload = async () => { await owner.json(route+'/shares/'+share.id,'DELETE',{}); };
  assert.equal((await stranger.send(image,'GET')).status,404);

  duringUpload = async () => { await owner.json('/api/logout','POST'); };
  assert.equal((await owner.upload(task.id)).status,401);
  assert.equal(deleted.length,2);
  assert.equal(images.size,1);
  assert.equal(await store.db.collection('comment_images').countDocuments(),1);
  assert.equal(await store.db.collection('comments').countDocuments(),1);
});
