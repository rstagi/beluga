import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { familyReads, planChats, runChats } from '../src/external/adapters/chat-family.js';
import { sessionReads } from '../src/external/adapters/session-reads.js';
import { sessionWorkspace } from '../src/external/adapters/session-workspace.js';
import { ALL_METHOD_ROWS } from '../src/external/adapters/tools/method-rows.js';
import { methodTools } from '../src/external/adapters/tools/method-tool.js';
import { workspaceTools } from '../src/external/adapters/tools/workspace.js';
import type { ChatControl } from '../src/external/ports/chat-control.js';
import type { MethodCalls } from '../src/external/ports/methods.js';
import { ExternalService } from '../src/external/service.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/**
 * A chat goes with its threads in any project, so an external agent's call on one chat acts on all of
 * them: its grant must reach them all, and one at work asks a person. On the real controller.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

let base: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let app: string;
let secret: string;
let service: ExternalService;
let client: Client | undefined;
let cards: string[];
let onCard: () => Promise<void>;

function repo(name: string): string {
  const dir = path.join(base, 'code', name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 'T');
  writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-external-family-')));
  const [appDir, secretDir] = [repo('app'), repo('secret-project')];
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  store.dispatch({ type: 'prefs', prefs: { agentThreads: true } });
  manager = new WorkspaceManager(wsStore);
  ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), moveToTrash: async () => undefined });
  await ctl.refresh();
  app = manager.list.find((p) => p.root === appDir)!.id;
  secret = manager.list.find((p) => p.root === secretDir)!.id;
  cards = [];
  onCard = async () => undefined;
  const session = { store, workspaces: ctl, toast: () => undefined } as unknown as Session;
  const reads = sessionReads({ state: () => store.getState(), loadHistory: () => [], stepsFor: () => undefined as never, runtimes: async () => [] });
  const handlers = HANDLERS as unknown as Record<string, (s: Session, ...args: readonly unknown[]) => unknown>;
  const calls = {
    ...familyReads(() => store.getState()),
    chatsOf: (kind: 'plan' | 'run', id: string) => (kind === 'plan' ? planChats(store.getState(), id) : runChats(store.getState(), id)),
    call: (method: string, args: readonly unknown[]) => handlers[method]!(session, ...args),
    personName: (id: string) => id,
    projectsOf: (kind: string) => (kind === 'plan' ? [app] : undefined),
    changedPlan: () => false,
  } as unknown as MethodCalls;
  const rows = ALL_METHOD_ROWS.filter((r) => ['chat_remove', 'project_remove', 'plan_discard', 'sentinel_run_delete'].includes(r.name));
  service = new ExternalService({
    configFile: path.join(base, 'c.json'),
    grantFile: path.join(base, 'g.json'),
    auditFile: path.join(base, 'a.jsonl'),
    port: 0,
    tools: [...workspaceTools(reads, sessionWorkspace(session), {} as ChatControl), ...methodTools(rows, reads, calls, () => undefined)],
    ask: async (title, detail) => {
      cards.push(`${title} | ${detail}`);
      await onCard();
      return 'always';
    },
  });
  await service.setEnabled(true);
});
afterEach(async () => {
  await client?.close();
  client = undefined;
  await service.stop();
});

const connect = async (projects: string[] | 'all'): Promise<void> => {
  const { token } = service.grants.create({ name: 'Bot', clientId: 'c', redirectHost: '127.0.0.1', route: 'local', level: 'full', projects, expiresAt: Date.now() + 60_000 });
  client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(service.status().url!), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
};
const call = async (name: string, args: Record<string, unknown>): Promise<string> => ((await client!.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text;
const record = (parent: string): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: 'Lead', root: `ws:${parent}`, depth: 1, task: 'work', startedAt: 1, owed: [] });
const worktree = async (project: string, name: string, parent?: Workspace): Promise<Workspace> => (await ctl.newWorktree(project, name, { quiet: true, ...(parent ? { thread: record(parent.id) } : {}) }))!;
const now = (w: Workspace): Workspace | undefined => manager.find(w.id);
const working = (w: Workspace): void => void store.dispatch({ type: 'agent_event', owner: 'me', requestId: `r-${w.id}`, requester: 'me', event: 'started', text: '', ts: Date.now(), channel: `ws:${w.id}` } as never);

