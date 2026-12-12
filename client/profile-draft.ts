import {
  profileDetailIdPattern, profileDetailLimit, profileEditFields,
  type ProfileEditValues, type ProfileEditorValues,
} from '../shared/profile.ts';

type Draft<Values> = {
  base: Partial<Values>;
  values: Partial<Values>;
  reselectPhoto?: boolean;
};
export type ProfileDraft = Draft<ProfileEditorValues>;
export type LegacyProfileDraft = Draft<ProfileEditValues> & {legacy: true};

const version = 2;
const lifetime = 24 * 60 * 60 * 1000;
const draftKey = (accountId:string) => `meteam-profile-draft:${accountId}`;

function isRecord(value:unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value:unknown, limit:number) {
  return typeof value === 'string' && value.length <= limit;
}

function validDetails(value:unknown, limit:number, legacy:boolean) {
  if (!Array.isArray(value) || value.length > limit) return false;
  const ids = new Set<string>();
  for (const detail of value) {
    if (!isRecord(detail) || !boundedText(detail.label,40) || !boundedText(detail.value,200)
      || typeof detail.visible !== 'boolean' || Object.keys(detail).length !== (legacy ? 3 : 4)) return false;
    if (legacy) continue;
    if (typeof detail.id !== 'string' || !profileDetailIdPattern.test(detail.id) || ids.has(detail.id)) return false;
    ids.add(detail.id);
  }
  return true;
}

const validators = {
  name:(value:unknown) => boundedText(value,100),
  username:(value:unknown) => boundedText(value,30),
  bio:(value:unknown) => boundedText(value,500),
  showPhoto:(value:unknown) => typeof value === 'boolean',
  showBio:(value:unknown) => typeof value === 'boolean',
};

function validValues<Values extends ProfileEditValues>(value:unknown, rowLimit:number, legacy:boolean): value is Partial<Values> {
  return isRecord(value) && Object.entries(value).every(([field, entry]) => field === 'profileDetails'
    ? validDetails(entry,rowLimit,legacy)
    : Object.hasOwn(validators,field) && validators[field as keyof typeof validators](entry));
}

function validatedDraft<Values extends ProfileEditValues>(value:unknown, legacy:boolean): Draft<Values> | undefined {
  if (!isRecord(value)) return;
  const {base,values,reselectPhoto} = value;
  const valueLimit = legacy ? profileDetailLimit : profileDetailLimit * 2;
  if (!validValues<Values>(base,profileDetailLimit,legacy) || !validValues<Values>(values,valueLimit,legacy)) return;
  if (profileEditFields.some(field => Object.hasOwn(base,field) !== Object.hasOwn(values,field))) return;
  if (typeof reselectPhoto === 'boolean') return {base,values,reselectPhoto};
  if (reselectPhoto === undefined) return {base,values};
}

function readDraft(raw:string): ProfileDraft | LegacyProfileDraft | undefined {
  try {
    const stored:unknown = JSON.parse(raw);
    if (!isRecord(stored) || typeof stored.updatedAt !== 'number' || !Number.isFinite(stored.updatedAt)) return;
    const age = Date.now() - stored.updatedAt;
    if (age < 0 || age >= lifetime) return;
    if (stored.version === version) return validatedDraft<ProfileEditorValues>(stored.draft,false);
    if (stored.version !== 1) return;
    const legacy = validatedDraft<ProfileEditValues>(stored.draft,true);
    if (!legacy) return;
    const {profileDetails:baseDetails,...base} = legacy.base;
    const {profileDetails:valueDetails,...values} = legacy.values;
    if (baseDetails !== undefined || valueDetails !== undefined) return {...legacy,legacy:true};
    return {...legacy,base,values};
  } catch { /* A corrupt draft can be discarded. */ }
}

export function clearProfileDraft(accountId:string) {
  try { sessionStorage.removeItem(draftKey(accountId)); } catch { /* Storage may be unavailable. */ }
}

export function profileDraftStore(accountId:string) {
  const key = draftKey(accountId);
  function read(): ProfileDraft | LegacyProfileDraft | undefined {
    try {
      const raw = sessionStorage.getItem(key);
      if (raw === null) return;
      const draft = readDraft(raw);
      if (draft) return draft;
      sessionStorage.removeItem(key);
    } catch { /* Storage may be unavailable. */ }
  }

  function write(draft?: ProfileDraft) {
    if (draft === undefined) {
      clearProfileDraft(accountId);
      return;
    }
    try {
      const validated = validatedDraft<ProfileEditorValues>(draft,false);
      if (!validated) return;
      if (Object.keys(validated.values).length || validated.reselectPhoto) {
        sessionStorage.setItem(key,JSON.stringify({version,updatedAt:Date.now(),draft:validated}));
      } else clearProfileDraft(accountId);
    } catch { /* Leave the editor usable when storage is unavailable. */ }
  }

  return {read,write};
}
