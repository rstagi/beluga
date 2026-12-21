import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { CONTINUE_PROMPT } from '../src/core/workspace-controller.js';
import { launchThreads } from '../src/core/threads/launch.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { TerminalManager } from '../src/terminal/index.js';
import { CHATS_PROJECT, WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach, waitFor } from './helpers.js';

/**
 * "Never change main": a chat in a project's main folder is questions only, and asking for a
 * change there turns that same chat into a new worktree, where Claude goes on.
 */

const keys = deriveKeys(generateSecret());
let hub: Hub;
let base: string;
let terminals: TerminalManager;
const sessions: Session[] = [];
const home = process.env.BELUGA_HOME;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-move-')));
  process.env.BELUGA_HOME = path.join(base, 'klaud-home');
  terminals = new TerminalManager();
  hub = await startHub({ keys });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  terminals.closeAll();
  await hub?.close();
  process.env.BELUGA_HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(): string {
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  // Beluga's own commits here (a merge's squash) need a name: a CI runner's user has none.
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 'T');
  writeFileSync(path.join(dir, 'README.md'), '# app\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

async function solo(dir: string, script: (input: AgentRunInput) => Promise<string>) {
  const store = new Store(initialState('test', 'ask'));
  const client = new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'kay', shares: [], agent: true }, reconnect: false });
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [dir], hidden: [] });
  const workspaces = new WorkspaceManager(wsStore);
  await workspaces.refresh();
  const runs: AgentRunInput[] = [];
  const session = new Session({
    client,
    store,
    shares: new ShareService([]),
    agentCwd: base,
    workspaces,
    terminals,
    hasGh: async () => false,
    findPr: async () => undefined,
    open: () => undefined,
    desktopNotify: () => undefined,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    saveSettings: () => undefined,
    createAgent: (): AgentBackend => ({
      nameTask: async () => 'blue-button',
      run: async (input) => {
        runs.push(input);
        return script(input);
      },
    }),
  });
  const screen = attach(session);
  session.start();
  sessions.push(session);
  await waitFor(() => store.getState().self, 4000);
  return { session, state: store.getState, screen: screen.store, runs, workspaces };
}

const projectOf = (w: WorkspaceManager) => w.list.find((p) => p.root)!;
const said = (state: () => ReturnType<Store['getState']>, channel: string): string[] => state().log.filter((l) => l.channel === channel).map((l) => ('text' in l ? l.text : ''));

