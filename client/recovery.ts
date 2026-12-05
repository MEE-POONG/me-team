import { api, esc, icon } from './ui';
import { resetCodeLifetimeMinutes, resetCodeResendMinutes, type PasswordResetRequest } from '../shared/password-recovery';

const brand = '<div class="brand"><img src="/mark.svg" width="38" height="38" alt=""><span>MeTeam</span></div>';
const shell = (title:string,content:string) => `<main class="auth-page"><section class="auth-card">${brand}<h1>${title}</h1>${content}</section></main>`;
const emailField = '<label class="field">อีเมลบัญชี<input name="email" type="email" autocomplete="username" maxlength="254" required></label>';
const passwordFields = '<label class="field">รหัสผ่านใหม่<input name="password" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>'+
  '<label class="field">ยืนยันรหัสผ่านใหม่<input name="confirm" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>';
const errorLine = '<p class="form-error" data-error role="alert"></p>';

/** Consume the fragment before restoring a previous account session or changing screens. */
export function readResetToken():string | null {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('reset')) return null;
  const token = params.get('reset');
  history.replaceState(history.state,'',location.pathname+location.search);
  return token || 'invalid';
}

export function displayRecoveryCodes(host:HTMLElement,codes:string[],onContinue:()=>void) {
  host.innerHTML = shell('เก็บรหัสกู้คืนบัญชี',`<p>หากลืมรหัสผ่าน คุณสามารถใช้รหัสด้านล่างคู่กับอีเมลบัญชีได้ภายใน 1 ปี เก็บสำเนาไว้ในที่ปลอดภัยก่อนปิดหน้านี้</p>
    <div class="field"><label for="auth-recovery-codes">รหัสกู้คืน</label><textarea id="auth-recovery-codes" class="recovery-codes" rows="${codes.length}" readonly spellcheck="false" data-codes>${codes.map(esc).join('\n')}</textarea></div>
    <div class="auth-links"><button type="button" class="text-btn" data-copy>${icon('copy',16)}คัดลอกรหัสทั้งหมด</button></div>
    <p aria-live="polite" data-status></p><button type="button" class="primary" data-continue>เก็บรหัสแล้ว ดำเนินการต่อ${icon('arrow-right',16)}</button>`);
  host.querySelector<HTMLButtonElement>('[data-continue]').onclick = onContinue;
  host.querySelector<HTMLButtonElement>('[data-copy]').onclick = async () => {
    const status = host.querySelector<HTMLElement>('[data-status]');
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      status.textContent = 'คัดลอกรหัสแล้ว';
    } catch {
      const field = host.querySelector<HTMLTextAreaElement>('[data-codes]');
      field.focus(); field.select();
      status.textContent = 'เลือกรหัสไว้แล้ว ใช้คำสั่งคัดลอกของอุปกรณ์เพื่อเก็บรหัส';
    }
  };
}

export function renderRecovery(host:HTMLElement,onLogin:()=>void,initialToken?:string | null,initialEmail = '') {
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
    const hints:Record<Mode,string> = {
      email:'กรอกอีเมลบัญชีเพื่อรับรหัสตั้งรหัสผ่านใหม่',
      'email-code':`ตรวจอีเมล <strong class="reset-recipient">${esc(previousEmail)}</strong> แล้วนำรหัส 8 หลักมากรอก รหัสใช้ได้ ${resetCodeLifetimeMinutes} นาทีหลังส่งคำขอ`,
      'not-member':`ไม่พบบัญชีที่ใช้อีเมล <strong class="reset-recipient">${esc(previousEmail)}</strong> คุณสมัครสมาชิกหรือแก้ไขอีเมลเพื่อลองอีกครั้งได้`,
      backup:'ใช้รหัสกู้คืนที่เก็บไว้ตอนสมัครหรือสร้างไว้ในหน้าโปรไฟล์',
      token:'ตั้งรหัสผ่านใหม่อย่างน้อย 8 ตัวอักษร',
      unavailable:'คุณสามารถใช้รหัสกู้คืนที่เก็บไว้ตอนสมัครหรือสร้างไว้ในหน้าโปรไฟล์',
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
        ${mode !== 'email' ? passwordFields : ''}${errorLine}
        ${emailCode ? '<p class="form-help" data-status role="status"></p>' : ''}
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
    const error = form.querySelector<HTMLElement>('[data-error]');
    const status = form.querySelector<HTMLElement>('[data-status]');
    const buttons = host.querySelectorAll<HTMLButtonElement>('button');
    const busy = (disabled:boolean) => buttons.forEach(button => { button.disabled = disabled; });
    async function requestCode() {
      const result = await api<PasswordResetRequest>('/api/password/forgot','POST',{email:previousEmail});
      if (!host.contains(form)) return;
      if ('member' in result && result.member === false) showMode('not-member');
      else if (!result.emailAvailable) showMode('unavailable');
      else if (emailCode && result.reference === reference) {
        status.textContent = `ใช้เลขอ้างอิงเดิมได้ หากยังไม่ได้รับอีเมล ให้ลองส่งอีกครั้งเมื่อครบ ${resetCodeResendMinutes} นาทีหลังส่งคำขอก่อนหน้า`;
      } else {
        reference = result.reference;
        showMode('email-code');
        if (emailCode) host.querySelector<HTMLElement>('[data-status]').textContent = 'ขอรหัสใหม่แล้ว ให้ใช้อีเมลที่มีเลขอ้างอิงนี้';
      }
    }
    const resend = host.querySelector<HTMLButtonElement>('[data-resend]');
    if (resend) resend.onclick = async () => {
      error.textContent = ''; status.textContent = ''; busy(true);
      try { await requestCode(); }
      catch (failure) { error.textContent = failure.message; }
      finally { busy(false); }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.querySelector('button').disabled) return;
      const data = new FormData(form);
      const submittedMode = mode;
      error.textContent = '';
      if (status) status.textContent = '';
      if (submittedMode !== 'email' && data.get('password') !== data.get('confirm')) {
        error.textContent = 'รหัสผ่านใหม่ทั้งสองช่องต้องตรงกัน';
        form.querySelector<HTMLInputElement>('[name=confirm]').focus(); return;
      }
      busy(true);
      if (email) previousEmail = email.value;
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
      } catch (failure) { error.textContent = failure.message; }
      finally { busy(false); }
    };
  }
  showMode(mode);
}
