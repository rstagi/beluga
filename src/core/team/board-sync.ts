import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { JournalFile, type JournalShape } from '../journal-file.js';
import type { Board } from '../board/board.js';
import { type Activity, type Actor, type Assignee, BRIEF_SECTIONS, type BriefSection, type Issue, isArchived, worktreeDoing } from '../board/model.js';
import type { Action } from '../store.js';
import { type Field, type SharedTask, canon, digest, fieldsOf, fromBoard, isPresence, maxClock, merge, onBoard } from './crdt.js';
import { repoTag } from './account.js';
import { OwnPresence } from './own-presence.js';
import type { TeamTracker } from '../board/sync/sync.js';
import type { TeamState, TeamWaiting } from './model.js';
import { createdLine, shared } from './history.js';
import { MAX_SUM_PARTS, SUMS_PER_PART, TaskDelta, type TeamMsg, fieldValue } from './protocol.js';
import type { TeamBoards, TeamLink, TeamPart } from './service.js';

/**
 * A team's board stays in step on every Mac (BLG-222). Every change to a task of a teamed project
 * here, however it was made (you, your Claude's task tools, a plan, a pull request moving it), is
 * seen as it reaches the shared state: the fields that differ from what the team has get a new
 * Lamport time and go to every teammate, with new activity. What comes from a teammate is merged
 * (crdt.ts), what won is written to the board quietly (no activity of its own: the author's
 * lines come with it), and passed on to the other teammates who haven't seen it, so a team of
 * three agrees even where two of them aren't linked to each other.
 *
 * Tasks keep one id and one number on every Mac (BLG-1059: "BLG-12" here is "BLG-12" on Ata's
 * Mac too; each Mac writes it with its own board's prefix). A task's number is a field like any
 * other: whoever made it gave it, and every Mac takes it, its board's next number moving past it.
 * Two tasks made at once with one number (offline, or two Macs at the same moment): the older
 * keeps it, and the Mac that gave the other its number finds it a free one, which then goes to
 * everyone. A task only here (private, archived) makes way for a team task's number. Worktrees,
 * branches, pull requests, proof files and run details stay local; teammates see "Ata is working
 * on this".
 *
 * Offline: changes wait in the courier's outbox (7 days). When a link comes up, both send a
 * digest of every field's clock; a different one is answered with a snapshot (everything, in
 * batches), so a teammate back after longer catches up too.
 *
 * Your own computers (BLG-1484): a repository on two of your computers is one board. Each keeps the
 * team's copy in step with the others through a store per repository (`team-board-<tag>`,
 * net/mesh/account-sync.ts): every task's version, and what each of your computers works on now.
 * A task changed on one goes to teammates from that one, and to your other computers by the store.
 * "You're working on this" is one field for your account (`working.<you>`), true while any computer
 * of yours does it: each says its own in the store, and the field is the OR of them, so your
 * computers never take it from each other. A number clash is settled by one of your computers only
 * (the first with the repository by address, service.ts `settlesNumbers`).
 *
 * File: `team-board.json` (each project's tasks as the team has them, and its clock).
 */

/** The store keeping a repository's board in step between your computers. */
export const boardStoreName = (repo: string): string => `team-board-${repoTag(repo)}`;

/** A task's version between your own computers: every field (its value too: two of yours can stamp one alike) and the lines. */
function storeVersion(t: SharedTask): string {
  const lines = t.acts.filter(shared).map((a) => a.id).sort();
  return createHash('sha256').update(canon({ f: t.fields, a: lines, g: [...(t.gone ?? [])].sort() })).digest('base64url').slice(0, 16);
}

export interface BoardSyncDeps {
  readonly board: Board;
  /** A workspace is still here and not archived. */
  readonly live: (workspaceId: string) => boolean;
  /** Its Claude is at work there now (BLG-278: teammates see the task moving). */
  readonly running?: (workspaceId: string) => boolean;
  /** Where team-board.json lives; null: memory only. */
  readonly dir: string | null;
  /** A task went round too fast and is held for a moment (for the log: a loop to look into). */
  readonly onBrake?: (issueId: string, sends: number) => void;
}

/** What other parts hear: a teammate's change won here (assignment, BLG-223; issues, BLG-224). */
export interface TeamChange {
  readonly link: TeamLink;
  readonly issue: Issue;
  readonly won: Readonly<Record<string, Field>>;
  readonly fresh: boolean;
}

/** A delta that only says who's on a task now (`working.*`, `running.*`): nothing of the task itself. */
/** A task as the team has it, whole, as one frame: its fields, its newest lines, and (so a Mac that missed a drop stops passing that line on) the lines taken back. */
const whole = (t: SharedTask): TaskDelta => ({ id: t.id, fields: { ...t.fields }, acts: t.acts.filter(shared).slice(-SNAPSHOT_ACTS) as TaskDelta['acts'], ...(t.gone?.length ? { drop: [...t.gone] } : {}), ...(t.born ? { born: t.born } : {}) });

const presenceOnly = (d: TaskDelta): boolean => !d.acts.length && !d.drop?.length && !d.born && Object.keys(d.fields).length > 0 && Object.keys(d.fields).every(isPresence);

