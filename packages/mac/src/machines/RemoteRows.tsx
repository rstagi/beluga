import { useChatFilter } from '../layout/ChatFilter.js';
import { IDLE_SIGNAL, type Signal } from '../layout/attention-model.js';
import { DotMark, LaterMark, SignalMark, nameClass, signalClass } from '../layout/signal-marks.js';
import { useMemo } from 'react';
import type { MachineView } from '@beluga/machines/machines.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { Row } from '../layout/sidebar-parts.js';
import side from '../layout/Sidebar.module.css';
import { makeActions, useActions } from '../lib/actions.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { machineClientOf, machineUiOf } from './pane-clients.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { openFactorySettings } from '../factory/settings/open-settings.js';
import { MachineMark } from './MachineMark.js';
import { onMachine, paneOf } from './pane-model.js';
import { type LocalProject, type RemoteWorkspace, type Tagged, remoteOnlyProjects, remoteChats, remoteWorkIn, shortName, whereLine } from './remote-work.js';
import { useSidebarWork } from '../factory/sidebar/use-sidebar-work.js';
import { AccessMark, FactoryChip, OwnerLead } from '../factory/sidebar/FactoryMarks.js';
import { type FactoryMark, ME } from '../factory/sidebar/sidebar-model.js';
import c from './machines.module.css';

/**
 * Your computers' work in the sidebar (BLG-785): their worktrees and chats under the project of
 * the same name, and their projects this Mac doesn't have, each with the computer's mark and short
 * name. An offline computer's stay, greyed, saying when it was seen. Opening one opens it in the
 * pane, drawn with that computer's client (BLG-784).
 */

/**
 * The computer a row runs on: its mark alone (the AWS logo, a server, a Mac mini), so a narrow row
 * keeps its own name; the computer's name is on hover, and the row's label says it.
 */
export function MachineChip({ machine, offline }: { machine: MachineView; offline?: boolean }) {
  return (
    <span className={cx(c.rowTag, offline && c.rowTagOff)} title={`Runs on ${machine.name}: you drive it from here`} data-machine-chip={shortName(machine.name)}>
      <MachineMark machine={machine} size={13} />
    </span>
  );
}

/** Whether the window is on this page of that computer. */
function useOnPage(machine: string, id: string): boolean {
  return useApp((st) => {
    const { machine: m, view } = paneOf(st.view);
    return m === machine && view.kind === 'workspace' && view.id === id;
  });
}

/**
 * A computer's worktree's right-click menu (BLG-795): Open, and Archive… and Delete… as on this
 * Mac's rows, asked and done there with its own screen. Offline, or a chat: Open only.
 */
function remoteItems(t: Tagged<{ readonly id: string; readonly kind: string }>, open: () => void, factory?: ActionItem[]): ActionItem[] {
  const items: ActionItem[] = [{ label: 'Open', icon: 'chevronRight', onSelect: open }, ...(factory ?? [])];
  const client = machineClientOf(t.machine.id);
  const ui = machineUiOf(t.machine.id);
  if (t.offline || t.item.kind !== 'worktree' || !client || !ui) return items;
  const run = (action: 'archive' | 'delete') => () => makeActions(client, ui).run({ type: 'ws', id: t.item.id, action });
  return [
    ...items,
    { label: 'Archive…', icon: 'archive', hint: 'Keeps your work; restore it any time', separate: true, onSelect: run('archive') },
    { label: 'Delete…', icon: 'trash', danger: true, onSelect: run('delete') },
  ];
}

/** What a row waits on there: as last seen, but nothing live (working, news, needs you) once the computer is offline. */
const signalOf = (t: Tagged<RemoteWorkspace>): Signal => (t.offline ? IDLE_SIGNAL : (t.item.signal ?? IDLE_SIGNAL));

/**
 * A worktree or chat on another computer, drawn like a row of this Mac's (BLG-1434): a lit edge
 * when it needs you, a count and a bold name for news, Claude's pulse while it works, else its git
 * dot; then the computer's mark.
 */
