import type { Status } from './workflow.ts';

export const reportDays = 30;
export const reportRecentLimit = 8;
export const reportAssignmentLimit = 6;
const dayMilliseconds = 86_400_000;
const bangkokOffset = 7 * 3_600_000;

export const reportDate = (timestamp:number, offset = 0) =>
  new Date(timestamp + bangkokOffset + offset * dayMilliseconds).toISOString().slice(0,10);
export const reportDayStart = (day:string) => Date.parse(day + 'T00:00:00.000Z') - bangkokOffset;

export type WorkCounts = { waiting:number; active:number; done:number; stopped:number };
export const emptyWorkCounts = ():WorkCounts => ({waiting:0,active:0,done:0,stopped:0});
export const workCountTotal = (work:WorkCounts) => work.waiting + work.active + work.done + work.stopped;

export function workCountCategory(status:Status):keyof WorkCounts {
  if (status === 'done') return 'done';
  if (status === 'closed' || status === 'mixed' || status === 'cancelled') return 'stopped';
  return status === 'todo' || status === 'rework' ? 'waiting' : 'active';
}

export type ReportTask = {id:string; title:string; status:Status};
export type ReportActivity = {
  id:string;
  taskId:string;
  title:string;
  at:string;
  kind:'create'|'edit'|'status'|'checklist'|'role'|'comment';
  status?:Status;
};
export type ReportMember = {
  id:string;
  assigned:WorkCounts;
  tasks:ReportTask[];
  daily:Record<string,number>;
  recent:ReportActivity[];
};
export type ReportProject = {id:string; name:string; work:WorkCounts; unassigned:number; members:ReportMember[]};
export type TeamWorkReport = {
  accountId:string;
  workspaceId:string;
  today:string;
  projects:ReportProject[];
  people:{id:string; name:string; member:boolean; imageUrl?:string}[];
};
