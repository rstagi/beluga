import type { CallFor } from '../agent/types.js';
import type { FactoryAgent, PeerId, Runner, RunsWith } from '../shared/factory.js';
import { MAIN_SUBSCRIPTION, type SubscriptionRuntime, type SubscriptionSettings, type SubscriptionState, hasSubscriptions, stateKey, subscriptionsFor } from '../shared/subscriptions.js';
import { type SignInBook, factorySubscriptions, memberSubscriptions, ownerOf } from './sign-ins.js';

/**
 * Where a piece of work on a factory runs (BLG-1524): the one place its Runs With is resolved, at
 * run start. `mine` is the item owner's own sign-in for that agent (the owner is the item's, never
 * whoever sent the last message); `factory` is one of the factory's own runners; `local` a model
 * on it, through the local runtime (agent/runtime/local.ts), on no subscription at all.
 *
 * A run is never put on another member's sign-in: asked for one, it's refused. A sign-in missing,
 * signed out or at its limit makes the run wait and say why; it never switches by itself.
 */

/** Where it runs, or why it waits. */
export type Resolved =
  | { readonly kind: 'subscription'; readonly runtime: SubscriptionRuntime; readonly id: string }
  | { readonly kind: 'key'; readonly runner: string; readonly agent: FactoryAgent }
  | { readonly kind: 'local'; readonly endpoint: string; readonly model: string; readonly agent?: FactoryAgent }
  | { readonly kind: 'wait'; readonly why: string };

/** Asked to run on another member's sign-in. */
export class RunsWithRefused extends Error {
  override readonly name = 'RunsWithRefused';
}

/** What a resolve reads: the subscriptions (core/subscriptions.ts), whose each is, and the factory's runners. */
export interface RunsWithContext {
  readonly settings: SubscriptionSettings;
  readonly kept: Readonly<Record<string, SubscriptionState>>;
  readonly book: SignInBook;
  readonly runners: readonly Runner[];
  readonly now: number;
  /** A time as the factory's members read it ("16:00"). */
  readonly clock?: (at: number) => string;
}

/** The work: whose it is, what it runs with, and a sign-in picked for it (a stateKey), if any. */
export interface RunFor {
  readonly owner: PeerId;
  readonly runsWith: RunsWith;
  readonly picked?: string;
}

const LABEL: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
const hhmm = (at: number): string => new Date(at).toTimeString().slice(0, 5);

/** The factory's runner id for one of its subscriptions. */
export const subscriptionRunner = (runtime: string, id: string): string => stateKey(runtime, id);

export function resolveRunsWith(work: RunFor, ctx: RunsWithContext): Resolved {
  if (work.picked) {
    const [runtime, id] = work.picked.split(':') as [string, string];
    const owner = ownerOf(ctx.book, runtime, id);
    if (owner.kind === 'member' && owner.peer !== work.owner) throw new RunsWithRefused('That sign-in is another member’s: only their own work runs on it.');
  }
  switch (work.runsWith.kind) {
    case 'mine':
      return mine(work, work.runsWith.agent, ctx);
    case 'factory':
      return factoryRunner(work.runsWith.id, ctx);
    case 'local':
      return { kind: 'local', endpoint: work.runsWith.endpoint, model: work.runsWith.model, ...(work.runsWith.agent ? { agent: work.runsWith.agent } : {}) };
  }
}

function mine(work: RunFor, agent: FactoryAgent, ctx: RunsWithContext): Resolved {
  const label = LABEL[agent];
  if (!hasSubscriptions(agent)) return { kind: 'wait', why: `${label} has no sign-ins of members on this factory: run it with the factory’s own or a local model.` };
  const own = memberSubscriptions(ctx.book, ctx.settings, agent, work.owner);
  if (work.picked) {
    const [runtime, id] = work.picked.split(':') as [string, string];
    const there = runtime === agent && subscriptionsFor(ctx.settings, runtime).some((s) => s.id === id);
    if (runtime === agent && !there) return { kind: 'wait', why: `The ${label} sign-in this work was set to was removed. Sign in again, or run it with the factory’s own or a local model.` };
    if (there && own.some((s) => s.id === id)) return usable(agent, id, ctx, `your ${label} sign-in`);
  }
  if (!own.length) return { kind: 'wait', why: `You have no ${label} sign-in on this factory. Sign in there, or run it with the factory’s own or a local model.` };
  const waits = own.map((s) => usable(agent, s.id, ctx, `your ${label} sign-in`));
  return waits.find((r) => r.kind === 'subscription') ?? waits[0]!;
}

