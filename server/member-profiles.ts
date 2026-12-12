import { profileDetailValue, type ProfileDetail, type ProfileDisplay } from '../shared/profile.ts';
import { imageUrlFor } from './image-url.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';

export type MemberProfile = {
  id:string; name:string; imageUrl?:string; bio?:string;
  profileDisplay?:Partial<ProfileDisplay>; profileDetails?:ProfileDetail[];
};

export function memberProfileProjection(deferDetails = false) {
  return {
    _id:0,id:1,name:1,imageUrl:imageUrlFor('users'),'profileDisplay.showPhoto':1,
    ...(!deferDetails && {bio:1,'profileDisplay.showBio':1,profileDetails:1}),
  };
}

export function visibleMemberProfile({bio,profileDisplay,profileDetails,...person}: MemberProfile) {
  return {
    ...person,
    ...(bio && profileDisplay?.showBio !== false ? {bio} : {}),
    ...(profileDisplay?.showPhoto === false ? {hideProfilePhoto:true} : {}),
    ...(profileDetails?.length ? {profileDetails:profileDetails.filter(detail=>detail.visible).map(profileDetailValue)} : {}),
  };
}

export async function readMemberProfile(store:Store, workspaceId:string, accountId:string, personId:string) {
  const options = {session:store.session};
  const unavailable = () => new ApiError(404,'ไม่พบโปรไฟล์สมาชิกในพื้นที่นี้');
  const members = await rows(store,'members').distinct('userId',{
    workspaceId,userId:{$in:[accountId,personId]},
  },options);
  if (!members.includes(accountId) || !members.includes(personId)) throw unavailable();
  if (!await rows(store,'workspaces').findOne({_id:workspaceId},{...options,projection:{_id:1}})) throw unavailable();
  const person = await rows(store,'users').findOne<MemberProfile>({_id:personId},{...options,projection:memberProfileProjection()});
  if (!person) throw unavailable();
  const profile = visibleMemberProfile(person);
  if (profile.hideProfilePhoto) delete profile.imageUrl;
  return {accountId,profile};
}
