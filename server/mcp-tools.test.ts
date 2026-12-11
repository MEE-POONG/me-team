import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { projectReadScope, registerMcpTools } from './mcp-tools.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('MCP returns only scoped task summaries and rechecks access on every tool call', async t => {
  const store = await testStore(t);
  const issuer = 'https://oauth.meteam.example.test';
  const sub = 'connected-subject';
  const workspaceId = 'team';
  const projectId = 'permitted-project';
  const userId = 'connected-account';
  await rows(store, 'users').insertOne({ _id: userId, demo: 0 });
  const member = { _id: 'member', userId, workspaceId, role: 'member' };
  await rows(store, 'members').insertOne(member);
  await rows(store, 'projects').insertMany([
    { _id: projectId, workspaceId, name: 'Allowed project', memberIds: [userId] },
    { _id: 'other-project', workspaceId, name: 'Other project', memberIds: [userId] },
  ]);
  const { hosts, replicaSet } = store.client.options;
  const grantCommand = (...args: string[]) => promisify(execFile)(process.execPath, ['server/mcp-grant.ts', ...args], {
    env: {
      ...process.env,
      MCP_OAUTH_ISSUER: issuer,
      DATABASE_URL: `mongodb://${hosts.join(',')}/${store.db.databaseName}?replicaSet=${replicaSet}`,
    },
  });
  await assert.rejects(grantCommand('grant', sub, 'other-account', projectId), /no project membership/);
  await grantCommand('grant', sub, userId, projectId);
  await rows(store, 'tasks').insertMany([
    ...Array.from({ length: 26 }, (_, index) => {
      const id = `task-${String(index).padStart(2, '0')}`;
      return { _id: id, projectId, workspaceId, title: id, status: 'todo', description: 'Private description' };
    }),
    { _id: 'a-trashed', projectId, workspaceId, title: 'Trash', deletedBatch: 'batch' },
    { _id: 'a-other', projectId: 'other-project', workspaceId, title: 'Unscoped' },
  ]);

  const server = new McpServer({ name: 'MeTeam test', version: '1.0.0' });
  registerMcpTools(server, { store, subject: { issuer, sub, scopes: [projectReadScope] } });
  const [caller, service] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'MeTeam test client', version: '1.0.0' });
  await server.connect(service);
  await client.connect(caller);
  t.after(async () => { await client.close(); await server.close(); });

  async function tasks(projectId: string, after?: string) {
    return client.callTool({ name: 'list_project_tasks', arguments: { projectId, after } });
  }
  const projects = await client.callTool({ name: 'list_projects' });
  assert.deepEqual(projects.structuredContent, {
    projects: [{ id: projectId, name: 'Allowed project', workspaceId }], nextCursor: null,
  });
  const first = (await tasks(projectId)).structuredContent as { tasks: Array<Record<string, unknown>>; nextCursor: string };
  assert.equal(first.tasks.length, 25);
  assert.deepEqual(first.tasks[0], { id: 'task-00', title: 'task-00', status: 'todo' });
  assert.equal(first.nextCursor, 'task-24');
  const last = (await tasks(projectId, first.nextCursor)).structuredContent as typeof first;
  assert.deepEqual(last.tasks.map(task => task.id), ['task-25']);
  assert.equal(last.nextCursor, null);
  assert.equal((await tasks('other-project')).isError, true);

  const board = rows(store,'tasks');
  await board.updateOne({_id:'task-00'},{$set:{parentId:null,workAccessRootId:'task-00',workAccess:{memberIds:[userId],revision:'r1'}}});
  await board.updateOne({_id:'task-01'},{$set:{parentId:'task-00',workAccessRootId:'task-00'}});
  assert.equal(((await tasks(projectId)).structuredContent as typeof first).tasks[0].id,'task-00');
  await board.updateOne({_id:'task-00'},{$set:{'workAccess.memberIds':[],'workAccess.revision':'r2'}});
  const revoked = (await tasks(projectId)).structuredContent as typeof first;
  assert.equal(revoked.tasks[0].id,'task-02');
  assert.equal(revoked.tasks.length,24);
  assert.equal(revoked.nextCursor,null);

  await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds: [] } });
  assert.equal((await tasks(projectId)).isError, true);
  await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds: [userId], workspaceId: 'new-team' } });
  await rows(store, 'members').insertOne({ ...member, _id: 'new-member', workspaceId: 'new-team' });
  assert.equal((await tasks(projectId)).isError, true);
  await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { workspaceId } });
  assert.equal((await tasks(projectId)).isError, undefined);
  await grantCommand('revoke', sub, projectId);
  assert.equal((await tasks(projectId)).isError, true);
});
