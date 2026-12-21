import { useEffect, useMemo, useState } from 'react';
import type { HereLook, MachineView } from '@beluga/machines/machines.js';
import type { Placement } from '@beluga/machines/placement.js';
import type { SettingsSyncView } from '@beluga/machines/sync.js';
import type { UpdateAnswer } from '@beluga/machines/versions.js';
import { appUpdateWords } from '@beluga/machines/app-update.js';
import type { KeepRunningView } from '@beluga/machines/keep-running.js';
import { type CopyView, copyWords } from '@beluga/machines/copy-words.js';
import type { MachineIcon } from '@beluga/shared/settings-schema.js';
import type { EnvSendAlways } from '@beluga/shared/env-send.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Button, Dot, IconButton } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { upFirst, thisComputer } from '../lib/os-words.js';
import { AddDevice } from '../machines/AddDevice.js';
import { FactoriesGroup } from '../factory/join/FactoriesGroup.js';
import { FactorySettings } from '../factory/settings/FactorySettings.js';
import { keepFactoryPane, useFactoryPane } from '../factory/settings/open-settings.js';
import { MachineMark } from '../machines/MachineMark.js';
import { onMachine, pageOfChannel } from '../machines/pane-model.js';
import { useActions } from '../lib/actions.js';
import { ICON_CHOICES, healthOf, kindLine, loadLine, runOnOptions } from '../machines/model.js';
import { SetUpSteps, useSetUp } from '../machines/SetUp.js';
import { sshRows, useSshStatus } from '../machines/ssh-menu.js';
import { modelsRows, useModelsHere } from '../machines/models-here.js';
import { itemsWords, notReadyOf } from '@beluga/machines/setup-model.js';
import c from '../machines/machines.module.css';
import { Group, Row, Select, Switch } from './settings-controls.js';
import s from './settings.module.css';
import { everyWhileShown } from '../lib/window-active.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { oneAtATime } from '../lib/one-at-a-time.js';

/**
 * Settings › Your Computers (BLG-780): where new work runs, adding a computer (over SSH, or with
 * the link or code `beluga pair --computer` printed there, after the four pictures match), and
 * each computer: its icon, name, kind, status, load and health with the fix for what isn't ready.
 * Renaming and the icon are kept on the computer, so every device shows the same. Forget is
 * behind •••, and reaches every device of yours. Your settings follow you to all of them by
 * themselves (BLG-805): a conflict is said under Your Settings, and your secrets go to a computer
 * only after you said Keep My Secrets in Sync for it (•••).
 *
 * Every Mac and PC of yours is on your friends network as itself (BLG-1486): they're listed as equals,
 * with nothing to pick. A computer without the app is asked once, when it's added, whether it may be
 * one of your computers on the network too (always on, so friends reach you while your Macs and PCs
 * sleep); its ••• (Be Me While My Devices Sleep) changes that later.
 *
 * Your other Macs and PCs with the app (peers, BLG-1338) are listed as what they are, with the same
 * row as a computer less Update It (an app updates itself). On a device with peers, one switch says
 * whether they may run work here: this device's own, never synced, on unless you turn it off.
 *
 * Your devices with the app keep the same .env files and variables with no ask (BLG-1418): one line
 * under Your Computers says so, and its switch (synced) turns it off on all of them. A headless
 * computer keeps its asks.
 */
export function MachinesSettings() {
  // A factory's own pane (BLG-1588), opened from its row, its card or its mark's menu.
  const factory = useFactoryPane();
  // Leaving the pane (another pane, Settings closed) goes back to the list next time.
  useEffect(() => keepFactoryPane(), []);
  return factory ? <FactorySettings id={factory} /> : <ComputersSettings />;
}

