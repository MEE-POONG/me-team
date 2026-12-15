export type ChecklistContent = {title:string; description?:string; linkedTaskId?:string};
export type ChecklistItem = ChecklistContent & {id:string; done:boolean};
export const checklistTitleLimit = 200;
export const checklistDescriptionLimit = 4000;
export type ChecklistHistoryChange = {itemId:string; title:string; before:boolean|null; after:boolean|null};
export const checklistChangedCode = 'checklist_item_changed';
export const checklistToggleForbiddenCode = 'checklist_toggle_forbidden';
export const unfinishedSubtasksMessage = 'ทำงานย่อยทั้งหมดให้เสร็จก่อนย้ายงานไปคอลัมน์เสร็จสิ้น';

export function checklistStateLabel(value:boolean|null) {
  return value === null ? 'ไม่มีรายการนี้' : value ? 'เสร็จแล้ว' : 'ยังไม่เสร็จ';
}
