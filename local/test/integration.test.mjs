import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const APP = join(ROOT, 'local', 'app.mjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const server = createNetServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function until(check, ms = 8000, label = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('timed out waiting for ' + label);
}

const temp = await mkdtemp(join(tmpdir(), 'coplay-og-test-'));
const eventFile = join(temp, 'game-events.jsonl');
const key = randomBytes(32);
const wakeCalls = [];
const wakeServer = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  wakeCalls.push(JSON.parse(raw));
  res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
});
await new Promise(resolve => wakeServer.listen(0, '127.0.0.1', resolve));
const wakePort = wakeServer.address().port;
const mcpPort = await freePort();
const uiPort = await freePort();
const token = randomBytes(16).toString('hex');
const promptAuto = '（测试：游戏更新）';
const promptManual = '（测试：游戏中叫你）';
const chatPrefix = '（测试：电脑窗）：';

await writeFile(join(temp, 'config.local.json'), JSON.stringify({
  mcp: { host: '127.0.0.1', port: mcpPort, token },
  ui: { host: '127.0.0.1', port: uiPort },
  prompts: { auto: promptAuto, manual: promptManual, chatPrefix },
  trigger: { lines: 2, characters: 9999, quietMs: 200, cooldownMs: 0 },
  replyTimeoutMs: 30_000,
  chatRetentionDays: 3,
  aruSenderBundle: {
    schema: 'aru.wake-bridge.sender-bundle.v2', triggerId: 'test-trigger',
    submitURL: `http://127.0.0.1:${wakePort}/wake`, submitToken: 'fake-submit-token',
    encryptionKey: key.toString('base64'),
  },
  capture: { windowTitle: 'TEST WINDOW' },
}), 'utf8');

const child = spawn(process.execPath, [APP], {
  cwd: ROOT,
  env: { ...process.env, COPLAY_OG_STATE: temp, COPLAY_OG_EVENTS: eventFile },
  stdio: 'ignore', windowsHide: true,
});
const ui = `http://127.0.0.1:${uiPort}`;
const mcp = `http://127.0.0.1:${mcpPort}/mcp`;
const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token, accept: 'application/json' };
let rpcId = 0;
async function rpc(method, params = {}) {
  const response = await fetch(mcp, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return (await response.json()).result;
}
async function uiState() { return (await (await fetch(ui + '/api/state')).json()); }
function wokeContent(sealed) {
  const raw = Buffer.from(sealed.sealedPayload, 'base64');
  const decrypt = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decrypt.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([decrypt.update(raw.subarray(12, raw.length - 16)), decrypt.final()]).toString('utf8')).content;
}

try {
  await until(async () => { try { return (await uiState()).ok; } catch { return false; } }, 8000, 'UI server');
  const initial = await uiState();
  assert.equal(initial.status.pendingLines, 0);
  assert.equal(initial.worldBook.includes(promptAuto), true);

  // A state snapshot becomes readable via game_state but never wakes on its own.
  await appendFile(eventFile, JSON.stringify({
    v: 1, source: 'integration-test',
    events: [{ kind: 'state', state: { turn: 4, player: { alcohol: 12 } } }],
  }) + '\n');
  await until(async () => (await rpc('tools/call', { name: 'game_state', arguments: {} })).content[0].text.includes('"turn": 4'), 5000, 'state snapshot');
  assert.equal(wakeCalls.length, 0);

  // Two narrative entries cross the count threshold. The real app waits for
  // quietMs and its timer, then wakes Aru with an encrypted short prompt.
  await appendFile(eventFile, JSON.stringify({
    v: 1, source: 'integration-test',
    events: [
      { id: 'test-line-1', kind: 'dialogue', speaker: '测试角色', text: '第一句测试对白。' },
      { id: 'test-line-2', kind: 'narration', text: '第二句测试旁白。' },
      { kind: 'choice', text: '左边' }, { kind: 'choice', text: '右边' },
    ],
  }) + '\n');
  await until(() => wakeCalls.length >= 1, 8000, 'first wake');
  assert.equal(wokeContent(wakeCalls[0]), promptAuto);
  assert.match(wakeCalls[0].schema || 'aru.wake-bridge.sealed-event.v1', /sealed-event/);
  assert.equal((await uiState()).status.active?.reason, 'auto');
  const read = await rpc('tools/call', { name: 'game_read', arguments: {} });
  assert.match(read.content[0].text, /测试角色：第一句测试对白/);
  assert.match(read.content[0].text, /选项：左边/);
  assert.equal((await rpc('tools/call', { name: 'game_quiet', arguments: {} })).isError, false);
  assert.equal((await uiState()).status.active, null);

  // The computer chat window still gets its reply back from the same round.
  const sent = await (await fetch(ui + '/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '测试聊天一句' }) })).json();
  assert.equal(sent.ok, true);
  await until(() => wakeCalls.length >= 2, 8000, 'chat wake');
  assert.equal(wokeContent(wakeCalls[1]), chatPrefix + '测试聊天一句');
  const replied = await rpc('tools/call', { name: 'game_reply', arguments: { text: '电脑窗里的测试回复。' } });
  assert.equal(replied.isError, false);
  const done = await until(async () => { const s = await uiState(); return s.messages.some(m => m.role === 'companion' && m.text === '电脑窗里的测试回复。') ? s : null; }, 5000, 'reply in computer window');
  assert.equal(done.messages.some(m => m.role === 'player' && m.text === '测试聊天一句'), true);

  // Invalid MCP authentication stays rejected.
  const denied = await fetch(mcp, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(denied.status, 401);
  console.log('integration tests: ok (UI, JSONL tail, quiet wake, encrypted Aru wake, game_read/state/quiet/reply, chat window)');
} finally {
  try { child.kill(); } catch {}
  await new Promise(resolve => wakeServer.close(() => resolve()));
  await sleep(300);
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}
