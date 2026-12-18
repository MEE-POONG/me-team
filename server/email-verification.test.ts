import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import nodemailer from 'nodemailer';
import sharp from 'sharp';
import { createAccount } from './accounts.ts';
import { beginEmailVerification, confirmEmailVerification, resendEmailVerification } from './email-verification.ts';
import { makeServer } from './main.ts';
import { appMail, verificationMail, type MailSender } from './recovery-mail.ts';
import { rows, type Store } from './mongo.ts';
import { taskShareMail } from './task-invitations.ts';
import { testStore } from './test-mongo.ts';

const account = {name:'ผู้ใช้สำหรับทดสอบ',email:'confirmation@example.test',passwordHash:'test-password-hash'};

function inbox(format = /\b\d{6}\b/) {
  const messages:{email:string;code:string}[] = [];
  const mail:MailSender = {async send(email,_subject,text,presentation) {
    const code = text.match(format)?.[0];
    assert.ok(code);
    assert.ok(presentation?.html.includes(`>${code}<`));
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
  const wrongCode = (code:string) => code === '000000' ? '111111' : '000000';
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
  assert.notEqual(messages[1].code,messages[0].code);
  assert.equal((await challenges.findOne()).attempts,1);
  await assert.rejects(confirmEmailVerification(store,challengeId,messages[0].code,create),{status:400});
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(confirmEmailVerification(store,challengeId,wrongCode(messages[1].code),create),{status:400});
  }
  await assert.rejects(confirmEmailVerification(store,challengeId,messages[1].code,create),{status:400});
  await assert.rejects(resendEmailVerification(store,challengeId,mail),{status:400});
  await challenges.updateOne({},{$set:{attempts:0,expiresAt:new Date(Date.now()-1000)}});
  await assert.rejects(confirmEmailVerification(store,challengeId,messages[1].code,create),{status:400});
});

test('signup email embeds the website logo as a padded PNG and falls back to the bundled website logo',async t => {
  const store = await testStore(t);
  const cdn = 'https://images.example.test';
  const url = cdn + '/account/website-logo/public';
  const originalOrigin = process.env.ME_IMAGE_DELIVERY_ORIGIN;
  process.env.ME_IMAGE_DELIVERY_ORIGIN = cdn;
  t.after(() => {
    if (originalOrigin === undefined) delete process.env.ME_IMAGE_DELIVERY_ORIGIN;
    else process.env.ME_IMAGE_DELIVERY_ORIGIN = originalOrigin;
  });
  const image = await sharp({create:{width:96,height:48,channels:3,background:'#1a80ff'}})
    .webp({lossless:true}).toBuffer();
  const bundled = await sharp(await readFile(new URL('../public/mark.svg',import.meta.url)),{density:144})
    .resize(64,64).png().toBuffer();
  const branding = rows(store,'site_branding');
  await branding.insertMany([
    {_id:'logo',publicUrl:url},
    {_id:'email-brand-image',publicUrl:cdn + '/account/legacy-email-logo/public'},
  ]);
  let unavailable = false;
  const fetchLogo = t.mock.method(globalThis,'fetch',async (input:URL,options:RequestInit) => {
    assert.equal(input.href,url);
    assert.equal(options.redirect,'error');
    assert.ok(options.signal);
    return unavailable ? new Response(null,{status:503}) : new Response(new Uint8Array(image));
  });
  const embedded:Buffer[] = [];
  const mail:MailSender = {async send(_email,_subject,_text,presentation) {
    const [attachment] = presentation?.attachments ?? [];
    assert.ok(attachment && Buffer.isBuffer(attachment.content));
    assert.equal(attachment.contentType,'image/png');
    assert.equal(attachment.contentDisposition,'inline');
    assert.ok(presentation.html.includes(`src="cid:${attachment.cid}"`));
    embedded.push(attachment.content);
  }};
  const {challengeId} = await beginEmailVerification(store,account,mail);
  assert.equal(fetchLogo.mock.callCount(),1);
  const {format,width,height,hasAlpha} = await sharp(embedded[0]).metadata();
  assert.deepEqual({format,width,height,hasAlpha},{format:'png',width:64,height:64,hasAlpha:true});
  const pixels = await sharp(embedded[0]).raw().toBuffer();
  assert.equal(pixels[3],0);
  const center = (32 * width + 32) * 4;
  assert.deepEqual([...pixels.subarray(center,center + 4)],[26,128,255,255]);

  const resend = async () => {
    await rows(store,'email_verifications').updateOne({},{$set:{issuedAt:new Date(Date.now()-61_000)}});
    await rows(store,'email_verification_deliveries').updateOne({},{$set:{expiresAt:new Date(Date.now()-1000)}});
    await resendEmailVerification(store,challengeId,mail);
  };
  unavailable = true;
  await resend();
  assert.equal(fetchLogo.mock.callCount(),2);
  assert.deepEqual(embedded[1],bundled);
  await branding.updateOne({_id:'logo'},{$set:{publicUrl:'https://other.example.test/website-logo.png'}});
  await resend();
  assert.equal(fetchLogo.mock.callCount(),2);
  assert.deepEqual(embedded[2],bundled);
  await branding.deleteOne({_id:'logo'});
  await resend();
  assert.equal(fetchLogo.mock.callCount(),2);
  assert.deepEqual(embedded[3],bundled);
});

