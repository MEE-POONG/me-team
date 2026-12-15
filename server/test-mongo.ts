import { after, type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { openMongo } from './mongo.ts';

let replica:Promise<MongoMemoryReplSet> | undefined;
after(async () => { if (replica) await (await replica).stop(); });

export async function testMongoUri() {
  replica ??= MongoMemoryReplSet.create({binary:{version:'8.0.17'},replSet:{count:1}});
  return (await replica).getUri('meteam_test_'+randomUUID().replaceAll('-',''));
}

export async function testStore(t:TestContext) {
  const store = await openMongo(await testMongoUri());
  t.after(() => store.client.close());
  return store;
}

