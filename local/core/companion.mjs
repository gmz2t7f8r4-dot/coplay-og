import { randomUUID } from 'node:crypto';
import { DEFAULT_SETTINGS, normalizeSettings } from './config.mjs';
import { cleanText, formatEntries, normalizeKey, StoryLog, textWeight } from './story.mjs';

function lastSeq(entries) {
  return entries.length ? entries[entries.length - 1].seq : 0;
}

function isMilestone(entry) {
  return entry.kind === 'ending' || entry.priority === 'milestone';
}

function isNarrative(entry) {
  return entry.kind === 'dialogue' || entry.kind === 'narration' || entry.kind === 'system'
    || (entry.kind === 'event' && entry.priority !== 'minor' && !isMilestone(entry));
}

// Three progress ideas stay separate (same contract as the working text-game
// companion):
//   readCursor     — content actually handed to 搭档 by game_read();
//   awareCursor    — content he was woken about or chose to skip;
//   notifiedCursor — newest entry included in the most recent wake notice.
// Waking NEVER consumes text. A round that is still thinking keeps new content
// unread for the next round.
//
// For big games, "recorded" is deliberately much broader than "wake-worthy":
// routine actions, state snapshots and ordinary choices are kept for reading,
// but only narrative/events accumulate towards the auto threshold. Auto wake
// additionally waits for activity to settle and a post-wake cooldown to pass.
export class CompanionEngine {
  constructor({
    sendWake,
    settings = DEFAULT_SETTINGS,
    state = null,
    now = () => Date.now(),
    makeId = () => randomUUID(),
    log = () => {},
    onReply = () => {},
  } = {}) {
    if (typeof sendWake !== 'function') throw new Error('sendWake is required');
    this.sendWake = sendWake;
    this.settings = normalizeSettings(settings);
    this.now = now;
    this.makeId = makeId;
    this.log = log;
    this.onReply = onReply;

    this.story = new StoryLog(state?.story ?? {});
    const max = this.story.lastSeq;
    this.readCursor = Math.min(Math.max(0, Number(state?.readCursor) || 0), max);
    this.awareCursor = Math.min(Math.max(this.readCursor, Number(state?.awareCursor) || 0), max);
    this.notifiedCursor = Math.min(Math.max(0, Number(state?.notifiedCursor) || 0), max);
    this.autoEnabled = state?.autoEnabled !== false;
    this.activeRound = null; // deliberately not restored after a restart
    this.pendingChats = Array.isArray(state?.pendingChats)
      ? state.pendingChats.filter(text => typeof text === 'string' && text.trim()).slice(0, 20)
      : [];
    this.announcedChats = Array.isArray(state?.announcedChats)
      ? state.announcedChats.filter(text => typeof text === 'string' && text.trim()).slice(0, 20)
      : [];
    // A snapshot is what the game adapter last reported as observable NOW. It
    // is not put in the log and does not move any cursor on its own.
    this.gameState = state?.gameState && state.gameState.value && typeof state.gameState.value === 'object'
      ? state.gameState
      : null;
    this.lastActivityAt = Number.isFinite(Number(state?.lastActivityAt)) ? Number(state.lastActivityAt) : 0;
    this.lastAutoWakeAt = Number.isFinite(Number(state?.lastAutoWakeAt)) ? Number(state.lastAutoWakeAt) : 0;
    this.retryAfter = 0;
    this.lastError = '';
    this.lastOutcome = '';
    this.lastOutcomeAt = 0;
  }

  snapshot() {
    return {
      story: this.story.snapshot(),
      readCursor: this.readCursor,
      awareCursor: this.awareCursor,
      notifiedCursor: this.notifiedCursor,
      autoEnabled: this.autoEnabled,
      pendingChats: this.pendingChats.slice(),
      announcedChats: this.announcedChats.slice(),
      gameState: this.gameState,
      lastActivityAt: this.lastActivityAt,
      lastAutoWakeAt: this.lastAutoWakeAt,
    };
  }

  readNew() {
    const entries = this.story.since(this.readCursor);
    if (entries.length) {
      this.readCursor = lastSeq(entries);
      this.awareCursor = Math.max(this.awareCursor, this.readCursor);
      this.log(`搭档取走 ${entries.length} 条游戏内容，读到进度 ${this.readCursor}`);
    }
    return {
      entries: entries.map(entry => ({ ...entry })),
      text: entries.length ? formatEntries(entries) : '现在没有新的游戏内容。',
    };
  }

