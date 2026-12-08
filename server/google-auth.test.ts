import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { OAuth2Client } from 'google-auth-library';
import { createAccount, digest, register } from './accounts.ts';
import { makeServer } from './main.ts';
import { atomic, rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('Google sign-in completes new accounts and links existing accounts only after their password is verified',async t => {
  const store = await testStore(t);
  const server = makeServer(store);
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(typeof address === 'object' && address);
  const base = `http://127.0.0.1:${address.port}`;
  const config = {APP_BASE_URL:base,AUTH_GOOGLE_ID:'test-client',AUTH_GOOGLE_SECRET:'test-provider-secret',AUTH_SECRET:'test-flow-secret'};
  const previous = Object.entries(config).map(([name]) => [name,process.env[name]] as const);
  Object.assign(process.env,config);
  t.after(() => { for (const [name,value] of previous) value === undefined ? delete process.env[name] : process.env[name] = value; });

  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
  const certs = {fixture:publicKey.export({type:'spki',format:'pem'}) as string};
  t.mock.method(OAuth2Client.prototype,'getFederatedSignonCertsAsync',async () => ({certs,format:'PEM'}));
  const localFetch = globalThis.fetch;
  let exchanges = 0;
  let authParams:URLSearchParams;
  let identity = {sub:'google-sub',email:'fixture@gmail.com',email_verified:true,name:'Google Fixture'};
  let nonceOverride:string | undefined;
  t.mock.method(globalThis,'fetch',async (input:string,init:RequestInit) => {
    assert.equal(input,'https://oauth2.googleapis.com/token');
    assert.equal(init.method,'POST');
    const params = init.body as URLSearchParams;
    assert.equal(params.get('redirect_uri'),`${base}/api/auth/google/callback`);
    assert.equal(params.get('code'),'fixture-code');
    assert.equal(params.get('client_secret'),config.AUTH_GOOGLE_SECRET);
    const challenge = createHash('sha256').update(params.get('code_verifier')).digest('base64url');
    assert.equal(challenge,authParams.get('code_challenge'));
    exchanges++;
    const timestamp = Math.floor(Date.now()/1000);
    const claims = {iss:'https://accounts.google.com',aud:config.AUTH_GOOGLE_ID,iat:timestamp,exp:timestamp+120,
      nonce:nonceOverride ?? authParams.get('nonce'),...identity};
    const encoded = [ {alg:'RS256',kid:'fixture'},claims ].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
    const signature = sign('RSA-SHA256',Buffer.from(encoded),privateKey).toString('base64url');
    return Response.json({id_token:`${encoded}.${signature}`});
  });

  async function begin() {
    const response = await localFetch(`${base}/api/auth/google`,{redirect:'manual'});
    assert.equal(response.status,303);
    const redirect = new URL(response.headers.get('location'));
    assert.equal(redirect.origin,'https://accounts.google.com');
    assert.equal(redirect.searchParams.get('code_challenge_method'),'S256');
    assert.equal(redirect.searchParams.get('client_secret'),null);
    authParams = redirect.searchParams;
    const cookie = response.headers.getSetCookie()[0];
    assert.match(cookie,/HttpOnly; SameSite=Lax/);
    return cookie.split(';')[0];
  }

  async function callback(cookie:string,state:string = authParams.get('state')) {
    const params = new URLSearchParams({code:'fixture-code',state});
    const response = await localFetch(`${base}/api/auth/google/callback?${params}`,{redirect:'manual',headers:{Cookie:cookie}});
    assert.equal(response.status,303);
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    assert.ok(response.headers.getSetCookie().some(value => value.startsWith('meteam_google_flow=;') && value.includes('Max-Age=0')));
    return response;
  }

  function setupCookie(response:Response) {
    assert.equal(response.headers.get('location'),'/workspace?auth=google-setup');
    assert.ok(!response.headers.getSetCookie().some(cookie => cookie.startsWith('meteam_session=')));
    const cookie = response.headers.getSetCookie().find(value => value.startsWith('meteam_google_setup='));
    assert.match(cookie,/HttpOnly; SameSite=Lax/);
    return cookie.split(';')[0];
  }

  function post(path:string,data:object,cookie = '') {
    return localFetch(`${base}${path}`,{method:'POST',
      headers:{'Content-Type':'application/json',Origin:base,Cookie:cookie},body:JSON.stringify(data)});
  }

  const setupPath = '/api/auth/google/setup';
  const setupInfo = (cookie:string) => localFetch(`${base}${setupPath}`,{headers:{Cookie:cookie}});

  const localhost = `http://localhost:${address.port}`;
  process.env.APP_BASE_URL = localhost;
  const alternateOptions = await localFetch(`${base}/api/auth/options`);
  assert.deepEqual(await alternateOptions.json(),{google:true,googleOrigin:localhost});
  for (const path of ['/api/auth/google','/api/auth/google/callback']) {
    const alternateOrigin = await localFetch(`${base}${path}`,{redirect:'manual'});
    assert.equal(alternateOrigin.status,400);
    assert.equal(alternateOrigin.headers.get('location'),null);
    assert.deepEqual(alternateOrigin.headers.getSetCookie(),[]);
  }
  for (const origin of ['http://localhost:1','https://meteam.example','https://localhost']) {
    process.env.APP_BASE_URL = origin;
    const options = await localFetch(`${base}/api/auth/options`);
    assert.deepEqual(await options.json(),{google:false});
  }
  process.env.APP_BASE_URL = base;
  const canonicalOptions = await localFetch(`${base}/api/auth/options`);
  assert.deepEqual(await canonicalOptions.json(),{google:true});

  const invalid = await callback(await begin(),'invalid-state');
  assert.equal(invalid.headers.get('location'),'/workspace?auth=google-error');
  assert.equal(exchanges,0);

  const valid = await callback(await begin());
  const pending = setupCookie(valid);
  assert.equal(await rows(store,'users').countDocuments({googleSubject:identity.sub}),0);
  assert.deepEqual(await (await setupInfo(pending)).json(),{email:identity.email,username:'',usesExistingPassword:false});
  assert.equal((await setupInfo('')).status,410);
  const credentials = {username:'Google-Fixture',password:'fixture-password'};
  assert.equal((await post(setupPath,{...credentials,password:'short'},pending)).status,400);
  const completed = await post(setupPath,credentials,pending);
  assert.equal(completed.status,200);
  const session = completed.headers.getSetCookie().find(cookie => cookie.startsWith('meteam_session='));
  assert.ok(session);
  const account = await rows(store,'users').findOne({googleSubject:identity.sub});
  assert.equal(account.email,identity.email);
  assert.ok(account.emailVerifiedAt);
  assert.equal(account.username,'google-fixture');
  assert.ok(account.passwordHash);
  assert.deepEqual(await completed.json(),{id:account.id});
  assert.equal(account.recoveryCodes,undefined);
  assert.equal((await post(setupPath,credentials,pending)).status,410);
  const memberships = await rows(store,'members').countDocuments({userId:account.id,role:'owner'});
  assert.equal(memberships,1);
  const token = session.match(/^meteam_session=([a-f0-9]{64});/)[1];
  assert.equal((await rows(store,'sessions').findOne({_id:digest(token)})).userId,account.id);
  for (const identifier of [credentials.username.toUpperCase(),identity.email.toUpperCase()]) {
    const login = await post('/api/login',{identifier,password:credentials.password});
    assert.equal(login.status,200);
    assert.equal((await login.json()).id,account.id);
  }

  const repeat = await callback(await begin());
  assert.equal(repeat.headers.get('location'),'/workspace?auth=google-success');
  assert.equal(await rows(store,'users').countDocuments({googleSubject:identity.sub}),1);

  identity = {...identity,sub:'third-party',email:'fixture@example.test'};
  const unverified = await callback(await begin());
  assert.equal(unverified.headers.get('location'),'/workspace?auth=google-error&reason=email');
  assert.equal(await rows(store,'users').countDocuments({googleSubject:identity.sub}),0);

  identity = {...identity,sub:'collision',email:'existing@gmail.com'};
  const owner = await atomic(store,tx => register(tx,{name:'Existing',email:identity.email,password:'fixture-password'}));
  const conflict = await callback(await begin());
  const linkCookie = setupCookie(conflict);
  assert.deepEqual(await (await setupInfo(linkCookie)).json(),{email:identity.email,username:'',usesExistingPassword:true});
  assert.equal((await post(setupPath,{username:'existing',currentPassword:'incorrect-password'},linkCookie)).status,401);
  assert.equal((await rows(store,'users').findOne({_id:owner})).googleSubject,undefined);
  assert.equal((await post(setupPath,{username:'GOOGLE-FIXTURE',currentPassword:'fixture-password'},linkCookie)).status,409);
  const attached = await post(setupPath,{username:'existing',currentPassword:'fixture-password'},linkCookie);
  assert.equal(attached.status,200);
  assert.equal((await attached.json()).id,owner);
  assert.equal((await rows(store,'users').findOne({_id:owner})).googleSubject,identity.sub);
  assert.equal(await rows(store,'members').countDocuments({userId:owner,role:'owner'}),1);
  assert.equal((await callback(await begin())).headers.get('location'),'/workspace?auth=google-success');
  identity = {...identity,sub:'other-google-account'};
  assert.equal((await callback(await begin())).headers.get('location'),'/workspace?auth=google-error&reason=existing');

  identity = {...identity,sub:'legacy-google',email:'legacy@gmail.com'};
  const legacyId = await atomic(store,tx => createAccount(tx,{googleSubject:identity.sub,email:identity.email,name:'Legacy'}));
  const legacySetup = setupCookie(await callback(await begin()));
  const legacy = await post(setupPath,{username:'legacy',password:'legacy-new-password'},legacySetup);
  assert.equal(legacy.status,200);
  assert.equal((await legacy.json()).id,legacyId);

  nonceOverride = 'different-nonce';
  assert.equal((await callback(await begin())).headers.get('location'),'/workspace?auth=google-error');
});
