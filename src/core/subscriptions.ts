import { randomBytes } from 'node:crypto';
import os from 'node:os';
import type { CallFor } from '../agent/types.js';
import { type UsageUpdate, withUsage } from '../agent/usage.js';
import type { SubscriptionDesk } from '../agent/runtime/subscribed.js';
import type { Aside, Kept } from '../agent/runtime/subscription-home.js';
import type { ModelRun, RuntimeStatus, SignInEnv } from '../agent/runtime/types.js';
import { type AgentRef, CLAUDE_AGENT } from '../protocol.js';
import { LIMIT_UNKNOWN_MS } from '../shared/auto-continue.js';
import { modelName } from '../shared/agent-label.js';
import type { RunFailure } from '../shared/run-failure.js';
import {
  type ChosenSubscription,
  MAIN_SUBSCRIPTION,
  SUBSCRIPTIONS_KEPT_MAX,
  SUBSCRIPTIONS_MAX,
  SUBSCRIPTION_RUNTIMES,
  type SubscriptionRuntime,
  type SubscriptionSettings,
  type SubscriptionPicks,
  type SubscriptionState,
  addSubscription,
  chosenSubscription,
  hasSubscriptions,
  picksWith,
  projectSubscription,
  removeSubscription,
  renameSubscription,
  setDefaultSubscription,
  setProjectSubscription,
  stateKey,
  subscriptionsFor,
} from '../shared/subscriptions.js';
import { chosenAgent } from './settings.js';
import type { FactoryRunsGate } from '../factory/runs-with.js';
import type { Store } from './store.js';
import { projectOfFolder } from './telemetry-store.js';

const AGENTS: Readonly<Record<SubscriptionRuntime, AgentRef>> = { claude: CLAUDE_AGENT, codex: { runtime: 'codex', label: 'Codex' } };

/** While one isn't signed in, it's asked again this often (you may be signing in). */
const RECHECK_MS = 60_000;
/** MCP sign-ins are copied to one at most this often (a run always gets the ones copied this long ago, or newer). */
const SHARE_MS = 5_000;
/** A short call on one being removed (its usage, a side call) gets this long to end. */
const CALLS_END_MS = 30_000;

/** Where added ones sign in (agent/runtime/subscription-home.ts). */
export interface SubscriptionFolders {
  readonly env: (runtime: SubscriptionRuntime, id: string) => { readonly env: Readonly<Record<string, string>> } & Aside;
  /** Where what was made there is now, if anything was. Throws, and deletes nothing, when it can't be put aside. */
  readonly remove: (runtime: SubscriptionRuntime, id: string) => Kept | undefined;
  /** Your first subscription's MCP sign-ins on an added one too. */
  readonly share?: (runtime: SubscriptionRuntime, id: string) => Promise<void>;
}

export interface SubscriptionsDeps {
  readonly store: Store;
  /** Saves them in settings (Session.setPrefs). */
  readonly setPrefs: (prefs: { readonly subscriptions?: SubscriptionSettings; readonly subscriptionPicks?: SubscriptionPicks }) => void;
  /** A worktree's or project chat's own pick, kept on its record beside its agent. */
  readonly record: (id: string) => { readonly subscription?: string; readonly projectId?: string } | undefined;
  readonly setRecord: (id: string, subscription: string | undefined) => void;
  /** The default's usage, for your card: what friends and the phone read. */
  readonly card: (agent: AgentRef, update: UsageUpdate) => void;
  /** Whether a sign-in works, and its models when the CLI says them too (Codex's), asked of the provider's CLI. Undefined: it didn't say. */
  readonly status: (runtime: SubscriptionRuntime, env: SignInEnv | undefined) => Promise<Pick<RuntimeStatus, 'state' | 'models'> | undefined>;
  /** Asks Claude Code for each one's models again (told to `models`). */
  readonly relist?: () => void;
  /** Opens the provider's own sign-in (undefined env: where it always signed in); false: it couldn't. */
  readonly signIn: (runtime: SubscriptionRuntime, id: string, env: Readonly<Record<string, string>> | undefined) => Promise<boolean>;
  /** The provider's own sign-out; false: it failed. */
  readonly signOut: (runtime: SubscriptionRuntime, env: Readonly<Record<string, string>>) => Promise<boolean>;
  /** An added one's folder (agent/runtime/subscription-home.ts). */
  readonly home: SubscriptionFolders;
  readonly now?: () => number;
}

