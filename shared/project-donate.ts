export type ManualDonateTarget = {number:string; accountName?:string} &
  ({kind:'bank'; bankName:string} | {kind:'promptpay'});
export type PublicDonateTarget = {url:string; label:string} | ManualDonateTarget;

export type ProjectDonate = {
  enabled:boolean;
  destinationId:string | null;
  revision:string | null;
  active:boolean;
  published:boolean;
  payment:ManualDonateTarget | null;
  destinations:{id:string;label:string;url:string}[];
};
