import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeSettings } from '../core/config.mjs';
import { parseSenderBundle } from '../aru/wake-client.mjs';

function baseDefaults() {
  return {
    // Separate ports from the text-game companion so both can stay installed
    // and are never forced to share a credential or runtime state.
    mcp: { host: '0.0.0.0', port: 8767, token: randomBytes(24).toString('hex') },
    ui: { host: '127.0.0.1', port: 8768 },
    chatRetentionDays: 3,
    aruSenderBundle: null,
    capture: { windowTitle: '' },
  };
}

function mergeConfig(raw = {}) {
  const settings = normalizeSettings(raw);
  const defaults = baseDefaults();
  const days = Number(raw.chatRetentionDays);
  return {
    mcp: {
      host: typeof raw.mcp?.host === 'string' && raw.mcp.host ? raw.mcp.host : defaults.mcp.host,
      port: Number.isInteger(raw.mcp?.port) && raw.mcp.port > 0 ? raw.mcp.port : defaults.mcp.port,
      token: typeof raw.mcp?.token === 'string' && raw.mcp.token ? raw.mcp.token : defaults.mcp.token,
    },
    ui: {
      host: raw.ui?.host || '127.0.0.1',
      port: Number.isInteger(raw.ui?.port) && raw.ui.port > 0 ? raw.ui.port : defaults.ui.port,
    },
    ...settings,
    chatRetentionDays: Number.isFinite(days) && days >= 1 && days <= 30 ? Math.floor(days) : 3,
    aruSenderBundle: raw.aruSenderBundle ?? null,
    capture: {
      windowTitle: typeof raw.capture?.windowTitle === 'string' ? raw.capture.windowTitle : '',
    },
  };
}

export async function loadOrCreateConfig(stateDir) {
  await mkdir(stateDir, { recursive: true });
  const file = join(stateDir, 'config.local.json');
  let raw = {};
  let existed = true;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new Error('本地配置文件读不出来：' + error.message);
    existed = false;
  }
  const needsToken = typeof raw.mcp?.token !== 'string' || !raw.mcp.token;
  const config = mergeConfig(raw);
  if (config.aruSenderBundle) {
    try { config.aruSenderBundle = parseSenderBundle(config.aruSenderBundle); }
    catch { config.aruSenderBundle = null; config.aruSenderInvalid = true; }
  }
  if (!existed || needsToken) await saveConfig(stateDir, config);
  return config;
}

export async function saveConfig(stateDir, config) {
  await mkdir(stateDir, { recursive: true });
  const file = join(stateDir, 'config.local.json');
  const out = {
    mcp: config.mcp,
    ui: config.ui,
    prompts: config.prompts,
    trigger: config.trigger,
    replyTimeoutMs: config.replyTimeoutMs,
    chatRetentionDays: config.chatRetentionDays,
    aruSenderBundle: config.aruSenderBundle,
    capture: config.capture,
  };
  await writeFile(file, JSON.stringify(out, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

export function publicConfig(config) {
  const settings = normalizeSettings(config);
  return {
    prompts: settings.prompts,
    trigger: settings.trigger,
    replyTimeoutMs: settings.replyTimeoutMs,
    chatRetentionDays: config.chatRetentionDays,
    capture: config.capture,
    mcp: {
      port: config.mcp.port,
      connected: Boolean(config.aruSenderBundle),
    },
  };
}

export function updateSettings(config, patch) {
  const settings = normalizeSettings({
    prompts: patch?.prompts ?? config.prompts,
    trigger: patch?.trigger ?? config.trigger,
    replyTimeoutMs: patch?.replyTimeoutMs ?? config.replyTimeoutMs,
  });
  return { ...config, ...settings };
}
