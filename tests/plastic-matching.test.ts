import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeCm } from './fake-cm.js';
import { repoKey, sameRepo } from '../src/shared/repo-key.js';
import { originOf, sameRepoKey } from '../src/machines/env-send.js';
import { identityAt, repoGuid } from '../src/workspaces/plastic-tasks.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { SentinelMover } from '../src/core/sentinel/move-work.js';
import { Store, initialState } from '../src/core/store.js';
import { fingerprint, pairKey, repoKey as githubKey } from '../src/core/team/fingerprint.js';
import { candidateOf } from '../src/machines/placement.js';
import { demoMachines } from '../src/machines/demo.js';

/**
 * A Plastic-mode project is known on other computers and to friends by its repository, not a git
 * remote: the same organisation and name in any case, or (team boards) the repository's GUID.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-match-')));
  dirs.push(d);
  return d;
};
const plasticDir = (base: string, name: string): string => {
  const dir = path.join(base, name);
  mkdirSync(path.join(dir, '.plastic'), { recursive: true });
  return dir;
};

const GUID = 'da5004f8-790e-46dc-bff3-c45074111622';

describe('a Plastic identity as a key', () => {
  it('matches the same organisation and repository in any case, and Unity Cloud’s two server names', () => {
    const mine = 'plastic:Cloud Repositories/game@team@unity';
    expect(sameRepo(mine, 'plastic:cloud repositories/Game@Team@unity')).toBe(true);
    expect(sameRepo(mine, 'plastic:Cloud Repositories/game@team@cloud')).toBe(true);
    expect(sameRepo(mine, 'plastic:Cloud Repositories/game@other@unity')).toBe(false);
    expect(sameRepo(mine, 'plastic:Cloud Repositories/art@team@unity')).toBe(false);
    expect(sameRepoKey(mine)).toBe(sameRepoKey('plastic:CLOUD REPOSITORIES/GAME@team@cloud'));
  });

  it('a git URL never finds a Plastic project, and git keys are as before', () => {
    expect(sameRepo('git@github.com:team/game.git', 'plastic:game@team@unity')).toBe(false);
    expect(sameRepoKey('git@github.com:team/game.git')).not.toBe(sameRepoKey('plastic:game@team@unity'));
    expect(repoKey('git@github.com:Team/Game.git')).toBe('github.com/team/game');
    expect(sameRepoKey('https://github.com/Team/Game.git')).toBe('github.com/team/game');
  });
});

describe('identityAt', () => {
  it('answers a Plastic-mode folder’s identity, and asks cm nothing for any other folder', async () => {
    const base = tmp();
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? '/main@Cloud Repositories/game@team@unity (cs:7 - head)\n' : undefined));
    expect(await identityAt(cm, plasticDir(base, 'game'))).toBe('plastic:Cloud Repositories/game@team@unity');
    // .env send reads it the same way, with no git.
    expect(await originOf(plasticDir(base, 'game'), cm)).toBe('plastic:Cloud Repositories/game@team@unity');
    calls.length = 0;
    mkdirSync(path.join(base, 'web', '.git'), { recursive: true });
    expect(await identityAt(cm, path.join(base, 'web'))).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('a sentinel’s move package carries the identity', async () => {
    const base = tmp();
    const root = plasticDir(base, 'game');
    const { cm } = fakeCm(() => '/main@Cloud Repositories/game@team@unity (cs:7 - head)\n');
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'game', root, workspaces: [] }] as never });
    const port = { get: () => ({ id: 's1', projectId: 'p1', paused: false }), running: () => false } as never;
    const mover = new SentinelMover(port, store, Date.now, cm);
    expect((await mover.check('s1')).project).toEqual({ name: 'game', origin: 'plastic:Cloud Repositories/game@team@unity' });
  });
});

describe('team boards', () => {
  const seat = async (base: string, server: string, guid: string | undefined) => {
    const root = plasticDir(base, `game-${server}`);
    const { cm } = fakeCm((args) => {
      if (args[0] === 'status') return `/main@Cloud Repositories/game@${server} (cs:7 - head)\n`;
      if (args[0] === 'repo' && guid) return `Cloud Repositories/art|${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}\nCloud Repositories/game|${guid}\n`;
      if (args[0] === 'repo') throw new Error('cm can’t reach the server');
      return '';
    });
    const store = new WorkspaceStore(path.join(base, `home-${server}`));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, `ignore-${server}.conf`);
    mgr.addProject(root);
    await mgr.refresh();
    return mgr.plasticTeamRepo(mgr.list.find((p) => p.root === root)!.id);
  };

  it('two people on the same repository get the same fingerprint, whatever their client calls the server', async () => {
    const base = tmp();
    const kay = await seat(base, 'team@unity', GUID.toUpperCase());
    const ada = await seat(base, 'team@cloud', GUID);
    expect(kay).toEqual({ key: `plastic-guid:${GUID}`, label: 'game' });
    const key = pairKey('kay', 'ada');
    expect(fingerprint(key, kay!.key)).toBe(fingerprint(key, ada!.key));
    expect(fingerprint(key, kay!.key)).not.toBe(fingerprint(key, githubKey({ host: 'github.com', owner: 'team', repo: 'game' })));
  });

  it('without a GUID from cm, they match on organisation and name', async () => {
    const base = tmp();
    const kay = await seat(base, 'Team@unity', undefined);
    const ada = await seat(base, 'team@cloud', undefined);
    expect(kay!.key).toBe(ada!.key);
    expect(kay!.key.startsWith('plastic:')).toBe(true);
  });

  it('reads the GUID only from its own repository’s line', async () => {
    const { cm, calls } = fakeCm(() => `Cloud Repositories/gamex|${GUID}\nnot a line\n`);
    expect(await repoGuid(cm, '.', 'Cloud Repositories/game@team@unity')).toBeUndefined();
    expect(calls[0]!.args.slice(0, 3)).toEqual(['repo', 'list', 'team@unity']);
  });
});

describe('picking a computer for a Plastic project', () => {
  const [, aws] = demoMachines({ projects: [] }, Date.now());
  const withCm = (cm: boolean | undefined) => ({ ...aws!, info: { ...aws!.info!, ...(cm === undefined ? {} : { cm }) } });

  it('one without the project can get it only where cm is installed', () => {
    const origin = 'plastic:Cloud Repositories/game@team@unity';
    expect(candidateOf(withCm(true), 'claude', origin)).toMatchObject({ hasProject: false, canClone: true });
    expect(candidateOf(withCm(false), 'claude', origin).canClone).toBe(false);
    expect(candidateOf(withCm(undefined), 'claude', origin).canClone).toBe(false);
  });
});
