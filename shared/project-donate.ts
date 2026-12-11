export type PublicDonateTarget = {url:string; label:string};

export type ProjectDonate = {
  enabled:boolean;
  destinationId:string | null;
  revision:string | null;
  active:boolean;
  destinations:{id:string;label:string;url:string}[];
};
