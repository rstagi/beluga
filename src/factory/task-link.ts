import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { TASK_LINK_STATES, TaskReport } from '../shared/factory.js';
import type { AccessBook, BoardPort } from './access.js';

/**
 * A factory's task done on a member's own Mac (BLG-1537). Both ends:
 *
 * - On the factory: Do It on My Mac claims the task for that member and notes where they do it
 *   ("Kayra is doing this on their Mac"); their Mac then reports the task's state as it moves (in
 *   progress, in review with its pull request, done), which moves the factory's board task. Only the
 *   member who has the task may report it. While their Mac is offline the task keeps its last state.
 * - On the member's Mac: which local worktree does which factory task, and its state as this Mac
 *   sees it (the worktree's pull request), sent when it changes.
 */

export { TASK_LINK_STATES, TaskReport };
export type TaskLinkState = (typeof TASK_LINK_STATES)[number];

const Link = z.object({ by: z.string().max(200), place: z.string().max(80), state: z.enum(TASK_LINK_STATES), pr: z.string().max(400).optional(), at: z.number().int().nonnegative() });
type Link = z.infer<typeof Link>;
const LinksFile = z.object({ v: z.literal(1), tasks: z.record(z.string().max(40), Link).default({}) });

export class TaskLinkError extends Error {}

/** The factory's side: where each claimed task is done, and its last state. */
export class FactoryTaskLinks {
  private state: z.infer<typeof LinksFile>;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    const parsed = LinksFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, tasks: {} };
  }

  /** Do It on My Mac: the task is claimed for `by` (as Claim does), done on `place`. */
  doHere(access: AccessBook, board: BoardPort, by: { readonly peer: string; readonly name: string }, admin: boolean, key: string, place: string): { readonly key: string; readonly title: string } {
    access.claimTask(board, by, admin, key);
    const task = access.issues().find((i) => i.key === key)!;
    this.put(key, { by: by.peer, place, state: 'in_progress', at: this.now() });
    board.setStatus?.(task.id, 'in_progress');
    return { key: task.key, title: task.title };
  }

  /** Its state from the member's Mac: only the member who has the task may say it. */
  report(access: AccessBook, board: BoardPort, by: string, key: string, report: TaskReport): void {
    const task = access.issues().find((i) => i.key === key);
    if (!task) throw new TaskLinkError('That task isn’t on this factory’s board.');
    const holder = access.claimedTasks()[task.id];
    if (holder !== by) throw new TaskLinkError('Only the member who has that task reports how it stands.');
    const r = TaskReport.parse(report);
    this.put(key, { by, place: r.place, state: r.state, ...(r.pr ? { pr: r.pr } : {}), at: this.now() });
    board.setStatus?.(task.id, r.state, r.pr);
  }

  /** Where a task is done and how it stands (kept while the member's Mac is offline). */
  of(key: string): Link | undefined {
    return this.state.tasks[key];
  }

  private put(key: string, link: Link): void {
    this.state = { ...this.state, tasks: { ...this.state.tasks, [key]: link } };
    writeJson(this.file, this.state);
  }
}

// ---- the member's Mac

/** A local worktree doing a factory's task. */
export interface LocalTaskLink {
  readonly factory: string;
  readonly key: string;
  readonly sent?: TaskLinkState;
  readonly sentPr?: string;
}

/** What this Mac reads of a worktree: whether it's there, and its pull request. */
export interface LinkedWork {
  readonly archived?: boolean;
  readonly pr?: { readonly state: 'OPEN' | 'CLOSED' | 'MERGED'; readonly url: string };
}

/** Its state as this Mac sees it: merged is done, an open pull request is in review, else in progress. */
export function linkedState(work: LinkedWork | undefined): { readonly state: TaskLinkState; readonly pr?: string } | undefined {
  if (!work) return undefined;
  if (work.pr?.state === 'MERGED') return { state: 'done', pr: work.pr.url };
  if (work.pr?.state === 'OPEN') return { state: 'in_review', pr: work.pr.url };
  if (work.archived) return undefined;
  return { state: 'in_progress' };
}

/** The reports this Mac owes: each linked worktree whose state changed since it last sent it. */
export function reportsDue(links: Readonly<Record<string, LocalTaskLink>>, workOf: (wsId: string) => LinkedWork | undefined): Array<{ readonly wsId: string; readonly link: LocalTaskLink; readonly state: TaskLinkState; readonly pr?: string }> {
  return Object.entries(links).flatMap(([wsId, link]) => {
    const now = linkedState(workOf(wsId));
    if (!now || (now.state === link.sent && now.pr === link.sentPr)) return [];
    return [{ wsId, link, state: now.state, ...(now.pr ? { pr: now.pr } : {}) }];
  });
}

const LocalFile = z.object({ v: z.literal(1), links: z.record(z.string().max(200), z.object({ factory: z.string().max(200), key: z.string().max(40), sent: z.enum(TASK_LINK_STATES).optional(), sentPr: z.string().max(400).optional() })).default({}) });

/** This Mac's links (~/.beluga/factory/task-links.json), and sending what changed. */
export class LocalTaskLinks {
  private links: Record<string, LocalTaskLink>;

  constructor(private readonly file: string) {
    const parsed = LocalFile.safeParse(readJson(file));
    this.links = parsed.success ? parsed.data.links : {};
  }

  link(wsId: string, factory: string, key: string): void {
    this.links = { ...this.links, [wsId]: { factory, key } };
    this.save();
  }

  all(): Readonly<Record<string, LocalTaskLink>> {
    return this.links;
  }

  /** Send each report due (a failed one is tried again on the next change: the factory keeps the last state meanwhile). */
  async sendDue(workOf: (wsId: string) => LinkedWork | undefined, send: (factory: string, key: string, report: TaskReport) => Promise<unknown>, place: string): Promise<void> {
    for (const due of reportsDue(this.links, workOf)) {
      try {
        await send(due.link.factory, due.link.key, { state: due.state, place, ...(due.pr ? { pr: due.pr } : {}) });
        this.links = { ...this.links, [due.wsId]: { ...due.link, sent: due.state, ...(due.pr ? { sentPr: due.pr } : {}) } };
        this.save();
      } catch {
        // Offline, or the factory refused: the next change tries again.
      }
    }
  }

  private save(): void {
    writeJson(this.file, { v: 1, links: this.links });
  }
}
