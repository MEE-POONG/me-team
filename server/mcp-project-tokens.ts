import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { accessibleMcpProject } from './mcp-tools.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError, stringField } from './task-validation.ts';

const tokensCollection = 'mcp_project_tokens';
const tokenPrefix = 'meteam_mcp_';
const tokenPattern = /^meteam_mcp_[A-Za-z0-9_-]{43}$/;
const tokenLifetimeMs = 30 * 24 * 60 * 60 * 1000;

export type McpProjectBinding = { userId: string; projectId: string; workspaceId: string };
type ProjectToken = McpProjectBinding & { _id: string; resource: string; name: string; digest: string; createdAt: Date; expiresAt: Date };

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

async function requireProject(store: Store, userId: string, projectId: string) {
  const project = await accessibleMcpProject(store, userId, projectId);
  if (!project) throw new ApiError(404, 'ไม่พบโปรเจกต์ที่บัญชีนี้เชื่อมกับ AI ได้');
  return project;
}

function connectionDetails({ _id, name, createdAt, expiresAt }: Pick<ProjectToken, '_id' | 'name' | 'createdAt' | 'expiresAt'>) {
  return { id: _id, name, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
}

export async function listProjectMcpConnections(store: Store, userId: string, projectId: string, resource: string) {
  const project = await requireProject(store, userId, projectId);
  const connections = await rows(store, tokensCollection).find<ProjectToken>({
    userId, projectId, resource, workspaceId: project.workspaceId, expiresAt: { $gt: new Date() },
  }, { session: store.session, projection: { name: 1, createdAt: 1, expiresAt: 1 } }).sort({ createdAt: -1, _id: 1 }).toArray();
  return connections.map(connectionDetails);
}

export async function createProjectMcpConnection(store: Store, userId: string, projectId: string, resource: string, inputName: unknown) {
  const project = await requireProject(store, userId, projectId);
  const name = stringField(inputName, 'ชื่อการเชื่อมต่อ', 80, true);
  const options = { session: store.session };
  const tokens = rows(store, tokensCollection);
  const createdAt = new Date();
  // Serialize issuance with password changes, which revoke the account's project tokens.
  await rows(store, 'users').updateOne({ _id: userId }, { $inc: { mcpTokenIssueVersion: 1 } }, options);
  const active = await tokens.countDocuments({
    userId, projectId, resource, workspaceId: project.workspaceId, expiresAt: { $gt: createdAt },
  }, { ...options, limit: 20 });
  if (active >= 20) throw new ApiError(409, 'โปรเจกต์นี้มีโทเค็นของคุณครบ 20 รายการแล้ว กรุณาเพิกถอนรายการที่ไม่ใช้');
  const token = tokenPrefix + randomBytes(32).toString('base64url');
  const record: ProjectToken = {
    _id: randomUUID(), resource, name, digest: digest(token), userId, projectId, workspaceId: project.workspaceId,
    createdAt, expiresAt: new Date(createdAt.getTime() + tokenLifetimeMs),
  };
  await tokens.insertOne(record, options);
  return { connection: connectionDetails(record), token };
}

export async function revokeProjectMcpConnection(store: Store, userId: string, projectId: string, id: string) {
  await rows(store, tokensCollection).deleteOne({ _id: id, userId, projectId }, { session: store.session });
  return { ok: true };
}

export async function revokeAccountMcpConnections(store: Store, userId: string) {
  await rows(store, tokensCollection).deleteMany({ userId }, { session: store.session });
}

export async function readProjectMcpBinding(store: Store, token: string, resource: string) {
  if (!tokenPattern.test(token)) return null;
  return rows(store, tokensCollection).findOne<McpProjectBinding>({
    digest: digest(token), resource, expiresAt: { $gt: new Date() },
  }, { projection: { _id: 0, userId: 1, projectId: 1, workspaceId: 1 } });
}
