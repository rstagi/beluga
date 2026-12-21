import type { AgentRef } from '../../protocol.js';
import { tryGit } from '../../workspaces/git.js';
import type { Actor } from '../board/model.js';
import type { BoardWork } from '../board/work.js';
import type { LogItem } from '../store.js';
import type { MilestoneAway, Plan } from './model.js';
import type { Plans } from './plans.js';
import type { MilestoneView, PlanView } from './progress.js';
import { FINISHED, agentTasks } from './progress.js';
import { type RemoteCaller, branchOut, caseClashes, fetchHome, formOnlyChanges, landHome, outPackage, sendPackage } from './remote-milestone-git.js';

/**
 * A milestone built on another computer or a factory (BLG-1559, `PlanMilestone.runsOn`). The plan
 * stays where it is (its page, pilot, branch, checker); only the milestone's one worktree and agent
 * go. Launch: the plan's branch as it is now becomes the milestone's branch, sent there; its
 * worktree there gets the milestone's brief and builder. Its agent's turn ended there: the work
 * comes home as a worktree here on the same branch, and from then on it's checked and merged as a
 * local milestone's. Only after the merge here is the worktree there archived. While that computer
 * is offline the milestone waits, and the rest of the plan goes on.
 */

/** A computer (or factory) a milestone can run on. */
export interface MilestonePlace {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** Where milestones can run, as this daemon reaches them (machines/milestone-places.ts). */
export interface MilestonePlaces {
  /** Where `runsOn` runs now: 'here', a place (offline too, so it can wait), or undefined (no such computer). `best` is decided now. */
  resolve(runsOn: string, runtime?: string): MilestonePlace | 'here' | undefined;
  /** The names plan_write takes for runs_on. */
  names(): readonly string[];
  /** This computer's name, as the other one says it. */
  hereName?(): string;
}

/** What it takes to build a milestone there: the brief and where it starts from. */
export interface AwayBrief {
  /** The project here (its id), the worktree's name, its branch and where that starts (the plan's branch in it). */
  readonly project: string;
  readonly name: string;
  readonly branch: string;
  readonly base: string;
  readonly agent?: AgentRef;
  readonly prompt: string;
  /** The tasks it does, in order (plan task ids), and their board ids. */
  readonly tasks: readonly string[];
  readonly issues: readonly string[];
}

/** The parts that reach the other computer and git (awayWork below; tests fake them). */
export interface AwayWork {
  /** Its branch made here from the plan's, sent there, its worktree made there with the brief → its id there. */
  out(place: MilestonePlace, brief: AwayBrief): Promise<string>;
  /** Its agent there is at work now. */
  busy(place: MilestonePlace, worktree: string): Promise<boolean>;
  /** Its work landed here as a worktree (whole, or nothing here) → what came. */
  home(place: MilestonePlace, away: MilestoneAway, project: string, planBranch: string | undefined): Promise<HomeLanded>;
  /** Its worktree there archived (after the merge here). */
  archive(place: MilestonePlace, worktree: string): Promise<void>;
}

export interface HomeLanded {
  readonly worktree: string;
  readonly said: string;
  readonly formOnly: readonly string[];
  /** File names that differ only by case: it's refused (nothing stays here). */
  readonly clashes?: readonly string[];
}

export interface RemoteMilestonesDeps {
  readonly plans: Plans;
  readonly board: BoardWork;
  readonly places: MilestonePlaces;
  readonly work: AwayWork;
  readonly now?: () => number;
  /** How often a milestone there is looked at (its agent at work?). */
  readonly pollMs?: number;
  /** Wakes the pilot when something here changed. */
  readonly changed?: () => void;
}

const POLL_MS = 30_000;
const beluga: Actor = { kind: 'beluga' };

/** What a remote milestone's agent is told beyond the brief: the plan's board is elsewhere; proof goes in scratch; commit at the end. */
export const awayPromptWords = (here: string, there: string): string =>
  `\n\n## This milestone runs on ${there}\nThe plan, its board and its checks are on ${here}. Work its tasks in order in this worktree; the task tools may not know them here, so don't wait on them. Put what proves each task (screenshots, logs, a short note per task) in .beluga/scratch/. Commit your work on this branch as you go, and everything before your last turn ends. When every task is done, end your turn: Beluga brings the work to ${here}, where it's checked and merged.`;

/** What the checker is told about a milestone built elsewhere: where, and what changed only in form there. */
export function awayCheckWords(away: MilestoneAway | undefined): string {
  if (!away || away.state !== 'home') return '';
  const form = away.formOnly?.length ? `\nThese files changed only in form there (line endings, or a lockfile rewritten without a real change): ${away.formOnly.join(', ')}. Say in your notes whether each should be merged; never let one through silently.` : '';
  return `\n\n## Built on ${away.name}\nThis milestone was built on ${away.name} and brought here (its branch ${away.branch ?? ''}, its scratch folder and proof).${form}`;
}

export class RemoteMilestones {
  private readonly busy = new Set<string>();
  private readonly polled = new Map<string, number>();

