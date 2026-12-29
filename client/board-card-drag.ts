import Sortable, { type SortableEvent } from 'sortablejs';

export const boardCardControls = 'button:not(.mt-board-open),a,input,select,textarea,summary,[popover],[contenteditable]';
const dragItem = '[data-board-drag-card]';
const cardSelector = '[data-board-card], [data-board-completion-card]';
const dragTolerance = 5;
const placementLane = (element:Element) => element.closest<HTMLElement>('[data-lane]')?.dataset.lane;

type Options = {
  canPlace:(id:string,column:string)=>boolean;
  place:(id:string,column:string,anchorId:string | undefined,after:boolean)=>void;
  cancel:()=>void;
  ended?:()=>void;
};

function releaseLane(event:Event | undefined) {
  if (!event || event.type.endsWith('cancel')) return;
  const point = event instanceof MouseEvent ? event
    : 'changedTouches' in event ? (event as TouchEvent).changedTouches[0] : undefined;
  const hit = point && document.elementFromPoint(point.clientX,point.clientY);
  return hit?.closest<HTMLElement>('[data-lane]');
}

export function bindBoardCardDrag(board:HTMLElement, options:Options) {
  const lists = board.querySelector(dragItem) ? Array.from(board.querySelectorAll<HTMLElement>('.mt-card-list')) : [];
  const listeners = new AbortController();
  const capture = {capture:true,signal:listeners.signal};
  let disposed = false;
  let press: {id:number; x:number; y:number; moved:boolean} | undefined;

  board.addEventListener('pointerdown',event=>{
    if (!event.isPrimary || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    press = target?.closest(cardSelector) && !target.closest(boardCardControls)
      ? {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false}
      : undefined;
  },capture);
  function trackPress(event:PointerEvent) {
    if (!press || press.id !== event.pointerId || (event.type === 'pointermove' && !(event.buttons & 1))) return;
    if (event.type === 'pointercancel' ||
        Math.max(Math.abs(event.clientX - press.x),Math.abs(event.clientY - press.y)) >= dragTolerance) press.moved = true;
  }
  for (const name of ['pointermove','pointerup','pointercancel'] as const) document.addEventListener(name,trackPress,capture);
  board.addEventListener('click',event=>{
    if (event.detail === 0) return;
    // Releasing a fallback drag over the original card can still produce a click.
    const moved = press?.moved;
    press = undefined;
    if (!moved) return;
    event.preventDefault();
    event.stopPropagation();
  },capture);

  function canPlace(list:HTMLElement,card:HTMLElement) {
    const column = placementLane(list);
    return board.contains(list) && Boolean(column && options.canPlace(card.dataset.boardDragCard,column));
  }

  function dropped(event:SortableEvent & {originalEvent?:Event}) {
    const {item,from,to,oldIndex,newIndex} = event;
    delete board.dataset.boardDragging;
    if (disposed || !board.isConnected) return;
    const moved = from !== to || oldIndex !== newIndex;
    const target = releaseLane(event.originalEvent);
    const column = placementLane(to);
    const next = (item.nextElementSibling as HTMLElement)?.dataset.boardCard;
    const previous = (item.previousElementSibling as HTMLElement)?.dataset.boardCard;
    const save = moved && target === to.closest('[data-lane]') && canPlace(to,item);

    // Sortable previews the order in the DOM. The app owns the order after drop.
    if (moved && oldIndex !== undefined) {
      item.remove();
      from.insertBefore(item,from.children.item(oldIndex));
    }
    queueMicrotask(()=>{
      if (disposed || !board.isConnected) return;
      if (save) options.place(item.dataset.boardDragCard,column,next ?? previous,!next && Boolean(previous));
      options.ended?.();
    });
  }

  const instances = lists.map(list=>Sortable.create(list,{
    group:{name:'me-team-board-cards',put:(target,source,card)=>board.contains(source.el) && canPlace(target.el,card)},
    draggable:cardSelector,
    filter(event, card:HTMLElement | null) {
      // Sortable supplies no card for presses on empty space in the list.
      const target = event.target;
      return !card?.matches(dragItem) || !(target instanceof Element) || Boolean(target.closest(boardCardControls));
    },
    preventOnFilter:false,
    direction:'vertical',
    forceFallback:true,
    fallbackOnBody:true,
    fallbackTolerance:dragTolerance,
    delay:150,
    delayOnTouchOnly:true,
    touchStartThreshold:4,
    ghostClass:'mt-board-drop-placeholder',
    fallbackClass:'mt-board-drag-preview',
    scrollSensitivity:44,
    onMove:({to,dragged})=>canPlace(to,dragged),
    onStart() {
      if (press) press.moved = true;
      board.dataset.boardDragging = '';
      const preview = Sortable.ghost;
      if (!preview) return;
      preview.inert = true;
      preview.setAttribute('aria-hidden','true');
      preview.querySelectorAll('[id]').forEach(element=>element.removeAttribute('id'));
    },
    onEnd:dropped,
  }));
  document.addEventListener('keydown',event=>{
    if (event.key !== 'Escape' || !board.hasAttribute('data-board-dragging')) return;
    event.preventDefault();
    options.cancel();
  },{signal:listeners.signal});
  return ()=>{
    disposed = true;
    listeners.abort();
    // Sortable destroys listeners without a release event, leaving its fallback clone during cancellation.
    if (instances.includes(Sortable.active)) {
      Sortable.ghost?.remove();
      Sortable.clone?.remove();
    }
    instances.forEach(instance=>instance.destroy());
    delete board.dataset.boardDragging;
  };
}
