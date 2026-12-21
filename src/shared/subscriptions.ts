import { z } from 'zod';
import type { ProviderUsage } from '../protocol.js';
import type { RuntimeModel } from './agent-runtimes.js';

/**
 * Several subscriptions (sign-ins) for one agent provider on one computer: a work Claude account
 * and a personal one. The sign-in you already have is the first (`main`): it lives where the
 * provider keeps it and Beluga never touches it. Each other one has a folder of its own
 * (agent/runtime/subscription-home.ts) that shares everything but the sign-in.
 *
 * One is the default per provider; a project can have its own, and a conversation can pick another. Names are private: they
 * stay in this computer's settings and on your own screens, never sent to friends, the phone or a log.
 * Browser-safe.
 */

/** The providers that can hold more than one; another is added here, in subscription-home.ts and in registry.ts. */
export const SUBSCRIPTION_RUNTIMES = ['claude', 'codex'] as const;
export type SubscriptionRuntime = (typeof SUBSCRIPTION_RUNTIMES)[number];
export const hasSubscriptions = (runtime: string): runtime is SubscriptionRuntime => (SUBSCRIPTION_RUNTIMES as readonly string[]).includes(runtime);

/** The sign-in the provider had before Beluga knew of others. */
export const MAIN_SUBSCRIPTION = 'main';
const MAIN_NAME = 'Main';
/** What to do about an added one that isn't signed in: the provider's own command would sign in the first. */
export const SUBSCRIPTION_SIGN_IN = 'Sign in to this subscription in Settings › Agent › Subscriptions';
export const SUBSCRIPTION_NAME_MAX = 40;
/** At most this many more than the first, per provider. */
export const SUBSCRIPTIONS_MAX = 10;
/** At most this many kept per provider: a factory holds two per member (factory/sign-ins.ts). */
export const SUBSCRIPTIONS_KEPT_MAX = 64;

/** An added one's id: also its folder's name. */
const ADDED_ID = /^sub-[0-9a-f]{8}$/;
export const SubscriptionId = z.union([z.literal(MAIN_SUBSCRIPTION), z.string().regex(ADDED_ID)]);
export const SubscriptionName = z.string().trim().min(1).max(SUBSCRIPTION_NAME_MAX);

const ProjectId = z.string().min(1).max(200);
const AddedSubscription = z.object({ id: z.string().regex(ADDED_ID), name: SubscriptionName });
/** One entry written badly costs only itself: the others keep their folders and sign-ins. */
const ProviderSubscriptions = z.object({
  /** The first one's name, when you gave it one. */
  mainName: SubscriptionName.optional().catch(undefined),
  extra: z.preprocess((list) => (Array.isArray(list) ? list.filter((s) => AddedSubscription.safeParse(s).success).slice(0, SUBSCRIPTIONS_KEPT_MAX) : []), z.array(AddedSubscription)),
  /** Which one new conversations use; unset: the first. */
  default: SubscriptionId.optional().catch(undefined),
  /** What a project's conversations use instead, by the project's id; not there: the default. */
  projects: z.preprocess((all) => (all && typeof all === 'object' && !Array.isArray(all) ? Object.fromEntries(Object.entries(all).filter(([project, id]) => ProjectId.safeParse(project).success && SubscriptionId.safeParse(id).success)) : undefined), z.record(ProjectId, SubscriptionId).optional()),
});
type ProviderSubscriptions = z.infer<typeof ProviderSubscriptions>;

/** What settings.json keeps, by provider. */
export const SubscriptionSettings = z.object({ claude: ProviderSubscriptions.optional().catch(undefined), codex: ProviderSubscriptions.optional().catch(undefined) });
export type SubscriptionSettings = z.infer<typeof SubscriptionSettings>;