describe('a chat in the main folder', () => {
  it('is read-only, and a change request makes the same chat a worktree, with its session, without asking', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async (input) => {
      // Like real Claude: remember the conversation, and move when asked for a change.
      input.place?.onSession('session-1');
      if (input.place?.askOnly && /blue/.test(input.prompt)) {
        await input.continueInWorktree!('Make the button blue');
        return 'Moving to a new worktree.';
      }
      return 'Answered.';
    });
    // Claude Code files the conversation under the folder it ran in.
    const claudeDir = path.join(base, 'claude');
    process.env.CLAUDE_CONFIG_DIR = claudeDir;
    const filed = (d: string) => path.join(claudeDir, 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'), 'session-1.jsonl');
    mkdirSync(path.dirname(filed(dir)), { recursive: true });
    writeFileSync(filed(dir), '{}\n');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'How does the button work?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    const first = kay.runs[0]!;
    expect(first.place).toMatchObject({ cwd: dir, autoEdit: false, askOnly: { project: 'app' } });
    expect(first.continueInWorktree).toBeTypeOf('function');
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);

    kay.session.askOwnClaude('Please make the button blue', `ws:${chat.id}`);
    await waitFor(() => kay.runs.length === 3, 8000);
    // The same chat, with a worktree of its own: no second conversation.
    const all = kay.workspaces.list.flatMap((p) => p.workspaces);
    const worktree = all.find((w) => w.chat === chat.id)!;
    expect(worktree).toMatchObject({ kind: 'worktree', name: 'blue-button', base: 'origin/main' });
    expect(all.find((w) => w.id === chat.id)).toMatchObject({ kind: 'chat', worktrees: [worktree.id], sessionId: 'session-1' });
    expect(worktree.path).not.toBe(dir);
    const moved = kay.runs[2]!;
    // In the worktree: may edit, starts on the task, and resumes the very same session there.
    expect(moved.prompt.startsWith('Make the button blue\n\n<note>')).toBe(true);
    expect(moved.place).toMatchObject({ cwd: worktree.path, autoEdit: true, resume: 'session-1', forkSession: false });
    expect(moved.place?.askOnly).toBeUndefined();
    // It may get another worktree, in this project or another one.
    expect(moved.continueInWorktree).toBeTypeOf('function');
    expect(existsSync(filed(realpathSync(worktree.path)))).toBe(true);
    // Your own request: no approval card.
    expect(kay.state().approvals).toEqual([]);
    expect(kay.state().questions).toEqual([]);
    // One conversation, start to end, and your screen stayed on it.
    const there = said(kay.state, `ws:${chat.id}`);
    expect(there).toContain('How does the button work?');
    expect(there).toContain('Please make the button blue');
    expect(there).toContain('Moving to a new worktree.');
    expect(there.some((t) => t === 'Working in app · branch blue-button')).toBe(true);
    expect(kay.screen.getState().view).toMatchObject({ kind: 'workspace', id: chat.id });
  });

  it('moves with no card about threads: threads are for work in parallel', { timeout: 30_000 }, async () => {
    const kay = await solo(repo(), async (input) => {
      if (input.place?.askOnly && /blue/.test(input.prompt)) return `told: ${await input.continueInWorktree!('Make the button blue')}`;
      return 'Answered.';
    });
    const stop = launchThreads(kay.session);
    try {
      const project = projectOf(kay.workspaces);
      await kay.session.workspaces!.startChat(project.id, 'Please make the button blue');
      const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
      await waitFor(() => kay.workspaces.list.flatMap((p) => p.workspaces).some((w) => w.chat === chat.id), 15_000);
      expect(kay.state().questions).toEqual([]);
    } finally {
      stop();
    }
  });

  it('continues in a worktree from the button, with what you asked last when no task is given', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'Where is the login code?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    const moving = kay.session.workspaces!.continueInWorktree(chat.id, async (p) => `named-${p.split(' ')[0]!.toLowerCase()}`, {});
    // The sheet doesn't wait: Continue again while it's moving joins that move, it doesn't start another.
    const again = kay.session.workspaces!.continueInWorktree(chat.id, async () => 'other', {});
    const id = await moving;
    expect(await again).toBe(id);
    expect(id?.name).toBe('named-where');
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]!.prompt.startsWith(`${CONTINUE_PROMPT}\n\n<note>`)).toBe(true);
    expect(kay.runs[1]!.place?.cwd).toBe(id!.path);
  });

  it('shows the task once when it is word-for-word what you asked last', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'Make the  login button blue');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);
    // The sheet starts with what you asked last (trimmed): the task is the same message.
    const ws = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'blue-login', { task: 'Make the login button blue' });
    await waitFor(() => kay.runs.length === 2, 4000);
    // Claude still starts on it, there…
    // …with the worktree's own rules after it: the conversation began under the main folder's (questions only, never commit).
    expect(kay.runs[1]!.prompt).toMatch(/^Make the login button blue\n\n<note>\n[\s\S]*works in a worktree now[\s\S]*commit[\s\S]*<\/note>$/);
    expect(kay.runs[1]!.place?.cwd).toBe(ws!.path);
    await waitFor(() => said(kay.state, `ws:${chat.id}`).filter((t) => t === 'Answered.').length === 2, 4000);
    // …but the conversation shows your message once (the one carried over).
    const mine = kay.state().log.filter((l) => l.channel === `ws:${chat.id}` && l.type === 'chat' && l.from === kay.state().self?.peerId);
    expect(mine.map((l) => ('text' in l ? l.text : ''))).toEqual(['Make the  login button blue']);
  });

  it('goes on with a different task as Beluga’s notice, never as your message', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    const project = projectOf(kay.workspaces);
    await kay.session.workspaces!.startChat(project.id, 'How does login work?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);
    const ws = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'login-fix', { task: 'Fix the login bug' });
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(ws?.chat).toBe(chat.id);
    // The agent still gets the task, from Beluga (not you)…
    expect(kay.runs[1]!.prompt).toMatch(/^Fix the login bug\n\n<note>/);
    expect(kay.runs[1]!.requesterName).toMatch(/^Beluga/);
    await waitFor(() => said(kay.state, `ws:${chat.id}`).filter((t) => t === 'Answered.').length === 2, 4000);
    // …and the chat shows it as a small line of Beluga's, not as a message you wrote.
    const mine = kay.state().log.filter((l) => l.channel === `ws:${chat.id}` && l.type === 'chat' && l.from === kay.state().self?.peerId).map((l) => ('text' in l ? l.text : ''));
    expect(mine).toEqual(['How does login work?']);
    const lines = kay.state().log.filter((l) => l.channel === `ws:${chat.id}` && l.type === 'system').map((l) => ('text' in l ? l.text : ''));
    expect(lines.some((t) => /Fix the login bug/.test(t))).toBe(true);
  });
});

