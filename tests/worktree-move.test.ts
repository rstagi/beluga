import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { worktreeMover } from '../src/core/worktree-move.js';
import { API } from '../src/ipc/api.js';
import { MoveAsk, type MoveCaller } from '../src/machines/move-plan.js';
import { continueOn } from '../src/machines/move.js';
import { commitAll } from '../src/workspaces/git.js';
import type { Workspace, WorkspaceRecord } from '../src/workspaces/types.js';

/** BLG-808, BLG-1413: Continue On moves a worktree with its branch, its conversation, its changes not committed and its scratch folder. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();

/** A computer: a project (a real repo without an origin), its worktrees, their saved conversations. */
function computer(name: string) {
  const root = mkdtempSync(path.join(tmpdir(), `move-${name}-`));
  dirs.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'start');
  const store = new Store(initialState('room'));
  const workspaces: Workspace[] = [];
  const publish = (): void => store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'bob-api', root, base: 'main', workspaces: [...workspaces] }] });
  publish();
  const histories = new Map<string, readonly unknown[]>();
  let n = 0;
  const add = (ws: Partial<WorkspaceRecord> & { name: string; branch: string; path: string }): Workspace => {
    const w = { id: `${name}-w${++n}`, projectId: 'p', projectRoot: root, kind: 'worktree', createdAt: 0, external: false, ...ws } as unknown as Workspace;
    workspaces.push(w);
    publish();
    return w;
  };
  const patch = (id: string, p: Partial<WorkspaceRecord>): void => {
    const i = workspaces.findIndex((w) => w.id === id);
    workspaces[i] = { ...workspaces[i]!, ...p } as Workspace;
    publish();
  };
  const controller = {
    manager: {
      find: (id: string) => workspaces.find((w) => w.id === id),
      loadHistory: (id: string) => histories.get(id) ?? [],
      saveHistory: (id: string, items: readonly unknown[]) => void histories.set(id, items),
      createWorktreeOn: async (_p: string, wsName: string, branch: string, extra: Partial<WorkspaceRecord>) => {
        const dir = path.join(root, '..', `${path.basename(root)}-${wsName}-${n + 1}`);
        dirs.push(dir);
        git(root, 'worktree', 'add', '-q', dir, branch);
        return add({ name: wsName, branch, path: dir, ...extra });
      },
      markContinuedOn: (id: string, to: string) => patch(id, { continuedOn: to }),
      // A chat's own worktree (BLG-1616), and a chat made here.
      primaryOf: (chat: { worktrees?: readonly string[] }) => (chat.worktrees ?? []).map((id) => workspaces.find((w) => w.id === id)).find((w) => w && !w.archived),
      createChat: async (_p: string, title: string) => {
        const dir = mkdtempSync(path.join(tmpdir(), 'move-chat-'));
        dirs.push(dir);
        return add({ name: title, branch: '', path: dir, kind: 'chat' });
      },
      markContinuedFrom: (id: string, from: string, carryFrom: string) => patch(id, { continuedFrom: from, carryFrom }),
      setAgent: () => undefined,
      setModel: () => undefined,
      // As the real one: what came along stays out of the commit.
      commitAll: async (id: string, message: string, opts: { orAsBeluga?: boolean }) => {
        const w = workspaces.find((x) => x.id === id)!;
        return commitAll(w.path, message, { ...opts, leave: w.carried?.files.map((f) => f.path) ?? [] });
      },
    },
    // Archiving takes its folder away (its branch stays), as the real one does.
    archive: async (id: string) => {
      const w = workspaces.find((x) => x.id === id)!;
      if (w.kind === 'worktree') git(root, 'worktree', 'remove', '--force', w.path);
      patch(id, { archived: true });
      return true;
    },
    refresh: async () => undefined,
  } as unknown as WorkspaceController;
  /** A worktree here on beluga/<wsName> with one commit, and what was said in it. */
  const worktree = (wsName: string): Workspace => {
    const dir = path.join(root, '..', `${path.basename(root)}-${wsName}`);
    dirs.push(dir);
    git(root, 'worktree', 'add', '-q', '-b', `beluga/${wsName}`, dir);
    writeFileSync(path.join(dir, 'lexer.ts'), 'export const lex = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'lexer');
    const w = add({ name: wsName, branch: `beluga/${wsName}`, path: dir });
    histories.set(w.id, [
      { id: 'h1', type: 'chat', channel: `ws:${w.id}`, from: 'p-me', name: 'Kay', text: 'write the lexer', ts: 1, byAgent: false },
      { id: 'h2', type: 'chat', channel: `ws:${w.id}`, from: 'p-me', name: 'Claude', text: 'Lexer done.', ts: 2, byAgent: true },
    ]);
    return w;
  };
  const session = { store, workspaces: controller };
  const caller: MoveCaller & { fail?: string } = {
    async call(method: string, ...args: unknown[]) {
      if (caller.fail === method) throw new Error(`${method} failed`);
      const parsed = API[method as keyof typeof API].args.parse(args) as unknown[];
      const m = worktreeMover(store, controller);
      const fn = { 'workspaces.moveCheck': m.check, 'workspaces.movePack': m.packOut, 'workspaces.moveChunk': m.chunk, 'workspaces.moveReceive': m.receive, 'workspaces.moveLand': m.landIn, 'workspaces.moveDone': m.done, 'workspaces.moveUndo': m.undo }[method] as ((...a: unknown[]) => unknown) | undefined;
      if (!fn) throw new Error(`not faked: ${method}`);
      return fn.apply(m, parsed);
    },
  };
  /** A chat (BLG-1616: a Slack mention's on a factory), working in `tree` when given, and what was said in it. */
  const chat = (title: string, tree?: Workspace): Workspace => {
    const dir = mkdtempSync(path.join(tmpdir(), 'move-chat-'));
    dirs.push(dir);
    const c = add({ name: title, branch: '', path: dir, kind: 'chat', ...(tree ? { worktrees: [tree.id] } : {}) });
    if (tree) patch(tree.id, { chat: c.id });
    histories.set(c.id, [{ id: 'c1', type: 'chat', channel: `ws:${c.id}`, from: 'p-me', name: 'Kay', text: 'fix the login', ts: 1, byAgent: false }]);
    return c;
  };
  return { root, store, workspaces, histories, caller, worktree, chat, session };
}