export interface Subscription {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

/** A provider's subscriptions as Settings lists them: the first, then the others in the order you added them. */
export function subscriptionsFor(all: SubscriptionSettings, runtime: string): Subscription[] {
  if (!hasSubscriptions(runtime)) return [];
  const own = all[runtime];
  const list = [{ id: MAIN_SUBSCRIPTION, name: own?.mainName ?? MAIN_NAME }, ...(own?.extra ?? [])];
  const def = list.some((s) => s.id === own?.default) ? own?.default : MAIN_SUBSCRIPTION;
  return list.map((s) => ({ ...s, isDefault: s.id === def }));
}

/** The one a conversation runs on, and whose choice that is. */
export interface ChosenSubscription {
  readonly id: string;
  readonly from: 'chat' | 'project' | 'default';
}

/** Its own pick (a stateKey) while that is there and this provider's, else its project's default, else the provider's. */
export function chosenSubscription(all: SubscriptionSettings, runtime: string, at: { readonly picked?: string; readonly project?: string } = {}): ChosenSubscription {
  const list = subscriptionsFor(all, runtime);
  const own = list.find((s) => stateKey(runtime, s.id) === at.picked);
  if (own) return { id: own.id, from: 'chat' };
  const ofProject = projectSubscription(all, runtime, at.project);
  const projects = list.find((s) => s.id === ofProject);
  return projects ? { id: projects.id, from: 'project' } : { id: list.find((s) => s.isDefault)?.id ?? MAIN_SUBSCRIPTION, from: 'default' };
}

/**
 * The subscription picked in each chat with no record of its own (Your Mac's, Sentinel's, the
 * room), by channel: a stateKey. Kept in settings like the subscriptions themselves, so a
 * restart never moves a chat to another one. The newest last, at most PICKS_MAX.
 */
export type SubscriptionPicks = Readonly<Record<string, string>>;
const PICKS_MAX = 500;
const PICK = /^[a-z]+:(main|sub-[0-9a-f]{8})$/;
/** As settings.json has them: one that isn't a pick costs only itself. */
export const readPicks = (x: unknown): SubscriptionPicks => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter((e): e is [string, string] => typeof e[1] === 'string' && PICK.test(e[1]))) : {});

/** Them with one chat's changed (undefined: it follows the default again). */
export function picksWith(picks: SubscriptionPicks, channel: string, key: string | undefined): SubscriptionPicks {
  const { [channel]: _had, ...rest } = picks;
  return Object.fromEntries([...Object.entries(rest), ...(key ? [[channel, key] as const] : [])].slice(-PICKS_MAX));
}

/** A project's own default (undefined: not set, so it follows the provider's). */
export const projectSubscription = (all: SubscriptionSettings, runtime: string, project: string | undefined): string | undefined => (hasSubscriptions(runtime) && project !== undefined ? all[runtime]?.projects?.[project] : undefined);

const change = (all: SubscriptionSettings, runtime: SubscriptionRuntime, patch: (own: ProviderSubscriptions) => ProviderSubscriptions): SubscriptionSettings => ({ ...all, [runtime]: patch(all[runtime] ?? { extra: [] }) });

export const addSubscription = (all: SubscriptionSettings, runtime: SubscriptionRuntime, id: string, name: string): SubscriptionSettings =>
  change(all, runtime, (own) => ({ ...own, extra: [...own.extra, { id, name: name.trim() }] }));

export const renameSubscription = (all: SubscriptionSettings, runtime: SubscriptionRuntime, id: string, name: string): SubscriptionSettings =>
  change(all, runtime, (own) => (id === MAIN_SUBSCRIPTION ? { ...own, mainName: name.trim() } : { ...own, extra: own.extra.map((s) => (s.id === id ? { ...s, name: name.trim() } : s)) }));

export const setDefaultSubscription = (all: SubscriptionSettings, runtime: SubscriptionRuntime, id: string): SubscriptionSettings => change(all, runtime, (own) => ({ ...own, default: id }));

/** A project's own default (undefined: not set any more). */
export const setProjectSubscription = (all: SubscriptionSettings, runtime: SubscriptionRuntime, project: string, id: string | undefined): SubscriptionSettings =>
  change(all, runtime, (own) => withProjects(own, [...Object.entries(own.projects ?? {}).filter(([p]) => p !== project), ...(id ? [[project, id] as const] : [])]));

