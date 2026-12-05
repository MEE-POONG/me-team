import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import nodemailer from 'nodemailer';
import { beginEmailVerification, confirmEmailVerification, resendEmailVerification } from './email-verification.ts';
import { makeServer } from './main.ts';
import { appMail, verificationMail, type MailSender } from './recovery-mail.ts';
import { rows, type Store } from './mongo.ts';
import { testStore } from './test-mongo.ts';

const account = {name:'ผู้ใช้สำหรับทดสอบ',email:'confirmation@example.test',passwordHash:'test-password-hash'};

function inbox() {
  const messages:{email:string;code:string}[] = [];
  const mail:MailSender = {async send(email,_subject,text) {
    const code = text.match(/\b\d{8}\b/)?.[0];
    assert.ok(code);
    messages.push({email,code});
  }};
  return {mail,messages};
}

test('email confirmation keeps a pending signup separate and consumes its code once',async t => {
  const store = await testStore(t);
  const {mail,messages} = inbox();
  const pending = await beginEmailVerification(store,account,mail);
  assert.equal(pending.verificationRequired,true);
  assert.equal(pending.email,account.email);
  assert.match(pending.challengeId,/^[a-f0-9]{64}$/);
  assert.equal(messages[0].email,account.email);
  assert.equal(await rows(store,'users').countDocuments(),0);
  const challenge = await rows(store,'email_verifications').findOne();
  assert.notEqual(challenge._id,pending.challengeId);
  assert.match(challenge.codeHash,/^[a-f0-9]{64}$/);
  assert.notEqual(challenge.codeHash,messages[0].code);

  const create = async (tx:Store,details:typeof account) => {
    assert.deepEqual(details,account);
    await rows(tx,'users').insertOne({_id:'confirmed',...details},{session:tx.session});
    return details.email;
  };
  const attempts = await Promise.allSettled(Array.from({length:2},() =>
    confirmEmailVerification(store,pending.challengeId,messages[0].code,create)));
  assert.deepEqual(attempts.filter(attempt => attempt.status === 'fulfilled'),[{status:'fulfilled',value:account.email}]);
  assert.equal(attempts.find(attempt => attempt.status === 'rejected').reason.status,400);
  assert.equal(await rows(store,'users').countDocuments(),1);
  assert.equal(await rows(store,'email_verifications').countDocuments(),0);
});

test('email confirmation limits resends and guesses and rejects expired challenges',async t => {
  const store = await testStore(t);
  const {mail,messages} = inbox();
  const challenges = rows(store,'email_verifications');
  const {challengeId} = await beginEmailVerification(store,account,mail);
  const create = async () => 'confirmed';
  const wrongCode = (code:string) => code === '00000000' ? '11111111' : '00000000';
  await assert.rejects(resendEmailVerification(store,challengeId,mail),{status:429});
  await assert.rejects(beginEmailVerification(store,account,mail),{status:429});
  await assert.rejects(confirmEmailVerification(store,challengeId,wrongCode(messages[0].code),create),{status:400});
  await challenges.updateOne({},{$set:{issuedAt:new Date(Date.now()-61_000)}});
  const originalCodeHash = (await challenges.findOne()).codeHash;
  await assert.rejects(resendEmailVerification(store,challengeId,mail),{status:429});
  assert.equal((await challenges.findOne()).codeHash,originalCodeHash);
  await rows(store,'email_verification_deliveries').updateOne({},{$set:{expiresAt:new Date(Date.now()-1000)}});
  await resendEmailVerification(store,challengeId,mail);
  assert.equal(messages.length,2);
  assert.equal((await challenges.findOne()).attempts,1);
  for (let attempt = 0; attempt < 4; attempt++) {
    await assert.rejects(confirmEmailVerification(store,challengeId,wrongCode(messages[1].code),create),{status:400});
  }
  await assert.rejects(confirmEmailVerification(store,challengeId,messages[1].code,create),{status:400});
  await assert.rejects(resendEmailVerification(store,challengeId,mail),{status:400});
  await challenges.updateOne({},{$set:{attempts:0,expiresAt:new Date(Date.now()-1000)}});
  await assert.rejects(confirmEmailVerification(store,challengeId,messages[1].code,create),{status:400});
});