/**
 * Your subscriptions on this computer (shared/subscriptions.ts): adding, signing in, choosing and
 * removing them, what each has used, and which one a run is on (agent/runtime/subscribed.ts asks):
 * never another than you chose, at a usage limit neither. Beluga never sees a token: the provider's
 * CLI signs in, keeps it and signs out. Names go nowhere but settings and your screens.
 */
export class Subscriptions implements SubscriptionDesk {
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  /** When MCP sign-ins were last copied to each added one (undefined: being copied now), by stateKey. */
  private readonly shared = new Map<string, { at?: number; done: Promise<void> }>();
  /** What runs on each now, by stateKey: chats, and short calls of Beluga's own. */
  private readonly uses = new Map<string, { chats: number; readonly calls: Set<Promise<void>> }>();
  /** The files it has said it couldn't put aside. */
  private readonly said = new Set<string>();
  /** Being signed out and removed: nothing new starts on them. */
  private readonly leaving = new Set<string>();
  /** The chats whose last run wasn't on the model picked there (undefined: none was), as its account hasn't that one, and the model it was on. */
  private readonly elsewhere = new Map<string, { readonly picked: string | undefined; readonly lacks: string; readonly model: string }>();

  /** On a factory: its items run on what their Runs With resolves to (factory/runs-with.ts), never on a pick here. */
  private factory?: FactoryRunsGate;

  constructor(private readonly deps: SubscriptionsDeps) {}

  /** This computer is a factory: from now on its items' runs are resolved there. */
  attachFactory(gate: FactoryRunsGate | undefined): void {
    this.factory = gate;
  }

  // ---- what you do

  /** A new one, and its sign-in opened. Its id. */
  async add(runtime: SubscriptionRuntime, name: string, max: number = SUBSCRIPTIONS_MAX, open = true): Promise<string> {
    if (subscriptionsFor(this.all, runtime).length > Math.min(max, SUBSCRIPTIONS_KEPT_MAX)) throw new Error(`That’s as many ${AGENTS[runtime].label} subscriptions as Beluga keeps.`);
    const id = `sub-${randomBytes(4).toString('hex')}`;
    this.save(addSubscription(this.all, runtime, id, name));
    this.note(runtime, id, { signedIn: false });
    if (open) await this.signIn(runtime, id);
    return id;
  }

  rename(runtime: SubscriptionRuntime, id: string, name: string): void {
    this.save(renameSubscription(this.all, runtime, this.known(runtime, id), name));
  }

  /** Sign in, or in again, with the provider's own sign-in. False: no terminal to run it in. */
  async signIn(runtime: SubscriptionRuntime, id: string): Promise<boolean> {
    const opened = await this.deps.signIn(runtime, id, this.signInEnv(runtime, this.known(runtime, id))?.());
    this.recheck();
    return opened;
  }

  /** New conversations, and those with no pick of their own or their project's, use it from their next message. */
  setDefault(runtime: SubscriptionRuntime, id: string): void {
    this.save(setDefaultSubscription(this.all, runtime, this.known(runtime, id)));
    this.showOnCard(runtime);
    this.showModels(runtime);
  }

  /** What a project's chats with no pick of their own use, from their next message (null: not set, the default). */
  setProject(runtime: SubscriptionRuntime, project: string, id?: string | null): void {
    if (!this.deps.store.getState().projects.some((p) => p.id === project)) throw new Error('That project isn’t here any more.');
    this.save(setProjectSubscription(this.all, runtime, project, id == null ? undefined : this.known(runtime, id)));
  }

