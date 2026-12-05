import { api, esc, icon } from './ui';
import { displayRecoveryCodes, renderRecovery } from './recovery';
import { workspacePath } from '../shared/routes';

export const googleContinuation = 'continue-google';

export function startGoogleAuth(inviteToken:string | null) {
  if (inviteToken!==null) sessionStorage.setItem('meteam-google-invite',inviteToken);
  else sessionStorage.removeItem('meteam-google-invite');
  location.assign('/api/auth/google');
}

function errorLine(element: HTMLElement, message: string) {
  const notice = element.querySelector('[data-error]');
  if (notice) notice.textContent = message;
}

const input = (label: string, name: string, opts: string) => `<label class="field">${label}<input name="${name}" ${opts}></label>`;

type EmailChallenge = {verificationRequired:true; challengeId:string; email:string};
type SignedIn = {id:string; recoveryCodes?:string[]};
type GoogleOptions = {google:boolean; googleOrigin?:string};
type AuthOptions = {
  resetToken?: string | null;
  inviteToken?: string | null;
  message?: string;
  registrationPage?: boolean;
  onDemo?: () => Promise<void>;
};
const authCard = (title:string,body:string) => `<main class="auth-page"><section class="auth-card"><div class="brand"><img src="/mark.svg" width="38" height="38" alt=""><span>MeTeam</span></div><h1>${title}</h1>${body}</section></main>`;

