import { api, contentSkeleton, esc, icon, setButtonLoading } from './ui';
import { showNotice } from './notice';
import { renderRecovery } from './recovery';
import type { ShareInvite } from './task-shares';
import { googleTaskBoardLinkKey, googleTaskLinkKey, readTaskLink, taskBoardLinkPath, taskLinkPath, workspacePath } from '../shared/routes';
import { brandingImagePath } from '../shared/branding';
import { googleSetupPath, signupCodeLength, usernameHint, usernamePattern } from '../shared/account';
import { collaborationQuery, googleCollaborationKey, readCollaborationId } from './collaboration';

export const googleContinuation = 'continue-google';

export function startGoogleAuth(invite:ShareInvite | null) {
  if (invite) sessionStorage.setItem('meteam-google-invite',JSON.stringify(invite));
  else sessionStorage.removeItem('meteam-google-invite');
  const url = new URL(location.href);
  const collaborationId = readCollaborationId(url);
  if (collaborationId) sessionStorage.setItem(googleCollaborationKey, collaborationId);
  else sessionStorage.removeItem(googleCollaborationKey);
  const taskId = readTaskLink(url);
  if (taskId) sessionStorage.setItem(googleTaskLinkKey, taskId);
  else sessionStorage.removeItem(googleTaskLinkKey);
  const boardPath = taskBoardLinkPath(url);
  if (boardPath) sessionStorage.setItem(googleTaskBoardLinkKey, boardPath);
  else sessionStorage.removeItem(googleTaskBoardLinkKey);
  location.assign('/api/auth/google');
}

const input = (label: string, name: string, opts: string) => `<label class="field">${label}<input name="${name}" ${opts}></label>`;

type EmailChallenge = {verificationRequired:true; challengeId:string; email:string};
type SignedIn = {id:string};
type GoogleOptions = {google:boolean; googleOrigin?:string};
type GoogleSetupDetails = {email:string;username:string;usesExistingPassword:boolean};
type AuthOptions = {
  resetToken?: string | null;
  forgotPassword?: boolean;
  invite?: ShareInvite | null;
  message?: string;
  googleSetup?: boolean;
  registrationPage?: boolean;
  onDemo?: () => Promise<void>;
  setPageTitle?: (title: string) => void;
};
const authCard = (title:string,body:string) => `<main class="auth-page"><section class="auth-card"><div class="brand"><img src="/api/branding/logo" width="38" height="38" alt=""><span>MeTeam</span></div><h1>${title}</h1>${body}</section></main>`;

const loginLayout = (intro: string, body: string) => `<main class="login-page">
  <div class="login-visual" aria-hidden="true"><img alt="" loading="lazy"></div>
  <div class="brand login-brand"><img src="/api/branding/logo" width="42" height="42" alt=""><span>MeTeam</span></div>
  <section class="login-form-panel" aria-labelledby="login-title"><div class="login-form-inner">
    <a class="secondary login-home-link" href="/">${icon('arrow-left',16)}กลับหน้าแรก</a>
    <h1 id="login-title">เข้าสู่ระบบ</h1><p class="login-intro">${intro}</p>${body}
  </div></section>
</main>`;

const loginPassword = `<div class="field login-password-field">
  <div class="login-password-label"><label for="login-password">รหัสผ่าน</label><button type="button" class="text-btn" id="auth-forgot">ลืมรหัสผ่าน?</button></div>
  <div class="login-password-input">
    <input id="login-password" name="password" type="password" required maxlength="256" autocomplete="current-password" placeholder="กรอกรหัสผ่าน">
    <button class="login-password-toggle" type="button" data-password-toggle aria-label="แสดงรหัสผ่าน" aria-pressed="false">${icon('eye',20)}</button>
  </div>
</div>`;

const usernameField = input('ชื่อผู้ใช้','username',`required minlength="3" maxlength="30" autocomplete="username"
  autocapitalize="none" spellcheck="false" pattern="${usernamePattern}" aria-describedby="username-hint"`) +
  `<p class="form-help" id="username-hint">${usernameHint}</p>`;
const newPassword = input('รหัสผ่าน','password','type="password" required minlength="8" maxlength="256" autocomplete="new-password"');
const confirmPassword = input('ยืนยันรหัสผ่าน','confirm','type="password" required minlength="8" maxlength="256" autocomplete="new-password"');

function checkPasswordConfirmation(form:HTMLFormElement,data:FormData) {
  if (!data.has('confirm') || data.get('password')===data.get('confirm')) return true;
  form.querySelector<HTMLInputElement>('[name=confirm]')?.focus();
  showNotice('รหัสผ่านและยืนยันรหัสผ่านต้องตรงกัน');
  return false;
}

