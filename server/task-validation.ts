import { createHash } from 'node:crypto';
import { defaultTesting, statusOrder } from '../shared/workflow.ts';
import type { Plan, Status, Workflow } from '../shared/workflow.ts';
import { cleanTaskDescription } from './task-description.ts';
import { inlineTaskFields, isInlineTaskField, taskFieldConflictCode, taskFieldValue } from '../shared/task-inline-edit.ts';

type StoredPlan = {workflow:Workflow, requiresTest:boolean | number};
type PlanInput = {workflow?:unknown, requiresTest?:unknown};
type TaskInput = PlanInput & Record<string,unknown>;
type EditableFields = {title:string,description:string,descriptionHtml:string | null,status:Status,priority:string,blocked:number,startDate:string,dueDate:string,projectId:string | null};

const basePlan:Plan = {workflow:'normal',requiresTest:false};

function resolvePlan(input:PlanInput, base:StoredPlan = basePlan):Plan {
  const workflow = input.workflow === undefined ? base.workflow : choice(input.workflow, ['easy','normal','hard'] as const);
  const requiresTest = input.requiresTest === undefined ?
    (workflow === base.workflow ? Boolean(base.requiresTest) : defaultTesting(workflow)) : input.requiresTest;
  if (typeof requiresTest !== 'boolean') throw new ApiError(400,'กรุณาระบุว่าจะใช้ขั้นทดสอบหรือไม่');
  if (workflow === 'easy' && requiresTest) throw new ApiError(400,'กระบวนการแบบง่ายไม่มีขั้นทดสอบ');
  return {workflow,requiresTest};
}

export class ApiError extends Error {
  status:number;
  code?:string;
  constructor(status:number, message:string, code?:string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function stringField(value:unknown, label:string, limit:number, required = false):string {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw new ApiError(400, `กรุณาตรวจสอบ${label} (ไม่เกิน ${limit} ตัวอักษร)`);
  }
  return value.trim();
}

export function choice<T extends string>(value:unknown, options:readonly T[]):T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw new ApiError(400, 'ค่าที่เลือกไม่ถูกต้อง');
  return value as T;
}

function idField(value:unknown):string {
  if (typeof value !== 'string' || !value || value.length > 100) throw new ApiError(400, 'รหัสอ้างอิงไม่ถูกต้อง');
  return value;
}

function dateField(value) {
  if (value === '') return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApiError(400, 'วันที่ไม่ถูกต้อง');
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new ApiError(400, 'วันที่ไม่ถูกต้อง');
  return value;
}

const terminal = new Set(['done', 'cancelled', 'closed', 'mixed']);
const manualStatuses = statusOrder.filter(status => status !== 'mixed');
const noAccess = () => new ApiError(404, 'ไม่พบรายการนี้ในพื้นที่ที่เข้าถึงได้');
const noDelete = () => new ApiError(403, 'คุณไม่มีสิทธิ์ลบหรือกู้คืนงานนี้');

function checkVersion(task, expected) {
  if (!Number.isSafeInteger(expected)) throw new ApiError(400, 'กรุณาระบุเวอร์ชันงาน');
  if (task.version !== expected) throw new ApiError(409, 'งานมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดก่อนลองอีกครั้ง');
}

export function taskDescriptionRevision(task: {description?: string; descriptionHtml?: string | null}) {
  return createHash('sha256').update(JSON.stringify([task.description ?? '',task.descriptionHtml ?? null])).digest('hex');
}

