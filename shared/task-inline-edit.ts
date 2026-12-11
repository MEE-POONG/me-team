export const inlineTaskFields = ['title', 'description', 'startDate', 'dueDate', 'priority', 'blocked'] as const;
export type InlineTaskField = typeof inlineTaskFields[number];
export type TaskFieldExpectation = {field: InlineTaskField; value: string | boolean};
export const taskFieldConflictCode = 'task_field_conflict';

export function isInlineTaskField(field: unknown): field is InlineTaskField {
  return inlineTaskFields.some(candidate => candidate === field);
}

export function taskFieldValue(field: Exclude<InlineTaskField, 'description'>, task: Partial<Record<InlineTaskField, unknown>>): string | boolean {
  return field === 'blocked' ? Boolean(task.blocked) : String(task[field] ?? '');
}
