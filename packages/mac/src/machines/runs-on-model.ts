// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { MachineView } from '../../../../src/machines/machines.js';
import { placeNewWork } from '../../../../src/machines/placement.js';
import { OTHER_VERSION, statusLine, whyNot } from '../../../../src/machines/words.js';
import type { NewPick } from '../../../../src/ui/submit.js';
import type { FactoryView } from '../../../../src/shared/factory.js';
import { factoryLine } from '../factory/join/factory-words.js';

// The words themselves are the engine's (the phone's Runs on sheet says the same, BLG-810).
export { runtimeWords, statusLine, whyNot } from '../../../../src/machines/words.js';

/**
 * Runs on (BLG-786): where new work goes, picked beside the mode and model wherever work is made
 * (the chat's box, a project's home, New Plan, New Sentinel). This Mac, one of your computers, or
 * Best Available. A computer that can't take the work says why on its row and can't be picked.
 * Screens say computer, never machine, host or client. Pure, so it's tested without a window.
 */

/** `here`, `best`, or a computer's id: the same values as Settings' Run New Work On. */
export type RunsOn = string;

export const HERE = 'here';
export const BEST = 'best';

export interface RunsOnRow {
  readonly value: RunsOn;
  readonly label: string;
  /** One plain line: what it has free, or why it can't take the work. */
  readonly line: string;
  /** It can't take the work now (the line says why). */
  readonly disabled: boolean;
  /** The computer itself, for its mark (none: This Mac or Best Available). */
  readonly machine?: MachineView;
  /** It is a factory you're in (BLG-1530): listed under Factory, after your computers. */
  readonly factory?: boolean;
}

/** What Runs on knows of a factory: which computer it is, its name, and its line. */
export type RunsOnFactory = Pick<FactoryView, 'id' | 'name' | 'kind' | 'members' | 'queue' | 'online' | 'limits'>;

/** The id a factory's computer goes by (its pane dials it): the start of the factory's own key. */
export const factoryMachineId = (f: Pick<FactoryView, 'id'>): string => f.id.slice(0, 16);

/** A factory you're in as a computer Runs on can name: online as the factory says, nothing else known. */
export function factoryMachine(f: Pick<FactoryView, 'id' | 'name' | 'online'>): MachineView {
  return { id: factoryMachineId(f), name: f.name, platform: 'linux', pairedAt: 0, status: f.online ? 'online' : 'offline', skew: 'same' };
}

/**
 * Your computers and the factories you're in (BLG-1530), for Runs on. machines.list leaves factories
 * out (a member's factory is never one of their computers), so each one not already listed joins
 * here: without this, a member with no computer of their own never sees Runs on, nor the factory in it.
 */
export function withFactories(machines: readonly MachineView[], factories: readonly Pick<FactoryView, 'id' | 'name' | 'online'>[]): readonly MachineView[] {
  const extra = factories.filter((f) => !machines.some((m) => f.id.startsWith(m.id))).map(factoryMachine);
  return extra.length ? [...machines, ...extra] : machines;
}

/** Best Available's line: what it does, and which computer it would pick now and why. */
export function bestLine(machines: readonly MachineView[], hereName: string, runtime = 'claude', factories: readonly RunsOnFactory[] = []): string {
  const p = placeNewWork(BEST, machines, { name: hereName }, { runtime, factories });
  return `Picks the computer with the most room. ${p.why}`;
}

/**
 * It doesn't answer now: asleep, off, or its network went (BLG-1325). It can still be picked: sending
 * there reaches it first, and says plainly if it still doesn't answer.
 */
export const asleep = (m: Pick<MachineView, 'status'>): boolean => m.status !== 'online';

/** A sleeping computer's line in a started worktree's Runs on (BLG-1431). */
export const ASLEEP_LINE = 'Asleep · woken when you send';
/** A sleeping computer in Move To ▸ (BLG-1447): picking it wakes it, then moves the work there. */
export const ASLEEP_MOVE_LINE = 'Asleep · woken when you move it';

/**
 * Where a started worktree can switch to (BLG-1431): each of your computers but the one it's on.
 * One that went offline is `asleep` (Send wakes it first, as new work does); one on another
 * version is `held` with the version words, shown but not pickable. One not reached yet is tried as
 * before, without waking.
 */
export interface SwitchPlace {
  readonly machine: MachineView;
  readonly asleep: boolean;
  /** Why it can't be picked (none: it can). */
  readonly held?: string;
}

export function switchPlaces(machines: readonly MachineView[], from?: string): SwitchPlace[] {
  return machines
    .filter((m) => m.id !== from)
    .map((m) => (m.readOnly ? { machine: m, asleep: false, held: OTHER_VERSION } : { machine: m, asleep: m.status === 'offline' }));
}

