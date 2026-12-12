export const profileDetailLimit = 5;

export type ProfileDetail = { label: string; value: string; visible: boolean };
export type ProfileDisplay = { showBio: boolean; showPhoto: boolean };

export const profileDisplayFields = ['showPhoto', 'showBio'] as const;
export const profileEditFields = ['name', 'username', 'bio', ...profileDisplayFields, 'profileDetails'] as const;
export type ProfileEditField = typeof profileEditFields[number];
export type ProfileEditValues = {name:string; username:string; bio:string; profileDetails:ProfileDetail[]} & ProfileDisplay;
export type ProfileSnapshot = Partial<Pick<ProfileEditValues, 'name' | 'username' | 'bio' | 'profileDetails'>> & {profileDisplay?:ProfileDisplay};
export const profileEditConflictCode = 'profile_edit_conflict';

export function profileEditValues(snapshot: ProfileSnapshot): ProfileEditValues {
  return {
    name:snapshot.name ?? '', username:snapshot.username ?? '', bio:snapshot.bio ?? '',
    showPhoto:snapshot.profileDisplay?.showPhoto !== false, showBio:snapshot.profileDisplay?.showBio !== false,
    profileDetails:Array.isArray(snapshot.profileDetails)
      ? snapshot.profileDetails.map(({label,value,visible}) => ({label,value,visible})) : [],
  };
}

export function sameProfileValue(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
