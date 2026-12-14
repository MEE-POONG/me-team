import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { defaultTheme, themePresets } from '../shared/theme.ts';
import { digest } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { ApiError } from './task-validation.ts';
import { testStore } from './test-mongo.ts';

test('a personal theme validates settings, saves its photo atomically, and survives changing sessions', async t => {
  const store = await testStore(t);
  const tokens = new Map<string, string>();
  for (const account of ['owner', 'second-session', 'other-account', 'demo']) {
    const userId = account === 'second-session' ? 'owner' : account;
    const token = randomBytes(32).toString('hex');
    tokens.set(account, token);
    if (account === userId) {
      await rows(store, 'users').insertOne({ _id: account, id: account, name: account, demo: Number(account === 'demo'), accent: 'green', mode: 'dark' });
    }
    await rows(store, 'sessions').insertOne({ _id: digest(token), userId, expiresAt: Date.now() + 3600000 });
  }
  const images = new Map<string, Buffer>();
  let uploadError = false;
  let duringUpload = async () => {};
  const service: ImageService = {
    async uploadImage(file, revision, modelName, fieldName) {
      assert.equal(modelName, 'UserTheme');
      assert.equal(fieldName, 'background');
      if (uploadError) throw new ApiError(502, 'Could not upload');
      await duringUpload();
      images.set(revision, Buffer.from(await file.arrayBuffer()));
      return { resourceId: revision, filename: file.name, size: file.size, mimeType: file.type };
    },
    async readImage(id) { return { mimeType: 'image/png', bytes: images.get(id)! }; },
    async deleteImage(id) { images.delete(id); },
  };
  const server = makeServer(store, service);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  function send(account: string, route: string, value?: object | FormData, method?: string) {
    const headers = new Headers();
    if (tokens.has(account)) headers.set('cookie', 'meteam_session=' + tokens.get(account));
    const multipart = value instanceof FormData;
    if (value && !multipart) headers.set('content-type', 'application/json');
    const body = multipart ? value : value ? JSON.stringify(value) : undefined;
    return fetch(origin + '/api/' + route, { method: method ?? (value ? 'PUT' : 'GET'), headers, body });
  }
  async function settings(account = 'owner') {
    return (await (await send(account, 'state')).json()).user;
  }
  function photo(theme: object, body: string) {
    const form = new FormData();
    form.set('theme', JSON.stringify(theme));
    form.set('image', new Blob([body], { type: 'image/png' }), 'background.png');
    return form;
  }

  assert.deepEqual((await settings()).theme, { ...defaultTheme, accent: 'green', mode: 'dark' });
  assert.equal((await send('', 'theme', defaultTheme)).status, 401);
  assert.equal((await send('owner', 'theme', { ...defaultTheme, accent: 'url(image)' })).status, 400);
  assert.equal((await send('owner', 'theme', { ...defaultTheme, font: 'unknown' })).status, 400);
  assert.equal((await send('owner', 'theme', { ...defaultTheme, custom: { background: 'url(image)' } })).status, 400);
  assert.equal((await send('owner', 'theme', { ...defaultTheme, custom: { textScale: 126 } })).status, 400);
  const appearance = { background: '#E9DFFB', surface: '#F5F0FF', navigation: '#E4DBEF', text: '#201734',
    textScale: 115, radius: 0, density: 'compact', shadow: 'flat', photoPosition: 'bottom', photoVeil: 83 };
  const custom = { ...defaultTheme, accent: '#FF6339', font: 'serif', cards: 'square', backdrop: 'grid', custom: appearance };
  const saved = await send('owner', 'theme', custom);
  assert.equal(saved.status, 200);
  const { version, theme } = await saved.json();
  assert.deepEqual(theme, { ...custom, accent: '#ff6339', custom: { ...appearance, background: '#e9dffb', surface: '#f5f0ff', navigation: '#e4dbef' } });
  assert.deepEqual((await settings('second-session')).theme, theme);
  assert.equal((await settings('other-account')).theme.accent, 'green');
  assert.equal((await send('second-session', 'theme', defaultTheme)).status, 409);
  const background = { ...theme, version, backdrop: 'photo', fit: 'repeat' };
  assert.equal((await send('owner', 'theme', background)).status, 400);
  assert.equal((await send('demo', 'theme', photo(background, 'demo image'))).status, 403);

  uploadError = true;
  assert.equal((await send('owner', 'theme', photo(background, 'failed'))).status, 502);
  assert.equal((await settings()).themeVersion, version);
  uploadError = false;
  const uploaded = await send('owner', 'theme', photo(background, 'theme image'));
  assert.equal(uploaded.status, 200);
  const { themeImageUrl, version: photoVersion } = await uploaded.json();
  const path = themeImageUrl.slice('/api/'.length);
  assert.equal((await settings('second-session')).themeImageUrl, themeImageUrl);
  const visible = await send('owner', path);
  assert.equal(visible.status, 200);
  assert.match(visible.headers.get('cache-control'), /no-store/);
  assert.equal(await visible.text(), 'theme image');
  assert.equal((await send('other-account', path)).status, 404);
  assert.equal((await send('', path)).status, 401);

  duringUpload = async () => {
    assert.equal((await send('second-session', 'settings', { accent: 'green', mode: 'system' }, 'PATCH')).status, 200);
  };
  assert.equal((await send('owner', 'theme', photo({ ...background, version: photoVersion }, 'losing upload'))).status, 409);
  assert.equal(images.size, 1);
  const latest = await settings();
  assert.equal(latest.theme.mode, 'system');
  assert.equal(latest.theme.accent, 'green');
  assert.equal(latest.themeImageUrl, themeImageUrl);
  assert.deepEqual(latest.theme.custom, theme.custom);
  const reset = await send('owner', 'theme', { ...defaultTheme, custom: {}, version: latest.themeVersion, removeImage: true });
  assert.equal(reset.status, 200);
  assert.equal(images.size, 0);
  assert.equal((await send('owner', path)).status, 404);
  assert.deepEqual((await settings('second-session')).theme, defaultTheme);

  const songkran = themePresets.find(preset => preset.id === 'songkran')!.theme;
  const festival = await send('owner', 'theme', { ...songkran, version: (await reset.json()).version });
  assert.equal(festival.status, 200);
  assert.deepEqual((await settings('second-session')).theme, songkran);
  assert.equal(songkran.font, 'kanit');
});