/** The menu's rows: This Mac, each computer, each factory you're in (BLG-1530), Best Available. */
export function runsOnRows(machines: readonly MachineView[], runtime: string, hereName: string, now = Date.now(), factories: readonly RunsOnFactory[] = []): RunsOnRow[] {
  const factoryOf = (m: MachineView): RunsOnFactory | undefined => factories.find((f) => f.id.startsWith(m.id));
  const row = (m: MachineView): RunsOnRow => {
    const factory = factoryOf(m);
    const label = factory?.name ?? m.name;
    // A factory runs with what you pick there (Runs With), not this computer's agents: only offline holds it.
    if (factory) return { value: m.id, label, line: factoryLine(factory), disabled: !factory.online, machine: m, factory: true };
    const why = whyNot(m, runtime, now);
    if (why && asleep(m)) return { value: m.id, label, line: `${why} · reached when you send`, disabled: false, machine: m };
    return { value: m.id, label, line: why ?? statusLine(m), disabled: Boolean(why), machine: m };
  };
  return [
    { value: HERE, label: hereName, line: 'The computer in front of you', disabled: false },
    ...machines.filter((m) => !factoryOf(m)).map(row),
    ...machines.filter((m) => factoryOf(m)).map(row),
    { value: BEST, label: 'Best Available', line: bestLine(machines, hereName, runtime, factories), disabled: false },
  ];
}

/** What the chip says after "Runs on": This Mac, the computer's name, or Best Available. */
export function runsOnName(value: RunsOn, machines: readonly MachineView[], hereName: string): string {
  if (value === BEST) return 'Best Available';
  if (value === HERE) return hereName;
  return machines.find((m) => m.id === value)?.name ?? hereName;
}

/**
 * Where a project's new work starts: the last pick there, else Settings' Run New Work On. A
 * computer that's gone from your devices is this Mac again.
 */
export function startingPick(remembered: RunsOn | undefined, runOn: RunsOn, machines: readonly MachineView[]): RunsOn {
  const pick = remembered ?? runOn;
  if (pick === HERE || pick === BEST) return pick;
  return machines.some((m) => m.id === pick) ? pick : HERE;
}

/** The last picks, by project (`mac`: work that isn't in a project), the newest kept. */
export const REMEMBERED_PICKS = 50;

export function rememberPick(picks: Readonly<Record<string, RunsOn>>, project: string, value: RunsOn): Record<string, RunsOn> {
  const { [project]: _old, ...rest } = picks;
  const entries = Object.entries(rest);
  const kept = entries.length >= REMEMBERED_PICKS ? entries.slice(entries.length - REMEMBERED_PICKS + 1) : entries;
  return { ...Object.fromEntries(kept), [project]: value };
}

/**
 * Why work for the computer Runs on names doesn't start (BLG-841; none: it can go): that computer
 * can't take it now (it's never made here instead), or a folder chat's folder is on this Mac.
 */
export function holdReason(route: { readonly where: 'here' } | { readonly where: 'computer'; readonly machine: Pick<MachineView, 'name'> }, picked: RunsOn, machines: readonly MachineView[], runtime: string, hereName: string, folder?: string, now = Date.now()): string | undefined {
  const named = machines.find((m) => m.id === picked);
  if (route.where === 'here' && named) return `${named.name} can’t take it now (${whyNot(named, runtime, now) ?? 'not ready'}). Nothing was started: pick another computer in Runs on, or wait for it.`;
  if (route.where === 'computer' && folder) return `That folder is on ${hereName}, so ${route.machine.name} can’t use it. Open ${route.machine.name}’s page to start a chat in one of its folders, or pick ${hereName} in Runs on.`;
  return undefined;
}

/**
 * The computer Runs on names, when sending there should reach it first (BLG-1325): it didn't answer
 * lately (asleep, off, its network gone), so the work isn't refused but waits on "Reaching …" while
 * your app tries it again. None: it goes, or is held, as holdReason says. A folder of this Mac never
 * goes to another computer, awake or not.
 */
export function reachFirst(route: { readonly where: 'here' | 'computer' }, picked: RunsOn, machines: readonly MachineView[], folder?: string): MachineView | undefined {
  if (route.where !== 'here' || folder) return undefined;
  const named = machines.find((m) => m.id === picked);
  return named && asleep(named) ? named : undefined;
}

/** What a new chat's page picked for it, carried to the computer it starts on: its agent, model, effort and Plan mode. */
export type ChatStart = NewPick & { readonly plan?: boolean };

/**
 * The `workspaces.startChat` call for a new chat on another computer (#686): the agent, model,
 * effort and Plan mode picked on its page go along, so it starts there as it would here. Nothing
 * picked: the same call as before, which a computer on an older Beluga takes too.
 */
export function chatStartArgs(space: string, text: string, pick: ChatStart = {}): [string, string] | [string, string, null, ChatStart] {
  const opts: ChatStart = { ...(pick.agent ? { agent: pick.agent } : {}), ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}), ...(pick.plan ? { plan: true } : {}), ...(pick.tasks ? { tasks: true } : {}), ...(pick.runsWith ? { runsWith: pick.runsWith } : {}) };
  return Object.keys(opts).length ? [space, text, null, opts] : [space, text];
}
