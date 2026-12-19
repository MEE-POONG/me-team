import { randomUUID } from 'node:crypto';
import { isPokerVote, isStoryPoints, pokerDeck, type PlanningPoker, type PokerVote } from '../shared/planning-poker.ts';
import { rows, type Store } from './mongo.ts';
import { updateProjectActivity } from './project-activity.ts';
import { ApiError, choice, idField } from './task-validation.ts';
import { getTask, recordEvent } from './tasks.ts';

type Task = Awaited<ReturnType<typeof getTask>>;
type Round = {
  _id: string;
  id: string;
  scope: string;
  status: NonNullable<PlanningPoker['round']>['status'];
  votes: { userId: string; value: PokerVote }[];
};

function taskScope(task: Task) {
  return JSON.stringify([task.workspaceId, task.projectId, task.parentId, task.workAccessRootId, task.workPolicy?.revision]);
}

function permissions(task: Task) {
  return { canManage: !task.shared && task.canManageStructure, canVote: !task.publishedViewOnly && (!task.shared || task.canEdit) };
}

async function activeRound(store: Store, task: Task) {
  return rows(store, 'planning_poker').findOne<Round>({ _id: task.id, scope: taskScope(task) }, { session: store.session });
}

function view(task: Task, round: Round | null, actorId: string): PlanningPoker {
  const storyPoints = isStoryPoints(task.storyPoints) ? task.storyPoints : null;
  if (!round) return { ...permissions(task), storyPoints, round: null };
  const { id, status, votes } = round;
  const myVote = votes.find(vote => vote.userId === actorId)?.value ?? null;
  const result: NonNullable<PlanningPoker['round']> = { id, status, voteCount: votes.length, myVote };
  if (status !== 'voting') {
    const counts = new Map<PokerVote, number>();
    for (const { value } of votes) counts.set(value, (counts.get(value) ?? 0) + 1);
    result.results = pokerDeck.filter(value => counts.has(value)).map(value => ({ value, count: counts.get(value)! }));
  }
  return { ...permissions(task), storyPoints, round: result };
}

export async function readPlanningPoker(store: Store, actorId: string, taskId: string) {
  const task = await getTask(store, actorId, taskId);
  return view(task, await activeRound(store, task), actorId);
}

export async function changePlanningPoker(store: Store, actorId: string, taskId: string, input: Record<string, unknown>) {
  const action = choice(input.action, ['start', 'vote', 'reveal', 'finalize'] as const);
  const roundId = input.roundId === null ? null : idField(input.roundId);
  const task = await getTask(store, actorId, taskId);
  const { canManage, canVote } = permissions(task);
  if (!(action === 'vote' ? canVote : canManage)) throw new ApiError(403, 'คุณไม่มีสิทธิ์ดำเนินการในรอบนี้');
  const options = { session: store.session };
  await rows(store, 'workspaces').updateOne({ _id: task.workspaceId }, { $inc: { mutationVersion: 1 } }, options);
  const round = await activeRound(store, task);
  const rounds = rows(store, 'planning_poker');
  if ((round?.id ?? null) !== roundId) throw new ApiError(409, 'รอบโหวตเปลี่ยนแล้ว กรุณาตรวจข้อมูลล่าสุด');

  if (action === 'start') {
    if (round?.status === 'voting') throw new ApiError(409, 'มีรอบที่กำลังโหวตอยู่');
    const next: Round = { _id: task.id, id: randomUUID(), scope: taskScope(task), status: 'voting', votes: [] };
    await rounds.replaceOne({ _id: task.id }, next, { ...options, upsert: true });
    return view(task, next, actorId);
  }
  if (!round) throw new ApiError(409, 'ยังไม่มีรอบโหวต');
  if (action === 'vote') {
    if (round.status !== 'voting') throw new ApiError(409, 'รอบนี้ปิดรับคะแนนแล้ว');
    if (!isPokerVote(input.value)) throw new ApiError(400, 'กรุณาเลือกไพ่ที่มีในรอบ');
    const prior = round.votes.find(vote => vote.userId === actorId);
    if (prior?.value === input.value) return view(task, round, actorId);
    if (prior) prior.value = input.value;
    else round.votes.push({ userId: actorId, value: input.value });
  } else if (action === 'reveal') {
    if (round.status !== 'voting') throw new ApiError(409, 'รอบนี้เปิดผลแล้ว');
    if (!round.votes.length) throw new ApiError(409, 'รอให้มีผู้โหวตอย่างน้อยหนึ่งคน');
    round.status = 'revealed';
  } else {
    if (round.status !== 'revealed') throw new ApiError(409, 'เปิดผลรอบนี้ก่อนบันทึกคะแนน');
    if (!isStoryPoints(input.value)) throw new ApiError(400, 'กรุณาเลือก Story Points จากไพ่ตัวเลข');
    const storyPoints = input.value;
    await rows(store, 'tasks').updateOne({ _id: task.id }, { $set: { storyPoints }, $inc: { version: 1 } }, options);
    const workScope = task.workAccessRootId ? { workspaceId: task.workspaceId, workAccessRootId: task.workAccessRootId } : undefined;
    await recordEvent(store, task.id, actorId, `บันทึก ${storyPoints} Story Points จาก Planning Poker`, { workScope });
    await updateProjectActivity(store, task.projectId);
    task.storyPoints = storyPoints;
    round.status = 'finalized';
  }
  await rounds.replaceOne({ _id: task.id }, round, options);
  return view(task, round, actorId);
}
