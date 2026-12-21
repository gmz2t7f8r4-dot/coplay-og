import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class StateStore {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, 'state.json');
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      return JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  save(snapshot) {
    const write = async () => {
      await mkdir(this.dir, { recursive: true });
      await writeFile(this.file, JSON.stringify(snapshot) + '\n', 'utf8');
    };
    this.queue = this.queue.then(write, write);
    return this.queue;
  }
}

export function pruneMessages(messages, now = Date.now(), days = 3) {
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  return messages.filter(message => {
    const at = Date.parse(message.at);
    return Number.isFinite(at) && at >= cutoff;
  });
}

export class ChatStore {
  constructor(dir, { retentionDays = 3 } = {}) {
    this.dir = dir;
    this.file = join(dir, 'chat.json');
    this.retentionDays = retentionDays;
    this.messages = [];
    this.queue = Promise.resolve();
  }

  async load(now = Date.now()) {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'));
      this.messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
    } catch (error) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      this.messages = [];
    }
    return this.prune(now);
  }

  prune(now = Date.now()) {
    const next = pruneMessages(this.messages, now, this.retentionDays);
    const changed = next.length !== this.messages.length;
    this.messages = next;
    if (changed) this._persist();
    return changed;
  }

  async add(message, now = Date.now()) {
    this.messages.push({ ...message, at: message.at || new Date(now).toISOString() });
    this.prune(now);
    await this._persist();
    return this.messages;
  }

  async clear() {
    this.messages = [];
    await this._persist();
  }

  _persist() {
    const write = async () => {
      await mkdir(this.dir, { recursive: true });
      await writeFile(this.file, JSON.stringify({ messages: this.messages }, null, 2) + '\n', 'utf8');
    };
    this.queue = this.queue.then(write, write);
    return this.queue;
  }

  list(now = Date.now()) {
    this.prune(now);
    return this.messages.map(message => ({ ...message }));
  }
}
