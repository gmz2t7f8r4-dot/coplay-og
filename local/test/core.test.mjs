import assert from 'node:assert/strict';
import { CompanionEngine } from '../core/companion.mjs';
import { normalizeSettings } from '../core/config.mjs';
import { buildWorldBook } from '../core/worldbook.mjs';

let clock = 10_000;
const now = () => clock;
const settings = {
  prompts: { auto: 'AUTO', manual: 'MANUAL', chatPrefix: 'CHAT：' },
  trigger: { lines: 3, characters: 999, quietMs: 3000, cooldownMs: 5000 },
  replyTimeoutMs: 60_000,
};

function make(extra = {}) {
  const wakes = [];
  const replies = [];
  const engine = new CompanionEngine({
    settings: { ...settings, ...extra },
    now,
    sendWake: async (prompt, meta) => { wakes.push({ prompt, meta }); },
    onReply: async reply => { replies.push(reply); },
  });
  return { engine, wakes, replies };
}

const line = (i, extra = {}) => ({
  id: 'line-' + i, kind: 'dialogue', speaker: '某人', text: '这是一句新的完整台词 ' + i, ...extra,
});
const wait = async () => new Promise(resolve => setImmediate(resolve));

// 1. Routine choices, state updates and milestones: only milestones wake at once.
{
  clock = 10_000;
  const { engine, wakes } = make();
  await engine.ingest([{ kind: 'choice', text: '左杯' }, { kind: 'choice', text: '右杯' }]);
  await engine.ingest([{ kind: 'event', text: '玩家 使用了一张牌' }]);
  clock += 20_000;
  await engine.evaluate();
  assert.equal(wakes.length, 0, '普通选项、普通动作不会叫醒');
  await engine.ingest([{ kind: 'state', state: { turn: 3, player: { alcohol: 20 } } }]);
  clock += 20_000;
  await engine.evaluate();
  assert.equal(wakes.length, 0, '状态快照不会叫醒');
  const linesBeforeMinor = engine.status().pendingLines;
  await engine.ingest([{ id: 'minor-1', kind: 'event', priority: 'minor', text: '状态变化：你的醉酒值 0 → 5。' }]);
  assert.equal(engine.status().pendingLines, linesBeforeMinor, '普通动作结果不累计自动叫醒门槛');
  assert.equal(engine.readNew().text.includes('你的醉酒值 0 → 5'), true, '动作结果可以读到');
  clock += 20_000;
  await engine.evaluate();
  assert.equal(wakes.length, 0, '动作结果不会单独叫醒');
  assert.equal(engine.readState().includes('"turn": 3'), true, 'game_state 可以读到最近状态');
  await engine.ingest([{ kind: 'event', text: '重要转折', priority: 'milestone' }]);
  await wait();
  assert.equal(wakes.length, 1, '里程碑及时叫醒');
  assert.equal(wakes[0].meta.reason, 'auto');
  assert.equal(engine.story.entries.some(e => e.kind === 'state'), false, '状态不能混进剧情日志');
}

// 2. Big-game pacing: accumulate, then wait for a quiet gap; then apply cooldown.
{
  clock = 20_000;
  const { engine, wakes } = make();
  await engine.ingest([line(1), line(2)]);
  clock += 1000;
  await engine.evaluate();
  assert.equal(wakes.length, 0, '未到门槛');
  await engine.ingest([line(3)]);
  clock += 1000;
  await engine.evaluate();
  assert.equal(wakes.length, 0, '门槛够了但还没安静够');
  clock += 2000;
  await engine.evaluate();
  assert.equal(wakes.length, 1, '安静下来后才叫');
  assert.equal(wakes[0].prompt, 'AUTO');
  await engine.quiet();
  await engine.ingest([line(4), line(5), line(6)]);
  clock += 4000;
  await engine.evaluate();
  assert.equal(wakes.length, 1, '两次主动叫他之间有冷却');
  clock += 1000;
  await engine.evaluate();
  assert.equal(wakes.length, 2, '冷却结束且仍然安静，才会再叫');
  await engine.reply({ text: '这句是在电脑窗里回的' });
  assert.equal(wakes.length, 2);
}

// 3. Reading never consumes unread content; waking does not mark as read.
{
  clock = 30_000;
  const { engine, wakes } = make({ trigger: { ...settings.trigger, lines: 1, cooldownMs: 0 } });
  await engine.ingest([line(1)]);
  clock += 4000;
  await engine.evaluate();
  assert.equal(wakes.length, 1);
  await engine.ingest([line(2)]);
  await engine.quiet();
  const first = engine.readNew();
  assert.equal(first.entries.length, 2, '把叫醒那段和期间新增的都交给搭档');
  assert.equal(engine.status().unread, 0);
  await engine.ingest([line(2), line(3)]);
  assert.equal(engine.status().pendingLines, 1, '重复事件不会重复记账');
}

