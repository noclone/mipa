import http from 'node:http';

const TOKEN = 'fixture-token';
const CODE = 'fixture-code';
const TOOLS = [
  {
    name: 'echo',
    description: 'Echo a text.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
  { name: 'ping', description: 'Answer pong.', inputSchema: { type: 'object', properties: {} } },
];

const readBody = (request) =>
  new Promise((resolve) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => resolve(body));
  });

const sendJson = (response, status, value, headers = {}) => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
};

const rpcResult = (message) => {
  switch (message.method) {
    case 'initialize':
      return {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' },
      };
    case 'tools/list':
      return { tools: TOOLS };
    case 'ping':
      return {};
    default:
      return null;
  }
};

export const startFakeMcpOAuth = async () => {
  const requests = [];
  let origin = '';
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, origin);
    const body = await readBody(request);
    requests.push(`${request.method} ${url.pathname}`);
    if (
      url.pathname === '/.well-known/oauth-protected-resource' ||
      url.pathname === '/.well-known/oauth-protected-resource/mcp'
    ) {
      sendJson(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    } else if (url.pathname === '/.well-known/oauth-authorization-server') {
      sendJson(response, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    } else if (url.pathname === '/register' && request.method === 'POST') {
      const metadata = JSON.parse(body || '{}');
      sendJson(response, 201, {
        ...metadata,
        client_id: 'fixture-client',
        client_id_issued_at: Math.floor(Date.now() / 1000),
      });
    } else if (url.pathname === '/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', CODE);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      response.writeHead(302, { location: back.toString() });
      response.end();
    } else if (url.pathname === '/token' && request.method === 'POST') {
      const form = new URLSearchParams(body);
      if (form.get('code') !== CODE && form.get('grant_type') !== 'refresh_token') {
        sendJson(response, 400, { error: 'invalid_grant' });
        return;
      }
      sendJson(response, 200, {
        access_token: TOKEN,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'fixture-refresh',
      });
    } else if (url.pathname === '/mcp') {
      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        sendJson(
          response,
          401,
          { error: 'invalid_token' },
          { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
        );
        return;
      }
      if (request.method !== 'POST') {
        response.writeHead(405);
        response.end();
        return;
      }
      const message = JSON.parse(body);
      if (message.id === undefined) {
        response.writeHead(202);
        response.end();
        return;
      }
      const result = rpcResult(message);
      sendJson(
        response,
        200,
        result === null
          ? { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }
          : { jsonrpc: '2.0', id: message.id, result },
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return { url: `${origin}/mcp`, requests, toolCount: TOOLS.length, close: () => server.close() };
};
