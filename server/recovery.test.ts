import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import nodemailer from 'nodemailer';
import { authenticate, digest, register } from './accounts.ts';
import { makeServer } from './main.ts';
import { atomic, rows } from './mongo.ts';
import { issueRecoveryCodes, requestPasswordReset, resetPassword, rotateRecoveryCodes } from './recovery.ts';
import { recoveryMail } from './recovery-mail.ts';
import { testStore } from './test-mongo.ts';

const email = 'recovery@example.test';
const password = 'initial-password-test';
const replacement = 'replacement-password-test';

function readResetMessage(message:{subject:string;text:string}) {
  const reference = message.subject.match(/\[([A-F\d]{6}-[A-F\d]{6})\]$/)?.[1];
  const code = message.text.match(/^รหัสตั้งรหัสผ่านใหม่ (\d{8})$/m)?.[1];
  assert.ok(reference && code);
  assert.ok(message.text.includes(`เลขอ้างอิง ${reference}`));
  return {reference,code};
}

async function legacyResetToken(store:Awaited<ReturnType<typeof testStore>>,id:string) {
  const token = randomBytes(32).toString('hex');
  await rows(store,'users').updateOne({_id:id},{$set:{passwordReset:{hash:digest(token),email,expiresAt:Date.now()+60_000}}});
  return token;
}

async function fixture(t:TestContext) {
  const store = await testStore(t);
  const id = await atomic(store,s => register(s,{name:'ทดสอบ',email,password}));
  const raw = randomBytes(32).toString('hex');
  await rows(store,'sessions').insertOne({_id:digest(raw),digest:digest(raw),userId:id,expiresAt:Date.now()+86400000});
  const req = {headers:{cookie:'meteam_session='+raw}} as IncomingMessage;
  return {store,id,req};
}

test('password recovery codes require an authenticated account, rotate after confirmation, and reset exactly once', async t => {
  const {store,id,req} = await fixture(t);
  const original = await atomic(store,s => issueRecoveryCodes(s,id));
  await assert.rejects(rotateRecoveryCodes(store,{headers:{}} as IncomingMessage,password),{status:401});
  await assert.rejects(rotateRecoveryCodes(store,req,'incorrect-password'),{status:401});
  const {codes} = await rotateRecoveryCodes(store,req,password);
  assert.equal(codes.length,6);
  assert.equal(new Set(codes).size,6);
  const saved = await rows(store,'users').findOne({_id:id},{projection:{recoveryCodes:1}});
  assert.equal(saved.recoveryCodes.hashes.length,codes.length);
  assert.ok(saved.recoveryCodes.hashes.every(value => /^[a-f\d]{64}$/.test(value)));
  assert.ok(saved.recoveryCodes.expiresAt > Date.now());
  assert.ok(!JSON.stringify(saved).includes(codes[0]));
  await assert.rejects(resetPassword(store,{email,code:original[0],password:replacement}),{status:400});
  await assert.rejects(resetPassword(store,{email:'other@example.test',code:codes[0],password:replacement}),{status:400});
  await assert.rejects(resetPassword(store,{email,code:codes[0],password:'short'}),{status:400});
  const token = await legacyResetToken(store,id);
  const proof = {email:email.toUpperCase(),code:codes[0].toLowerCase(),password:replacement};
  const attempts = await Promise.allSettled([resetPassword(store,proof),resetPassword(store,proof)]);
  assert.equal(attempts.filter(item => item.status==='fulfilled').length,1);
  assert.equal(attempts.find(item => item.status==='rejected').reason.status,400);
  await assert.rejects(resetPassword(store,{email,code:codes[1],password}),{status:400});
  await assert.rejects(resetPassword(store,{token,password}),{status:400});
  assert.equal(await rows(store,'sessions').countDocuments({userId:id}),0);
  await assert.rejects(atomic(store,s => authenticate(s,{email,password})),{status:401});
  assert.equal(await atomic(store,s => authenticate(s,{email,password:replacement})),id);
});

