import { api, esc, icon, setButtonLoading } from './ui';
import { showNotice } from './notice';
import { resetCodeLifetimeMinutes, resetCodeResendMinutes, type PasswordResetRequest } from '../shared/password-recovery';

const brand = '<div class="brand"><img src="/api/branding/logo" width="38" height="38" alt=""><span>MeTeam</span></div>';
const shell = (title:string,content:string) => `<main class="auth-page"><section class="auth-card">${brand}<h1>${title}</h1>${content}</section></main>`;
const emailField = '<label class="field">อีเมลบัญชี<input name="email" type="email" autocomplete="username" maxlength="254" required></label>';
const passwordFields = '<label class="field">รหัสผ่านใหม่<input name="password" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>'+
  '<label class="field">ยืนยันรหัสผ่านใหม่<input name="confirm" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>';

/** Consume the fragment before restoring a previous account session or changing screens. */
export function readResetToken():string | null {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('reset')) return null;
  const token = params.get('reset');
  history.replaceState(history.state,'',location.pathname+location.search);
  return token || 'invalid';
}

export function renderRecovery(host:HTMLElement,onLogin:()=>void,{token:initialToken,email:initialEmail='',setPageTitle}: {
  token?: string | null; email?: string; setPageTitle?: (title: string) => void;
} = {}) {
  type Mode = 'email' | 'email-code' | 'not-member' | 'backup' | 'token' | 'unavailable' | 'done';
  let mode:Mode = initialToken ? 'token' : 'email';
  let previousEmail = initialEmail;
  let reference = '';
  function showMode(next:Mode) {
    mode = next;
    draw();
    host.querySelector<HTMLElement>('input, [data-login]')?.focus();
  }

  function draw() {
    const titles:Record<Mode,string> = {email:'ลืมรหัสผ่าน','email-code':'ตั้งรหัสผ่านใหม่','not-member':'อีเมลนี้ยังไม่ได้เป็นสมาชิก MeTeam',backup:'กู้คืนด้วยรหัสสำรอง',
      token:'ตั้งรหัสผ่านใหม่',unavailable:'ระบบส่งอีเมลยังไม่พร้อมใช้งาน',done:'ตั้งรหัสผ่านใหม่แล้ว'};
    setPageTitle?.(titles[mode]);
    const hints:Record<Mode,string> = {
      email:'กรอกอีเมลบัญชีเพื่อรับรหัสตั้งรหัสผ่านใหม่',
      'email-code':`ตรวจอีเมล <strong class="reset-recipient">${esc(previousEmail)}</strong> แล้วนำรหัส 8 หลักมากรอก รหัสใช้ได้ ${resetCodeLifetimeMinutes} นาทีหลังส่งคำขอ`,
      'not-member':`ไม่พบบัญชีที่ใช้อีเมล <strong class="reset-recipient">${esc(previousEmail)}</strong> คุณสมัครสมาชิกหรือแก้ไขอีเมลเพื่อลองอีกครั้งได้`,
      backup:'กรอกอีเมลบัญชีและรหัสกู้คืนที่คุณเก็บไว้',
      token:'ตั้งรหัสผ่านใหม่อย่างน้อย 8 ตัวอักษร',
      unavailable:'หากคุณเก็บรหัสกู้คืนไว้ สามารถใช้รหัสนั้นกับอีเมลบัญชีได้',
      done:'เข้าสู่ระบบด้วยรหัสผ่านใหม่ แล้วสร้างรหัสกู้คืนชุดใหม่ได้ในหน้าโปรไฟล์'
    };
    const emailCode = mode === 'email-code';
    const hasForm = mode !== 'unavailable' && mode !== 'done' && mode !== 'not-member';
    host.innerHTML = shell(titles[mode],`<p>${hints[mode]}</p>
      ${emailCode ? `<div class="reset-reference">เลขอ้างอิง <code>${esc(reference)}</code></div>
        <p>เลือกอีเมลที่มีเลขอ้างอิงตรงกับหน้านี้</p>` : ''}
      ${hasForm ? `<form>${mode === 'email' || mode === 'backup' ? emailField : ''}
        ${mode === 'backup' ? '<label class="field">รหัสกู้คืน<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="64"></label>' : ''}
        ${emailCode ? '<label class="field">รหัสจากอีเมล<input name="code" type="text" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required></label>' : ''}
        ${mode !== 'email' ? passwordFields : ''}
        <button class="primary" type="submit">${mode === 'email' ? 'ส่งรหัสทางอีเมล' : 'บันทึกรหัสผ่านใหม่'}${icon('arrow-right',16)}</button></form>` : ''}
      <div class="auth-links${emailCode ? ' reset-actions' : ''}">${emailCode ? '<button class="text-btn" type="button" data-resend>ส่งรหัสอีกครั้ง</button>' : ''}
        ${mode === 'not-member' ? '<a class="primary" href="/register">สมัครสมาชิก</a>' : ''}
        ${emailCode || mode === 'not-member' || mode === 'backup' || mode === 'token' ? `<button class="text-btn" type="button" data-choice="email">${emailCode || mode === 'not-member' ? 'เปลี่ยนอีเมล' : 'ขอรหัสทางอีเมล'}</button>` : ''}
        ${mode !== 'done' && mode !== 'backup' && mode !== 'not-member' ? '<button class="text-btn" type="button" data-choice="backup">ใช้รหัสกู้คืนแทน</button>' : ''}
        <button type="button" class="${mode === 'done' ? 'primary' : 'text-btn'}" data-login>กลับไปเข้าสู่ระบบ</button></div>`);
    host.querySelector<HTMLButtonElement>('[data-login]').onclick = onLogin;
    const email = host.querySelector<HTMLInputElement>('[name=email]');
    if (email) email.value = previousEmail;
    host.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach(button => button.onclick = () => {
      if (email) previousEmail = email.value;
      showMode(button.dataset.choice as Mode);
    });
    const form = host.querySelector('form');
    if (!form) return;
    const buttons = host.querySelectorAll<HTMLButtonElement>('button');
    const submit = form.querySelector('button');
    const busy = (button: HTMLButtonElement, value: boolean) => {
      buttons.forEach(control => { control.disabled = value; });
      setButtonLoading(button, value);
    };
    async function requestCode() {
      const result = await api<PasswordResetRequest>('/api/password/forgot','POST',{email:previousEmail});
      if (!host.contains(form)) return;
      if ('member' in result && result.member === false) showMode('not-member');
      else if (!result.emailAvailable) showMode('unavailable');
      else if (emailCode && result.reference === reference) {
        form.querySelector('input')?.focus();
        showNotice(`ใช้เลขอ้างอิงเดิมได้ หากยังไม่ได้รับอีเมล ให้ลองส่งอีกครั้งเมื่อครบ ${resetCodeResendMinutes} นาทีหลังส่งคำขอก่อนหน้า`);
      } else {
        reference = result.reference;
        showMode('email-code');
        if (emailCode) showNotice('ขอรหัสใหม่แล้ว ให้ใช้อีเมลที่มีเลขอ้างอิงนี้');
      }
    }
    const resend = host.querySelector<HTMLButtonElement>('[data-resend]');
    if (resend) resend.onclick = async () => {
      busy(resend, true);
      let message = '';
      try { await requestCode(); }
      catch (failure) { message = failure.message; }
      finally { busy(resend, false); }
      if (message && form.isConnected) {
        resend.focus({ preventScroll: true });
        showNotice(message);
      }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const data = new FormData(form);
      const submittedMode = mode;
      if (submittedMode !== 'email' && data.get('password') !== data.get('confirm')) {
        form.querySelector<HTMLInputElement>('[name=confirm]').focus();
        showNotice('รหัสผ่านใหม่ทั้งสองช่องต้องตรงกัน');
        return;
      }
      busy(submit, true);
      if (email) previousEmail = email.value;
      let message = '';
      try {
        if (submittedMode === 'email') await requestCode();
        else {
          const proof = submittedMode === 'token' ? {token:initialToken} : {
            email:previousEmail,code:data.get('code'),...(emailCode ? {reference} : {})
          };
          await api('/api/password/reset','POST',{...proof,password:data.get('password')});
          if (!host.contains(form)) return;
          initialToken = null;
          showMode('done');
        }
      } catch (failure) { message = failure.message; }
      finally { busy(submit, false); }
      if (message && form.isConnected) {
        if (!form.contains(document.activeElement)) form.querySelector('input')?.focus();
        showNotice(message);
      }
    };
  }
  showMode(mode);
}
