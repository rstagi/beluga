import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { FACTORY_GIT, GitOwnerBook, cloneGitEnv, credentialHelper, ownerGitEnv } from '../src/factory/git-owner.js';
import { GitHubSignIn } from '../src/factory/github-sign-in.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { attachFactoryExtension, attachFactoryHost, factoriesOf, factoryCall } from '../src/factory/host.js';
import { runAsAsker } from '../src/core/client-context.js';
import { existsSync } from 'node:fs';
import type { Live } from '../src/machines/setup.js';
import type { Subscriptions } from '../src/core/subscriptions.js';
import type { FactoryView } from '../src/shared/factory.js';
import { type ReadyDeps, Readying } from '../src/machines/ready.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub, startHub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { waitFor } from './helpers.js';

const A = 'Ada_peer_id_0000000000';
const B = 'Bo_peer_id_00000000000';
const TOKEN_A = 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN_B = 'ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TOKEN_F = 'ghp_ffffffffffffffffffffffffffffffffffff';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-git-')));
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

/** Git with only these variables (and none of the machine's own config). */
const git = (args: string[], env: Readonly<Record<string, string>>, cwd?: string, input?: string): string =>
  execFileSync('git', args, { cwd, input, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: cwd ?? os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1', ...env } });

function book(): { book: GitOwnerBook; helper: string; dir: string } {
  const dir = tmp();
  const b = new GitOwnerBook(path.join(dir, 'git'));
  b.setIdentity(A, { name: 'Ada Lovelace', email: 'ada@example.com' });
  b.setIdentity(B, { name: 'Bo Diddley', email: 'bo@example.com' });
  b.setToken(A, TOKEN_A);
  b.setToken(B, TOKEN_B);
  return { book: b, helper: credentialHelper(path.join(dir, 'bin')), dir };
}

describe('git and GitHub as the work’s owner', () => {
  it('gives a run for A A’s author, committer and token, never B’s', () => {
    const { book: b, helper } = book();
    const a = ownerGitEnv(A, b, helper);
    expect(a.env).toMatchObject({ GIT_AUTHOR_NAME: 'Ada Lovelace', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada Lovelace', GIT_COMMITTER_EMAIL: 'ada@example.com', GH_TOKEN: TOKEN_A });
    expect(a.token).toBe('owner');
    expect(JSON.stringify(a.env)).not.toMatch(/Bo Diddley|bo@example|bbbbbbbb/);
    // The helper answers GitHub with the run's own token, and nothing else.
    const fill = (env: Readonly<Record<string, string>>, host: string): string => git(['credential', 'fill'], env, undefined, `protocol=https\nhost=${host}\n\n`);
    expect(fill(a.env, 'github.com')).toContain(`password=${TOKEN_A}`);
    expect(fill(ownerGitEnv(B, b, helper).env, 'github.com')).toContain(`password=${TOKEN_B}`);
    expect(() => fill(a.env, 'gitlab.com')).toThrow();
  });

  it('with no token of A’s the factory’s own is used, and the author is still A', () => {
    const { book: b, helper } = book();
    b.setToken(A, undefined);
    expect(ownerGitEnv(A, b, helper)).toMatchObject({ token: 'none' });
    b.setToken(FACTORY_GIT, TOKEN_F);
    const a = ownerGitEnv(A, b, helper);
    expect(a).toMatchObject({ token: 'factory', env: { GH_TOKEN: TOKEN_F, GIT_AUTHOR_NAME: 'Ada Lovelace' } });
    expect(() => b.setToken(A, 'not a token')).toThrow();
    expect(() => b.setIdentity('../x', { name: 'x', email: 'x@example.com' })).toThrow();
  });

  it('leaves no token in .git/config after a clone', async () => {
    const { book: b, helper } = book();
    const env = cloneGitEnv(A, b, helper)!;
    expect(env.GH_TOKEN).toBe(TOKEN_A);
    // A real clone with that environment: the remote written is the address as given.
    const src = tmp();
    git(['init', '-q', '-b', 'main', src], {});
    git(['-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'], {}, src);
    const to = path.join(tmp(), 'clone');
    git(['clone', '-q', src, to], env);
    expect(readFileSync(path.join(to, '.git', 'config'), 'utf8')).not.toMatch(/ghp_|x-access-token/);

    // Getting a project ready on a factory: the asking member's token, through the helper, never in the command.
    const ran: Array<{ command: string; env?: Readonly<Record<string, string>> }> = [];
    const deps = {
      name: () => 'build-box',
      home: '/home/k',
      platform: 'linux',
      sh: async (command: string, opts?: { env?: Readonly<Record<string, string>> }) => (ran.push({ command, ...(opts?.env ? { env: opts.env } : {}) }), command.includes(' clone ') ? { code: 0, out: '' } : { code: 127, out: '' }),
      isDir: () => false,
      mkdir: () => undefined,
      readFile: () => undefined,
      projects: () => [],
      origin: async () => undefined,
      addProject: async () => ({ id: 'p' }),
      workOutSetup: async () => undefined,
      gh: async () => 'signed_in' as const,
      system: async () => ({ platform: 'linux' as const, pkg: 'apt' as const, sudo: false, nvm: false }),
      cloneEnv: (asker: string | undefined) => cloneGitEnv(asker, b, helper),
    } as unknown as ReadyDeps;
    const r = new Readying(deps);
    r.start('https://github.com/acme/api.git', undefined, undefined, B);
    await waitFor(() => ran.some((x) => x.command.includes(' clone ')));
    const clone = ran.find((x) => x.command.includes(' clone '))!;
    expect(clone.command).toBe("GIT_TERMINAL_PROMPT=0 git clone 'https://github.com/acme/api.git' '/home/k/projects/api'");
    expect(clone.env?.GH_TOKEN).toBe(TOKEN_B);
  });

  it('a commit made in a run on the daemon shows the owner as author', async () => {
    const { book: b, helper } = book();
    const keys = deriveKeys(generateSecret());
    hub = await startHub({ keys });
    const root = tmp();
    git(['init', '-q', '-b', 'main', root], {});
    const store = new Store(initialState('test', 'ask'));
    const authors: string[] = [];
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
        run: async (input: AgentRunInput) => {
          const env = { ...process.env, ...input.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root };
          const made = spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'overnight work'], { cwd: root, env, encoding: 'utf8' });
          if (made.status !== 0) throw new Error(made.stderr);
          authors.push(execFileSync('git', ['log', '-1', '--format=%an <%ae> / %cn <%ce>'], { cwd: root, encoding: 'utf8' }).trim());
          return 'committed';
        },
      }),
    });
    session.start();
    sessions.push(session);
    await waitFor(() => Boolean(store.getState().self));
    (session.host as unknown as { deps: { workspaces: unknown } }).deps.workspaces = { place: () => ({ cwd: root, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refresh: async () => undefined };
    // The owner is the item's, whoever sends the message.
    const owners: Record<string, string> = { 'ws:ada': A, 'ws:bo': B };
    session.host.attachOwnerEnv((channel) => (owners[channel] ? ownerGitEnv(owners[channel]!, b, helper).env : undefined));
    session.submit('commit it', { channel: 'ws:ada' });
    await waitFor(() => authors.length === 1);
    session.submit('commit it', { channel: 'ws:bo' });
    await waitFor(() => authors.length === 2);
    expect(authors).toEqual(['Ada Lovelace <ada@example.com> / Ada Lovelace <ada@example.com>', 'Bo Diddley <bo@example.com> / Bo Diddley <bo@example.com>']);
  }, 20_000);

  it('a member signs in to GitHub from their app: gh runs in a folder of its own, its token only in their file', async () => {
    const { book: b, helper } = book();
    b.setToken(A, undefined);
    const ghRuns: Array<{ args: readonly string[]; env: Readonly<Record<string, string>> }> = [];
    const spawn = (_file: string, args: readonly string[], env: Readonly<Record<string, string>>): Live => {
      ghRuns.push({ args, env });
      const outs: Array<(t: string) => void> = [];
      const exits: Array<(c: number | null) => void> = [];
      setTimeout(() => {
        for (const o of outs) o('! First copy your one-time code: ABCD-1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n');
        setTimeout(() => exits.forEach((e) => e(0)), 5);
      }, 5);
      return { onOut: (l) => void outs.push(l), onExit: (l) => void exits.push(l), write: () => undefined, kill: () => undefined };
    };
    const asked: Array<{ args: readonly string[]; dir?: string }> = [];
    const github = new GitHubSignIn({ book: b, gh: () => '/usr/bin/gh', spawn, run: async (_f, args, env) => (asked.push({ args, dir: env.GH_CONFIG_DIR }), { code: 0, out: `${TOKEN_A}\n` }), name: () => 'build-box', tmp: tmp() });
    const session = {};
    const view = { id: 'f'.repeat(64), you: { role: 'member', signIns: [] }, runners: [], queue: [], limits: { running: 4, perMember: 64 } } as unknown as FactoryView;
    attachFactoryHost(session, { list: () => [view], call: () => undefined });
    const store = new Store(initialState('room'));
    const subs = { attachFactory: () => undefined, add: async () => 'sub-00000000', remove: async () => undefined, env: () => ({}), check: async () => undefined } as unknown as Subscriptions;
    const runs = new FactoryRuns({ store, subscriptions: subs, dir: path.join(tmp(), 'factory'), name: () => 'build-box', command: () => undefined, spawn, git: { book: b, helper, github } }).attach();
    attachFactoryExtension(session, runs);
    const as = <T>(peer: string, fn: () => T): T => runAsAsker({ kind: 'member', id: peer, name: 'x' }, fn);

    const link = await as(A, () => factoryCall(session, 'factory.github.signIn', ['f'.repeat(64)]));
    expect(link).toEqual({ url: 'https://github.com/login/device', code: 'ABCD-1234' });
    await waitFor(() => b.token(A) === TOKEN_A);
    // Its own gh folder, never the Linux user's, stored in its file, then deleted.
    const dir = ghRuns[0]!.env.GH_CONFIG_DIR!;
    expect(dir).toMatch(/beluga-gh-/);
    expect(ghRuns[0]!.args).toContain('--insecure-storage');
    expect(asked[0]).toEqual({ args: ['auth', 'token', '--hostname', 'github.com'], dir });
    await waitFor(() => !existsSync(dir));
    // Their name and email, set from their app; nobody signs in or edits for someone else (the asker is the link's).
    await as(A, () => factoryCall(session, 'factory.git.identity', ['f'.repeat(64), { name: 'Ada L', email: 'ada@example.com' }]));
    expect(b.identity(A)).toEqual({ name: 'Ada L', email: 'ada@example.com' });
    expect(b.identity(B)?.name).toBe('Bo Diddley');
    // The factory's own, added by an admin as a runner.
    await as(B, () => factoryCall(session, 'factory.runners.add', ['f'.repeat(64), { kind: 'github' }]));
    await waitFor(() => b.token(FACTORY_GIT) === TOKEN_A);
    expect(as(B, () => factoriesOf(session))[0]!.runners.map((r) => r.id)).toContain('github');
    // Signed out: the token is gone; a member removed: their identity too.
    await as(A, () => factoryCall(session, 'factory.github.signOut', ['f'.repeat(64)]));
    expect(b.token(A)).toBeUndefined();
    await runs.forgetMember(B);
    expect([b.token(B), b.identity(B)]).toEqual([undefined, undefined]);
  });

  it('a repository neither token can read says so, with Sign In to GitHub There', async () => {
    const { book: b, helper } = book();
    const deps = {
      name: () => 'build-box', home: '/home/k', platform: 'linux',
      sh: async (command: string) => (command.includes(' clone ') ? { code: 128, out: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" } : { code: 127, out: '' }),
      isDir: () => false, mkdir: () => undefined, readFile: () => undefined, projects: () => [], origin: async () => undefined, addProject: async () => ({ id: 'p' }), workOutSetup: async () => undefined,
      gh: async () => 'signed_in' as const, system: async () => ({ platform: 'linux' as const, pkg: 'apt' as const, sudo: false, nvm: false }),
      cloneEnv: (asker: string | undefined) => cloneGitEnv(asker, b, helper),
    } as unknown as ReadyDeps;
    const r = new Readying(deps);
    const run = r.start('https://github.com/acme/secret.git', undefined, undefined, A);
    await waitFor(() => r.status(run.id)?.state === 'failed');
    const step = r.status(run.id)!.steps.find((s) => s.id === 'clone')!;
    expect(step.error).toMatch(/Neither your GitHub sign-in on build-box nor the factory’s own can read that repository/);
    expect(step.fix).toEqual({ words: 'Sign In to GitHub There' });
  });

  it('on the factory daemon, Runs With gives each run its item owner’s git', async () => {
    const { book: b, helper } = book();
    b.setToken(FACTORY_GIT, TOKEN_F);
    b.setToken(B, undefined);
    const store = new Store(initialState('room'));
    const ws = (id: string, by?: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, ...(by ? { askedBy: { kind: 'member', id: by, name: 'x' } } : {}) });
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('wt-a', A), ws('wt-b', B), ws('wt-own')] } as never] });
    let ownerEnv: ((c: string) => Readonly<Record<string, string>> | undefined) | undefined;
    const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: () => 0, attachOwnerEnv: (e: typeof ownerEnv) => void (ownerEnv = e) };
    const subs = { attachFactory: () => undefined } as unknown as Subscriptions;
    new FactoryRuns({ store, subscriptions: subs, host, dir: path.join(tmp(), 'factory'), name: () => 'build-box', command: () => undefined, spawn: () => ({}) as Live, git: { book: b, helper } }).attach();
    expect(ownerEnv!('ws:wt-a')).toMatchObject({ GIT_AUTHOR_NAME: 'Ada Lovelace', GH_TOKEN: TOKEN_A });
    // B has no token there: the factory's, with B's name on the commits.
    expect(ownerEnv!('ws:wt-b')).toMatchObject({ GIT_AUTHOR_NAME: 'Bo Diddley', GIT_COMMITTER_EMAIL: 'bo@example.com', GH_TOKEN: TOKEN_F });
    // The factory's own work: its token, no member's name.
    expect(ownerEnv!('ws:wt-own')).toMatchObject({ GH_TOKEN: TOKEN_F });
    expect(ownerEnv!('ws:wt-own')).not.toHaveProperty('GIT_AUTHOR_NAME');
    expect(ownerEnv!('room')).toBeUndefined();
  });
});
