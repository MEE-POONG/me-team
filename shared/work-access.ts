export type WorkContribution = {userId:string; responsibility:string; revision?:string};
export type WorkContributionChange = {userId:string; before:string|null; after:string|null};
export type WorkContributionAudit = WorkContributionChange & {personName:string};
export const workContributionChangedCode = 'WORK_CONTRIBUTION_CHANGED';

export function workContributionRevision(item:WorkContribution|undefined):string|null {
  return item ? item.revision ?? 'legacy:' + item.responsibility : null;
}

export function workResponsibilityLabel(value:string|null) {
  return value === null ? 'ไม่มีบันทึกหน้าที่' : value || 'ยังไม่ได้ระบุหน้าที่';
}

export type WorkImageReview = {publicImages:number;retiringImages:number;imageReview:string};
export type WorkImagePhase = 'copy' | 'retire';
export type WorkImageAdvance = WorkImageReview & {
  after?:string;
  hasMore?:boolean;
  failure?:{label:string;message:string};
};

export type WorkAccessReview = WorkImageReview & {
  restricted:boolean;
  revision:string;
  people:{id:string;name:string;imageUrl?:string}[];
  memberIds:string[];
  ownerIds:string[];
  suggestedIds:string[];
  existingAssigneeIds:string[];
  legacyShares:number;
};
