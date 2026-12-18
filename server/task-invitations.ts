import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { workspacePath } from '../shared/routes.ts';
import { normalizeUsername } from '../shared/account.ts';
import { currentUser, digest, emailAddress, maskedEmail } from './accounts.ts';
import { emailPresentation } from './email-presentation.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { appMail } from './recovery-mail.ts';
import { ApiError, choice, noAccess } from './task-validation.ts';
import { shareWorkspaceTypes } from './task-shares.ts';

type Actor = { id: string; email: string; demo: boolean };
export type TaskShareMail = {
  base: URL;
  send: (email: string, link: string, kind?: 'task' | 'project' | 'team') => Promise<void>;
  sendJoined?: (email: string, link: string, kind: 'task' | 'project' | 'team', title?: string) => Promise<void>;
};
export const inviteLifetime = 7 * 86400000;
export const invalidInvite = () => new ApiError(400, 'ลิงก์เชิญใช้ไม่ได้หรือหมดอายุแล้ว');

export function taskShareMail(store?:Store): TaskShareMail | null {
  const mail = appMail();
  if (!mail) return null;
  return {
    base: mail.base, async send(email, link, kind) {
      const scope = kind === 'project' ? 'โปรเจกต์' : kind === 'team' ? 'ทีม' : 'งาน';
      const title = kind === 'team' ? 'คำเชิญเข้าร่วมทีมใน MeTeam' : `คำเชิญเข้าถึง${scope}ใน MeTeam`;
      const instruction = 'เปิดคำเชิญแล้วเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ';
      const note = `เปิดลิงก์ภายใน ${inviteLifetime / 86_400_000} วัน`;
      const footer = 'หากไม่รู้จักคำเชิญนี้ สามารถละเว้นอีเมลฉบับนี้ได้';
      return mail.send(email,title,`${title}\n\n${instruction}\n\n${link}\n\n${note}\n${footer}`,
        await emailPresentation(store,{title,instruction,note,footer,action:{label:'เปิดคำเชิญ',url:link}}));
    },
    async sendJoined(email, link, kind, title) {
      const scope = kind === 'project' ? 'โปรเจกต์' : kind === 'team' ? 'ทีม' : 'งาน';
      const heading = `เข้าร่วม${scope}เรียบร้อยแล้ว`;
      const instruction = `คุณเข้าร่วม${scope}${title ? ` “${title}”` : ''} ใน MeTeam แล้ว`;
      return mail.send(email,`ยืนยันการเข้าร่วม${scope}ใน MeTeam`,`${instruction}\n\n${link}`,
        await emailPresentation(store,{title:heading,instruction,action:{label:`เปิด${scope}`,url:link}}));
    },
  };
}

async function shareableTask(store: Store, taskId: string) {
  const options = { session: store.session };
  const task = await rows(store, 'tasks').findOne({ _id: taskId, deletedBatch: null }, options);
  if (!task || task.workAccessRootId) return null;
  const workspace = await rows(store, 'workspaces').findOne({ _id: task.workspaceId, type: { $in: shareWorkspaceTypes } }, options);
  return workspace ? task : null;
}

async function lockWorkspace(store: Store, workspaceId: string) {
  await rows(store, 'workspaces').updateOne({ _id: workspaceId }, { $inc: { mutationVersion: 1 } }, { session: store.session });
}

async function requireLegacyShareRole(store: Store, workspaceId: string, role: 'view' | 'edit') {
  if (role === 'edit' && await rows(store, 'workspaces').findOne({ _id: workspaceId, type: 'group' },
    { session: store.session, projection: { _id: 1 } })) {
    throw new ApiError(409, 'ใช้คำเชิญร่วมงานเพื่อขอให้ผู้รับตอบรับสิทธิ์ช่วยแก้ไข');
  }
}

