import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { MongoClient } from 'mongodb';
import { makeServer } from './main.ts';

test('readiness is public and reports MongoDB availability', async t => {
  const client = new MongoClient('mongodb://127.0.0.1:1');
  const db = client.db('meteam_health_test');
  const ping = t.mock.method(db,'command',(async () => ({ok:1})) as typeof db.command);
  const server = makeServer({db});
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await client.close();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  const ready = await fetch(`${base}/api/health/ready`,{redirect:'manual'});
  assert.equal(ready.status,200);
  assert.equal(ready.headers.get('cache-control'),'no-store');
  assert.equal(ready.headers.get('set-cookie'),null);
  assert.deepEqual(await ready.json(),{ok:true});
  const [command,options] = ping.mock.calls[0].arguments;
  assert.deepEqual(command,{ping:1});
  assert.ok(options?.signal instanceof AbortSignal);

  const head = await fetch(`${base}/api/health/ready`,{method:'HEAD',redirect:'manual'});
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');

  ping.mock.mockImplementationOnce(async () => { throw new Error('Internal MongoDB error'); });
  const unavailable = await fetch(`${base}/api/health/ready`,{redirect:'manual'});
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('cache-control'),'no-store');
  assert.deepEqual(await unavailable.json(),{ok:false});

  const state = await fetch(`${base}/api/state`,{redirect:'manual'});
  assert.equal(state.status,401);
  await state.json();
});
