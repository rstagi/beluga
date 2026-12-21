import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProjectsConfig, ScratchEntry, WorkspaceRecord } from './types.js';

export { belugaHome } from '../core/home.js';
import { belugaHome } from '../core/home.js';

export const DEFAULT_ROOTS = ['Projects', 'projects', 'code', 'Code', 'dev', 'src', 'Developer', 'GitHub', 'repos', 'workspace'].map((d) => path.join(os.homedir(), d));

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    replaceFileSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Windows refuses to replace a file for a moment while another process reads it (Defender, the indexer, another reader). */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const REPLACE_WAITS_MS = [20, 50, 100, 200, 400, 800];
const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Put `from` in place of `to`. On Windows, a held file is tried again a few times (as graceful-fs
 * does): without this, a save (an archive's `archived: true`) could be lost and come back on restart.
 */
export function replaceFileSync(from: string, to: string, { platform = process.platform, move = renameSync, wait = pause }: { platform?: NodeJS.Platform; move?: (a: string, b: string) => void; wait?: (ms: number) => void } = {}): void {
  for (const ms of platform === 'win32' ? REPLACE_WAITS_MS : []) {
    try {
      return move(from, to);
    } catch (err) {
      if (!HELD.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
      wait(ms);
    }
  }
  move(from, to);
}

/** Small JSON-file persistence for projects, workspaces and per-workspace chat history. */
export class WorkspaceStore {
  constructor(readonly home: string = belugaHome()) {}

  get workspacesDir(): string {
    return path.join(this.home, 'workspaces');
  }

  /** Smart archives of worktrees: what's kept of each (see archive.ts). */
  get archivesDir(): string {
    return path.join(this.home, 'archives');
  }

  loadConfig(): ProjectsConfig {
    const raw = readJson<Partial<ProjectsConfig>>(path.join(this.home, 'projects.json'), {});
    return { roots: raw.roots ?? DEFAULT_ROOTS, projects: raw.projects ?? [], hidden: raw.hidden ?? [], ...(Array.isArray(raw.removed) && raw.removed.length ? { removed: raw.removed.filter((r): r is string => typeof r === 'string') } : {}), groups: raw.groups ?? [], scripts: raw.scripts ?? {}, approvedScripts: raw.approvedScripts ?? {}, ...(Array.isArray(raw.order) ? { order: raw.order.filter((k): k is string => typeof k === 'string') } : {}), ...(raw.gitDirs && typeof raw.gitDirs === 'object' ? { gitDirs: raw.gitDirs } : {}), ...(raw.movedTo && typeof raw.movedTo === 'object' ? { movedTo: raw.movedTo } : {}), ...(Array.isArray(raw.scratch) ? { scratch: scratchEntries(raw.scratch) } : {}), ...(movingOf(raw.moving) ?? {}) };
  }

  saveConfig(config: ProjectsConfig): void {
    writeJson(path.join(this.home, 'projects.json'), config);
  }

  loadRecords(): WorkspaceRecord[] {
    return readJson<{ workspaces?: WorkspaceRecord[] }>(path.join(this.home, 'workspaces.json'), {}).workspaces ?? [];
  }

  saveRecords(records: readonly WorkspaceRecord[]): void {
    writeJson(path.join(this.home, 'workspaces.json'), { workspaces: records });
  }

  historyFile(id: string): string {
    return path.join(this.home, 'history', `${id.replace(/[^\w.-]/g, '_')}.json`);
  }

  loadHistory<T>(id: string): T[] {
    return readJson<T[]>(this.historyFile(id), []);
  }

  saveHistory(id: string, items: readonly unknown[]): void {
    writeJson(this.historyFile(id), items);
  }

  /**
   * saveHistory off the main thread's way: the file is written aside, then put in place only if
   * `current()` still says so (a newer save may have come meanwhile).
   */
  async saveHistoryAsync(id: string, items: readonly unknown[], current: () => boolean = () => true): Promise<void> {
    const file = this.historyFile(id);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++asyncWrites}.tmp`;
    await writeFile(tmp, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
    if (!current()) return void (await rm(tmp, { force: true }));
    replaceFileSync(tmp, file);
  }
}

let asyncWrites = 0;

/** The scratch projects as projects.json has them (checked: an older Beluga, or a hand edit, may have written it). */
function scratchEntries(raw: readonly unknown[]): ScratchEntry[] {
  return raw.flatMap((r): ScratchEntry[] => {
    if (typeof r === 'string') return [{ root: r, at: 0 }];
    if (!r || typeof r !== 'object' || typeof (r as ScratchEntry).root !== 'string') return [];
    const e = r as ScratchEntry;
    return [{ root: e.root, at: typeof e.at === 'number' ? e.at : 0, ...(typeof e.purpose === 'string' ? { purpose: e.purpose.slice(0, 500) } : {}), ...(typeof e.archivedAt === 'number' ? { archivedAt: e.archivedAt } : {}), ...(e.told && typeof e.told.at === 'number' && typeof e.told.work === 'string' ? { told: { at: e.told.at, work: e.told.work.slice(0, 200) } } : {}) }];
  });
}

/** A cross-disk move a quit may have cut short (folder-move.ts): only when every path is there. */
function movingOf(raw: unknown): { moving: NonNullable<ProjectsConfig['moving']> } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  return typeof m.from === 'string' && typeof m.to === 'string' && typeof m.tmp === 'string' ? { moving: { from: m.from, to: m.to, tmp: m.tmp } } : undefined;
}
