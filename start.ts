import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { MongoServerSelectionError } from 'mongodb';
import { resolve } from 'node:path';
import next from 'next';
import { openMongo } from './server/mongo.ts';
import { deliveryOrigin } from './server/image-resource.ts';
import { makeApiHandler, redirectSignedInHome } from './server/main.ts';
import { processCollaborationMail } from './server/collaboration-invitations.ts';
import { taskShareMail } from './server/task-invitations.ts';
import { sessionToken } from './server/accounts.ts';
import { isMcpPath } from './server/mcp.ts';
import { publicProjectPage } from './shared/project-publication.ts';
import { initialWorkspaceScope, workspaceSnapshotHeader, workspaceSnapshotPath } from './shared/workspace-state.ts';

const root = import.meta.dirname;
const environmentFile = resolve(root,'.env');
if (existsSync(environmentFile)) process.loadEnvFile(environmentFile);
const hostname = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 20020);
const dev = process.argv.includes('--dev') || !existsSync(resolve(root,'.next/BUILD_ID'));
const store = await openMongo(process.env.DATABASE_URL).catch(error => {
  console.error(error instanceof MongoServerSelectionError
    ? 'เปิด MeTeam ไม่สำเร็จ: ติดต่อ MongoDB ไม่ได้ กรุณาตรวจการเชื่อมต่อฐานข้อมูล'
    : error.message);
  process.exit(1);
});
const app = next({dir:root, dev, hostname, port});
const render = app.getRequestHandler();
try {
  await app.prepare();
} catch (error) {
  await store.client.close();
  throw error;
}
const shutdown = new AbortController();
const getShareMail = () => taskShareMail(store);
const api = makeApiHandler(store,undefined,getShareMail,undefined,shutdown.signal);
const server = createServer((req,res) => {
  const path = req.url?.split('?',1)[0] ?? '';
  if (path.startsWith('/api/') || publicProjectPage.test(path) || isMcpPath(path)) return void api(req,res);
  void redirectSignedInHome(store,req,res).then(redirected => {
    if (redirected) return;
    const nonce = randomBytes(18).toString('base64');
    const policy = `default-src 'self'; script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: ${deliveryOrigin()}; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`;
    req.headers['content-security-policy'] = policy;
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    delete req.headers[workspaceSnapshotHeader];
    if (req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document' && path.startsWith('/workspace/') && sessionToken(req)) {
      const scope = initialWorkspaceScope(new URL(req.url ?? '/', 'http://localhost'));
      if (scope) req.headers[workspaceSnapshotHeader] = workspaceSnapshotPath(scope);
    }
    void render(req,res);
  });
});
server.on('upgrade', app.getUpgradeHandler());
server.listen(port, hostname, () => console.log(`MeTeam (Next.js) http://${hostname}:${port}`));
let processingMail = false;
const mailTimer = setInterval(async () => {
  if (processingMail) return;
  processingMail = true;
  try { await processCollaborationMail(store,getShareMail); }
  catch { console.error('MeTeam collaboration mail check failed'); }
  finally { processingMail = false; }
},15000);
mailTimer.unref();
function stop() {
  clearInterval(mailTimer);
  shutdown.abort();
  server.close(async () => { await store.client.close(); await app.close(); });
}
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
