import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TeamEnv } from '../../src/core/team/env-share.js';
import type { TeamEnvKeyStatus } from '../../src/shared/team-env.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, teamMac } from './helpers.js';

/**
 * BLG-1071, in step: each key the same for everyone, newer at a teammate, different, only yours or
 * only theirs; Share with the Team asks teammates to Use Them (at once from someone trusted fully);
 * Use Theirs replaces yours; and an older value arriving late never wins over a newer one.
 */

let net: Crowd | undefined;
const macs: TeamMac[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-teamsync-'));
  dirs.push(d);
  return d;
};

const partsFor = (root: string): PartsFor => ({ team, dir }) => [new TeamEnv(team, { root: () => root, projectName: () => 'api', kept: { vars: () => ({}), add: () => 0 }, dir })];

async function teamOfTwo(ataEnv: string, kayEnv: string) {
  const ataRoot = tmp();
  const kayRoot = tmp();
  writeFileSync(path.join(ataRoot, '.env'), ataEnv);
  writeFileSync(path.join(kayRoot, '.env'), kayEnv);
  net = await crowd();
  const a = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], partsFor(ataRoot));
  const k = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], partsFor(kayRoot));
  macs.push(a, k);
  await befriend(a.person, k.person);
  await settle(() => a.store.getState().team.offers[0] && k.store.getState().team.offers[0]);
  a.team.answer(k.id, 'pa', true);
  await settle(() => k.store.getState().team.offers[0]?.state === 'invited');
  k.team.answer(a.id, 'pk', true);
  await settle(() => a.store.getState().team.teams.pa && k.store.getState().team.teams.pk);
  const env = (m: TeamMac) => m.team.part(TeamEnv);
  const sync = (m: TeamMac, pid: string): readonly TeamEnvKeyStatus[] => m.store.getState().team.envSync?.[pid] ?? [];
  const stateOf = (m: TeamMac, pid: string, key: string) => sync(m, pid).find((s) => s.key === key)?.state;
  /** Ata changed a file: Ata's Mac looks again and tells Kay's. */
  const edit = async (m: TeamMac, root: string, text: string, pid: string, other: TeamMac): Promise<void> => {
    writeFileSync(path.join(root, '.env'), text);
    await env(m).refresh(pid);
    env(m).linkUp(other.id);
  };
  return { a, k, ataRoot, kayRoot, env, sync, stateOf, edit };
}