const withProjects = ({ projects: _had, ...own }: ProviderSubscriptions, entries: ReadonlyArray<readonly [string, string]>): ProviderSubscriptions => (entries.length ? { ...own, projects: Object.fromEntries(entries) } : own);

/** Without one you added (the first is never removed); the default goes back to the first when it was this one, and a project's to not set. */
export function removeSubscription(all: SubscriptionSettings, runtime: SubscriptionRuntime, id: string): SubscriptionSettings {
  if (!all[runtime]?.extra.some((s) => s.id === id)) return all;
  return change(all, runtime, ({ default: def, ...own }) => withProjects({ ...own, extra: own.extra.filter((s) => s.id !== id), ...(def && def !== id ? { default: def } : {}) }, Object.entries(own.projects ?? {}).filter(([, s]) => s !== id)));
}

/** What's known of one now, kept by `stateKey` in the app's state (never saved, never sent to friends or the phone). */
export interface SubscriptionState {
  /** As its provider's CLI last said; unset: not asked yet. */
  readonly signedIn?: boolean;
  /** What its plan has used. */
  readonly usage?: Omit<ProviderUsage, 'agent'>;
  /** A run was refused at its limit: until then, as it said. */
  readonly limitedUntil?: number;
  /** The models its account has, as a picker lists them; unset: not known. */
  readonly models?: readonly RuntimeModel[];
}

/** One of them among every provider's: `main` is each one's first. */
export const stateKey = (runtime: string, id: string): string => `${runtime}:${id}`;

/** The parts of the app's state that say which subscription a conversation runs on. */
export interface SubscribedState {
  readonly prefs: { readonly subscriptions?: SubscriptionSettings; readonly subscriptionPicks?: SubscriptionPicks };
  readonly projects: ReadonlyArray<{ readonly workspaces: ReadonlyArray<{ readonly id: string; readonly projectId?: string; readonly subscription?: string }> }>;
  readonly subscriptionState?: Readonly<Record<string, SubscriptionState>>;
}

/** The one a conversation runs on (core/subscriptions.ts chosen), or work for `project` with none yet; with neither: your default. */
export function subscriptionIn(st: SubscribedState, channel: string | undefined, runtime: string, project?: string): ChosenSubscription {
  const ws = channel?.startsWith('ws:') ? st.projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3)) : undefined;
  return chosenSubscription(st.prefs.subscriptions ?? {}, runtime, { picked: ws ? ws.subscription : channel === undefined ? undefined : st.prefs.subscriptionPicks?.[channel], project: project ?? ws?.projectId });
}

/** What work runs for: whose subscription it's on (none: your default). */
export interface RunsFor {
  /** A conversation: its own pick, else its project's default. */
  readonly channel?: string | undefined;
  /** The project it's for, with no conversation there yet. */
  readonly project?: string | undefined;
}

/** The models of the subscription that work runs on; undefined: not known, or you have only the one (the runtime's list, then). */
export function subscribedModels(st: SubscribedState, at: RunsFor, runtime: string): readonly RuntimeModel[] | undefined {
  if (subscriptionsFor(st.prefs.subscriptions ?? {}, runtime).length < 2) return undefined;
  return st.subscriptionState?.[stateKey(runtime, subscriptionIn(st, at.channel, runtime, at.project).id)]?.models;
}

/**
 * The model that runs where `picked` was picked: '' (the account's default) when its subscription has
 * no such one, as Codex's runs do (codex/runner.ts). Codex only: Claude Code runs models it doesn't list.
 */
export function modelRunIn(st: SubscribedState, at: RunsFor, runtime: string, picked: string): string {
  const models = runtime === 'codex' ? subscribedModels(st, at, runtime) : undefined;
  return models?.length && !models.some((m) => m.value === picked) ? '' : picked;
}
