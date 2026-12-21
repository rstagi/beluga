import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { onLocalAgent } from '../src/agent/runtime/local-any.js';
import { removeSubscriptionHome, subscriptionEnv } from '../src/agent/runtime/subscription-home.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { Subscriptions } from '../src/core/subscriptions.js';
import { type LocalRun, localRunOf, runnerFormat } from '../src/factory/local-run.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { RunsWithWait } from '../src/factory/runs-with.js';
import type { Live } from '../src/machines/setup.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub, startHub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import type { Runner } from '../src/shared/factory.js';
import { decodeFailure, encodeFailure, failureTitle, ranOn } from '../src/shared/run-failure.js';
import { waitFor } from './helpers.js';

const A = 'a'.repeat(64);
const URL = 'http://127.0.0.1:8080/v1';
const MODEL = 'qwen3.8-flash-next';
const RUNNER: Runner = { id: 'local-0000beef', kind: 'local', endpoint: URL, model: MODEL, label: `${MODEL} on lucebox` };
const saved = { ...process.env };
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-local-')));
  process.env.BELUGA_HOME = path.join(root, '.beluga');
  process.env.BELUGA_CLAUDE_HOME = path.join(root, '.claude');
  mkdirSync(path.join(root, '.claude'), { recursive: true });
});
let hub: Hub | undefined;
const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
  hub = undefined;
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

