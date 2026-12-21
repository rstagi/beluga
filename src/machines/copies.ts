import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isSecretPath } from '../core/shares.js';
import type { DownPiece } from './uploads.js';
import type { Preview, PreviewHave } from './previews.js';

/**
 * Local copies of files on your other computers (BLG-1417). A chat that runs on another computer
 * names files by their path there (a screenshot in its scratch folder, a report): Copy Path, Show in
 * Finder and Open need a file on the device in front of you. So a file is fetched when it's used (or
 * shown, for pictures and files posted in the chat), a piece at a time over the door
 * (machines.download.piece, as Download does), into ~/.beluga/cache/computer-copies: one folder per
 * computer, a worktree's scratch file under `<worktree>/.beluga/scratch/…`, anything else under its
 * whole path. Nothing else of the scratch folder comes. A kept copy is used again while it's the same
 * as there (size and time changed, asked for without its bytes), and when the computer is offline.
 * Secrets are never fetched. Capped, the least used going first. A computer forgotten takes its copies with it.
 */

/** How much the copies keep, all computers together. */
export const COPIES_BYTES = 1024 * 1024 * 1024;
/** How long a copy used moments ago is used again without asking the computer. */
export const COPY_FRESH_MS = 10_000;

export type Call = (method: string, args: readonly unknown[]) => Promise<unknown>;

export interface CopyOptions {
  /** Not fetched when it's bigger than this (a picture posted in a chat comes on its own only when it's small). */
  readonly maxBytes?: number;
}

export interface Copy {
  /** Where the copy is on this device. */
  readonly path: string;
  /** It's the kept copy: the computer couldn't be asked. */
  readonly offline?: boolean;
}

export interface FileCopiesOptions {
  readonly dir: string;
  readonly maxBytes?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

const folderOf = (machine: string): string => createHash('sha256').update(`computer\0${machine}`).digest('hex').slice(0, 24);

/** One part of a path, as a file name on any system (never `.` or `..`, nothing Windows refuses). */
const part = (s: string): string => {
  const clean = s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, (m) => '_'.repeat(m.length));
  return !clean || clean === '.' || clean === '..' ? '_' : clean.slice(0, 200);
};

/**
 * Where a file of computer `machine` (its path there, Mac, Linux or Windows) is kept under `dir`:
 * a scratch file as `<machine>/<worktree>/.beluga/scratch/<rest>`, anything else as
 * `<machine>/files/<its whole path>`. Undefined for a path that isn't whole.
 */
export function copyPathOf(dir: string, machine: string, remote: string): string | undefined {
  const parts = remote.replace(/\\/g, '/').split('/');
  const whole = remote.startsWith('/') || /^[A-Za-z]:\//.test(remote.replace(/\\/g, '/')) || remote.startsWith('\\\\');
  if (!whole || parts.includes('..')) return undefined;
  const named = parts.filter((p) => p && p !== '.');
  if (!named.length) return undefined;
  const at = named.findIndex((p, i) => p === '.beluga' && named[i + 1] === 'scratch');
  const kept = at > 0 ? [named[at - 1]!, ...named.slice(at)] : ['files', ...named];
  return path.join(dir, folderOf(machine), ...kept.map(part));
}

