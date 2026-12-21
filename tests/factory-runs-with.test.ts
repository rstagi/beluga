import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeSubscriptionHome, subscriptionEnv, subscriptionHomeDir } from '../src/agent/runtime/subscription-home.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { RunsWithRefused, RunsWithWait, type RunsWithContext, defaultRunsWith, factoryRunsGate, resolveRunsWith } from '../src/factory/runs-with.js';
import { FactorySignIns, MEMBER_SUBSCRIPTIONS_MAX, SignInBookFile, seenByMember, signInsOf } from '../src/factory/sign-ins.js';
import type { Runner, RunsWith } from '../src/shared/factory.js';
import type { Project } from '../src/workspaces/types.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const T0 = 1_800_000_000_000;
const saved = { ...process.env };
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-runs-')));
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = path.join(root, '.claude');
  process.env.BELUGA_CODEX_HOME = path.join(root, '.codex');
  mkdirSync(path.join(root, '.claude'), { recursive: true });
  mkdirSync(path.join(root, '.codex'), { recursive: true });
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

/** A factory daemon's Subscriptions, with the real folders (subscription-home.ts), and its items. */
function factory() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [] } as unknown as Project] });
  const subs = new Subscriptions({
    store,
    setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }),
    record: () => undefined,
    setRecord: () => undefined,
    card: () => undefined,
    status: async () => ({ state: 'ready', models: [] }),
    signIn: async () => true,
    signOut: async () => true,
    home: { env: subscriptionEnv, remove: removeSubscriptionHome },
    now: () => T0,
  });
  const book = new SignInBookFile(path.join(root, '.beluga', 'factory'));
  const signIns = new FactorySignIns({ add: (r, n, max) => subs.add(r, n, max), remove: (r, id) => subs.remove(r, id), settings: () => store.getState().prefs.subscriptions }, book);
  const items = new Map<string, { owner: string; runsWith: RunsWith }>();
  const picks = new Map<string, string>();
  const runners: Runner[] = [{ id: 'claude:main', kind: 'subscription', agent: 'claude', label: 'The factory’s Claude' }];
  const ctx = (): RunsWithContext => ({ settings: store.getState().prefs.subscriptions, kept: store.getState().subscriptionState, book: signIns.book(), runners, now: T0, clock: () => '16:00' });
  subs.attachFactory(factoryRunsGate({ itemOf: (c) => items.get(c), picked: (c) => picks.get(c), context: ctx }));
  /** The environment a chat's run starts with: as subscribedRuntime sets it. */
  const runEnv = (channel: string, runtime: 'claude' | 'codex' = 'claude'): Readonly<Record<string, string>> => {
    const id = subs.chosen(runtime, { channel });
    return id === 'main' ? {} : subs.env(runtime, id);
  };
  return { store, subs, signIns, items, picks, runners, ctx, runEnv, book };
}