describe('a chat with no project', () => {
  it('works in a worktree of the project it names: still the same chat, its session and its scratch files come along', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async (input) => {
      input.place?.onSession('session-2');
      return 'Answered.';
    });
    const claudeDir = path.join(base, 'claude');
    process.env.CLAUDE_CONFIG_DIR = claudeDir;
    const filed = (d: string) => path.join(claudeDir, 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'), 'session-2.jsonl');
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'What does app do?');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    expect(chat.projectId).toBe(CHATS_PROJECT);
    await waitFor(() => said(kay.state, `ws:${chat.id}`).includes('Answered.'), 4000);
    mkdirSync(path.dirname(filed(chat.path)), { recursive: true });
    writeFileSync(filed(chat.path), '{}\n');
    mkdirSync(path.join(chat.path, '.beluga', 'scratch'), { recursive: true });
    writeFileSync(path.join(chat.path, '.beluga', 'scratch', '01-shot.png'), 'png');

    // Without a project, a chat with no project has nowhere to go.
    expect(await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'nowhere', { task: 'Add a line to the README' })).toBeUndefined();

    const wt = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'readme-line', { task: 'Add a line to the README', project: 'app' });
    expect(wt).toMatchObject({ kind: 'worktree', name: 'readme-line', projectRoot: dir, chat: chat.id });
    // Still the same chat, with no project, now working in that worktree.
    expect(kay.workspaces.find(chat.id)).toMatchObject({ kind: 'chat', projectId: CHATS_PROJECT, worktrees: [wt!.id] });
    expect(existsSync(path.join(wt!.path, '.beluga', 'scratch', '01-shot.png'))).toBe(true);
    await waitFor(() => kay.runs.length === 2, 4000);
    expect(kay.runs[1]!.place).toMatchObject({ cwd: wt!.path, autoEdit: true, resume: 'session-2' });
    expect(existsSync(filed(realpathSync(wt!.path)))).toBe(true);
    expect(said(kay.state, `ws:${chat.id}`).some((t) => t === 'Working in app · branch readme-line')).toBe(true);
  });

  it('a second worktree keeps the same agent and folder: it is an extra folder to change', { timeout: 20_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Two changes in app');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    const first = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'first', { task: 'One', project: 'app' });
    await waitFor(() => kay.runs.length === 2, 4000);
    const second = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'second', { task: 'Two', project: 'app' });
    await waitFor(() => kay.runs.length === 3, 4000);
    expect(kay.runs[2]!.place).toMatchObject({ cwd: first!.path, alsoEdit: [second!.path] });
    // Its first worktree archived: the next one is its working folder.
    await kay.session.workspaces!.archive(first!.id);
    expect(kay.session.workspaces!.place(`ws:${chat.id}`)?.cwd).toBe(second!.path);
    // A request to a worktree's agent goes to its chat.
    expect(kay.session.workspaces!.conversationOf(second!.id)?.id).toBe(chat.id);
  });

  it('merging one of its two worktrees leaves the other working, and says so in the chat', { timeout: 30_000 }, async () => {
    const dir = repo();
    const kay = await solo(dir, async () => 'Answered.');
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Two changes in app');
    await waitFor(() => kay.runs.length === 1, 4000);
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    const first = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'header', { task: 'Fix the header', project: 'app' });
    await waitFor(() => kay.runs.length === 2, 4000);
    const second = await kay.session.workspaces!.continueInWorktree(chat.id, async () => 'footer', { task: 'Fix the footer', project: 'app' });
    await waitFor(() => kay.runs.length === 3, 4000);
    writeFileSync(path.join(first!.path, 'header.txt'), 'header\n');
    git(first!.path, 'add', '.');
    git(first!.path, 'commit', '-m', 'Fix the header');
    writeFileSync(path.join(second!.path, 'footer.txt'), 'footer\n');
    expect((await kay.session.workspaces!.merge(first!.id))?.ok).toBe(true);
    expect(readFileSync(path.join(dir, 'header.txt'), 'utf8')).toBe('header\n');
    // The other one is as it was: its folder, its branch, its work not committed yet, and the chat may still change it.
    expect(kay.workspaces.find(second!.id)).toMatchObject({ kind: 'worktree', branch: second!.branch, chat: chat.id });
    expect(kay.workspaces.find(second!.id)?.archived).toBeFalsy();
    expect(readFileSync(path.join(second!.path, 'footer.txt'), 'utf8')).toBe('footer\n');
    expect(existsSync(path.join(dir, 'footer.txt'))).toBe(false);
    const place = kay.session.workspaces!.place(`ws:${chat.id}`)!;
    expect([place.cwd, ...(place.alsoEdit ?? [])]).toContain(second!.path);
    // The merge's line is in the chat, where its conversation is.
    expect(kay.state().log.some((l) => l.channel === `ws:${chat.id}` && l.type === 'system' && 'merged' in l && l.merged)).toBe(true);
    // Archiving the merged one doesn't touch the other.
    await kay.session.workspaces!.archive(first!.id);
    expect(kay.session.workspaces!.place(`ws:${chat.id}`)?.cwd).toBe(second!.path);
    expect(readFileSync(path.join(second!.path, 'footer.txt'), 'utf8')).toBe('footer\n');
  });
});

