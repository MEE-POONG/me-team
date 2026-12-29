import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import sharp from 'sharp';
import { makeServer } from './main.ts';
import type { ImageService } from './comment-files.ts';
import { ImageStorageNotConfiguredError } from './image-resource.ts';
import { ApiError } from './tasks.ts';
import { testStore } from './test-mongo.ts';

test('private comment images follow task access, trash, and transaction outcomes', async t => {
  const store = await testStore(t);
  const images = new Map<string,Buffer>();
  const imageRecordIds = new Set<string>();
  const deleted:string[] = [];
  let duringUpload = async () => {};
  let duringDownload = async () => {};
  let uploads = 0;
  let downloads = 0;
  const service:ImageService = {
    async uploadImage(file, recordId) {
      uploads++;
      assert.equal(file.name, 'ภาพทดสอบ.png');
      assert.ok(!imageRecordIds.has(recordId), 'An upload retry could replace the image of a committed comment');
      imageRecordIds.add(recordId);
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
    function upload(taskId:string, parentId?:string, bodyHtml?:string, requestId?:string, expectedDraftScope?:string) {
      const data = new FormData();
      data.set('image',new Blob([bytes],{type:'image/png'}),'ภาพทดสอบ.png');
      data.set('body','');
      if (bodyHtml) data.set('bodyHtml',bodyHtml);
      if (parentId) data.set('parentId',parentId);
      if (requestId) data.set('requestId',requestId);
      if (expectedDraftScope !== undefined) data.set('expectedDraftScope',expectedDraftScope);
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
  assert.equal((await member.upload(task.id)).status,404);
  const collaboration = '/api/collaboration/invitations';
  const {id:help} = await owner.json(collaboration,'POST',{
    scopeType:'task',scopeId:task.id,role:'helper',identifier:'images-member@example.test',
  });
  await member.json(`${collaboration}/${help}`,'PATCH',{action:'accept'});

  const requestId = 'c'.repeat(32);
  const markup = '<p><strong>คำอธิบายรูป</strong></p>';
  const bothUploads = Promise.withResolvers<void>();
  const deadline = setTimeout(() => bothUploads.reject(new Error('The two image uploads did not overlap')),5000);
  duringUpload = async () => {
    if (uploads === 2) bothUploads.resolve();
    await bothUploads.promise;
  };
  const [response, concurrent] = await Promise.all([
    member.upload(task.id,undefined,markup,requestId),member.upload(task.id,undefined,markup,requestId),
  ]).finally(() => clearTimeout(deadline));
  assert.equal(response.status,201,await response.clone().text());
  assert.equal(concurrent.status,201,await concurrent.clone().text());
  const {id:commentId} = await response.json();
  assert.deepEqual(await concurrent.json(),{id:commentId});
  const retry = await member.upload(task.id,undefined,markup,requestId);
  assert.equal(retry.status,201);
  assert.deepEqual(await retry.json(),{id:commentId});
  assert.equal((await member.upload(task.id,undefined,'<p>เปลี่ยนข้อความ</p>',requestId)).status,409);
  assert.equal(uploads,2);
  assert.equal(deleted.length,1);
  assert.equal(images.size,1);
  const detail = await owner.json(route);
  assert.equal(detail.comments.length,1);
  assert.deepEqual(detail.comments[0].image,{name:'ภาพทดสอบ.png',url:route + '/comments/' + commentId + '/image'});
  assert.equal(detail.comments[0].body,'คำอธิบายรูป');
  assert.equal(detail.comments[0].bodyHtml,'<p><strong>คำอธิบายรูป</strong></p>');
  const image = detail.comments[0].image.url;
  await owner.json(image,'DELETE',undefined,403);
  await stranger.json(image,'DELETE',undefined,401);
  const download = await owner.send(image,'GET');
  assert.equal(download.status,200);
  assert.equal(download.headers.get('content-type'),'image/png');
  assert.match(download.headers.get('cache-control'),/no-store/);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()),bytes);
  assert.equal((await stranger.send(image,'GET')).status,401);
  assert.equal((await owner.send(image.replace(task.id,other.id),'GET')).status,404);
  assert.equal((await owner.upload(other.id,commentId)).status,404);
  assert.equal(downloads,1);
  assert.equal(uploads,2);

  await owner.json(route,'DELETE',{version:1});
  assert.equal((await owner.send(image,'GET')).status,404);
  const removed = (await owner.json('/api/state')).trash.find(item => item.id === task.id);
  await owner.json(route + '/restore','POST',{version:removed.version});
  assert.equal((await member.send(image,'GET')).status,200);

  duringUpload = async () => { throw new ApiError(503,'บริการรูปภาพไม่พร้อม'); };
  assert.equal((await member.upload(task.id)).status,503);
  assert.equal((await owner.json(route)).comments.length,1);
  assert.equal(deleted.length,1);

  duringUpload = async () => { await owner.json('/api/workspaces/' + group.id + '/remove-member','POST',{userId:memberId}); };
  assert.equal((await member.upload(task.id)).status,404);
  assert.equal(deleted.length,2);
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
  assert.equal(deleted.length,3);
  assert.equal(images.size,1);
  assert.equal(await store.db.collection('comment_images').countDocuments(),1);
  assert.equal(await store.db.collection('comments').countDocuments(),1);

  await t.test('bound comment uploads reject a stale scope and clean up if the task moves during upload', async () => {
    await owner.json('/api/login','POST',{email:'images-owner@example.test',password:'test-pass-123'});
    const {id:destination} = await owner.json('/api/tasks','POST',{workspaceId:group.id,projectId,title:'งานปลายทาง'},201);
    const {id:child} = await owner.json('/api/tasks','POST',{parentId:task.id,title:'งานย่อยตรวจขอบเขต'},201);
    const childRoute = `/api/tasks/${child}`;
    const context = `${childRoute}?includeDraftContext=1`;
    const original = await owner.json(context);
    const request = 'd'.repeat(32);
    const initialUploads = uploads;
    const initialDeletions = deleted.length;
    const previousObjects = images.size;

    const stale = await owner.upload(child,undefined,markup,request,'0'.repeat(64));
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).code,'task_draft_scope_changed');
    assert.equal(uploads,initialUploads);
    assert.equal(deleted.length,initialDeletions);

    duringUpload = async () => {
      await owner.json(`${childRoute}/parent`,'PATCH',{parentId:destination,version:original.version});
    };
    const moved = await owner.upload(child,undefined,markup,request,original.draftScope);
    assert.equal(moved.status,409);
    assert.equal((await moved.json()).code,'task_draft_scope_changed');
    assert.equal(uploads,initialUploads+1);
    assert.equal(deleted.length,initialDeletions+1);
    assert.equal(images.size,previousObjects);
    assert.deepEqual((await owner.json(childRoute)).comments,[]);
    assert.deepEqual(await owner.json(`${childRoute}/comment-submissions/${request}`),{saved:false});

    duringUpload = async () => {};
    const latest = await owner.json(context);
    assert.notEqual(latest.draftScope,original.draftScope);
    const saved = await owner.upload(child,undefined,markup,request,latest.draftScope);
    assert.equal(saved.status,201,await saved.clone().text());
    assert.deepEqual(await owner.json(`${childRoute}/comment-submissions/${request}`),{saved:true});
    const {id:savedCommentId} = await saved.json();
    const savedImage = `${childRoute}/comments/${savedCommentId}/image`;
    const storedImage = await store.db.collection('comment_images').findOne({taskId:child});
    assert.ok(storedImage);
    await owner.json(savedImage,'DELETE');
    assert.equal(images.has(storedImage.resourceId),false);
    assert.equal((await owner.send(savedImage,'GET')).status,404);
    const [updatedComment] = (await owner.json(childRoute)).comments;
    assert.equal(updatedComment.id,savedCommentId);
    assert.equal(updatedComment.bodyHtml,markup);
    assert.equal(updatedComment.image,undefined);
  });
});