  readState() {
    if (!this.gameState?.value) return '现在没有读到游戏状态。';
    return '当前游戏状态（只是报告那一刻的观察，可能与此刻略有差别）：\n'
      + JSON.stringify(this.gameState.value, null, 2);
  }

  readAchievements() {
    const state = this.gameState;
    const observedAt = Date.parse(state?.at || '');
    // The game adapter sends a heartbeat every 5 seconds. If those stop, the
    // game is closed/crashed (or switched) and this old snapshot must not be
    // presented as the current game's achievements.
    if (!state?.value || !Number.isFinite(observedAt) || this.now() - observedAt > 20_000) {
      return '现在没有识别到正在运行、已接入的游戏，读不到当前游戏的成就。';
    }
    const game = typeof state.value.game === 'string' && state.value.game ? state.value.game : '当前游戏';
    const summary = state.value.achievements;
    if (!summary || !Array.isArray(summary.unlocked)) {
      return `当前识别到的游戏是《${game}》，但还没有读到它的成就数据（可能没有成就或尚未就绪）。`;
    }
    const lines = [`当前游戏：《${game}》`, `已解锁成就：${summary.unlocked_count}/${summary.total_count}`];
    if (summary.unlocked.length === 0) {
      lines.push('目前还没有已解锁的成就。');
    } else {
      for (const item of summary.unlocked) {
        lines.push(item.description ? `- ${item.name}：${item.description}` : `- ${item.name}`);
      }
    }
    return lines.join('\n');
  }

  unseen() {
    return this.story.since(this.awareCursor);
  }

  normalPending(entries = this.unseen()) {
    const normal = entries.filter(isNarrative);
    return {
      lines: normal.length,
      characters: normal.reduce((sum, entry) => sum + textWeight(entry.text), 0),
    };
  }

  shouldAutoWake() {
    if (!this.autoEnabled) return false;
    const pending = this.unseen();
    if (!pending.length) return false;
    // These are explicit rare milestones reported by an adapter: ending or
    // priority:"milestone". They do not wait for the ordinary quota.
    if (pending.some(isMilestone)) return true;
    const { lines, characters } = this.normalPending(pending);
    if (lines < this.settings.trigger.lines && characters < this.settings.trigger.characters) return false;
    const now = this.now();
    // 1) Let the burst settle: don't interrupt while the game is still
    //    emitting lines/events. 2) Space out unsolicited visits.
    if (now - this.lastActivityAt < this.settings.trigger.quietMs) return false;
    if (this.lastAutoWakeAt && now - this.lastAutoWakeAt < this.settings.trigger.cooldownMs) return false;
    return true;
  }

  _newRound(reason, prompt) {
    return {
      id: this.makeId(),
      reason,
      prompt,
      createdAt: this.now(),
      expiresAt: this.now() + this.settings.replyTimeoutMs,
      notifiedCursor: this.story.lastSeq,
    };
  }

  async _deliver(round) {
    this.activeRound = round;
    try {
      await this.sendWake(round.prompt, {
        roundId: round.id,
        reason: round.reason,
        notifiedCursor: round.notifiedCursor,
      });
      this.notifiedCursor = Math.max(this.notifiedCursor, round.notifiedCursor);
      this.retryAfter = 0;
      this.lastError = '';
      if (round.reason === 'auto') this.lastAutoWakeAt = this.now();
      this.log(`已叫搭档：${round.reason}（${round.prompt}）`);
      return { ok: true, roundId: round.id };
    } catch (error) {
      if (this.activeRound?.id === round.id) this.activeRound = null;
      this.retryAfter = this.now() + Math.min(15_000, Math.max(2_000, this.settings.replyTimeoutMs / 30));
      this.lastError = String(error?.message || error || '叫醒失败').slice(0, 300);
      this.log('叫醒失败：' + this.lastError);
      return { ok: false, error: this.lastError };
    }
  }

