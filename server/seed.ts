import { randomUUID } from 'node:crypto';
import { nextSeq, rows } from './mongo.ts';
import type { Store } from './mongo.ts';
import { addComment, createTask } from './tasks.ts';
import { allocateTaskKeys } from './task-keys.ts';

export const demoNames = ['พิมพ์ชนก', 'ณัฐวุฒิ', 'มินตรา', 'กานต์'];
export const demoProjects = [['เว็บไซต์ใหม่','#9562bf','normal'], ['แอปมือถือ','#419c8a','hard'], ['แบรนด์และคอนเทนต์','#cc8250','normal']];
export const demoDescription = 'ปรับหน้าแรกให้ผู้ใช้ค้นหาสินค้าและบริการหลักได้ง่ายขึ้น เตรียมแบบสำหรับทั้งเดสก์ท็อปและมือถือเพื่อนำมาทบทวนร่วมกับทีม';
export const demoComment = 'แบบเดสก์ท็อปพร้อมแล้วค่ะ รอบนี้ปรับให้ปุ่มค้นหาสินค้าเห็นชัดขึ้น';
export const demoTasks:Array<[string,number,string,string,number,number,number[]]> = [
  ['ออกแบบหน้าแรกของเว็บไซต์',0,'doing','high',-3,0,[0,2]],
  ['สรุปแนวทางการสื่อสารแบรนด์',2,'review','high',-4,1,[0,3]],
  ['ทดสอบขั้นตอนสมัครสมาชิก',1,'todo','normal',0,2,[0,1]],
  ['ปรับปรุงหน้ารายละเอียดสินค้า',0,'doing','normal',-1,3,[2,0]],
  ['วางแผนคอนเทนต์เดือนหน้า',2,'todo','normal',1,5,[3,0]],
  ['ออกแบบระบบนำทางบนมือถือ',1,'doing','high',-2,2,[1,2]],
  ['เตรียมไอคอนชุดใหม่',1,'testing','low',-3,0,[2]],
  ['ตรวจข้อความบนหน้าโปรโมชัน',2,'done','normal',-5,-1,[0,3]],
  ['จัดทำโครงสร้างเว็บไซต์',0,'done','normal',-8,-2,[0,1]],
  ['รวบรวมความคิดเห็นจากผู้ใช้',1,'todo','low',2,6,[1]],
  ['ทบทวนสีและรูปแบบตัวอักษร',2,'done','normal',-6,-2,[0,2]],
  ['ตรวจการแสดงผลบนแท็บเล็ต',0,'review','normal',-2,3,[1,0]]
];

export function demoChildren(userId:string, designerId:string) {
  return [
    {title:'วางโครงหน้าเดสก์ท็อป',status:'done',assigneeIds:[designerId],dueDate:relativeDate(-1)},
    {title:'ปรับเลย์เอาต์สำหรับมือถือ',status:'doing',assigneeIds:[userId],dueDate:relativeDate(0)},
  ];
}

export function relativeDate(offset:number) {
  const day = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function newRow() {
  const id = randomUUID();
  return {_id:id, id, seq:nextSeq()};
}

export async function createDemo(store:Store) {
  const options = {session:store.session};
  const users = demoNames.map(name => ({
    ...newRow(), name, demo:1, email:null, passwordHash:null, accent:'blue', mode:'light',
  }));
  const owner = users[0].id;
  const group = {...newRow(), name:'Product Studio', type:'group'};
  const personal = {...newRow(), name:'พื้นที่ส่วนตัว', type:'personal'};
  const workspaceId = group.id;
  const members = users.map(({id:userId}) => ({
    _id:JSON.stringify([workspaceId,userId]), workspaceId, userId, seq:nextSeq(), role:userId === owner ? 'owner' : 'member',
  }));
  members.push({_id:JSON.stringify([personal.id,owner]), workspaceId:personal.id, userId:owner, seq:nextSeq(), role:'owner'});
  const createdAt = new Date().toISOString();
  const projects = demoProjects.map(([name,color,workflow]) => ({
    ...newRow(), workspaceId, name, color, workflow, requiresTest:Number(workflow === 'hard'),memberIds:users.map(user=>user.id),
    creatorId:owner,demoSeed:true,createdAt,lastActivityAt:createdAt,incompleteSince:createdAt,
  }));
  const keys:string[][] = [];
  for (const [index,project] of projects.entries()) {
    keys.push(await allocateTaskKeys(store,project,demoTasks.filter(task => task[1] === index).length));
  }
  const assignments = [];
  const tasks = demoTasks.map(([title,projectIndex,status,priority,start,due,indices], index) => {
    const task = newRow();
    const project = projects[projectIndex];
    for (const userId of indices.map(i => users[i].id).sort()) {
      assignments.push({_id:JSON.stringify([task.id,userId]), taskId:task.id, userId, seq:nextSeq()});
    }
    return {
      ...task, taskKey:keys[projectIndex].shift(), workspaceId, projectId:project.id, creatorId:owner, parentId:null, title,
      description:index === 0 ? demoDescription : '', status, manualStatus:status, priority, blocked:0,
      startDate:relativeDate(start), dueDate:relativeDate(due), workflow:project.workflow, requiresTest:project.requiresTest,
      version:1, deletedBatch:null, deletedRoot:null, deletedAt:null, expiresAt:null,
    };
  });
  const history = tasks.map(task => ({...newRow(), taskId:task.id, authorId:owner, body:'สร้างงาน', createdAt}));
  await rows(store,'users').insertMany(users, options);
  await rows(store,'workspaces').insertMany([group,personal], options);
  await rows(store,'members').insertMany(members, options);
  await rows(store,'projects').insertMany(projects, options);
  await rows(store,'tasks').insertMany(tasks, options);
  await rows(store,'assignments').insertMany(assignments, options);
  await rows(store,'history').insertMany(history, options);

  const first = tasks[0].id;
  const designer = users[2].id;
  for (const child of demoChildren(owner,designer)) {
    await createTask(store,owner,{parentId:first,...child},{demoSeed:true});
  }
  await addComment(store,designer,first,{body:demoComment});
  return owner;
}
