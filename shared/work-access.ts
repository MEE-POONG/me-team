export type WorkContribution = {userId:string; responsibility:string};

export type WorkImageReview = {publicImages:number;retiringImages:number;imageReview:string};

export type WorkAccessReview = WorkImageReview & {
  restricted:boolean;
  revision:string;
  memberIds:string[];
  ownerIds:string[];
  suggestedIds:string[];
  existingAssigneeIds:string[];
  legacyShares:number;
};
