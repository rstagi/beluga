import { linkHealth } from '@beluga/machines/links.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useBeluga, useMachine } from '../lib/beluga.js';
import { MachineMark } from './MachineMark.js';
import { useLinkSample } from './use-link-sample.js';
import { useMachineView } from './use-machines.js';
import c from './machines.module.css';

/**
 * A terminal on one of your computers (BLG-1443): its shell runs there, in that computer's own
 * shell, over the encrypted link. The terminal's bar names the computer (its mark and name), and
 * while the link is lost the terminal says so; the door attaches it again when the computer is back
 * (machines/door.ts), so the same shell carries on. On this Mac's own pages neither shows.
 */

/** The computer's view and whether its link is lost now. */
function useComputer(machine: string) {
  const { home } = useBeluga();
  const view = useMachineView(home, machine);
  const name = view?.name ?? 'Your computer';
  const sample = useLinkSample(machine);
  return { view, name, lost: Boolean(sample && linkHealth(sample, name).state === 'lost') };
}

/** The computer's mark and name, in the terminal's bar (nothing on this Mac's pages). */
export function TerminalComputer() {
  const machine = useMachine();
  return machine ? <ComputerChip machine={machine} /> : null;
}

function ComputerChip({ machine }: { machine: string }) {
  const { view, name, lost } = useComputer(machine);
  return (
    <span className={cx(c.termComputer, lost && c.tagDim)} title={lost ? `${name} is offline` : `This shell is on ${name}`} data-term-computer={machine}>
      {view ? <MachineMark machine={view} size={12} /> : <Icon name="server" size={12} />}
      <span className={c.termComputerName}>{name}</span>
    </span>
  );
}

/** Over the terminal while its computer is offline: what you saw stays, and it comes back by itself. */
export function TerminalOffline() {
  const machine = useMachine();
  return machine ? <OfflineNote machine={machine} /> : null;
}

function OfflineNote({ machine }: { machine: string }) {
  const { name, lost } = useComputer(machine);
  if (!lost) return null;
  return (
    <div className={c.termOffline} role="status" data-term-offline>
      <Icon name="refresh" size={12} />
      {name} is offline. This shell reconnects when it’s back.
    </div>
  );
}
