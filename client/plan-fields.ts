import { defaultTesting, planSummary, workflowNames, type Workflow } from '../shared/workflow';

export function planFields(workflow: Workflow = 'normal', requiresTest = defaultTesting(workflow)): string {
  const options = Object.entries(workflowNames).map(([key,name]) =>
    `<option value="${key}" ${key===workflow?'selected':''}>${name}</option>`
  ).join('');
  return `<fieldset class="plan-fields"><legend>ขั้นตอนของงาน</legend>
    <label class="field">รูปแบบแผน<select name="workflow">${options}</select></label>
    <label class="plan-test" ${workflow==='easy'?'hidden':''}><input name="requiresTest" type="checkbox" ${requiresTest?'checked':''} ${workflow==='easy'?'disabled':''}>เพิ่มขั้นทดสอบหลังตรวจผ่าน</label>
    <p class="plan-preview" aria-live="polite">${planSummary(workflow, requiresTest)}</p></fieldset>`;
}

export function updatePlanFields(fieldset: HTMLElement, workflow: Workflow, requiresTest: boolean) {
  const test = fieldset.querySelector<HTMLInputElement>('[name="requiresTest"]');
  fieldset.querySelector<HTMLSelectElement>('[name="workflow"]').value = workflow;
  test.disabled = workflow === 'easy';
  test.checked = !test.disabled && requiresTest;
  test.closest('label').hidden = test.disabled;
  fieldset.querySelector('.plan-preview').textContent = planSummary(workflow, test.checked);
}

export function handlePlanFieldChange(event: Event): boolean {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return false;
  const fieldset = target.closest<HTMLElement>('.plan-fields');
  if (!fieldset || !['workflow', 'requiresTest'].includes(target.name)) return false;
  const workflow = fieldset.querySelector<HTMLSelectElement>('[name="workflow"]').value as Workflow;
  const requiresTest = target.name === 'workflow' ? defaultTesting(workflow) : (target as HTMLInputElement).checked;
  updatePlanFields(fieldset, workflow, requiresTest);
  return true;
}
