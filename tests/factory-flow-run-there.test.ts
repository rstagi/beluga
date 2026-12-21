import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { type RunThereDeps, ShortLived, runThere, sweepShortLived } from '../src/factory/run-there.js';
import { runThereWords, sendAndRunThere } from '../src/factory/run-there-here.js';
import type { MoveCaller } from '../src/machines/move-plan.js';

/** run_there (BLG-1538): a copy of my worktree runs a command on the factory; its short-lived worktree never stays behind. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const book = (): ShortLived => {
  const d = mkdtempSync(path.join(tmpdir(), 'flow-run-'));
  dirs.push(d);
  return new ShortLived(path.join(d, 'run-there.json'));
};

function factory(exec: RunThereDeps['exec'], removeFails = false) {
  const there = new Set<string>();
  const removed: string[] = [];
  let n = 0;
  const deps: RunThereDeps = {
    ready: async () => 'p',
    land: async () => {
      const id = `wt-00000000000${++n}`;
      there.add(id);
      return id;
    },
    pathOf: (id) => (there.has(id) ? `/factory/${id}` : undefined),
    exec,
    remove: async (id) => {
      if (removeFails) throw new Error('busy');
      there.delete(id);
      removed.push(id);
    },
    shortLived: book(),
  };
  return { deps, there, removed };
}
const ask = { token: '00000000-0000-4000-8000-000000000000', project: { name: 'bob-api', origin: 'https://github.com/x/bob-api.git' }, from: 'Mia’s MacBook', command: 'npm test' };

describe('run_there on the factory', () => {
  it('runs the command and removes its worktree', async () => {
    const f = factory(async (cwd) => ({ ok: true, exitCode: 0, output: `ok in ${cwd}` }));
    expect(await runThere(f.deps, ask)).toEqual({ ok: true, exitCode: 0, output: 'ok in /factory/wt-000000000001' });
    expect(f.there.size).toBe(0);
    expect(f.deps.shortLived.list()).toEqual([]);
  });

  it('removes it after a failed command, and after a dropped link', async () => {
    const failed = factory(async () => ({ ok: true, exitCode: 1, output: '3 failing' }));
    expect((await runThere(failed.deps, ask)).exitCode).toBe(1);
    expect(failed.there.size).toBe(0);

    const dropped = factory(async () => {
      throw new Error('The link to build-box dropped before it answered');
    });
    await expect(runThere(dropped.deps, ask)).rejects.toThrow(/dropped/);
    expect(dropped.there.size).toBe(0);
    expect(dropped.deps.shortLived.list()).toEqual([]);
  });

  it('keeps it when asked; one it couldn’t remove is swept at the next start', async () => {
    const kept = factory(async () => ({ ok: true, exitCode: 0, output: '' }));
    expect((await runThere(kept.deps, { ...ask, keep: true })).kept).toBe('wt-000000000001');
    expect(kept.there.size).toBe(1);

    const stuck = factory(async () => ({ ok: true, exitCode: 0, output: '' }), true);
    await runThere(stuck.deps, ask);
    expect(stuck.deps.shortLived.list()).toEqual(['wt-000000000001']);
    const later = { ...stuck.deps, remove: async (id: string) => void stuck.there.delete(id) };
    expect(await sweepShortLived(later)).toBe(1);
    expect(stuck.there.size).toBe(0);
    expect(stuck.deps.shortLived.list()).toEqual([]);
  });
});

describe('run_there from my chat', () => {
  it('sends a copy as it is now (nothing committed or archived here), then asks the factory to run it', async () => {
    const calls: Array<[string, unknown[]]> = [];
    const local: MoveCaller = {
      call: async (method, ...args) => {
        calls.push([method, args]);
        if (method === 'workspaces.moveCheck') return { name: 'fix-auth', dirty: ['auth.ts'], busy: true, project: { name: 'bob-api', origin: 'https://github.com/x/bob-api.git' } };
        if (method === 'workspaces.movePack') return { token: ask.token, chunks: 1 };
        if (method === 'workspaces.moveChunk') return 'AAAA';
        throw new Error(method);
      },
    };
    const remote: MoveCaller = {
      call: async (method, ...args) => {
        calls.push([`factory:${method}`, args]);
        return method === 'factory.runThere' ? { ok: true, exitCode: 0, output: 'all green' } : undefined;
      },
    };
    const r = await sendAndRunThere({ local, remote, place: 'Mia’s MacBook', factoryName: 'build-box' }, 'f1', 'wt-000000000777', 'npm test');
    expect(r.output).toBe('all green');
    expect(calls.map(([m]) => m)).toEqual(['workspaces.moveCheck', 'workspaces.movePack', 'workspaces.moveChunk', 'factory:workspaces.moveReceive', 'factory:factory.runThere']);
    expect(calls[1]![1][1]).toEqual({ to: 'build-box', snapshot: true });
    expect(calls.some(([m]) => m === 'workspaces.moveDone')).toBe(false);
    expect(calls[4]![1][3]).toEqual({ sent: { token: ask.token, project: { name: 'bob-api', origin: 'https://github.com/x/bob-api.git' }, from: 'Mia’s MacBook' } });
    expect(runThereWords('build-box', 'npm test', { ok: true, exitCode: 1, output: '3 failing' })).toMatch(/exit 1.*worktree on build-box is gone/s);
  });

  it('is your own run’s, and never runs a command that touches secrets', () => {
    const ctx = { roots: [], cwd: '/tmp', scope: 'full' } as unknown as Parameters<typeof decideTool>[2];
    expect(decideTool('mcp__beluga__run_there', { computer: 'build-box', command: 'npm test' }, { ...ctx, yourRun: true })).toBe('allow');
    expect(decideTool('mcp__beluga__run_there', { computer: 'build-box', command: 'cat .env' }, { ...ctx, yourRun: true })).toBe('deny');
    expect(decideTool('mcp__beluga__run_there', { computer: 'build-box', command: 'npm test' }, { ...ctx, yourRun: false })).toBe('deny');
  });
});
