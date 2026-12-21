import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { worktreeMover } from '../src/core/worktree-move.js';
import { AccessBook, memberRefuses } from '../src/factory/access.js';
import { API } from '../src/ipc/api.js';
import { defaultRunsWithOn } from '../src/machines/continue-on-agent.js';
import { continueThere, readyThere } from '../src/machines/continue-there.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import { continueOn } from '../src/machines/move.js';
import { decideTool } from '../src/agent/policy.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import type { Workspace, WorkspaceRecord } from '../src/workspaces/types.js';

/**
 * Work moves to a factory and back (BLG-1536): arriving, it is the mover's (Open, unless they picked
 * Private) and runs as theirs in the queue; only its owner or an admin moves it away; its changes not
 * committed and its conversation go each way.
 */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const { you, theo, mia } = DEMO_FACTORY_PEOPLE;
const member = (id: string, name: string): AskedBy => ({ kind: 'member', id, name });

/** A computer: a project, its worktrees and their conversations; `as` makes each call come from that member (a factory's door). */
function computer(name: string, hex: string) {
  const root = mkdtempSync(path.join(tmpdir(), `flow-${name}-`));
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
    const w = { id: `wt-${hex}${String(++n).padStart(4, '0')}`, projectId: 'p', projectRoot: root, kind: 'worktree', createdAt: 0, external: false, ...ws } as unknown as Workspace;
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
    },
    archive: async (id: string) => {
      const w = workspaces.find((x) => x.id === id)!;
      git(root, 'worktree', 'remove', '--force', w.path);
      patch(id, { archived: true });
      return true;
    },
    refresh: async () => undefined,
  } as unknown as WorkspaceController;
  const worktree = (wsName: string): Workspace => {
    const dir = path.join(root, '..', `${path.basename(root)}-${wsName}`);
    dirs.push(dir);
    git(root, 'worktree', 'add', '-q', '-b', `beluga/${wsName}`, dir);
    writeFileSync(path.join(dir, 'auth.ts'), 'export const auth = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'auth');
    const w = add({ name: wsName, branch: `beluga/${wsName}`, path: dir });
    histories.set(w.id, [{ id: 'h1', type: 'chat', channel: `ws:${w.id}`, from: 'p-me', name: 'Mia', text: 'add sign-in', ts: 1, byAgent: false }]);
    return w;
  };
  /** The factory's access book, and the per-call check a member's call passes there. */
  const book = new AccessBook(path.join(root, '..', `${path.basename(root)}-access.json`));
  dirs.push(path.join(root, '..', `${path.basename(root)}-access.json`));
  const as = (by: AskedBy | undefined, admin = false): MoveCaller => ({
    async call(method: string, ...args: unknown[]) {
      const parsed = API[method as keyof typeof API].args.parse(args) as unknown[];
      if (by) {
        const why = memberRefuses(store.getState(), book, { method, args: parsed, peer: by.id, admin });
        if (why) throw new Error(why);
      }
      const m = worktreeMover(store, controller);
      const fn = { 'workspaces.moveCheck': m.check, 'workspaces.movePack': m.packOut, 'workspaces.moveChunk': m.chunk, 'workspaces.moveReceive': m.receive, 'workspaces.moveLand': m.landIn, 'workspaces.moveDone': m.done, 'workspaces.moveUndo': m.undo }[method] as ((...a: unknown[]) => unknown) | undefined;
      if (!fn) throw new Error(`not faked: ${method}`);
      return runAsAsker(by, () => fn.apply(m, parsed));
    },
  });
  return { root, store, workspaces, histories, worktree, book, as };
}

const move = (from: MoveCaller, to: MoveCaller, id: string, fromName: string, toName: string) =>
  continueOn({ from, to, workspaceId: id, fromPlace: { name: fromName }, toPlace: { name: toName }, projectThere: async () => 'p', sleep: async () => undefined });

