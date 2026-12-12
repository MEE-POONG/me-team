import { normalizeProjectRepositoryUrls, projectDescriptionLimit, projectDetailFields, projectDetailsConflictCode, projectRepositoryLimit, sameProjectDetail, type ProjectDetails } from '../shared/project-details.ts';
import { ApiError, idField, stringField } from './task-validation.ts';

export function checkProjectWorkspace(workspaceId:string,expected:unknown) {
  if (expected !== undefined && idField(expected) !== workspaceId) {
    throw new ApiError(409,'พื้นที่ของโปรเจกต์เปลี่ยนแล้ว กรุณาเปิดโปรเจกต์ล่าสุดก่อนบันทึก','project_scope_changed');
  }
}

export const projectSettingsChanged = () =>
  new ApiError(409,'มีคนแก้ข้อมูลช่องเดียวกันแล้ว ระบบยังเก็บค่าที่คุณกรอกไว้',projectDetailsConflictCode);

function repositoryUrls(values: unknown) {
  if (!Array.isArray(values) || values.length > projectRepositoryLimit) {
    throw new ApiError(400, `ใส่ลิงก์ GitHub ได้สูงสุด ${projectRepositoryLimit} รายการ`);
  }
  const result = normalizeProjectRepositoryUrls(values);
  if ('invalidAt' in result) throw new ApiError(400, `ลิงก์ GitHub รายการที่ ${result.invalidAt + 1} ต้องเป็น https://github.com/เจ้าของ/repository`);
  return result.urls;
}

export function projectDetails(input: Record<string, unknown>): Partial<ProjectDetails> {
  return {
    ...(input.name !== undefined && {name: stringField(input.name, 'ชื่อโปรเจกต์', 100, true)}),
    ...(input.description !== undefined && {description: stringField(input.description, 'คำอธิบายโปรเจกต์', projectDescriptionLimit)}),
    ...(input.repositoryUrls !== undefined && {repositoryUrls: repositoryUrls(input.repositoryUrls)}),
  };
}

export function checkedProjectDetailChanges(current: ProjectDetails, changes: Partial<ProjectDetails>, expected: unknown) {
  if (expected !== undefined && (typeof expected !== 'object' || expected === null || Array.isArray(expected))) {
    throw new ApiError(400, 'ข้อมูลสำหรับตรวจการแก้ไขไม่ถูกต้อง');
  }
  const previous = expected as Partial<ProjectDetails> | undefined;
  const changed = projectDetailFields.filter(field => changes[field] !== undefined && !sameProjectDetail(changes[field], current[field]));
  if (changed.some(field => previous?.[field] !== undefined && !sameProjectDetail(previous[field], current[field]))) {
    throw projectSettingsChanged();
  }
  return {
    before: Object.fromEntries(changed.map(field => [field, current[field]])),
    after: Object.fromEntries(changed.map(field => [field, changes[field]])),
  };
}