test('email reset API waits for SMTP, suppresses duplicate sends, and accepts only the latest code',async t => {
  const {store,id} = await fixture(t);
  const deliveries:{subject:string;text:string;html:string;to:{address:string}}[] = [];
  const received:typeof deliveries = [];
  const firstStarted = Promise.withResolvers<void>();
  const firstDelivery = Promise.withResolvers<void>();
  t.mock.method(nodemailer,'createTransport',() => ({async sendMail(message:typeof deliveries[number]) {
    deliveries.push(message);
    if (deliveries.length === 1) {
      firstStarted.resolve();
      await firstDelivery.promise;
    }
    received.push(message);
  }}));
  const smtp = {SMTP_URL:'smtps://smtp.example.test',SMTP_FROM:'mailer@example.test'};
  for (const [key,value] of Object.entries(smtp)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const server = makeServer(store);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path:string,body:unknown) => fetch(`${origin}/api/${path}`,{
    method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body),
  });
  async function request(address:string) {
    const response = await post('password/forgot',{email:address});
    assert.equal(response.status,200);
    const data = await response.json();
    return data;
  }

  const first = post('password/forgot',{email:email.toUpperCase()});
  try {
    await Promise.race([firstStarted.promise,first.then(() => assert.fail('HTTP response arrived before SMTP completed'))]);
    const [duplicate,unknown] = await Promise.all([post('password/forgot',{email}),request('nobody@example.test')]);
    assert.equal(duplicate.status,409);
    assert.deepEqual(unknown,{ok:true,member:false,emailAvailable:false});
    assert.deepEqual(await request('nobody@example.test'),unknown);
    assert.equal(await rows(store,'password_reset_requests').countDocuments({_id:digest('nobody@example.test')}),0);
    assert.equal(deliveries.length,1);
    assert.equal(deliveries[0].to.address,email);
    const firstProof = readResetMessage(deliveries[0]);
    assert.ok(deliveries[0].html.includes(`>${firstProof.code}<`));
    assert.ok(deliveries[0].html.includes(`>${firstProof.reference}<`));
    assert.match(deliveries[0].html,/src="cid:logo@meteam"/);
    assert.equal(received.length,0);
    const requests = rows(store,'password_reset_requests');
    const key = {_id:digest(email)};
    const saved = (await requests.findOne(key)).challenge;
    assert.match(saved.codeHash,/^[a-f\d]{32}\.[a-f\d]{128}$/);
    assert.equal(saved.expiresAt.getTime()-saved.resendAt.getTime(),14*60_000);
    await requests.updateOne(key,{$set:{'challenge.resendAt':new Date(0)}});
    const second = await request(email);
    assert.notEqual(second.reference,firstProof.reference);
    const latestProof = readResetMessage(received[0]);
    assert.equal(latestProof.reference,second.reference);
    firstDelivery.resolve();
    assert.equal((await first).status,409);
    assert.equal(readResetMessage(received[1]).reference,firstProof.reference);
    assert.deepEqual(await request(email),second);
    assert.equal(deliveries.length,2);

    const reset = (proof:{reference:string;code:string}) => post('password/reset',{email,...proof,password:replacement});
    assert.equal((await reset(firstProof)).status,400);
    const success = await reset(latestProof);
    assert.equal(success.status,200);
    assert.match(success.headers.get('set-cookie'),/^meteam_session=;/);
    assert.equal((await reset(latestProof)).status,400);
    assert.equal(await rows(store,'sessions').countDocuments({userId:id}),0);
    assert.equal((await post('login',{email,password:replacement})).status,200);
    assert.equal((await post('login',{email,password})).status,401);
  } finally {
    firstDelivery.resolve();
    await first.catch(() => {});
  }
});

