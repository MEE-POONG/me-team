import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type RequestListener } from 'node:http';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAccount, hashPassword } from './accounts.ts';
import { makeApiHandler } from './main.ts';
import { atomic, rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

async function listen(t:TestContext, handler:RequestListener) {
  const server = createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}

function clearMcpEnvironment(t:TestContext) {
  const names = ['APP_BASE_URL','MCP_OAUTH_ISSUER','MCP_OAUTH_JWKS_URL','MCP_PROJECT_TOKENS_ENABLED'];
  const previous = names.map(name => process.env[name]);
  for (const name of names) delete process.env[name];
  t.after(() => names.forEach((name,index) => {
    if (previous[index] === undefined) delete process.env[name];
    else process.env[name] = previous[index];
  }));
}

test('MCP serves stateless SDK requests with a scoped access token and publishes resource metadata',async t => {
  clearMcpEnvironment(t);
  const store = await testStore(t);
  const origin = await listen(t,makeApiHandler(store));
  const endpoint = origin+'/api/mcp';
  const metadata = origin+'/.well-known/oauth-protected-resource/api/mcp';
  const disabled = await fetch(endpoint);
  assert.equal(disabled.status,404);
  await disabled.json();
  const key = await generateKeyPair('RS256');
  const signer = await generateKeyPair('RS256');
  const jwk = await exportJWK(key.publicKey);
  const issuer = await listen(t,(_req,res) => res.writeHead(200,{'Content-Type':'application/json'})
    .end(JSON.stringify({keys:[{...jwk,kid:'test-key',use:'sig',alg:'RS256'}]})));
  process.env.APP_BASE_URL = origin;
  process.env.MCP_OAUTH_ISSUER = issuer;
  process.env.MCP_OAUTH_JWKS_URL = issuer+'/jwks';
  const scope = 'meteam:project:read';
  const issue = (override:Record<string,unknown> = {},options:{typ?:string; falseSigner?:boolean} = {}) => new SignJWT({
    iss:issuer,sub:'integration-1',aud:endpoint,exp:Math.floor(Date.now()/1000)+120,scope,...override,
  }).setProtectedHeader({alg:'RS256',typ:options.typ ?? 'at+jwt',kid:'test-key'})
    .sign(options.falseSigner ? signer.privateKey : key.privateKey);

  const discover = await fetch(metadata);
  assert.equal(discover.status,200);
  assert.deepEqual(await discover.json(),{
    resource:endpoint,authorization_servers:[issuer],scopes_supported:[scope],bearer_methods_supported:['header'],
  });
  const post = async (token?:string,headers:Record<string,string> = {},body = '{}') =>
    fetch(endpoint,{
      method:'POST',body,headers:{
        'Content-Type':'application/json',Accept:'application/json, text/event-stream',
        ...(token ? {Authorization:`Bearer ${token}`} : {}),...headers,
      },
    });
  const anonymous = await post(undefined,{Cookie:'meteam-session=ignored'});
  assert.equal(anonymous.status,401);
  assert.match(anonymous.headers.get('www-authenticate') ?? '',/resource_metadata=/);
  assert.ok(anonymous.headers.get('www-authenticate')?.includes(metadata));
  await anonymous.json();
  for (const token of await Promise.all([
    issue({aud:origin}),issue({iss:'https://issuer.invalid'}),issue({exp:1}),issue({exp:undefined}),
    issue({sub:''}),issue({sub:123}),issue({}, {typ:'JWT'}),issue({}, {falseSigner:true}),
  ])) {
    const invalid = await post(token);
    assert.equal(invalid.status,401);
    assert.match(invalid.headers.get('www-authenticate') ?? '',/error="invalid_token"/);
    await invalid.json();
  }
  const unscoped = await post(await issue({scope:'unrelated'}));
  assert.equal(unscoped.status,403);
  assert.match(unscoped.headers.get('www-authenticate') ?? '',/error="insufficient_scope"/);
  await unscoped.json();
  const token = await issue();
  const headers = {Authorization:`Bearer ${token}`};
  const crossOrigin = await post(token,{Origin:'https://other.invalid'});
  assert.equal(crossOrigin.status,403);
  await crossOrigin.json();
  const otherHost = await new Promise<number | undefined>((resolve,reject) => {
    const req = request(endpoint,{headers:{Host:'other.invalid'}},res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.once('error',reject);
    req.end();
  });
  assert.equal(otherHost,403);
  const tooLarge = await post(token,{},JSON.stringify({padding:'x'.repeat(66000)}));
  assert.equal(tooLarge.status,413);
  await tooLarge.json();
  const stream = await fetch(endpoint,{headers:{...headers,Accept:'text/event-stream'}});
  assert.equal(stream.status,405);
  await stream.json();
  await rows(store,'users').insertOne({_id:'owner',demo:false});
  await rows(store,'members').insertOne({_id:'membership',userId:'owner',workspaceId:'workspace',role:'owner'});
  await rows(store,'projects').insertOne({_id:'project',workspaceId:'workspace',name:'Pilot project',memberIds:['owner']});
  await rows(store,'tasks').insertOne({_id:'task',projectId:'project',workspaceId:'workspace',title:'Pilot task',status:'todo'});
  await rows(store,'mcp_project_grants').insertOne({
    _id:'grant',issuer,subject:'integration-1',userId:'owner',projectId:'project',workspaceId:'workspace',
  });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers}});
  const client = new Client({name:'me-team-mcp-test',version:'1.0.0'});
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name,'MeTeam');
    assert.equal(transport.sessionId,undefined);
    const listing = await client.listTools();
    assert.ok(listing.tools.length);
    assert.ok(listing.tools.every(tool => tool.annotations?.readOnlyHint === true));
    const result = await client.callTool({name:'list_project_tasks',arguments:{projectId:'project'}});
    assert.deepEqual(result.structuredContent,{
      project:{id:'project',workspaceId:'workspace',name:'Pilot project'},
      tasks:[{id:'task',title:'Pilot task',status:'todo'}],nextCursor:null,
    });
  } finally {
    await client.close();
  }
});

