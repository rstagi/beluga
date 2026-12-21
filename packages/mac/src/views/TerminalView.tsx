import { githubId, runId, setupId, shellId, terminalLabel } from '@beluga/shared/terminal-keys.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Button, Dot, Empty, EmptyActions, IconButton, Tip } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga, useUi } from '../lib/beluga.js';
import { focusTerminal } from '../lib/panel.js';
import { usePrefs } from '../lib/prefs.js';
import { sameFields } from '../lib/stable.js';
import { askStart, closeStart, holdsStart, useStartAsks } from '../lib/term-start.js';
import { type GlobalShells, useGlobalShells } from '../lib/shells.js';
import { extraShells, useShellOwners } from '../lib/ws-shells.js';
import s from './terminal.module.css';
import { TerminalTab } from './TerminalTab.js';
import { Xterm } from './Xterm.js';
import { TerminalComputer, TerminalOffline } from '../machines/TerminalComputer.js';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';

/** A workspace's Terminal tab (its shell, setup and run), or the global Terminal (your own shells). */
export function TerminalView() {
  const api = useApi();
  // On a factory, only its owner, whom they let in, or an admin types here (BLG-1572).
  const typeRule = useOwnerWhy('type');
  const actions = useActions();
  const { ui } = useBeluga();
  const state = useApp((st) => ({ view: st.view, projects: st.projects, terminals: st.terminals, termExits: st.termExits, termNames: st.termNames, termEnvStale: st.termEnvStale, home: st.home }), sameFields);
  const picked = useUi((u) => u.termKey);
  const shells = useGlobalShells();
  const owners = useShellOwners();
  const view = state.view;
  const { terminals, termExits, termNames, termEnvStale } = state;
  const running = (k: string): boolean => k in terminals && !(k in termExits);
  // Only a shell that isn't there yet waits to be started: the workspace's own, or the first of yours.
  const heldKey = view.kind === 'workspace' ? shellId(view.id) : shells.key;
  const held = useHeldStart(heldKey);

  if (view.kind === 'workspace') {
    const ws = findWorkspace(state.projects, view.id);
    if (!ws) return null;
    const project = state.projects.find((p) => p.id === ws.projectId);
    // Its shell, setup and run, and the shells added with + in the panel (lib/ws-shells.ts).
    const extra = extraShells(owners, ws.id, terminals, undefined);
    const keys = [shellId(ws.id), setupId(ws.id), runId(ws.id), githubId(ws.id), ...extra];
    const key = picked && keys.includes(picked) && picked in terminals ? picked : shellId(ws.id);
    const tabs = keys.filter((k) => k in terminals || k === shellId(ws.id));
    return (
      <div className={s.wrap}>
        <div className={s.bar}>
          {tabs.map((k) => (
            <TerminalTab
              key={k}
              termKey={k}
              label={terminalLabel(k, termNames)}
              on={k === key}
              className={s.tab}
              onClassName={s.tabOn}
              renamable={k === shellId(ws.id) || extra.includes(k)}
              onPick={() => ui.patch({ termKey: k })}
              {...(k === shellId(ws.id) && k in terminals ? { onClose: () => closeShell(api, k) } : {})}
              before={running(k) ? <Dot tone="ok" /> : k in termExits ? <Dot tone={termExits[k] === 0 ? 'muted' : 'error'} /> : <Dot tone="muted" />}
              after={k in termExits ? <span className={s.exit}>{termExits[k] === 0 ? 'done' : `exit ${termExits[k] ?? '?'}`}</span> : null}
            />
          ))}
          <span className={s.flex} />
          <TerminalComputer />
          {project?.scripts?.run ? (
            running(runId(ws.id)) ? (
              <Button size="small" variant="quiet" icon="stop" onClick={() => actions.run({ type: 'ws', id: ws.id, action: 'stop_run' })}>
                Stop
              </Button>
            ) : (
              <Tip label={project.scripts.run.command}>
                <Button size="small" variant="quiet" icon="play" onClick={() => actions.run({ type: 'ws', id: ws.id, action: 'run' })}>
                  Run
                </Button>
              </Tip>
            )
          ) : null}
          {project?.scripts?.setup ? (
            <Tip label={project.scripts.setup.command}>
              <Button size="small" variant="quiet" icon="refresh" onClick={() => actions.run({ type: 'ws', id: ws.id, action: 'setup' })}>
                Setup
              </Button>
            </Tip>
          ) : null}
          <Button size="small" variant="quiet" onClick={() => ui.openMenu({ kind: 'scripts', projectId: ws.projectId })}>
            Commands…
          </Button>
        </div>
        {held && key === heldKey ? (
          <StartShell termKey={key} />
        ) : (
          <Xterm key={`${key}:${key in termExits ? 'x' : 'live'}${termEnvStale.includes(key) ? ':old' : ''}`} termKey={key} start={(size) => (key === shellId(ws.id) ? void api.terminals.shell(ws.id, size) : extra.includes(key) ? void api.terminals.global(key, ws.path, size) : undefined)} {...(typeRule.why ? { readOnly: typeRule.why } : {})} />
        )}
        <EnvStale termKey={key} />
        <TerminalOffline />
        {key in termExits && key === shellId(ws.id) ? (
          <div className={s.restart}>
            <Button size="small" onClick={() => void api.terminals.shell(ws.id)}>
              Start a new shell
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const { key, dir } = shells;
  const shown = state.home && dir.startsWith(state.home) ? `~${dir.slice(state.home.length)}` : dir;
  return (
    <div className={s.wrap}>
      <div className={s.bar}>
        <ShellTabs shells={shells} />
        <span className={s.flex} />
        <TerminalComputer />
        <span className={s.dir}>{shown}</span>
      </div>
      {key && held ? (
        <StartShell termKey={key} />
      ) : key ? (
        <>
          <Xterm key={`${key}:${key in termExits ? 'x' : 'live'}${termEnvStale.includes(key) ? ':old' : ''}`} termKey={key} start={(size) => void api.terminals.global(key, dir, size)} />
          <EnvStale termKey={key} />
          <TerminalOffline />
          {key in termExits ? (
            <div className={s.restart}>
              <Button size="small" onClick={() => void api.terminals.global(key, dir)}>
                Start it again
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <NoShells open={shells.open} />
      )}
    </div>
  );
}

/** Your shells as tabs, each with a close button, and + for another one. */
export function ShellTabs({ shells }: { shells: GlobalShells }) {
  return (
    <>
      {shells.tabs.map((t) => (
        <TerminalTab key={t.key} termKey={t.key} label={t.label} on={t.key === shells.key} className={s.tab} onClassName={s.tabOn} onPick={() => shells.pick(t.key)} onClose={() => shells.close(t.key)} before={<Dot tone={t.running ? 'ok' : 'muted'} />} />
      ))}
      <IconButton size="small" icon="plus" label="New shell" onClick={shells.open} />
    </>
  );
}

/** Every shell is closed. */
/** Whether a running terminal started before you changed its variables (it remounts once restarted). */
export const useEnvStale = (termKey: string | undefined): boolean => useApp((st) => Boolean(termKey && st.termEnvStale.includes(termKey)));

/** Shells whose note you closed: it stays closed for them until they start again (a new one shows it). */
const envStaleClosed = new Set<string>();

/**
 * A running shell (or the run command) keeps the variables it started with: after you change them
 * in Settings › Environment, this offers to start it again with the new ones.
 */
export function EnvStale({ termKey }: { termKey: string }) {
  const api = useApi();
  const stale = useEnvStale(termKey);
  const [, closed] = useState(0);
  // Up to date again (restarted): a later change shows the note again.
  if (!stale) {
    envStaleClosed.delete(termKey);
    return null;
  }
  if (envStaleClosed.has(termKey)) return null;
  const close = (): void => {
    envStaleClosed.add(termKey);
    closed((n) => n + 1);
  };
  const what = termKey.endsWith(':run') ? 'It' : 'This shell';
  return (
    <div className={s.envStale} role="status">
      <Icon name="refresh" size={12} />
      <span>{what} started before your variables changed.</span>
      <Button size="small" onClick={() => void api.terminals.restart(termKey)}>
        Restart
      </Button>
      <IconButton size="small" icon="x" label="Not now" onClick={close} />
    </div>
  );
}

/** Close a workspace's own shell: it stops, and its tab goes back to Start Shell (it doesn't start again by itself). */
export function closeShell(api: ReturnType<typeof useApi>, termKey: string): void {
  closeStart(termKey);
  void api.terminals.close(termKey);
}

/** Whether this terminal waits for you to start it (Settings › Terminal › Start a shell automatically is off, and it isn't running). */
export function useHeldStart(termKey: string | undefined): boolean {
  const known = useApp((st) => Boolean(termKey && (termKey in st.terminals || termKey in st.termExits)));
  const auto = usePrefs().termAutoStart;
  // Drawn again at each ask and each close.
  useStartAsks();
  return !known && holdsStart(termKey, {}, auto);
}

/** A terminal whose shell hasn't started: what it's for, and the button that starts it. */
export function StartShell({ termKey }: { termKey: string }) {
  const { ui } = useBeluga();
  return (
    <div className={s.none}>
      <Empty
        icon="terminal"
        title="No shell running"
        detail="Start a shell to run commands in this folder yourself. To have one start by itself every time, turn on Start a shell automatically in Settings › Terminal."
        action={
          <EmptyActions>
            <Button
              size="small"
              icon="play"
              data-start-shell
              onClick={() => {
                askStart(termKey);
                focusTerminal();
              }}
            >
              Start Shell
            </Button>
            <Button size="small" variant="quiet" onClick={() => ui.patch({ settings: 'terminal' })}>
              Terminal Settings…
            </Button>
          </EmptyActions>
        }
      />
    </div>
  );
}

export function NoShells({ open }: { open: () => void }) {
  const { ui } = useBeluga();
  return (
    <div className={s.none}>
      <Empty
        icon="terminal"
        title="No shells open"
        action={
          <EmptyActions>
            <Button size="small" icon="plus" onClick={open}>
              New shell
            </Button>
            <Button size="small" variant="quiet" onClick={() => ui.patch({ settings: 'terminal' })}>
              Terminal Settings…
            </Button>
          </EmptyActions>
        }
      />
    </div>
  );
}