function ComputersSettings() {
  const { client } = useBeluga();
  const runOn = useApp((st) => st.prefs.runOn);
  const othersRunHere = useApp((st) => st.prefs.othersRunHere !== false);
  const sameEnv = useApp((st) => st.prefs.sameEnvOnDevices !== false);
  const [machines, setMachines] = useState<readonly MachineView[] | undefined>();
  const [placement, setPlacement] = useState<Placement | undefined>();
  const [sync, setSync] = useState<SettingsSyncView | undefined>();
  // Any Mac or PC of yours with a copy of your identity adds devices (BLG-1430); one without says why and where to go.
  const [adds, setAdds] = useState<{ here: boolean; why?: string }>({ here: true });
  // One round at a time: a slow daemon's answers are waited for, not asked for again behind them.
  const refresh = useMemo(
    () =>
      oneAtATime(() =>
        Promise.all([
          client.call('machines.list').then((list) => setMachines(list as readonly MachineView[]), () => setMachines([])),
          client.call('machines.placement').then((p) => setPlacement(p as Placement), () => undefined),
          client.call('machines.settingsSync').then((v) => setSync(v as SettingsSyncView), () => undefined),
          client.call('machines.pair.status').then((v) => setAdds(addsOf((v as { owner?: { self?: boolean; adds?: boolean; why?: string } }).owner)), () => undefined),
        ]),
      ),
    [client],
  );
  useEffect(() => {
    refresh();
    // The daemon asks each computer every 30 s; what it has is read more often while you look (and not while the window can't be seen).
    return everyWhileShown(refresh, 5_000);
  }, [refresh, runOn]);
  const here = upFirst(thisComputer());
  return (
    <>
      <Group title="Where new work runs">
        <Row label="Run New Work On" detail={placement?.why ?? 'Worktrees, runs, plans and sentinels you start from now on.'}>
          <Select label="Run New Work On" value={runOn === 'best' || machines?.some((m) => m.id === runOn) ? runOn : 'here'} onChange={(v) => void client.api.session.setPrefs({ runOn: v })} options={runOnOptions(here, machines ?? [])} />
        </Row>
        {machines?.some((m) => m.peer) ? (
          <Row label="Let My Other Devices Run Work Here" detail={othersRunHere ? `Your other Macs and PCs can start worktrees, runs and chats on ${here}.` : `Your other devices can’t start work on ${here}; their Runs on says why.`}>
            <Switch on={othersRunHere} onChange={(on) => void client.api.session.setPrefs({ othersRunHere: on })} label="Let My Other Devices Run Work Here" />
          </Row>
        ) : null}
      </Group>
      <CopiedHere here={here} />
      <WhenYouQuit here={here} />
      <Group title="Your computers">
        <AddComputer onAdded={refresh} addsHere={adds.here} why={adds.why} />
        {machines?.length ? <HereComputer here={here} /> : null}
        {machines?.some((m) => m.peer) ? (
          <Row label="Keep the Same .env Files and Variables" detail={sameEnv ? 'Your Macs and PCs with the app keep each project’s .env files and your variables in step, with no ask. Keys and certificates never go.' : 'Each device keeps its own .env files and variables; they go only when you say so.'}>
            <Switch on={sameEnv} onChange={(on) => void client.api.session.setPrefs({ sameEnvOnDevices: on })} label="Keep the Same .env Files and Variables" />
          </Row>
        ) : null}
        {machines === undefined ? <div className={s.note}>Looking…</div> : machines.length === 0 ? <div className={s.note}>None yet. A Mac mini, a cloud server or a Linux box: add one, and your work can run there.</div> : machines.map((mc) => <Computer key={mc.id} machine={mc} onChange={refresh} />)}
      </Group>
      <FactoriesGroup />
      <EnvSentAlways />
      {machines?.length ? <YourSettings sync={sync} onClear={() => void client.call('machines.settingsSync.clear').then(refresh, () => undefined)} /> : null}
    </>
  );
}

/**
 * A copied Beluga held offline (BLG-1328): what happened, and This Mac Is Me for when the computer
 * it came from no longer runs Beluga as you. Making it one of your devices is BLG-1339's sheet.
 */
function CopiedHere({ here }: { here: string }) {
  const { client } = useBeluga();
  const [copy, setCopy] = useState<CopyView | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  useEffect(() => {
    void client.call('machines.copy').then((v) => setCopy(v as CopyView), () => undefined);
  }, [client]);
  if (!copy?.copied) return said ? <div className={s.note}>{said}</div> : null;
  const keep = (): void => {
    void client.call('machines.copy.keepHere').then(
      (v) => {
        setCopy(v as CopyView);
        setSaid(`${here} is yours again, as it was before the copy.`);
      },
      (err: unknown) => setSaid(err instanceof Error ? err.message : String(err)),
    );
  };
  return (
    <Group title="Copied from another computer">
      <Row label={copy.from ? `Copied from ${copy.from}` : 'A copy'} detail={`${copyWords(copy.from)} Choose ${here} Is Me only when the computer it came from no longer runs Beluga as you.`}>
        <Button size="small" onClick={keep}>
          {here} Is Me
        </Button>
      </Row>
      {said ? <div className={s.note}>{said}</div> : null}
    </Group>
  );
}

