// Shared by the web UI and the API so every view advances through the same gates.
export const statusLabel = Object.freeze({
  todo: 'รอดำเนินการ', rework: 'รอแก้ไข', doing: 'กำลังทำ', review: 'รอตรวจสอบ',
  testing: 'รอทดสอบ', approval: 'รออนุมัติ', done: 'เสร็จสิ้น',
  cancelled: 'ยกเลิก', closed: 'ปิดถาวร', mixed: 'สิ้นสุดแล้ว',
});
export type Status = keyof typeof statusLabel;
export const statusOrder = Object.freeze(Object.keys(statusLabel) as Status[]);
export const workflowNames = Object.freeze({easy:'Easy', normal:'Normal', hard:'Hard'});
export type Workflow = keyof typeof workflowNames;
export interface Plan { workflow: Workflow; requiresTest: boolean }
export const defaultTesting = (workflow: Workflow) => workflow === 'hard';
export const isDecisionStage = (status: string) => ['review', 'testing', 'approval'].includes(status);

export function workflowSteps(workflow: Workflow = 'normal', requiresTest = defaultTesting(workflow)): Status[] {
  if (workflow === 'easy') return ['todo', 'doing', 'done'];
  const steps: Status[] = workflow === 'hard' ? ['todo', 'doing', 'review'] : ['todo', 'rework', 'doing', 'review'];
  if (requiresTest) steps.push('testing');
  if (workflow === 'hard') steps.push('approval');
  return [...steps, 'done'];
}

type WorkflowTask = Partial<Plan> & { status: Status };
export function nextStatus(task: WorkflowTask): Status | null {
  if (task.workflow === 'hard' && task.status === 'rework') return 'doing';
  const steps = workflowSteps(task.workflow, task.requiresTest);
  const index = steps.indexOf(task.status);
  return index < 0 ? null : steps[index + 1] ?? null;
}

export function actionLabel(task: WorkflowTask): string {
  const next = nextStatus(task);
  if (task.status === 'review') {
    if (next === 'testing') return 'ตรวจผ่าน ส่งทดสอบ';
    if (next === 'approval') return 'ตรวจผ่าน ส่งอนุมัติ';
    return 'ตรวจผ่านและจบงาน';
  }
  if (task.status === 'testing') return next === 'approval' ? 'ทดสอบผ่าน ส่งอนุมัติ' : 'ทดสอบผ่านและจบงาน';
  if (task.status === 'approval') return 'อนุมัติและจบงาน';
  return {doing:'เริ่มทำงาน', rework:'ส่งเข้าคิวรอแก้ไข', review:'ส่งตรวจสอบ', done:'ทำงานเสร็จสิ้น'}[next] || '';
}

export function planSummary(workflow: Workflow, requiresTest: boolean): string {
  return workflowSteps(workflow, requiresTest).map(status => statusLabel[status]).join(' → ');
}
