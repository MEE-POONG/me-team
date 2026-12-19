import { randomUUID } from 'node:crypto';
import type { ChecklistContent } from '../shared/task-checklist.ts';

export function resetCopiedChecklist(items:readonly ChecklistContent[],copies:ReadonlyMap<string,string>) {
  return items.flatMap(({title,description,linkedTaskId})=>{
    const newLink = linkedTaskId && copies.get(linkedTaskId);
    if (linkedTaskId && !newLink) return [];
    return [{id:randomUUID(),title,description:description ?? '',done:false,...(newLink && {linkedTaskId:newLink})}];
  });
}
