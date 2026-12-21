import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { currentAsker } from '../core/client-context.js';
import type { Store } from '../core/store.js';
import type { Subscriptions } from '../core/subscriptions.js';
import type { Live } from '../machines/setup.js';
import { askedByOf } from '../shared/asked-by.js';
import type { AgentRef } from '../protocol.js';
import { type FactoryAgent, FactoryTool, type FactoryView, type ItemEnding, PeerId, type QueueItem, QueueLimits, type Runner, RunnerAdd, RunsWith, type TakeOverResult, UPKEEP_DEFAULTS, Upkeep } from '../shared/factory.js';
import { MAIN_SUBSCRIPTION, type SubscriptionRuntime, SUBSCRIPTION_RUNTIMES, stateKey, subscriptionsFor } from '../shared/subscriptions.js';
import type { FactoryExtension } from './host.js';
import { FACTORY_GIT, GitIdentity, type GitOwnerBook, credentialEnv, ownerGitEnv } from './git-owner.js';
import type { GitHubSignIn } from './github-sign-in.js';
import type { FactoryHealth, SignInReading } from './health.js';
import type { FactorySetupHere } from './setup-here.js';
import { SpendBook, overWords } from './spend.js';
import type { PressurePort } from './pressure.js';
import { FactoryQueue, type Ran } from './queue.js';
import { defaultRunsWith, factoryRunsGate, type RunsWithContext } from './runs-with.js';
import { type LocalRun, localRunOf } from './local-run.js';
import { OwnAccounts, type OwnSignInPort } from './own-sign-ins.js';
import { SignInFlow } from './sign-in-flow.js';
import { FactorySignIns, SignInBookFile, factorySubscriptions, signInsOf } from './sign-ins.js';
import { type FinishPort, NOTES_FILE, type NightRun, UnattendedBook, agentOf, takeOverMode } from './unattended.js';

/**
 * Runs With on a factory's daemon (BLG-1564): the sign-ins of its members and its own, its local
 * runners, and what each chat or worktree runs with, put together and attached to the daemon:
 * Subscriptions asks the gate (runs-with.ts) before each run, `factory.signIn.*` and
 * `factory.runners.*` are answered here, and the factory's view says your sign-ins and its runners.
 *
 * The owner of an item is the member who asked for it (its askedBy), until the factory's access
 * book (BLG-1523) says otherwise through `setOwners`. The factory's own work runs on its own.
 */

/** Whether this Beluga is a factory (`beluga factory setup` made its file). */
export const isFactoryHome = (home: string): boolean => existsSync(path.join(home, 'factory', 'factory.json'));

const LABEL: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** The factory's own sign-in for one agent, as a runner: its main one first. */
const MAIN_RUNNER = (agent: SubscriptionRuntime): string => stateKey(agent, 'main');

const LocalRunner = z.object({ id: z.string().regex(/^local-[0-9a-f]{8}$/), endpoint: z.string().url().max(400), model: z.string().min(1).max(200) });
const RunnersFile = z.object({ local: z.array(LocalRunner).max(50).catch([]) });
const ChoicesFile = z.object({ items: z.record(z.string().max(200), RunsWith).catch({}) });

/** A small JSON file only the Linux user may read. */
class JsonFile<T> {
  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
    private readonly empty: T,
  ) {}

  get(): T {
    try {
      const parsed = this.schema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : this.empty;
    } catch {
      return this.empty;
    }
  }

  set(value: T): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

export interface FactoryRunsDeps {
  readonly store: Store;
  readonly subscriptions: Subscriptions;
  /** Where the factory keeps its files (~/.beluga/factory). */
  readonly dir: string;
  readonly name: () => string;
  /** The provider's own sign-in command for a folder, and a way to run it (sign-in-flow.ts). */
  readonly command: (runtime: SubscriptionRuntime, env: Readonly<Record<string, string>>) => readonly string[] | undefined;
  readonly spawn: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Live;
  /** The member asking (a call from their app); undefined: the factory's own terminal. */
  readonly asker?: () => string | undefined;
  readonly now?: () => number;
  /** The agent host: its pump asks the factory's queue (BLG-1567). Undefined: no queue here. */
  readonly host?: FactoryHostSide;
  /** Whether a member is an admin there (the member book, BLG-1522). */
  readonly isAdmin?: (peer: string) => boolean;
  /** Members' git names, emails and GitHub tokens, and the factory's own (BLG-1568), with the credential helper's path. */
  readonly git?: { readonly book: GitOwnerBook; readonly helper: string; readonly github?: GitHubSignIn };
  /** Take Over to another agent: the conversation carries to it (core/workspace-controller.ts takeOverWith). */
  readonly workspaces?: { takeOverWith(channel: string, agent: AgentRef, from: string): boolean };
  /** A project's variables on the factory (project-env.ts, BLG-1574): every run of that project gets them. */
  readonly projectEnv?: (projectId: string) => Readonly<Record<string, string>>;
  /** How an unattended run ends: its commit, draft pull request and notes (BLG-1541). */
  readonly finish?: (channel: string) => FinishPort;
  /** The factory's own sign-ins: which account each is, and Sign Out (own-sign-ins.ts). */
  readonly ownSignIn?: OwnSignInPort;
}

