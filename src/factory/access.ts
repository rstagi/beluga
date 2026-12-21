import { z } from 'zod';
import type { Action, DomainState } from '../core/store.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { askedByOf } from '../shared/asked-by.js';
import { Access, type ItemRef, type Knock, maySee } from '../shared/factory.js';
import type { Project, Workspace } from '../workspaces/types.js';
import { MEMBER_REFUSED, type MemberSide } from './member-coverage.js';
import { mayActOn, sideOf } from './owner-rule.js';

/**
 * Open, Claimed and Private on a factory (BLG-1523). Every chat and worktree made on a factory has an
 * owner: the member who asked for it (its `askedBy`, set from the link, never by the caller). Its
 * access starts Open; the owner (or an admin) makes it Claimed or Private and lets people in. A plan
 * follows the chat it lives in. Kept in ~/.beluga/factory/access.json (0600).
 *
 * `memberRefuses` is the per-call check a member's call passes in the daemon (beside the computers'
 * table); `stateForMember` / `actionForMember` leave other members' private items out of what each
 * member's app is sent.
 */

/** Who owns what the factory's own terminal started: nobody of the members (admins change it). */
export const FACTORY_OWNER = '';

const Entry = z.object({
  access: Access,
  letIn: z.array(z.string().max(200)).max(100).default([]),
  /** Claimed by a member (an item the factory started, or handed over). */
  owner: z.string().max(200).optional(),
});
type Entry = z.infer<typeof Entry>;

const KnockRecord = z.object({ ws: z.string().max(200), from: z.string().max(200), name: z.string().max(120), at: z.number().int().nonnegative() });
type KnockRecord = z.infer<typeof KnockRecord>;

const AccessFile = z.object({
  v: z.literal(1),
  items: z.record(z.string(), Entry).default({}),
  knocks: z.array(KnockRecord).max(500).default([]),
  /** Board tasks a member claimed (issue id → peer id): the worktrees doing them start Claimed (BLG-1569). */
  tasks: z.record(z.string(), z.string().max(200)).default({}),
});

/** A board task as access reads it: the worktrees doing it. */
export interface TaskLike {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly worktrees: readonly string[];
  readonly assignee?: { readonly id?: string } | null;
}

/** What claiming a task changes on the board: its assignee. */
export interface BoardPort {
  readonly assign: (issueId: string, to: { readonly id: string; readonly name: string } | null) => void;
  /** A task done on a member's Mac moves as it does there (BLG-1537). */
  readonly setStatus?: (issueId: string, status: 'in_progress' | 'in_review' | 'done', pr?: string) => void;
}

/** An item as access sees it: its owner, its access and whom they let in. */
export interface OwnedItem {
  readonly owner: string;
  readonly access: Access;
  readonly letIn: readonly string[];
}

export class AccessError extends Error {}

const WS_ID = /wt-[0-9a-f-]{12}/g;

/** Every workspace (chat or worktree) in the state. */
const workspacesOf = (state: Pick<DomainState, 'projects'>): Workspace[] => state.projects.flatMap((p) => p.workspaces);

/** The member who asked for a workspace, if one did. */
const askerOf = (w: Pick<Workspace, 'askedBy'>): string | undefined => {
  const by = askedByOf(w.askedBy);
  return by?.kind === 'member' ? by.id : undefined;
};

/** The plans in the state, each with the workspace it lives in. */
const plansOf = (state: DomainState): ReadonlyArray<{ readonly id: string; readonly home: string }> => (state as { plans?: { plans?: ReadonlyArray<{ id: string; home: string }> } }).plans?.plans ?? [];

