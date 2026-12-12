export const profileDetailLimit = 5;

export type ProfileDetail = { label: string; value: string; visible: boolean };
export type ProfileDetailRow = ProfileDetail & { id: string };
export type ProfileDetailChange = { id: string; expected: ProfileDetail | null; next: ProfileDetail | null };
export const legacyProfileDetailIdPattern = /^legacy-[0-4]$/;
export const profileDetailIdPattern = /^(?:legacy-[0-4]|[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
export type ProfileDisplay = { showBio: boolean; showPhoto: boolean };

export const profileDisplayFields = ['showPhoto', 'showBio'] as const;
export const profileEditFields = ['name', 'username', 'bio', ...profileDisplayFields, 'profileDetails'] as const;
export type ProfileEditField = typeof profileEditFields[number];
export type ProfileEditValues = {name:string; username:string; bio:string; profileDetails:ProfileDetail[]} & ProfileDisplay;
export type ProfileEditorValues = Omit<ProfileEditValues, 'profileDetails'> & {profileDetails:ProfileDetailRow[]};
export type ProfileSnapshot = Partial<Pick<ProfileEditValues, 'name' | 'username' | 'bio' | 'profileDetails'>> & {
  profileDisplay?:ProfileDisplay; profileDetailRows?:ProfileDetailRow[];
};
export const profileEditConflictCode = 'profile_edit_conflict';
export const profileDetailConflictCode = 'profile_detail_conflict';
export const profileDetailLimitCode = 'profile_detail_limit';

export function profileDetailValue({label,value,visible}: ProfileDetail): ProfileDetail {
  return {label,value,visible};
}

export function profileDetailRowsOf(details: (ProfileDetail & {id?:string})[] = []): ProfileDetailRow[] {
  return details.map((detail,index) => ({id: detail.id ?? `legacy-${index}`, ...profileDetailValue(detail)}));
}

export function profileEditValues(snapshot: ProfileSnapshot): ProfileEditValues {
  return {
    name:snapshot.name ?? '', username:snapshot.username ?? '', bio:snapshot.bio ?? '',
    showPhoto:snapshot.profileDisplay?.showPhoto !== false, showBio:snapshot.profileDisplay?.showBio !== false,
    profileDetails:Array.isArray(snapshot.profileDetails)
      ? snapshot.profileDetails.map(profileDetailValue) : [],
  };
}

export function profileEditorValues(snapshot: ProfileSnapshot): ProfileEditorValues {
  const values = profileEditValues(snapshot);
  return {...values,profileDetails:profileDetailRowsOf(snapshot.profileDetailRows ?? values.profileDetails)};
}

export function sameProfileValue(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function profileDetailChangesOf(base: ProfileDetailRow[], next: ProfileDetailRow[]): ProfileDetailChange[] {
  const previousRows = new Map(base.map(row => [row.id, profileDetailValue(row)]));
  const nextRows = new Map(next.map(row => [row.id, profileDetailValue(row)]));
  return Array.from(new Set([...previousRows.keys(), ...nextRows.keys()]), id => ({
    id, expected:previousRows.get(id) ?? null, next:nextRows.get(id) ?? null,
  })).filter(change => !sameProfileValue(change.expected, change.next));
}

export function mergeProfileDetailChanges(rows: ProfileDetailRow[], changes: ProfileDetailChange[]) {
  const result = new Map(rows.map(row => [row.id, row]));
  const conflicts: ProfileDetailChange[] = [];
  for (const change of changes) {
    const row = result.get(change.id);
    const current = row ? profileDetailValue(row) : null;
    if (!sameProfileValue(current, change.expected) && !sameProfileValue(current, change.next)) conflicts.push(change);
    if (change.next) result.set(change.id, {id:change.id,...change.next});
    else result.delete(change.id);
  }
  return {rows:[...result.values()], conflicts};
}
