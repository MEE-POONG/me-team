import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Store } from './mongo.ts';
import { projectReadScope, registerMcpTools } from './mcp-tools.ts';
import { readProjectMcpBinding, type McpProjectBinding } from './mcp-project-tokens.ts';

const mcpPath = '/api/mcp';
const metadataPath = '/.well-known/oauth-protected-resource' + mcpPath;
const loopback = new Set(['localhost','127.0.0.1','[::1]']);
let remoteKeys: { url:string; resolve:ReturnType<typeof createRemoteJWKSet> } | undefined;

type OAuthSubject = { issuer:string; sub:string; scopes:string[] };
export type McpSubject = OAuthSubject | { binding:McpProjectBinding; scopes:string[] };
type Throttle = (req:IncomingMessage, path:string, limit:number) => void;

export function isMcpPath(pathname:string) {
  return pathname === mcpPath || pathname === metadataPath;
}

function serviceUrl(value:string, allowLoopback:boolean) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.hash) return null;
  if (url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:' && loopback.has(url.hostname))) return url;
  return null;
}

function oauthConfiguration(base:URL) {
  const isLocal = base.protocol === 'http:';
  const issuer = process.env.MCP_OAUTH_ISSUER?.trim() ?? '';
  const issuerUrl = serviceUrl(issuer,isLocal);
  const jwks = serviceUrl(process.env.MCP_OAUTH_JWKS_URL?.trim() ?? '',isLocal);
  if (!issuerUrl || issuerUrl.search || !jwks) return null;
  if (remoteKeys?.url !== jwks.href) {
    remoteKeys = {url:jwks.href,resolve:createRemoteJWKSet(jwks,{timeoutDuration:3000})};
  }
  return {issuer,keys:remoteKeys.resolve};
}

function publicBase() {
  return serviceUrl(process.env.APP_BASE_URL?.trim() ?? '',true);
}

export function mcpProjectTokenEndpoint() {
  const base = publicBase();
  return base && process.env.MCP_PROJECT_TOKENS_ENABLED === 'true' ? base.origin+mcpPath : null;
}

type OAuthConfiguration = NonNullable<ReturnType<typeof oauthConfiguration>>;

async function authenticateOAuth(token:string, config:OAuthConfiguration, resource:string):Promise<OAuthSubject | null> {
  try {
    const {payload} = await jwtVerify(token,config.keys,{
      issuer:config.issuer,audience:resource,algorithms:['RS256','PS256','ES256'],
      typ:'at+jwt',requiredClaims:['exp','sub'],
    });
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 255) return null;
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    return {issuer:config.issuer,sub:payload.sub,scopes};
  } catch {
    return null;
  }
}

function sendJson(res:ServerResponse,status:number,data:unknown) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}

export async function handleMcp(
  store:Store, req:IncomingMessage, res:ServerResponse, path:string, throttle?:Throttle,
):Promise<boolean> {
  if (!isMcpPath(path)) return false;
  const base = publicBase();
  const oauth = base && oauthConfiguration(base);
  const projectTokens = process.env.MCP_PROJECT_TOKENS_ENABLED === 'true';
  res.setHeader('Cache-Control','no-store');
  if (!base || (path === metadataPath ? !oauth : !oauth && !projectTokens)) {
    sendJson(res,404,{error:'Not found'});
    return true;
  }
  const {host,origin} = base;
  const resource = origin+mcpPath;
  const metadata = origin+metadataPath;
  if (req.headers.host?.toLowerCase() !== host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)) {
    sendJson(res,403,{error:'Forbidden'});
    return true;
  }
  if (path === metadataPath) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res,200,{resource,authorization_servers:[oauth.issuer],scopes_supported:[projectReadScope],bearer_methods_supported:['header']});
    } else {
      res.setHeader('Allow','GET, HEAD');
      sendJson(res,405,{error:'Method not allowed'});
    }
    return true;
  }
  throttle?.(req,mcpPath,1200);
  const authorization = req.headers.authorization;
  const token = authorization && authorization.length <= 8192 ? /^Bearer ([\w.-]+)$/i.exec(authorization)?.[1] : null;
  let subject:McpSubject | null = null;
  if (token && projectTokens) {
    const binding = await readProjectMcpBinding(store,token,resource);
    if (binding) subject = {binding,scopes:[projectReadScope]};
  }
  if (token && !subject && oauth) subject = await authenticateOAuth(token,oauth,resource);
  const challenge = oauth ? `Bearer resource_metadata="${metadata}", scope="${projectReadScope}"` : 'Bearer realm="MeTeam MCP"';
  if (!subject) {
    res.setHeader('WWW-Authenticate',challenge + (req.headers.authorization ? ', error="invalid_token"' : ''));
    sendJson(res,401,{error:'Unauthorized'});
    return true;
  }
  if (!subject.scopes.includes(projectReadScope)) {
    res.setHeader('WWW-Authenticate',challenge + ', error="insufficient_scope"');
    sendJson(res,403,{error:'Insufficient scope'});
    return true;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow','POST');
    sendJson(res,405,{error:'Method not allowed'});
    return true;
  }
  const caller = 'binding' in subject ? `account/${subject.binding.userId}` : `oauth/${subject.sub}`;
  throttle?.(req,`${mcpPath}/${caller}`,300);
  const server = new McpServer({name:'MeTeam',version:'0.1.0'});
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator:undefined,enableJsonResponse:true,maxRequestBodySize:65536,
  });
  try {
    registerMcpTools(server,{store,subject});
    await server.connect(transport);
    await transport.handleRequest(req,res);
  } finally {
    await server.close();
  }
  return true;
}