test('MeTeam login can issue, use and revoke a project MCP token over HTTP', async t => {
  clearMcpEnvironment(t);
  const store = await testStore(t);
  const origin = await listen(t, makeApiHandler(store));
  const endpoint = origin + '/api/mcp';
  process.env.APP_BASE_URL = origin;
  const password = 'mcp-fixture-password-17';
  const passwordHash = await hashPassword(password);
  const createUser = (email: string) => atomic(store, tx => createAccount(tx, { name: email, email, passwordHash }));
  const member = await createUser('member@example.test');
  const owner = await createUser('owner@example.test');
  const outsider = await createUser('outsider@example.test');
  const workspace = await rows(store, 'members').findOne({ userId: owner });
  assert.ok(workspace?.workspaceId);
  const workspaceId = workspace.workspaceId;
  const projectId = 'selected-project';
  const otherId = 'another-project';
  await rows(store, 'members').insertOne({ _id: 'fixture-member', userId: member, workspaceId, role: 'member' });
  await rows(store, 'projects').insertMany([
    { _id: projectId, workspaceId, name: 'Project for AI', memberIds: [member] },
    { _id: otherId, workspaceId, name: 'Another project in the same workspace', memberIds: [member] },
  ]);
  await rows(store, 'tasks').insertOne({
    _id: 'visible-task', workspaceId, projectId, title: 'Visible summary', status: 'todo', description: 'Hidden details',
  });
  async function login(email: string) {
    const response = await fetch(origin + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    await response.json();
    return cookie;
  }
  const [memberCookie, ownerCookie, outsiderCookie] = await Promise.all([
    login('member@example.test'), login('owner@example.test'), login('outsider@example.test'),
  ]);
  const adminApi = `/api/projects/${projectId}/mcp-tokens`;
  const manage = (cookie: string, method: string, id = '', requestOrigin = origin) => fetch(origin + adminApi + id, {
    method, headers: { Cookie: cookie, Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify({ name: 'Codex fixture' }) : undefined,
  });
  assert.equal((await manage(memberCookie, 'GET')).status, 503);
  process.env.MCP_PROJECT_TOKENS_ENABLED = 'true';
  assert.equal((await manage(outsiderCookie, 'POST')).status, 404);
  assert.equal((await manage(memberCookie, 'POST', '', 'https://other.example.test')).status, 403);
  assert.equal((await fetch(endpoint, { headers: { Cookie: memberCookie } })).status, 401);
  async function issue() {
    const response = await manage(memberCookie, 'POST');
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }
  const { connection, token } = await issue();
  assert.match(token, /^meteam_mcp_[A-Za-z0-9_-]{43}$/);
  const record = await rows(store, 'mcp_project_tokens').findOne({ _id: connection.id });
  assert.match(record?.digest, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(record).includes(token), false);
  assert.equal(Date.parse(connection.expiresAt) - Date.parse(connection.createdAt), 30 * 24 * 60 * 60 * 1000);
  assert.deepEqual(await (await manage(memberCookie, 'GET')).json(), { endpoint, connections: [connection] });
  assert.deepEqual(await (await manage(ownerCookie, 'GET')).json(), { endpoint, connections: [] });
  assert.equal((await manage(ownerCookie, 'DELETE', '/' + connection.id)).status, 200);
  assert.ok(await rows(store, 'mcp_project_tokens').findOne({ _id: connection.id }));

  const headers = { Authorization: `Bearer ${token}` };
  const otherOrigin = await listen(t, makeApiHandler(store));
  process.env.APP_BASE_URL = otherOrigin;
  assert.equal((await fetch(otherOrigin + '/api/mcp', { headers })).status, 401);
  process.env.APP_BASE_URL = origin;
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers } });
  const client = new Client({ name: 'MeTeam project token test', version: '1.0.0' });
  const callTasks = (id: string) => client.callTool({ name: 'list_project_tasks', arguments: { projectId: id } });
  try {
    await client.connect(transport);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['list_project_tasks', 'list_projects']);
    assert.deepEqual((await client.callTool({ name: 'list_projects' })).structuredContent, {
      projects: [{ id: projectId, workspaceId, name: 'Project for AI' }], nextCursor: null,
    });
    assert.deepEqual((await callTasks(projectId)).structuredContent, {
      project: { id: projectId, workspaceId, name: 'Project for AI' },
      tasks: [{ id: 'visible-task', title: 'Visible summary', status: 'todo' }], nextCursor: null,
    });
    assert.equal((await callTasks(otherId)).isError, true);
    await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds: [] } });
    assert.equal((await callTasks(projectId)).isError, true);
    await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds: [member] } });
    await rows(store, 'members').insertOne({ _id: 'second-membership', userId: member, workspaceId: 'other-workspace', role: 'member' });
    await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { workspaceId: 'other-workspace' } });
    assert.equal((await callTasks(projectId)).isError, true);
    assert.deepEqual(await (await manage(memberCookie, 'GET')).json(), { endpoint, connections: [] });
    await rows(store, 'projects').updateOne({ _id: projectId }, { $set: { workspaceId } });
    assert.equal((await manage(memberCookie, 'DELETE', '/' + connection.id)).status, 200);
    assert.equal((await fetch(endpoint, { headers })).status, 401);
  } finally {
    await client.close();
  }

  const expired = await issue();
  await rows(store, 'mcp_project_tokens').updateOne({ _id: expired.connection.id }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await fetch(endpoint, { headers: { Authorization: `Bearer ${expired.token}` } })).status, 401);
  const beforePasswordChange = await issue();
  const changed = await fetch(origin + '/api/profile/password', {
    method: 'POST', headers: { Cookie: memberCookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: password, password: 'replacement-fixture-password' }),
  });
  assert.equal(changed.status, 200);
  assert.equal((await fetch(endpoint, { headers: { Authorization: `Bearer ${beforePasswordChange.token}` } })).status, 401);
});
