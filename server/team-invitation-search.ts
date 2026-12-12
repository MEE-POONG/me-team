import { normalizeUsername } from '../shared/account.ts';
import { emailAddress, maskedEmail } from './accounts.ts';
import { rows, type Store } from './mongo.ts';
import type { UploadedImage } from './resource.ts';
import { ApiError, noAccess } from './task-validation.ts';

export const teamInviteRecipientsPath = /^\/api\/workspaces\/([\w-]+)\/invite-recipients$/;
export const teamInviteRecipientImagePath = /^\/api\/workspaces\/([\w-]+)\/invite-recipients\/([\w-]+)\/image$/;

type Actor = {id:string; demo:boolean};
type Recipient = {_id:string; name?:string; username?:string; email?:string; image?:UploadedImage; profileDisplay?:{showPhoto?:boolean}};

function recipientQuery(input:string | null) {
  const query = input?.trim() ?? '';
  const email = emailAddress(query);
  if (email) return {
    filter:{email:{$eq:email,$type:'string'}}, options:{collation:{locale:'en',strength:2}},
  };
  const prefix = query.replace(/^@/,'').toLowerCase();
  if (!/^[a-z0-9_-]{2,30}$/.test(prefix)) return;
  return {filter:{username:{$regex:`^${prefix}`,$type:'string'},email:{$type:'string'}},options:{}};
}

async function requireTeam(store:Store, actor:Actor, workspaceId:string) {
  if (actor.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อค้นหาผู้รับคำเชิญ');
  const team = await rows(store,'workspaces').findOne({_id:workspaceId,type:'group'},
    {session:store.session,projection:{_id:1}});
  if (!team) throw noAccess();
}

function photoVisible(recipient:Recipient) {
  return recipient.profileDisplay?.showPhoto !== false && Boolean(recipient.image?.resourceId);
}

export async function findTeamInviteRecipients(store:Store, actor:Actor, workspaceId:string, input:string | null) {
  await requireTeam(store,actor,workspaceId);
  const session = store.session;
  const members = await rows(store,'members').distinct('userId',{workspaceId},{session});
  if (!members.includes(actor.id)) throw noAccess();
  const query = recipientQuery(input);
  if (!query) return {recipients:[]};
  const people = await rows(store,'users').find<Recipient>({
    ...query.filter,_id:{$nin:members},demo:{$nin:[1,true]},
  },{session,...query.options,projection:{name:1,username:1,email:1,'profileDisplay.showPhoto':1,'image.resourceId':1}})
    .sort({username:1,_id:1}).limit(8).toArray();
  return {recipients:people.flatMap(person => {
    const email = emailAddress(person.email);
    if (!email) return [];
    const username = normalizeUsername(person.username);
    const emailHint = maskedEmail(email);
    return [{id:person._id,name:person.name || username || emailHint,...(username ? {username} : {}),emailHint,hasImage:photoVisible(person)}];
  })};
}

export async function readTeamInviteRecipientImage(store:Store, actor:Actor, workspaceId:string, personId:string, input:string | null) {
  await requireTeam(store,actor,workspaceId);
  const session = store.session;
  const members = await rows(store,'members').distinct('userId',{workspaceId,userId:{$in:[actor.id,personId]}},{session});
  if (!members.includes(actor.id)) throw noAccess();
  const query = recipientQuery(input);
  if (members.includes(personId) || !query) return;
  const person = await rows(store,'users').findOne<Recipient>({
    ...query.filter,_id:personId,demo:{$nin:[1,true]},
  },{session,...query.options,projection:{email:1,'profileDisplay.showPhoto':1,image:1}});
  if (person && emailAddress(person.email) && photoVisible(person)) return person.image;
}
