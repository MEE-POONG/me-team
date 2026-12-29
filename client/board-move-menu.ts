import { requiresCompletedPredecessors } from '../shared/project-sequence.ts';
import { taskBoardColumn, taskBoardColumnIds } from '../shared/task-board.ts';
import { unfinishedSubtasksMessage } from '../shared/task-checklist.ts';
import { statusOrder } from '../shared/workflow.ts';
import type { Task } from './types.ts';
import { canMoveAcrossBoardColumns } from './ui';

export const boardStateChangedEvent = 'board-state-changed';

export function boardMoveBlockers(cards: readonly Task[], columnId: string) {
  const status = statusOrder.find(item=>item === columnId);
  const blockers = cards.flatMap(card=>requiresCompletedPredecessors(status,card.status) ? card.waitingFor ?? [] : []);
  return [...new Set(blockers.map(item=>item.title))];
}

export function bindBoardMoveMenu(dialog: HTMLDialogElement, sourceId: string, cards: readonly Task[],
  readCurrent: () => {tasks: Task[]; board?: Task | null}) {
  const form = dialog.querySelector<HTMLFormElement>('[data-form^="task-board-"]');
  const select = form.querySelector<HTMLSelectElement>('[name="destinationId"]');
  const explanation = form.querySelector('[data-board-move-waiting]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');

  function update() {
    if (dialog.dataset.saving || form.dataset.moveSaved || select.disabled) return;
    const selected = new Set(new FormData(form).getAll('taskId'));
    const picked = form.dataset.form === 'task-board-card-move' ? cards : cards.filter(card=>selected.has(card.id));
    const {tasks,board} = readCurrent();
    const active = picked.map(card=>tasks.find(item=>item.id === card.id)).filter((item):item is Task=>Boolean(item));
    const visible = taskBoardColumnIds(board?.board ?? {});
    const changed = !board || board.id !== form.dataset.id || active.length !== picked.length || active.some(card=>
      card.parentId !== board.id || !canMoveAcrossBoardColumns(card) || taskBoardColumn(card,visible) !== sourceId);
    const names = new Set<string>();
    const hasUnfinished = active.some(card=>card.hasUnfinishedSubtasks) && [...select.options].some(option=>option.value === 'done');
    for (const option of select.options) {
      if (!option.value || option.value === sourceId) continue;
      const blockers = boardMoveBlockers(active,option.value);
      option.disabled = changed || !visible.includes(option.value) || blockers.length > 0 || option.value === 'done' && hasUnfinished;
      for (const name of blockers) names.add(name);
    }
    if (select.selectedOptions[0]?.disabled) select.value = '';
    explanation.textContent = changed ? 'ตำแหน่งหรือสิทธิ์ของงานที่เลือกเปลี่ยนแล้ว กรุณาเปิดเมนูย้ายใหม่'
      : [hasUnfinished ? unfinishedSubtasksMessage : '',
        names.size ? `บางสถานะยังย้ายไม่ได้ · รอให้ ${[...names].join(', ')} เสร็จก่อน` : ''].filter(Boolean).join(' · ');
    submit.disabled = !active.length || ![...select.options].some(option=>option.value && !option.disabled);
  }

  form.addEventListener('change',event=>{ if ((event.target as HTMLInputElement).name === 'taskId') update(); });
  dialog.addEventListener(boardStateChangedEvent,update);
  update();
}
