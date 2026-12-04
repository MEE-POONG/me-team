import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteImage, MAX_IMAGE_BYTES, readImage, uploadImage } from './resource.ts';

test('uses private Resource upload and download routes and keeps the original filename locally', async t => {
  const oldEnv = process.env;
  process.env = {...oldEnv, ME_DB_API_BASE_URL: 'https://storage.example.test', ME_DB_API_KEY: 'test-key', ME_DB_PROJECT_CODE: 'ME-TEST'};
  t.after(() => { process.env = oldEnv; });
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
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
      assert.equal(body.get('visibility'), 'PRIVATE');
      assert.equal((body.get('file') as File).name, 'image.png');
      return Response.json({file: {id, visibility: 'PRIVATE', mimeType: 'image/png', size: png.length}}, {status: 201});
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
  assert.deepEqual(await uploadImage(file, 'comment-1'), {resourceId: id, filename: file.name, mimeType: file.type, size: file.size});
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
