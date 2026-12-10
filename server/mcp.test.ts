import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type RequestListener } from 'node:http';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { makeApiHandler } from './main.ts';
import { rows } from './mongo.ts';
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

test('MCP serves stateless SDK requests with a scoped access token and publishes resource metadata',async t => {
  const names = ['APP_BASE_URL','MCP_OAUTH_ISSUER','MCP_OAUTH_JWKS_URL'];
  const previous = names.map(name => process.env[name]);
  for (const name of names) delete process.env[name];
  t.after(() => names.forEach((name,index) => {
    if (previous[index] === undefined) delete process.env[name];
    else process.env[name] = previous[index];
  }));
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