  async ingest(rawEvents) {
    const events = Array.isArray(rawEvents) ? rawEvents : [rawEvents];
    const storyEvents = [];
    let stateChanged = false;
    for (const raw of events) {
      if (raw && raw.kind === 'state') {
        if (!raw.state || typeof raw.state !== 'object' || Array.isArray(raw.state)) continue;
        try {
          const value = JSON.parse(JSON.stringify(raw.state));
          this.gameState = {
            value,
            at: typeof raw.at === 'string' ? raw.at : new Date(this.now()).toISOString(),
            source: typeof raw.source === 'string' ? raw.source.slice(0, 80) : null,
          };
          stateChanged = true;
        } catch { /* ignore a non-serialisable adapter state */ }
      } else {
        storyEvents.push(raw);
      }
    }
    const added = this.story.addEvents(storyEvents, this.now);
    if (added.length) {
      this.lastActivityAt = this.now();
      this.log(`记下 ${added.length} 条游戏内容`);
    }
    if (added.length || stateChanged) await this.evaluate();
    return added;
  }

  async evaluate() {
    if (this.activeRound) {
      await this.expireIfNeeded();
      return;
    }
    if (this.announcedChats.length) {
      const said = this.announcedChats.shift();
      this.activeRound = this._newRound('chat', this.settings.prompts.chatPrefix + said);
      this.log('上一轮收尾了，开始等玩家那条电脑窗消息的回复');
      return;
    }
    if (this.now() < this.retryAfter) return;
    if (this.pendingChats.length) {
      const said = this.pendingChats.shift();
      const result = await this._deliver(this._newRound('chat', this.settings.prompts.chatPrefix + said));
      if (!result.ok) this.pendingChats.unshift(said);
      return;
    }
    if (!this.shouldAutoWake()) return;
    await this._deliver(this._newRound('auto', this.settings.prompts.auto));
  }

  async askToLook() {
    if (this.activeRound) return { ok: false, error: '他还在回应上一轮。' };
    if (this.now() < this.retryAfter) return { ok: false, error: '刚才没叫醒，稍微等一下再试。' };
    return this._deliver(this._newRound('manual', this.settings.prompts.manual));
  }

  async sendUserMessage(text) {
    const said = cleanText(text);
    if (!said) throw new Error('不能发送空消息。');
    if (said.length > 4000) throw new Error('这条消息太长了，分几次发吧。');
    // A collision must not misattribute the old round's delayed game_reply to
    // the player has a new message. Send it immediately, keep the old round active
    // for its reply, then start waiting for this chat answer without resending.
    if (this.activeRound) {
      if (this.activeRound.reason !== 'chat' && this.announcedChats.length === 0 && this.pendingChats.length === 0) {
        try {
          await this.sendWake(this.settings.prompts.chatPrefix + said, {
            roundId: this.makeId(),
            reason: 'chat-announced',
            notifiedCursor: this.story.lastSeq,
          });
        } catch (error) {
          this.lastError = String(error?.message || error || '消息先发失败').slice(0, 300);
          this.log('电脑窗消息先发失败：' + this.lastError);
          return { ok: false, error: this.lastError };
        }
        this.announcedChats.push(said);
        this.log('电脑窗消息已经先发出去了，等上一轮收尾后回它');
        return { ok: true, queued: true, announced: true, text: said };
      }
      this.pendingChats.push(said);
      this.log(`电脑窗的新消息先排队（${this.pendingChats.length} 条），等前面回复完再送`);
      return { ok: true, queued: true, announced: false, text: said };
    }
    if (this.now() < this.retryAfter) throw new Error('刚才没叫醒，稍微等一下再试。');
    const sent = await this._deliver(this._newRound('chat', this.settings.prompts.chatPrefix + said));
    return { ...sent, queued: false, text: said };
  }

  _finishLookRound() {
    const round = this.activeRound;
    if (round && (round.reason === 'auto' || round.reason === 'manual')) {
      this.awareCursor = Math.max(this.awareCursor, round.notifiedCursor);
    }
    this.activeRound = null;
  }

  async reply({ text } = {}) {
    const said = cleanText(text);
    if (!this.activeRound) return { ok: false, error: '现在没有等待回传的陪玩轮次。' };
    if (!said) return { ok: false, error: '回复正文不能为空。' };
    if (said.length > 6000) return { ok: false, error: '回复文字太长，回传工具装不下。' };
    const round = this.activeRound;
    this._finishLookRound();
    this.lastOutcome = 'spoke';
    this.lastOutcomeAt = this.now();
    await this.onReply({ text: said, reason: round.reason, roundId: round.id, at: this.now() });
    this.log(`搭档回复了（${round.reason}，${said.length} 字）`);
    await this.evaluate();
    return { ok: true };
  }

