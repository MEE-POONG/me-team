import { canEditProjectSequence, executionModes, type ExecutionMode } from '../shared/project-sequence';
import type { Project, Task } from './types';
import { api, ApiError, esc, icon, setButtonLoading } from './ui';
import { readWorkspaceSnapshot } from './workspace-state';
import { projectScopeForRoute } from '../shared/workspace-state';

type Context = {accountId:string; owner:boolean; changed:()=>Promise<void>; restoreFocus:()=>void};
type Draft = {taskId:string; mode?:ExecutionMode; add:string[]; remove:string[]};

function sequenceView(project:Project, tasks:Task[], owner:boolean) {
  const roots = tasks.filter(task=>task.projectId === project.id && task.workspaceId === project.workspaceId && !task.parentId);
  return {
    mode:project.executionMode ?? 'parallel',
    roots,
    rootIds:new Set(roots.map(task=>task.id)),
    editableRoots:roots.filter(task=>owner || !task.workAccessRootId),
  };
}

export function openProjectSequence(project:Project, tasks:Task[], context:Context) {
  let view = sequenceView(project,tasks,context.owner);
  const dialog = document.createElement('dialog');
  const lifetime = new AbortController();
  dialog.className = 'app-dialog';
  dialog.setAttribute('aria-labelledby','project-sequence-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="project-sequence-title">ลำดับงาน · ${esc(project.name)}</h2>
    <button type="button" class="icon-btn" aria-label="ปิด">${icon('x',18)}</button></div>
    <div class="dialog-body"><form>
      <div data-sequence-fields></div>
      <p class="form-help" role="status" tabindex="-1"></p>
      <p class="collaboration-error" role="alert" tabindex="-1"></p>
      <div class="form-footer">
        <button class="secondary" type="button" data-sequence-review hidden>ดูข้อมูลลำดับล่าสุด</button>
        <button class="primary" type="submit">บันทึกลำดับงาน</button>
      </div>
    </form></div>`;
  const close = () => { if (dialog.open) dialog.close(); };
  const form = dialog.querySelector('form');
  const fields = form.querySelector<HTMLElement>('[data-sequence-fields]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const review = form.querySelector<HTMLButtonElement>('[data-sequence-review]');
  const status = form.querySelector<HTMLElement>('[role="status"]');
  const error = form.querySelector<HTMLElement>('[role="alert"]');
  const path = '/api/projects/' + encodeURIComponent(project.id) + '/sequence';
  let saved = false;
  let busy = false;
  let editable = true;

  function renderPredecessors(taskId:string, draft?:Draft) {
    const panel = fields.querySelector<HTMLFieldSetElement>('[data-predecessors]');
    if (!panel) return;
    const current = view.editableRoots.find(task=>task.id === taskId);
    panel.hidden = !current;
    const ids = new Set(current?.dependencyIds);
    const add = new Set(draft?.add);
    const remove = new Set(draft?.remove);
    const missing = [...ids].filter(id=>!view.rootIds.has(id));
    const available = current ? view.roots.filter(task=>task.id !== current.id).map(task=>
      `<label class="board-move-item"><input type="checkbox" name="dependencyId" value="${esc(task.id)}"
        ${(ids.has(task.id) && !remove.has(task.id) || add.has(task.id)) ? 'checked' : ''}>
        <span>${esc(task.title)}</span></label>`).join('') : '';
    panel.querySelector('div').innerHTML = `${available}${missing.length ? `
      <fieldset class="board-move-fieldset"><legend>เงื่อนไขที่ใช้ไม่ได้ (${missing.length})</legend>
        <p class="form-help">งานที่อ้างอิงอาจถูกลบหรือย้ายออก หากต้องการเปลี่ยน ให้เลือกรายการที่จะเอาออกแล้วเลือกงานใหม่ด้านบน</p>
        ${missing.map((id,index)=>`<label class="board-move-item"><input type="checkbox" name="removeDependencyId" value="${esc(id)}"${remove.has(id) ? ' checked' : ''}>
          <span>นำเงื่อนไขที่ใช้ไม่ได้รายการ ${index + 1} ออก</span></label>`).join('')}
      </fieldset>` : ''}`;
  }

  function renderFields(draft?:Draft) {
    const mode = draft?.mode ?? view.mode;
    fields.innerHTML = `<label class="field">รูปแบบการทำงาน<select name="executionMode">
        <option value="parallel"${mode === 'parallel' ? ' selected' : ''}>คู่ขนาน</option>
        <option value="sequential"${mode === 'sequential' ? ' selected' : ''}>ต่อเนื่องตามงานที่ต้องรอ</option>
      </select></label>
      <p class="form-help">งานที่ไม่มีงานก่อนหน้าเริ่มพร้อมกันได้ การเรียงการ์ดบนบอร์ดใช้การจัดลำดับของบอร์ด</p>
      ${view.editableRoots.length ? `<label class="field">งานที่จะกำหนดลำดับ<select name="taskId"><option value="">เลือกงานหลัก</option>
        ${view.editableRoots.map(task=>`<option value="${esc(task.id)}"${draft?.taskId === task.id ? ' selected' : ''}>${esc(task.title)}</option>`).join('')}</select></label>
        <fieldset class="board-move-fieldset" data-predecessors hidden><legend>ต้องรองานเหล่านี้เสร็จก่อน</legend>
          <div class="board-move-list"></div></fieldset>` : ''}`;
    if (draft?.taskId) renderPredecessors(draft.taskId,draft);
  }

  function readDraft():Draft {
    const data = new FormData(form);
    const taskId = String(data.get('taskId') ?? '');
    const current = view.editableRoots.find(task=>task.id === taskId);
    const explicitlyRemoved = new Set(data.getAll('removeDependencyId'));
    const before = new Set(current?.dependencyIds);
    const retained = [...before].filter(id=>!view.rootIds.has(id) && !explicitlyRemoved.has(id));
    const after = new Set([...data.getAll('dependencyId').map(String),...retained]);
    const value = data.get('executionMode') as ExecutionMode;
    return {
      taskId,
      mode:executionModes.includes(value) && value !== view.mode ? value : undefined,
      add:[...after].filter(id=>!before.has(id)),
      remove:[...before].filter(id=>!after.has(id)),
    };
  }

  function pending(button:HTMLButtonElement, active:boolean) {
    busy = active;
    fields.inert = active || saved || !editable;
    fields.setAttribute('aria-busy',String(active));
    setButtonLoading(button,active);
    submit.disabled = active || !editable;
    review.disabled = active;
  }

  review.addEventListener('click',async ()=>{
    if (busy || saved) return;
    const draft = readDraft();
    pending(review,true);
    status.textContent = 'กำลังโหลดลำดับงานล่าสุด…';
    error.textContent = '';
    try {
      const {next} = await readWorkspaceSnapshot(projectScopeForRoute({page:'project',projectId:project.id}),null,lifetime.signal);
      if (!dialog.open) return;
      const latest = next?.projects.find(item=>item.id === project.id && item.workspaceId === project.workspaceId);
      const space = next?.workspaces.find(item=>item.id === project.workspaceId);
      if (!latest || next.user.id !== context.accountId || !canEditProjectSequence(space?.type,space?.role)) {
        throw new ApiError('โปรเจกต์ถูกย้ายหรือบัญชีนี้ไม่มีสิทธิ์แก้ลำดับงานแล้ว',403);
      }
      view = sequenceView(latest,next.tasks,space.role === 'owner');
      const target = view.editableRoots.find(task=>task.id === draft.taskId);
      const existing = new Set(target?.dependencyIds);
      const add = target ? draft.add.filter(id=>view.rootIds.has(id)) : [];
      const remove = target ? draft.remove.filter(id=>existing.has(id)) : [];
      const missing = [...draft.add,...draft.remove].filter(id=>!view.rootIds.has(id) && !existing.has(id)).length;
      const changedTarget = draft.taskId && !target;
      editable = true;
      renderFields({...draft,taskId:target?.id ?? '',add,remove});
      status.textContent = changedTarget ? 'งานที่กำลังแก้ไม่มีในรายการล่าสุด กรุณาเลือกงานหลักใหม่'
        : missing ? `โหลดข้อมูลล่าสุดแล้ว มีงานในร่าง ${missing} รายการที่ไม่มีในข้อมูลล่าสุด กรุณาตรวจรายการก่อนบันทึก`
        : 'โหลดข้อมูลล่าสุดแล้ว กรุณาตรวจรายการก่อนบันทึก';
      status.focus();
    } catch (failure) {
      if (!dialog.open) return;
      if ([401,403,404].includes(failure.status)) {
        editable = false;
        fields.replaceChildren();
      }
      status.textContent = '';
      error.textContent = failure.message || 'ยังโหลดข้อมูลล่าสุดไม่ได้ กรุณาลองอีกครั้ง';
      error.focus();
    } finally { pending(review,false); }
  });

  fields.addEventListener('change',event=>{
    const field = event.target as HTMLSelectElement;
    if (field.name === 'taskId') renderPredecessors(field.value);
  });

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || !editable) return;
    const {taskId,mode,add,remove} = readDraft();
    const update = {
      ...(mode ? {executionMode:mode} : {}),
      ...(taskId && (add.length || remove.length) ? {taskId,dependencyChanges:{add,remove}} : {}),
    };
    if (!saved && !Object.keys(update).length) { close(); return; }
    pending(submit,true);
    error.textContent = '';
    status.textContent = '';
    try {
      if (!saved) {
        await api(path,'PATCH',update);
        saved = true;
        review.hidden = true;
        submit.textContent = 'โหลดข้อมูลล่าสุด';
      }
      await context.changed();
      close();
    } catch (failure) {
      error.textContent = saved ? 'บันทึกแล้ว แต่ยังโหลดข้อมูลล่าสุดไม่ได้' : failure.message;
      if (!saved && [403,404,409].includes(failure.status)) review.hidden = false;
      error.focus();
    } finally { pending(submit,false); }
  });
  dialog.querySelector('.dialog-head button').addEventListener('click',close);
  dialog.addEventListener('close',()=>{lifetime.abort();dialog.remove();context.restoreFocus();},{once:true});
  renderFields();
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