/** What the queue needs of the agent host (core/agent-host.ts). */
export interface FactoryHostSide {
  attachFactoryQueue(queue: FactoryQueue | undefined): void;
  yieldRun(channel: string, why: string): boolean;
  dropWaiting(channel: string, why: string): number;
  attachOwnerEnv?(env: ((channel: string) => Readonly<Record<string, string>> | undefined) | undefined): void;
  attachUnattended?(nightOf: ((channel: string, cwd: string | undefined) => NightRun | undefined) | undefined): void;
  /** Which items run on a local model, and where (factory/local-run.ts). */
  attachLocalRuns?(of: ((channel: string) => LocalRun | undefined) | undefined): void;
}

/** What runs-here answers for unattended work and Take Over. */
const NIGHT_METHODS: ReadonlySet<string> = new Set(['factory.unattended.set', 'factory.takeOver', 'factory.item.ending', 'factory.upkeep.set']);

/** A per-member ceiling of 64 is none. */
const NO_CEILING = 64;

const memberAsking = (): string | undefined => {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
};

export class FactoryRuns implements FactoryExtension {
  readonly signIns: FactorySignIns;
  readonly flow: SignInFlow;
  private readonly runners: JsonFile<z.infer<typeof RunnersFile>>;
  private readonly choices: JsonFile<z.infer<typeof ChoicesFile>>;
  private owners?: (workspaceId: string) => string | undefined;
  private privates?: (workspaceId: string) => boolean;
  readonly queue?: FactoryQueue;
  /** Which items run unattended, and how each ended (BLG-1541). */
  readonly night: UnattendedBook;
  /** How it looks after itself (BLG-1542). */
  private readonly upkeepFile: JsonFile<Upkeep>;
  /** Its health checks (BLG-1542), once attached. */
  private health?: FactoryHealth;
  /** Set it up from afar (BLG-1557), once attached. */
  private setup?: FactorySetupHere;
  /** What each member spent today on the factory's own keys (BLG-1574). */
  readonly spend: SpendBook;
  /** The factory's own accounts, as their CLIs last said. */
  private readonly own: OwnAccounts;

  constructor(private readonly deps: FactoryRunsDeps) {
    const subs = deps.subscriptions;
    this.own = new OwnAccounts(deps.ownSignIn, deps.now);
    this.signIns = new FactorySignIns({ add: (r, n, max, open) => subs.add(r, n, max, open), remove: (r, id) => subs.remove(r, id), settings: () => deps.store.getState().prefs.subscriptions }, new SignInBookFile(deps.dir));
    this.flow = new SignInFlow({ signIns: this.signIns, env: (r, id) => subs.env(r, id), command: deps.command, spawn: deps.spawn, signedIn: () => subs.check(), name: deps.name });
    this.runners = new JsonFile(path.join(deps.dir, 'runners.json'), RunnersFile, { local: [] });
    this.choices = new JsonFile(path.join(deps.dir, 'runs-with.json'), ChoicesFile, { items: {} });
    this.night = new UnattendedBook({ dir: deps.dir, ...(deps.now ? { now: deps.now } : {}) });
    this.upkeepFile = new JsonFile(path.join(deps.dir, 'upkeep.json'), Upkeep, UPKEEP_DEFAULTS);
    this.spend = new SpendBook(deps.dir, deps.now);
    if (deps.host) {
      const host = deps.host;
      this.queue = new FactoryQueue({
        name: deps.name(),
        dir: deps.dir,
        ...(deps.now ? { now: deps.now } : {}),
        ownerOf: (channel) => this.ownerOf(channel),
        endpointOf: (channel) => this.endpointOf(channel),
        yieldRun: (channel, why) => host.yieldRun(channel, why),
        signInOf: (channel) => this.signInOf(channel),
        gateOf: (channel) => this.spendWhy(channel),
      });
    }
  }

  /** From now on Subscriptions asks Runs With for every factory item's run. */
  attach(): this {
    this.deps.subscriptions.attachFactory(
      factoryRunsGate({
        itemOf: (channel) => this.itemOf(channel),
        // A chat's own pick of a subscription (a stateKey) is checked against its owner there.
        picked: () => undefined,
        context: () => this.context(),
      }),
    );
    this.deps.host?.attachFactoryQueue(this.queue);
    this.deps.host?.attachOwnerEnv?.(this.deps.git || this.deps.projectEnv ? (channel) => this.runEnv(channel) : undefined);
    this.deps.host?.attachUnattended?.((channel, cwd) => this.nightRun(channel, cwd));
    this.deps.host?.attachLocalRuns?.((channel) => this.localRun(channel));
    return this;
  }

  /**
   * A run's git as its item's owner: their name on every commit, their GitHub token (else the
   * factory's). The factory's own work: its token only, with the author the computer has.
   */
  gitEnv(channel: string): Readonly<Record<string, string>> | undefined {
    const git = this.deps.git;
    const owner = this.ownerOf(channel);
    if (!git || owner === undefined) return undefined;
    if (owner) return ownerGitEnv(owner, git.book, git.helper).env;
    const token = git.book.token(FACTORY_GIT);
    return token ? credentialEnv(token, git.helper) : undefined;
  }

