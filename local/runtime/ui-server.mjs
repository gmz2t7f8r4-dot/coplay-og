import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PROMPTS, DEFAULT_TRIGGER, normalizeSettings } from '../core/config.mjs';
import { buildWorldBook } from '../core/worldbook.mjs';
import { parseSenderBundle } from '../aru/wake-client.mjs';
import { publicConfig, updateSettings } from './config-store.mjs';

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

async function readJson(req, limit = 64 * 1024) {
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
    throw new Error('请求内容不是有效的 JSON');
  }
}

function hostAllowed(req) {
  try {
    const host = new URL('http://' + req.headers.host).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function lanUrls(config) {
  const urls = [];
  const token = encodeURIComponent(config.mcp.token);
  const add = (host) => {
    if (host.includes(':') && !host.startsWith('[')) host = '[' + host + ']';
    urls.push(`http://${host}:${config.mcp.port}/mcp?token=${token}`);
  };
  if (config.mcp.host === '0.0.0.0' || config.mcp.host === '::') {
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      // WSL / Hyper-V / Docker adapters are not reachable from a phone and
      // only make the list confusing. Keep them out of the suggested links.
      if (/vEthernet|WSL|Hyper-V|Docker|VMware|VirtualBox|Loopback|Tailscale|ZeroTier/i.test(name)) continue;
      for (const entry of entries || []) {
        if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) add(entry.address);
      }
    }
  } else if (!['127.0.0.1', 'localhost', '::1'].includes(config.mcp.host)) {
    add(config.mcp.host);
  }
  add('127.0.0.1');
  return [...new Set(urls)];
}

export function createUiServer({
  engine,
  chatStore,
  config,
  stateStore,
  configStore,
  publicDir,
  log = () => {},
  now = () => Date.now(),
}) {
  function stateSnapshot() {
    return {
      ok: true,
      now: new Date(now()).toISOString(),
      status: engine.status(),
      prompts: engine.settings.prompts,
      defaults: DEFAULT_PROMPTS,
      defaultTrigger: DEFAULT_TRIGGER,
      worldBook: buildWorldBook(engine.settings),
      trigger: engine.settings.trigger,
      chatRetentionDays: config.chatRetentionDays,
      messages: chatStore.list(now()),
      connection: {
        configured: Boolean(config.aruSenderBundle),
        invalid: Boolean(config.aruSenderInvalid),
      },
      mcp: {
        port: config.mcp.port,
        urls: lanUrls(config),
        authHeader: 'Bearer ' + config.mcp.token,
      },
      capture: config.capture,
    };
  }

  async function persist() {
    if (stateStore) await stateStore.save(engine.snapshot());
  }

  const server = createServer(async (req, res) => {
    try {
      if (!hostAllowed(req)) return json(res, 403, { ok: false, error: '这个窗口只接受本机访问。' });
      const url = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = await readFile(join(publicDir, 'index.html'));
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': html.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
        });
        return res.end(html);
      }
      if (req.method === 'GET' && url.pathname === '/style.css') {
        const css = await readFile(join(publicDir, 'style.css'));
        res.writeHead(200, {
          'content-type': 'text/css; charset=utf-8',
          'content-length': css.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        return res.end(css);
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, stateSnapshot());

      if (req.method === 'POST' && url.pathname === '/api/send') {
        const body = await readJson(req);
        const said = String(body?.text || '').trim();
        if (!said) return json(res, 400, { ok: false, error: '先写一句想对他说的话。' });
        const sent = await engine.sendUserMessage(said);
        if (!sent.ok) return json(res, 502, { ok: false, error: sent.error });
        await chatStore.add({ id: randomUUID(), role: 'player', text: said, at: new Date(now()).toISOString() }, now());
        await persist();
        return json(res, 200, {
          ok: true,
          queued: Boolean(sent.queued),
          announced: Boolean(sent.announced),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/manual') {
        const result = await engine.askToLook();
        await persist();
        return json(res, result.ok ? 200 : 409, result);
      }

      if (req.method === 'POST' && url.pathname === '/api/timeline/reset') {
        const result = await engine.markTimelineReset();
        await persist();
        return json(res, result.ok ? 200 : 409, result);
      }

      if (req.method === 'POST' && url.pathname === '/api/auto') {
        const body = await readJson(req);
        engine.setAutoEnabled(Boolean(body?.enabled));
        await persist();
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const body = await readJson(req);
        const next = updateSettings(config, {
          prompts: body?.prompts,
          trigger: body?.trigger,
        });
        Object.assign(config, next);
        if (body?.capture && typeof body.capture.windowTitle === 'string') {
          config.capture = { ...config.capture, windowTitle: body.capture.windowTitle.trim().slice(0, 120) };
        }
        if (body?.chatRetentionDays !== undefined) {
          const days = Number(body.chatRetentionDays);
          if (Number.isInteger(days) && days >= 1 && days <= 30) {
            config.chatRetentionDays = days;
            chatStore.retentionDays = days;
            chatStore.prune(now());
          }
        }
        engine.updateSettings(next);
        engine.settings = normalizeSettings(next);
        if (configStore) await configStore.save(config);
        await persist();
        await engine.evaluate();
        return json(res, 200, { ok: true, settings: publicConfig(config) });
      }

      if (req.method === 'POST' && url.pathname === '/api/connection') {
        const body = await readJson(req);
        let bundle;
        try { bundle = parseSenderBundle(body?.senderBundle); }
        catch { return json(res, 400, { ok: false, error: '发送凭据不完整或格式不对，请在 Aru 的 Host 触发器里重新复制。' }); }
        config.aruSenderBundle = bundle;
        delete config.aruSenderInvalid;
        if (configStore) await configStore.save(config);
        engine.retryAfter = 0;
        await engine.evaluate();
        await persist();
        log('Aru Host 发送凭据已在本机设置');
        return json(res, 200, { ok: true, configured: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/connection/clear') {
        config.aruSenderBundle = null;
        if (configStore) await configStore.save(config);
        return json(res, 200, { ok: true, configured: false });
      }

      if (req.method === 'POST' && url.pathname === '/api/chat/clear') {
        await chatStore.clear();
        return json(res, 200, { ok: true });
      }

      return json(res, 404, { ok: false, error: '没有这个页面。' });
    } catch (error) {
      log('电脑窗请求出错：' + String(error?.message || error));
      if (!res.headersSent) return json(res, 500, { ok: false, error: String(error?.message || '电脑窗出错了') });
      try { res.end(); } catch {}
    }
  });

  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.ui.port, config.ui.host, () => resolve({ host: config.ui.host, port: server.address().port }));
    }),
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}