describe('a chat with no project moves itself', () => {
  /** Like real Claude in a chat with no project: it moves before it changes the project. */
  const mover = (project?: string) => async (input: AgentRunInput): Promise<string> => {
    input.place?.onSession('session-3');
    if (input.continueInWorktree && /README/.test(input.prompt)) return `told: ${await input.continueInWorktree('Add a line to the README', project ? { project } : {})}`;
    return 'Answered.';
  };
  const plainChat = async (kay: Awaited<ReturnType<typeof solo>>, first: string) => {
    await kay.session.workspaces!.startChat(CHATS_PROJECT, first);
    await waitFor(() => kay.runs.length >= 1, 4000);
    return kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
  };
  const worktreeOf = (kay: Awaited<ReturnType<typeof solo>>, id: string) => kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.chat === id);

  it('into the project it names, with no question, and goes on there', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover('app'));
    const chat = await plainChat(kay, 'Add a line to the README of app');
    expect(kay.runs[0]!.continueInWorktree).toBeTypeOf('function');
    expect(kay.runs[0]!.place?.movesFor?.length).toBe(1);
    await waitFor(() => Boolean(worktreeOf(kay, chat.id)), 15_000);
    expect(kay.state().questions).toEqual([]);
    await waitFor(() => kay.runs.length === 2, 8000);
    const wt = worktreeOf(kay, chat.id)!;
    expect(kay.runs[1]!.place).toMatchObject({ cwd: wt.path, autoEdit: true });
    expect(said(kay.state, `ws:${chat.id}`).some((t) => t.startsWith('told: Done: this chat works in the worktree'))).toBe(true);
  });

  it('asks where when the project isn’t clear, and moves where you pick', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover());
    const chat = await plainChat(kay, 'Add a line to the README');
    await waitFor(() => kay.state().questions.length === 1, 8000);
    const q = kay.state().questions[0]!;
    expect(q.question).toMatchObject({ kind: 'question', questions: [{ question: 'Where do you want to work on this?', options: [{ label: 'app' }, { label: 'New project' }, { label: 'Not now' }] }] });
    kay.session.questions.answer(q.qid, { kind: 'answers', answers: { x: 'app' } });
    await waitFor(() => Boolean(worktreeOf(kay, chat.id)), 15_000);
  });

  it('never asks when your message names or @-tags exactly one project, even if its agent left it out', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover());
    const chat = await plainChat(kay, 'Add a line to the README in @app please');
    await waitFor(() => Boolean(worktreeOf(kay, chat.id)), 15_000);
    expect(kay.state().questions).toEqual([]);
  });

  it('stays a chat when you say Not now, and its agent is told', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover());
    const chat = await plainChat(kay, 'Add a line to the README');
    await waitFor(() => kay.state().questions.length === 1, 8000);
    kay.session.questions.answer(kay.state().questions[0]!.qid, { kind: 'answers', answers: { x: 'Not now' } });
    await waitFor(() => said(kay.state, `ws:${chat.id}`).some((t) => t.startsWith('told: The user chose not to work')), 8000);
    expect(worktreeOf(kay, chat.id)).toBeUndefined();
  });

  it('with Move: Ask first, asks before it moves even when the project is clear', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), mover('app'));
    kay.session.setPrefs({ moveToWorktree: 'ask' });
    const chat = await plainChat(kay, 'Add a line to the README of app');
    await waitFor(() => kay.state().questions.length === 1, 8000);
    const q = kay.state().questions[0]!;
    expect(q.question).toMatchObject({ kind: 'question', questions: [{ question: 'Work in a new worktree of app?' }] });
    kay.session.questions.answer(q.qid, { kind: 'answers', answers: { x: 'Work there' } });
    await waitFor(() => Boolean(worktreeOf(kay, chat.id)), 15_000);
  });
});

