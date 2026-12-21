// Normalized game log. Entries are facts reported by a game adapter: visible
// dialogue, choices, outcomes and notable events. State snapshots are kept by
// CompanionEngine separately and are never auto-read in advance.

export const STORY_KINDS = new Set([
  'dialogue', 'narration', 'choice', 'selected', 'ending', 'system', 'event',
]);

const PAIRS = {
  '？': '?', '！': '!', '，': ',', '：': ':', '；': ';',
  '（': '(', '）': ')', '“': '"', '”': '"', '‘': "'", '’': "'",
  '…': '.', '。': '.',
};

export function cleanText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}

export function normalizeKey(value) {
  return cleanText(value)
    .replace(/\s+/g, '')
    .replace(/[？！，：；（）“”‘’…。]/g, ch => PAIRS[ch])
    .replace(/\.+/g, '.');
}

// Intentionally simple so the setting is easy to explain: each non-space
// character (Chinese, English, number) counts as one unit.
export function textWeight(value) {
  return [...cleanText(value).replace(/\s+/g, '')].length;
}

function cleanSpeaker(value) {
  const speaker = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  return speaker ? speaker.slice(0, 80) : null;
}

function cleanKind(value, speaker) {
  if (STORY_KINDS.has(value)) return value;
  return speaker ? 'dialogue' : 'narration';
}

function cleanId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return id ? id.slice(0, 160) : null;
}

export function formatEntries(entries = []) {
  return entries.map(entry => {
    const text = cleanText(entry.text);
    switch (entry.kind) {
      case 'choice': return `选项：${text}`;
      case 'selected': return `玩家选了：${text}`;
      case 'ending': return text ? `结局：${text}` : '结局';
      case 'system': return text ? `提示：${text}` : '';
      case 'event': return text ? `事件：${text}` : '';
      case 'narration': return `旁白：${text}`;
      case 'dialogue':
      default: return entry.speaker ? `${entry.speaker}：${text}` : `旁白：${text}`;
    }
  }).filter(Boolean).join('\n');
}

function tailChoiceKeys(entries) {
  const out = [];
  for (let i = entries.length - 1; i >= 0 && entries[i].kind === 'choice'; i -= 1) {
    out.unshift(normalizeKey(entries[i].text));
  }
  return out;
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export class StoryLog {
  constructor(snapshot = {}) {
    this.entries = Array.isArray(snapshot.entries) ? snapshot.entries.map(entry => ({ ...entry })) : [];
    let last = 0;
    for (const entry of this.entries) {
      if (Number.isSafeInteger(entry.seq) && entry.seq > last) last = entry.seq;
    }
    this.lastSeq = Number.isSafeInteger(snapshot.lastSeq) ? Math.max(snapshot.lastSeq, last) : last;
    this.recentIds = Array.isArray(snapshot.recentIds)
      ? snapshot.recentIds.filter(id => typeof id === 'string' && id).slice(-1200)
      : [];
    this.idSet = new Set(this.recentIds);
  }

  snapshot() {
    return {
      entries: this.entries.map(entry => ({ ...entry })),
      lastSeq: this.lastSeq,
      recentIds: this.recentIds.slice(-1200),
    };
  }

  since(cursor) {
    return this.entries.filter(entry => entry.seq > cursor);
  }

  addEvents(rawEvents, now = () => Date.now()) {
    const incoming = Array.isArray(rawEvents) ? rawEvents : [rawEvents];
    const fresh = [];
    let i = 0;
    while (i < incoming.length) {
      const raw = incoming[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { i += 1; continue; }
      const speaker = cleanSpeaker(raw.speaker);
      const kind = cleanKind(raw.kind, speaker);
      const text = cleanText(raw.text);
      const id = cleanId(raw.id);
      i += 1;

      if (kind === 'choice') {
        // A whole options screen is one unit. Repeat reports of the same tail
        // menu are not new; actual selections can be sent as `selected`.
        const group = [{ raw, text }];
        while (i < incoming.length) {
          const next = incoming[i];
          if (!next || typeof next !== 'object' || Array.isArray(next)) break;
          const nextSpeaker = cleanSpeaker(next.speaker);
          const nextKind = cleanKind(next.kind, nextSpeaker);
          const nextText = cleanText(next.text);
          if (nextKind !== 'choice' || !nextText) break;
          group.push({ raw: next, text: nextText });
          i += 1;
        }
        const keys = group.map(item => normalizeKey(item.text));
        if (!keys.some(Boolean) || sameList(keys, tailChoiceKeys(this.entries))) continue;
        for (const item of group) {
          const entry = {
            seq: ++this.lastSeq,
            at: new Date(now()).toISOString(),
            kind: 'choice',
            speaker: null,
            text: item.text,
          };
          const eventId = cleanId(item.raw.id);
          if (eventId) entry.id = eventId;
          this.entries.push(entry);
          fresh.push(entry);
        }
        continue;
      }

      if (!text) continue;
      // Adapters should give a stable id when the same words can legitimately
      // appear more than once (e.g. "Cheers!"). Without one, fall back to the
      // text-game heuristics, but never let that hide an explicit new id.
      if (id) {
        if (this.idSet.has(id)) continue;
        this.rememberId(id);
      } else {
        const key = normalizeKey(text);
        const recentPool = kind === 'selected'
          ? this.entries.filter(entry => entry.kind === 'selected').slice(-12)
          : this.entries.filter(entry => entry.kind !== 'choice').slice(-12);
        const recent = recentPool.map(entry => normalizeKey(entry.text));
        if (recent.includes(key)) continue;
        if (key.length >= 12 && this.entries.slice(-600).some(entry => normalizeKey(entry.text) === key)) continue;
      }

      const priority = raw.priority === 'milestone' ? 'milestone'
        : raw.priority === 'minor' ? 'minor' : 'normal';
      const tag = typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim().slice(0, 80) : null;
      const entry = {
        seq: ++this.lastSeq,
        at: new Date(now()).toISOString(),
        kind,
        speaker: kind === 'dialogue' ? speaker : null,
        text,
        priority,
      };
      if (id) entry.id = id;
      if (tag) entry.tag = tag;
      this.entries.push(entry);
      fresh.push(entry);
    }
    // Keep a generous but bounded local log; cursor math is based on seq, so
    // trimming old entries can never make a cursor point at a newer line.
    if (this.entries.length > 8000) this.entries = this.entries.slice(-8000);
    return fresh;
  }

  rememberId(id) {
    if (this.idSet.has(id)) return;
    this.idSet.add(id);
    this.recentIds.push(id);
    while (this.recentIds.length > 1200) this.idSet.delete(this.recentIds.shift());
  }
}