  /** A run's environment there: its project's variables (BLG-1574), then its owner's git (git wins). */
  runEnv(channel: string): Readonly<Record<string, string>> | undefined {
    const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
    const project = id ? this.deps.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === id)) : undefined;
    const vars = project ? this.deps.projectEnv?.(project.id) : undefined;
    const git = this.gitEnv(channel);
    return vars || git ? { ...vars, ...git } : undefined;
  }

  /** A member removed (the member book): their git token and identity go at once, and their agent sign-ins are signed out. */
  async forgetMember(peer: string): Promise<void> {
    this.deps.git?.book.forget(peer);
    for (const agent of ['claude', 'codex'] as const) await this.flow.remove(peer, agent).catch(() => undefined);
  }

  /**
   * A member left or was removed (BLG-1542): their GitHub token and sign-ins go at once, and their
   * work waiting in the queue is taken out (their items already went to an admin: access.ts handOver).
   */
  async memberRemoved(peer: string): Promise<void> {
    await this.forgetMember(peer);
    // What of theirs runs now stops at the end of its step, never in the middle (BLG-1574).
    const why = 'Its owner left the factory';
    for (const r of this.queue?.runs().running ?? []) {
      if (r.owner !== peer) continue;
      this.deps.host?.yieldRun(r.key, `${why}: this run stops here`);
      this.deps.host?.dropWaiting(r.key, why);
    }
    for (const w of this.queue?.line() ?? []) {
      if (w.owner !== peer) continue;
      this.deps.host?.dropWaiting(w.key, 'Its owner left the factory');
      this.queue?.leave(w.key);
    }
  }

  /** How it looks after itself (admins). */
  upkeep(): Upkeep {
    return this.upkeepFile.get();
  }

  /** Set Up from afar, now attached (startFactoryRuns). */
  attachSetup(setup: FactorySetupHere | undefined): void {
    this.setup = setup;
  }

  /** Its health checks, now attached (startFactoryRuns). */
  attachHealth(health: FactoryHealth | undefined): void {
    this.health?.stop();
    this.health = health;
  }

  /** The sign-ins on the factory, as health checks them: whose each is, signed in or at its limit. */
  signInReadings(): SignInReading[] {
    const st = this.deps.store.getState();
    const book = this.signIns.book();
    return SUBSCRIPTION_RUNTIMES.flatMap((agent) =>
      subscriptionsFor(st.prefs.subscriptions, agent).map((s) => {
        const key = stateKey(agent, s.id);
        const kept = st.subscriptionState[key];
        return { key, owner: book[key] ?? '', label: `${LABEL[agent]} (${s.name})`, ...(kept?.signedIn !== undefined ? { signedIn: kept.signedIn } : {}), ...(kept?.limitedUntil !== undefined ? { limitedUntil: kept.limitedUntil } : {}) };
      }),
    );
  }

  /** The local model servers work runs on now (its runners, and items' own local picks). */
  endpointsInUse(): string[] {
    const own = this.runners.get().local.map((r) => r.endpoint);
    const picked = Object.values(this.choices.get().items).flatMap((r) => (r.kind === 'local' ? [r.endpoint] : []));
    return [...new Set([...own, ...picked])];
  }

  /** Whether a conversation's work runs on one of the factory's own API keys (only those are counted in money). */
  onKey(channel: string): boolean {
    const it = this.itemOf(channel);
    if (it?.runsWith.kind !== 'factory') return false;
    const id = it.runsWith.id;
    // A key runner's id is key-…; the runner list says so too once keys are added there.
    return /^key-[0-9a-f]{8}$/.test(id) || this.runnerList().some((r) => r.id === id && r.kind === 'key');
  }

  /** Why its next run waits for the spend limit (undefined: it doesn't). */
  spendWhy(channel: string): string | undefined {
    const limit = this.upkeep().spendPerDay;
    if (limit === undefined || !this.onKey(channel)) return undefined;
    const owner = this.ownerOf(channel);
    return owner && this.spend.over(owner, limit) ? overWords(this.deps.name(), limit) : undefined;
  }

  /**
   * A run reported more usage in money: counted for its owner when it runs on the factory's key. Past
   * the limit, the run is asked to stop at the end of its step, and waits until tomorrow (the gate).
   */
  usage(channel: string, cost: number): void {
    if (cost <= 0 || !this.onKey(channel)) return;
    const owner = this.ownerOf(channel);
    if (!owner) return;
    const limit = this.upkeep().spendPerDay;
    const wasOver = this.spend.over(owner, limit);
    if (this.spend.add(owner, cost, limit) && !wasOver && limit !== undefined) this.deps.host?.yieldRun(channel, overWords(this.deps.name(), limit).replace(/^Waiting: /, ''));
  }

  /** The sign-in a conversation's work runs on (a stateKey), for a sign-in's hold. */
  private signInOf(channel: string): string | undefined {
    const it = this.itemOf(channel);
    if (!it) return undefined;
    if (it.runsWith.kind === 'factory') return it.runsWith.id.includes(':') ? it.runsWith.id : undefined;
    if (it.runsWith.kind !== 'mine') return undefined;
    const agent = it.runsWith.agent;
    return Object.entries(this.signIns.book()).find(([key, peer]) => peer === it.owner && key.startsWith(`${agent}:`))?.[0];
  }

  /** The machine read every few seconds: the queue's limits move by themselves. */
  watch(port: PressurePort, everyMs?: number): this {
    this.queue?.watch(port, everyMs);
    return this;
  }

  stop(): void {
    this.deps.subscriptions.attachFactory(undefined);
    this.deps.host?.attachFactoryQueue(undefined);
    this.deps.host?.attachOwnerEnv?.(undefined);
    this.deps.host?.attachUnattended?.(undefined);
    this.deps.host?.attachLocalRuns?.(undefined);
    this.deps.git?.github?.stop();
    this.health?.stop();
    this.queue?.stop();
    this.flow.stop();
  }

  /** The factory's access book (BLG-1523) says which items are Private: others see them as Private work. */
  setPrivate(privates: ((workspaceId: string) => boolean) | undefined): void {
    this.privates = privates;
  }

  /** The factory's access book (BLG-1523) says whose each item is. */
  setOwners(owners: ((workspaceId: string) => string | undefined) | undefined): void {
    this.owners = owners;
  }

  /** What an item runs with from its next run (undefined: its owner's default). */
  setRunsWith(workspaceId: string, runsWith: RunsWith | undefined): void {
    const { [workspaceId]: _had, ...rest } = this.choices.get().items;
    this.choices.set({ items: runsWith ? { ...rest, [workspaceId]: RunsWith.parse(runsWith) } : rest });
  }

  /** FactoryExtension: what new work picked to run with, kept from its start. */
  keepRunsWith(key: string, runsWith: RunsWith): void {
    this.setRunsWith(key, runsWith);
  }

  /** Whose a conversation is (a member's peer id); '' the factory's own; undefined: not a factory item. */
  ownerOf(channel: string): string | undefined {
    if (!channel.startsWith('ws:')) return undefined;
    const id = channel.slice(3);
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    if (!ws) return undefined;
    const said = this.owners?.(id);
    if (said !== undefined) return said;
    const by = askedByOf(ws.askedBy);
    return by?.kind === 'member' ? by.id : '';
  }

  /** The factory's own ways to run work: its sign-ins (never a member's) and its local models. */
  runnerList(): Runner[] {
    const { prefs, subscriptionState } = this.deps.store.getState();
    const subs = SUBSCRIPTION_RUNTIMES.flatMap((agent) =>
      factorySubscriptions(this.signIns.book(), prefs.subscriptions, agent).map((s): Runner => {
        const id = stateKey(agent, s.id);
        const signedIn = subscriptionState[id]?.signedIn;
        const account = signedIn === false ? undefined : this.own.shown(id, agent, () => this.deps.subscriptions.env(agent, s.id));
        return { id, kind: 'subscription', agent, label: s.id === 'main' ? `The factory’s ${LABEL[agent]}` : `The factory’s ${LABEL[agent]} (${s.name})`.slice(0, 120), ...(signedIn !== undefined ? { signedIn } : {}), ...(account ? { account } : {}) };
      }),
    );
    const local = this.runners.get().local.map((r): Runner => ({ id: r.id, kind: 'local', endpoint: r.endpoint, model: r.model, label: `${r.model} on this factory`.slice(0, 120) }));
    const github: Runner[] = this.deps.git?.book.hasToken(FACTORY_GIT) ? [{ id: 'github', kind: 'github', label: 'The factory’s GitHub' }] : [];
    return [...subs, ...local, ...github];
  }

  // ---- FactoryExtension

  handles(method: string): boolean {
    return method.startsWith('factory.signIn.') || (Boolean(this.deps.git) && (method.startsWith('factory.github.') || method === 'factory.git.identity')) || method.startsWith('factory.runners.') || (Boolean(this.queue) && method.startsWith('factory.queue.')) || NIGHT_METHODS.has(method) || (Boolean(this.setup) && method.startsWith('factory.setup.'));
  }

  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const peer = (this.deps.asker ?? memberAsking)();
    const [, a, b] = args;
    switch (method) {
      case 'factory.signIn.start':
        return this.flow.start(this.member(peer), a as FactoryAgent);
      case 'factory.signIn.paste':
        return this.flow.paste(this.member(peer), a as FactoryAgent, String(b));
      case 'factory.signIn.remove':
        return this.flow.remove(this.member(peer), a as FactoryAgent);
      case 'factory.runners.add':
        return this.addRunner(RunnerAdd.parse(a));
      case 'factory.runners.remove':
        return this.removeRunner(String(a));
      case 'factory.github.signIn':
        return this.github().start(this.member(peer));
      case 'factory.github.signOut':
        return this.github().signOut(this.member(peer));
      case 'factory.git.identity':
        return this.deps.git!.book.setIdentity(this.member(peer), GitIdentity.parse(a));
      case 'factory.queue.list':
        return this.queueItems(peer);
      case 'factory.queue.move':
        if (!this.queue!.move(String(a), Number(b))) throw new Error('That isn’t waiting any more.');
        return this.queueItems(peer);
      case 'factory.queue.cancel':
        return this.cancel(peer, String(a));
      case 'factory.queue.limits':
        return this.setLimits(QueueLimits.parse(a));
      case 'factory.unattended.set': {
        const { on, draftPr } = b as { readonly on: boolean; readonly draftPr?: boolean };
        return this.night.set(this.item(a), on, draftPr);
      }
      case 'factory.takeOver':
        return this.takeOver(this.item(a), RunsWith.parse(b));
      case 'factory.item.ending':
        return this.night.endOf(this.item(a)) ?? null;
      case 'factory.upkeep.set':
        return this.upkeepFile.set(Upkeep.parse(a));
      case 'factory.setup.status':
        return this.setup!.status();
      case 'factory.setup.install':
        return this.setup!.install(FactoryTool.parse(a));
      case 'factory.setup.addProject':
        return this.setup!.addProject(String(a));
      case 'factory.setup.importEnv':
        return this.setup!.importEnv(String(a), String(b));
      case 'factory.setup.setVariable':
        return this.setup!.setVariable(String(a), String(b), String(args[3] ?? ''));
      default:
        throw new Error('Factories aren’t ready in this version of Beluga yet.');
    }
  }

  /** The factory's view with your sign-ins there and its runners. */
  view(v: FactoryView): FactoryView {
    const peer = (this.deps.asker ?? memberAsking)();
    const settings = this.deps.store.getState().prefs.subscriptions;
    const q = this.queue;
    return {
      ...v,
      you: { ...v.you, signIns: peer ? signInsOf(this.signIns.book(), settings, peer) : [] },
      ...(v.items ? { items: v.items.map((it) => this.withNight(it)) } : {}),
      ...(this.health?.report() ? { health: (({ level, line, at }) => ({ level, line: line.slice(0, 400), at }))(this.health.report()!) } : {}),
      ...(peer === undefined || this.deps.isAdmin?.(peer) ? { upkeep: this.upkeep() } : {}),
      // Whose account the factory's own sign-ins are: its admins only.
      runners: peer === undefined || this.deps.isAdmin?.(peer) ? this.runnerList() : this.runnerList().map((r) => (r.kind === 'subscription' ? (({ account: _account, ...rest }) => rest)(r) : r)),
      ...(q ? { members: withCounts(v.members, q.countsBy()) } : {}),
      ...(q ? { queue: this.queueItems(peer), limits: { running: q.limits().running, perMember: q.limits().perMember ?? NO_CEILING, mode: q.gates().computer.pinned !== undefined ? 'pinned' : q.gates().computer.ceiling !== undefined ? 'ceiling' : 'auto' } } : {}),
    };
  }

  /**
   * The queue as members see it: what runs, what waits (in the order it goes, with its place), and what
   * finished in the last day; each with its owner and Runs With. Another member's Private item is
   * Private work, with its owner and nothing else. The factory's own work has no member owner: not listed.
   */
  queueItems(peer: string | undefined): QueueItem[] {
    const q = this.queue;
    if (!q) return [];
    const { running, ended } = q.runs();
    const item = (r: Ran, state: QueueItem['state'], position: number): QueueItem[] => {
      const it = this.itemOf(r.key);
      if (!it || !PeerId.safeParse(it.owner).success) return [];
      const id = r.key.startsWith('ws:') ? r.key.slice(3) : r.key;
      const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
      const hidden = Boolean(this.privates?.(id)) && peer !== undefined && peer !== it.owner && !this.deps.isAdmin?.(peer);
      // An unattended item that ended: Done, Stuck or Waiting for you, with why (BLG-1541).
      const end = state === 'done' ? this.night.endOf(id) : undefined;
      const ended = end && end.at >= r.at ? end : undefined;
      const unattended = this.night.isOn(id);
      return [
        {
          id: r.key.slice(0, 64),
          what: (hidden ? 'Private work' : ws?.name || 'Chat').slice(0, 400),
          owner: it.owner,
          runsWith: it.runsWith,
          state: ended?.state ?? state,
          position,
          at: Math.round(r.at),
          ...(ended?.why && !hidden ? { why: ended.why } : {}),
          ...(unattended ? { unattended } : {}),
          ...(ended?.pr && !hidden ? { pr: ended.pr } : {}),
        },
      ];
    };
    return [...running.flatMap((r) => item(r, 'running', 0)), ...q.line().flatMap((w, i) => item(w, 'queued', i + 1)), ...ended.flatMap((r) => item(r, 'done', 0))];
  }

  // ---- unattended work and Take Over (BLG-1541)

  /** An item's run when it runs unattended: in its worktree, asking nobody. */
  nightRun(channel: string, cwd: string | undefined): NightRun | undefined {
    if (!channel.startsWith('ws:')) return undefined;
    const id = channel.slice(3);
    const ws = this.workspace(id);
    if (!ws || !this.night.isOn(id, ws.startedByAgent ? 'plan' : 'person')) return undefined;
    const worktree = cwd ?? ws.path;
    if (!worktree) return undefined;
    return this.night.run(id, { worktree, title: ws.name, ...(ws.base ? { defaultBranch: ws.base } : {}) }, this.deps.finish?.(channel));
  }

  /**
   * Continue an item here with another Runs With, keeping its conversation: the same agent resumes
   * its session as it is; another agent gets the recent conversation with the next message. It is
   * attended from now on, and how it ended last is cleared.
   */
  takeOver(id: string, to: RunsWith): TakeOverResult {
    const channel = `ws:${id}`;
    const from = this.itemOf(channel)?.runsWith ?? to;
    const mode = takeOverMode(from, to);
    if (mode === 'fork') {
      const agent = agentOf(to);
      this.deps.workspaces?.takeOverWith(channel, { runtime: agent, label: LABEL[agent] }, `${LABEL[agentOf(from)]} on ${this.deps.name()}`);
    }
    this.setRunsWith(id, to);
    this.night.takenOver(id);
    return { mode, runsWith: to };
  }

  /** An item as members see it: whether it runs unattended, and how it ended last. */
  private withNight(it: FactoryView['items'][number]): FactoryView['items'][number] {
    if (it.item.kind !== 'worktree' && it.item.kind !== 'chat') return it;
    const end = this.night.endOf(it.item.id);
    const on = this.night.isOn(it.item.id);
    return { ...it, ...(on ? { unattended: true } : {}), ...(this.night.draftPr(it.item.id) ? { draftPr: true } : {}), ...(end ? { ended: { state: end.state, ...(end.why ? { why: end.why } : {}), ...(end.pr ? { pr: end.pr } : {}) } } : {}) };
  }

  /** How an unattended item ended (undefined: it hasn't). */
  endingOf(id: string): ItemEnding | undefined {
    return this.night.endOf(id);
  }

  // ---- inside

  private workspace(id: string): { readonly name: string; readonly path?: string; readonly base?: string; readonly startedByAgent?: unknown } | undefined {
    return this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) as { readonly name: string; readonly path?: string; readonly base?: string; readonly startedByAgent?: unknown } | undefined;
  }

  /** A workspace id on this factory, or why not. */
  private item(raw: unknown): string {
    const id = String(raw);
    if (!this.workspace(id)) throw new Error('That isn’t on this factory.');
    return id;
  }

  /** Its owner, or an admin (or the factory's own terminal), takes a waiting one out. */
  private cancel(peer: string | undefined, key: string): QueueItem[] {
    const owner = this.ownerOf(key);
    if (peer !== undefined && peer !== owner && !this.deps.isAdmin?.(peer)) throw new Error('That is another member’s: only its owner or an admin takes it out of the queue.');
    this.deps.host?.dropWaiting(key, 'Taken out of the factory’s queue');
    this.queue!.leave(key);
    return this.queueItems(peer);
  }

  /** Auto, pinned or a ceiling for the factory, and a per-member ceiling (64: none). */
  private setLimits(l: QueueLimits): void {
    const q = this.queue!;
    q.setLimits(l.mode === 'pinned' ? { pinned: l.running } : l.mode === 'ceiling' ? { ceiling: l.running } : {});
    q.setPerMember(l.perMember >= NO_CEILING ? undefined : l.perMember);
  }

  /**
   * A conversation's work on a local model (a member's pick, or a local runner): the runtime and the
   * endpoint it runs on, with no sign-in. Undefined: it doesn't run on one. Throws RunsWithWait
   * for a local model that isn't one of the factory's runners.
   */
  localRun(channel: string): LocalRun | undefined {
    const runsWith = this.itemOf(channel)?.runsWith;
    return runsWith ? localRunOf(runsWith, this.runnerList(), this.deps.name()) : undefined;
  }

  /** The local model server a conversation's work runs on (undefined: none). */
  private endpointOf(channel: string): { readonly url: string; readonly parallel: boolean } | undefined {
    const runsWith = this.itemOf(channel)?.runsWith;
    if (runsWith?.kind === 'local') return { url: runsWith.endpoint, parallel: true };
    if (runsWith?.kind !== 'factory') return undefined;
    const runner = this.runners.get().local.find((r) => r.id === runsWith.id);
    return runner ? { url: runner.endpoint, parallel: true } : undefined;
  }

  private member(peer: string | undefined): string {
    if (!peer) throw new Error('Sign in to your own agent from your app: on the factory itself, its own sign-in is the main one.');
    return peer;
  }

  private context(): RunsWithContext {
    const st = this.deps.store.getState();
    // The factory's own sign-in isn't asked as an added one is: its agent's state on this computer says it (signed out, or not there at all).
    const mainsOut = Object.fromEntries(
      SUBSCRIPTION_RUNTIMES.flatMap((agent) => {
        const key = stateKey(agent, MAIN_SUBSCRIPTION);
        const rt = st.runtimes.find((r) => r.id === agent);
        // Not listed yet (the daemon is starting): nothing is said out.
        const out = st.runtimes.length > 0 && (!rt?.available || rt.state === 'signed_out' || rt.state === 'missing');
        return st.subscriptionState[key]?.signedIn === undefined && out ? [[key, { ...st.subscriptionState[key], signedIn: false }]] : [];
      }),
    );
    return { settings: st.prefs.subscriptions, kept: { ...st.subscriptionState, ...mainsOut }, book: this.signIns.book(), runners: this.runnerList(), now: this.deps.now?.() ?? Date.now() };
  }

  private itemOf(channel: string): { readonly owner: string; readonly runsWith: RunsWith } | undefined {
    const owner = this.ownerOf(channel);
    if (owner === undefined) return undefined;
    const chosen = this.choices.get().items[channel.slice(3)];
    const ctx = this.context();
    // The factory's own work (no owner) too: its own sign-in, else its local model when that's signed out.
    const runsWith = chosen ?? defaultRunsWith(owner, ctx) ?? { kind: 'factory' as const, id: MAIN_RUNNER('claude') };
    return { owner, runsWith };
  }

  private github(): GitHubSignIn {
    const gh = this.deps.git?.github;
    if (!gh) throw new Error('GitHub sign-ins aren’t set up on this factory.');
    return gh;
  }

  private addRunner(add: RunnerAdd): Runner | Promise<{ readonly url: string; readonly code?: string }> {
    // The factory's own GitHub: the same device sign-in, kept as the factory's.
    if (add.kind === 'github') return this.github().start(FACTORY_GIT);
    if (add.kind !== 'local') throw new Error('The factory’s own sign-in is the one its Linux user has: sign it in at the factory with its own command. Keys come later.');
    const id = `local-${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
    this.runners.set({ local: [...this.runners.get().local, { id, endpoint: add.endpoint, model: add.model }] });
    return this.runnerList().find((r) => r.id === id)!;
  }

  private async removeRunner(id: string): Promise<void> {
    if (id === 'github') return this.github().signOut(FACTORY_GIT);
    const own = this.runnerList().find((r) => r.id === id && r.kind === 'subscription');
    if (own?.kind === 'subscription' && own.agent !== 'opencode') return this.signOutOwn(own.agent, id.slice(own.agent.length + 1));
    const local = this.runners.get().local;
    if (!local.some((r) => r.id === id)) throw new Error('Only a local model is removed here; a sign-in is removed by its owner.');
    this.runners.set({ local: local.filter((r) => r.id !== id) });
  }

  /**
   * Sign Out on one of the factory's own sign-ins (never a member's: runnerList has none): the main
   * one is its Linux user's login, so its provider's logout runs there and it stays listed, signed
   * out; an added one goes as Subscriptions removes it.
   */
  private async signOutOwn(agent: SubscriptionRuntime, sub: string): Promise<void> {
    const subs = this.deps.subscriptions;
    if (sub !== 'main') return subs.remove(agent, sub);
    await this.own.signOut(stateKey(agent, sub), agent, subs.env(agent, sub));
    await subs.check().catch(() => undefined);
  }
}

/** What the daemon gives it: its own session's store and subscriptions. */
interface SessionLike {
  readonly store: Store;
  readonly subscriptions: Subscriptions;
  readonly host: FactoryHostSide;
  readonly workspaces?: { takeOverWith(channel: string, agent: AgentRef, from: string): boolean; archive(id: string): Promise<boolean> };
  /** Its variables (core/env-vars.ts): names read, one set at a time. */
  readonly env?: { get(projectId: string): { readonly vars: ReadonlyArray<{ readonly key: string }>; readonly dotenvKeys: readonly string[] }; setOne(projectId: string, key: string, value: string | undefined): void };
}

/** On a factory's daemon: Runs With attached, its methods answered beside the factory's host. */
export async function startFactoryRuns(session: SessionLike, home: string, name: () => string): Promise<FactoryRuns> {
  const [{ signInCommand }, { realSetupDeps, findProgram }, { attachFactoryExtension, memberPolicyOf }, { systemPressure }, gitOwner, { GitHubSignIn }, { attachCloneEnv }, { execFile }, { FactoryHealth }, upkeepParts] = await Promise.all([
    import('../agent/runtime/registry.js'),
    import('../machines/setup.js'),
    import('./host.js'),
    import('./pressure.js'),
    import('./git-owner.js'),
    import('./github-sign-in.js'),
    import('../machines/ready.js'),
    import('node:child_process'),
    import('./health.js'),
    import('./upkeep-run.js'),
  ]);
  const spawn = realSetupDeps(name).spawn;
  const dir = path.join(home, 'factory');
  const book = new gitOwner.GitOwnerBook(path.join(dir, 'git'));
  const helper = gitOwner.credentialHelper(path.join(dir, 'bin'));
  const run = (file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => execFile(file, [...args], { env: { ...process.env, ...env }, timeout: 30_000, windowsHide: true }, (err, stdout) => resolve({ code: err ? 1 : 0, out: String(stdout) })));
  const github = new GitHubSignIn({ book, gh: () => findProgram('gh'), spawn, run, name });
  attachCloneEnv(session, (asker) => gitOwner.cloneGitEnv(asker, book, helper));
  // An unattended run's end (BLG-1541): its work committed on its branch as its owner, a draft pull request when asked, its notes read.
  const inTree = (cwd: string, file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => execFile(file, [...args], { cwd, env: { ...process.env, ...env }, timeout: 60_000, windowsHide: true }, (err, stdout) => resolve({ code: err ? 1 : 0, out: String(stdout).trim() })));
  const finish = (channel: string): FinishPort => {
    const env = runs.gitEnv(channel) ?? {};
    return {
      commit: async (cwd, message) => {
        if (!(await inTree(cwd, 'git', ['status', '--porcelain'], env)).out) return undefined;
        await inTree(cwd, 'git', ['add', '-A'], env);
        if ((await inTree(cwd, 'git', ['commit', '-m', message], env)).code !== 0) return undefined;
        return (await inTree(cwd, 'git', ['rev-parse', 'HEAD'], env)).out || undefined;
      },
      draftPr: async (cwd, title, body) => {
        const gh = await findProgram('gh');
        if (!gh || (await inTree(cwd, 'git', ['push', '-u', 'origin', 'HEAD'], env)).code !== 0) return undefined;
        const made = await inTree(cwd, gh, ['pr', 'create', '--draft', '--title', title, '--body', body], env);
        return made.code === 0 ? made.out.split('\n').find((l) => /^https:\/\//.test(l)) : undefined;
      },
      notes: (cwd) => {
        try {
          return readFileSync(path.join(cwd, NOTES_FILE), 'utf8');
        } catch {
          return undefined;
        }
      },
    };
  };
  const { ProjectEnv } = await import('./project-env.js');
  const projectEnv = new ProjectEnv(dir);
  const runs: FactoryRuns = new FactoryRuns({
    projectEnv: (projectId) => projectEnv.envFor(projectId),
    store: session.store,
    subscriptions: session.subscriptions,
    host: session.host,
    dir,
    name,
    command: (runtime, env) => signInCommand(runtime, env),
    spawn,
    git: { book, helper, github },
    finish,
    ownSignIn: await (await import('./own-sign-ins.js')).cliOwnSignIn(),
    isAdmin: (peer) => memberPolicyOf(session)?.admins().includes(peer) ?? false,
    ...(session.workspaces ? { workspaces: session.workspaces } : {}),
  })
    .attach()
    .watch(systemPressure());
  // Health every few minutes, and cleanup and the backup once a day (BLG-1542).
  const notify = (text: string, level: 'ok' | 'warn' | 'bad'): void => session.store.dispatch({ type: 'system', channel: 'room', text: `${name()}: ${text}`, level: level === 'ok' ? 'info' : 'warn' });
  const health = new FactoryHealth(upkeepParts.healthPorts(runs, home, notify), () => ({ minFreeBytes: runs.upkeep().minFreeGb * 1024 ** 3 }));
  runs.attachHealth(health.watch());
  // Automatic updates, when an admin turned them on: only when nothing runs (BLG-1574).
  const { FactoryAutoUpdate } = await import('./auto-update.js');
  const { updateRunner } = await import('../machines/versions.js');
  const update = updateRunner();
  new FactoryAutoUpdate({
    enabled: () => runs.upkeep().autoUpdate,
    running: () => runs.queue?.runs().running.length ?? 0,
    hold: (why) => runs.queue?.hold({ kind: 'update' }, why),
    ...(update ? { run: update } : {}),
    notify: (text) => notify(text, 'warn'),
  }).watch();
  // Usage in money, as runs report it: counted against today's limit on the factory's keys (BLG-1574).
  const costs = new Map<string, number>();
  session.store.subscribe(() => {
    for (const w of session.store.getState().projects.flatMap((p) => p.workspaces)) {
      const cost = w.usage?.cost ?? 0;
      const was = costs.get(w.id);
      costs.set(w.id, cost);
      if (was !== undefined && cost > was) runs.usage(`ws:${w.id}`, cost - was);
    }
  });
  // Set it up from afar (BLG-1557): tools of the fixed list, projects by URL, variables by name.
  const { FactorySetupHere } = await import('./setup-here.js');
  const { readyingOf } = await import('../machines/ready.js');
  const { currentAsker: asker } = await import('../core/client-context.js');
  runs.attachSetup(
    new FactorySetupHere({
      dir,
      // An install can take minutes (Docker): up to a quarter of an hour.
      sh: (command) => new Promise((resolve) => execFile('sh', ['-c', command], { cwd: home, timeout: 15 * 60_000, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: `${String(stdout)}${String(stderr)}` }))),
      projects: () => session.store.getState().projects.map((p) => ({ id: p.id, name: p.name, variables: projectEnv.names(p.id) })),
      setVariable: (projectId, key, value) => projectEnv.set(projectId, key, value),
      importEnv: (projectId, text) => projectEnv.importText(projectId, text),
      ready: { start: (origin, by) => readyingOf(session as never, name).start(origin, undefined, undefined, by), status: (id) => readyingOf(session as never, name).status(id) as never },
      runners: () => runs.runnerList(),
      signIns: () => runs.signInReadings(),
      who: () => {
        const by = asker();
        return by?.kind === 'member' ? { peer: by.id, name: by.name } : { name: `${name()}’s own terminal` };
      },
    }),
  );
  upkeepParts.startDailyUpkeep(runs, { home, dir, notify, ...(session.workspaces ? { workspaces: session.workspaces } : {}), store: session.store, inTree });
  attachFactoryExtension(session, runs);
  return runs;
}

/** Each member's row with how much of their work runs and waits in the queue now. */
const withCounts = (members: FactoryView['members'], by: Readonly<Record<string, { readonly running: number; readonly queued: number }>>): FactoryView['members'] =>
  members.map((m) => ({ ...m, running: by[m.peerId]?.running ?? 0, queued: by[m.peerId]?.queued ?? 0 }));