export class AccessBook {
  private state: z.infer<typeof AccessFile>;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    const parsed = AccessFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, items: {}, knocks: [], tasks: {} };
  }

  /** The board's tasks (the factory's own board); none: no task claims. */
  issues: () => readonly TaskLike[] = () => [];

  /** A workspace's owner, access and who's let in. */
  owned(w: Pick<Workspace, 'id' | 'askedBy'>): OwnedItem {
    const e = this.state.items[w.id];
    if (!e) {
      // Work started from a claimed task starts Claimed, its claimer's.
      const task = this.issues().find((i) => i.worktrees.includes(w.id) && this.state.tasks[i.id]);
      if (task) return { owner: this.state.tasks[task.id]!, access: 'claimed', letIn: [] };
    }
    return { owner: e?.owner ?? askerOf(w) ?? FACTORY_OWNER, access: e?.access ?? 'open', letIn: e?.letIn ?? [] };
  }

  /** Any item by its id (a sentinel: BLG-1539): its owner as set here, else `asker`, else the factory's; its access. */
  ownedById(id: string, asker?: string): OwnedItem {
    const e = this.state.items[id];
    return { owner: e?.owner ?? asker ?? FACTORY_OWNER, access: e?.access ?? 'open', letIn: e?.letIn ?? [] };
  }

  /** Which workspace an item is: a chat or worktree is one; a plan lives in one. */
  wsOf(state: DomainState, item: ItemRef): string | undefined {
    if (item.kind === 'chat' || item.kind === 'worktree') return item.id;
    if (item.kind === 'plan') return plansOf(state).find((p) => p.id === item.id)?.home.replace(/^ws:/, '');
    return undefined;
  }

  private workspace(state: DomainState, item: ItemRef): Workspace {
    const id = this.wsOf(state, item);
    const w = id ? workspacesOf(state).find((x) => x.id === id) : undefined;
    if (!w) throw new AccessError('That isn’t on this factory');
    return w;
  }

  /** The owner or an admin sets an item's access, and whom they let in. */
  set(state: DomainState, by: string, admin: boolean, item: ItemRef, access: Access, letIn?: readonly string[]): OwnedItem {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin can change who may work on it');
    this.put(w.id, { access, letIn: [...(letIn ?? o.letIn)].slice(0, 100), ...(this.state.items[w.id]?.owner ? { owner: this.state.items[w.id]!.owner } : {}) });
    return this.owned(w);
  }

  /** A member knocks on a claimed or private item: its owner is asked. */
  knock(state: DomainState, by: string, name: string, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (o.owner === by || o.letIn.includes(by)) return;
    if (o.access === 'private' && !maySee(o, by)) throw new AccessError('That isn’t on this factory');
    const rest = this.state.knocks.filter((k) => !(k.ws === w.id && k.from === by));
    this.state = { ...this.state, knocks: [...rest, { ws: w.id, from: by, name, at: this.now() }].slice(-500) };
    this.save();
  }

  /** The owner (or an admin) answers a knock: let them in, or not. */
  answer(state: DomainState, by: string, admin: boolean, item: ItemRef, who: string, allow: boolean): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin answers that');
    this.state = { ...this.state, knocks: this.state.knocks.filter((k) => !(k.ws === w.id && k.from === who)) };
    if (allow && !o.letIn.includes(who)) this.put(w.id, { ...this.entry(w.id, o), letIn: [...o.letIn, who].slice(-100) });
    else this.save();
  }

  /** A member claims an item: theirs to work on, others watch and knock. One owned by someone else: only an admin moves it. */
  claim(state: DomainState, by: string, admin: boolean, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (o.owner !== FACTORY_OWNER && o.owner !== by && !admin) throw new AccessError('Someone else owns that: knock to work on it');
    this.put(w.id, { ...this.entry(w.id, o), access: 'claimed', owner: by });
  }

  /** A member claims a board task (by key): it's assigned to them, and its worktrees start Claimed. */
  claimTask(board: BoardPort, by: { readonly peer: string; readonly name: string }, admin: boolean, key: string): void {
    const task = this.issues().find((i) => i.key === key);
    if (!task) throw new AccessError('That task isn’t on this factory’s board');
    const holder = this.state.tasks[task.id] ?? task.assignee?.id;
    if (holder && holder !== by.peer && !admin) throw new AccessError('Someone else has that task: ask them, or an admin');
    board.assign(task.id, { id: by.peer, name: by.name });
    this.state = { ...this.state, tasks: { ...this.state.tasks, [task.id]: by.peer } };
    this.save();
  }

  /** Give a claimed task back: nobody's, and its work open again. */
  releaseTask(board: BoardPort, by: string, admin: boolean, key: string): void {
    const task = this.issues().find((i) => i.key === key);
    if (!task) throw new AccessError('That task isn’t on this factory’s board');
    if (!admin && this.state.tasks[task.id] !== by) throw new AccessError('Only whoever claimed it or an admin can release it');
    board.assign(task.id, null);
    const { [task.id]: _gone, ...tasks } = this.state.tasks;
    this.state = { ...this.state, tasks };
    this.save();
  }

  /** Who claimed each task (issue id → peer id). */
  claimedTasks(): Readonly<Record<string, string>> {
    return this.state.tasks;
  }

  /** Give a claimed item back: open to everyone again. */
  release(state: DomainState, by: string, admin: boolean, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin can release it');
    this.put(w.id, { ...this.entry(w.id, o), access: 'open' });
  }

  /** The knocks waiting on items `peer` owns (an admin: all). */
  knocks(state: DomainState, peer: string | undefined, admin: boolean): Knock[] {
    const owners = new Map(workspacesOf(state).map((w) => [w.id, this.owned(w).owner]));
    return this.state.knocks.filter((k) => admin || owners.get(k.ws) === peer).map((k) => ({ item: { kind: 'chat' as const, id: k.ws }, from: k.from, at: k.at }));
  }

  /** Workspace and plan ids `peer` may not see (others' private items). */
  hiddenFrom(state: DomainState, peer: string): Set<string> {
    const hidden = new Set(workspacesOf(state).filter((w) => !maySee(this.owned(w), peer)).map((w) => w.id));
    for (const p of plansOf(state)) if (hidden.has(p.home.replace(/^ws:/, ''))) hidden.add(p.id);
    return hidden;
  }

  /**
   * A member left or was removed (BLG-1542): every item of theirs goes to `to` (an admin), a Private
   * one becomes Claimed; they are no longer let in anywhere, their knocks go, and tasks they claimed
   * go to `to` too. Answers the items moved.
   */
  handOver(state: DomainState, from: string, to: string): string[] {
    const moved: string[] = [];
    const items = { ...this.state.items };
    for (const w of workspacesOf(state)) {
      const o = this.owned(w);
      const letIn = o.letIn.filter((p) => p !== from);
      if (o.owner === from) {
        items[w.id] = { access: o.access === 'private' ? 'claimed' : o.access, letIn, owner: to };
        moved.push(w.id);
      } else if (letIn.length !== o.letIn.length) items[w.id] = { ...this.entry(w.id, o), letIn };
    }
    const tasks = Object.fromEntries(Object.entries(this.state.tasks).map(([id, holder]) => [id, holder === from ? to : holder]));
    this.state = { ...this.state, items, tasks, knocks: this.state.knocks.filter((k) => k.from !== from) };
    this.save();
    return moved;
  }

  private entry(id: string, o: OwnedItem): Entry {
    return { access: o.access, letIn: [...o.letIn], ...(this.state.items[id]?.owner ? { owner: this.state.items[id]!.owner } : {}) };
  }

  private put(id: string, e: Entry): void {
    this.state = { ...this.state, items: { ...this.state.items, [id]: e } };
    this.save();
  }

  private save(): void {
    writeJson(this.file, this.state);
  }
}

