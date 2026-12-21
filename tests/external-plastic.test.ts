import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm } from './fake-cm.js';

/**
 * An external agent on a Plastic project (B2-56): each tool docs/external-agents.md lists for one
 * works with a fake cm, in a folder with no .git, and git never runs. A tool named for git is refused
 * there with the tool to use, and a check-in or a merge shows the owner a card at Full too.
 */

// git and gh are written down if anything runs them (nothing should).
const ran = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async (importReal) => {
  const real = await importReal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const watched = (cmd: string): boolean => /^(git|gh)(\.exe)?$/i.test(path.basename(String(cmd)));
  const execFile = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.execFile as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  const realP = (real.execFile as unknown as Record<symbol, (...a: unknown[]) => Promise<unknown>>)[promisify.custom]!;
  Object.assign(execFile, { [promisify.custom]: (cmd: string, ...rest: unknown[]) => (watched(cmd) && ran.push(cmd), realP(cmd, ...rest)) });
  const spawn = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.spawn as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  return { ...real, default: { ...real, execFile, spawn }, execFile, spawn };
});

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

// Never read the developer's real ~/.claude: a fake Claude Code home for this file.
const CLAUDE_HOME = mkdtempSync(path.join(os.tmpdir(), 'beluga-external-plastic-claude-'));
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
afterAll(() => rmSync(CLAUDE_HOME, { recursive: true, force: true }));