test('task and comment attachments support Resource and MongoDB storage under current task access', async t => {
  const store = await testStore(t);
  const images = new Map<string, Buffer>();
  const uploads: {id: string; recordId: string; model: string}[] = [];
  let privateStorageConfigured = true;
  const service: ImageService = {
    async uploadImage(file, recordId, model, field, visibility) {
      assert.equal(field, 'file');
      assert.equal(visibility, 'PRIVATE');
      if (file.name === 'unavailable.png') throw new ApiError(503, 'Resource unavailable');
      assert.equal(file.name, 'หลักฐาน.PNG');
      if (!privateStorageConfigured) throw new ImageStorageNotConfiguredError('Private storage is not configured');
      const id = randomBytes(12).toString('hex');
      images.set(id, Buffer.from(await file.arrayBuffer()));
      uploads.push({id, recordId, model});
      return {resourceId:id, filename:file.name, mimeType:'image/png', size:file.size};
    },
    async readImage(id) {
      assert.ok(images.has(id));
      return {bytes:images.get(id), mimeType:'image/png'};
    },
    async deleteImage(id) { assert.ok(images.delete(id)); },
  };
  const server = makeServer(store,service);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  function client() {
    let cookie = '';
    async function send(path:string,method='GET',body?:FormData | object,requestHeaders:Record<string,string> = {}) {
      const headers = new Headers({...requestHeaders,cookie});
      const multipart = body instanceof FormData;
      if (body && !multipart) headers.set('Content-Type','application/json');
      const response = await fetch(origin + path,{method,headers,body:multipart ? body : JSON.stringify(body)});
      const newCookie = response.headers.get('set-cookie');
      if (newCookie) cookie = newCookie.split(';')[0];
      return response;
    }
    async function json(path:string,method='GET',body?:FormData | object,status=200) {
      const response = await send(path,method,body);
      const payload = await response.json();
      assert.equal(response.status,status,JSON.stringify(payload));
      return payload;
    }
    const register = (email:string) => json('/api/register','POST',{name:'บัญชีทดสอบ',email,password:'test-pass-123'});
    return {send,json,register};
  }
  const form = (files:File[],task?:object) => {
    const body = new FormData();
    for (const file of files) body.append('files',file);
    if (task) body.set('task',JSON.stringify(task));
    return body;
  };
  const owner = client(), member = client(), guest = client(), anonymous = client();
  await owner.register('files-owner@example.test');
  await member.register('files-member@example.test');
  await guest.register('files-guest@example.test');
  const group = await owner.json('/api/workspaces','POST',{name:'ทีมเอกสาร',type:'group'},201);
  const {token} = await owner.json(`/api/workspaces/${group.id}/invites`,'POST');
  await member.json('/api/join','POST',{token});
  const doc = new File(['เอกสารทดสอบ'],'รายละเอียดงาน.docx');
  const attachmentBytes = Buffer.alloc(1024 * 1024 + 17, 65);
  attachmentBytes[attachmentBytes.length - 1] = 33;
  const sheet = new File([attachmentBytes],'บัญชี (ทดสอบ).xlsx');
  const descriptionHtml = '<p><strong>' + 'รายละเอียดงานและเอกสารแนบ '.repeat(20).trim() + '</strong></p>';
  const taskDraft = {workspaceId:group.id,title:'งานที่มีเอกสาร',descriptionHtml,requestId:'a'.repeat(32)};
  const {id} = await owner.json('/api/tasks','POST',form([doc,sheet],taskDraft),201);
  assert.deepEqual(await owner.json('/api/tasks','POST',form([doc,sheet],taskDraft),201),{id});
  await owner.json('/api/tasks','POST',form([doc,new File([Buffer.alloc(sheet.size,66)],sheet.name)],taskDraft),409);
  const path = '/api/tasks/' + id;
  const initial = await member.json(path);
  assert.equal(initial.descriptionHtml, descriptionHtml);
  const overview = await member.send('/api/state?view=summary', 'GET', undefined, { 'Accept-Encoding': 'gzip' });
  assert.equal(overview.headers.get('content-encoding'), 'gzip');
  assert.match(overview.headers.get('cache-control'), /no-store/);
  const summaryTask = (await overview.json()).tasks.find(task => task.id === id);
  assert.equal(summaryTask.description, initial.description);
  assert.equal(summaryTask.descriptionHtml, undefined);
  assert.equal((await member.json('/api/state')).tasks.find(task => task.id === id).descriptionHtml, descriptionHtml);
  const overviewTag = overview.headers.get('etag');
  assert.ok(overviewTag);
  const overviewAgain = await member.send('/api/state?view=summary', 'GET', undefined, { 'If-None-Match': overviewTag });
  assert.equal(overviewAgain.status, 304);
  assert.equal(await overviewAgain.text(), '');
  assert.deepEqual(initial.attachments.map(file=>file.name),[doc.name,sheet.name]);
  const [first,second] = initial.attachments;
  const download = await member.send(second.url);
  assert.equal(download.status,200);
  assert.equal(download.headers.get('content-type'),'application/octet-stream');
  assert.match(download.headers.get('content-disposition'),/attachment;.*filename\*=UTF-8''%E0/);
  assert.match(download.headers.get('cache-control'),/no-store/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),attachmentBytes);
  assert.equal((await anonymous.send(second.url)).status,401);
  assert.equal((await guest.send(second.url)).status,404);
  assert.equal((await guest.send(path+'/files','POST',form([doc]))).status,404);
  const partialHeaders = { Range: 'bytes=1048574-1048579' };
  const partial = await member.send(second.url, 'GET', undefined, partialHeaders);
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 1048574-1048579/${attachmentBytes.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), attachmentBytes.subarray(1048574, 1048580));
  const tag = partial.headers.get('etag');
  assert.ok(tag);
  const unchanged = await member.send(second.url, 'GET', undefined, { ...partialHeaders, 'If-None-Match': tag });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  const suffix = await member.send(second.url, 'GET', undefined, { Range: 'bytes=-2' });
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), attachmentBytes.subarray(-2));
  const absentRange = await member.send(second.url, 'GET', undefined, { Range: `bytes=${attachmentBytes.length}-` });
  assert.equal(absentRange.status, 416);
  assert.equal(absentRange.headers.get('content-range'), `bytes */${attachmentBytes.length}`);
  assert.equal((await anonymous.send(second.url, 'GET', undefined, { 'If-None-Match': tag })).status,401);

  const version = (await owner.json('/api/state')).tasks.find(task=>task.id===id).version;
  await owner.json(path,'PATCH',form([doc],{version:version+1,title:'ต้องไม่ถูกบันทึก'}),409);
  assert.equal(await store.db.collection('attachments').countDocuments(),2);
  await owner.json(path,'PATCH',form([new File(['ข้อมูล'],'เพิ่มจากหน้าแก้ไข.txt')],{version,title:'อัปเดตงาน'}));
  const updated = await member.send('/api/state?view=summary', 'GET', undefined, { 'If-None-Match': overviewTag });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).tasks.find(task => task.id === id).title, 'อัปเดตงาน');
  assert.equal((await owner.json(path)).attachments.length,3);
  await member.json(path+'/files','POST',form([new File(['ZIP'],'เอกสารเพิ่ม.zip')]),201);
  assert.equal((await owner.json(path)).attachments.length,4);
  const commentUpload = (body:string) => {
    const data = form([new File([body],'แนบในความคิดเห็น.pdf')]);
    data.set('requestId','d'.repeat(32));
    return data;
  };
  const comment = await member.json(path+'/comments','POST',commentUpload('PDF'),201);
  assert.deepEqual(await member.json(path+'/comments','POST',commentUpload('PDF'),201),comment);
  await member.json(path+'/comments','POST',commentUpload('TXT'),409);
  const detail = await owner.json(path);
  assert.equal(detail.comments.length,1);
  assert.equal(detail.comments[0].attachments.length,1);
  const commentFile = detail.comments.find(item=>item.id===comment.id).attachments[0];
  assert.equal(detail.attachments.length,4);
  assert.equal((await member.send(commentFile.url)).status,200);
  assert.equal((await member.send(path+'/files/'+commentFile.id)).status,404);
  await owner.json(path+'/files/'+commentFile.id,'DELETE',undefined,404);
  await member.json(path+'/files','POST',form(Array.from({length:11},()=>doc)),400);

  const {link} = await owner.json(path+'/shares','POST',{email:'files-guest@example.test',role:'view',delivery:'link'});
  await guest.json('/api/task-shares/accept','POST',{token:link.split('=')[1]});
  const sharedFile = await guest.send(first.url);
  assert.equal(sharedFile.status,200);
  await sharedFile.arrayBuffer();
  assert.equal((await guest.send(commentFile.url)).status,200);
  assert.equal((await guest.send(path+'/files','POST',form([doc]))).status,403);
  const {shares:[share]} = await owner.json(path+'/shares');
  await owner.json(path+'/shares/'+share.id,'DELETE',{});
  assert.equal((await guest.send(first.url, 'GET', undefined, { 'If-None-Match': sharedFile.headers.get('etag')! })).status,404);

  const latest = (await owner.json('/api/state')).tasks.find(task=>task.id===id).version;
  await owner.json(path,'DELETE',{version:latest});
  assert.equal((await owner.send(second.url)).status,404);
  const trashed = (await owner.json('/api/state')).trash.find(task=>task.id===id);
  await owner.json(path+'/restore','POST',{version:trashed.version});
  assert.equal((await member.send(second.url)).status,200);
  await owner.json(first.url,'DELETE');
  assert.equal((await member.send(first.url)).status,404);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({fileId:first.id}),0);
  assert.equal(uploads.length, 0);

  const png = await sharp({create:{width:640,height:384,channels:4,background:'#114488'}}).png().toBuffer();
  const photo = new File([new Uint8Array(png)],'หลักฐาน.PNG',{type:'application/octet-stream'});
  const imageDraft = {workspaceId:group.id,title:'งานที่มีรูปแนบ',requestId:'b'.repeat(32)};
  const {id:imageTask} = await owner.json('/api/tasks','POST',form([photo,doc],imageDraft),201);
  const imagePath = '/api/tasks/' + imageTask;
  assert.deepEqual(await owner.json('/api/tasks','POST',form([photo,doc],imageDraft),201),{id:imageTask});
  assert.equal(uploads.length, 1);
  const [photoFile, docFile] = (await owner.json(imagePath)).attachments;
  const photoRow = await store.db.collection('attachments').findOne({taskId:imageTask, name:photo.name});
  assert.equal(uploads[0].recordId, photoFile.id);
  assert.equal(photoRow.resourceId, uploads[0].id);
  assert.equal(photoFile.resourceId, undefined);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({fileId:photoFile.id}),0);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({fileId:docFile.id}),1);

  const thumbnail = (url:string) => url + '?preview=thumbnail';
  async function expectThumbnail(response:Response) {
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'image/webp');
    assert.equal(response.headers.get('content-disposition'),null);
    assert.match(response.headers.get('cache-control'),/no-store/);
    const {width,height} = await sharp(await response.arrayBuffer()).metadata();
    assert.deepEqual([width,height],[320,192]);
  }
  await expectThumbnail(await member.send(thumbnail(photoFile.url),'GET',undefined,{Range:'bytes=1-7'}));
  assert.equal((await anonymous.send(thumbnail(photoFile.url))).status,401);
  assert.equal((await guest.send(thumbnail(photoFile.url))).status,404);
  assert.equal((await member.send(thumbnail(docFile.url))).status,415);

  const fullPhoto = await member.send(photoFile.url);
  assert.equal(fullPhoto.status,200);
  assert.equal(fullPhoto.headers.get('content-type'),'application/octet-stream');
  assert.deepEqual(Buffer.from(await fullPhoto.arrayBuffer()),png);
  const partialPhoto = await member.send(photoFile.url,'GET',undefined,{Range:'bytes=1-7'});
  assert.equal(partialPhoto.status,206);
  assert.deepEqual(Buffer.from(await partialPhoto.arrayBuffer()),png.subarray(1,8));
  assert.equal((await anonymous.send(photoFile.url)).status,401);
  assert.equal((await guest.send(photoFile.url)).status,404);
  await guest.json(imagePath+'/files','POST',form([photo]),404);
  assert.equal(uploads.length,1);

  const imageVersion = (await owner.json('/api/state')).tasks.find(task=>task.id===imageTask).version;
  await owner.json(imagePath,'PATCH',form([photo],{version:imageVersion+1,title:'ข้อมูลเก่า'}),409);
  assert.equal(images.has(uploads[1].id),false);
  await owner.json(imagePath,'PATCH',form([photo],{version:imageVersion,title:'เปลี่ยนรายละเอียด'}));
  await member.json(imagePath+'/files','POST',form([photo]),201);
  const failedBatch = form([photo,new File([new Uint8Array(png)],'unavailable.png',{type:'image/png'})]);
  await member.json(imagePath+'/files','POST',failedBatch,503);
  assert.equal(images.has(uploads[4].id),false);
  assert.equal((await owner.json(imagePath)).attachments.length,4);

  const photoComment = form([photo]);
  photoComment.set('requestId','c'.repeat(32));
  const addedComment = await member.json(imagePath+'/comments','POST',photoComment,201);
  assert.deepEqual(await member.json(imagePath+'/comments','POST',photoComment,201),addedComment);
  const commentPhoto = (await owner.json(imagePath)).comments[0].attachments[0];
  assert.equal(commentPhoto.id,uploads[5].recordId);
  const commentDownload = await member.send(commentPhoto.url);
  assert.equal(commentDownload.status,200);
  assert.deepEqual(Buffer.from(await commentDownload.arrayBuffer()),png);
  assert.deepEqual(uploads.map(item=>item.model),[
    'TaskAttachment','TaskAttachment','TaskAttachment','TaskAttachment','TaskAttachment','TaskCommentAttachment',
  ]);

  privateStorageConfigured = false;
  const {ids:[mongoPhotoId]} = await member.json(imagePath+'/files','POST',form([photo,doc]),201);
  const mongoPhotoUrl = imagePath+'/files/'+mongoPhotoId;
  const mongoPhoto = await member.send(mongoPhotoUrl);
  assert.equal(mongoPhoto.status,200);
  assert.deepEqual(Buffer.from(await mongoPhoto.arrayBuffer()),png);
  assert.equal((await anonymous.send(mongoPhotoUrl)).status,401);
  assert.equal((await guest.send(mongoPhotoUrl)).status,404);
  const mongoPhotoRow = await store.db.collection('attachments').findOne({_id:mongoPhotoId});
  assert.equal(mongoPhotoRow.resourceId,undefined);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({fileId:mongoPhotoId}),1);

  const {id:mongoCommentId} = await member.json(imagePath+'/comments','POST',form([photo]),201);
  const mongoCommentPhoto = (await owner.json(imagePath)).comments.find(item=>item.id===mongoCommentId).attachments[0];
  const mongoCommentDownload = await owner.send(mongoCommentPhoto.url);
  assert.equal(mongoCommentDownload.status,200);
  assert.deepEqual(Buffer.from(await mongoCommentDownload.arrayBuffer()),png);
  await expectThumbnail(await owner.send(thumbnail(mongoCommentPhoto.url)));

  await owner.json(commentPhoto.url,'DELETE',undefined,403);
  await guest.json(mongoCommentPhoto.url,'DELETE',undefined,404);
  await member.json(mongoCommentPhoto.url.replace(mongoCommentId,addedComment.id),'DELETE',undefined,404);
  await member.json(mongoCommentPhoto.url,'DELETE');
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({fileId:mongoCommentPhoto.id}),0);
  assert.equal((await member.send(thumbnail(mongoCommentPhoto.url))).status,404);
  await member.json(commentPhoto.url,'DELETE');
  assert.equal(images.has(uploads[5].id),false);
  assert.equal((await owner.send(commentPhoto.url)).status,404);
  assert.ok((await owner.json(imagePath)).comments.every(comment=>!comment.attachments));

  await owner.json(photoFile.url,'DELETE');
  assert.equal(images.has(uploads[0].id),false);
  assert.equal((await member.send(photoFile.url)).status,404);
  assert.equal((await member.send(thumbnail(photoFile.url))).status,404);
  await owner.json(`/api/workspaces/${group.id}`,'DELETE');
  assert.equal(await store.db.collection('attachments').countDocuments({taskId:id}),0);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({taskId:id}),0);
  assert.equal(await store.db.collection('attachments').countDocuments({taskId:imageTask}),0);
  assert.equal(await store.db.collection('attachment_chunks').countDocuments({taskId:imageTask}),0);
  await t.waitFor(async () => {
    assert.equal(images.size,0);
    assert.equal(await store.db.collection('image_cleanup').countDocuments(),0);
  }, { timeout: 5000 });
});
