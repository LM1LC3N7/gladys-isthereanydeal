// -----------------------------------------------------------------------------
// /data/state.json: the calls of the last hour, the pause, the refused
// key (two salted marks), the games found and their last prices (no secret).
// A missing file is `null` (a new /data); an unreadable one is an error (the
// caller retries). The size is checked before the file is read. Writes are
// atomic (temporary file + rename), one at a time: at most one write runs and
// one waits, a newer state replacing the waiting one (bounded while /data
// hangs).
// -----------------------------------------------------------------------------

import { promises as fsPromises } from 'node:fs';
import { join } from 'node:path';

const MAX_FILE = 1_000_000;

export class UnreadableStateError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'UnreadableStateError';
  }
}

export class Store {
  constructor({ dir = '/data', fs = fsPromises } = {}) {
    this.fs = fs;
    this.file = join(dir, 'state.json');
    this.tail = Promise.resolve(); // the last write queued (never rejects)
    this.waiting = null; // { text, done }: the write not started yet
  }

  /** Resolves the saved object, `null` when there is no file yet. */
  async read() {
    let text;
    try {
      const info = await this.fs.stat(this.file);
      if (info.isDirectory()) throw new UnreadableStateError('EISDIR');
      if (info.size > MAX_FILE) throw new UnreadableStateError('too large');
      text = await this.fs.readFile(this.file, 'utf8');
    } catch (err) {
      if (err instanceof UnreadableStateError) throw err;
      if (err?.code === 'ENOENT') return null;
      throw new UnreadableStateError(err?.code ?? 'read error');
    }
    // The file may have grown between stat and read.
    if (text.length > MAX_FILE) throw new UnreadableStateError('too large');
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('not an object');
      }
      return value;
    } catch {
      throw new UnreadableStateError('not JSON');
    }
  }

  /**
   * Queue a write of `value` (serialized now); resolves when it, or a newer
   * state that replaced it while waiting, is on disk.
   */
  save(value) {
    const text = JSON.stringify(value);
    if (this.waiting) {
      this.waiting.text = text;
      return this.waiting.done;
    }
    const entry = { text };
    entry.done = this.tail.then(async () => {
      if (this.waiting === entry) this.waiting = null;
      const tmp = `${this.file}.tmp`;
      await this.fs.writeFile(tmp, entry.text, { mode: 0o600 });
      await this.fs.rename(tmp, this.file);
    });
    this.waiting = entry;
    this.tail = entry.done.catch(() => {});
    return entry.done;
  }

  /** Resolves once every queued write ended. */
  flush() {
    return this.tail;
  }
}
