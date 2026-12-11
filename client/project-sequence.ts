import type { Project, Task } from './types';
import { api, esc, icon, setButtonLoading } from './ui';

export function openProjectSequence(project:Project, taskList:Task[], changed:()=>Promise<void>, restoreFocus:()=>void) {
  const roots = taskList.filter(task=>task.projectId === project.id && task.workspaceId === project.workspaceId && !task.parentId);
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog';
  dialog.setAttribute('aria-labelledby','project-sequence-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="project-sequence-title">ลำดับงาน · ${esc(project.name)}</h2>
    <button type="button" class="icon-btn" aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body"><form>
      <label class="field">รูปแบบการทำงาน<select name="executionMode">
        <option value="parallel">คู่ขนาน</option>
        <option value="sequential"${project.executionMode === 'sequential' ? ' selected' : ''}>ต่อเนื่องตามงานที่ต้องรอ</option>
      </select></label>
      <p class="form-help">งานที่ไม่มีงานก่อนหน้าเริ่มพร้อมกันได้ การเรียงการ์ดบนบอร์ดใช้การจัดลำดับของบอร์ด</p>
      ${roots.length ? `<label class="field">งานที่จะกำหนดลำดับ<select name="taskId"><option value="">เลือกงานหลัก</option>
        ${roots.map(task=>`<option value="${esc(task.id)}">${esc(task.title)}</option>`).join('')}</select></label>
        <fieldset class="board-move-fieldset" data-predecessors hidden><legend>ต้องรองานเหล่านี้เสร็จก่อน</legend>
          <div class="board-move-list"></div></fieldset>` : ''}
      <p class="collaboration-error" role="alert"></p>
      <div class="form-footer"><button class="primary" type="submit">บันทึกลำดับงาน</button></div>
    </form></div>`;
  const close = () => { if (dialog.open) dialog.close(); };
  const form = dialog.querySelector('form');
  const task = form.querySelector<HTMLSelectElement>('[name="taskId"]');
  const predecessors = form.querySelector<HTMLFieldSetElement>('[data-predecessors]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const error = dialog.querySelector('[role="alert"]');
  let saved = false;
  const rootIds = new Set(roots.map(item=>item.id));
  task?.addEventListener('change',()=>{
    const current = roots.find(item=>item.id === task.value);
    predecessors.hidden = !current;
    const ids = new Set(current?.dependencyIds);
    const missing = [...ids].filter(id=>!rootIds.has(id));
    const available = current ? roots.filter(item=>item.id !== current.id).map(item=>
      `<label class="board-move-item"><input type="checkbox" name="dependencyId" value="${esc(item.id)}"${ids.has(item.id) ? ' checked' : ''}>
        <span>${esc(item.title)}</span></label>`).join('') : '';
    predecessors.querySelector('div').innerHTML = `${available}${missing.length ? `
      <fieldset class="board-move-fieldset"><legend>เงื่อนไขที่ใช้ไม่ได้ (${missing.length})</legend>
        <p class="form-help">งานที่อ้างอิงอาจถูกลบหรือย้ายออก หากต้องการเปลี่ยน ให้เลือกรายการที่จะเอาออกแล้วเลือกงานใหม่ด้านบน</p>
        ${missing.map((id,index)=>`<label class="board-move-item"><input type="checkbox" name="removeDependencyId" value="${esc(id)}">
          <span>นำเงื่อนไขที่ใช้ไม่ได้รายการ ${index + 1} ออก</span></label>`).join('')}
      </fieldset>` : ''}`;
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    const data = new FormData(form);
    const taskId = data.get('taskId');
    const current = roots.find(item=>item.id === taskId);
    const removed = new Set(data.getAll('removeDependencyId'));
    const retained = current?.dependencyIds?.filter(id=>!rootIds.has(id) && !removed.has(id)) ?? [];
    setButtonLoading(submit,true);
    error.textContent = '';
    try {
      if (!saved) {
        await api('/api/projects/' + encodeURIComponent(project.id) + '/sequence','PATCH',{
          executionMode:data.get('executionMode'), ...(taskId ? {taskId,dependencyIds:[...data.getAll('dependencyId'),...retained]} : {}),
        });
        saved = true;
        submit.textContent = 'โหลดข้อมูลล่าสุด';
      }
      await changed();
      close();
    } catch (failure) {
      error.textContent = saved ? 'บันทึกแล้ว แต่ยังโหลดข้อมูลล่าสุดไม่ได้' : failure.message;
    } finally { setButtonLoading(submit,false); }
  });
  dialog.querySelector('.dialog-head button').addEventListener('click',close);
  dialog.addEventListener('close',()=>{dialog.remove();restoreFocus();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
