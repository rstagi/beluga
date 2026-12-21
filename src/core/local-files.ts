import { existsSync, promises as fs, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../net/mesh/files.js';
import { isDotenvPath, isNeverSent, isSecretPath } from './shares.js';
import { freeName, moveToTrash } from './sync/fs-ops.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * This Mac's own files, for the Files page (BLG-1313): the usual places, any folder's contents, and
 * the everyday changes (a new folder, a rename, to the Trash, copies of files put in). Only you
 * reach these, from your own screens; credential stores and Beluga's own files stay out.
 */

export interface LocalEntry {
  readonly name: string;
  readonly path: string;
  readonly dir: boolean;
  readonly size: number;
  readonly mtime: number;
  readonly hidden?: boolean;
}

export interface LocalListing {
  readonly path: string;
  /** The folder above (none at the top of the disk). */
  readonly parent?: string;
  readonly entries: readonly LocalEntry[];
  /** More entries than are shown. */
  readonly truncated?: boolean;
}

export interface Place {
  readonly id: 'home' | 'desktop' | 'documents' | 'downloads' | 'icloud' | 'applications';
  readonly label: string;
  readonly path: string;
}

export interface Places {
  readonly home: string;
  /** Where Files opens: Desktop until you pick another folder. */
  readonly start: string;
  readonly places: readonly Place[];
}

const MAX_ENTRIES = 5000;
const realHome = (): string => process.env.HOME || os.homedir();

/** Off limits here: credential stores (~/.ssh, keychains) and Beluga's own private files. A project's .env is yours to see. */
function offLimits(abs: string, demoHome?: string): boolean {
  // The demo's pretend home is its own (in a test it may sit in Beluga's folder): only its secrets by name stay out.
  if (demoHome && (abs === demoHome || abs.startsWith(demoHome + path.sep))) return isSecretPath(path.relative(demoHome, abs)) && !isDotenvPath(abs);
  return isNeverSent(abs) || (isSecretPath(abs) && !isDotenvPath(abs));
}

/** A file or folder name someone typed: one name, nothing that climbs out. */
function checkName(name: string): string {
  const n = name.trim();
  if (!n || n === '.' || n === '..' || /[\\/:\0]/.test(n) || n.length > 255) throw new Error('Pick another name');
  return n;
}

export class LocalFiles {
  /** `dir`: where the start folder is kept (left out: only for this run). `home`: the demo's pretend one. */
  constructor(
    private readonly dir?: string,
    private readonly home?: string,
  ) {}

  private checked(abs: string): string {
    if (!path.isAbsolute(abs)) throw new Error('Give a whole path');
    const resolved = path.resolve(abs);
    if (offLimits(resolved, this.home)) throw new Error(`That is private to ${THIS_COMPUTER}`);
    return resolved;
  }

  private userHome(): string {
    return this.home ?? realHome();
  }

  private startPicked?: string;

  places(): Places {
    const home = this.userHome();
    const candidates: Place[] = [
      { id: 'desktop', label: 'Desktop', path: path.join(home, 'Desktop') },
      { id: 'documents', label: 'Documents', path: path.join(home, 'Documents') },
      { id: 'downloads', label: 'Downloads', path: path.join(home, 'Downloads') },
      { id: 'icloud', label: 'iCloud Drive', path: path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs') },
      { id: 'home', label: path.basename(home) || 'Home', path: home },
      ...(process.platform === 'darwin' && !this.home ? [{ id: 'applications' as const, label: 'Applications', path: '/Applications' }] : []),
    ];
    const places = candidates.filter((p) => p.id === 'home' || existsSync(p.path));
    return { home, start: this.start(places), places };
  }

  private start(places: readonly Place[]): string {
    const saved = this.startPicked ?? (this.dir ? (readJson(path.join(this.dir, 'browser.json')) as { start?: unknown } | undefined)?.start : undefined);
    if (typeof saved === 'string' && path.isAbsolute(saved) && existsSync(saved)) return saved;
    return places.find((p) => p.id === 'desktop')?.path ?? this.userHome();
  }

  /** Files opens here from now on. */
  setStart(abs: string): void {
    const dir = this.checked(abs);
    if (!statSync(dir).isDirectory()) throw new Error('Pick a folder');
    this.startPicked = dir;
    if (this.dir) writeJson(path.join(this.dir, 'browser.json'), { start: dir });
  }

  async list(abs: string, opts: { hidden?: boolean } = {}): Promise<LocalListing> {
    const dir = this.checked(abs);
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    const shown = dirents.filter((d) => (opts.hidden || !d.name.startsWith('.')) && !offLimits(path.join(dir, d.name), this.home));
    const entries = await Promise.all(
      shown.slice(0, MAX_ENTRIES).map(async (d): Promise<LocalEntry | undefined> => {
        const p = path.join(dir, d.name);
        const st = await fs.stat(p).catch(() => undefined);
        if (!st) return undefined;
        return { name: d.name, path: p, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: Math.round(st.mtimeMs), ...(d.name.startsWith('.') ? { hidden: true } : {}) };
      }),
    );
    const parent = path.dirname(dir);
    return {
      path: dir,
      ...(parent !== dir ? { parent } : {}),
      entries: entries.filter((e): e is LocalEntry => e !== undefined).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })),
      ...(shown.length > MAX_ENTRIES ? { truncated: true } : {}),
    };
  }

  /** A new folder in `parent` (named "untitled folder 2" when the name is taken): → its path. */
  async newFolder(parent: string, name = 'untitled folder'): Promise<string> {
    const at = await freeName(this.checked(parent), checkName(name));
    await fs.mkdir(at);
    return at;
  }

  /** Give a file or folder another name in the same folder: → its new path. */
  async rename(abs: string, name: string): Promise<string> {
    const from = this.checked(abs);
    const to = path.join(path.dirname(from), checkName(name));
    if (to === from) return to;
    if (existsSync(to) && to.toLowerCase() !== from.toLowerCase()) throw new Error(`${path.basename(to)} is already there`);
    this.checked(to);
    await fs.rename(from, to);
    return to;
  }

  /** To the Trash (it can be put back from there): → where it went. */
  async trash(abs: string): Promise<string> {
    const at = this.checked(abs);
    if (at === path.parse(at).root || at === this.userHome()) throw new Error('That can’t go to the Trash from here');
    return moveToTrash(at);
  }

  /** Copies of files or folders put in `dest` (a taken name gets a number): → the new paths. */
  async copyInto(sources: readonly string[], dest: string): Promise<string[]> {
    const into = this.checked(dest);
    const out: string[] = [];
    for (const src of sources) {
      const from = this.checked(src);
      if (into === from || into.startsWith(from + path.sep)) throw new Error(`Can’t copy ${path.basename(from)} into itself`);
      const to = await freeName(into, path.basename(from));
      await fs.cp(from, to, { recursive: true, preserveTimestamps: true, errorOnExist: true });
      out.push(to);
    }
    return out;
  }
}