/** What Settings says about quitting, by what's in place (BLG-1329). */
export function keepRunningWords(v: KeepRunningView, here: string): string {
  if (v.problem) return `Beluga couldn’t set this up: ${v.problem}`;
  if (!v.on) return `Quitting the app stops Beluga on ${here}. Turn this on to keep ${here} reachable from your other devices and your phone while the app is closed.`;
  const lead = v.why === 'computer' ? `${here} is one of your computers, so Beluga keeps running when you quit the app` : 'Beluga keeps running when you quit the app';
  return `${lead}, and starts when you log in: your other devices and your phone still reach ${here}, and the app shows what happened when you open it again. Turn this off to stop Beluga fully when you quit.`;
}

/** When You Quit Beluga (BLG-1329): keep running for your other devices, or stop fully. */
function WhenYouQuit({ here }: { here: string }) {
  const { client } = useBeluga();
  const [view, setView] = useState<KeepRunningView | undefined>();
  useEffect(() => {
    void client.call('machines.keepRunning').then((v) => setView(v as KeepRunningView), () => undefined);
  }, [client]);
  if (!view?.supported) return null;
  const set = (on: boolean): void => {
    void client.call('machines.keepRunning.set', on ? 'on' : 'off').then((v) => setView(v as KeepRunningView), () => undefined);
  };
  return (
    <Group title="When you quit Beluga">
      <Row label="Keep Running" detail={keepRunningWords(view, here)}>
        <Switch on={view.on} onChange={set} label="Keep running when you quit Beluga" />
      </Row>
    </Group>
  );
}

/** Projects whose .env files go to your computers without asking (BLG-800): Ask Again takes it back. */
function EnvSentAlways() {
  const { client } = useBeluga();
  const [always, setAlways] = useState<readonly EnvSendAlways[]>([]);
  useEffect(() => {
    void client.call('machines.env.always').then((list) => setAlways(list as readonly EnvSendAlways[]), () => undefined);
  }, [client]);
  if (!always.length) return null;
  return (
    <Group title="Env files sent without asking">
      {always.map((a) => (
        <Row key={a.root} label={a.name} detail="Its .env files go to your computers when a worktree there lacks them.">
          <Button size="small" variant="quiet" onClick={() => void client.call('machines.env.forget', a.root).then((list) => setAlways(list as readonly EnvSendAlways[]), () => undefined)}>
            Ask Again
          </Button>
        </Row>
      ))}
    </Group>
  );
}

const when = (at: number): string => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Your settings on every computer (BLG-805): what follows you, what stays, and conflicts said. */
function YourSettings({ sync, onClear }: { sync: SettingsSyncView | undefined; onClear: () => void }) {
  const conflicts = sync?.conflicts ?? [];
  return (
    <Group title="Your settings">
      <Row label="Your settings on every computer" detail="Models, effort, notifications, Run New Work On and the rest follow you by themselves. Each computer keeps its own paths, shell, service, web access and phones.">
        <span className={c.kind}>{sync ? `${sync.synced} in sync` : ''}</span>
      </Row>
      {conflicts.length ? (
        <div className={c.add} data-testid="sync-conflicts">
          {conflicts.map((k) => (
            <div key={`${k.key}-${k.at}-${k.kept.at}`} className={c.kind}>
              <Icon name="alert" size={11} /> {k.secret ? `Your secret ${k.label}` : k.label} changed on {k.kept.name} and {k.lost.name} while they were apart: kept {k.kept.name}’s{k.kept.value ? ` (${k.kept.value})` : ''} from {when(k.kept.at)}
              {k.secret ? '' : `, over ${k.lost.value ?? 'its'} from ${when(k.lost.at)}`}.
            </div>
          ))}
          <div className={c.addRow}>
            <Button size="small" variant="quiet" onClick={onClear}>
              Got It
            </Button>
          </div>
        </div>
      ) : null}
    </Group>
  );
}

