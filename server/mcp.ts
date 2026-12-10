import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Store } from './mongo.ts';
import { projectReadScope, registerMcpTools } from './mcp-tools.ts';

const mcpPath = '/api/mcp';
const metadataPath = '/.well-known/oauth-protected-resource' + mcpPath;
const loopback = new Set(['localhost','127.0.0.1','[::1]']);
let remoteKeys: { url:string; resolve:ReturnType<typeof createRemoteJWKSet> } | undefined;

export type McpSubject = { issuer:string; sub:string; scopes:string[] };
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

function configuration() {
  const base = serviceUrl(process.env.APP_BASE_URL?.trim() ?? '',true);
  if (!base) return null;
  const isLocal = base.protocol === 'http:';
  const issuer = process.env.MCP_OAUTH_ISSUER?.trim() ?? '';
  const issuerUrl = serviceUrl(issuer,isLocal);
  const jwks = serviceUrl(process.env.MCP_OAUTH_JWKS_URL?.trim() ?? '',isLocal);
  if (!issuerUrl || issuerUrl.search || !jwks) return null;
  if (remoteKeys?.url !== jwks.href) {
    remoteKeys = {url:jwks.href,resolve:createRemoteJWKSet(jwks,{timeoutDuration:3000})};
  }
  return {
    host:base.host,origin:base.origin,issuer,keys:remoteKeys.resolve,
    resource:base.origin+mcpPath,metadata:base.origin+metadataPath,
  };
}

type Configuration = NonNullable<ReturnType<typeof configuration>>;

async function authenticate(req:IncomingMessage, config:Configuration):Promise<McpSubject | null> {
  const authorization = req.headers.authorization;
  const token = authorization && authorization.length <= 8192 ? /^Bearer ([\w.-]+)$/i.exec(authorization)?.[1] : null;
  if (!token) return null;
  try {
    const {payload} = await jwtVerify(token,config.keys,{
      issuer:config.issuer,audience:config.resource,algorithms:['RS256','PS256','ES256'],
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
  const config = configuration();
  res.setHeader('Cache-Control','no-store');
  if (!config) {
    sendJson(res,404,{error:'Not found'});
    return true;
  }
  const {host,origin,issuer,resource,metadata} = config;
  if (req.headers.host?.toLowerCase() !== host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)) {
    sendJson(res,403,{error:'Forbidden'});
    return true;
  }
  if (path === metadataPath) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res,200,{resource,authorization_servers:[issuer],scopes_supported:[projectReadScope],bearer_methods_supported:['header']});
    } else {
      res.setHeader('Allow','GET, HEAD');
      sendJson(res,405,{error:'Method not allowed'});
    }
    return true;
  }
  throttle?.(req,mcpPath,1200);
  const subject = await authenticate(req,config);
  const challenge = `Bearer resource_metadata="${metadata}", scope="${projectReadScope}"`;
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
  throttle?.(req,`${mcpPath}/${subject.sub}`,300);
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
