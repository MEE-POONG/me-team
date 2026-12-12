import { creationDestination, icon, setButtonLoading } from './ui';
import { creationRequest } from './creation-request';

export function openAdvisorTask(project: { id:string; name:string }, created: (id: string) => Promise<void>) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog';
  dialog.setAttribute('aria-labelledby','advisor-task-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="advisor-task-title">สร้างงาน · ที่ปรึกษา</h2>
    <button type="button" class="icon-btn" data-close aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body">
    <form>
      <label class="field">ชื่องาน<input name="title" required maxlength="200" autofocus></label>
      <label class="field">รายละเอียด<textarea name="description" rows="5" maxlength="10000"></textarea></label>
      <p class="collaboration-error" role="alert"></p>
      ${creationDestination(project.name,'advisor-save-destination')}
      <div class="form-footer"><button type="button" class="secondary" data-close>ยกเลิก</button>
        <button type="submit" class="primary" aria-describedby="advisor-save-destination">สร้างงาน</button></div>
    </form></div>`;
  const form = dialog.querySelector('form');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const close = () => { if (dialog.open) dialog.close(); };
  dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click',close));
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  let savedId: string | undefined;
  const submitTaskCreation = creationRequest('งาน').send;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    setButtonLoading(submit,true);
    error.textContent = '';
    try {
      if (!savedId) {
        const data = Object.fromEntries(new FormData(form));
        ({id:savedId} = await submitTaskCreation(`/api/projects/${encodeURIComponent(project.id)}/advisor-tasks`,data));
        form.querySelector('input').readOnly = true;
        form.querySelector('textarea').readOnly = true;
        submit.textContent = 'โหลดงานล่าสุด';
      }
      await created(savedId);
      close();
    } catch (failure) {
      error.textContent = savedId ? 'สร้างงานแล้ว แต่โหลดรายการล่าสุดไม่ได้' : failure.message;
    } finally {
      setButtonLoading(submit,false);
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
