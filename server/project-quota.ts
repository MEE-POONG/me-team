import { rows, type Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';

const freeProjectLimit = 3;
type ProjectAccount = { demo?: boolean | number; paidUntil?: string };

function paidExpiry(account:ProjectAccount) {
  return typeof account.paidUntil === 'string' ? account.paidUntil : null;
}

function hasPaidPlan(paidUntil:string | null) {
  return Boolean(paidUntil && Date.parse(paidUntil) > Date.now());
}

async function countCreatedProjects(store:Store, userId:string, demo:ProjectAccount['demo'], limit?:number) {
  const options = {session:store.session};
  const owned = {creatorId:userId,demoSeed:{$ne:true}};
  // Old demo samples have no creator field. They are ready-made data, so only count
  // explicit user-created projects in a demo session.
  const filter = demo ? owned : {$or:[owned,{
    creatorId:null,
    workspaceId:{$in:await rows(store,'members').distinct('workspaceId',{userId,role:'owner'},options)},
  }]};
  return rows(store,'projects').countDocuments(filter,{...options,limit});
}

export async function projectQuota(store:Store, userId:string) {
  const account = await rows(store,'users').findOne<ProjectAccount>({_id:userId},
    {session:store.session,projection:{demo:1,paidUntil:1}});
  if (!account) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  const paidUntil = paidExpiry(account);
  const projectLimit = hasPaidPlan(paidUntil) ? null : freeProjectLimit;
  const createdProjects = await countCreatedProjects(store,userId,account.demo);
  return {createdProjects,projectLimit,paidUntil};
}

export async function requireProjectSlot(store:Store, userId:string) {
  // Mutate the account in the creation transaction to serialize requests across
  // workspaces and app instances, using the same account as payment activation.
  const account = await rows(store,'users').findOneAndUpdate({_id:userId},{$inc:{projectQuotaVersion:1}},
    {session:store.session,projection:{demo:1,paidUntil:1}});
  if (!account) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  if (hasPaidPlan(paidExpiry(account))) return;
  const used = await countCreatedProjects(store,userId,account.demo,freeProjectLimit);
  if (used >= freeProjectLimit) {
    throw new ApiError(409,account.demo
      ? `โหมดลองใช้สร้างได้สูงสุด ${freeProjectLimit} โปรเจกต์ กรุณาลบโปรเจกต์ที่สร้างไว้เพื่อสร้างรายการใหม่`
      : `บัญชีฟรีสร้างได้สูงสุด ${freeProjectLimit} โปรเจกต์ กรุณาลบโปรเจกต์ที่สร้างไว้หรืออัปเกรดแพ็กเกจ`);
  }
}
