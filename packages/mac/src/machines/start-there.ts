import { useSyncExternalStore } from 'react';
import type { View } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { PlasticReady, ReadyRun } from '@beluga/machines/ready-model.js';
import { readyLine } from '@beluga/machines/ready-model.js';
import { type Route, projectThere, routeWork } from '@beluga/machines/route.js';
import { toast, type UiStore, useBeluga } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { runsOnFor } from '../chat/RunsOn.js';
import { runtimeIn } from '../chat/my-agent.js';
import { carryImages } from './carry-images.js';
import { ensureMachine, machineClientOf } from './pane-clients.js';
import { onMachine, paneOf, sameView } from './pane-model.js';
import { currentMachines, refreshMachines } from './use-machines.js';
import { type ChatStart, chatStartArgs, holdReason, reachFirst, whyNot, withFactories } from './runs-on-model.js';
import { noteStarted } from './started.js';
import { type Starting, failStart, hideStart, newStartId, patchStart, putStart, removeStart, startOf, startsNow, subscribeStarts } from './starts.js';
import type { FactoryView, RunsWith } from '@beluga/shared/factory.js';
import { currentFactories } from '../factory/join/factories.js';
import { runsWithFor } from '../factory/item/runs-with-pick.js';

/**
 * Start the work on that computer (BLG-788): Runs on picked one of your computers, so the new
 * worktree, chat, plan or sentinel is made there, in the same project: found by its git origin (or
 * name), or made ready there first (folder, clone, tools, setup, each step shown), then made with
 * that computer's client and opened at once in the pane, tagged with its computer.
 */

export type WorkToStart =
  | { readonly kind: 'worktree'; readonly text: string; readonly opts: Record<string, unknown> }
  /** `pick`: what its page picked (agent, model, effort, Plan mode), so it starts there as it would here. */
  | { readonly kind: 'chat'; readonly text: string; readonly pick?: ChatStart }
  | { readonly kind: 'plan'; readonly input: { readonly goal: string } & Record<string, unknown> }
  /** `ask`: words its Claude fills it in from (Describe It); `then`: a recipe's second one, run after it. */
  | { readonly kind: 'sentinel'; readonly draft: Record<string, unknown>; readonly ask?: string; readonly then?: { readonly draft: Record<string, unknown>; readonly on: string }; readonly runsWith?: RunsWith };

export type { Starting } from './starts.js';

/** What's starting on a computer now, while the window shows it (Main draws its page instead). */
export function useStarting(view: View): Starting | undefined {
  const list = useSyncExternalStore(subscribeStarts, startsNow);
  const s = list.find((x) => x.shown);
  // Going elsewhere: it goes on by itself, in its sidebar row, and says when it's done.
  if (s && !sameView(s.from, view)) {
    queueMicrotask(() => startOf(s.id) === s && hideStart(s.id));
    return undefined;
  }
  return s;
}

/** Every start on its way (or failed and kept), for the sidebar's rows. */
export const useStarts = (): readonly Starting[] => useSyncExternalStore(subscribeStarts, startsNow);

/** Let a start go, with its messages (you chose to: Discard). */
export const dismissStarting = (id: string): void => removeStart(id);

export interface StartDeps {
  readonly home: SocketClient;
  readonly windowUi: UiStore;
  /** Show a page the way the window does. */
  readonly go: (view: View) => void;
  /** Made from a computer's own page: it's that computer's work already (its client makes it). */
  readonly machine?: string;
}

/**
 * Where work in `project` (this Mac's id) goes now: Runs on's last pick there, else Run New Work
 * On. On a computer's own page (`inMachine`) the work is that computer's already: here.
 */
/** Your computers and the factories you're in, as Runs on lists them (a member's factory isn't one of their computers). */
const runsOnMachines = (): readonly MachineView[] => withFactories(currentMachines(), currentFactories());

export function routeFor(home: SocketClient, project: { readonly id?: string; readonly name: string; readonly origin?: string } | undefined, runtime: string): Route {
  const machines = runsOnMachines();
  if (!machines.length) return { where: 'here' };
  const runsOn = runsOnFor(project?.id, home.store.getState().prefs.runOn, machines);
  return routeWork({ runsOn, machines, hereName: upFirst(thisComputer()), runtime, factories: currentFactories(), ...(project ? { project: { name: project.name, ...(project.origin ? { origin: project.origin } : {}) } } : {}) });
}

