import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { nextStatus } from '../shared/workflow.ts';
import { boardColumnOrderChangedCode, emptyTaskBoardStatus, taskBoardColumn, taskBoardColumnIds, taskBoardDisplayOrder, taskBoardProgress } from '../shared/task-board.ts';
import { parseWorkspaceRoute, readTaskBoardLink, readTaskLink, taskBoardLinkPath, workspaceRoutePath } from '../shared/routes.ts';
import type { FeedbackReply, FeedbackStatus } from '../shared/feedback.ts';
import { openDatabase } from './database.ts';
import { atomic, connectMongo, openMongo, rows } from './mongo.ts';
import { createServer } from 'node:http';
import { makeApiHandler, makeServer, redirectSignedInHome } from './main.ts';
import { testMongoUri, testStore } from './test-mongo.ts';
import { createWorkspace, createProject, createTask, deleteTask, editTask, getTask, restoreTask } from './tasks.ts';
import { projectQuota, teamProjectQuota } from './project-quota.ts';
import type { TaskShareMail } from './task-invitations.ts';
import { accessibleMcpProject } from './mcp-tools.ts';
import { backfillTaskKeys } from './task-keys.ts';
import { checklistChangedCode } from '../shared/task-checklist.ts';
import { workContributionChangedCode, workContributionRevision } from '../shared/work-access.ts';
import { auditCursorUnavailable, auditIncompleteRecordNote, legacyTaskHistoryNotice } from '../shared/project-audit.ts';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account.ts';
import { taskProjectMoveScopeChangedCode, taskProjectMoveSourceChangedCode } from '../shared/task-project-move.ts';

async function fixture(t, getShareMail?: () => TaskShareMail | null) {
  const store = await testStore(t);
  const server = makeServer(store, undefined, getShareMail);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(finish => server.close(finish)); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  return () => {
    let cookie = '';
    async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const form = body instanceof FormData;
      const res = await fetch(origin + '/api/' + path, {
        method, headers: { ...(!form ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie, ...headers },
        body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return res;
    }
    async function call(method: string, path: string, body?: unknown, expected = 200) {
      const res = await request(method, path, body);
      const data = await res.json();
      assert.equal(res.status, expected, method + ' ' + path + ': ' + JSON.stringify(data));
      return data;
    }
    async function advance(id: string, target: string) {
      for (let step = 0; step < 9; step++) {
        const task = (await call('GET', 'state')).tasks.find(row => row.id === id);
        if (task.status === target) return;
        let status;
        if (['done', 'cancelled', 'closed'].includes(task.status)) status = 'todo';
        else if (target === 'cancelled' || target === 'closed') status = target;
        else status = nextStatus(task);
        assert.ok(status);
        await call('PATCH', 'tasks/' + id, { status, version: task.version });
      }
      assert.fail('Could not reach requested status');
    }
    async function acceptCollaboration(scopeId: string, role: string, expected = 200) {
      const inbox = await call('GET', 'collaboration/invitations');
      const invite = inbox.received.find(entry => entry.scopeId === scopeId && entry.role === role && entry.status === 'pending_acceptance');
      assert.ok(invite, `Missing pending ${role} invitation for ${scopeId}`);
      return call('PATCH', `collaboration/invitations/${invite.id}`, { action: 'accept' }, expected);
    }
    async function register(email: string, verified = true) {
      const account = await call('POST', 'register', { name: 'สมาชิก', email, password: 'test-pass-1234' });
      if (verified) await rows(store, 'users').updateOne({ _id: account.id }, { $set: { emailVerifiedAt: Date.now() } });
      return account;
    }
    return { store, origin, request, call, advance, acceptCollaboration, state: () => call('GET', 'state'), register };
  };
}

test('workspace state exposes active package labels only to the account and workspace that receive the benefit', async t => {
  const fixtureClient = await fixture(t);
  const owner = fixtureClient(), member = fixtureClient(), outsider = fixtureClient();
  const { id: ownerId } = await owner.register('workspace-package-owner@example.test');
  await member.register('workspace-package-member@example.test');
  await outsider.register('workspace-package-outsider@example.test');
  const { id: paidTeam } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมแพ็กเกจ' }, 201);
  const { id: freeTeam } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมฟรี' }, 201);
  const { token } = await owner.call('POST', `workspaces/${paidTeam}/invites`);
  await member.call('POST', 'join', { token });
  const paidUntil = new Date(Date.now() + 86400000).toISOString();
  const expired = new Date(Date.now() - 86400000).toISOString();
  const teams = rows(owner.store, 'workspaces');
  const users = rows(owner.store, 'users');
  await users.updateOne({ _id: ownerId }, { $set: { individualPaidUntil: paidUntil } });
  await teams.updateOne({ _id: paidTeam }, { $set: { paidUntil } });

  const ownerSpaces = (await owner.state()).workspaces;
  assert.deepEqual(ownerSpaces.find(space => space.type === 'personal').subscription, { plan: 'individual', paidUntil });
  assert.deepEqual(ownerSpaces.find(space => space.id === paidTeam).subscription, { plan: 'team', paidUntil });
  assert.equal(ownerSpaces.find(space => space.id === freeTeam).subscription, undefined);
  const memberSpaces = (await member.state()).workspaces;
  assert.deepEqual(memberSpaces.find(space => space.id === paidTeam).subscription, { plan: 'team', paidUntil });
  assert.equal(memberSpaces.find(space => space.type === 'personal').subscription, undefined);
  assert.equal((await outsider.state()).workspaces.some(space => space.id === paidTeam), false);

  await teams.updateOne({ _id: paidTeam }, { $set: { paidUntil: expired, teamProLifetime: true } });
  assert.deepEqual((await member.state()).workspaces.find(space => space.id === paidTeam).subscription, { plan: 'team_lifetime' });
  await teams.updateOne({ _id: paidTeam }, { $unset: { teamProLifetime: '' } });
  await users.updateOne({ _id: ownerId }, { $set: { individualPaidUntil: expired } });
  const expiredSpaces = (await owner.state()).workspaces;
  assert.equal(expiredSpaces.find(space => space.type === 'personal').subscription, undefined);
  assert.equal(expiredSpaces.find(space => space.id === paidTeam).subscription, undefined);
});

test('workspace events refresh real accounts without signaling private work to other members', {timeout:30000}, async t => {
  const client = await fixture(t);
  const owner = client(), member = client();
  const { id: ownerId } = await owner.register('stream-owner@example.test');
  const { id: memberId } = await member.register('stream-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบ' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานส่วนตัวในทีม', workflow: 'easy' }, 201);
  const path = 'workspace/events';
  await client().call('GET', path, undefined, 401);
  await member.call('GET', path + '?account=' + ownerId, undefined, 409);
  await member.call('GET', `tasks/${taskId}`, undefined, 404);

  const streams = await Promise.all([owner.request('GET', path), member.request('GET', path)]);
  const readers = streams.map(response => response.body!.getReader());
  function events(reader: typeof readers[number]) {
    let buffer = '';
    let event: RegExpExecArray | null;
    const utf8 = new TextDecoder();
    return async function next() {
      while (!(event = /event: ([\w-]+)\ndata: \{\}\n\n/.exec(buffer))) {
        const result = await reader.read();
        assert.equal(result.done, false, 'stream closed before next event');
        buffer += utf8.decode(result.value, { stream: true });
      }
      buffer = buffer.slice(event.index + event[0].length);
      return event[1];
    };
  }
  const [ownerEvent, memberEvent] = readers.map(events);
  const deadline = setTimeout(() => void Promise.allSettled(readers.map(reader => reader.cancel())), 10000);
  try {
    for (const response of streams) assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
    async function ready(read: () => Promise<string>) {
      while (await read() !== 'sync') { }
    }
    await Promise.all([ready(ownerEvent), ready(memberEvent)]);
    await owner.call('PATCH', `tasks/${taskId}`, { title: 'เปลี่ยนชื่อแล้ว', status: 'doing', version: 1 });
    await rows(owner.store, 'access_notifications').insertOne({ _id: randomUUID(), userId: memberId });
    async function nextChange(read: () => Promise<string>) {
      let topic: string;
      do { topic = await read(); } while (topic === 'sync');
      return topic;
    }
    assert.equal(await nextChange(ownerEvent), 'work');
    assert.equal(await nextChange(memberEvent), 'inbox');
    await owner.call('POST', `tasks/${taskId}/comments`, { body: 'ความคิดเห็นใหม่' }, 201);
    assert.equal(await nextChange(ownerEvent), 'detail');
    await owner.call('POST', `tasks/${taskId}/planning-poker`, { action: 'start', roundId: null });
    assert.equal(await nextChange(ownerEvent), 'poker');
  } finally {
    clearTimeout(deadline);
    await Promise.all(readers.map(reader => reader.cancel()));
  }
});

test('team work report saves reusable project summaries and checks work visibility on each read', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), outsider = client();
  const { id: ownerId } = await owner.register('report-owner@example.test');
  const { id: memberId } = await member.register('report-member@example.test');
  await outsider.register('report-outsider@example.test');
  await rows(owner.store, 'users').updateOne({ _id: memberId }, { $set: { image: { resourceId: 'report-profile-photo' }, imageRevision: 'photo-1' } });
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมรายงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'งานทดสอบ' }, 201);
  const { id: emptyProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ว่าง' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, workflow: 'easy', title: 'งานของทีม', assigneeIds: [ownerId, memberId] }, 201);
  await member.acceptCollaboration(taskId, 'responsible');
  const { id: restrictedId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานลับของทีม' }, 201);
  const workAccess = `tasks/${restrictedId}/work-access`;
  const { revision } = await owner.call('GET', workAccess);
  await owner.call('PATCH', workAccess, { revision, memberIds: [] });
  await owner.advance(taskId, 'done');
  await rows(owner.store, 'history').insertOne({ _id: 'old-event', taskId, authorId: ownerId, body: 'แก้ไข', createdAt: '2000-01-01T00:00:00.000Z' });

  const path = `workspaces/${workspaceId}/work-report`;
  await client().call('GET', path, undefined, 401);
  await outsider.call('GET', path, undefined, 404);
  const wrongAccount = await member.request('GET', path, undefined, { [expectedAccountHeader]: ownerId });
  assert.equal(wrongAccount.status, 409);
  const concurrent = await Promise.all([owner.request('GET', path), owner.request('GET', path)]);
  assert.deepEqual(concurrent.map(response => response.status), [200, 200]);
  const response = concurrent[0];
  const full = await response.json();
  assert.equal(full.accountId, ownerId);
  const fullProject = full.projects.find(project => project.id === projectId);
  assert.deepEqual(fullProject.work, { waiting: 1, active: 0, done: 1, stopped: 0 });
  assert.deepEqual(fullProject.participantIds, [ownerId, memberId].sort());
  assert.deepEqual(full.projects.find(project => project.id === emptyProjectId).participantIds, [ownerId]);
  assert.equal(fullProject.members.find(person => person.id === memberId).assigned.done, 1);
  assert.ok(fullProject.members.find(person => person.id === ownerId).recent.some(event => event.taskId === taskId && event.status === 'done'));
  assert.ok(!JSON.stringify(full).includes('old-event'));
  const memberPhoto = (report: typeof full) => report.people.find(person => person.id === memberId).imageUrl;
  assert.ok(full.people.some(person => person.id === memberId && person.member));
  assert.equal(memberPhoto(full), `/api/users/${memberId}/image?v=photo-1`);
  assert.ok(!JSON.stringify(full).includes('report-profile-photo'));
  const snapshots = rows(owner.store, 'team_work_report_snapshots');
  const ownerCache = () => snapshots.find().sort({ _id: 1 }).toArray();
  const before = await ownerCache();
  assert.equal(before.length, 2);
  assert.equal((await owner.request('GET', path, undefined, { 'If-None-Match': response.headers.get('etag')! })).status, 304);
  assert.deepEqual(await ownerCache(), before);

  await member.call('PATCH', 'profile', { profileDisplay: { showPhoto: false } });
  const hidden = await owner.request('GET', path, undefined, { 'If-None-Match': response.headers.get('etag')! });
  assert.equal(hidden.status, 200);
  assert.equal(memberPhoto(await hidden.json()), undefined);
  assert.deepEqual(await ownerCache(), before);

  await member.call('POST', `tasks/${taskId}/comments`, { body: 'ข้อความที่ไม่ส่งมากับรายงาน' }, 201);
  const updated = await owner.request('GET', path, undefined, { 'If-None-Match': hidden.headers.get('etag')! });
  assert.equal(updated.status, 200);
  const after = await ownerCache();
  const cacheFor = (data: typeof before, id: string) => data.find(document => JSON.parse(document._id)[2] === id);
  assert.deepEqual(cacheFor(after, emptyProjectId), cacheFor(before, emptyProjectId));
  assert.notEqual(cacheFor(after, projectId)?.revision, cacheFor(before, projectId)?.revision);
  const updatedData = await updated.json();
  const activeAssignee = updatedData.projects.find(project => project.id === projectId).members.find(person => person.id === memberId);
  assert.ok(activeAssignee.recent.some(event => event.kind === 'comment'));
  assert.equal(activeAssignee.activityTaskCount, 1);
  assert.equal(activeAssignee.relatedWork.done, 1);
  assert.deepEqual(activeAssignee.activityTasks.map(task => task.id), [taskId]);
  assert.ok(!JSON.stringify(updatedData).includes('ข้อความที่ไม่ส่งมากับรายงาน'));

  const limited = await member.call('GET', path);
  assert.equal(limited.projects.find(project => project.id === projectId).work.waiting, 0);
  assert.ok(!JSON.stringify(limited).includes(restrictedId));
  const restricted = await owner.call('GET', workAccess);
  await owner.call('PATCH', workAccess, { revision: restricted.revision, memberIds: [memberId] });
  assert.ok(JSON.stringify(await member.call('GET', path)).includes(restrictedId));
  const granted = await owner.call('GET', workAccess);
  await owner.call('PATCH', workAccess, { revision: granted.revision, memberIds: [] });
  assert.ok(!JSON.stringify(await member.call('GET', path)).includes(restrictedId));
  assert.equal((await member.call('GET', 'state?view=summary&teamReport=1')).tasks.length, 0);
  assert.ok((await member.state()).tasks.some(task => task.id === taskId));
  await rows(owner.store, 'members').deleteOne({ workspaceId, userId: memberId });
  await member.call('GET', path, undefined, 404);
});

test('team report uses current project participants for people and activity, including on a cache hit', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), guest = client();
  const { id: ownerId } = await owner.register('roster-owner@example.test');
  const { id: memberId } = await member.register('roster-member@example.test');
  const { id: guestId } = await guest.register('roster-guest@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมรายงานสมาชิก' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์หลัก', assigneeIds: [memberId] }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานในโปรเจกต์' }, 201);
  const path = `workspaces/${workspaceId}/work-report`;
  const invitation = await owner.call('POST', 'collaboration/invitations', {
    scopeType: 'project', scopeId: projectId, role: 'helper', identifier: 'roster-guest@example.test',
  });
  const pending = await owner.call('GET', path);
  assert.deepEqual(pending.projects[0].participantIds, [ownerId]);
  assert.ok(!pending.people.some(person => person.id === guestId));
  await member.acceptCollaboration(projectId, 'responsible');
  await guest.call('PATCH', `collaboration/invitations/${invitation.id}`, { action: 'accept' });
  const joined = await owner.call('GET', path);
  assert.deepEqual(joined.projects[0].participantIds, [ownerId, memberId, guestId].sort());
  assert.ok(joined.people.some(person => person.id === guestId && !person.member));
  assert.ok(!joined.projects[0].members.some(person => person.id === memberId));
  await member.call('POST', `tasks/${taskId}/comments`, { body: 'ความคิดเห็นก่อนออกจากโปรเจกต์' }, 201);
  const before = await owner.request('GET', path);
  assert.ok((await before.json()).projects[0].members.find(person => person.id === memberId).recent.some(event => event.kind === 'comment'));

  // Change only the roster, without invalidating the cached task history.
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds: [ownerId], assigneeIds: [] } });
  const after = await owner.request('GET', path, undefined, { 'If-None-Match': before.headers.get('etag')! });
  assert.equal(after.status, 200);
  const left = await after.json();
  assert.ok(left.people.some(person => person.id === memberId));
  assert.deepEqual(left.projects[0].participantIds, [ownerId, guestId].sort());
  assert.ok(!left.projects[0].members.some(person => person.id === memberId));
  assert.ok(!JSON.stringify(await member.call('GET', path)).includes(guestId));
});

test('team report and card rosters give responsibility priority over outside contribution', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), guest = client(), cardGuest = client();
  await owner.register('tags-owner@example.test');
  const { id: memberId } = await member.register('tags-member@example.test');
  const { id: guestId } = await guest.register('tags-project-guest@example.test');
  const { id: cardGuestId } = await cardGuest.register('tags-card-guest@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมกำกับสิทธิ์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์กำกับสิทธิ์', assigneeIds: [memberId] }, 201);
  await member.acceptCollaboration(projectId, 'responsible');
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานกำกับสิทธิ์', assigneeIds: [memberId] }, 201);
  await member.acceptCollaboration(taskId, 'responsible');
  await owner.call('PATCH', `tasks/${taskId}/contributors`, { action: 'set', userId: memberId, responsibility: 'ตรวจงาน', expectedContribution: null });
  const notices = (await member.call('GET', 'notifications')).items.filter(item => item.taskId === taskId);
  assert.equal(notices.filter(item => item.kind === 'assigned').length, 1);
  assert.equal(notices.filter(item => item.kind === 'duty').length, 1);
  const { id: siblingId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานในขอบเขตเดียวกัน' }, 201);
  const path = 'collaboration/invitations';
  const review = (account: typeof owner, id: string, action: string) => account.call('PATCH', `${path}/${id}`,
    { action, ...(action === 'override' ? { reason: 'ยืนยันขอบเขตสิทธิ์ทดสอบ' } : {}) });
  const report = async () => (await owner.call('GET', `workspaces/${workspaceId}/work-report`)).projects.find(project => project.id === projectId);
  const card = async () => (await owner.state()).tasks.find(item => item.id === taskId);
  const projectHelp = { scopeType: 'project', scopeId: projectId, role: 'helper', externalOnly: true };
  await owner.call('POST', path, { ...projectHelp, identifier: 'tags-member@example.test' }, 400);
  const { id: guestInvite } = await owner.call('POST', path, { ...projectHelp, identifier: 'tags-project-guest@example.test' });
  const { id: cardInvite } = await owner.call('POST', path, { scopeType: 'task', scopeId: taskId, role: 'helper', identifier: 'tags-card-guest@example.test' });
  assert.deepEqual((await report()).contributorIds, []);
  assert.deepEqual((await card()).assigneeIds, [memberId]);
  assert.equal((await card()).guestContributorIds, undefined);
  await review(guest, guestInvite, 'accept');
  await review(owner, cardInvite, 'override');
  await review(cardGuest, cardInvite, 'accept');
  assert.deepEqual((await card()).guestContributorIds, [cardGuestId]);
  assert.deepEqual((await report()).contributorIds, [guestId, cardGuestId].sort());
  assert.equal((await guest.state()).workspaces.some(space => space.id === workspaceId), false);
  await cardGuest.call('GET', `tasks/${taskId}`);
  await cardGuest.call('GET', `tasks/${siblingId}`, undefined, 404);
  await cardGuest.call('POST', `tasks/${taskId}/comments`, { body: 'ช่วยตรวจงาน' }, 201);
  assert.ok((await report()).members.find(person => person.id === cardGuestId)?.recent.some(event => event.kind === 'comment'));
  const { id: responsibleInvite } = await owner.call('POST', path, { scopeType: 'task', scopeId: taskId, role: 'responsible', identifier: 'tags-card-guest@example.test' });
  await review(owner, responsibleInvite, 'override');
  await review(cardGuest, responsibleInvite, 'accept');
  const promoted = await report();
  assert.ok(promoted.responsibleIds.includes(cardGuestId));
  assert.deepEqual(promoted.contributorIds, [guestId]);
  assert.equal(promoted.members.find(person => person.id === cardGuestId).assigned.waiting, 1);
  assert.equal((await card()).guestContributorIds, undefined);
  assert.deepEqual((await card()).guestAssigneeIds, [cardGuestId]);
  await review(owner, responsibleInvite, 'revoke');
  assert.ok((await report()).contributorIds.includes(cardGuestId));
  const { id: projectResponsible } = await owner.call('POST', path, {
    scopeType: 'project', scopeId: projectId,
    role: 'responsible', identifier: 'tags-card-guest@example.test'
  });
  await review(cardGuest, projectResponsible, 'accept');
  assert.ok((await report()).responsibleIds.includes(cardGuestId));
  assert.equal((await card()).guestContributorIds, undefined);
  assert.equal((await card()).guestAssigneeIds, undefined);
  await review(owner, projectResponsible, 'revoke');
  await review(owner, cardInvite, 'revoke');
  assert.deepEqual((await report()).contributorIds, [guestId]);
  await cardGuest.call('GET', `tasks/${taskId}`, undefined, 404);
  await guest.call('POST', 'join', { token });
  const roster = await owner.call('GET', `projects/${projectId}/people-roster`);
  assert.equal(roster.guests.find(item => item.recipientId === guestId).teamMember, true);
  assert.deepEqual((await report()).contributorIds, []);
});

test('a project responsible who closes an unassigned card appears in the board roster and report without an assignment', async t => {
  const client = await fixture(t);
  const owner = client(), first = client(), second = client();
  await owner.register('board-closure-owner@example.test');
  const { id: firstId } = await first.register('board-closure-first@example.test');
  const { id: secondId } = await second.register('board-closure-second@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบปิดงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const person of [first, second]) await person.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่มีผู้รับผิดชอบ', assigneeIds: [firstId, secondId] }, 201);
  for (const person of [first, second]) await person.acceptCollaboration(projectId, 'responsible');
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลักสำหรับบอร์ด' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'การ์ดที่ไม่มีการมอบหมาย' }, 201);
  const { id: siblingId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'การ์ดที่ยังไม่เริ่ม' }, 201);
  const board = `tasks/${parentId}/board`;
  const move = (person: typeof owner, sourceColumnId: string, columnId: string) =>
    person.call('PATCH', board, { action: 'place', taskId, sourceColumnId, columnId });
  const report = async (query = '') => (await owner.call('GET', `workspaces/${workspaceId}/work-report${query}`))
    .projects.find(project => project.id === projectId);
  await move(first, 'todo', 'doing');
  await move(first, 'doing', 'done');
  const initial = await report();
  const firstMember = initial.members.find(person => person.id === firstId);
  assert.equal(firstMember.assigned.done, 0);
  assert.deepEqual(firstMember.tasks, []);
  assert.equal(firstMember.relatedWork.done, 1);
  assert.equal(firstMember.activityTaskCount, 1);
  assert.deepEqual(firstMember.activityTasks.map(task => [task.id, task.status]), [[taskId, 'done']]);
  assert.deepEqual(firstMember.completions.map(task => task.taskId), [taskId]);
  assert.deepEqual(Object.values(firstMember.completionDays), [1]);
  const state = await owner.call('GET', `state?projectId=${projectId}&view=summary`);
  const card = state.tasks.find(task => task.id === taskId);
  assert.equal(card.status, 'done');
  assert.deepEqual(card.assigneeIds, []);
  assert.deepEqual(card.workParticipantIds, [firstId]);
  assert.equal(state.tasks.find(task => task.id === siblingId).workParticipantIds, undefined);
  await move(second, 'done', 'doing');
  assert.deepEqual((await report()).members.find(person => person.id === firstId).completions, []);
  await move(second, 'doing', 'done');
  const reclosed = await report();
  assert.deepEqual(reclosed.members.find(person => person.id === firstId).completions, []);
  assert.deepEqual(reclosed.members.find(person => person.id === secondId).completions.map(task => task.taskId), [taskId]);
  for (const personId of [firstId, secondId]) {
    const member = reclosed.members.find(item => item.id === personId);
    assert.equal(member.relatedWork.done, 1);
    assert.equal(member.activityTaskCount, 1);
  }
  assert.equal(await rows(owner.store, 'assignments').countDocuments({ taskId }), 0);
  assert.ok((await report('?from=2000-01-01&to=2000-01-02')).members.every(person => person.completions.length === 0));
});

test('team report custom activity ranges include both Bangkok dates and reuse the matching snapshot', async t => {
  const client = await fixture(t);
  const owner = client(), outsider = client();
  const { id: ownerId } = await owner.register('report-range-owner@example.test');
  await outsider.register('report-range-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบช่วงวันที่' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์มีประวัติ' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่มีกิจกรรมย้อนหลัง' }, 201);
  await rows(owner.store, 'history').insertMany([
    { _id: 'range-before', createdAt: '2025-04-06T16:59:59.999Z' },
    { _id: 'range-start', createdAt: '2025-04-06T17:00:00.000Z' },
    { _id: 'range-last', createdAt: '2025-04-08T16:59:59.999Z' },
    { _id: 'range-after', createdAt: '2025-04-08T17:00:00.000Z' },
  ].map(event => ({ ...event, taskId, authorId: ownerId, body: 'แก้ไข' })));
  const path = `workspaces/${workspaceId}/work-report`;
  const custom = `${path}?from=2025-04-07&to=2025-04-08`;
  await outsider.call('GET', custom, undefined, 404);
  for (const query of ['from=2025-04-07', 'from=2025-04-08&to=2025-04-07', 'from=2025-02-30&to=2025-03-03', 'from=2025-04-07&to=2999-01-01']) {
    await owner.call('GET', `${path}?${query}`, undefined, 400);
  }
  const recent = await owner.call('GET', path);
  assert.ok(!JSON.stringify(recent).includes('range-start'));
  const historical = await owner.request('GET', custom);
  assert.equal(historical.status, 200);
  const data = await historical.json();
  assert.deepEqual(data.range, { from: '2025-04-07', to: '2025-04-08' });
  assert.deepEqual(data.projects[0].work, recent.projects[0].work);
  assert.deepEqual(data.projects[0].members[0].daily, { '2025-04-07': 1, '2025-04-08': 1 });
  assert.deepEqual(data.projects[0].members[0].recent.map(event => event.id), ['range-last', 'range-start']);
  assert.equal(data.projects[0].members[0].activityTaskCount, 1);
  assert.deepEqual(data.projects[0].members[0].activityTasks.map(task => [task.id, task.at]), [[taskId, '2025-04-08T16:59:59.999Z']]);
  const snapshots = rows(owner.store, 'team_work_report_snapshots');
  const readCache = () => snapshots.find().sort({ _id: 1 }).toArray();
  const before = await readCache();
  assert.equal(before.length, 2);
  assert.equal((await owner.request('GET', custom, undefined, { 'If-None-Match': historical.headers.get('etag')! })).status, 304);
  assert.deepEqual(await readCache(), before);

  const single = await owner.call('GET', `${path}?from=2025-04-09&to=2025-04-09`);
  assert.deepEqual(single.projects[0].members[0].daily, { '2025-04-09': 1 });
  assert.deepEqual(single.projects[0].members[0].recent.map(event => event.id), ['range-after']);
  const empty = await owner.call('GET', `${path}?from=2025-04-10&to=2025-04-10`);
  assert.deepEqual(empty.projects[0].members, []);
  assert.equal((await readCache()).length, 2);
});

test('recent projects uses visible activity only and limits the active team or organization', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), collaborator = client(), outsider = client();
  const { id: ownerId } = await owner.register('recent-project-owner@example.test');
  const { id: memberId } = await member.register('recent-project-member@example.test');
  const { id: collaboratorId } = await collaborator.register('recent-project-work-member@example.test');
  await outsider.register('recent-project-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบกิจกรรมโปรเจกต์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  await collaborator.call('POST', 'join', { token });
  const { id: publicProject } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่ทุกคนอ่านงานได้' }, 201);
  const { id: privateProject } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่มีงานจำกัดสิทธิ์' }, 201);
  const { id: publicTask } = await owner.call('POST', 'tasks', { workspaceId, projectId: publicProject, title: 'งานทีมทั่วไป' }, 201);
  const { id: privateTask } = await owner.call('POST', 'tasks', { workspaceId, projectId: privateProject, title: 'งานจำกัดสิทธิ์' }, 201);
  const workAccess = `tasks/${privateTask}/work-access`;
  const { revision } = await owner.call('GET', workAccess);
  await owner.call('PATCH', workAccess, { revision, memberIds: [collaboratorId] });

  const path = `workspaces/${workspaceId}/recent-projects`;
  await outsider.call('GET', path, undefined, 404);
  await client().call('GET', path, undefined, 401);
  const workspaces = rows(owner.store, 'workspaces');
  const workspaceRevision = async () => (await workspaces.findOne({ _id: workspaceId })).mutationVersion;
  const publicComment = await owner.call('POST', `tasks/${publicTask}/comments`, { body: 'ความคิดเห็นในงานทีม' }, 201);
  const beforeRead = await workspaceRevision();
  const memberResponse = await member.request('GET', path, undefined, { [expectedAccountHeader]: memberId });
  assert.equal(memberResponse.status, 200);
  assert.match(memberResponse.headers.get('cache-control'), /no-store/);
  const memberFeed = await memberResponse.json();
  assert.equal(memberFeed.accountId, memberId);
  assert.equal(memberFeed.workspaceId, workspaceId);
  assert.deepEqual(memberFeed.projects.map(project => project.id), [publicProject, privateProject]);
  const comments = rows(owner.store, 'comments');
  assert.equal(memberFeed.projects[0].lastActivityAt, (await comments.findOne({ _id: publicComment.id })).createdAt);
  assert.equal(await workspaceRevision(), beforeRead);
  const staleAccount = await member.request('GET', path, undefined, { [expectedAccountHeader]: ownerId });
  assert.equal(staleAccount.status, 409);
  assert.equal((await staleAccount.json()).code, expectedAccountConflictCode);

  const privateComment = await owner.call('POST', `tasks/${privateTask}/comments`, { body: 'ความเห็นในงานจำกัดสิทธิ์' }, 201);
  const privateDate = (await comments.findOne({ _id: privateComment.id })).createdAt;
  assert.deepEqual(await member.call('GET', path), memberFeed);
  const collaboratorFeed = await collaborator.call('GET', path);
  assert.deepEqual(collaboratorFeed.projects.map(project => project.id), [privateProject, publicProject]);
  assert.equal(collaboratorFeed.projects[0].lastActivityAt, privateDate);
  const ownerFeed = await owner.call('GET', path);
  assert.equal(ownerFeed.projects[0].id, privateProject);
  assert.ok(ownerFeed.projects[0].lastActivityAt >= privateDate);

  // A retained history entry can have its own access scope even after the task is visible.
  const hiddenDate = '2099-01-05T00:00:00.000Z';
  await rows(owner.store, 'history').insertOne({
    _id: randomUUID(), taskId: publicTask, createdAt: hiddenDate, seq: Number.MAX_SAFE_INTEGER,
    workScope: { workspaceId, workAccessRootId: privateTask }
  });
  await rows(owner.store, 'history').insertOne({
    _id: randomUUID(), taskId: publicTask, createdAt: '2099-02-01T00:00:00.000Z', seq: 3,
    workScope: { workspaceId: randomUUID(), workAccessRootId: privateTask }
  });
  assert.deepEqual(await member.call('GET', path), memberFeed);
  assert.deepEqual((await collaborator.call('GET', path)).projects[0], { id: publicProject, lastActivityAt: hiddenDate });
  assert.deepEqual((await owner.call('GET', path)).projects[0], { id: publicProject, lastActivityAt: hiddenDate });

  const { id: organization } = await owner.call('POST', 'workspaces', { type: 'organization', name: 'บริษัททดสอบโปรเจกต์ล่าสุด' }, 201);
  const organizationPath = `workspaces/${organization}/recent-projects`;
  assert.deepEqual(await owner.call('GET', organizationPath), { accountId: ownerId, workspaceId: organization, projects: [] });
  const personal = (await owner.state()).workspaces.find(workspace => workspace.type === 'personal');
  await owner.call('GET', `workspaces/${personal.id}/recent-projects`, undefined, 404);
  const documents = Array.from({ length: 14 }, (_, index) => {
    const id = randomUUID();
    return {
      _id: id, id, workspaceId: organization, seq: index, name: `โปรเจกต์ลำดับ ${index + 1}`,
      createdAt: new Date(Date.UTC(2025, 0, index + 1)).toISOString(), creatorId: ownerId
    };
  });
  await rows(owner.store, 'projects').insertMany(documents);
  assert.deepEqual((await owner.call('GET', organizationPath)).projects, documents.toReversed().slice(0, 12)
    .map(project => ({ id: project.id, lastActivityAt: project.createdAt })));
  assert.deepEqual(await member.call('GET', path), memberFeed);

  const newerDate = '2099-01-04T00:00:00.000Z';
  await rows(owner.store, 'history').insertMany([
    { _id: randomUUID(), taskId: publicTask, createdAt: newerDate, seq: 1 },
    { _id: randomUUID(), taskId: publicTask, createdAt: '2099-01-03T00:00:00.000Z', seq: 2 },
  ]);
  assert.deepEqual((await member.call('GET', path)).projects[0], { id: publicProject, lastActivityAt: newerDate });
});

test('project summaries respect membership, revalidate card updates and isolate personal folders', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), visitor = client();
  await owner.register('board-owner@example.test');
  const memberAccount = await member.register('board-member@example.test');
  await visitor.register('board-visitor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่เปิด' }, 201);
  const { id: other } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์อื่น' }, 201);
  const { id: task } = await owner.call('POST', 'tasks', {
    workspaceId, projectId, title: 'การ์ดงาน',
    descriptionHtml: '<p><strong>เนื้อหา</strong></p>', assigneeIds: [memberAccount.id]
  }, 201);
  await member.acceptCollaboration(task, 'responsible');
  const { id: outside } = await owner.call('POST', 'tasks', { workspaceId, projectId: other, title: 'งานที่อยู่นอกบอร์ด' }, 201);
  const { id: folder } = await member.call('POST', 'task-folders', { name: 'โฟลเดอร์ส่วนตัว' });
  await member.call('PATCH', `tasks/${task}/folder`, { folderId: folder });
  const path = `state?view=summary&deferInvites=1&projectId=${projectId}`;
  const initial = await member.request('GET', path);
  assert.equal(initial.status, 200);
  const tag = initial.headers.get('etag');
  assert.ok(tag);
  const snapshot = await initial.json();
  assert.deepEqual(snapshot.tasks.map(task => task.id), [task]);
  assert.equal(snapshot.tasks[0].description, 'เนื้อหา');
  assert.equal(snapshot.tasks[0].descriptionHtml, undefined);
  assert.equal(snapshot.taskFolderIds[task], folder);
  assert.equal(snapshot.projects.find(project => project.id === projectId).canCreateTask, false);
  assert.equal((await owner.call('GET', path)).taskFolderIds[task], undefined);
  assert.match((await member.call('GET', `tasks/${task}`)).descriptionHtml, /<strong>/);
  assert.equal((await visitor.request('GET', path, undefined, { 'If-None-Match': tag })).status, 404);
  const conditional = () => member.request('GET', path, undefined, { 'If-None-Match': tag });
  assert.equal((await conditional()).status, 304);
  await owner.call('PATCH', `tasks/${outside}`, { version: 1, title: 'แก้ในโปรเจกต์อื่น' });
  assert.equal((await conditional()).status, 304);

  await owner.call('POST', `tasks/${task}/comments`, { body: 'ความคิดเห็นแรก' }, 201);
  const changed = await conditional();
  assert.equal(changed.status, 200);
  const changedTag = changed.headers.get('etag');
  assert.ok(changedTag);
  assert.notEqual(changedTag, tag);
  assert.equal((await changed.json()).tasks[0].commentCount, 1);
  const taskVersion = (await owner.call('GET', `tasks/${task}`)).version;
  await owner.call('PATCH', `tasks/${task}`, { version: taskVersion, title: 'Updated in project' });
  const edited = await member.request('GET', path, undefined, { 'If-None-Match': changedTag });
  assert.equal(edited.status, 200);
  const editedTag = edited.headers.get('etag');
  assert.ok(editedTag);
  assert.notEqual(editedTag, changedTag);
  assert.equal((await edited.json()).tasks[0].title, 'Updated in project');
  assert.equal((await member.request('GET', path, undefined, { 'If-None-Match': editedTag })).status, 304);
  await member.call('DELETE', `task-folders/${folder}`);
  assert.deepEqual((await member.call('GET', path)).taskFolderIds, {});

  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: memberAccount.id });
  assert.equal((await conditional()).status, 404);
  await member.call('GET', `tasks/${task}`, undefined, 404);
  assert.ok(!(await member.state()).tasks.some(item => item.id === task));
});

test('project details persist canonical GitHub links, guard permissions and detect edits to the same field', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), member = makeClient(), visitor = makeClient();
  await owner.register('details-owner@example.test');
  await member.register('details-member@example.test');
  await visitor.register('details-visitor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมข้อมูลโปรเจกต์', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await member.call('POST', 'join', { token });
  const { id } = await owner.call('POST', 'projects', { workspaceId, name: 'Legacy project' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId: id, title: 'งานเดิม' }, 201);
  const taskKey = (await owner.call('GET', `tasks/${taskId}`)).taskKey;
  const boardPath = `state?view=summary&projectId=${id}`;
  const patchPath = `projects/${id}`;
  const read = async (session = owner) => (await session.call('GET', boardPath)).projects.find(project => project.id === id);
  assert.equal((await read()).description, undefined);
  assert.equal((await read()).repositoryUrls, undefined);

  const repositoryUrls = ['https://github.com/ExampleTeam/app', 'https://github.com/ExampleTeam/office'];
  const change = {
    name: 'Renamed project', description: 'รายละเอียดทีม\nบรรทัดถัดไป', repositoryUrls: [...repositoryUrls, 'HTTPS://WWW.GITHUB.COM/exampleteam/APP.git/'],
    expectedDetails: { name: 'Legacy project', description: '', repositoryUrls: [] }
  };
  await member.call('PATCH', patchPath, change, 403);
  await visitor.call('PATCH', patchPath, change, 404);
  await visitor.call('GET', boardPath, undefined, 404);
  await owner.call('PATCH', patchPath, change);
  await owner.call('PATCH', patchPath, change);
  const saved = await read(member);
  assert.equal(saved.name, change.name);
  assert.equal(saved.description, change.description);
  assert.equal(saved.descriptionPreview, undefined);
  assert.deepEqual(saved.repositoryUrls, repositoryUrls);
  assert.equal((await owner.call('GET', `tasks/${taskId}`)).taskKey, taskKey);
  const summary = (await member.call('GET', 'state?view=summary')).projects.find(project => project.id === id);
  assert.equal(summary.descriptionPreview, change.description);
  assert.equal(summary.description, undefined);
  assert.equal(summary.repositoryUrls, undefined);
  assert.ok((await visitor.call('GET', 'state?view=summary')).projects.every(project => project.id !== id));
  for (const url of ['https://github.com.example.test/Team/app', 'https://fake@github.com/Team/app', 'https://github.com/Team/app?token=fake', 'https://github.com/Team/app/tree/main', 'javascript:alert(1)']) {
    assert.match((await owner.call('PATCH', patchPath, { repositoryUrls: [url] }, 400)).error, /ลิงก์ GitHub รายการที่ 1/);
  }
  const stale = await owner.call('PATCH', patchPath, { name: 'A second name', expectedDetails: { name: 'Legacy project' } }, 409);
  assert.equal(stale.code, 'project_details_conflict');
  await owner.call('PATCH', patchPath, { description: 'แก้คนละช่อง', expectedDetails: { description: change.description } });
  assert.equal((await read()).name, change.name);
  assert.deepEqual((await read()).repositoryUrls, repositoryUrls);
  await owner.call('PATCH', patchPath, { repositoryUrls: [], expectedDetails: { repositoryUrls } });
  assert.deepEqual((await read()).repositoryUrls, []);
  const { events } = await owner.call('GET', `${patchPath}/audit`);
  assert.equal(events.filter(event => event.entity === 'project' && event.action === 'update' && event.after.name === change.name).length, 1);

  const description = 'ข้อมูลโปรเจกต์ 🧩 '.repeat(30).trim();
  const created = await owner.call('POST', 'projects', { workspaceId, name: 'ใหม่พร้อมรายละเอียด', description, repositoryUrls }, 201);
  const receipt = await owner.call('GET', `state?view=summary&projectId=${created.id}`);
  const project = receipt.projects.find(item => item.id === created.id);
  assert.equal(project.description, description);
  assert.deepEqual(project.repositoryUrls, repositoryUrls);
  const preview = (await member.call('GET', 'state?view=summary')).projects.find(item => item.id === created.id).descriptionPreview;
  assert.equal(preview, [...description].slice(0, 220).join('') + '…');
});

test('project settings check color, default plan and workspace across concurrent edits and retries', async t => {
  const client = await fixture(t);
  const owner = client(), anotherTab = client();
  const email = 'project-settings-baseline@example.test';
  await owner.register(email);
  await anotherTab.call('POST', 'login', { email, password: 'test-pass-1234' });
  const { id: workspaceId } = (await owner.state()).workspaces.find(space => space.type === 'personal');
  const { id: destinationId } = await owner.call('POST', 'workspaces', { name: 'พื้นที่ตั้งค่าใหม่', type: 'organization' }, 201);
  const { id } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ตรวจร่าง', color: 'green' }, 201);
  const path = `projects/${id}`;
  const read = async () => (await owner.call('GET', `state?view=summary&projectId=${id}`)).projects.find(project => project.id === id);
  const color = { color: '#638ec5', expectedWorkspaceId: workspaceId, expectedDetails: { color: 'GREEN' } };
  const plan = { workflow: 'hard', requiresTest: true, expectedWorkspaceId: workspaceId, expectedDetails: { workflow: 'normal', requiresTest: false } };
  await Promise.all([owner.call('PATCH', path, color), anotherTab.call('PATCH', path, plan)]);
  const updated = await read();
  assert.deepEqual([updated.color, updated.workflow, updated.requiresTest], [color.color, plan.workflow, plan.requiresTest]);
  const outdatedColor = await anotherTab.call('PATCH', path, { ...color, color: '#ca9b35' }, 409);
  assert.equal(outdatedColor.code, 'project_details_conflict');
  const outdatedPlan = await owner.call('PATCH', path, { requiresTest: false, expectedWorkspaceId: workspaceId, expectedDetails: plan.expectedDetails }, 409);
  assert.equal(outdatedPlan.code, 'project_details_conflict');
  await owner.call('PATCH', path, { ...plan, expectedDetails: { workflow: 'normal' } }, 400);
  await owner.call('PATCH', path, color);
  await anotherTab.call('PATCH', path, plan);
  const { events } = await owner.call('GET', `${path}/audit?entity=project&action=update`);
  assert.equal(events.length, 2);
  assert.ok(events.some(event => event.before.color === 'green' && event.after.color === color.color));
  assert.ok(events.some(event => event.before.workflow === 'normal' && event.after.workflow === plan.workflow));

  const { review } = await owner.call('POST', `${path}/move`, { destinationId });
  await owner.call('POST', `${path}/move`, { destinationId, review });
  const moveConflict = await owner.call('PATCH', path, { name: 'ร่างจากพื้นที่เดิม', expectedWorkspaceId: workspaceId }, 409);
  assert.equal(moveConflict.code, 'project_scope_changed');
  assert.equal((await read()).name, 'โปรเจกต์ตรวจร่าง');
  await owner.call('PATCH', path, { name: 'ตั้งค่าในพื้นที่ใหม่', expectedWorkspaceId: destinationId });
  assert.equal((await read()).name, 'ตั้งค่าในพื้นที่ใหม่');
});

test('bulk GitHub import previews eight repositories in six groups and writes one replayable result with current quota', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), outsider = makeClient();
  await owner.register('import-owner@example.test');
  await outsider.register('import-outsider@example.test');
  const personal = (await owner.state()).workspaces.find(workspace => workspace.type === 'personal').id;
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมสำหรับนำเข้า', type: 'group' }, 201);
  const names = ['SabaiPOS', 'Me Guild Donate', 'Me Guild', 'Me Guild Bot', 'OneVentOne', 'Me Prompt Tec'];
  const repositories = [['sabaipos'], ['meguild-donate'], ['me-guild-f', 'me-guild-b'], ['me-guild-bot'], ['one-vent-one'], ['me-prompt-tec', 'me-prompt-tec-dashboard']];
  const draft = names.map((name, index) => ({
    id: `group-${index}`, name, description: `คำอธิบาย ${index + 1}`,
    repositoryUrls: repositories[index].map(repo => `https://github.com/import-fixture/${repo}`), selected: true, targetProjectId: null
  }));
  const preview = (workspaceId, items = draft) => owner.call('POST', 'projects/import/preview', { workspaceId, rows: items });
  const save = (workspaceId, items, review, requestId, expected = 200) => owner.call('POST', 'projects/import', { workspaceId, rows: items, review, requestId }, expected);
  await outsider.call('POST', 'projects/import/preview', { workspaceId: team, rows: draft }, 404);
  await owner.call('POST', 'projects', { workspaceId: personal, name: 'มีอยู่ก่อน 1 รายการ' }, 201);
  const initial = await preview(team);
  assert.equal(initial.rows.length, 6);
  assert.equal(draft.flatMap(item => item.repositoryUrls).length, 8);
  assert.equal(initial.available, 2);
  assert.equal(initial.createCount, 6);
  assert.equal(initial.ready, false);
  const two = draft.map((row, index) => ({ ...row, selected: index < 2 }));
  const confirmed = await preview(team, two);
  assert.equal(confirmed.ready, true);
  await owner.call('POST', 'projects', { workspaceId: personal, name: 'อีกแท็บใช้โควตา' }, 201);
  const raced = await save(team, two, confirmed.review, 'a'.repeat(32), 409);
  assert.equal(raced.state, 'review');
  assert.equal(raced.preview.available, 1);
  assert.equal(await rows(owner.store, 'projects').countDocuments({ workspaceId: team }), 0);
  const one = draft.map((row, index) => ({ ...row, selected: index === 0 }));
  const onePreview = await preview(team, one);
  const [first, retry] = await Promise.all([
    save(team, one, onePreview.review, 'b'.repeat(32)),
    save(team, one, onePreview.review, 'b'.repeat(32)),
  ]);
  assert.deepEqual(retry, first);
  assert.equal(first.state, 'saved');
  assert.equal(first.result.rows.length, 1);
  assert.equal(await rows(owner.store, 'projects').countDocuments({ workspaceId: team }), 1);
  await save(team, two, onePreview.review, 'b'.repeat(32), 409);

  await rows(owner.store, 'workspaces').updateOne({ _id: team }, { $set: { teamProLifetime: true } });
  const { id: legacy } = await owner.call('POST', 'projects', { workspaceId: team, name: 'Me Guild' }, 201);
  const afterUpgrade = await preview(team);
  assert.equal(afterUpgrade.quota.lifetime, true);
  assert.equal(afterUpgrade.rows[0].decision, 'existing');
  assert.equal(afterUpgrade.rows[2].decision, 'review');
  assert.deepEqual(afterUpgrade.rows[2].matches, [{ id: legacy, name: 'Me Guild', canManage: true }]);
  const matched = draft.map((row, index) => ({ ...row, targetProjectId: index === 2 ? legacy : null }));
  const matchingPreview = await preview(team, matched);
  assert.equal(matchingPreview.ready, true);
  const saved = await save(team, matched, matchingPreview.review, 'c'.repeat(32));
  assert.deepEqual(saved.result.rows.map(row => row.status), ['existing', 'created', 'linked', 'created', 'created', 'created']);
  assert.equal(saved.result.rows[2].projectId, legacy);
  assert.equal(await rows(owner.store, 'projects').countDocuments({ workspaceId: team }), 6);
  const grouped = await rows(owner.store, 'projects').findOne({ _id: legacy });
  assert.deepEqual(grouped.repositoryUrls, draft[2].repositoryUrls);
  assert.equal(grouped.description, undefined);
  const normalizedRepeat = draft.map(item => ({ ...item, repositoryUrls: item.repositoryUrls.map(url => url.toUpperCase() + '.git/') }));
  const duplicatePreview = await preview(team, normalizedRepeat);
  assert.ok(duplicatePreview.rows.every(row => row.decision === 'existing'));
  await save(team, normalizedRepeat, duplicatePreview.review, 'd'.repeat(32));
  assert.equal(await rows(owner.store, 'projects').countDocuments({ workspaceId: team }), 6);
});

test('card keys are stable across retries, project moves and legacy backfill', async t => {
  const client = await fixture(t);
  const owner = client();
  const actor = await owner.register('card-keys@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'me-team' }, 201);
  const { id: otherProject } = await owner.call('POST', 'projects', { workspaceId, name: 'Me Team' }, 201);
  const legacy = {
    id: 'legacy-card', _id: 'legacy-card', workspaceId, projectId, parentId: null, title: 'งานเดิม',
    creatorId: actor.id, seq: 1, version: 1, status: 'todo', manualStatus: 'todo', workflow: 'normal', requiresTest: 0, deletedBatch: null
  };
  await rows(owner.store, 'tasks').insertOne(legacy);
  await backfillTaskKeys(owner.store);
  await backfillTaskKeys(owner.store);
  assert.equal((await owner.call('GET', 'tasks/legacy-card')).taskKey, 'METEAM-1');

  const [main, sibling] = await Promise.all([
    owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานใหม่' }, 201),
    owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานพร้อมกัน' }, 201),
  ]);
  const { id: subtask } = await owner.call('POST', 'tasks', { workspaceId, parentId: main.id, title: 'งานย่อย' }, 201);
  const { id: outside } = await owner.call('POST', 'tasks', { workspaceId, projectId: otherProject, title: 'โปรเจกต์ชื่อซ้ำ' }, 201);
  const { id: standalone } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานนอกโปรเจกต์' }, 201);
  assert.equal((await owner.call('GET', `tasks/${outside}`)).taskKey, 'METEAM2-1');
  assert.equal((await owner.call('GET', `tasks/${standalone}`)).taskKey, 'MT-1');

  const scoped = await owner.call('GET', `state?view=summary&projectId=${projectId}`);
  const keys = new Map(scoped.tasks.map(task => [task.id, task.taskKey]));
  assert.deepEqual([...keys.values()].sort(), ['METEAM-1', 'METEAM-2', 'METEAM-3', 'METEAM-4']);
  assert.equal(keys.get(subtask), 'METEAM-4');
  assert.ok(keys.has(sibling.id));
  const version = scoped.tasks.find(task => task.id === main.id).version;
  await owner.call('PATCH', `tasks/${main.id}`, { projectId: otherProject, version });
  assert.equal((await owner.call('GET', `tasks/${main.id}`)).taskKey, keys.get(main.id));
  assert.equal((await owner.call('GET', `tasks/${subtask}`)).taskKey, 'METEAM-4');
});

test('project cards can move between work boards with their first subtask, assignee and history', async t => {
  const client = await fixture(t);
  const owner = client(), colleague = client();
  const { id: ownerId } = await owner.register('hierarchy-owner@example.test');
  await colleague.register('hierarchy-colleague@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมโครงสร้าง' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await colleague.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โครงสร้างงาน' }, 201);
  const { id: otherProject } = await owner.call('POST', 'projects', { workspaceId, name: 'ปลายทางอื่น' }, 201);
  const create = (title: string, parentId?: string, project = projectId) =>
    owner.call('POST', 'tasks', { title, workspaceId, projectId: project, parentId, assigneeIds: [ownerId] }, 201);
  const { id: a } = await create('A'), { id: b } = await create('B'), { id: outside } = await create('อีกโปรเจกต์', undefined, otherProject);
  const { id: card } = await create('A1', a);
  await create('A2', a);
  await create('B1', b);
  await create('B2', b);
  const { id: child } = await create('งานย่อยแรกของ A1', card);
  await owner.call('POST', `tasks/${card}/comments`, { body: 'ประวัติเดิม' }, 201);
  const state = () => owner.call('GET', `state?view=summary&projectId=${projectId}`);
  const before = (await state()).tasks.find(task => task.id === card);
  const path = `tasks/${card}/parent`;
  const change = { parentId: b, version: before.version };
  await colleague.call('PATCH', path, change, 404);
  const incompatible = await owner.call('PATCH', path, { ...change, parentId: outside }, 400);
  assert.equal(incompatible.code, 'task_parent_incompatible');
  await owner.call('PATCH', path, change);
  await owner.call('PATCH', path, change, 409);
  const after = (await state()).tasks;
  assert.equal(after.filter(task => task.parentId === a).length, 1);
  assert.equal(after.filter(task => task.parentId === b).length, 3);
  assert.equal(after.find(task => task.id === child).parentId, card);
  const moved = after.find(task => task.id === card);
  assert.equal(moved.taskKey, before.taskKey);
  assert.equal(moved.status, before.status);
  assert.deepEqual(moved.assigneeIds, [ownerId]);
  const detail = await owner.call('GET', `tasks/${card}`);
  assert.equal(detail.comments[0].body, 'ประวัติเดิม');
  assert.ok(detail.history.some(event => event.body.includes('จาก “A” ไป “B”')));
});

test('linking existing tasks to cards preserves identity and rejects cycles and stale choices', async t => {
  const client = await fixture(t);
  const owner = client(), outsider = client();
  await owner.register('link-existing-card@example.test');
  await outsider.register('link-existing-card-outsider@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'เชื่อมการ์ด' }, 201);
  const { id: otherProject } = await owner.call('POST', 'projects', { workspaceId, name: 'ต่างโปรเจกต์' }, 201);
  const create = async (title: string, parentId?: string, project = projectId): Promise<string> =>
    (await owner.call('POST', 'tasks', { title, workspaceId, projectId: project, parentId }, 201)).id;
  const root = await create('งานหลัก');
  const targetCard = await create('การ์ดต้นทาง', root);
  const destination = await create('งานย่อยที่เปิดอ่าน', targetCard);
  const origin = await create('งานหลักเดิม');
  const card = await create('การ์ดเดิม', origin);
  const child = await create('งานย่อยของการ์ดเดิม', card);
  const outside = await create('งานจากโปรเจกต์อื่น', undefined, otherProject);
  await owner.call('POST', `tasks/${card}/comments`, { body: 'ข้อมูลเดิมของการ์ด' }, 201);
  const detail = (id: string) => owner.call('GET', `tasks/${id}`);
  const location = async (id: string) => (await owner.state()).tasks.find(task => task.id === id).parentId;
  const link = async (id: string, parentId: string, expectedParentId: string | null, status = 200) =>
    owner.call('PATCH', `tasks/${id}/parent`, { version: (await detail(id)).version, parentId, expectedParentId }, status);
  const { taskKey, version } = await detail(card);
  await outsider.call('PATCH', `tasks/${card}/parent`, { version, parentId: destination, expectedParentId: origin }, 404);
  await link(outside, destination, null, 400);
  await link(card, destination, root, 409);
  await link(card, destination, origin);
  assert.equal(await location(card), destination);
  assert.equal(await location(child), card);
  assert.equal((await detail(card)).taskKey, taskKey);
  assert.equal((await detail(card)).comments[0].body, 'ข้อมูลเดิมของการ์ด');
  assert.equal((await link(root, card, null, 400)).code, 'task_parent_cycle');
  assert.equal((await link(card, child, destination, 400)).code, 'task_parent_cycle');
  await link(card, targetCard, destination, 400);
  await link(root, child, null, 400);

  const dependent = await create('งานที่ต้องรออีกงาน');
  await rows(owner.store, 'tasks').updateOne({ _id: dependent }, { $set: { dependencyIds: [origin] } });
  await link(origin, targetCard, null, 409);
  await link(dependent, targetCard, null, 409);
  const independent = await create('การ์ดหลักที่ไม่มีเงื่อนไขลำดับ');
  await rows(owner.store, 'tasks').updateOne({ _id: independent }, { $unset: { parentId: '' } });
  await link(independent, targetCard, null);
  assert.equal(await location(independent), targetCard);

  const first = await create('ทดสอบพร้อมกันหนึ่ง');
  const second = await create('ทดสอบพร้อมกันสอง');
  const firstCard = await create('การ์ดหนึ่ง', first), secondCard = await create('การ์ดสอง', second);
  const [firstBefore, secondBefore] = await Promise.all([detail(first), detail(second)]);
  const requests = await Promise.all([
    owner.request('PATCH', `tasks/${first}/parent`, { version: firstBefore.version, parentId: secondCard, expectedParentId: null }),
    owner.request('PATCH', `tasks/${second}/parent`, { version: secondBefore.version, parentId: firstCard, expectedParentId: null }),
  ]);
  const statuses = requests.map(response => response.status).sort();
  assert.equal(statuses[0], 200);
  assert.ok([400, 409].includes(statuses[1]));
  assert.ok(await location(first) === null || await location(second) === null);
});

test('root task project move requires the reviewed source and preserves unrelated edits and the board', async t => {
  const client = await fixture(t);
  const owner = client(), peer = client(), outsider = client();
  const { id: ownerId } = await owner.register('root-project-move-owner@example.test');
  const { id: peerId } = await peer.register('root-project-move-peer@example.test');
  await outsider.register('root-project-move-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมย้ายงานหลัก' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await peer.call('POST', 'join', { token });
  const currentName = 'โปรเจกต์ต้นทาง', destinationName = 'โปรเจกต์ที่จัดการได้';
  const { id: source } = await peer.call('POST', 'projects', { workspaceId, name: currentName }, 201);
  const { id: destination } = await peer.call('POST', 'projects', { workspaceId, name: destinationName }, 201);
  const { id: restricted } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่เจ้าของทีมจัดการ' }, 201);
  const { id: otherWorkspace } = (await owner.state()).workspaces.find(space => space.type === 'personal');
  await owner.call('POST', 'projects', { workspaceId: otherWorkspace, name: 'โปรเจกต์ต่างพื้นที่' }, 201);
  const title = 'งานหลักก่อนย้าย';
  const { id: root } = await peer.call('POST', 'tasks', { workspaceId, projectId: source, title }, 201);
  const path = `tasks/${root}`;
  await peer.call('PATCH', `${path}/board`, { action: 'add', title: 'คอลัมน์งานหลัก' });
  const taskRows = rows(owner.store, 'tasks');
  const rootRow = () => taskRows.findOne({ _id: root });
  const [column] = (await rootRow()).board.columns;
  const { id: child } = await peer.call('POST', 'tasks', { parentId: root, title: 'การ์ดในคอลัมน์', boardColumn: column.id }, 201);
  const { id: grandchild } = await peer.call('POST', 'tasks', { parentId: child, title: 'งานย่อยต่อเนื่อง' }, 201);
  const reviewPath = `${path}/project-move?expectedWorkspaceId=${workspaceId}`;
  const intended = (projectId: string | null, expectedProjectId: string | null, expectedWorkspaceId = workspaceId) => ({
    projectId, expectedProjectMove: { workspaceId: expectedWorkspaceId, projectId: expectedProjectId },
  });
  async function bound(actor: typeof owner, accountId: string, method: string, route: string, body?: object, status = 200) {
    const response = await actor.request(method, route, body, { [expectedAccountHeader]: accountId });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(result)}`);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return result;
  }
  const initial = await rootRow();
  const workspaces = rows(owner.store, 'workspaces');
  const readRevision = async () => (await workspaces.findOne({ _id: workspaceId })).mutationVersion;
  const beforeRead = await readRevision();
  assert.deepEqual(await bound(peer, peerId, 'GET', reviewPath), {
    accountId: peerId, workspaceId, title, projectId: source, projectName: currentName,
    destinations: [{ id: source, name: currentName }, { id: destination, name: destinationName }]
  });
  assert.equal(await readRevision(), beforeRead);
  await outsider.call('GET', reviewPath, undefined, 404);
  await owner.call('GET', `tasks/${child}/project-move`, undefined, 404);
  assert.equal((await bound(owner, ownerId, 'GET', `${path}/project-move?expectedWorkspaceId=${otherWorkspace}`, undefined, 409)).code,
    taskProjectMoveScopeChangedCode);

  await bound(peer, peerId, 'PATCH', path, { projectId: destination }, 400);
  await bound(peer, peerId, 'PATCH', path, { ...intended(destination, source), title: 'เกินขอบเขตคำขอย้าย' }, 400);
  await bound(peer, peerId, 'PATCH', path, intended(restricted, source), 403);
  assert.equal((await bound(owner, ownerId, 'PATCH', path, intended(destination, source, otherWorkspace), 409)).code,
    taskProjectMoveScopeChangedCode);
  const latestTitle = 'ชื่อที่เพื่อนแก้ระหว่างเปิดหน้าต่าง';
  await owner.call('PATCH', path, { version: initial.version, title: latestTitle, description: 'รายละเอียดจากเพื่อน' });
  const confirmedMove = intended(destination, source);
  assert.deepEqual(await bound(peer, peerId, 'PATCH', path, confirmedMove), { ok: true });
  const moved = await rootRow();
  assert.deepEqual([moved.title, moved.description, moved.projectId, moved.board.columns[0].id],
    [latestTitle, 'รายละเอียดจากเพื่อน', destination, column.id]);
  const descendantRows = await Promise.all([child, grandchild].map(id => taskRows.findOne({ _id: id })));
  assert.deepEqual(descendantRows.map(task => [task.projectId, task.parentId]), [[destination, root], [destination, child]]);
  assert.equal(descendantRows[0].boardPlacement.column, column.id);

  assert.deepEqual(await bound(peer, peerId, 'PATCH', path, confirmedMove), { ok: true });
  assert.equal((await rootRow()).version, moved.version);
  assert.equal((await bound(owner, ownerId, 'PATCH', path, intended(restricted, source), 409)).code, taskProjectMoveSourceChangedCode);
  assert.equal((await rootRow()).projectId, destination);
  assert.equal((await bound(peer, peerId, 'GET', reviewPath)).projectName, destinationName);
  await bound(owner, ownerId, 'PATCH', path, intended(restricted, destination));
  await bound(peer, peerId, 'PATCH', path, intended(restricted, destination), 403);
  const beforeLegacy = await rootRow();
  assert.deepEqual(await owner.call('PATCH', path, { version: beforeLegacy.version, projectId: null }), { ok: true });
  assert.equal((await bound(owner, ownerId, 'GET', reviewPath)).projectId, null);
  assert.ok((await taskRows.find({ _id: { $in: [root, child, grandchild] } }).toArray()).every(task => task.projectId === null));
});

test('sequential projects block start paths, reject cycles and wait for every configured predecessor', async t => {
  const client = await fixture(t);
  const owner = client(), member = client();
  const { id: ownerId } = await owner.register('sequence-owner@example.test');
  await member.register('sequence-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมลำดับงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โครงการลำดับงาน' }, 201);
  const create = (title: string, parentId?: string) => owner.call('POST', 'tasks', { title, workspaceId, projectId, parentId, assigneeIds: [ownerId] }, 201);
  const { id: a } = await create('A'), { id: b } = await create('B'), { id: c } = await create('C');
  const { id: card } = await create('การ์ดของ B', b);
  const { id: neighbor } = await create('อีกการ์ดของ B', b);
  const sequence = `projects/${projectId}/sequence`;
  const set = (taskId: string, dependencyIds: string[], expected = 200) =>
    owner.call('PATCH', sequence, { executionMode: 'sequential', taskId, dependencyIds }, expected);
  const get = async (id: string) => (await owner.call('GET', `state?projectId=${projectId}&view=summary`)).tasks.find(task => task.id === id);
  const setStatus = async (id: string, status: string, expected = 200) =>
    owner.call('PATCH', `tasks/${id}/board-status`, { status, version: (await get(id)).version, confirmResponsibility: true }, expected);
  const place = async (columnId: string, sourceColumnId: string, expected = 200) =>
    owner.call('PATCH', `tasks/${b}/board`, { action: 'place', taskId: card, columnId, sourceColumnId, confirmResponsibility: true }, expected);
  await member.call('PATCH', sequence, { executionMode: 'sequential' }, 403);
  await set(b, [a]);
  await set(c, [a, b]);
  await set(a, [c], 409);
  await set(b, [card], 400);
  assert.deepEqual((await get(b)).waitingFor, [{ id: a, title: 'A' }]);
  await Promise.all([setStatus(b, 'doing', 409), setStatus(c, 'doing', 409)]);
  await place('doing', 'todo', 409);
  const quickDraft = {
    workspaceId, projectId, parentId: b, title: 'งานด่วนที่ยังเริ่มไม่ได้', requestId: randomUUID().replaceAll('-', ''),
    quickCreateAt: Date.now()
  };
  for (const boardColumn of ['doing', 'done']) {
    const response = await owner.request('POST', 'tasks', { ...quickDraft, boardColumn }, { [expectedAccountHeader]: ownerId });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /รอให้งานก่อนหน้าเสร็จก่อน/);
  }
  assert.equal((await get(card)).status, 'todo');
  await owner.call('PATCH', `tasks/${b}/board`, {
    action: 'place', taskId: card, anchorId: neighbor, after: true, columnId: 'todo', sourceColumnId: 'todo',
  });
  assert.equal((await get(card)).boardPlacement.rank, (await get(neighbor)).boardPlacement.rank + 1);
  assert.equal((await get(card)).status, 'todo');
  assert.deepEqual((await get(b)).waitingFor, [{ id: a, title: 'A' }]);

  await setStatus(a, 'doing');
  await setStatus(a, 'done');
  await place('doing', 'todo');
  assert.equal((await get(card)).status, 'doing');
  await setStatus(b, 'doing');
  assert.equal((await get(b)).status, 'doing');
  await setStatus(c, 'doing', 409);
  assert.deepEqual((await get(c)).waitingFor, [{ id: b, title: 'B' }]);
  await place('done', 'doing');
  assert.equal((await get(card)).status, 'done');
  const { id: subtask } = await create('งานย่อยของ B', neighbor);
  const blockedBySubtasks = await setStatus(b, 'done', 409);
  assert.equal(blockedBySubtasks.code, 'unfinished_subtasks');
  await setStatus(subtask, 'done');
  assert.equal((await get(neighbor)).status, 'done');
  await setStatus(b, 'done');
  assert.equal((await get(b)).status, 'done');
  assert.equal((await get(c)).waitingFor, undefined);
  await setStatus(c, 'doing');
  assert.equal((await get(c)).status, 'doing');
  await setStatus(a, 'todo');
  await setStatus(c, 'todo');
  await owner.call('PATCH', sequence, { executionMode: 'parallel' });
  assert.equal((await get(c)).waitingFor, undefined);
  await setStatus(c, 'doing');
  assert.equal((await get(c)).status, 'doing');

  await setStatus(c, 'todo');
  await setStatus(b, 'todo');
  await set(c, [a, b]);
  await owner.call('DELETE', `tasks/${a}`, { version: (await get(a)).version });
  assert.deepEqual((await get(c)).waitingFor, [{ id: a, title: 'งานที่ไม่อยู่ในโปรเจกต์' }, { id: b, title: 'B' }]);
  await set(c, [a, b]);
  await setStatus(c, 'doing', 409);
  const trashed = (await owner.call('GET', 'state')).trash.find(task => task.id === a);
  await owner.call('POST', `tasks/${a}/restore`, { version: trashed.version });
  assert.deepEqual((await get(c)).waitingFor, [{ id: a, title: 'A' }, { id: b, title: 'B' }]);
  const { id: otherProject } = await owner.call('POST', 'projects', { workspaceId, name: 'ปลายทาง' }, 201);
  await owner.call('PATCH', `tasks/${a}`, { projectId: otherProject, version: (await get(a)).version });
  await set(c, [b]);
  await set(c, [a, b], 400);
  assert.deepEqual((await get(c)).waitingFor, [{ id: b, title: 'B' }]);
  await setStatus(c, 'doing', 409);
});

test('separate work teams can work in parallel and reorder cards without releasing a shared successor', async t => {
  const client = await fixture(t);
  const owner = client(), alice = client(), bob = client();
  const { id: ownerId } = await owner.register('parallel-owner@example.test');
  const { id: aliceId } = await alice.register('parallel-alice@example.test');
  const { id: bobId } = await bob.register('parallel-bob@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบงานคู่ขนาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await Promise.all([alice.call('POST', 'join', { token }), bob.call('POST', 'join', { token })]);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'งานคู่ขนานและงานส่งต่อ' }, 201);
  const create = (actor: typeof owner, title: string, assigneeId: string, parentId?: string) =>
    actor.call('POST', 'tasks', { workspaceId, projectId, title, parentId, assigneeIds: [assigneeId] }, 201);
  const { id: a } = await create(owner, 'A', ownerId);
  const { id: b } = await create(owner, 'B', ownerId);
  const { id: c } = await create(owner, 'C', ownerId);
  const read = async (actor: typeof owner, id: string) => (await actor.state()).tasks.find(task => task.id === id);
  const moveWork = async (id: string, status: string, expected = 200) => owner.call('PATCH', `tasks/${id}/board-status`, {
    status, version: (await read(owner, id)).version, confirmResponsibility: false,
  }, expected);

  await moveWork(c, 'doing');
  await moveWork(c, 'todo');
  await owner.call('PATCH', `projects/${projectId}/sequence`, { executionMode: 'sequential', taskId: c, dependencyIds: [a, b] });
  for (const [taskId, userId] of [[a, aliceId], [b, bobId]]) {
    const path = `tasks/${taskId}/work-access`;
    const { revision } = await owner.call('GET', path);
    await owner.call('PATCH', path, { revision, memberIds: [userId] });
  }
  const { id: cardA } = await create(alice, 'การ์ดของ A', aliceId, a);
  const { id: cardB } = await create(bob, 'การ์ดของ B', bobId, b);
  const { id: nextB } = await create(bob, 'การ์ดอีกใบของ B', bobId, b);
  const place = (actor: typeof owner, parentId: string, taskId: string, sourceColumnId: string, columnId: string, expected = 200) =>
    actor.call('PATCH', `tasks/${parentId}/board`, { action: 'place', taskId, sourceColumnId, columnId }, expected);

  await moveWork(c, 'doing', 409);
  await place(alice, b, cardB, 'todo', 'doing', 404);
  await place(bob, a, cardA, 'todo', 'doing', 404);
  await Promise.all([place(alice, a, cardA, 'todo', 'doing'), place(bob, b, cardB, 'todo', 'doing')]);
  await place(bob, b, nextB, 'todo', 'doing');
  await bob.call('PATCH', `tasks/${b}/board`, {
    action: 'place', taskId: nextB, anchorId: cardB, after: false, sourceColumnId: 'doing', columnId: 'doing',
  });
  const freshB = (await bob.state()).tasks;
  assert.ok(freshB.find(task => task.id === nextB).boardPlacement.rank < freshB.find(task => task.id === cardB).boardPlacement.rank);
  assert.deepEqual(freshB.find(task => task.id === cardB).assigneeIds, [bobId]);
  assert.deepEqual((await read(alice, cardA)).assigneeIds, [aliceId]);
  await moveWork(c, 'doing', 409);

  await place(alice, a, cardA, 'doing', 'done');
  await moveWork(a, 'done');
  await moveWork(c, 'doing', 409);
  await Promise.all([place(bob, b, cardB, 'doing', 'done'), place(bob, b, nextB, 'doing', 'done')]);
  await moveWork(b, 'done');
  await moveWork(c, 'doing');
  assert.equal((await read(owner, c)).status, 'doing');
});

test('sequence edits merge independent changes and keep current permission and cycle checks', async t => {
  const client = await fixture(t);
  const owner = client(), manager = client(), member = client();
  await owner.register('sequence-edit-owner@example.test');
  const { id: managerId } = await manager.register('sequence-edit-manager@example.test');
  await member.register('sequence-edit-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมแก้ลำดับพร้อมกัน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await manager.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  await rows(owner.store, 'members').updateOne({ workspaceId, userId: managerId }, { $set: { role: 'manager' } });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'แก้ลำดับร่วมกัน' }, 201);
  const create = (title: string) => owner.call('POST', 'tasks', { title, workspaceId, projectId }, 201);
  const [{ id: a }, { id: b }, { id: c }, { id: target }, { id: untouched }] = await Promise.all(['A', 'B', 'C', 'งานปลายทาง', 'ยังไม่มีเงื่อนไข'].map(create));
  const path = `projects/${projectId}/sequence`;
  const edit = (taskId: string, add: string[], remove: string[] = []) => ({ taskId, dependencyChanges: { add, remove } });
  const state = async () => owner.call('GET', `state?projectId=${projectId}&view=summary`);
  const current = async () => {
    const snapshot = await state();
    return {
      mode: snapshot.projects.find(project => project.id === projectId).executionMode,
      dependencies: snapshot.tasks.find(task => task.id === target).dependencyIds
    };
  };
  await member.call('PATCH', path, edit(target, [a]), 403);
  await Promise.all([
    owner.call('PATCH', path, { executionMode: 'sequential', ...edit(target, [a]) }),
    manager.call('PATCH', path, edit(target, [b])),
  ]);
  const merged = await current();
  assert.equal(merged.mode, 'sequential');
  assert.deepEqual([...merged.dependencies].sort(), [a, b].sort());
  await Promise.all([
    owner.call('PATCH', path, edit(target, [c])),
    manager.call('PATCH', path, edit(target, [], [a])),
  ]);
  const history = async () => (await owner.call('GET', `projects/${projectId}/audit?action=sequence`)).events;
  const beforeRetry = await history();
  await owner.call('PATCH', path, edit(target, [c]));
  await manager.call('PATCH', path, edit(target, [], [a]));
  assert.deepEqual(await history(), beforeRetry);
  assert.deepEqual((await current()).dependencies, [b, c]);

  await owner.call('PATCH', path, { executionMode: 'parallel', ...edit(b, [target]) }, 409);
  assert.equal((await current()).mode, 'sequential');
  assert.deepEqual(await history(), beforeRetry);
  await owner.call('PATCH', path, edit(target, [b], [b]), 400);
  await owner.call('PATCH', path, { ...edit(target, [a]), dependencyIds: [] }, 400);

  const access = `tasks/${b}/work-access`;
  const { revision } = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision, memberIds: [] });
  const hiddenRemoval = await manager.call('PATCH', path, edit(target, [], [b]), 409);
  assert.doesNotMatch(JSON.stringify(hiddenRemoval), new RegExp(b));
  await manager.call('PATCH', path, edit(a, [b]), 409);
  assert.deepEqual((await current()).dependencies, [b, c]);
  await manager.call('PATCH', path, edit(target, [a]));
  assert.deepEqual((await current()).dependencies, [b, c, a]);

  const opposing = await Promise.all([
    owner.request('PATCH', path, edit(a, [c])),
    manager.request('PATCH', path, edit(c, [a])),
  ]);
  assert.deepEqual(opposing.map(response => response.status).sort(), [200, 409]);
  const latest = await state();
  await owner.call('DELETE', `tasks/${c}`, { version: latest.tasks.find(task => task.id === c).version });
  await manager.call('PATCH', path, edit(untouched, [c]), 409);
  await owner.call('PATCH', path, edit(target, [], [c]));
  assert.deepEqual((await current()).dependencies, [b, a]);
});

test('restricted work keeps its project audit scope across moves and legacy unscoped records', async t => {
  const client = await fixture(t);
  const owner = client(), teammate = client();
  await owner.register('audit-work-owner@example.test');
  const { id: teammateId } = await teammate.register('audit-work-teammate@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบประวัติข้ามโปรเจกต์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await teammate.call('POST', 'join', { token });
  const makeProject = (name: string) => teammate.call('POST', 'projects', { workspaceId, name }, 201);
  const { id: source } = await makeProject('ต้นทาง');
  const { id: destination } = await makeProject('ปลายทาง');
  const create = (projectId: string, title: string, parentId?: string) => owner.call('POST', 'tasks', { workspaceId, projectId, title, parentId }, 201);
  const { id: root } = await create(source, 'ทดสอบงานจำกัดสิทธิ์');
  const { id: card } = await create(source, 'ทดสอบการ์ดในงานจำกัด', root);
  const { id: common } = await create(source, 'งานที่ทีมยังมองเห็น');
  const { id: openRoot } = await create(destination, 'งานทั่วไปปลายทาง');
  const audit = (who: typeof owner, projectId: string) => who.call('GET', `projects/${projectId}/audit?options=1`);
  const version = async (id: string) => (await owner.call('GET', `tasks/${id}`)).version;
  await owner.call('PATCH', `projects/${source}/sequence`, { executionMode: 'sequential', taskId: common, dependencyIds: [root] });
  await owner.call('PATCH', `tasks/${root}`, { version: await version(root), projectId: destination });
  const access = `tasks/${root}/work-access`;
  const { revision } = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision, memberIds: [teammateId] });

  const oldEvents = rows(owner.store, 'project_audit');
  const oldCard = { projectId: source, entityId: card, action: 'create' };
  assert.equal((await oldEvents.findOne(oldCard))?.workRootId, root);
  const ownerSource = await audit(owner, source);
  assert.ok(ownerSource.events.some(event => event.entityId === card));
  const permitted = await audit(teammate, destination);
  assert.ok(permitted.events.some(event => event.entityId === root));
  assert.ok(permitted.options.items.some(item => item.id === root));
  const initial = await audit(teammate, source);
  assert.ok(initial.events.some(event => event.entityId === common));
  assert.ok(!initial.events.some(event => event.entityId === card || event.entityId === root));
  assert.ok(!initial.options.items.some(item => item.id === card || item.id === root));
  assert.deepEqual(initial.events.find(event => event.entityId === common && event.action === 'sequence').after.dependencyIds, []);

  // Preserve the behavior for audit rows written by older versions before restrictions were attached to prior projects.
  await oldEvents.updateOne(oldCard, { $unset: { workRootId: '' } });
  const legacy = await audit(teammate, source);
  assert.ok(!legacy.events.some(event => event.entityId === card));
  assert.ok(!legacy.options.items.some(item => item.id === card));
  const { revision: current } = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision: current, memberIds: [] });
  const revoked = await audit(teammate, destination);
  assert.ok(!revoked.events.some(event => event.entityId === root));

  await oldEvents.updateOne(oldCard, { $unset: { workRootId: '' } });
  await owner.call('PATCH', `tasks/${card}/parent`, { version: await version(card), parentId: openRoot });
  assert.equal((await oldEvents.findOne(oldCard))?.workRootId, root);
  assert.ok(!(await audit(teammate, source)).events.some(event => event.entityId === card));
  await owner.call('PATCH', `tasks/${card}`, { version: await version(card), title: 'การ์ดที่เปิดให้ดูแล้ว' });
  const opened = (await audit(teammate, destination)).events.filter(event => event.entityId === card);
  assert.deepEqual(opened.map(event => event.action), ['update']);
});

test('owners review and activate work access, delegate descendants, and revoke data across board, direct links, sharing and history', async t => {
  const client = await fixture(t);
  const owner = client(), manager = client(), alice = client(), bob = client(), guest = client();
  const { id: ownerId } = await owner.register('scope-owner@example.test');
  const { id: managerId } = await manager.register('scope-manager@example.test');
  const { id: aliceId } = await alice.register('scope-alice@example.test');
  const { id: bobId } = await bob.register('scope-bob@example.test');
  const guestEmail = 'scope-guest@example.test';
  const { id: guestId } = await guest.register(guestEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมสิทธิ์เฉพาะงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const account of [manager, alice, bob]) await account.call('POST', 'join', { token });
  await rows(owner.store, 'members').updateOne({ workspaceId, userId: managerId }, { $set: { role: 'manager' } });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์สิทธิ์เฉพาะงาน' }, 201);
  const create = (actor: typeof owner, title: string, parentId?: string, assigneeIds: string[] = []) =>
    actor.call('POST', 'tasks', { title, workspaceId, projectId, parentId, assigneeIds }, 201);
  const { id: a } = await create(owner, 'งาน A'), { id: b } = await create(owner, 'งานส่วนตัว B');
  const { id: card } = await create(owner, 'การ์ดลับ A', a, [managerId]);
  await manager.acceptCollaboration(card, 'responsible');
  const { id: child } = await create(owner, 'ลูกลับ A', card);
  const { id: bCard } = await create(owner, 'การ์ดลับ B', b);
  const { id: legacy } = await create(owner, 'งานเดิม');
  const guestInvite = await owner.call('POST', 'collaboration/invitations', { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: guestEmail });
  await guest.call('PATCH', `collaboration/invitations/${guestInvite.id}`, { action: 'accept' });
  assert.equal((await guest.call('GET', `tasks/${card}`)).version > 0, true);
  const access = (id: string) => `tasks/${id}/work-access`;
  const version = async (actor: typeof owner, id: string) => (await actor.state()).tasks.find(task => task.id === id).version;
  const activate = async (id: string, memberIds: string[]) => {
    const review = await owner.call('GET', access(id));
    return owner.call('PATCH', access(id), { revision: review.revision, memberIds });
  };
  const initial = await owner.call('GET', access(a));
  assert.equal(initial.restricted, false);
  assert.ok(initial.suggestedIds.includes(managerId));
  assert.deepEqual(initial.existingAssigneeIds, [managerId]);
  assert.deepEqual(initial.ownerIds, [ownerId]);
  assert.ok(initial.legacyShares >= 1);
  await manager.call('PATCH', access(a), { revision: initial.revision, memberIds: [managerId] }, 403);
  await alice.call('PATCH', access(a), { revision: initial.revision, memberIds: [aliceId] }, 403);
  await owner.call('PATCH', access(a), { revision: initial.revision, memberIds: [guestId] }, 400);
  await owner.call('PATCH', access(a), { revision: 'old-review', memberIds: [aliceId] }, 409);
  const scoped = await owner.call('PATCH', access(a), { revision: initial.revision, memberIds: [aliceId, bobId] });
  await activate(b, [bobId]);
  assert.equal(scoped.restricted, true);
  assert.equal((await owner.state()).tasks.find(task => task.id === card).assigneeIds.length, 0);
  await manager.call('GET', `tasks/${a}`, undefined, 404);
  await manager.call('GET', `tasks/${legacy}`);
  await manager.call('GET', `tasks/${card}`, undefined, 404);
  assert.doesNotMatch(JSON.stringify(await manager.call('GET', 'notifications')), /การ์ดลับ A/);
  assert.doesNotMatch(JSON.stringify(await manager.call('GET', 'collaboration/invitations')), /การ์ดลับ A/);
  await guest.call('GET', `tasks/${child}`, undefined, 404);
  assert.doesNotMatch(JSON.stringify(await guest.call('GET', 'collaboration/invitations')), /การ์ดลับ A/);
  await guest.call('GET', `tasks/${legacy}`);
  await owner.call('GET', `tasks/${card}/shares`, undefined, 404);
  await owner.call('POST', `projects/${projectId}/publication/preview`, { title: 'รายการทดสอบ', summary: '', includeStatus: false, taskIds: [card] }, 409);
  await alice.call('GET', `tasks/${bCard}`, undefined, 404);
  await alice.call('PATCH', `tasks/${bCard}`, { version: 1, title: 'หลุดขอบเขต' }, 404);
  await alice.call('PATCH', `tasks/${a}`, { version: await version(alice, a), title: 'เปลี่ยนงานหลัก' }, 403);
  await alice.call('DELETE', `tasks/${a}`, { version: await version(alice, a) }, 403);
  await alice.call('POST', 'collaboration/invitations', { scopeType: 'task', scopeId: card, role: 'helper', identifier: 'scope-manager@example.test' }, 404);
  await alice.call('PATCH', `tasks/${card}/parent`, { parentId: b, version: await version(alice, card) }, 403);
  const { id: newCard } = await create(alice, 'การ์ดจัดการเอง', a, [bobId]);
  let current = await version(alice, newCard);
  const outsideWork = await alice.call('PATCH', `tasks/${newCard}`, { version: current, assigneeIds: [managerId] }, 400);
  assert.equal(outsideWork.code, 'task_assignee_ineligible');
  const outsideWorkspace = await alice.call('PATCH', `tasks/${newCard}`, { version: current, assigneeIds: [guestId] }, 400);
  assert.equal(outsideWorkspace.code, 'task_assignee_ineligible');
  await alice.call('PATCH', `tasks/${newCard}/contributors`, { version: current, action: 'set', userId: guestId, responsibility: 'นอกทีม' }, 400);
  await alice.call('PATCH', `tasks/${newCard}/contributors`, { version: current, action: 'set', userId: aliceId, responsibility: 'ทดสอบและส่งผล' });
  const [contribution] = (await bob.call('GET', `tasks/${newCard}`)).workContributions;
  assert.equal(contribution.userId, aliceId);
  assert.equal(contribution.responsibility, 'ทดสอบและส่งผล');
  assert.ok(contribution.revision);
  assert.deepEqual((await alice.state()).tasks.find(task => task.id === newCard).assigneeIds, [bobId]);
  const cardSummary = (await bob.state()).tasks.find(task => task.id === newCard);
  assert.deepEqual(cardSummary.workParticipantIds, [aliceId]);
  assert.equal(cardSummary.workContributions, undefined);
  current = await version(alice, newCard);
  await alice.call('PATCH', `tasks/${newCard}`, { version: current, title: 'การ์ดที่แก้แล้ว' });
  await alice.call('PATCH', `tasks/${a}/board`, { action: 'place', taskId: newCard, sourceColumnId: 'todo', columnId: 'doing', confirmResponsibility: true });
  const files = new FormData();
  files.append('files', new File(['ข้อมูลภายในขอบเขต'], 'work-note.txt', { type: 'text/plain' }));
  const upload = await alice.request('POST', `tasks/${newCard}/files`, files);
  assert.equal(upload.status, 201);
  const file = (await alice.call('GET', `tasks/${newCard}`)).attachments[0];
  assert.equal((await alice.request('GET', file.url.replace('/api/', ''))).status, 200);
  assert.equal((await manager.request('GET', file.url.replace('/api/', ''))).status, 404);
  const { id: temporary } = await create(alice, 'งานย่อยลบได้', newCard);
  await alice.call('DELETE', `tasks/${temporary}`, { version: await version(alice, temporary) });
  assert.ok((await alice.state()).trash.some(task => task.id === temporary));

  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: aliceId });
  await alice.acceptCollaboration(projectId, 'member');
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: aliceId } });
  const audit = `projects/${projectId}/audit`;
  assert.match(JSON.stringify(await alice.call('GET', audit)), /การ์ดที่แก้แล้ว/);
  assert.doesNotMatch(JSON.stringify(await alice.call('GET', audit)), /งานส่วนตัว B|การ์ดลับ B/);
  const statePath = `state?projectId=${projectId}&view=summary`;
  const eTag = (await alice.request('GET', statePath)).headers.get('etag');
  await owner.call('PATCH', access(a), { revision: scoped.revision, memberIds: [bobId] });
  const fresh = await alice.request('GET', statePath, undefined, { 'If-None-Match': eTag });
  assert.equal(fresh.status, 200);
  assert.ok((await fresh.json()).tasks.every(task => ![a, card, newCard, child].includes(task.id)));
  await alice.call('GET', `tasks/${newCard}`, undefined, 404);
  assert.equal((await alice.request('GET', file.url.replace('/api/', ''))).status, 404);
  assert.doesNotMatch(JSON.stringify(await alice.call('GET', audit)), /งาน A|การ์ดลับ A|การ์ดที่แก้แล้ว/);
  assert.deepEqual((await bob.call('GET', `tasks/${newCard}`)).workContributions, []);
  assert.deepEqual((await bob.state()).tasks.find(task => task.id === newCard).assigneeIds, [bobId]);
  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: bobId });
  await bob.call('POST', 'join', { token });
  await bob.call('GET', `tasks/${newCard}`, undefined, 404);
});

test('work access review gets the current team roster and rejects decisions based on a changed roster', async t => {
  const client = await fixture(t);
  const owner = client(), departed = client(), newcomer = client();
  const { id: ownerId } = await owner.register('work-roster-owner@example.test');
  const { id: departedId } = await departed.register('work-roster-departed@example.test');
  const { id: newcomerId } = await newcomer.register('work-roster-newcomer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบรายชื่อ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await departed.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'ทดสอบสมาชิกงาน' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่จำกัดสิทธิ์' }, 201);
  const path = `tasks/${taskId}/work-access`;
  const initial = await owner.call('GET', path);
  assert.deepEqual(initial.people.map(person => person.id).sort(), [ownerId, departedId].sort());
  const active = await owner.call('PATCH', path, { revision: initial.revision, memberIds: [] });
  assert.equal((await owner.call('GET', path)).revision, active.revision);
  await departed.call('POST', `workspaces/${workspaceId}/leave`, {});
  await newcomer.call('POST', 'join', { token });
  await owner.call('PATCH', path, { revision: active.revision, memberIds: [departedId] }, 409);
  const latest = await owner.call('GET', path);
  assert.deepEqual(latest.people.map(person => person.id).sort(), [ownerId, newcomerId].sort());
  assert.deepEqual(latest.memberIds, []);
  assert.notEqual(latest.revision, active.revision);
  await owner.call('PATCH', path, { revision: latest.revision, memberIds: [departedId] }, 400);
  await newcomer.call('GET', path, undefined, 403);
  const granted = await owner.call('PATCH', path, { revision: latest.revision, memberIds: [newcomerId] });
  assert.deepEqual(granted.memberIds, [newcomerId]);
  assert.equal((await owner.call('GET', path)).revision, granted.revision);
  await newcomer.call('GET', `tasks/${taskId}`);
  await departed.call('GET', `tasks/${taskId}`, undefined, 404);
});

test('work contributor edits compare one contribution and preserve other updates', async t => {
  const client = await fixture(t);
  const owner = client(), peer = client(), helper = client();
  const { id: ownerId } = await owner.register('contribution-owner@example.test');
  const { id: peerId } = await peer.register('contribution-peer@example.test');
  const { id: helperId } = await helper.register('contribution-helper@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบผู้ร่วมงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const member of [peer, helper]) await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ผู้ร่วมงาน' }, 201);
  await rows(owner.store, 'users').updateOne({ _id: ownerId }, { $set: { name: 'เจ้าของงาน' } });
  await rows(owner.store, 'users').updateOne({ _id: peerId }, { $set: { name: 'ผู้ร่วมงานตัวอย่าง' } });
  for (const [member, userId] of [[peer, peerId], [helper, helperId]] as const) {
    await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId });
    await member.acceptCollaboration(projectId, 'member');
  }
  const { id: rootId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: rootId, title: 'การ์ด' }, 201);
  const access = `tasks/${rootId}/work-access`;
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [peerId, helperId] });
  const task = `tasks/${taskId}`;
  const endpoint = `${task}/contributors`;
  // Older cards can contain contributions created before per-person revisions.
  const legacy = { userId: peerId, responsibility: 'หน้าที่เดิม' };
  await rows(owner.store, 'tasks').updateOne({ _id: taskId }, { $set: { workContributions: [legacy] } });
  const base = await owner.call('GET', task);
  await owner.call('PATCH', task, { title: 'ชื่อใหม่', version: base.version });
  const ownEdit = { action: 'set', userId: peerId, responsibility: 'หน้าที่ใหม่', expectedContribution: workContributionRevision(legacy) };
  const helperEdit = { action: 'set', userId: helperId, responsibility: 'ตรวจผล', expectedContribution: null };
  await Promise.all([owner.call('PATCH', endpoint, ownEdit), peer.call('PATCH', endpoint, helperEdit)]);
  const afterBoth = await owner.call('GET', task);
  assert.equal((await rows(owner.store, 'tasks').findOne({ _id: taskId })).title, 'ชื่อใหม่');
  assert.deepEqual(afterBoth.workContributions.map(({ userId, responsibility }) => [userId, responsibility]).sort(),
    [[peerId, 'หน้าที่ใหม่'], [helperId, 'ตรวจผล']].sort());
  const retried = await owner.call('PATCH', endpoint, ownEdit);
  assert.equal(retried.version, afterBoth.version);
  const first = afterBoth.workContributions.find(item => item.userId === peerId);
  const removal = { action: 'remove', userId: peerId, expectedContribution: first.revision };
  await peer.call('PATCH', endpoint, { ...ownEdit, expectedContribution: first.revision, responsibility: 'แก้จากอีกหน้าต่าง' });
  assert.equal((await owner.call('PATCH', endpoint, removal, 409)).code, workContributionChangedCode);
  const edited = (await owner.call('GET', task)).workContributions.find(item => item.userId === peerId);
  assert.equal(edited.responsibility, 'แก้จากอีกหน้าต่าง');
  await owner.call('PATCH', endpoint, { ...removal, expectedContribution: edited.revision });
  await owner.call('PATCH', endpoint, { ...ownEdit, expectedContribution: null });
  assert.equal((await owner.call('PATCH', endpoint, removal, 409)).code, workContributionChangedCode);
  const afterAdd = await owner.call('GET', task);
  assert.equal(afterAdd.workContributions.find(item => item.userId === peerId).responsibility, 'หน้าที่ใหม่');
  assert.equal(afterAdd.workContributions.find(item => item.userId === helperId).responsibility, 'ตรวจผล');
  const scopedHistory = afterAdd.history.filter(event => event.contribution);
  const expected = { userId: peerId, personName: 'ผู้ร่วมงานตัวอย่าง', before: 'หน้าที่เดิม', after: 'หน้าที่ใหม่' };
  assert.equal(scopedHistory.length, 5);
  const historyChange = scopedHistory.find(event => event.contribution.before === 'หน้าที่เดิม');
  assert.deepEqual(historyChange.contribution, expected);
  assert.equal(historyChange.authorName, 'เจ้าของงาน');
  assert.deepEqual(scopedHistory[1].contribution, { ...expected, before: 'แก้จากอีกหน้าต่าง', after: null });
  const audit = `projects/${projectId}/audit?entity=card&action=role`;
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: peerId } });
  const scopedAudit = (await peer.call('GET', audit)).events.filter(event => event.contribution);
  assert.equal(scopedAudit.length, 5);
  const auditChange = scopedAudit.find(event => event.contribution.before === 'หน้าที่เดิม');
  assert.deepEqual(auditChange.contribution, expected);
  assert.equal(auditChange.actorName, 'เจ้าของงาน');

  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [peerId] });
  const { id: destination } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลักทั่วไป' }, 201);
  await owner.call('PATCH', task + '/parent', { version: (await owner.call('GET', task)).version, parentId: destination });
  assert.equal((await peer.call('GET', task)).history.filter(event => event.contribution).length, 5);
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: helperId } });
  const ordinaryHistory = (await helper.call('GET', task)).history;
  assert.ok(ordinaryHistory.length > 0);
  assert.ok(ordinaryHistory.every(event => !event.contribution));
  assert.equal((await helper.call('GET', audit)).events.length, 0);

  // An archived reference unavailable in this project remains visible to the owner only.
  const archived = scopedAudit[0].id;
  await rows(owner.store, 'project_audit').updateOne({ _id: archived }, { $set: { workRootId: 'unavailable-fixture-root' } });
  assert.ok((await owner.call('GET', audit)).events.some(event => event.id === archived));
  assert.ok(!(await peer.call('GET', audit)).events.some(event => event.id === archived));
  await peer.call('GET', audit + '&before=' + archived, undefined, 400);
});

test('project history combines actor, item and Thai calendar filters within the current work scope', async t => {
  const client = await fixture(t);
  const owner = client(), viewer = client(), actor = client(), privateActor = client();
  const { id: ownerId } = await owner.register('audit-filter-owner@example.test');
  const { id: viewerId } = await viewer.register('audit-filter-viewer@example.test');
  const { id: actorId } = await actor.register('audit-filter-actor@example.test');
  const { id: privateActorId } = await privateActor.register('audit-filter-private@example.test');
  await rows(owner.store, 'users').updateOne({ _id: privateActorId }, { $set: { name: 'ผู้ทำเฉพาะงานปิด' } });
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมประวัติ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const member of [viewer, actor, privateActor]) await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบตัวกรอง' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: viewerId });
  await viewer.acceptCollaboration(projectId, 'member');
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: viewerId } });
  const { id: workId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานทั่วไป' }, 201);
  const { id: privateId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานเฉพาะทีมย่อย' }, 201);
  const access = `tasks/${privateId}/work-access`;
  const review = await owner.call('GET', access);
  const restricted = await owner.call('PATCH', access, { revision: review.revision, memberIds: [viewerId] });
  const path = `projects/${projectId}/audit`;
  const event = (id: string, seq: number, createdAt: string, by = actorId, item = workId, title = 'งานทั่วไป') => ({
    _id: id, seq, createdAt, projectId, workspaceId, actorId: by, entityId: item, entity: 'work', action: 'update', title, before: {}, after: {},
  });
  await rows(owner.store, 'project_audit').insertMany([
    event('before-thai-day', 1, '2026-02-13T16:59:59.999Z'),
    event('start-thai-day', 2, '2026-02-13T17:00:00.000Z'),
    event('end-thai-day', 3, '2026-02-14T16:59:59.999Z'),
    event('after-thai-day', 4, '2026-02-14T17:00:00.000Z'),
    event('different-actor', 5, '2026-02-14T10:00:00.000Z', ownerId),
    { ...event('system-action', 6, '2026-02-14T10:00:00.001Z'), actorId: null },
    event('old-item', 7, '2026-02-14T11:00:00.000Z', actorId, 'archived-item', 'การ์ดที่ถูกลบแล้ว'),
    { ...event('private-history', 8, '2026-02-14T12:00:00.000Z', privateActorId, privateId, 'งานเฉพาะทีมย่อย'), workRootId: privateId },
  ]);
  const filter = new URLSearchParams({ actor: actorId, item: workId, from: '2026-02-14', to: '2026-02-14', limit: '1', options: '1' });
  const first = await viewer.call('GET', path + '?' + filter);
  assert.deepEqual(first.events.map(row => row.id), ['end-thai-day']);
  assert.equal(first.next, 'end-thai-day');
  filter.set('before', first.next);
  const next = await viewer.call('GET', path + '?' + filter);
  assert.deepEqual(next.events.map(row => row.id), ['start-thai-day']);
  assert.equal(next.next, null);
  assert.equal(first.options.items.find(item => item.id === 'archived-item').title, 'การ์ดที่ถูกลบแล้ว');
  const archivedHistory = await viewer.call('GET', path + '?item=archived-item');
  assert.deepEqual(archivedHistory.events.map(row => row.id), ['old-item']);
  assert.ok(first.options.actors.some(person => person.id === privateActorId));
  assert.ok(first.options.items.some(item => item.id === privateId));
  const systemHistory = await viewer.call('GET', path + '?actor=system&from=2026-02-14&to=2026-02-14');
  assert.deepEqual(systemHistory.events.map(row => row.id), ['system-action']);
  await viewer.call('GET', path + '?from=2026-02-29', undefined, 400);
  await viewer.call('GET', path + '?from=2026-02-15&to=2026-02-14', undefined, 400);
  filter.set('item', 'archived-item');
  assert.equal((await viewer.call('GET', path + '?' + filter, undefined, 400)).code, auditCursorUnavailable);

  await owner.call('PATCH', access, { revision: restricted.revision, memberIds: [] });
  const latest = await viewer.call('GET', path + `?actor=${privateActorId}&item=${privateId}&options=1`);
  assert.deepEqual(latest.events, []);
  assert.ok(!latest.options.actors.some(person => person.id === privateActorId));
  assert.ok(!latest.options.items.some(item => item.id === privateId));
  await viewer.call('GET', path + '?before=private-history&options=1', undefined, 400);
  await actor.call('GET', path + '?options=1', undefined, 404);
});

test('public projects publish only the reviewed snapshot and require the team owner to approve, reject or revoke', async t => {
  const client = await fixture(t);
  const owner = client(), manager = client(), member = client(), outsider = client();
  await owner.register('publish-owner@example.test');
  const { id: managerId } = await manager.register('publish-manager@example.test');
  await member.register('publish-member@example.test');
  await outsider.register('publish-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมเผยแพร่', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await manager.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  await rows(owner.store, 'members').updateOne({ workspaceId, userId: managerId }, { $set: { role: 'manager' } });
  const { id: projectId } = await member.call('POST', 'projects', { workspaceId, name: 'ชื่อโปรเจกต์ภายใน' }, 201);
  const { id: outsideProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'อีกโปรเจกต์ภายใน' }, 201);
  const work = (title: string, project: string) => owner.call('POST', 'tasks', { workspaceId, projectId: project, title, description: 'PRIVATE-DETAIL-938' }, 201);
  const { id: shared } = await work('การ์ดที่เลือก', projectId);
  const { id: unselected } = await work('PRIVATE-UNSELECTED-415', projectId);
  const { id: outside } = await work('PRIVATE-OUTSIDE-790', outsideProjectId);
  await owner.call('POST', `tasks/${shared}/comments`, { body: 'PRIVATE-COMMENT-276' }, 201);
  const path = `projects/${projectId}/publication`;
  const draft = { title: 'ภาพรวม <ภายนอก>', summary: 'สรุปงานที่อนุญาต <script>ตัวอย่าง</script>', includeStatus: true, taskIds: [shared] };
  const preview = () => member.call('POST', `${path}/preview`, draft);
  const key = async () => (await rows(owner.store, 'projects').findOne({ _id: projectId })).publication.key;
  const page = async (id: string, expected: number, method = 'GET') => {
    const response = await fetch(`${owner.origin}/public/projects/${id}`, { method, headers: { 'If-None-Match': '*', 'If-Modified-Since': 'Tue, 11 Dec 2040 00:00:00 GMT' } });
    assert.equal(response.status, expected);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.equal(response.headers.get('etag'), null);
    return response.text();
  };
  const decide = (actor: typeof owner, revision: string, action: string, reason: string, status = 200) => actor.call('PATCH', path, { revision, action, reason }, status);
  const taskVersion = async (id: string) => (await owner.state()).tasks.find(task => task.id === id).version;
  await outsider.call('GET', path, undefined, 404);
  await member.call('POST', `${path}/preview`, { ...draft, taskIds: [outside] }, 409);
  const oldPreview = await preview();
  await owner.call('PATCH', `tasks/${shared}`, { version: await taskVersion(shared), title: 'การ์ดหลังแก้' });
  await member.call('POST', path, { ...draft, previewRevision: oldPreview.revision }, 409);
  const request = await preview();
  assert.deepEqual(request.content, { title: draft.title, summary: draft.summary, tasks: [{ title: 'การ์ดหลังแก้', status: 'todo' }] });
  const pending = (await member.call('POST', path, { ...draft, previewRevision: request.revision })).publication;
  const firstKey = await key();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.path, undefined);
  assert.equal((await member.state()).projects.find(project => project.id === projectId).publicationStatus, 'pending');
  assert.doesNotMatch(JSON.stringify(await member.state()), new RegExp(firstKey));
  await page(firstKey, 404);
  await page(firstKey, 404, 'HEAD');
  await decide(member, pending.revision, 'approve', 'ผู้สร้างไม่มีสิทธิ์', 403);
  await decide(manager, pending.revision, 'approve', 'ผู้จัดการไม่มีสิทธิ์', 403);
  await decide(owner, pending.revision, 'approve', '   ', 400);
  const rejected = (await decide(owner, pending.revision, 'reject', 'ขอแก้ชื่อก่อน')).publication;
  await page(firstKey, 404);
  assert.equal((await member.call('GET', path)).publication.reason, 'ขอแก้ชื่อก่อน');

  const nextPending = (await member.call('POST', path, { ...draft, baseRevision: rejected.revision, previewRevision: (await preview()).revision })).publication;
  const approved = (await decide(owner, nextPending.revision, 'approve', 'ยืนยันข้อมูลในตัวอย่าง')).publication;
  const activeKey = await key();
  assert.notEqual(activeKey, firstKey);
  assert.equal(approved.path, `/public/projects/${activeKey}`);
  await decide(owner, nextPending.revision, 'approve', 'คำขอซ้ำ', 409);
  const html = await page(activeKey, 200);
  assert.match(html, /ภาพรวม &lt;ภายนอก&gt;/);
  assert.match(html, /การ์ดหลังแก้/);
  assert.match(html, /รอดำเนินการ/);
  assert.match(html, /&lt;script&gt;ตัวอย่าง&lt;\/script&gt;/);
  assert.doesNotMatch(html, new RegExp([shared, unselected, projectId, 'PRIVATE-', 'ยืนยันข้อมูลในตัวอย่าง'].join('|')));
  await page(activeKey, 200, 'HEAD');
  await page(activeKey, 405, 'POST');
  const unauthenticated = client();
  await unauthenticated.call('GET', `tasks/${shared}`, undefined, 401);
  await unauthenticated.call('GET', `tasks/${shared}/files/not-published`, undefined, 401);
  await unauthenticated.call('PATCH', `tasks/${shared}`, { status: 'done' }, 401);
  await owner.call('PATCH', `tasks/${shared}`, { version: await taskVersion(shared), title: 'PRIVATE-CHANGE-AFTER-APPROVAL' });
  assert.doesNotMatch(await page(activeKey, 200), /PRIVATE-CHANGE/);
  await owner.call('DELETE', `tasks/${shared}`, { version: await taskVersion(shared) });
  assert.doesNotMatch(await page(activeKey, 200), /การ์ดหลังแก้/);
  await decide(manager, approved.revision, 'revoke', 'ไม่มีสิทธิ์', 403);
  await decide(owner, approved.revision, 'revoke', 'หยุดเผยแพร่ตามคำขอ');
  await page(activeKey, 404);
  await page(activeKey, 404, 'HEAD');
  assert.ok(!(await member.call('GET', 'notifications')).items.some(item => item.kind === 'publication-cancelled'));
  const audit = await owner.call('GET', `projects/${projectId}/audit?entity=sharing`);
  assert.deepEqual(audit.events.map(event => event.action), ['publish-revoke', 'publish-approve', 'publish-request', 'publish-reject', 'publish-request']);
  assert.equal(audit.events[0].after.reason, 'หยุดเผยแพร่ตามคำขอ');
  assert.equal(audit.events[1].actorName, 'สมาชิก');
  assert.ok(Number.isFinite(Date.parse(audit.events[1].createdAt)));
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(`${activeKey}|${firstKey}|PRIVATE-`));
});

test('public project revisions keep the existing link and approved content until the owner approves', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), visitor = client();
  await owner.register('revision-owner@example.test');
  await member.register('revision-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทบทวนฉบับแก้', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await member.call('POST', 'projects', { workspaceId, name: 'ทบทวนก่อนเผยแพร่' }, 201);
  const create = (title: string) => owner.call('POST', 'tasks', { workspaceId, projectId, title }, 201);
  const { id: originalId } = await create('งานที่เผยแพร่เดิม');
  const { id: restrictedId } = await create('งานที่จะจำกัดสิทธิ์');
  const { id: replacementId } = await create('งานใหม่ที่เลือก');
  const path = `projects/${projectId}/publication`;
  const draft = (title: string, taskIds: string[]) => ({ title, summary: 'คำอธิบายที่อนุญาต', taskIds, includeStatus: false });
  const preview = (input: ReturnType<typeof draft>) => member.call('POST', `${path}/preview`, input);
  const submit = async (input: ReturnType<typeof draft>, baseRevision?: string, expected = 200) => {
    const { revision: previewRevision } = await preview(input);
    return member.call('POST', path, { ...input, baseRevision, previewRevision }, expected);
  };
  const decide = (actor: typeof owner, action: string, revision: string, expected = 200) =>
    actor.call('PATCH', path, { action, revision, reason: `เหตุผล ${action}` }, expected);

  const first = (await submit(draft('ฉบับที่หนึ่ง', [originalId]))).publication;
  const live = (await decide(owner, 'approve', first.revision)).publication;
  const publicly = async (title: string, task: string) => {
    assert.deepEqual(await visitor.call('GET', live.path.slice(1)), { title, summary: 'คำอธิบายที่อนุญาต', tasks: [{ title: task }] });
    const html = await fetch(owner.origin + live.path);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('cache-control'), /no-store/);
    return html.text();
  };
  await publicly('ฉบับที่หนึ่ง', 'งานที่เผยแพร่เดิม');

  const rejectedDraft = draft('ฉบับที่ยังไม่อนุมัติ', [restrictedId]);
  await submit(rejectedDraft, undefined, 409);
  const { revision: previewRevision } = await preview(rejectedDraft);
  const simultaneous = await Promise.all([1, 2].map(() => member.request('POST', path, { ...rejectedDraft, baseRevision: live.revision, previewRevision })));
  assert.deepEqual(simultaneous.map(result => result.status).sort(), [200, 409]);
  const revision = (await simultaneous.find(result => result.status === 200).json()).publication;
  assert.equal(revision.path, live.path);
  assert.equal(revision.status, 'published');
  assert.equal(revision.revisionRequest.status, 'pending');
  assert.equal(revision.revisionRequest.content.title, rejectedDraft.title);
  assert.equal((await owner.state()).projects.find(project => project.id === projectId).publicationRevisionPending, true);
  assert.doesNotMatch(await publicly('ฉบับที่หนึ่ง', 'งานที่เผยแพร่เดิม'), /ฉบับที่ยังไม่อนุมัติ|งานที่จะจำกัดสิทธิ์/);
  await visitor.call('GET', path, undefined, 401);
  await decide(member, 'approve', revision.revisionRequest.revision, 403);
  await decide(owner, 'approve', live.revision, 409);

  const access = `tasks/${restrictedId}/work-access`;
  const review = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision: review.revision, memberIds: [] });
  const pending = (await member.call('GET', path)).publication.revisionRequest;
  assert.deepEqual(pending.draft.taskIds, []);
  assert.equal(pending.unavailableTaskCount, 1);
  assert.doesNotMatch(JSON.stringify(pending), /งานที่จะจำกัดสิทธิ์/);
  await decide(owner, 'approve', pending.revision, 409);
  const rejected = (await decide(owner, 'reject', pending.revision)).publication;
  assert.equal(rejected.revisionRequest.status, 'rejected');
  assert.equal(rejected.revision, live.revision);
  assert.equal(rejected.reason, 'เหตุผล approve');
  await publicly('ฉบับที่หนึ่ง', 'งานที่เผยแพร่เดิม');

  const replacement = draft('ฉบับที่สอง', [replacementId]);
  await submit(replacement, live.revision, 409);
  const next = (await submit(replacement, rejected.revisionRequest.revision)).publication.revisionRequest;
  const applied = (await decide(owner, 'approve', next.revision)).publication;
  assert.equal(applied.path, live.path);
  assert.equal(applied.revisionRequest, undefined);
  assert.doesNotMatch(await publicly(replacement.title, 'งานใหม่ที่เลือก'), /งานที่เผยแพร่เดิม|ฉบับที่หนึ่ง/);

  const open = (await submit(draft('ฉบับที่เตรียมยกเลิก', []), applied.revision)).publication;
  await decide(owner, 'revoke', applied.revision);
  const removed = await fetch(owner.origin + live.path);
  assert.equal(removed.status, 404);
  await visitor.call('GET', live.path.slice(1), undefined, 404);
  await decide(owner, 'approve', open.revisionRequest.revision, 409);
  assert.equal((await owner.call('GET', path)).publication.revisionRequest, undefined);
  const audit = await owner.call('GET', `projects/${projectId}/audit?entity=sharing`);
  assert.deepEqual(audit.events.map(event => event.action), [
    'publish-revoke', 'publish-revision-request', 'publish-revision-approve', 'publish-revision-request',
    'publish-revision-reject', 'publish-revision-request', 'publish-approve', 'publish-request',
  ]);
  assert.equal(audit.events[0].after.publicationRevisionStatus, 'revoked');
});

test('public project drafts include all eligible work and require review again when that work changes', async t => {
  const client = await fixture(t);
  const owner = client();
  await owner.register('publish-all-owner@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมเผยแพร่งานทั้งหมด' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'รวมรายการงาน' }, 201);
  const create = (title: string, extra = {}) => owner.call('POST', 'tasks', { workspaceId, projectId, title, description: 'รายละเอียดภายใน', ...extra }, 201);
  const { id: parentId } = await create('งานหลัก');
  await create('การ์ดในบอร์ด', { parentId, boardOnly: true });
  const { id: restricted } = await create('งานจำกัดสิทธิ์');
  const access = `tasks/${restricted}/work-access`;
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [] });
  const { id: deleted } = await create('งานที่ลบแล้ว');
  await owner.call('DELETE', `tasks/${deleted}`, { version: (await owner.call('GET', `tasks/${deleted}`)).version });
  const path = `projects/${projectId}/publication`;
  const draft = { title: 'เผยแพร่รายการงาน', summary: '', includeStatus: false };
  const preview = () => owner.call('POST', `${path}/preview`, draft);
  const before = await preview();
  assert.deepEqual(before.content.tasks, [{ title: 'งานหลัก' }, { title: 'การ์ดในบอร์ด' }]);
  await create('งานเพิ่มก่อนส่ง');
  await owner.call('POST', path, { ...draft, previewRevision: before.revision }, 409);
  const submit = async (baseRevision?: string) =>
    (await owner.call('POST', path, { ...draft, baseRevision, previewRevision: (await preview()).revision })).publication;
  const pending = await submit();
  const decide = async (revision: string, action: string, status = 200) =>
    (await owner.call('PATCH', path, { revision, action, reason: 'ตรวจรายการแล้ว' }, status)).publication;
  await create('งานเพิ่มก่อนอนุมัติ');
  await decide(pending.revision, 'approve', 409);
  const rejected = await decide(pending.revision, 'reject');
  const approved = await decide((await submit(rejected.revision)).revision, 'approve');
  await create('งานเพิ่มหลังอนุมัติ');
  const response = await fetch(owner.origin + approved.path);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /mt-task-grid.*งานหลัก.*งานเพิ่มก่อนส่ง.*งานเพิ่มก่อนอนุมัติ/s);
  assert.doesNotMatch(html, /การ์ดในบอร์ด/);
  assert.doesNotMatch(html, /งานเพิ่มหลังอนุมัติ|งานจำกัดสิทธิ์|งานที่ลบแล้ว|รายละเอียดภายใน/);
  const board = await fetch(`${owner.origin}${approved.path}?board=1`);
  assert.equal(board.status, 200);
  assert.match(await board.text(), /mt-subtask-board.*class="mt-board-open"[^>]+href="[^"]+board=1&amp;card=2">\s*<span><strong>การ์ดในบอร์ด<\/strong>/s);
});

test('publication retries acknowledge committed submissions and decisions without repeating their effects', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), outsider = client();
  await owner.register('publish-retry-owner@example.test');
  await member.register('publish-retry-member@example.test');
  await outsider.register('publish-retry-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบส่งคำขออีกครั้ง', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await member.call('POST', 'projects', { workspaceId, name: 'ทดสอบยืนยันคำขอ' }, 201);
  const path = `projects/${projectId}/publication`;
  const draft = { title: 'หน้าสาธารณะ', summary: 'ฉบับแรก', includeStatus: false, taskIds: [] };
  const { revision: previewRevision } = await member.call('POST', `${path}/preview`, draft);
  const request = { ...draft, previewRevision, requestId: 'a'.repeat(32) };
  const confirmation = (requestId: string) => `${path}?requestId=${requestId}`;
  await member.call('POST', path, { ...request, previewRevision: 'old-preview' }, 409);
  assert.equal((await member.call('GET', confirmation(request.requestId))).requestConfirmed, undefined);
  const submissions = await Promise.all([member.call('POST', path, request), member.call('POST', path, request)]);
  const pending = submissions[0].publication;
  assert.equal(pending.status, 'pending');
  assert.equal(submissions[1].publication.revision, pending.revision);
  const recovered = await member.call('GET', confirmation(request.requestId));
  assert.equal(recovered.requestConfirmed, true);
  assert.equal(recovered.publication.revision, pending.revision);
  assert.equal((await owner.call('GET', confirmation(request.requestId))).requestConfirmed, undefined);
  await outsider.call('GET', confirmation(request.requestId), undefined, 404);
  await owner.call('GET', confirmation('malformed'), undefined, 400);
  await member.call('POST', path, { ...request, summary: 'แก้เนื้อหาด้วยรหัสเดิม' }, 409);
  await member.call('POST', path, { ...request, baseRevision: null }, 409);
  assert.equal((await outsider.request('POST', path, request)).status, 404);

  const decision = { action: 'approve', reason: 'ตรวจตัวอย่างแล้ว', revision: pending.revision, requestId: 'b'.repeat(32) };
  const decisions = await Promise.all([owner.call('PATCH', path, decision), owner.call('PATCH', path, decision)]);
  const published = decisions[0].publication;
  assert.equal(published.status, 'published');
  assert.equal(decisions[1].publication.revision, published.revision);
  assert.equal(decisions[1].publication.path, published.path);
  assert.equal((await owner.call('GET', confirmation(decision.requestId))).requestConfirmed, true);
  assert.equal((await member.call('GET', confirmation(decision.requestId))).requestConfirmed, undefined);
  await member.call('PATCH', path, decision, 403);
  await owner.call('PATCH', path, { ...decision, reason: 'เปลี่ยนเหตุผล' }, 409);
  assert.equal((await member.call('POST', path, request)).publication.revision, published.revision);

  const revoke = { action: 'revoke', revision: published.revision, reason: 'ยุติการเผยแพร่', requestId: 'c'.repeat(32) };
  const revoked = (await owner.call('PATCH', path, revoke)).publication;
  assert.equal((await owner.call('PATCH', path, revoke)).publication.revision, revoked.revision);
  assert.equal((await owner.call('PATCH', path, decision)).publication.status, 'revoked');
  assert.equal((await owner.call('GET', confirmation(decision.requestId))).publication.status, 'revoked');
  assert.equal((await member.call('POST', path, request)).publication.status, 'revoked');
  assert.equal((await fetch(owner.origin + published.path)).status, 404);
  const audit = await owner.call('GET', `projects/${projectId}/audit?entity=sharing`);
  assert.deepEqual(audit.events.map(event => event.action), ['publish-revoke', 'publish-approve', 'publish-request']);
  const decisionsReceived = (await member.call('GET', 'notifications')).items.filter(item => item.kind === 'publication-approved');
  assert.equal(decisionsReceived.length, 1);

  const { id: companyId } = await owner.call('POST', 'workspaces', { type: 'organization', name: 'พื้นที่บริษัททดสอบ' }, 201);
  for (const destinationId of [companyId, workspaceId]) {
    const move = `projects/${projectId}/move`;
    const { review } = await owner.call('POST', move, { destinationId });
    await owner.call('POST', move, { destinationId, review });
  }
  await member.call('POST', path, request, 404);
  await owner.call('PATCH', path, decision, 409);
  assert.equal((await owner.call('GET', confirmation(decision.requestId))).requestConfirmed, undefined);
  assert.equal((await owner.call('GET', path)).publication, null);
  await owner.call('DELETE', `projects/${projectId}`);
  assert.equal(await rows(owner.store, 'publication_receipts').countDocuments({ projectId }), 0);
});

test('publication inbox delivers private, deduplicated requests and historical decisions to their authorized recipients', async t => {
  const client = await fixture(t);
  const owner = client(), reviewer = client(), submitter = client(), peer = client();
  await owner.register('publish-inbox-owner@example.test');
  const { id: reviewerId } = await reviewer.register('publish-inbox-reviewer@example.test');
  const { id: submitterId } = await submitter.register('publish-inbox-requester@example.test');
  const { id: peerId } = await peer.register('publish-inbox-peer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมแจ้งผล' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const account of [reviewer, submitter, peer]) await account.call('POST', 'join', { token });
  await rows(owner.store, 'members').updateOne({ workspaceId, userId: reviewerId }, { $set: { role: 'owner' } });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โครงการทีม' }, 201);
  for (const [account, userId] of [[submitter, submitterId], [peer, peerId]] as const) {
    await owner.call('PATCH', `projects/${projectId}/assignees`, { action: 'invite', userId });
    await account.acceptCollaboration(projectId, 'responsible');
  }

  const path = `projects/${projectId}/publication`;
  const viaNotice = (id: string) => `${path}?notification=${id}`;
  const inbox = async (account: typeof owner) => (await account.call('GET', 'notifications')).items.filter(item => item.projectId === projectId);
  const draft = { title: 'DRAFT-PRIVATE-TITLE', summary: 'DRAFT-PRIVATE-TEXT', includeStatus: false, taskIds: [] };
  const prepare = async (baseRevision?: string) => ({
    ...draft, baseRevision,
    previewRevision: (await submitter.call('POST', `${path}/preview`, draft)).revision
  });
  const decide = (action: string, revision: string, reason: string, expected = 200) => owner.call('PATCH', path, { action, revision, reason }, expected);

  const first = await prepare();
  const sent = await Promise.all([submitter.request('POST', path, first), submitter.request('POST', path, first)]);
  assert.deepEqual(sent.map(response => response.status).sort(), [200, 409]);
  const pending = (await sent.find(response => response.ok).json()).publication;
  const ownerInbox = await inbox(owner), reviewerInbox = await inbox(reviewer);
  assert.equal(ownerInbox.length, 1);
  assert.equal(reviewerInbox.length, 1);
  const [request] = ownerInbox;
  assert.equal(request.kind, 'publication-request');
  assert.equal(request.title, 'โครงการทีม');
  assert.doesNotMatch(JSON.stringify(request), /DRAFT-PRIVATE-|requestRevision|auditId|reason|draft|content/);
  assert.deepEqual((await owner.call('GET', viaNotice(request.id))).notice, { kind: 'publication-request', awaitingReview: true });
  assert.equal((await peer.call('GET', path)).publication.content, undefined);
  assert.deepEqual(await inbox(peer), []);
  await peer.call('GET', viaNotice(request.id), undefined, 404);
  await owner.call('PATCH', 'notifications', { id: request.id, read: true });
  assert.equal((await inbox(owner))[0].alreadyRead, true);
  assert.equal((await inbox(reviewer))[0].alreadyRead, false);

  await rows(owner.store, 'members').updateOne({ workspaceId, userId: reviewerId }, { $set: { role: 'manager' } });
  assert.deepEqual(await inbox(reviewer), []);
  await reviewer.call('GET', viaNotice(reviewerInbox[0].id), undefined, 404);
  assert.equal((await reviewer.call('GET', path)).publication.content, undefined);

  const rejected = (await decide('reject', pending.revision, 'FIRST-PRIVATE-REASON')).publication;
  await decide('reject', pending.revision, 'repeat', 409);
  await submitter.call('POST', path, first, 409);
  const [rejection] = await inbox(submitter);
  assert.equal(rejection.kind, 'publication-rejected');
  assert.doesNotMatch(JSON.stringify(await inbox(submitter)), /PRIVATE|reason/);
  assert.deepEqual((await submitter.call('GET', viaNotice(rejection.id))).notice, { kind: 'publication-rejected', reason: 'FIRST-PRIVATE-REASON' });
  assert.deepEqual((await owner.call('GET', viaNotice(request.id))).notice, { kind: 'publication-request', awaitingReview: false });
  await peer.call('GET', viaNotice(rejection.id), undefined, 404);
  assert.equal((await peer.call('GET', path)).publication.reason, undefined);
  assert.doesNotMatch(JSON.stringify(await peer.call('GET', `projects/${projectId}/audit?entity=sharing`)), /FIRST-PRIVATE-REASON/);

  const second = (await submitter.call('POST', path, await prepare(rejected.revision))).publication;
  const published = (await decide('approve', second.revision, 'APPROVAL-PRIVATE-REASON')).publication;
  const revision = (await submitter.call('POST', path, await prepare(published.revision))).publication.revisionRequest;
  const current = (await decide('approve', revision.revision, 'REVISION-PRIVATE-REASON')).publication;
  await decide('approve', revision.revision, 'repeat', 409);
  const history = await inbox(submitter);
  assert.equal(history.filter(item => item.kind === 'publication-approved').length, 2);
  assert.equal(history.filter(item => item.kind === 'publication-rejected').length, 1);
  assert.equal((await inbox(owner)).length, 3);
  assert.equal((await submitter.call('GET', viaNotice(rejection.id))).notice.reason, 'FIRST-PRIVATE-REASON');
  const reasons = await Promise.all(history.filter(item => item.kind === 'publication-approved')
    .map(async item => (await submitter.call('GET', viaNotice(item.id))).notice.reason));
  assert.deepEqual(new Set(reasons), new Set(['APPROVAL-PRIVATE-REASON', 'REVISION-PRIVATE-REASON']));
  assert.ok((await submitter.call('PATCH', 'notifications', { readAll: true })).items.every(item => item.alreadyRead));

  const cancellationDraft = { ...draft, title: 'CANCELLED-DRAFT-PRIVATE' };
  const candidate = await peer.call('POST', `${path}/preview`, cancellationDraft);
  const cancellationRequest = { ...cancellationDraft, baseRevision: current.revision, previewRevision: candidate.revision };
  const waiting = (await peer.call('POST', path, cancellationRequest)).publication;
  assert.equal(waiting.revisionRequest.status, 'pending');
  assert.equal((await fetch(owner.origin + current.path)).status, 200);
  const revoke = { action: 'revoke', revision: current.revision, reason: 'CANCELLATION-PRIVATE-REASON' };
  await peer.call('PATCH', path, revoke, 403);
  const revocations = await Promise.all([owner.request('PATCH', path, revoke), owner.request('PATCH', path, revoke)]);
  assert.deepEqual(revocations.map(response => response.status).sort(), [200, 409]);
  await peer.call('POST', path, cancellationRequest, 409);
  assert.equal((await fetch(owner.origin + current.path)).status, 404);
  await peer.call('GET', current.path.slice(1), undefined, 404);
  assert.equal((await peer.call('GET', path)).publication.revisionRequest, undefined);

  const cancelled = await inbox(peer);
  assert.deepEqual(cancelled.map(item => item.kind), ['publication-cancelled']);
  assert.doesNotMatch(JSON.stringify(cancelled), /PRIVATE|reason|draft|preview/);
  assert.equal((await inbox(submitter)).length, 3);
  const result = await peer.call('GET', viaNotice(cancelled[0].id));
  assert.deepEqual(result.notice, { kind: 'publication-cancelled', reason: revoke.reason });
  assert.doesNotMatch(JSON.stringify(result), /CANCELLED-DRAFT/);
  await submitter.call('GET', viaNotice(cancelled[0].id), undefined, 404);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'remove', userId: peerId });
  assert.deepEqual(await inbox(peer), []);
  await peer.call('GET', viaNotice(cancelled[0].id), undefined, 404);

  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'remove', userId: submitterId });
  assert.deepEqual(await inbox(submitter), []);
  await submitter.call('GET', viaNotice(rejection.id), undefined, 404);
  await submitter.call('POST', `${path}/preview`, draft, 404);
  assert.equal((await submitter.call('GET', path)).publication.reason, undefined);
  await owner.call('DELETE', `projects/${projectId}`);
  assert.deepEqual(await inbox(owner), []);
  assert.equal(await rows(owner.store, 'project_notifications').countDocuments({ projectId }), 0);
});

test('Donate uses an exact approved destination for the project or creator and hides it whenever publication or configuration changes', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), visitor = client();
  await owner.register('donate-owner@example.test');
  const { id: creatorId } = await member.register('donate-creator@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีม Donate', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await member.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ Donate' }, 201);
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $set: { donorNames: ['fixture-donor-private'], internalTotal: 'fixture-internal-total-98765', secretNote: 'fixture-confidential-note' } });
  const ownUrl = 'https://donate.example.test/project-a';
  const creatorUrl = 'https://donate.example.test/creator-a';
  const ownerTargets = [
    { id: 'approved-project', label: 'โปรเจกต์ทดสอบ', url: ownUrl, projectId },
    { id: 'approved-creator', label: 'ครีเอเตอร์ทดสอบ', url: creatorUrl, creatorId },
    { id: 'unrelated', label: 'อีกโปรเจกต์', url: 'https://donate.example.test/project-b', projectId: 'unrelated-project' },
    { id: 'plain-http', label: 'ไม่เข้ารหัส', url: 'http://donate.example.test/project-a', projectId },
  ];
  const original = process.env.PROJECT_DONATE_DESTINATIONS;
  t.after(() => { if (original === undefined) delete process.env.PROJECT_DONATE_DESTINATIONS; else process.env.PROJECT_DONATE_DESTINATIONS = original; });
  process.env.PROJECT_DONATE_DESTINATIONS = JSON.stringify(ownerTargets);
  const settings = `projects/${projectId}/donate`;
  assert.deepEqual((await owner.call('GET', settings)).destinations.map(row => row.id), ['approved-project', 'approved-creator']);
  await member.call('GET', settings, undefined, 403);
  await member.call('PATCH', settings, { enabled: true, destinationId: 'approved-project', revision: null }, 403);
  await owner.call('PATCH', settings, { enabled: true, destinationId: 'unrelated', revision: null }, 400);
  await owner.call('PATCH', settings, { enabled: true, destinationId: 'plain-http', revision: null }, 400);
  await owner.call('PATCH', settings, { enabled: true, destinationId: 'approved-project', revision: null }, 409);
  const publication = `projects/${projectId}/publication`;
  const draft = { title: 'ตัวอย่าง Donate', summary: 'อ่านได้โดยไม่เชื่อมต่อปลายทาง', includeStatus: false, taskIds: [] };
  const preview = await member.call('POST', `${publication}/preview`, draft);
  const pending = (await member.call('POST', publication, { ...draft, previewRevision: preview.revision })).publication;
  const key = (await rows(owner.store, 'projects').findOne({ _id: projectId })).publication.key;
  const apiPath = `public/projects/${key}`;
  const html = async (expected: number) => {
    const res = await fetch(`${owner.origin}/public/projects/${key}`);
    assert.equal(res.status, expected);
    return res.text();
  };
  await visitor.call('GET', apiPath, undefined, 404);
  assert.doesNotMatch(await html(404), /Donate<\/a>/);
  const active = (await owner.call('PATCH', publication, { action: 'approve', revision: pending.revision, reason: 'อนุมัติหน้าโครงการ' })).publication;
  const enabled = await owner.call('PATCH', settings, { enabled: true, destinationId: 'approved-project', revision: null });
  assert.deepEqual((await visitor.call('GET', apiPath)).donate, { url: ownUrl, label: 'โปรเจกต์ทดสอบ' });
  assert.match(await html(200), /href="https:\/\/donate.example.test\/project-a" target="_blank" rel="noopener noreferrer">Donate/);
  const publicApi = JSON.stringify(await visitor.call('GET', apiPath));
  const publicHtml = await html(200);
  for (const secret of ['fixture-donor-private', 'fixture-internal-total-98765', 'fixture-confidential-note']) {
    assert.equal(publicApi.includes(secret), false);
    assert.equal(publicHtml.includes(secret), false);
  }

  const disabled = await owner.call('PATCH', settings, { enabled: false, destinationId: 'approved-project', revision: enabled.revision });
  assert.equal((await visitor.call('GET', apiPath)).donate, undefined);
  assert.match(await html(200), /อ่านได้โดยไม่เชื่อมต่อปลายทาง/);
  const switched = await owner.call('PATCH', settings, { enabled: true, destinationId: 'approved-creator', revision: disabled.revision });
  assert.equal((await visitor.call('GET', apiPath)).donate.url, creatorUrl);
  const remappedUrl = 'https://donate.example.test/new-creator-route';
  ownerTargets[1].url = remappedUrl;
  process.env.PROJECT_DONATE_DESTINATIONS = JSON.stringify(ownerTargets);
  assert.equal((await visitor.call('GET', apiPath)).donate, undefined);
  assert.doesNotMatch(await html(200), /Donate<\/a>/);
  await owner.call('PATCH', settings, { enabled: true, destinationId: 'approved-creator', revision: switched.revision });
  assert.equal((await visitor.call('GET', apiPath)).donate.url, remappedUrl);
  await owner.call('PATCH', publication, { action: 'revoke', revision: active.revision, reason: 'หยุดเผยแพร่' });
  await visitor.call('GET', apiPath, undefined, 404);
  assert.doesNotMatch(await html(404), /Donate<\/a>/);
  const audit = await owner.call('GET', `projects/${projectId}/audit?entity=donate`);
  assert.equal(audit.events.length, 4);
  assert.equal(audit.events[0].after.donateDestinationChanged, true);
  assert.doesNotMatch(JSON.stringify(audit), /https:\/\/|new-creator-route/);
  const { id: rejectedProjectId } = await member.call('POST', 'projects', { workspaceId, name: 'Rejected Donate fixture' }, 201);
  const rejectPath = `projects/${rejectedProjectId}/publication`;
  const rejectPreview = await member.call('POST', `${rejectPath}/preview`, draft);
  const rejectPending = (await member.call('POST', rejectPath, { ...draft, previewRevision: rejectPreview.revision })).publication;
  const rejectedKey = (await rows(owner.store, 'projects').findOne({ _id: rejectedProjectId })).publication.key;
  await owner.call('PATCH', rejectPath, { action: 'reject', revision: rejectPending.revision, reason: 'Fixture rejection' });
  await visitor.call('GET', `public/projects/${rejectedKey}`, undefined, 404);
  const rejectedHtml = await fetch(`${owner.origin}/public/projects/${rejectedKey}`);
  assert.equal(rejectedHtml.status, 404);
  assert.doesNotMatch(await rejectedHtml.text(), /Donate<\/a>/);
});

test('direct public projects can be found and followed and expose payment details only while published and enabled', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), visitor = client(), anonymous = client();
  await owner.register('direct-public-owner@example.test');
  await member.register('direct-public-member@example.test');
  await visitor.register('direct-public-visitor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมเผยแพร่ทันที', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'คู่มือ [MeTeam]', color: '#438d7e', description: 'คำอธิบายต้นฉบับ' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานเผยแพร่' }, 201);
  const { id: restrictedId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานจำกัดสิทธิ์' }, 201);
  const access = `tasks/${restrictedId}/work-access`;
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [] });
  const path = `projects/${projectId}/publication/visibility`;
  const donate = `projects/${projectId}/donate`;
  const directory = 'public-projects';
  const search = async (session = visitor, q = '', followed = false) =>
    (await session.call('GET', `${directory}?${new URLSearchParams({ q, followed: followed ? '1' : '0' })}`)).projects;
  const bank = { kind: 'bank', bankName: 'ธนาคารทดสอบ', number: '000-1-23456-7', accountName: 'บัญชี <ทดสอบ>' };
  const promptPay = { kind: 'promptpay', number: '080-000-0000', accountName: 'ผู้รับพร้อมเพย์ทดสอบ' };
  await owner.call('PATCH', donate, { enabled: true, payment: bank, revision: null }, 409);
  await member.call('PATCH', path, { published: true, revision: null }, 403);
  await anonymous.call('GET', directory, undefined, 401);
  assert.deepEqual((await anonymous.call('GET', 'public/projects')).projects, []);
  assert.deepEqual(await search(), []);
  const published = await owner.call('PATCH', path, { published: true, revision: null, expectedWorkspaceId: workspaceId });
  assert.equal(published.listed, true);
  assert.deepEqual(await owner.call('PATCH', path, { published: true, revision: null }), published);
  const read = published.path.slice(1);
  const key = read.split('/').at(-1);
  assert.deepEqual(await anonymous.call('GET', read), { title: 'คู่มือ [MeTeam]', summary: '', tasks: [{ title: 'งานเผยแพร่' }], copyable: true });
  await visitor.call('GET', `tasks/${taskId}`, undefined, 404);
  const listing = await search(visitor, '[MeTeam]');
  assert.ok(Number.isFinite(Date.parse(listing[0].publishedAt)));
  assert.deepEqual(listing, [{
    key, title: 'คู่มือ [MeTeam]', summary: 'คำอธิบายต้นฉบับ', publishedAt: listing[0].publishedAt,
    taskCount: 1, followed: false, canDonate: false, canCopy: true, color: '#438d7e', people: [{ name: 'สมาชิก' }],
    progress: { total: 1, done: 0, doing: 0 }
  }]);
  assert.deepEqual((await anonymous.call('GET', 'public/projects?q=%5BMeTeam%5D')).projects, listing);
  assert.deepEqual((await anonymous.call('GET', 'public/projects?q=' + encodeURIComponent('คำอธิบายต้นฉบับ'))).projects, listing);
  assert.deepEqual(await search(visitor, 'งานจำกัดสิทธิ์'), []);
  assert.deepEqual(await search(visitor, '.*'), []);
  const follow = `${directory}/${key}/follow`;
  await visitor.call('PATCH', follow, { followed: true });
  await visitor.call('PATCH', follow, { followed: true });
  assert.deepEqual((await search(visitor, '', true)).map(project => project.key), [key]);
  assert.deepEqual((await anonymous.call('GET', 'public/projects?followed=1')).projects, listing);
  assert.deepEqual(await search(member, '', true), []);
  await visitor.call('PATCH', follow, { followed: false });
  assert.deepEqual(await search(visitor, '', true), []);
  await visitor.call('PATCH', follow, { followed: true });
  await member.call('PATCH', donate, { enabled: true, payment: bank, revision: null }, 403);
  for (const payment of [bank, promptPay]) {
    for (const accountName of [undefined, '   ']) {
      const error = await owner.call('PATCH', donate, { enabled: true, payment: { ...payment, accountName }, revision: null }, 400);
      assert.match(error.error, /ชื่อบัญชีผู้รับเงิน/);
    }
  }
  await owner.call('PATCH', donate, { enabled: true, payment: { ...promptPay, number: '<script>' }, revision: null }, 400);
  const bankSettings = await owner.call('PATCH', donate, { enabled: true, payment: bank, revision: null });
  const [{ canDonate, ...entry }] = await search();
  assert.equal(canDonate, true);
  assert.doesNotMatch(JSON.stringify(entry), /0001234567|บัญชี|ธนาคาร/);
  assert.deepEqual((await anonymous.call('GET', read)).donate, { ...bank, number: '0001234567' });
  const html = await (await fetch(owner.origin + published.path)).text();
  assert.match(html, /<div class="public-project-intro">\s*<section id="donate"/);
  assert.match(html, /<section id="donate"[^>]*>[\s\S]*data-donate-number>0001234567<\/strong>/);
  assert.match(html, /บัญชี &lt;ทดสอบ&gt;/);
  await owner.call('PATCH', donate, { enabled: true, payment: promptPay, revision: null }, 409);
  const promptPaySettings = await owner.call('PATCH', donate, { enabled: true, payment: promptPay, revision: bankSettings.revision });
  assert.deepEqual((await anonymous.call('GET', read)).donate, { ...promptPay, number: '0800000000' });
  assert.doesNotMatch(JSON.stringify(await owner.call('GET', `projects/${projectId}/audit?entity=donate`)), /0800000000|0001234567|ธนาคารทดสอบ/);
  const closed = await owner.call('PATCH', path, { published: false, revision: published.revision });
  assert.deepEqual(await search(visitor, '', true), []);
  assert.deepEqual((await anonymous.call('GET', 'public/projects')).projects, []);
  await visitor.call('PATCH', follow, { followed: true }, 404);
  await anonymous.call('GET', read, undefined, 404);
  const settings = await owner.call('GET', donate);
  assert.equal(settings.active, false);
  assert.equal(settings.enabled, false);
  assert.notEqual(settings.revision, promptPaySettings.revision);
  const reopened = await owner.call('PATCH', path, { published: true, revision: closed.revision });
  assert.notEqual(reopened.path, published.path);
  assert.equal((await search(visitor, '', true))[0].canDonate, false);
  assert.equal((await anonymous.call('GET', reopened.path.slice(1))).donate, undefined);

  const legacy = await owner.call('POST', 'projects', { workspaceId, name: 'หน้าเดิมที่ส่งลิงก์ให้คนดู' }, 201);
  const legacyPath = `projects/${legacy.id}/publication`;
  const draft = { title: 'ชื่อที่อนุมัติแล้ว', summary: 'คำอธิบายสาธารณะ', includeStatus: false, taskIds: [] };
  const preview = await owner.call('POST', `${legacyPath}/preview`, draft);
  const requested = await owner.call('POST', legacyPath, { ...draft, previewRevision: preview.revision });
  const approved = (await owner.call('PATCH', legacyPath, { action: 'approve', revision: requested.publication.revision, reason: 'ตรวจแล้ว' })).publication;
  assert.deepEqual(await search(visitor, 'คำอธิบายสาธารณะ'), []);
  assert.deepEqual((await anonymous.call('GET', 'public/projects?q=' + encodeURIComponent('คำอธิบายสาธารณะ'))).projects, []);
  await anonymous.call('GET', approved.path.slice(1));
  const listed = await owner.call('PATCH', `${legacyPath}/visibility`, { published: true, revision: approved.revision });
  assert.equal(listed.path, approved.path);
  assert.deepEqual((await search(visitor, 'คำอธิบายสาธารณะ')).map(project => project.title), [draft.title]);
});

test('a public project copy preserves the published work structure and starts cards and checklists fresh', async t => {
  const client = await fixture(t);
  const owner = client(), visitor = client(), anonymous = client();
  const { id: workerId } = await owner.register('public-copy-owner@example.test');
  await rows(owner.store, 'users').updateOne({ _id: workerId }, { $set: { name: 'ผู้ทำงาน <ตัวอย่าง>' } });
  await visitor.register('public-copy-visitor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมต้นแบบ' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'คู่มือจัดงาน', description: 'ภาพรวมคู่มือจัดงาน' }, 201);
  const create = (title: string, extra = {}) => owner.call('POST', 'tasks', { workspaceId, projectId, title, ...extra }, 201);
  const { id: work } = await create('วางแผนงาน', { description: 'รายละเอียดภายใน' });
  const { id: card } = await create('การ์ดเตรียมของ', {
    parentId: work, boardOnly: true, assigneeIds: [workerId],
    descriptionHtml: '<p><strong>ข้อมูลการเตรียมของ</strong> ใช้เทียบรายการ</p>'
  });
  const { id: child } = await create('สั่งของ', { parentId: card });
  const { id: restricted } = await create('งานเปลี่ยนเป็นส่วนตัว');
  const checklist = `tasks/${card}/checklist`;
  const { id: itemId } = (await owner.call('PATCH', checklist, { action: 'add', title: 'ตรวจรายการของ', description: 'บันทึกรายการของ' })).checklist[0];
  await owner.call('PATCH', checklist, { action: 'toggle', itemId, done: true });
  await owner.call('POST', `tasks/${card}/comments`, { body: 'ความเห็นเกี่ยวกับการเตรียมของ' }, 201);
  const attachment = new FormData();
  attachment.append('files', new File(['public attachment bytes'], 'รายการของ.txt', { type: 'text/plain' }));
  assert.equal((await owner.request('POST', `tasks/${card}/files`, attachment)).status, 201);
  const { attachments: [file] } = await owner.call('GET', `tasks/${card}`);
  await owner.advance(child, 'doing');
  const settings = `projects/${projectId}/publication/visibility`;
  const published = await owner.call('PATCH', settings, { published: true, revision: null });
  assert.equal(published.copyable, true);
  assert.equal(await rows(owner.store, 'public_project_template_tasks').countDocuments({ projectId }), 4);
  await owner.call('PATCH', checklist, { action: 'add', title: 'เช็กลิสต์เพิ่มหลังเผยแพร่' });
  const { id: liveBoard } = await create('งานเพิ่มหลังเผยแพร่จริง', { parentId: card });
  await create('การ์ดเพิ่มในงานย่อย', { parentId: liveBoard, boardOnly: true });
  const access = `tasks/${restricted}/work-access`;
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [] });
  const key = published.path.split('/').at(-1);
  const copyPath = `public-projects/${key}/copy`;
  const request = { requestId: randomUUID().replaceAll('-', '') };
  await anonymous.call('POST', copyPath, request, 401);
  await visitor.call('POST', copyPath, {}, 400);
  await visitor.call('GET', `tasks/${card}`, undefined, 404);
  const html = await (await fetch(owner.origin + published.path)).text();
  assert.match(html, new RegExp(`/workspace/mine/public\\?copyProject=${key}">คัดลอกโปรเจกต์`));
  assert.match(html, /ภาพรวมคู่มือจัดงาน.*วางแผนงาน.*รายละเอียดภายใน/s);
  assert.doesNotMatch(html, /การ์ดเตรียมของ|สั่งของ|ตรวจรายการของ|เปลี่ยนเป็นส่วนตัว/);
  const publicUrl = owner.origin + published.path;
  const boardHtml = await (await fetch(`${publicUrl}?board=1`)).text();
  assert.deepEqual([...boardHtml.matchAll(/data-lane="([^"]+)"/g)].map(match => match[1]), ['todo', 'doing', 'done']);
  assert.doesNotMatch(boardHtml, /data-board-drag-card|data-column-drag|data-column-action|draggable="true"/);
  const livePath = boardHtml.match(/href="([^"]+\?board=w[0-9a-f]+)"[^>]*>\s*<svg[^]*?<span data-work-title>งานเพิ่มหลังเผยแพร่จริง<\/span>/)?.[1];
  assert.ok(livePath);
  assert.match(await (await fetch(owner.origin + livePath)).text(), /mt-board-card.*การ์ดเพิ่มในงานย่อย/s);
  assert.equal((await anonymous.call('GET', 'public/projects')).projects[0].taskCount, 5);
  assert.ok((await anonymous.call('GET', published.path.slice(1))).tasks.some(task => task.title === 'งานเพิ่มหลังเผยแพร่จริง'));
  const listHtml = await (await fetch(`${publicUrl}?view=list`)).text();
  assert.match(listHtml, /public-work-list.*mt-table.*วางแผนงาน/s);
  assert.doesNotMatch(listHtml, /การ์ดเตรียมของ|สั่งของ/);
  assert.match(boardHtml, /task-board-heading.*mt-subtask-board.*การ์ดเตรียมของ.*board=3">.*?<span data-work-title>สั่งของ<\/span>/s);
  assert.match(await (await fetch(`${publicUrl}?detail=1`)).text(), /<dialog[^>]+td-dialog.*td-title[^>]*>วางแผนงาน.*การ์ดและงานย่อย.*board=1&amp;card=2/s);
  const publicCardUrl = `${publicUrl}?board=1&card=2`;
  const publicCard = await fetch(publicCardUrl);
  assert.equal(publicCard.status, 200);
  assert.match(publicCard.headers.get('cache-control'), /no-store/);
  const cardHtml = await publicCard.text();
  const dialog = cardHtml.match(/<dialog[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.match(dialog, /td-title[^>]*>การ์ดเตรียมของ.*เช็กลิสต์.*href="[^"]+board=3"><span>สั่งของ<\/span>.*ตรวจรายการของ/s);
  assert.equal(dialog.match(/<span>สั่งของ<\/span>/g)?.length, 1);
  assert.match(dialog, /ผู้ทำงาน &lt;ตัวอย่าง&gt;[^]*ผู้รับผิดชอบ/);
  assert.match(dialog, /กำลังทำ/);
  assert.match(dialog, /เช็กลิสต์เพิ่มหลังเผยแพร่/);
  assert.match(dialog, /<strong>ข้อมูลการเตรียมของ<\/strong>.*บันทึกรายการของ.*ความเห็นเกี่ยวกับการเตรียมของ/s);
  assert.doesNotMatch(cardHtml, /เพิ่มงานย่อย|ตั้งค่าโปรเจกต์|public-copy-owner@example\.test/);
  const publicFileUrl = `${owner.origin}/api${published.path}/work/2/files/${file.id}`;
  const publicFile = await fetch(publicFileUrl);
  assert.equal(publicFile.status, 200);
  assert.match(publicFile.headers.get('content-disposition'), /^attachment/);
  assert.equal(await publicFile.text(), 'public attachment bytes');
  assert.equal((await fetch(publicFileUrl.replace('/work/2/', '/work/4/'))).status, 404);
  assert.equal((await fetch(`${publicUrl}?board=1&card=3`)).status, 404);
  assert.equal((await fetch(`${publicUrl}?board=4`)).status, 404);
  assert.equal((await fetch(`${publicUrl}?detail=4`)).status, 404);
  const [copy, replayed] = await Promise.all([visitor.call('POST', copyPath, request), visitor.call('POST', copyPath, request)]);
  assert.deepEqual(replayed, copy);
  const copied = await visitor.call('GET', `state?view=summary&projectId=${copy.id}`);
  const project = copied.projects.find(row => row.id === copy.id);
  assert.equal(project.name, 'คู่มือจัดงาน');
  assert.equal(project.description, undefined);
  assert.equal(copied.workspaces.find(row => row.id === copy.workspaceId).type, 'personal');
  assert.deepEqual(copied.tasks.map(task => [task.title, task.status]), [
    ['วางแผนงาน', 'todo'], ['การ์ดเตรียมของ', 'todo'], ['สั่งของ', 'todo'],
  ]);
  const [newWork, newCard, newChild] = copied.tasks;
  assert.notEqual(newWork.id, work);
  assert.notEqual(newCard.id, card);
  assert.notEqual(newChild.id, child);
  assert.equal(newCard.parentId, newWork.id);
  assert.equal(newCard.boardOnly, true);
  assert.equal(newChild.parentId, newCard.id);
  const detail = await visitor.call('GET', `tasks/${newCard.id}`);
  assert.deepEqual(detail.checklist.map(({ title, description, done, linkedTaskId }) => ({ title, description: description ?? '', done, linkedTaskId })), [
    { title: 'ตรวจรายการของ', description: '', done: false, linkedTaskId: undefined },
    { title: 'สั่งของ', description: '', done: false, linkedTaskId: newChild.id },
  ]);
  assert.notEqual(detail.checklist[0].id, itemId);
  assert.deepEqual(detail.comments, []);
  assert.equal((await owner.call('GET', `tasks/${card}`)).checklist.find(item => item.id === itemId).done, true);
  await owner.call('DELETE', `tasks/${child}`, { version: (await owner.call('GET', `tasks/${child}`)).version });
  assert.doesNotMatch(await (await fetch(publicCardUrl)).text(), /สั่งของ/);
  assert.doesNotMatch(await (await fetch(publicUrl)).text(), /สั่งของ/);
  assert.equal((await fetch(`${publicUrl}?board=3`)).status, 404);
  assert.equal((await fetch(owner.origin + livePath)).status, 200);
  const boardApi = `tasks/${work}/board`;
  await owner.call('PATCH', boardApi, { action: 'add', title: 'คอลัมน์ตรวจงาน' });
  const custom = (await owner.state()).tasks.find(task => task.id === work).board.columns[0];
  await owner.call('PATCH', boardApi, { action: 'reorder', columnId: custom.id, targetColumnId: 'todo', expectedOrder: ['todo', 'doing', 'done', custom.id] });
  await owner.call('PATCH', boardApi, { action: 'place', taskId: card, columnId: custom.id, sourceColumnId: 'todo', confirmResponsibility: true });
  const updatedBoard = await (await fetch(`${publicUrl}?board=1`)).text();
  assert.deepEqual([...updatedBoard.matchAll(/data-lane="([^"]+)"/g)].map(match => match[1]), [custom.id, 'todo', 'doing', 'done']);
  assert.match(updatedBoard.split('data-lane="todo"')[0], /คอลัมน์ตรวจงาน.*การ์ดเตรียมของ/s);
  const { id: folder } = await owner.call('POST', `projects/${projectId}/task-folders`, { name: 'โฟลเดอร์แผนงาน' });
  await owner.call('PATCH', `tasks/${work}/folder`, { projectId, projectFolderId: folder });
  const folderPage = await (await fetch(`${publicUrl}?folder=${folder}&view=list`)).text();
  assert.match(folderPage, /task-folder-bar.*aria-current="page"[^>]*>.*โฟลเดอร์แผนงาน.*วางแผนงาน/s);
  assert.doesNotMatch(folderPage, /การ์ดเตรียมของ|งานเปลี่ยนเป็นส่วนตัว/);
  await owner.call('PATCH', settings, { published: false, revision: published.revision });
  assert.equal((await fetch(publicCardUrl)).status, 404);
  assert.equal((await fetch(publicFileUrl)).status, 404);
  assert.equal(await rows(owner.store, 'public_project_template_tasks').countDocuments({ projectId }), 0);
  await visitor.call('POST', copyPath, { requestId: randomUUID().replaceAll('-', '') }, 404);
  assert.deepEqual(await visitor.call('POST', copyPath, request), copy);
});

test('project history keeps transactional before/after events, excludes private content, and checks current membership on every page', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), guest = client(), anonymous = client();
  await owner.register('audit-owner@example.test');
  const { id: memberId } = await member.register('audit-member@example.test');
  const guestAddress = 'audit-private-guest@example.test';
  await guest.register(guestAddress);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมประวัติ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ประวัติ' }, 201);
  const path = `projects/${projectId}/audit`;
  await anonymous.call('GET', path, undefined, 401);
  await member.call('GET', path, undefined, 404);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: memberId });
  await member.acceptCollaboration(projectId, 'member');
  await member.call('GET', path, undefined, 404);
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: memberId } });
  assert.equal((await member.call('GET', path)).events[0].after.status, 'accepted');

  const invite = { scopeType: 'project', scopeId: projectId, role: 'advisor', identifier: guestAddress };
  const firstInvite = await owner.call('POST', 'collaboration/invitations', invite);
  assert.equal((await owner.call('POST', 'collaboration/invitations', invite)).id, firstInvite.id);
  await guest.call('PATCH', `collaboration/invitations/${firstInvite.id}`, { action: 'accept' });
  await guest.call('PATCH', `collaboration/invitations/${firstInvite.id}`, { action: 'accept' });
  await guest.call('GET', path, undefined, 404);
  const create = (title: string, parentId?: string) => owner.call('POST', 'tasks', {
    title, workspaceId, projectId, parentId, description: 'private-description-marker',
  }, 201);
  const { id: work } = await create('งานหลัก'), { id: card } = await create('การ์ดเดิม', work);
  const { id: subtask } = await create('งานย่อย', card);
  const version = (await owner.state()).tasks.find(task => task.id === card).version;
  await owner.call('PATCH', `tasks/${card}`, { version, title: 'การ์ดใหม่', description: 'updated-private-marker' });
  await owner.call('PATCH', `tasks/${card}`, { version, title: 'stale-write-marker' }, 409);
  const childVersion = (await owner.state()).tasks.find(task => task.id === subtask).version;
  await owner.call('DELETE', `tasks/${subtask}`, { version: childVersion });
  const deleted = await owner.call('GET', `${path}?entity=subtask&action=delete`);
  assert.equal(deleted.events[0].title, 'งานย่อย');
  assert.deepEqual(deleted.events[0].before, { deleted: false });
  assert.deepEqual(deleted.events[0].after, { deleted: true, affectedCount: 1 });
  const cards = await owner.call('GET', `${path}?entity=card&limit=1`);
  assert.equal(cards.next, cards.events[0].id);
  assert.deepEqual(cards.events[0].before, { title: 'การ์ดเดิม' });
  assert.deepEqual(cards.events[0].after, { title: 'การ์ดใหม่', detailsEdited: true });
  const previous = await owner.call('GET', `${path}?entity=card&limit=1&before=${cards.next}`);
  assert.equal(previous.events[0].action, 'create');
  assert.equal(previous.next, null);
  await owner.call('GET', `${path}?entity=project&before=${cards.next}`, undefined, 400);
  const audit = await owner.request('GET', path);
  assert.equal(audit.headers.get('cache-control'), 'no-store');
  const report = await audit.json();
  assert.equal(report.events.filter(event => event.action === 'invite' && event.after.role === 'advisor').length, 1);
  assert.equal(report.events.filter(event => event.action === 'decision' && event.after.role === 'advisor').length, 1);
  assert.doesNotMatch(JSON.stringify(report), /private-marker|private-description|private-guest|stale-write|actorId/);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'remove', userId: memberId });
  await member.call('GET', `${path}?before=${cards.next}`, undefined, 404);
  await owner.call('DELETE', `projects/${projectId}`);
  assert.equal((await owner.call('GET', `${path}?entity=project&action=delete`)).events[0].title, 'โปรเจกต์ประวัติ');
  await member.call('GET', path, undefined, 404);
  await owner.call('DELETE', `workspaces/${workspaceId}`);
  await owner.call('GET', path, undefined, 404);
});

test('audit completeness verifies sequence, public approval metadata, concurrent card edits, assignments/revocations, project moves and legacy task-only history', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), peer = client(), guest = client(), outsider = client();
  const { id: ownerId } = await owner.register('audit-053-owner@example.test');
  const { id: memberId } = await member.register('audit-053-member@example.test');
  const { id: peerId } = await peer.register('audit-053-peer@example.test');
  const guestEmail = 'audit-053-guest@example.test';
  await guest.register(guestEmail);
  await outsider.register('audit-053-outsider@example.test');
  await rows(owner.store, 'users').updateOne({ _id: ownerId }, { $set: { name: 'หัวหน้าอนุมัติ' } });
  await rows(owner.store, 'users').updateOne({ _id: memberId }, { $set: { name: 'สมาชิกผู้ขอ' } });
  await rows(owner.store, 'users').updateOne({ _id: peerId }, { $set: { name: 'ผู้ร่วมทดสอบ' } });

  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมตรวจครบ 05.3' }, 201);
  const { id: orgId } = await owner.call('POST', 'workspaces', { type: 'organization', name: 'องค์กรปลายทาง 05.3' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  await peer.call('POST', 'join', { token });

  const { id: projectId } = await member.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ 05.3' }, 201);
  const auditPath = `projects/${projectId}/audit`;
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: peerId });
  await peer.acceptCollaboration(projectId, 'member');
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: peerId } });

  // 1. Sequence edits & cycle rejection: event count matches actual successful writes only.
  const { id: workA } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานลำดับ A' }, 201);
  const { id: workB } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานลำดับ B' }, 201);
  await owner.call('PATCH', `projects/${projectId}/sequence`, { executionMode: 'sequential', taskId: workB, dependencyIds: [workA] });
  await owner.call('PATCH', `projects/${projectId}/sequence`, { executionMode: 'sequential', taskId: workA, dependencyIds: [workB] }, 409);
  const sequenceEvents = (await owner.call('GET', `${auditPath}?action=sequence`)).events;
  assert.equal(sequenceEvents.length, 2);
  assert.deepEqual(sequenceEvents.map(event => event.entity).sort(), ['project', 'work']);

  // 2. Concurrent card field edits + conflict (409): exactly 2 committed updates, 0 bogus events.
  const { id: cardId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: workA, title: 'การ์ดเดิม', priority: 'normal' }, 201);
  const initialCard = await owner.call('GET', `tasks/${cardId}`);
  await Promise.all([
    owner.call('PATCH', `tasks/${cardId}`, { version: initialCard.version, title: 'การ์ดแก้พร้อมกัน', expectedField: { field: 'title', value: 'การ์ดเดิม' } }),
    member.call('PATCH', `tasks/${cardId}`, { version: initialCard.version, priority: 'high', expectedField: { field: 'priority', value: 'normal' } }),
  ]);
  await member.call('PATCH', `tasks/${cardId}`, { version: initialCard.version, title: 'การ์ดชนกัน', expectedField: { field: 'title', value: 'การ์ดเดิม' } }, 409);
  const cardUpdates = (await owner.call('GET', `${auditPath}?item=${cardId}&action=update`)).events;
  assert.equal(cardUpdates.length, 2);
  assert.ok(cardUpdates.some(event => event.before.title === 'การ์ดเดิม' && event.after.title === 'การ์ดแก้พร้อมกัน' && event.actorName === 'หัวหน้าอนุมัติ'));
  assert.ok(cardUpdates.some(event => event.before.priority === 'normal' && event.after.priority === 'high' && event.actorName === 'สมาชิกผู้ขอ'));

  // 3. Public approval: approver name, timestamp, reason, and zero internal history in public HTML & JSON responses.
  const pubPath = `projects/${projectId}/publication`;
  const draft = { title: 'หน้าโครงการสาธารณะ 05.3', summary: 'สรุปสำหรับภายนอก', includeStatus: true, taskIds: [workA] };
  const preview = await member.call('POST', `${pubPath}/preview`, draft);
  const pending = (await member.call('POST', pubPath, { ...draft, previewRevision: preview.revision })).publication;
  const beforeApprove = Date.now() - 1000;
  const approved = (await owner.call('PATCH', pubPath, { action: 'approve', revision: pending.revision, reason: 'เหตุผลอนุมัติภายใน-SECRET' })).publication;
  const afterApprove = Date.now() + 1000;
  const pubKey = (await rows(owner.store, 'projects').findOne({ _id: projectId })).publication.key;
  const publicJson = await outsider.call('GET', `public/projects/${pubKey}`);
  const publicHtml = await (await fetch(`${owner.origin}${approved.path}`)).text();
  for (const body of [JSON.stringify(publicJson), publicHtml]) {
    assert.doesNotMatch(body, /หัวหน้าอนุมัติ|สมาชิกผู้ขอ|เหตุผลอนุมัติภายใน-SECRET|การ์ดแก้พร้อมกัน|project_audit|audit/);
  }
  const pubEvents = (await owner.call('GET', `${auditPath}?entity=sharing`)).events;
  const approveEvent = pubEvents.find(event => event.action === 'publish-approve');
  assert.ok(approveEvent);
  assert.equal(approveEvent.actorName, 'หัวหน้าอนุมัติ');
  assert.equal(approveEvent.after.reason, 'เหตุผลอนุมัติภายใน-SECRET');
  const approveTime = Date.parse(approveEvent.createdAt);
  assert.ok(Number.isFinite(approveTime) && approveTime >= beforeApprove && approveTime <= afterApprove);
  // Another project member who is neither owner nor requester cannot see private publication reason.
  const peerPubEvent = (await peer.call('GET', `${auditPath}?entity=sharing`)).events.find(event => event.action === 'publish-approve');
  assert.equal(peerPubEvent.after.reason, undefined);

  // 4. Collaboration decision reason, direct assignee removal, team member removal, and project move.
  const collab = await member.call('POST', 'collaboration/invitations', { scopeType: 'task', scopeId: cardId, role: 'helper', identifier: guestEmail });
  await member.call('PATCH', `collaboration/invitations/${collab.id}`, { action: 'object', reason: 'ขอตรวจขอบเขตก่อน' });
  await owner.call('PATCH', `collaboration/invitations/${collab.id}`, { action: 'override', reason: 'อนุมัติให้ช่วยเฉพาะกิจ' });
  const collabAudit = (await owner.call('GET', `${auditPath}?entity=sharing&action=decision`)).events;
  assert.ok(collabAudit.some(event => event.after.status === 'objected' && event.after.reason === 'ขอตรวจขอบเขตก่อน'));
  assert.ok(collabAudit.some(event => event.after.status === 'pending_acceptance' && event.after.reason === 'อนุมัติให้ช่วยเฉพาะกิจ'));

  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $set: { assigneeIds: [] } });
  await owner.call('PATCH', `projects/${projectId}/assignees`, { assigneeIds: [peerId] });
  await peer.acceptCollaboration(projectId, 'responsible');
  await owner.call('PATCH', `projects/${projectId}/assignees`, { assigneeIds: [] });
  const assigneeAudit = (await owner.call('GET', `${auditPath}?entity=membership&action=role`)).events;
  assert.ok(assigneeAudit.some(event => event.entityId === projectId && event.before.assigneeIds.includes(peerId) && event.after.assigneeIds.length === 0));

  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: peerId });
  await peer.call('GET', auditPath, undefined, 404);
  const removalEvents = (await owner.call('GET', `${auditPath}?entity=membership&action=role`)).events;
  assert.ok(removalEvents.some(event => event.entityId === peerId && event.before.role === 'member' && event.after.role === null));

  // 5. Legacy task-only history & incomplete legacy audit records with access scope enforcement.
  const { id: legacyProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ข้อมูลเดิม' }, 201);
  await owner.call('PATCH', `projects/${legacyProjectId}/members`, { action: 'add', userId: memberId });
  await member.acceptCollaboration(legacyProjectId, 'member');
  await rows(owner.store, 'projects').updateOne({ _id: legacyProjectId }, { $addToSet: { assigneeIds: memberId } });
  const { id: legacyOpen } = await owner.call('POST', 'tasks', { workspaceId, projectId: legacyProjectId, title: 'งานเก่าทั่วไป' }, 201);
  const { id: legacySecret } = await owner.call('POST', 'tasks', { workspaceId, projectId: legacyProjectId, title: 'งานเก่าจำกัดสิทธิ์' }, 201);
  const secretAccess = `tasks/${legacySecret}/work-access`;
  await owner.call('PATCH', secretAccess, { revision: (await owner.call('GET', secretAccess)).revision, memberIds: [] });
  // Simulate pre-audit legacy state: remove all project_audit rows while leaving task-level history rows intact.
  await rows(owner.store, 'project_audit').deleteMany({ projectId: legacyProjectId });
  const ownerLegacy = await owner.call('GET', `projects/${legacyProjectId}/audit?options=1`);
  const memberLegacy = await member.call('GET', `projects/${legacyProjectId}/audit?options=1`);
  assert.equal(ownerLegacy.events.length, 0);
  assert.equal(ownerLegacy.hasLegacyTaskHistory, true);
  assert.equal(memberLegacy.hasLegacyTaskHistory, true);
  assert.match(legacyTaskHistoryNotice(false), /ประวัติระดับงาน/);
  assert.match(legacyTaskHistoryNotice(true), /ประวัติระดับงาน/);
  // When only restricted work has legacy task history, non-members must not learn about it.
  await rows(owner.store, 'history').deleteMany({ taskId: legacyOpen });
  assert.equal((await owner.call('GET', `projects/${legacyProjectId}/audit`)).hasLegacyTaskHistory, true);
  assert.equal((await member.call('GET', `projects/${legacyProjectId}/audit`)).hasLegacyTaskHistory, undefined);

  // Incomplete legacy audit rows (deleted actor, empty before/after, legacy contributionEdited without contribution).
  await rows(owner.store, 'history').insertOne({ _id: randomUUID(), id: randomUUID(), taskId: legacyOpen, authorId: ownerId, body: 'สร้างงาน', createdAt: '2026-01-09T03:00:00.000Z', seq: 1 });
  await rows(owner.store, 'project_audit').insertMany([
    {
      _id: 'legacy-empty', seq: 1, createdAt: '2026-01-10T03:00:00.000Z', projectId: legacyProjectId, workspaceId,
      actorId: 'deleted-user-id', entity: 'card', entityId: legacyOpen, action: 'move', title: 'งานเก่าทั่วไป', before: {}, after: {}
    },
    {
      _id: 'legacy-contrib', seq: 2, createdAt: '2026-01-10T04:00:00.000Z', projectId: legacyProjectId, workspaceId,
      actorId: ownerId, entity: 'card', entityId: legacyOpen, action: 'role', title: 'งานเก่าทั่วไป',
      before: { contributorIds: [] }, after: { contributorIds: [ownerId], contributionEdited: true }
    },
  ]);
  const legacyPage = await owner.call('GET', `projects/${legacyProjectId}/audit`);
  assert.equal(legacyPage.hasLegacyTaskHistory, true);
  assert.equal((await member.call('GET', `projects/${legacyProjectId}/audit`)).hasLegacyTaskHistory, true);
  const emptyRow = legacyPage.events.find(event => event.id === 'legacy-empty');
  const contribRow = legacyPage.events.find(event => event.id === 'legacy-contrib');
  assert.equal(emptyRow.actorName, 'บัญชีที่ไม่พร้อมใช้งาน');
  assert.match(auditIncompleteRecordNote(emptyRow) ?? '', /ไม่มีรายละเอียดค่าเดิมและค่าใหม่/);
  assert.equal(auditIncompleteRecordNote(contribRow), 'ประวัตินี้บันทึกเฉพาะรายชื่อผู้ร่วมงาน');
  assert.equal(auditIncompleteRecordNote(approveEvent), null);

  // 6. Moving project across workspaces records a project move event in the destination audit.
  const moveReview = await owner.call('POST', `projects/${legacyProjectId}/move`, { destinationId: orgId, expectedWorkspaceId: workspaceId });
  await owner.call('POST', `projects/${legacyProjectId}/move`, { destinationId: orgId, expectedWorkspaceId: workspaceId, review: moveReview.review });
  const movedAudit = (await owner.call('GET', `projects/${legacyProjectId}/audit?entity=project&action=move`)).events;
  assert.equal(movedAudit.length, 1);
  assert.deepEqual(movedAudit[0].before, { workspace: 'ทีมตรวจครบ 05.3' });
  assert.deepEqual(movedAudit[0].after, { workspace: 'องค์กรปลายทาง 05.3' });
});

test('team consent, independent collaboration responsibilities, and scope are enforced through normal API routes', async t => {
  const client = await fixture(t);
  const owner = client(), lead = client(), peer = client(), helper = client(), guest = client();
  const ownerAccount = await owner.register('collaboration-owner@example.test');
  const leadAccount = await lead.register('collaboration-lead@example.test');
  const peerEmail = 'collaboration-peer@example.test';
  const peerAccount = await peer.register(peerEmail);
  const helperEmail = 'collaboration-helper@example.test';
  const guestEmail = 'collaboration-guest@example.test';
  const helperAccount = await helper.register(helperEmail);
  const guestAccount = await guest.register(guestEmail, false);
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมคำเชิญ', type: 'group' }, 201);
  const invitations = 'collaboration/invitations';
  const invite = (actor: typeof owner, scopeType: string, scopeId: string, role: string, identifier: string, extra = {}) =>
    actor.call('POST', invitations, { scopeType, scopeId, role, identifier, ...extra });
  const act = (actor: typeof owner, id: string, action: string, reason?: string, status = 200) =>
    actor.call('PATCH', `${invitations}/${id}`, { action, reason }, status);
  const projects = rows(owner.store, 'projects');
  const leadEmail = 'collaboration-lead@example.test';
  for (const [email, recipient] of [[leadEmail, lead], [peerEmail, peer]] as const) {
    const named = await invite(owner, 'team', team, 'member', email);
    assert.equal(named.status, 'pending_acceptance');
    assert.ok(!(await recipient.state()).workspaces.some(space => space.id === team));
    await act(recipient, named.id, 'accept');
  }
  const teamDuplicate = await invite(owner, 'team', team, 'member', peerEmail.toUpperCase());
  assert.deepEqual(teamDuplicate, { id: '', status: 'accepted' });
  const { id: project } = await lead.call('POST', 'projects', { workspaceId: team, name: 'คำเชิญระดับโปรเจกต์', assigneeIds: [peerAccount.id] }, 201);
  assert.deepEqual((await projects.findOne({ _id: project })).assigneeIds, []);
  const proposed = (await peer.call('GET', invitations)).received.find(entry => entry.scopeId === project);
  assert.equal(proposed.role, 'responsible');
  const pending = `projects/${project}/pending-invitations`;
  const pendingRecipient = { id: proposed.id, name: 'สมาชิก', role: 'responsible', status: 'pending_acceptance', canCancel: true };
  assert.deepEqual(await owner.call('GET', pending), [pendingRecipient]);
  assert.deepEqual(await lead.call('GET', pending), [pendingRecipient]);
  assert.deepEqual(await peer.call('GET', pending), []);
  await guest.call('GET', pending, undefined, 404);
  await act(peer, proposed.id, 'decline');
  assert.deepEqual(await owner.call('GET', pending), []);
  assert.deepEqual((await projects.findOne({ _id: project })).assigneeIds, []);

  const teamRequest = await invite(lead, 'team', team, 'member', helperEmail, { sourceProjectId: project });
  assert.equal(teamRequest.status, 'pending_approval');
  assert.ok(!(await helper.call('GET', invitations)).received.some(entry => entry.id === teamRequest.id));
  await act(owner, teamRequest.id, 'approve');
  await act(helper, teamRequest.id, 'accept');
  assert.ok((await helper.state()).workspaces.some(space => space.id === team));

  await owner.call('POST', invitations, { scopeType: 'project', scopeId: project, role: 'responsible', recipientId: guestAccount.id }, 400);
  const added = await peer.call('POST', invitations, { scopeType: 'project', scopeId: project, role: 'responsible', recipientId: helperAccount.id });
  assert.equal(added.status, 'pending_acceptance');
  assert.deepEqual(await peer.call('GET', pending), [{ ...pendingRecipient, id: added.id }]);
  assert.equal((await lead.call('GET', pending))[0].canCancel, undefined);
  await act(lead, added.id, 'cancel', undefined, 403);
  const retry = await invite(lead, 'project', project, 'responsible', helperEmail.toUpperCase());
  assert.equal(retry.id, added.id);
  await Promise.all([act(helper, added.id, 'accept'), act(helper, added.id, 'accept')]);
  assert.deepEqual(await owner.call('GET', pending), []);
  assert.deepEqual((await projects.findOne({ _id: project })).assigneeIds, [helperAccount.id]);
  assert.equal((await helper.call('GET', 'billing')).joinedProjects, 1);
  const { id: board } = await lead.call('POST', 'tasks', { workspaceId: team, projectId: project, title: 'บอร์ดส่วนตัวของโปรเจกต์' }, 201);
  const taskPath = (id: string) => `tasks/${id}`;
  const card = async (title: string, parentId = board) =>
    (await lead.call('POST', 'tasks', { workspaceId: team, projectId: project, parentId, title }, 201)).id;
  const target = await card('การ์ดที่ให้แก้');
  const child = await card('งานย่อยที่ไม่ได้ให้แก้', target);
  const sibling = await card('การ์ดอีกใบ');
  await peer.call('GET', taskPath(target), undefined, 404);
  await peer.call('PATCH', taskPath(target), { title: 'ไม่อยู่ในความรับผิดชอบ', version: 1 }, 404);
  const internalHelp = await invite(lead, 'task', target, 'helper', peerEmail);
  await act(peer, internalHelp.id, 'accept');
  const editableTask = (await peer.state()).tasks.find(task => task.id === target);
  assert.equal(editableTask.canEdit, true);
  assert.equal(editableTask.canManageStructure, false);
  await peer.call('PATCH', taskPath(target), { assigneeIds: [peerAccount.id], version: editableTask.version }, 403);
  assert.equal(await rows(owner.store, 'assignments').countDocuments({ taskId: target, userId: peerAccount.id }), 0);
  await act(lead, internalHelp.id, 'revoke');
  const help = await invite(lead, 'task', target, 'helper', guestEmail);
  assert.equal(help.status, 'pending_review');
  await guest.call('GET', taskPath(target), undefined, 404);
  await act(lead, help.id, 'object', 'ขอให้ตรวจขอบเขต');
  await act(owner, help.id, 'override', 'ตรวจแล้ว ให้ช่วยเฉพาะการ์ดนี้');
  await act(peer, help.id, 'accept', undefined, 404);
  assert.ok(!(await guest.call('GET', invitations)).received.some(entry => entry.id === help.id));
  await rows(owner.store, 'users').updateOne({ _id: guestAccount.id }, { $set: { emailVerifiedAt: Date.now() } });
  await act(guest, help.id, 'accept');
  await guest.call('GET', taskPath(target));
  await guest.call('PATCH', taskPath(target), { title: 'ช่วยแก้ไขแล้ว', version: (await guest.state()).tasks.find(task => task.id === target).version });
  for (const id of [board, child, sibling]) await guest.call('GET', taskPath(id), undefined, 404);
  assert.deepEqual((await guest.state()).tasks.map(task => task.id), [target]);
  assert.equal(await rows(owner.store, 'assignments').countDocuments({ taskId: target, userId: guestAccount.id }), 0);
  assert.equal(await rows(owner.store, 'members').countDocuments({ workspaceId: team, userId: guestAccount.id }), 0);
  await owner.call('POST', `${taskPath(target)}/shares`, { role: 'edit', identifier: guestEmail, delivery: 'account' }, 409);
  await act(owner, help.id, 'revoke');
  await guest.call('GET', taskPath(target), undefined, 404);

  const sharedProject = await invite(lead, 'project', project, 'responsible', guestEmail);
  assert.equal(sharedProject.status, 'pending_approval');
  assert.equal((await owner.call('GET', pending)).find(invite => invite.id === sharedProject.id)?.status, 'pending_approval');
  assert.ok(!(await guest.call('GET', invitations)).received.some(entry => entry.id === sharedProject.id));
  await act(owner, sharedProject.id, 'approve');
  assert.equal((await owner.call('GET', pending)).find(invite => invite.id === sharedProject.id)?.status, 'pending_acceptance');
  await act(guest, sharedProject.id, 'accept');
  assert.ok(!(await owner.call('GET', pending)).some(invite => invite.id === sharedProject.id));
  const rosterPath = `projects/${project}/people-roster`;
  const roster = await helper.call('GET', rosterPath);
  assert.ok(roster.acceptedMemberIds.includes(helperAccount.id));
  assert.deepEqual(roster.guests.find(item => item.id === sharedProject.id), {
    id: sharedProject.id, recipientId: guestAccount.id,
    name: 'สมาชิก', role: 'responsible', teamMember: false, requiresMembership: false, canManage: false, canRemove: false
  });
  await peer.call('GET', rosterPath, undefined, 404);
  await guest.call('GET', rosterPath, undefined, 404);
  const projectGuestState = await guest.state();
  assert.ok(projectGuestState.sharedProjects.some(item => item.id === project));
  assert.ok(!projectGuestState.workspaces.some(item => item.id === team));
  assert.equal((await guest.call('GET', 'billing')).joinedProjects, 1);
  await guest.call('GET', taskPath(sibling));
  assert.equal(await accessibleMcpProject(owner.store, guestAccount.id, project), null);
  await act(owner, sharedProject.id, 'revoke');
  await guest.call('GET', taskPath(sibling), undefined, 404);

  const treeHelp = await invite(owner, 'task', target, 'helper', guestEmail, { includeDescendants: true });
  await act(lead, treeHelp.id, 'review');
  await act(owner, treeHelp.id, 'approve');
  await act(guest, treeHelp.id, 'accept');
  await guest.call('GET', taskPath(child));
  await guest.call('GET', taskPath(sibling), undefined, 404);
  await act(owner, treeHelp.id, 'revoke');
  await guest.call('GET', taskPath(child), undefined, 404);

  const manager = await lead.call('PATCH', `projects/${project}/members`, { userId: peerAccount.id, action: 'appoint-manager' });
  assert.equal(manager.status, 'pending_acceptance');
  assert.equal((await projects.findOne({ _id: project })).managerIds?.includes(peerAccount.id) ?? false, false);
  await act(peer, manager.id, 'accept');
  assert.deepEqual((await projects.findOne({ _id: project })).managerIds, [peerAccount.id]);
  await owner.call('POST', `workspaces/${team}/remove-member`, { userId: peerAccount.id });
  const current = await projects.findOne({ _id: project });
  assert.equal(current.managerIds.includes(peerAccount.id), false);
  assert.equal(current.creatorId, leadAccount.id);
  assert.ok(!(await peer.state()).workspaces.some(space => space.id === team));
  assert.ok((await owner.state()).workspaces.some(space => space.id === team && space.memberIds.includes(ownerAccount.id)));
});

test('collaboration decisions require the invitation status shown to the actor', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), creator = makeClient(), recipient = makeClient(), outsider = makeClient();
  await owner.register('invitation-status-owner@example.test');
  await creator.register('invitation-status-creator@example.test');
  await recipient.register('invitation-status-helper@example.test');
  await outsider.register('invitation-status-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมตรวจสถานะคำเชิญ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ตรวจสถานะคำเชิญ' }, 201);
  const endpoint = 'collaboration/invitations';
  const invite = await creator.call('POST', endpoint, { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: 'invitation-status-helper@example.test' });
  assert.equal(invite.status, 'pending_approval');
  const path = `${endpoint}/${invite.id}`;
  await owner.call('PATCH', path, { action: 'approve', expectedStatus: 'pending_approval' });
  await outsider.call('PATCH', path, { action: 'cancel', expectedStatus: 'pending_approval' }, 404);
  const stale = await creator.call('PATCH', path, { action: 'cancel', expectedStatus: 'pending_approval' }, 409);
  assert.equal(stale.code, 'collaboration_status_changed');
  const received = (await recipient.call('GET', endpoint)).received.find(item => item.id === invite.id);
  assert.equal(received.status, 'pending_acceptance');
  assert.ok(received.actions.includes('accept'));
  const accept = { action: 'accept', expectedStatus: 'pending_acceptance' };
  const accepted = await recipient.call('PATCH', path, accept);
  assert.equal(accepted.status, 'accepted');
  assert.deepEqual(await recipient.call('PATCH', path, accept), accepted);
  await owner.call('PATCH', path, { action: 'cancel', expectedStatus: 'pending_acceptance' }, 409);
  const recipientState = await recipient.state();
  assert.ok(recipientState.sharedProjects.some(project => project.id === projectId));
  assert.ok(!recipientState.workspaces.some(workspace => workspace.id === workspaceId));
  await owner.call('PATCH', path, { action: 'revoke', expectedStatus: 'accepted' });

  const { id: task } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่มีคำขอให้พิจารณา' }, 201);
  const taskInvite = await creator.call('POST', endpoint, { scopeType: 'task', scopeId: task, role: 'helper', identifier: 'invitation-status-helper@example.test' });
  assert.equal(taskInvite.status, 'pending_review');
  const taskInvitePath = `${endpoint}/${taskInvite.id}`;
  await creator.call('PATCH', taskInvitePath, { action: 'object', reason: 'ขอทบทวนขอบเขต', expectedStatus: 'pending_review' });
  const decision = { action: 'override', reason: 'ให้ช่วยเฉพาะงานนี้', expectedStatus: 'pending_review' };
  await owner.call('PATCH', taskInvitePath, decision, 409);
  const objected = (await owner.call('GET', endpoint)).review.find(item => item.id === taskInvite.id);
  assert.equal(objected.status, 'objected');
  assert.equal(objected.reason, 'ขอทบทวนขอบเขต');
  assert.ok(objected.actions.includes('override'));
  await owner.call('PATCH', taskInvitePath, { ...decision, expectedStatus: objected.status });
  const latest = (await recipient.call('GET', endpoint)).received.find(item => item.id === taskInvite.id);
  assert.equal(latest.status, 'pending_acceptance');
  assert.equal(latest.reason, decision.reason);
});

test('open collaboration invitations remain visible ahead of recent invitation history', async t => {
  const client = await fixture(t);
  const owner = client(), creator = client(), guest = client();
  await owner.register('invitation-queue-owner@example.test');
  const { id: creatorId } = await creator.register('invitation-queue-creator@example.test');
  const guestEmail = 'invitation-queue-guest@example.test';
  const { id: guestId } = await guest.register(guestEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมคิวคำเชิญ', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์คิวคำเชิญ' }, 201);
  const { id: incomingProjectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์คำเชิญที่พร้อมตอบ' }, 201);
  const path = 'collaboration/invitations';
  const input = { scopeType: 'project', scopeId: projectId, identifier: guestEmail };
  const approval = await creator.call('POST', path, { ...input, role: 'helper' });
  const incoming = await owner.call('POST', path, { ...input, scopeId: incomingProjectId, role: 'advisor' });
  assert.equal(approval.status, 'pending_approval');
  assert.equal(incoming.status, 'pending_acceptance');

  const now = Date.now();
  const stored = rows(owner.store, 'collaboration_invitations');
  await stored.updateMany({ _id: { $in: [approval.id, incoming.id] } }, { $set: { createdAt: new Date(now - 60000).toISOString() } });
  const history = Array.from({ length: 151 }, (_, index) => ({
    _id: `queue-history-${index}`, scopeType: 'project', scopeId: `historical-project-${index}`, projectId: `historical-project-${index}`, workspaceId,
    role: 'advisor', title: `ประวัติคำเชิญ ${index}`, recipientId: guestId, recipientEmail: guestEmail, inviterId: creatorId,
    status: 'accepted', createdAt: new Date(now - 1000 + index).toISOString(), expiresAt: now - 1,
    includeDescendants: false, requiresMembership: false, delivery: 'account', audit: [],
  }));
  await stored.insertMany(history);

  const review = (await owner.call('GET', path)).review;
  assert.equal(review[0]?.id, approval.id);
  assert.ok(review[0].actions.includes('approve'));
  assert.ok(review.some(item => item.status === 'accepted'));
  assert.ok(review.length <= 150);
  const sent = (await creator.call('GET', path)).sent;
  assert.equal(sent[0]?.id, approval.id);
  assert.ok(sent.some(item => item.status === 'accepted'));
  const received = (await guest.call('GET', path)).received;
  assert.equal(received[0]?.id, incoming.id);
  assert.ok(received[0].actions.includes('accept'));
  assert.ok(!received.some(item => item.id === approval.id));
  assert.ok(received.some(item => item.status === 'accepted'));

  await owner.call('PATCH', `${path}/${approval.id}`, { action: 'approve' });
  assert.ok((await guest.call('GET', path)).received.find(item => item.id === approval.id)?.actions.includes('accept'));
  await guest.call('PATCH', `${path}/${approval.id}`, { action: 'accept' });
  const guestState = await guest.state();
  assert.ok(guestState.sharedProjects.some(project => project.id === projectId));
  assert.ok(!guestState.workspaces.some(workspace => workspace.id === workspaceId));
});

test('a direct invitation link finds its permitted entry outside the recent queue', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), recipient = makeClient(), outsider = makeClient(), creator = makeClient();
  const { id: ownerId } = await owner.register('direct-queue-owner@example.test');
  const email = 'direct-queue-recipient@example.test';
  const { id: recipientId } = await recipient.register(email);
  await outsider.register('direct-queue-outsider@example.test');
  await creator.register('direct-queue-creator@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบลิงก์คำเชิญ' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์คำเชิญจากลิงก์' }, 201);
  const endpoint = 'collaboration/invitations';
  const invitation = await owner.call('POST', endpoint, { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: email, delivery: 'link' });
  assert.equal(invitation.status, 'pending_acceptance');
  assert.ok(invitation.link.endsWith(`?collaboration=${invitation.id}`));
  const now = Date.now();
  const stored = rows(owner.store, 'collaboration_invitations');
  await stored.updateOne({ _id: invitation.id }, { $set: { createdAt: new Date(now - 3600000).toISOString() } });
  await stored.insertMany(Array.from({ length: 151 }, (_, index) => ({
    _id: `direct-active-${index}`, scopeType: 'project', scopeId: `direct-project-${index}`, projectId: `direct-project-${index}`, workspaceId,
    role: 'helper', title: `คำเชิญที่ใหม่กว่า ${index}`, recipientId, recipientEmail: email, inviterId: ownerId,
    status: 'pending_acceptance', createdAt: new Date(now - 1000 + index).toISOString(), expiresAt: now + 86400000,
    parentId: null, includeDescendants: false, requiresMembership: false, delivery: 'account', audit: [],
  })));
  const ordinary = await recipient.call('GET', endpoint);
  assert.equal(ordinary.received.length, 150);
  assert.ok(!ordinary.received.some(item => item.id === invitation.id));
  const direct = `${endpoint}?collaboration=${invitation.id}`;
  const linked = await recipient.call('GET', direct);
  assert.equal(linked.received[0]?.id, invitation.id);
  assert.equal(linked.received.length, 151);
  assert.ok(linked.received[0].actions.includes('accept'));
  assert.equal((await owner.call('GET', direct)).sent[0]?.id, invitation.id);
  const outsiderQueue = await outsider.call('GET', direct);
  assert.ok(![...outsiderQueue.received, ...outsiderQueue.review, ...outsiderQueue.sent].some(item => item.id === invitation.id));

  const users = rows(owner.store, 'users');
  await users.updateOne({ _id: recipientId }, { $unset: { emailVerifiedAt: '' } });
  assert.ok(!(await recipient.call('GET', direct)).received.some(item => item.id === invitation.id));
  await users.updateOne({ _id: recipientId }, { $set: { emailVerifiedAt: now } });
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  const { id: creatorProject } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่ยังรออนุมัติ' }, 201);
  const unapproved = await creator.call('POST', endpoint, { scopeType: 'project', scopeId: creatorProject, role: 'helper', identifier: email, delivery: 'link' });
  assert.equal(unapproved.status, 'pending_approval');
  const withheld = await recipient.call('GET', `${endpoint}?collaboration=${unapproved.id}`);
  assert.ok(!withheld.received.some(item => item.id === unapproved.id));

  await recipient.call('PATCH', `${endpoint}/${invitation.id}`, { action: 'accept', expectedStatus: 'pending_acceptance' });
  const accepted = (await recipient.call('GET', direct)).received[0];
  assert.equal(accepted.id, invitation.id);
  assert.equal(accepted.status, 'accepted');
  const state = await recipient.state();
  assert.ok(state.sharedProjects.some(item => item.id === projectId));
  assert.ok(!state.workspaces.some(item => item.id === workspaceId));
});

test('named invitations send automatic email after approval and acceptance only once', async t => {
  const messages: string[] = [];
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'),
    async send(email, _link, kind) { messages.push(`invite:${kind}:${email}`); },
    async sendJoined(email, _link, kind) { messages.push(`joined:${kind}:${email}`); },
  }));
  const owner = client(), creator = client(), recipient = client();
  const creatorEmail = 'automatic-invite-creator@example.test';
  const recipientEmail = 'automatic-invite-recipient@example.test';
  await owner.register('automatic-invite-owner@example.test');
  await creator.register(creatorEmail);
  await recipient.register(recipientEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบการแจ้งทางอีเมล', type: 'group' }, 201);
  const endpoint = 'collaboration/invitations';
  const team = { scopeType: 'team', scopeId: workspaceId, role: 'member', delivery: 'account' };
  const enrolled = await owner.call('POST', endpoint, { ...team, identifier: creatorEmail });
  await creator.call('PATCH', `${endpoint}/${enrolled.id}`, { action: 'accept' });
  assert.deepEqual(messages.splice(0), [`invite:team:${creatorEmail}`, `joined:team:${creatorEmail}`]);

  const request = { ...team, identifier: recipientEmail, requestId: '28'.repeat(16) };
  const pending = await creator.call('POST', endpoint, request);
  assert.equal(pending.status, 'pending_approval');
  assert.deepEqual(messages, []);
  await owner.call('PATCH', `${endpoint}/${pending.id}`, { action: 'approve' });
  assert.deepEqual(messages.splice(0), [`invite:team:${recipientEmail}`]);
  await creator.call('POST', endpoint, request);
  assert.deepEqual(messages, []);
  await Promise.all([1, 2].map(() => recipient.call('PATCH', `${endpoint}/${pending.id}`, { action: 'accept' })));
  assert.deepEqual(messages.splice(0), [`joined:team:${recipientEmail}`]);

  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบการแจ้งทางอีเมล' }, 201);
  const projectInvite = await creator.call('POST', endpoint, { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: recipientEmail });
  assert.deepEqual(messages.splice(0), [`invite:project:${recipientEmail}`]);
  await recipient.call('PATCH', `${endpoint}/${projectInvite.id}`, { action: 'accept' });
  assert.deepEqual(messages, [`joined:project:${recipientEmail}`]);
});

test('project join links authorize the chosen role with one verified recipient', async t => {
  const messages: string[] = [];
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'),
    async send(email) { messages.push(`invite:${email}`); },
    async sendJoined(email, _link, kind) { messages.push(`joined:${kind}:${email}`); },
  }));
  const owner = client(), member = client(), guest = client(), other = client(), unverified = client();
  const guestEmail = 'project-join-guest@example.test';
  await owner.register('project-join-owner@example.test');
  const { id: memberId } = await member.register('project-join-member@example.test');
  await guest.register(guestEmail);
  await other.register('project-join-other@example.test');
  await unverified.register('project-join-unverified@example.test', false);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมลิงก์เชิญ' }, 201);
  const { token: teamCode } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token: teamCode });
  assert.deepEqual(messages.splice(0), ['joined:team:project-join-member@example.test']);
  const name = 'โปรเจกต์ลิงก์เชิญ';
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name }, 201);
  const path = `projects/${projectId}/join-code`;
  const preview = 'project-join-code/preview', accept = 'project-join-code/accept';
  const tokenFrom = (link: string) => new URLSearchParams(new URL(link, 'https://meteam.example.test').hash.slice(1)).get('project-join-invite');
  await member.call('POST', path, { role: 'manager' }, 403);
  await guest.call('POST', path, { role: 'helper' }, 403);
  const teamLink = await owner.call('POST', path, { role: 'member' });
  assert.equal(teamLink.teamOnly, true);
  await guest.call('POST', preview, { token: tokenFrom(teamLink.link) }, 403);
  await member.call('POST', accept, { token: tokenFrom(teamLink.link) });
  assert.ok((await owner.state()).projects.find(project => project.id === projectId).memberIds.includes(memberId));
  assert.deepEqual(messages.splice(0), ['joined:project:project-join-member@example.test']);

  const outsideLink = await owner.call('POST', path, { role: 'helper' });
  assert.equal(outsideLink.teamOnly, false);
  const payload = { token: tokenFrom(outsideLink.link) };
  assert.deepEqual(await guest.call('POST', preview, payload), { title: name, role: 'helper' });
  await unverified.call('POST', accept, payload, 403);
  assert.deepEqual(messages, []);
  await Promise.all([1, 2].map(() => guest.call('POST', accept, payload)));
  assert.deepEqual(messages, [`joined:project:${guestEmail}`]);
  await other.call('POST', accept, payload, 400);
  assert.ok((await guest.state()).sharedProjects.some(project => project.id === projectId));
  assert.ok(!(await guest.state()).workspaces.some(workspace => workspace.id === workspaceId));
});

test('named collaboration email waits for approval and safe retry uses one invitation', async t => {
  const messages: { email: string; link: string; kind?: string }[] = [];
  let failFirst = true;
  let signalRetry: () => void;
  let completeRetry: () => void;
  const retryStarted = new Promise<void>(resolve => { signalRetry = resolve; });
  const releaseRetry = new Promise<void>(resolve => { completeRetry = resolve; });
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'),
    async send(email, link, kind) {
      messages.push({ email, link, kind });
      if (failFirst) {
        failFirst = false;
        throw Object.assign(new Error('fixture mail refusal'), { code: 'EENVELOPE', responseCode: 550 });
      }
      signalRetry();
      await releaseRetry;
    },
  }));
  const owner = client(), creator = client(), guest = client();
  const creatorEmail = 'named-invite-creator@example.test';
  const email = 'named-invite-guest@example.test';
  await owner.register('named-invite-owner@example.test');
  await creator.register(creatorEmail);
  await guest.register(email);
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบอีเมล', type: 'group' }, 201);
  const endpoint = 'collaboration/invitations';
  const teamInvite = { scopeType: 'team', scopeId: team, role: 'member' };
  const enroll = await owner.call('POST', endpoint, { ...teamInvite, identifier: creatorEmail, delivery: 'link' });
  await creator.call('PATCH', endpoint + '/' + enroll.id, { action: 'accept' });
  const { id: project } = await creator.call('POST', 'projects', { workspaceId: team, name: 'โปรเจกต์ทดสอบอีเมล' }, 201);
  const invitation = { ...teamInvite, identifier: email, sourceProjectId: project, delivery: 'email', requestId: '10'.repeat(16) };
  const requested = await creator.call('POST', endpoint, invitation);
  assert.equal(requested.status, 'pending_approval');
  assert.deepEqual(messages, []);
  assert.equal((await guest.call('GET', endpoint)).received.some(item => item.id === requested.id), false);
  const path = endpoint + '/' + requested.id;
  const approved = await owner.call('PATCH', path, { action: 'approve' });
  assert.equal(approved.deliveryFailed, true);
  assert.equal(approved.status, 'pending_acceptance');
  assert.equal(messages.length, 1);
  assert.equal((await creator.call('GET', endpoint)).sent.find(item => item.id === requested.id).deliveryFailed, true);
  assert.deepEqual(await creator.call('POST', endpoint, invitation), { id: requested.id, status: 'pending_acceptance', deliveryFailed: true });
  assert.equal(messages.length, 1);
  assert.equal((await creator.call('POST', endpoint, { ...invitation, requestId: undefined, delivery: 'account' })).id, requested.id);

  const firstRetry = creator.call('PATCH', path, { action: 'resend' });
  try {
    await Promise.race([retryStarted, firstRetry.then(() => { throw new Error('The retry did not reach the mail transport'); })]);
    assert.equal((await owner.call('PATCH', path, { action: 'resend' })).status, 'pending_acceptance');
    assert.equal(messages.length, 2);
  } finally {
    completeRetry();
    await firstRetry;
  }
  assert.deepEqual(messages[0], messages[1]);
  assert.equal(messages[1].email, email);
  assert.equal(messages[1].kind, 'team');
  const link = new URL(messages[1].link);
  assert.equal(link.origin, 'https://meteam.example.test');
  assert.equal(link.pathname, '/workspace/shared');
  assert.equal(link.searchParams.get('collaboration'), requested.id);
  assert.ok(!(await creator.call('GET', endpoint)).sent.find(item => item.id === requested.id).deliveryFailed);
  await guest.call('PATCH', path, { action: 'accept' });
  assert.ok((await guest.state()).workspaces.some(workspace => workspace.id === team));
  await owner.call('PATCH', path, { action: 'revoke' });
  assert.ok(!(await guest.state()).workspaces.some(workspace => workspace.id === team));
  assert.equal((await creator.call('GET', endpoint)).sent.find(item => item.id === requested.id).status, 'revoked');
  assert.deepEqual(await creator.call('POST', endpoint, invitation), { id: requested.id, status: 'revoked' });
  assert.equal(messages.length, 2);
});

test('invitation submission retries return the current decision and never send the same email again', async t => {
  let startMail: () => void;
  let releaseMail: () => void;
  let deliveryCount = 0;
  const sending = new Promise<void>(resolve => { startMail = resolve; });
  const release = new Promise<void>(resolve => { releaseMail = resolve; });
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'),
    async send() {
      deliveryCount++;
      startMail();
      await release;
    },
  }));
  const owner = client(), peer = client(), guest = client();
  await owner.register('invite-retry-owner@example.test');
  const peerEmail = 'invite-retry-peer@example.test';
  const guestEmail = 'invite-retry-guest@example.test';
  await peer.register(peerEmail);
  await guest.register(guestEmail);
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบส่งซ้ำ', type: 'group' }, 201);
  const endpoint = 'collaboration/invitations';
  const enrollment = await owner.call('POST', endpoint, { scopeType: 'team', scopeId: team, role: 'member', identifier: peerEmail, delivery: 'link' });
  await peer.call('PATCH', endpoint + '/' + enrollment.id, { action: 'accept' });
  const { id: project } = await peer.call('POST', 'projects', { workspaceId: team, name: 'ทดสอบส่งซ้ำ' }, 201);
  const invite = { scopeType: 'project', scopeId: project, role: 'advisor', identifier: guestEmail, delivery: 'email', requestId: '20'.repeat(16) };
  const original = owner.call('POST', endpoint, invite);
  let replay: { id: string };
  try {
    await Promise.race([sending, original.then(() => { throw new Error('The invitation did not reach the mail transport'); })]);
    replay = await owner.call('POST', endpoint, invite);
    assert.deepEqual(replay, { id: replay.id, status: 'pending_acceptance', deliveryPending: true });
    assert.equal(deliveryCount, 1);
  } finally {
    releaseMail();
    assert.equal((await original).status, 'pending_acceptance');
  }
  assert.deepEqual(await owner.call('POST', endpoint, invite), { id: replay.id, status: 'pending_acceptance' });
  await owner.call('POST', endpoint, { ...invite, role: 'helper' }, 409);
  await owner.call('PATCH', endpoint + '/' + replay.id, { action: 'cancel' });
  assert.deepEqual(await owner.call('POST', endpoint, invite), { id: replay.id, status: 'cancelled' });
  assert.equal(deliveryCount, 1);
  const cancelled = (await guest.call('GET', endpoint)).received.find(item => item.id === replay.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.actions, []);
  await guest.call('PATCH', endpoint + '/' + replay.id, { action: 'accept' }, 403);

  const link = { ...invite, delivery: 'link', requestId: '21'.repeat(16) };
  const request = await peer.call('POST', endpoint, link);
  assert.equal(request.status, 'pending_approval');
  assert.equal(request.link, undefined);
  await owner.call('PATCH', endpoint + '/' + request.id, { action: 'approve' });
  assert.deepEqual(await peer.call('POST', endpoint, link), {
    id: request.id, status: 'pending_acceptance', link: '/workspace/shared?collaboration=' + request.id,
  });
  await peer.call('POST', `workspaces/${team}/leave`, {});
  await peer.call('POST', endpoint, link, 404);
});

test('workspace team invitation requests are private until owner approval and send one email', async t => {
  const messages: string[] = [];
  const smtp = createTcpServer(socket => {
    let buffer = '', recipient = '', receiving = false;
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => { });
    socket.write('220 fixture.example.test\r\n');
    socket.on('data', chunk => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (receiving) {
          if (line === '.') {
            receiving = false;
            messages.push(recipient);
            socket.write('250 accepted\r\n');
          }
        } else if (line.startsWith('RCPT TO:')) {
          recipient = line.slice('RCPT TO:'.length).trim();
          socket.write('250 accepted\r\n');
        } else if (line === 'DATA') {
          receiving = true;
          socket.write('354 continue\r\n');
        } else if (line === 'QUIT') socket.end('221 goodbye\r\n');
        else socket.write('250 fixture.example.test\r\n');
      }
    });
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  t.after(() => new Promise<void>(resolve => smtp.close(() => resolve())));
  const address = smtp.address();
  assert.ok(address && typeof address !== 'string');
  const transport = nodemailer.createTransport({ host: '127.0.0.1', port: address.port, ignoreTLS: true, socketTimeout: 3000 });
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'), async send(to, text) {
      await transport.sendMail({ from: 'fixture@example.test', to, subject: 'คำเชิญเข้าทีม', text });
    }
  }));
  const owner = client(), manager = client(), member = client(), approved = client(), denied = client(), legacy = client();
  const approvedEmail = 'owner-approval-received@example.test', deniedEmail = 'owner-approval-denied@example.test';
  const legacyEmail = 'owner-approval-legacy@example.test';
  const { id: ownerId } = await owner.register('owner-approval-owner@example.test');
  const { id: managerId } = await manager.register('owner-approval-manager@example.test');
  const { id: memberId } = await member.register('owner-approval-member@example.test');
  const { id: approvedId } = await approved.register(approvedEmail);
  const { id: deniedId } = await denied.register(deniedEmail);
  await legacy.register(legacyEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมอนุมัติคำเชิญ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await manager.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  const memberships = rows(owner.store, 'members');
  await memberships.updateOne({ workspaceId, userId: managerId }, { $set: { role: 'manager' } });
  const invites = 'collaboration/invitations';
  const template = { scopeType: 'team', scopeId: workspaceId, role: 'member', delivery: 'email' };
  const invitationRows = rows(owner.store, 'collaboration_invitations');
  const queue = (actor: typeof owner, id: string) => actor.call('GET', `${invites}?collaboration=${id}`);
  const act = (actor: typeof owner, id: string, action: string, status = 200) =>
    actor.call('PATCH', `${invites}/${id}`, { action, expectedStatus: 'pending_approval' }, status);

  const username = 'owner-approval-recipient';
  const users = rows(owner.store, 'users');
  await users.updateOne({ _id: approvedId }, { $set: { username } });
  const input = { ...template, identifier: `@${username}`, expectedRecipientId: approvedId, requestId: 'ba'.repeat(16) };
  const unknownEmail = await member.call('POST', invites, { ...input, identifier: 'owner-approval-unknown@example.test' }, 409);
  assert.equal(unknownEmail.code, 'collaboration_recipient_changed');
  assert.equal(await invitationRows.countDocuments({ workspaceId }), 0);
  const requested = await member.call('POST', invites, input);
  await users.updateOne({ _id: approvedId }, { $unset: { username: '' } });
  await users.updateOne({ _id: deniedId }, { $set: { username } });
  const reassigned = await member.call('POST', invites, { ...input, requestId: 'bd'.repeat(16) }, 409);
  assert.equal(reassigned.code, 'collaboration_recipient_changed');
  assert.equal(await invitationRows.countDocuments({ workspaceId }), 1);
  await member.call('POST', invites, { ...input, expectedRecipientId: deniedId }, 409);
  const forDenial = await manager.call('POST', invites, { ...template, identifier: deniedEmail, requestId: 'bb'.repeat(16) });
  assert.deepEqual(requested, { id: requested.id, status: 'pending_approval' });
  assert.deepEqual(forDenial, { id: forDenial.id, status: 'pending_approval' });
  assert.deepEqual(await member.call('POST', invites, input), requested);
  assert.deepEqual(messages, []);
  const personalRequest = (await queue(member, requested.id)).sent.find(entry => entry.id === requested.id);
  assert.equal(personalRequest.requiresOwnerApproval, true);
  assert.deepEqual(personalRequest.actions, ['cancel']);
  assert.equal(personalRequest.link, undefined);
  const ownerReview = (await queue(owner, requested.id)).review.find(entry => entry.id === requested.id);
  assert.equal(ownerReview.requiresOwnerApproval, true);
  assert.ok(ownerReview.actions.includes('approve') && ownerReview.actions.includes('deny'));
  assert.ok(!(await queue(manager, requested.id)).review.some(entry => entry.id === requested.id));
  assert.ok(!(await queue(approved, requested.id)).received.some(entry => entry.id === requested.id));
  assert.ok(!(await approved.call('GET', 'notifications')).items.some(item => item.invitationId === requested.id));
  await act(manager, requested.id, 'approve', 404);
  await act(manager, forDenial.id, 'approve', 403);
  await act(manager, forDenial.id, 'deny', 403);
  await act(member, requested.id, 'resend', 403);
  await act(approved, requested.id, 'accept', 404);
  await manager.call('POST', invites, { ...template, identifier: approvedEmail, delivery: 'link' }, 409);
  assert.deepEqual(messages, []);

  assert.equal((await act(owner, forDenial.id, 'deny')).status, 'denied');
  assert.ok(!(await queue(denied, forDenial.id)).received.some(entry => entry.id === forDenial.id));
  await act(denied, forDenial.id, 'accept', 404);
  assert.equal((await queue(manager, forDenial.id)).sent.find(entry => entry.id === forDenial.id).status, 'denied');
  assert.deepEqual(messages, []);

  const { id: sourceProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ต้นทางคำขอ' }, 201);
  const sourced = await manager.call('POST', invites, { ...template, identifier: deniedEmail, sourceProjectId });
  assert.deepEqual(sourced, { id: sourced.id, status: 'pending_approval' });
  assert.equal((await invitationRows.findOne({ _id: sourced.id })).sourceProjectId, sourceProjectId);
  await act(manager, sourced.id, 'approve', 403);
  assert.equal((await act(owner, sourced.id, 'deny')).status, 'denied');
  assert.deepEqual(messages, []);

  const linkInput = { ...template, identifier: deniedEmail, delivery: 'link', requestId: 'bc'.repeat(16) };
  const linkRequest = await manager.call('POST', invites, linkInput);
  assert.deepEqual(linkRequest, { id: linkRequest.id, status: 'pending_approval' });
  assert.ok(!(await queue(denied, linkRequest.id)).received.some(entry => entry.id === linkRequest.id));
  await act(owner, linkRequest.id, 'approve');
  const linkReplay = await manager.call('POST', invites, linkInput);
  assert.equal(linkReplay.link, `/workspace/shared?collaboration=${linkRequest.id}`);
  assert.ok((await queue(denied, linkRequest.id)).received.some(entry => entry.id === linkRequest.id));
  assert.deepEqual(messages, []);

  const approve = () => owner.request('PATCH', `${invites}/${requested.id}`, { action: 'approve', expectedStatus: 'pending_approval' },
    { [expectedAccountHeader]: ownerId });
  const approvals = await Promise.all([approve(), approve()]);
  assert.deepEqual(approvals.map(response => response.status).sort(), [200, 409]);
  const approvedNotices = (await approved.call('GET', 'notifications')).items.filter(item => item.invitationId === requested.id);
  assert.equal(approvedNotices.length, 1);
  assert.equal(approvedNotices[0].kind, 'access-approved');
  assert.equal(approvedNotices[0].alreadyRead, false);
  assert.ok(!(await member.call('GET', 'notifications')).items.some(item => item.invitationId === requested.id));
  await approved.call('PATCH', 'notifications', { id: approvedNotices[0].id, read: true });
  assert.equal((await approved.call('GET', 'notifications')).items.find(item => item.id === approvedNotices[0].id).alreadyRead, true);
  assert.deepEqual(messages, [`<${approvedEmail}>`]);
  const approvedRow = await invitationRows.findOne({ _id: requested.id });
  assert.equal(approvedRow.approvedBy, ownerId);
  assert.equal(approvedRow.inviterId, memberId);
  const received = (await queue(approved, requested.id)).received.find(entry => entry.id === requested.id);
  assert.ok(received.actions.includes('accept'));
  assert.equal((await approved.call('PATCH', `${invites}/${requested.id}`, { action: 'accept' })).status, 'accepted');
  assert.equal((await memberships.findOne({ workspaceId, userId: approvedId })).role, 'member');
  assert.deepEqual(messages, [`<${approvedEmail}>`]);

  const legacyInvite = await owner.call('POST', invites, { ...template, identifier: legacyEmail, delivery: 'account' });
  assert.equal(legacyInvite.status, 'pending_acceptance');
  assert.ok((await legacy.call('GET', 'notifications')).items.some(item => item.invitationId === legacyInvite.id && item.kind === 'access-invited'));
  await invitationRows.updateOne({ _id: legacyInvite.id }, { $set: { inviterId: managerId, approvedBy: managerId } });
  assert.ok((await queue(legacy, legacyInvite.id)).received.some(entry => entry.id === legacyInvite.id && !entry.requiresOwnerApproval));
  assert.equal((await legacy.call('PATCH', `${invites}/${legacyInvite.id}`, { action: 'accept' })).status, 'accepted');
});

test('SMTP losing its reply after receiving an invitation does not trigger another delivery', async t => {
  let messages = 0;
  const smtp = createTcpServer(socket => {
    let buffer = '';
    let inMessage = false;
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => { });
    socket.write('220 fixture.example.test\r\n');
    socket.on('data', chunk => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inMessage) {
          if (line !== '.') continue;
          inMessage = false;
          messages++;
          if (messages === 1) return socket.destroy();
          socket.write(messages === 2 ? '550 message refused\r\n' : '250 accepted\r\n');
        } else if (line === 'DATA') {
          inMessage = true;
          socket.write('354 continue\r\n');
        } else if (line === 'QUIT') socket.end('221 goodbye\r\n');
        else socket.write('250 fixture.example.test\r\n');
      }
    });
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  t.after(() => new Promise<void>(resolve => smtp.close(() => resolve())));
  const address = smtp.address();
  assert.ok(address && typeof address !== 'string');
  const transport = nodemailer.createTransport({ host: '127.0.0.1', port: address.port, ignoreTLS: true, socketTimeout: 3000 });
  const client = await fixture(t, () => ({
    base: new URL('https://meteam.example.test'),
    async send(to, text) { await transport.sendMail({ from: 'fixture@example.test', to, subject: 'คำเชิญทดสอบ', text }); },
  }));
  const owner = client(), guest = client();
  await owner.register('ambiguous-mail-owner@example.test');
  const identifier = 'ambiguous-mail-guest@example.test';
  await guest.register(identifier);
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบอีเมลขาดช่วง', type: 'group' }, 201);
  const { id: project } = await owner.call('POST', 'projects', { workspaceId: team, name: 'ทดสอบการส่งอีเมล' }, 201);
  const endpoint = 'collaboration/invitations';
  const invite = { scopeType: 'project', scopeId: project, role: 'advisor', identifier, delivery: 'email', requestId: '32'.repeat(16) };
  const created = await owner.call('POST', endpoint, invite);
  const path = endpoint + '/' + created.id;
  const readSent = async () => (await owner.call('GET', endpoint)).sent.find(item => item.id === created.id);
  assert.deepEqual(created, { id: created.id, status: 'pending_acceptance', deliveryUnconfirmed: true });
  assert.equal((await guest.call('GET', endpoint)).received.find(item => item.id === created.id).deliveryUnconfirmed, undefined);
  const firstAttempt = await readSent();
  assert.equal(firstAttempt.deliveryUnconfirmed, true);
  assert.equal(firstAttempt.link, '/workspace/shared?collaboration=' + created.id);
  assert.equal(firstAttempt.deliveryFailed, undefined);

  assert.deepEqual(await owner.call('POST', endpoint, invite), created);
  assert.deepEqual(await owner.call('POST', endpoint, { ...invite, requestId: '33'.repeat(16) }), created);
  assert.deepEqual(await owner.call('PATCH', path, { action: 'resend', emailAttemptId: firstAttempt.emailAttemptId }), created);
  assert.equal(messages, 1);

  const confirm = { action: 'resend', emailAttemptId: firstAttempt.emailAttemptId, confirmUnconfirmed: true };
  assert.deepEqual(await owner.call('PATCH', path, confirm), created);
  assert.deepEqual(await owner.call('PATCH', path, confirm), created);
  assert.equal(messages, 2);
  const refusedRetry = await readSent();
  assert.equal(refusedRetry.deliveryUnconfirmed, true);
  assert.notEqual(refusedRetry.emailAttemptId, firstAttempt.emailAttemptId);

  const confirmedRetry = { ...confirm, emailAttemptId: refusedRetry.emailAttemptId };
  assert.deepEqual(await owner.call('PATCH', path, confirmedRetry), { id: created.id, status: 'pending_acceptance' });
  await owner.call('PATCH', path, confirmedRetry);
  assert.equal(messages, 3);
  assert.equal((await readSent()).deliveryUnconfirmed, undefined);

  // A stopped sender can leave an expired lease even when no transport error was recorded.
  await rows(owner.store, 'collaboration_invitations').updateOne({ _id: created.id },
    { $set: { emailLeaseUntil: Date.now() - 1 }, $unset: { deliveredAt: '' } });
  assert.equal((await readSent()).deliveryUnconfirmed, true);
  assert.deepEqual(await owner.call('POST', endpoint, { ...invite, requestId: '34'.repeat(16) }), created);
  assert.deepEqual(await owner.call('PATCH', path, { action: 'resend' }), created);
  assert.equal(messages, 3);
  await guest.call('PATCH', path, { action: 'accept' });
  assert.ok(!(await guest.state()).workspaces.some(workspace => workspace.id === team));
});

test('feedback indexes initialize repeatedly alongside the legacy sparse index', async t => {
  const uri = await testMongoUri();
  const { db, client } = await connectMongo(uri);
  t.after(() => client.close());
  const collection = db.collection('feedback');
  const key = { accountId: 1, lastSupportReplyAt: -1 } as const;
  const legacyIndex = await collection.createIndex(key, { sparse: true });
  const thread = await collection.insertOne({ accountId: 'owner', subject: 'Existing feedback', lastSupportReplyAt: new Date().toISOString() });

  await (await openMongo(uri)).client.close();
  await (await openMongo(uri)).client.close();

  const indexes = await collection.indexes();
  assert.equal(indexes.find(index => index.name === legacyIndex)?.sparse, true);
  const partialIndex = indexes.find(index => index.name === legacyIndex + '_partial');
  assert.deepEqual(partialIndex?.key, key);
  assert.deepEqual(partialIndex?.partialFilterExpression, { lastSupportReplyAt: { $type: 'string' } });
  assert.equal((await collection.findOne({ _id: thread.insertedId }))?.subject, 'Existing feedback');
});

test('feedback accepts valid submissions from real accounts and keeps the inbox private', async t => {
  const createClient = await fixture(t);
  const anonymous = createClient(), demo = createClient(), member = createClient();
  const suggestion = { subject: 'เพิ่มมุมมองงาน', message: 'อยากเลือกดูงานตามสัปดาห์\nและบันทึกตัวกรองไว้ได้' };
  await anonymous.call('POST', 'feedback', suggestion, 401);
  await demo.call('POST', 'demo');
  await demo.call('POST', 'feedback', suggestion, 403);
  const account = await member.register('suggestion@example.test');
  await member.call('POST', 'feedback', { ...suggestion, subject: ' ' }, 400);
  await member.call('POST', 'feedback', { ...suggestion, message: 'x'.repeat(4001) }, 400);
  const { id } = await member.call('POST', 'feedback', { ...suggestion, accountId: 'different-account' }, 201);
  const saved = await rows(member.store, 'feedback').findOne({ _id: id });
  assert.ok(saved);
  const { createdAt, ...content } = saved;
  assert.deepEqual(content, { _id: id, accountId: account.id, lastOwnerMessageId: id, supportUnread: true, ...suggestion });
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.equal(await rows(member.store, 'feedback').countDocuments(), 1);
  assert.deepEqual((await member.call('GET', 'feedback')).items.map(item => item.id), [id]);
  await anonymous.call('GET', 'feedback', undefined, 401);
  await demo.call('GET', 'feedback', undefined, 403);
});

test('feedback returns one reference for a retried submission and limits optional context to consented fields', async t => {
  const client = await fixture(t);
  const member = client(), other = client();
  const { id: accountId } = await member.register('feedback-retry@example.test');
  const { id: otherId } = await other.register('feedback-retry-other@example.test');
  const input = {
    submissionId: 'a'.repeat(32), category: 'bug', subject: 'แจ้งปัญหา', message: 'ข้อความที่ผู้ส่งกรอก', contextConsent: true, context: {
      page: 'project', steps: 'เปิด https://test.example/path?token=QA-QUERY#QA-FRAGMENT',
      observed: 'Cookie: sid=QA-COOKIE; key=QA-ANOTHER\naccess_token=QA-ACCESS', expected: 'เห็นรายการงาน',
      href: '/workspace/projects/QA-ID?secret=QA-SECRET', accountId: otherId,
    }
  };
  const receipt = `feedback/submissions/${input.submissionId}`;
  assert.deepEqual(await member.call('GET', receipt), { id: null });
  await client().call('GET', receipt, undefined, 401);
  const requests = await Promise.all([member.request('POST', 'feedback', input), member.request('POST', 'feedback', input)]);
  assert.deepEqual(requests.map(response => response.status).sort(), [200, 201]);
  const [first, second] = await Promise.all(requests.map(response => response.json()));
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  assert.equal(second.id, first.id);
  assert.deepEqual(await member.call('GET', receipt), first);
  assert.deepEqual(await other.call('GET', receipt), { id: null });
  await member.call('GET', 'feedback/submissions/invalid', undefined, 400);
  assert.deepEqual(await member.call('POST', 'feedback', input), first);
  await member.call('POST', 'feedback', { ...input, message: 'เปลี่ยนรายละเอียด' }, 409);
  const collection = rows(member.store, 'feedback');
  assert.equal(await collection.countDocuments({ accountId }), 1);
  const stored = await collection.findOne({ _id: first.id });
  assert.equal(stored.message, input.message);
  assert.equal(stored.category, 'bug');
  assert.deepEqual(stored.context, { page: 'project', steps: 'เปิด [ลิงก์]', observed: '[ปิดบัง]\n[ปิดบัง]', expected: 'เห็นรายการงาน' });

  const privateContext = { ...input, contextConsent: false };
  const optedOut = await other.call('POST', 'feedback', privateContext, 201);
  assert.notEqual(optedOut.id, first.id);
  assert.equal((await collection.findOne({ _id: optedOut.id })).context, undefined);
  await other.call('POST', 'feedback', { ...input, category: 'unknown' }, 400);
  const feature = await other.call('POST', 'feedback', { ...input, submissionId: 'b'.repeat(32), category: 'feature' }, 201);
  assert.equal((await collection.findOne({ _id: feature.id })).context, undefined);
  const unsafePage = await member.call('POST', 'feedback', {
    ...input, submissionId: 'c'.repeat(32),
    context: { page: '/workspace/projects/QA-ID?secret=QA-SECRET', steps: 'เปิด /workspace/projects/QA-ID?secret=QA-SECRET' }
  }, 201);
  assert.deepEqual((await collection.findOne({ _id: unsafePage.id })).context, { steps: 'เปิด [ลิงก์]' });
  assert.deepEqual((await member.call('GET', 'feedback')).items.map(item => item.id).sort(), [first.id, unsafePage.id].sort());
});

test('feedback conversations hide other accounts and keep newer support replies unread', async t => {
  const client = await fixture(t);
  const owner = client(), other = client();
  await owner.register('feedback-thread-owner@example.test');
  await other.register('feedback-thread-other@example.test');
  const { id } = await owner.call('POST', 'feedback', { subject: 'สถานะคำขอ', message: 'ข้อความแรก' }, 201);
  const path = 'feedback/threads/' + id;
  const entry = await owner.call('GET', path);
  assert.equal(entry.status, 'new');
  assert.deepEqual(entry.replies, []);
  assert.deepEqual((await other.call('GET', 'feedback')).items, []);
  await other.call('GET', path, undefined, 404);
  await other.call('PATCH', path, { through: 'a'.repeat(32) }, 404);
  await other.call('POST', path + '/replies', { requestId: 'a'.repeat(32), message: 'ข้อความบัญชีอื่น' }, 404);

  const draft = { requestId: 'b'.repeat(32), message: 'รายละเอียดเพิ่ม', author: 'support', status: 'completed' };
  await owner.call('POST', path + '/replies', draft);
  const replay = await owner.call('POST', path + '/replies', draft);
  assert.equal(replay.replies.length, 1);
  assert.equal(replay.replies[0].author, 'owner');
  assert.equal(replay.status, 'new');
  await owner.call('POST', path + '/replies', { ...draft, message: 'เปลี่ยนข้อความ' }, 409);

  const collection = owner.store.db.collection<{ _id: string; replies?: (FeedbackReply & { adminId: string })[] }>('feedback');
  const publish = async (replyId: string, status: FeedbackStatus) => {
    const createdAt = new Date().toISOString();
    await collection.updateOne({ _id: id }, {
      $push: { replies: { id: replyId, author: 'support', adminId: 'admin-only', message: 'ทีมงานแจ้งสถานะ', status, createdAt } },
      $set: { status, lastSupportReplyId: replyId, lastSupportReplyAt: createdAt, lastActivityAt: createdAt },
    });
  };
  const first = 'c'.repeat(32), second = 'd'.repeat(32);
  await publish(first, 'received');
  await publish(second, 'in-progress');
  await owner.call('PATCH', path, { through: first });
  const next = await owner.call('GET', path);
  assert.equal(next.status, 'in-progress');
  assert.equal(next.unread, true);
  assert.equal(next.replies.at(-1).adminId, undefined);
  const feed = await owner.call('GET', 'notifications');
  assert.equal(feed.items.find(item => item.threadId === id)?.alreadyRead, false);
  assert.equal((await other.call('GET', 'notifications')).items.some(item => item.threadId === id), false);
  await owner.call('PATCH', path, { through: second });
  assert.equal((await owner.call('GET', 'notifications')).items.find(item => item.threadId === id)?.alreadyRead, true);
  await owner.call('PATCH', 'notifications', { id: 'feedback:' + id, read: false });
  assert.equal((await owner.call('GET', path)).unread, true);
  await owner.call('PATCH', 'notifications', { readAll: true });
  assert.equal((await owner.call('GET', path)).unread, false);
});

test('free creation and membership have separate account-wide limits, including concurrent requests', async t => {
  const createClient = await fixture(t);
  const free = createClient(), paid = createClient();
  const { id: freeId } = await free.register('quota-free@example.test');
  const { id: paidId } = await paid.register('quota-paid@example.test');
  const freeSpace = (await free.state()).workspaces[0].id;
  const { id: company } = await free.call('POST', 'workspaces', { name: 'บริษัท', type: 'organization' }, 201);
  const { id: team } = await paid.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const { id: otherTeam } = await paid.call('POST', 'workspaces', { name: 'ทีมที่สอง', type: 'group' }, 201);
  for (const workspaceId of [team, otherTeam]) {
    const { token } = await paid.call('POST', `workspaces/${workspaceId}/invites`, {});
    await free.call('POST', 'join', { token });
  }
  const activeUntil = new Date(Date.now() + 86400000).toISOString();
  await rows(paid.store, 'users').updateOne({ _id: paidId }, { $set: { paidUntil: activeUntil } });
  const projects = rows(free.store, 'projects');
  const sharedIds = [];
  for (let index = 0; index < 4; index++) {
    const workspaceId = index === 3 ? otherTeam : team;
    const { id } = await paid.call('POST', 'projects', { workspaceId, name: `โปรเจกต์ที่ได้รับเชิญ ${index}` }, 201);
    sharedIds.push(id);
  }
  const freeQuota = { plan: 'free', createdProjects: 0, projectLimit: 3, joinedProjects: 0, joinedLimit: 3, paidUntil: null };
  const add = async (id: string) => {
    const invite = await paid.call('PATCH', `projects/${id}/members`, { action: 'add', userId: freeId });
    if (invite.id) await free.call('PATCH', `collaboration/invitations/${invite.id}`, { action: 'accept' });
  };
  assert.deepEqual(await projectQuota(free.store, freeId), freeQuota);
  for (const id of sharedIds.slice(0, 2)) await add(id);
  const simultaneousJoins = await Promise.allSettled(sharedIds.slice(2).map(id => add(id)));
  assert.equal(simultaneousJoins.filter(result => result.status === 'fulfilled').length, 1);
  const refusedJoin = simultaneousJoins.find(result => result.status === 'rejected');
  assert.equal(refusedJoin?.reason.actual, 409);
  assert.match(refusedJoin?.reason.message, /บัญชีฟรีใช้โควตาเข้าร่วมส่วนตัวได้สูงสุด 3 โปรเจกต์/);
  const enrolled = (await free.state()).projects.filter(project => sharedIds.includes(project.id));
  assert.equal(enrolled.filter(project => project.memberIds.includes(freeId)).length, 3);
  const blockedProject = enrolled.find(project => !project.memberIds.includes(freeId)).id;
  await paid.call('PATCH', `projects/${blockedProject}/members`, { action: 'appoint-manager', userId: freeId });
  await free.acceptCollaboration(blockedProject, 'manager', 409);
  await paid.call('PATCH', `projects/${blockedProject}/assignees`, { assigneeIds: [freeId] });
  await free.acceptCollaboration(blockedProject, 'responsible', 409);
  const unchanged = (await paid.state()).projects.find(project => project.id === blockedProject);
  assert.deepEqual(unchanged.assigneeIds, []);
  assert.deepEqual(unchanged.memberIds, [paidId]);
  await paid.call('PATCH', `projects/${sharedIds[0]}/assignees`, { assigneeIds: [freeId] });
  await free.acceptCollaboration(sharedIds[0], 'responsible');
  const blockedCreation = { workspaceId: team, name: 'ผู้รับผิดชอบเกินโควตา', assigneeIds: [freeId] };
  const { id: createdWithPending } = await paid.call('POST', 'projects', blockedCreation, 201);
  await free.acceptCollaboration(createdWithPending, 'responsible', 409);
  assert.deepEqual((await projects.findOne({ _id: createdWithPending })).assigneeIds, []);
  await paid.call('DELETE', `projects/${createdWithPending}`);
  await add(sharedIds[0]);
  await paid.call('PATCH', `projects/${sharedIds[0]}/members`, { action: 'remove', userId: freeId });
  await add(blockedProject);
  assert.deepEqual(await projectQuota(free.store, freeId), { ...freeQuota, joinedProjects: 3 });
  assert.deepEqual(await projectQuota(paid.store, paidId), {
    plan: 'legacy_plus', createdProjects: 4, projectLimit: null, joinedProjects: 0, joinedLimit: null, paidUntil: activeUntil,
  });

  const legacyId = 'legacy-project';
  await projects.insertOne({ _id: legacyId, id: legacyId, workspaceId: freeSpace, name: 'โปรเจกต์เดิม', workflow: 'easy' });
  assert.deepEqual((await free.state()).projects.find(project => project.id === legacyId).assigneeIds, []);
  const created = await free.call('POST', 'projects', { workspaceId: company, name: 'โปรเจกต์บริษัท', creatorId: paidId }, 201);
  assert.equal((await projects.findOne({ _id: created.id })).creatorId, freeId);
  assert.equal((await projectQuota(free.store, freeId)).createdProjects, 2);
  const concurrent = await Promise.allSettled([
    free.call('POST', 'projects', { workspaceId: freeSpace, name: 'สร้างพร้อมกัน 1' }, 201),
    free.call('POST', 'projects', { workspaceId: company, name: 'สร้างพร้อมกัน 2' }, 201),
  ]);
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = concurrent.find(result => result.status === 'rejected');
  assert.equal(rejected?.reason.actual, 409);
  assert.match(rejected?.reason.message, /บัญชีฟรีสร้างได้สูงสุด 3 โปรเจกต์/);
  assert.equal((await projectQuota(free.store, freeId)).createdProjects, 3);
  await free.call('DELETE', `projects/${legacyId}`);
  await free.call('POST', 'projects', { workspaceId: freeSpace, name: 'สร้างเมื่อมีโควตาว่าง' }, 201);
  await rows(free.store, 'users').updateOne({ _id: freeId }, { $set: { individualPaidUntil: activeUntil } });
  await add(sharedIds[0]);
  assert.deepEqual(await projectQuota(free.store, freeId), {
    plan: 'individual', createdProjects: 3, projectLimit: 10, joinedProjects: 4, joinedLimit: null, paidUntil: activeUntil,
  });
  const individualPreview = await free.call('GET', `workspaces/${freeSpace}/project-quota`);
  assert.equal(individualPreview.plan, 'individual');
  assert.equal(individualPreview.createdProjects, 3);
  assert.equal(individualPreview.projectLimit, 10);

  const expired = new Date(Date.now() - 1000).toISOString();
  await rows(paid.store, 'users').updateOne({ _id: paidId }, { $set: { paidUntil: expired } });
  await paid.call('POST', 'projects', { workspaceId: team, name: 'หลังหมดอายุ' }, 409);
  assert.equal((await projectQuota(paid.store, paidId)).plan, 'free');
  assert.equal((await projectQuota(paid.store, paidId)).createdProjects, 4);
  assert.deepEqual((await paid.state()).projects.map(project => project.id).sort(), sharedIds.sort());
});

test('team members can create projects with their own quota and lose access when removed', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  await owner.register('member-create-owner@example.test');
  const { id: memberId } = await member.register('member-create@example.test');
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const quotaPath = `workspaces/${team}/project-quota`;
  await createClient().call('GET', quotaPath, undefined, 401);
  await member.call('GET', quotaPath, undefined, 404);
  const create = (name: string, expected = 201) => member.call('POST', 'projects', { workspaceId: team, name }, expected);
  await create('ก่อนเข้าทีม', 404);
  const { token } = await owner.call('POST', `workspaces/${team}/invites`, {});
  await member.call('POST', 'join', { token });
  assert.deepEqual(await member.call('GET', quotaPath), {
    workspaceName: 'ทีม', plan: 'free', createdProjects: 0, projectLimit: 3, lifetime: false,
  });
  const { id } = await create('โปรเจกต์ที่สมาชิกสร้าง');
  const created = await rows(member.store, 'projects').findOne({ _id: id });
  assert.equal(created.workspaceId, team);
  assert.equal(created.creatorId, memberId);
  assert.deepEqual(created.memberIds, [memberId]);
  assert.deepEqual(created.assigneeIds, []);
  assert.ok((await member.state()).projects.some(project => project.id === id));
  assert.ok((await owner.state()).projects.some(project => project.id === id));
  await member.call('PATCH', `projects/${id}`, { workflow: 'easy' });
  await member.call('DELETE', `projects/${id}`, undefined, 403);
  await owner.call('PATCH', `projects/${id}`, { workflow: 'normal' });
  await create('โปรเจกต์ที่สอง');
  await create('โปรเจกต์ที่สาม');
  assert.equal((await create('โควตาบัญชีเต็ม', 409)).code, 'project_creation_quota');
  assert.equal((await member.call('GET', quotaPath)).createdProjects, 3);
  assert.equal((await projectQuota(member.store, memberId)).createdProjects, 3);
  await owner.call('POST', `workspaces/${team}/remove-member`, { userId: memberId });
  await member.call('GET', quotaPath, undefined, 404);
  await create('หลังถูกนำออก', 404);
  assert.ok((await owner.state()).projects.some(project => project.id === id));

  const { id: company } = await owner.call('POST', 'workspaces', { name: 'องค์กร', type: 'organization' }, 201);
  await rows(owner.store, 'members').insertOne({ _id: 'fixture-org-member', workspaceId: company, userId: memberId, role: 'member' });
  await member.call('GET', `workspaces/${company}/project-quota`, undefined, 403);
  await member.call('POST', 'projects', { workspaceId: company, name: 'ไม่มีสิทธิ์สร้างในองค์กร' }, 403);
});

test('team-backed project joins preserve personal slots after expiry and use current coverage when joining again', async t => {
  const client = await fixture(t);
  const owner = client(), member = client();
  const { id: ownerId } = await owner.register('team-join-quota-owner@example.test');
  const { id: memberId } = await member.register('team-join-quota-member@example.test');
  const createTeam = async (name: string) => {
    const { id } = await owner.call('POST', 'workspaces', { name, type: 'group' }, 201);
    const { token } = await owner.call('POST', `workspaces/${id}/invites`, {});
    await member.call('POST', 'join', { token });
    return id;
  };
  const standard = await createTeam('ทีมฟรี');
  const yearly = await createTeam('ทีมรายปี');
  const lifetime = await createTeam('ทีมตลอดชีพ');
  const paidUntil = new Date(Date.now() + 86400000).toISOString();
  const expired = new Date(Date.now() - 1000).toISOString();
  const workspaces = rows(owner.store, 'workspaces');
  await rows(owner.store, 'users').updateOne({ _id: ownerId }, { $set: { individualPaidUntil: paidUntil } });
  await workspaces.updateOne({ _id: lifetime }, { $set: { teamProLifetime: true } });

  const createProject = async (workspaceId: string, name: string) =>
    (await owner.call('POST', 'projects', { workspaceId, name }, 201)).id;
  const inviteMember = async (id: string) =>
    (await owner.call('PATCH', `projects/${id}/members`, { action: 'add', userId: memberId })).id;
  const inviteHelper = async (id: string) => (await owner.call('POST', 'collaboration/invitations', {
    scopeType: 'project', scopeId: id, role: 'helper', recipientId: memberId,
  })).id;
  const accept = (id: string, expected = 200) => member.call('PATCH', `collaboration/invitations/${id}`, { action: 'accept' }, expected);
  const removeMember = (id: string) => owner.call('PATCH', `projects/${id}/members`, { action: 'remove', userId: memberId });
  const personalJoins = async () => (await member.call('GET', 'billing')).joinedProjects;
  const historicalProject = await createProject(yearly, 'เข้าร่วมก่อนเปิดใช้สิทธิ์ทีม');
  await accept(await inviteMember(historicalProject));
  assert.equal(await personalJoins(), 1);
  await workspaces.updateOne({ _id: yearly }, { $set: { paidUntil } });
  assert.equal(await personalJoins(), 0);
  await workspaces.updateOne({ _id: yearly }, { $set: { paidUntil: expired } });
  assert.equal(await personalJoins(), 1);
  await removeMember(historicalProject);
  await workspaces.updateOne({ _id: yearly }, { $set: { paidUntil } });

  const [first, second, third] = [
    await createProject(standard, 'โควตาส่วนตัว 1'),
    await createProject(standard, 'โควตาส่วนตัว 2'),
    await createProject(standard, 'โควตาส่วนตัว 3'),
  ];
  for (const id of [first, second, third]) await accept(await inviteMember(id));
  assert.equal(await personalJoins(), 3);

  const yearlyProject = await createProject(yearly, 'สมาชิกทีมรายปี');
  const helperProject = await createProject(yearly, 'ผู้ช่วยทีมรายปี');
  const laterProject = await createProject(yearly, 'คำเชิญก่อนหมดอายุ');
  const lifetimeProject = await createProject(lifetime, 'สมาชิกทีมตลอดชีพ');
  const { id: helperTask } = await owner.call('POST', 'tasks', { workspaceId: yearly, projectId: helperProject, title: 'งานของผู้ช่วย' }, 201);
  const yearlyInvite = await inviteMember(yearlyProject);
  const helperInvite = await inviteHelper(helperProject);
  const lifetimeInvite = await inviteMember(lifetimeProject);
  const laterInvite = await inviteMember(laterProject);
  await Promise.all([accept(yearlyInvite), accept(helperInvite), accept(lifetimeInvite)]);
  await accept(yearlyInvite);
  assert.equal(await personalJoins(), 3);

  await workspaces.updateOne({ _id: yearly }, { $set: { paidUntil: expired } });
  assert.equal(await personalJoins(), 3);
  assert.ok((await member.state()).projects.find(project => project.id === yearlyProject).memberIds.includes(memberId));
  await member.call('GET', `tasks/${helperTask}`);
  await accept(laterInvite, 409);
  await removeMember(first);
  await accept(laterInvite);
  assert.equal(await personalJoins(), 3);

  await removeMember(yearlyProject);
  const yearlyRejoin = await inviteMember(yearlyProject);
  await accept(yearlyRejoin, 409);
  await removeMember(second);
  await accept(yearlyRejoin);
  assert.equal(await personalJoins(), 3);

  await owner.call('PATCH', `collaboration/invitations/${helperInvite}`, { action: 'revoke' });
  const helperRejoin = await inviteHelper(helperProject);
  await accept(helperRejoin, 409);
  await removeMember(third);
  await accept(helperRejoin);
  assert.equal(await personalJoins(), 3);

  const { id: company } = await owner.call('POST', 'workspaces', { name: 'พื้นที่องค์กร', type: 'organization' }, 201);
  const movePath = `projects/${lifetimeProject}/move`;
  const moveTo = async (destinationId: string) => {
    const { review } = await owner.call('POST', movePath, { destinationId });
    await owner.call('POST', movePath, { destinationId, review });
  };
  await moveTo(company);
  const moved = await rows(owner.store, 'projects').findOne({ _id: lifetimeProject });
  assert.equal(moved?.workspaceId, company);
  assert.equal(moved?.teamJoinQuotaExemptUserIds, undefined);
  await moveTo(standard);
  await accept(await inviteMember(lifetimeProject), 409);
  assert.equal(await personalJoins(), 3);
});

test('project creation invites selected workspace assignees and enrolls them after consent', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assignee = createClient();
  const { id: ownerId } = await owner.register('project-assignees-owner@example.test');
  const { id: creatorId } = await creator.register('project-assignees-creator@example.test');
  const { id: assigneeId } = await assignee.register('project-assignees-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  const input = { workspaceId, name: 'โปรเจกต์ที่มีผู้รับผิดชอบ' };
  await creator.call('POST', 'projects', { ...input, assigneeIds: null }, 400);
  await creator.call('POST', 'projects', { ...input, assigneeIds: [assigneeId] }, 400);
  assert.equal(await rows(owner.store, 'projects').countDocuments({ workspaceId }), 0);

  await assignee.call('POST', 'join', { token });
  const { id } = await creator.call('POST', 'projects', { ...input, assigneeIds: [creatorId, assigneeId, assigneeId] }, 201);
  const path = `projects/${id}`;
  const project = async (client: typeof creator) => (await client.state()).projects.find(project => project.id === id);
  assert.deepEqual((await project(assignee)).assigneeIds, [creatorId]);
  await assignee.acceptCollaboration(id, 'responsible');
  const selected = await project(assignee);
  assert.equal(selected.creatorId, creatorId);
  assert.deepEqual(selected.assigneeIds, [creatorId, assigneeId].sort());
  assert.deepEqual(selected.memberIds, [creatorId, assigneeId]);
  assert.ok(!selected.memberIds.includes(ownerId));
  assert.deepEqual(selected.managerIds, []);
  await assignee.call('PATCH', path, { workflow: 'easy' }, 403);
  const { id: taskId } = await creator.call('POST', 'tasks', { workspaceId, projectId: id, title: 'งานแรก', assigneeIds: [assigneeId] }, 201);
  await assignee.acceptCollaboration(taskId, 'responsible');
  assert.deepEqual((await assignee.state()).tasks.find(task => task.id === taskId).assigneeIds, [assigneeId]);

  await creator.call('PATCH', `${path}/members`, { action: 'remove', userId: assigneeId });
  assert.deepEqual((await project(creator)).assigneeIds, [creatorId]);
  assert.deepEqual((await project(creator)).memberIds, [creatorId]);
});

test('project owners update responsibility while preserving members, manager roles, and task assignments', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assistant = createClient(), peer = createClient(), outsider = createClient();
  await owner.register('edit-assignees-owner@example.test');
  const { id: creatorId } = await creator.register('edit-assignees-creator@example.test');
  const { id: assistantId } = await assistant.register('edit-assignees-assistant@example.test');
  const { id: peerId } = await peer.register('edit-assignees-peer@example.test');
  const { id: outsiderId } = await outsider.register('edit-assignees-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const client of [creator, assistant, peer]) await client.call('POST', 'join', { token });
  const { id } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่แก้ผู้รับผิดชอบได้', assigneeIds: [creatorId] }, 201);
  const path = `projects/${id}`;
  const read = async () => (await owner.state()).projects.find(project => project.id === id);
  const save = (client: typeof creator, assigneeIds: string[], expected = 200) => client.call('PATCH', `${path}/assignees`, { assigneeIds }, expected);

  await creator.call('PATCH', `${path}/members`, { action: 'appoint-manager', userId: assistantId });
  await assistant.acceptCollaboration(id, 'manager');
  await save(assistant, [assistantId], 403);
  await save(peer, [peerId], 403);
  await save(outsider, [outsiderId], 404);
  await save(owner, [peerId, outsiderId], 400);
  await owner.call('PATCH', `${path}/assignees`, {}, 400);
  assert.deepEqual((await read()).assigneeIds, [creatorId]);
  assert.deepEqual((await read()).memberIds, [creatorId, assistantId]);

  assert.deepEqual(await save(creator, [creatorId, peerId, assistantId, peerId]), { ok: true });
  await assistant.acceptCollaboration(id, 'responsible');
  await peer.acceptCollaboration(id, 'responsible');
  const updated = await read();
  assert.deepEqual(updated.assigneeIds, [creatorId, peerId, assistantId].sort());
  assert.deepEqual(updated.memberIds, [creatorId, assistantId, peerId]);
  assert.deepEqual(updated.managerIds, [assistantId]);
  await save(peer, [peerId], 403);
  const { id: taskId } = await creator.call('POST', 'tasks', { workspaceId, projectId: id, title: 'งานที่มอบหมายแล้ว', assigneeIds: [peerId] }, 201);
  await peer.acceptCollaboration(taskId, 'responsible');

  await save(owner, []);
  const cleared = await read();
  assert.deepEqual(cleared.assigneeIds, [creatorId]);
  assert.deepEqual(cleared.memberIds, updated.memberIds);
  assert.deepEqual(cleared.managerIds, updated.managerIds);
  assert.deepEqual((await peer.state()).tasks.find(task => task.id === taskId).assigneeIds, [peerId]);
  await creator.call('PATCH', `${path}/assignees`, { action: 'withdraw' });
  const withdrawn = await read();
  assert.deepEqual(withdrawn.assigneeIds, []);
  assert.equal(withdrawn.creatorResponsibilityWithdrawn, true);
  assert.ok(withdrawn.memberIds.includes(creatorId));
  await save(owner, [creatorId]);
  assert.deepEqual((await read()).assigneeIds, []);
  await owner.call('PATCH', `${path}/members`, { action: 'set-role', userId: creatorId, role: 'member' }, 403);
  await owner.call('PATCH', `${path}/members`, { action: 'set-role', userId: peerId, role: 'responsible' });
  await peer.call('PATCH', `${path}/assignees`, { action: 'withdraw' });
  assert.deepEqual((await read()).assigneeIds, []);
  assert.ok((await read()).memberIds.includes(peerId));

  await owner.call('PATCH', `${path}/members`, { action: 'remove', userId: creatorId }, 403);
  await save(creator, [creatorId]);
  assert.ok((await read()).memberIds.includes(creatorId));
  assert.deepEqual((await read()).assigneeIds, []);
  await save(owner, [peerId]);
  await peer.acceptCollaboration(id, 'responsible');
  assert.deepEqual((await read()).assigneeIds, [peerId]);
});

test('project invitation suggestions exclude current roles and visible pending requests without mixing teams', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), member = createClient(), other = createClient(), outsider = createClient();
  const { id: ownerId } = await owner.register('invite-suggestions-owner@example.test');
  const { id: creatorId } = await creator.register('invite-suggestions-creator@example.test');
  const { id: memberId } = await member.register('invite-suggestions-member@example.test');
  const { id: otherId } = await other.register('invite-suggestions-other@example.test');
  const { id: outsiderId } = await outsider.register('invite-suggestions-outsider@example.test');
  await member.call('PATCH', 'profile', { username: 'team-member-one' });
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมตัวเลือกคำเชิญ', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const teammate of [creator, member, other]) await teammate.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบตัวเลือก' }, 201);
  const path = `projects/${projectId}/invitation-candidates`;
  const list = (client: typeof owner) => client.call('GET', path);
  await outsider.call('GET', path, undefined, 404);
  await outsider.call('GET', `${path}?includeIdentity=1`, undefined, 404);
  const forCreator = await list(creator);
  assert.ok(forCreator.responsible.includes(memberId));
  assert.ok(forCreator.responsible.includes(ownerId));
  assert.ok(!forCreator.responsible.some(id => [creatorId, outsiderId].includes(id)));
  assert.deepEqual(Object.keys(await list(member)), ['responsible']);
  assert.equal(forCreator.people, undefined);

  const { people, ...sameCandidates } = await creator.call('GET', `${path}?includeIdentity=1`);
  assert.deepEqual(sameCandidates, forCreator);
  assert.deepEqual(new Set(people.map(person => person.id)), new Set(Object.values(forCreator).flat()));
  assert.deepEqual(people.find(person => person.id === memberId), { id: memberId, username: 'team-member-one' });
  assert.deepEqual(people.find(person => person.id === otherId), { id: otherId, emailHint: 'i•••@e•••' });
  assert.ok(people.every(person => !Object.hasOwn(person, 'email')));
  const directory = (await creator.state()).people.filter(person => [memberId, otherId].includes(person.id));
  assert.deepEqual(directory.map(person => person.name), ['สมาชิก', 'สมาชิก']);
  assert.ok(directory.every(person => !Object.hasOwn(person, 'username') && !Object.hasOwn(person, 'emailHint')));
  const invite = (client: typeof creator, role: string, recipientId: string) => client.call('POST', 'collaboration/invitations', {
    scopeType: 'project', scopeId: projectId, role, recipientId,
  });
  const responsible = await invite(creator, 'responsible', memberId);
  const invited = await list(creator);
  assert.ok(!invited.responsible.includes(memberId));
  assert.ok(invited.member.includes(memberId));
  // A different sender cannot infer pending requests they are unable to see in their inbox.
  assert.ok((await list(other)).responsible.includes(memberId));
  const duplicate = await invite(other, 'responsible', memberId);
  assert.equal(duplicate.id, responsible.id);
  await creator.call('PATCH', `collaboration/invitations/${responsible.id}`, { action: 'cancel' });
  assert.ok((await list(creator)).responsible.includes(memberId));
  const second = await invite(creator, 'responsible', memberId);
  await member.call('PATCH', `collaboration/invitations/${second.id}`, { action: 'accept' });
  const accepted = await list(creator);
  assert.ok(!accepted.responsible.includes(memberId) && !accepted.member.includes(memberId) && !accepted.helper.includes(memberId));
  assert.ok(accepted.manager.includes(memberId) && accepted.advisor.includes(memberId));
  const advisorInvite = await invite(creator, 'advisor', otherId);
  assert.ok(!(await list(creator)).advisor.includes(otherId));
  assert.ok(!(await list(creator)).helper.includes(otherId));
  await other.call('PATCH', `collaboration/invitations/${advisorInvite.id}`, { action: 'accept' });
  assert.ok(!(await list(creator)).advisor.includes(otherId));
  assert.ok(!(await list(creator)).helper.includes(otherId));
});

test('withdrawing responsibility invalidates a stale confirmation and preserves a replacement grant', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), creator = makeClient(), guest = makeClient(), outsider = makeClient(), member = makeClient();
  await owner.register('withdraw-owner@example.test');
  const { id: creatorId } = await creator.register('withdraw-creator@example.test');
  const { id: guestId } = await guest.register('withdraw-guest@example.test');
  await outsider.register('withdraw-outsider@example.test');
  const { id: memberId } = await member.register('withdraw-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทบทวนการถอนตัว', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่เชิญผู้รับผิดชอบ' }, 201);
  const project = `projects/${projectId}`;
  const path = `${project}/assignees`;
  const review = (client: typeof owner, status = 200) => client.call('GET', `${path}?withdrawalReview=1`, undefined, status);
  const withdrawal = (client: typeof owner, review: string, status = 200) => client.call('PATCH', path, { action: 'withdraw', review }, status);
  const invitations = 'collaboration/invitations';
  async function inviteGuest() {
    const invite = await creator.call('POST', invitations, { scopeType: 'project', scopeId: projectId, role: 'responsible', identifier: 'withdraw-guest@example.test' });
    await owner.call('PATCH', `${invitations}/${invite.id}`, { action: 'approve' });
    await guest.call('PATCH', `${invitations}/${invite.id}`, { action: 'accept' });
    return invite.id;
  }
  const { id: taskId } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่ผู้รับผิดชอบเปิดได้' }, 201);
  const firstGrant = await inviteGuest();
  // Exercise the old write contract directly before checking the new review endpoint.
  assert.equal((await withdrawal(guest, '0'.repeat(64), 409)).code, 'project_role_changed');
  const initial = await review(guest);
  assert.match(initial.review, /^[a-f0-9]{64}$/);
  assert.equal(initial.keepsMembership, false);
  await review(outsider, 404);
  await review(owner, 404);
  await withdrawal(outsider, initial.review, 404);
  await owner.call('PATCH', `${invitations}/${firstGrant}`, { action: 'revoke' });
  const replacement = await inviteGuest();
  assert.notEqual(replacement, firstGrant);
  assert.equal((await withdrawal(guest, initial.review, 409)).code, 'project_role_changed');
  await guest.call('GET', `tasks/${taskId}`);
  const fresh = await review(guest);
  assert.notEqual(fresh.review, initial.review);
  await withdrawal(guest, fresh.review);
  await guest.call('GET', `tasks/${taskId}`, undefined, 404);
  assert.equal((await withdrawal(guest, fresh.review)).replayed, true);
  const nextGrant = await inviteGuest();
  assert.notEqual(nextGrant, replacement);
  assert.equal((await withdrawal(guest, fresh.review)).replayed, true);
  await guest.call('GET', `tasks/${taskId}`);
  assert.ok(!(await guest.state()).workspaces.some(space => space.id === workspaceId));

  const inviteMember = await creator.call('PATCH', `${project}/members`, { action: 'add', userId: memberId });
  await member.call('PATCH', `${invitations}/${inviteMember.id}`, { action: 'accept' });
  const setRole = (role: string) => owner.call('PATCH', `${project}/members`, { action: 'set-role', userId: memberId, role });
  await setRole('responsible');
  const memberReview = await review(member);
  assert.equal(memberReview.keepsMembership, true);
  await setRole('member');
  await setRole('responsible');
  assert.equal((await withdrawal(member, memberReview.review, 409)).code, 'project_role_changed');
  await withdrawal(member, (await review(member)).review);
  const own = (await member.state()).projects.find(item => item.id === projectId);
  assert.ok(own.memberIds.includes(memberId));
  assert.ok(!own.assigneeIds.includes(memberId));
  await withdrawal(creator, (await review(creator)).review);
  const projectAfter = (await creator.state()).projects.find(item => item.id === projectId);
  assert.equal(projectAfter.creatorId, creatorId);
  assert.equal(projectAfter.canManageManagers, true);
  assert.equal(projectAfter.canWithdrawResponsibility, false);
  const { events } = await owner.call('GET', `${project}/audit`);
  assert.equal(events.filter(event => event.before.projectResponsibility === true && event.after.projectResponsibility === false).length, 3);
  assert.ok(events.some(event => event.entityId === guestId && event.after.projectResponsibility === false));
});

test('project invitations keep advisors outside the team and limit contribution to their own task details', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), advisor = createClient(), internal = createClient();
  const { id: ownerId } = await owner.register('advisor-owner@example.test');
  const { id: creatorId } = await creator.register('advisor-creator@example.test');
  const externalEmail = 'advisor-guest@example.test';
  const { id: guestId } = await advisor.register(externalEmail);
  const { id: internalId } = await internal.register('advisor-internal@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมเชิญที่ปรึกษา', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const client of [creator, internal]) await client.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'งานที่ปรึกษา' }, 201);
  const { id: original } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานของผู้สร้าง' }, 201);
  const { id: otherProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์อื่น' }, 201);
  const { id: otherTask } = await owner.call('POST', 'tasks', { workspaceId, projectId: otherProjectId, title: 'งานของทีมอื่นในขอบเขต' }, 201);
  const project = `projects/${projectId}`;
  const invitations = 'collaboration/invitations';
  const request = await creator.call('POST', invitations, { scopeType: 'project', scopeId: projectId, role: 'advisor', identifier: externalEmail });
  assert.equal(request.status, 'pending_approval');
  await advisor.call('POST', `${project}/advisor-tasks`, { title: 'ยังไม่ได้รับสิทธิ์' }, 404);
  await owner.call('PATCH', `${invitations}/${request.id}`, { action: 'approve' });
  assert.ok(!(await advisor.state()).sharedProjects.some(entry => entry.id === projectId));
  await advisor.acceptCollaboration(projectId, 'advisor');
  const invited = await advisor.state();
  assert.ok(!invited.workspaces.some(entry => entry.id === workspaceId));
  assert.equal(invited.sharedProjects.find(entry => entry.id === projectId).advisor, true);
  assert.equal(invited.tasks.find(task => task.id === original).canEdit, false);
  await advisor.call('GET', `tasks/${otherTask}`, undefined, 404);
  await advisor.call('GET', `${project}/guests`, undefined, 404);
  await advisor.call('POST', `projects/${otherProjectId}/advisor-tasks`, { title: 'ข้ามสิทธิ์' }, 404);
  await advisor.call('POST', `${project}/advisor-tasks`, { title: 'เกินขอบเขต', priority: 'high' }, 403);
  const advisorDraft = { title: 'งานที่ปรึกษา', description: 'บันทึกการประเมิน', requestId: 'c'.repeat(32) };
  const { id: created } = await advisor.call('POST', `${project}/advisor-tasks`, advisorDraft, 201);
  assert.deepEqual(await advisor.call('POST', `${project}/advisor-tasks`, advisorDraft, 201), { id: created });
  assert.equal((await advisor.state()).tasks.find(task => task.id === created).canEditAsAdvisor, true);
  const advisorPath = `tasks/${created}/advisor-details`;
  const advisorDetail = await advisor.call('GET', `tasks/${created}?includeDraftContext=1`);
  const advisorEdit = {
    version: advisorDetail.version, description: 'ประเมินแล้ว',
    expectedField: { field: 'description', value: advisorDetail.descriptionRevision }
  };
  assert.equal((await advisor.call('PATCH', advisorPath, { ...advisorEdit, expectedDraftScope: '0'.repeat(64) }, 409)).code, 'task_draft_scope_changed');
  await advisor.call('PATCH', advisorPath, { ...advisorEdit, expectedDraftScope: advisorDetail.draftScope });
  await advisor.call('PATCH', `tasks/${created}/advisor-details`, { version: 2, status: 'doing' }, 403);
  await advisor.call('PATCH', `tasks/${original}/advisor-details`, { version: 1, title: 'แก้งานคนอื่น' }, 403);
  await advisor.call('POST', `tasks/${created}/comments`, { body: 'ส่งความคิดเห็น' }, 403);
  await advisor.call('PATCH', `tasks/${created}`, { version: 2, title: 'ใช้สิทธิ์แก้ไขทั่วไป' }, 403);
  await advisor.call('DELETE', `tasks/${created}`, { version: 2 }, 403);
  assert.equal((await creator.call('GET', `tasks/${created}`)).description, 'ประเมินแล้ว');

  const internalInvite = await creator.call('POST', invitations, { scopeType: 'project', scopeId: projectId, role: 'advisor', recipientId: internalId });
  await internal.acceptCollaboration(projectId, 'advisor');
  const nested = await internal.call('POST', `${project}/advisor-tasks`, { title: 'ที่ปรึกษาที่เป็นสมาชิกทีม' }, 201);
  await internal.call('PATCH', `tasks/${nested.id}/advisor-details`, { version: 1, title: 'ปรับชื่องาน' });
  await internal.call('POST', `tasks/${nested.id}/comments`, { body: 'ขยายสิทธิ์ผ่านผู้สร้างการ์ด' }, 403);
  await internal.call('POST', invitations, { scopeType: 'task', scopeId: nested.id, role: 'helper', identifier: externalEmail }, 403);
  const state = await owner.state();
  assert.deepEqual(state.workspaces.find(entry => entry.id === workspaceId).ownerIds, [ownerId]);
  assert.deepEqual(state.projects.find(entry => entry.id === projectId).memberIds, [creatorId]);
  assert.ok(!await rows(owner.store, 'members').findOne({ workspaceId, userId: guestId }));
  assert.equal((await owner.call('GET', `${project}/guests`)).find(entry => entry.id === request.id).role, 'advisor');
  await creator.call('PATCH', `${project}/guests`, { id: request.id, action: 'set-role', role: 'helper' }, 403);
  const changeGuest = (id: string, action: string, expectedRole?: string, role?: string, status = 200) =>
    owner.call('PATCH', `${project}/guests`, { id, action, expectedRole, role }, status);
  await changeGuest(request.id, 'set-role', 'advisor', 'helper');
  assert.equal((await changeGuest(request.id, 'remove', 'advisor', undefined, 409)).code, 'project_role_changed');
  assert.equal((await changeGuest(request.id, 'set-role', 'advisor', 'responsible', 409)).code, 'project_role_changed');
  assert.equal((await advisor.state()).tasks.find(task => task.id === original).canEdit, true);
  await changeGuest(request.id, 'remove', 'helper');
  await advisor.call('GET', `tasks/${created}`, undefined, 404);
  const replacement = await owner.call('POST', invitations, { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: externalEmail });
  await advisor.acceptCollaboration(projectId, 'helper');
  await changeGuest(request.id, 'remove');
  assert.equal((await changeGuest(request.id, 'remove', 'helper', undefined, 409)).code, 'project_role_changed');
  assert.ok((await owner.call('GET', `${project}/guests`)).some(entry => entry.id === replacement.id && entry.role === 'helper'));
  assert.equal((await advisor.state()).tasks.find(task => task.id === original).canEdit, true);
  const revocations = async () => (await owner.call('GET', `${project}/audit?entity=sharing&action=decision`)).events
    .filter(event => event.after.status === 'revoked');
  assert.equal((await revocations()).length, 1);
  await changeGuest(replacement.id, 'remove', 'helper');
  assert.equal((await revocations()).length, 2);
  await advisor.call('POST', `${project}/advisor-tasks`, advisorDraft, 404);
  await creator.call('PATCH', `${project}/guests`, { id: internalInvite.id, action: 'remove' });
  await internal.call('POST', `${project}/advisor-tasks`, { title: 'สร้างหลังถอนสิทธิ์' }, 404);
});

test('project assistance roles stay exclusive and legacy pairs require reviewed consolidation', async t => {
  const client = await fixture(t);
  const owner = client(), creator = client(), guest = client();
  const { id: ownerId } = await owner.register('assist-roles-owner@example.test');
  await creator.register('assist-roles-creator@example.test');
  const email = 'assist-roles-guest@example.test';
  const { id: guestId } = await guest.register(email);
  await guest.call('PATCH', 'profile', { username: 'assist-roles-guest' });
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมผู้ช่วยและที่ปรึกษา', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  const title = 'เลือกบทบาทร่วมงาน';
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: title }, 201);
  const { id: taskId } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานของโปรเจกต์' }, 201);
  const invitations = 'collaboration/invitations';
  const grants = rows(owner.store, 'collaboration_invitations');
  async function historicalGrant(role: string, status: string, expiresAt = Date.now() + 60000, knownAccount = true) {
    const id = randomUUID();
    await grants.insertOne({
      _id: id, scopeType: 'project', scopeId: projectId, projectId, workspaceId, parentId: null, title,
      ...(knownAccount ? { recipientId: guestId } : {}), recipientEmail: email, role, requiresMembership: false,
      includeDescendants: true, inviterId: ownerId, approvedBy: ownerId,
      status, createdAt: new Date().toISOString(), expiresAt, delivery: 'account', audit: [], applied: {}
    });
    return id;
  }
  await historicalGrant('helper', 'pending_acceptance', Date.now() - 1000);
  const input = { scopeType: 'project', scopeId: projectId, role: 'advisor', identifier: email, requestId: 'e'.repeat(32) };
  const unbound = await historicalGrant('helper', 'pending_acceptance', Date.now() + 60000, false);
  assert.equal((await creator.call('POST', invitations, input, 409)).code, 'project_assist_role_conflict');
  await owner.call('PATCH', `${invitations}/${unbound}`, { action: 'cancel' });
  const advisor = await creator.call('POST', invitations, input);
  assert.equal(advisor.status, 'pending_approval');
  assert.deepEqual(await creator.call('POST', invitations, input), advisor);
  const opposite = { ...input, role: 'helper', identifier: 'assist-roles-guest', requestId: 'f'.repeat(32) };
  const pendingConflict = await owner.call('POST', invitations, opposite, 409);
  assert.equal(pendingConflict.code, 'project_assist_role_conflict');
  assert.deepEqual(Object.keys(pendingConflict).sort(), ['code', 'error']);
  await owner.call('PATCH', `${invitations}/${advisor.id}`, { action: 'approve' });
  await guest.call('PATCH', `${invitations}/${advisor.id}`, { action: 'accept' });
  assert.equal((await owner.call('POST', invitations, opposite, 409)).code, 'project_assist_role_conflict');
  const pending = await historicalGrant('helper', 'pending_acceptance');
  assert.equal((await guest.call('PATCH', `${invitations}/${pending}`, { action: 'accept' }, 409)).code, 'project_assist_role_conflict');
  assert.equal((await grants.findOne({ _id: pending })).status, 'pending_acceptance');
  const waitingApproval = await historicalGrant('helper', 'pending_approval');
  assert.equal((await owner.call('PATCH', `${invitations}/${waitingApproval}`, { action: 'approve' }, 409)).code, 'project_assist_role_conflict');
  await guest.call('PATCH', `tasks/${taskId}`, { version: 1, title: 'ยังไม่มีสิทธิ์แก้งาน' }, 403);

  const other = await owner.call('POST', invitations, { ...input, role: 'responsible', requestId: 'a'.repeat(32) });
  const helper = await historicalGrant('helper', 'accepted');
  assert.equal((await creator.call('POST', invitations, input)).id, advisor.id);
  const guests = `projects/${projectId}/guests`;
  const [overlap] = await owner.call('GET', guests);
  assert.deepEqual(overlap.assistRoles, ['helper', 'advisor']);
  assert.match(overlap.assistRevision, /^[a-f0-9]{64}$/);
  assert.equal(overlap.canRemove, false);
  assert.equal((await owner.call('GET', guests)).length, 1);
  const change = { id: overlap.id, action: 'set-role', role: 'advisor', expectedRole: overlap.role };
  const outdated = await owner.call('PATCH', guests, { ...change, expectedAssistRevision: '0'.repeat(64) }, 409);
  assert.equal(outdated.code, 'project_role_changed');
  assert.equal((await grants.findOne({ _id: pending })).status, 'pending_acceptance');
  assert.equal((await grants.findOne({ _id: helper })).status, 'accepted');
  await owner.call('PATCH', guests, { ...change, expectedAssistRevision: overlap.assistRevision });
  assert.equal((await grants.findOne({ _id: advisor.id })).status, 'accepted');
  assert.equal((await grants.findOne({ _id: helper })).status, 'revoked');
  assert.equal((await grants.findOne({ _id: pending })).status, 'cancelled');
  assert.equal((await grants.findOne({ _id: waitingApproval })).status, 'cancelled');
  assert.equal((await grants.findOne({ _id: other.id })).status, 'pending_acceptance');
  const [single] = await owner.call('GET', guests);
  assert.equal(single.role, 'advisor');
  assert.equal(single.canRemove, true);
  assert.equal(single.assistRevision, undefined);
  assert.ok(!(await guest.state()).workspaces.some(space => space.id === workspaceId));
  await guest.call('PATCH', `tasks/${taskId}`, { version: 1, title: 'ที่ปรึกษาแก้งานเดิมไม่ได้' }, 403);
});

test('project creators can appoint assistants with management limited to their project', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), assistant = createClient(), peer = createClient();
  const { id: ownerId } = await owner.register('assistant-owner@example.test');
  const { id: creatorId } = await creator.register('assistant-creator@example.test');
  const { id: assistantId } = await assistant.register('assistant-member@example.test');
  const { id: peerId } = await peer.register('assistant-peer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีม', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const client of [creator, assistant]) await client.call('POST', 'join', { token });
  const { id } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทีม' }, 201);
  const { id: otherId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์อื่น' }, 201);
  const path = `projects/${id}`;
  const membership = (client: typeof creator, action: string, userId: string, expected = 200) =>
    client.call('PATCH', `${path}/members`, { action, userId }, expected);
  const project = async (client: typeof creator) => (await client.state()).projects.find(project => project.id === id);

  assert.equal((await project(creator)).creatorId, creatorId);
  assert.equal((await project(creator)).canManageManagers, true);
  await membership(creator, 'remove', ownerId, 403);
  await membership(creator, 'remove-manager', ownerId, 403);
  await membership(assistant, 'appoint-manager', assistantId, 403);
  await membership(creator, 'appoint-manager', peerId, 400);
  await peer.call('POST', 'join', { token });
  await membership(creator, 'appoint-manager', assistantId);
  await membership(creator, 'appoint-manager', assistantId);
  await assistant.acceptCollaboration(id, 'manager');
  const appointed = await project(assistant);
  assert.deepEqual(appointed.managerIds, [assistantId]);
  assert.deepEqual(appointed.memberIds, [creatorId, assistantId]);
  assert.equal(appointed.canManage, true);
  assert.equal(appointed.canManageManagers, false);
  assert.equal((await projectQuota(assistant.store, assistantId)).joinedProjects, 1);

  await assistant.call('PATCH', path, { workflow: 'easy', color: '#3a7d50' });
  assert.equal((await project(owner)).color, '#3a7d50');
  await membership(assistant, 'add', peerId);
  await peer.acceptCollaboration(id, 'member');
  await membership(assistant, 'remove', peerId);
  assert.ok(!(await project(owner)).memberIds.includes(peerId));
  await membership(assistant, 'appoint-manager', peerId, 403);
  await membership(assistant, 'remove-manager', assistantId, 403);
  await membership(assistant, 'remove', creatorId, 403);
  await membership(owner, 'appoint-manager', peerId);
  await peer.acceptCollaboration(id, 'manager');
  await membership(assistant, 'remove', peerId, 403);
  const editPeer = (action: string, expectedRole: string, changeRole?: string, status = 200) =>
    owner.call('PATCH', `${path}/members`, { action, userId: peerId, expectedRole, role: changeRole }, status);
  assert.equal((await editPeer('remove', 'member', undefined, 409)).code, 'project_role_changed');
  assert.equal((await editPeer('set-role', 'member', 'responsible', 409)).code, 'project_role_changed');
  assert.ok((await project(owner)).managerIds.includes(peerId));
  await assistant.call('PATCH', `projects/${otherId}`, { workflow: 'easy' }, 403);
  await assistant.call('PATCH', `workspaces/${workspaceId}`, { name: 'เปลี่ยนชื่อทีม' }, 403);
  await assistant.call('DELETE', path, undefined, 403);

  await membership(creator, 'remove-manager', assistantId);
  const demoted = await project(assistant);
  assert.deepEqual(demoted.managerIds, [peerId]);
  assert.ok(demoted.memberIds.includes(assistantId));
  assert.equal(demoted.canManage, false);
  await assistant.call('PATCH', path, { workflow: 'normal' }, 403);
  await membership(creator, 'appoint-manager', assistantId);
  await assistant.acceptCollaboration(id, 'manager');
  await membership(creator, 'remove', assistantId);
  assert.ok(!(await project(assistant)).memberIds.includes(assistantId));
  assert.deepEqual((await project(owner)).managerIds, [peerId]);
  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: peerId });
  assert.deepEqual((await project(owner)).managerIds, []);
  await peer.call('PATCH', path, { workflow: 'normal' }, 404);
  await membership(owner, 'appoint-manager', assistantId);
  await assistant.acceptCollaboration(id, 'manager');
  await membership(owner, 'remove', creatorId, 403);
  await membership(owner, 'remove-manager', creatorId, 403);
  assert.ok((await project(creator)).memberIds.includes(creatorId));
  assert.equal((await project(creator)).canManageManagers, true);
  await membership(assistant, 'add', creatorId, 403);
});

test('accepted invitation revocation preserves current owner and creator project roles', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), creator = createClient(), coOwner = createClient();
  const { id: ownerId } = await owner.register('protected-grant-owner@example.test');
  const creatorEmail = 'protected-grant-creator@example.test';
  const { id: creatorId } = await creator.register(creatorEmail);
  const coOwnerEmail = 'protected-grant-coowner@example.test';
  const { id: coOwnerId } = await coOwner.register(coOwnerEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมบทบาทคงที่' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  await coOwner.call('POST', 'join', { token });
  const name = 'โปรเจกต์บทบาทคงที่';
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name }, 201);
  await rows(owner.store, 'members').updateOne({ workspaceId, userId: coOwnerId }, { $set: { role: 'owner' } });
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { memberIds: coOwnerId, managerIds: coOwnerId } });

  const invitations = rows(owner.store, 'collaboration_invitations');
  function acceptedGrant(recipientId: string, recipientEmail: string, role: string, applied: Record<string, boolean>) {
    const id = randomUUID();
    return invitations.insertOne({
      _id: id, scopeType: 'project', scopeId: projectId, projectId, workspaceId, parentId: null, title: name,
      recipientId, recipientEmail, role, applied, inviterId: ownerId, requiresMembership: true, includeDescendants: true,
      status: 'accepted', delivery: 'account', createdAt: new Date().toISOString(), expiresAt: Date.now() + 86400000, audit: [],
    }).then(() => id);
  }
  const creatorGrant = await acceptedGrant(creatorId, creatorEmail, 'member', { projectMember: true });
  const ownerGrant = await acceptedGrant(coOwnerId, coOwnerEmail, 'manager', { projectMember: true, projectManager: true });
  const route = 'collaboration/invitations';
  const sentActions = async (id: string) => (await owner.call('GET', route)).sent.find(invite => invite.id === id).actions;
  assert.deepEqual(await sentActions(creatorGrant), []);
  assert.deepEqual(await sentActions(ownerGrant), []);
  await owner.call('PATCH', `${route}/${creatorGrant}`, { action: 'revoke' }, 403);
  await owner.call('PATCH', `${route}/${ownerGrant}`, { action: 'revoke' }, 403);
  assert.equal((await invitations.findOne({ _id: creatorGrant })).status, 'accepted');
  assert.equal((await invitations.findOne({ _id: ownerGrant })).status, 'accepted');

  const remainingGrant = await acceptedGrant(creatorId, creatorEmail, 'responsible', {});
  assert.deepEqual(await sentActions(creatorGrant), ['revoke']);
  await owner.call('PATCH', `${route}/${creatorGrant}`, { action: 'revoke' });
  assert.equal((await invitations.findOne({ _id: remainingGrant })).applied.projectMember, true);
  assert.deepEqual(await sentActions(remainingGrant), []);
  const current = (await creator.state()).projects.find(project => project.id === projectId);
  assert.equal(current.canManageManagers, true);
  assert.ok(current.memberIds.includes(creatorId));
  assert.ok(current.managerIds.includes(coOwnerId));
});

test('individual creation frees a slot only at 100% and respects reopened projects', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  const { id: ownerId } = await owner.register('quota-individual@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const individualPaidUntil = new Date(Date.now() + 86400000).toISOString();
  await rows(owner.store, 'users').updateOne({ _id: ownerId }, { $set: { individualPaidUntil } });
  const create = (name: string, expected = 201) => owner.call('POST', 'projects', { workspaceId, name, workflow: 'easy' }, expected);
  const { id: projectId } = await create('โปรเจกต์เดิม');
  for (let index = 1; index < 10; index++) await create(`โปรเจกต์ ${index}`);
  await create('โปรเจกต์ที่ 11', 409);
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const { id: cardId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'การ์ด' }, 201);
  const { id: childId } = await owner.call('POST', 'tasks', { workspaceId, parentId: cardId, title: 'งานย่อย' }, 201);
  await owner.advance(childId, 'cancelled');
  await owner.advance(parentId, 'doing');
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 10);
  await create('งานย่อยยังไม่เสร็จ', 409);
  await owner.advance(childId, 'done');
  await owner.advance(parentId, 'done');
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $unset: { creatorId: '', incompleteSince: '' } });
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 9);
  await create('สร้างหลังงานเดิมเสร็จ');
  await owner.advance(childId, 'todo');
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 11);
  await create('งานเดิมเปิดใหม่', 409);
  const child = (await owner.state()).tasks.find(task => task.id === childId);
  await owner.call('DELETE', `tasks/${childId}`, { version: child.version });
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 10);
});

test('team quota is per subscribed workspace and blocks moves that exceed either quota', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  const { id: ownerId } = await owner.register('quota-team@example.test');
  const { id: memberId } = await member.register('quota-team-member@example.test');
  const { id: team } = await owner.call('POST', 'workspaces', { name: 'ทีมแบบชำระเงิน', type: 'group' }, 201);
  const { id: company } = await owner.call('POST', 'workspaces', { name: 'บริษัท', type: 'organization' }, 201);
  const { id: otherTeam } = await owner.call('POST', 'workspaces', { name: 'ทีมอีกแห่ง', type: 'group' }, 201);
  const paidUntil = new Date(Date.now() + 86400000).toISOString();
  const workspaces = rows(owner.store, 'workspaces');
  await workspaces.updateOne({ _id: team }, { $set: { paidUntil } });
  const create = (workspaceId: string, name: string, expected = 201) =>
    owner.call('POST', 'projects', { workspaceId, name, workflow: 'easy' }, expected);
  const { id: companyProject } = await create(company, 'โปรเจกต์บริษัท');
  await create(otherTeam, 'โปรเจกต์ทีมแห่งอื่น');
  await create(company, 'โปรเจกต์บริษัท 2');
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 3);
  await create(otherTeam, 'ทีมแห่งอื่นยังใช้โควตาบัญชี', 409);
  const { id: teamProject } = await create(team, 'โปรเจกต์ของทีม');
  await rows(owner.store, 'projects').insertMany(Array.from({ length: 48 }, (_, index) => ({
    _id: `team-existing-${index}`, id: `team-existing-${index}`, workspaceId: team, name: `โปรเจกต์ทีม ${index}`, creatorId: ownerId, memberIds: [ownerId],
  })));
  const { token } = await owner.call('POST', `workspaces/${team}/invites`, {});
  await member.call('POST', 'join', { token });
  const personal = (await member.state()).workspaces.find(workspace => workspace.type === 'personal').id;
  for (let index = 0; index < 3; index++) await member.call('POST', 'projects', { workspaceId: personal, name: `โปรเจกต์ส่วนตัว ${index}` }, 201);
  const { id: lastProject } = await member.call('POST', 'projects', { workspaceId: team, name: 'โปรเจกต์ที่ 50' }, 201);
  const teamQuota = () => teamProjectQuota(owner.store, { _id: team, paidUntil });
  assert.deepEqual(await teamQuota(), { createdProjects: 50, projectLimit: 50, paidUntil, lifetime: false });
  assert.deepEqual(await member.call('GET', `workspaces/${team}/project-quota`), {
    workspaceName: 'ทีมแบบชำระเงิน', plan: 'team', createdProjects: 50, projectLimit: 50, lifetime: false,
  });
  await create(team, 'โปรเจกต์ที่ 51', 409);
  await member.call('POST', 'projects', { workspaceId: team, name: 'เกินโควตาทีม' }, 409);
  assert.equal((await projectQuota(member.store, memberId)).createdProjects, 3);
  await member.call('POST', `workspaces/${team}/leave`, {});
  assert.equal((await projectQuota(member.store, memberId)).createdProjects, 3);
  const move = async (projectId: string, destinationId: string, expected: number) => {
    const path = `projects/${projectId}/move`;
    const { review } = await owner.call('POST', path, { destinationId });
    await owner.call('POST', path, { destinationId, review }, expected);
  };
  await move(companyProject, team, 409);
  await move(lastProject, company, 409);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId: team, projectId: teamProject, title: 'งานที่เสร็จ' }, 201);
  await owner.advance(taskId, 'done');
  assert.equal((await teamQuota()).createdProjects, 49);
  await move(companyProject, team, 200);
  assert.equal((await teamQuota()).createdProjects, 50);
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 2);
  await move(lastProject, company, 409);
  await workspaces.updateOne({ _id: team }, { $set: { paidUntil: new Date(Date.now() - 1000).toISOString() } });
  assert.ok((await projectQuota(owner.store, ownerId)).createdProjects > 50);
  assert.equal((await projectQuota(member.store, memberId)).createdProjects, 4);
  await create(team, 'หลังทีมหมดอายุ', 409);
  await workspaces.updateOne({ _id: team }, { $set: { teamProLifetime: true } });
  assert.deepEqual(await owner.call('GET', `workspaces/${team}/project-quota`), {
    workspaceName: 'ทีมแบบชำระเงิน', plan: 'team', createdProjects: 50, projectLimit: 50, lifetime: true,
  });
  assert.equal((await projectQuota(owner.store, ownerId)).createdProjects, 2);
  assert.equal((await projectQuota(member.store, memberId)).createdProjects, 3);
  await create(team, 'เต็มโควตาทีม Pro ถาวร', 409);
  await create(otherTeam, 'โควตาคงเหลือของบัญชี');
  await create(otherTeam, 'เกินโควตาทีมอื่น', 409);
  assert.equal((await owner.state()).projects.find(project => project.id === companyProject).workspaceId, team);
});

test('project activity preserves the unfinished period until all active tasks reach done', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  await owner.register('project-activity@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const create = name => owner.call('POST', 'projects', { workspaceId, name, workflow: 'easy' }, 201);
  const { id: source } = await create('ต้นทาง');
  const { id: destination } = await create('ปลายทาง');
  const projects = rows(owner.store, 'projects');
  const project = id => projects.findOne({ _id: id });
  const periodStart = '2024-01-01T00:00:00.000Z';
  assert.equal((await project(source)).createdAt, (await project(source)).incompleteSince);
  await projects.updateOne({ _id: source }, { $set: { lastActivityAt: periodStart, incompleteSince: periodStart } });
  const { id: taskId } = await owner.call('POST', 'tasks', { title: 'งานหลัก', workspaceId, projectId: source }, 201);
  const { id: cardId } = await owner.call('POST', 'tasks', { title: 'การ์ด', workspaceId, parentId: taskId }, 201);
  const { id: childId } = await owner.call('POST', 'tasks', { title: 'งานย่อย', workspaceId, parentId: cardId }, 201);
  await owner.advance(taskId, 'doing');
  assert.equal((await project(source)).incompleteSince, periodStart);
  assert.ok((await project(source)).lastActivityAt > periodStart);
  await owner.advance(childId, 'done');
  await owner.advance(taskId, 'done');
  assert.equal((await project(source)).incompleteSince, null);
  await owner.call('POST', `tasks/${childId}/comments`, { body: 'ความคิดเห็นหลังเสร็จงาน' }, 201);
  assert.equal((await project(source)).incompleteSince, null);

  const state = () => owner.state();
  const version = async (id, trash = false) => (await state())[trash ? 'trash' : 'tasks'].find(row => row.id === id).version;
  await owner.call('PATCH', `tasks/${taskId}`, { version: await version(taskId), projectId: destination });
  assert.equal((await project(destination)).incompleteSince, null);
  assert.ok((await project(source)).incompleteSince > periodStart);
  await owner.call('DELETE', `tasks/${taskId}`, { version: await version(taskId) });
  const emptiedAt = (await project(destination)).incompleteSince;
  assert.ok(emptiedAt > periodStart);
  await owner.call('POST', `tasks/${taskId}/restore`, { version: await version(taskId, true) });
  assert.equal((await project(destination)).incompleteSince, null);
  await owner.advance(childId, 'todo');
  assert.ok((await project(destination)).incompleteSince >= emptiedAt);
});

test('workspace deletion preserves the account workspace and removes access and related data', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), member = createClient(), guest = createClient(), anonymous = createClient();
  const { id: ownerId } = await owner.register('workspace-owner@example.test');
  await member.register('workspace-member@example.test');
  const guestEmail = 'workspace-guest@example.test';
  await guest.register(guestEmail);
  const [personal] = (await owner.state()).workspaces;
  assert.equal(personal.canDelete, false);
  await owner.call('DELETE', `workspaces/${personal.id}`, undefined, 409);

  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมสำหรับทดสอบ', type: 'group' }, 201);
  const path = `workspaces/${workspaceId}`;
  const { token: memberToken } = await owner.call('POST', `${path}/invites`, {});
  const { token: unusedToken } = await owner.call('POST', `${path}/invites`, {});
  await member.call('POST', 'join', { token: memberToken });
  assert.equal((await owner.state()).workspaces.find(workspace => workspace.id === workspaceId).canDelete, true);
  assert.equal((await member.state()).workspaces.find(workspace => workspace.id === workspaceId).canDelete, false);
  await member.call('DELETE', path, undefined, 403);
  await anonymous.call('DELETE', path, undefined, 401);

  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ในทีม' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่แชร์', assigneeIds: [ownerId] }, 201);
  const { id: trashId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานในถังขยะ' }, 201);
  const { id: keepId } = await owner.call('POST', 'tasks', { workspaceId: personal.id, title: 'งานส่วนตัวที่เก็บไว้' }, 201);
  const { version } = (await owner.state()).tasks.find(task => task.id === trashId);
  await owner.call('DELETE', `tasks/${trashId}`, { version });
  const { id: folderId } = await owner.call('POST', 'task-folders', { name: 'โฟลเดอร์ส่วนตัว' });
  await owner.call('PATCH', `tasks/${taskId}/folder`, { folderId });
  await owner.call('POST', `tasks/${taskId}/comments`, { body: 'ความคิดเห็นในทีม' }, 201);
  const { link } = await owner.call('POST', `tasks/${taskId}/shares`, { email: guestEmail, role: 'view', delivery: 'link' });
  await guest.call('POST', 'task-shares/accept', { token: link.split('=')[1] });
  await guest.call('GET', `tasks/${taskId}`);

  await owner.call('DELETE', path);
  await owner.call('DELETE', path, undefined, 404);
  await guest.call('POST', 'join', { token: unusedToken }, 404);
  await guest.call('GET', `tasks/${taskId}`, undefined, 404);
  const state = await owner.state();
  assert.deepEqual(state.workspaces.map(workspace => workspace.id), [personal.id]);
  assert.deepEqual(state.tasks.map(task => task.id), [keepId]);
  assert.deepEqual(state.taskFolders.map(folder => folder.id), [folderId]);
  assert.deepEqual(state.trash, []);
  assert.deepEqual(state.projects, []);
  assert.ok(!(await member.state()).workspaces.some(workspace => workspace.id === workspaceId));
  const ids = { taskId: { $in: [taskId, trashId] } };
  for (const name of ['assignments', 'history', 'comments', 'task_folder_links']) {
    assert.equal(await rows(owner.store, name).countDocuments(ids), 0, name);
  }

  for (const type of ['personal', 'organization']) {
    const { id } = await owner.call('POST', 'workspaces', { name: type, type }, 201);
    assert.equal((await owner.state()).workspaces.find(workspace => workspace.id === id).canDelete, true);
    await owner.call('DELETE', `workspaces/${id}`);
  }
  const demo = createClient();
  await demo.call('POST', 'demo', {});
  assert.ok((await demo.state()).workspaces.every(workspace => !workspace.canDelete));
  await demo.call('DELETE', `workspaces/${(await demo.state()).workspaces[0].id}`, undefined, 403);
});

test('external task sharing is scoped, account-bound and revocable in personal and team projects', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), guest = createClient(), stranger = createClient();
  await owner.register('share-owner@example.test');
  const guestEmail = 'share-guest@example.test';
  await guest.register(guestEmail);
  await stranger.register('share-stranger@example.test');
  const personalId = (await owner.state()).workspaces[0].id;
  const { id: teamId } = await owner.call('POST', 'workspaces', { name: 'ทีมภายใน', type: 'group' }, 201);

  for (const workspaceId of [personalId, teamId]) {
    const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ภายใน' }, 201);
    const create = async (title: string, parentId?: string) => (await owner.call('POST', 'tasks', { workspaceId, projectId, title, parentId }, 201)).id;
    const parent = await create('งานแม่ภายใน');
    const shared = await create('งานที่แชร์', parent);
    const sibling = await create('งานอื่นภายใน', parent);
    const child = await create('งานย่อยที่แชร์', shared);
    const sharesPath = `tasks/${shared}/shares`;
    assert.equal((await owner.state()).tasks.find(task => task.id === shared).canShare, true);
    assert.deepEqual(await owner.call('GET', sharesPath), { shares: [], emailAvailable: false });
    const { link } = await owner.call('POST', sharesPath, { email: guestEmail, role: 'view', delivery: 'link' });
    const token = link.split('=')[1];
    assert.match(link, /^\/workspace#task-invite=[a-f0-9]{64}$/);
    const { shares: [invitation] } = await owner.call('GET', sharesPath);
    assert.equal(invitation.status, 'pending');
    assert.equal(JSON.stringify(invitation).includes(token), false);
    await guest.call('GET', `tasks/${shared}`, undefined, 404);
    await stranger.call('POST', 'task-shares/accept', { token }, 403);
    assert.deepEqual(await guest.call('POST', 'task-shares/accept', { token }), { taskId: shared });
    await guest.call('POST', 'task-shares/accept', { token }, 400);
    const { workspaces, projects, tasks, people } = await guest.state();
    assert.ok(!workspaces.some(space => space.id === workspaceId));
    assert.ok(!projects.some(project => project.id === projectId));
    assert.equal(people.length, 1);
    assert.deepEqual(tasks.map(task => task.id), [shared, child]);
    assert.deepEqual(tasks.map(task => task.parentId), [null, shared]);
    assert.ok(tasks.every(task => task.shared && !task.canEdit && !task.canShare && !task.canDelete && !task.workspaceId && task.projectId === null));
    await guest.call('GET', `tasks/${parent}`, undefined, 404);
    await guest.call('GET', `tasks/${sibling}`, undefined, 404);
    await guest.call('GET', `tasks/${child}`);
    await guest.call('GET', sharesPath, undefined, 404);
    await guest.call('PATCH', `tasks/${child}`, { version: tasks[1].version, title: 'แก้โดยผู้ดู' }, 403);
    await guest.call('POST', `tasks/${child}/comments`, { body: 'ความคิดเห็น' }, 403);
    await guest.call('POST', 'tasks', { parentId: child, title: 'งานใหม่' }, 403);

    const sharePath = `${sharesPath}/${invitation.id}`;
    if (workspaceId === teamId) {
      await owner.call('PATCH', sharePath, { role: 'edit' }, 409);
      await owner.call('DELETE', sharePath, {});
      assert.deepEqual((await guest.state()).tasks, []);
      continue;
    }
    await owner.call('PATCH', sharePath, { role: 'edit' });
    const editable = (await guest.state()).tasks.find(task => task.id === child);
    assert.equal(editable.canEdit, true);
    await guest.call('PATCH', `tasks/${child}`, { version: editable.version, projectId }, 403);
    await guest.call('PATCH', `tasks/${child}`, { version: editable.version, title: 'แก้โดยผู้รับเชิญ' });
    await guest.call('POST', `tasks/${child}/comments`, { body: 'ความคิดเห็น' }, 201);
    const { id: newTask } = await guest.call('POST', 'tasks', { parentId: child, title: 'งานย่อยจากผู้รับเชิญ' }, 201);
    await guest.call('DELETE', `tasks/${newTask}`, { version: 1 }, 403);
    await owner.call('DELETE', sharePath, {});
    assert.deepEqual((await guest.state()).tasks, []);
    await guest.call('GET', `tasks/${newTask}`, undefined, 404);
    await guest.call('POST', `tasks/${child}/comments`, { body: 'หลังถอนสิทธิ์' }, 404);
  }
});

test('project sharing suggests accounts from the first character and invites the selected account', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), guest = createClient();
  await owner.register('project-recipient-owner@example.test');
  await guest.call('POST', 'register', {
    name: 'ผู้รับคำเชิญ', email: 'project-recipient-guest@example.test', username: 'share_guest', password: 'test-pass-1234',
  });
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ที่แชร์' }, 201);
  const project = 'projects/' + projectId;
  const suggestions = project + '/invite-recipients?q=';
  await guest.call('GET', suggestions + 's', undefined, 404);
  const { recipients: [match] } = await owner.call('GET', suggestions + 's');
  assert.equal(match.username, 'share_guest');
  assert.equal(match.emailHint, 'p•••@e•••');
  assert.deepEqual((await owner.call('GET', suggestions + 'p')).recipients.map(recipient => recipient.id), [match.id]);
  await owner.call('POST', project + '/shares', { delivery: 'account', recipientId: match.id });
  assert.deepEqual((await owner.call('GET', suggestions + 's')).recipients, []);
  assert.equal((await owner.call('GET', project + '/shares')).shares[0].recipientLabel, 'ผู้รับคำเชิญ');
});

test('personal task boards support account and single-use code invitations scoped to the task hierarchy', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), byName = createClient(), byCode = createClient(), outsider = createClient();
  await owner.register('board-invite-owner@example.test');
  await byName.call('POST', 'register', { name: 'เพื่อน', email: 'board-invite-name@example.test', username: 'board_friend', password: 'test-pass-1234' });
  await byCode.register('board-invite-code@example.test');
  await outsider.register('board-invite-other@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId, title: 'บอร์ดที่แชร์' }, 201);
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId, parentId: root, title: 'งานย่อย' }, 201);
  const { id: unrelated } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานอื่น' }, 201);
  assert.equal((await owner.state()).tasks.find(task => task.id === root).canShare, true);
  const shares = 'tasks/' + root + '/shares';
  const suggestions = 'tasks/' + root + '/invite-recipients?q=';
  await outsider.call('GET', suggestions + 'b', undefined, 404);
  const { recipients: firstLetter } = await owner.call('GET', suggestions + 'b');
  assert.ok(firstLetter.some(recipient => recipient.username === 'board_friend'));
  assert.deepEqual((await owner.call('GET', suggestions + 'FRIEND')).recipients, []);
  assert.deepEqual((await owner.call('GET', suggestions + 'example.test')).recipients, []);
  const { recipients: matches } = await owner.call('GET', suggestions + 'BOARD_FR');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].username, 'board_friend');
  assert.deepEqual((await owner.call('GET', suggestions + encodeURIComponent('@board_fr'))).recipients, matches);
  assert.match(matches[0].emailHint, /^b•••@e•••$/);
  assert.ok(!JSON.stringify(matches).includes('board-invite-name@example.test'));
  assert.deepEqual((await owner.call('GET', suggestions + encodeURIComponent('.*'))).recipients, []);
  await owner.call('POST', shares, { delivery: 'account', recipientId: matches[0].id, role: 'edit' });
  assert.equal((await owner.call('GET', shares)).shares[0].recipientLabel, 'เพื่อน');
  assert.deepEqual((await owner.call('GET', suggestions + 'board_fr')).recipients, []);
  const [invite] = (await byName.state()).taskInvites;
  assert.equal(invite.title, 'บอร์ดที่แชร์');
  assert.deepEqual((await outsider.state()).taskInvites, []);
  await outsider.call('POST', 'task-shares/accept', { inviteId: invite.id }, 400);
  await byName.call('GET', 'tasks/' + root, undefined, 404);
  assert.deepEqual(await byName.call('POST', 'task-shares/accept', { inviteId: invite.id }), { taskId: root });
  assert.deepEqual((await byName.state()).taskInvites, []);
  const guestCreated = await byName.call('POST', 'tasks', { parentId: root, title: 'งานร่วมกัน' }, 201);
  await byName.call('PATCH', 'tasks/' + root + '/board', { action: 'place', taskId: child, columnId: 'doing' });
  assert.equal((await owner.state()).tasks.find(task => task.id === child).status, 'doing');
  assert.ok((await owner.state()).tasks.some(task => task.id === guestCreated.id && task.parentId === root));
  await byName.call('GET', 'tasks/' + unrelated, undefined, 404);

  const { code, codeId } = await owner.call('POST', shares, { delivery: 'code', role: 'view' });
  assert.match(code, /^MT-[A-F0-9]{32}$/);
  assert.equal((await owner.call('GET', shares)).codes[0].id, codeId);
  assert.ok(!JSON.stringify(await owner.call('GET', shares)).includes(code));
  assert.deepEqual(await byCode.call('POST', 'join', { token: code.toLowerCase() }), { taskId: root });
  assert.equal((await byCode.state()).tasks.find(task => task.id === child).canEdit, false);
  await byCode.call('PATCH', 'tasks/' + root + '/board', { action: 'add', title: 'ไม่มีสิทธิ์' }, 403);
  const checklist = 'tasks/' + child + '/checklist';
  const addItem = { action: 'add', title: 'ตรวจรายการ' };
  assert.deepEqual((await owner.call('GET', 'tasks/' + child)).checklist, []);
  await owner.call('PATCH', 'tasks/' + root + '/checklist', addItem, 400);
  await byCode.call('PATCH', 'tasks/' + root + '/checklist', addItem, 403);
  await byCode.call('PATCH', checklist, addItem, 403);
  const { checklist: [item] } = await byName.call('PATCH', checklist, addItem);
  assert.equal(item.done, false);
  await owner.call('PATCH', checklist, { action: 'toggle', itemId: item.id, done: true });
  assert.deepEqual((await byCode.call('GET', 'tasks/' + child)).checklist, [{ ...item, done: true }]);
  const sharedCard = (await byCode.state()).tasks.find(task => task.id === child);
  assert.deepEqual(sharedCard.checklistProgress, { total: 1, done: 1 });
  assert.equal(sharedCard.checklist, undefined);
  await byName.call('PATCH', checklist, { action: 'remove', itemId: item.id });
  assert.deepEqual((await owner.call('GET', 'tasks/' + child)).checklist, []);
  await outsider.call('POST', 'join', { token: code }, 400);
  const revocable = await owner.call('POST', shares, { delivery: 'code', role: 'edit' });
  await owner.call('DELETE', 'tasks/' + root + '/invite-codes/' + revocable.codeId);
  await outsider.call('POST', 'join', { token: revocable.code }, 400);

  await owner.call('POST', shares, { delivery: 'account', identifier: 'board-invite-other@example.test', role: 'view' });
  assert.equal((await outsider.state()).taskInvites.length, 1);
});

test('task email invite can be accepted after registration and failed delivery can be retried', async t => {
  const received: { email: string; link: string }[] = [];
  let failDelivery = true;
  const createClient = await fixture(t, () => ({
    base: new URL('https://meteam.example/'), async send(email, link) {
      if (failDelivery) throw new Error('SMTP unavailable');
      received.push({ email, link });
    }
  }));
  const owner = createClient(), guest = createClient();
  await owner.register('mail-owner@example.test');
  const workspaceId = (await owner.state()).workspaces[0].id;
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งาน' }, 201);
  const sharesPath = `tasks/${taskId}/shares`;
  const email = 'new-guest@example.test';
  await owner.call('POST', sharesPath, { email, role: 'edit', delivery: 'link' }, 400);
  const invite = { email, role: 'edit', delivery: 'email' };
  await owner.call('POST', sharesPath, invite, 502);
  assert.deepEqual(await owner.call('GET', sharesPath), { shares: [], emailAvailable: true });
  failDelivery = false;
  assert.deepEqual(await owner.call('POST', sharesPath, invite), { ok: true });
  assert.equal(received.length, 1);
  assert.equal(received[0].email, email);
  const inviteUrl = new URL(received[0].link);
  assert.equal(inviteUrl.pathname, '/workspace');
  const token = new URLSearchParams(inviteUrl.hash.slice(1)).get('task-invite');
  assert.match(token, /^[a-f0-9]{64}$/);
  await guest.call('POST', 'task-shares/accept', { token }, 401);
  await guest.register(email);
  assert.deepEqual(await guest.call('POST', 'task-shares/accept', { token }), { taskId });
  assert.equal((await guest.state()).tasks[0].canEdit, true);
});

test('tasks can be assigned to every project member when the roster exceeds 100', async t => {
  const createClient = await fixture(t);
  const owner = createClient();
  const { id: ownerId } = await owner.register('large-project-owner@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'organization', name: 'บริษัท' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์' }, 201);
  const projectMembers = Array.from({ length: 100 }, (_, index) => `project-member-${index}`);
  const workspaceOnlyId = 'workspace-member';
  const additionalMembers = [...projectMembers, workspaceOnlyId];
  await rows(owner.store, 'users').insertMany(additionalMembers.map(id => ({ _id: id, id, name: id })));
  await rows(owner.store, 'members').insertMany(additionalMembers.map(userId => ({
    _id: JSON.stringify([workspaceId, userId]), workspaceId, userId, role: 'member',
  })));
  const memberIds = [ownerId, ...projectMembers].sort();
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $set: { memberIds } });

  const task = { workspaceId, projectId, title: 'งานของทุกคนในโปรเจกต์' };
  const { id } = await owner.call('POST', 'tasks', { ...task, assigneeIds: memberIds }, 201);
  const read = async () => (await owner.state()).tasks.find(task => task.id === id);
  assert.deepEqual((await read()).assigneeIds, memberIds);

  const firstSeven = memberIds.slice(0, 7);
  const path = 'tasks/' + id;
  await owner.call('PATCH', path, { version: (await read()).version, assigneeIds: firstSeven });
  const edited = await read();
  assert.deepEqual(edited.assigneeIds, firstSeven);
  await owner.call('PATCH', path, { version: edited.version, assigneeIds: [...memberIds, ownerId] }, 200);

  const assigned = await read();
  assert.deepEqual(assigned.assigneeIds, memberIds);
  const outsideProject = await owner.call('PATCH', path, { version: assigned.version, assigneeIds: [...memberIds, workspaceOnlyId] }, 400);
  assert.equal(outsideProject.code, 'task_assignee_ineligible');
  const malformed = await owner.call('PATCH', path, { version: assigned.version, assigneeIds: [null] }, 400);
  assert.equal(malformed.code, undefined);
  assert.deepEqual((await read()).assigneeIds, memberIds);
});

test('team project visitors can read project details and only work they are granted', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  await owner.register('project-card-owner@example.test');
  const { id: userId } = await member.register('project-card-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีม' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์', description: 'คำอธิบายให้สมาชิกทีมอ่าน' }, 201);
  const members = 'projects/' + projectId + '/members';
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const child = { workspaceId, parentId, title: 'งานย่อย' };
  const { id: pendingCard } = await owner.call('POST', 'tasks', { ...child, assigneeIds: [userId] }, 201);
  assert.deepEqual((await owner.state()).tasks.find(task => task.id === pendingCard).assigneeIds, []);
  const { id } = await owner.call('POST', 'tasks', { ...child, description: 'รายละเอียดงานสำหรับผู้เยี่ยมชม' }, 201);
  const board = 'tasks/' + parentId + '/board';
  const move = { action: 'place', taskId: id, sourceColumnId: 'todo', columnId: 'doing' };
  const projectState = `state?projectId=${projectId}&view=summary`;
  await owner.call('POST', `tasks/${id}/comments`, { body: 'ข้อความภายในบนการ์ด' }, 201);
  const initial = await member.call('GET', projectState);
  assert.equal(initial.projects.find(project => project.id === projectId).description, 'คำอธิบายให้สมาชิกทีมอ่าน');
  assert.equal(initial.projects.find(project => project.id === projectId).canOpenTasks, false);
  assert.deepEqual(initial.tasks, []);
  await member.call('PATCH', board, { ...move, confirmResponsibility: true }, 404);
  await member.call('PATCH', members, { action: 'add', userId }, 403);
  await owner.call('PATCH', members, { action: 'add', userId });
  await member.acceptCollaboration(projectId, 'member');
  const read = async (cardId: string) => (await owner.state()).tasks.find(task => task.id === cardId);
  const visitor = await member.call('GET', projectState);
  const project = visitor.projects.find(project => project.id === projectId);
  assert.ok(project.memberIds.includes(userId));
  assert.ok(!project.assigneeIds.includes(userId));
  assert.equal(project.canCreateTask, false);
  assert.equal(project.canInvite, false);
  assert.equal(project.canOpenTasks, false);
  assert.deepEqual(visitor.tasks, []);
  assert.ok(!(await member.state()).tasks.some(task => task.projectId === projectId));
  await member.call('GET', `tasks/${id}`, undefined, 404);
  await member.call('GET', `projects/${projectId}/audit`, undefined, 404);
  assert.ok(!JSON.stringify(await member.call('GET', `workspaces/${workspaceId}/work-report`)).includes(id));
  const roster = await member.call('GET', `projects/${projectId}/people-roster`);
  assert.ok(roster.acceptedMemberIds.includes(userId));
  await member.call('POST', 'tasks', { workspaceId, projectId, title: 'งานของผู้เยี่ยมชม' }, 403);
  await member.call('POST', 'tasks', child, 404);
  await member.call('PATCH', `tasks/${id}`, { version: 1, title: 'แก้โดยผู้เยี่ยมชม' }, 404);
  const publication = await member.call('GET', `projects/${projectId}/publication`);
  assert.equal(publication.canSubmit, false);
  await member.call('POST', `projects/${projectId}/publication/preview`, { title: 'เผยแพร่', summary: 'ข้อความ', taskIds: [] }, 404);
  await member.call('PATCH', board, move, 404);
  await member.call('PATCH', board, { ...move, confirmResponsibility: true }, 404);
  assert.equal((await read(id)).status, 'todo');
  assert.deepEqual((await read(id)).assigneeIds, []);

  await member.acceptCollaboration(pendingCard, 'responsible');
  assert.deepEqual((await read(pendingCard)).assigneeIds, [userId]);
  assert.deepEqual((await member.call('GET', projectState)).tasks.map(task => task.id), [pendingCard]);
  assert.ok((await member.call('GET', `tasks/${pendingCard}`)).taskKey);
  await member.call('GET', `tasks/${id}`, undefined, 404);
  await member.call('PATCH', board, { ...move, taskId: pendingCard });
  assert.equal((await read(pendingCard)).status, 'doing');
  await owner.call('PATCH', members, { action: 'remove', userId });
  assert.deepEqual((await read(pendingCard)).assigneeIds, []);
  assert.ok(!(await owner.state()).projects.find(project => project.id === projectId).memberIds.includes(userId));
});

test('project discovery settings protect project details and allow moderated join requests', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), visitor = createClient(), teammate = createClient(), outsider = createClient();
  await owner.register('discovery-owner@example.test');
  const { id: visitorId } = await visitor.register('discovery-visitor@example.test');
  const { id: teammateId } = await teammate.register('discovery-teammate@example.test');
  await outsider.register('discovery-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบสิทธิ์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const account of [visitor, teammate]) await account.call('POST', 'join', { token });
  const title = 'โปรเจกต์ทดสอบสิทธิ์';
  const description = 'คำอธิบายโครงการเฉพาะผู้มีสิทธิ์';
  const repositoryUrls = ['https://github.com/me-team-test/discovery'];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: title, description, repositoryUrls }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานภายใน', assigneeIds: [teammateId] }, 201);
  const path = `projects/${projectId}`;
  const settings = `${path}/discovery`;
  const join = `${path}/join-requests`;
  const scoped = `state?projectId=${projectId}&view=summary`;
  const projectIn = state => state.projects.find(project => project.id === projectId);
  const recent = `workspaces/${workspaceId}/recent-projects`;
  const report = `workspaces/${workspaceId}/work-report`;
  const initial = await owner.call('GET', settings);
  const catalogOnly = { visible: true, readDetails: false, allowRequests: true };
  const hidden = { visible: false, readDetails: false, allowRequests: false };
  const readable = { visible: true, readDetails: true, allowRequests: true };
  assert.deepEqual(initial.discovery, { visible: true, readDetails: true, allowRequests: false, teamPublished: false });
  const previous = await visitor.request('GET', scoped);
  assert.equal(projectIn(await previous.json()).description, description);
  await visitor.call('POST', join, { action: 'request' }, 404);
  await visitor.call('GET', settings, undefined, 404);
  await visitor.call('PATCH', settings, { discovery: hidden, revision: null }, 404);
  await owner.call('PATCH', settings, { discovery: { ...hidden, readDetails: true }, revision: null }, 400);
  await owner.call('PATCH', settings, { discovery: catalogOnly, revision: null }, 400);
  await owner.call('PATCH', settings, { discovery: { ...hidden, allowRequests: true }, revision: null }, 400);
  await owner.call('PATCH', settings, { discovery: { ...hidden, teamPublished: true }, revision: null }, 400);

  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $set: { discovery: catalogOnly } });
  assert.deepEqual((await owner.call('GET', settings)).discovery, { ...hidden, teamPublished: false });
  assert.ok(!projectIn(await visitor.call('GET', 'state?view=summary')));
  assert.ok(!projectIn(await visitor.call('GET', recent)));
  assert.equal((await visitor.request('GET', scoped, undefined, { 'If-None-Match': previous.headers.get('etag')! })).status, 404);
  await visitor.call('GET', `${path}/publication`, undefined, 404);
  await visitor.call('POST', join, { action: 'request' }, 404);

  const saved = await owner.call('PATCH', settings, { discovery: readable, revision: null });
  await owner.call('PATCH', settings, { discovery: hidden, revision: null }, 409);
  const readerResponse = await visitor.request('GET', scoped, undefined, { 'If-None-Match': previous.headers.get('etag')! });
  assert.equal(readerResponse.status, 200);
  const readerState = await readerResponse.json();
  const readerProject = projectIn(readerState);
  assert.equal(readerProject.name, title);
  assert.equal(readerProject.canReadDetails, true);
  assert.equal(readerProject.canOpenTasks, false);
  assert.equal(readerProject.description, description);
  assert.deepEqual(readerProject.repositoryUrls, repositoryUrls);
  assert.deepEqual(readerState.tasks, []);
  assert.equal(projectIn(await visitor.call('GET', 'state?view=summary')).descriptionPreview, description);
  await visitor.call('GET', `tasks/${taskId}`, undefined, 404);
  await outsider.call('GET', scoped, undefined, 404);
  await outsider.call('POST', join, { action: 'request' }, 404);

  const { id: cardId } = await owner.call('POST', 'tasks', {
    workspaceId, projectId, parentId: taskId, boardOnly: true,
    title: 'การ์ดที่ทีมอ่านได้', description: 'เนื้อหาด้านในการ์ด'
  }, 201);
  const { id: restrictedId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่ทีมอ่านไม่ได้' }, 201);
  const workAccess = `tasks/${restrictedId}/work-access`;
  await owner.call('PATCH', workAccess, { revision: (await owner.call('GET', workAccess)).revision, memberIds: [] });
  const published = await owner.call('PATCH', settings, { discovery: { ...readable, teamPublished: true }, revision: saved.revision });
  await Promise.all([visitor.call('POST', join, { action: 'request' }), visitor.call('POST', join, { action: 'request' })]);
  const projectResponse = await visitor.request('GET', scoped);
  const projectETag = projectResponse.headers.get('etag');
  const publishedState = await projectResponse.json();
  assert.equal(projectIn(publishedState).canOpenTasks, true);
  assert.equal(projectIn(publishedState).canCreateTask, false);
  assert.equal(projectIn(publishedState).teamPublicationOnly, true);
  assert.deepEqual(publishedState.tasks.map(task => [task.id, task.canEdit]), [[taskId, false], [cardId, false]]);
  assert.equal((await visitor.call('GET', `tasks/${cardId}`)).description, 'เนื้อหาด้านในการ์ด');
  assert.equal((await visitor.call('GET', `tasks/${cardId}/planning-poker`)).canVote, false);
  await visitor.call('POST', `tasks/${cardId}/planning-poker`, { action: 'vote', roundId: null }, 403);
  await visitor.call('POST', `tasks/${cardId}/comments`, { body: 'ทดสอบสิทธิ์อ่าน' }, 404);
  await visitor.call('PATCH', `tasks/${cardId}`, { version: 1, title: 'ทดสอบสิทธิ์อ่าน' }, 404);
  await visitor.call('GET', `tasks/${restrictedId}`, undefined, 404);
  await outsider.call('GET', `tasks/${cardId}`, undefined, 404);
  assert.ok(JSON.stringify(await visitor.call('GET', report)).includes(taskId));
  const unpublished = await owner.call('PATCH', settings, { discovery: { ...readable, teamPublished: false }, revision: published.revision });
  const afterRevoke = await visitor.request('GET', scoped, undefined, { 'If-None-Match': projectETag! });
  assert.equal(afterRevoke.status, 200);
  assert.deepEqual((await afterRevoke.json()).tasks, []);
  await visitor.call('GET', `tasks/${cardId}`, undefined, 404);
  assert.ok(!JSON.stringify(await visitor.call('GET', report)).includes(taskId));

  assert.equal(projectIn(await visitor.call('GET', scoped)).joinRequestStatus, 'pending');
  assert.equal(projectIn(await teammate.call('GET', scoped)).joinRequestStatus, undefined);
  assert.equal(projectIn(await owner.call('GET', scoped)).pendingJoinRequestCount, 1);
  const first = (await owner.call('GET', settings)).requests[0].id;
  assert.equal(projectIn(await visitor.call('GET', scoped)).joinRequestId, first);
  await teammate.call('PATCH', join, { action: 'approve', id: first }, 404);
  await visitor.call('POST', join, { action: 'cancel', id: first });
  await visitor.call('POST', join, { action: 'cancel', id: first });
  await owner.call('PATCH', join, { action: 'approve', id: first }, 409);
  await visitor.call('POST', join, { action: 'request' });
  const second = (await owner.call('GET', settings)).requests[0].id;
  assert.notEqual(second, first);
  await visitor.call('POST', join, { action: 'cancel', id: first }, 409);
  await owner.call('PATCH', join, { action: 'reject', id: second });
  assert.equal(projectIn(await visitor.call('GET', scoped)).joinRequestStatus, 'rejected');
  await visitor.call('POST', join, { action: 'request' });
  const final = (await owner.call('GET', settings)).requests[0].id;
  const approved = { action: 'approve', id: final };
  const joinClosed = await owner.call('PATCH', settings, { discovery: hidden, revision: unpublished.revision });
  await owner.call('PATCH', join, approved, 409);
  assert.equal((await visitor.request('GET', scoped, undefined, { 'If-None-Match': readerResponse.headers.get('etag')! })).status, 404);
  await visitor.call('POST', join, { action: 'cancel' }, 404);
  assert.ok(!projectIn(await visitor.call('GET', 'state?view=summary')));
  assert.ok(!projectIn(await visitor.call('GET', recent)));
  assert.ok(!projectIn(await visitor.call('GET', report)));
  assert.ok(projectIn(await owner.call('GET', scoped)));
  await teammate.acceptCollaboration(taskId, 'responsible');
  assert.ok((await teammate.state()).tasks.some(task => task.id === taskId));
  await teammate.call('GET', `tasks/${taskId}`);
  await teammate.call('GET', scoped, undefined, 404);

  const reopened = await owner.call('PATCH', settings, { discovery: readable, revision: joinClosed.revision });
  await Promise.all([owner.call('PATCH', join, approved), owner.call('PATCH', join, approved)]);
  assert.equal((await owner.call('GET', settings)).requests.length, 0);
  await owner.call('PATCH', settings, { discovery: hidden, revision: reopened.revision });
  const accepted = await visitor.call('GET', scoped);
  const memberProject = projectIn(accepted);
  assert.equal(memberProject.description, description);
  assert.deepEqual(memberProject.repositoryUrls, repositoryUrls);
  assert.ok(memberProject.memberIds.includes(visitorId));
  assert.equal(memberProject.canOpenTasks, false);
  assert.deepEqual(accepted.tasks, []);
  assert.ok((await visitor.call('GET', `${path}/people-roster`)).acceptedMemberIds.includes(visitorId));
  await visitor.call('GET', `tasks/${taskId}`, undefined, 404);
  assert.equal(await rows(owner.store, 'project_audit').countDocuments({ projectId, entityId: visitorId, 'after.role': 'member' }), 1);
});

test('project members can leave their own project while retaining team membership', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), creator = newClient(), member = newClient(), outsider = newClient();
  const { id: ownerId } = await owner.register('project-leave-owner@example.test');
  const { id: creatorId } = await creator.register('project-leave-creator@example.test');
  const { id: memberId } = await member.register('project-leave-member@example.test');
  await outsider.register('project-leave-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบการถอนตัว' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await creator.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบการถอนตัว' }, 201);
  const path = `projects/${projectId}/members`;
  await owner.call('PATCH', path, { action: 'add', userId: memberId });
  await member.acceptCollaboration(projectId, 'member');
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่มอบหมาย', assigneeIds: [creatorId, memberId] }, 201);
  await creator.acceptCollaboration(taskId, 'responsible');
  await member.acceptCollaboration(taskId, 'responsible');
  assert.deepEqual(new Set((await owner.state()).tasks.find(task => task.id === taskId).assigneeIds), new Set([creatorId, memberId]));
  const leave = { action: 'leave', expectedWorkspaceId: workspaceId, expectedRole: 'member' };
  await outsider.call('PATCH', path, leave, 404);
  await member.call('PATCH', path, { ...leave, userId: creatorId }, 403);
  await owner.call('PATCH', path, leave);
  await owner.call('PATCH', path, { action: 'set-role', userId: memberId, role: 'manager', expectedRole: 'member' });
  assert.equal((await member.call('PATCH', path, leave, 409)).code, 'project_role_changed');
  assert.equal((await member.call('PATCH', path, { ...leave, expectedWorkspaceId: projectId, expectedRole: 'manager' }, 409)).code, 'project_scope_changed');
  await member.call('PATCH', path, { ...leave, expectedRole: 'manager' });
  await member.call('PATCH', path, { ...leave, expectedRole: 'manager' });
  const state = await owner.state();
  const project = state.projects.find(project => project.id === projectId);
  assert.deepEqual(project.memberIds, [creatorId]);
  assert.deepEqual(project.managerIds, []);
  assert.deepEqual(state.tasks.find(task => task.id === taskId).assigneeIds, [creatorId]);
  assert.ok(state.workspaces.find(workspace => workspace.id === workspaceId).memberIds.includes(memberId));
  assert.equal((await rows(owner.store, 'collaboration_invitations').findOne({ scopeId: projectId, recipientId: memberId, role: 'member' })).status, 'revoked');
  assert.equal(await rows(owner.store, 'project_audit').countDocuments({ projectId, entityId: memberId, actorId: memberId, 'after.role': null }), 1);
  await member.call('PATCH', path, { action: 'remove', userId: creatorId }, 403);

  const publication = await owner.call('PATCH', `projects/${projectId}/publication/visibility`, { published: true, revision: null });
  await creator.call('PATCH', path, leave);
  const after = await creator.state();
  assert.equal(after.projects.find(project => project.id === projectId).canManage, false);
  assert.deepEqual(after.projects.find(project => project.id === projectId).memberIds, []);
  assert.ok(!after.tasks.some(task => task.id === taskId));
  assert.deepEqual((await owner.state()).tasks.find(task => task.id === taskId).assigneeIds, []);
  assert.ok((await owner.state()).workspaces.find(workspace => workspace.id === workspaceId).ownerIds.includes(ownerId));
  const reading = await fetch(owner.origin + publication.path);
  assert.equal(reading.status, 200);
  assert.match(await reading.text(), /งานที่มอบหมาย/);
  assert.equal((await outsider.call('GET', 'public/projects')).projects[0].taskCount, 1);
});

test('team ownership grants access separately from project participation and can be transferred before leaving', async t => {
  const client = await fixture(t);
  const owner = client(), successor = client(), outsider = client();
  const { id: ownerId } = await owner.register('participation-owner@example.test');
  const { id: successorId } = await successor.register('participation-successor@example.test');
  const { id: outsiderId } = await outsider.register('participation-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมแยกสิทธิ์กับการทำงาน' }, 201);
  const team = `workspaces/${workspaceId}`;
  const { token } = await owner.call('POST', team + '/invites');
  await successor.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์จำกัดการเห็น' }, 201);
  const project = `projects/${projectId}`;
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่กำหนดผู้ทำ', assigneeIds: [ownerId] }, 201);
  await owner.call('PATCH', project + '/discovery', { discovery: { visible: false, readDetails: false, allowRequests: false }, revision: null });
  const scope = `state?view=summary&projectId=${projectId}`;
  await successor.call('GET', scope, undefined, 404);

  await owner.call('PATCH', project + '/members', { action: 'leave', expectedRole: 'member', expectedWorkspaceId: workspaceId });
  const afterProjectRemoval = await owner.call('GET', scope);
  assert.deepEqual(afterProjectRemoval.projects.find(row => row.id === projectId).memberIds, []);
  assert.deepEqual(afterProjectRemoval.workspaces.find(row => row.id === workspaceId).ownerIds, [ownerId]);
  assert.deepEqual(afterProjectRemoval.tasks.find(row => row.id === taskId).assigneeIds, [ownerId]);
  await owner.call('GET', `tasks/${taskId}`);
  await owner.call('GET', project + '/people-roster');

  assert.equal((await owner.call('POST', team + '/leave', {}, 403)).error, 'โอนสิทธิ์หัวหน้าทีมก่อนถอนตัวจากทีม');
  await successor.call('POST', team + '/transfer-ownership', { userId: ownerId }, 403);
  await owner.call('POST', team + '/transfer-ownership', { userId: ownerId }, 400);
  await owner.call('POST', team + '/transfer-ownership', { userId: outsiderId }, 409);
  assert.deepEqual((await owner.state()).workspaces.find(row => row.id === workspaceId).ownerIds, [ownerId]);
  await owner.call('POST', team + '/transfer-ownership', { userId: successorId });
  const oldTeam = (await owner.state()).workspaces.find(row => row.id === workspaceId);
  assert.equal(oldTeam.role, 'member');
  assert.deepEqual(oldTeam.ownerIds, [successorId]);
  const newLeader = await successor.call('GET', scope);
  assert.equal(newLeader.projects.find(row => row.id === projectId).canManage, true);
  assert.deepEqual(newLeader.projects.find(row => row.id === projectId).memberIds, []);
  assert.ok(newLeader.tasks.some(row => row.id === taskId));

  await owner.call('POST', team + '/leave', {});
  assert.ok(!(await owner.state()).workspaces.some(row => row.id === workspaceId));
  await owner.call('GET', `tasks/${taskId}`, undefined, 404);
  assert.deepEqual((await successor.call('GET', scope)).tasks.find(row => row.id === taskId).assigneeIds, []);
});

test('project moves into and out of an organization preserve nested work and checklists', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  const { id: ownerId } = await owner.register('project-move-owner@example.test');
  const { id: memberId } = await member.register('project-move-member@example.test');
  const { id: group } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีม' }, 201);
  const { id: company } = await owner.call('POST', 'workspaces', { type: 'organization', name: 'บริษัท' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + group + '/invites');
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId: group, name: 'โปรเจกต์', assigneeIds: [ownerId, memberId] }, 201);
  await member.acceptCollaboration(projectId, 'responsible');
  await owner.call('PATCH', 'projects/' + projectId + '/members', { action: 'appoint-manager', userId: memberId });
  await member.acceptCollaboration(projectId, 'manager');
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId: group, projectId, title: 'งานหลัก', assigneeIds: [ownerId, memberId] }, 201);
  await member.acceptCollaboration(root, 'responsible');
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId: group, parentId: root, title: 'งานย่อย' }, 201);
  const { id: grandchild } = await owner.call('POST', 'tasks', { workspaceId: group, parentId: child, title: 'งานย่อยชั้นสอง' }, 201);
  const { id: nestedCard } = await owner.call('POST', 'tasks', { workspaceId: group, parentId: grandchild, title: 'การ์ดของงานย่อย' }, 201);
  const { checklist: [item] } = await owner.call('PATCH', 'tasks/' + nestedCard + '/checklist', { action: 'add', title: 'ตรวจเอกสาร' });
  await owner.call('PATCH', 'tasks/' + nestedCard + '/checklist', { action: 'toggle', itemId: item.id, done: true });
  const move = 'projects/' + projectId + '/move';
  await member.call('POST', move, { destinationId: company }, 404);
  const { review: stale } = await owner.call('POST', move, { destinationId: company });
  const { code } = await owner.call('POST', 'tasks/' + root + '/shares', { role: 'view', delivery: 'code' });
  await owner.call('POST', move, { destinationId: company, review: stale }, 409);
  const preview = await owner.call('POST', move, { destinationId: company });
  assert.equal(preview.tasks, 1);
  assert.equal(preview.cards, 2);
  assert.equal(preview.subtasks, 1);
  assert.equal(preview.removedAssignments, 1);
  assert.deepEqual(preview.removedProjectAssignees, ['สมาชิก']);
  assert.equal(preview.revokedShares, 4);
  assert.equal(preview.revokedProjectManagers, 1);
  await owner.call('POST', move, { destinationId: company, review: preview.review });
  const verify = async destination => {
    const state = await owner.state();
    const project = state.projects.find(project => project.id === projectId);
    assert.equal(project.workspaceId, destination);
    assert.deepEqual(project.managerIds, []);
    assert.deepEqual((await rows(owner.store, 'projects').findOne({ _id: projectId }))?.assigneeIds, [ownerId]);
    const moved = [root, child, grandchild, nestedCard].map(id => state.tasks.find(task => task.id === id));
    assert.ok(moved.every(task => task.workspaceId === destination && task.projectId === projectId));
    assert.deepEqual(moved.map(task => task.parentId), [null, root, child, grandchild]);
    assert.deepEqual(moved[0].assigneeIds, [ownerId]);
    assert.deepEqual((await owner.call('GET', 'tasks/' + nestedCard)).checklist, [{ ...item, done: true }]);
  };
  await verify(company);
  await member.call('GET', 'tasks/' + root, undefined, 404);
  const back = await owner.call('POST', move, { destinationId: group });
  assert.deepEqual(back.removedProjectAssignees, []);
  await owner.call('POST', move, { destinationId: group, review: back.review });
  await verify(group);
  await member.call('POST', 'join', { token: code }, 400);
});

test('a personal project can move into a group where its owner is a regular member', async t => {
  const client = await fixture(t);
  const owner = client(), groupOwner = client();
  const { id: ownerId } = await owner.register('personal-move-owner@example.test');
  await groupOwner.register('personal-move-group-owner@example.test');
  const { id: source } = (await owner.state()).workspaces[0];
  const { id: destinationId } = await groupOwner.call('POST', 'workspaces', { type: 'group', name: 'กลุ่มปลายทาง' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId: source, name: 'โปรเจกต์ส่วนตัว' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId: source, projectId, title: 'งานในโปรเจกต์' }, 201);
  const move = `projects/${projectId}/move`;
  const input = { destinationId, expectedWorkspaceId: source };
  await owner.call('POST', move, input, 404);
  await rows(owner.store, 'members').insertOne({
    _id: JSON.stringify([destinationId, ownerId]), workspaceId: destinationId, userId: ownerId, role: 'member',
  });
  await groupOwner.call('POST', move, input, 404);
  const { review, tasks } = await owner.call('POST', move, input);
  assert.equal(tasks, 1);
  await owner.call('POST', move, { ...input, review });
  const snapshot = await owner.state();
  const movedTask = snapshot.tasks.find(task => task.id === taskId);
  assert.equal(snapshot.projects.find(project => project.id === projectId)?.workspaceId, destinationId);
  assert.equal(movedTask?.workspaceId, destinationId);
  assert.equal(movedTask?.projectId, projectId);
  assert.equal((await owner.call('GET', `tasks/${taskId}`)).taskKey, movedTask?.taskKey);
});

test('reviewed project operations are account and workspace bound and replay exactly once', async t => {
  const client = await fixture(t);
  const owner = client(), coOwner = client();
  const { id: ownerId } = await owner.register('project-operation-owner@example.test');
  const { id: coOwnerId } = await coOwner.register('project-operation-coowner@example.test');
  const sourceName = 'ทีมตรวจการย้ายโปรเจกต์', destinationName = 'บริษัทปลายทาง';
  const { id: source } = await owner.call('POST', 'workspaces', { type: 'group', name: sourceName }, 201);
  const { id: destination } = await owner.call('POST', 'workspaces', { type: 'organization', name: destinationName }, 201);
  await rows(owner.store, 'members').insertMany([source, destination].map(workspaceId => ({
    _id: JSON.stringify([workspaceId, coOwnerId]), workspaceId, userId: coOwnerId, role: 'owner',
  })));
  const projectName = 'โปรเจกต์ตรวจขอบเขต';
  const { id } = await owner.call('POST', 'projects', { workspaceId: source, name: projectName }, 201);
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId: source, projectId: id, title: 'งานหลัก' }, 201);
  const { id: child } = await owner.call('POST', 'tasks', { parentId, title: 'งานย่อยที่กำลังตรวจ' }, 201);
  const path = `projects/${id}`;
  const move = `${path}/move`;
  const preview = { destinationId: destination, expectedWorkspaceId: source };
  const deletionReview = `${path}/delete-review?expectedWorkspaceId=${source}`;
  const operation = (requestId: string, projectId = id) => `projects/${projectId}/operation-receipts/${requestId}`;
  const project = () => rows(owner.store, 'projects').findOne({ _id: id });
  async function bound(actor: typeof owner, accountId: string, method: string, uri: string, body?: object, status = 200) {
    const response = await actor.request(method, uri, body, { [expectedAccountHeader]: accountId });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${uri}: ${JSON.stringify(result)}`);
    return result;
  }

  const firstReview = await bound(owner, ownerId, 'POST', move, preview);
  assert.deepEqual([firstReview.projectName, firstReview.sourceName, firstReview.destinationName], [projectName, sourceName, destinationName]);
  assert.deepEqual([firstReview.tasks, firstReview.cards, firstReview.subtasks, firstReview.trash], [1, 1, 0, 0]);
  const moveRequestId = 'a'.repeat(32);
  const firstMove = { ...preview, review: firstReview.review, requestId: moveRequestId };
  assert.equal((await bound(coOwner, ownerId, 'POST', move, firstMove, 409)).code, expectedAccountConflictCode);
  assert.equal((await bound(coOwner, coOwnerId, 'POST', move, firstMove, 409)).code, 'project_move_review_changed');
  assert.deepEqual(await bound(owner, ownerId, 'GET', operation(moveRequestId)), { accountId: ownerId, saved: false });
  const { version } = await owner.call('GET', `tasks/${child}`);
  await owner.call('DELETE', `tasks/${child}`, { version });
  assert.equal((await bound(owner, ownerId, 'POST', move, firstMove, 409)).code, 'project_move_review_changed');
  assert.equal((await project()).workspaceId, source);

  const latest = await bound(owner, ownerId, 'POST', move, preview);
  assert.deepEqual([latest.tasks, latest.cards, latest.subtasks, latest.trash], [1, 0, 0, 1]);
  const confirmedMove = { ...firstMove, review: latest.review };
  const moving = await Promise.all([bound(owner, ownerId, 'POST', move, confirmedMove), bound(owner, ownerId, 'POST', move, confirmedMove)]);
  assert.equal(moving.filter(result => result.replayed === true).length, 1);
  assert.equal((await project()).workspaceId, destination);
  assert.deepEqual(await bound(owner, ownerId, 'GET', operation(moveRequestId)), { accountId: ownerId, saved: true });
  assert.deepEqual(await bound(coOwner, coOwnerId, 'GET', operation(moveRequestId)), { accountId: coOwnerId, saved: false });
  assert.deepEqual(await bound(owner, ownerId, 'GET', operation(moveRequestId, randomUUID())), { accountId: ownerId, saved: false });
  assert.equal((await bound(owner, ownerId, 'POST', move, preview, 409)).code, 'project_scope_changed');
  assert.equal((await bound(owner, ownerId, 'POST', move, { ...confirmedMove, review: '0'.repeat(64) }, 409)).code, 'project_operation_request_changed');
  assert.equal((await bound(owner, ownerId, 'GET', deletionReview, undefined, 409)).code, 'project_scope_changed');

  const moveBack = { destinationId: source, expectedWorkspaceId: destination };
  const back = await bound(owner, ownerId, 'POST', move, moveBack);
  await bound(owner, ownerId, 'POST', move, { ...moveBack, review: back.review, requestId: 'b'.repeat(32) });
  assert.deepEqual(await bound(owner, ownerId, 'POST', move, confirmedMove), { ok: true, replayed: true });
  assert.equal((await bound(owner, ownerId, 'POST', move, { ...confirmedMove, requestId: 'c'.repeat(32) }, 409)).code, 'project_move_review_changed');
  assert.equal((await project()).workspaceId, source);

  const { review } = await bound(owner, ownerId, 'GET', deletionReview);
  const deleteRequestId = 'd'.repeat(32);
  const deletion = { review, expectedWorkspaceId: source, requestId: deleteRequestId };
  await bound(owner, ownerId, 'DELETE', path, { ...deletion, expectedWorkspaceId: undefined }, 400);
  assert.equal((await bound(coOwner, ownerId, 'DELETE', path, deletion, 409)).code, expectedAccountConflictCode);
  assert.equal((await bound(coOwner, coOwnerId, 'DELETE', path, deletion, 409)).code, 'project_delete_review_changed');
  assert.deepEqual(await bound(owner, ownerId, 'GET', operation(deleteRequestId)), { accountId: ownerId, saved: false });
  const deleting = await Promise.all([bound(owner, ownerId, 'DELETE', path, deletion), bound(owner, ownerId, 'DELETE', path, deletion)]);
  assert.equal(deleting.filter(result => result.replayed === true).length, 1);
  assert.equal(await project(), null);
  assert.deepEqual(await bound(owner, ownerId, 'GET', operation(deleteRequestId)), { accountId: ownerId, saved: true });
  assert.deepEqual(await bound(coOwner, coOwnerId, 'GET', operation(deleteRequestId)), { accountId: coOwnerId, saved: false });
  const audit = rows(owner.store, 'project_audit');
  assert.equal(await audit.countDocuments({ projectId: id, entity: 'project', action: 'delete' }), 1);
});

test('workspace route helpers map each section and project to its own path', () => {
  assert.equal(workspaceRoutePath('overview'), '/workspace/overview');
  assert.equal(workspaceRoutePath('tasks'), '/workspace/tasks');
  assert.equal(workspaceRoutePath('mine'), '/workspace/mine');
  assert.equal(workspaceRoutePath('shared'), '/workspace/shared');
  assert.equal(workspaceRoutePath('inbox'), '/workspace/inbox');
  assert.equal(workspaceRoutePath('trash'), '/workspace/trash');
  assert.equal(workspaceRoutePath('guide'), '/workspace/guide');
  assert.equal(workspaceRoutePath('projects'), '/workspace/projects');
  assert.equal(workspaceRoutePath('project', 'proj-123'), '/workspace/projects/proj-123');
  assert.deepEqual(parseWorkspaceRoute('/workspace'), { page: 'overview', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/overview'), { page: 'overview', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/tasks'), { page: 'tasks', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/mine/'), { page: 'mine', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/shared'), { page: 'shared', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/inbox'), { page: 'inbox', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/trash'), { page: 'trash', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/guide/'), { page: 'guide', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/projects'), { page: 'projects', projectId: null });
  assert.deepEqual(parseWorkspaceRoute('/workspace/projects/proj-123'), { page: 'project', projectId: 'proj-123' });
  assert.equal(parseWorkspaceRoute('/workspace/unknown'), null);
  assert.deepEqual(parseWorkspaceRoute('/workspace/projects/'), { page: 'projects', projectId: null });
  const url = (path: string) => new URL(path, 'http://localhost');
  assert.equal(readTaskLink(url('/workspace/tasks?task=task-42')), 'task-42');
  assert.equal(readTaskLink(url('/workspace/projects/proj-123?task=task-42')), 'task-42');
  assert.equal(readTaskLink(url('/workspace/shared/projects/proj-123?task=task-42')), 'task-42');
  assert.equal(readTaskLink(url('/guide?task=task-42')), null);
  assert.equal(readTaskLink(url('/workspace/guide?task=task-42')), null);
  assert.equal(readTaskLink(url('/workspace/tasks?task=%2Fbad')), null);
  assert.equal(readTaskBoardLink(url('/workspace/tasks?board=task-42')), 'task-42');
  assert.equal(readTaskLink(url('/workspace/tasks?board=task-42')), null);
  assert.equal(taskBoardLinkPath(url('/workspace/projects/proj-123?board=task-42&task=task-43&auth=google-success')),
    '/workspace/projects/proj-123?board=task-42&task=task-43');
  assert.equal(taskBoardLinkPath(url('/workspace/shared?board=task-42&task=%2Fbad')), '/workspace/shared?board=task-42');
  assert.equal(taskBoardLinkPath(url('/workspace/tasks?board=%2Fbad')), null);
  assert.equal(taskBoardLinkPath(url('/guide?board=task-42')), null);
  assert.equal(taskBoardLinkPath(url('/workspace/guide?board=task-42')), null);
});

test('signed-in real accounts redirect from / and /register to /workspace while guests and demo visitors stay', async t => {
  const store = await testStore(t);
  const api = makeApiHandler(store);
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/')) return void api(req, res);
    void redirectSignedInHome(store, req, res).then(redirected => {
      if (redirected) return;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('landing:' + req.url);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(finish => server.close(() => finish())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  // Anonymous visitor stays on landing page.
  const anon = await fetch(origin + '/', { redirect: 'manual' });
  assert.equal(anon.status, 200);
  assert.equal(await anon.text(), 'landing:/');

  // Signed-in real user redirects from / to /workspace (preserving query string), while /register is untouched.
  const register = await fetch(origin + '/api/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'เจ้าของ', email: 'home-redirect@example.test', password: 'test-pass-1234' }),
  });
  assert.equal(register.status, 200);
  const userCookie = register.headers.get('set-cookie').split(';')[0];

  const home = await fetch(origin + '/', { headers: { Cookie: userCookie }, redirect: 'manual' });
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/workspace');
  assert.equal(home.headers.get('cache-control'), 'no-store');

  const homeQuery = await fetch(origin + '/?auth=google-success', { headers: { Cookie: userCookie }, redirect: 'manual' });
  assert.equal(homeQuery.status, 302);
  assert.equal(homeQuery.headers.get('location'), '/workspace?auth=google-success');

  const registerPage = await fetch(origin + '/register', { headers: { Cookie: userCookie }, redirect: 'manual' });
  assert.equal(registerPage.status, 302);
  assert.equal(registerPage.headers.get('location'), '/workspace');
  assert.equal(registerPage.headers.get('cache-control'), 'no-store');

  // After logout, / and /register are accessible again.
  const logout = await fetch(origin + '/api/logout', { method: 'POST', headers: { Cookie: userCookie } });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(origin + '/', { headers: { Cookie: userCookie }, redirect: 'manual' });
  assert.equal(afterLogout.status, 200);
  const registerAfterLogout = await fetch(origin + '/register', { headers: { Cookie: userCookie }, redirect: 'manual' });
  assert.equal(registerAfterLogout.status, 200);

  // Demo session can still view / and /register to sign up for a real account.
  const demo = await fetch(origin + '/api/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(demo.status, 200);
  const demoCookie = demo.headers.get('set-cookie').split(';')[0];
  const demoHome = await fetch(origin + '/', { headers: { Cookie: demoCookie }, redirect: 'manual' });
  assert.equal(demoHome.status, 200);
  const demoRegister = await fetch(origin + '/register', { headers: { Cookie: demoCookie }, redirect: 'manual' });
  assert.equal(demoRegister.status, 200);
});

test('deleting a project requires ownership, unlinks active and trashed tasks, preserves shares, and works in demo', async t => {
  const createClient = await fixture(t, () => null);
  const owner = createClient(), member = createClient(), guest = createClient(), stranger = createClient(), anon = createClient(), demo = createClient();
  const { id: ownerId } = await owner.register('project-delete-owner@example.test');
  const { id: memberId } = await member.register('project-delete-member@example.test');
  await guest.register('project-delete-guest@example.test');
  await stranger.register('project-delete-stranger@example.test');
  const { id: groupId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมลบโปรเจกต์' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + groupId + '/invites');
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId: groupId, name: 'โปรเจกต์ชั่วคราว' }, 201);
  await owner.call('PATCH', 'projects/' + projectId + '/assignees', { action: 'invite', userId: memberId });
  await member.acceptCollaboration(projectId, 'responsible');
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId: groupId, projectId, title: 'งานหลัก', assigneeIds: [ownerId, memberId] }, 201);
  await member.acceptCollaboration(root, 'responsible');
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId: groupId, parentId: root, title: 'งานย่อย' }, 201);
  const { id: trashed } = await owner.call('POST', 'tasks', { workspaceId: groupId, projectId, title: 'งานในถังขยะ' }, 201);
  await owner.call('DELETE', 'tasks/' + trashed, { version: 1 });
  const { link } = await owner.call('POST', 'tasks/' + root + '/shares', { email: 'project-delete-guest@example.test', role: 'view', delivery: 'link' });
  await guest.call('POST', 'task-shares/accept', { token: link.split('=')[1] });

  await anon.call('DELETE', 'projects/' + projectId, undefined, 401);
  await stranger.call('DELETE', 'projects/' + projectId, undefined, 404);
  await member.call('DELETE', 'projects/' + projectId, undefined, 403);
  const projectPath = 'projects/' + projectId;
  const reviewPath = projectPath + '/delete-review';
  await anon.call('GET', reviewPath, undefined, 401);
  await stranger.call('GET', reviewPath, undefined, 404);
  await member.call('GET', reviewPath, undefined, 403);
  const review = await owner.call('GET', reviewPath);
  assert.equal(review.name, 'โปรเจกต์ชั่วคราว');
  assert.equal(review.active, 2);
  assert.equal(review.trash, 1);
  assert.deepEqual(review.access, {
    pendingInvitations: 0, activeGrants: 2, helpers: 0, advisors: 0,
    pendingViewInvitations: 0, activeViewGrants: 0, publicRead: false
  });

  const { id: added } = await member.call('POST', 'tasks', { workspaceId: groupId, projectId, title: 'งานใหม่ระหว่างยืนยัน' }, 201);
  const stale = await owner.call('DELETE', projectPath, { review: review.review }, 409);
  assert.equal(stale.code, 'project_delete_review_changed');
  const afterAddition = await owner.call('GET', reviewPath);
  assert.equal(afterAddition.active, 3);

  const addedTask = (await owner.state()).tasks.find(task => task.id === added);
  await owner.call('PATCH', 'tasks/' + added, { version: addedTask.version, projectId: null });
  const { id: replacement } = await member.call('POST', 'tasks', { workspaceId: groupId, projectId, title: 'งานใหม่แทนที่งานที่ย้ายออก' }, 201);
  const afterReplacement = await owner.call('GET', reviewPath);
  assert.equal(afterReplacement.active, afterAddition.active);
  assert.equal(afterReplacement.trash, afterAddition.trash);
  assert.notEqual(afterReplacement.review, afterAddition.review);
  await owner.call('DELETE', projectPath, { review: afterAddition.review }, 409);
  const before = await owner.state();
  assert.equal(before.tasks.find(task => task.id === replacement).projectId, projectId);
  assert.equal(before.tasks.find(task => task.id === added).projectId, null);
  const beforeRootVersion = before.tasks.find(task => task.id === root).version;

  assert.deepEqual(await owner.call('DELETE', projectPath, { review: afterReplacement.review }), { ok: true });
  await owner.call('DELETE', 'projects/' + projectId, undefined, 404);

  const after = await owner.state();
  assert.ok(!after.projects.some(project => project.id === projectId));
  const afterRoot = after.tasks.find(task => task.id === root);
  const afterChild = after.tasks.find(task => task.id === child);
  const afterTrashed = after.trash.find(task => task.id === trashed);
  assert.equal(afterRoot.projectId, null);
  assert.equal(afterChild.projectId, null);
  assert.equal(afterTrashed.projectId, null);
  assert.equal(after.tasks.find(task => task.id === replacement).projectId, null);
  assert.equal(afterRoot.version, beforeRootVersion + 1);
  assert.deepEqual(afterRoot.assigneeIds, [ownerId]);
  const details = await owner.call('GET', 'tasks/' + root);
  assert.ok(details.history.some(event => event.body.includes('โปรเจกต์ชั่วคราว')));

  // Tasks remain fully usable after their project is deleted: restore, edit, subtask, board move, and guest share.
  await owner.call('POST', 'tasks/' + trashed + '/restore', { version: afterTrashed.version });
  assert.equal((await owner.state()).tasks.find(task => task.id === trashed).projectId, null);
  await owner.call('PATCH', 'tasks/' + root, { version: afterRoot.version, title: 'งานหลักหลังลบโปรเจกต์' });
  const { id: newSubtask } = await owner.call('POST', 'tasks', { workspaceId: groupId, parentId: root, title: 'งานย่อยใหม่' }, 201);
  assert.equal((await owner.state()).tasks.find(task => task.id === newSubtask).projectId, null);
  await member.call('PATCH', 'tasks/' + root + '/board', { action: 'place', taskId: child, sourceColumnId: 'todo', columnId: 'doing', confirmResponsibility: true });
  assert.equal((await owner.state()).tasks.find(task => task.id === child).status, 'doing');
  assert.deepEqual((await guest.state()).tasks.map(task => task.id).sort(), [root, child, newSubtask].sort());

  // Demo users can also add and delete a project.
  await demo.call('POST', 'demo', {});
  const demoWsId = (await demo.state()).workspaces[0].id;
  const { id: demoProjectId } = await demo.call('POST', 'projects', { workspaceId: demoWsId, name: 'โปรเจกต์ทดลอง' }, 201);
  assert.ok((await demo.state()).projects.some(project => project.id === demoProjectId));
  assert.deepEqual(await demo.call('DELETE', 'projects/' + demoProjectId), { ok: true });
  assert.ok(!(await demo.state()).projects.some(project => project.id === demoProjectId));
});

test('project deletion review binds collaboration roles and reading access without disclosing recipients', async t => {
  const client = await fixture(t, () => null);
  const owner = client(), helper = client(), advisor = client(), viewer = client(), teammate = client();
  const identities = ['helper', 'advisor', 'viewer', 'teammate'].map(role => `remove-project-${role}@example.test`);
  const { id: actorId } = await owner.register('remove-project-review-owner@example.test');
  const [helperAccount, advisorAccount, viewerAccount] = await Promise.all([helper, advisor, viewer, teammate]
    .map((actor, index) => actor.register(identities[index])));
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมตรวจสิทธิ์ก่อนลบ' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ตรวจสิทธิ์ก่อนลบ' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่จะเก็บไว้' }, 201);
  const path = `projects/${projectId}`, shares = `${path}/shares`, publication = `${path}/publication`;
  const reviewPath = `${path}/delete-review?expectedWorkspaceId=${workspaceId}`;
  const requestId = 'e'.repeat(32);
  const receipts = `${path}/operation-receipts/${requestId}`;
  const invitationQueue = 'collaboration/invitations';
  const invite = (role: string, identifier: string, scopeType = 'project', scopeId = projectId, extra = {}) =>
    owner.call('POST', invitationQueue, { scopeType, scopeId, role, identifier, ...extra });
  const decide = (actor: typeof owner, id: string, action: string) => actor.call('PATCH', `${invitationQueue}/${id}`, { action });
  async function bound(method: string, route: string, body?: object, status = 200) {
    const response = await owner.request(method, route, body, { [expectedAccountHeader]: actorId });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(result)}`);
    return result;
  }
  const review = () => bound('GET', reviewPath);
  const confirm = (review: string, status = 200) => bound('DELETE', path, { review, requestId, expectedWorkspaceId: workspaceId }, status);
  async function assertStale(revision: string) {
    assert.equal((await confirm(revision, 409)).code, 'project_delete_review_changed');
    assert.deepEqual(await bound('GET', receipts), { accountId: actorId, saved: false });
  }

  const pendingHelper = await invite('helper', identities[0]);
  const pendingAdvisor = await invite('advisor', identities[1]);
  const pendingTeam = await invite('member', identities[2], 'team', workspaceId, { sourceProjectId: projectId });
  const joinedTeam = await invite('member', identities[3], 'team', workspaceId, { sourceProjectId: projectId });
  await decide(teammate, joinedTeam.id, 'accept');
  const unrelatedTeam = await invite('member', identities[0], 'team', workspaceId);
  const expired = await invite('responsible', identities[2]);
  const invitationRows = rows(owner.store, 'collaboration_invitations');
  await invitationRows.updateOne({ _id: expired.id }, { $set: { expiresAt: Date.now() - 1000 } });
  await owner.call('POST', shares, { identifier: identities[2], delivery: 'account' });
  const first = await review();
  assert.deepEqual(first.access, {
    pendingInvitations: 3, activeGrants: 0, helpers: 0, advisors: 0,
    pendingViewInvitations: 1, activeViewGrants: 0, publicRead: false
  });
  const serialized = JSON.stringify(first);
  for (const secret of [...identities, helperAccount.id, advisorAccount.id, viewerAccount.id, pendingHelper.id, pendingAdvisor.id, pendingTeam.id]) {
    assert.equal(serialized.includes(secret), false);
  }

  await decide(helper, pendingHelper.id, 'accept');
  await assertStale(first.review);
  const afterAccept = await review();
  assert.deepEqual([afterAccept.access.pendingInvitations, afterAccept.access.activeGrants, afterAccept.access.helpers], [2, 1, 1]);
  await decide(owner, pendingAdvisor.id, 'cancel');
  await assertStale(afterAccept.review);
  const advisorInvite = await invite('advisor', identities[1]);
  await decide(advisor, advisorInvite.id, 'accept');
  const bothRoles = await review();
  assert.deepEqual([bothRoles.access.activeGrants, bothRoles.access.helpers, bothRoles.access.advisors], [2, 1, 1]);
  await owner.call('PATCH', `${path}/guests`, { id: pendingHelper.id, action: 'set-role', expectedRole: 'helper', role: 'advisor' });
  await assertStale(bothRoles.review);
  const bothAdvisors = await review();
  assert.deepEqual([bothAdvisors.access.activeGrants, bothAdvisors.access.helpers, bothAdvisors.access.advisors], [2, 0, 2]);

  const { shares: [pendingRead] } = await owner.call('GET', shares);
  await owner.call('DELETE', `${shares}/${pendingRead.id}`);
  const { link: viewLink } = await owner.call('POST', shares, { identifier: identities[2], delivery: 'link' });
  const replacedLink = await review();
  assert.deepEqual(replacedLink.access, bothAdvisors.access);
  await assertStale(bothAdvisors.review);
  const viewToken = new URLSearchParams(viewLink.split('#')[1]).get('project-invite');
  await viewer.call('POST', 'project-shares/accept', { token: viewToken });
  await assertStale(replacedLink.review);
  const afterRead = await review();
  assert.deepEqual([afterRead.access.pendingViewInvitations, afterRead.access.activeViewGrants], [0, 1]);

  const draft = { title: 'หน้าสาธารณะก่อนลบ', summary: '', includeStatus: false, taskIds: [taskId] };
  const publishPreview = await owner.call('POST', `${publication}/preview`, draft);
  const { publication: request } = await owner.call('POST', publication, { ...draft, previewRevision: publishPreview.revision });
  const { publication: published } = await owner.call('PATCH', publication, { revision: request.revision, action: 'approve', reason: 'ยืนยัน' });
  await assertStale(afterRead.review);
  const final = await review();
  assert.deepEqual(final.access, {
    pendingInvitations: 1, activeGrants: 2, helpers: 0, advisors: 2,
    pendingViewInvitations: 0, activeViewGrants: 1, publicRead: true
  });

  assert.deepEqual(await confirm(final.review), { ok: true });
  assert.deepEqual(await confirm(final.review), { ok: true, replayed: true });
  assert.deepEqual(await bound('GET', receipts), { accountId: actorId, saved: true });
  const statusOf = async (id: string) => (await invitationRows.findOne({ _id: id }))?.status;
  assert.deepEqual(await Promise.all([pendingHelper, advisorInvite, pendingTeam, joinedTeam, unrelatedTeam].map(item => statusOf(item.id))),
    ['revoked', 'revoked', 'cancelled', 'accepted', 'pending_acceptance']);
  assert.ok((await teammate.state()).workspaces.some(space => space.id === workspaceId));
  await viewer.call('GET', `tasks/${taskId}`, undefined, 404);
  assert.equal((await fetch(`${owner.origin}${published.path}`)).status, 404);
  assert.equal((await owner.state()).tasks.find(task => task.id === taskId).projectId, null);
});

test('profile updates, password rotation and team membership work across independent sessions', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), otherDevice = createClient(), peer = createClient();
  const email = 'profile-owner@example.test';
  const signup = await owner.register(email);
  assert.equal(signup.recoveryCodes, undefined);
  const backup = await owner.call('POST', 'profile/recovery-codes', { password: 'test-pass-1234' });
  assert.equal(backup.codes.length, 6);
  const { id: peerId } = await peer.register('profile-peer@example.test');
  await otherDevice.call('POST', 'login', { email, password: 'test-pass-1234' });
  await owner.call('PATCH', 'profile', { name: 'มิน', bio: 'ออกแบบผลิตภัณฑ์' });
  const self = (await otherDevice.state()).user;
  assert.equal(self.name, 'มิน');
  assert.equal(self.bio, 'ออกแบบผลิตภัณฑ์');
  assert.equal(self.email, email);
  const { id } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมเว็บไซต์', description: 'ดูแลเว็บ' }, 201);
  const team = 'workspaces/' + id;
  const { token } = await owner.call('POST', team + '/invites');
  await peer.call('POST', 'join', { token });
  const visible = (await peer.state()).people.find(person => person.id === signup.id);
  assert.deepEqual(visible, { id: signup.id, name: 'มิน', bio: 'ออกแบบผลิตภัณฑ์' });
  const profileDetails = [
    { label: 'ตำแหน่ง', value: 'นักออกแบบ', visible: true },
    { label: 'หมายเหตุส่วนตัว', value: 'เฉพาะเจ้าของบัญชี', visible: false },
  ];
  const profileDisplay = { showBio: false, showPhoto: false };
  await Promise.all([
    owner.call('PATCH', 'profile', { profileDisplay: { showPhoto: false }, expectedProfile: { showPhoto: true } }),
    otherDevice.call('PATCH', 'profile', { profileDisplay: { showBio: false }, expectedProfile: { showBio: true } }),
  ]);
  assert.deepEqual((await owner.state()).user.profileDisplay, profileDisplay);
  await owner.call('PATCH', 'profile', { profileDisplay, profileDetails });
  const updatedSelf = (await otherDevice.state()).user;
  assert.equal(updatedSelf.bio, 'ออกแบบผลิตภัณฑ์');
  assert.deepEqual(updatedSelf.profileDisplay, profileDisplay);
  assert.deepEqual(updatedSelf.profileDetails, profileDetails);
  const updatedPeer = (await peer.call('GET', 'state?view=summary')).people.find(person => person.id === signup.id);
  assert.deepEqual(updatedPeer, { id: signup.id, name: 'มิน', hideProfilePhoto: true, profileDetails: [profileDetails[0]] });
  const latestDetails = [{ ...profileDetails[0], visible: false }, profileDetails[1]];
  await owner.call('PATCH', 'profile', { profileDetails: latestDetails, expectedProfile: { profileDetails } });
  const rejectedProfile = await otherDevice.call('PATCH', 'profile', {
    name: 'ชื่อร่าง', profileDetails: [{ ...profileDetails[0], value: 'ร่างจากแท็บอื่น' }], expectedProfile: { name: 'มิน', profileDetails },
  }, 409);
  assert.equal(rejectedProfile.code, 'profile_edit_conflict');
  assert.equal((await owner.state()).user.name, 'มิน');
  await owner.call('PATCH', 'profile', { profileDetails: latestDetails, expectedProfile: { profileDetails } });
  assert.deepEqual((await peer.state()).people.find(person => person.id === signup.id), {
    id: signup.id, name: 'มิน', hideProfilePhoto: true, profileDetails: [],
  });
  await owner.call('PATCH', 'profile', { profileDetails: [{ label: ' ', value: 'รายละเอียด', visible: true }] }, 400);
  await peer.call('PATCH', team, { name: 'แก้โดยสมาชิก' }, 403);
  await owner.call('PATCH', team, { name: 'ทีมใหม่', description: 'โปรเจกต์หน้าเว็บ' });
  const shared = (await peer.state()).workspaces.find(space => space.id === id);
  assert.equal(shared.name, 'ทีมใหม่');
  assert.equal(shared.description, 'โปรเจกต์หน้าเว็บ');
  const { id: projectId } = await owner.call('POST', 'projects', {
    workspaceId: id, name: 'โปรเจกต์ของทีม', assigneeIds: [signup.id, peerId],
  }, 201);
  await peer.acceptCollaboration(projectId, 'responsible');
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId: id, title: 'ส่งมอบ', assigneeIds: [peerId] }, 201);
  await peer.acceptCollaboration(taskId, 'responsible');
  await owner.call('POST', team + '/leave', {}, 403);
  await peer.call('POST', team + '/leave', {});
  assert.equal((await peer.state()).people.some(person => person.id === signup.id), false);
  assert.deepEqual((await owner.state()).tasks.find(task => task.id === taskId).assigneeIds, []);
  assert.deepEqual((await rows(owner.store, 'projects').findOne({ _id: projectId }))?.assigneeIds, [signup.id]);
  const newPassword = 'new-private-password';
  await owner.call('POST', 'profile/password', { currentPassword: 'incorrect', password: newPassword }, 401);
  const changed = await owner.call('POST', 'profile/password', { currentPassword: 'test-pass-1234', password: newPassword });
  assert.ok(changed.recoveryCodes.length && !backup.codes.includes(changed.recoveryCodes[0]));
  assert.equal((await owner.state()).user.id, signup.id);
  await otherDevice.call('GET', 'state', undefined, 401);
  await otherDevice.call('POST', 'login', { email, password: 'test-pass-1234' }, 401);
  await otherDevice.call('POST', 'login', { email, password: newPassword });
});

test('workspace summaries defer member details and each profile read checks current membership and visibility', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), peer = createClient(), anonymous = createClient();
  const { id: ownerId } = await owner.register('lazy-profile-owner@example.test');
  const { id: peerId } = await peer.register('lazy-profile-peer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'Profile fixture team' }, 201);
  const workspace = `workspaces/${workspaceId}`;
  const profile = `${workspace}/members/${ownerId}/profile`;
  await peer.call('GET', profile, undefined, 404);
  await anonymous.call('GET', profile, undefined, 401);
  const { token } = await owner.call('POST', `${workspace}/invites`);
  await peer.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'Profile fixture board' }, 201);

  const publicDetail = { label: 'ตำแหน่ง', value: 'ผู้ประสานงาน', visible: true };
  const privateDetail = { label: 'รายละเอียดส่วนตัว', value: 'Private profile fixture', visible: false };
  await owner.call('PATCH', 'profile', { bio: 'แนะนำตัวสำหรับทีม', profileDetails: [publicDetail, privateDetail], profileDisplay: { showPhoto: false } });
  const profiles = Array.from({ length: 24 }, (_, index) => {
    const id = `peer-profile-fixture-${index}`;
    return {
      _id: id, id, seq: 300 + index, name: `สมาชิกทดสอบ ${index + 1}`,
      bio: `รายละเอียดสมาชิกทดสอบ ${index + 1} `.repeat(16), profileDetails: [publicDetail, privateDetail]
    };
  });
  await rows(owner.store, 'users').insertMany(profiles);
  await rows(owner.store, 'members').insertMany(profiles.map(person => ({
    _id: `${workspaceId}:${person.id}`, workspaceId, userId: person.id, seq: person.seq, role: 'member',
  })));

  const board = `state?view=summary&projectId=${projectId}`;
  const [full, compact] = await Promise.all([board, `${board}&deferProfiles=1`].map(path => peer.request('GET', path)));
  assert.equal(full.status, 200);
  assert.equal(compact.status, 200);
  const [fullText, compactText] = await Promise.all([full.text(), compact.text()]);
  const fullState = JSON.parse(fullText), compactState = JSON.parse(compactText);
  assert.equal(fullState.people.length, compactState.people.length);
  assert.equal(fullState.people.find(person => person.id === ownerId).bio, 'แนะนำตัวสำหรับทีม');
  assert.ok(compactState.people.every(person => person.bio === undefined && person.profileDetails === undefined));
  assert.deepEqual(compactState.people.find(person => person.id === ownerId), { id: ownerId, name: 'สมาชิก', hideProfilePhoto: true });
  assert.ok(Buffer.byteLength(compactText) < Buffer.byteLength(fullText));
  t.diagnostic(`Project summary with 26 fixture members: ${Buffer.byteLength(fullText)} → ${Buffer.byteLength(compactText)} JSON bytes; ` +
    `${full.headers.get('content-length')} → ${compact.headers.get('content-length')} HTTP body bytes`);

  assert.deepEqual(await peer.call('GET', profile), {
    accountId: peerId, profile: {
      id: ownerId, name: 'สมาชิก', hideProfilePhoto: true, bio: 'แนะนำตัวสำหรับทีม', profileDetails: [publicDetail],
    }
  });
  const personal = (await owner.state()).workspaces.find(space => space.type === 'personal');
  await peer.call('GET', `workspaces/${personal.id}/members/${ownerId}/profile`, undefined, 404);
  await owner.call('PATCH', 'profile', { profileDisplay: { showBio: false }, profileDetails: [{ ...publicDetail, visible: false }, privateDetail] });
  assert.deepEqual((await peer.call('GET', profile)).profile, { id: ownerId, name: 'สมาชิก', hideProfilePhoto: true, profileDetails: [] });
  await owner.call('POST', `${workspace}/remove-member`, { userId: peerId });
  await peer.call('GET', profile, undefined, 404);
  await owner.call('GET', `${workspace}/members/${peerId}/profile`, undefined, 404);
});

test('profile detail rows merge across sessions while preserving legacy reads, row conflicts, and the limit', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), otherDevice = createClient();
  const email = 'profile-detail-rows@example.test';
  const { id } = await owner.register(email);
  await otherDevice.call('POST', 'login', { email, password: 'test-pass-1234' });
  assert.deepEqual((await owner.state()).user.profileDetailRows, []);
  const first = { label: 'ตำแหน่ง', value: 'นักออกแบบ', visible: true };
  const second = { label: 'ช่องทางติดต่อ', value: 'ข้อความในทีม', visible: false };
  await rows(owner.store, 'users').updateOne({ _id: id }, { $set: { profileDetails: [first, second] } });
  const firstId = 'legacy-0', secondId = 'legacy-1';
  const old = (await owner.state()).user;
  assert.deepEqual(old.profileDetailRows, [{ id: firstId, ...first }, { id: secondId, ...second }]);
  assert.deepEqual((await otherDevice.state()).user.profileDetailRows, old.profileDetailRows);
  assert.deepEqual(old.profileDetails, [first, second]);

  const changedFirst = { ...first, value: 'หัวหน้าฝ่ายออกแบบ' };
  const changedSecond = { ...second, visible: true };
  const edit = (client: typeof owner, changes: unknown[], status = 200) =>
    client.call('PATCH', 'profile', { profileDetailChanges: changes }, status);
  const firstEdit = { id: firstId, expected: first, next: changedFirst };
  await Promise.all([
    edit(owner, [firstEdit]),
    edit(otherDevice, [{ id: secondId, expected: second, next: changedSecond }]),
  ]);
  assert.deepEqual((await owner.state()).user.profileDetailRows, [
    { id: firstId, ...changedFirst }, { id: secondId, ...changedSecond },
  ]);
  await edit(otherDevice, [firstEdit]);
  const conflict = await owner.call('PATCH', 'profile', {
    bio: 'ต้องรอบันทึกรายละเอียดด้วย', expectedProfile: { bio: '' },
    profileDetailChanges: [{ id: firstId, expected: first, next: { ...first, value: 'ค่าเก่าจากอีกแท็บ' } }],
  }, 409);
  assert.equal(conflict.code, 'profile_detail_conflict');
  assert.equal((await owner.state()).user.bio, undefined);

  const legacyFirst = { ...changedFirst, label: 'หน้าที่ในทีม' };
  await owner.call('PATCH', 'profile', {
    profileDetails: [legacyFirst, changedSecond], expectedProfile: { profileDetails: [changedFirst, changedSecond] },
  });
  const legacyUpdated = (await owner.state()).user;
  assert.deepEqual(legacyUpdated.profileDetails, [legacyFirst, changedSecond]);
  assert.notEqual(legacyUpdated.profileDetailRows[0].id, firstId);
  assert.equal(legacyUpdated.profileDetailRows[1].id, secondId);
  await edit(otherDevice, [{ id: secondId, expected: changedSecond, next: second }]);
  assert.deepEqual((await owner.state()).user.profileDetails, [legacyFirst, second]);
  await edit(owner, [{ id: firstId, expected: null, next: first }], 400);
  await edit(owner, [firstEdit, firstEdit], 400);

  const add = () => ({ id: randomUUID(), expected: null, next: { label: 'ป้ายกำกับ', value: 'รายละเอียด', visible: false } });
  const anotherAccount = createClient();
  await anotherAccount.register('profile-detail-other-account@example.test');
  const changedAccount = await anotherAccount.call('PATCH', 'profile', {
    bio: 'ฉบับร่างของบัญชีอื่น', expectedProfile: { bio: '', accountId: id, profileDetailChanges: true }, profileDetailChanges: [add()],
  }, 409);
  assert.equal(changedAccount.code, 'profile_account_changed');
  assert.equal((await anotherAccount.state()).user.bio, undefined);
  assert.deepEqual((await anotherAccount.state()).user.profileDetailRows, []);
  await edit(owner, [add(), add()]);
  const incoming = [add(), add()];
  const responses = await Promise.all([owner, otherDevice].map((client, index) =>
    client.request('PATCH', 'profile', { profileDetailChanges: [incoming[index]] }),
  ));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const loser = responses.find(response => response.status === 409);
  assert.equal((await loser.json()).code, 'profile_detail_limit');
  const atLimit = (await owner.state()).user.profileDetailRows;
  assert.equal(atLimit.length, 5);
  const finalAdd = add();
  const removal = { id: secondId, expected: second, next: null };
  await owner.call('PATCH', 'profile', {
    bio: 'บันทึกพร้อมรายละเอียด', expectedProfile: { bio: '', accountId: id, profileDetailChanges: true }, profileDetailChanges: [finalAdd, removal],
  });
  await edit(otherDevice, [removal]);
  const staleEdit = await edit(otherDevice, [{ id: secondId, expected: second, next: changedSecond }], 409);
  assert.equal(staleEdit.code, 'profile_detail_conflict');
  const updated = (await owner.state()).user;
  assert.equal(updated.bio, 'บันทึกพร้อมรายละเอียด');
  const afterReplacement = updated.profileDetailRows;
  assert.equal(afterReplacement.length, 5);
  assert.deepEqual(afterReplacement.map(row => row.id), [...atLimit.filter(row => row.id !== secondId).map(row => row.id), finalAdd.id]);
});

test('bound workspace requests preserve task changes and logout when the browser account changes', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), peer = createClient(), guest = createClient();
  const { id: ownerId } = await owner.register('bound-workspace-owner@example.test');
  const { id: peerId } = await peer.register('bound-workspace-peer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบบัญชี', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await peer.call('POST', 'join', { token });
  const original = 'รายละเอียดที่เปิดก่อนเปลี่ยนบัญชี';
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานร่วมทีม', description: original }, 201);
  const path = `tasks/${taskId}`;
  const { version } = await owner.call('GET', path);
  const expectedOwner = { [expectedAccountHeader]: ownerId };
  const expectedPeer = { [expectedAccountHeader]: peerId };
  const edit = { description: 'รายละเอียดหลังบันทึก', version };

  assert.equal((await guest.request('PATCH', path, edit, expectedOwner)).status, 401);
  const staleWrite = await peer.request('PATCH', path, edit, expectedOwner);
  assert.equal(staleWrite.status, 409);
  assert.equal((await staleWrite.json()).code, expectedAccountConflictCode);
  const staleRead = await peer.request('GET', path, undefined, expectedOwner);
  assert.equal(staleRead.status, 409);
  assert.equal((await staleRead.json()).code, expectedAccountConflictCode);
  const read = await peer.request('GET', path, undefined, expectedPeer);
  assert.equal(read.status, 200);
  const unchanged = await read.json();
  assert.equal(unchanged.description, original);
  assert.equal(unchanged.version, version);
  assert.equal((await peer.call('GET', path)).description, original);

  const saved = await peer.request('PATCH', path, edit, expectedPeer);
  assert.equal(saved.status, 200);
  assert.equal((await owner.call('GET', path)).description, edit.description);
  const staleLogout = await peer.request('POST', 'logout', {}, expectedOwner);
  assert.equal(staleLogout.status, 409);
  assert.equal((await staleLogout.json()).code, expectedAccountConflictCode);
  assert.equal(staleLogout.headers.has('set-cookie'), false);
  assert.equal((await peer.state()).user.id, peerId);
});

test('bound invitation decisions and team membership changes reject mismatched accounts before side effects', async t => {
  const mail: string[] = [];
  const client = await fixture(t, () => ({ base: new URL('https://meteam.example.test'), async send(email) { mail.push(email); } }));
  const owner = client(), coOwner = client(), creator = client(), guest = client();
  const { id: ownerId } = await owner.register('invite-account-owner@example.test');
  const { id: coOwnerId } = await coOwner.register('invite-account-coowner@example.test');
  const { id: creatorId } = await creator.register('invite-account-creator@example.test');
  const email = 'invite-account-guest@example.test';
  const { id: guestId } = await guest.register(email);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบผูกบัญชี', type: 'group' }, 201);
  const workspace = `workspaces/${workspaceId}`;
  const { token } = await owner.call('POST', `${workspace}/invites`);
  async function bound(actor: typeof owner, accountId: string, method: string, path: string, body?: object, status = 200) {
    const response = await actor.request(method, path, body, { [expectedAccountHeader]: accountId });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(result)}`);
    if (status === 409) assert.equal(result.code, expectedAccountConflictCode);
    return result;
  }

  await bound(coOwner, coOwnerId, 'POST', 'join', { token });
  await bound(creator, creatorId, 'POST', 'join', { token });
  const memberships = rows(owner.store, 'members');
  const member = (userId: string) => memberships.findOne({ workspaceId, userId });
  await memberships.updateOne({ workspaceId, userId: coOwnerId }, { $set: { role: 'owner' } });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์คำเชิญที่ผูกบัญชี' }, 201);
  const { id: taskId } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานร่วมโปรเจกต์' }, 201);
  const invites = 'collaboration/invitations';
  const invite = await bound(creator, creatorId, 'POST', invites, { scopeType: 'project', scopeId: projectId, role: 'helper', identifier: email, delivery: 'email' });
  const path = `${invites}/${invite.id}`;
  const stored = () => rows(owner.store, 'collaboration_invitations').findOne({ _id: invite.id });
  const decided = (accountId: string, action: string, expectedStatus: string, status = 200) =>
    bound(coOwner, accountId, 'PATCH', path, { action, expectedStatus }, status);
  const queuePath = `${invites}?includeAccount=1`;
  const staleQueue = await bound(coOwner, ownerId, 'GET', queuePath, undefined, 409);
  assert.deepEqual(Object.keys(staleQueue).sort(), ['code', 'error']);
  assert.ok(!JSON.stringify(staleQueue).includes(invite.id));
  assert.ok(!JSON.stringify(staleQueue).includes(email));
  const currentQueue = await bound(coOwner, coOwnerId, 'GET', queuePath);
  assert.equal(currentQueue.accountId, coOwnerId);
  assert.ok(currentQueue.review.some(row => row.id === invite.id && row.recipientEmail === email));

  const awaitingApproval = await stored();
  assert.equal(awaitingApproval.status, 'pending_approval');
  await decided(ownerId, 'approve', 'pending_approval', 409);
  assert.deepEqual(await stored(), awaitingApproval);
  assert.deepEqual(mail, []);
  await decided(coOwnerId, 'approve', 'pending_approval');
  const delivered = await stored();
  assert.equal(delivered.status, 'pending_acceptance');
  assert.deepEqual(mail, [email]);
  await decided(ownerId, 'resend', 'pending_acceptance', 409);
  assert.deepEqual(await stored(), delivered);
  assert.deepEqual(mail, [email]);
  await decided(coOwnerId, 'resend', 'pending_acceptance');
  assert.deepEqual(mail, [email, email]);
  assert.notEqual((await stored()).emailAttemptId, delivered.emailAttemptId);

  await bound(guest, guestId, 'PATCH', path, { action: 'accept', expectedStatus: 'pending_acceptance' });
  const accepted = await stored();
  assert.equal(accepted.status, 'accepted');
  assert.equal(await member(guestId), null);
  const guestPath = `projects/${projectId}/guests`;
  const candidatePath = `projects/${projectId}/invitation-candidates?includeIdentity=1`;
  for (const readPath of [guestPath, candidatePath]) {
    const denied = await bound(coOwner, ownerId, 'GET', readPath, undefined, 409);
    assert.deepEqual(Object.keys(denied).sort(), ['code', 'error']);
  }
  assert.ok((await bound(coOwner, coOwnerId, 'GET', guestPath)).some(row => row.id === invite.id && row.role === 'helper'));
  assert.ok((await bound(coOwner, coOwnerId, 'GET', candidatePath)).people.some(person => person.id === creatorId));
  await decided(ownerId, 'revoke', 'accepted', 409);
  assert.deepEqual(await stored(), accepted);
  await guest.call('GET', `tasks/${taskId}`);
  await decided(coOwnerId, 'revoke', 'accepted');
  await guest.call('GET', `tasks/${taskId}`, undefined, 404);
  assert.deepEqual(mail, [email, email]);

  await bound(guest, creatorId, 'POST', 'join', { token }, 409);
  assert.equal(await member(guestId), null);
  await bound(guest, guestId, 'POST', 'join', { token });
  const guestMembership = await member(guestId);
  assert.equal(guestMembership.role, 'member');
  await bound(guest, creatorId, 'POST', `${workspace}/leave`, {}, 409);
  assert.deepEqual(await member(guestId), guestMembership);
  await bound(guest, guestId, 'POST', `${workspace}/leave`, {});
  assert.equal(await member(guestId), null);
  const creatorMembership = await member(creatorId);
  await bound(coOwner, ownerId, 'POST', `${workspace}/remove-member`, { userId: creatorId }, 409);
  assert.deepEqual(await member(creatorId), creatorMembership);
  await bound(coOwner, coOwnerId, 'POST', `${workspace}/remove-member`, { userId: creatorId });
  assert.equal(await member(creatorId), null);
});

test('nested completion preserves its outcomes without changing the root board status', async t => {
  const alice = (await fixture(t))();
  await alice.register('alice@example.test');
  const workspaceId = (await alice.state()).workspaces[0].id;
  async function create(title, parentId, status = 'todo') {
    const { id } = await alice.call('POST', 'tasks', { workspaceId, title, parentId }, 201);
    await alice.advance(id, status);
    return id;
  }
  const task = async id => (await alice.state()).tasks.find(row => row.id === id);
  async function edit(id, status, expected = 200) {
    if (expected === 200) await alice.advance(id, status);
    else await alice.call('PATCH', 'tasks/' + id, { version: (await task(id)).version, status }, expected);
  }
  const root = await create('งานหลัก', null);
  const middle = await create('งานระหว่างระดับ', root);
  const first = await create('ใบที่หนึ่ง', middle, 'done');
  assert.equal((await task(root)).status, 'todo');
  assert.equal((await task(middle)).status, 'done');
  const second = await create('ใบที่สอง', middle);
  assert.equal((await task(root)).status, 'todo');
  await edit(root, 'done', 409);
  await edit(root, 'doing');
  const stale = (await task(second)).version;
  await edit(second, 'cancelled');
  assert.equal((await task(middle)).status, 'mixed');
  assert.equal((await task(root)).status, 'doing');
  await alice.call('PATCH', 'tasks/' + second, { version: stale, title: 'ค่าเก่า' }, 409);
  await edit(first, 'cancelled');
  assert.equal((await task(middle)).status, 'cancelled');
  await edit(first, 'closed');
  assert.equal((await task(middle)).status, 'mixed');
  await edit(second, 'closed');
  assert.equal((await task(middle)).status, 'closed');
  await edit(second, 'review');
  assert.equal((await task(root)).status, 'doing');
  const { history } = await alice.call('GET', 'tasks/' + middle);
  assert.ok(history.some(event => event.authorName === 'ระบบ' && event.body.includes('ผลลัพธ์ผสม')));
});

test('trash restores only its deletion event with comments, a deadline and an active parent', async t => {
  const client = (await fixture(t))();
  await client.register('trash@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const create = async (title, parentId, status) => {
    const { id } = await client.call('POST', 'tasks', { workspaceId, title, parentId }, 201);
    await client.advance(id, status);
    return id;
  };
  const parent = await create('แม่', null, 'doing');
  const finished = await create('เสร็จแล้ว', parent, 'done');
  const active = await create('ยังไม่เสร็จ', parent, 'doing');
  const comment = await client.call('POST', 'tasks/' + finished + '/comments', { body: 'บันทึกจากทีม' }, 201);
  await client.call('POST', 'tasks/' + active + '/comments', { body: 'ตอบกลับข้ามงาน', parentId: comment.id }, 404);
  async function remove(id) {
    const { version } = (await client.state()).tasks.find(row => row.id === id);
    await client.call('DELETE', 'tasks/' + id, { version });
  }
  async function restore(id, expected = 200) {
    const { version, expiresAt } = (await client.state()).trash.find(row => row.id === id);
    assert.ok(Date.parse(expiresAt) > Date.now() + 29 * 86400000);
    await client.call('POST', 'tasks/' + id + '/restore', { version }, expected);
  }
  await remove(active);
  assert.equal((await client.state()).tasks.find(row => row.id === parent).status, 'doing');
  await remove(parent);
  assert.equal((await client.state()).trash.find(row => row.id === parent).deletedCount, 2);
  await client.call('GET', 'tasks/' + finished, undefined, 404);
  await restore(active, 409);
  await restore(parent);
  assert.deepEqual((await client.state()).trash.map(row => row.id), [active]);
  assert.equal((await client.call('GET', 'tasks/' + finished)).comments[0].body, 'บันทึกจากทีม');
  await restore(active);
  assert.equal((await client.state()).tasks.find(row => row.id === parent).status, 'doing');
});

test('group invitations are reusable, members cannot manage the team or delete root tasks, and revocation applies immediately', async t => {
  const newClient = await fixture(t);
  const [owner, member, secondMember] = [newClient(), newClient(), newClient()];
  await owner.register('owner@example.test');
  const { id: memberId } = await member.register('member@example.test');
  await secondMember.register('second-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'กลุ่มทดสอบ', type: 'group' }, 201);
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานทีม' }, 201);
  await member.call('GET', 'tasks/' + taskId, undefined, 404);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await member.call('POST', 'join', { token });
  await member.call('POST', 'join', { token }, 409);
  await secondMember.call('POST', 'join', { token });
  assert.ok((await secondMember.state()).workspaces.some(row => row.id === workspaceId));
  await secondMember.call('POST', 'join', { token: 'invalid-token' }, 404);
  assert.equal((await member.state()).tasks.find(row => row.id === taskId).canDelete, false);
  const { id: sub } = await member.call('POST', 'tasks', { workspaceId, parentId: taskId, title: 'งานย่อย', assigneeIds: [memberId] }, 201);
  await member.call('DELETE', 'tasks/' + taskId, { version: 1 }, 403);
  await member.call('POST', 'workspaces/' + workspaceId + '/invites', {}, 403);
  await member.call('POST', 'tasks/' + sub + '/comments', { body: 'ทำแล้ว' }, 201);
  await owner.call('POST', 'workspaces/' + workspaceId + '/remove-member', { userId: memberId });
  await member.call('POST', 'tasks/' + sub + '/comments', { body: 'หลังออกจากกลุ่ม' }, 404);
  await member.call('GET', 'tasks/' + sub, undefined, 404);
  assert.ok(!(await member.state()).workspaces.some(row => row.id === workspaceId));
  assert.deepEqual((await owner.state()).tasks.find(row => row.id === sub).assigneeIds, []);
  const { id: org } = await owner.call('POST', 'workspaces', { name: 'องค์กร', type: 'organization' }, 201);
  await owner.call('POST', 'workspaces/' + org + '/invites', {}, 403);
});

test('renaming a task folder preserves links and deleting it leaves tasks in the combined list', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), other = newClient();
  const { id: userId } = await owner.register('task-folder-owner@example.test');
  await other.register('task-folder-other@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: folderId } = await owner.call('POST', 'task-folders', { name: 'แผนงานเดิม' });
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, folderId, title: 'งานในโฟลเดอร์', assigneeIds: [userId] }, 201);
  const path = 'task-folders/' + folderId;
  await other.call('PATCH', path, { name: 'เปลี่ยนโดยบัญชีอื่น' }, 404);
  await other.call('DELETE', path, undefined, 404);

  await owner.call('PATCH', path, { name: 'แผนงานใหม่' });
  const renamed = await owner.state();
  assert.deepEqual(renamed.taskFolders, [{ id: folderId, name: 'แผนงานใหม่' }]);
  assert.equal(renamed.taskFolderIds[taskId], folderId);
  await owner.call('DELETE', path);
  const after = await owner.state();
  assert.deepEqual(after.taskFolders, []);
  assert.deepEqual(after.taskFolderIds, {});
  assert.deepEqual(after.tasks.find(task => task.id === taskId), renamed.tasks.find(task => task.id === taskId));
  await owner.call('PATCH', 'tasks/' + taskId + '/folder', { folderId }, 404);
});

test('project folders group visible team work independently of personal folders', async t => {
  const client = await fixture(t);
  const owner = client(), responsible = client(), visitor = client(), outsider = client();
  await owner.register('project-folders-owner@example.test');
  const { id: responsibleId } = await responsible.register('project-folders-responsible@example.test');
  await visitor.register('project-folders-visitor@example.test');
  await outsider.register('project-folders-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมโฟลเดอร์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await responsible.call('POST', 'join', { token });
  await visitor.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'งานของทีม', assigneeIds: [responsibleId] }, 201);
  const { id: otherProject } = await owner.call('POST', 'projects', { workspaceId, name: 'งานอีกโปรเจกต์' }, 201);
  const folderPath = `projects/${projectId}/task-folders`;
  await visitor.call('POST', folderPath, { name: 'สร้างโดยผู้เยี่ยมชม' }, 404);
  await responsible.call('POST', folderPath, { name: 'ก่อนตอบรับ' }, 404);
  await responsible.acceptCollaboration(projectId, 'responsible');
  const shared = await responsible.call('POST', folderPath, { name: 'งานออกแบบ' });
  const { id: personal } = await responsible.call('POST', 'task-folders', { name: 'งานของฉัน' });
  await outsider.call('PATCH', `${folderPath}/${shared.id}`, { name: 'เปลี่ยนจากภายนอก' }, 404);
  const summary = (id: string) => `state?view=summary&projectId=${id}`;
  const folders = state => state.projects.find(project => project.id === projectId).taskFolders;
  const taskIn = (state, id: string) => state.tasks.find(task => task.id === id);
  assert.deepEqual(folders(await owner.call('GET', summary(projectId))), [shared]);
  assert.equal(folders(await visitor.call('GET', summary(projectId))), undefined);
  assert.equal(folders(await owner.call('GET', summary(otherProject))), undefined);
  await owner.call('POST', 'tasks', { workspaceId, projectId: otherProject, projectFolderId: shared.id, title: 'งานข้ามโปรเจกต์' }, 404);

  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่มีอยู่' }, 201);
  const { id: newTaskId } = await responsible.call('POST', 'tasks', { workspaceId, projectId, projectFolderId: shared.id, title: 'งานใหม่ในโฟลเดอร์' }, 201);
  const taskPath = `tasks/${taskId}/folder`;
  const sharedMove = { projectId, projectFolderId: shared.id };
  await visitor.call('PATCH', taskPath, sharedMove, 404);
  await responsible.call('PATCH', taskPath, { ...sharedMove, projectId: otherProject }, 404);
  const initial = await owner.request('GET', summary(projectId));
  assert.equal(taskIn(await initial.json(), taskId).projectFolderId, undefined);
  await responsible.call('PATCH', taskPath, { folderId: personal });
  await responsible.call('PATCH', taskPath, sharedMove);
  const reloaded = await owner.request('GET', summary(projectId), undefined, { 'If-None-Match': initial.headers.get('etag')! });
  assert.equal(reloaded.status, 200);
  const team = await reloaded.json();
  assert.equal(taskIn(team, taskId).projectFolderId, shared.id);
  assert.equal(taskIn(team, newTaskId).projectFolderId, shared.id);
  assert.equal(team.taskFolderIds[taskId], undefined);
  assert.equal((await responsible.call('GET', summary(projectId))).taskFolderIds[taskId], personal);

  await owner.call('PATCH', `${folderPath}/${shared.id}`, { name: 'แผนงาน' });
  assert.deepEqual(folders(await responsible.call('GET', summary(projectId))), [{ id: shared.id, name: 'แผนงาน' }]);
  await owner.call('DELETE', `${folderPath}/${shared.id}`);
  const after = await responsible.call('GET', summary(projectId));
  assert.deepEqual(folders(after), []);
  assert.equal(taskIn(after, taskId).projectFolderId, undefined);
  assert.equal(taskIn(after, newTaskId).projectFolderId, undefined);
  assert.equal(after.taskFolderIds[taskId], personal);
  await responsible.call('PATCH', taskPath, sharedMove, 404);
});

test('a folder owner can move selected links into a team project and copy out the plan without removing it', async t => {
  const client = await fixture(t);
  const owner = client(), teammate = client(), viewer = client(), guest = client();
  await owner.register('copy-owner@example.test');
  const { id: memberId } = await teammate.register('copy-member@example.test');
  const { id: viewerId } = await viewer.register('copy-viewer@example.test');
  const guestEmail = 'copy-guest@example.test';
  await guest.register(guestEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await teammate.call('POST', 'join', { token });
  await viewer.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทีม', assigneeIds: [memberId] }, 201);
  await teammate.acceptCollaboration(projectId, 'responsible');
  const { id: other } = await owner.call('POST', 'projects', { workspaceId, name: 'อีกโปรเจกต์' }, 201);
  const { id: folderId } = await teammate.call('POST', 'task-folders', { name: 'ชื่อส่วนตัว' });
  const path = `projects/${projectId}/task-folders`;
  const statePath = 'state?view=summary&projectId=' + projectId;
  const move = (taskIds: string[], source = folderId) => ({ name: 'งานทีม', moveFrom: { folderId: source, taskIds } });
  const personalTask = async (title: string, project = projectId) => {
    const { id } = await owner.call('POST', 'tasks', {
      workspaceId, projectId: project, title,
      ...(project === other ? { assigneeIds: [memberId] } : {})
    }, 201);
    if (project === other) await teammate.acceptCollaboration(id, 'responsible');
    await teammate.call('PATCH', `tasks/${id}/folder`, { folderId });
    return id;
  };
  const first = await personalTask('งานที่เลือก');
  const skip = await personalTask('งานที่ไม่เลือก');
  const elsewhere = await personalTask('ต่างโปรเจกต์', other);
  const restricted = await personalTask('จำกัดสิทธิ์');
  const access = `tasks/${restricted}/work-access`;
  const { revision } = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision, memberIds: [] });
  await owner.call('POST', path, move([first]), 404);
  await viewer.call('POST', path, move([first]), 404);
  await teammate.call('POST', path, move([]), 409);
  await teammate.call('POST', path, move([first, first]), 400);
  await teammate.call('POST', path, move([first, elsewhere]), 409);
  await teammate.call('POST', path, move([first, restricted]), 404);
  const before = await viewer.request('GET', statePath);
  const folders = state => state.projects.find(p => p.id === projectId).taskFolders;
  assert.equal(folders(await before.json()), undefined);
  const ownerBefore = await owner.request('GET', statePath);
  const shared = await teammate.call('POST', path, move([first]));
  const poll = await owner.request('GET', statePath, undefined, { 'If-None-Match': ownerBefore.headers.get('etag')! });
  assert.equal(poll.status, 200);
  const state = await poll.json();
  assert.deepEqual(folders(state), [shared]);
  assert.deepEqual(state.tasks.filter(t => t.projectFolderId === shared.id).map(t => t.id), [first]);
  assert.ok(state.tasks.some(t => t.id === restricted && !t.projectFolderId));
  assert.ok(!JSON.stringify(state).includes('ชื่อส่วนตัว'));
  assert.equal(folders(await viewer.call('GET', statePath)), undefined);
  assert.equal(state.taskFolderIds[first], undefined);
  const personalAfter = await teammate.call('GET', statePath);
  assert.equal(personalAfter.taskFolderIds[first], undefined);
  assert.equal(personalAfter.taskFolderIds[skip], folderId);
  await teammate.call('POST', path, move([skip, first]), 409);
  const unchanged = await owner.call('GET', statePath);
  assert.deepEqual(folders(unchanged), [shared]);
  assert.equal(unchanged.tasks.find(t => t.id === skip).projectFolderId, undefined);
  const { link } = await owner.call('POST', `projects/${projectId}/shares`, { identifier: guestEmail, delivery: 'link' });
  await guest.call('POST', 'project-shares/accept', { token: new URLSearchParams(link.split('#')[1]).get('project-invite') });
  const external = await guest.call('GET', 'state?view=summary&sharedProjectId=' + projectId);
  assert.ok(external.tasks.some(t => t.id === first));
  assert.ok(!JSON.stringify(external).includes(shared.id));
  assert.ok(!JSON.stringify(external).includes(shared.name));
  await guest.call('POST', `tasks/${first}/copy-plan`, { requestId: randomUUID().replaceAll('-', '') }, 404);

  const card = `tasks/${first}`;
  const { id: planCard } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: first, title: 'การ์ดของแผน' }, 201);
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: planCard, title: 'งานย่อยของแผน' }, 201);
  await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: child, title: 'งานย่อยระดับถัดไป', boardOnly: true }, 201);
  await owner.call('PATCH', 'tasks/' + planCard + '/checklist', { action: 'add', title: 'เกณฑ์ตรวจรับ' });
  const requestId = randomUUID().replaceAll('-', '');
  await viewer.call('POST', card + '/copy-plan', { requestId }, 404);
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: viewerId, memberIds: viewerId } });
  const copy = await viewer.call('POST', card + '/copy-plan', { requestId });
  assert.deepEqual(await viewer.call('POST', card + '/copy-plan', { requestId }), copy);
  const copyState = await viewer.state();
  const personalSpace = copyState.workspaces.find(w => w.type === 'personal' && w.role === 'owner');
  const plan = copyState.tasks.find(t => t.id === copy.id);
  assert.equal(plan.workspaceId, personalSpace.id);
  assert.equal(plan.title, 'งานที่เลือก');
  assert.equal(plan.projectId, null);
  assert.equal(plan.teamPlan, undefined);
  assert.equal(plan.status, 'todo');
  const copiedCard = copyState.tasks.find(t => t.parentId === copy.id);
  assert.equal(copiedCard.boardOnly, true);
  const copiedChild = copyState.tasks.find(t => t.parentId === copiedCard.id);
  assert.equal(copiedChild.title, 'งานย่อยของแผน');
  assert.notEqual(copiedChild.id, child);
  const nested = copyState.tasks.find(t => t.parentId === copiedChild.id);
  assert.equal(nested.title, 'งานย่อยระดับถัดไป');
  assert.equal(nested.boardOnly, true);
  assert.deepEqual((await viewer.call('GET', `tasks/${copiedCard.id}`)).checklist.map(item => [item.title, item.done, item.linkedTaskId]),
    [['เกณฑ์ตรวจรับ', false, undefined], ['งานย่อยของแผน', false, copiedChild.id]]);
  await owner.call('GET', `tasks/${copy.id}`, undefined, 404);
  // Old plans stored manual items directly on the task. Copy them onto a card only.
  const oldItem = { id: randomUUID(), title: 'รายการก่อนแยกการ์ด', done: true };
  await rows(owner.store, 'tasks').updateOne({ _id: first }, { $set: { checklist: [oldItem] } });
  const migrated = await viewer.call('POST', card + '/copy-plan', { requestId: randomUUID().replaceAll('-', '') });
  const oldCard = (await viewer.state()).tasks.find(task => task.parentId === migrated.id && task.title === 'รายการจากแผนเดิม');
  assert.equal(oldCard.boardOnly, true);
  assert.deepEqual((await viewer.call('GET', `tasks/${migrated.id}`)).checklist, []);
  const [copiedItem] = (await viewer.call('GET', `tasks/${oldCard.id}`)).checklist;
  assert.equal(copiedItem.title, oldItem.title);
  assert.equal(copiedItem.done, false);
  assert.deepEqual((await owner.call('GET', card)).checklist, [oldItem]);
  const current = await owner.call('GET', statePath);
  assert.equal(current.tasks.find(t => t.id === first).projectFolderId, shared.id);
  const expectedProjectMove = { workspaceId, projectId };
  await owner.call('PATCH', card, { expectedProjectMove, projectId: other }, 409);
  await teammate.call('PATCH', card + '/folder', { folderId }, 409);
  await owner.call('PATCH', `tasks/${restricted}/folder`, { projectId, projectFolderId: shared.id });
  await owner.call('POST', `tasks/${restricted}/copy-plan`, { requestId: randomUUID().replaceAll('-', '') }, 403);
  const { id: parent } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลักที่ยังไม่ได้จัดกลุ่ม' }, 201);
  await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: parent, projectFolderId: shared.id, title: 'งานย่อยในโฟลเดอร์ทีม' }, 201);
  await owner.call('PATCH', `tasks/${parent}`, { expectedProjectMove, projectId: other }, 409);
  await owner.call('DELETE', path + '/' + shared.id);
  assert.equal((await owner.call('GET', statePath)).tasks.find(t => t.id === first).teamPlan, true);
  await owner.call('PATCH', card, { expectedProjectMove, projectId: other }, 409);

  const last = await teammate.call('POST', 'task-folders', { name: 'ย้ายครบ' });
  await teammate.call('PATCH', `tasks/${skip}/folder`, { folderId: last.id });
  await teammate.call('POST', path, move([skip], last.id));
  assert.ok(!(await teammate.state()).taskFolders.some(f => f.id === last.id));
  const empty = await teammate.call('POST', 'task-folders', { name: 'แฟ้มว่าง' });
  await teammate.call('POST', path, move([], empty.id));
  assert.ok(!(await teammate.state()).taskFolders.some(f => f.id === empty.id));
});

test('deleting a subtask board column keeps its cards and their workflow status', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  await owner.register('board-column-owner@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'บอร์ดงานแม่' }, 201);
  const path = 'tasks/' + parentId + '/board';
  const parent = async () => (await owner.state()).tasks.find(task => task.id === parentId);
  assert.deepEqual(taskBoardColumnIds((await parent()).board ?? {}), ['todo', 'doing', 'done']);
  await owner.call('PATCH', path, { action: 'add', title: 'คอลัมน์จัดเอง' });
  const [column] = (await parent()).board.columns;
  const reviewPath = `${path}?deleteColumn=${column.id}`;
  const empty = await owner.call('GET', reviewPath);
  assert.equal(empty.title, 'คอลัมน์จัดเอง');
  assert.equal(empty.cardCount, 0);
  const { id } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานที่ต้องเก็บ', boardColumn: column.id }, 201);
  const { id: existingId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานในปลายทาง' }, 201);
  const conflict = await owner.call('PATCH', path, { action: 'delete', columnId: column.id, review: empty.review }, 409);
  assert.equal(conflict.code, 'board_column_delete_review_changed');
  await owner.call('PATCH', path, { action: 'delete', columnId: column.id }, 400);
  await owner.call('PATCH', path, { action: 'delete', columnId: column.id, destinationId: column.id }, 400);
  const withCard = await owner.call('GET', reviewPath);
  assert.equal(withCard.cardCount, 1);
  await owner.call('PATCH', path, { action: 'rename', columnId: 'todo', title: 'ปลายทางที่เพิ่งเปลี่ยนชื่อ' });
  await owner.call('PATCH', path, { action: 'delete', columnId: column.id, destinationId: 'todo', review: withCard.review }, 409);
  assert.equal((await owner.state()).tasks.find(task => task.id === id).boardPlacement.column, column.id);
  const latest = await owner.call('GET', reviewPath);
  assert.equal(latest.destinations.find(item => item.id === 'todo').title, 'ปลายทางที่เพิ่งเปลี่ยนชื่อ');
  await owner.call('PATCH', path, { action: 'delete', columnId: column.id, destinationId: 'todo', review: latest.review });
  await owner.call('PATCH', path, { action: 'delete', columnId: column.id, destinationId: 'todo', review: latest.review }, 409);

  const child = async () => (await owner.state()).tasks.find(task => task.id === id);
  assert.deepEqual((await child()).boardPlacement, { column: 'todo', rank: 1 });
  assert.deepEqual((await owner.state()).tasks.find(task => task.id === existingId).boardPlacement, { column: 'todo', rank: 0 });
  assert.equal((await child()).status, 'todo');
  await owner.call('PATCH', path, { action: 'delete', columnId: 'todo', destinationId: 'doing' });
  const remaining = taskBoardColumnIds((await parent()).board);
  assert.deepEqual(remaining, ['doing', 'done']);
  assert.equal(taskBoardColumn(await child(), remaining), 'doing');
  await owner.call('PATCH', path, { action: 'place', columnId: 'doing', taskId: id, confirmResponsibility: true });
  assert.equal((await child()).status, 'todo');
  await owner.call('PATCH', path, { action: 'delete', columnId: 'done' });
  await owner.call('PATCH', path, { action: 'delete', columnId: 'doing' }, 400);
});

test('reordering board columns persists the display order and preserves card placement', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), member = makeClient();
  await owner.register('column-order-owner@example.test');
  const { id: memberId } = await member.register('column-order-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมจัดลำดับคอลัมน์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์จัดลำดับ' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: memberId });
  await member.acceptCollaboration(projectId, 'member');
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'บอร์ดจัดลำดับ' }, 201);
  const path = `tasks/${parentId}/board`;
  const task = async (id: string) => (await owner.state()).tasks.find(task => task.id === id);
  const board = async () => (await task(parentId)).board ?? {};
  await owner.call('PATCH', path, { action: 'delete', columnId: 'todo' });
  await owner.call('PATCH', path, { action: 'add', title: 'ตรวจเอกสาร' });
  const [custom] = (await board()).columns;
  const { id: legacyId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'การ์ดที่ไม่มีตำแหน่ง' }, 201);
  const { id: placedId } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'การ์ดในคอลัมน์ใหม่', boardColumn: custom.id }, 201);
  const placed = await task(placedId);
  const command = { action: 'reorder', columnId: custom.id, targetColumnId: 'doing', expectedOrder: ['doing', 'done', custom.id] };
  await member.call('PATCH', path, command, 404);
  assert.deepEqual(taskBoardDisplayOrder(await board()), command.expectedOrder);
  await owner.call('PATCH', path, { ...command, targetColumnId: 'missing' }, 400);
  await owner.call('PATCH', path, command);
  assert.deepEqual(taskBoardDisplayOrder(await board()), [custom.id, 'doing', 'done']);
  assert.deepEqual(await task(placedId), placed);
  assert.equal(taskBoardColumn(await task(legacyId), taskBoardColumnIds(await board())), 'doing');

  const stale = await owner.call('PATCH', path, { ...command, targetColumnId: 'done' }, 409);
  assert.equal(stale.code, boardColumnOrderChangedCode);
  await owner.call('PATCH', path, { action: 'rename', columnId: custom.id, title: 'ตรวจและอนุมัติ' });
  await owner.call('PATCH', path, { action: 'add', title: 'คอลัมน์ถัดไป' });
  const updated = await board();
  assert.equal(updated.columns[0].title, 'ตรวจและอนุมัติ');
  assert.deepEqual(taskBoardDisplayOrder(updated), [custom.id, 'doing', 'done', updated.columns[1].id]);
  await owner.call('PATCH', path, { action: 'delete', columnId: 'done' });
  assert.deepEqual(taskBoardDisplayOrder(await board()), [custom.id, 'doing', updated.columns[1].id]);
});

test('renaming a board column rejects a stale title and preserves other column edits', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), peer = makeClient();
  await owner.register('column-name-owner@example.test');
  const { id: peerId } = await peer.register('column-name-editor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมเปลี่ยนชื่อคอลัมน์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await peer.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบชื่อ' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: peerId });
  await peer.acceptCollaboration(projectId, 'member');
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'บอร์ดงานร่วมกัน', assigneeIds: [peerId] }, 201);
  await peer.acceptCollaboration(parentId, 'responsible');
  const path = `tasks/${parentId}/board`;
  const board = async () => (await owner.state()).tasks.find(task => task.id === parentId).board;
  await owner.call('PATCH', path, { action: 'add', title: 'ชื่อก่อนแก้' });
  const [column] = (await board()).columns;
  await peer.call('PATCH', path, { action: 'rename', columnId: column.id, title: 'ชื่อที่เพื่อนบันทึก' });
  const command = { action: 'rename', columnId: column.id, expectedTitle: column.title, title: 'ชื่อที่ฉันกำลังแก้' };
  const conflict = await owner.call('PATCH', path, command, 409);
  assert.equal(conflict.code, 'board_column_rename_conflict');
  const titlePath = `${path}?columnTitle=${column.id}`;
  const current = await owner.call('GET', titlePath);
  assert.equal(current.title, 'ชื่อที่เพื่อนบันทึก');
  await peer.call('PATCH', path, { action: 'rename', columnId: column.id, expectedTitle: current.title, title: 'ชื่อที่เพื่อนแก้อีกรอบ' });
  await owner.call('PATCH', path, { ...command, expectedTitle: current.title }, 409);
  const reviewed = await owner.call('GET', titlePath);
  assert.equal(reviewed.title, 'ชื่อที่เพื่อนแก้อีกรอบ');
  await peer.call('PATCH', path, { action: 'rename', columnId: 'doing', title: 'สถานะที่ตั้งชื่อใหม่' });
  const confirmed = { ...command, expectedTitle: reviewed.title };
  await owner.call('PATCH', path, confirmed);
  assert.equal((await board()).columns[0].title, command.title);
  assert.equal((await board()).names.doing, 'สถานะที่ตั้งชื่อใหม่');
  const revision = (await rows(owner.store, 'projects').findOne({ _id: projectId })).boardRevision;
  await owner.call('PATCH', path, confirmed);
  assert.equal((await rows(owner.store, 'projects').findOne({ _id: projectId })).boardRevision, revision);

  await peer.call('PATCH', path, { action: 'delete', columnId: column.id });
  await owner.call('PATCH', path, confirmed, 409);
  await owner.call('GET', titlePath, undefined, 404);
});

test('board drops reject a stale position of the same card without rejecting moves of other cards', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), peer = makeClient(), outsider = makeClient();
  const { id: ownerId } = await owner.register('order-owner@example.test');
  const { id: peerId } = await peer.register('order-peer@example.test');
  await outsider.register('order-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมจัดลำดับการ์ด' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await peer.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์จัดการ์ด' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'appoint-manager', userId: peerId });
  await peer.acceptCollaboration(projectId, 'manager');
  const scope = { workspaceId, projectId };
  const { id: parentId } = await owner.call('POST', 'tasks', { ...scope, title: 'บอร์ดร่วมกัน' }, 201);
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(title => owner.call('POST', 'tasks', { ...scope, parentId, title, assigneeIds: [ownerId, peerId] }, 201)));
  const ids = [a.id, b.id, c.id];
  const path = `tasks/${parentId}/board`;
  const read = async () => (await owner.call('GET', `state?projectId=${projectId}&view=summary`)).tasks.filter(card => ids.includes(card.id));
  const current = async (id: string) => (await read()).find(card => card.id === id);
  const drop = (taskId: string, anchorId: string, expectedPosition: string | null, after = false) =>
    ({ action: 'place', taskId, anchorId, expectedPosition, after, sourceColumnId: 'todo', columnId: 'todo' });

  await peer.call('PATCH', path, drop(a.id, c.id, null, true));
  const stale = drop(a.id, b.id, null);
  await outsider.call('PATCH', path, stale, 404);
  const conflict = await owner.call('PATCH', path, stale, 409);
  assert.equal(conflict.code, 'board_card_position_changed');
  assert.equal((await current(a.id)).boardPlacement.rank, (await current(c.id)).boardPlacement.rank + 1);

  const before = await current(a.id);
  assert.ok(before.boardPositionRevision);
  // Renumbering after a neighbor's drop and editing a title do not replace this card's position revision.
  await peer.call('PATCH', path, drop(b.id, c.id, null, true));
  await owner.call('PATCH', `tasks/${a.id}`, { title: 'บันทึกชื่อใหม่ระหว่างลาก', version: before.version });
  assert.equal((await current(a.id)).boardPositionRevision, before.boardPositionRevision);
  const moveId = 'a'.repeat(32);
  const next = { ...drop(a.id, c.id, before.boardPositionRevision), moveId };
  await owner.call('PATCH', path, next);
  const placed = await current(a.id);
  assert.equal(placed.title, 'บันทึกชื่อใหม่ระหว่างลาก');
  assert.equal(placed.boardPositionRevision, `${ownerId}:${moveId}`);
  await owner.call('PATCH', path, next);
  await owner.call('PATCH', path, { ...next, expectedPosition: placed.boardPositionRevision }, 409);
  assert.deepEqual(await current(a.id), placed);

  // Moving away and back still changes the position revision even if the source column matches again.
  await peer.call('PATCH', path, { action: 'move', taskIds: [a.id], sourceColumnId: 'todo', columnId: 'doing', confirmResponsibility: true });
  await peer.call('PATCH', path, { action: 'move', taskIds: [a.id], sourceColumnId: 'doing', columnId: 'todo', confirmResponsibility: true });
  const retry = await owner.call('PATCH', path, drop(a.id, c.id, placed.boardPositionRevision), 409);
  assert.equal(retry.code, 'board_card_position_changed');
});

test('moving selected cards between subtask board columns keeps remaining cards and preserves the source column', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  const { id: ownerId } = await owner.register('board-move-owner@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานหลักของฉัน', assigneeIds: [ownerId] }, 201);
  const path = 'tasks/' + parentId + '/board';
  const parent = async () => (await owner.state()).tasks.find(task => task.id === parentId);
  const card = async (id: string) => (await owner.state()).tasks.find(task => task.id === id);

  await owner.call('PATCH', path, { action: 'add', title: 'คอลัมน์สำรอง' });
  const [custom] = (await parent()).board.columns;
  const { id: firstId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานที่ 1', assigneeIds: [ownerId], boardColumn: custom.id }, 201);
  const { id: secondId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานที่ 2', assigneeIds: [ownerId], boardColumn: custom.id }, 201);
  const { id: thirdId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานที่ 3', assigneeIds: [ownerId], boardColumn: custom.id }, 201);

  await owner.call('PATCH', path, { action: 'move', sourceColumnId: custom.id, columnId: 'doing', taskIds: [] }, 400);
  await owner.call('PATCH', path, { action: 'move', sourceColumnId: custom.id, columnId: custom.id, taskIds: [firstId] }, 400);
  await owner.call('PATCH', path, { action: 'move', sourceColumnId: 'todo', columnId: 'doing', taskIds: [firstId] }, 409);

  await owner.call('PATCH', path, { action: 'move', sourceColumnId: custom.id, columnId: 'doing', taskIds: [secondId] });
  const columnsAfterPartial = taskBoardColumnIds((await parent()).board ?? {});
  assert.ok(columnsAfterPartial.includes(custom.id));
  assert.equal(taskBoardColumn(await card(secondId), columnsAfterPartial), 'doing');
  assert.equal((await card(secondId)).status, 'doing');
  assert.equal(taskBoardColumn(await card(firstId), columnsAfterPartial), custom.id);
  assert.equal(taskBoardColumn(await card(thirdId), columnsAfterPartial), custom.id);
  assert.equal((await card(firstId)).status, 'todo');
  assert.equal((await card(thirdId)).status, 'todo');

  await owner.call('PATCH', path, { action: 'move', sourceColumnId: custom.id, columnId: 'done', taskIds: [firstId, thirdId] });
  const columnsAfterAllMoved = taskBoardColumnIds((await parent()).board ?? {});
  assert.ok(columnsAfterAllMoved.includes(custom.id));
  assert.equal(taskBoardColumn(await card(firstId), columnsAfterAllMoved), 'done');
  assert.equal(taskBoardColumn(await card(thirdId), columnsAfterAllMoved), 'done');
  assert.equal((await card(firstId)).status, 'done');
  assert.equal((await card(thirdId)).status, 'done');
});

test('main board moves bypass workflow steps without modifying subtasks', async t => {
  const owner = (await fixture(t))();
  const { id: userId } = await owner.register('main-board-owner@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: rootId } = await owner.call('POST', 'tasks', { workspaceId, title: 'หัวข้องานหลัก' }, 201);
  const { id: childId } = await owner.call('POST', 'tasks', { workspaceId, parentId: rootId, title: 'งานย่อยที่ต้องคงเดิม' }, 201);
  const { id: sub } = await owner.call('POST', 'tasks', { workspaceId, parentId: childId, title: 'งานย่อย' }, 201);
  const read = async (id: string) => (await owner.state()).tasks.find(task => task.id === id);
  const child = await read(childId);
  const path = 'tasks/' + rootId + '/board-status';
  await owner.call('PATCH', 'tasks/' + childId + '/board-status', { version: child.version, status: 'done' }, 404);
  await owner.call('PATCH', 'tasks/' + rootId, { version: (await read(rootId)).version, status: 'done' }, 409);
  const rejected = await owner.call('PATCH', path, { version: (await read(rootId)).version, status: 'done', confirmResponsibility: true }, 409);
  assert.equal(rejected.code, 'unfinished_subtasks');
  assert.deepEqual((await read(rootId)).assigneeIds, []);
  assert.deepEqual((await read(childId)).checklistProgress, { total: 1, done: 0 });
  for (const status of ['review', 'rework', 'todo']) {
    await owner.call('PATCH', path, { version: (await read(rootId)).version, status, confirmResponsibility: true });
    const root = await read(rootId);
    assert.equal(root.status, status);
    assert.deepEqual(root.assigneeIds, [userId]);
    assert.deepEqual(await read(childId), child);
  }
  await owner.call('PATCH', `tasks/${sub}/board-status`, { status: 'done', version: (await read(sub)).version, confirmResponsibility: true });
  assert.deepEqual((await read(childId)).checklistProgress, { total: 1, done: 1 });
  await owner.call('PATCH', path, { version: (await read(rootId)).version, status: 'done' });
  assert.equal((await read(rootId)).status, 'done');
});

test('task boards retain legacy children and only an empty board can complete its task', async t => {
  const client = await fixture(t);
  const owner = client(), other = client();
  const { id: userId } = await owner.register('legacy-board-owner@example.test');
  await other.register('legacy-board-other@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานหลัก', assigneeIds: [userId] }, 201);
  const { id: legacy } = await owner.call('POST', 'tasks', { workspaceId, parentId: root, title: 'การ์ดเดิม', assigneeIds: [userId] }, 201);
  await rows(owner.store, 'tasks').updateOne({ _id: legacy }, { $unset: { boardOnly: '' } });
  const path = `tasks/${root}/board`;
  const move = { action: 'place', taskId: legacy, sourceColumnId: 'todo', columnId: 'done', confirmResponsibility: false };
  await other.call('PATCH', path, move, 404);
  assert.ok(!(await other.state()).tasks.some(task => task.id === legacy));
  await owner.call('PATCH', path, move);
  const state = await owner.state();
  const restored = state.tasks.find(task => task.id === legacy);
  assert.equal(restored.boardOnly, undefined);
  assert.equal(restored.parentId, root);
  assert.equal(restored.status, 'done');
  assert.equal(restored.boardPlacement.column, 'done');
  const rootEntry = state.tasks.find(task => task.id === root);
  const rejected = await owner.call('PATCH', path, { action: 'complete-empty-board', version: rootEntry.version }, 409);
  assert.equal(rejected.code, 'board_no_longer_empty');

  const legacyBoard = `tasks/${legacy}/board`;
  assert.equal(emptyTaskBoardStatus(restored), 'todo');
  assert.equal(taskBoardProgress(restored, []).status, 'todo');
  const confirmLegacy = { action: 'complete-empty-board', version: restored.version, moveId: 'f'.repeat(32) };
  await owner.call('PATCH', legacyBoard, confirmLegacy);
  await owner.call('PATCH', legacyBoard, confirmLegacy);
  const confirmed = (await owner.state()).tasks.find(task => task.id === legacy);
  assert.equal(confirmed.version, restored.version + 1);
  assert.equal(confirmed.boardPlacement.column, 'done');
  assert.equal(taskBoardProgress(confirmed, []).status, 'done');

  await owner.call('PATCH', path, { ...move, sourceColumnId: 'done', columnId: 'doing' });
  await owner.call('PATCH', path, { ...move, sourceColumnId: 'doing' });
  const movedAgain = (await owner.state()).tasks.find(task => task.id === legacy);
  assert.equal(emptyTaskBoardStatus(movedAgain), 'todo');

  let current = movedAgain;
  for (const columnId of ['doing', 'done', 'todo']) {
    await owner.call('PATCH', legacyBoard, { action: 'move-empty-board', columnId, version: current.version });
    current = (await owner.state()).tasks.find(task => task.id === legacy);
    assert.equal(current.status, columnId);
    assert.equal(emptyTaskBoardStatus(current), columnId);
    assert.equal(taskBoardProgress(current, []).status, columnId);
  }

  const { id: card } = await owner.call('POST', 'tasks', { workspaceId, parentId: root, title: 'การ์ดใหม่' }, 201);
  const { id: subtask } = await owner.call('POST', 'tasks', { workspaceId, parentId: card, title: 'งานย่อยว่าง', assigneeIds: [userId] }, 201);
  const before = (await owner.state()).tasks.find(task => task.id === subtask);
  const complete = { action: 'complete-empty-board', version: before.version, moveId: 'e'.repeat(32) };
  await other.call('PATCH', `tasks/${subtask}/board`, complete, 404);
  await owner.call('PATCH', `tasks/${subtask}/board`, complete);
  await owner.call('PATCH', `tasks/${subtask}/board`, complete);
  const completed = (await owner.state()).tasks.find(task => task.id === subtask);
  assert.equal(completed.status, 'done');
  assert.equal(completed.emptyBoardStatus, 'done');
  assert.equal(completed.version, before.version + 1);
});

test('aligning an empty board with its recorded status keeps the existing assignees', async t => {
  const client = await fixture(t);
  const owner = client(), outsider = client();
  await owner.register('empty-board-owner@example.test');
  await outsider.register('empty-board-outsider@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานที่ปิดแล้วของข้อมูลเดิม' }, 201);
  await rows(owner.store, 'tasks').updateOne({ _id: id }, { $set: { status: 'done', manualStatus: 'done', emptyBoardStatus: 'todo' } });
  const read = async () => (await owner.state()).tasks.find(task => task.id === id);
  const before = await read();
  const move = { action: 'move-empty-board', columnId: 'done', version: before.version };
  await outsider.call('PATCH', `tasks/${id}/board`, move, 404);
  await owner.call('PATCH', `tasks/${id}/board`, move);
  const aligned = await read();
  assert.equal(aligned.emptyBoardStatus, 'done');
  assert.equal(aligned.status, before.status);
  assert.deepEqual(aligned.assigneeIds, before.assigneeIds);
  await owner.call('PATCH', `tasks/${id}/board`, { ...move, columnId: 'doing', version: aligned.version }, 409);
  assert.deepEqual(await read(), aligned);
});

test('subtasks can move directly to any board column without a workflow decision', async t => {
  const newClient = await fixture(t);
  const owner = newClient();
  const { id: userId } = await owner.register('direct-board-owner@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'บอร์ดอิสระ' }, 201);
  const { id } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'ลองย้ายข้ามขั้น' }, 201);
  const path = 'tasks/' + parentId + '/board';
  const read = async () => (await owner.state()).tasks.find(task => task.id === id);
  await owner.call('PATCH', 'tasks/' + id, { version: 1, status: 'done' }, 409);
  const move = { action: 'place', taskId: id, sourceColumnId: 'todo', columnId: 'done' };
  await owner.call('PATCH', path, move, 409);
  assert.equal((await read()).status, 'todo');
  assert.deepEqual((await read()).assigneeIds, []);
  await owner.call('PATCH', path, { ...move, confirmResponsibility: true });
  let card = await read();
  assert.equal(card.status, 'done');
  assert.deepEqual(card.boardPlacement, { column: 'done', rank: 0 });
  assert.deepEqual(card.assigneeIds, [userId]);
  await owner.call('PATCH', path, { action: 'add', title: 'เก็บไว้อ่าน' });
  const parent = (await owner.state()).tasks.find(task => task.id === parentId);
  const [custom] = parent.board.columns;
  await owner.call('PATCH', path, { action: 'place', taskId: id, sourceColumnId: 'done', columnId: custom.id });
  card = await read();
  assert.equal(card.status, 'done');
  assert.equal(card.boardPlacement.column, custom.id);
  await owner.call('PATCH', path, { action: 'place', taskId: id, sourceColumnId: custom.id, columnId: 'doing' });
  card = await read();
  assert.equal(card.status, 'doing');
  assert.deepEqual(card.boardPlacement, { column: 'doing', rank: 0 });
  assert.deepEqual(card.assigneeIds, [userId]);
});

test('board state matches project membership requirements for moving cards across columns', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), creator = newClient(), member = newClient();
  const { id: ownerId } = await owner.register('board-state-owner@example.test');
  const { id: creatorId } = await creator.register('board-state-creator@example.test');
  const { id: memberId } = await member.register('board-state-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบสิทธิ์บอร์ด', type: 'group' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await creator.call('POST', 'join', { token });
  await member.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ของสมาชิกทีม' }, 201);
  const { id: parentId } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const { id: cardId } = await creator.call('POST', 'tasks', { workspaceId, parentId, title: 'งานย่อย', assigneeIds: [creatorId] }, 201);
  const mainBoard = 'tasks/' + parentId + '/board-status';
  const board = 'tasks/' + parentId + '/board';
  const read = async (client: typeof owner, id = cardId) => (await client.call('GET', `state?projectId=${projectId}&view=summary`)).tasks.find(task => task.id === id);
  const place = { action: 'place', taskId: cardId, sourceColumnId: 'todo', columnId: 'doing' };
  const assignment = (await read(owner)).assigneeIds;
  assert.deepEqual(assignment, [creatorId]);
  assert.equal((await read(owner)).boardMoveBlockedByMembership, true);
  assert.equal((await read(owner, parentId)).boardMoveBlockedByMembership, true);
  assert.equal(Boolean((await read(creator)).boardMoveBlockedByMembership), false);
  await owner.call('PATCH', mainBoard, { status: 'doing', version: (await read(owner, parentId)).version, confirmResponsibility: true }, 403);
  await owner.call('PATCH', board, { ...place, confirmResponsibility: true }, 403);
  await owner.call('PATCH', board, { action: 'move', taskIds: [cardId], sourceColumnId: 'todo', columnId: 'doing', confirmResponsibility: true }, 403);
  await owner.call('PATCH', board, { ...place, columnId: 'todo' });
  assert.deepEqual((await read(owner)).assigneeIds, assignment);

  await creator.call('PATCH', 'projects/' + projectId + '/members', { action: 'add', userId: memberId });
  await member.acceptCollaboration(projectId, 'member');
  assert.equal(await read(member), undefined);
  await member.call('PATCH', board, place, 404);
  await member.call('PATCH', board, { ...place, confirmResponsibility: true }, 404);

  await creator.call('PATCH', `projects/${projectId}/members`, { action: 'appoint-manager', userId: memberId });
  await member.acceptCollaboration(projectId, 'manager');
  assert.equal((await read(member)).canChangeStatus, true);
  assert.equal((await read(member)).canEdit, true);
  assert.equal((await read(member)).canMoveProjectCards, true);
  await member.call('PATCH', `tasks/${cardId}`, { version: (await read(member)).version, title: 'ผู้ช่วยแก้การ์ดที่ไม่ได้รับมอบหมาย' });
  await member.call('PATCH', mainBoard, { status: 'doing', version: (await read(member, parentId)).version });
  await member.call('PATCH', board, place);
  assert.equal((await read(member)).status, 'doing');
  assert.equal((await read(member, parentId)).status, 'doing');
  assert.deepEqual((await read(member, parentId)).assigneeIds, []);
  assert.deepEqual((await read(member)).assigneeIds, assignment);
  const project = (await member.state()).projects.find(project => project.id === projectId);
  assert.ok(project.managerIds.includes(memberId));
  assert.ok(!project.assigneeIds.includes(memberId));
  const { id: createdId } = await member.call('POST', 'tasks', { workspaceId, projectId, title: 'งานใหม่ของโปรเจกต์' }, 201);
  assert.deepEqual((await read(member, createdId)).assigneeIds, []);
  assert.ok(!(await read(owner)).assigneeIds.includes(ownerId));

  await creator.call('PATCH', `projects/${projectId}/members`, { action: 'set-role', userId: memberId, role: 'member', expectedRole: 'manager' });
  assert.equal(await read(member), undefined);
  await member.call('PATCH', board, { ...place, sourceColumnId: 'doing', columnId: 'done' }, 404);
});

test('accepted project responsibility permits board moves without changing task assignments', async t => {
  const client = await fixture(t);
  const owner = client(), member = client(), guest = client(), helper = client(), taskHelper = client(), viewer = client();
  const { id: ownerId } = await owner.register('responsible-board-owner@example.test');
  const { id: memberId } = await member.register('responsible-board-member@example.test');
  const guestEmail = 'responsible-board-guest@example.test';
  const helperEmail = 'responsible-board-helper@example.test';
  const taskHelperEmail = 'responsible-board-task-helper@example.test';
  const viewerEmail = 'responsible-board-viewer@example.test';
  const { id: guestId } = await guest.register(guestEmail);
  const { id: helperId } = await helper.register(helperEmail);
  const { id: taskHelperId } = await taskHelper.register(taskHelperEmail);
  const { id: viewerId } = await viewer.register(viewerEmail);
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบผู้ร่วมรับผิดชอบ', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'บอร์ดผู้ร่วมรับผิดชอบ', assigneeIds: [memberId] }, 201);
  const root = async (title: string) => (await owner.call('POST', 'tasks', { workspaceId, projectId, title }, 201)).id;
  const main = await root('งานในบอร์ดโปรเจกต์');
  const parentId = await root('บอร์ดงานย่อย');
  const { id: cardId } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานย่อยของเจ้าของทีม', assigneeIds: [ownerId] }, 201);
  const board = `tasks/${parentId}/board`;
  const place = { action: 'place', taskId: cardId, sourceColumnId: 'todo', columnId: 'doing' };
  const read = async (account: typeof owner, id: string, scope = 'projectId') =>
    (await account.call('GET', `state?${scope}=${projectId}&view=summary`)).tasks.find(task => task.id === id);
  const mainMove = async (account: typeof owner, status: string, expected = 200) =>
    account.call('PATCH', `tasks/${main}/board-status`, {
      status, version: (await read(account, main))?.version ?? (await read(owner, main)).version,
      ...(account === owner && { confirmResponsibility: true })
    }, expected);

  assert.equal(await read(member, main), undefined);
  await mainMove(member, 'doing', 404);
  await member.acceptCollaboration(projectId, 'responsible');
  const memberCard = await read(member, cardId);
  assert.equal(memberCard.canMoveProjectCards, true);
  assert.equal(memberCard.canManageStructure, false);
  await mainMove(member, 'doing');
  await member.call('PATCH', board, place);
  assert.deepEqual((await read(owner, main)).assigneeIds, []);
  assert.deepEqual((await read(owner, main)).workParticipantIds, [memberId]);
  assert.deepEqual((await read(owner, cardId)).assigneeIds, [ownerId]);
  await mainMove(owner, 'approval');
  assert.equal((await read(member, main)).canChangeStatus, false);
  await mainMove(member, 'done', 403);

  const invite = (identifier: string, role: string) => owner.call('POST', 'collaboration/invitations', { scopeType: 'project', scopeId: projectId, identifier, role });
  const { id: guestInvite } = await invite(guestEmail, 'responsible');
  await guest.acceptCollaboration(projectId, 'responsible');
  await invite(helperEmail, 'helper');
  await helper.acceptCollaboration(projectId, 'helper');
  const taskInvitation = await owner.call('POST', 'collaboration/invitations', {
    scopeType: 'task', scopeId: cardId, role: 'helper', identifier: taskHelperEmail,
  });
  assert.ok(!(await read(owner, cardId)).workParticipantIds.includes(taskHelperId));
  await owner.call('PATCH', `collaboration/invitations/${taskInvitation.id}`, { action: 'override', reason: 'ให้ช่วยทำการ์ดนี้' });
  await taskHelper.acceptCollaboration(cardId, 'helper');
  const { link } = await owner.call('POST', `projects/${projectId}/shares`, { identifier: viewerEmail, delivery: 'link' });
  const tokenFromLink = new URLSearchParams(link.split('#')[1]).get('project-invite');
  await viewer.call('POST', 'project-shares/accept', { token: tokenFromLink });
  assert.equal((await read(viewer, cardId, 'sharedProjectId')).workParticipantIds, undefined);
  assert.equal((await read(helper, cardId, 'sharedProjectId')).canChangeStatus, false);
  const sharedParent = await read(guest, parentId, 'sharedProjectId');
  assert.equal(sharedParent.canManageBoardCards, true);
  assert.equal(sharedParent.canManageStructure, false);
  const batch = { action: 'move', taskIds: [cardId], sourceColumnId: 'doing', columnId: 'done' };
  await helper.call('PATCH', board, batch, 403);
  await guest.call('PATCH', board, { action: 'add', title: 'คอลัมน์ใหม่' }, 403);
  await guest.call('PATCH', board, batch);
  assert.equal((await read(owner, cardId)).status, 'done');
  assert.deepEqual((await read(owner, cardId)).assigneeIds, [ownerId]);
  assert.deepEqual(new Set((await read(owner, cardId)).workParticipantIds), new Set([taskHelperId, guestId, memberId]));
  assert.ok((await owner.state()).people.some(person => person.id === taskHelperId));
  for (const id of [helperId, viewerId]) assert.ok(!(await read(owner, cardId)).workParticipantIds.includes(id));
  await owner.call('PATCH', `collaboration/invitations/${taskInvitation.id}`, { action: 'revoke' });
  assert.ok(!(await read(owner, cardId)).workParticipantIds.includes(taskHelperId));
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'set-role', userId: memberId, role: 'member', expectedRole: 'responsible' });
  await member.call('PATCH', board, { ...place, sourceColumnId: 'done', confirmResponsibility: false }, 404);
  assert.deepEqual((await read(owner, cardId)).assigneeIds, [ownerId]);
  await owner.call('PATCH', `collaboration/invitations/${guestInvite}`, { action: 'revoke' });
  await guest.call('PATCH', board, { ...batch, sourceColumnId: 'done', columnId: 'doing' }, 404);
});

test('accepted project responsibility permits creating tasks, subtasks and board cards in that project', async t => {
  const client = await fixture(t);
  const owner = client(), responsible = client();
  await owner.register('project-create-owner@example.test');
  const { id: userId } = await responsible.register('project-create-responsible@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบการเพิ่มงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await responsible.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์เพิ่มงาน', assigneeIds: [userId] }, 201);
  const { id: otherProjectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์อื่น' }, 201);
  const root = { workspaceId, projectId, title: 'งานใหม่ของผู้ร่วมรับผิดชอบ' };
  const { id: parentId } = await owner.call('POST', 'tasks', { ...root, title: 'งานหลักของเจ้าของทีม' }, 201);
  const { id: otherParentId } = await owner.call('POST', 'tasks', { ...root, projectId: otherProjectId }, 201);
  const child = { workspaceId, projectId, parentId, title: 'งานย่อยใหม่' };
  const board = `tasks/${parentId}/board`;
  const readBoard = (account: typeof owner) => account.call('GET', `state?projectId=${projectId}&view=summary`);

  await responsible.call('POST', 'tasks', root, 403);
  await responsible.call('POST', 'tasks', child, 404);

  await responsible.acceptCollaboration(projectId, 'responsible');
  const accepted = await readBoard(responsible);
  assert.equal(accepted.projects.find(project => project.id === projectId).canCreateTask, true);
  await responsible.call('POST', 'tasks', root, 201);
  const { id: childId } = await responsible.call('POST', 'tasks', child, 201);
  await responsible.call('POST', 'tasks', { ...child, parentId: childId, boardOnly: false }, 201);
  const parent = accepted.tasks.find(task => task.id === parentId);
  assert.equal(parent.canManageStructure, false);
  assert.equal(parent.canCreateSubtasks, true);
  await responsible.call('PATCH', board, { action: 'add', title: 'คอลัมน์ใหม่' }, 403);
  await responsible.call('POST', 'tasks', { ...child, projectId: otherProjectId, parentId: otherParentId }, 404);
  const quick = { ...child, title: 'การ์ดเพิ่มด่วน', boardOnly: true, boardColumn: 'todo', requestId: 'ad'.repeat(16), quickCreateAt: Date.now() };
  const card = await responsible.call('POST', 'tasks', quick, 201);
  assert.deepEqual(await responsible.call('POST', 'tasks', quick, 201), card);
  const tasks = (await readBoard(owner)).tasks;
  const saved = tasks.filter(task => task.parentId === parentId);
  assert.deepEqual(saved.map(task => task.id).sort(), [childId, card.id].sort());
  assert.equal(saved.find(task => task.id === card.id).boardOnly, true);
  assert.deepEqual(tasks.find(task => task.id === childId).checklistProgress, { total: 1, done: 0 });
  assert.deepEqual(tasks.find(task => task.id === parentId).checklistProgress, { total: 0, done: 0 });

  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'set-role', userId, role: 'member', expectedRole: 'responsible' });
  const visitor = await readBoard(responsible);
  assert.equal(visitor.projects.find(project => project.id === projectId).canCreateTask, false);
  assert.ok(!visitor.tasks.some(task => task.id === parentId));
  await responsible.call('POST', 'tasks', root, 403);
  await responsible.call('POST', 'tasks', child, 404);
  assert.equal((await responsible.call('POST', 'tasks', { ...quick, requestId: 'ae'.repeat(16) }, 409)).code, 'task_quick_create_scope_changed');
});

test('board move receipts recover the original command without duplicating writes or attributing another member’s move', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), member = newClient(), outsider = newClient();
  const { id: ownerId } = await owner.register('move-receipt-owner@example.test');
  const { id: memberId } = await member.register('move-receipt-member@example.test');
  await outsider.register('move-receipt-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบผลการย้าย' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานหลัก' }, 201);
  const create = (title: string) => owner.call('POST', 'tasks', { workspaceId, parentId, title, assigneeIds: [ownerId] }, 201);
  const [{ id: firstId }, { id: secondId }, { id: thirdId }] = [await create('งานหนึ่ง'), await create('งานสอง'), await create('งานสาม')];
  const board = `tasks/${parentId}/board`;
  const receipt = (taskId: string, moveId: string) => `tasks/${taskId}/board-move?moveId=${moveId}`;
  const cards = async () => (await owner.state()).tasks;
  const move = { action: 'move', taskIds: [firstId, secondId], sourceColumnId: 'todo', columnId: 'doing', confirmResponsibility: true, moveId: 'a'.repeat(32) };
  const bulkReceipt = receipt(parentId, move.moveId);
  assert.deepEqual(await member.call('GET', bulkReceipt), { saved: false });
  await Promise.all([member.call('PATCH', board, move), member.call('PATCH', board, move)]);
  assert.deepEqual(await member.call('GET', bulkReceipt), { saved: true });
  assert.deepEqual(await owner.call('GET', bulkReceipt), { saved: false });
  await outsider.call('GET', bulkReceipt, undefined, 404);
  await member.call('PATCH', board, { ...move, columnId: 'done' }, 409);
  for (const id of move.taskIds) {
    const task = (await cards()).find(task => task.id === id);
    assert.equal(task.status, 'doing');
    assert.deepEqual(new Set(task.assigneeIds), new Set([ownerId, memberId]));
    const { history } = await owner.call('GET', 'tasks/' + id);
    assert.equal(history.filter(row => row.body.startsWith('ย้ายไปคอลัมน์')).length, 1);
  }

  const place = { action: 'place', taskId: thirdId, sourceColumnId: 'todo', columnId: 'done', confirmResponsibility: true, moveId: 'b'.repeat(32) };
  await owner.call('PATCH', board, place);
  await member.call('PATCH', board, place, 409);
  assert.deepEqual(await member.call('GET', receipt(parentId, place.moveId)), { saved: false });
  await owner.call('PATCH', board, { action: 'place', taskId: thirdId, sourceColumnId: 'done', columnId: 'todo' });
  await member.call('PATCH', board, place);
  await member.call('PATCH', board, place);
  assert.deepEqual(await member.call('GET', receipt(parentId, place.moveId)), { saved: true });

  const root = (await cards()).find(task => task.id === parentId);
  const changeStatus = { status: 'doing', version: root.version, confirmResponsibility: true, moveId: 'c'.repeat(32) };
  await member.call('PATCH', `tasks/${parentId}/board-status`, changeStatus);
  await member.call('PATCH', `tasks/${parentId}/board-status`, changeStatus);
  assert.deepEqual(await member.call('GET', receipt(parentId, changeStatus.moveId)), { saved: true });
  assert.equal((await cards()).find(task => task.id === parentId).version, root.version + 1);

  await member.call('POST', `workspaces/${workspaceId}/leave`, {});
  await member.call('GET', bulkReceipt, undefined, 404);
  await member.call('PATCH', board, move, 404);
  await owner.call('DELETE', `workspaces/${workspaceId}`);
  assert.equal(await rows(owner.store, 'board_move_receipts').countDocuments({ taskId: parentId }), 0);
});

test('board moves add the signed-in mover once and preserve existing assignees', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), member = newClient();
  const { id: ownerId } = await owner.register('board-owner@example.test');
  const { id: memberId } = await member.register('board-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมบอร์ด', type: 'group' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await member.call('POST', 'join', { token });
  const { id } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานบนบอร์ด', workflow: 'easy', assigneeIds: [ownerId] }, 201);
  const path = 'tasks/' + id;
  const read = async () => (await owner.state()).tasks.find(task => task.id === id);

  await member.call('PATCH', path, { status: 'done', version: 1, boardMove: true }, 409);
  await member.call('PATCH', path, { status: 'todo', version: 1, boardMove: true });
  assert.deepEqual((await read()).assigneeIds, [ownerId]);

  await member.call('PATCH', path, { status: 'doing', version: 1, boardMove: true, confirmResponsibility: true });
  const moved = await read();
  assert.equal(moved.status, 'doing');
  assert.deepEqual([...moved.assigneeIds].sort(), [ownerId, memberId].sort());
  await member.call('PATCH', path, { status: 'done', version: moved.version, boardMove: true });
  assert.deepEqual([...(await read()).assigneeIds].sort(), [ownerId, memberId].sort());
});

test('demo visitors are isolated and account preferences survive a fresh login', async t => {
  const createClient = await fixture(t);
  const first = createClient(), second = createClient();
  await first.call('GET', 'state', undefined, 401);
  await first.call('POST', 'demo');
  await second.call('POST', 'demo');
  const a = await first.state(), b = await second.state();
  assert.ok(a.user.demo);
  assert.equal(a.user.accent, 'blue');
  assert.equal(a.user.mode, 'light');
  assert.ok(a.tasks.length > 4);
  assert.deepEqual(a.workspaces.map(row => row.type), ['group', 'personal']);
  assert.ok(!a.people.some(p => b.people.find(s => s.id === p.id)));
  await second.call('GET', 'tasks/' + a.tasks[0].id, undefined, 404);
  await first.call('POST', 'workspaces/' + a.workspaces[0].id + '/invites', {}, 403);
  await first.register('theme@example.test');
  assert.deepEqual((await first.state()).tasks, []);
  const { user } = await first.state();
  assert.equal(user.accent, 'blue');
  assert.equal(user.mode, 'light');
  await first.call('PATCH', 'settings', { accent: 'green', mode: 'dark' });
  await first.call('POST', 'logout');
  await first.call('GET', 'state', undefined, 401);
  await second.call('POST', 'login', { email: 'theme@example.test', password: 'incorrect' }, 401);
  await second.call('POST', 'login', { email: 'THEME@example.test', password: 'test-pass-1234' });
  assert.equal((await second.state()).user.mode, 'dark');
  assert.equal((await second.state()).user.accent, 'green');
});

test('project creation retries reuse the last quota slot and keep the original invitations', async t => {
  const client = await fixture(t);
  const owner = client(), peer = client();
  await owner.register('project-retry-owner@example.test');
  const { id: peerId } = await peer.register('project-retry-peer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมสร้างโปรเจกต์', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await peer.call('POST', 'join', { token });
  const quota = () => owner.call('GET', `workspaces/${workspaceId}/project-quota`);
  const projectCreate = (draft: object, status = 201) => owner.call('POST', 'projects', draft, status);
  await projectCreate({ workspaceId, name: 'โปรเจกต์เดิมหนึ่ง' });
  await projectCreate({ workspaceId, name: 'โปรเจกต์เดิมสอง' });
  assert.equal((await quota()).createdProjects, 2);
  const draft = { workspaceId, name: 'โปรเจกต์ช่องสุดท้าย', assigneeIds: [peerId], requestId: 'b'.repeat(32) };
  const [saved, retried] = await Promise.all([projectCreate(draft), projectCreate(draft)]);
  assert.deepEqual(retried, saved);
  const full = await quota();
  assert.equal(full.createdProjects, full.projectLimit);
  assert.deepEqual(await projectCreate(draft), saved);
  assert.equal((await projectCreate({ ...draft, requestId: 'a'.repeat(32) }, 409)).code, 'project_creation_quota');
  const changed = await projectCreate({ ...draft, name: 'เปลี่ยนชื่อร่าง' }, 409);
  assert.match(changed.error, /รหัสคำขอนี้ถูกใช้/);
  const invitations = (await peer.call('GET', 'collaboration/invitations')).received;
  assert.equal(invitations.filter(item => item.scopeId === saved.id && item.role === 'responsible').length, 1);
  const { events } = await owner.call('GET', `projects/${saved.id}/audit?entity=project&action=create`);
  assert.equal(events.length, 1);

  await owner.call('DELETE', `projects/${saved.id}`);
  await projectCreate(draft, 404);
  assert.equal((await quota()).createdProjects, 2);
  assert.equal(await rows(owner.store, 'project_creation_receipts').countDocuments({ workspaceId }), 1);
  await owner.call('DELETE', `workspaces/${workspaceId}`);
  assert.equal(await rows(owner.store, 'project_creation_receipts').countDocuments({ workspaceId }), 0);
});

test('task creation retries preserve the original task, invitations, and current access', async t => {
  const client = await fixture(t);
  const owner = client(), creator = client();
  const { id: ownerId } = await owner.register('task-retry-owner@example.test');
  const { id: creatorId } = await creator.register('task-retry-creator@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบสร้างงาน', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await creator.call('POST', 'join', { token });
  const { id: projectId } = await creator.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ทดสอบสร้างงาน' }, 201);
  const { id: root } = await creator.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const { id: parentId } = await creator.call('POST', 'tasks', { workspaceId, projectId, parentId: root, title: 'การ์ด' }, 201);
  const draft = { workspaceId, parentId, title: 'งานย่อยที่ส่งซ้ำ', assigneeIds: [ownerId], requestId: 'd'.repeat(32) };
  const [saved, retried] = await Promise.all([
    creator.call('POST', 'tasks', draft, 201), creator.call('POST', 'tasks', draft, 201),
  ]);
  assert.deepEqual(retried, saved);
  const entries = await owner.call('GET', 'collaboration/invitations');
  assert.equal(entries.received.filter(item => item.scopeId === saved.id && item.role === 'responsible').length, 1);
  const detail = await owner.call('GET', `tasks/${saved.id}`);
  assert.equal(detail.history.filter(item => item.body === 'สร้างงานย่อย').length, 1);
  await creator.call('POST', 'tasks', { ...draft, title: 'เนื้อหาคำขออื่น' }, 409);
  await creator.call('POST', 'tasks', { ...draft, requestId: 'invalid' }, 400);
  assert.equal((await owner.state()).tasks.filter(task => task.parentId === parentId).length, 1);
  assert.notEqual((await creator.call('POST', 'tasks', { ...draft, requestId: 'e'.repeat(32) }, 201)).id, saved.id);
  assert.equal((await owner.state()).tasks.filter(task => task.parentId === parentId).length, 2);
  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: creatorId });
  await creator.call('POST', 'tasks', draft, 404);
});

test('only cards own checklists and subtask links, detaching keeps the entire task board', async t => {
  const owner = (await fixture(t))();
  const { id: accountId } = await owner.register('board-only-card@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'ทดลองการ์ดแยกจากงานย่อย' }, 201);
  const scope = { workspaceId, projectId };
  const { id: root } = await owner.call('POST', 'tasks', { ...scope, title: 'งานหลัก' }, 201);
  await owner.call('POST', 'tasks', { ...scope, title: 'การ์ดไร้บอร์ด', boardOnly: true }, 400);
  await owner.call('POST', 'tasks', { ...scope, parentId: root, title: 'งานย่อยผิดระดับ', boardOnly: false }, 400);
  const quick = {
    ...scope, parentId: root, title: 'การ์ดบนบอร์ด', boardOnly: true, boardColumn: 'todo',
    requestId: randomUUID().replaceAll('-', ''), quickCreateAt: Date.now()
  };
  const save = (input: typeof quick) => owner.request('POST', 'tasks', input, { [expectedAccountHeader]: accountId });
  const first = await save(quick);
  const { id: card } = await first.json();
  assert.equal(first.status, 201);
  assert.deepEqual(await (await save(quick)).json(), { id: card });
  assert.equal((await save({ ...quick, boardOnly: undefined })).status, 409);

  const read = async (id: string) => (await owner.call('GET', `state?projectId=${projectId}&view=summary`)).tasks.find(item => item.id === id);
  const moveOnBoard = (id: string, sourceColumnId: string, columnId: string) => owner.call('PATCH', `tasks/${root}/board`, {
    action: 'place', taskId: id, sourceColumnId, columnId, confirmResponsibility: true,
  });
  const moveRoot = async (status: string, expected = 200) => owner.call('PATCH', `tasks/${root}/board-status`, {
    status, version: (await read(root)).version, confirmResponsibility: true,
  }, expected);
  assert.equal((await read(card)).parentId, root);
  assert.equal((await read(card)).boardOnly, true);
  const detail = (id: string) => owner.call('GET', `tasks/${id}`);
  const list = (id: string) => `tasks/${id}/checklist`;
  const item = { action: 'add', title: 'เกณฑ์ตรวจรับ' };
  await owner.call('PATCH', list(root), item, 400);
  await owner.call('POST', 'tasks', { ...scope, parentId: card, boardOnly: true, title: 'การ์ดซ้อน' }, 400);
  await owner.call('PATCH', `tasks/${card}/board`, { action: 'add', title: 'บอร์ดซ้อน' }, 400);
  await moveRoot('done');
  assert.equal((await read(card)).status, 'todo');
  await moveRoot('todo');
  await moveOnBoard(card, 'todo', 'doing');
  const { checklist: [manual] } = await owner.call('PATCH', list(card), item);
  const draft = { ...scope, parentId: card, title: 'งานลูก', boardOnly: false, requestId: '4'.repeat(32) };
  const { id: child } = await owner.call('POST', 'tasks', draft, 201);
  assert.deepEqual(await owner.call('POST', 'tasks', draft, 201), { id: child });
  const linked = await read(child);
  assert.equal(linked.boardOnly, undefined);
  assert.deepEqual((await detail(card)).checklist, [manual, { id: child, title: draft.title, linkedTaskId: child, done: false }]);
  assert.deepEqual((await read(card)).checklistProgress, { total: 2, done: 0 });
  await owner.call('PATCH', list(child), item, 400);
  await owner.call('PATCH', list(card), { action: 'remove', itemId: child }, 409);
  assert.equal((await moveRoot('done', 409)).code, 'unfinished_subtasks');
  await owner.call('PATCH', `tasks/${child}/board-status`, { status: 'done', version: linked.version, confirmResponsibility: true });
  assert.equal((await detail(card)).checklist[1].done, true);
  assert.deepEqual((await read(card)).checklistProgress, { total: 2, done: 1 });
  await owner.call('PATCH', `tasks/${child}`, { version: (await read(child)).version, title: 'เปลี่ยนชื่อ' });
  assert.equal((await detail(card)).checklist[1].title, 'เปลี่ยนชื่อ');
  const { id: inner } = await owner.call('POST', 'tasks', { ...scope, parentId: child, boardOnly: true, title: 'การ์ดของงานย่อย' }, 201);
  await owner.call('PATCH', list(inner), item);
  const { id: leaf } = await owner.call('POST', 'tasks', { ...scope, parentId: inner, boardOnly: false, title: 'งานชั้นถัดไป' }, 201);
  assert.deepEqual((await read(inner)).checklistProgress, { total: 2, done: 0 });
  await owner.call('DELETE', `tasks/${child}`, { version: (await read(child)).version });
  assert.deepEqual((await detail(card)).checklist, [manual]);
  const trashed = (await owner.state()).trash.find(task => task.id === child);
  await owner.call('POST', `tasks/${child}/restore`, { version: trashed.version });
  assert.deepEqual((await detail(card)).checklist.map(item => item.id), [manual.id, child]);
  const detach = { parentId: null, expectedParentId: card, version: (await read(child)).version };
  await owner.call('PATCH', `tasks/${card}/parent`, { ...detach, expectedParentId: root, version: (await read(card)).version }, 400);
  await owner.call('PATCH', `tasks/${child}/parent`, { ...detach, expectedParentId: inner }, 409);
  await owner.call('PATCH', `tasks/${child}/parent`, { ...detach, version: linked.version }, 409);
  await owner.call('PATCH', `tasks/${child}/parent`, detach);
  await owner.call('PATCH', `tasks/${child}/parent`, detach, 409);
  const independent = await read(child);
  assert.equal(independent.parentId, null);
  assert.equal(independent.status, 'done');
  assert.equal(independent.projectId, projectId);
  assert.equal(independent.taskKey, linked.taskKey);
  assert.equal((await read(inner)).parentId, child);
  assert.equal((await read(leaf)).parentId, inner);
  assert.deepEqual((await detail(card)).checklist, [manual]);
  assert.deepEqual((await read(card)).checklistProgress, { total: 1, done: 0 });
  await moveRoot('done');
});

test('detaching a restricted subtask keeps a separate access policy for its entire board', async t => {
  const client = await fixture(t);
  const owner = client(), allowed = client(), excluded = client();
  await owner.register('detach-owner@example.test');
  const { id: member } = await allowed.register('detach-member@example.test');
  await excluded.register('detach-excluded@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมตรวจสิทธิ์', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const person of [allowed, excluded]) await person.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์สมาชิก' }, 201);
  const create = async (title: string, parentId?: string) => (await owner.call('POST', 'tasks', { title, workspaceId, projectId, parentId }, 201)).id;
  const root = await create('งานหลัก');
  const card = await create('การ์ด', root);
  const sub = await create('งานย่อย', card);
  const inner = await create('การ์ดของงานย่อย', sub);
  const access = `tasks/${root}/work-access`;
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [member] });
  const change = { parentId: null, expectedParentId: card, version: (await owner.call('GET', `tasks/${sub}`)).version };
  await allowed.call('PATCH', `tasks/${sub}/parent`, change, 403);
  await excluded.call('PATCH', `tasks/${sub}/parent`, change, 404);
  await owner.call('PATCH', `tasks/${sub}/parent`, change);
  assert.deepEqual((await owner.call('GET', `tasks/${sub}/work-access`)).memberIds, [member]);
  await owner.call('PATCH', access, { revision: (await owner.call('GET', access)).revision, memberIds: [] });
  await allowed.call('GET', `tasks/${card}`, undefined, 404);
  for (const id of [sub, inner]) {
    await allowed.call('GET', `tasks/${id}`);
    await excluded.call('GET', `tasks/${id}`, undefined, 404);
  }
});

test('quick task creation receipts survive changed lanes, moved parents and workspace deletion', async t => {
  const client = await fixture(t);
  const owner = client(), other = client();
  const { id: actorId } = await owner.register('quick-create-owner@example.test');
  const { id: otherId } = await other.register('quick-create-other@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมเพิ่มงานด่วน', type: 'group' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'ต้นทางของงานแม่' }, 201);
  const { id: destination } = await owner.call('POST', 'projects', { workspaceId, name: 'ปลายทางของงานแม่' }, 201);
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานแม่เพิ่มงานด่วน' }, 201);
  const parentPath = `tasks/${parentId}`;
  const board = `${parentPath}/board`;
  await owner.call('PATCH', board, { action: 'add', title: 'คอลัมน์ที่จะลบ' });
  const taskRows = rows(owner.store, 'tasks');
  const { id: boardColumn } = (await taskRows.findOne({ _id: parentId })).board.columns[0];
  const draft = { workspaceId, projectId, parentId, boardColumn, title: 'ร่างที่ผู้ใช้ส่ง', quickCreateAt: Date.now(), requestId: '1'.repeat(32) };
  const receiptPath = (requestId: string) => `tasks/creation-receipts/${requestId}`;
  async function bound(actor: typeof owner, accountId: string, method: string, path: string, body?: object, status = 200) {
    const response = await actor.request(method, path, body, { [expectedAccountHeader]: accountId });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(result)}`);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return result;
  }
  const receipt = receiptPath(draft.requestId);
  const revision = async () => (await rows(owner.store, 'workspaces').findOne({ _id: workspaceId })).mutationVersion;
  const beforeReceipt = await revision();
  assert.deepEqual(await bound(owner, actorId, 'GET', receipt), { accountId: actorId, saved: false });
  assert.equal(await revision(), beforeReceipt);
  await bound(owner, actorId, 'GET', receiptPath('invalid'), undefined, 400);
  assert.equal((await bound(other, actorId, 'GET', receipt, undefined, 409)).code, expectedAccountConflictCode);
  const save = () => bound(owner, actorId, 'POST', 'tasks', draft, 201);
  const [created, replay] = await Promise.all([save(), save()]);
  assert.deepEqual(created, replay);
  assert.equal(await taskRows.countDocuments({ parentId }), 1);
  assert.equal((await taskRows.findOne({ _id: created.id })).boardPlacement.column, boardColumn);
  assert.deepEqual(await bound(owner, actorId, 'GET', receipt), { accountId: actorId, saved: true });
  assert.deepEqual(await bound(other, otherId, 'GET', receipt), { accountId: otherId, saved: false });
  assert.equal((await bound(owner, actorId, 'POST', 'tasks', { ...draft, title: 'ชื่อไม่ตรงคำขอเดิม' }, 409)).code, 'task_quick_create_request_changed');
  assert.equal((await bound(owner, actorId, 'POST', 'tasks', { ...draft, quickCreateAt: draft.quickCreateAt + 1 }, 409)).code, 'task_quick_create_request_changed');

  await owner.call('PATCH', board, { action: 'delete', columnId: boardColumn, destinationId: 'todo' });
  const unsaved = { ...draft, requestId: '2'.repeat(32) };
  const rejectScope = async (body: object) => assert.equal((await bound(owner, actorId, 'POST', 'tasks', body, 409)).code, 'task_quick_create_scope_changed');
  await rejectScope(unsaved);
  const todoDraft = { ...draft, boardColumn: 'todo', requestId: '3'.repeat(32) };
  await bound(owner, actorId, 'POST', 'tasks', todoDraft, 201);
  await owner.call('PATCH', board, { action: 'delete', columnId: 'todo', destinationId: 'doing' });
  await rejectScope({ ...todoDraft, requestId: '4'.repeat(32) });
  await rejectScope({ ...draft, boardColumn: null, requestId: '4'.repeat(32) });
  for (const [boardColumn, idPrefix] of [['doing', 'a'], ['done', 'b']]) {
    const request = { ...todoDraft, boardColumn, requestId: idPrefix.repeat(32) };
    const task = await bound(owner, actorId, 'POST', 'tasks', request, 201);
    const reloaded = await taskRows.findOne({ _id: task.id });
    assert.equal(reloaded.status, boardColumn);
    assert.equal(reloaded.manualStatus, boardColumn);
    assert.equal(reloaded.boardPlacement.column, boardColumn);
    assert.deepEqual(await bound(owner, actorId, 'POST', 'tasks', request, 201), task);
  }
  await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'กำหนดสถานะผ่านฟอร์มเดิม', status: 'done' }, 400);
  assert.equal(await taskRows.countDocuments({ parentId }), 4);

  await owner.call('PATCH', parentPath, { projectId: destination, expectedProjectMove: { workspaceId, projectId } });
  assert.deepEqual(await save(), created);
  await rejectScope({ ...todoDraft, requestId: '5'.repeat(32), projectId: null });
  const { version } = await owner.call('GET', parentPath);
  await owner.call('DELETE', parentPath, { version });
  assert.deepEqual(await save(), created);
  await rejectScope({ ...todoDraft, requestId: '5'.repeat(32), projectId: destination });
  await owner.call('DELETE', `workspaces/${workspaceId}`);
  assert.equal(await taskRows.findOne({ _id: created.id }), null);
  assert.deepEqual(await bound(owner, actorId, 'GET', receipt), { accountId: actorId, saved: true });
  assert.deepEqual(await bound(owner, actorId, 'GET', receiptPath(unsaved.requestId)), { accountId: actorId, saved: false });
  assert.deepEqual(await save(), created);

  const personalId = (await owner.state()).workspaces[0].id;
  const baseRoot = { workspaceId: personalId, projectId: null, parentId: null, boardColumn: null, title: 'ร่างรอสร้าง', requestId: '6'.repeat(32) };
  const expired = { ...baseRoot, quickCreateAt: Date.now() - 24 * 60 * 60 * 1000 - 1000 };
  assert.equal((await bound(owner, actorId, 'POST', 'tasks', expired, 409)).code, 'task_quick_create_expired');
  assert.deepEqual(await bound(owner, actorId, 'GET', receiptPath(expired.requestId)), { accountId: actorId, saved: false });
  assert.equal(await taskRows.countDocuments({ workspaceId: personalId, title: baseRoot.title }), 0);
  await bound(owner, actorId, 'POST', 'tasks', { ...baseRoot, quickCreateAt: Date.now() }, 201);
});

test('quick creation on a shared board uses an opaque parent scope and preserves proof after access changes', async t => {
  const client = await fixture(t);
  const owner = client(), guest = client();
  await owner.register('quick-create-shared-owner@example.test');
  const { id: guestId } = await guest.register('quick-create-shared-guest@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: destination } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ของเจ้าของ' }, 201);
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'บอร์ดที่แชร์' }, 201);
  const parent = `tasks/${parentId}`;
  const shares = `${parent}/shares`;
  await owner.call('POST', shares, { role: 'edit', delivery: 'account', recipientId: guestId });
  const [invite] = (await guest.state()).taskInvites;
  await guest.call('POST', 'task-shares/accept', { inviteId: invite.id });
  const scopedParent = `${parent}?includeDraftContext=1`;
  const guestContext = await guest.call('GET', scopedParent);
  const ownerContext = await owner.call('GET', scopedParent);
  assert.equal(guestContext.accountId, guestId);
  assert.notEqual(guestContext.draftScope, ownerContext.draftScope);
  const draft = {
    workspaceId: '', projectId: null, parentId, boardColumn: 'todo', title: 'งานจากบอร์ดที่แชร์',
    quickCreateAt: Date.now(), requestId: '7'.repeat(32)
  };
  await guest.call('POST', 'tasks', { ...draft, requestId: '8'.repeat(32) }, 409);
  const wrongScope = await guest.call('POST', 'tasks', { ...draft, quickCreateParentScope: ownerContext.draftScope }, 409);
  assert.equal(wrongScope.code, 'task_quick_create_scope_changed');
  const request = { ...draft, quickCreateParentScope: guestContext.draftScope };
  const saved = await guest.call('POST', 'tasks', request, 201);
  const created = await rows(owner.store, 'tasks').findOne({ _id: saved.id });
  assert.deepEqual([created.workspaceId, created.projectId, created.parentId], [workspaceId, null, parentId]);
  const path = `tasks/creation-receipts/${request.requestId}`;
  assert.deepEqual(await guest.call('GET', path), { accountId: guestId, saved: true });
  await owner.call('PATCH', parent, { projectId: destination, expectedProjectMove: { workspaceId, projectId: null } });
  assert.notEqual((await guest.call('GET', scopedParent)).draftScope, guestContext.draftScope);
  const stale = await guest.call('POST', 'tasks', { ...request, requestId: '9'.repeat(32) }, 409);
  assert.equal(stale.code, 'task_quick_create_scope_changed');
  await owner.call('DELETE', `${shares}/${invite.id}`);
  await guest.call('GET', parent, undefined, 404);
  assert.deepEqual(await guest.call('GET', path), { accountId: guestId, saved: true });
  assert.deepEqual(await guest.call('POST', 'tasks', request, 201), saved);
});

test('automatic links follow subtasks while manual checklist notes and their receipts stay on the card', async t => {
  const client = await fixture(t);
  const owner = client();
  await owner.register('checklist-linked-card@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'เช็กลิสต์พร้อมรายละเอียด' }, 201);
  const create = async (title: string, parentId?: string): Promise<string> =>
    (await owner.call('POST', 'tasks', { title, workspaceId, projectId, parentId }, 201)).id;
  const root = await create('งานหลัก');
  const task = await create('งานที่มีเช็กลิสต์', root);
  const child = await create('การ์ดที่ทำงานจริง', task);
  const sibling = await create('งานข้างเคียง', root);
  const board = `tasks/${root}/board`;
  const read = async (id: string) => (await owner.state()).tasks.find(item => item.id === id);
  assert.deepEqual((await read(task)).checklistProgress, { total: 1, done: 0 });
  assert.equal((await read(task)).hasUnfinishedSubtasks, true);
  for (const move of [{ action: 'place', taskId: task }, { action: 'move', taskIds: [task, sibling] }]) {
    const response = await owner.call('PATCH', board, { ...move, sourceColumnId: 'todo', columnId: 'done', confirmResponsibility: true }, 409);
    assert.equal(response.code, 'unfinished_subtasks');
    assert.equal((await read(sibling)).status, 'todo');
  }
  const path = `tasks/${task}/checklist`;
  const item = { action: 'add', title: 'ตรวจหน้าจอ', description: 'ตรวจบนจอกว้าง\nและจอมือถือ', requestId: '1'.repeat(32) };
  await owner.call('PATCH', path, { ...item, linkedTaskId: sibling }, 409);
  await owner.call('PATCH', path, { ...item, linkedTaskId: child }, 409);
  await owner.call('PATCH', path, { ...item, description: 'x'.repeat(4001) }, 400);
  const saved = await owner.call('PATCH', path, item);
  const [note, link] = saved.checklist;
  assert.deepEqual(note, { id: note.id, title: item.title, description: item.description, done: false });
  assert.equal(link.linkedTaskId, child);
  assert.deepEqual((await read(task)).checklistProgress, { total: 2, done: 0 });
  assert.deepEqual(await owner.call('PATCH', path, item), saved);
  await owner.call('PATCH', path, { ...item, description: 'เปลี่ยนรายละเอียด' }, 409);
  await owner.call('PATCH', path, { ...item, linkedTaskId: child }, 409);

  const detail = (id: string) => owner.call('GET', `tasks/${id}`);
  await owner.call('PATCH', `tasks/${child}/parent`, { version: (await detail(child)).version, parentId: sibling, expectedParentId: task });
  assert.deepEqual((await detail(task)).checklist, [note]);
  assert.deepEqual((await detail(sibling)).checklist, [link]);
  assert.deepEqual(await owner.call('PATCH', path, item), { checklist: [note] });
  assert.equal((await read(task)).hasUnfinishedSubtasks, undefined);
  assert.deepEqual((await read(sibling)).checklistProgress, { total: 1, done: 0 });

  // Title-only receipts from the previous release remain replayable.
  const legacy = { action: 'add', title: 'รายการเดิม' };
  const old = await owner.call('PATCH', path, legacy);
  const requestId = '2'.repeat(32);
  const { id: accountId } = (await owner.state()).user;
  await rows(owner.store, 'checklist_add_receipts').insertOne({
    _id: JSON.stringify([accountId, task, requestId]), taskId: task, titleHash: createHash('sha256').update(legacy.title).digest('hex'),
    itemId: old.checklist[1].id, expiresAt: new Date(Date.now() + 60_000),
  });
  assert.deepEqual(await owner.call('PATCH', path, { ...legacy, requestId }), old);
  await owner.call('PATCH', path, { ...legacy, requestId, description: 'ข้อความใหม่' }, 409);
});

test('project responsibility allows manual checklists and contributor details without turning collaborators into assignees', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), responsible = createClient(), visitor = createClient();
  await owner.register('checklist-contributor-owner@example.test');
  const { id: responsibleId } = await responsible.register('checklist-contributor-editor@example.test');
  const { id: visitorId } = await visitor.register('checklist-contributor-reader@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมเช็กลิสต์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  for (const account of [responsible, visitor]) await account.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์เช็กลิสต์', assigneeIds: [responsibleId] }, 201);
  await responsible.acceptCollaboration(projectId, 'responsible');
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: visitorId });
  await visitor.acceptCollaboration(projectId, 'member');
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลักที่ยังไม่ได้มอบหมาย' }, 201);
  const { id } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId, title: 'การ์ดที่ยังไม่ได้มอบหมาย' }, 201);
  const path = `tasks/${id}`;
  const item = { action: 'add', title: 'ทดสอบเช็กลิสต์บนการ์ด', requestId: 'b'.repeat(32) };
  await visitor.call('PATCH', `${path}/checklist`, item, 404);
  const added = await responsible.call('PATCH', `${path}/checklist`, item);
  assert.equal(added.checklist.length, 1);
  assert.deepEqual(await responsible.call('PATCH', `${path}/checklist`, item), added);
  const change = { action: 'set', userId: visitorId, responsibility: 'ตรวจถ้อยคำ', expectedContribution: null };
  await visitor.call('PATCH', `${path}/contributors`, change, 404);
  await responsible.call('PATCH', `${path}/contributors`, change);
  const detail = await visitor.call('GET', path);
  assert.equal(detail.workContributions[0].responsibility, change.responsibility);
  const card = (await visitor.state()).tasks.find(item => item.id === id);
  assert.deepEqual(card.assigneeIds, []);
  assert.ok(card.workParticipantIds.includes(visitorId));
  assert.equal(card.canEdit, false);
});

test('named contributors can complete manual checklist items before taking board responsibility', async t => {
  const client = await fixture(t);
  const owner = client(), contributor = client(), viewer = client();
  await owner.register('checklist-contribution-owner@example.test');
  const { id: contributorId } = await contributor.register('checklist-contribution-member@example.test');
  const { id: viewerId } = await viewer.register('checklist-contribution-viewer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมตรวจงาน', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ตรวจงาน' }, 201);
  for (const [account, userId] of [[contributor, contributorId], [viewer, viewerId]] as const) {
    await account.call('POST', 'join', { token });
    await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId });
    await account.acceptCollaboration(projectId, 'member');
  }
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'บอร์ดงาน' }, 201);
  const { id: cardId } = await owner.call('POST', 'tasks', { parentId, title: 'ตรวจงาน' }, 201);
  const { id: childId } = await owner.call('POST', 'tasks', { parentId: cardId, title: 'งานตรวจย่อย' }, 201);
  const task = `tasks/${cardId}`;
  const endpoint = `${task}/checklist`;
  const added = await owner.call('PATCH', endpoint, { action: 'add', title: 'ตรวจผล' });
  const itemId = added.checklist[0].id;
  const notes = await owner.call('GET', task);
  assert.equal(notes.checklist[1].linkedTaskId, childId);
  const setContributor = { action: 'set', userId: contributorId, responsibility: 'ร่วมตรวจงาน', expectedContribution: null };
  const toggle = { action: 'toggle', itemId, done: true };

  await owner.call('PATCH', `${task}/contributors`, setContributor);
  assert.equal((await contributor.call('GET', task)).canToggleChecklist, true);
  await viewer.call('GET', task, undefined, 404);
  await viewer.call('PATCH', endpoint, toggle, 404);
  await contributor.call('PATCH', endpoint, { action: 'add', title: 'เพิ่มรายการ' }, 403);
  await contributor.call('PATCH', endpoint, { action: 'remove', itemId }, 403);
  assert.equal((await contributor.call('PATCH', endpoint, { ...toggle, itemId: notes.checklist[1].id }, 409)).code, checklistChangedCode);

  const saved = await contributor.call('PATCH', endpoint, toggle);
  assert.equal(saved.checklist[0].done, true);
  const card = (await owner.state()).tasks.find(task => task.id === cardId);
  assert.deepEqual(card.checklistProgress, { total: 2, done: 1 });
  assert.deepEqual(card.assigneeIds, []);
  assert.equal(card.status, 'todo');

  const contribution = (await owner.call('GET', task)).workContributions[0];
  await owner.call('PATCH', `${task}/contributors`, { action: 'remove', userId: contributorId, expectedContribution: contribution.revision });
  await contributor.call('GET', task, undefined, 404);
  await contributor.call('PATCH', endpoint, { ...toggle, done: false }, 404);
});

test('Planning Poker hides other ballots, enforces facilitator permissions and saves the agreed estimate', async t => {
  const client = await fixture(t);
  const owner = client(), teammate = client(), outsider = client();
  const { id: ownerId } = await owner.register('poker-owner@example.test');
  const { id: teammateId } = await teammate.register('poker-teammate@example.test');
  await outsider.register('poker-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมประเมินงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await teammate.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ประเมินงาน', assigneeIds: [teammateId] }, 201);
  const { id } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'ประเมินงานบนบอร์ด' }, 201);
  const path = `tasks/${id}/planning-poker`;

  await outsider.call('GET', path, undefined, 404);
  await teammate.call('GET', path, undefined, 404);
  await teammate.acceptCollaboration(projectId, 'responsible');
  assert.deepEqual(await teammate.call('GET', path), { canManage: false, canVote: true, storyPoints: null, round: null });
  await teammate.call('POST', path, { action: 'start', roundId: null }, 403);
  const { round } = await owner.call('POST', path, { action: 'start', roundId: null });
  const roundId = round.id;
  await owner.call('POST', path, { action: 'reveal', roundId }, 409);
  await owner.call('POST', path, { action: 'finalize', roundId, value: 3 }, 409);
  await teammate.call('POST', path, { action: 'vote', roundId, value: '8' }, 400);
  await Promise.all([
    owner.call('POST', path, { action: 'vote', roundId, value: 3 }),
    teammate.call('POST', path, { action: 'vote', roundId, value: 8 }),
  ]);
  const votesHidden = await teammate.call('GET', path);
  assert.deepEqual(votesHidden.round, { id: roundId, status: 'voting', voteCount: 2, myVote: 8 });
  await teammate.call('POST', path, { action: 'reveal', roundId }, 403);
  await teammate.call('POST', path, { action: 'vote', roundId, value: '?' });
  const opened = await owner.call('POST', path, { action: 'reveal', roundId });
  assert.deepEqual(opened.round.results, [{ value: 3, count: 1 }, { value: '?', count: 1 }]);
  assert.deepEqual((await teammate.call('GET', path)).round.results, opened.round.results);
  await teammate.call('POST', path, { action: 'vote', roundId, value: 5 }, 409);
  await owner.call('POST', path, { action: 'finalize', roundId, value: '?' }, 400);
  await teammate.call('POST', path, { action: 'finalize', roundId, value: 0 }, 403);
  const finalized = await owner.call('POST', path, { action: 'finalize', roundId, value: 0 });
  assert.equal(finalized.storyPoints, 0);
  assert.equal(finalized.round.status, 'finalized');
  assert.equal((await teammate.call('GET', `tasks/${id}`)).storyPoints, 0);
  const summary = await teammate.call('GET', `state?view=summary&projectId=${projectId}`);
  assert.equal(summary.tasks.find(task => task.id === id).storyPoints, 0);
  const next = await owner.call('POST', path, { action: 'start', roundId });
  assert.notEqual(next.round.id, roundId);
  assert.equal(next.storyPoints, 0);
  assert.equal(next.round.voteCount, 0);
  await teammate.call('POST', path, { action: 'vote', roundId, value: 13 }, 409);
  const wrongAccount = await teammate.request('POST', path, { action: 'vote', roundId: next.round.id, value: 1 }, { [expectedAccountHeader]: ownerId });
  assert.equal(wrongAccount.status, 409);
  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: teammateId });
  await teammate.call('GET', path, undefined, 404);
  await teammate.call('POST', path, { action: 'vote', roundId: next.round.id, value: 1 }, 404);
});

test('checklist retries and stale removals preserve the latest shared items', async t => {
  const client = await fixture(t);
  const owner = client(), peer = client();
  const { id: ownerId } = await owner.register('checklist-owner@example.test');
  const { id: peerId } = await peer.register('checklist-peer@example.test');
  await rows(owner.store, 'users').updateOne({ _id: ownerId }, { $set: { name: 'เจ้าของทีมเช็กลิสต์' } });
  await rows(owner.store, 'users').updateOne({ _id: peerId }, { $set: { name: 'ผู้ร่วมตรวจเช็กลิสต์' } });
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมเช็กลิสต์', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await peer.call('POST', 'join', { token });
  const { id: projectId } = await peer.call('POST', 'projects', { workspaceId, name: 'งานตรวจเช็กลิสต์' }, 201);
  const { id: parentId } = await peer.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก' }, 201);
  const { id } = await peer.call('POST', 'tasks', { parentId, title: 'งานย่อย' }, 201);
  const { id: siblingId } = await peer.call('POST', 'tasks', { parentId, title: 'งานย่อยอื่น' }, 201);
  const task = `tasks/${id}`;
  const endpoint = `${task}/checklist`;
  const { draftScope } = await owner.call('GET', `${task}?includeDraftContext=1`);
  const request = { action: 'add', title: 'ตรวจไฟล์', requestId: 'a'.repeat(32), expectedDraftScope: draftScope };
  const receiptPath = (requestId: string) => `${task}/checklist-submissions/${requestId}`;
  const receipt = `${receiptPath(request.requestId)}?expectedDraftScope=${draftScope}`;
  const write = (body, status = 200) => owner.call('PATCH', endpoint, body, status);
  const staleScope = '0'.repeat(64);
  assert.equal((await write({ ...request, expectedDraftScope: staleScope }, 409)).code, 'task_draft_scope_changed');
  assert.equal((await owner.call('GET', `${receiptPath(request.requestId)}?expectedDraftScope=${staleScope}`, undefined, 409)).code, 'task_draft_scope_changed');
  await owner.call('GET', receiptPath('invalid'), undefined, 400);
  assert.deepEqual(await owner.call('GET', receipt), { accountId: ownerId, saved: false });

  const [first, retry] = await Promise.all([write(request), write(request)]);
  assert.deepEqual(first, retry);
  assert.equal(first.checklist.length, 1);
  const [item] = first.checklist;
  const workspaces = rows(owner.store, 'workspaces');
  const { mutationVersion } = await workspaces.findOne({ _id: workspaceId });
  const status = await owner.request('GET', receipt);
  assert.equal(status.status, 200);
  assert.match(status.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await status.json(), { accountId: ownerId, saved: true, present: true });
  assert.deepEqual(await peer.call('GET', receipt), { accountId: peerId, saved: false });
  assert.deepEqual(await owner.call('GET', `tasks/${siblingId}/checklist-submissions/${request.requestId}`), { accountId: ownerId, saved: false });
  assert.equal((await workspaces.findOne({ _id: workspaceId })).mutationVersion, mutationVersion);
  await write({ ...request, title: 'ชื่ออื่น' }, 409);
  await write({ ...request, requestId: 'broken' }, 400);

  const toggle = { action: 'toggle', itemId: item.id, done: true };
  assert.equal((await write({ ...toggle, expectedDraftScope: staleScope }, 409)).code, 'task_draft_scope_changed');
  const modified = await peer.call('PATCH', endpoint, { ...toggle, expectedDraftScope: draftScope });
  assert.deepEqual(modified.checklist, [{ ...item, done: true }]);
  await peer.call('PATCH', endpoint, { action: 'toggle', itemId: item.id, done: true });
  const conflict = await write({ action: 'remove', itemId: item.id, expectedDone: false }, 409);
  assert.equal(conflict.code, checklistChangedCode);
  assert.deepEqual((await owner.call('GET', `tasks/${id}`)).checklist, modified.checklist);

  const otherItem = await peer.call('PATCH', endpoint, { ...request, title: 'ตรวจโดยเพื่อน' });
  assert.equal(otherItem.checklist.length, 2);
  const remove = { action: 'remove', itemId: item.id, expectedDone: true };
  assert.equal((await write({ ...remove, expectedDraftScope: staleScope }, 409)).code, 'task_draft_scope_changed');
  await write({ ...remove, expectedDraftScope: draftScope });
  const afterRemoval = await write(request);
  assert.deepEqual(afterRemoval.checklist, otherItem.checklist.slice(1));
  assert.deepEqual(await owner.call('GET', receipt), { accountId: ownerId, saved: true, present: false });
  await write({ action: 'remove', itemId: item.id, expectedDone: true }, 409);
  const repeatedTitle = await write({ ...request, requestId: 'b'.repeat(32) });
  assert.deepEqual(repeatedTitle.checklist.map(item => item.title), ['ตรวจโดยเพื่อน', 'ตรวจไฟล์']);
  assert.deepEqual(await owner.call('GET', receipt), { accountId: ownerId, saved: true, present: false });
  assert.deepEqual(await owner.call('GET', receiptPath('b'.repeat(32))), { accountId: ownerId, saved: true, present: true });
  const toggled = repeatedTitle.checklist[1];
  await peer.call('PATCH', endpoint, { action: 'toggle', itemId: toggled.id, done: true });
  await peer.call('PATCH', endpoint, { action: 'toggle', itemId: toggled.id, done: false });
  const history = async () => (await owner.call('GET', `tasks/${id}`)).history.filter(event => event.checklistChange);
  const audit = async () => (await owner.call('GET', `projects/${projectId}/audit?action=checklist`)).events;
  const savedHistory = await history();
  assert.equal(savedHistory.length, 7);
  assert.deepEqual(savedHistory.filter(event => event.checklistChange.itemId === item.id)
    .map(event => [event.checklistChange.before, event.checklistChange.after, event.authorName]), [
    [true, null, 'เจ้าของทีมเช็กลิสต์'], [false, true, 'ผู้ร่วมตรวจเช็กลิสต์'], [null, false, 'เจ้าของทีมเช็กลิสต์'],
  ]);
  assert.deepEqual((await audit()).map(event => event.checklistChange), savedHistory.map(event => event.checklistChange));

  const failed = { action: 'add', title: 'ต้องย้อนรายการเมื่อประวัติเขียนไม่ได้', requestId: 'c'.repeat(32) };
  await owner.store.db.command({ collMod: 'project_audit', validator: { 'checklistChange.title': { $ne: failed.title } } });
  try { await write(failed, 500); }
  finally { await owner.store.db.command({ collMod: 'project_audit', validator: {} }); }
  assert.deepEqual((await owner.call('GET', `tasks/${id}`)).checklist, repeatedTitle.checklist);
  assert.equal((await history()).length, 7);
  assert.equal((await audit()).length, 7);
  const successfulRetry = await write(failed);
  assert.equal(successfulRetry.checklist.length, 3);
  assert.equal((await history()).length, 8);
  assert.equal((await audit()).length, 8);
  await rows(owner.store, 'checklist_add_receipts').updateOne(
    { _id: JSON.stringify([ownerId, id, failed.requestId]) }, { $unset: { itemId: '' } },
  );
  assert.deepEqual(await owner.call('GET', receiptPath(failed.requestId)), { accountId: ownerId, saved: true });
});

test('checklist history follows its original work scope after the card moves', async t => {
  const client = await fixture(t);
  const owner = client(), viewer = client();
  await owner.register('checklist-scope-owner@example.test');
  const { id: viewerId } = await viewer.register('checklist-scope-viewer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบประวัติเช็กลิสต์' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await viewer.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์เช็กลิสต์' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: viewerId });
  await viewer.acceptCollaboration(projectId, 'member');
  await rows(owner.store, 'projects').updateOne({ _id: projectId }, { $addToSet: { assigneeIds: viewerId } });
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานที่จะจำกัดสิทธิ์' }, 201);
  const { id: destination } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลักทั่วไป' }, 201);
  const { id: cardId } = await owner.call('POST', 'tasks', { parentId, title: 'การ์ดสำหรับทีม' }, 201);
  const task = `tasks/${cardId}`;
  const draftContext = `${task}?includeDraftContext=1`;
  const { draftScope: openScope } = await owner.call('GET', draftContext);
  const checklist = `${task}/checklist`;
  const initial = await owner.call('PATCH', checklist, { action: 'add', title: 'รายการเดิม' });
  const access = `tasks/${parentId}/work-access`;
  const scope = await owner.call('GET', access);
  await owner.call('PATCH', access, { revision: scope.revision, memberIds: [] });
  await viewer.call('GET', `${task}/checklist-submissions/${'a'.repeat(32)}`, undefined, 404);
  const { draftScope: restrictedScope } = await owner.call('GET', draftContext);
  assert.notEqual(restrictedScope, openScope);
  await owner.call('PATCH', checklist, { action: 'remove', itemId: initial.checklist[0].id });
  const detail = await owner.call('GET', task);
  const auditPath = `projects/${projectId}/audit?action=checklist`;
  assert.equal(detail.history.filter(event => event.checklistChange).length, 2);
  const move = { parentId: destination, version: detail.version };
  const rejectedMove = await owner.call('PATCH', task + '/parent', { ...move, expectedDraftScope: openScope }, 409);
  assert.equal(rejectedMove.code, 'task_draft_scope_changed');
  const rejectedLink = await owner.call('PATCH', task + '/parent', { ...move, expectedParentId: parentId }, 409);
  assert.match(rejectedLink.error, /ขอบเขตสิทธิ์เดียวกัน/);
  const unchanged = await owner.call('GET', draftContext);
  assert.equal(unchanged.draftScope, restrictedScope);
  assert.equal(unchanged.version, detail.version);
  await owner.call('PATCH', task + '/parent', { ...move, expectedDraftScope: restrictedScope });
  const { draftScope: movedScope } = await owner.call('GET', draftContext);
  assert.notEqual(movedScope, restrictedScope);
  assert.notEqual(movedScope, openScope);
  assert.ok((await viewer.call('GET', task)).history.every(event => !event.checklistChange));
  assert.equal((await viewer.call('GET', auditPath)).events.length, 0);
  assert.equal((await owner.call('GET', auditPath)).events.length, 2);

  const { version } = await owner.call('GET', task);
  const edit = { version, title: 'ปรับชื่อจากฉบับร่าง', expectedField: { field: 'title', value: 'การ์ดสำหรับทีม' } };
  assert.equal((await owner.call('PATCH', task, { ...edit, expectedDraftScope: restrictedScope }, 409)).code, 'task_draft_scope_changed');
  assert.equal((await owner.call('GET', task)).version, version);
  await owner.call('PATCH', task, { ...edit, expectedDraftScope: movedScope });
  const comment = { body: 'บันทึกหลังตรวจขอบเขต', requestId: randomUUID().replaceAll('-', '') };
  const comments = `${task}/comments`;
  assert.equal((await owner.call('POST', comments, { ...comment, expectedDraftScope: restrictedScope }, 409)).code, 'task_draft_scope_changed');
  assert.deepEqual((await owner.call('GET', task)).comments, []);
  const posted = await owner.call('POST', comments, { ...comment, expectedDraftScope: movedScope }, 201);
  assert.deepEqual(await owner.call('POST', comments, { ...comment, expectedDraftScope: movedScope }, 201), posted);
});

test('inline task edits preserve concurrent changes, including description formatting and paired dates', async t => {
  const makeClient = await fixture(t);
  const owner = makeClient(), editor = makeClient();
  await owner.register('field-owner@example.test');
  await editor.register('field-editor@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมทดสอบแก้งานพร้อมกัน', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`, {});
  await editor.call('POST', 'join', { token });
  const { id } = await editor.call('POST', 'tasks', { workspaceId, title: 'ชื่อเดิม', description: 'ข้อความเดิม', startDate: '2030-07-01', dueDate: '2030-07-10' }, 201);
  const path = `tasks/${id}`;
  const details = () => owner.call('GET', path);
  const initial = await details();
  await Promise.all([
    editor.call('PATCH', path, { version: initial.version, title: 'ชื่อเพื่อน', expectedField: { field: 'title', value: 'ชื่อเดิม' } }),
    owner.call('PATCH', path, { version: initial.version, priority: 'high', expectedField: { field: 'priority', value: 'normal' } }),
  ]);
  const differentFields = (await owner.state()).tasks.find(task => task.id === id);
  assert.equal(differentFields.title, 'ชื่อเพื่อน');
  assert.equal(differentFields.priority, 'high');
  const title = { version: initial.version, title: 'ชื่อของฉัน', expectedField: { field: 'title', value: 'ชื่อเดิม' } };
  const conflict = await owner.call('PATCH', path, title, 409);
  assert.equal(conflict.code, 'task_field_conflict');
  await owner.call('PATCH', path, { ...title, version: differentFields.version, expectedField: { field: 'title', value: 'ชื่อเพื่อน' } });
  const accepted = await details();
  await owner.call('PATCH', path, { ...title, version: differentFields.version, expectedField: { field: 'title', value: 'ชื่อเพื่อน' } });
  assert.equal((await details()).version, accepted.version);
  assert.equal((await details()).history.length, accepted.history.length);
  await owner.call('PATCH', path, { ...title, status: 'doing' }, 400);
  await owner.call('PATCH', path, { version: initial.version, blocked: true }, 409);

  await editor.call('PATCH', path, { version: accepted.version, descriptionHtml: '<p><strong>ข้อความเดิม</strong></p>' });
  const formatting = await owner.call('PATCH', path, {
    version: accepted.version, description: 'เขียนจากร่างเดิม',
    expectedField: { field: 'description', value: initial.descriptionRevision }
  }, 409);
  assert.equal(formatting.code, 'task_field_conflict');
  const formatted = await details();
  assert.equal(formatted.description, 'ข้อความเดิม');
  assert.match(formatted.descriptionHtml, /<strong>ข้อความเดิม<\/strong>/u);
  assert.notEqual(formatted.descriptionRevision, initial.descriptionRevision);

  await editor.call('PATCH', path, { version: formatted.version, dueDate: '2030-07-06' });
  const range = await owner.call('PATCH', path, {
    version: formatted.version, startDate: '2030-07-08',
    expectedField: { field: 'startDate', value: '2030-07-01' }
  }, 409);
  assert.equal(range.code, 'task_field_conflict');
  const latest = (await owner.state()).tasks.find(task => task.id === id);
  assert.equal(latest.startDate, '2030-07-01');
  assert.equal(latest.dueDate, '2030-07-06');
});

test('field undo compares current versions, preserves other fields, and records the source event', async t => {
  const client = (await fixture(t))();
  await client.register('history@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const { id } = await client.call('POST', 'tasks', { workspaceId, title: 'ชื่อเดิม' }, 201);
  const path = 'tasks/' + id;
  const task = async () => (await client.state()).tasks.find(row => row.id === id);
  const edit = async fields => client.call('PATCH', path, { version: (await task()).version, ...fields });
  await edit({ title: 'ชื่อปัจจุบัน', description: 'เก็บไว้', blocked: true });
  const { history } = await client.call('GET', path);
  const event = history[0];
  assert.deepEqual(history[1].changes, []);
  assert.equal(event.changes.length, 3);
  assert.ok(event.changes.every(row => row.canUndo));
  await edit({ priority: 'high' });
  await client.call('POST', path + '/undo', { historyId: event.id, field: 'title', version: 2 }, 409);
  const undo = async (historyId, field, expected = 200) => client.call('POST', path + '/undo', { version: (await task()).version, historyId, field }, expected);
  await undo(event.id, 'title');
  assert.equal((await task()).title, 'ชื่อเดิม');
  assert.equal((await task()).description, 'เก็บไว้');
  assert.equal((await task()).priority, 'high');
  const latest = (await client.call('GET', path)).history[0];
  assert.equal(latest.changes[0].undoOf, event.id);
  assert.ok(latest.body.includes('ย้อนคืน'));
  await edit({ title: 'ชื่อปัจจุบัน' });
  await undo(event.id, 'title', 409);
  await undo(event.id, 'blocked');
  assert.equal((await task()).blocked, false);
  await edit({ startDate: '2030-07-05', dueDate: '2030-07-14' });
  await edit({ startDate: '2030-07-01' });
  const dateEvent = (await client.call('GET', path)).history[0];
  await edit({ dueDate: '2030-07-02' });
  await undo(dateEvent.id, 'startDate', 409);
});

test('rich task descriptions stay searchable and restore formatting with field undo', async t => {
  const client = (await fixture(t))();
  await client.register('rich-description@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const description = 'แผน & งาน\nรายการแรก\nรายการที่สอง\nลิงก์';
  const { id } = await client.call('POST', 'tasks', { workspaceId, title: 'รายละเอียดงาน', description }, 201);
  const path = 'tasks/' + id;
  const task = async () => (await client.state()).tasks.find(row => row.id === id);
  const edit = async fields => client.call('PATCH', path, { version: (await task()).version, ...fields });
  const latest = async () => (await client.call('GET', path)).history[0];
  const undo = async historyId => client.call('POST', path + '/undo', { version: (await task()).version, historyId, field: 'description' });

  const html = '<h2>แผน &amp; งาน</h2><ul><li>รายการแรก</li><li>รายการที่สอง</li></ul>' +
    '<p><a href="https://example.test/" target="_blank" rel="noopener noreferrer">ลิงก์</a></p>';
  await edit({
    descriptionHtml: '<h2 style="color:red">แผน &amp; งาน</h2><ul><li>รายการแรก</li><li>รายการที่สอง</li></ul>' +
      '<p><a href="https://example.test/" class="discard">ลิงก์</a><img src="https://example.test/photo.png"></p>'
  });
  assert.equal((await task()).description, description);
  assert.equal((await task()).descriptionHtml, html);
  const formatted = await latest();
  assert.equal(formatted.changes.length, 1);
  assert.equal(formatted.changes[0].before, description);
  assert.equal(formatted.changes[0].after, description);
  assert.equal(formatted.changes[0].afterHtml, html);
  await undo(formatted.id);
  assert.equal((await task()).descriptionHtml, null);

  await edit({ descriptionHtml: html });
  await edit({ description });
  const plain = await latest();
  assert.equal(plain.changes[0].beforeHtml, html);
  assert.equal((await task()).descriptionHtml, null);
  await undo(plain.id);
  assert.equal((await task()).descriptionHtml, html);

  await edit({
    descriptionHtml: '<h5 style="text-align:center;position:fixed">หัวข้อ</h5>' +
      '<div data-callout="warning"><p><span style="color:#164fa0;font-size:99px">เตือน</span> ' +
      '<mark data-color="#fff0a3" style="background-color:#fff0a3">หมายเหตุ</mark></p></div>' +
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><div><p>ทำแล้ว</p></div></li></ul>' +
      '<table><tbody><tr><th colspan="2" rowspan="999">หัวตาราง</th></tr><tr><td>ข้อมูล</td><td>ค่า</td></tr></tbody></table>' +
      '<pre><code class="language-json extra">{"ok":true}</code></pre><hr>'
  });
  const rich = await task();
  assert.equal(rich.description, 'หัวข้อ\nเตือน หมายเหตุ\nทำแล้ว\nหัวตาราง\nข้อมูล\nค่า\n{"ok":true}');
  assert.match(rich.descriptionHtml, /<h5 style="text-align:center">/);
  assert.match(rich.descriptionHtml, /<div data-callout="warning">/);
  assert.match(rich.descriptionHtml, /<mark data-color="#fff0a3" style="background-color:#fff0a3">/);
  assert.match(rich.descriptionHtml, /<li data-type="taskItem" data-checked="true">/);
  assert.match(rich.descriptionHtml, /<th colspan="2">หัวตาราง<\/th>/);
  assert.match(rich.descriptionHtml, /<code class="language-json">/);
  assert.doesNotMatch(rich.descriptionHtml, /position:|font-size:|rowspan|extra/);
  const structures = await latest();
  await edit({ descriptionHtml: '<hr><table><tbody><tr><td></td></tr></tbody></table>' });
  assert.equal((await task()).description, '');
  assert.match((await task()).descriptionHtml, /<hr\s*\/>/);
  const emptyText = await latest();
  await undo(emptyText.id);
  assert.equal((await task()).descriptionHtml, rich.descriptionHtml);
  assert.ok(structures.changes[0].afterHtml);
});

test('rich task comments keep formatted replies and legacy plain text', async t => {
  const client = (await fixture(t))();
  await client.register('rich-comment@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const { id } = await client.call('POST', 'tasks', { workspaceId, title: 'งานที่มีความคิดเห็น' }, 201);
  const path = 'tasks/' + id;
  const legacy = await client.call('POST', path + '/comments', { body: 'ข้อความเดิม <b>ตรงตัว</b>' }, 201);
  await client.call('POST', path + '/comments', { parentId: legacy.id, bodyHtml: '<p style="position:fixed"><strong>คำตอบ</strong></p><ul><li>รายการ</li></ul>' }, 201);
  await client.call('POST', path + '/comments', { bodyHtml: '<p><br></p>' }, 400);
  const { comments } = await client.call('GET', path);
  assert.equal(comments[0].body, 'ข้อความเดิม <b>ตรงตัว</b>');
  assert.equal(comments[0].bodyHtml, undefined);
  assert.equal(comments[1].parentId, legacy.id);
  assert.equal(comments[1].body, 'คำตอบ\nรายการ');
  assert.equal(comments[1].bodyHtml, '<p><strong>คำตอบ</strong></p><ul><li>รายการ</li></ul>');
});

test('comment mentions use current workspace membership and notify once with a link to the reply', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient(), outsider = createClient();
  await owner.register('mention-author@example.test');
  const { id: memberId } = await member.call('POST', 'register', {
    name: 'ทีม & ทดสอบ', email: 'mention-member@example.test', password: 'test-pass-1234',
  });
  const { id: outsiderId } = await outsider.register('mention-outsider@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทีมกล่าวถึง', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: taskId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานสำหรับแท็กเพื่อน' }, 201);
  const path = 'tasks/' + taskId;
  const comments = path + '/comments';
  const tag = (id: string, label: string) => `<span data-mention-id="${id}">${label}</span>`;
  const { id: parentId } = await member.call('POST', comments, { body: 'ช่วยตรวจให้หน่อย' }, 201);

  const { id } = await owner.call('POST', comments, {
    parentId, bodyHtml: `<p>${tag(memberId, 'ชื่อปลอม')} ${tag(outsiderId, '@คนนอก')} และ ${tag(memberId, '<strong>ซ้ำ</strong>')}</p>`,
  }, 201);
  const [notice] = (await member.call('GET', 'notifications')).items;
  assert.deepEqual([notice.kind, notice.taskId, notice.commentId, notice.alreadyRead], ['mention', taskId, id, false]);
  assert.equal((await member.call('GET', 'notifications')).items.length, 1);
  assert.deepEqual((await outsider.call('GET', 'notifications')).items, []);
  const { comments: [, reply] } = await member.call('GET', path);
  assert.equal(reply.body, '@ทีม & ทดสอบ @คนนอก และ @ทีม & ทดสอบ');
  assert.equal(reply.bodyHtml, `<p>${tag(memberId, '@ทีม &amp; ทดสอบ')} <span>@คนนอก</span> และ ${tag(memberId, '@ทีม &amp; ทดสอบ')}</p>`);

  await owner.call('POST', comments, { body: 'ข้อความธรรมดา @ทีม & ทดสอบ' }, 201);
  assert.equal((await member.call('GET', 'notifications')).items.length, 1);
  await member.call('PATCH', 'notifications', { preference: 'comments', enabled: false });
  const { id: muted } = await owner.call('POST', comments, { bodyHtml: `<p>${tag(memberId, '@ทีม &amp; ทดสอบ')}</p>` }, 201);
  await member.call('PATCH', 'notifications', { preference: 'comments', enabled: true });
  assert.ok(!(await member.call('GET', 'notifications')).items.some(item => item.commentId === muted));

  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: memberId });
  const { id: late } = await owner.call('POST', comments, { bodyHtml: `<p>${tag(memberId, '@สมาชิกเก่า')}</p>` }, 201);
  assert.equal((await owner.call('GET', path)).comments.find(item => item.id === late).bodyHtml, '<p><span>@สมาชิกเก่า</span></p>');
  assert.deepEqual((await member.call('GET', 'notifications')).items, []);
  assert.equal(await rows(owner.store, 'task_notifications').countDocuments({ commentId: late }), 0);
});

test('due reminders respect the account, membership, active status and current date after a reschedule', async t => {
  const newClient = await fixture(t);
  const owner = newClient(), member = newClient();
  await owner.register('notify-owner@example.test');
  const { id: memberId } = await member.register('notify-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'การแจ้งเตือน', type: 'group' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await member.call('POST', 'join', { token });
  const now = Date.now();
  const date = days => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now + days * 86400000));
  async function create(title, days, status = 'todo') {
    const { id } = await owner.call('POST', 'tasks', { workspaceId, title, dueDate: date(days), assigneeIds: [memberId] }, 201);
    await member.acceptCollaboration(id, 'responsible');
    await owner.advance(id, status);
    return id;
  }
  const late = await create('เลยกำหนด', -1), next = await create('ใกล้ส่ง', 2);
  await create('กำหนดเดือนหน้า', 30);
  await create('เสร็จแล้ว', 1, 'done');
  const reminders = () => member.call('GET', 'reminders');
  assert.deepEqual((await reminders()).items.map(row => [row.taskId, row.kind, row.alreadyRead]), [[late, 'overdue', false], [next, 'upcoming', false]]);
  assert.deepEqual((await owner.call('GET', 'reminders')).items, []);
  await member.call('PATCH', 'reminders', { taskId: next });
  assert.equal((await reminders()).items[1].alreadyRead, true);
  await member.call('PATCH', 'reminders', { enabled: false });
  assert.deepEqual(await reminders(), { enabled: false, items: [] });
  await member.call('PATCH', 'reminders', { enabled: true });
  await owner.call('PATCH', 'tasks/' + next, { version: (await owner.state()).tasks.find(task => task.id === next).version, dueDate: date(1) });
  assert.equal((await reminders()).items[1].alreadyRead, false);
  await member.call('PATCH', 'reminders', { readAll: true });
  assert.ok((await reminders()).items.every(row => row.alreadyRead));
  await owner.call('POST', 'workspaces/' + workspaceId + '/remove-member', { userId: memberId });
  assert.deepEqual((await reminders()).items, []);
});

test('the notification inbox tracks task activity, read state, and preferences per account', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient(), unrelated = createClient();
  await owner.register('inbox-owner@example.test');
  const { id: memberId } = await member.register('inbox-assignee@example.test');
  await unrelated.register('inbox-unrelated@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ทดสอบกล่องแจ้งเตือน', type: 'group' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: parentId } = await owner.call('POST', 'tasks', { title: 'งานหลัก', workspaceId, workflow: 'easy' }, 201);
  const { id } = await owner.call('POST', 'tasks', { title: 'งานย่อย', workspaceId, parentId, assigneeIds: [memberId], dueDate: '2020-01-01' }, 201);
  await member.acceptCollaboration(id, 'responsible');
  const path = 'tasks/' + id;
  const inbox = (client = member) => client.call('GET', 'notifications');
  const update = (body: object) => member.call('PATCH', 'notifications', body);
  const changeTask = async (fields: object) => owner.call('PATCH', path, {
    ...fields, version: (await owner.state()).tasks.find(task => task.id === id).version,
  });
  const { items: [due, assignment] } = await inbox();
  assert.equal(due.kind, 'overdue');
  assert.deepEqual([assignment.kind, assignment.taskId, assignment.workspaceName, assignment.alreadyRead],
    ['assigned', id, 'ทดสอบกล่องแจ้งเตือน', false]);
  assert.equal(assignment.userId, undefined);
  assert.deepEqual((await inbox(owner)).items, []);
  assert.deepEqual((await unrelated.call('PATCH', 'notifications', { id: assignment.id, read: true })).items, []);
  assert.equal((await inbox()).items[1].alreadyRead, false);

  await update({ id: due.id, read: true });
  assert.equal((await member.call('GET', 'reminders')).items[0].alreadyRead, true);
  await update({ id: due.id, read: false });
  assert.equal((await member.call('GET', 'reminders')).items[0].alreadyRead, false);
  await changeTask({ assigneeIds: [memberId], status: 'doing', dueDate: '2020-01-02' });
  const changed = (await inbox()).items.find(item => item.kind === 'changed');
  assert.deepEqual(changed.status, { from: 'todo', to: 'doing' });
  assert.deepEqual(changed.deadline, { from: '2020-01-01', to: '2020-01-02' });
  assert.ok((await member.call('GET', path)).history.some(event => event.id === changed.historyId));
  assert.equal((await inbox()).items.filter(item => item.kind === 'assigned').length, 1);
  await owner.call('PATCH', `tasks/${parentId}/board`, { action: 'place', taskId: id, columnId: 'done', confirmResponsibility: true });
  assert.ok((await inbox()).items.some(item => item.kind === 'changed' && item.status?.to === 'done'));

  const { id: commentId } = await owner.call('POST', path + '/comments', { bodyHtml: '<p><strong>ความคิดเห็น</strong></p>' }, 201);
  assert.ok((await inbox()).items.some(item => item.kind === 'comment' && item.commentId === commentId));
  const { id: responseId } = await member.call('POST', path + '/comments', { parentId: commentId, body: 'ตอบกลับ' }, 201);
  const [reply] = (await inbox(owner)).items;
  assert.deepEqual([reply.kind, reply.commentId], ['reply', responseId]);
  assert.ok(!(await inbox()).items.some(item => item.commentId === responseId));
  await update({ preference: 'comments', enabled: false });
  assert.deepEqual((await inbox()).preferences, { due: true, assignments: true, comments: false, changes: true, publication: true, access: true });
  const muted = await owner.call('POST', path + '/comments', { body: 'ระหว่างปิดการแจ้งเตือน' }, 201);
  await update({ preference: 'comments', enabled: true });
  assert.ok(!(await inbox()).items.some(item => item.commentId === muted.id));
  assert.ok((await update({ readAll: true })).items.every(item => item.alreadyRead));
  await update({ id: assignment.id, read: false });
  assert.deepEqual((await inbox()).items.filter(item => !item.alreadyRead).map(item => item.id), [assignment.id]);

  await update({ preference: 'assignments', enabled: false });
  const { id: secondTask } = await owner.call('POST', 'tasks', { title: 'งานอีกชิ้น', workspaceId }, 201);
  await owner.call('PATCH', 'tasks/' + secondTask, { version: 1, assigneeIds: [memberId] });
  await member.acceptCollaboration(secondTask, 'responsible');
  const secondVersion = (await owner.state()).tasks.find(task => task.id === secondTask).version;
  await owner.call('PATCH', 'tasks/' + secondTask, { version: secondVersion, dueDate: '2099-01-01' });
  const updates = (await inbox()).items.filter(item => item.taskId === secondTask);
  assert.deepEqual(updates.map(item => item.kind), ['changed']);
  assert.deepEqual(updates[0].deadline, { from: '', to: '2099-01-01' });

  await owner.call('POST', `workspaces/${workspaceId}/remove-member`, { userId: memberId });
  assert.deepEqual((await inbox()).items, []);
});

test('reply notifications from inherited task shares disappear when the share is revoked', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), guest = createClient();
  const { id: ownerId } = await owner.register('inbox-share-owner@example.test');
  const { id: guestId } = await guest.register('inbox-share-guest@example.test');
  const { id: workspaceId } = (await owner.state()).workspaces[0];
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานที่แชร์' }, 201);
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId, parentId: root, title: 'งานย่อยที่แชร์' }, 201);
  const shares = `tasks/${root}/shares`;
  await owner.call('POST', shares, { delivery: 'account', recipientId: guestId, role: 'edit' });
  const [invite] = (await guest.state()).taskInvites;
  await guest.call('POST', 'task-shares/accept', { inviteId: invite.id });
  const task = `tasks/${child}`;
  const withContext = `${task}?includeDraftContext=1`;
  const originalDetail = await owner.call('GET', task);
  assert.equal(originalDetail.accountId, undefined);
  assert.equal(originalDetail.draftScope, undefined);
  const ownerContext = await owner.call('GET', withContext);
  const guestContext = await guest.call('GET', withContext);
  assert.equal(ownerContext.accountId, ownerId);
  assert.equal(guestContext.accountId, guestId);
  assert.match(ownerContext.draftScope, /^[a-f0-9]{64}$/);
  assert.match(guestContext.draftScope, /^[a-f0-9]{64}$/);
  assert.notEqual(ownerContext.draftScope, guestContext.draftScope);
  const comments = `${task}/comments`;
  const requestId = 'e'.repeat(32);
  const submission = `${task}/comment-submissions/${requestId}`;
  assert.deepEqual(await guest.call('GET', submission), { saved: false });
  await guest.call('GET', `${task}/comment-submissions/invalid`, undefined, 400);
  const question = { body: 'คำถามของผู้ร่วมงาน', requestId };
  const { id: parentId } = await guest.call('POST', comments, question, 201);
  const workspaces = rows(owner.store, 'workspaces');
  const { mutationVersion } = await workspaces.findOne({ _id: workspaceId });
  assert.deepEqual(await guest.call('GET', submission), { saved: true });
  assert.deepEqual(await owner.call('GET', submission), { saved: false });
  assert.deepEqual(await guest.call('GET', `tasks/${root}/comment-submissions/${requestId}`), { saved: false });
  assert.equal((await workspaces.findOne({ _id: workspaceId })).mutationVersion, mutationVersion);
  const answer = { parentId, body: 'คำตอบ', requestId };
  const [{ id: replyId }, retry] = await Promise.all([
    owner.call('POST', comments, answer, 201), owner.call('POST', comments, answer, 201),
  ]);
  assert.deepEqual(retry, { id: replyId });
  assert.deepEqual(await owner.call('GET', submission), { saved: true });
  assert.equal((await owner.call('GET', withContext)).draftScope, ownerContext.draftScope);
  await owner.call('POST', comments, { ...answer, body: 'เนื้อหาอื่น' }, 409);
  const inbox = (await guest.call('GET', 'notifications')).items;
  assert.equal(inbox.filter(item => item.kind === 'reply' && item.taskId === child).length, 1);
  const [reply] = inbox;
  assert.deepEqual([reply.kind, reply.commentId, reply.taskId, reply.workspaceName], ['reply', replyId, child, undefined]);
  const { shares: [share] } = await owner.call('GET', shares);
  await owner.call('DELETE', `${shares}/${share.id}`);
  await guest.call('POST', comments, question, 404);
  await guest.call('GET', submission, undefined, 404);
  assert.deepEqual((await guest.call('GET', 'notifications')).items, []);
});

test('a task deletion review covers changes to descendants even when the root version stays the same', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), member = createClient();
  await owner.register('delete-task-review-owner@example.test');
  const { id: memberId } = await member.register('delete-task-review-member@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมตรวจลบงาน' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await member.call('POST', 'join', { token });
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'โปรเจกต์ตรวจลบงาน' }, 201);
  await owner.call('PATCH', `projects/${projectId}/members`, { action: 'add', userId: memberId });
  await member.acceptCollaboration(projectId, 'member');
  const { id: root } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'งานหลัก', assigneeIds: [memberId] }, 201);
  await member.acceptCollaboration(root, 'responsible');
  const { id: child } = await member.call('POST', 'tasks', { workspaceId, projectId, parentId: root, title: 'งานย่อย' }, 201);
  const rootPath = `tasks/${root}`;
  const { id: trashed } = await owner.call('POST', 'tasks', { workspaceId, projectId, parentId: root, title: 'งานย่อยที่อยู่ในถังขยะแล้ว' }, 201);
  await owner.call('DELETE', `tasks/${trashed}`, { version: 1 });
  const { id: comment } = await member.call('POST', `tasks/${child}/comments`, { body: 'ความคิดเห็นของงานย่อย' }, 201);
  await member.call('GET', rootPath + '/delete-review', undefined, 403);
  const originalReview = await owner.call('GET', rootPath + '/delete-review');
  const originalRoot = (await owner.state()).tasks.find(task => task.id === root);
  assert.equal(originalReview.title, 'งานหลัก');
  assert.equal(originalReview.version, originalRoot.version);
  assert.equal(originalReview.descendants, 1);
  await member.call('PATCH', `tasks/${child}`, { version: 1, title: 'งานย่อยที่เพิ่งแก้' });
  assert.equal((await owner.state()).tasks.find(task => task.id === root).version, originalRoot.version);
  const conflict = await owner.call('DELETE', rootPath, { version: originalReview.version, review: originalReview.review }, 409);
  assert.equal(conflict.code, 'task_delete_review_changed');
  const active = (await owner.state()).tasks;
  assert.ok(active.some(task => task.id === root));
  assert.equal(active.find(task => task.id === child).title, 'งานย่อยที่เพิ่งแก้');

  const next = await owner.call('GET', rootPath + '/delete-review');
  assert.equal(next.descendants, originalReview.descendants);
  assert.notEqual(next.review, originalReview.review);
  const { id: grandchild } = await member.call('POST', 'tasks', { workspaceId, projectId, parentId: child, title: 'งานย่อยที่เพิ่งเพิ่ม' }, 201);
  await owner.call('DELETE', rootPath, { version: next.version, review: next.review }, 409);
  const finalReview = await owner.call('GET', rootPath + '/delete-review');
  assert.equal(finalReview.descendants, 2);
  await owner.call('DELETE', rootPath, { version: finalReview.version, review: finalReview.review });
  const deleted = await owner.state();
  assert.ok(deleted.trash.some(task => task.id === root));
  assert.ok(!deleted.tasks.some(task => [root, child, grandchild].includes(task.id)));
  const deletedRoot = deleted.trash.find(task => task.id === root);
  await owner.call('POST', rootPath + '/restore', { version: deletedRoot.version });
  const restored = await owner.state();
  assert.equal(restored.tasks.find(task => task.id === child).title, 'งานย่อยที่เพิ่งแก้');
  assert.ok(restored.tasks.some(task => task.id === grandchild));
  assert.ok(restored.trash.some(task => task.id === trashed));
  assert.ok((await owner.call('GET', `tasks/${child}`)).comments.some(item => item.id === comment));
});

test('a team member can trash and restore assigned and editable unassigned subtasks', async t => {
  const createClient = await fixture(t);
  const owner = createClient(), assignee = createClient();
  await owner.register('subtask-delete-owner@example.test');
  const { id: assigneeId } = await assignee.register('subtask-delete-assignee@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { type: 'group', name: 'ทีมทดสอบ' }, 201);
  const { token } = await owner.call('POST', `workspaces/${workspaceId}/invites`);
  await assignee.call('POST', 'join', { token });
  const { id: parentId } = await owner.call('POST', 'tasks', { workspaceId, title: 'งานหลัก', assigneeIds: [assigneeId] }, 201);
  await assignee.acceptCollaboration(parentId, 'responsible');
  const { id: child } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานย่อยที่รับผิดชอบ', assigneeIds: [assigneeId] }, 201);
  const { id: ownerId } = (await owner.state()).user;
  const { id: sibling } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานย่อยของคนอื่น', assigneeIds: [ownerId] }, 201);
  const { id: unassigned } = await owner.call('POST', 'tasks', { workspaceId, parentId, title: 'งานย่อยที่ยังไม่ได้มอบหมาย' }, 201);
  const path = `tasks/${child}`;
  await assignee.acceptCollaboration(child, 'responsible');
  const { tasks } = await assignee.state();
  assert.equal(tasks.find(task => task.id === child).canDelete, true);
  assert.equal(tasks.find(task => task.id === child).canShare, false);
  assert.equal(tasks.find(task => task.id === parentId).canDelete, false);
  assert.equal(tasks.find(task => task.id === sibling).canDelete, false);
  assert.equal(tasks.find(task => task.id === unassigned).canDelete, true);
  await assignee.call('DELETE', `tasks/${sibling}`, { version: 1 }, 403);
  const { version, review } = await assignee.call('GET', path + '/delete-review');
  await assignee.call('DELETE', path, { version, review });
  const after = await assignee.state();
  assert.ok(after.tasks.some(task => task.id === sibling));
  assert.ok(!after.tasks.some(task => task.id === child));
  const trashed = after.trash.find(task => task.id === child);
  assert.ok(trashed);
  await assignee.call('POST', path + '/restore', { version: trashed.version });
  assert.ok((await assignee.state()).tasks.some(task => task.id === child));
  const unassignedPath = `tasks/${unassigned}`;
  const unassignedReview = await assignee.call('GET', unassignedPath + '/delete-review');
  await assignee.call('DELETE', unassignedPath, { version: unassignedReview.version, review: unassignedReview.review });
  assert.ok((await assignee.state()).trash.some(task => task.id === unassigned));
});

test('a deep subtree propagates mixed results, moves projects, and restores by deletion batch', async t => {
  const store = await testStore(t);
  const owner = 'owner';
  await rows(store, 'users').insertOne({ _id: owner, id: owner, name: 'เจ้าของ' });
  const workspaceId = await atomic(store, s => createWorkspace(s, owner, { name: 'พื้นที่ทดสอบ', type: 'personal' }));
  const projectId = await atomic(store, s => createProject(s, owner, { workspaceId, name: 'งานของทีม' }));
  const depth = 1200;
  const collection = rows(store, 'tasks');
  const chain = Array.from({ length: depth }, (_, i) => ({
    _id: String(i), id: String(i), workspaceId, seq: i, projectId: null, parentId: i ? String(i - 1) : null,
    creatorId: owner, title: 'งานหลายระดับ', description: '', status: 'todo', manualStatus: 'todo', blocked: 0,
    priority: 'normal', startDate: '', dueDate: '', workflow: 'normal', requiresTest: 0, version: 1, deletedBatch: null,
    deletedRoot: null, expiresAt: null, deletedAt: null
  }));
  await collection.insertMany(chain);
  const root = (deleted = false) => getTask(store, owner, '0', deleted);
  const nested = () => getTask(store, owner, '1');
  const leafId = String(depth - 1);
  for (const [step, status] of ['rework', 'doing', 'review', 'done'].entries()) {
    await atomic(store, s => editTask(s, owner, leafId, { version: step + 1, status }));
  }
  assert.equal((await nested()).status, 'done');
  const sibling = await atomic(store, async s => {
    // Legacy direct nesting is read-only for creation. Exercise an existing sibling.
    const id = randomUUID();
    await rows(s, 'tasks').insertOne({ ...chain[depth - 1], _id: id, id, title: 'งานยกเลิก' }, { session: s.session });
    await editTask(s, owner, id, { version: 1, status: 'cancelled' });
    return id;
  });
  assert.equal((await nested()).status, 'mixed');
  const version = (await root()).version;
  await atomic(store, s => editTask(s, owner, '0', { version, projectId }));
  assert.equal(await collection.countDocuments({ projectId }), depth + 1);

  const siblingVersion = (await getTask(store, owner, sibling)).version;
  await atomic(store, s => deleteTask(s, owner, sibling, siblingVersion));
  const rootVersion = (await root()).version;
  await atomic(store, s => deleteTask(s, owner, '0', rootVersion));
  assert.equal(await collection.countDocuments({ deletedBatch: null }), 0);
  const trashVersion = (await root(true)).version;
  await atomic(store, s => restoreTask(s, owner, '0', trashVersion));
  assert.equal(await collection.countDocuments({ deletedBatch: null }), depth);
  assert.equal((await nested()).status, 'done');
  const deletedSibling = await getTask(store, owner, sibling, true);
  await atomic(store, s => restoreTask(s, owner, sibling, deletedSibling.version));
  assert.equal(await collection.countDocuments({ deletedBatch: null }), depth + 1);
  assert.equal((await nested()).status, 'mixed');
  assert.equal((await root()).status, 'todo');
});

test('project defaults are prospective and a task hierarchy shares one plan', async t => {
  const client = (await fixture(t))();
  await client.register('plans@example.test');
  const workspaceId = (await client.state()).workspaces[0].id;
  const { id: projectId } = await client.call('POST', 'projects', { workspaceId, name: 'ระบบใหม่', workflow: 'hard' }, 201);
  const create = async (fields = {}) => (await client.call('POST', 'tasks', { workspaceId, projectId, title: 'งานใหม่', ...fields }, 201)).id;
  const find = async id => (await client.state()).tasks.find(row => row.id === id);
  const change = async (id, fields, code = 200) => client.call('PATCH', 'tasks/' + id, { version: (await find(id)).version, ...fields }, code);
  const root = await create();
  const child = await create({ parentId: root });
  const grandchild = await create({ parentId: child });
  assert.equal((await find(grandchild)).workflow, 'hard');
  assert.equal((await find(grandchild)).requiresTest, true);
  await client.call('PATCH', 'projects/' + projectId, { workflow: 'easy' });
  assert.equal((await find(await create())).workflow, 'easy');
  const override = await create({ workflow: 'hard', requiresTest: false });
  assert.equal((await find(override)).workflow, 'hard');
  assert.equal((await find(override)).requiresTest, false);
  await client.advance(override, 'review');
  await change(override, { status: 'testing' }, 409);
  await change(override, { status: 'done' }, 409);
  await change(override, { status: 'approval' });
  await change(override, { status: 'done' });
  assert.equal((await find(root)).workflow, 'hard');
  await client.call('POST', 'tasks', { workspaceId, parentId: root, title: 'เปลี่ยนแผน', workflow: 'easy' }, 400);
  await client.call('POST', 'tasks', { workspaceId, title: 'ข้ามคิว', status: 'doing', demoSeed: true }, 400);
  await client.call('POST', 'tasks', { workspaceId, title: 'ทดสอบ', workflow: 'easy', requiresTest: true }, 400);
  await change(child, { workflow: 'normal' }, 409);
  await change(root, { workflow: 'normal', requiresTest: true });
  assert.equal((await find(grandchild)).workflow, 'normal');
  assert.equal((await find(grandchild)).requiresTest, true);
  assert.equal((await find(child)).canEditWorkflow, false);
  await change(root, { status: 'done' }, 409);
  await change(grandchild, { status: 'doing' }, 409);
  await change(grandchild, { status: 'rework' });
  assert.equal((await find(root)).canEditWorkflow, false);
  await change(root, { workflow: 'easy' }, 409);
  await change(grandchild, { status: 'doing' });
  await change(grandchild, { status: 'review' });
  await change(grandchild, { status: 'done' }, 409);
  await change(grandchild, { status: 'testing' });
  await change(grandchild, { status: 'rework', reviewPart: 'แบบฟอร์ม', reviewNote: 'กรุณาแสดงวันหมดอายุ' });
  await client.advance(grandchild, 'done');
  assert.equal((await find(child)).status, 'done');
  assert.equal((await find(root)).status, 'todo');
  const easy = await create();
  await change(easy, { status: 'review' }, 409);
  await change(easy, { status: 'doing' });
  await change(easy, { status: 'done' });
});

test('hard workflow protects testing and approval, retains precise review history and clears feedback on reopening', async t => {
  const createClient = await fixture(t), owner = createClient(), editor = createClient();
  await owner.register('approver@example.test');
  const { id: editorId } = await editor.register('reviewer@example.test');
  const { id: workspaceId } = await owner.call('POST', 'workspaces', { name: 'ฝ่ายตรวจ', type: 'group' }, 201);
  const { id: projectId } = await owner.call('POST', 'projects', { workspaceId, name: 'บริการ', workflow: 'hard' }, 201);
  const { token } = await owner.call('POST', 'workspaces/' + workspaceId + '/invites');
  await editor.call('POST', 'join', { token });
  await editor.call('PATCH', 'projects/' + projectId, { workflow: 'easy' }, 403);
  await owner.call('PATCH', 'projects/' + projectId + '/members', { action: 'add', userId: editorId });
  await editor.acceptCollaboration(projectId, 'member');
  const { id } = await owner.call('POST', 'tasks', { workspaceId, projectId, title: 'ตรวจงาน', assigneeIds: [editorId], dueDate: '2020-01-01' }, 201);
  await editor.acceptCollaboration(id, 'responsible');
  const path = 'tasks/' + id;
  const find = async c => (await c.state()).tasks.find(task => task.id === id);
  const patch = async (c, fields, code = 200) => c.call('PATCH', path, { version: (await find(c)).version, ...fields }, code);
  assert.equal((await find(editor)).canApprove, false);
  assert.equal((await find(editor)).canEditWorkflow, false);
  await patch(editor, { workflow: 'easy' }, 403);
  await patch(editor, { status: 'doing' });
  await patch(owner, { requiresTest: false }, 409);
  await patch(editor, { status: 'review' });
  await patch(editor, { status: 'approval' }, 409);
  await patch(editor, { status: 'rework', reviewPart: '   ', reviewNote: 'ลองใหม่' }, 400);
  await patch(editor, { status: 'rework', reviewPart: 'ขั้นตอนจ่ายเงิน', reviewNote: 'ทดสอบรอบใหม่เมื่อข้อมูลบัตรไม่ครบ' });
  const { reviewFeedback } = await editor.call('GET', path);
  assert.equal(reviewFeedback.stage, 'review');
  assert.equal(reviewFeedback.part, 'ขั้นตอนจ่ายเงิน');
  assert.equal(reviewFeedback.authorName, 'สมาชิก');
  assert.ok(reviewFeedback.createdAt);
  assert.equal((await editor.call('GET', 'reminders')).items[0].taskId, id);
  await editor.advance(id, 'testing');
  assert.equal((await editor.call('GET', 'reminders')).items[0].taskId, id);
  await patch(editor, { status: 'approval' });
  assert.equal((await editor.call('GET', 'reminders')).items[0].taskId, id);
  await patch(editor, { status: 'done', canApprove: true }, 403);
  await patch(editor, { status: 'rework', reviewPart: 'สรุปยอด', reviewNote: 'ตรวจยอดรวม' }, 403);
  await patch(owner, { status: 'rework', reviewPart: 'สรุปยอด', reviewNote: 'ตรวจยอดรวม' });
  assert.equal((await editor.call('GET', path)).reviewFeedback.stage, 'approval');
  await editor.advance(id, 'approval');
  const stale = (await find(owner)).version;
  await patch(owner, { status: 'done' });
  await owner.call('PATCH', path, { status: 'todo', version: stale }, 409);
  await patch(editor, { status: 'todo' });
  const reopened = await editor.call('GET', path);
  assert.equal(reopened.reviewFeedback, null);
  assert.deepEqual(reopened.history.filter(event => event.reviewFeedback).map(event => event.reviewFeedback.stage), ['approval', 'review']);
  await owner.call('POST', 'workspaces/' + workspaceId + '/remove-member', { userId: editorId });
  await editor.call('GET', path, undefined, 404);
});

test('an existing SQLite file gains default plans on tasks and projects without changing status or history', t => {
  const dir = mkdtempSync(join(tmpdir(), 'meteam-workflow-'));
  const file = join(dir, 'legacy.sqlite');
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
    rmdirSync(dir);
  });
  const old = openDatabase(file);
  const projectId = 'legacy-project', taskId = 'legacy-task';
  old.exec(`
    INSERT INTO users(id,name) VALUES('owner','เจ้าของ');
    INSERT INTO workspaces(id,name,type) VALUES('legacy-workspace','ที่มีอยู่','personal');
    INSERT INTO members(workspaceId,userId,role) VALUES('legacy-workspace','owner','owner');
    INSERT INTO projects(id,workspaceId,name,color) VALUES('legacy-project','legacy-workspace','เดิม','green');
    INSERT INTO tasks(id,workspaceId,projectId,creatorId,title,description,status,manualStatus,blocked,priority,startDate,dueDate,version)
      VALUES('legacy-task','legacy-workspace','legacy-project','owner','งานเดิม','','review','review',0,'normal','','',3);
    INSERT INTO history(id,taskId,authorId,body,createdAt) VALUES('legacy-event','legacy-task','owner','สร้างงาน','2026-01-01');
  `);
  for (const table of ['projects', 'tasks']) old.exec(`ALTER TABLE ${table} DROP COLUMN workflow; ALTER TABLE ${table} DROP COLUMN requiresTest;`);
  old.exec('DROP TABLE task_transitions');
  old.close();
  for (let pass = 0; pass < 2; pass++) {
    const db = openDatabase(file);
    assert.deepEqual({ ...db.prepare('SELECT workflow,requiresTest FROM projects WHERE id=?').get(projectId) }, { workflow: 'normal', requiresTest: 0 });
    assert.deepEqual({ ...db.prepare('SELECT workflow,requiresTest,status,version FROM tasks WHERE id=?').get(taskId) },
      { workflow: 'normal', requiresTest: 0, status: 'review', version: 3 });
    assert.equal(db.prepare('SELECT count(*) AS n FROM history WHERE taskId=?').get(taskId).n, 1);
    db.close();
  }
});
