import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { endProcess } from '../claude/claude-process.js';
import { codexCommand } from '../codex/app-server.js';
import { samePath } from '../claude/claude-sessions.js';
import { findOpenCode, type OpenCodeGeneration, openCodeGeneration } from './connection.js';
import { openCode } from './models.js';

/** An OpenCode session id ("ses_…"). */
const SESSION_ID = /^ses_[\w-]{1,100}$/;
const SERVE_TIMEOUT_MS = 20_000;
const ASK_TIMEOUT_MS = 10_000;

/** A running OpenCode server: where it answers, and how it stops. */
export interface OpenCodeServer {
  readonly url: string;
  readonly stop: () => Promise<void>;
}

/**
 * A short-lived `opencode serve` on a free local port, in `cwd` (OpenCode files a repo's sessions,
 * its worktrees' too, under the project it finds there). No password: it is ours, for this only.
 */
export async function serveOpenCode(cwd: string, bin: string): Promise<OpenCodeServer> {
  const pure = (await openCodeGeneration(bin)) === 1 ? ['--pure'] : [];
  const how = codexCommand(bin, ['serve', '--hostname', '127.0.0.1', '--port', '0', ...pure]);
  const env = { ...process.env };
  delete env.OPENCODE_SERVER_PASSWORD;
  const child = spawn(how.command, [...how.args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: how.shell });
  const stop = (): Promise<void> => endProcess(child);
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let said = '';
      const timer = setTimeout(() => reject(new Error('OpenCode’s server didn’t start')), SERVE_TIMEOUT_MS);
      const read = (chunk: Buffer): void => {
        said += chunk.toString('utf8');
        const m = /listening on (https?:\/\/[^\s]+)/.exec(said);
        if (m) clearTimeout(timer), resolve(m[1]!.replace(/\/$/, ''));
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('error', (err) => (clearTimeout(timer), reject(err)));
      child.once('exit', () => (clearTimeout(timer), reject(new Error('OpenCode’s server stopped'))));
    });
    return { url, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function ask<T>(url: string, init?: RequestInit): Promise<T | undefined> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(ASK_TIMEOUT_MS) }).catch(() => undefined);
  return res?.ok ? ((await res.json().catch(() => undefined)) as T | undefined) : undefined;
}

/** What to archive or bring back: a chat's sessions, and with `folder`, every session that ran there. `cwd`: a folder that's still there, in the same project. */
export interface OpenCodeSessionsRequest {
  readonly sessionIds: readonly string[];
  readonly cwd: string;
  readonly folder?: string;
}

type Run = typeof openCode;
const MAX_PAGES = 50;

/** OpenCode 2's sessions for a query (`opencode api get /api/session?…`), every page of them. */
async function apiSessions(bin: string, run: Run, cwd: string, query: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const out = await run(bin, ['api', 'get', `/api/session?${query}&limit=100${cursor}`], ASK_TIMEOUT_MS, cwd);
    let got: { data?: Array<{ id?: unknown }>; cursor?: { next?: unknown } } = {};
    try {
      got = out ? (JSON.parse(out) as typeof got) : {};
    } catch {
      break;
    }
    for (const s of got.data ?? []) if (typeof s.id === 'string' && SESSION_ID.test(s.id)) ids.push(s.id);
    if (!got.data?.length || typeof got.cursor?.next !== 'string') break;
    cursor = `&cursor=${encodeURIComponent(got.cursor.next)}`;
  }
  return ids;
}

/**
 * OpenCode 2: archive or bring back a chat's sessions with its subagents', through `opencode api`
 * (its background service; no server of ours). Its own archive takes one session, never its children.
 * → how many it changed.
 */
async function setArchivedByApi(req: OpenCodeSessionsRequest, archived: boolean, bin: string, run: Run): Promise<number> {
  const ids = [...new Set(req.sessionIds.filter((id) => SESSION_ID.test(id)))];
  // shortcut: OpenCode matches a directory by its exact spelling, upgrade if one of ours is filed under another.
  if (req.folder) for (const id of await apiSessions(bin, run, req.cwd, `directory=${encodeURIComponent(req.folder)}`)) if (!ids.includes(id)) ids.push(id);
  // The whole tree: a subagent can start its own.
  for (let i = 0; i < ids.length; i++) for (const kid of await apiSessions(bin, run, req.cwd, `parentID=${ids[i]!}`)) if (!ids.includes(kid)) ids.push(kid);
  let changed = 0;
  for (const id of ids) if ((await run(bin, ['api', 'patch', `/api/session/${id}`, '-d', JSON.stringify({ archived })], ASK_TIMEOUT_MS, req.cwd)) !== undefined) changed++;
  return changed;
}