describe('moving work to a factory and back', () => {
  it('arrives as the mover’s, Open, with its changes not committed and its conversation; and comes back', async () => {
    const mac = computer('mac', 'aaaaaaaa');
    const box = computer('box', 'bbbbbbbb');
    const ws = mac.worktree('add-auth');
    writeFileSync(path.join(ws.path, 'auth.ts'), 'export const auth = 2;\n');
    const head = git(ws.path, 'rev-parse', 'HEAD');

    const there = await move(mac.as(undefined), box.as(member(mia, 'Mia')), ws.id, 'Mia’s Mac', 'build-box');
    const landed = box.workspaces.find((w) => w.id === there)!;
    // Its owner is Mia (from her link, never the caller's words), Open; its runs are hers in the queue.
    expect(box.book.owned(landed)).toEqual({ owner: mia, access: 'open', letIn: [] });
    expect(readFileSync(path.join(landed.path, 'auth.ts'), 'utf8')).toBe('export const auth = 2;\n');
    expect(git(landed.path, 'rev-parse', 'HEAD')).toBe(head);
    expect((box.histories.get(there) as LogItem[]).some((l) => (l as { text?: string }).text === 'add sign-in')).toBe(true);
    expect(mac.workspaces.find((w) => w.id === ws.id)).toMatchObject({ archived: true, continuedOn: 'build-box' });

    // Another member may post to it (Open) but not move it away; its owner may.
    await expect(move(box.as(member(theo, 'Theo')), mac.as(undefined), there, 'build-box', 'Theo’s Mac')).rejects.toThrow(/another member’s/);
    writeFileSync(path.join(landed.path, 'auth.ts'), 'export const auth = 3;\n');
    const back = await move(box.as(member(mia, 'Mia')), mac.as(undefined), there, 'build-box', 'Mia’s Mac');
    const home = mac.workspaces.find((w) => w.id === back)!;
    expect(readFileSync(path.join(home.path, 'auth.ts'), 'utf8')).toBe('export const auth = 3;\n');
    expect(git(home.path, 'rev-parse', 'HEAD')).toBe(head);
    expect((mac.histories.get(back) as LogItem[]).filter((l) => l.type === 'system').map((l) => (l as { text: string }).text).join(' ')).toMatch(/Continued here from build-box/);
    expect(box.workspaces.find((w) => w.id === there)).toMatchObject({ archived: true, continuedOn: 'Mia’s Mac' });
  });

  it('lets an admin move another member’s work away', async () => {
    const mac = computer('mac', 'cccccccc');
    const box = computer('box', 'dddddddd');
    const ws = mac.worktree('pricing');
    const there = await move(mac.as(undefined), box.as(member(mia, 'Mia')), ws.id, 'Mia’s Mac', 'build-box');
    await expect(move(box.as(member(you, 'You'), true), mac.as(undefined), there, 'build-box', 'This Mac')).resolves.toMatch(/^wt-/);
  });
});

describe('continue_on: the agent moves its chat', () => {
  it('gets the project ready there first, then moves, as the chip does', async () => {
    const mac = computer('mac', 'eeeeeeee');
    const box = computer('box', 'ffffffff');
    const ws = mac.worktree('lexer');
    const remote = box.as(member(mia, 'Mia'));
    const calls: string[] = [];
    const ready: MoveCaller = {
      call: async (method, ...args) => {
        calls.push(method);
        if (method === 'machines.ready.start') return { id: 'r1', state: 'running' };
        if (method === 'machines.ready.status') return { id: 'r1', state: 'done', projectId: 'p' };
        return remote.call(method, ...args);
      },
    };
    // A project with no origin can't be got ready there: said in words.
    await expect(continueThere({ local: mac.as(undefined), remote: ready, workspaceId: ws.id, fromName: 'Mia’s Mac', toName: 'build-box', sleep: async () => undefined })).rejects.toThrow(/no git origin/);
    const id = await readyThere(ready, 'build-box', { name: 'bob-api', origin: 'https://github.com/x/bob-api.git' }, async () => undefined);
    expect(id).toBe('p');
    expect(calls).toEqual(['machines.ready.start', 'machines.ready.status']);
  });

  it('only your own run may move your work, and a factory gets your default Runs With', () => {
    const ctx = { roots: [], cwd: '/tmp', scope: 'full' } as unknown as Parameters<typeof decideTool>[2];
    expect(decideTool('mcp__beluga__continue_on', { computer: 'build-box' }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__continue_on', { computer: 'build-box' }, { ...ctx, yourRun: false })).toBe('deny');
    expect(defaultRunsWithOn(demoFactory(0))).toEqual({ kind: 'mine', agent: 'claude' });
    expect(defaultRunsWithOn({ ...demoFactory(0), you: { ...demoFactory(0).you, signIns: [] } })).toEqual({ kind: 'factory', id: 'runner-claude' });
  });
});