/** Where to add a device from, on a device that doesn't hold your identity (BLG-1426). */
/** Whether this device adds new ones (an older daemon says only `self`), and why not, in its words. */
const addsOf = (owner?: { self?: boolean; adds?: boolean; why?: string }): { here: boolean; why?: string } => {
  const here = owner?.adds ?? owner?.self !== false;
  return { here, ...(!here && owner?.why ? { why: owner.why } : {}) };
};

/** Add a Computer: the guided steps (machines/AddDevice.tsx, BLG-1404), opened from here. */
function AddComputer({ onAdded, addsHere, why }: { onAdded: () => void; addsHere: boolean; why?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  const [standIn, setStandIn] = useState<MachineView | undefined>();
  if (!addsHere)
    return (
      <div className={c.head}>
        <div className={c.headText}>{why ?? 'New devices join from the Beluga you set up first: open Settings › Your Computers › Add a Computer… there. Once added, they work from here too.'}</div>
      </div>
    );
  return (
    <>
      <div className={c.head}>
        <div className={c.headText}>Add your other Mac or PC, or a server. Each one joins once, after you check the same four pictures here and there.</div>
        {open ? null : (
          <Button variant="primary" icon="plus" onClick={() => (setSaid(undefined), setOpen(true))}>
            Add a Computer…
          </Button>
        )}
      </div>
      {said && !open ? <div className={s.note}>{said}</div> : null}
      {open ? (
        <AddDevice
          onAdded={(name, added) => {
            setSaid(`Added ${name}.`);
            setOpen(false);
            // A computer without the app is asked once whether it may be one of your computers on the network too (BLG-1440).
            if (added?.id && !added.peer) setStandIn(added);
            onAdded();
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
      {standIn ? <AskStandIn machine={standIn} onDone={() => (setStandIn(undefined), onAdded())} /> : null}
    </>
  );
}

/** What this window runs on, as a computer's platform. */
const platformHere = (): MachineView['platform'] => {
  const p = keyPlatform();
  return p === 'mac' ? 'macos' : p;
};

/**
 * This Mac's own row (BLG-1442): renamed in place or with ••• › Rename…, its icon with ••• › Icon,
 * like any computer of yours. The name is kept here and reaches your other devices and your phone.
 */
function HereComputer({ here }: { here: string }) {
  const { client } = useBeluga();
  const [me, setMe] = useState<HereLook | undefined>();
  const [naming, setNaming] = useState<string | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  useEffect(() => {
    void client.call('machines.here').then((v) => setMe(v as HereLook), () => undefined);
  }, [client]);
  if (!me) return null;
  const mark = { platform: platformHere(), ...(me.icon ? { icon: me.icon } : {}) };
  const look = (patch: { name?: string; icon?: MachineIcon }): void =>
    void client.call('machines.look', 'here', patch).then(
      (v) => {
        setMe(v as HereLook);
        setSaid(undefined);
      },
      (err: unknown) => setSaid(err instanceof Error ? err.message : String(err)),
    );
  const rename = (): void => {
    const name = naming?.trim();
    setNaming(undefined);
    if (name && name !== me.name) look({ name });
  };
  const iconNow = me.icon ?? 'auto';
  const menu: ActionItem[] = [
    { label: 'Rename…', icon: 'pencil', onSelect: () => setNaming(me.name) },
    {
      label: 'Icon',
      mark: <MachineMark machine={mark} size={13} />,
      separate: true,
      submenu: ICON_CHOICES.map((choice) =>
        choice.value === 'auto'
          ? { label: 'Its Own', mark: <MachineMark machine={{ ...mark, icon: 'auto' }} size={13} />, checked: iconNow === 'auto', onSelect: () => look({ icon: 'auto' }) }
          : { label: choice.label, icon: choice.value as IconName, checked: iconNow === choice.value, separate: ICON_CHOICES[1] === choice, onSelect: () => look({ icon: choice.value }) },
      ),
      onSelect: () => undefined,
    },
  ];
  return (
    <div className={c.computer} data-machine="here">
      <MachineMark machine={mark} />
      <div className={c.main}>
        <div className={c.nameLine}>
          {naming !== undefined ? (
            <input className={c.nameInput} aria-label="Name" value={naming} autoFocus onChange={(e) => setNaming(e.target.value)} onBlur={rename} onKeyDown={(e) => (e.key === 'Enter' ? rename() : e.key === 'Escape' ? setNaming(undefined) : undefined)} maxLength={64} />
          ) : (
            <span className={c.name} title="Rename" role="button" tabIndex={0} onClick={() => setNaming(me.name)} onKeyDown={(e) => (e.key === 'Enter' ? setNaming(me.name) : undefined)}>
              {me.name}
            </span>
          )}
          <span className={c.kind}>{here}</span>
        </div>
        <div className={c.kind}>Your other devices and your phone show this name.</div>
        {said ? <div className={c.kind}>{said}</div> : null}
      </div>
      <div className={c.side}>
        <ActionsDropdown items={menu}>
          <IconButton icon="more" label={`More for ${me.name}`} />
        </ActionsDropdown>
      </div>
    </div>
  );
}

/** Asked once when a computer without the app is added (BLG-1440): may it be one of your computers on your friends network too? */
function AskStandIn({ machine, onDone }: { machine: MachineView; onDone: () => void }) {
  const { client } = useBeluga();
  const [said, setSaid] = useState<string | undefined>();
  const answer = (allow: boolean): void => {
    if (!allow) return onDone();
    void client.call('machines.standIn', machine.id, true).then(onDone, (err: unknown) => setSaid(err instanceof Error ? err.message : String(err)));
  };
  return (
    <div className={c.add} data-testid="stand-in-ask">
      <div className={c.headText}>Let {machine.name} be one of your computers on your friends network?</div>
      <div className={c.kind}>It’s always on, so friends reach you while your Macs and PCs sleep. A copy of your account’s key goes to {machine.name} over your end-to-end link, and your friends and chats follow it there.</div>
      {said ? <div className={s.note}>{said}</div> : null}
      <div className={c.addRow}>
        <Button variant="quiet" onClick={() => answer(false)}>
          Not Now
        </Button>
        <Button variant="primary" onClick={() => answer(true)}>
          Let It
        </Button>
      </div>
    </div>
  );
}

/** How often a device updating from here is asked how it goes (BLG-1433). */
const FOLLOW_UPDATE_MS = 2_000;

/** One computer: icon, name (rename in place), kind, status and load, health with fixes, and •••. */
function Computer({ machine, onChange }: { machine: MachineView; onChange: () => void }) {
  const { client } = useBeluga();
  const [naming, setNaming] = useState<string | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  const [asked, setAsked] = useState<UpdateAnswer | undefined>();
  const [askSecrets, setAskSecrets] = useState(false);
  const sameEnv = useApp((st) => st.prefs.sameEnvOnDevices !== false);
  const fail = (err: unknown): void => setSaid(err instanceof Error ? err.message : String(err));
  const [sshStatus, sshChanged] = useSshStatus(client);
  const [modelsUsed, modelsChanged] = useModelsHere(client);
  const look = (patch: { name?: string; icon?: MachineIcon }): void =>
    void client.call('machines.look', machine.id, patch).then(() => {
      setSaid(undefined);
      onChange();
    }, fail);
  const rename = (): void => {
    const name = naming?.trim();
    setNaming(undefined);
    if (name && name !== machine.name) look({ name });
  };
  // A device with the app updates with its own updater (BLG-1433): followed here until it's back.
  const [following, setFollowing] = useState(false);
  const update = (mode: 'ask' | 'when-idle' | 'now'): void =>
    void client.call('machines.update', machine.id, mode).then((a) => {
      const answer = a as UpdateAnswer;
      setAsked(answer.state === 'busy' ? answer : undefined);
      setSaid(answer.message);
      setFollowing(Boolean(machine.peer) && (answer.state === 'updating' || answer.state === 'waiting'));
    }, fail);
  const updating = following ? appUpdateWords(machine.name, machine.info?.appUpdate, machine.status === 'online') : undefined;
  useEffect(() => {
    if (!following) return;
    // Back on this Beluga's version: it's in Runs on again.
    if (machine.status === 'online' && !machine.readOnly) {
      setFollowing(false);
      setSaid(`${machine.name} is up to date and back in Runs on.`);
      return;
    }
    const phase = machine.info?.appUpdate?.phase;
    if (phase === 'current' || phase === 'error') return setFollowing(false);
    const timer = setInterval(() => void client.call('machines.reach', machine.id).then(onChange, () => undefined), FOLLOW_UPDATE_MS);
    return () => clearInterval(timer);
  }, [following, machine.status, machine.readOnly, machine.info?.appUpdate?.phase]);
  const secrets = (on: boolean): void =>
    void client.call('machines.secrets', machine.id, on).then(() => {
      setAskSecrets(false);
      setSaid(on ? `Your secrets now follow you to ${machine.name}.` : `Your secrets no longer go to ${machine.name}; the ones there stay.`);
      onChange();
    }, fail);
  // One of your computers on your friends network too (BLG-1440/1486): asked when it was added, changed here.
  const standIn = (allow: boolean): void =>
    void client.call('machines.standIn', machine.id, allow).then(() => {
      setSaid(allow ? `${machine.name} is on your friends network too, so friends reach you while your Macs and PCs sleep.` : `${machine.name} leaves your friends network; its copy of your account’s key goes.`);
      onChange();
    }, fail);
  const forget = (): void =>
    void client.call('machines.forget', machine.id).then(() => {
      setSaid(undefined);
      onChange();
    }, fail);
  // Its ••• : each row with its icon; Icon ▸ shows each choice as it looks, the one in use ticked at the end.
  const iconNow = machine.icon ?? 'auto';
  const menu: ActionItem[] = [
    { label: 'Rename…', icon: 'pencil', onSelect: () => setNaming(machine.name) },
    {
      label: 'Icon',
      mark: <MachineMark machine={machine} size={13} />,
      separate: true,
      submenu: ICON_CHOICES.map((choice) =>
        choice.value === 'auto'
          ? { label: 'Its Own', hint: kindLine(machine), mark: <MachineMark machine={{ ...machine, icon: 'auto' }} size={13} />, checked: iconNow === 'auto', onSelect: () => look({ icon: 'auto' }) }
          : { label: choice.label, icon: choice.value as IconName, checked: iconNow === choice.value, separate: ICON_CHOICES[1] === choice, onSelect: () => look({ icon: choice.value }) },
      ),
      onSelect: () => undefined,
    },
    ...(machine.peer ? [] : [{ label: 'Be Me While My Devices Sleep', icon: 'power' as const, separate: true, checked: machine.standsIn === true, onSelect: () => standIn(machine.standsIn !== true) }]),
    // A device with the app keeps your variables by itself while the same .env files and variables are on (BLG-1418).
    ...(machine.peer && sameEnv ? [] : [{ label: machine.secrets ? 'Stop Syncing My Secrets' : 'Keep My Secrets in Sync…', icon: 'lock' as const, ...(machine.peer ? { separate: true } : {}), onSelect: () => (machine.secrets ? secrets(false) : setAskSecrets(true)) }]),
    // Real ssh to it through Beluga (BLG-1531).
    ...sshRows({ client, machine, status: sshStatus, say: setSaid, changed: sshChanged }),
    // Its local models in this Mac's picker (BLG-1532).
    ...modelsRows({ client, machine, used: modelsUsed, say: setSaid, changed: modelsChanged }),
    { label: `Forget ${machine.name}`, icon: 'trash', danger: true, separate: true, onSelect: forget },
  ];
  const health = healthOf(machine);
  // What Set Up does there (gh, Claude Code: BLG-1408) is one action, not commands to copy; the rest keeps its fix.
  const setUp = useSetUp(client, machine.id, onChange);
  const notReady = machine.status === 'online' && !machine.readOnly ? notReadyOf(machine.info) : [];
  const fixes = health.filter((h) => !h.ok && h.fix && !notReady.some((n) => n.item === h.key));
  const showSetUp = notReady.length > 0 && !(setUp.run && (setUp.run.state === 'running' || setUp.run.state === 'waiting'));
  const tone = machine.status === 'online' ? (machine.readOnly ? 'warn' : 'ok') : 'muted';
  return (
    <div className={c.computer} data-machine={machine.id}>
      <MachineMark machine={machine} />
      <div className={c.main}>
        <div className={c.nameLine}>
          {naming !== undefined ? (
            <input className={c.nameInput} aria-label="Name" value={naming} autoFocus onChange={(e) => setNaming(e.target.value)} onBlur={rename} onKeyDown={(e) => (e.key === 'Enter' ? rename() : e.key === 'Escape' ? setNaming(undefined) : undefined)} maxLength={64} />
          ) : (
            <span className={c.name} title="Rename" role="button" tabIndex={0} onClick={() => setNaming(machine.name)} onKeyDown={(e) => (e.key === 'Enter' ? setNaming(machine.name) : undefined)}>
              {machine.name}
            </span>
          )}
          <span className={c.kind}>{kindLine(machine)}</span>
          {machine.closed ? <span className={c.kind}>Doesn’t run your other devices’ work</span> : null}
        </div>
        {machine.secrets ? (
          <div className={c.kind}>
            <Icon name="lock" size={11} /> Your secrets sync with it
          </div>
        ) : null}
        <div className={c.load}>
          <Dot tone={tone} />
          {loadLine(machine)}
        </div>
        {health.length ? (
          <div className={c.health}>
            {health.map((h) => (
              <span key={h.key} className={h.ok ? c.ok : c.notOk}>
                <Icon name={h.ok ? 'check' : 'alert'} size={11} />
                {h.label}
                {h.usage ? ` · ${h.usage}` : ''}
              </span>
            ))}
          </div>
        ) : null}
        <Work machine={machine} />
        {showSetUp ? (
          <div className={c.fix} data-testid="setup-needed">
            {itemsWords(notReady.map((n) => n.item))} {notReady.length > 1 ? 'aren’t' : 'isn’t'} ready on {machine.name}
          </div>
        ) : null}
        {setUp.error ? <div className={c.fix}>{setUp.error}</div> : null}
        {fixes.map((h) => (
          <div key={h.key} className={c.fix}>
            {h.fix!.words}
            {h.fix!.command ? (
              <>
                : <code>{h.fix!.command}</code>
                <Button size="small" variant="quiet" icon="copy" onClick={() => void copyText(h.fix!.command!)}>
                  Copy
                </Button>
              </>
            ) : null}
          </div>
        ))}
      </div>
      <div className={c.side}>
        {showSetUp ? (
          <Button size="small" variant="primary" icon="wrench" onClick={setUp.start} disabled={setUp.starting}>
            {setUp.starting ? 'Starting…' : 'Set Up'}
          </Button>
        ) : null}
        {machine.update === 'computer' && (!machine.peer || machine.info?.updatesApp) && !following ? (
          <Button size="small" onClick={() => update('ask')}>
            Update It
          </Button>
        ) : null}
        <ActionsDropdown items={menu}>
          <IconButton icon="more" label={`More for ${machine.name}`} />
        </ActionsDropdown>
      </div>
      {setUp.run && setUp.run.state !== 'done' ? <SetUpSteps client={client} id={machine.id} run={setUp.run} onAgain={setUp.start} /> : null}
      {askSecrets ? (
        <div className={c.said}>
          Your own variables (Settings › Environment) go to {machine.name} over your end-to-end link, and every change follows, both ways. Never into a log.{' '}
          <Button size="small" variant="primary" onClick={() => secrets(true)}>
            Keep Them in Sync
          </Button>{' '}
          <Button size="small" variant="quiet" onClick={() => setAskSecrets(false)}>
            Not Now
          </Button>
        </div>
      ) : null}
      {updating || said ? (
        <div className={c.said} data-testid="update-said">
          {updating ?? said}{' '}
          {asked ? (
            <>
              <Button size="small" onClick={() => update('when-idle')}>
                When They’re Done
              </Button>{' '}
              <Button size="small" variant="quiet" onClick={() => update('now')}>
                Now
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What runs on a computer now, each opening its page there (BLG-784): its chat, files, terminal and changes. */
function Work({ machine }: { machine: MachineView }) {
  const { ui } = useBeluga();
  const actions = useActions();
  const work = (machine.info?.work ?? []).flatMap((w) => {
    const page = pageOfChannel(w.channel);
    return page ? [{ ...w, page }] : [];
  });
  if (!work.length || machine.status !== 'online') return null;
  const open = (page: NonNullable<ReturnType<typeof pageOfChannel>>): void => {
    ui.patch({ settings: undefined });
    actions.run({ type: 'view', view: onMachine(machine.id, page) });
  };
  return (
    <div className={c.work}>
      {work.map((w) => (
        <Button key={w.channel} size="small" variant="quiet" icon="branch" onClick={() => open(w.page)} aria-label={`Open ${w.worktree} on ${machine.name}`}>
          {w.worktree} · {w.project}
        </Button>
      ))}
    </div>
  );
}