const loginLayout = (intro: string, body: string) => `<main class="login-page">
  <div class="login-visual" aria-hidden="true"></div>
  <div class="brand login-brand"><img src="/mark.svg" width="42" height="42" alt=""><span>MeTeam</span></div>
  <section class="login-form-panel" aria-labelledby="login-title"><div class="login-form-inner">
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

export function showAuth(host:HTMLElement,onEnter:()=>Promise<void>,{resetToken,inviteToken=null,message='',registrationPage=false,onDemo}:AuthOptions) {
  let mode=registrationPage?'register':'login';
  const taskInvite=inviteToken!==null;
  let googleOptions:Promise<GoogleOptions>;
  function login(){mode='login';draw();}

  async function complete(account:SignedIn) {
    if (!account.recoveryCodes?.length) return onEnter();
    displayRecoveryCodes(host,account.recoveryCodes,async () => {
      try { await onEnter(); }
      catch(error) { host.querySelector('[data-status]').textContent=error.message; }
    });
  }

  function confirmEmail(challenge:EmailChallenge) {
    host.innerHTML=authCard('ยืนยันอีเมล',`<p>กรอกรหัส 8 หลักที่ส่งไปยัง <strong>${esc(challenge.email)}</strong> ภายใน 15 นาที</p>
      <form>${input('รหัสยืนยัน','code','type="text" inputmode="numeric" pattern="[0-9]{8}" minlength="8" maxlength="8" autocomplete="one-time-code" required')}
      <p class="form-error" data-error role="alert"></p><p class="form-help" data-status role="status"></p>
      <button class="primary" type="submit">ยืนยันอีเมล${icon('arrow-right',16)}</button></form>
      <div class="auth-links"><button type="button" class="text-btn" data-back>กลับไปสมัครสมาชิก</button><button type="button" class="text-btn" data-resend>ส่งรหัสอีกครั้ง</button></div>`);
    const form=host.querySelector('form');
    const field=form.querySelector('input');
    const submit=form.querySelector('button');
    const resend=host.querySelector<HTMLButtonElement>('[data-resend]');
    const status=host.querySelector<HTMLElement>('[data-status]');
    const busy=(value:boolean)=>{submit.disabled=value;resend.disabled=value;};
    host.querySelector<HTMLButtonElement>('[data-back]').onclick=draw;
    field.focus();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      errorLine(form,'');status.textContent='';busy(true);
      try {
        const account=await api<SignedIn>('/api/email/verify','POST',{challengeId:challenge.challengeId,code:field.value});
        if(form.isConnected)await complete(account);
      } catch(error){if(form.isConnected)errorLine(form,error.message);}
      finally{busy(false);}
    };
    resend.onclick=async()=>{
      errorLine(form,'');status.textContent='';busy(true);
      try {
        challenge=await api<EmailChallenge>('/api/email/resend','POST',{challengeId:challenge.challengeId});
        if(form.isConnected){status.textContent='ส่งรหัสยืนยันใหม่แล้ว';field.value='';field.focus();}
      } catch(error){if(form.isConnected)errorLine(form,error.message);}
      finally{busy(false);}
    };
  }

  function draw(){
    const register=mode==='register';
    const workspaceLogin=!register && !registrationPage;
    if(workspaceLogin) document.title='เข้าสู่ระบบ · MeTeam';
    const title=register?(registrationPage?'สมัครสมาชิก':'สร้างบัญชีของคุณ'):'เข้าสู่ระบบ';
    const intro=taskInvite ? 'ใช้อีเมลที่ระบุในคำเชิญเพื่อเข้าถึงงานที่แชร์กับคุณ' : register ? 'เริ่มจัดการงานในพื้นที่ส่วนตัวของคุณ' : 'เปิดพื้นที่ทำงานของคุณ';
    const googleButton='<button type="button" class="auth-google" data-google hidden><img src="/google-logo.png" width="18" height="18" alt="">เข้าสู่ระบบด้วย Google</button>';
    const modeToggle=workspaceLogin && !taskInvite
      ? '<p>ยังไม่มีบัญชี? <a class="text-btn" href="/register">สมัครสมาชิก</a></p>'
      : `<button type="button" class="text-btn" id="auth-toggle">${register?'มีบัญชีแล้ว เข้าสู่ระบบ':'ยังไม่มีบัญชี? สมัครสมาชิก'}</button>`;
    const demoButton=onDemo && !taskInvite ? '<button type="button" class="text-btn" id="demo-enter">ทดลองใช้งาน</button>' : '';
    const emailField=input('อีเมล','email','type="email" required maxlength="254" autocomplete="username"'+(workspaceLogin?' placeholder="name@example.com"':''));
    const passwordField=workspaceLogin ? loginPassword : input('รหัสผ่าน','password','type="password" required maxlength="256" '+(register?'minlength="8" placeholder="อย่างน้อย 8 ตัวอักษร" autocomplete="new-password"':'autocomplete="current-password"'));
    const formMarkup=`<form>${register?input('ชื่อที่แสดง','name','required maxlength="100" autocomplete="name"'):''}
      ${emailField}${passwordField}<p class="form-error" data-error role="alert">${esc(message)}</p>
      <button class="primary" type="submit">${register?'สมัครสมาชิก':'เข้าสู่ระบบ'}${icon('arrow-right',workspaceLogin?20:16)}</button></form>`;

    host.innerHTML=workspaceLogin ? loginLayout(intro,`${formMarkup}
      <div class="auth-divider login-divider" data-google-divider hidden>หรือ</div>${googleButton}
      <div class="login-footer">${modeToggle}${demoButton}</div>`)
      : authCard(title,`<p>${intro}</p>
        ${registrationPage?`${googleButton}<div class="auth-divider" data-google-divider hidden><span>${register?'หรือสมัครด้วยอีเมล':'หรือเข้าสู่ระบบด้วยอีเมล'}</span></div>`:''}
        ${formMarkup}${registrationPage?'':googleButton}
        ${register?'':'<button type="button" class="text-btn forgot-link" id="auth-forgot">ลืมรหัสผ่าน?</button>'}
        <div class="auth-links">${modeToggle}${demoButton}</div>`);
    message='';
    const google=host.querySelector<HTMLButtonElement>('[data-google]');
    const divider=host.querySelector<HTMLElement>('[data-google-divider]');
    googleOptions??=api<GoogleOptions>('/api/auth/options').catch(()=>({google:false}));
    void googleOptions.then(({google:available,googleOrigin})=>{
      google.onclick=()=>{
        if(!googleOrigin) return startGoogleAuth(inviteToken);
        const target=new URL(workspacePath,googleOrigin);
        const fragment=new URLSearchParams({[googleContinuation]:'1'});
        if(inviteToken!==null) fragment.set('task-invite',inviteToken);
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
      const email=host.querySelector<HTMLInputElement>('[name=email]').value;
      renderRecovery(host,login,null,email);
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
      demo.disabled=true;
      try{await onDemo();}
      catch(error){if(demo.isConnected)errorLine(host,error.message);demo.disabled=false;}
    };
    const form=host.querySelector('form');
    const submit=form.querySelector<HTMLButtonElement>('button[type=submit]');
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      errorLine(form,'');submit.disabled=true;
      try {
        const account=await api<SignedIn | EmailChallenge>(register?'/api/register':'/api/login','POST',Object.fromEntries(new FormData(form)));
        if(!form.isConnected)return;
        if('verificationRequired' in account)confirmEmail(account);
        else await complete(account);
      }
      catch(error){if(form.isConnected)errorLine(form,error.message);submit.disabled=false;}
    };
  }
  if(resetToken)renderRecovery(host,login,resetToken);else draw();
}
