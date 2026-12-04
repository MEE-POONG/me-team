import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { currentUser, digest } from './accounts.ts';
import { openDatabase } from './database.ts';
import { migrateSqlite } from './migrate-sqlite.ts';
import { rows } from './mongo.ts';
import { taskDetails } from './tasks.ts';
import { testStore } from './test-mongo.ts';

function legacyFixture(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'meteam-sqlite-import-'));
  const filename = join(dir,'source.sqlite');
  const db = openDatabase(filename);
  t.after(() => {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(filename + suffix,{force:true});
    rmdirSync(dir);
  });
  const token = '12345678'.repeat(8);
  db.prepare('INSERT INTO users(id,name,email) VALUES(?,?,?)').run('alice','Alice','Alice@example.test');
  db.prepare('INSERT INTO sessions(digest,userId,expiresAt) VALUES(?,?,?)').run(digest(token),'alice',Date.now()+3600000);
  const workspaceId = 'legacy-workspace', taskId = 'legacy-task', commentId = 'legacy-comment', replyId = 'legacy-reply';
  db.prepare("INSERT INTO workspaces(id,type,name) VALUES(?,'personal','Legacy workspace')").run(workspaceId);
  db.prepare("INSERT INTO members(workspaceId,userId,role) VALUES(?,'alice','owner')").run(workspaceId);
  db.prepare(`INSERT INTO tasks(id,workspaceId,creatorId,title,description,status,manualStatus,blocked,priority,startDate,dueDate,version)
    VALUES(?,?,'alice','Edited task','','todo','todo',0,'normal','','',2)`).run(taskId,workspaceId);
  db.prepare("INSERT INTO assignments(taskId,userId) VALUES(?,'alice')").run(taskId);
  const now = new Date().toISOString();
  const comment = db.prepare("INSERT INTO comments(id,taskId,authorId,body,parentId,createdAt) VALUES(?,?,'alice','Comment',?,?)");
  comment.run(commentId,taskId,null,now);
  comment.run(replyId,taskId,commentId,now);
  db.prepare("INSERT INTO history(id,taskId,authorId,body,createdAt) VALUES('legacy-edit',?,'alice','Edited title',?)").run(taskId,now);
  db.prepare("INSERT INTO history_changes(eventId,field,beforeValue,afterValue) VALUES('legacy-edit','title',?,?)")
    .run(JSON.stringify('Original task'),JSON.stringify('Edited task'));
  return {filename,db,token,workspaceId,taskId,commentId,replyId};
}

test('SQLite import preserves session, relationships and history and leaves subsequent Mongo changes intact', async t => {
  const store = await testStore(t);
  const {filename,db,token,workspaceId,taskId,commentId,replyId} = legacyFixture(t);
  const result = await migrateSqlite(store,filename);
  assert.equal(result.imported,true);
  assert.equal(result.counts.comments,2);
  assert.equal(result.counts.history_changes,1);
  const req = new IncomingMessage(new Socket());
  req.headers.cookie = 'meteam_session=' + token;
  const user = await currentUser(store,req);
  assert.equal(user.id,'alice');
  assert.equal(user.email,'alice@example.test');
  const task = await rows(store,'tasks').findOne({_id:taskId});
  assert.equal(task.workspaceId,workspaceId);
  const assignment = await rows(store,'assignments').findOne({_id:JSON.stringify([taskId,'alice'])});
  assert.equal(assignment.userId,'alice');
  const detail = await taskDetails(store,user.id,taskId);
  assert.deepEqual(detail.comments.map(row => [row.id,row.parentId,row.authorName]),[
    [commentId,null,'Alice'],[replyId,commentId,'Alice'],
  ]);
  assert.equal(detail.history[0].changes[0].field,'title');
  assert.equal(detail.history[0].changes[0].canUndo,true);

  await rows(store,'tasks').updateOne({_id:taskId},{$set:{title:'New Mongo change'}});
  assert.equal((await migrateSqlite(store,filename)).imported,false);
  db.prepare('UPDATE tasks SET title=? WHERE id=?').run('New SQLite change',taskId);
  await assert.rejects(migrateSqlite(store,filename),/SQLite เปลี่ยน/);
  assert.equal((await rows(store,'tasks').findOne({_id:taskId})).title,'New Mongo change');
  assert.equal(await rows(store,'comments').countDocuments(),2);
  assert.equal(await rows(store,'me_team_migrations').countDocuments(),1);
});

test('SQLite import preserves occupied destinations and rolls back earlier collections on insert failure', async t => {
  const store = await testStore(t);
  const {filename} = legacyFixture(t);
  const occupied = rows(store,'comment_images');
  await occupied.insertOne({_id:'existing',filename:'original.png'});
  await assert.rejects(migrateSqlite(store,filename),/MongoDB อยู่แล้ว/);
  assert.equal((await occupied.findOne({_id:'existing'})).filename,'original.png');
  assert.equal(await rows(store,'users').countDocuments(),0);
  await occupied.deleteOne({_id:'existing'});
  // Both legacy comments share a body. Force failure after the users, sessions and tasks were inserted.
  await rows(store,'comments').createIndex({body:1},{unique:true});
  await assert.rejects(migrateSqlite(store,filename),{code:11000});
  for (const name of ['users','sessions','tasks','comments','me_team_migrations']) {
    assert.equal(await rows(store,name).countDocuments(),0,name);
  }
});