describe('a teamed project’s env, in step', () => {
  it('shows each key the same, different, only yours or only theirs, and no value ever reaches a screen', async () => {
    const t = await teamOfTwo('SAME=1\nDIFF=ata\nONLY_ATA=x\n', 'SAME=1\nDIFF=kay\nONLY_KAY=y\n');
    await settle(() => t.stateOf(t.k, 'pk', 'ONLY_ATA') === 'theirs' || undefined);
    await settle(() => t.stateOf(t.k, 'pk', 'SAME') === 'same' || undefined);
    expect(t.stateOf(t.k, 'pk', 'DIFF')).toBe('differs');
    expect(t.stateOf(t.k, 'pk', 'ONLY_KAY')).toBe('only-you');
    expect(t.sync(t.k, 'pk').find((s) => s.key === 'SAME')!.peers).toEqual([expect.objectContaining({ name: 'ata', rel: 'same' })]);
    const screens = JSON.stringify(t.k.store.getState().team) + JSON.stringify(t.a.store.getState().team);
    for (const v of ['=ata', 'kay\\n', 'DIFF=']) expect(screens).not.toContain(v);
  });

  it('an older share arriving late (a mailbox, a Mac that was off) is dropped: never older over newer', async () => {
    const t = await teamOfTwo('KEY=one\n', 'KEY=one\n');
    await settle(() => t.stateOf(t.k, 'pk', 'KEY') === 'same' || undefined);
    await t.edit(t.a, t.ataRoot, 'KEY=two\n', 'pa', t.k);
    await t.env(t.a).share('pa', [{ path: '.env', key: 'KEY' }]);
    const first = await settle(() => t.k.store.getState().team.envShares?.[0]);
    await t.edit(t.a, t.ataRoot, 'KEY=three\n', 'pa', t.k);
    await t.env(t.a).share('pa', [{ path: '.env', key: 'KEY' }]);
    // The newer share takes the key from the older one still waiting.
    const second = await settle(() => (t.k.store.getState().team.envShares ?? []).find((s) => s.id !== first.id));
    expect(t.k.store.getState().team.envShares).toHaveLength(1);
    await t.env(t.k).use(second.id);
    await settle(() => (readFileSync(path.join(t.kayRoot, '.env'), 'utf8') === 'KEY=three\n' ? true : undefined));
    // The used share leaves the list a moment after its file is written (later still on a busy machine).
    await settle(() => (t.k.store.getState().team.envShares ?? []).length === 0 || undefined);

    // The first share again, as a mailbox would bring it days later: nothing to use, nothing changes.
    const link = t.k.team.linksOf('pk')[0]!;
    t.env(t.k).receive(t.a.id, { k: 'env_share', link: link.id, id: 'te_late_share1', keys: [{ path: '.env', k: 'KEY', h: 'x'.repeat(22), l: 1, a: t.a.id, at: 1 }] });
    await new Promise((r) => setTimeout(r, 300));
    expect(t.k.store.getState().team.envShares).toEqual([]);
    expect(readFileSync(path.join(t.kayRoot, '.env'), 'utf8')).toBe('KEY=three\n');
  });

  it('from a teammate you trust fully it comes at once, unless it would replace a change made here', async () => {
    const t = await teamOfTwo('A=1\nB=1\n', 'A=1\nB=1\n');
    t.k.store.dispatch({ type: 'trust_level', peerId: t.a.id, level: 'full' });
    await settle(() => t.stateOf(t.k, 'pk', 'A') === 'same' || undefined);
    await t.edit(t.a, t.ataRoot, 'A=2\nB=2\n', 'pa', t.k);
    // Kay changed B here before ata's share came.
    writeFileSync(path.join(t.kayRoot, '.env'), 'A=1\nB=mine\n');
    await t.env(t.k).refresh('pk');
    await t.env(t.a).share('pa', [{ path: '.env', key: 'A' }]);
    await settle(() => (readFileSync(path.join(t.kayRoot, '.env'), 'utf8').startsWith('A=2\n') ? true : undefined));
    await settle(() => (t.k.store.getState().team.envShares ?? []).length === 0 || undefined);
    // B, changed here, stays.
    expect(readFileSync(path.join(t.kayRoot, '.env'), 'utf8')).toBe('A=2\nB=mine\n');
  });

  it('Use Theirs replaces yours on purpose; a value the team shared goes to a teammate without asking', async () => {
    const t = await teamOfTwo('KEY=ata\n', 'KEY=kay\n');
    await settle(() => t.stateOf(t.k, 'pk', 'KEY') === 'differs' || undefined);
    // Nobody shared ata's: ata is asked.
    await t.env(t.k).fetch('pk', [{ path: '.env', key: 'KEY' }]);
    const ask = await settle(() => t.a.store.getState().team.envAsks?.[0]);
    await t.env(t.a).decide(ask.id, 'once');
    await settle(() => (readFileSync(path.join(t.kayRoot, '.env'), 'utf8') === 'KEY=ata\n' ? true : undefined));
    await settle(() => t.stateOf(t.k, 'pk', 'KEY') === 'same' || undefined);

    // Ata shares a new one; kay's Mac then asks ata for it, and ata isn't asked: the team has it.
    await t.edit(t.a, t.ataRoot, 'KEY=ata2\n', 'pa', t.k);
    await t.env(t.a).share('pa', [{ path: '.env', key: 'KEY' }]);
    const share = await settle(() => t.k.store.getState().team.envShares?.[0]);
    await t.env(t.k).use(share.id);
    await settle(() => (readFileSync(path.join(t.kayRoot, '.env'), 'utf8') === 'KEY=ata2\n' ? true : undefined));
    expect(t.a.store.getState().team.envAsks).toEqual([]);
  });
});