const BATCH_TASKS = 40;
/** What a Claude says while it works (words, steps, counts): never a start or a stop. */
const QUIET_EVENTS: ReadonlySet<string> = new Set(['text', 'tool', 'progress', 'sub']);
const BATCH_BYTES = 700_000;
const SNAPSHOT_ACTS = 60;
/** An older Mac gets the whole copy again only this long after the last one (BLG-1305: a link going up and down sent it over and over). */
const FULL_COPY_GAP_MS = 5 * 60_000;

/**
 * A task's version as the team shares it (BLG-1305): its fields' clocks and the lines a whole copy
 * carries. Two Macs that agree on a task give it the same one; any change gives it another.
 */
export function versionOf(t: SharedTask): string {
  const h = createHash('sha256');
  for (const name of Object.keys(t.fields).sort()) h.update(`${name}:${t.fields[name]!.l}:${t.fields[name]!.a}\0`);
  for (const a of t.acts.filter(shared).slice(-SNAPSHOT_ACTS)) h.update(`${a.id}\n`);
  return h.digest('base64url').slice(0, 16);
}
/** A linked teammate who hasn't acknowledged for this long counts as not having it. */
const SLOW_ACK_MS = 30_000;
/**
 * The brake: one task sent on more than BRAKE_SENDS times within BRAKE_WINDOW_MS is going round
 * (a loop between Macs, BLG-942), not being edited. Its changes are still merged and written here,
 * but held, and after BRAKE_HOLD_MS it goes once, whole, to every teammate (a whole task merges
 * the same as its pieces, so nothing is lost). A loop then costs one frame per task every few
 * seconds instead of freezing the daemon. (Sixty edits from three Macs at once, far faster than
 * people or their Claudes edit, send the busiest task on 37 times in the window; the loop that
 * froze a daemon on 2026-11-13 sent it on about 180.)
 */
export const BRAKE_SENDS = 80;
/** How soon after a change the team's copy is written. */
const SAVE_MS = 1000;
export const BRAKE_WINDOW_MS = 10_000;
/** The clock of a task's first number: lower than any change made to it. */
const SEED_CLOCK = 1;
export const BRAKE_HOLD_MS = 5_000;

export class TeamBoardSync implements TeamPart {
  private clocks: Record<string, number> = {};
  private tasks: Record<string, Record<string, SharedTask>> = {};
  /** team-board.json: megabytes for a busy team, so written in the background (BLG-942). */
  private readonly file: JournalFile<SharedTask> | undefined;
  private readonly listeners: Array<(c: TeamChange) => void> = [];
  private readonly reconciled = new Set<string>();
  private readonly locals: Array<(issue: Issue, changed: Readonly<Record<string, Field>>) => void> = [];
  /** My worktrees whose Claude was at work when last told (only a change goes out). */
  private runs = new Set<string>();
  /** When each task was last sent on (the brake's window). */
  private readonly sends = new Map<string, number[]>();
  /** Tasks held by the brake, and their project. */
  private readonly held = new Map<string, string>();
  private brakeTimer: NodeJS.Timeout | undefined;
  /** When each link last got the whole copy (an older Mac's catch-up). */
  private readonly fullSent = new Map<string, number>();
  /** A teammate's task versions arriving in parts, per link. */
  private readonly sums = new Map<string, { round: string; of: number; parts: Map<number, ReadonlyArray<readonly [string, string]>> }>();
  /** Each teamed project's store between your computers (BLG-1484). */
  private readonly stores = new Map<string, { readonly name: string; readonly off: () => void }>();
  /** What each computer of yours works on (own-presence.ts). */
  private readonly presence: OwnPresence;

  constructor(
    private readonly team: TeamBoards,
    private readonly deps: BoardSyncDeps,
  ) {
    this.file = deps.dir ? new JournalFile<SharedTask>(deps.dir, 'team-board', this.shape(), SAVE_MS) : undefined;
    this.presence = new OwnPresence(() => team.device, (address) => team.isOwnDevice(address));
    this.load();
  }

  get self(): string {
    return this.team.self;
  }

  /** Hear what a teammate changed (after it's on the board). */
  onChange(fn: (c: TeamChange) => void): void {
    this.listeners.push(fn);
  }

  /** Hear what changed here and went to the team (the fields, with their new clocks). */
  onLocal(fn: (issue: Issue, changed: Readonly<Record<string, Field>>) => void): void {
    this.locals.push(fn);
  }

  /** The team's copy of a task (undefined: not a team task). */
  shared(issueId: string): SharedTask | undefined {
    for (const byId of Object.values(this.tasks)) if (byId[issueId]) return byId[issueId];
    return undefined;
  }

  // ------------------------------------------------------------------ Linear / Jira (SyncTeam)

  /** Whether a task is on a team board now. */
  teamedTask(issueId: string): boolean {
    const issue = this.deps.board.get(issueId);
    return Boolean(issue && this.team.teamed(issue.projectId) && this.tasks[issue.projectId]?.[issueId]);
  }

  /** The team's word on a task in the tracker: its issue there, or which Mac is sending it. */
  trackerOf(issueId: string): TeamTracker | undefined {
    const v = this.shared(issueId)?.fields.tracker?.v;
    const parsed = v ? fieldValue('tracker')?.safeParse(v) : undefined;
    return parsed?.success ? ((parsed.data ?? undefined) as TeamTracker | undefined) : undefined;
  }

