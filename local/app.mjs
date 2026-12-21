import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { submitWakeMessage } from './aru/wake-client.mjs';
import { CompanionEngine } from './core/companion.mjs';
import { captureGameWindow } from './eyes/capture.mjs';
import { createCompanionMcpServer } from './mcp/server.mjs';
import { createToolCaller } from './mcp/tools.mjs';
import { JsonlTailer } from './adapters/event-tailer.mjs';
import { loadOrCreateConfig, saveConfig } from './runtime/config-store.mjs';
import { StateStore, ChatStore } from './runtime/state-store.mjs';
import { createUiServer } from './runtime/ui-server.mjs';

const LOCAL_DIR = dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.COPLAY_OG_STATE || join(LOCAL_DIR, 'state');
const PUBLIC_DIR = join(LOCAL_DIR, 'public');
const EVENT_FILE = process.env.COPLAY_OG_EVENTS || join(STATE_DIR, 'game-events.jsonl');
const EXTRA_EVENT_FILES = join(STATE_DIR, 'extra-event-files.json');

let extraEventFiles = [];
try {
  const parsed = JSON.parse(await readFile(EXTRA_EVENT_FILES, 'utf8'));
  if (Array.isArray(parsed)) extraEventFiles = parsed.filter(file => typeof file === 'string' && file.length > 0);
} catch { /* only present after a game adapter has been installed */ }

function stamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function log(text) {
  process.stdout.write(`[${stamp()}] ${text}\n`);
}

const config = await loadOrCreateConfig(STATE_DIR);
const configStore = { save: next => saveConfig(STATE_DIR, next) };
const stateStore = new StateStore(STATE_DIR);
const savedState = await stateStore.load();
const chatStore = new ChatStore(STATE_DIR, { retentionDays: config.chatRetentionDays });
await chatStore.load(Date.now());

let engine;
async function sendWake(content) {
  if (!config.aruSenderBundle) {
    throw new Error('Aru Host 触发器还没设置：请在电脑窗的“接上 Aru”里粘贴发送凭据。');
  }
  return submitWakeMessage(config.aruSenderBundle, content);
}

engine = new CompanionEngine({
  sendWake,
  settings: config,
  state: savedState,
  log,
  onReply: async reply => {
    await chatStore.add({
      id: randomUUID(),
      role: 'companion',
      text: reply.text,
      at: new Date(reply.at).toISOString(),
    }, Date.now());
    await stateStore.save(engine.snapshot());
  },
});

const rawCallTool = createToolCaller({
  engine,
  captureScreenshot: () => {
    if (!config.capture.windowTitle) {
      throw new Error('还没指定游戏窗口。请在电脑窗的“截图和本地记录”里填一段游戏窗口标题中的字，例如：PUKEY GODDESS。');
    }
    return captureGameWindow({ pattern: config.capture.windowTitle });
  },
});

async function callTool(name, args) {
  const result = await rawCallTool(name, args);
  if (name === 'game_read' || name === 'game_reply' || name === 'game_quiet') {
    await stateStore.save(engine.snapshot());
  }
  return result;
}

const mcp = createCompanionMcpServer({
  engine,
  callTool,
  token: config.mcp.token,
  host: config.mcp.host,
  port: config.mcp.port,
  log,
});
const ui = createUiServer({
  engine,
  chatStore,
  config,
  stateStore,
  configStore,
  publicDir: PUBLIC_DIR,
  log,
});

let eventQueue = Promise.resolve();
function queueEvents(events) {
  const work = eventQueue.then(async () => {
    await engine.ingest(events);
    await stateStore.save(engine.snapshot());
  });
  eventQueue = work.catch(() => {});
  return work;
}
const tailers = [EVENT_FILE, ...extraEventFiles].map(file => new JsonlTailer({
  file,
  log,
  onEvents: queueEvents,
}));

try {
  const mcpAddress = await mcp.listen();
  log(`MCP 入口已开：${mcpAddress.host}:${mcpAddress.port}（地址和口令在电脑窗里复制）`);
  const uiAddress = await ui.listen();
  log(`电脑聊天窗：http://${uiAddress.host}:${uiAddress.port}/`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    try {
      const opener = spawn('cmd.exe', ['/c', 'start', '', `http://${uiAddress.host}:${uiAddress.port}/`], {
        windowsHide: true, stdio: 'ignore', detached: true,
      });
      opener.unref();
    } catch { /* opening the browser is optional */ }
  }
  await Promise.all(tailers.map(item => item.start()));
  log('正在听游戏适配器写出的文本、事件和状态');
  if (config.aruSenderBundle) {
    await engine.evaluate();
    await stateStore.save(engine.snapshot());
  } else {
    log('还差一步：在电脑窗的设置里粘贴专给这套陪玩用的 Aru Host 发送凭据。');
  }
} catch (error) {
  log('启动失败：' + (error?.code === 'EADDRINUSE'
    ? '端口被占用了。先关掉旧的陪玩程序，或修改本机配置里的端口。'
    : String(error?.message || error)));
  process.exit(1);
}

let ticking = false;
const timer = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    const hadActive = engine.activeRound;
    const previousAutoWake = engine.lastAutoWakeAt;
    const expired = await engine.expireIfNeeded();
    // Quiet-window/cooldown timers mature without new input; evaluate here so
    // an accumulated segment can wake after the game settles.
    await engine.evaluate();
    if (expired || hadActive !== engine.activeRound || previousAutoWake !== engine.lastAutoWakeAt) {
      await stateStore.save(engine.snapshot());
    }
    chatStore.prune(Date.now());
  } catch (error) {
    log('定时检查出错：' + String(error?.message || error));
  } finally {
    ticking = false;
  }
}, 1000);
timer.unref?.();

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await Promise.all(tailers.map(item => item.stop().catch(() => {})));
  await stateStore.save(engine.snapshot()).catch(() => {});
  await Promise.all([ui.close().catch(() => {}), mcp.close().catch(() => {})]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
