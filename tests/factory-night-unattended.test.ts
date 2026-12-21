import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { queueRows } from '../src/agent/factory-tools.js';
import type { PolicyContext } from '../src/agent/policy.js';
import { SIGN_IN_REFUSED } from '../src/agent/sign-in-stores.js';
import { gateTool } from '../src/agent/tool-gate.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService, belugaHomeDir } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { type FinishPort, PARKED_ANSWER, TOOLLESS, UnattendedBook, queueStateOf, takeOverMode, unattendedVeto } from '../src/factory/unattended.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub, startHub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import type { FactoryView } from '../src/shared/factory.js';
import { waitFor } from './helpers.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-night-')));
  dirs.push(d);
  return d;
};
let hub: Hub | undefined;
const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
  hub = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** What a run on an unattended item does, as its agent would: each tool call through the run's real gate. */
type Script = (input: AgentRunInput, gate: (tool: string, toolInput: Record<string, unknown>) => Promise<string | undefined>, step: (tool: string, ok: boolean, output: string) => void) => Promise<string>;

/** A factory daemon (a real Session) whose one item runs unattended, its agent scripted. */
async function factory(script: Script) {
  const keys = deriveKeys(generateSecret());
  hub = await startHub({ keys });
  const root = tmp();
  const worktree = path.join(root, 'wt');
  mkdirSync(worktree);
  const store = new Store(initialState('test', 'ask'));
  const committed: string[] = [];
  const finish: FinishPort = { commit: async (_cwd, message) => (committed.push(message), 'abc1234'), notes: () => '# Notes\n- Assumed: the default port.' };
  const book = new UnattendedBook({ dir: path.join(root, 'factory') });
  book.set('wt-0123456789ab', true);
  const asked: string[] = [];
  let n = 0;
  const session = new Session({
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'build-box', shares: [], agent: true }, reconnect: false }),
    store,
    shares: new ShareService([{ name: 'proj', root, writable: true }]),
    agentCwd: root,
    requestTimeoutMs: 2000,
    agentTimeoutMs: 20_000,
    downloadDir: path.join(root, 'downloads'),
    createAgent: () => ({
      run: async (input) => {
        const policy: PolicyContext = { cwd: worktree, roots: [worktree], autoEdit: false, scope: 'full', dotenv: true };
        const gate = (tool: string, toolInput: Record<string, unknown>): Promise<string | undefined> =>
          gateTool(tool, toolInput, { ...input, canUseTool: async (t, i) => (asked.push(t), input.canUseTool(t, i)) }, policy);
        const step = (tool: string, ok: boolean, output: string): void => {
          const id = `s${++n}`;
          input.onStep?.({ id, kind: 'tool', tool, title: tool, status: 'running', startedAt: Date.now(), input: { command: 'npm test' } });
          input.onStep?.({ id, kind: 'tool', tool, title: tool, status: ok ? 'done' : 'error', startedAt: Date.now(), input: { command: 'npm test' }, output });
        };
        return script(input, gate, step);
      },
    }),
  });
  session.start();
  sessions.push(session);
  await waitFor(() => Boolean(store.getState().self));
  (session.host as unknown as { deps: { workspaces: unknown } }).deps.workspaces = { place: () => ({ cwd: worktree, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refresh: async () => undefined, inChannel: () => undefined, agentIn: () => undefined };
  session.host.attachUnattended((channel, cwd) => (channel === 'ws:wt-0123456789ab' ? book.run('wt-0123456789ab', { worktree: cwd ?? worktree, title: 'Nightly fix' }, finish) : undefined));
  const card = () => store.getState().log.filter((l) => l.type === 'agent' && l.channel === 'ws:wt-0123456789ab').at(-1) as { status?: string } | undefined;
  const ended = async () => {
    await waitFor(() => book.endOf('wt-0123456789ab') !== undefined);
    return book.endOf('wt-0123456789ab')!;
  };
  return { session, store, book, worktree, committed, asked, card, ended, go: () => session.submit('fix the flaky test', { channel: 'ws:wt-0123456789ab' }) };
}

describe('an unattended run on a factory', () => {
  it('refuses a write outside its worktree without asking, runs one inside without asking, and notes the refusal', async () => {
    const results: Array<string | undefined> = [];
    const f = await factory(async (_input, gate, step) => {
      results.push(await gate('Write', { file_path: '/etc/hosts', content: 'x' }));
      results.push(await gate('Write', { file_path: 'src/fix.ts', content: 'x' }));
      results.push(await gate('Bash', { command: 'git push origin main' }));
      step('Bash', true, 'ok');
      return 'Fixed.';
    });
    f.go();
    const end = await f.ended();
    expect(results[0]).toMatch(/Refused on an unattended run: a change outside this worktree/);
    expect(results[1]).toBeUndefined();
    expect(results[2]).toMatch(/a push to the default branch/);
    // Nobody was asked: the ones outside were refused before any approval, the one inside answered yes by itself, with no card.
    expect(f.asked).toEqual(['Write']);
    expect(f.store.getState().approvals).toEqual([]);
    expect(f.store.getState().questions).toEqual([]);
    expect(end.state).toBe('done');
    expect(end.refused.map((r) => r.tool)).toEqual(['Write', 'Bash']);
    expect(end.commit).toBe('abc1234');
    expect(f.committed).toEqual(['Nightly fix: done']);
  }, 20_000);

  it('parks a question, goes on, and ends as Waiting for you with what it assumed', async () => {
    let answer: unknown;
    let after = false;
    const f = await factory(async (input, _gate, step) => {
      answer = await input.askUser!({ kind: 'question', questions: [{ question: 'Which port should the server use?', header: 'Port', multiSelect: false, options: [{ label: '3000', description: '' }, { label: '8080', description: '' }] }] });
      // It went on after the question.
      step('Edit', true, 'edited');
      after = true;
      return 'Done, assuming 3000.';
    });
    f.go();
    const end = await f.ended();
    expect(answer).toEqual({ kind: 'answers', answers: { 'Which port should the server use?': PARKED_ANSWER } });
    expect(after).toBe(true);
    expect(f.card()?.status).toBe('done');
    expect(end.state).toBe('waiting');
    expect(queueStateOf(end)).toBe('waiting');
    expect(end.questions).toEqual(['Which port should the server use?']);
    expect(end.notes).toMatch(/Assumed: the default port/);
    expect(f.store.getState().questions).toEqual([]);
  }, 20_000);

  it('ends as Stuck with why after the same step fails three times in a row, and the conversation is free again', async () => {
    let aborted = false;
    const f = await factory(async (input, _gate, step) => {
      step('Bash', false, 'Error: ECONNREFUSED 127.0.0.1:5432');
      step('Bash', false, 'Error: ECONNREFUSED 127.0.0.1:5432');
      step('Bash', false, 'Error: ECONNREFUSED 127.0.0.1:5432');
      // Beluga stops it as stuck at the third failure, before it goes on.
      aborted = input.signal.aborted;
      throw new Error('aborted');
    });
    f.go();
    const end = await f.ended();
    expect(aborted).toBe(true);
    expect(end.state).toBe('stuck');
    expect(end.why).toMatch(/The same step failed 3 times in a row \(Bash: Error: ECONNREFUSED/);
    expect(f.committed).toEqual(['Nightly fix: so far (stuck)']);
    await waitFor(() => f.card()?.status === 'error');
  }, 20_000);

  it('ends as Stuck when the model stops calling tools', async () => {
    const f = await factory(async () => 'I will now fix the test.');
    f.go();
    const end = await f.ended();
    expect(end.state).toBe('stuck');
    expect(end.why).toBe(TOOLLESS);
  }, 20_000);
});

describe('every run’s tool gate', () => {
  const allowAll: Pick<AgentRunInput, 'vetTool' | 'canUseTool' | 'canUseSecret' | 'asksFirst'> = { canUseTool: async () => true, canUseSecret: async () => true };
  const policy = (cwd: string): PolicyContext => ({ cwd, roots: [cwd], autoEdit: true, scope: 'full', dotenv: true, yourRun: true });

  it('refuses a read of another member’s sign-in store, whoever would approve it', async () => {
    const store = path.join(belugaHomeDir(), 'subscriptions', 'claude', 'sub-0123abcd', '.credentials.json');
    expect(await gateTool('Read', { file_path: store }, allowAll, policy(tmp()))).toBe(SIGN_IN_REFUSED);
    expect(await gateTool('Grep', { pattern: 'token', path: path.join(belugaHomeDir(), 'factory') }, allowAll, policy(tmp()))).toBe(SIGN_IN_REFUSED);
    expect(await gateTool('Bash', { command: 'cat ~/.beluga/subscriptions/codex/sub-0123abcd/auth.json' }, allowAll, policy(tmp()))).toBe(SIGN_IN_REFUSED);
    expect(await gateTool('Bash', { command: 'cat ~/.codex/auth.json' }, allowAll, policy(tmp()))).toBe(SIGN_IN_REFUSED);
    // A file in the project is not one.
    const here = tmp();
    expect(await gateTool('Read', { file_path: path.join(here, 'README.md') }, allowAll, policy(here))).toBeUndefined();
  });
});

describe('what an unattended run may do', () => {
  const place = { worktree: '/srv/wt/a' };
  it('refuses merges, deleting branches and pushes to the default branch; its own branch pushes', () => {
    expect(unattendedVeto('Bash', { command: 'git merge main' }, place)).toMatch(/a merge/);
    expect(unattendedVeto('Bash', { command: 'gh pr merge 12 --squash' }, place)).toMatch(/a merge/);
    expect(unattendedVeto('Bash', { command: 'git branch -D old' }, place)).toMatch(/deleting a branch/);
    expect(unattendedVeto('Bash', { command: 'git push origin --delete old' }, place)).toMatch(/deleting a branch/);
    expect(unattendedVeto('Bash', { command: 'git push origin HEAD:main' }, place)).toMatch(/default branch/);
    expect(unattendedVeto('Bash', { command: 'echo x > /etc/motd' }, place)).toMatch(/outside this worktree/);
    expect(unattendedVeto('Bash', { command: 'git push -u origin beluga/fix-flaky' }, place)).toBeUndefined();
    expect(unattendedVeto('Bash', { command: 'npm test > /tmp/out.log' }, place)).toBeUndefined();
    expect(unattendedVeto('mcp__beluga__send_file', { path: '/srv/wt/a/x' }, place)).toMatch(/sending something out/);
  });

  it('Take Over resumes the same agent’s session, and forks to another agent', () => {
    expect(takeOverMode({ kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3' }, { kind: 'mine', agent: 'claude' })).toBe('resume');
    expect(takeOverMode({ kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3' }, { kind: 'mine', agent: 'codex' })).toBe('fork');
    expect(takeOverMode({ kind: 'factory', id: 'codex:main' }, { kind: 'factory', id: 'claude:main' })).toBe('fork');
  });

  it('an agent reads how the night went: Mine since yesterday, Stuck and Waiting for you with why', () => {
    const now = 1_900_000_000_000;
    const view = {
      id: 'f1',
      name: 'build-box',
      you: { peerId: 'me'.padEnd(16, '0'), role: 'member', signIns: [] },
      members: [{ peerId: 'me'.padEnd(16, '0'), name: 'Ada', role: 'member', online: true, running: 0, queued: 0 }],
      queue: [
        { id: 'ws:wt-0123456789ab', what: 'Fix the flaky test', owner: 'me'.padEnd(16, '0'), runsWith: { kind: 'mine', agent: 'claude' }, state: 'waiting', position: 0, at: now - 3_600_000, why: 'A question is parked for you.', unattended: true },
        { id: 'ws:wt-0123456789ac', what: 'Upgrade deps', owner: 'me'.padEnd(16, '0'), runsWith: { kind: 'mine', agent: 'claude' }, state: 'stuck', position: 0, at: now - 7_200_000, why: 'No progress for 20 minutes.' },
        { id: 'ws:wt-0123456789ad', what: 'Old', owner: 'me'.padEnd(16, '0'), runsWith: { kind: 'mine', agent: 'claude' }, state: 'done', position: 0, at: now - 3 * 86_400_000 },
      ],
    } as unknown as FactoryView;
    const [rows] = queueRows([view], { mine: true, sinceHours: 24, now }) as Array<{ items: Array<{ what: string; state: string; why?: string }> }>;
    expect(rows!.items.map((i) => [i.what, i.state])).toEqual([
      ['Fix the flaky test', 'waiting for you'],
      ['Upgrade deps', 'stuck'],
    ]);
  });
});