  /** This Mac sends a task to the tracker: the team hears it first, so no teammate sends it too. */
  claimTracker(issueId: string, claim: Extract<TeamTracker, { claim: string }>): void {
    const issue = this.deps.board.get(issueId);
    const byId = issue ? this.tasks[issue.projectId] : undefined;
    const rec = byId?.[issueId];
    if (!issue || !byId || !rec || !this.team.teamed(issue.projectId)) return;
    const f: Field = { v: claim, l: this.tick(issue.projectId), a: this.self };
    byId[issueId] = { ...rec, fields: { ...rec.fields, tracker: f } };
    this.save();
    this.toSiblings(issue.projectId, [`t:${issueId}`]);
    this.pass(issue.projectId, { id: issueId, fields: { tracker: f }, acts: [] });
  }

  // ------------------------------------------------------------------ TeamPart

  joined(link: TeamLink, fresh: boolean): void {
    this.ensureStore(link.projectId);
    if (!fresh) {
      // Starting again (the network was off): what changed here meanwhile goes out now.
      if (this.reconciled.has(link.projectId) || !this.tasks[link.projectId]) return;
      this.reconciled.add(link.projectId);
      for (const issue of this.deps.board.list()) if (issue.projectId === link.projectId && (this.tasks[link.projectId]![issue.id] || !isArchived(issue))) this.observe(issue, true);
      return;
    }
    if (!this.tasks[link.projectId]) {
      this.tasks[link.projectId] = {};
      // Teaming up shares the board as it is (archived tasks stay yours).
      for (const issue of this.deps.board.list()) if (issue.projectId === link.projectId && !isArchived(issue)) this.observe(issue, false);
    }
    this.snapshot(link);
    this.save();
  }

  left(link: TeamLink): void {
    if (this.team.linksOf(link.projectId).length) return;
    // Nobody left to share with: your tasks stay as they are, and stop being team tasks.
    delete this.tasks[link.projectId];
    delete this.clocks[link.projectId];
    this.dropStore(link.projectId);
    this.presence.forget(link.projectId);
    this.save();
  }

  linkUp(peerId: string): void {
    for (const link of this.team.allLinks()) if (link.peerId === peerId) this.team.courier.send(peerId, { k: 'digest', link: link.id, hash: this.hashOf(link.projectId), sums: true }, { reliable: false });
  }

  receive(from: string, m: TeamMsg): boolean {
    if (m.k !== 'ops' && m.k !== 'digest' && m.k !== 'sums') return false;
    const link = this.team.linkById(m.link);
    if (!link || link.peerId !== from) return true;
    if (m.k === 'digest') {
      if (m.hash === this.hashOf(link.projectId)) return true;
      // A Mac that knows task versions gets them, and sends back only what differs (BLG-1305);
      // an older one gets the whole copy, once in a while at most.
      if (m.sums) this.sendSums(link);
      else this.fullCopy(link);
      return true;
    }
    if (m.k === 'sums') {
      this.takeSums(link, m);
      return true;
    }
    for (const d of m.tasks) this.take(link, d);
    this.save();
    return true;
  }

  onAction(action: Action): void {
    // While a teammate's change is written, the team's copy already has it: only what follows from
    // it here (a parent's sub-tasks reaching Done) reads as a change, and goes out like any other.
    if (action.type === 'board_issue') this.observe(action.issue, true);
    if (action.type === 'board_remove') this.removed(action.id);
    // A Claude starting or stopping (not every word or step it says): its tasks say so to the team.
    if (action.type === 'agent_event' && !QUIET_EVENTS.has(action.event)) this.runsChanged();
  }

  private runsChanged(): void {
    const running = this.deps.running;
    if (!running) return;
    const doing = new Map<string, Issue[]>();
    for (const issue of this.deps.board.list()) {
      if (!this.team.teamed(issue.projectId)) continue;
      const ws = worktreeDoing(issue, this.deps.live);
      if (ws) doing.set(ws, [...(doing.get(ws) ?? []), issue]);
    }
    const now = new Set([...doing.keys()].filter((ws) => running(ws)));
    const flipped = [...new Set([...now, ...this.runs])].filter((ws) => now.has(ws) !== this.runs.has(ws));
    this.runs = now;
    for (const ws of flipped) for (const issue of doing.get(ws) ?? []) this.observe(issue, true);
  }

  view(): Partial<TeamState> {
    const working: Record<string, Array<{ peerId: string; name: string; running?: true }>> = {};
    for (const byId of Object.values(this.tasks)) {
      for (const t of Object.values(byId)) {
        for (const [name, f] of Object.entries(t.fields)) {
          if (!name.startsWith('working.') || f.v !== true) continue;
          const peerId = name.slice(8);
          if (this.team.isMine(peerId)) continue;
          (working[t.id] ??= []).push({ peerId, name: this.team.nameOf(peerId), ...(t.fields[`running.${peerId}`]?.v === true ? { running: true as const } : {}) });
        }
      }
    }
    return { working, waiting: this.waiting() };
  }

