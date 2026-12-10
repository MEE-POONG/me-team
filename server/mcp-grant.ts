import { randomUUID } from 'node:crypto';
import { accessibleMcpProject } from './mcp-tools.ts';
import { atomic, connectMongo, ensureMcpGrantIndexes, rows } from './mongo.ts';
import { idField } from './task-validation.ts';

async function main() {
  const [operation, subject, ...args] = process.argv.slice(2);
  const issuer = process.env.MCP_OAUTH_ISSUER?.trim();
  if (!issuer || !subject?.trim() || subject.length > 255) throw new Error('Specify MCP_OAUTH_ISSUER and the OAuth subject.');
  const grant = operation === 'grant' && args.length === 2;
  const revoke = operation === 'revoke' && args.length === 1;
  if (!grant && !revoke) throw new Error('Usage: mcp-grant.ts grant <subject> <userId> <projectId> or revoke <subject> <projectId>');
  const projectId = idField(args.at(-1));
  const store = await connectMongo(process.env.DATABASE_URL ?? '');
  try {
    const key = { issuer, subject, projectId };
    if (revoke) {
      await rows(store, 'mcp_project_grants').deleteOne(key);
      console.log('MCP project grant revoked.');
      return;
    }
    const userId = idField(args[0]);
    await ensureMcpGrantIndexes(store);
    await atomic(store, async tx => {
      const project = await accessibleMcpProject(tx, userId, projectId);
      if (!project) throw new Error('The MeTeam account has no project membership or workspace ownership.');
      await rows(tx, 'mcp_project_grants').updateOne(key, {
        $set: { userId, workspaceId: project.workspaceId },
        $setOnInsert: { _id: randomUUID(), createdAt: new Date().toISOString() },
      }, { session: tx.session, upsert: true });
    });
    console.log('MCP project grant saved.');
  } finally {
    await store.client.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'MCP project grant operation failed.');
  process.exitCode = 1;
});
