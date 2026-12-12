export type ChecklistItem = { id: string; title: string; done: boolean };
export type ChecklistHistoryChange = {itemId:string; title:string; before:boolean|null; after:boolean|null};
export const checklistChangedCode = 'checklist_item_changed';

export function checklistStateLabel(value:boolean|null) {
  return value === null ? 'ไม่มีรายการนี้' : value ? 'เสร็จแล้ว' : 'ยังไม่เสร็จ';
}
