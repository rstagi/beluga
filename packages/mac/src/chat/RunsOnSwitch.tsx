import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { FitContent } from '../components/SpecMenu.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import m from '../components/SpecMenu.module.css';
import { useBeluga, useMachine } from '../lib/beluga.js';
import { type NativeRow, nativeDropdown } from '../lib/native-menu.js';
import { MachineMark, placeMark } from '../machines/MachineMark.js';
import { HereMark } from '../machines/HereMark.js';
import { ASLEEP_LINE } from '../machines/runs-on-model.js';
import { SWITCH_HERE, type SwitchControl } from '../machines/switch-on-send.js';
import { useMachines } from '../machines/use-machines.js';
import s from './composer.module.css';
import r from './runs-on.module.css';

/**
 * Runs on, in a worktree that has started (BLG-1413): a picker of where it is and your other
 * computers. A pick moves nothing yet: the chip shows the computer picked, as it shows where the
 * worktree runs, with only a short hint beside it ("with your next message", or "after its turn"
 * while its agent works) and its ✕ to undo (BLG-1423). Send moves it there and its agent there
 * answers. A computer that's asleep is listed with "woken when you send"; one on another version
 * is listed with the version words but can't be picked (BLG-1431). While it moves, the chip says each step; if its agent is at work, that it waits for the turn.
 */

interface Props {
  readonly control: SwitchControl;
  /** Its agent is at work now: a move waits for its turn to end. */
  readonly busy: boolean;
}

interface ChipWords {
  readonly lead: string;
  readonly name: string;
  /** Inside the chip: a move's step, or why it stayed. */
  readonly tail?: string;
  /** Beside the chip, before its ✕: a pick waiting for Send. */
  readonly hint?: string;
  readonly warn?: boolean;
}

function chipWords(c: SwitchControl, busy: boolean): ChipWords {
  const there = c.target?.place.name;
  const p = c.pending;
  if (!p || !there) return { lead: 'Runs on', name: c.fromName };
  if (p.phase === 'failed') return { lead: 'Stays on', name: c.fromName, tail: p.words ?? 'the move didn’t finish', warn: true };
  if (p.phase === 'waiting') return { lead: 'Moving to', name: there, tail: 'after its turn' };
  if (p.phase === 'moving') return { lead: 'Moving to', name: there, ...(p.words ? { tail: p.words } : {}) };
  return { lead: 'Runs on', name: there, hint: busy ? 'after its turn' : 'with your next message' };
}

export function RunsOnSwitch({ control: c, busy }: Props) {
  const { home } = useBeluga();
  const page = useMachine();
  const here = useMachines(home).find((x) => x.id === page);
  const words = chipWords(c, busy);
  const pickedTo = c.pending && c.target ? c.pending.to : undefined;
  const moving = c.pending?.phase === 'moving' || c.pending?.phase === 'waiting';
  const rows: { value: string; label: string; line: string; machine?: typeof here; disabled?: boolean }[] = [
    { value: '', label: c.fromName, line: 'Where it runs now', machine: here },
    ...c.targets.map((t) => ({ value: t.machine?.id ?? SWITCH_HERE, label: t.place.name, line: t.asleep ? ASLEEP_LINE : 'Moves there with your next message: branch, changes and conversation', machine: t.machine })),
    ...c.held.map((h) => ({ value: h.machine.id, label: h.machine.name, line: h.why, machine: h.machine, disabled: true })),
  ];
  const checked = (value: string): boolean => (pickedTo ?? '') === value;
  const nativeRows = (): NativeRow[] =>
    rows.map((row, i) => ({
      label: row.label,
      hint: row.line,
      mark: placeMark(row.machine),
      ...(checked(row.value) ? { checked: true } : {}),
      ...(i === 0 ? { header: 'Runs on' } : {}),
      ...(row.disabled ? { disabled: true } : {}),
      onSelect: () => c.pick(row.value),
    }));
  const target = c.target;
  const shown = target ? target.machine : here;
  const mark = shown ? <MachineMark machine={shown} size={12} /> : <HereMark size={12} />;
  return (
    <span className={r.switch}>
      <Dropdown.Root modal={false}>
        <Dropdown.Trigger asChild disabled={moving} {...nativeDropdown(nativeRows)}>
          <button type="button" className={cx(s.chip, r.chip, words.warn && r.held)} aria-label={`${words.lead} ${words.name}${words.tail ? ` ${words.tail}` : ''}`} title={words.warn ? words.tail : undefined} data-runs-on={pickedTo ?? 'now'} data-runs-on-phase={c.pending?.phase ?? 'none'}>
            {/* In the box only another place is worth words (BLG-1421): a move or a failed one says so; where it runs is its mark and name. */}
            {words.lead === 'Runs on' ? null : <span className={r.words} data-runs-on-words>{words.lead}</span>}
            {words.warn ? null : mark}
            <span className={s.chipLabel}>{words.name}</span>
            {words.tail ? <span className={cx(r.tail, words.warn && r.why)}>{words.tail}</span> : null}
            {moving ? null : <Icon name="chevronDown" size={9} />}
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <FitContent className={cx(m.menu, r.menu)} align="start" aria-label="Runs on">
            <Dropdown.Label className={r.head}>Runs on</Dropdown.Label>
            {rows.map((row) => (
              <Dropdown.Item key={row.value || 'now'} className={m.item} disabled={row.disabled} onSelect={() => c.pick(row.value)} data-checked={checked(row.value) || undefined} aria-label={`${row.label}: ${row.line}`}>
                <span className={m.line}>
                  <span className={r.mark}>{row.machine ? <MachineMark machine={row.machine} size={13} /> : <HereMark size={13} />}</span>
                  <span className={m.label}>{row.label}</span>
                  {checked(row.value) ? <Icon name="check" size={12} /> : null}
                </span>
                <span className={cx(m.hint, r.line)}>{row.line}</span>
              </Dropdown.Item>
            ))}
          </FitContent>
        </Dropdown.Portal>
      </Dropdown.Root>
      {words.hint ? <span className={r.tail} data-runs-on-hint>{words.hint}</span> : null}
      {c.pending && !moving ? (
        <button type="button" className={r.undo} onClick={c.undo} aria-label={c.pending.phase === 'failed' ? 'Dismiss' : `Stay on ${c.fromName}`} title={c.pending.phase === 'failed' ? 'Dismiss' : `Stay on ${c.fromName}`}>
          <Icon name="x" size={9} />
        </button>
      ) : null}
    </span>
  );
}