const CONNECT_MS = 20_000;
const POLL_MS = 700;
/** How long getting a project ready rides over a link that drops (a computer's Wi-Fi blinking) before it says so. */
const READY_LOST_MS = 60_000;
/** Reaching a computer that looked asleep: this many tries (each up to the daemon's own wait), this far apart. */
const REACH_TRIES = 3;
const REACH_GAP_MS = 3_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Words for a computer that still doesn't answer: what it may be, and what to do. */
/** A computer that didn't answer, with how to let Beluga wake it next time on its own system (BLG-1426). */
export const noAnswer = (name: string, platform?: MachineView['platform']): string =>
  `${name} didn’t answer. It may be asleep, turned off or offline: wake it (or check its network), then Try Again.${platform === 'windows' ? ' To let Beluga wake it, allow its network adapter to wake the PC (Device Manager › Power Management).' : platform === 'macos' ? ' To let Beluga wake it, turn on Wake for network access on it.' : ''}`;

/**
 * The computer's client, dialled again while it fails (a pane link that couldn't open tries anew:
 * ensureMachine does nothing while one is open or opening).
 */
export async function clientOf(machine: MachineView, d: Pick<StartDeps, 'home' | 'windowUi'>): Promise<SocketClient> {
  const until = Date.now() + CONNECT_MS;
  for (;;) {
    ensureMachine(machine.id, d.home, d.windowUi);
    const c = machineClientOf(machine.id);
    if (c) return c;
    if (Date.now() > until) throw new Error(noAnswer(machine.name, machine.platform));
    await sleep(150);
  }
}

/**
 * A computer that looked asleep or offline, reached now (BLG-1325): your Mac asks it again a few
 * times, and once it answers, checks it can run `runtime` (what it said before it slept may be old).
 * → it as it is now.
 */
export async function reachNow(home: SocketClient, machine: MachineView, runtime: string): Promise<MachineView> {
  for (let i = 0; i < REACH_TRIES; i++) {
    const now = (await home.call('machines.reach', machine.id).catch(() => null)) as MachineView | null;
    if (now?.status === 'online') {
      refreshMachines(home);
      const why = whyNot(now, runtime);
      if (why) throw new Error(`${now.name} answered, but can’t take it: ${why}.`);
      return now;
    }
    if (i < REACH_TRIES - 1) await sleep(REACH_GAP_MS);
  }
  throw new Error(noAnswer(machine.name, machine.platform));
}

/** The project's id on that computer: there already, or made ready there (each step shown). */
async function projectOn(id: string, client: SocketClient, machine: MachineView, project: { readonly id: string; readonly name: string }, d: StartDeps): Promise<string> {
  const origin = ((await d.home.call('projects.origin', project.id).catch(() => null)) as string | null) ?? undefined;
  const plastic = origin?.startsWith('plastic:') ? await plasticReady(d.home, project.id) : undefined;
  return projectReadyOn(client, machine, { name: project.name, ...(origin ? { origin } : {}), ...(plastic ? { plastic } : {}) }, (run) => patchStart(id, { phase: 'ready', run, client }));
}

/** A Plastic project's branch here, and whether its tasks leave the art out: the other computer's workspace is made the same. */
export async function plasticReady(home: SocketClient, projectId: string): Promise<PlasticReady | undefined> {
  const p = home.store.getState().projects.find((x) => x.id === projectId);
  if (!p?.base) return undefined;
  const choice = (await home.call('projects.copyChoice', projectId).catch(() => null)) as { use?: string } | null;
  return { branch: p.base, ...(choice?.use === 'lean' ? { codeOnly: true } : {}) };
}

/**
 * A project (by its git origin, else its name) on a computer: there already, or got ready there
 * from its origin, each step of that run told to `onRun` → its id there. Move To uses it too (BLG-806).
 */
export async function projectReadyOn(client: SocketClient, machine: MachineView, project: { readonly name: string; readonly origin?: string; readonly plastic?: PlasticReady }, onRun?: (run: ReadyRun) => void): Promise<string> {
  const { origin } = project;
  // There already: the project with the same origin (as the computer reports its projects), else the same name.
  const named = projectThere(machine, project) ?? project.name;
  const known = client.store.getState().projects.find((p) => p.name === named && p.root);
  if (known) return known.id;
  // Not there: the computer gets it ready from its origin.
  if (!origin) throw new Error(`${project.name} has no git origin here to get it from, so ${machine.name} can’t get it`);
  let run = (await client.call('machines.ready.start', origin, project.name, ...(project.plastic ? [project.plastic] : []))) as ReadyRun;
  onRun?.(run);
  let heard = Date.now();
  while (run.state !== 'done') {
    if (run.state === 'failed') throw new Error(readyLine(run));
    await sleep(POLL_MS);
    // A link that drops a moment (undefined) is asked again; a run the computer doesn't know any more (null) is over.
    const next = (await client.call('machines.ready.status', run.id).catch(() => undefined)) as ReadyRun | null | undefined;
    if (next === null) throw new Error(`${machine.name} stopped getting ${project.name} ready`);
    if (next === undefined) {
      if (Date.now() - heard > READY_LOST_MS) throw new Error(`${machine.name} stopped answering while getting ${project.name} ready. ${noAnswer(machine.name)}`);
      continue;
    }
    heard = Date.now();
    run = next;
    onRun?.(run);
  }
  if (!run.projectId) throw new Error(`${machine.name} got ${project.name} ready, but it isn’t listed there`);
  return run.projectId;
}