test('SMTP rejection allows immediate retry and preserves a previously delivered code',async t => {
  const {store} = await fixture(t);
  const requests = rows(store,'password_reset_requests');
  const key = {_id:digest(email)};
  const rejected = {async send() { throw new Error('SMTP rejected message'); }};
  await assert.rejects(requestPasswordReset(store,email,rejected),{status:502});
  assert.equal(await requests.countDocuments(key),0);

  let delivered:{reference:string;code:string};
  const result = await requestPasswordReset(store,email,{async send(_email,subject,text) {
    delivered = readResetMessage({subject,text});
  }});
  assert.deepEqual(result,{ok:true,emailAvailable:true,reference:delivered.reference});
  assert.equal((await requests.findOne(key)).challenge.deliveryPending,undefined);

  const resendAt = new Date(0);
  await requests.updateOne(key,{$set:{'challenge.resendAt':resendAt}});
  await assert.rejects(requestPasswordReset(store,email,rejected),{status:502});
  const restored = (await requests.findOne(key)).challenge;
  assert.equal(restored.reference,delivered.reference);
  assert.deepEqual(restored.resendAt,resendAt);
  assert.deepEqual(await resetPassword(store,{email,...delivered,password:replacement}),{ok:true});
});

test('email reset codes enforce expiration, attempt limits and the current account credentials',async t => {
  const {store,id} = await fixture(t);
  let proof:{reference:string;code:string};
  assert.deepEqual(await requestPasswordReset(store,email,null),{ok:true,emailAvailable:false});
  await requestPasswordReset(store,email,{async send(_email,subject,text) { proof = readResetMessage({subject,text}); }});
  const requests = rows(store,'password_reset_requests');
  const key = {_id:digest(email)};
  const saved = (await requests.findOne(key)).challenge;
  const reset = (code = proof.code) => resetPassword(store,{email,...proof,code,password:replacement});
  await requests.updateOne(key,{$set:{'challenge.expiresAt':new Date(0)}});
  await assert.rejects(reset(),{status:400});
  await requests.updateOne(key,{$set:{challenge:saved}},{upsert:true});
  const expiredAfterPasswordChange = await legacyResetToken(store,id);
  const wrongCode = proof.code === '00000000' ? '11111111' : '00000000';
  for (let attempt = 0; attempt < 5; attempt++) await assert.rejects(reset(wrongCode),{status:400});
  assert.equal((await requests.findOne(key)).challenge.attempts,5);
  await assert.rejects(reset(),{status:400});
  await requests.updateOne(key,{$set:{'challenge.attempts':0}});
  await resetPassword(store,{token:expiredAfterPasswordChange,password:replacement});
  await assert.rejects(reset(),{status:400});
});

test('existing reset links still enforce expiration and current email', async t => {
  const {store,id} = await fixture(t);
  const token = await legacyResetToken(store,id);
  const users = rows(store,'users');
  const original = (await users.findOne({_id:id})).passwordReset;
  await users.updateOne({_id:id},{$set:{'passwordReset.expiresAt':Date.now()-1}});
  await assert.rejects(resetPassword(store,{token,password:replacement}),{status:400});
  await users.updateOne({_id:id},{$set:{passwordReset:original,email:'changed@example.test'}});
  await assert.rejects(resetPassword(store,{token,password:replacement}),{status:400});
  await users.updateOne({_id:id},{$set:{email}});
  const codes = await atomic(store,s => issueRecoveryCodes(s,id));
  await users.updateOne({_id:id},{$set:{'recoveryCodes.expiresAt':Date.now()-1}});
  await assert.rejects(resetPassword(store,{email,code:codes[0],password:replacement}),{status:400});
  assert.deepEqual(await resetPassword(store,{token,password:replacement}),{ok:true});
  await assert.rejects(resetPassword(store,{token,password}),{status:400});
});

test('email recovery uses SMTP without an application base URL', () => {
  const config = {SMTP_FROM:'team@example.test',SMTP_URL:'smtps://server.example'};
  assert.ok(recoveryMail(config));
  assert.equal(recoveryMail({...config,SMTP_URL:''}),null);
});