  /**
   * Per task, the teammates whose Mac hasn't acknowledged a change of it yet (from the outbox).
   * Someone linked now normally acknowledges at once, so only a change waiting a while counts for them.
   */
  private waiting(): Record<string, TeamWaiting[]> {
    const now = Date.now();
    const out: Record<string, TeamWaiting[]> = {};
    for (const w of this.team.courier.waitingFor((m) => m.k === 'ops')) {
      if (w.m.k !== 'ops') continue;
      if (this.team.deps.mesh.isLinked(w.to) && now - w.since < SLOW_ACK_MS) continue;
      for (const d of w.m.tasks) {
        // Who's on it isn't a change they're missing.
        if (presenceOnly(d)) continue;
        const list = (out[d.id] ??= []);
        const i = list.findIndex((x) => x.peerId === w.to);
        const had = list[i];
        if (!had) list.push({ peerId: w.to, name: this.team.nameOf(w.to), since: w.since, mailed: w.mailed });
        else list[i] = { ...had, since: Math.min(had.since, w.since), mailed: had.mailed && w.mailed };
      }
    }
    return out;
  }

  stop(): void {
    for (const projectId of [...this.stores.keys()]) this.dropStore(projectId);
    // What the brake held is in the team's copy: the digest on the next link brings it.
    clearTimeout(this.brakeTimer);
    this.brakeTimer = undefined;
    try {
      this.file?.flush();
    } catch {
      // Best effort: it's in memory, and written on the next change.
    }
  }

  // ------------------------------------------------------------------ the brake

  /** A task's change to the project's teammates (but `except`), unless the brake holds it. */
  private pass(projectId: string, d: TaskDelta, except?: string, key?: string): void {
    if (this.braked(projectId, d.id)) return;
    for (const link of this.team.linksOf(projectId)) if (link.peerId !== except) this.team.send(link.peerId, { k: 'ops', link: link.id, tasks: [d] }, key);
  }

  private braked(projectId: string, id: string): boolean {
    if (this.held.has(id)) return true;
    const now = Date.now();
    const times = [...(this.sends.get(id) ?? []).filter((t) => now - t < BRAKE_WINDOW_MS), now];
    this.sends.set(id, times);
    if (times.length <= BRAKE_SENDS) return false;
    this.held.set(id, projectId);
    this.deps.onBrake?.(id, times.length);
    if (!this.brakeTimer) {
      this.brakeTimer = setTimeout(() => this.release(), BRAKE_HOLD_MS);
      this.brakeTimer.unref?.();
    }
    return true;
  }

  /** The held tasks go once, whole, to every teammate. */
  private release(): void {
    this.brakeTimer = undefined;
    const held = [...this.held];
    this.held.clear();
    for (const [id, projectId] of held) {
      this.sends.delete(id);
      const task = this.tasks[projectId]?.[id];
      if (!task) continue;
      const d = whole(task);
      for (const link of this.team.linksOf(projectId)) this.team.send(link.peerId, { k: 'ops', link: link.id, tasks: [d] });
    }
  }

  // ------------------------------------------------------------------ my changes

  private has = (id: string): boolean => Boolean(this.deps.board.get(id));

  private tick(projectId: string): number {
    const l = (this.clocks[projectId] ?? 0) + 1;
    this.clocks[projectId] = l;
    return l;
  }

  /** A task changed here: what differs from the team's copy goes to every teammate. */
  private observe(issue: Issue, send: boolean): void {
    const byId = this.tasks[issue.projectId];
    if (!byId || !this.team.teamed(issue.projectId)) return;
    const rec = byId[issue.id];
    // Private (BLG-501): never sent; one teammates had is taken back from them, as a delete.
    if (issue.private) {
      if (rec && rec.fields.deleted?.v !== true) this.takeBack(issue.projectId, issue.id, rec);
      return;
    }
    // Archived before the team had it: it stays yours (as teaming up leaves it).
    if (!rec && isArchived(issue)) return;
    const ws = worktreeDoing(issue, this.deps.live);
    const runsHere = ws !== undefined && (this.deps.running?.(ws) ?? false);
    const presenceKey = this.presence.note(issue.projectId, issue.id, ws !== undefined, runsHere);
    // You're on it while any computer of yours is (BLG-1484).
    const working = ws !== undefined || this.presence.elsewhere(issue.projectId, issue.id, 'w');
    const running = runsHere || this.presence.elsewhere(issue.projectId, issue.id, 'r');
    const mine = fieldsOf(issue, this.self, working, running);
    const changed: Record<string, Field> = {};
    for (const [name, value] of Object.entries(mine)) {
      const cur = rec?.fields[name];
      if (cur && canon(onBoard(name, cur.v, this.has)) === canon(value)) continue;
      // Nothing of mine to say yet (no one works on it, no deletion): only once it's something.
      if (!cur && (value === null || value === false) && isPresence(name)) continue;
      const v = cur ? fromBoard(name, value, cur.v, this.has) : value;
      if (cur && canon(v) === canon(cur.v)) continue;
      // A number given for the first time is the lowest word on it (two Macs that each gave a task
      // one before numbers travelled settle on the same one); a number changed later wins over it.
      const l = name === 'number' ? (cur ? Math.max(SEED_CLOCK + 1, this.tick(issue.projectId)) : SEED_CLOCK) : this.tick(issue.projectId);
      changed[name] = { v, l, a: this.self };
    }
    // New lines (never this Mac's own kinds, never one taken back); a line I took back (folded into the next) goes for everyone.
    const known = new Set([...(rec?.acts ?? []).map((a) => a.id), ...(rec?.gone ?? [])]);
    const added = issue.activity.filter((a) => !known.has(a.id) && shared(a));
    const present = new Set(issue.activity.map((a) => a.id));
    const oldest = issue.activity[0]?.at ?? 0;
    const own = new Set(rec?.own ?? []);
    const drop = (rec?.acts ?? []).filter((a) => own.has(a.id) && !present.has(a.id) && a.at >= oldest).map((a) => a.id);
    if (!Object.keys(changed).length && !added.length && !drop.length && rec) {
      if (presenceKey) this.toSiblings(issue.projectId, [presenceKey]);
      return;
    }
    const born = rec?.born ?? { at: issue.createdAt, by: issue.createdBy, origin: issue.origin };
    const merged = merge(rec, { id: issue.id, fields: changed, acts: added, drop, born });
    const ownNow = [...[...own].filter((id) => !drop.includes(id)), ...added.map((a) => a.id)].slice(-400);
    byId[issue.id] = { ...merged.task, own: ownNow };
    this.save();
    // Your other computers have it at once (what you work on first: it's read with the task).
    this.toSiblings(issue.projectId, [...(presenceKey ? [presenceKey] : []), `t:${issue.id}`]);
    if (!send) return;
    const delta: TaskDelta = { id: issue.id, fields: changed, acts: [...added] as TaskDelta['acts'], ...(drop.length ? { drop } : {}), ...(rec ? {} : { born }) };
    // Only who's on it now (no change of the task's own): the newest replaces what still waits for them.
    const key = presenceOnly(delta) ? `presence:${issue.id}` : undefined;
    this.pass(issue.projectId, delta, undefined, key);
    this.team.publish();
    if (Object.keys(changed).length) for (const fn of this.locals) fn(issue, changed);
  }