export function checkTaskFieldExpectation(
  task: Partial<EditableFields> & {version: number}, input: TaskInput, fields: Partial<EditableFields>,
) {
  const expected = input.expectedField as {field?: unknown; value?: unknown} | null;
  const field = expected?.field;
  if (!isInlineTaskField(field) || !Object.hasOwn(expected, 'value') || !Object.hasOwn(fields, field) || !Number.isSafeInteger(input.version)) {
    throw new ApiError(400, 'ข้อมูลสำหรับตรวจการแก้ไขไม่ถูกต้อง');
  }
  const inputs = field === 'description' ? ['description', 'descriptionHtml'] : [field];
  if (Object.keys(input).some(key => !['version', 'expectedField', 'expectedDraftScope', ...inputs].includes(key))) {
    throw new ApiError(400, 'บันทึกข้อมูลที่ตรวจการแก้ไขได้ครั้งละช่อง');
  }
  if ((input.version as number) > task.version) checkVersion(task, input.version);
  const current = field === 'description' ? taskDescriptionRevision(task) : taskFieldValue(field, task);
  if (typeof expected.value !== typeof current) throw new ApiError(400, 'ข้อมูลสำหรับตรวจการแก้ไขไม่ถูกต้อง');
  const proposed = field === 'description' ? taskDescriptionRevision(fields) : taskFieldValue(field, fields);
  if (current === expected.value || current === proposed) return;
  throw new ApiError(409, 'มีคนแก้ข้อมูลช่องเดียวกันแล้ว ระบบยังเก็บค่าที่คุณกรอกไว้', taskFieldConflictCode);
}

function canDelete(task) {
  if (task.workAccessRootId) return task.canDelete;
  return task.role === 'owner' || task.role === 'manager';
}

function derivedStatus(children, manual) {
  if (!children.length) return manual;
  if (children.some(row => !terminal.has(row.status))) return terminal.has(manual) ? 'doing' : manual;
  const first = children[0].status;
  return children.every(row => row.status === first) ? first : 'mixed';
}

function validateFields(input:TaskInput) {
  const fields:Partial<EditableFields> = {};
  if ('title' in input) fields.title = stringField(input.title, 'ชื่องาน', 200, true);
  if ('descriptionHtml' in input) {
    const { text, html, hasStructure } = cleanTaskDescription(stringField(input.descriptionHtml, 'รูปแบบรายละเอียด', 65536));
    fields.description = stringField(text, 'รายละเอียด', 10000);
    fields.descriptionHtml = text || hasStructure ? html : null;
  } else if ('description' in input) {
    fields.description = stringField(input.description, 'รายละเอียด', 10000);
    fields.descriptionHtml = null;
  }
  if ('status' in input) fields.status = choice(input.status, manualStatuses);
  if ('priority' in input) fields.priority = choice(input.priority, ['low','normal','high']);
  if ('blocked' in input) {
    if (typeof input.blocked !== 'boolean') throw new ApiError(400, 'ป้ายติดปัญหาไม่ถูกต้อง');
    fields.blocked = Number(input.blocked);
  }
  if ('startDate' in input) fields.startDate = dateField(input.startDate);
  if ('dueDate' in input) fields.dueDate = dateField(input.dueDate);
  return fields;
}

function validateRange({startDate, dueDate}:{startDate?:string,dueDate?:string}, staleDateEdit = false) {
  if (startDate && dueDate && startDate > dueDate) {
    if (staleDateEdit) throw new ApiError(409, 'มีคนเปลี่ยนวันที่แล้ว กรุณาดูช่วงวันที่ล่าสุดก่อนบันทึก', taskFieldConflictCode);
    throw new ApiError(400, 'วันเริ่มต้องไม่อยู่หลังกำหนดส่ง');
  }
}

const fieldLabels = {title:'ชื่องาน',description:'รายละเอียด',priority:'ความสำคัญ',blocked:'ป้ายติดปัญหา',startDate:'วันเริ่ม',dueDate:'กำหนดส่ง',projectId:'โปรเจกต์'};
const reversibleFields = new Set<string>(inlineTaskFields);
function fieldValue(key, value, descriptionHtml?:string) {
  if (key === 'description' && descriptionHtml) return { text: value, html: descriptionHtml };
  return key === 'blocked' ? Boolean(value) : value;
}

export { resolvePlan, idField, noAccess, noDelete, checkVersion, canDelete, derivedStatus, terminal, validateFields, validateRange, fieldLabels, reversibleFields, fieldValue };