describe('a factory item on a local model', () => {
  it('runs a pick of one of its local runners there, in the format its address speaks', () => {
    expect(localRunOf({ kind: 'local', endpoint: `${URL}/`, model: MODEL }, [RUNNER], 'lucebox')).toEqual({ runtime: 'local', target: { label: RUNNER.label, baseUrl: URL, model: MODEL, format: 'openai' } });
    expect(localRunOf({ kind: 'local', endpoint: URL, model: MODEL, agent: 'codex' }, [RUNNER], 'lucebox')?.runtime).toBe('codex');
    expect(localRunOf({ kind: 'factory', id: RUNNER.id }, [RUNNER], 'lucebox')?.target.baseUrl).toBe(URL);
    expect(runnerFormat('http://127.0.0.1:11434')).toBe('anthropic');
    // Not a local model: as before.
    expect(localRunOf({ kind: 'mine', agent: 'claude' }, [RUNNER], 'lucebox')).toBeUndefined();
  });

  it('refuses a local model no admin added (no address a member names)', () => {
    expect(() => localRunOf({ kind: 'local', endpoint: 'http://10.0.0.9:8080/v1', model: MODEL }, [RUNNER], 'lucebox')).toThrow(RunsWithWait);
    expect(() => localRunOf({ kind: 'local', endpoint: URL, model: 'other' }, [RUNNER], 'lucebox')).toThrow(/isn’t one of lucebox’s local models/);
  });

  it('on the factory daemon: a kept local pick wins over the member’s own sign-in, and a factory with only a local runner runs on it', async () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
    // Claude Code there has no login of its own.
    store.dispatch({ type: 'runtimes', runtimes: [{ id: 'claude', label: 'Claude', available: true, state: 'signed_out' }] });
    const ws = (id: string) => ({ id, name: id, path: `/p/${id}`, kind: 'chat', createdAt: 0, askedBy: { kind: 'member', id: A, name: 'Ada' } });
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('chat-picked'), ws('chat-plain')] } as never] });
    const subs = new Subscriptions({ store, setPrefs: (prefs) => store.dispatch({ type: 'prefs', prefs }), record: () => undefined, setRecord: () => undefined, card: () => undefined, status: async () => ({ state: 'ready', models: [] }), signIn: async () => true, signOut: async () => true, home: { env: subscriptionEnv, remove: removeSubscriptionHome } });
    const dir = path.join(root, '.beluga', 'factory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'runners.json'), JSON.stringify({ local: [{ id: RUNNER.id, endpoint: URL, model: MODEL }] }));
    let localRun: ((channel: string) => LocalRun | undefined) | undefined;
    const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: () => 0, attachLocalRuns: (of: typeof localRun) => void (localRun = of) };
    const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'lucebox', command: () => undefined, spawn: () => ({}) as Live }).attach();
    // No Claude sign-in of anyone's there, only the local runner: member work runs on it.
    expect(localRun!('ws:chat-plain')?.target).toMatchObject({ baseUrl: URL, model: MODEL });
    // The member signs in to their own Claude there: work with no choice runs on it, a local pick still on the local model.
    await runs.signIns.addFor(A, 'claude', 'Ada');
    runs.keepRunsWith('chat-picked', { kind: 'local', endpoint: URL, model: MODEL });
    expect(localRun!('ws:chat-picked')).toMatchObject({ runtime: 'local', target: { baseUrl: URL, model: MODEL, format: 'openai' } });
    expect(localRun!('ws:chat-plain')).toBeUndefined();
    runs.stop();
    expect(localRun).toBeUndefined();
  });

  it('the run host starts its run on the local runtime with that endpoint, whatever agent the chat names', async () => {
    const keys = deriveKeys(generateSecret());
    hub = await startHub({ keys });
    const store = new Store(initialState('test', 'ask'));
    const inputs: AgentRunInput[] = [];
    const session = new Session({
      zoom: async () => ({ ok: true, message: '' }),
      copy: async () => undefined,
      client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'lucebox', shares: [], agent: true }, reconnect: false }),
      store,
      shares: new ShareService([{ name: 'proj', root, writable: true }]),
      agentCwd: root,
      requestTimeoutMs: 2000,
      agentTimeoutMs: 20_000,
      downloadDir: path.join(root, 'downloads'),
      createAgent: () => ({ run: async (input) => (inputs.push(input), 'I am qwen.') }),
    });
    session.start();
    sessions.push(session);
    await waitFor(() => Boolean(store.getState().self));
    const place = { cwd: root, additionalDirectories: [], autoEdit: false, onSession: () => undefined, agent: { runtime: 'claude', label: 'Claude', model: 'opus' }, model: 'opus' };
    (session.host as unknown as { deps: { workspaces: unknown } }).deps.workspaces = { place: () => place, refresh: async () => undefined, inChannel: () => undefined, agentIn: () => undefined };
    const target = { label: RUNNER.label, baseUrl: URL, model: MODEL, format: 'openai' as const };
    session.host.attachLocalRuns((channel) => (channel === 'ws:chat-picked' ? { runtime: 'local', target } : undefined));
    session.submit('what model are you?', { channel: 'ws:chat-picked' });
    await waitFor(() => inputs.length === 1);
    expect(inputs[0]!.place?.agent).toMatchObject({ runtime: 'local', model: MODEL });
    expect(inputs[0]!.model).toBe(MODEL);
    expect(inputs[0]!.localTarget).toEqual(target);
    // One that names a local model the factory doesn't have: refused, with why, never run on Claude.
    session.host.attachLocalRuns(() => {
      throw new RunsWithWait('qwen isn’t one of lucebox’s local models any more. Pick another one.');
    });
    session.submit('again', { channel: 'ws:chat-picked' });
    await waitFor(() => store.getState().log.some((l) => l.type === 'agent' && l.status === 'error' && /isn’t one of lucebox’s/.test(l.text ?? '')));
    expect(inputs).toHaveLength(1);
  }, 20_000);

  it('Codex on a factory runner gets the endpoint without a model value of this computer', async () => {
    const out = await onLocalAgent('codex', { prompt: 'x', localTarget: { label: 'l', baseUrl: URL, model: MODEL, format: 'openai' } } as unknown as AgentRunInput, () => undefined, async () => ({ baseUrl: 'http://127.0.0.1:9/o/v1', token: 't' }));
    expect(out.model).toBe(MODEL);
    expect(out.launchArgs?.codex?.join(' ')).toContain('http://127.0.0.1:9/o/v1');
  });
});

describe('a failed run on a factory', () => {
  it('names the factory, never "this Mac"', () => {
    const text = ranOn(encodeFailure({ kind: 'signed_out', detail: 'Not logged in' }), 'lucebox');
    const f = decodeFailure(text)!;
    expect(f.on).toBe('lucebox');
    expect(failureTitle(f)).toBe('Claude Code isn’t signed in on lucebox');
    expect(failureTitle({ ...f, detail: 'token expired' })).toBe('Claude Code’s sign-in on lucebox expired');
    // Plain words and its own failures are left as they are.
    expect(ranOn('just words', 'lucebox')).toBe('just words');
    expect(ranOn(text, 'other')).toBe(text);
  });
});
