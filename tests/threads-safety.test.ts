import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Its functions can be replaced one at a time (an ES module's own cannot).
vi.mock('../src/workspaces/git.js', async (load) => ({ ...(await load<object>()) }));
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { removeChatWorktrees } from '../src/core/chat-worktree-cleanup.js';
import type { Session } from '../src/core/session.js';
import { sentinelPlaces } from '../src/core/sentinel/launch.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { rowHolders } from '../src/core/threads/holder.js';
import { ThreadService } from '../src/core/threads/service.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import * as gitLib from '../src/workspaces/git.js';
import { inUse } from '../src/workspaces/leftovers.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { deletesSettled } from '../src/workspaces/others.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/**
 * What an archive or a delete of a chat must never lose or leave behind, on real repositories: work
 * nobody was told of, ignored files, commits with no branch, a thread still being made.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

let base: string;
let repo: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let toasts: string[];
let projectId: string;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-threads-safety-')));
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(path.join(repo, 'package.json'), '{}\n');
  writeFileSync(path.join(repo, '.gitignore'), '.env\nresults/\nnode_modules/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  store.dispatch({ type: 'prefs', prefs: { agentThreads: true } });
  toasts = [];
  manager = new WorkspaceManager(wsStore);
  ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: (t) => void toasts.push(t), intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), moveToTrash: async () => undefined });
  await ctl.refresh();
  projectId = manager.list.find((p) => p.root)!.id;
});

afterEach(() => void vi.restoreAllMocks());

const record = (parent: string, depth = 1, root = parent): ThreadRecord => ({ parent, parentTitle: 'Parent', root, depth, task: 'work', startedAt: 1, owed: [] });
const now = (id: string): Workspace | undefined => manager.find(id);
const all = (): Workspace[] => manager.list.flatMap((p) => p.workspaces);
const chat = async (title = 'Parent'): Promise<Workspace> => (await ctl.newChat(projectId, title, undefined, { quiet: true }))!;
const plainChat = async (): Promise<Workspace> => (await ctl.newChat('chats', 'Plain', undefined, { quiet: true }))!;
const thread = async (parent: Workspace, name: string, depth = 1): Promise<Workspace> => (await ctl.newWorktree(projectId, name, { quiet: true, thread: record(`ws:${parent.id}`, depth) }))!;
const hand = (parent: Workspace, name: string): string => {
  const dir = path.join(parent.path, '.beluga', 'scratch', name);
  git(repo, 'worktree', 'add', '-b', name, dir);
  return dir;
};
const commitIn = (dir: string, file: string): string => {
  writeFileSync(path.join(dir, file), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', `only here: ${file}`);
  return git(dir, 'rev-parse', 'HEAD').trim();
};
const branch = (name: string): boolean => git(repo, 'branch', '--list', name).trim() !== '';
const working = (id: string): void => void store.dispatch({ type: 'agent_event', owner: 'me', requestId: `r-${id}`, requester: 'me', event: 'started', text: '', ts: Date.now(), channel: `ws:${id}` } as never);

describe('worktrees made by hand in a chat’s folder', () => {
  it('one with ignored files of yours stays, and Beluga says so; what is made again does not hold it', async () => {
    const c = await plainChat();
    const env = hand(c, 'has-env');
    const built = hand(c, 'built');
    writeFileSync(path.join(env, '.env'), 'LOCAL=1\n');
    mkdirSync(path.join(built, 'node_modules', 'x'), { recursive: true });
    writeFileSync(path.join(built, 'node_modules', 'x', 'index.js'), '');
    await ctl.refresh();
    expect(await ctl.archive(c.id)).toBe(true);
    await deletesSettled();
    expect(readFileSync(path.join(env, '.env'), 'utf8')).toBe('LOCAL=1\n');
    expect(existsSync(built)).toBe(false);
    expect(toasts.at(-1)).toMatch(/Kept 1 worktree .*has-env.*ignored files/);
  });

  it('with Agent threads off they are not the chat’s: an archive and a delete leave them, with their rows', async () => {
    store.dispatch({ type: 'prefs', prefs: { agentThreads: false } });
    for (const how of ['archive', 'remove'] as const) {
      const c = await plainChat();
      const dir = hand(c, `by-hand-${how}`);
      await ctl.refresh();
      const row = all().find((w) => w.path === dir)!;
      expect(row.inChat).toBeUndefined();
      expect(rowHolders(store.getState()).has(row.id)).toBe(false);
      await ctl[how](c.id);
      await ctl.refresh();
      await deletesSettled();
      expect(existsSync(path.join(dir, 'a.txt'))).toBe(true);
      expect(store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.path === dir)?.archived).toBeFalsy();
    }
  });

  it('a delete looks again first: one made since the last look, with changes, stays', async () => {
    const c = await plainChat();
    await ctl.refresh();
    const dir = hand(c, 'late');
    writeFileSync(path.join(dir, 'mine.txt'), 'mine\n');
    await ctl.remove(c.id);
    await deletesSettled();
    expect(readFileSync(path.join(dir, 'mine.txt'), 'utf8')).toBe('mine\n');
    expect(toasts.at(-1)).toContain('late');
  });

  it.each(['archive', 'remove'] as const)('on %s, one whose commits left their branch since the last look stays', async (how) => {
    const c = await plainChat();
    const dir = hand(c, 'detached');
    await ctl.refresh();
    git(dir, 'checkout', '-q', '--detach');
    const sha = commitIn(dir, 'w.txt');
    await ctl[how](c.id);
    await deletesSettled();
    expect(existsSync(path.join(dir, 'w.txt'))).toBe(true);
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(sha);
  });

  it('the cleanup itself keeps one with no branch and one an agent works in', async () => {
    const c = await plainChat();
    const detached = hand(c, 'loose');
    const busy = hand(c, 'busy');
    git(detached, 'checkout', '-q', '--detach');
    commitIn(detached, 'only.txt');
    // The list still says it is on its branch: the folder is what counts.
    const list = [detached, busy].map((dir) => ({ id: dir, name: path.basename(dir), path: dir, projectRoot: repo, branch: path.basename(dir) }) as Workspace);
    const res = await removeChatWorktrees(list, (w) => w.name === 'busy', (_repo, job) => job());
    expect(res).toEqual({ removed: 0, kept: expect.arrayContaining(['loose', 'busy']) });
    expect([existsSync(detached), existsSync(busy)]).toEqual([true, true]);
  });

  it('one with no branch whose only own commit merges branches goes: a check’s combined worktree (BLG-1377)', async () => {
    const c = await plainChat();
    const task = hand(c, 'task');
    commitIn(task, 'task.txt');
    const combined = hand(c, 'combined');
    git(combined, 'checkout', '-q', '--detach');
    git(combined, '-c', 'user.email=t@t', '-c', 'user.name=T', 'merge', '-q', '--no-ff', '--no-edit', 'task');
    const list = [combined].map((dir) => ({ id: dir, name: path.basename(dir), path: dir, projectRoot: repo }) as Workspace);
    expect(await removeChatWorktrees(list, () => false, (_repo, job) => job())).toEqual({ removed: 1, kept: [] });
    expect(existsSync(combined)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('no answer about who works in a folder reads as “somebody does”', async () => {
    const dir = path.join(base, 'used');
    mkdirSync(dir);
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const was = process.env.PATH;
    expect(await inUse(dir)).toBe(false);
    const proc = spawn('/bin/sleep', ['60'], { cwd: dir });
    try {
      process.env.PATH = `${bin}:${was}`;
      expect(await inUse(dir)).toBe(true);
    } finally {
      process.env.PATH = was;
      proc.kill();
    }
  });
});

describe('deleting a chat with threads', () => {
  it('a chat that cannot go keeps its threads: nothing of them is touched', async () => {
    const out = path.join(base, 'elsewhere');
    git(repo, 'worktree', 'add', '-b', 'theirs', out);
    await ctl.refresh();
    manager.setModel(all().find((w) => w.path === out)!.id, 'opus');
    await ctl.refresh();
    const parent = all().find((w) => w.path === out)!;
    writeFileSync(path.join(out, 'dirty.txt'), 'x');
    const kid = await thread(parent, 'kid');
    commitIn(kid.path, 'k.txt');
    const before = now(kid.id)!.thread;
    expect(await ctl.remove(parent.id, { told: [kid.id] })).toBe(false);
    expect(now(parent.id)).toBeDefined();
    expect(now(kid.id)!.thread).toEqual(before);
    expect(existsSync(path.join(kid.path, 'k.txt'))).toBe(true);
    expect(branch(kid.branch!)).toBe(true);
  });

  it('work in a thread that nobody named stops the delete, with the reason; named, it goes', async () => {
    const parent = await chat();
    const files = await thread(parent, 'files');
    const commits = await thread(files, 'commits', 2);
    await ctl.refresh();
    // Since the last look, so no list knows of it.
    writeFileSync(path.join(files.path, 'new.txt'), 'mine\n');
    commitIn(commits.path, 'k.txt');
    expect(await ctl.remove(parent.id)).toBe(false);
    expect(toasts.at(-1)).toContain('files (1 uncommitted file)');
    expect(toasts.at(-1)).toContain('commits (1 commit pushed nowhere)');
    expect(toasts.at(-1)).toContain('Beluga deleted nothing');
    for (const w of [parent, files, commits]) expect(now(w.id)!.archived).toBeFalsy();
    expect(await ctl.remove(parent.id, { told: [files.id] })).toBe(false);
    expect(await ctl.remove(parent.id, { told: [files.id, commits.id] })).toBe(true);
    for (const w of [parent, files, commits]) expect(now(w.id)).toBeUndefined();
    expect(branch(commits.branch!)).toBe(false);
  });

  it('an archived thread’s uncommitted work counts', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    writeFileSync(path.join(kid.path, 'new.txt'), 'mine\n');
    await ctl.archive(parent.id);
    expect(await ctl.deleteLoss(kid.id)).toEqual({ files: 1, unpushed: 0 });
    expect(await ctl.remove(parent.id)).toBe(false);
    expect(await ctl.remove(parent.id, { told: [kid.id] })).toBe(true);
  });

  it('a check that fails or never answers is no “nothing to lose”', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    vi.spyOn(manager, 'deleteLoss').mockRejectedValueOnce(new Error('git is stuck'));
    expect(await ctl.remove(parent.id)).toBe(false);
    expect(toasts.at(-1)).toMatch(/kid \(Beluga could not check it\)/);
    expect(now(kid.id)).toBeDefined();
    vi.spyOn(manager, 'deletePlan').mockRejectedValueOnce(new Error('git is stuck'));
    await expect(ctl.deletePlan(kid.id)).rejects.toThrow('git is stuck');
  });

  it('judges each thread again as it goes: work it got meanwhile keeps it, on its own', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    const real = manager.remove.bind(manager);
    vi.spyOn(manager, 'remove').mockImplementation(async (id) => {
      await real(id);
      if (id === parent.id) writeFileSync(path.join(kid.path, 'last-words.txt'), 'x');
    });
    expect(await ctl.remove(parent.id)).toBe(true);
    expect(now(kid.id)!.thread).toMatchObject({ parentGone: true });
    expect(existsSync(path.join(kid.path, 'last-words.txt'))).toBe(true);
    expect(toasts.at(-1)).toContain('kid');
  });

  it('when git cannot list the worktrees, a chat with one in its folder stays, and Beluga says so', async () => {
    for (const on of [true, false]) {
      store.dispatch({ type: 'prefs', prefs: { agentThreads: on } });
      const c = await plainChat();
      const dir = hand(c, `unlisted-${on}`);
      writeFileSync(path.join(dir, 'mine.txt'), 'mine\n');
      const other = await plainChat();
      const list = vi.spyOn(gitLib, 'listWorktrees').mockRejectedValue(new Error('git is stuck'));
      expect(await ctl.remove(c.id)).toBe(false);
      expect(now(c.id)).toBeDefined();
      expect(readFileSync(path.join(dir, 'mine.txt'), 'utf8')).toBe('mine\n');
      expect(toasts.at(-1)).toMatch(/could not list the worktrees of “app”.*deleted nothing/);
      // A chat with no worktree in its folder has nothing that is unknown.
      expect(await ctl.remove(other.id)).toBe(true);
      list.mockRestore();
      await ctl.refresh();
    }
  });

  it.each(['archive', 'remove'] as const)('a %s that breaks off brings the chat and its threads back into view', async (how) => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    const shown = (): string[] => store.getState().projects.flatMap((p) => p.workspaces).filter((w) => !w.archived && [parent.id, kid.id].includes(w.id)).map((w) => w.id);
    vi.spyOn(ctl, how === 'remove' ? 'refresh' : ('takeFamily' as never)).mockRejectedValueOnce(new Error('EMFILE: too many open files') as never);
    expect(await ctl[how](parent.id).catch(() => false)).toBe(false);
    expect(shown().sort()).toEqual([parent.id, kid.id].sort());
    if (how === 'remove') expect(toasts.at(-1)).toMatch(/Couldn’t delete Parent: EMFILE/);
  });

  it('a typed or old call with “keep” is refused for an archive and for a delete', async () => {
    const archive = vi.fn();
    const remove = vi.fn();
    const session = { workspaces: { archive, remove } } as unknown as Session;
    expect(() => HANDLERS['workspaces.archive'](session, 'x', false, { children: 'keep' })).toThrow(/did nothing/);
    expect(() => HANDLERS['workspaces.remove'](session, 'x', { children: 'keep' })).toThrow(/did nothing/);
    expect([archive.mock.calls, remove.mock.calls]).toEqual([[], []]);
  });
});

describe('links that go round in a circle', () => {
  it.each(['archive', 'remove'] as const)('%s ends', async (how) => {
    const a = await chat('A');
    const b = await thread(a, 'b');
    const c = await thread(b, 'c', 2);
    ctl.setThread(a.id, record(`ws:${c.id}`));
    const both = await Promise.all([ctl[how](a.id), ctl[how](b.id)]);
    expect(both).toEqual([true, true]);
    expect([a, b, c].map((w) => now(w.id)?.archived ?? 'gone')).toEqual(how === 'archive' ? [true, true, true] : ['gone', 'gone', 'gone']);
    if (how === 'archive') {
      await ctl.restore(a.id);
      expect([a, b, c].map((w) => Boolean(now(w.id)!.archived))).toEqual([false, false, false]);
    }
  });
});

describe('a thread still being made while its chat goes', () => {
  const service = (gate: Promise<void>, asks: string[]): ThreadService =>
    new ThreadService({
      store,
      selfId: () => 'me',
      projects: () => manager.list,
      find: (id) => manager.find(id),
      setThread: (id, t) => ctl.setThread(id, t),
      newWorktree: async (p, n, o) => {
        await gate;
        return ctl.newWorktree(p, n, { quiet: true, ...o });
      },
      newChat: (p, t, o) => ctl.newChat(p, t, undefined, { quiet: true, ...o }),
      setAgent: () => undefined,
      setEffort: () => undefined,
      ask: (_prompt, channel) => void asks.push(channel),
      stopRun: () => undefined,
      runsAgent: () => true,
      canSteer: () => true,
      wake: () => undefined,
      hasMacChat: () => true,
      leaving: (id) => ctl.isLeaving(id),
      goWith: (child, parent) => ctl.goWith(child, parent),
      terminalDriving: () => false,
      followPick: () => undefined,
    });
  const kids = (): Workspace[] => all().filter((w) => w.thread);

  it.each([['during', false], ['after', true]] as const)('%s its archive: it never starts, goes with the chat and comes back with it', async (_when, after) => {
    const parent = await chat();
    let open!: () => void;
    const asks: string[] = [];
    const threads = service(new Promise<void>((r) => (open = r)), asks);
    const started = threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title: 'Late' }).then(() => 'started', (e: Error) => e.message);
    const archived = ctl.archive(parent.id);
    if (after) await archived;
    open();
    expect(await started).toMatch(/archived/);
    expect(await archived).toBe(true);
    expect(asks).toEqual([]);
    expect(kids()).toHaveLength(1);
    expect(kids()[0]).toMatchObject({ archived: true, archivedWith: parent.id, thread: { owed: [], outcome: { state: 'stopped' } } });
    await ctl.restore(parent.id);
    expect(kids()[0]!.archived).toBeFalsy();
    threads.stop();
  });

  it('a delete leaves no worktree behind', async () => {
    const parent = await chat();
    let open!: () => void;
    const asks: string[] = [];
    const threads = service(new Promise<void>((r) => (open = r)), asks);
    const started = threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title: 'Late' }).catch(() => undefined);
    await ctl.remove(parent.id);
    open();
    await started;
    await deletesSettled();
    expect(asks).toEqual([]);
    expect(kids()).toEqual([]);
    threads.stop();
  });

  it('when the archive fails, the thread starts as asked', async () => {
    const parent = await chat();
    let open!: () => void;
    const asks: string[] = [];
    const threads = service(new Promise<void>((r) => (open = r)), asks);
    vi.spyOn(manager, 'archive').mockRejectedValueOnce(new Error('locked'));
    const started = threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title: 'Late' });
    const archived = ctl.archive(parent.id);
    open();
    expect(await archived).toBe(false);
    expect(await started).toContain('Started thread');
    expect(asks).toHaveLength(1);
    threads.stop();
  });
});

describe('who decides for the whole family', () => {
  it('Your Mac’s archive asks when only a thread works', async () => {
    const lead = (await ctl.newWorktree(projectId, 'lead', { quiet: true }))!;
    const kid = await thread(lead, 'kid');
    working(kid.id);
    const mac = new MacAssistant({ store, dir: path.join(base, 'assist'), selfId: () => 'me', archiveWorktree: (id: string) => ctl.archive(id) } as never);
    const tools = mac.tools() as unknown as { archiveWorktree(a: { worktree: string; confirmed?: boolean }): Promise<string> };
    await expect(tools.archiveWorktree({ worktree: lead.id })).rejects.toThrow(/kid.*confirmed: true/s);
    expect(now(lead.id)!.archived).toBeFalsy();
    await tools.archiveWorktree({ worktree: lead.id, confirmed: true });
    expect(now(kid.id)!.archived).toBe(true);
    mac.stop();
  });

  it('a sentinel run’s chat with threads is archived, not deleted, when its run is deleted', async () => {
    const run = await chat('Run chat');
    const kid = await thread(run, 'kid');
    const sha = commitIn(kid.path, 'k.txt');
    const alone = await chat('No threads');
    const places = sentinelPlaces({ store, workspaces: ctl, host: { stopRun: () => undefined } } as unknown as Session)!;
    expect(await places.deleteChat!(`ws:${run.id}`)).toBe('archived');
    expect([now(run.id)!.archived, now(kid.id)!.archived]).toEqual([true, true]);
    expect(git(repo, 'rev-parse', kid.branch!).trim()).toBe(sha);
    // Asked again: still nothing is deleted.
    expect(await places.deleteChat!(`ws:${run.id}`)).toBe('archived');
    expect(now(kid.id)).toBeDefined();
    expect(await places.deleteChat!(`ws:${alone.id}`)).toBe('deleted');
    expect(now(alone.id)).toBeUndefined();
  });

  it('a run’s chat that Beluga may not put away yet is not called put away', async () => {
    const run = await chat('Run chat');
    const kid = await thread(run, 'kid');
    const places = sentinelPlaces({ store, workspaces: ctl, host: { stopRun: () => undefined } } as unknown as Session)!;
    working(kid.id);
    expect(await places.putAway!(`ws:${run.id}`)).toBe(false);
    store.dispatch({ type: 'agent_event', owner: 'me', requestId: `r-${kid.id}`, requester: 'me', event: 'done', text: 'ok', ts: Date.now(), channel: `ws:${kid.id}` } as never);
    expect(await places.putAway!(`ws:${run.id}`)).toBe(true);
  });

  it('a plan’s chat that stays open for its thread says so', async () => {
    const home = await chat('Plan chat');
    const kid = await thread(home, 'kid');
    working(kid.id);
    expect(await ctl.retire(home.id)).toBe(false);
    expect(toasts.at(-1)).toMatch(/Plan chat.*stays open.*thread/);
  });
});