function factoryRunner(runnerId: string, ctx: RunsWithContext): Resolved {
  const runner = ctx.runners.find((r) => r.id === runnerId);
  if (!runner) return { kind: 'wait', why: 'The factory’s runner this work was set to was removed. Choose another one.' };
  if (runner.kind === 'local') return { kind: 'local', endpoint: runner.endpoint, model: runner.model };
  if (runner.kind === 'key') return { kind: 'key', runner: runner.id, agent: runner.agent };
  if (runner.kind === 'github') return { kind: 'wait', why: 'That’s the factory’s GitHub sign-in, not an agent: choose one of its agents.' };
  const [runtime, id] = runner.id.split(':') as [string, string];
  if (!hasSubscriptions(runtime) || !factorySubscriptions(ctx.book, ctx.settings, runtime).some((s) => s.id === id)) {
    // An admin gave it to a member since: it isn't the factory's to run on any more.
    if (hasSubscriptions(runtime) && ownerOf(ctx.book, runtime, id).kind === 'member') throw new RunsWithRefused('That sign-in is a member’s now, not the factory’s.');
    return { kind: 'wait', why: `The factory’s ${LABEL[runner.agent]} sign-in was removed. An admin signs it in again, or choose another.` };
  }
  return usable(runtime, id, ctx, `the factory’s ${LABEL[runner.agent]}`);
}

function usable(runtime: SubscriptionRuntime, id: string, ctx: RunsWithContext, what: string): Resolved {
  const state = ctx.kept[stateKey(runtime, id)];
  if (id !== MAIN_SUBSCRIPTION && state?.signedIn === false) return { kind: 'wait', why: `${cap(what)} is signed out. Sign in again on the factory.` };
  if (state?.limitedUntil !== undefined && state.limitedUntil > ctx.now) return { kind: 'wait', why: `${cap(what)} is at its limit: it resets at ${(ctx.clock ?? hhmm)(state.limitedUntil)}.` };
  return { kind: 'subscription', runtime, id };
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A member's default on the factory, for work that comes with no choice (from Slack, a handed-over
 * job): their own sign-in when they have one there, else the factory's own, else a local model. A
 * sign-in of the factory's that is known to be signed out (a factory with no Claude login of its
 * own) gives way to a local model, which needs none.
 */
export function defaultRunsWith(peer: PeerId, ctx: Pick<RunsWithContext, 'book' | 'settings' | 'runners'> & Partial<Pick<RunsWithContext, 'kept'>>): RunsWith | undefined {
  for (const agent of ['claude', 'codex'] as const) if (memberSubscriptions(ctx.book, ctx.settings, agent, peer).length) return { kind: 'mine', agent };
  const agents = ctx.runners.filter((r) => r.kind === 'subscription' || r.kind === 'key');
  const signedIn = agents.find((r) => r.kind === 'key' || ctx.kept?.[r.id]?.signedIn !== false);
  const own = signedIn ?? ctx.runners.find((r) => r.kind === 'local') ?? agents[0];
  return own ? { kind: 'factory', id: own.id } : undefined;
}

/**
 * What a factory's runs ask Subscriptions (core/subscriptions.ts `chosen`): for a conversation that
 * is a factory item, the subscription its Runs With resolves to. Undefined: not a factory item, so
 * Subscriptions chooses as it always does. Throws, with why, when the work waits or is refused.
 */
export interface FactoryRunsGate {
  chosen(runtime: SubscriptionRuntime, at: CallFor): string | undefined;
}

export interface FactoryRunsDeps {
  /** The item a conversation is, with its owner and Runs With; undefined: not a factory item. */
  readonly itemOf: (channel: string) => Omit<RunFor, 'picked'> | undefined;
  /** A sign-in picked in that conversation (a stateKey), if any. */
  readonly picked: (channel: string) => string | undefined;
  readonly context: () => RunsWithContext;
}

/** Why a run on a factory doesn't start yet (the queue shows it and starts it when it can). */
export class RunsWithWait extends Error {
  override readonly name = 'RunsWithWait';
}

export function factoryRunsGate(deps: FactoryRunsDeps): FactoryRunsGate {
  return {
    chosen(runtime, at) {
      const item = at.channel === undefined ? undefined : deps.itemOf(at.channel);
      if (!item || at.channel === undefined) return undefined;
      const picked = deps.picked(at.channel);
      const resolved = resolveRunsWith({ ...item, ...(picked ? { picked } : {}) }, deps.context());
      if (resolved.kind === 'wait') throw new RunsWithWait(resolved.why);
      if (resolved.kind === 'subscription') {
        if (resolved.runtime !== runtime) throw new RunsWithWait(`This work runs with ${LABEL[resolved.runtime]}, not ${LABEL[runtime]}.`);
        return resolved.id;
      }
      // A local model or a key: no sign-in of anyone's. Beluga's own short calls about it (a title) go on the factory's own.
      return MAIN_SUBSCRIPTION;
    },
  };
}