  private removed(id: string): void {
    for (const projectId of this.presence.holding(id)) {
      const key = this.presence.note(projectId, id, false, false);
      if (key) this.toSiblings(projectId, [key]);
    }
    for (const [projectId, byId] of Object.entries(this.tasks)) {
      const rec = byId[id];
      if (rec && rec.fields.deleted?.v !== true) this.takeBack(projectId, id, rec);
    }
  }

  /** Gone from the team: deleted here, or made private (sharing it again later is `deleted: false`, newer). */
  private takeBack(projectId: string, id: string, rec: SharedTask): void {
    const f: Field = { v: true, l: this.tick(projectId), a: this.self };
    this.tasks[projectId]![id] = { ...rec, fields: { ...rec.fields, deleted: f } };
    this.save();
    this.toSiblings(projectId, [`t:${id}`]);
    for (const link of this.team.linksOf(projectId)) this.team.send(link.peerId, { k: 'ops', link: link.id, tasks: [{ id, fields: { deleted: f }, acts: [] }] });
    this.team.publish();
  }

  // ------------------------------------------------------------------ theirs

  /** A teammate's word on one task: merged, written to the board, passed on. */
  private take(link: TeamLink, d: TaskDelta): void {
    const projectId = link.projectId;
    const byId = (this.tasks[projectId] ??= {});
    // Only values each field may hold; someone's "working" only from themselves.
    const fields: Record<string, Field> = {};
    for (const [name, f] of Object.entries(d.fields)) {
      const check = fieldValue(name);
      if (!check?.safeParse(f.v).success) continue;
      if (isPresence(name) && name.slice(8) !== f.a) continue;
      if (name === `working.${this.self}` || name === `running.${this.self}`) continue;
      fields[name] = f;
    }
    const other = this.deps.board.get(d.id);
    if (other && other.projectId !== projectId) return;
    const rec = byId[d.id];
    const merged = merge(rec, { id: d.id, fields, acts: d.acts, ...(d.drop ? { drop: d.drop } : {}), ...(d.born ? { born: d.born } : {}) });
    this.clocks[projectId] = Math.max(this.clocks[projectId] ?? 0, maxClock(fields));
    byId[d.id] = merged.task;
    const { won, added, dropped } = merged;
    // A line taken back that this board still shows (it came back before the drop was remembered): off the board too.
    const gone = new Set(merged.task.gone ?? []);
    const stale = (other?.activity ?? []).filter((a) => gone.has(a.id) && !dropped.includes(a.id)).map((a) => a.id);
    const changed = Object.keys(won).length > 0 || added.length > 0 || dropped.length > 0;
    if (!changed && !stale.length) return;
    // A teammate's change reaches one computer of yours: the others have it from this one.
    if (changed) this.toSiblings(projectId, [`t:${d.id}`]);
    const issue = this.write(projectId, merged.task, won, added, [...dropped, ...stale]);
    if (!changed) return;
    // Passed on to teammates who may not have it (each skips what it already has).
    const pass: TaskDelta = { id: d.id, fields: won, acts: [...added] as TaskDelta['acts'], ...(dropped.length ? { drop: [...dropped] } : {}), ...(merged.task.born ? { born: merged.task.born } : {}) };
    this.pass(projectId, pass, link.peerId);
    this.team.publish();
    if (issue) for (const fn of this.listeners) fn({ link, issue, won, fresh: !rec });
  }

