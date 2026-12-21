import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { buildDefaultInstructions, createMcpHandler, negotiatedProtocol, processMcpPayload } from './protocol.mjs';

function sameSecret(a, b) {
  const left = createHash('sha256').update(String(a || '')).digest();
  const right = createHash('sha256').update(String(b || '')).digest();
  return timingSafeEqual(left, right);
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readJson(req, limit = 128 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('JSON 格式无效');
  }
}

export function createCompanionMcpServer({ engine, callTool, token, host = '0.0.0.0', port = 8765, log = () => {} }) {
  if (!token) throw new Error('MCP 访问口令不能为空');
  const handleOne = createMcpHandler({ engine, callTool, instructions: buildDefaultInstructions(engine) });
  const contexts = { handleOne };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('ok');
      }
      if (url.pathname !== '/mcp') return json(res, 404, { error: 'not_found' });

      const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''))?.[1];
      if (!sameSecret(bearer || url.searchParams.get('token'), token)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="coplay-og"');
        return json(res, 401, { error: 'unauthorized' });
      }
      if (req.method === 'GET') return json(res, 405, { error: 'method_not_allowed' });
      if (req.method === 'DELETE') { res.writeHead(204); return res.end(); }
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

      let payload;
      try { payload = await readJson(req); } catch (error) { return json(res, 400, { error: error.message }); }
      const { responses, protocol } = await processMcpPayload(payload, contexts);
      res.setHeader('MCP-Protocol-Version', protocol);
      if (!responses || (Array.isArray(responses) && !responses.length)) { res.writeHead(202); return res.end(); }

      const accept = String(req.headers.accept || '');
      if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
        const data = 'event: message\ndata: ' + JSON.stringify(responses) + '\n\n';
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'content-length': Buffer.byteLength(data) });
        return res.end(data);
      }
      return json(res, 200, responses);
    } catch (error) {
      log('MCP 出错：' + String(error?.message || error));
      if (!res.headersSent) return json(res, 500, { error: 'internal_error' });
      try { res.end(); } catch {}
    }
  });

  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve({ host, port: server.address().port }));
    }),
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}
