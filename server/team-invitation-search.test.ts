import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { digest } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { makeServer } from './main.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('team invitation search respects membership, matches exact emails and serves only visible candidate photos', async t => {
  const store = await testStore(t);
  const bytes = Buffer.from('picture');
  const image = {resourceId:'private',filename:'profile.png',mimeType:'image/png',size:bytes.length};
  const legacyPublicUrl = 'https://images.example.test/legacy.png';
  const users = [
    {_id:'member',name:'Team Member',username:'alpha-member'},
    {_id:'teammate',name:'Another Member',username:'alpha-team'},
    {_id:'outsider',name:'Not A Member',username:'outside'},
    {_id:'demo',name:'Demo Account',username:'alpha-demo',demo:1},
    {_id:'private',name:'Full Name With Private Photo',username:'alpha-private',image},
    {_id:'public',name:'Full Name With Legacy Photo',username:'alpha-public',image:{...image,resourceId:'public',publicUrl:legacyPublicUrl}},
    {_id:'hidden',name:'Full Name With Hidden Photo',username:'alpha-hidden',image:{...image,resourceId:'hidden'},profileDisplay:{showPhoto:false}},
    {_id:'exact',name:'Email-only Account',email:'Mixed.Address@Example.Test'},
  ];
  await rows(store,'users').insertMany(users.map(user => ({id:user._id,demo:0,email:`${user._id}@example.test`,...user})));
  await rows(store,'workspaces').insertMany([{_id:'team',type:'group'},{_id:'personal',type:'personal'}]);
  await rows(store,'members').insertMany(['member','teammate','demo','personal-owner'].map(id => ({
    _id:id,workspaceId:id === 'personal-owner' ? 'personal' : 'team',userId:id === 'personal-owner' ? 'member' : id,role:'member',
  })));
  const tokens = new Map<string,string>();
  for (const userId of ['member','outsider','demo']) {
    const token = randomBytes(32).toString('hex');
    tokens.set(userId,token);
    await rows(store,'sessions').insertOne({_id:digest(token),userId,expiresAt:Date.now() + 3600000});
  }
  const served: [string,string?][] = [];
  let hideDuringRead = false;
  const service:ImageService = {
    async uploadImage() { assert.fail('Search must not upload an image'); },
    async deleteImage() { assert.fail('Search must not delete an image'); },
    async readImage(id,publicUrl) {
      served.push([id,publicUrl]);
      if (hideDuringRead && id === 'private') await rows(store,'users').updateOne({_id:id},{$set:{'profileDisplay.showPhoto':false}});
      return {bytes,mimeType:'image/png'};
    },
  };
  const server = makeServer(store,service);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  function search(q:string, {actor = 'member', workspace = 'team', recipient}: {actor?:string; workspace?:string; recipient?:string} = {}) {
    const url = new URL(`/api/workspaces/${workspace}/invite-recipients`,base);
    if (recipient) url.pathname += `/${recipient}/image`;
    url.searchParams.set('q',q);
    const token = tokens.get(actor);
    return fetch(url,{headers:token ? {Cookie:`meteam_session=${token}`} : {},redirect:'manual'});
  }

  assert.equal((await search('al',{actor:'anonymous'})).status,401);
  assert.equal((await search('al',{actor:'outsider'})).status,404);
  assert.equal((await search('al',{actor:'demo'})).status,403);
  assert.equal((await search('al',{workspace:'personal'})).status,404);
  for (const query of ['a','a.*','mixed.address@example','alpha-team','alpha-member','alpha-demo']) {
    assert.deepEqual(await (await search(query)).json(),{recipients:[]});
  }
  const results = await search('@AL');
  assert.equal(results.status,200);
  assert.equal(results.headers.get('cache-control'),'no-store');
  assert.deepEqual(await results.json(),{recipients:[
    {id:'hidden',name:'Full Name With Hidden Photo',username:'alpha-hidden',emailHint:'h•••@e•••',hasImage:false},
    {id:'private',name:'Full Name With Private Photo',username:'alpha-private',emailHint:'p•••@e•••',hasImage:true},
    {id:'public',name:'Full Name With Legacy Photo',username:'alpha-public',emailHint:'p•••@e•••',hasImage:true},
  ]});
  assert.deepEqual(await (await search('mixed.address@example.test')).json(),{
    recipients:[{id:'exact',name:'Email-only Account',emailHint:'m•••@e•••',hasImage:false}],
  });
  assert.equal((await search('al',{actor:'outsider',recipient:'private'})).status,404);
  assert.equal((await search('wrong',{recipient:'private'})).status,404);
  assert.equal((await search('al',{recipient:'hidden'})).status,404);
  assert.deepEqual(served,[]);
  for (const recipient of ['private','public']) {
    const photo = await search('al',{recipient});
    assert.equal(photo.status,200);
    assert.equal(photo.headers.get('cache-control'),'private, no-store');
    assert.equal(photo.headers.get('location'),null);
    assert.equal(await photo.text(),bytes.toString());
  }
  assert.deepEqual(served,[['private',undefined],['public',legacyPublicUrl]]);
  hideDuringRead = true;
  assert.equal((await search('al',{recipient:'private'})).status,404);
  assert.equal(await rows(store,'collaboration_invitations').countDocuments(),0);
});
