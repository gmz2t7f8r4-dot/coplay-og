import { stat, readFile } from 'node:fs/promises';

// Tails JSONL records appended by a game bridge. If the app starts while the
// file already has unrelated old records, startAtEnd skips them. A partial last
// line is left for the next poll instead of being parsed or discarded.
export class JsonlTailer {
  constructor({ file, onEvents, startAtEnd = true, intervalMs = 160, log = () => {} }) {
    this.file = file;
    this.onEvents = onEvents;
    this.startAtEnd = startAtEnd;
    this.intervalMs = intervalMs;
    this.log = log;
    this.offset = 0;
    this.polling = false;
    this.timer = null;
    this.started = false;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    try { this.offset = (await stat(this.file)).size; } catch { this.offset = 0; }
    if (!this.startAtEnd) this.offset = 0;
    this.timer = setInterval(() => { this.poll().catch(error => this.log('读游戏原文出错：' + error.message)); }, this.intervalMs);
    this.timer.unref?.();
  }

  async stop() {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    if (this.polling) return 0;
    this.polling = true;
    try {
      let info;
      try { info = await stat(this.file); } catch (error) {
        if (error?.code === 'ENOENT') return 0;
        throw error;
      }
      if (info.size < this.offset) this.offset = 0;
      if (info.size === this.offset) return 0;
      const buffer = await readFile(this.file);
      const slice = buffer.subarray(this.offset);
      const lastNewline = slice.lastIndexOf(0x0a);
      if (lastNewline < 0) return 0;
      const complete = slice.subarray(0, lastNewline + 1).toString('utf8');
      let count = 0;
      for (const line of complete.split('\n')) {
        if (!line.trim()) continue;
        let record;
        try { record = JSON.parse(line); } catch { this.log('跳过一行读不出来的游戏事件'); continue; }
        if (record?.v !== 1 || typeof record?.source !== 'string' || !record.source || !Array.isArray(record?.events)) continue;
        await this.onEvents(record.events);
        count += record.events.length;
      }
      this.offset += lastNewline + 1;
      return count;
    } finally {
      this.polling = false;
    }
  }
}