describe('a thread in a project the grant does not reach', () => {
  it('refuses the archive, the restore and the delete of its chat, and says nothing of that project', async () => {
    const lead = await worktree(app, 'lead');
    const kid = await worktree(secret, 'hidden-name', lead);
    await connect([app]);
    const refused = async (name: string, args: Record<string, unknown>): Promise<void> => {
      const out = await call(name, args);
      expect(out).toContain('project_denied');
      expect(out).not.toMatch(/secret-project|hidden-name/);
    };
    await refused('archive_worktree', { worktree: lead.id });
    await refused('chat_remove', { chat: lead.id });
    expect([now(lead)!.archived, now(kid)!.archived]).toEqual([undefined, undefined]);
    await ctl.archive(lead.id);
    await refused('restore_worktree', { worktree: lead.id });
    expect([now(lead)!.archived, now(kid)!.archived]).toEqual([true, true]);
    expect(cards.join(' ')).not.toMatch(/secret-project|hidden-name/);
  });

  it('refuses the delete of a project whose chat started it', async () => {
    const lead = await worktree(app, 'lead');
    const kid = await worktree(secret, 'kid', lead);
    await connect([app]);
    expect(await call('project_remove', { project: 'app' })).toContain('project_denied');
    expect(manager.list.some((p) => p.id === app)).toBe(true);
    expect(now(kid)!.archived).toBeFalsy();
  });

  it('refuses what Beluga archives for a plan or a sentinel run', async () => {
    const lead = await worktree(app, 'lead');
    await worktree(secret, 'kid', lead);
    const was = store.getState();
    (store as unknown as { state: unknown }).state = { ...was, plans: { ...was.plans, plans: [{ id: 'plan1', projectId: app, home: `ws:${lead.id}`, status: 'draft', body: { milestones: [] }, runs: {} }] }, sentinel: { ...was.sentinel, runs: [{ id: 'run1', sentinelId: 's', state: 'done', channel: `ws:${lead.id}`, steps: [] }] } };
    expect(planChats(store.getState(), 'plan1')).toEqual([lead.id]);
    expect(runChats(store.getState(), 'run1')).toEqual([lead.id]);
    await connect([app]);
    expect(await call('plan_discard', { plan: 'plan1' })).toContain('project_denied');
    expect(await call('sentinel_run_delete', { run: 'run1', what: 'run' })).toContain('project_denied');
  });

  it('is looked for again after the card: a thread started meanwhile is not taken', async () => {
    const lead = await worktree(app, 'lead');
    await connect([app]);
    let kid: Workspace | undefined;
    onCard = async () => {
      kid = await worktree(secret, 'kid', lead);
    };
    expect(await call('archive_worktree', { worktree: lead.id })).toContain('project_denied');
    expect([now(lead)!.archived, now(kid!)!.archived]).toEqual([undefined, undefined]);
  });
});

describe('a thread in reach', () => {
  it('at work is counted on the archive card, and an Always for the project covers it (B2-75)', async () => {
    const lead = await worktree(app, 'lead');
    const kid = await worktree(secret, 'kid', lead);
    const next = await worktree(app, 'next');
    const other = await worktree(secret, 'other', next);
    working(kid);
    working(other);
    await connect([app, secret]);
    expect(await call('archive_worktree', { worktree: lead.id })).toContain('"archived":true');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatch(/One thread or worktree goes with it. 1 of them is at work/);
    expect(now(kid)!.archived).toBe(true);
    expect(await call('archive_worktree', { worktree: next.id })).toContain('"archived":true');
    expect(cards).toHaveLength(1);
  });

  it('with work nobody named is not deleted, and an agent cannot say that a person was told', async () => {
    const lead = await worktree(app, 'lead');
    const kid = await worktree(app, 'kid', lead);
    writeFileSync(path.join(kid.path, 'new.txt'), 'mine\n');
    await connect('all');
    expect(await call('chat_remove', { chat: lead.id, options: { told: [kid.id] } })).toContain('capability_denied');
    expect(await call('chat_remove', { chat: lead.id })).toMatch(/Beluga deleted nothing/);
    expect([Boolean(now(lead)), Boolean(now(kid))]).toEqual([true, true]);
  });
});