  /** What won, onto the board (quietly: no activity of its own). */
  private write(projectId: string, task: SharedTask, won: Readonly<Record<string, Field>>, added: readonly Activity[], dropped: readonly string[]): Issue | undefined {
    const board = this.deps.board;
    const value = (name: string): unknown => onBoard(name, task.fields[name]?.v, this.has);
    const existing = board.get(task.id);
    {
      // My private task stays mine, whatever teammates' copies say (BLG-501).
      if (existing?.private) return undefined;
      if (task.fields.deleted?.v === true) {
        if (existing) board.remove(existing.id);
        return undefined;
      }
      if (!existing) {
        const title = task.fields.title?.v;
        const status = task.fields.status?.v;
        if (typeof title !== 'string' || typeof status !== 'string') return undefined;
        const brief = Object.fromEntries(BRIEF_SECTIONS.flatMap((s) => (typeof task.fields[`brief.${s}`]?.v === 'string' && task.fields[`brief.${s}`]!.v ? [[s, task.fields[`brief.${s}`]!.v as string]] : [])));
        const born = task.born ?? { at: Date.now(), by: { kind: 'beluga' } as Actor, origin: 'manual' as const };
        const assignee = value('assignee') as Assignee | null;
        const parent = value('parent') as string | null;
        const estimate = value('estimate') as number | null;
        const due = value('due') as string | null;
        const github = value('github') as Issue['github'] | null;
        const number = task.fields.number?.v;
        const adopted = board.adoptTeam({
          id: task.id,
          projectId,
          title,
          status: status as Issue['status'],
          priority: (value('priority') as Issue['priority'] | null) ?? 'none',
          labels: (value('labels') as string[] | null) ?? [],
          ...(estimate ? { estimate } : {}),
          ...(due ? { due } : {}),
          ...(assignee ? { assignee } : {}),
          ...(parent ? { parent } : {}),
          blockedBy: value('blockedBy') as string[],
          related: value('related') as string[],
          ...(github ? { github } : {}),
          brief,
          activity: task.born ? [createdLine(task.id, task.born, github), ...task.acts.filter((a) => a.kind !== 'created')] : task.acts,
          createdAt: born.at,
          createdBy: born.by,
          origin: born.origin,
        }, typeof number === 'number' ? number : undefined);
        this.settleNumber(projectId, adopted.id);
        return board.get(adopted.id);
      }
      const patch: Record<string, unknown> = {};
      const brief: Partial<Record<BriefSection, string>> = {};
      let by: Actor = { kind: 'beluga' };
      for (const [name, f] of Object.entries(won)) {
        const v = value(name);
        if (name.startsWith('brief.')) {
          brief[name.slice(6) as BriefSection] = typeof v === 'string' ? v : '';
          by = { kind: 'person', id: f.a, name: this.team.nameOf(f.a) };
        } else if (name === 'estimate' || name === 'due' || name === 'assignee' || name === 'parent' || name === 'github') patch[name] = v ?? undefined;
        // The tracker's link is sync's to take (core/board/sync/sync.ts, as it hears this change).
        else if (name !== 'deleted' && name !== 'number' && name !== 'tracker' && !isPresence(name)) patch[name] = v;
      }
      if (Object.keys(brief).length) patch.brief = brief;
      const number = won.number ? task.fields.number?.v : undefined;
      if (typeof number === 'number' && number !== existing.number) {
        board.renumber(existing.id, number);
        this.settleNumber(projectId, existing.id);
      }
      if (!Object.keys(patch).length && !added.length && !dropped.length) return board.get(existing.id);
      return board.applyTeam(existing.id, patch as Parameters<Board['applyTeam']>[1], added, dropped, by);
    }
  }

  // ------------------------------------------------------------------ one number per task (BLG-1059)

  /**
   * A task just took the team's number: another task here holding it too makes way. One only here
   * (private, archived, never shared) takes a free number at once. Another team task: the older of
   * the two keeps it, and the newer is renumbered only by the Mac that gave it its number (so one
   * Mac decides, and its new number reaches everyone); until then both show it.
   */
  private settleNumber(projectId: string, id: string): void {
    const board = this.deps.board;
    const issue = board.get(id);
    if (!issue) return;
    const other = board.holderOf(issue.id, issue.number);
    if (!other) return;
    const byId = this.tasks[projectId] ?? {};
    const shared = (t: SharedTask | undefined): t is SharedTask => Boolean(t) && t!.fields.deleted?.v !== true;
    const theirs = byId[other.id];
    if (other.private || other.projectId !== projectId || !shared(theirs)) {
      board.renumber(other.id, this.freeNumber(projectId, other.id));
      return;
    }
    const mine = byId[issue.id];
    const bornAt = (t: SharedTask | undefined, i: Issue): number => t?.born?.at ?? i.createdAt;
    const issueFirst = bornAt(mine, issue) - bornAt(theirs, other) || (issue.id < other.id ? -1 : 1);
    const [loser, rec] = issueFirst < 0 ? [other, theirs] : [issue, mine];
    // The Mac that numbered it decides; a number given under one of my former ids is still mine to settle (BLG-1475).
    // Of my computers, only one: the same one whichever of them sees the clash (BLG-1484).
    const numberedBy = rec?.fields.number?.a;
    if (numberedBy !== undefined && this.team.isMine(numberedBy) && this.team.settlesNumbers(projectId)) board.renumber(loser.id, this.freeNumber(projectId, loser.id));
  }

  /** A number no task of the project has, here or on any teammate's board as far as this Mac knows. */
  private freeNumber(projectId: string, id: string): number {
    let top = 0;
    for (const t of Object.values(this.tasks[projectId] ?? {})) {
      const n = t.fields.number?.v;
      if (typeof n === 'number' && n > top) top = n;
    }
    return Math.max(this.deps.board.nextNumber(id), top + 1);
  }

  // ------------------------------------------------------------------ catching up

