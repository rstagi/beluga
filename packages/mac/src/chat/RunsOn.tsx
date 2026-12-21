import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { type NativeRow, nativeDropdown } from '../lib/native-menu.js';
import { FitContent } from '../components/SpecMenu.js';
import { useMemo, useState, useSyncExternalStore } from 'react';
import type { MachineView } from '@beluga/machines/machines.js';
import { Icon } from '../components/Icon.js';
import { Tip, cx } from '../components/ui.js';
import m from '../components/SpecMenu.module.css';
import { useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { MachineMark, placeMark } from '../machines/MachineMark.js';
import { HereMark } from '../machines/HereMark.js';
import { BEST, HERE, type RunsOn, rememberPick, runsOnName, runsOnRows, startingPick, withFactories } from '../machines/runs-on-model.js';
import { useMachines } from '../machines/use-machines.js';
import { useFactories } from '../factory/join/factories.js';
import s from './composer.module.css';
import r from './runs-on.module.css';
import { type DraftPick, ModelPicker, runtimeIn } from './ModelPicker.js';
import { useFactoryHere } from '../factory/item/use-factory-item.js';

/**
 * Where new work goes (BLG-786), as [icon] [name] beside the mode and model wherever work is made:
 * the device alone, its kind's icon and its name (BLG-1441: "Runs on" is only the menu's heading and
 * what a screen reader says). It starts from Settings' Run New Work On and remembers the last pick per project. Only
 * when you have a computer paired or are in a factory: without either, nothing here shows and nothing changes.
 */

const KEY = 'beluga.runsOn.v1';
let picks: Readonly<Record<string, RunsOn>> = read();
const listeners = new Set<() => void>();

function read(): Record<string, RunsOn> {
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

function pick(project: string, value: RunsOn): void {
  picks = rememberPick(picks, project, value);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(picks));
  } catch {
    // Not kept past this window (private storage): the pick still holds while it's open.
  }
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The project a pick is kept under: work outside a project (Your Mac's, New Sentinel's) is `mac`. */
const projectKey = (project: string | undefined): string => project || 'mac';

/** Where new work in `project` runs now: its last pick, else Run New Work On (src/ui/submit.ts reads it through BLG-788). */
export function runsOnFor(project: string | undefined, runOn: RunsOn, machines: readonly MachineView[]): RunsOn {
  return startingPick(picks[projectKey(project)], runOn, machines);
}

/** Your computers and the factories you're in (BLG-1530): a member's factory is never one of their computers. */
function useRunsOnMachines(): readonly MachineView[] {
  const { home } = useBeluga();
  const own = useMachines(home);
  const factories = useFactories();
  return useMemo(() => withFactories(own, factories), [own, factories]);
}

/** The pick for `project`, and how to change it. */
export function useRunsOn(project: string | undefined): { readonly value: RunsOn; readonly set: (v: RunsOn) => void; readonly machines: readonly MachineView[] } {
  const { home } = useBeluga();
  const machines = useRunsOnMachines();
  const runOn = useSyncExternalStore(home.store.subscribe, () => home.store.getState().prefs.runOn);
  const remembered = useSyncExternalStore(subscribe, () => picks[projectKey(project)]);
  return { value: startingPick(remembered, runOn, machines), set: (v) => pick(projectKey(project), v), machines };
}

/** A computer's mark, This Mac's by its kind (BLG-1441), a factory's, or Best Available's gauge. */
function Mark({ value, machines, size = 12 }: { value: RunsOn; machines: readonly MachineView[]; size?: number }) {
  const factories = useFactories();
  if (value !== HERE && value !== BEST && factories.some((f) => f.id.startsWith(value))) return <Icon name="factory" size={size} />;
  const machine = machines.find((x) => x.id === value);
  if (machine) return <MachineMark machine={machine} size={size} />;
  return value === BEST ? <Icon name="gauge" size={size} /> : <HereMark size={size} />;
}

/**
 * The picker: "[icon] build-box" (Runs on is its menu's heading and its name, never words on the chip). On a computer's own page
 * (BLG-784) new work there runs there: the label instead.
 */
export function RunsOnPicker({ project, runtime, folder, bare = false }: { project?: string; runtime?: string; /** A folder chat's folder, on this Mac (BLG-841). */ folder?: string; bare?: boolean }) {
  const machine = useMachine();
  const { value, set, machines } = useRunsOn(project);
  // The work's own agent: the draft's pick, else the project's, else yours (BLG-1325).
  const agentRuntime = useApp((st) => runtime ?? runtimeIn(st.prefs, project ? st.projects.find((p) => p.id === project)?.name : undefined));
  // Factories you're in (BLG-1530): their own section, after your computers.
  const factories = useFactories();
  if (!machines.length) return null;
  if (machine) return <RunsOnLabel />;
  const here = upFirst(thisComputer());
  const rows = runsOnRows(machines, agentRuntime, here, Date.now(), factories);
  const firstFactory = rows.find((row) => row.factory)?.value;
  const name = runsOnName(value, machines, here);
  // The computer it names can't take it now, or the folder is this Mac's: said on the chip, and sending waits (BLG-841).
  const picked = machines.find((x) => x.id === value);
  const why = picked ? (rows.find((row) => row.value === value)?.disabled ? rows.find((row) => row.value === value)!.line : folder ? `this folder is on ${here}` : undefined) : undefined;
  // The Mac's own menu in the app (lib/native-menu.ts): "Runs on" as its section, each computer's
  // mark, and what it can do now as the line under it.
  const nativeRows = (): NativeRow[] =>
    rows.map((row, i) => ({
      label: row.label,
      hint: row.line,
      ...(row.machine || row.value === HERE ? { mark: placeMark(row.machine) } : { icon: 'gauge' as const }),
      ...(row.disabled ? { disabled: true } : {}),
      ...(row.value === value ? { checked: true } : {}),
      ...(i === 0 ? { header: 'Runs on' } : row.value === firstFactory ? { header: 'Factory' } : {}),
      onSelect: () => set(row.value),
    }));
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild {...nativeDropdown(nativeRows)}>
        <button type="button" className={cx(s.chip, r.chip, bare && r.bare, why && r.held)} aria-label={`Runs on ${name}${why ? `: ${why}` : ''}`} title={why ? `Nothing starts until it can: ${why}` : undefined} data-runs-on={value}>
          <Mark value={value} machines={machines} />
          <span className={s.chipLabel}>{name}</span>
          {why ? <span className={r.why}>· {why}</span> : null}
          <Icon name="chevronDown" size={9} />
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <FitContent className={cx(m.menu, r.menu)} align="start" aria-label="Runs on">
          <Dropdown.Label className={r.head}>Runs on</Dropdown.Label>
          {rows.map((row) => [
            row.value === firstFactory ? <Dropdown.Label key="factory-head" className={r.head}>Factory</Dropdown.Label> : null,
            <Dropdown.Item key={row.value} className={m.item} disabled={row.disabled} onSelect={() => set(row.value)} data-checked={row.value === value || undefined} aria-label={`${row.label}: ${row.line}`}>
              <span className={m.line}>
                <span className={r.mark}>{row.factory ? <Icon name="factory" size={13} /> : row.machine ? <MachineMark machine={row.machine} size={13} /> : <Mark value={row.value} machines={machines} size={13} />}</span>
                <span className={m.label}>{row.label}</span>
                {row.value === value ? <Icon name="check" size={12} /> : null}
              </span>
              <span className={cx(m.hint, r.line)}>{row.line}</span>
            </Dropdown.Item>,
          ])}
        </FitContent>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/**
 * Where this chat, plan or sentinel runs, as a label: the computer whose page it is, or This Mac,
 * by its mark and name alone (BLG-1441). Only when you have a computer paired. `inBox`: a chat's
 * box, where only another computer is worth saying.
 */
export function RunsOnLabel({ tip, inBox = false }: { tip?: string; inBox?: boolean }) {
  const machine = useMachine();
  const machines = useRunsOnMachines();
  if (!machines.length || (inBox && !machine)) return null;
  const here = upFirst(thisComputer());
  const name = machine ? runsOnName(machine, machines, here) : here;
  // On another computer or a factory: where this runs, and how to bring it back (Continue On ▸).
  const label = tip ?? (machine ? `This runs on ${name}. To move it, open Continue On in the toolbar’s •••.` : 'New work can run elsewhere.');
  return (
    <Tip label={label}>
      <span className={cx(s.chip, r.chip, r.label)} aria-label={`Runs on ${name}`} data-runs-on={machine ?? HERE}>
        <Mark value={machine ?? HERE} machines={machines} />
        <span className={s.chipLabel}>{name}</span>
      </span>
    </Tip>
  );
}

/** The picker as a sheet's row, for New Plan and New Sentinel: the device alone (BLG-1441); nothing without a computer paired or a factory. */
export function RunsOnRow({ project, className, alignClassName }: { project?: string; className?: string; /** A sheet whose rows line up behind a label column: an empty one, so the chip stays in line. */ alignClassName?: string }) {
  const runsOn = useRunsOn(project);
  const factories = useFactories();
  const { machines } = runsOn;
  // On a factory (its own page, or Runs on picked it): what the work runs with there (BLG-1572).
  const factory = useFactoryHere() ?? factories.find((f) => runsOn.value && f.id.startsWith(runsOn.value));
  const [draft, setDraft] = useState<DraftPick>({});
  if (!machines.length && !factory) return null;
  return (
    <div className={className}>
      {alignClassName ? <span className={alignClassName} aria-hidden /> : null}
      {machines.length ? <RunsOnPicker {...(project ? { project } : {})} bare /> : null}
      {/* On a factory (BLG-1589): the model selector, its account groups picking what the work runs with there. */}
      {factory ? <ModelPicker channel="" draft={draft} onDraft={setDraft} scope={`for work on ${factory.name}`} factory={factory} /> : null}
    </div>
  );
}