  async quiet() {
    if (!this.activeRound) return { ok: false, error: '现在没有等待回应的陪玩轮次。' };
    if (this.activeRound.reason === 'chat') {
      return { ok: false, error: '这是玩家在电脑聊天窗和你说话，请用 game_reply 回传回复。' };
    }
    const round = this.activeRound;
    this._finishLookRound();
    this.lastOutcome = 'quiet';
    this.lastOutcomeAt = this.now();
    this.log(`搭档看了，但决定不说话（${round.reason}）`);
    await this.evaluate();
    return { ok: true };
  }

  async expireIfNeeded() {
    if (!this.activeRound) return false;
    if (this.now() < this.activeRound.expiresAt) return false;
    const round = this.activeRound;
    this._finishLookRound();
    this.lastOutcome = 'timeout';
    this.lastOutcomeAt = this.now();
    this.log(`这一轮等回应超时了（${round.reason}）；原文还在，没丢`);
    await this.evaluate();
    return true;
  }

  setAutoEnabled(enabled) {
    this.autoEnabled = Boolean(enabled);
    this.log(this.autoEnabled ? '自动叫你：开' : '自动叫你：关');
  }

  // The game can roll back to an older save (or the player can load a save).
  // Local story logs/cursors belong to the abandoned timeline, so throw them
  // away and wake the same companion with an explicit correction. His memory
  // in Aru is not locally erasable; the notice tells him clearly not to rely
  // on the later progress he saw before the rollback.
  async markTimelineReset() {
    // This is an explicit correction from the player. Never let a stale or
    // unanswered round block it: that old round belongs to the abandoned
    // timeline anyway.
    this.activeRound = null;
    this.story = new StoryLog({});
    this.readCursor = 0;
    this.awareCursor = 0;
    this.notifiedCursor = 0;
    this.pendingChats = [];
    this.announcedChats = [];
    this.lastAutoWakeAt = 0;
    this.retryAfter = 0;
    const noticeId = 'timeline-reset-' + this.makeId();
    this.story.addEvents([{
      id: noticeId,
      kind: 'event',
      priority: 'milestone',
      tag: 'timeline_reset',
      text: '玩家刚刚读档或让进度回退了。请把刚才聊天里那些比当前存档更靠后的进度全部当作没有发生，只以现在 game_state 里读到的状态和之后从 game_read 读到的新内容为准。不要继续拿作废进度来陪玩家，也不要解释这段内部提醒。',
    }], this.now);
    this.lastActivityAt = this.now();
    this.log('玩家点了“读档了”：清掉旧进度日志，提醒搭档以当前进度为准');
    await this.evaluate();
    return { ok: true };
  }

  updateSettings(patch = {}) {
    const merged = {
      ...this.settings,
      ...patch,
      prompts: { ...this.settings.prompts, ...(patch.prompts || {}) },
      trigger: { ...this.settings.trigger, ...(patch.trigger || {}) },
    };
    this.settings = normalizeSettings(merged);
  }

  status() {
    const pending = this.unseen();
    const weights = this.normalPending(pending);
    const now = this.now();
    return {
      autoEnabled: this.autoEnabled,
      active: this.activeRound ? {
        reason: this.activeRound.reason,
        createdAt: new Date(this.activeRound.createdAt).toISOString(),
        expiresAt: new Date(this.activeRound.expiresAt).toISOString(),
      } : null,
      unread: this.story.since(this.readCursor).length,
      unseen: pending.length,
      pendingLines: weights.lines,
      pendingCharacters: weights.characters,
      readCursor: this.readCursor,
      awareCursor: this.awareCursor,
      notifiedCursor: this.notifiedCursor,
      lastError: this.lastError,
      lastOutcome: this.lastOutcome || null,
      queuedChats: this.pendingChats.length + this.announcedChats.length,
      lastActivityAt: this.lastActivityAt || null,
      lastAutoWakeAt: this.lastAutoWakeAt || null,
      quietRemainingMs: this.lastActivityAt
        ? Math.max(0, this.lastActivityAt + this.settings.trigger.quietMs - now) : 0,
      cooldownRemainingMs: this.lastAutoWakeAt
        ? Math.max(0, this.lastAutoWakeAt + this.settings.trigger.cooldownMs - now) : 0,
      gameState: this.gameState,
    };
  }
}