test('สมัครผ่าน HTTP ต้องยืนยันอีเมลก่อนเริ่มเซสชัน และใช้รหัสซ้ำไม่ได้',async t => {
  const store = await testStore(t);
  const messages:{text:string}[] = [];
  t.mock.method(nodemailer,'createTransport',() => ({
    async sendMail(message:{text:string}) { messages.push(message); },
  }));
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
  const signup = {name:account.name,email:account.email,username:'Mail_Fixture',password:'test-password-1234'};
  const registration = await post('register',signup);
  assert.equal(registration.status,200);
  assert.equal(registration.headers.get('set-cookie'),null);
  const pending = await registration.json();
  assert.equal(pending.verificationRequired,true);
  assert.equal(pending.email,signup.email);
  assert.equal((await post('register',signup)).status,429);
  assert.equal(messages.length,1);
  assert.equal(await rows(store,'users').countDocuments(),0);
  assert.equal(await rows(store,'sessions').countDocuments(),0);
  assert.equal((await fetch(`${origin}/api/state`)).status,401);
  assert.equal((await post('login',{email:signup.email,password:signup.password})).status,401);

  const code = messages[0].text.match(/\b\d{8}\b/)?.[0];
  assert.ok(code);
  const proof = {challengeId:pending.challengeId,code};
  const verified = await post('email/verify',proof);
  assert.equal(verified.status,200);
  const cookie = verified.headers.get('set-cookie')?.split(';')[0];
  assert.match(cookie ?? '',/^meteam_session=[a-f\d]{64}$/);
  const {id,recoveryCodes} = await verified.json();
  assert.equal(recoveryCodes.length,6);
  const state = await fetch(`${origin}/api/state`,{headers:{Cookie:cookie}});
  assert.equal(state.status,200);
  const {user,workspaces} = await state.json();
  assert.equal(user.id,id);
  assert.equal(user.email,signup.email);
  assert.equal(user.username,'mail_fixture');
  assert.equal(user.emailVerified,true);
  assert.equal(workspaces.length,1);
  const replay = await post('email/verify',proof);
  assert.equal(replay.status,400);
  assert.equal(replay.headers.get('set-cookie'),null);
  assert.equal(await rows(store,'sessions').countDocuments(),1);
  const usernameLogin = await post('login',{identifier:signup.username.toUpperCase(),password:signup.password});
  assert.equal(usernameLogin.status,200);
  assert.equal((await usernameLogin.json()).id,id);
  assert.equal((await post('register',{...signup,email:'different@example.test'})).status,409);
});

test('email OTP accepts separate SMTP settings without a public URL and preserves the sender name',async t => {
  const config = {SMTP_HOST:'smtp.example.test',SMTP_PORT:'587',SMTP_SECURE:'false',
    SMTP_USER:'mailer@example.test',SMTP_PASS:'test-smtp-password',SMTP_FROM_NAME:'MeTeam ทดสอบ'};
  let options:unknown;
  let message:unknown;
  t.mock.method(nodemailer,'createTransport',(value:unknown) => {
    options = value;
    return {async sendMail(value:unknown) { message = value; }};
  });
  const mail = verificationMail(config);
  assert.ok(mail);
  await mail.send(account.email,'ทดสอบ','ข้อความสำหรับทดสอบ');
  assert.deepEqual(options,{host:'smtp.example.test',port:587,secure:false,requireTLS:true,
    auth:{user:'mailer@example.test',pass:'test-smtp-password'},connectionTimeout:10_000,greetingTimeout:10_000,
    socketTimeout:15_000,disableFileAccess:true,disableUrlAccess:true});
  assert.deepEqual(message,{from:{name:'MeTeam ทดสอบ',address:'mailer@example.test'},to:{name:'',address:account.email},
    subject:'ทดสอบ',text:'ข้อความสำหรับทดสอบ'});
  assert.equal(verificationMail({}),null);
  assert.throws(() => verificationMail({...config,SMTP_PASS:''}),{status:503});
  assert.equal(appMail(config),null);
  assert.equal(appMail({...config,AUTH_URL:'https://team.example.test'})?.base.origin,'https://team.example.test');
});