describe('a scratch project', () => {
  const scratchHome = () => path.join(base, 'Beluga', 'scratch');
  beforeEach(() => {
    process.env.BELUGA_SCRATCH_HOME = scratchHome();
    process.env.BELUGA_PROJECTS_HOME = path.join(base, 'Projects');
  });
  afterEach(() => {
    delete process.env.BELUGA_SCRATCH_HOME;
    delete process.env.BELUGA_PROJECTS_HOME;
  });
  const maker = (where: { newProject?: boolean } = { newProject: true }) => async (input: AgentRunInput): Promise<string> => {
    if (input.continueInWorktree && /tool/.test(input.prompt)) return `told: ${await input.continueInWorktree('Write a small CSV tool in TypeScript', where)}`;
    return 'Answered.';
  };

  it('when no project fits, the agent makes one by itself: named by Beluga, set up and committed, with no question', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), maker());
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Make me a small CSV tool');
    const chat = kay.workspaces.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat')!;
    await waitFor(() => kay.workspaces.list.some((p) => p.scratch && p.workspaces.some((w) => w.chat === chat.id)), 15_000);
    const scratch = kay.workspaces.list.find((p) => p.scratch)!;
    expect(scratch.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(scratch.scratch?.purpose).toBe('Write a small CSV tool in TypeScript');
    expect(realpathSync(path.dirname(scratch.root))).toBe(realpathSync(scratchHome()));
    expect(git(scratch.root, 'branch', '--show-current').trim()).toBe('main');
    expect(git(scratch.root, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
    expect(readFileSync(path.join(scratch.root, '.gitignore'), 'utf8')).toMatch(/node_modules/);
    expect(readFileSync(path.join(scratch.root, 'README.md'), 'utf8')).toMatch(/Write a small CSV tool in TypeScript/);
    expect(kay.state().questions).toEqual([]);
    expect(said(kay.state, `ws:${chat.id}`).some((t) => t === `Made a new project ${scratch.name} for this.`)).toBe(true);
  });

  it('the Where card offers New project when it is unclear, and picking it makes one', { timeout: 20_000 }, async () => {
    const kay = await solo(repo(), maker({}));
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Make me a small CSV tool');
    await waitFor(() => kay.state().questions.length === 1, 8000);
    const q = kay.state().questions[0]!;
    expect(q.question.kind === 'question' && q.question.questions[0]!.options.map((o) => o.label)).toEqual(['app', 'New project', 'Not now']);
    kay.session.questions.answer(q.qid, { kind: 'answers', answers: { x: 'New project' } });
    await waitFor(() => kay.workspaces.list.some((p) => p.scratch && p.workspaces.some((w) => w.chat)), 15_000);
  });

  it('kept, it moves to your projects folder and stays a project like any other; its worktrees still work', { timeout: 30_000 }, async () => {
    const kay = await solo(repo(), maker());
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Make me a small CSV tool');
    await waitFor(() => kay.workspaces.list.some((p) => p.scratch && p.workspaces.some((w) => w.chat && w.kind === 'worktree')), 15_000);
    const made = kay.workspaces.list.find((p) => p.scratch)!;
    const wt = made.workspaces.find((w) => w.chat)!;
    const kept = await kay.session.workspaces!.keepProject(made.id);
    expect(kept?.root).toBe(realpathSync(path.join(base, 'Projects')) + path.sep + made.name);
    const now = kay.workspaces.list.find((p) => p.root === kept!.root)!;
    expect(now.scratch).toBeFalsy();
    expect(existsSync(made.root)).toBe(false);
    // Its worktree is still its, and git still knows its way to the moved repository.
    expect(now.workspaces.find((w) => w.id === wt.id)).toMatchObject({ chat: wt.chat });
    expect(git(wt.path, 'status', '--porcelain')).toBeDefined();
    expect(realpathSync(git(wt.path, 'rev-parse', '--git-common-dir').trim())).toBe(realpathSync(path.join(kept!.root, '.git')));
    // Outward-facing, so it is only offered: no remote yet.
    expect(kept?.offerGitHub).toBe(true);
  });

  it('kept after it was archived, it is a listed project again and its old folder leaves the hidden list', { timeout: 30_000 }, async () => {
    const kay = await solo(repo(), maker());
    await kay.session.workspaces!.startChat(CHATS_PROJECT, 'Make me a small CSV tool');
    await waitFor(() => kay.workspaces.list.some((p) => p.scratch && p.workspaces.some((w) => w.chat && w.kind === 'worktree')), 15_000);
    const made = kay.workspaces.list.find((p) => p.scratch)!;
    // Unused for 30 days: archived (hidden).
    kay.workspaces.setScratch(made.root, { at: 1, archivedAt: 2 });
    kay.workspaces.hideProject(made.id);
    await kay.workspaces.refresh();
    expect(kay.workspaces.list.some((p) => p.id === made.id)).toBe(false);
    const kept = await kay.session.workspaces!.keepProject(made.id);
    expect(kept?.root).toBe(realpathSync(path.join(base, 'Projects')) + path.sep + made.name);
    expect(kay.workspaces.list.find((p) => p.root === kept!.root)?.scratch).toBeFalsy();
    const config = new WorkspaceStore(path.join(base, 'home')).loadConfig();
    expect(config.hidden).not.toContain(made.root);
    expect(config.projects).toContain(kept!.root);
    expect(config.scratch ?? []).toEqual([]);
  });
});