interface Options {
  readonly bin?: string;
  /** Which OpenCode `bin` is; unset: asked of it. */
  readonly generation?: OpenCodeGeneration;
  /** Runs `opencode <args>` (tests: a fake). */
  readonly run?: Run;
}

/**
 * Bring back in OpenCode what `archiveOpenCodeSessions` put away (a restored chat's): the same
 * sessions, active again. OpenCode 1's server can't do this (it takes a time, never "none"), so
 * there it goes through `opencode db`. → whether OpenCode took it.
 */
export async function restoreOpenCodeSessions(req: OpenCodeSessionsRequest, opts: Options = {}): Promise<boolean> {
  const bin = opts.bin ?? findOpenCode();
  const run = opts.run ?? openCode;
  const roots = req.sessionIds.filter((id) => SESSION_ID.test(id));
  if (!bin || !existsSync(req.cwd) || (!roots.length && !req.folder)) return false;
  if ((opts.generation ?? (await openCodeGeneration(bin))) === 2) return (await setArchivedByApi(req, false, bin, run)) > 0;
  const out = await run(bin, ['db', 'SELECT id, parent_id, directory FROM session WHERE time_archived IS NOT NULL', '--format', 'json'], ASK_TIMEOUT_MS, req.cwd);
  let rows: Array<{ id?: unknown; parent_id?: unknown; directory?: unknown }> = [];
  try {
    rows = out ? (JSON.parse(out.slice(Math.max(0, out.indexOf('[')))) as typeof rows) : [];
  } catch {
    return false;
  }
  const ids = new Set(roots);
  if (req.folder) for (const r of rows) if (typeof r.id === 'string' && typeof r.directory === 'string' && samePath(r.directory, req.folder)) ids.add(r.id);
  // Subagents' under them, however deep: until a pass adds none.
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) {
      if (typeof r.id !== 'string' || typeof r.parent_id !== 'string' || !ids.has(r.parent_id) || ids.has(r.id)) continue;
      ids.add(r.id);
      grew = true;
    }
  }
  const safe = [...ids].filter((id) => SESSION_ID.test(id));
  if (!safe.length) return false;
  // shortcut: OpenCode's own table and column names, upgrade when its server can clear `time.archived`.
  return (await run(bin, ['db', `UPDATE session SET time_archived = NULL WHERE id IN (${safe.map((id) => `'${id}'`).join(', ')})`], ASK_TIMEOUT_MS, req.cwd)) !== undefined;
}

type Listed = { readonly id?: unknown; readonly directory?: unknown; readonly time?: { readonly archived?: unknown } };

/**
 * Archive a conversation in OpenCode itself (B2-168), so OpenCode no longer lists it as active: its
 * session, every subagent's session under it (OpenCode archives only the one session it's asked
 * about), and with `folder`, every session that ran in that folder (an archived worktree's).
 * OpenCode 1: through a short-lived server of ours; OpenCode 2: through `opencode api`. → how many it archived.
 */
export async function archiveOpenCodeSessions(req: OpenCodeSessionsRequest, opts: Options & { readonly serve?: (cwd: string, bin: string) => Promise<OpenCodeServer>; readonly now?: number } = {}): Promise<number> {
  const bin = opts.bin ?? findOpenCode();
  const roots = req.sessionIds.filter((id) => SESSION_ID.test(id));
  if (!bin || !existsSync(req.cwd) || (!roots.length && !req.folder)) return 0;
  if ((opts.generation ?? (await openCodeGeneration(bin))) === 2) return setArchivedByApi(req, true, bin, opts.run ?? openCode);
  const server = await (opts.serve ?? serveOpenCode)(req.cwd, bin);
  try {
    const q = `directory=${encodeURIComponent(req.cwd)}`;
    if (req.folder) {
      const listed = (await ask<Listed[]>(`${server.url}/session?${q}`)) ?? [];
      for (const s of listed) if (typeof s.id === 'string' && typeof s.directory === 'string' && samePath(s.directory, req.folder)) roots.push(s.id);
    }
    // The whole tree: a subagent can start its own.
    const ids = [...new Set(roots)];
    for (let i = 0; i < ids.length; i++) {
      const kids = (await ask<Listed[]>(`${server.url}/session/${encodeURIComponent(ids[i]!)}/children?${q}`)) ?? [];
      for (const k of kids) if (typeof k.id === 'string' && !ids.includes(k.id)) ids.push(k.id);
    }
    const at = opts.now ?? Date.now();
    let archived = 0;
    for (const id of ids) {
      const done = await ask(`${server.url}/session/${encodeURIComponent(id)}?${q}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ time: { archived: at } }) });
      if (done) archived++;
    }
    return archived;
  } finally {
    await server.stop();
  }
}
