export const resetCodeLifetimeMinutes = 15;
export const resetCodeResendMinutes = 1;

export type PasswordResetRequest = {ok:true;member:false;emailAvailable:false} | {ok:true;emailAvailable:false} | {
  ok:true;
  emailAvailable:true;
  reference:string;
};