  /** One chat's own subscription from its next message (null: its project's, else the default). */
  pick(channel: string, runtime: SubscriptionRuntime, id?: string | null): void {
    this.setPick(channel, id == null ? undefined : stateKey(runtime, this.known(runtime, id)));
  }

  /** A chat that another one started runs on the subscription picked there, if any. */
  followPick(channel: string, parent: string): void {
    const key = this.picked(parent);
    if (key) this.setPick(channel, key);
  }

  /**
   * Signed out and forgotten on this computer. The conversations stay (they're yours, shared by all);
   * chats that used it go on with the default, and say so.
   */
  async remove(runtime: SubscriptionRuntime, id: string): Promise<void> {
    if (this.known(runtime, id) === MAIN_SUBSCRIPTION) throw new Error('That’s the sign-in your agent has outside Beluga too, so it stays.');
    const key = stateKey(runtime, id);
    if (this.leaving.has(key)) return;
    if (this.uses.get(key)?.chats) throw new Error('A chat or a terminal is working with it now. Stop that one first, or wait until it’s done.');
    this.leaving.add(key);
    try {
      await this.callsEnd(key);
      if (!(await this.deps.signOut(runtime, this.env(runtime, id)))) throw new Error(`Couldn’t sign it out of ${AGENTS[runtime].label}, so it’s still here. Try again.`);
      this.told({ kept: this.deps.home.remove(runtime, id) });
      const using = [...this.using(key), ...this.following(runtime, id)];
      this.save(removeSubscription(this.all, runtime, id));
      const { [key]: _gone, ...rest } = this.kept;
      this.deps.store.dispatch({ type: 'subscription_state', states: rest });
      for (const channel of using) {
        this.setPick(channel, undefined);
        this.say(channel, `The ${AGENTS[runtime].label} subscription this chat used was removed: it goes on with ${this.choice(runtime, { channel }).from === 'project' ? 'its project’s' : 'your'} default one.`);
      }
      this.showOnCard(runtime);
      this.showModels(runtime);
    } finally {
      this.leaving.delete(key);
    }
  }

