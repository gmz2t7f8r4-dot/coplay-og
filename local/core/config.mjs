// Local companion defaults. Safe to publish: no secrets or machine paths.
// Large games produce a lot of routine input. Normal actions, routine choices
// and state changes do NOT wake the companion by themselves: narrative/events
// have to accumulate, activity has to settle, and a cooldown has to pass.

export const DEFAULT_PROMPTS = Object.freeze({
  auto: '（游戏内容更新啦）',
  manual: '（游戏中叫你）',
  chatPrefix: '（在游戏聊天窗和你说话）：',
});

export const DEFAULT_TRIGGER = Object.freeze({
  lines: 20,
  characters: 800,
  quietMs: 6_000,
  cooldownMs: 45_000,
});

export const DEFAULT_SETTINGS = Object.freeze({
  prompts: DEFAULT_PROMPTS,
  trigger: DEFAULT_TRIGGER,
  replyTimeoutMs: 180_000,
});

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function nonNegativeInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

// Merge only known settings; unknown fields never enter the runtime state.
export function normalizeSettings(input = {}) {
  const source = object(input);
  const prompts = object(source.prompts);
  const trigger = object(source.trigger);
  return {
    prompts: {
      auto: typeof prompts.auto === 'string' && prompts.auto.trim() ? prompts.auto : DEFAULT_PROMPTS.auto,
      manual: typeof prompts.manual === 'string' && prompts.manual.trim() ? prompts.manual : DEFAULT_PROMPTS.manual,
      chatPrefix: typeof prompts.chatPrefix === 'string' && prompts.chatPrefix.trim()
        ? prompts.chatPrefix
        : DEFAULT_PROMPTS.chatPrefix,
    },
    trigger: {
      lines: positiveInt(trigger.lines, DEFAULT_TRIGGER.lines),
      characters: positiveInt(trigger.characters, DEFAULT_TRIGGER.characters),
      quietMs: nonNegativeInt(trigger.quietMs, DEFAULT_TRIGGER.quietMs),
      cooldownMs: nonNegativeInt(trigger.cooldownMs, DEFAULT_TRIGGER.cooldownMs),
    },
    replyTimeoutMs: positiveInt(source.replyTimeoutMs, DEFAULT_SETTINGS.replyTimeoutMs),
  };
}

export function publicSettings(settings) {
  return normalizeSettings(settings);
}