  private hashOf(projectId: string): string {
    return digest(Object.values(this.tasks[projectId] ?? {}));
  }

  /** The whole copy for an older Mac whose digest differs: not again while the last one may still be on its way. */
  private fullCopy(link: TeamLink): void {
    const now = Date.now();
    const last = this.fullSent.get(link.id);
    if (last !== undefined && now - last < FULL_COPY_GAP_MS) return;
    this.fullSent.set(link.id, now);
    this.snapshot(link);
  }

  /** Each task's version, to a teammate whose digest differs: they send back what differs from theirs. */
  private sendSums(link: TeamLink): void {
    const entries = Object.values(this.tasks[link.projectId] ?? {}).map((t) => [t.id, versionOf(t)] as [string, string]);
    const parts = Math.max(1, Math.ceil(entries.length / SUMS_PER_PART));
    if (parts > MAX_SUM_PARTS) {
      this.fullCopy(link);
      return;
    }
    const round = randomBytes(6).toString('base64url');
    for (let part = 0; part < parts; part++) {
      const tasks = entries.slice(part * SUMS_PER_PART, (part + 1) * SUMS_PER_PART);
      this.team.courier.send(link.peerId, { k: 'sums', link: link.id, round, part, of: parts, tasks }, { reliable: false });
    }
  }

  /** A teammate's task versions: once every part is here, the tasks that differ (or they lack) go to them. */
  private takeSums(link: TeamLink, m: Extract<TeamMsg, { k: 'sums' }>): void {
    const had = this.sums.get(link.id);
    const round = had?.round === m.round && had.of === m.of ? had : { round: m.round, of: m.of, parts: new Map<number, ReadonlyArray<readonly [string, string]>>() };
    round.parts.set(m.part, m.tasks);
    this.sums.set(link.id, round);
    if (round.parts.size < round.of) return;
    this.sums.delete(link.id);
    const theirs = new Map([...round.parts.values()].flat().map(([id, v]) => [id, v] as const));
    const differs = Object.values(this.tasks[link.projectId] ?? {}).filter((t) => theirs.get(t.id) !== versionOf(t));
    this.sendWhole(link, differs);
  }

  /** Everything the team has of a project, for one teammate, in batches. */
  private snapshot(link: TeamLink): void {
    this.sendWhole(link, Object.values(this.tasks[link.projectId] ?? {}));
  }

  /** These tasks, whole, to one teammate, in batches. */
  private sendWhole(link: TeamLink, all: readonly SharedTask[]): void {
    let batch: TaskDelta[] = [];
    let bytes = 0;
    const flush = (): void => {
      if (batch.length) this.team.send(link.peerId, { k: 'ops', link: link.id, tasks: batch });
      batch = [];
      bytes = 0;
    };
    for (const t of all) {
      const d = whole(t);
      const size = JSON.stringify(d).length;
      if (batch.length >= BATCH_TASKS || bytes + size > BATCH_BYTES) flush();
      batch.push(d);
      bytes += size;
    }
    flush();
  }

  // ------------------------------------------------------------------ your other computers (BLG-1484)

  /** A teamed project's board is kept in step with your other computers that have its repository. */
  private ensureStore(projectId: string): void {
    const account = this.team.deps.mesh.account;
    if (!account) return;
    const repo = this.team.repoOf(projectId);
    if (!repo) return;
    const name = boardStoreName(repo);
    const had = this.stores.get(projectId);
    if (had?.name === name) return;
    had?.off();
    const off = account.add({ name, versions: () => this.storeVersions(projectId), items: (keys) => this.storeItems(projectId, keys), take: (items) => this.takeSibling(projectId, items) });
    this.stores.set(projectId, { name, off });
  }

  private dropStore(projectId: string): void {
    this.stores.get(projectId)?.off();
    this.stores.delete(projectId);
  }

  /** These keys changed here: to your other computers linked now. */
  private toSiblings(projectId: string, keys: readonly string[]): void {
    const store = this.stores.get(projectId);
    if (store && keys.length) this.team.deps.mesh.account?.changed(store.name, keys);
  }

  /** Your other computers working on a task now (a knock goes to one of them: knock.ts). */
  workingOn(issueId: string): readonly string[] {
    return this.presence.workingOn(issueId);
  }

