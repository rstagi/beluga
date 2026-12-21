import { type DomainState, type LogItem, isRunning } from '../store.js';
import { autoContinueFor, limitResumeAt } from '../../shared/auto-continue.js';
import { decodeFailure } from '../../shared/run-failure.js';
import { planById } from '../plans/model.js';
import { isLivePlan, isQuietPlan, planConversations } from '../plans/owner.js';
import { type HolderSource, heldIn } from '../threads/holder.js';
import { chatsWithThreadsWorking } from '../threads/model.js';
import { type ChatTriage, type HandSource, type TriageFacts, type TriageSource, handRaisedOf, triageKey } from './model.js';

/**
 * What the state says about a chat, for the pure rules in model.ts. `key` is a triage record's:
 * `ws:<id>`, which stands for the chat and its threads, or `plan:<id>`, for all the plan's conversations. Browser-safe.
 */

export type FactSource = Pick<DomainState, 'log' | 'projects' | 'approvals' | 'questions' | 'claudeCode' | 'plans' | 'board' | 'prefs' | 'sentinel'>;

interface RunFacts {
  readonly running: boolean;
  /** When its latest failed run ended, a usage-limit stop left out. */
  readonly failedAt?: number;
  /** Its latest usage-limit stop: when it ended, and when Beluga sends it on (shared/auto-continue.ts). */
  readonly limit?: { readonly at: number; readonly resumeAt: number };
  readonly lastAt?: number;
}

/** One thing a thread under a chat waits for you on: its question, its plan or its approval. `at`: when it was asked, if known. */
export interface ThreadAsk {
  readonly id: string;
  readonly kind: 'question' | 'plan' | 'approval';
  readonly channel: string;
  readonly at?: number;
}

// The log is replaced, never changed, so one pass per log serves every chat.
const runIndex = new WeakMap<readonly LogItem[], ReadonlyMap<string, RunFacts>>();

/** The conversations a record stands for. A plan that's done folds nothing any more, but its home still talks while its PR waits. */
export function channelsOf(state: HolderSource, key: string): readonly string[] {
  if (!key.startsWith('plan:')) return [key, ...heldIn(state, key.slice(3)).map((id) => `ws:${id}`)];
  const id = key.slice(5);
  const home = planById(state.plans, id)?.home;
  return [...new Set([...planConversations(state, id).map((ws) => `ws:${ws}`), ...(home?.startsWith('ws:') ? [home] : [])])];
}

export function handSourceOf(state: FactSource, key: string): HandSource {
  const channels = channelsOf(state, key);
  // A paused or archived plan never needs you (BLG-75): what it asked waits, quietly, until you resume or restore it.
  if (key.startsWith('plan:') && quietPlan(state, key.slice(5))) return { openIds: [], planStuck: false };
  const runs = channels.map((c) => [c, runsOf(state.log).get(c)] as const);
  // A usage-limit stop that Beluga continues by itself doesn't need you; one it won't continue does.
  const failed = runs.flatMap(([c, r]) => [...(r?.failedAt !== undefined ? [r.failedAt] : []), ...(r?.limit && autoContinueFor(state.prefs, c, r.limit.resumeAt).kind !== 'scheduled' ? [r.limit.at] : [])]);
  return {
    // What waits for your answer: an approval or a question. A run that says it waits on an approval only counts with the approval itself (it may be someone else's).
    openIds: asksIn(state, channels).map((x) => x.id),
    planStuck: key.startsWith('plan:') && planStuck(state, key.slice(5)),
    ...(failed.length ? { failedAt: Math.max(...failed) } : {}),
  };
}

/** The approvals and questions open in the conversations a record stands for (a plan's: all of them), approvals first. */
export const openAsks = (state: Pick<FactSource, 'projects' | 'plans' | 'board' | 'prefs' | 'sentinel' | 'approvals' | 'questions'>, key: string): readonly ThreadAsk[] => asksIn(state, channelsOf(state, key));

/**
 * What the threads under a chat (`ws:<id>`) wait for you on, oldest first: the asks that raise its
 * hand (handSourceOf), less its own. Its chat answers them in a card above the box; one with no
 * time keeps its place after the rest.
 */
export function threadAsksOf(state: Pick<FactSource, 'projects' | 'plans' | 'board' | 'prefs' | 'sentinel' | 'approvals' | 'questions'>, id: string): readonly ThreadAsk[] {
  const own = `ws:${id}`;
  const asks = asksIn(state, channelsOf(state, own).filter((c) => c !== own));
  const at = (x: ThreadAsk): number => x.at ?? Number.MAX_SAFE_INTEGER;
  return asks.sort((a, b) => at(a) - at(b));
}

/** A chat works while its own turn runs, a thread under it works, or a Claude Code session there does. */
export function workingIn(state: FactSource, key: string): boolean {
  return channelsOf(state, key).some((c) => runsOf(state.log).get(c)?.running || chatsWithThreadsWorking(state).has(c) || state.claudeCode.sessions.some((x) => !x.own && `ws:${x.workspaceId}` === c && x.status === 'working'));
}

export function triageFacts(state: FactSource & Pick<DomainState, 'triage'>, key: string): TriageFacts {
  return { handRaised: handRaisedOf(state.triage[key], handSourceOf(state, key)), working: workingIn(state, key) };
}

