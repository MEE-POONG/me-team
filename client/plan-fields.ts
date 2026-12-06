import { defaultTesting, planSummary, workflowNames, type Workflow } from '../shared/workflow';

export function planFields(workflow: Workflow = 'normal', requiresTest = defaultTesting(workflow)): string {
  const options = Object.entries(workflowNames).map(([key,name]) =>
    `<option value="${key}" ${key===workflow?'selected':''}>${name}</option>`
  ).join('');
  return `<fieldset class="plan-fields"><legend>ขั้นตอนของงาน</legend>
    <label class="field">รูปแบบแผน<select name="workflow">${options}</select></label>
    <input name="requiresTest" type="hidden" value="${requiresTest}">
    <p class="plan-preview" aria-live="polite">${planSummary(workflow, requiresTest)}</p></fieldset>`;
}

export function updatePlanFields(fieldset: HTMLElement, workflow: Workflow, requiresTest: boolean) {
  const test = fieldset.querySelector<HTMLInputElement>('[name="requiresTest"]');
  fieldset.querySelector<HTMLSelectElement>('[name="workflow"]').value = workflow;
  const testing = workflow !== 'easy' && requiresTest;
  test.value = String(testing);
  fieldset.querySelector('.plan-preview').textContent = planSummary(workflow, testing);
}

export function handlePlanFieldChange(event: Event): boolean {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement) || target.name !== 'workflow') return false;
  const fieldset = target.closest<HTMLElement>('.plan-fields');
  if (!fieldset) return false;
  const workflow = target.value as Workflow;
  updatePlanFields(fieldset, workflow, defaultTesting(workflow));
  return true;
}