const { otherTools } = await import('../src/agent/other-tools.js');
const { Board } = await import('../src/core/board/board.js');
const { attachBoard } = await import('../src/core/board/registry.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { ShareService } = await import('../src/core/shares.js');
const { Store, initialState } = await import('../src/core/store.js');
const { WorkspaceController } = await import('../src/core/workspace-controller.js');
const { callTool } = await import('../src/external/adapters/mcp-tools.js');
const { sessionWorkspace } = await import('../src/external/adapters/session-workspace.js');
const { ALL_METHOD_ROWS, methodTools } = await import('../src/external/adapters/tools/method-rows.js');
const { GIT_ONLY, refusedOnPlastic } = await import('../src/external/adapters/tools/plastic.js');
const { workspaceTools } = await import('../src/external/adapters/tools/workspace.js');
const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
type Session = import('../src/core/session.js').Session;
type Grant = import('../src/external/domain/grant.js').Grant;
type Level = import('../src/external/domain/decide.js').Level;
type ChatControl = import('../src/external/ports/chat-control.js').ChatControl;
type ChatRead = import('../src/external/ports/chat-read.js').ChatRead;
type MethodCalls = import('../src/external/ports/methods.js').MethodCalls;

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A Plastic project (no git) on a small server of its own, with an agent's tools over a real manager. */
async function setup() {
  ran.length = 0;
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-external-plastic-')));
  dirs.push(base);
  const root = path.join(base, 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');

  // The server: changesets by branch, what is merged, and each folder's pending files.
  const changesets = [{ id: 7, branch: '/main', comment: 'Start' }];
  const merged = new Set<string>();
  const pending = new Map<string, string[]>();
  const branches = new Map<string, string>([[root, '/main']]);
  let mainAt = 7;
  // As some cm versions do: the status header's "head:" is the repository's newest changeset, on any branch (B2-151).
  const header = { repoWide: false };
  const newest = (branch: string): number | undefined => changesets.filter((c) => c.branch === branch).at(-1)?.id;
  const add = (branch: string, comment: string): number => {
    const id = Math.max(...changesets.map((c) => c.id)) + 1;
    changesets.push({ id, branch, comment });
    return id;
  };
  const { cm, calls } = fakeCm((args, cwd) => {
    const branch = branches.get(cwd) ?? '/main/beluga-new';
    const top = header.repoWide ? Math.max(...changesets.map((c) => c.id)) : newest('/main');
    if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:${mainAt} - ${mainAt === top ? 'head' : `head:${top}`})\n` : `${branch}@${REP} (cs:${newest(branch) ?? 7} - head)\n`;
    if (args[0] === 'status' && args.includes('--machinereadable') && !args.includes('--ignored')) return (pending.get(cwd) ?? []).map((f) => `PR ${path.join(cwd, f)} False NO_MERGES`).join('\n');
    if (args[0] === 'status') return '';
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    if (args[0] === 'find' && args[1] === 'changeset') {
      const on = /branch='([^']+)'/.exec(args[2]!)?.[1];
      const after = Number(/changesetid > (\d+)/.exec(args[2]!)?.[1] ?? -1);
      const one = /changesetid=(\d+)/.exec(args[2]!)?.[1];
      const found = changesets.filter((c) => (!on || c.branch === on) && c.id > after && (!one || c.id === Number(one))).reverse();
      const format = args.find((a) => a.startsWith('--format=')) ?? '';
      if (format.includes('#')) return found.map((c) => `${c.id}#2026-12-06T02:18:08#kay#${c.branch}#${c.id - 1}#${c.comment}~~cs-end~~`).join('\n');
      if (format.startsWith('--format=cs:')) return found.map((c) => `cs:${c.id} 2026-12-06T02:18:08 kay ${c.comment}`).join('\n');
      return found.map((c) => String(c.id)).join('\n');
    }
    if (args[0] === 'diff' && args.includes('--integration')) return merged.has(args[1]!.slice(3)) ? '' : 'C|"Jump.cs"\n';
    if (args[0] === 'diff' && args.includes('--format={status}|{path}')) return 'A|"Jump.cs"\n';
    if (args[0] === 'checkin') {
      // Named paths come on stdin; none named: everything pending (--all --private).
      const named = (calls.at(-1)!.input ?? '').split(/\r?\n/).filter(Boolean).map((a) => path.relative(cwd, a).replaceAll('\\', '/'));
      pending.set(cwd, named.length ? (pending.get(cwd) ?? []).filter((f) => !named.includes(f)) : []);
      const made = add(branch, args.find((a) => a.startsWith('-c='))?.slice(3) ?? '');
      // As cm: the folder that checked in is on its new changeset.
      if (cwd === root) mainAt = made;
      return `Created changeset cs:${made}@br:${branch}@${REP}\n`;
    }
    if (args[0] === 'merge' && args.includes('--merge')) {
      merged.add(args[1]!.slice(3));
      return `Created changeset cs:${add('/main', 'Merge')}@/main@${REP} (mount:'/')\n`;
    }
    if (args[0] === 'merge') return 'The file /Jump.cs#cs:8 was added on source and will be added as result of the merge\n';
    if (args[0] === 'update' && cwd === root) mainAt = newest('/main')!;
    if (args[0] === 'undo' && args[1] === '.') pending.set(cwd, []);
    return '';
  });

  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(wsStore);
  mgr.cm = cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  // Normal workspaces, whatever disk the temp folder is on (an APFS one clones).
  mgr.plasticClone = { ...mgr.plasticClone, can: async () => ({ ok: false }) };
  mgr.addProject(root);
  await mgr.refresh();
  const store = new Store(initialState('room'));
  const ctl = new WorkspaceController({ manager: mgr, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), otherTools });
  await ctl.refresh();
  const project = () => mgr.list.find((p) => p.root === root)!;
  const tasks = () => project().workspaces.filter((w) => w.kind === 'worktree');
  /** A task's folder is on its branch, and its agent wrote a file there. */
  const wrote = (id: string, file: string): void => {
    const ws = mgr.find(id)!;
    branches.set(ws.path, ws.branch ?? ws.base!);
    writeFileSync(path.join(ws.path, file), 'class Jump {}\n');
    pending.set(ws.path, [...(pending.get(ws.path) ?? []), file]);
  };
  /** A pending-mode task's turn ended: Beluga puts its files in the main folder, where cm sees them as pending. */
  const turnEnded = async (id: string): Promise<void> => {
    await mgr.land(id, '');
    await ctl.refresh();
    pending.set(root, [...new Set([...(pending.get(root) ?? []), ...Object.keys(mgr.find(id)!.plasticTask!.pendingMode!.laid)])]);
  };

  const session = { store, workspaces: ctl } as unknown as Session;
  const board = new Board({ store, dir: null, projectName: () => 'game' });
  const work = new BoardWork({ store, board, controller: ctl, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, sweepMs: 0 });
  attachBoard(session, work);

  /** The tasks an agent works in now. */
  const working = new Set<string>();
  const reads = {
    // A git project beside it, to tell the two apart.
    projects: () => [{ id: project().id, name: 'game' }, { id: 'web', name: 'web' }],
    chats: () => tasks().map((w) => ({ id: w.id, kind: 'project', title: w.name, projectId: w.projectId, projectName: 'game', status: working.has(w.id) ? 'running' : 'idle', createdBy: 'you', creationSource: 'beluga' })),
    runtimes: async () => [],
  } as unknown as ChatRead;
  const control = {
    // The chat port makes the task's folder as a launch does, and no agent runs here.
    launch: async ({ projectId, name, pending: mode }: { projectId: string; name?: string; pending?: boolean }) => ({ chatId: (await ctl.newWorktree(projectId, name ?? 'task', { quiet: true, ...(mode !== undefined ? { pending: mode } : {}) }))!.id, runId: 'r1', delivery: 'started' }),
    send: async () => ({ runId: 'r2', delivery: 'started' }),
    checkPick: async () => undefined,
  } as unknown as ChatControl;
  const method = vi.fn(() => ({ ok: true }));
  const methods = { call: method, channelOfRequest: () => undefined, projectsOf: () => [project().id], dashboardExists: () => true, changedPlan: () => false, postAs: vi.fn(), personName: (id: string) => id } as unknown as MethodCalls;
  const port = sessionWorkspace(session);
  const tools = refusedOnPlastic([...workspaceTools(reads, port, control), ...methodTools(ALL_METHOD_ROWS, reads, methods, () => 'g')], port.plastic);

  const cards: Array<{ title: string; detail: string }> = [];
  const worked = new Set<string>();
  const deps = { audit: { append: () => undefined, recent: () => [] }, ask: async (title: string, detail: string) => (cards.push({ title, detail }), 'yes' as const), now: Date.now, always: new Set<string>(), live: () => true, cards: new Map() };
  const grant = (level: Level): Grant => ({ id: 'g', name: 'GrokBot', clientId: 'c', redirectHost: 'h', route: 'local', level, projects: 'all', chats: { dms: false, groups: false }, createdAt: 0, expiresAt: Date.now() + 60_000, lastSeen: 0 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (name: string, args: Record<string, unknown> = {}, level: Level = 'full'): Promise<any> => {
    const out = await callTool(tools.find((t) => t.name === name)!, args, grant(level), deps as never);
    const said = JSON.parse((out.content[0] as { text: string }).text);
    if (!out.isError) worked.add(name);
    // A read's answer is data: its own JSON inside the wrapper.
    return said.result?.untrusted ? JSON.parse(said.result.text) : said;
  };
  /** A teammate checked in on /main: the main folder is behind it now. */
  const teammate = (): number => add('/main', 'Teammate');
  return { root, mgr, project, tasks, wrote, turnEnded, teammate, header, pending, board, work, call, cards, calls, worked, method, working, port };
}

/** The tools the doc lists for a Plastic project: the first cell of each row of its table. */
function listedTools(): string[] {
  const doc = readFileSync(path.join(__dirname, '..', 'docs', 'external-agents.md'), 'utf8');
  const lines = doc.slice(doc.indexOf('\n## Plastic projects')).split(/\r?\n/);
  // Its first table only: the one after it lists the tools that are refused.
  const from = lines.findIndex((l) => l.startsWith('|'));
  const rows = lines.slice(from, from + lines.slice(from).findIndex((l) => !l.startsWith('|')));
  return rows.flatMap((l) => /^\| `([a-z_]+)`/.exec(l)?.[1] ?? []);
}

describe('an external agent on a Plastic project', () => {
  it('does a task’s whole flow with the listed tools: no .git, and git never runs', async () => {
    const t = await setup();
    const id = t.project().id;
    expect((await t.call('list_work')).projects.find((p: { id: string }) => p.id === id)).toMatchObject({ scm: 'plastic' });

    // A task from the board, and one from a message: each a Plastic workspace on its own branch.
    const issue = t.board.create({ projectId: id, title: 'Jump higher', status: 'todo' }, t.work.me());
    const started = await t.call('start_task', { key: issue.key });
    const task = t.mgr.find(started.chatId)!;
    expect(task).toMatchObject({ branch: expect.stringMatching(/^\/main\//), base: '/main', plasticTask: { rep: REP, baseCs: 7 }, startedByAgent: { name: 'GrokBot' } });
    const second = (await t.call('start_worktree', { project: 'game', message: 'Run faster', name: 'run-faster' })).chatId as string;
    const at = await t.call('plastic_task_at', { project: 'game', changeset: 7, name: 'from seven' });
    expect(t.mgr.find(at.id)).toMatchObject({ base: '/main', plasticTask: { baseCs: 7 }, startedByAgent: { name: 'GrokBot' } });

    // Its state: branch, changesets ahead and behind, the pending files.
    t.wrote(task.id, 'Jump.cs');
    expect(await t.call('plastic_status', { where: task.id })).toMatchObject({ branch: task.branch, mergesInto: '/main', changesetsAhead: 0, changesetsBehind: 0, merged: false, pending: [{ path: 'Jump.cs', state: 'private' }], pendingCount: 1 });
    expect((await t.call('plastic_changes', { task: task.id, file: 'Jump.cs' })).diff).toContain('+class Jump {}');

    // Pending work doesn't merge, and the refusal names the tools that check it in.
    expect(await t.call('merge_worktree', { worktree: task.id })).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/plastic_checkin.*plastic_land/) });
    expect(t.calls.some((c) => c.args.includes('--merge'))).toBe(false);
    // Asked to handle conflicts (or forced), it isn't refused: its files are checked in and it merges, a conflict going to its agent, as plastic_land does (B2-147).
    const landNow = t.port.plastic.land;
    const landed: string[] = [];
    (t.port.plastic as { land: unknown }).land = async (id: string) => (landed.push(id), { landed: false, reason: 'conflict', files: ['Jump.cs'], solving: true });
    expect(await t.call('merge_worktree', { worktree: task.id, handleConflicts: true })).toMatchObject({ merged: false, reason: 'conflict', files: ['Jump.cs'], resolving: true, note: expect.stringContaining('beluga_chat_wait') });
    // Its card says the pending files go in first.
    expect(t.cards.at(-1)!.detail).toContain('checked in on its branch first');
    (t.port.plastic as { land: unknown }).land = async (id: string) => (landed.push(id), { landed: true, changesets: 1, into: '/main' });
    expect(await t.call('merge_worktree', { worktree: task.id, force: true })).toEqual({ merged: true });
    expect(landed).toEqual([task.id, task.id]);
    (t.port.plastic as { land: unknown }).land = landNow;

    // A check-in reaches teammates: a card at Full too, with the paths on it. Only those go in.
    t.wrote(task.id, 'Notes.txt');
    t.cards.length = 0;
    expect(await t.call('plastic_checkin', { where: task.id, paths: ['Jump.cs'], comment: 'Jump higher' })).toEqual({ checkedIn: ['Jump.cs'], changeset: 8 });
    expect(t.cards).toEqual([{ title: expect.stringContaining('check in a file'), detail: 'Jump.cs' }]);
    expect(t.calls.find((c) => c.args[0] === 'checkin')).toMatchObject({ cwd: task.path });
    expect(await t.call('plastic_status', { where: task.id })).toMatchObject({ changesetsAhead: 1, pending: [{ path: 'Notes.txt' }] });
    expect(await t.call('plastic_changes', { task: task.id })).toMatchObject({ branch: task.branch, mergesInto: '/main', changesets: [{ changeset: 8, comment: 'Jump higher' }], files: expect.arrayContaining([expect.objectContaining({ path: 'Jump.cs' })]) });
    expect(await t.call('plastic_checkin', { where: task.id, paths: ['Notes.txt'] })).toMatchObject({ checkedIn: ['Notes.txt'] });

    // History in changesets, the preview, then the merge on the server: the main folder follows.
    expect((await t.call('plastic_changesets', { where: 'game', options: { branch: task.branch } })).changesets).toMatchObject([{ changeset: 9 }, { changeset: 8, owner: 'kay', comment: 'Jump higher' }]);
    expect(await t.call('plastic_changeset', { where: 'game', changeset: 8 })).toMatchObject({ changeset: 8, comment: 'Jump higher', files: [{ path: 'Jump.cs', state: 'added' }] });
    expect(await t.call('plastic_merge_preview', { task: task.id })).toMatchObject({ from: task.branch, into: '/main', pending: 0, changesetCount: 2, files: 1 });
    t.cards.length = 0;
    expect(await t.call('merge_worktree', { worktree: task.id })).toMatchObject({ merged: true, mainFolder: { kind: 'updated' } });
    expect(t.cards).toHaveLength(1);
    expect(t.calls.find((c) => c.args.includes('--merge'))!.args.slice(0, 3)).toEqual(['merge', `br:${task.branch}`, '--to=br:/main']);
    expect(await t.call('plastic_status', { where: task.id })).toMatchObject({ merged: true });

    // Land: what is pending is checked in, then the branch merges. A card at Full too.
    t.wrote(second, 'Run.cs');
    t.cards.length = 0;
    // Not while its agent works: nothing is checked in or merged, and no card.
    t.working.add(second);
    const checkins = t.calls.filter((c) => c.args[0] === 'checkin').length;
    expect(await t.call('plastic_land', { task: second })).toMatchObject({ landed: false, reason: 'busy' });
    expect(t.cards).toEqual([]);
    expect(t.calls.filter((c) => c.args[0] === 'checkin')).toHaveLength(checkins);
    t.working.clear();
    // A conflict says what to call next.
    const land = t.port.plastic.land;
    // Handed to the task's agent: the land follows, and no other solve is offered (B2-131).
    (t.port.plastic as { land: unknown }).land = async () => ({ landed: false, reason: 'conflict', files: ['Run.cs'], solving: true });
    expect(await t.call('plastic_land', { task: second })).toMatchObject({ landed: false, reason: 'conflict', resolving: true, next: expect.stringContaining('beluga_chat_wait') });
    (t.port.plastic as { land: unknown }).land = async () => ({ landed: false, reason: 'conflict', files: ['Run.cs'] });
    const again = await t.call('plastic_land', { task: second });
    expect(again).toMatchObject({ landed: false, reason: 'conflict', next: expect.stringContaining('beluga_chat_send') });
    expect(JSON.stringify(again)).not.toContain('handleConflicts');
    (t.port.plastic as { land: unknown }).land = land;
    t.cards.length = 0;
    expect(await t.call('plastic_land', { task: second })).toMatchObject({ landed: true, changesets: 1, into: '/main' });
    expect(t.cards).toEqual([{ title: expect.stringContaining('check in everything pending'), detail: expect.stringContaining('run-faster') }]);

    // The main folder: where it is, and an update that has nothing to bring now.
    expect(await t.call('plastic_status', { where: 'game' })).toMatchObject({ project: 'game', mainFolder: { branch: '/main', behind: false }, tasksStartFrom: '/main', pendingCount: 0 });
    expect(await t.call('plastic_update_main', { project: 'game' })).toMatchObject({ updated: false, upToDate: true, branch: '/main', message: expect.stringContaining('newest') });
    expect(await t.call('archive_worktree', { worktree: second })).toEqual({ archived: true });
    expect(await t.call('restore_worktree', { worktree: second })).toEqual({ restored: true });

    // Every tool the doc lists for a Plastic project ran here, and nothing ran git or made one.
    expect(listedTools().length).toBeGreaterThan(8);
    expect(listedTools().filter((name) => !t.worked.has(name))).toEqual([]);
    expect(ran).toEqual([]);
    expect([t.root, ...t.tasks().map((w) => w.path)].filter((dir) => existsSync(path.join(dir, '.git')))).toEqual([]);
    t.work.stop();
  });

  it('a merge moves the main folder to the branch’s new changeset only when it was on the newest one (B2-76)', async () => {
    const t = await setup();
    const checkedIn = async (name: string): Promise<string> => {
      const id = (await t.call('start_worktree', { project: 'game', message: name, name })).chatId as string;
      t.wrote(id, `${name}.cs`);
      await t.call('plastic_checkin', { where: id, paths: [`${name}.cs`], comment: name });
      return id;
    };
    const updates = (): number => t.calls.filter((c) => c.cwd === t.root && c.args[0] === 'update').length;
    const main = async () => (await t.call('plastic_status', { where: 'game' })).mainFolder;

    // On the newest changeset of /main: it follows the merge.
    const first = await checkedIn('jump');
    expect(await t.call('merge_worktree', { worktree: first })).toMatchObject({ merged: true, mainFolder: { kind: 'updated' } });
    expect(updates()).toBe(1);
    expect(await main()).toMatchObject({ branch: '/main', behind: false });

    // Several merged at once go one at a time: each finds the main folder where the last one left it, so it ends on the newest.
    const many = await Promise.all(['a', 'b', 'c', 'd'].map(checkedIn));
    const results = await Promise.all(many.map((id) => t.mgr.merge(id)));
    expect(results.map((r) => r.ok && r.mainFolder?.kind)).toEqual(['updated', 'updated', 'updated', 'updated']);
    // No merge starts before the main folder followed the one before it.
    expect(t.calls.filter((c) => c.args.includes('--merge') || (c.cwd === t.root && c.args[0] === 'update')).slice(-8).map((c) => c.args[0])).toEqual(['merge', 'update', 'merge', 'update', 'merge', 'update', 'merge', 'update']);
    expect(await main()).toMatchObject({ behind: false });
    const before = updates();

    // On an older one (a teammate checked in since): it stays where it is, and the result says so.
    const at = (await main()).changeset as number;
    const second = await checkedIn('run');
    t.teammate();
    expect(await t.call('merge_worktree', { worktree: second })).toMatchObject({ merged: true, mainFolder: { kind: 'skipped', message: expect.stringContaining(`cs:${at}`) } });
    expect(updates()).toBe(before);
    expect(await main()).toMatchObject({ changeset: at, behind: true });
  });

  it('a task’s merge on top of the main folder’s changeset moves it there, though its own check-ins are newer changesets (B2-151)', async () => {
    const t = await setup();
    t.header.repoWide = true;
    const id = (await t.call('start_worktree', { project: 'game', message: 'Jump', name: 'jump' })).chatId as string;
    t.wrote(id, 'Jump.cs');
    await t.call('plastic_checkin', { where: id, paths: ['Jump.cs'], comment: 'Jump' });
    // The task's check-in (cs:8) is the repository's newest: the header calls cs:7 behind, though it is /main's head.
    expect(await t.call('plastic_status', { where: 'game' })).toMatchObject({ mainFolder: { changeset: 7, behind: true } });
    const result = await t.call('merge_worktree', { worktree: id });
    expect(result).toMatchObject({ merged: true, mainFolder: { kind: 'updated' } });
    expect(JSON.stringify(result)).not.toContain('not the newest');
    expect(t.calls.filter((c) => c.cwd === t.root && c.args[0] === 'update')).toHaveLength(1);
  });

  it.each([{}, { force: true, handleConflicts: true }])('merge_worktree %j merges a task that started with the main folder’s pending changes: those stay behind, as the app’s Merge leaves them (B2-145)', async (how) => {
    const t = await setup();
    // The owner's pending edit in the main folder, before the task starts; it comes along.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { int speed; }\n');
    t.pending.set(t.root, ['Main.cs']);
    const carry = await t.mgr.prepareCarry(t.project().id);
    const id = (await t.call('start_worktree', { project: 'game', message: 'Jump', name: 'jump' })).chatId as string;
    await carry.lay(id);
    t.wrote(id, 'Main.cs');
    writeFileSync(path.join(t.mgr.find(id)!.path, 'Main.cs'), 'class Main { int speed; }\n');
    t.wrote(id, 'Jump.cs');

    // Only the task's own file counts as pending; the one that came along is listed apart.
    expect(await t.call('plastic_status', { where: id })).toMatchObject({ pending: [{ path: 'Jump.cs' }], pendingCount: 1, cameAlong: ['Main.cs'], cameAlongCount: 1 });
    await t.call('plastic_checkin', { where: id, paths: ['Jump.cs'], comment: 'Jump' });
    expect(await t.call('merge_worktree', { worktree: id, ...how })).toMatchObject({ merged: true });
    // Never checked in for the task: still pending in its folder.
    expect(t.pending.get(t.mgr.find(id)!.path)).toEqual(['Main.cs']);
    t.work.stop();
  });

  it.each([{}, { force: true, handleConflicts: true }])('merge_worktree %j: what is pending as a task’s folder is made is not its work, not counted nor checked in (B2-145)', async (how) => {
    const t = await setup();
    // Any new task folder lists Generated.cs as pending from the start (an import a tool runs, say).
    const get = t.pending.get.bind(t.pending);
    t.pending.get = (dir: string) => {
      if (dir === t.root || t.pending.has(dir)) return get(dir);
      writeFileSync(path.join(dir, 'Generated.cs'), 'made\n');
      t.pending.set(dir, ['Generated.cs']);
      return ['Generated.cs'];
    };
    const id = (await t.call('start_worktree', { project: 'game', message: 'Jump', name: 'jump' })).chatId as string;
    expect(t.mgr.find(id)!.status).toMatchObject({ changed: 0 });
    expect(await t.call('plastic_status', { where: id })).toMatchObject({ pendingCount: 0, cameAlong: ['Generated.cs'] });

    t.wrote(id, 'Jump.cs');
    await t.call('plastic_checkin', { where: id, paths: ['Jump.cs'], comment: 'Jump' });
    expect(await t.call('merge_worktree', { worktree: id, ...how })).toMatchObject({ merged: true });
    expect(t.pending.get(t.mgr.find(id)!.path)).toEqual(['Generated.cs']);

    // Once the task changes it, it is the task's own work and counts.
    writeFileSync(path.join(t.mgr.find(id)!.path, 'Generated.cs'), 'changed by the task\n');
    expect(await t.call('plastic_status', { where: id })).toMatchObject({ pendingCount: 1, pending: [{ path: 'Generated.cs' }] });
    // So it goes into the merge: a forced merge checks it in, a plain one waits until it is checked in.
    if (!how.force) {
      expect(await t.call('merge_worktree', { worktree: id })).toMatchObject({ error: 'invalid_request' });
      await t.call('plastic_checkin', { where: id, paths: ['Generated.cs'], comment: 'Generated' });
    }
    expect(await t.call('merge_worktree', { worktree: id, ...how })).toMatchObject({ merged: true });
    expect(t.pending.get(t.mgr.find(id)!.path)).toEqual([]);
    t.work.stop();
  });

  it('a tool named for git is refused there with the tool to use, and a Plastic tool is refused on a git project', async () => {
    const t = await setup();
    const task = (await t.call('start_worktree', { project: 'game', message: 'Jump', name: 'jump' })).chatId as string;
    const refused = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const said = await t.call(name, args);
      expect(said, name).toMatchObject({ error: 'invalid_request' });
      return said.message as string;
    };
    expect(await refused('git_log', { where: 'game' })).toMatch(/Plastic project.*plastic_changesets/);
    expect(await refused('git_update_main', { project: 'game' })).toContain('plastic_update_main');
    expect(await refused('worktree_commit', { chat: task })).toContain('plastic_checkin');
    expect(await refused('git_merge_preview', { chat: task })).toContain('plastic_merge_preview');
    expect(await refused('pr_merge_to_base', { chat: task })).toContain('plastic_land');
    expect(await refused('ci_runs', { project: 'game' })).toContain('merge_worktree');
    // Each tool named for git says a tool that exists.
    const names = new Set<string>(['merge_worktree', 'project_branches', ...listedTools()]);
    for (const [tool, instead] of Object.entries(GIT_ONLY)) expect([...instead.matchAll(/\b(?:plastic|merge|project)_[a-z_]+/g)].filter((m) => !names.has(m[0])), tool).toEqual([]);
    // None of them reached its method, and a git project still does.
    expect(t.method).not.toHaveBeenCalled();
    await t.call('git_log', { where: 'web' });
    expect(t.method).toHaveBeenCalledTimes(1);
    expect(await refused('plastic_status', { where: 'web' })).toMatch(/git project.*worktree_info/);
    expect(await refused('plastic_update_main', { project: 'web' })).toContain('git_update_main');
    expect(ran).toEqual([]);
    t.work.stop();
  });

  it('a check-in asks at every level, never a secret file, and a refusal leaves everything pending', async () => {
    const t = await setup();
    const task = (await t.call('start_worktree', { project: 'game', message: 'Jump', name: 'jump' })).chatId as string;
    t.wrote(task, 'Jump.cs');
    for (const level of ['ask', 'trusted', 'full'] as const) {
      t.cards.length = 0;
      // A path that is not pending: nothing goes in, and the refusal says where to look.
      expect(await t.call('plastic_checkin', { where: task, paths: ['Missing.cs'] }, level)).toMatchObject({ error: 'not_found', message: expect.stringContaining('plastic_status') });
      expect(t.cards, level).toHaveLength(1);
    }
    expect(await t.call('plastic_checkin', { where: task, paths: ['.env'] })).toMatchObject({ error: 'capability_denied' });
    expect(await t.call('plastic_checkin', { where: task, paths: ['../other/x.cs'] })).toMatchObject({ error: 'invalid_request' });
    expect(t.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
    expect(await t.call('plastic_status', { where: task })).toMatchObject({ pendingCount: 1, changesetsAhead: 0 });
    t.work.stop();
  });

  it('pending changes mode: a task with no branch, its work listed in the main folder, checked in from there with a card that lists the paths', async () => {
    const t = await setup();
    const id = t.project().id;
    // Asked for on both starts: no branch, and the result says nothing is checked in.
    const issue = t.board.create({ projectId: id, title: 'Jump higher', status: 'todo' }, t.work.me());
    const started = await t.call('start_task', { key: issue.key, then: 'pending' });
    expect(started).toMatchObject({ pendingChanges: { onBranch: '/main', checkedIn: false, note: expect.stringMatching(/main folder.*plastic_checkin/) } });
    const task = started.chatId as string;
    expect(t.mgr.find(task)).toMatchObject({ base: '/main', plasticTask: { pendingMode: { laid: {} } }, startedByAgent: { name: 'GrokBot' } });
    expect(t.mgr.find(task)!.branch).toBeUndefined();
    const second = await t.call('start_worktree', { project: 'game', message: 'Run faster', name: 'run-faster', pendingChanges: true });
    expect(second.pendingChanges).toMatchObject({ checkedIn: false });
    expect(t.mgr.find(second.chatId)!.branch).toBeUndefined();
    // Not asked for: a branch, and no such word. On a git project the input is refused.
    expect(await t.call('start_worktree', { project: 'game', message: 'Swim', name: 'swim' })).not.toHaveProperty('pendingChanges');
    expect(await t.call('start_worktree', { project: 'web', message: 'Swim', pendingChanges: true })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('Plastic project') });

    // Mid-turn: the work is in the task's folder only, and a check-in has nothing to take yet.
    t.wrote(task, 'Jump.cs');
    expect(await t.call('plastic_status', { where: task })).toMatchObject({ pendingChanges: true, onBranch: '/main', checkedIn: false, inMainFolder: [], notInMainFolderYet: 1, pendingCount: 1 });
    expect(await t.call('plastic_checkin', { where: task })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('plastic_status') });

    // The turn ends: its work is pending in the main folder, beside the owner's own, which is not the task's.
    writeFileSync(path.join(t.root, 'Mine.cs'), 'class Mine {}\n');
    t.pending.set(t.root, ['Mine.cs']);
    await t.turnEnded(task);
    expect(existsSync(path.join(t.root, 'Jump.cs'))).toBe(true);
    expect(await t.call('plastic_status', { where: task })).toMatchObject({ checkedIn: false, inMainFolder: [{ path: 'Jump.cs', state: 'private' }], inMainFolderCount: 1, notInMainFolderYet: 0 });
    expect(await t.call('plastic_changes', { task })).toMatchObject({ pendingChanges: true, onBranch: '/main', changesets: [], files: [expect.objectContaining({ path: 'Jump.cs' })] });

    // No branch: what merges one is refused before any card, with the tools to use.
    t.cards.length = 0;
    for (const [name, args] of [['merge_worktree', { worktree: task }], ['plastic_merge_preview', { task }]] as const) {
      expect(await t.call(name, args), name).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/pending changes.*plastic_status.*plastic_checkin/) });
    }
    expect(t.cards).toEqual([]);
    // plastic_land is Put in the Main Folder for it (B2-148): nothing new to put there now, and the main folder's own edits in its files go to the solve.
    expect(await t.call('plastic_land', { task })).toMatchObject({ landed: true, pending: true, files: 0, into: '/main' });
    expect(t.cards).toEqual([{ title: expect.stringContaining('in the main folder'), detail: expect.stringContaining('Nothing is checked in') }]);
    const landNow = t.port.plastic.land;
    (t.port.plastic as { land: unknown }).land = async () => ({ landed: false, reason: 'dirty', files: ['Jump.cs'], solving: true });
    expect(await t.call('plastic_land', { task })).toMatchObject({ landed: false, reason: 'dirty', resolving: true, next: expect.stringContaining('beluga_chat_wait') });
    // merge_worktree with handleConflicts does the same, instead of the refusal it gets without it.
    expect(await t.call('merge_worktree', { worktree: task, handleConflicts: true })).toMatchObject({ merged: false, pending: true, reason: 'dirty', resolving: true, note: expect.stringContaining('beluga_chat_wait') });
    (t.port.plastic as { land: unknown }).land = landNow;
    t.cards.length = 0;
    expect(await t.call('plastic_checkin', { where: task, paths: ['Jump.cs'] })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('no paths') });
    expect(t.cards).toEqual([]);
    expect(t.calls.some((c) => c.args[0] === 'checkin' || c.args.includes('--merge'))).toBe(false);

    // A turn that ends while the card waits: what would go in is no longer what the card listed, so nothing goes in.
    t.wrote(task, 'Late.cs');
    expect(await t.call('plastic_checkin', { where: task })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('not in the main folder yet') });
    await t.turnEnded(task);
    expect(t.calls.some((c) => c.args[0] === 'checkin')).toBe(false);

    // The check-in: a card at every level, Full too, with the task's paths on it. Only those go in, from the main folder.
    // A file the main folder doesn't have yet holds every level's call back after its card.
    t.wrote(task, 'Wait.cs');
    for (const level of ['ask', 'trusted', 'full'] as const) {
      t.cards.length = 0;
      expect(await t.call('plastic_checkin', { where: task }, level), level).toMatchObject({ error: 'invalid_request' });
      expect(t.cards, level).toEqual([{ title: expect.stringMatching(/check in the work of task .*2 files.*main folder/), detail: 'Jump.cs\nLate.cs' }]);
    }
    expect(t.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
    await t.turnEnded(task);
    t.cards.length = 0;
    expect(await t.call('plastic_checkin', { where: task, comment: 'Jump higher' })).toEqual({ checkedIn: ['Jump.cs', 'Late.cs', 'Wait.cs'], changeset: 8 });
    expect(t.cards).toEqual([{ title: expect.stringContaining('3 files'), detail: 'Jump.cs\nLate.cs\nWait.cs' }]);
    expect(t.calls.filter((c) => c.args[0] === 'checkin')).toMatchObject([{ cwd: t.root }]);
    expect(await t.call('plastic_status', { where: task })).toMatchObject({ checkedIn: true, inMainFolder: [], pendingCount: 0 });
    expect(t.mgr.find(task)!.plasticTask).toMatchObject({ baseCs: 8, pendingMode: { laid: {}, checkedIn: true } });
    // The owner's own file is still pending there.
    expect((await t.call('plastic_status', { where: 'game' })).pending.map((f: { path: string }) => f.path).sort()).toEqual(['Mine.cs']);
    expect(ran).toEqual([]);
    t.work.stop();
  });

  it('start_task with checkinPaths and localChanges: what was checked in does not also come along', async () => {
    const t = await setup();
    const issue = t.board.create({ projectId: t.project().id, title: 'Board card', status: 'todo' }, t.work.me());
    mkdirSync(path.join(t.root, 'Board'), { recursive: true });
    writeFileSync(path.join(t.root, 'Board', 'BOB-1.md'), '# BOB-1\n');
    writeFileSync(path.join(t.root, 'Mine.cs'), 'class Mine {}\n');
    t.pending.set(t.root, ['Board/BOB-1.md', 'Mine.cs']);
    const started = await t.call('start_task', { key: issue.key, checkinPaths: ['Board/BOB-1.md'], localChanges: true });
    expect(started).toMatchObject({ checkedIn: { paths: ['Board/BOB-1.md'], changeset: 8 }, carried: { count: 1, paths: ['Mine.cs'] } });
    expect(t.mgr.find(started.chatId)!.carried?.files.map((f) => f.path)).toEqual(['Mine.cs']);
    t.work.stop();
  });

  it('start_task refuses a folder in checkinPaths with a secret file pending under it, and checks nothing in', async () => {
    const t = await setup();
    const issue = t.board.create({ projectId: t.project().id, title: 'Board card', status: 'todo' }, t.work.me());
    mkdirSync(path.join(t.root, 'Board'), { recursive: true });
    writeFileSync(path.join(t.root, 'Board', 'BOB-1.md'), '# BOB-1\n');
    writeFileSync(path.join(t.root, 'Board', '.env'), 'KEY=1\n');
    t.pending.set(t.root, ['Board/BOB-1.md', 'Board/.env']);
    expect(await t.call('start_task', { key: issue.key, checkinPaths: ['board/'] })).toMatchObject({ error: 'capability_denied', message: expect.stringContaining('Board/.env') });
    expect(t.calls.filter((c) => c.args[0] === 'checkin')).toEqual([]);
    t.work.stop();
  });
});