test('pending eight-digit signups can finish from the original form, including after a resend',async t => {
  const store = await testStore(t);
  const {mail,messages} = inbox(/\b\d{8}\b/);
  const challenges = rows(store,'email_verifications');
  for (const resend of [false,true]) {
    const challengeId = (resend ? 'ab' : 'cd').repeat(32);
    const code = '00123456';
    const _id = createHash('sha256').update(challengeId).digest('hex');
    const codeHash = createHmac('sha256',Buffer.from(challengeId,'hex')).update(code).digest('hex');
    await challenges.insertOne({_id,account,codeHash,attempts:0,issuedAt:new Date(Date.now()-61_000),expiresAt:new Date(Date.now()+60_000)});
    if (resend) await resendEmailVerification(store,challengeId,mail);
    const result = await confirmEmailVerification(store,challengeId,resend ? messages[0].code : code,async () => 'confirmed');
    assert.equal(result,'confirmed');
  }
});

async function registrationApi(t:TestContext) {
  const store = await testStore(t);
  const messages:{text:string;html:string}[] = [];
  t.mock.method(nodemailer,'createTransport',() => ({
    async sendMail(message:typeof messages[number]) { messages.push(message); },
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
  return {store,messages,post,origin};
}

test('อีเมลที่มีบัญชีแล้วแจ้งเตือนตอนสมัครทันที โดยไม่ส่งรหัสยืนยัน',async t => {
  const {store,messages,post} = await registrationApi(t);
  await createAccount(store,{name:'Existing',email:'Member@Example.Test',username:'existing_member',googleSubject:'test-member'});
  for (const username of ['unused_name','existing_member']) {
    const response = await post('register',{name:'Signup',email:'MEMBER@example.test',username,password:'fixture-password'});
    assert.equal(response.status,409);
    assert.deepEqual(await response.json(),{error:'อีเมลนี้มีบัญชี MeTeam อยู่แล้ว กรุณาเข้าสู่ระบบ'});
    assert.equal(response.headers.get('set-cookie'),null);
  }
  assert.equal(messages.length,0);
  assert.equal(await rows(store,'email_verifications').countDocuments(),0);
  assert.equal(await rows(store,'email_verification_deliveries').countDocuments(),0);
});

test('สมัครผ่าน HTTP ต้องยืนยันอีเมลก่อนเริ่มเซสชัน และใช้รหัสซ้ำไม่ได้',async t => {
  const {store,messages,post,origin} = await registrationApi(t);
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

  const code = messages[0].text.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  assert.ok(messages[0].html.includes(`>${code}<`));
  const proof = {challengeId:pending.challengeId,code};
  for (const invalid of [code.slice(1),'00'+code,'ABCDEF']) {
    assert.equal((await post('email/verify',{...proof,code:invalid})).status,400);
  }
  const verified = await post('email/verify',proof);
  assert.equal(verified.status,200);
  const cookie = verified.headers.get('set-cookie')?.split(';')[0];
  assert.match(cookie ?? '',/^meteam_session=[a-f\d]{64}$/);
  const {id,recoveryCodes} = await verified.json();
  assert.equal(recoveryCodes,undefined);
  assert.equal((await rows(store,'users').findOne({_id:id})).recoveryCodes,undefined);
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

test('each invitation and join confirmation includes the original link in text and HTML',async t => {
  const messages:{subject:string; text:string; html:string}[] = [];
  t.mock.method(nodemailer,'createTransport',() => ({
    async sendMail(message:typeof messages[number]) { messages.push(message); },
  }));
  for (const [key,value] of Object.entries({APP_BASE_URL:'https://team.example.test',
    SMTP_URL:'smtps://smtp.example.test',SMTP_FROM:'mailer@example.test'})) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const mail = taskShareMail();
  assert.ok(mail?.sendJoined);
  const link = new URL('/workspace?invite=sample&source=email',mail.base).href;
  const title = 'ชื่องาน <img src=x>';
  for (const kind of ['task','project','team'] as const) {
    await mail.send(account.email,link,kind);
    await mail.sendJoined(account.email,link,kind,title);
  }
  assert.equal(messages.length,6);
  for (const message of messages) {
    assert.ok(message.text.includes(link));
    assert.ok(message.html.includes(`href="${link.replace('&','&amp;')}"`));
    assert.match(message.html,/src="cid:logo@meteam"/);
    assert.doesNotMatch(message.html,/<img src=x>/);
  }
  assert.ok(messages[1].html.includes('ชื่องาน &lt;img src=x&gt;'));
});
