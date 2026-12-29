import assert from 'node:assert/strict';
import sharp from 'sharp';
import { test } from 'node:test';
import { ImageStorageNotConfiguredError } from './image-resource.ts';
import { deleteImage, MAX_IMAGE_BYTES, publicImageGone, readImage, uploadImage } from './resource.ts';

test('uploads small images as PUBLIC Cloudflare images and retains the legacy private download route', async t => {
  const oldEnv = process.env;
  process.env = {...oldEnv, ME_DB_API_BASE_URL: 'https://storage.example.test', ME_DB_API_KEY: 'test-key', ME_DB_PROJECT_CODE: 'ME-TEST'};
  t.after(() => { process.env = oldEnv; });
  const png = new Uint8Array(await sharp({create:{width:60,height:40,channels:4,background:'#318472'}}).png().toBuffer());
  const publicUrl = 'https://imagedelivery.net/account/test-image/public';
  let storedSize = 0;
  const id = 'abcdef0123456789abcdef01';
  const request = t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.origin, 'https://storage.example.test');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).get('x-api-key'), 'test-key');
    assert.equal(new Headers(options.headers).get('x-project-code'), 'ME-TEST');
    if (options.method === 'POST') {
      assert.equal(url.pathname, '/api/v1/files/upload');
      const body = options.body as FormData;
      assert.equal(body.get('projectCode'), 'ME-TEST');
      assert.equal(body.get('recordId'), 'comment-1');
      assert.equal(body.get('visibility'), 'PUBLIC');
      assert.equal((body.get('file') as File).name, 'image.png');
      const prepared = body.get('file') as File;
      storedSize = prepared.size;
      const metadata = await sharp(await prepared.arrayBuffer()).metadata();
      assert.deepEqual([metadata.width, metadata.height], [1080,1080]);
      return Response.json({file: {id, visibility:'PUBLIC', storageProvider:'CLOUDFLARE_IMAGES', url:publicUrl,
        mimeType:'image/png', size:storedSize}}, {status:201});
    }
    if (options.method === 'GET') {
      assert.equal(url.pathname, '/api/v1/files/' + id + '/content');
      return new Response(png, {headers: {'content-type': 'image/png', 'content-length': String(png.length)}});
    }
    assert.equal(options.method, 'DELETE');
    assert.equal(url.pathname, '/api/v1/files/' + id);
    return Response.json({success: true, data: {status: 'DELETED'}});
  });
  const file = new File([png], 'ภาพงาน.png', {type: 'image/png'});
  assert.deepEqual(await uploadImage(file, 'comment-1'), {resourceId: id, filename: file.name, mimeType: file.type, size: storedSize, publicUrl, imageId: 'test-image'});
  assert.deepEqual(await readImage(id), {bytes: Buffer.from(png), mimeType: file.type});
  await deleteImage(id);
  assert.equal(request.mock.callCount(), 3);
});

test('rejects mismatched image contents, oversize files and malformed Resource IDs before making a request', async t => {
  const request = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected external request'); });
  await assert.rejects(uploadImage(new File(['text'], 'test.png', {type: 'image/png'}), 'comment-1'), {status: 415});
  const large = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'large.png', {type: 'image/png'});
  await assert.rejects(uploadImage(large, 'comment-1'), {status: 413});
  await assert.rejects(readImage('../other'), {status: 404});
  assert.equal(request.mock.callCount(), 0);
});

test('restricted work images request private storage and never fall back to a public link',async t=>{
  const previous = process.env;
  process.env = {...previous,ME_DB_API_BASE_URL:'https://storage.example.test',ME_DB_API_KEY:'test-key',ME_DB_PROJECT_CODE:'WORK-TEST'};
  t.after(()=>{process.env = previous;});
  const png = new Uint8Array(await sharp({create:{width:64,height:64,channels:4,background:'#318472'}}).png().toBuffer());
  const file = new File([png],'private-work.png',{type:'image/png'});
  const id = 'abcdef0123456789abcdef02';
  let respondPublic = false;
  let privateStorageConfigured = true;
  const request = t.mock.method(globalThis,'fetch',async (url:URL,options:RequestInit)=>{
    if (options.method === 'DELETE') {
      assert.equal(url.pathname,`/api/v1/files/${id}`);
      return Response.json({data:{status:'DELETED'}});
    }
    const body = options.body as FormData;
    assert.equal(body.get('visibility'),'PRIVATE');
    assert.equal((body.get('file') as File).size,png.length);
    if (!privateStorageConfigured) return Response.json({error:{code:'PRIVATE_STORAGE_NOT_CONFIGURED'}},{status:503});
    return Response.json({file:{id,visibility:respondPublic ? 'PUBLIC' : 'PRIVATE',storageProvider:respondPublic ? 'CLOUDFLARE_IMAGES' : 'CLOUDFLARE_R2',
      mimeType:'image/png',size:png.length,url:'https://storage.example.test/private-content'}},{status:201});
  });
  assert.deepEqual(await uploadImage(file,'work-1','Task','image','PRIVATE'),{resourceId:id,filename:file.name,mimeType:file.type,size:png.length});
  respondPublic = true;
  await assert.rejects(uploadImage(file,'work-2','Task','image','PRIVATE'),{status:502});
  assert.equal(request.mock.callCount(),3);
  privateStorageConfigured = false;
  await assert.rejects(uploadImage(file,'work-3','Task','image','PRIVATE'),ImageStorageNotConfiguredError);
  delete process.env.ME_DB_API_KEY;
  await assert.rejects(uploadImage(file,'work-4','Task','image','PRIVATE'),ImageStorageNotConfiguredError);
  assert.equal(request.mock.callCount(),4);
});

test('retiring a legacy image checks its original delivery URL without credentials or redirects',async t=>{
  const previous = process.env;
  process.env = {...previous,ME_IMAGE_DELIVERY_ORIGIN:'https://cdn.example.test'};
  t.after(()=>{process.env = previous;});
  const oldUrl = 'https://cdn.example.test/account/legacy/public';
  let status = 200;
  const request = t.mock.method(globalThis,'fetch',async (url:URL,options:RequestInit)=>{
    assert.equal(url.href,oldUrl);
    assert.equal(options.redirect,'error');
    const headers = new Headers(options.headers);
    assert.equal(headers.has('x-api-key'),false);
    assert.equal(headers.has('authorization'),false);
    return new Response('',{status});
  });
  assert.equal(await publicImageGone(oldUrl),false);
  status = 404;
  assert.equal(await publicImageGone(oldUrl),true);
  status = 503;
  await assert.rejects(publicImageGone(oldUrl),{status:502});
  await assert.rejects(publicImageGone('https://different.example.test/x'),{status:502});
  assert.equal(request.mock.callCount(),3);
});