/** What Remind Me Later reads: who holds which conversation, and each person's records. */
type LaterSource = TriageSource & { readonly triage?: Readonly<Record<string, ChatTriage>> };

/** The keys of the records put off till later, once per records object (it's replaced, never changed). */
const laterKeys = new WeakMap<object, ReadonlySet<string>>();

/**
 * When a chat put off till later (Remind Me Later) reminds you, while that's still ahead; with the
 * categories on or off. What asks you there meanwhile waits for it too (BLG-74). `triage` is absent
 * in a snapshot from an older daemon.
 */
export function laterUntil(state: LaterSource, channel: string, now = Date.now()): number | undefined {
  const records = state.triage;
  if (!records) return undefined;
  let keys = laterKeys.get(records);
  if (!keys) {
    keys = new Set(Object.entries(records).flatMap(([key, r]) => (r.snoozed ? [key] : [])));
    laterKeys.set(records, keys);
  }
  if (!keys.size) return undefined;
  const key = triageKey(state, channel);
  const record = key === undefined ? undefined : records[key];
  const until = record?.snoozed?.until;
  return until === undefined || until <= now ? undefined : until;
}

/**
 * Whether what's said about a conversation stays quiet: it's in Later and Settings › Notifications ›
 * Mute Chats in Later is on (the default). Its agent asking you too: no notification, no pop-up (BLG-74).
 */
export function mutedByLater(state: LaterSource, channel: string, now = Date.now()): boolean {
  return state.prefs.notify.muteLater !== false && laterUntil(state, channel, now) !== undefined;
}

/** The last thing the log holds of a conversation. */
export const lastLogAt = (log: readonly LogItem[], channel: string): number | undefined => runsOf(log).get(channel)?.lastAt;

/**
 * How many things a plan asks of you (BLG-75), paused or not: open approvals and questions in its
 * conversations, tasks that stopped and wait for you, milestones Beluga gave up on. What Clear Requests clears.
 */
export function planRequestCount(state: Pick<FactSource, 'projects' | 'plans' | 'board' | 'prefs' | 'sentinel' | 'approvals' | 'questions'>, planId: string): number {
  const plan = planById(state.plans, planId);
  if (!plan) return 0;
  const stalled = Object.values(plan.watch ?? {}).filter((w) => w.needsYou).length;
  const given = Object.values(plan.rescue ?? {}).filter((r) => r.yours).length;
  return openAsks(state, `plan:${planId}`).length + stalled + given;
}

/** The conversations of every paused or archived plan (BLG-75): what they ask waits there, quietly. */
export function quietPlanChannels(state: HolderSource): ReadonlySet<string> {
  // Only plans still live here: a closed or moved plan's chat goes on as a chat of its own (it may hold a new plan).
  return new Set(state.plans.plans.filter((p) => isLivePlan(p) && !p.movedTo && isQuietPlan(p)).flatMap((p) => channelsOf(state, `plan:${p.id}`)));
}

function quietPlan(state: Pick<DomainState, 'plans'>, planId: string): boolean {
  const plan = planById(state.plans, planId);
  return plan !== undefined && isQuietPlan(plan);
}

/** A plan gave up by itself: a task stopped again after Beluga woke it, or a milestone is past every rescue step. */
function planStuck(state: Pick<DomainState, 'plans'>, planId: string): boolean {
  const plan = planById(state.plans, planId);
  if (plan?.status !== 'active') return false;
  return Object.values(plan.watch ?? {}).some((w) => w.needsYou) || Object.values(plan.rescue ?? {}).some((r) => r.yours);
}

/** The approvals and questions asked in these conversations, approvals first. */
function asksIn(state: Pick<FactSource, 'approvals' | 'questions'>, channels: readonly string[]): ThreadAsk[] {
  const here = (channel: string | undefined): channel is string => channel !== undefined && channels.includes(channel);
  return [
    ...state.approvals.flatMap((a) => (here(a.channel) ? [{ id: a.id, kind: 'approval' as const, channel: a.channel, ...(a.askedAt !== undefined ? { at: a.askedAt } : {}) }] : [])),
    ...state.questions.flatMap((q) => (here(q.channel) ? [{ id: q.qid, kind: q.question.kind === 'plan' ? ('plan' as const) : ('question' as const), channel: q.channel, ...(q.askedAt !== undefined ? { at: q.askedAt } : {}) }] : [])),
  ];
}

function runsOf(log: readonly LogItem[]): ReadonlyMap<string, RunFacts> {
  const hit = runIndex.get(log);
  if (hit) return hit;
  const out = new Map<string, RunFacts>();
  for (const item of log) {
    const was = out.get(item.channel) ?? { running: false };
    if (item.type !== 'agent') {
      out.set(item.channel, { ...was, lastAt: item.ts });
      continue;
    }
    const ended = item.endTs ?? item.lastAt ?? item.ts;
    const failure = item.status === 'error' ? decodeFailure(item.text) : undefined;
    const limit = failure?.kind === 'usage_limit' ? { at: ended, resumeAt: limitResumeAt(failure, ended) } : was.limit;
    const failedAt = item.status === 'error' && failure?.kind !== 'usage_limit' ? ended : was.failedAt;
    out.set(item.channel, {
      running: was.running || isRunning(item.status),
      lastAt: item.ts,
      ...(failedAt !== undefined ? { failedAt } : {}),
      ...(limit ? { limit } : {}),
    });
  }
  runIndex.set(log, out);
  return out;
}