/** The factory a computer is, if it is one. */
const factoryOf = (machine: string): FactoryView | undefined => currentFactories().find((f) => f.id.startsWith(machine));

/** On a factory (BLG-1572): the work goes with your Runs With pick there, kept on the factory. */
export function withRunsWith(what: WorkToStart, factory: Parameters<typeof runsWithFor>[0] | undefined): WorkToStart {
  const runsWith = factory ? runsWithFor(factory) : undefined;
  if (!runsWith) return what;
  switch (what.kind) {
    case 'worktree':
      return { ...what, opts: { ...what.opts, runsWith } };
    case 'chat':
      return { ...what, pick: { ...what.pick, runsWith } };
    case 'plan':
      return { ...what, input: { ...what.input, runsWith } };
    case 'sentinel':
      return { ...what, runsWith };
  }
}

/** Make it with the computer's client → its page there. Pictures pasted on this Mac go there first (carry-images.ts). */
async function make(home: SocketClient, client: SocketClient, projectId: string | undefined, what: WorkToStart): Promise<View> {
  switch (what.kind) {
    case 'worktree': {
      const text = await carryImages(home, client, what.text);
      const id = (await client.call('workspaces.startWorktree', projectId!, text, what.opts as never)) as string | undefined;
      if (!id) throw new Error('The worktree wasn’t made there');
      return { kind: 'workspace', id, tab: 'chat' };
    }
    case 'chat': {
      // In the project there, or (none) in the computer's own chats, outside any project.
      const space = projectId ?? 'chats';
      const before = new Set(client.store.getState().projects.flatMap((p) => p.workspaces.map((w) => w.id)));
      const text = await carryImages(home, client, what.text);
      const [, , , opts] = chatStartArgs(space, text, what.pick);
      await (opts ? client.call('workspaces.startChat', space, text, null, opts) : client.call('workspaces.startChat', space, text));
      // The computer shows its new chat on the screen that asked; else the chat that wasn't there before.
      const shown = client.store.getState().view;
      if (shown.kind === 'workspace' && !before.has(shown.id)) return shown;
      const made = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.kind === 'chat' && !before.has(w.id));
      if (made) return { kind: 'workspace', id: made.id, tab: 'chat' };
      return projectId ? { kind: 'project', id: projectId } : { kind: 'assistant' };
    }
    case 'plan': {
      // None: no project there either (or it makes a new one, when that's what was picked).
      const plan = (await client.call('plans.create', { ...what.input, ...(projectId ? { projectId } : {}) } as never)) as { id: string };
      return { kind: 'plan', id: plan.id };
    }
    case 'sentinel': {
      const draft = { ...what.draft, projectId: projectId ?? null } as never;
      const made = (await (what.runsWith ? client.call('sentinel.create', draft, what.runsWith) : client.call('sentinel.create', draft))) as { id: string } | undefined;
      if (!made?.id) throw new Error('The sentinel wasn’t made there');
      if (what.then) await client.call('sentinel.create', { ...what.then.draft, projectId: projectId ?? null, trigger: { kind: 'after', sentinelId: made.id, on: what.then.on } } as never);
      if (what.ask) void client.call('sentinel.ask', made.id, what.ask).catch(() => undefined);
      return { kind: 'sentinel_page', id: made.id };
    }
  }
}

/** How a start goes: the work's runtime, and whether to reach the computer first (it looked asleep). */
export interface StartHow {
  readonly runtime: string;
  readonly reach?: boolean;
  /** Messages already waiting for it (a Try Again keeps them). */
  readonly queued?: readonly string[];
  /** The start it tries again (its row and page stay the same one). */
  readonly id?: string;
}