  /** Ask the provider's CLI about each added one (and the first, beside them). */
  check(): Promise<void> {
    return (this.checking ??= this.ask().finally(() => (this.checking = undefined)));
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  // ---- what the runs ask and tell (SubscriptionDesk)

  chosen(runtime: SubscriptionRuntime, at: CallFor = {}): string {
    return this.factory?.chosen(runtime, at) ?? this.choice(runtime, at).id;
  }

  each(runtime: SubscriptionRuntime): readonly string[] {
    return subscriptionsFor(this.all, runtime).flatMap((s) => (s.id === MAIN_SUBSCRIPTION || (this.kept[stateKey(runtime, s.id)]?.signedIn !== false && !this.leaving.has(stateKey(runtime, s.id))) ? [s.id] : []));
  }

  several(runtime: SubscriptionRuntime): boolean {
    return this.added(runtime);
  }

  models(runtime: SubscriptionRuntime, id: string, models: RuntimeStatus['models'], run?: ModelRun): void {
    if (!this.added(runtime) || !this.has(runtime, id)) return;
    if (JSON.stringify(models) !== JSON.stringify(this.kept[stateKey(runtime, id)]?.models)) this.note(runtime, id, { models });
    if (run) this.ranOn(runtime, run);
  }

  /** A chat's agent with the model its run is on, where its account hasn't the picked one. */
  runsAs(channel: string, agent: AgentRef): AgentRef {
    const ran = agent.runtime === 'codex' && this.added('codex') ? this.elsewhere.get(channel) : undefined;
    return ran && ran.picked === agent.model ? { ...agent, model: ran.model } : agent;
  }

  usage(runtime: SubscriptionRuntime, id: string, update: UsageUpdate): void {
    if (!this.has(runtime, id)) return;
    const had = this.kept[stateKey(runtime, id)]?.usage;
    const { agent: _agent, ...usage } = withUsage({ usages: had ? [{ ...had, agent: AGENTS[runtime] }] : [] }, AGENTS[runtime], update, this.now).usages![0]!;
    // Its plan answered, so it's signed in.
    this.note(runtime, id, { usage, signedIn: update.signedIn ?? true });
    if (id === this.chosen(runtime)) this.deps.card(AGENTS[runtime], update);
  }

  env(runtime: SubscriptionRuntime, id: string): Readonly<Record<string, string>> {
    const { env, ...aside } = this.deps.home.env(runtime, this.known(runtime, id));
    this.told(aside);
    return env;
  }

  /** Your MCP sign-ins on an added one before it's used (agent/runtime/claude/mcp-sign-ins.ts). Never fails: without them a server asks you to sign in, as before. */
  ready(runtime: SubscriptionRuntime, id: string): Promise<void> {
    const share = this.deps.home.share;
    if (!share || id === MAIN_SUBSCRIPTION || !this.has(runtime, id)) return Promise.resolve();
    const key = stateKey(runtime, id);
    const had = this.shared.get(key);
    if (had && (had.at === undefined || this.now - had.at < SHARE_MS)) return had.done;
    const entry: { at?: number; done: Promise<void> } = {
      done: share(runtime, id)
        .catch(() => undefined)
        .finally(() => (entry.at = this.now)),
    };
    this.shared.set(key, entry);
    return entry.done;
  }

  use(runtime: SubscriptionRuntime, id: string, by: 'chat' | 'call'): () => void {
    const key = stateKey(runtime, this.known(runtime, id));
    if (this.leaving.has(key)) throw new Error('That subscription is being removed. Choose another one for this chat, then send again.');
    const uses = this.uses.get(key) ?? { chats: 0, calls: new Set<Promise<void>>() };
    this.uses.set(key, uses);
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    if (by === 'chat') uses.chats++;
    else uses.calls.add(ended);
    let over = false;
    return () => {
      if (over) return;
      over = true;
      if (by === 'chat') uses.chats--;
      else uses.calls.delete(ended);
      end();
    };
  }

  ended(runtime: SubscriptionRuntime, id: string, failure?: RunFailure): void {
    if (!this.has(runtime, id)) return;
    if (!failure && this.kept[stateKey(runtime, id)]?.limitedUntil !== undefined) this.note(runtime, id, { limitedUntil: undefined });
    if (failure?.kind === 'usage_limit') this.note(runtime, id, { limitedUntil: failure.resetsAt ?? this.now + LIMIT_UNKNOWN_MS });
    if (failure?.kind === 'signed_out' && this.added(runtime)) {
      this.note(runtime, id, { signedIn: false });
      this.recheck();
    }
  }

  /** What runs a provider's CLI on the default one, or on a chat's (undefined: nothing to set, or a provider with one sign-in). */
  defaultEnv(runtime: string): SignInEnv | undefined {
    return hasSubscriptions(runtime) ? this.signInEnv(runtime, this.chosen(runtime)) : undefined;
  }

  envIn(runtime: string, channel: string): SignInEnv | undefined {
    return hasSubscriptions(runtime) ? this.signInEnv(runtime, this.chosen(runtime, { channel })) : undefined;
  }

  // ---- inside

  private get all(): SubscriptionSettings {
    return this.deps.store.getState().prefs.subscriptions;
  }

  private get kept(): Readonly<Record<string, SubscriptionState>> {
    return this.deps.store.getState().subscriptionState;
  }

  /** Picks in chats with no record of their own. */
  private get picks(): SubscriptionPicks {
    return this.deps.store.getState().prefs.subscriptionPicks;
  }

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private save(subscriptions: SubscriptionSettings): void {
    this.deps.setPrefs({ subscriptions });
  }

  private note(runtime: SubscriptionRuntime, id: string, what: Partial<SubscriptionState>): void {
    const key = stateKey(runtime, id);
    this.deps.store.dispatch({ type: 'subscription_state', states: { ...this.kept, [key]: { ...this.kept[key], ...what } } });
  }

  private known(runtime: SubscriptionRuntime, id: string): string {
    if (!this.has(runtime, id)) throw new Error('That subscription isn’t here any more.');
    return id;
  }

  private signInEnv(runtime: SubscriptionRuntime, id: string): SignInEnv | undefined {
    return id === MAIN_SUBSCRIPTION ? undefined : () => this.env(runtime, id);
  }

  private has = (runtime: SubscriptionRuntime, id: string): boolean => subscriptionsFor(this.all, runtime).some((s) => s.id === id);

  private async callsEnd(key: string): Promise<void> {
    const calls = [...(this.uses.get(key)?.calls ?? [])];
    if (!calls.length) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>((resolve) => (timer = setTimeout(() => resolve(true), CALLS_END_MS)));
    const still = await Promise.race([Promise.all(calls), late]);
    clearTimeout(timer);
    if (still === true) throw new Error('Beluga is still asking it something. Try again in a minute.');
  }

  /** What was made in an added one's folder and yours has too: where it is now, in your notices (a chat may not be open). What can't be moved is said once, not at each run. */
  private told({ kept, stuck }: { readonly kept?: Kept | undefined; readonly stuck?: readonly string[] }): void {
    const tell = (title: string, body: string): void => void this.deps.store.dispatch({ type: 'notice_add', notice: { kind: 'problems', title, body } });
    if (kept) tell('Some agent files were put aside', `They were made in another subscription’s folder. They’re in ${kept.at.replace(os.homedir(), '~')}, without any key a settings file had.${kept.servers ? ` The MCP servers you added there are in ${kept.servers.replace(os.homedir(), '~')}, with the keys they have.` : ''}`);
    const names = stuck?.filter((name) => !this.said.has(name)) ?? [];
    if (!names.length) return;
    for (const name of names) this.said.add(name);
    tell('A subscription doesn’t have all your agent files', `It has its own ${names.join(', ')}, which couldn’t be put aside, so its chats use that and not yours. Nothing was changed.`);
  }

  private added = (runtime: SubscriptionRuntime): boolean => subscriptionsFor(this.all, runtime).length > 1;

  private picked(channel: string): string | undefined {
    return channel.startsWith('ws:') ? this.deps.record(channel.slice(3))?.subscription : this.picks[channel];
  }

  private setPick(channel: string, key: string | undefined): void {
    if (channel.startsWith('ws:')) this.deps.setRecord(channel.slice(3), key);
    else this.deps.setPrefs({ subscriptionPicks: picksWith(this.picks, channel, key) });
  }

  private using(key: string): string[] {
    const worktrees = this.deps.store.getState().projects.flatMap((p) => p.workspaces.filter((w) => w.subscription === key).map((w) => `ws:${w.id}`));
    return [...worktrees, ...Object.entries(this.picks).filter(([, picked]) => picked === key).map(([channel]) => channel)];
  }

  /** The chats that run on it because their project's default is this one (archived ones aside). */
  private following(runtime: SubscriptionRuntime, id: string): string[] {
    const { projects, prefs } = this.deps.store.getState();
    return projects
      .filter((p) => projectSubscription(this.all, runtime, p.id) === id)
      .flatMap((p) => p.workspaces.filter((w) => !w.archived && (w.agent ?? chosenAgent(prefs, p.name)).runtime === runtime).map((w) => `ws:${w.id}`))
      .filter((channel) => this.choice(runtime, { channel }).from === 'project');
  }

  private choice(runtime: SubscriptionRuntime, { channel, project, dir }: CallFor): ChosenSubscription {
    const ws = channel?.startsWith('ws:') ? this.deps.record(channel.slice(3)) : undefined;
    const at = ws?.projectId ?? project ?? (dir === undefined ? undefined : this.projectAt(dir));
    return chosenSubscription(this.all, runtime, { picked: channel === undefined ? undefined : this.picked(channel), project: at });
  }

  private projectAt(dir: string): string | undefined {
    const { projects } = this.deps.store.getState();
    const root = projectOfFolder(projects, dir);
    return projects.find((p) => p.root === root)?.id;
  }

  /** The card after the default changed: the new one's numbers, with nothing left of the other's. */
  private showOnCard(runtime: SubscriptionRuntime): void {
    const { updatedAt: _at, ...usage } = this.kept[stateKey(runtime, this.chosen(runtime))]?.usage ?? { updatedAt: 0 };
    this.deps.card(AGENTS[runtime], { plan: undefined, fiveHour: undefined, week: undefined, windows: undefined, signedIn: undefined, ...usage });
  }

  /** Claude's models for new conversations are the default one's (Codex's come with the runtimes, asked again). */
  private showModels(runtime: SubscriptionRuntime): void {
    const models = runtime === 'claude' ? this.kept[stateKey(runtime, this.chosen(runtime))]?.models : undefined;
    if (models) this.deps.store.dispatch({ type: 'models', models });
  }

  /** A run on another model than the chat had: said in the chat once, until it changes. */
  private ranOn(runtime: SubscriptionRuntime, { channel = 'room', picked, model, ids }: ModelRun): void {
    // With none picked, the chat's last run says which it was on (a Claude run's model is none of Codex's).
    const last = this.deps.store.getState().context[channel]?.model;
    const had = picked ?? (last && this.labelOf(runtime, last) ? last : undefined);
    const was = this.elsewhere.get(channel);
    if (!had || ids.includes(had)) return void this.elsewhere.delete(channel);
    this.elsewhere.set(channel, { picked, lacks: had, model });
    if (was?.lacks === had && was.model === model) return;
    const name = (id: string): string => this.labelOf(runtime, id) ?? modelName(id);
    this.say(channel, `This chat’s ${AGENTS[runtime].label} subscription has no ${name(had)}: it uses ${name(model)} there.`);
  }

  /** A model's name in any of the lists (a default's row has no id: its name says it); undefined: in none. */
  private labelOf(runtime: SubscriptionRuntime, model: string): string | undefined {
    const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const all = subscriptionsFor(this.all, runtime).flatMap((s) => this.kept[stateKey(runtime, s.id)]?.models ?? []);
    return all.find((m) => m.value === model || plain(m.label) === plain(model))?.label;
  }

  private say(channel: string, text: string): void {
    this.deps.store.dispatch({ type: 'system', channel, level: 'info', text });
  }

  private async ask(): Promise<void> {
    let waiting = false;
    let relist = false;
    for (const runtime of SUBSCRIPTION_RUNTIMES) {
      if (!this.added(runtime)) continue;
      for (const { id } of subscriptionsFor(this.all, runtime)) {
        // Removed while the ones before it were asked: asking would make its folder again.
        if (!this.has(runtime, id) || this.leaving.has(stateKey(runtime, id))) continue;
        const done = this.use(runtime, id, 'call');
        const said = await this.deps
          .status(runtime, this.signInEnv(runtime, id))
          .catch(() => undefined)
          .finally(done);
        // It didn't say: as it was.
        if (!said || !this.has(runtime, id)) continue;
        const ready = said.state === 'ready';
        // Its status doesn't say Claude's models: asked for once it's signed in (as the app starts they're asked of every one).
        relist ||= ready && runtime === 'claude' && this.kept[stateKey(runtime, id)]?.signedIn === false;
        this.note(runtime, id, { signedIn: ready, ...(said.models.length ? { models: said.models } : {}) });
        waiting ||= !ready;
      }
    }
    if (relist) this.deps.relist?.();
    if (waiting) this.recheck();
  }

  private recheck(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check(), RECHECK_MS);
    this.timer.unref();
  }
}