  private storeVersions(projectId: string): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const t of Object.values(this.tasks[projectId] ?? {})) out.set(`t:${t.id}`, storeVersion(t));
    this.presence.versions(projectId, out);
    return out;
  }

  private storeItems(projectId: string, keys: readonly string[]): unknown[] {
    return keys.flatMap((key): unknown[] => {
      if (key.startsWith('t:')) {
        const t = this.tasks[projectId]?.[key.slice(2)];
        return t ? [{ k: 't', t: { id: t.id, fields: t.fields, acts: t.acts.filter(shared), ...(t.gone?.length ? { drop: t.gone } : {}), ...(t.born ? { born: t.born } : {}) } }] : [];
      }
      const p = key.startsWith('p:') ? this.presence.item(projectId, key.slice(2)) : undefined;
      return p ? [p] : [];
    });
  }

  /**
   * The board as another computer of yours has it: merged the same way as a teammate's (crdt.ts),
   * written to the board quietly, and not sent to teammates again (that computer did). What your
   * computers work on is read first, so a task's "you're on it" reads the same here.
   */
  private takeSibling(projectId: string, items: readonly unknown[]): void {
    const byId = this.tasks[projectId];
    if (!byId) return;
    // What your computers work on first: a task's "you're on it" reads with it.
    const { changed, flipped } = this.presence.take(projectId, items.filter((i) => (i as { k?: unknown } | null)?.k === 'p'));
    for (const raw of items) {
      if ((raw as { k?: unknown } | null)?.k !== 't') continue;
      const parsed = TaskDelta.safeParse((raw as { t?: unknown }).t);
      if (!parsed.success) continue;
      const d = parsed.data;
      const fields: Record<string, Field> = {};
      for (const [name, f] of Object.entries(d.fields)) {
        if (!fieldValue(name)?.safeParse(f.v).success) continue;
        if (isPresence(name) && name.slice(8) !== f.a) continue;
        fields[name] = f;
      }
      const other = this.deps.board.get(d.id);
      if (other && other.projectId !== projectId) continue;
      const merged = merge(byId[d.id], { id: d.id, fields, acts: d.acts, ...(d.drop ? { drop: d.drop } : {}), ...(d.born ? { born: d.born } : {}) });
      this.clocks[projectId] = Math.max(this.clocks[projectId] ?? 0, maxClock(fields));
      byId[d.id] = merged.task;
      const gone = new Set(merged.task.gone ?? []);
      const stale = (other?.activity ?? []).filter((a) => gone.has(a.id) && !merged.dropped.includes(a.id)).map((a) => a.id);
      const won = Object.keys(merged.won).length > 0 || merged.added.length > 0 || merged.dropped.length > 0;
      if (!won && !stale.length) continue;
      if (won) changed.push(`t:${d.id}`);
      this.write(projectId, merged.task, merged.won, merged.added, [...merged.dropped, ...stale]);
    }
    if (!changed.length) return;
    this.save();
    // On to a computer of yours linked here and not to that one (each skips what it has).
    this.toSiblings(projectId, changed);
    for (const id of flipped) {
      const issue = this.deps.board.get(id);
      if (issue) this.observe(issue, true);
    }
    this.team.publish();
  }

  // ------------------------------------------------------------------ the file

  /**
   * team-board.json and its journal, team-board.log (core/journal-file.ts, BLG-942): a change
   * writes only the tasks it touched, not the team's whole copy (megabytes for a busy team, once a
   * second while it's busy). The file keeps its shape: each project's tasks, and the clocks.
   */
  private shape(): JournalShape<SharedTask> {
    return {
      records: () => Object.entries(this.tasks).flatMap(([p, byId]) => Object.values(byId).map((t) => [`${p}/${t.id}`, t] as const)),
      // The clocks, and every project teamed (one with no tasks yet too).
      meta: () => ({ clocks: this.clocks, projects: Object.keys(this.tasks) }),
      pack: (t, key) => ({ p: key.slice(0, key.indexOf('/')), t }),
      keyOf: (w) => {
        const r = w as { p?: unknown; t?: { id?: unknown } } | undefined;
        return r && typeof r.p === 'string' && typeof r.t?.id === 'string' ? `${r.p}/${r.t.id}` : undefined;
      },
      toSnapshot: (meta, records, seq) => {
        const m = meta as { clocks: Record<string, number>; projects: readonly string[] };
        const tasks: Record<string, SharedTask[]> = Object.fromEntries(m.projects.map((p) => [p, []]));
        for (const r of records as Array<{ p: string; t: SharedTask }>) (tasks[r.p] ??= []).push(r.t);
        return { seq, clocks: m.clocks, tasks };
      },
      fromSnapshot: (raw) => {
        const tasks = raw.tasks && typeof raw.tasks === 'object' ? (raw.tasks as Record<string, unknown>) : {};
        const records = Object.entries(tasks).flatMap(([p, list]) => (Array.isArray(list) ? list.map((t: unknown) => ({ p, t })) : []));
        return { meta: { clocks: raw.clocks, projects: Object.keys(tasks) }, records, seq: typeof raw.seq === 'number' ? raw.seq : 0 };
      },
    };
  }

  private load(): void {
    const saved = this.file?.read();
    if (!saved?.raw) return;
    const meta = (saved.meta && typeof saved.meta === 'object' ? saved.meta : {}) as { clocks?: unknown; projects?: unknown };
    if (meta.clocks && typeof meta.clocks === 'object') this.clocks = { ...(meta.clocks as Record<string, number>) };
    if (Array.isArray(meta.projects)) for (const p of meta.projects) if (typeof p === 'string') this.tasks[p] ??= {};
    for (const r of saved.records as Array<{ p?: unknown; t?: SharedTask }>) {
      const t = r?.t;
      if (typeof r?.p !== 'string' || !t || typeof t.id !== 'string' || !t.fields || !Array.isArray(t.acts)) continue;
      (this.tasks[r.p] ??= {})[t.id] = t;
    }
    // What was read is what's on disk: only what changes from here is written.
    this.file?.baseline();
    // Lines kept before they stopped travelling (BLG-1306) leave the team's copy, once.
    let pruned = false;
    for (const byId of Object.values(this.tasks)) {
      for (const [id, t] of Object.entries(byId)) {
        const acts = t.acts.filter(shared);
        if (acts.length === t.acts.length) continue;
        byId[id] = { ...t, acts };
        pruned = true;
      }
    }
    if (pruned) this.save();
  }

  private save(): void {
    this.file?.changed();
  }
}