export function RemoteWorkRow({ t, indent, mark }: { t: Tagged<RemoteWorkspace>; indent: number; mark?: FactoryMark | undefined }) {
  const actions = useActions();
  const here = useOnPage(t.machine.id, t.item.id);
  const signal = signalOf(t);
  const git = t.item.git;
  const quiet = signal.remindAt ? <LaterMark /> : git ? <DotMark tone={git.tone} /> : null;
  const said = signal.tip || git?.label;
  const open = (): void => actions.run({ type: 'view', view: onMachine(t.machine.id, { kind: 'workspace', id: t.item.id, tab: 'chat' }) });
  const { ui } = useBeluga();
  // The factory's settings (BLG-1588); its work is its group under Factories (BLG-1629).
  const factory: ActionItem[] | undefined = mark ? [{ label: `${mark.factoryName} Settings…`, icon: 'gear', separate: true, onSelect: () => openFactorySettings(ui, mark.factory) }] : undefined;
  return (
    <ActionsContext items={() => remoteItems(t, open, factory)}>
      <Row
        indent={indent}
        selected={here}
        className={cx(t.offline && c.offlineRow, signalClass(signal, here))}
        aria-label={mark ? `${t.item.name}, ${mark.owner === 'You' ? 'yours' : `${mark.owner}’s`}, on ${mark.factoryName}` : `${t.item.name} on ${t.machine.name}`}
        data-machine-row={t.machine.id}
        data-factory-row={mark?.factory}
        data-signal-row={signal.level}
        icon={mark && mark.person !== ME ? <OwnerLead mark={mark} /> : <Icon name={t.item.kind === 'chat' ? 'chat' : 'branch'} size={13} />}
        label={<span className={nameClass(signal)}>{t.item.name}</span>}
        detail={`${t.item.name}${said ? `: ${said}` : ''} · ${mark ? `${mark.owner === 'You' ? 'Yours' : `${mark.owner}’s`} on ${mark.factoryName}` : whereLine(t)}`}
        trailing={
          <>
            <SignalMark signal={signal} fallback={quiet} working={t.item.kind === 'worktree' ? 'worktree' : 'claude'} />
            {mark ? <AccessMark mark={mark} /> : null}
            {mark ? <FactoryChip mark={mark} offline={t.offline} /> : <MachineChip machine={t.machine} offline={t.offline} />}
          </>
        }
        onClick={open}
      />
    </ActionsContext>
  );
}

/** A project's worktrees and chats on your computers and factories, under this Mac's project with the same origin, else name (`onlyHere`: folded, only the one you're on). */
export function RemoteWorkRows({ project, indent, onlyHere = false, chats = false }: { project: LocalProject; indent: number; onlyHere?: boolean; chats?: boolean }) {
  const { sources, marks } = useSidebarWork();
  const here = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    return machine && view.kind === 'workspace' ? `${machine}/${view.id}` : undefined;
  });
  // The chat filter can't read another computer's rows: while it's on, only the one you're in shows.
  const filter = useChatFilter();
  const only = onlyHere || filter.on;
  const { name, origin } = project;
  const rows = useMemo(
    () => (chats ? remoteChats(sources) : remoteWorkIn({ name, ...(origin ? { origin } : {}) }, sources)).filter((t) => !only || `${t.machine.id}/${t.item.id}` === here),
    [name, origin, chats, sources, only, here],
  );
  return (
    <>
      {rows.map((t) => (
        <RemoteWorkRow key={`${t.machine.id}/${t.item.id}`} t={t} indent={indent} mark={marks.get(`${t.machine.id}/${t.item.id}`)} />
      ))}
    </>
  );
}

/** Your computers' and factories' projects this Mac doesn't have: each with its place, and its worktrees and chats. */
export function RemoteProjects({ local }: { local: readonly LocalProject[] }) {
  const { sources, marks } = useSidebarWork();
  const projects = useMemo(() => remoteOnlyProjects(local, sources), [local, sources]);
  if (!projects.length) return null;
  return (
    <div role="group" aria-label="On your computers">
      {projects.map((t) => {
        const first = t.item.workspaces.map((w) => marks.get(`${t.machine.id}/${w.id}`)).find(Boolean);
        return (
          <div key={`${t.machine.id}/${t.item.id}`}>
            <Row
              className={cx(side.projectRow, t.offline && c.offlineRow)}
              aria-label={`${t.item.name} on ${first?.factoryName ?? t.machine.name}`}
              icon={<Icon name="folder" size={13} />}
              label={t.item.name}
              detail={`${t.item.name} · ${first ? first.factoryName : whereLine(t)}`}
              trailing={first ? <FactoryChip mark={first} offline={t.offline} /> : <MachineChip machine={t.machine} offline={t.offline} />}
            />
            {t.item.workspaces
              .filter((w) => w.kind !== 'main')
              .map((w) => (
                <RemoteWorkRow key={w.id} t={{ ...t, item: w }} indent={2} mark={marks.get(`${t.machine.id}/${w.id}`)} />
              ))}
          </div>
        );
      })}
    </div>
  );
}
