import assert from 'node:assert/strict';
import sharp from 'sharp';
import { test } from 'node:test';
import { deleteImage, MAX_IMAGE_BYTES, readImage, uploadImage } from './resource.ts';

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