async function requireShareManager(store: Store, actor: Actor, taskId: string, write = false) {
  if (actor.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแชร์งาน');
  const task = await shareableTask(store, taskId);
  if (!task) throw noAccess();
  const member = await rows(store, 'members').findOne({ workspaceId: task.workspaceId, userId: actor.id }, { session: store.session });
  if (!member) throw noAccess();
  if (!['owner', 'manager'].includes(member.role)) throw new ApiError(403, 'เฉพาะเจ้าของพื้นที่หรือผู้จัดการเท่านั้นที่แชร์งานได้');
  if (write) await lockWorkspace(store, task.workspaceId);
  return task;
}

export async function findTaskInviteRecipients(store: Store, actor: Actor, taskId: string, input: string | null) {
  const task = await requireShareManager(store, actor, taskId);
  return findInviteRecipients(store, actor.id, task.workspaceId, input, 'task_shares', { taskId: task._id });
}

export async function findInviteRecipients(store: Store, actorId: string, workspaceId: string, input: string | null,
  shares: 'task_shares' | 'project_shares', scope: { taskId: string } | { projectId: string }) {
  const query = input?.trim();
  const prefix = query?.replace(/^@/, '').toLowerCase();
  if (!prefix || prefix.length > 254) return { recipients: [] };
  const pattern = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const alternatives = query.startsWith('@') ? [{ username: pattern }] : [{ email: pattern }, { username: pattern }];
  const eligible = await inviteRecipientFilter(store, actorId, workspaceId, shares, scope);
  const users = await rows(store, 'users').find({ ...eligible, $or: alternatives }, {
    session: store.session, projection: { _id: 0, id: 1, name: 1, username: 1, email: 1, 'image.resourceId': 1 },
  }).limit(8).toArray();
  return {
    recipients: users.map(user => ({
      id: user.id, name: user.name, username: user.username, emailHint: maskedEmail(user.email), hasImage: shares === 'task_shares' && !!user.image?.resourceId,
    }))
  };
}

async function inviteRecipientFilter(store: Store, actorId: string, workspaceId: string,
  shares: 'task_shares' | 'project_shares', scope: { taskId: string } | { projectId: string }) {
  const options = { session: store.session };
  const members = await rows(store, 'members').find({ workspaceId }, { ...options, projection: { userId: 1 } }).toArray();
  const invited = await rows(store, shares).find({ ...scope, $or: [{ userId: { $exists: true } }, { expiresAt: { $gt: Date.now() } }] },
    { ...options, projection: { userId: 1, targetUserId: 1, email: 1 } }).toArray();
  const excluded = [actorId, ...members.map(member => member.userId), ...invited.flatMap(invite => [invite.userId, invite.targetUserId].filter(Boolean))];
  return {
    id: { $nin: excluded }, demo: { $nin: [1, true] }, email: { $type: 'string', $nin: invited.map(invite => invite.email) },
  } as const;
}

export async function taskInviteRecipientImage(store: Store, actor: Actor, taskId: string, recipientId: string) {
  const task = await requireShareManager(store, actor, taskId);
  const eligible = await inviteRecipientFilter(store, actor.id, task.workspaceId, 'task_shares', { taskId: task._id });
  const user = await rows(store, 'users').findOne({ ...eligible, _id: recipientId }, {
    session: store.session, projection: { image: 1 },
  });
  return user?.image;
}

export async function listTaskShares(store: Store, actor: Actor, taskId: string) {
  await requireShareManager(store, actor, taskId);
  const entries = await rows(store, 'task_shares').find({ taskId }, {
    session: store.session,
    projection: { email: 1, recipientLabel: 1, role: 1, userId: 1, expiresAt: 1 }, sort: { email: 1 }
  }).toArray();
  const codes = await rows(store, 'task_invite_codes').find({ taskId, expiresAt: { $gt: new Date() } }, {
    session: store.session,
    projection: { role: 1, expiresAt: 1 }, sort: { expiresAt: 1 }
  }).toArray();
  return {
    shares: entries.map(entry => ({
      id: entry._id, email: entry.recipientLabel ? maskedEmail(entry.email) : entry.email,
      ...(entry.recipientLabel ? { recipientLabel: entry.recipientLabel } : {}),
      role: entry.role, status: entry.userId ? 'accepted' : 'pending',
      ...(entry.expiresAt ? { expiresAt: new Date(entry.expiresAt).toISOString() } : {}),
    })), ...(codes.length ? { codes: codes.map(code => ({ id: code._id, role: code.role, expiresAt: code.expiresAt.toISOString() })) } : {})
  };
}

export async function inviteToTask(store: Store, req: IncomingMessage, taskId: string, input: { email?: unknown; identifier?: unknown; recipientId?: unknown; role?: unknown; delivery?: unknown }, getMail: () => TaskShareMail | null) {
  const delivery = choice(input.delivery ?? 'link', ['link', 'email', 'account', 'code'] as const);
  const role = choice(input.role, ['view', 'edit'] as const);
  const token = randomBytes(32).toString('hex');
  const tokenDigest = digest(token);
  if (delivery === 'code') {
    const code = 'MT-' + token.slice(0, 32).toUpperCase();
    const codeId = randomUUID();
    await atomic(store, async tx => {
      const actor = await currentUser(tx, req);
      if (!actor) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
      const task = await requireShareManager(tx, actor, taskId, true);
      await requireLegacyShareRole(tx, task.workspaceId, role);
      await rows(tx, 'task_invite_codes').insertOne({
        _id: codeId, taskId, workspaceId: task.workspaceId, createdBy: actor.id,
        role, tokenDigest: digest(code), expiresAt: new Date(Date.now() + inviteLifetime)
      }, { session: tx.session });
    });
    return { ok: true, code, codeId };
  }
  const { email, mail } = await atomic(store, async tx => {
    const actor = await currentUser(tx, req);
    if (!actor) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
    const task = await requireShareManager(tx, actor, taskId, true);
    await requireLegacyShareRole(tx, task.workspaceId, role);
    const identifier = input.identifier ?? input.email;
    const requestedEmail = emailAddress(identifier);
    const username = delivery === 'account' && typeof identifier === 'string' ? normalizeUsername(identifier.trim().replace(/^@/, '')) : null;
    const recipientId = delivery === 'account' && typeof input.recipientId === 'string' && input.recipientId.length <= 100 ? input.recipientId : null;
    if (!recipientId && !requestedEmail && !username) throw new ApiError(400, delivery === 'account' ? 'กรุณาระบุอีเมลหรือชื่อผู้ใช้ที่ถูกต้อง' : 'รูปแบบอีเมลไม่ถูกต้อง');
    const mail = delivery === 'email' ? getMail() : null;
    if (delivery === 'email' && !mail) throw new ApiError(503, 'ระบบส่งอีเมลยังไม่พร้อมใช้งาน คุณสามารถสร้างลิงก์เชิญให้ผู้ที่มีบัญชี MeTeam แล้ว');
    const shares = rows(tx, 'task_shares');
    const options = { session: tx.session };
    const recipient = delivery !== 'email' ? await rows(tx, 'users').findOne({
      ...(recipientId ? { id: recipientId } : requestedEmail ? { email: requestedEmail } : { username }), demo: { $nin: [1, true] },
    }, { ...options, projection: { id: 1, email: 1, name: 1, username: 1 }, ...(requestedEmail && !recipientId ? { collation: { locale: 'en', strength: 2 } } : {}) }) : null;
    if (delivery === 'link' && !recipient) throw new ApiError(400, 'การคัดลอกลิงก์เชิญต้องใช้อีเมลของผู้ที่มีบัญชี MeTeam แล้ว');
    if (delivery === 'account' && !recipient) throw new ApiError(404, 'ไม่พบบัญชี MeTeam ที่ระบุ');
    const email = emailAddress(recipient?.email) ?? requestedEmail;
    if (!email) throw new ApiError(400, 'บัญชีที่ระบุไม่มีอีเมล');
    if (email === emailAddress(actor.email) || recipient?.id === actor.id) throw new ApiError(400, 'บัญชีของคุณมีสิทธิ์เข้าถึงงานนี้แล้ว');
    if (recipient && await rows(tx, 'members').findOne({ workspaceId: task.workspaceId, userId: recipient.id }, options)) {
      throw new ApiError(400, 'บัญชีนี้มีสิทธิ์เข้าถึงงานผ่านพื้นที่ทำงานอยู่แล้ว');
    }
    const existing = await shares.findOne({ taskId, email }, options);
    if (existing?.userId) throw new ApiError(409, 'อีเมลนี้มีสิทธิ์เข้าถึงแล้ว คุณเปลี่ยนสิทธิ์ได้จากรายชื่อผู้รับเชิญ');
    const now = Date.now();
    if (existing?.expiresAt > now) throw new ApiError(409, 'อีเมลนี้มีคำเชิญที่ยังใช้ได้');
    const id = existing?._id ?? randomUUID();
    const invitation = {
      _id: id, taskId, workspaceId: task.workspaceId, email, role, createdBy: actor.id, expiresAt: now + inviteLifetime,
      ...(delivery === 'account' ? { inApp: true } : { tokenDigest }),
      ...(recipient && (recipientId || username) ? { recipientLabel: recipient.name || recipient.username || maskedEmail(email) } : {}),
      ...(recipient ? { targetUserId: recipient.id } : {})
    };
    await shares.replaceOne({ _id: id }, invitation, { ...options, upsert: true });
    return { email, mail };
  });

  if (delivery === 'account') return { ok: true };
  const fragment = 'task-invite=' + token;
  if (!mail) return { ok: true, link: `${workspacePath}#${fragment}` };
  const link = new URL(workspacePath, mail.base);
  link.hash = fragment;
  try {
    await mail.send(email, link.href);
  } catch {
    await rows(store, 'task_shares').deleteOne({ tokenDigest }).catch(() => console.error('MeTeam task invitation cleanup failed'));
    throw new ApiError(502, 'ส่งคำเชิญทางอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง');
  }
  return { ok: true };
}

export async function updateTaskShare(store: Store, actor: Actor, taskId: string, shareId: string, input: { role?: unknown }) {
  const task = await requireShareManager(store, actor, taskId, true);
  const role = choice(input.role, ['view', 'edit'] as const);
  await requireLegacyShareRole(store, task.workspaceId, role);
  const { matchedCount } = await rows(store, 'task_shares').updateOne({ _id: shareId, taskId }, { $set: { role } }, { session: store.session });
  if (!matchedCount) throw noAccess();
  return { ok: true };
}

export async function revokeTaskShare(store: Store, actor: Actor, taskId: string, shareId: string) {
  await requireShareManager(store, actor, taskId, true);
  const { deletedCount } = await rows(store, 'task_shares').deleteOne({ _id: shareId, taskId }, { session: store.session });
  if (!deletedCount) throw noAccess();
  return { ok: true };
}

export async function listAccountTaskInvites(store: Store, userId: string) {
  const options = { session: store.session };
  const invites = await rows(store, 'task_shares').find({
    targetUserId: userId, inApp: true, expiresAt: { $gt: Date.now() }, userId: { $exists: false },
  }, { ...options, projection: { taskId: 1, role: 1, workspaceId: 1 }, sort: { expiresAt: 1 } }).toArray();
  if (!invites.length) return [];
  const workspaces = await rows(store, 'workspaces').find({
    _id: { $in: invites.map(invite => invite.workspaceId) }, type: { $in: shareWorkspaceTypes },
  }, { ...options, projection: { _id: 1 } }).toArray();
  const tasks = await rows(store, 'tasks').find({
    _id: { $in: invites.map(invite => invite.taskId) }, workspaceId: { $in: workspaces.map(workspace => workspace._id) }, deletedBatch: null, workAccessRootId: { $exists: false },
  }, { ...options, projection: { title: 1, workspaceId: 1 } }).toArray();
  const byId = new Map(tasks.map(task => [task._id, task]));
  return invites.flatMap(invite => {
    const task = byId.get(invite.taskId);
    return task?.workspaceId === invite.workspaceId ? [{ id: invite._id, title: task.title, role: invite.role }] : [];
  });
}

export async function revokeTaskInviteCode(store: Store, actor: Actor, taskId: string, id: string) {
  await requireShareManager(store, actor, taskId, true);
  const result = await rows(store, 'task_invite_codes').deleteOne({ _id: id, taskId }, { session: store.session });
  if (!result.deletedCount) throw noAccess();
  return { ok: true };
}

export async function redeemTaskInviteCode(store: Store, actor: Actor, code: string) {
  const email = emailAddress(actor.email);
  if (actor.demo || !email) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  if (!/^MT-[A-F0-9]{32}$/.test(code)) throw invalidInvite();
  const options = { session: store.session };
  const codes = rows(store, 'task_invite_codes');
  const invite = await codes.findOne({ tokenDigest: digest(code), expiresAt: { $gt: new Date() } }, options);
  if (!invite) throw invalidInvite();
  const task = await shareableTask(store, invite.taskId);
  if (!task || task.workspaceId !== invite.workspaceId) throw invalidInvite();
  await lockWorkspace(store, task.workspaceId);
  const members = rows(store, 'members');
  if (!await members.findOne({ workspaceId: task.workspaceId, userId: invite.createdBy, role: { $in: ['owner', 'manager'] } }, options)) throw invalidInvite();
  if (await members.findOne({ workspaceId: task.workspaceId, userId: actor.id }, options)) {
    throw new ApiError(409, 'บัญชีนี้มีสิทธิ์เข้าถึงงานผ่านพื้นที่ทำงานอยู่แล้ว');
  }
  const shares = rows(store, 'task_shares');
  const existing = await shares.findOne({ taskId: task.id, email }, options);
  if (existing?.userId) throw new ApiError(409, 'บัญชีนี้มีสิทธิ์เข้าถึงงานอยู่แล้ว');
  const removed = await codes.deleteOne({ _id: invite._id }, options);
  if (!removed.deletedCount) throw invalidInvite();
  await shares.replaceOne({ _id: existing?._id ?? randomUUID() }, {
    taskId: task.id, workspaceId: task.workspaceId, email, role: invite.role, userId: actor.id,
    ...(existing?.recipientLabel ? { recipientLabel: existing.recipientLabel } : {}),
  }, { ...options, upsert: true });
  return { taskId: task.id };
}

export async function acceptTaskInvite(store: Store, actor: Actor, token: unknown, inviteId?: unknown) {
  if (actor.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  let invitation;
  if (typeof inviteId === 'string' && /^[a-f0-9-]{36}$/.test(inviteId)) {
    invitation = { _id: inviteId, targetUserId: actor.id, inApp: true };
  } else if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) {
    invitation = { tokenDigest: digest(token) };
  } else throw invalidInvite();
  const shares = rows(store, 'task_shares');
  const options = { session: store.session };
  const invite = await shares.findOne({ ...invitation, expiresAt: { $gt: Date.now() } }, options);
  if (!invite) throw invalidInvite();
  if (invite.email !== emailAddress(actor.email) || (invite.targetUserId && invite.targetUserId !== actor.id)) {
    throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  }
  const task = await shareableTask(store, invite.taskId);
  if (!task || task.workspaceId !== invite.workspaceId) throw invalidInvite();
  await lockWorkspace(store, task.workspaceId);
  if (invite.createdBy && !await rows(store, 'members').findOne({
    workspaceId: task.workspaceId, userId: invite.createdBy,
    role: { $in: ['owner', 'manager'] }
  }, options)) throw invalidInvite();
  const member = await rows(store, 'members').findOne({ workspaceId: task.workspaceId, userId: actor.id }, options);
  if (!member) await shares.updateOne({ _id: invite._id }, { $set: { userId: actor.id }, $unset: { tokenDigest: '', expiresAt: '', targetUserId: '', inApp: '' } }, options);
  else await shares.deleteOne({ _id: invite._id }, options);
  return { taskId: task.id };
}
