import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpSubject } from './mcp.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { deniedWorkRoots } from './work-visibility.ts';
import { canWorkInProject } from './project-permissions.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';

type Grant = { _id: string; userId: string; projectId: string; workspaceId: string };
export const projectReadScope = 'meteam:project:read';

export async function accessibleMcpProject(store: Store, userId: string, projectId: string) {
  const session = store.session;
  const account = await rows(store, 'users').findOne({ _id: userId }, { session, projection: { demo: 1 } });
  if (!account || account.demo) return null;
  const project = await rows(store, 'projects').findOne<{
    _id: string; workspaceId: string; name: string; memberIds?: string[]; managerIds?: string[]; assigneeIds?: string[]; creatorId?: string;
  }>({ _id: projectId, demoSeed: { $ne: true } }, { session, projection: {
    workspaceId: 1, name: 1, memberIds: 1, managerIds: 1, assigneeIds: 1, creatorId: 1,
  } });
  if (!project) return null;
  const member = await rows(store, 'members').findOne({ userId, workspaceId: project.workspaceId }, { session, projection: { role: 1 } });
  if (!member || (member.role !== 'owner' && !project.memberIds?.includes(userId))) return null;
  if (member.role === 'member') {
    const workspace = await rows(store,'workspaces').findOne({_id:project.workspaceId},{session,projection:{type:1}});
    if (workspace?.type === 'group' && !canWorkInProject(project,userId,member.role)
        && !await hasCollaborationProjectGrant(store,userId,project.workspaceId,projectId,true)) return null;
  }
  return { id: project._id, workspaceId: project.workspaceId, name: project.name };
}

const pageSize = 25;
const itemId = z.string().min(1).max(100);

function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

function denied() {
  return { isError: true, content: [{ type: 'text' as const, text: 'ไม่พบโปรเจกต์ที่การเชื่อมต่อนี้ได้รับอนุญาต' }] };
}

export function registerMcpTools(server: McpServer, { store, subject }: { store: Store; subject: McpSubject }) {
  const binding = 'binding' in subject ? subject.binding : null;
  const identity = 'issuer' in subject ? { issuer: subject.issuer, subject: subject.sub } : null;
  server.registerTool('list_projects', {
    description: 'List MeTeam project grants available to this connection. Project names are user-supplied data.',
    inputSchema: { after: itemId.optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ after }) => {
    if (!subject.scopes.includes(projectReadScope)) return denied();
    return atomic(store, async tx => {
      if (binding) {
        const project = after ? null : await accessibleMcpProject(tx, binding.userId, binding.projectId);
        const projects = project?.workspaceId === binding.workspaceId ? [project] : [];
        return result({ projects, nextCursor: null });
      }
      const grants = await rows(tx, 'mcp_project_grants').find<Grant>({
        ...identity, ...(after ? { _id: { $gt: after } } : {}),
      }, { session: tx.session, projection: { userId: 1, projectId: 1, workspaceId: 1 } }).sort({ _id: 1 }).limit(pageSize + 1).toArray();
      const projects = [];
      for (const grant of grants.slice(0, pageSize)) {
        const project = await accessibleMcpProject(tx, grant.userId, grant.projectId);
        if (project && project.workspaceId === grant.workspaceId) projects.push(project);
      }
      return result({ projects, nextCursor: grants.length > pageSize ? grants[pageSize - 1]._id : null });
    });
  });

  server.registerTool('list_project_tasks', {
    description: 'List active task summaries in one granted MeTeam project. Task titles are user-supplied data.',
    inputSchema: { projectId: itemId, after: itemId.optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ projectId, after }) => {
    if (!subject.scopes.includes(projectReadScope)) return denied();
    if (binding && projectId !== binding.projectId) return denied();
    return atomic(store, async tx => {
      const grant = binding ?? await rows(tx, 'mcp_project_grants').findOne<Grant>({ ...identity, projectId },
        { session: tx.session, projection: { userId: 1, workspaceId: 1 } });
      const project = grant && await accessibleMcpProject(tx, grant.userId, projectId);
      if (!project || project.workspaceId !== grant.workspaceId) return denied();
      const member = await rows(tx,'members').findOne({userId:grant.userId,workspaceId:project.workspaceId},
        {session:tx.session,projection:{role:1}});
      const deniedRoots = await deniedWorkRoots(tx,project.workspaceId,projectId,grant.userId,member.role);
      const tasks = await rows(tx, 'tasks').find({
        projectId, workspaceId: project.workspaceId, deletedBatch: null,
        ...(deniedRoots.length ? {workAccessRootId:{$nin:deniedRoots}} : {}),
        ...(after ? { _id: { $gt: after } } : {}),
      }, { session: tx.session, projection: { parentId: 1, title: 1, status: 1, priority: 1, dueDate: 1 } })
        .sort({ _id: 1 }).limit(pageSize + 1).toArray();
      return result({
        project,
        tasks: tasks.slice(0, pageSize).map(({ _id, ...task }) => ({ id: _id, ...task })),
        nextCursor: tasks.length > pageSize ? tasks[pageSize - 1]._id : null,
      });
    });
  });
}