  constructor(private readonly deps: RemoteMilestonesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Where a milestone runs now: none, here. Pinned once it went (Best Available isn't asked again). */
  placeOf(plan: Plan, m: MilestoneView): MilestonePlace | undefined {
    const away = plan.runs[m.milestone.id]?.away;
    if (away) return this.deps.places.resolve(away.place) as MilestonePlace | undefined ?? { id: away.place, name: away.name, online: false };
    const runsOn = m.milestone.runsOn;
    if (!runsOn || runsOn === 'here') return undefined;
    const at = this.deps.places.resolve(runsOn, (m.milestone.agent ?? plan.agent)?.runtime);
    return at === 'here' ? undefined : at;
  }

  /** It's built elsewhere and its work isn't here yet: the pilot neither starts it here nor counts it stuck. */
  holds(plan: Plan, milestone: string): boolean {
    const away = plan.runs[milestone]?.away;
    return Boolean(away && away.state !== 'home');
  }

  /** The pilot leaves it to this (it's to run elsewhere, and its work isn't home). */
  handles(plan: Plan, m: MilestoneView): boolean {
    if (this.holds(plan, m.milestone.id)) return true;
    if (plan.runs[m.milestone.id]?.agent || plan.runs[m.milestone.id]?.away) return false;
    if (!m.milestone.runsOn || m.milestone.runsOn === 'here') return false;
    if (this.placeOf(plan, m)) return true;
    // A computer that isn't known (any more): it says so once, and it runs here.
    return false;
  }

  /** One step for a milestone built elsewhere: start it there, wait for it, or bring it home. */
  step(plan: Plan, m: MilestoneView, brief: (place: MilestonePlace) => Promise<AwayBrief>): void {
    const key = `${plan.id}:${m.milestone.id}`;
    if (this.busy.has(key)) return;
    const place = this.placeOf(plan, m);
    if (!place) return;
    const away = plan.runs[m.milestone.id]?.away;
    if (away?.state === 'refused' || away?.state === 'home') return;
    if (!away || away.state === 'waiting') {
      if (!place.online) return this.wait(plan, m, place);
      return this.run(key, () => this.out(plan.id, m, place, brief));
    }
    // At work there: looked at now and then; its turn over, its work comes home.
    if (this.now() - (this.polled.get(key) ?? 0) < (this.deps.pollMs ?? POLL_MS)) return;
    this.polled.set(key, this.now());
    this.run(key, () => this.follow(plan.id, m, place, away));
  }

  /** After the merge here: its worktree there is archived (tried again while that computer is off). */
  tidy(plan: Plan, view: PlanView): void {
    for (const m of view.milestones) {
      const away = plan.runs[m.milestone.id]?.away;
      if (!away || away.state !== 'home' || away.archived || !away.worktree || m.state !== 'passed') continue;
      const key = `${plan.id}:${m.milestone.id}:tidy`;
      if (this.now() - (this.polled.get(key) ?? 0) < (this.deps.pollMs ?? POLL_MS)) continue;
      this.polled.set(key, this.now());
      const place = this.deps.places.resolve(away.place);
      if (!place || place === 'here' || !place.online) continue;
      this.run(key, async () => {
        await this.deps.work.archive(place, away.worktree!);
        this.setAway(plan.id, m.milestone.id, { ...away, archived: true });
        this.deps.plans.note(plan.id, 'note', `archived the worktree of “${m.milestone.title}” on ${away.name}: its work is merged here`, beluga);
      });
    }
  }

  private run(key: string, work: () => Promise<void>): void {
    this.busy.add(key);
    void work()
      .catch(() => undefined)
      .finally(() => {
        this.busy.delete(key);
        this.deps.changed?.();
      });
  }

  private setAway(planId: string, milestone: string, away: MilestoneAway): void {
    this.deps.plans.setAway(planId, milestone, away);
  }

  private wait(plan: Plan, m: MilestoneView, place: MilestonePlace): void {
    if (plan.runs[m.milestone.id]?.away?.state === 'waiting') return;
    this.setAway(plan.id, m.milestone.id, { place: place.id, name: place.name, state: 'waiting', at: this.now() });
    this.deps.plans.note(plan.id, 'note', `“${m.milestone.title}” waits for ${place.name}: it’s offline. The rest of the plan goes on, and it starts there once ${place.name} is back`, beluga);
  }

  private async out(planId: string, m: MilestoneView, place: MilestonePlace, brief: (place: MilestonePlace) => Promise<AwayBrief>): Promise<void> {
    let b: AwayBrief | undefined;
    try {
      b = await brief(place);
      const worktree = await this.deps.work.out(place, b);
      this.setAway(planId, m.milestone.id, { place: place.id, name: place.name, state: 'working', worktree, branch: b.branch, at: this.now() });
      const first = b.issues[0];
      if (first) this.deps.board.board.update(first, { status: 'in_progress' }, beluga);
      this.deps.plans.note(planId, 'started', `started one agent for “${m.milestone.title}” on ${place.name}, from ${b.base}, on ${b.branch}`, beluga);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // Unreachable now: it waits, as for an offline computer. Its branch made here stays (the next try reuses it).
      this.setAway(planId, m.milestone.id, { place: place.id, name: place.name, state: 'waiting', at: this.now(), offline: true });
      this.deps.plans.note(planId, 'problem', `couldn’t start “${m.milestone.title}” on ${place.name}: ${why}. It waits and tries again`, beluga);
    }
  }

  private async follow(planId: string, m: MilestoneView, place: MilestonePlace, away: MilestoneAway): Promise<void> {
    let atWork: boolean;
    try {
      atWork = await this.deps.work.busy(place, away.worktree!);
    } catch {
      if (!away.offline) {
        this.setAway(planId, m.milestone.id, { ...away, offline: true });
        this.deps.plans.note(planId, 'note', `“${m.milestone.title}” waits for ${place.name}: it can’t be reached now. Its work there is kept, and it goes on once ${place.name} is back`, beluga);
      }
      return;
    }
    const now = { ...away, offline: undefined };
    if (atWork) {
      if (!away.ran || away.offline) this.setAway(planId, m.milestone.id, { ...now, ran: true });
      return;
    }
    // Not seen at work yet: its first turn may not have begun.
    if (!away.ran) return;
    await this.home(planId, m, place, now);
  }

  /** Its work comes home, whole or not at all, and the milestone goes on here as a local one. */
  private async home(planId: string, m: MilestoneView, place: MilestonePlace, away: MilestoneAway): Promise<void> {
    const plan = this.deps.plans.need(planId);
    const tasks = agentTasks(m);
    const project = tasks.find((t) => t.issue)?.issue?.projectId;
    if (!project) return;
    let landed: HomeLanded;
    try {
      landed = await this.deps.work.home(place, away, project, plan.branch);
    } catch (err) {
      this.deps.plans.note(planId, 'problem', `couldn’t bring “${m.milestone.title}” home from ${place.name}: ${err instanceof Error ? err.message : String(err)}. Nothing of it stays here half; it tries again`, beluga);
      return;
    }
    if (landed.clashes?.length) {
      const refused = `file names that differ only by case: ${landed.clashes.join('; ')}`;
      this.setAway(planId, m.milestone.id, { ...away, state: 'refused', refused });
      this.deps.plans.note(planId, 'problem', `“${m.milestone.title}” can’t come home from ${place.name} as it is: ${refused}. Rename one of each there, then Check Again`, beluga);
      return;
    }
    const ws = { id: landed.worktree, ...(away.branch ? { branch: away.branch } : {}), name: m.milestone.title };
    this.deps.plans.setAgent(planId, m.milestone.id, { worktree: landed.worktree, ...(away.branch ? { branch: away.branch } : {}), at: this.now(), tasks: tasks.map((t) => t.task.id) });
    for (const t of tasks) {
      if (!t.issue) continue;
      this.deps.board.linkShared(t.issue.id, ws);
      if (!FINISHED.has(t.state)) this.deps.board.board.update(t.issue.id, { status: 'in_review' }, beluga);
    }
    this.setAway(planId, m.milestone.id, { ...away, state: 'home', home: landed.worktree, ...(landed.formOnly.length ? { formOnly: landed.formOnly } : {}) });
    const form = landed.formOnly.length ? `; ${landed.formOnly.length} file${landed.formOnly.length === 1 ? '' : 's'} changed only in form there, listed for the check` : '';
    this.deps.plans.note(planId, 'finished', `“${m.milestone.title}” is done on ${place.name}: ${landed.said}${form}`, beluga);
  }
}

/** The real AwayWork: git here, and the other computer's daemon over its link. */
export interface AwayWorkDeps {
  /** A link to that computer's daemon for `work`. */
  readonly link: <T>(placeId: string, work: (remote: RemoteCaller) => Promise<T>) => Promise<T>;
  /** Its project there (found by its origin, or got ready) → its id there. */
  readonly readyThere: (remote: RemoteCaller, placeName: string, project: { readonly name: string; readonly origin?: string }) => Promise<string>;
  /** A project here: its folder and name. */
  readonly project: (id: string) => { readonly root: string; readonly name: string } | undefined;
  /** This computer, as the other one names where work came from. */
  readonly hereName: () => string;
  readonly makeWorktree: (project: string, name: string, branch: string, from: string) => Promise<{ readonly id: string; readonly path: string }>;
  readonly dropWorktree: (id: string) => Promise<void>;
  readonly saveHistory: (id: string, items: LogItem[]) => void;
  readonly now?: () => number;
}

export function awayWork(deps: AwayWorkDeps): AwayWork {
  const need = (id: string): { readonly root: string; readonly name: string } => {
    const p = deps.project(id);
    if (!p) throw new Error('Its project isn’t here');
    return p;
  };
  return {
    out: async (place, b) => {
      const p = need(b.project);
      await branchOut(p.root, b.branch, b.base);
      const origin = (await tryGit(p.root, ['remote', 'get-url', 'origin']))?.trim();
      const project = { name: p.name, ...(origin ? { origin } : {}) };
      const pkg = await outPackage(p.root, { name: b.name, branch: b.branch, ...(b.agent ? { agent: b.agent } : {}), project });
      return deps.link(place.id, async (remote) => {
        const there = await deps.readyThere(remote, place.name, project);
        const token = await sendPackage(remote, pkg);
        const worktree = (await remote.call('workspaces.moveLand', token, there, deps.hereName())) as string;
        await remote.call('session.submit', b.prompt, { channel: `ws:${worktree}` });
        return worktree;
      });
    },
    busy: (place, worktree) => deps.link(place.id, async (remote) => Boolean(((await remote.call('workspaces.moveCheck', worktree)) as { busy?: boolean }).busy)),
    home: async (place, away, project, planBranch) => {
      const p = need(project);
      const pkg = await deps.link(place.id, (remote) => fetchHome(remote, away.worktree!, deps.hereName()));
      const landed = await landHome(
        { root: p.root, makeWorktree: (name, branch) => deps.makeWorktree(project, name, branch, place.name), dropWorktree: deps.dropWorktree, saveHistory: deps.saveHistory, ...(deps.now ? { now: deps.now } : {}) },
        pkg,
        place.name,
      );
      const clashes = await caseClashes(p.root, landed.branch);
      if (clashes.length) {
        await deps.dropWorktree(landed.worktree).catch(() => undefined);
        return { worktree: landed.worktree, said: landed.said, formOnly: [], clashes };
      }
      const formOnly = planBranch ? await formOnlyChanges(p.root, planBranch, landed.branch) : [];
      return { worktree: landed.worktree, said: landed.said, formOnly };
    },
    archive: (place, worktree) => deps.link(place.id, async (remote) => void (await remote.call('workspaces.moveDone', worktree, deps.hereName()))),
  };
}
