import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { AccessBook, memberRefuses } from '../src/factory/access.js';
import { type ReadyDeps, Readying } from '../src/machines/ready.js';
import { waitFor } from './helpers.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const BO = 'Bo_peer_id_00000000000';
const ADA = 'Ada_peer_id_0000000000';

/** A factory's readiness runs, its shell scripted: clones succeed, the project is added once. */
function factory() {
  const commands: string[] = [];
  const envs: Array<string | undefined> = [];
  const added: Array<{ id: string; root: string; origin: string }> = [];
  const deps = {
    name: () => 'build-box',
    home: '/home/k',
    platform: 'linux',
    sh: async (command: string) => (commands.push(command), { code: 0, out: command.startsWith('command -v') ? '/usr/bin/x' : 'v22.0.0' }),
    isDir: () => false,
    mkdir: () => undefined,
    readFile: () => undefined,
    projects: () => added,
    origin: async (root: string) => added.find((p) => p.root === root)?.origin,
    addProject: async (root: string) => {
      const p = { id: `p-${added.length + 1}`, root, origin: 'https://github.com/acme/api.git' };
      added.push(p);
      return { id: p.id };
    },
    workOutSetup: async () => undefined,
    gh: async () => 'signed_in' as const,
    system: async () => ({ platform: 'linux' as const, pkg: 'apt' as const, sudo: false, nvm: false }),
    cloneEnv: (asker: string | undefined) => (envs.push(asker), { GIT_CONFIG_PARAMETERS: `'credential.helper=beluga ${asker ?? 'factory'}'` }),
  } as unknown as ReadyDeps;
  return { r: new Readying(deps), commands, envs, added };
}

describe('a member gets a project ready on a factory', () => {
  it('may start and follow it; installing tools for everyone stays an admin’s', () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-ready-')));
    dirs.push(dir);
    const state = new Store(initialState('room')).getState();
    const book = new AccessBook(path.join(dir, 'access.json'));
    const asMember = (method: string, args: readonly unknown[]) => memberRefuses(state, book, { method, args, peer: BO, admin: false });
    expect(asMember('machines.ready.start', ['https://github.com/acme/api'])).toBeUndefined();
    expect(asMember('machines.ready.status', ['3f2b9a7e-1111-4222-8333-444455556666'])).toBeUndefined();
    expect(asMember('machines.ready.install', ['3f2b9a7e-1111-4222-8333-444455556666'])).toBe('Only an admin of this factory can do that.');
    expect(memberRefuses(state, book, { method: 'machines.ready.install', args: ['x'], peer: ADA, admin: true })).toBeUndefined();
  });

  it('clones from a git address only, into the factory’s folder under its own name, with that member’s token, as theirs; a second ask finds it', async () => {
    const f = factory();
    // A Plastic project, or a folder the caller names, is not a member's to pick.
    expect(() => f.r.start('plastic:acme@cloud', undefined, { branch: '/main' }, BO)).toThrow(/from its git address/);
    const run = f.r.start('https://github.com/acme/api.git', '../../etc', undefined, BO);
    expect(run).toMatchObject({ askedBy: BO, project: 'api' });
    await waitFor(() => f.r.status(run.id)?.projectId !== undefined);
    const clone = f.commands.find((c) => c.includes('git clone'))!;
    expect(clone).toContain("'/home/k/projects/api'");
    expect(clone).not.toContain('etc');
    expect(f.envs).toEqual([BO]);
    // Another member asking for the same project: found there by its origin, never cloned twice.
    await waitFor(() => f.r.status(run.id)?.state !== 'running');
    const again = f.r.start('https://github.com/acme/api', undefined, undefined, ADA);
    await waitFor(() => f.r.status(again.id)?.projectId !== undefined);
    expect(f.r.status(again.id)).toMatchObject({ askedBy: ADA, projectId: 'p-1' });
    expect(f.commands.filter((c) => c.includes('git clone'))).toHaveLength(1);
  });
});