/** Messages you added while it got there, sent to its chat in order (one that fails says so). */
async function sendQueued(client: SocketClient, home: SocketClient, page: View, queued: readonly string[]): Promise<void> {
  if (page.kind !== 'workspace') {
    // It made something without a chat (a plan): say what didn't go, never drop it quietly (BLG-1426).
    if (queued.length) toast(home, `${queued.length === 1 ? 'A waiting message wasn’t' : `${queued.length} waiting messages weren’t`} sent: it has no chat to take them`, 'warn');
    return;
  }
  for (const text of queued) {
    try {
      await client.call('session.submit', await carryImages(home, client, text), { channel: `ws:${page.id}` });
    } catch (err) {
      toast(home, `Couldn’t send a waiting message: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
  }
}

/**
 * Start `what` on `machine`, in this Mac's `project` (none: work outside a project). Shows its page
 * while it gets there; opens what it made there at once (or, if you went elsewhere, says so). A
 * failure keeps the page with Try Again, which reaches the computer first.
 */
export async function startThere(d: StartDeps, machine: MachineView, project: { readonly id: string; readonly name: string } | undefined, what: WorkToStart, how?: StartHow): Promise<boolean> {
  const words = what.kind === 'worktree' ? 'a worktree' : what.kind === 'chat' ? 'a chat' : what.kind === 'plan' ? 'a plan' : 'a sentinel';
  const id = how?.id ?? newStartId();
  // Try Again keeps what you added meanwhile (read when it's clicked), and its place.
  const retry = how ? () => void startThere(d, machine, project, what, { ...how, id, reach: true, queued: startOf(id)?.queued ?? [] }) : undefined;
  const first = what.kind === 'worktree' || what.kind === 'chat' ? what.text : undefined;
  // A Try Again from its row, while you're elsewhere, stays in its row.
  const shown = startOf(id)?.shown ?? true;
  putStart({ id, machine, kind: what.kind, what: project ? `${words} in ${project.name}` : words, ...(project ? { project: project.name } : {}), phase: 'connecting', shown, from: d.home.store.getState().view, queued: how?.queued ?? [], ...(first ? { first } : {}), ...(retry ? { retry } : {}) });
  try {
    if (how?.reach) machine = await reachNow(d.home, machine, how.runtime);
    const client = await clientOf(machine, d);
    patchStart(id, { client });
    const projectId = project ? await projectOn(id, client, machine, project, d) : undefined;
    patchStart(id, { phase: 'starting' });
    const page = await make(d.home, client, projectId, withRunsWith(what, factoryOf(machine.id)));
    if (page.kind === 'workspace') noteStarted(machine.id, `ws:${page.id}`);
    const now = startOf(id);
    const queued = now?.queued ?? [];
    removeStart(id);
    void sendQueued(client, d.home, page, queued);
    if (now?.shown || paneOf(d.home.store.getState().view).machine === machine.id) d.go(onMachine(machine.id, page));
    else toast(d.home, `${upFirst(words)} started on ${machine.name}`, 'success');
    return true;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    // Kept, page or not (BLG-1435): your first and waiting messages stay, with Try Again, in its row.
    failStart(id, error);
    if (!startOf(id)?.shown) toast(d.home, `Couldn’t start ${words} on ${machine.name}. Your messages are kept in its row.`, 'error');
    return false;
  }
}

/** What a view that makes work needs to send it to a computer. */
export function useStartDeps(): StartDeps {
  const { home, ui, machine } = useBeluga();
  const actions = useActions();
  return { home, windowUi: ui.windowStore, go: (view) => actions.run({ type: 'view', view }), ...(machine ? { machine } : {}) };
}

/** Sent to a computer; held (the chip names a computer that can't take it now: nothing starts, the words stay); or here. */
export type Sent = 'sent' | 'held' | 'here';

/**
 * Where Runs on sends work in this Mac's `projectId` ('chats' or none: outside a project, `folder`:
 * a folder chat's folder on this Mac): started there ('sent'); held when the chip names a computer
 * that can't take it, said in words and nothing started ('held'); or made here by the caller ('here').
 * `ownRuntime`: the runtime the work itself picked; none: the project's agent, else yours (BLG-1325).
 */
export function sendToComputer(d: StartDeps, projectId: string | undefined, ownRuntime: string | undefined, what: WorkToStart, folder?: string): Sent {
  if (d.machine) return 'here';
  const project = projectId && projectId !== 'chats' ? d.home.store.getState().projects.find((p) => p.id === projectId) : undefined;
  const runtime = ownRuntime ?? runtimeIn(d.home.store.getState().prefs, project?.name);
  const machines = runsOnMachines();
  const route = routeFor(d.home, project ? { id: project.id, name: project.name } : undefined, runtime);
  const picked = runsOnFor(project?.id, d.home.store.getState().prefs.runOn, machines);
  const where = project ? { id: project.id, name: project.name } : undefined;
  // It looked asleep or offline (BLG-1325): reach it first, on the starting page, instead of refusing.
  // Never a factory: it isn't one of your computers to wake, and an offline one is held below instead.
  const sleeping = factoryOf(picked) ? undefined : reachFirst(route, picked, machines, folder);
  if (sleeping) {
    void startThere(d, sleeping, where, what, { runtime, reach: true });
    return 'sent';
  }
  const why = holdReason(route, picked, machines, runtime, upFirst(thisComputer()), folder);
  if (why) {
    toast(d.home, why, 'warn');
    return 'held';
  }
  if (route.where === 'here') {
    if (route.why) toast(d.home, route.why, 'info');
    return 'here';
  }
  void startThere(d, route.machine, where, what, { runtime });
  return 'sent';
}
