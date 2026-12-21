import type { ProjectDonate } from '../shared/project-donate';
import { type api, contentSkeleton, esc, setButtonLoading } from './ui';

const bankNames = [
  'ธนาคารกรุงเทพ',
  'ธนาคารกสิกรไทย',
  'ธนาคารกรุงไทย',
  'ธนาคารไทยพาณิชย์',
  'ธนาคารกรุงศรีอยุธยา',
  'ธนาคารทีเอ็มบีธนชาต',
  'ธนาคารยูโอบี',
  'ธนาคารซีไอเอ็มบี ไทย',
  'ธนาคารเกียรตินาคินภัทร',
  'ธนาคารแลนด์ แอนด์ เฮ้าส์',
];

export function mountProjectDonate(section:HTMLElement,endpoint:string,request:typeof api) {
  const dialog = section.closest('dialog');
  const toggle = section.querySelector<HTMLButtonElement>('[data-open-donate]');
  const content = section.querySelector<HTMLElement>('[data-donate-content]');
  const formHost = content.querySelector<HTMLElement>('[data-donate-form]');
  const error = content.querySelector<HTMLElement>('[role="alert"]');
  const status = content.querySelector<HTMLElement>('[role="status"]');
  let settings:ProjectDonate | undefined;
  let published = false;
  let busy = false;

  function setPublished(next:boolean) {
    published = next;
    section.hidden = !published;
    toggle.disabled = !published;
    if (!published) {
      content.hidden = true;
      toggle.setAttribute('aria-expanded','false');
      toggle.textContent = 'เปิด Donate';
      settings = undefined;
      formHost.replaceChildren();
      status.textContent = error.textContent = '';
    }
  }

  function syncMethod() {
    const bank = formHost.querySelector<HTMLFieldSetElement>('[data-bank-fields]');
    const isBank = formHost.querySelector<HTMLSelectElement>('[name="kind"]').value === 'bank';
    bank.disabled = bank.hidden = !isBank;
    formHost.querySelector('[data-number-label]').textContent = isBank ? 'เลขบัญชีธนาคาร' : 'หมายเลขพร้อมเพย์';
    formHost.querySelector('[data-number-help]').textContent = isBank ? '' : 'เบอร์มือถือ 10 หลัก หรือหมายเลขพร้อมเพย์ 13 หลัก';
  }

  function render() {
    const {payment,enabled,active} = settings;
    const bankName = payment?.kind === 'bank' ? payment.bankName : '';
    const banks = bankName && !bankNames.includes(bankName) ? [...bankNames, bankName] : bankNames;
    toggle.textContent = enabled ? 'ตั้งค่า Donate' : 'เปิด Donate';
    formHost.innerHTML = `<form>
      <label class="field">ช่องทางรับเงิน<select name="kind">
        <option value="bank">บัญชีธนาคาร</option><option value="promptpay"${payment?.kind === 'promptpay' ? ' selected' : ''}>พร้อมเพย์</option>
      </select></label>
      <fieldset class="board-move-fieldset" data-bank-fields>
        <label class="field">ชื่อธนาคาร<select name="bankName" required>
          <option value="" disabled${bankName ? '' : ' selected'}>เลือกธนาคาร</option>
          ${banks.map(name=>`<option value="${esc(name)}"${name === bankName ? ' selected' : ''}>${esc(name)}</option>`).join('')}
        </select></label>
      </fieldset>
      <label class="field"><span data-number-label></span>
        <input name="number" inputmode="numeric" maxlength="32" required autocomplete="off" value="${esc(payment?.number ?? '')}">
        <small class="form-help" data-number-help></small></label>
      <label class="field">ชื่อบัญชีผู้รับเงิน<input name="accountName" maxlength="100" autocomplete="off" required value="${esc(payment?.accountName ?? '')}"></label>
      <p class="form-help">ข้อมูลรับเงินจะแสดงให้ผู้เข้าชมหน้าสาธารณะเห็น</p>
      <div class="form-footer">
        ${enabled ? '<button type="submit" value="disable" class="secondary" formnovalidate>ปิด Donate</button>' : ''}
        <button type="submit" value="enable" class="primary">${active ? 'บันทึก Donate' : 'บันทึกและเปิด Donate'}</button>
      </div></form>`;
    syncMethod();
  }

  async function load() {
    if (busy || !published) return;
    busy = true;
    error.textContent = '';
    if (!settings) formHost.innerHTML = contentSkeleton('กำลังโหลดการตั้งค่า Donate…','form');
    formHost.setAttribute('aria-busy','true');
    try {
      const next = await request<ProjectDonate>(endpoint);
      if (!dialog.open || !published) return;
      setPublished(next.published);
      if (published) {settings = next; render();}
    } catch (failure) {
      if (!dialog.open || !published) return;
      error.textContent = failure.message;
      if (!settings) formHost.innerHTML = '<button type="button" class="secondary" data-donate-retry>ลองโหลดอีกครั้ง</button>';
    } finally { busy = false; formHost.removeAttribute('aria-busy'); }
  }

  toggle.addEventListener('click',()=>{
    if (!published) return;
    content.hidden = !content.hidden;
    toggle.setAttribute('aria-expanded',String(!content.hidden));
    if (!content.hidden) void load();
  });
  formHost.addEventListener('change',event=>{
    if ((event.target as HTMLSelectElement).name === 'kind') syncMethod();
  });
  formHost.addEventListener('click',event=>{
    if ((event.target as Element).closest('[data-donate-retry]')) void load();
  });
  formHost.addEventListener('submit',async event=>{
    event.preventDefault();
    const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (!published || !settings || busy || !button) return;
    const enabled = button.value === 'enable';
    const fields = new FormData(event.target as HTMLFormElement);
    const payment = enabled ? Object.fromEntries(fields) : null;
    busy = true;
    section.dataset.saving = 'true';
    status.textContent = error.textContent = '';
    setButtonLoading(button,true);
    try {
      const next = await request<ProjectDonate>(endpoint,'PATCH',{enabled,payment,revision:settings.revision});
      if (!dialog.open || !published) return;
      settings = next;
      render();
      status.textContent = enabled ? 'เปิด Donate แล้ว' : 'ปิด Donate แล้ว';
      formHost.querySelector<HTMLElement>('[value="enable"]').focus({preventScroll:true});
    } catch (failure) {
      if (!dialog.open || !published) return;
      error.textContent = failure.message;
      if (failure.status === 409 && !formHost.querySelector('[data-donate-retry]')) {
        formHost.insertAdjacentHTML('beforeend','<button type="button" class="secondary" data-donate-retry>โหลดข้อมูลล่าสุด</button>');
      }
    } finally {
      busy = false;
      delete section.dataset.saving;
      setButtonLoading(button,false);
    }
  });
  return setPublished;
}