describe('Runs With on a factory', () => {
  it('runs a member’s work on their own sign-in only, and refuses another member’s', async () => {
    const f = factory();
    const a = await f.signIns.addFor(A, 'claude', 'Ada work');
    const b = await f.signIns.addFor(B, 'claude', 'Bo personal');
    // Not used until its CLI says it's signed in.
    expect(() => f.subs.chosen('claude', { channel: 'ws:1' })).not.toThrow();
    f.items.set('ws:0', { owner: A, runsWith: { kind: 'mine', agent: 'claude' } });
    expect(() => f.subs.chosen('claude', { channel: 'ws:0' })).toThrow(/signed out/);
    await f.subs.check();
    f.items.set('ws:1', { owner: A, runsWith: { kind: 'mine', agent: 'claude' } });
    f.items.set('ws:2', { owner: B, runsWith: { kind: 'mine', agent: 'claude' } });

    expect(f.subs.chosen('claude', { channel: 'ws:1' })).toBe(a);
    expect(f.subs.chosen('claude', { channel: 'ws:2' })).toBe(b);
    // Each starts with its own config folder; the two are never one.
    expect(f.runEnv('ws:1').CLAUDE_CONFIG_DIR).toBe(subscriptionHomeDir('claude', a));
    expect(f.runEnv('ws:2').CLAUDE_CONFIG_DIR).toBe(subscriptionHomeDir('claude', b));
    expect(statSync(subscriptionHomeDir('claude', a)).isDirectory()).toBe(true);

    // A's item, even with B's picked in it (someone else sent the last message), never runs on B's.
    f.picks.set('ws:1', `claude:${b}`);
    expect(() => f.subs.chosen('claude', { channel: 'ws:1' })).toThrow(RunsWithRefused);
    expect(() => resolveRunsWith({ owner: A, runsWith: { kind: 'mine', agent: 'claude' }, picked: `claude:${b}` }, f.ctx())).toThrow(/another member’s/);
    // Nor through a factory runner pointed at it.
    f.runners.push({ id: `claude:${b}`, kind: 'subscription', agent: 'claude', label: 'x' });
    expect(() => resolveRunsWith({ owner: A, runsWith: { kind: 'factory', id: `claude:${b}` } }, f.ctx())).toThrow(RunsWithRefused);
  });

  it('a removed, signed-out or limited sign-in makes the run wait and say why, never switching', async () => {
    const f = factory();
    const a = await f.signIns.addFor(A, 'claude', 'Ada work');
    await f.signIns.addFor(B, 'claude', 'Bo');
    f.items.set('ws:1', { owner: A, runsWith: { kind: 'mine', agent: 'claude' } });
    f.picks.set('ws:1', `claude:${a}`);

    f.store.dispatch({ type: 'subscription_state', states: { [`claude:${a}`]: { limitedUntil: T0 + 60_000 } } });
    expect(() => f.subs.chosen('claude', { channel: 'ws:1' })).toThrow(new RunsWithWait('Your Claude sign-in is at its limit: it resets at 16:00.'));
    f.store.dispatch({ type: 'subscription_state', states: { [`claude:${a}`]: { signedIn: false } } });
    expect(() => f.subs.chosen('claude', { channel: 'ws:1' })).toThrow(/signed out/);

    await f.signIns.remove({ peer: A, admin: false }, 'claude', a);
    expect(() => f.subs.chosen('claude', { channel: 'ws:1' })).toThrow(/was removed/);
    f.picks.delete('ws:1');
    expect(resolveRunsWith({ owner: A, runsWith: { kind: 'mine', agent: 'claude' } }, f.ctx())).toEqual({ kind: 'wait', why: expect.stringMatching(/no Claude sign-in on this factory/) });
    // The book forgets it with the subscription.
    expect(f.signIns.book()).not.toHaveProperty(`claude:${a}`);
  });

  it('the factory’s own runs on its own sign-in, and a local model on none', async () => {
    const f = factory();
    await f.signIns.addFor(A, 'claude', 'Ada');
    f.items.set('ws:f', { owner: A, runsWith: { kind: 'factory', id: 'claude:main' } });
    f.items.set('ws:l', { owner: A, runsWith: { kind: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3' } });
    expect(f.subs.chosen('claude', { channel: 'ws:f' })).toBe('main');
    expect(f.runEnv('ws:f')).toEqual({});
    expect(resolveRunsWith(f.items.get('ws:l')!, f.ctx())).toEqual({ kind: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3' });
    // No member's folder for it, whatever Beluga asks about it.
    expect(f.runEnv('ws:l')).toEqual({});
    // OpenCode has no members' sign-ins here: it waits, saying what to run it with instead.
    expect(resolveRunsWith({ owner: A, runsWith: { kind: 'mine', agent: 'opencode' } }, f.ctx())).toMatchObject({ kind: 'wait' });
    // Not a factory item: chosen as always.
    expect(f.subs.chosen('claude', { channel: 'room' })).toBe('main');
  });

  it('keeps each member to their own few, and the book across a restart', async () => {
    const f = factory();
    for (let i = 0; i < MEMBER_SUBSCRIPTIONS_MAX; i++) await f.signIns.addFor(A, 'claude', `A${i}`);
    await expect(f.signIns.addFor(A, 'claude', 'one more')).rejects.toThrow(/already/);
    // A team larger than ten fits: the limit is per member.
    for (let m = 0; m < 6; m++) for (let i = 0; i < 2; i++) await f.signIns.addFor(String(m).repeat(64), 'claude', `m${m}-${i}`);
    expect(new SignInBookFile(path.join(root, '.beluga', 'factory')).get()).toEqual(f.signIns.book());
    expect(Object.keys(f.signIns.book())).toHaveLength(14);
    await expect(f.signIns.remove({ peer: B, admin: false }, 'claude', Object.keys(f.signIns.book())[0]!.split(':')[1]!)).rejects.toThrow(/isn’t yours/);
    expect(signInsOf(f.signIns.book(), f.store.getState().prefs.subscriptions, A)).toEqual(['claude']);
    expect(defaultRunsWith(A, f.ctx())).toEqual({ kind: 'mine', agent: 'claude' });
    expect(defaultRunsWith(B, f.ctx())).toEqual({ kind: 'factory', id: 'claude:main' });
  });

  it('no account name of a member is in another member’s snapshot', async () => {
    const f = factory();
    const a = await f.signIns.addFor(A, 'claude', 'ada@acme.example');
    const b = await f.signIns.addFor(B, 'claude', 'bo@home.example');
    f.store.dispatch({ type: 'subscription_state', states: { [`claude:${a}`]: { signedIn: true, usage: { plan: 'Max', updatedAt: T0 } }, [`claude:${b}`]: { signedIn: true, usage: { plan: 'Pro', updatedAt: T0 } } } });
    const st = f.store.getState();
    const forA = JSON.stringify(seenByMember({ subscriptions: st.prefs.subscriptions, subscriptionState: st.subscriptionState }, f.signIns.book(), A));
    const forB = JSON.stringify(seenByMember({ subscriptions: st.prefs.subscriptions, subscriptionState: st.subscriptionState }, f.signIns.book(), B));
    expect(forA).toContain('ada@acme.example');
    expect(forA).not.toContain('bo@home.example');
    expect(forA).not.toContain(b);
    expect(forB).not.toContain('ada@acme.example');
    expect(forB).not.toContain(a);
    // The book on disk holds owners only.
    expect(JSON.stringify(f.signIns.book())).not.toMatch(/acme|home\.example/);
  });
});