const go = (a: ReturnType<typeof computer>, b: ReturnType<typeof computer>, id: string, extra: Partial<Parameters<typeof continueOn>[0]> = {}) =>
  continueOn({ from: a.caller, to: b.caller, workspaceId: id, fromPlace: { name: 'This Mac' }, toPlace: { id: '0123456789abcdef', name: 'build-box' }, projectThere: async () => 'p', sleep: async () => undefined, ...extra });

describe('Continue On another computer (BLG-808)', () => {
  it('moves a worktree with its branch and its conversation; the old one is archived only after', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('lexer');
    const made = await go(a, b, ws.id);
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(there).toMatchObject({ branch: 'beluga/lexer', continuedFrom: 'This Mac', carryFrom: 'your agent on This Mac' });
    expect(git(there.path, 'log', '-1', '--format=%s')).toBe('lexer');
    const said = b.histories.get(made) as LogItem[];
    expect(said.filter((l) => l.type === 'chat').map((l) => (l as { text: string }).text)).toEqual(['write the lexer', 'Lexer done.']);
    expect(said.every((l) => l.channel === `ws:${made}`)).toBe(true);
    expect(a.workspaces.find((w) => w.id === ws.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });
  });

  it('moves a chat with its own worktree: the chat’s conversation, the worktree’s branch; both archived there (BLG-1616)', async () => {
    const a = computer('box');
    const b = computer('mac');
    const tree = a.worktree('login');
    const c = a.chat('fix the login', tree);
    const made = await go(a, b, c.id);
    const here = b.workspaces.find((w) => w.id === made)!;
    expect(here).toMatchObject({ kind: 'worktree', branch: 'beluga/login', continuedFrom: 'This Mac' });
    const said = (b.histories.get(made) as LogItem[]).filter((l) => l.type === 'chat').map((l) => (l as { text: string }).text);
    expect(said).toEqual(['fix the login']);
    expect(a.workspaces.find((w) => w.id === c.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });
    expect(a.workspaces.find((w) => w.id === tree.id)).toMatchObject({ archived: true });
  });

  it('moves a chat with no worktree as a chat, with no project asked for there (BLG-1616)', async () => {
    const a = computer('box');
    const b = computer('mac');
    const c = a.chat('what does login do');
    const made = await go(a, b, c.id, { projectThere: async () => Promise.reject(new Error('no project for a chat')) });
    expect(b.workspaces.find((w) => w.id === made)).toMatchObject({ kind: 'chat', continuedFrom: 'This Mac', carryFrom: 'your agent on This Mac' });
    expect((b.histories.get(made) as LogItem[]).some((l) => l.type === 'chat')).toBe(true);
    expect(a.workspaces.find((w) => w.id === c.id)).toMatchObject({ archived: true });
  });

  it('carries changes not committed and its scratch folder there, without committing them, and back again (BLG-1413)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    const head = git(ws.path, 'rev-parse', 'HEAD');
    writeFileSync(path.join(ws.path, 'lexer.ts'), 'export const lex = 2;\n');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    writeFileSync(path.join(ws.path, 'logo.bin'), Buffer.from([0, 255, 1, 254, 0, 10]));
    git(ws.path, 'add', 'logo.bin');
    mkdirSync(path.join(ws.path, '.beluga/scratch/shots'), { recursive: true });
    writeFileSync(path.join(ws.path, '.beluga/scratch/shots/01-home.png'), Buffer.from([137, 80, 78, 71]));
    writeFileSync(path.join(ws.path, '.beluga/scratch/notes.md'), '# notes\n');

    const made = await go(a, b, ws.id);
    const there = b.workspaces.find((w) => w.id === made)!;
    // Nothing was committed: the same commit there, the changes waiting as they were.
    expect(git(there.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(a.root, 'rev-parse', 'beluga/parser')).toBe(head);
    expect(readFileSync(path.join(there.path, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect(readFileSync(path.join(there.path, 'parser.ts'), 'utf8')).toBe('export const parse = 2;\n');
    expect([...readFileSync(path.join(there.path, 'logo.bin'))]).toEqual([0, 255, 1, 254, 0, 10]);
    expect(git(there.path, 'status', '--porcelain', '--', 'lexer.ts', 'parser.ts', 'logo.bin').split('\n').map((l) => l.trim()).sort()).toEqual(['?? logo.bin', '?? parser.ts', 'M lexer.ts']);
    expect([...readFileSync(path.join(there.path, '.beluga/scratch/shots/01-home.png'))]).toEqual([137, 80, 78, 71]);
    expect(readFileSync(path.join(there.path, '.beluga/scratch/notes.md'), 'utf8')).toBe('# notes\n');
    const said = b.histories.get(made) as { text?: string }[];
    expect(said.at(-1)?.text).toMatch(/with its changes not committed and its scratch folder/);

    // And back to the first computer the same way, with what changed there.
    writeFileSync(path.join(there.path, 'parser.ts'), 'export const parse = 3;\n');
    const back = await continueOn({ from: b.caller, to: a.caller, workspaceId: made, fromPlace: { id: '0123456789abcdef', name: 'build-box' }, toPlace: { name: 'This Mac' }, projectThere: async () => 'p', sleep: async () => undefined });
    const home = a.workspaces.find((w) => w.id === back)!;
    expect(home).toMatchObject({ branch: 'beluga/parser', continuedFrom: 'build-box' });
    expect(git(home.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(path.join(home.path, 'parser.ts'), 'utf8')).toBe('export const parse = 3;\n');
    expect(readFileSync(path.join(home.path, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect(readFileSync(path.join(home.path, '.beluga/scratch/notes.md'), 'utf8')).toBe('# notes\n');
    expect(b.workspaces.find((w) => w.id === made)).toMatchObject({ archived: true, continuedOn: 'This Mac' });
  });

  it('still commits them first when you ask', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    const made = await go(a, b, ws.id, { commit: true });
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(git(there.path, 'show', 'HEAD:parser.ts')).toBe('export const parse = 2;');
    expect(git(there.path, 'log', '-1', '--format=%s')).toMatch(/before continuing on build-box/);
  });

  it('with commit, files that came along as the task started still go along, not committed (B2-57)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('parser');
    writeFileSync(path.join(ws.path, 'parser.ts'), 'export const parse = 2;\n');
    writeFileSync(path.join(ws.path, 'came.ts'), 'export const came = 1;\n');
    Object.assign(ws, { carried: { from: 'the main folder', files: [{ path: 'came.ts', hash: '' }] } });
    const made = await go(a, b, ws.id, { commit: true });
    const there = b.workspaces.find((w) => w.id === made)!;
    expect(git(there.path, 'show', 'HEAD:parser.ts')).toBe('export const parse = 2;');
    expect(git(there.path, 'ls-files', 'came.ts')).toBe('');
    expect(readFileSync(path.join(there.path, 'came.ts'), 'utf8')).toBe('export const came = 1;\n');
  });

  it('waits for its agent’s turn when you say so (asked first)', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('busy');
    let checks = 0;
    const busyFirst: MoveCaller = { call: async (m: string, ...args: unknown[]) => { const r = await a.caller.call(m, ...args); return m === 'workspaces.moveCheck' && checks++ < 1 ? { ...(r as object), busy: true } : r; } };
    const asked = await continueOn({ from: busyFirst, to: b.caller, workspaceId: ws.id, fromPlace: { name: 'This Mac' }, toPlace: { name: 'build-box' }, projectThere: async () => 'p' }).catch((e: unknown) => e);
    expect((asked as MoveAsk).kind).toBe('running');
    checks = 0;
    await continueOn({ from: busyFirst, to: b.caller, workspaceId: ws.id, fromPlace: { name: 'This Mac' }, toPlace: { name: 'build-box' }, projectThere: async () => 'p', wait: true, sleep: async () => undefined });
    expect(b.workspaces).toHaveLength(1);
  });

  it('a move that fails leaves the worktree where it was; one whose old one can’t be archived is archived there again', async () => {
    const a = computer('mac');
    const b = computer('box');
    const ws = a.worktree('safe');
    await expect(go(a, b, ws.id, { projectThere: async () => 'missing' })).rejects.toThrow(/project isn’t here/);
    expect(a.workspaces.find((w) => w.id === ws.id)?.archived).toBeUndefined();
    expect(b.workspaces).toEqual([]);
    expect(git(b.root, 'branch', '--list', 'beluga/safe')).toBe('');

    a.caller.fail = 'workspaces.moveDone';
    await expect(go(a, b, ws.id)).rejects.toThrow(/moveDone failed/);
    expect(a.workspaces.find((w) => w.id === ws.id)?.archived).toBeUndefined();
    expect(b.workspaces.every((w) => w.archived)).toBe(true);
  });
});