export function showAuth(host:HTMLElement,onEnter:()=>Promise<void>,{resetToken,forgotPassword=false,invite=null,message='',googleSetup=false,registrationPage=false,onDemo,setPageTitle}:AuthOptions) {
  let mode=registrationPage?'register':'login';
  const taskInvite=invite!==null;
  let googleOptions:Promise<GoogleOptions>;
  function login(){mode='login';draw();}

  function closeGoogleSetup() {
    const url=new URL(location.href);
    if(url.searchParams.get('auth')==='google-setup'){
      url.searchParams.delete('auth');
      history.replaceState(history.state,'',url);
    }
    sessionStorage.removeItem('meteam-google-invite');
  }

  async function showGoogleSetup(){
    setPageTitle?.('ตั้งค่าการเข้าสู่ระบบด้วย Google');
    host.innerHTML=authCard('ตั้งค่าการเข้าสู่ระบบด้วย Google',contentSkeleton('กำลังตรวจข้อมูลบัญชี…','form'));
    const card=host.querySelector('.auth-card');
    let setup:GoogleSetupDetails;
    try {
      setup=await api<GoogleSetupDetails>(googleSetupPath);
    } catch(error) {
      if(!card.isConnected)return;
      closeGoogleSetup();
      message=error.message;
      return login();
    }
    if(!card.isConnected)return;
    const {email,username,usesExistingPassword}=setup;
    const title=usesExistingPassword ? 'เชื่อม Google กับบัญชี MeTeam เดิม' : 'ตั้งข้อมูลเข้าสู่ระบบ MeTeam';
    setPageTitle?.(title);
    const intro=usesExistingPassword
      ? `อีเมล <strong>${esc(email)}</strong> มีบัญชี MeTeam อยู่แล้ว กรอกรหัสผ่าน MeTeam เดิมเพื่อเชื่อมบัญชี ครั้งถัดไปใช้ Google เข้าสู่ระบบได้เลย`
      : `ยืนยันอีเมล <strong>${esc(email)}</strong> ด้วย Google แล้ว ตั้งชื่อผู้ใช้และรหัสผ่านเพื่อใช้เข้าสู่ระบบ MeTeam ได้อีกทาง`;
    const password=usesExistingPassword
      ? input('รหัสผ่าน MeTeam เดิม','currentPassword','type="password" required maxlength="256" autocomplete="current-password"')
      : newPassword+confirmPassword;
    host.innerHTML=authCard(title,`<p>${intro}</p><form>${username ? `<p>ชื่อผู้ใช้ <strong>${esc(username)}</strong></p>` : usernameField}
      ${password}
      <button class="primary" type="submit">${usesExistingPassword ? 'ยืนยันและเชื่อมบัญชี' : 'บันทึกและเข้าสู่ระบบ'}${icon('arrow-right',16)}</button>
      </form><div class="auth-links">${usesExistingPassword ? '<button type="button" class="text-btn" data-forgot>ลืมรหัสผ่าน MeTeam?</button>' : ''}
      <button type="button" class="text-btn" data-cancel>กลับไปเข้าสู่ระบบ</button></div>`);
    const form=host.querySelector('form');
    const submit=form.querySelector('button');
    host.querySelector<HTMLButtonElement>('[data-cancel]').onclick=()=>{closeGoogleSetup();login();};
    const forgot=host.querySelector<HTMLButtonElement>('[data-forgot]');
    if(forgot) forgot.onclick=()=>{
      closeGoogleSetup();
      renderRecovery(host,()=>{
        message='หากตั้งรหัสผ่านใหม่แล้ว ให้เลือกเข้าสู่ระบบด้วย Google อีกครั้งเพื่อเชื่อมบัญชี';
        login();
      },{email,setPageTitle});
    };
    form.querySelector('input')?.focus();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      const data=new FormData(form);
      if(!checkPasswordConfirmation(form,data))return;
      data.delete('confirm');
      setButtonLoading(submit,true);
      try{
        await api(googleSetupPath,'POST',Object.fromEntries(data));
        if(!form.isConnected)return;
        closeGoogleSetup();
        await onEnter();
      }catch(error){
        setButtonLoading(submit,false);
        if(!form.isConnected)return;
        if(!form.contains(document.activeElement))submit.focus({preventScroll:true});
        showNotice(error.message);
      }finally{setButtonLoading(submit,false);}
    };
  }

  function confirmEmail(challenge:EmailChallenge) {
    setPageTitle?.('ยืนยันอีเมล');
    host.innerHTML=authCard('ยืนยันอีเมล',`<p id="signup-code-hint">กรอกรหัส ${signupCodeLength} หลักที่ส่งไปยัง <strong>${esc(challenge.email)}</strong> ภายใน 15 นาทีหลังเริ่มสมัคร</p>
      <form>${input('รหัสยืนยัน','code',`type="text" inputmode="numeric" pattern="[0-9]{${signupCodeLength}}" maxlength="${signupCodeLength}" autocomplete="one-time-code" aria-describedby="signup-code-hint" required`)}
      <button class="primary" type="submit">ยืนยันอีเมล${icon('arrow-right',16)}</button></form>
      <div class="auth-links"><button type="button" class="text-btn" data-back>กลับไปสมัครสมาชิก</button><button type="button" class="text-btn" data-resend>ส่งรหัสอีกครั้ง</button></div>`);
    const form=host.querySelector('form');
    const field=form.querySelector('input');
    const submit=form.querySelector('button');
    const resend=host.querySelector<HTMLButtonElement>('[data-resend]');
    const busy=(button:HTMLButtonElement,value:boolean)=>{
      submit.disabled=value;
      resend.disabled=value;
      setButtonLoading(button,value);
    };
    host.querySelector<HTMLButtonElement>('[data-back]').onclick=draw;
    field.focus();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      busy(submit,true);
      try {
        await api('/api/email/verify','POST',{challengeId:challenge.challengeId,code:field.value});
        if(form.isConnected)await onEnter();
      } catch(error){
        busy(submit,false);
        if(form.isConnected){field.focus({preventScroll:true});showNotice(error.message);}
      }
      finally{busy(submit,false);}
    };
    resend.onclick=async()=>{
      busy(resend,true);
      try {
        challenge=await api<EmailChallenge>('/api/email/resend','POST',{challengeId:challenge.challengeId});
        if(form.isConnected){field.value='';field.focus();showNotice('ส่งรหัสยืนยันใหม่แล้ว');}
      } catch(error){
        busy(resend,false);
        if(form.isConnected){resend.focus({preventScroll:true});showNotice(error.message);}
      }
      finally{busy(resend,false);}
    };
  }

  function draw(){
    const register=mode==='register';
    const workspaceLogin=!register && !registrationPage;
    const title=register?(registrationPage?'สมัครสมาชิก':'สร้างบัญชีของคุณ'):'เข้าสู่ระบบ';
    setPageTitle?.(title);
    const intro=taskInvite ? invite.kind === 'project-join' ? 'เข้าสู่ระบบด้วยบัญชีที่ยืนยันอีเมลของคุณเพื่อเข้าร่วมโปรเจกต์'
      : `ใช้อีเมลที่ระบุในคำเชิญเพื่อเข้าถึง${invite.kind === 'project' ? 'โปรเจกต์' : 'งาน'}ที่แชร์กับคุณ` : register ? 'เริ่มจัดการงานในพื้นที่ส่วนตัวของคุณ' : 'เปิดพื้นที่ทำงานของคุณ';
    const googleButton='<button type="button" class="auth-google" data-google hidden><img src="/google-logo.png" width="18" height="18" alt="">เข้าสู่ระบบด้วย Google</button>';
    const modeToggle=workspaceLogin && !taskInvite
      ? '<p>ยังไม่มีบัญชี? <a class="text-btn" href="/register">สมัครสมาชิก</a></p>'
      : `<button type="button" class="text-btn" id="auth-toggle">${register?'มีบัญชีแล้ว เข้าสู่ระบบ':'ยังไม่มีบัญชี? สมัครสมาชิก'}</button>`;
    const demoButton=onDemo && !taskInvite ? '<button type="button" class="text-btn" id="demo-enter">ทดลองใช้งาน</button>' : '';
    const identifierField=register
      ? input('อีเมล','email','type="email" required maxlength="254" autocomplete="email"')
      : input('ชื่อผู้ใช้หรืออีเมล','identifier','type="text" required maxlength="254" autocomplete="username" autocapitalize="none" spellcheck="false"');
    const passwordField=register ? newPassword+confirmPassword : workspaceLogin ? loginPassword :
      input('รหัสผ่าน','password','type="password" required maxlength="256" autocomplete="current-password"');
    const formMarkup=`<form>${register?input('ชื่อที่แสดง','name','required maxlength="100" autocomplete="name"'):''}
      ${identifierField}${register?usernameField:''}${passwordField}
      <button class="primary" type="submit">${register?'สมัครสมาชิก':'เข้าสู่ระบบ'}${icon('arrow-right',workspaceLogin?20:16)}</button></form>`;

    host.innerHTML=workspaceLogin ? loginLayout(intro,`${formMarkup}
      <div class="auth-divider login-divider" data-google-divider hidden>หรือ</div>${googleButton}
      <div class="login-footer">${modeToggle}${demoButton}</div>`)
      : authCard(title,`<p>${intro}</p>
        ${registrationPage?`${googleButton}<div class="auth-divider" data-google-divider hidden><span>${register?'หรือสมัครด้วยอีเมล':'หรือใช้ชื่อผู้ใช้หรืออีเมล'}</span></div>`:''}
        ${formMarkup}${registrationPage?'':googleButton}
        ${register?'':'<button type="button" class="text-btn forgot-link" id="auth-forgot">ลืมรหัสผ่าน?</button>'}
        <div class="auth-links">${modeToggle}${demoButton}</div>`);
    const visual=host.querySelector<HTMLImageElement>('.login-visual img');
    if (visual) {
      visual.addEventListener('error', () => {
        visual.parentElement?.classList.add('login-visual-default');
        visual.remove();
      }, { once: true });
      visual.src = brandingImagePath('workspace-signin-image') + '?custom=1';
    }
    const google=host.querySelector<HTMLButtonElement>('[data-google]');
    const divider=host.querySelector<HTMLElement>('[data-google-divider]');
    googleOptions??=api<GoogleOptions>('/api/auth/options').catch(()=>({google:false}));
    void googleOptions.then(({google:available,googleOrigin})=>{
      google.onclick=()=>{
        if(!googleOrigin) return startGoogleAuth(invite);
        const url = new URL(location.href);
        const taskId = readTaskLink(url);
        const target=new URL(taskBoardLinkPath(url) ?? (taskId ? taskLinkPath(taskId) : workspacePath),googleOrigin);
        const collaborationId = readCollaborationId(url);
        if (collaborationId) target.searchParams.set(collaborationQuery, collaborationId);
        const fragment=new URLSearchParams({[googleContinuation]:'1'});
        if(invite) fragment.set(`${invite.kind}-invite`,invite.token);
        target.hash=fragment.toString();
        location.assign(target);
      };
      google.hidden=!available;
      if(divider)divider.hidden=!available;
    });
    const toggle=host.querySelector<HTMLButtonElement>('#auth-toggle');
    if(toggle)toggle.onclick=()=>{
      mode=register?'login':'register';
      draw();
      host.querySelector('input')?.focus();
    };
    if(!register)host.querySelector<HTMLButtonElement>('#auth-forgot').onclick=()=>{
      const identifier=host.querySelector<HTMLInputElement>('[name=identifier]').value.trim();
      renderRecovery(host,login,{email:identifier.includes('@')?identifier:'',setPageTitle});
    };
    const showPassword=host.querySelector<HTMLButtonElement>('[data-password-toggle]');
    if(showPassword)showPassword.onclick=()=>{
      const password=host.querySelector<HTMLInputElement>('#login-password');
      const show=password.type==='password';
      password.type=show?'text':'password';
      showPassword.setAttribute('aria-pressed',String(show));
    };
    const demo=host.querySelector<HTMLButtonElement>('#demo-enter');
    if(demo)demo.onclick=async()=>{
      setButtonLoading(demo,true);
      try{await onDemo();}
      catch(error){
        setButtonLoading(demo,false);
        if(demo.isConnected){demo.focus({preventScroll:true});showNotice(error.message);}
      }
    };
    const form=host.querySelector('form');
    const submit=form.querySelector<HTMLButtonElement>('button[type=submit]');
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      const data=new FormData(form);
      if(!checkPasswordConfirmation(form,data))return;
      data.delete('confirm');
      setButtonLoading(submit,true);
      try {
        const account=await api<SignedIn | EmailChallenge>(register?'/api/register':'/api/login','POST',Object.fromEntries(data));
        if(!form.isConnected)return;
        if('verificationRequired' in account)confirmEmail(account);
        else await onEnter();
      }
      catch(error){
        setButtonLoading(submit,false);
        if(!form.isConnected)return;
        if(!form.contains(document.activeElement))submit.focus({preventScroll:true});
        showNotice(error.message);
      }
    };
    showNotice(message);
    message='';
  }
  if(forgotPassword || resetToken)renderRecovery(host,login,{token:forgotPassword?null:resetToken,setPageTitle});
  else if(googleSetup)void showGoogleSetup();
  else draw();
}