/** Where a picture's preview (BLG-1424) is kept under `dir`: `<machine>/previews/<hash of its path>`, its version beside it. */
export function previewPathOf(dir: string, machine: string, remote: string): string {
  return path.join(dir, folderOf(machine), 'previews', createHash('sha256').update(remote).digest('hex').slice(0, 32));
}

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class FileCopies {
  /** Copies being fetched now, by where they go: two asks for one file share the fetch. */
  private readonly inFlight = new Map<string, Promise<Copy>>();
  /** When each copy was last checked against the computer. */
  private readonly checked = new Map<string, number>();
  private trimming?: Promise<void>;

  constructor(private readonly opts: FileCopiesOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /**
   * A local copy of `remote` on computer `machine` (named `name` in what it says), fetched through
   * `call` when it's not kept or changed there. Offline: the kept copy, else an error that says so.
   */
  async fetch(machine: string, name: string, remote: string, call: Call, opts: CopyOptions = {}): Promise<Copy> {
    const file = path.basename(remote.replace(/\\/g, '/'));
    if (isSecretPath(remote)) throw new Error(`${file} holds secrets, so it stays on ${name}`);
    const to = copyPathOf(this.opts.dir, machine, remote);
    if (!to) throw new Error(`Name the file on ${name} by its whole path`);
    const running = this.inFlight.get(to);
    if (running) return running;
    const job = this.get(name, file, remote, to, call, opts).finally(() => this.inFlight.delete(to));
    this.inFlight.set(to, job);
    return job;
  }

  private async get(name: string, file: string, remote: string, to: string, call: Call, opts: CopyOptions): Promise<Copy> {
    const kept = await fs.stat(to).catch(() => undefined);
    if (kept?.isFile() && this.now() - (this.checked.get(to) ?? -Infinity) < COPY_FRESH_MS) return this.used(to, kept.mtimeMs);
    let first: DownPiece;
    try {
      // Asked at the kept copy's end: an unchanged file answers with its size and time, no bytes.
      first = (await call('machines.download.piece', [remote, kept?.isFile() ? kept.size : 0])) as DownPiece;
    } catch (err) {
      if (kept?.isFile()) return { ...(await this.used(to, kept.mtimeMs)), offline: true };
      throw new Error(`Can’t get ${file}: ${this.why(err, name)}, and no copy of it is kept on this computer`);
    }
    const same = kept?.isFile() && first.total === kept.size && (first.mtime === undefined || Math.floor(kept.mtimeMs) === first.mtime);
    if (same) {
      this.checked.set(to, this.now());
      return this.used(to, kept!.mtimeMs);
    }
    if (opts.maxBytes !== undefined && first.total > opts.maxBytes) throw new Error(`${file} is too big to copy here on its own`);
    await this.download(remote, to, call, kept?.isFile() ? undefined : first);
    this.checked.set(to, this.now());
    this.trimSoon();
    return { path: to };
  }

  /**
   * A small preview of the picture `remote` on computer `machine` (BLG-1424), made there at most
   * `px` on its longest side: the whole file does not move. Kept here, and asked for again with the
   * version kept, so an unchanged picture comes with no bytes. Offline: the kept one, else an error.
   */
  async preview(machine: string, name: string, remote: string, px: number, call: Call): Promise<Copy> {
    const file = path.basename(remote.replace(/\\/g, '/'));
    if (isSecretPath(remote)) throw new Error(`${file} holds secrets, so it stays on ${name}`);
    const base = previewPathOf(this.opts.dir, machine, remote);
    const key = `${base}.preview`;
    const running = this.inFlight.get(key);
    if (running) return running;
    const job = this.getPreview(name, file, remote, base, px, call).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, job);
    return job;
  }

  private async getPreview(name: string, file: string, remote: string, base: string, px: number, call: Call): Promise<Copy> {
    const kept = await this.keptPreview(base);
    if (kept && this.now() - (this.checked.get(base) ?? -Infinity) < COPY_FRESH_MS) return this.used(kept.path, kept.mtimeMs);
    let got: Preview;
    try {
      got = (await call('machines.download.thumb', [remote, px, ...(kept ? [kept.have] : [])])) as Preview;
    } catch (err) {
      if (kept) return { ...(await this.used(kept.path, kept.mtimeMs)), offline: true };
      throw new Error(`Can’t show ${file}: ${this.why(err, name)}`);
    }
    if (got.same && kept) {
      this.checked.set(base, this.now());
      return this.used(kept.path, kept.mtimeMs);
    }
    if (got.same) throw new Error(`Can’t show ${file}: try again`);
    const to = `${base}${EXT[got.mime] ?? '.jpg'}`;
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    const tmp = `${to}.${process.pid}.part`;
    await fs.writeFile(tmp, Buffer.from(got.b64, 'base64'), { mode: 0o600 });
    await fs.rename(tmp, to);
    if (kept && kept.path !== to) await fs.rm(kept.path, { force: true });
    const have: PreviewHave = { total: got.total, mtime: got.mtime };
    await fs.writeFile(`${base}.json`, JSON.stringify(have), { mode: 0o600 });
    this.checked.set(base, this.now());
    this.trimSoon();
    return { path: to };
  }

  /** The preview kept for `base`, with the version of the picture it was made from. */
  private async keptPreview(base: string): Promise<{ path: string; mtimeMs: number; have: PreviewHave } | undefined> {
    const have = await fs
      .readFile(`${base}.json`, 'utf8')
      .then((t) => JSON.parse(t) as PreviewHave)
      .catch(() => undefined);
    if (!have || typeof have.total !== 'number' || typeof have.mtime !== 'number') return undefined;
    for (const ext of new Set(Object.values(EXT))) {
      const st = await fs.stat(`${base}${ext}`).catch(() => undefined);
      if (st?.isFile()) return { path: `${base}${ext}`, mtimeMs: st.mtimeMs, have: { total: have.total, mtime: have.mtime } };
    }
    return undefined;
  }

  /** What went wrong asking the computer, in words. */
  private why(err: unknown, name: string): string {
    const text = errorText(err);
    return /isn’t connected|offline|can’t be reached|timed? ?out|closed/i.test(text) ? `${name} can’t be reached right now` : text;
  }

  /** The kept copy, marked as used now (the least used go first). */
  private async used(to: string, mtimeMs: number): Promise<Copy> {
    await fs.utimes(to, this.now() / 1000, mtimeMs / 1000).catch(() => undefined);
    return { path: to };
  }

  /** The whole file into `to`, written beside it first so a half-done copy is never used. */
  private async download(remote: string, to: string, call: Call, first?: DownPiece): Promise<void> {
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    const tmp = `${to}.${process.pid}.part`;
    await fs.rm(tmp, { force: true });
    try {
      let mtime: number | undefined;
      for (let off = 0, piece = first; ; piece = undefined) {
        const got = piece ?? ((await call('machines.download.piece', [remote, off])) as DownPiece);
        const bytes = Buffer.from(got.b64, 'base64');
        await fs.appendFile(tmp, bytes, { mode: 0o600 });
        off += bytes.length;
        mtime = got.mtime ?? mtime;
        if (got.eof || off >= got.total) break;
        if (!bytes.length) throw new Error('The copy stopped moving; try again');
      }
      await fs.rename(tmp, to);
      const now = this.now() / 1000;
      await fs.utimes(to, now, mtime !== undefined ? mtime / 1000 : now);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  /** Everything kept for a computer goes (it was forgotten). */
  async clear(machine: string): Promise<void> {
    const folder = path.join(this.opts.dir, folderOf(machine));
    for (const k of this.checked.keys()) if (k.startsWith(folder + path.sep)) this.checked.delete(k);
    await fs.rm(folder, { recursive: true, force: true });
  }

  /** The cap kept, after a copy came in (one trim at a time). */
  private trimSoon(): void {
    this.trimming ??= this.trim()
      .catch((err: unknown) => this.opts.log?.(`machines: copies: ${errorText(err)}`))
      .finally(() => (this.trimming = undefined));
  }

  /** Over the cap: the least used copies go until it fits. */
  async trim(): Promise<void> {
    const cap = this.opts.maxBytes ?? COPIES_BYTES;
    const files: Array<{ file: string; bytes: number; used: number }> = [];
    const walk = async (dir: string): Promise<void> => {
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) {
          const st = await fs.stat(p).catch(() => undefined);
          if (st) files.push({ file: p, bytes: st.size, used: st.atimeMs });
        }
      }
    };
    await walk(this.opts.dir);
    let total = files.reduce((n, f) => n + f.bytes, 0);
    for (const f of [...files].sort((a, b) => a.used - b.used)) {
      if (total <= cap) break;
      if (this.inFlight.has(f.file)) continue;
      await fs.rm(f.file, { force: true });
      this.checked.delete(f.file);
      total -= f.bytes;
    }
  }
}
