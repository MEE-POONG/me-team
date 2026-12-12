import { draggable, dropTargetForElements, type ElementEventPayloadMap } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import type { Task } from './types';

type DragSource = { origin: HTMLElement } & (
  { kind: 'card'; task: Task } | { kind: 'column'; id: string; title: string }
);
type DropPosition = {
  lane: HTMLElement;
  columnId: string;
  card?: HTMLElement;
  after: boolean;
};
type DragLocation = ElementEventPayloadMap['onDrag']['location'];

interface BoardDragOptions {
  tasks: Task[];
  columnOrder: string[];
  canPlaceCard: (task: Task, columnId: string) => boolean;
  placeCard: (task: Task, columnId: string, anchorId: string | undefined, after: boolean) => void;
  canReorderColumn: () => boolean;
  moveColumn: (columnId: string, targetColumnId: string) => void;
  onDragEnd?: () => void;
}

export function bindBoardDrag(board: HTMLElement, options: BoardDragOptions) {
  const tasks = new Map(options.tasks.map(task => [task.id,task]));
  const nativeSources = new Map<HTMLElement,DragSource>();
  const touchSources = new Map<HTMLElement,DragSource>();
  const cleanups: (() => void)[] = [];
  let active: DragSource | undefined;
  let highlighted: DropPosition | undefined;
  let cancelTouch: (() => void) | undefined;

  function canDrop(source: DragSource, lane: HTMLElement) {
    return source.kind === 'column'
      ? lane !== source.origin && options.canReorderColumn()
      : options.canPlaceCard(source.task,lane.dataset.lane!);
  }

  function position(source: DragSource, hit: Element | null, y: number): DropPosition | undefined {
    const lane = hit?.closest<HTMLElement>('[data-lane]');
    if (!lane || !board.contains(lane) || !canDrop(source,lane)) return;
    const columnId = lane.dataset.lane!;
    if (source.kind === 'column') {
      // The board API moves to the target's current index.
      return {lane,columnId,after:options.columnOrder.indexOf(source.id) < options.columnOrder.indexOf(columnId)};
    }
    const card = options.columnOrder.length ? hit.closest<HTMLElement>('[data-board-card]') : undefined;
    const rect = card?.getBoundingClientRect();
    return {lane,columnId,card,after:Boolean(rect && y > rect.top + rect.height / 2)};
  }

  function highlight(source: DragSource, next?: DropPosition) {
    if (!highlighted && !next) return;
    if (highlighted && next && highlighted.lane === next.lane && highlighted.card === next.card && highlighted.after === next.after) return;
    highlighted?.lane.classList.remove('mt-drop','mt-column-before','mt-column-after');
    highlighted?.card?.classList.remove('mt-place-before','mt-place-after');
    highlighted = next;
    if (!next) return;
    if (source.kind === 'column') next.lane.classList.add(next.after ? 'mt-column-after' : 'mt-column-before');
    else {
      next.lane.classList.add('mt-drop');
      if (next.card !== source.origin) next.card?.classList.add(next.after ? 'mt-place-after' : 'mt-place-before');
    }
  }

  function begin(source: DragSource) {
    active = source;
    board.dataset.boardDragging = '';
    source.origin.classList.add('mt-board-drag-source');
  }

  function clear(source: DragSource) {
    highlight(source);
    delete board.dataset.boardDragging;
    source.origin.classList.remove('mt-board-drag-source');
    active = undefined;
  }

  function finish(source: DragSource, drop?: DropPosition) {
    if (active !== source) return;
    clear(source);
    if (!board.isConnected) return;
    queueMicrotask(() => options.onDragEnd?.());
    if (!drop) return;
    if (source.kind === 'column') options.moveColumn(source.id,drop.columnId);
    else if (drop.card !== source.origin) options.placeCard(source.task,drop.columnId,drop.card?.dataset.boardCard,drop.after);
  }

  function register(element: HTMLElement, source: DragSource, dragHandle?: HTMLElement) {
    nativeSources.set(element,source);
    const findDrop = ({current}: DragLocation) => {
      const target = current.dropTargets[0]?.element;
      if (!target || !board.contains(target)) return;
      const {clientX:x,clientY:y} = current.input;
      const hit = document.elementFromPoint(x,y);
      if (hit && target.contains(hit)) return position(source,hit,y);
    };
    const paint = ({location}: ElementEventPayloadMap['onDrag']) => highlight(source,findDrop(location));
    cleanups.push(draggable({
      element,dragHandle,
      canDrag: () => !active && !cancelTouch && (source.kind === 'card' || options.canReorderColumn()),
      onDragStart: () => begin(source),
      onDrag: paint,
      onDropTargetChange: paint,
      onDrop: ({location}) => finish(source,findDrop(location)),
    }));
  }

  for (const lane of board.querySelectorAll<HTMLElement>('[data-lane]')) {
    const grip = lane.querySelector<HTMLElement>('[data-column-drag]');
    if (grip) {
      const source: DragSource = {kind:'column',origin:lane,id:lane.dataset.lane!,title:lane.querySelector('.mt-status')!.textContent};
      register(lane,source,grip);
      touchSources.set(grip,source);
    }
    cleanups.push(dropTargetForElements({
      element:lane,
      canDrop: ({source}) => {
        const drag = nativeSources.get(source.element);
        return Boolean(drag && canDrop(drag,lane));
      },
    }));
    for (const button of lane.querySelectorAll<HTMLElement>('[data-drag]')) {
      const task = tasks.get(button.dataset.drag!);
      const origin = button.closest<HTMLElement>('[data-board-card]');
      if (!task || !origin) continue;
      const source: DragSource = {kind:'card',task,origin};
      register(button,source);
      const touchGrip = origin.querySelector<HTMLElement>('[data-touch-drag]');
      if (touchGrip) {
        register(touchGrip,source);
        touchSources.set(touchGrip,source);
      }
    }
  }

  cleanups.push(autoScrollForElements({
    element:board,
    canScroll: ({source}) => nativeSources.has(source.element),
    getAllowedAxis: () => 'horizontal',
  }));

  // Touch grips use pointer capture so dragging doesn't depend on native touch drag support.
  function onPointerDown(event: PointerEvent) {
    if (active || cancelTouch || !event.isPrimary || event.button !== 0 || event.pointerType === 'mouse') return;
    const grip = (event.target instanceof Element) && event.target.closest<HTMLElement>('[data-column-drag], [data-touch-drag]');
    const source = grip && touchSources.get(grip);
    if (!source || (source.kind === 'column' && !options.canReorderColumn())) return;
    event.preventDefault();
    const {pointerId,clientX:startX,clientY:startY} = event;
    let x = startX, y = startY;
    let preview: HTMLElement | undefined;
    let frame = 0;
    const listeners = new AbortController();
    const listenerOptions = {signal:listeners.signal};
    grip.setPointerCapture(pointerId);
    const hitTest = () => position(source,document.elementFromPoint(x,y),y);

    function paint() {
      const rect = board.getBoundingClientRect();
      const left = Math.max(0,rect.left), right = Math.min(innerWidth,rect.right);
      const edge = Math.min(56,(right-left)/4);
      if (y >= rect.top-24 && y <= rect.bottom+24) {
        if (x < left+edge) board.scrollLeft -= Math.min(18,(left+edge-x)/3);
        if (x > right-edge) board.scrollLeft += Math.min(18,(x-right+edge)/3);
      }
      const previewX = Math.min(x+12,innerWidth-preview!.offsetWidth-8);
      const previewY = Math.max(4,y-preview!.offsetHeight-12);
      preview!.style.transform = 'translate(' + previewX + 'px,' + previewY + 'px)';
      highlight(source,hitTest());
      frame = requestAnimationFrame(paint);
    }
    function stop() {
      listeners.abort();
      cancelAnimationFrame(frame);
      preview?.remove();
      if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
      cancelTouch = undefined;
    }
    cancelTouch = stop;
    grip.addEventListener('pointermove',move => {
      if (move.pointerId !== pointerId) return;
      x = move.clientX;
      y = move.clientY;
      if (preview || Math.hypot(x-startX,y-startY)<6) return;
      preview = document.createElement('div');
      preview.className = 'mt-touch-preview';
      preview.setAttribute('aria-hidden','true');
      preview.textContent = source.kind === 'column' ? source.title : source.task.title;
      document.body.append(preview);
      begin(source);
      paint();
    },listenerOptions);
    for (const type of ['pointerup','pointercancel','lostpointercapture'] as const) {
      grip.addEventListener(type,end => {
        if (end.pointerId !== pointerId) return;
        x = end.clientX;
        y = end.clientY;
        const drop = preview && end.type === 'pointerup' ? hitTest() : undefined;
        stop();
        if (preview) finish(source,drop);
      },listenerOptions);
    }
  }

  board.addEventListener('pointerdown',onPointerDown);
  return () => {
    board.removeEventListener('pointerdown',onPointerDown);
    cancelTouch?.();
    if (active) clear(active);
    for (const cleanup of cleanups) cleanup();
  };
}
