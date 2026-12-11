import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { atomic, openMongo, rows, type Store } from './mongo.ts';
import { backfillTaskKeys } from './task-keys.ts';

const keys:Record<string,string[]> = {
  users:['id'], sessions:['digest'], workspaces:['id'], members:['workspaceId','userId'],
  invitations:['digest'], projects:['id'], tasks:['id'], assignments:['taskId','userId'],
  comments:['id'], history:['id'], history_changes:['eventId','field'], task_transitions:['eventId'],
  reminder_settings:['userId'], reminder_reads:['userId','taskId','dueDate','kind'],
};

function snapshot(filename:string) {
  const sqlite = new DatabaseSync(filename,{readOnly:true});
  try {
    sqlite.exec('BEGIN');
    const tables = new Set(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    if (!tables.has('users') || !tables.has('tasks')) throw new Error('ไฟล์ที่เลือกไม่มีตารางของ MeTeam');
    const data = new Map<string,Record<string,any>[]>();
    const hash = createHash('sha256');
    for (const [name,key] of Object.entries(keys)) {
      const source = tables.has(name) ? sqlite.prepare('SELECT rowid AS seq,* FROM '+name+' ORDER BY rowid').all() : [];
      const records = source.map(row => {
        if (name === 'tasks' || name === 'projects') {
          row.workflow ??= 'normal';
          row.requiresTest ??= 0;
        }
        if (name === 'users' && typeof row.email === 'string') row.email = row.email.toLowerCase();
        const parts = key.map(field => row[field]);
        const _id = parts.length === 1 ? String(parts[0]) : JSON.stringify(parts);
        return {_id,...row};
      });
      data.set(name,records);
      hash.update(JSON.stringify([name,records]));
    }
    return {data,checksum:hash.digest('hex')};
  } finally { sqlite.close(); }
}

export async function migrateSqlite(store:Store,filename:string) {
  const {data,checksum} = snapshot(filename);
  const counts = Object.fromEntries([...data].map(([name,documents]) => [name,documents.length]));
  return atomic(store,async tx => {
    const options = {session:tx.session};
    const migrations = rows(tx,'me_team_migrations');
    const id = 'sqlite-import-v1';
    const done = await migrations.findOne({_id:id},options);
    if (done) {
      if (done.checksum !== checksum) throw new Error('ข้อมูล SQLite เปลี่ยนหลังนำเข้าแล้ว กรุณาตรวจสอบข้อมูลทั้งสองฐานก่อนรวม');
      return {imported:false,counts};
    }
    // Never merge two existing accounts, task graphs, or histories implicitly.
    for (const name of [...data.keys(),'comment_images']) {
      if (await rows(tx,name).findOne({}, {...options, projection:{_id:1}})) {
        throw new Error('พบข้อมูล MeTeam ใน MongoDB อยู่แล้ว ยกเลิกการนำเข้าเพื่อรักษาข้อมูลทั้งสองฐาน');
      }
    }
    for (const [name,documents] of data) {
      for (let offset=0; offset<documents.length; offset+=500) {
        await rows(tx,name).insertMany(documents.slice(offset,offset+500),options);
      }
    }
    await backfillTaskKeys(tx);
    await migrations.insertOne({_id:id,checksum,counts,importedAt:new Date()},options);
    return {imported:true,counts};
  });
}

if (import.meta.main) {
  const dbFile = resolve(process.argv[2] || process.env.DB_PATH || 'data/me-team.sqlite');
  const store = await openMongo(process.env.DATABASE_URL);
  try {
    const result = await migrateSqlite(store,dbFile);
    console.log(result.imported ? 'นำเข้าข้อมูล SQLite สำเร็จ' : 'นำเข้าข้อมูลชุดนี้แล้ว',result.counts);
  } finally { await store.client.close(); }
}