// ---- the per-call check

export const NOT_YOURS = 'That is another member’s: only its owner, people they let in, or an admin can do that. Knock to ask.';
export const NOT_HERE = 'That isn’t on this factory.';

/** Every workspace id a call names (in any string argument, a channel `ws:<id>` too). */
function namedIds(args: readonly unknown[], depth = 0): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (typeof a === 'string') out.push(...(a.match(WS_ID) ?? []));
    else if (depth < 2 && a && typeof a === 'object') out.push(...namedIds(Array.isArray(a) ? a : Object.values(a), depth + 1));
  }
  return out;
}

export interface CallCheck {
  readonly method: string;
  readonly args: readonly unknown[];
  readonly peer: string;
  readonly admin: boolean;
}

/**
 * Why a member may not make this call, or undefined: `refuse` never; `admin` admins only; a private
 * item they may not see, never; `owner` on an item: its owner, whom they let in, or an admin (posting
 * to an Open item: any member).
 */
export function memberRefuses(state: DomainState, book: AccessBook, c: CallCheck): string | undefined {
  const side: MemberSide = sideOf(c.method);
  if (side === 'refuse') return MEMBER_REFUSED;
  if (side === 'admin') return c.admin ? undefined : 'Only an admin of this factory can do that.';
  const ids = new Set(namedIds(c.args));
  if (!ids.size) return undefined;
  const items = workspacesOf(state).filter((w) => ids.has(w.id));
  for (const w of items) {
    const o = book.owned(w);
    if (!maySee(o, c.peer) && !c.admin) return NOT_HERE;
    if (side !== 'owner' || c.admin) continue;
    if (!mayActOn(c.method, o, c.peer, c.admin)) return NOT_YOURS;
  }
  return undefined;
}

// ---- what each member is sent

const withoutHidden = (projects: readonly Project[], hidden: ReadonlySet<string>): Project[] =>
  projects.map((p) => (p.workspaces.some((w) => hidden.has(w.id)) ? { ...p, workspaces: p.workspaces.filter((w) => !hidden.has(w.id)) } : p));

/** The state as a member's app gets it: without others' private items (and plans in them). */
export function stateForMember(state: DomainState, hidden: ReadonlySet<string>): DomainState {
  if (!hidden.size) return state;
  const plans = (state as { plans?: { plans?: ReadonlyArray<{ id: string }> } }).plans;
  return {
    ...state,
    projects: withoutHidden(state.projects, hidden),
    ...(plans?.plans ? { plans: { ...plans, plans: plans.plans.filter((p) => !hidden.has(p.id)) } } : {}),
  } as DomainState;
}

/**
 * An action as a member's app gets it: the projects without others' private items; any other
 * action that names one is not theirs to see (undefined: send them a fresh snapshot in its place).
 */
export function actionForMember(action: Action, hidden: ReadonlySet<string>): Action | undefined {
  if (!hidden.size) return action;
  if (action.type === 'projects') return { ...action, projects: withoutHidden(action.projects, hidden) };
  const text = JSON.stringify(action);
  for (const id of hidden) if (text.includes(id)) return undefined;
  return action;
}