// 4. Chat from the PC window stays a real conversation, even while busy.
{
  clock = 40_000;
  const { engine, wakes, replies } = make();
  await engine.ingest([line(1)]);
  await engine.askToLook();
  assert.equal(wakes.at(-1).meta.reason, 'manual');
  const queued = await engine.sendUserMessage('我先说一句');
  assert.equal(queued.announced, true, '旧轮还没收尾时，玩家的话也先送出去');
  await engine.reply({ text: '旧轮迟到的回信' });
  await wait();
  assert.equal(wakes.at(-1).prompt, 'CHAT：我先说一句');
  assert.equal(wakes.at(-1).meta.reason, 'chat-announced', '玩家的话先发出，旧轮回执只归旧轮');
  assert.equal(engine.status().active?.reason, 'chat', '旧轮结束后，新的一轮已经在等玩家的回复');
  await engine.reply({ text: '回给玩家的话' });
  assert.equal(replies.length, 2);
  await assert.rejects(() => engine.sendUserMessage('   '), /空消息/);
}

// 5. World book follows live prompts and keeps the no-spoiler mode explicit.
{
  const wb = buildWorldBook(settings);
  assert.match(wb, /一起实时探索/);
  assert.match(wb, /不要主动给攻略/);
  assert.match(wb, /只有玩家明确开口/);
  assert.match(wb, /18\+/);
  assert.match(wb, /AUTO/);
  assert.match(wb, /game_state/);
  assert.match(wb, /别自己去截/);
  assert.equal(normalizeSettings({ trigger: { lines: 'nonsense' } }).trigger.lines, 20);
}

// 6. Real repeated text is allowed when the adapter gives a fresh event id.
{
  clock = 50_000;
  const { engine } = make({ trigger: { ...settings.trigger, lines: 99, characters: 9999 } });
  await engine.ingest([
    { id: 'a', kind: 'dialogue', text: '干杯！' },
    { id: 'b', kind: 'dialogue', text: '干杯！' },
  ]);
  await engine.ingest([{ id: 'b', kind: 'dialogue', text: '干杯！' }]);
  assert.equal(engine.story.since(0).length, 2);
}

console.log('core tests: ok');

// 7. Loading an older save: old timeline is discarded and the companion is
// explicitly told to trust the new state, not the later progress seen before.
{
  clock = 60_000;
  const { engine, wakes } = make({ trigger: { ...settings.trigger, lines: 99, characters: 99_999 } });
  await engine.ingest([line(1), { kind: 'state', state: { coins: 226, turn: 2 } }]);
  engine.readNew();
  const reset = await engine.markTimelineReset();
  assert.equal(reset.ok, true);
  assert.equal(wakes.length, 1, '读档重置提醒会立刻叫醒搭档');
  const read = engine.readNew().text;
  assert.match(read, /读档或让进度回退/);
  assert.match(read, /只以现在 game_state/);
  assert.equal(read.includes('这是一句新的完整台词'), false, '旧进度的事件不再交给搭档');
  assert.match(engine.readState(), /"coins": 226/, '当前状态不因清日志被抹掉');
  const again = await engine.markTimelineReset();
  assert.equal(again.ok, true, '即使用户上一轮还没回执，也必须能再次读档校准');
  assert.equal(wakes.length, 2);
}

// 8. Achievements tool: only a fresh, live snapshot of the identified game.
{
  clock = 90_000;
  const { engine } = make({ trigger: { ...settings.trigger, lines: 99, characters: 99_999 } });
  await engine.ingest([{ kind: 'state', state: {
    game: '游戏甲', achievements: { unlocked_count: 1, total_count: 2, unlocked: [{ name: '甲的成就', description: '甲成就说明' }] },
  } }]);
  const live = engine.readAchievements();
  assert.match(live, /当前游戏：《游戏甲》/);
  assert.match(live, /甲的成就：甲成就说明/);
  assert.match(live, /已解锁成就：1\/2/);
  clock += 21_000;
  const stale = engine.readAchievements();
  assert.match(stale, /没有识别到正在运行/);
  assert.equal(stale.includes('甲的成就'), false, '游戏没心跳后不能把旧成就当当前');
  await engine.ingest([{ kind: 'state', state: { game: '游戏乙', achievements: { unlocked_count: 0, total_count: 3, unlocked: [] } } }]);
  const other = engine.readAchievements();
  assert.match(other, /当前游戏：《游戏乙》/);
  assert.equal(other.includes('甲的成就'), false, '切换游戏后不显示上一款游戏的成就');
}

// 9. Visible screen text is part of game_read (and normal wake accounting),
// not merely a game_state snapshot.
{
  clock = 120_000;
  const { engine, wakes } = make({ trigger: { ...settings.trigger, lines: 2, characters: 9999 } });
  await engine.ingest([
    { id: 'visible-1', kind: 'event', tag: 'visible_text', priority: 'normal', text: '更改规则——地狱生命之水' },
    { id: 'visible-2', kind: 'event', tag: 'visible_text', priority: 'normal', text: '候选酒瓶中会混入地狱生命之水' },
  ]);
  assert.equal(engine.status().pendingLines, 2, '可见文字事件计入普通唤醒门槛');
  clock += 10_000;
  await engine.evaluate();
  assert.equal(wakes.length, 1, '攒够可见文字也能正常叫醒');
  const read = engine.readNew().text;
  assert.match(read, /地狱生命之水/);
}
