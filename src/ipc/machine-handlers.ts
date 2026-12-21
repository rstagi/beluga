import { experimentOn } from '../shared/experiments.js';
import type { Session } from '../core/session.js';
import os from 'node:os';
import { placeNewWork } from '../machines/placement.js';
import { chosenAgent } from '../core/settings.js';
import { machinesOf, needMachines } from '../machines/registry.js';
import type { Machines } from '../machines/machines.js';
import { keepRunningDeps, keepRunningStatus, setKeepRunning } from '../machines/keep-running.js';
import { serviceEnv } from '../cli/service.js';
import { copyViewOf, hardwareMarkHere, keepHere } from '../machines/copy-check.js';
import { makeItMine, startFresh } from '../machines/copy-choice.js';
import { platformHere } from '../machines/machines.js';
import { kindHere } from '../machines/kind.js';
import { computerName } from '../core/computer-name.js';
import { belugaHome } from '../core/home.js';
import { readyingOf } from '../machines/ready.js';
import { currentAsker } from '../core/client-context.js';
import { setupWatchOf } from '../machines/setup-registry.js';
import { runOnHere } from '../machines/run-on.js';
import { envHere, needEnvSend, receiveEnv } from '../machines/env-send.js';
import { checkDrop, downloadThere, readPieceHere, receivePiece, sendPiece } from '../machines/uploads.js';
import { placeFolder, walkFolder } from '../machines/upload-folders.js';
import { editorHere } from '../machines/open.js';
import { PREVIEW_PX, previewHere } from '../machines/previews.js';
import { execHere } from '../machines/exec.js';
import { type AskHereDeps, askHere, askOutcome, askStop } from '../machines/ask-here.js';
import { DEFAULT_DOWNLOAD_DIR } from '../core/downloads.js';
import { existsSync } from 'node:fs';
import { portsByFolder } from '../workspaces/ports.js';
import { type MachinePort, type MachinePorts, needForwarder } from '../machines/forward.js';
import { FACTORY_NOT_READY } from '../shared/factory.js';
import { desktopHandlers } from '../machines/desktop/handlers.js';
import { desktopHere } from '../machines/desktop/host.js';
import { DesktopBridge } from '../machines/desktop-bridge.js';
import { DemoDesktops } from '../machines/desktop/demo.js';
import { isDemoMachine } from '../machines/demo.js';
import { installedVersion } from '../core/version.js';
import { modelsHere } from '../machines/models-here.js';
import { authorizeHere, openProxy, setUpSsh, sshDepsOf, sshHere, sshStatus } from '../machines/ssh-access.js';

let demoKept: DemoDesktops | undefined;
const demoDesktops = (): DemoDesktops => (demoKept ??= new DemoDesktops());

const bridges = new WeakMap<object, DesktopBridge>();
/** This screen's desktop bridge (BLG-1535): made on first use, carried over the session's Forwarder. */
function desktopBridgeOf(s: object): DesktopBridge {
  let b = bridges.get(s);
  if (!b) {
    b = new DesktopBridge({
      open: (id, port) => needForwarder(s).openPort(id, port),
      using: (id) => void needMachines(s).door.call(id, 'machines.desktop.status', [id]).catch(() => undefined),
    });
    bridges.set(s, b);
  }
  return b;
}

/** What isn't built yet answers in plain words. */
const notReady = (): never => {
  throw new Error(FACTORY_NOT_READY);
};

/** On a computer: each worktree's listening ports, from one look at the OS, and its live previews' server. */
async function machinePorts(
  state: { readonly projects: readonly { readonly workspaces: readonly { readonly id: string; readonly path: string }[] }[] },
  preview?: { readonly port: number; readonly roots: readonly string[] },
): Promise<MachinePorts> {
  const workspaces = state.projects.flatMap((p) => p.workspaces).filter((w) => w.path);
  const byFolder = await portsByFolder([...new Set(workspaces.map((w) => w.path))]);
  const seen = new Set<string>();
  const ports = workspaces.flatMap((w): MachinePort[] => {
    if (seen.has(w.path)) return [];
    seen.add(w.path);
    return [...(byFolder.get(w.path) ?? []).map((p) => ({ workspaceId: w.id, port: p.port, name: p.name })), ...(preview?.roots.includes(w.path) ? [{ workspaceId: w.id, port: preview.port, name: 'Live preview' }] : [])];
  });
  return { worktrees: workspaces.map((w) => w.id), ports };
}

/** Live previews' server here, when previews are on and one is live (their code isn't loaded otherwise). */
async function previewServing(s: Session): Promise<{ readonly port: number; readonly roots: readonly string[] } | undefined> {
  if (!experimentOn(s.store.getState().prefs.experiments, 'previews')) return undefined;
  const { previews } = await import('../preview/manager.js');
  return previews().serving();
}

/** This computer's 1-minute load per core, as a computer reports its own. */
const hereLoad = (): number => Math.round(((os.loadavg()[0] ?? 0) / Math.max(1, os.cpus().length)) * 100) / 100;
import type { Args, Method } from './api.js';

/** What each `machines.*` method does (see machine-api.ts). Results carry no keys beyond a pairing's own link and code. */

type MachineMethod = Extract<Method, `machines.${string}`>;
type MachineHandlers = { readonly [M in MachineMethod]: (s: Session, ...args: Args<M>) => unknown };

/** A job from your agent on another device of yours (BLG-1420): a quiet chat of its own here, and its answer. */
/**
 * Your phone leaves an ask for a computer it can't reach (BLG-1432): it waits in this Mac's outbox,
 * shows on the phone's Home under Waiting to send, and goes now if this Mac reaches the computer,
 * else at its next welcome.
 */
function leaveForMachine(machines: Machines, id: string, method: string, args: readonly unknown[]): { waiting: string } {
  if (!machines.list().some((m) => m.id === id)) throw new Error('That computer isn’t one of yours here');
  const waiting = machines.outbox.add(id, method, args);
  machines.door.flush(id);
  return { waiting };
}

function askDeps(s: Session): AskHereDeps {
  return {
    projects: () => s.store.getState().projects.map((p) => ({ id: p.id, name: p.name })),
    newChat: async (projectId, title) => {
      if (!s.workspaces) throw new Error("This device has no projects running yet, so it can't start a chat");
      const ws = await s.workspaces.newChat(projectId, title, undefined, { quiet: true });
      return ws ? `ws:${ws.id}` : undefined;
    },
    deliver: (delivery) => s.host.chatSends.deliverFromDevice(delivery),
    outcome: (message, ms, signal) => s.host.chatSends.outcome(message, ms, signal),
    end: (channel, why) => s.host.endIn(channel, why),
  };
}

export const MACHINE_HANDLERS = {
  'machines.pair.start': (s, how) => needMachines(s).pairStart(how ?? {}),
  'machines.pair.allow': (s) => needMachines(s).pairAllow(),
  'machines.pair.decline': (s) => needMachines(s).pairDecline(),
  'machines.nearby.list': (s) => machinesOf(s)?.nearbyList() ?? [],
  'machines.nearby.add': (s, id) => needMachines(s).nearbyAdd(id),
  'machines.pair.status': (s) => needMachines(s).pairStatus(),
  'machines.pair.cancel': (s) => needMachines(s).pairCancel(),
  'machines.invite.start': (s) => needMachines(s).inviteStart(),
  'machines.invite.status': (s) => machinesOf(s)?.inviteStatus() ?? {},
  'machines.invite.cancel': (s) => machinesOf(s)?.inviteCancel(),
  'machines.invite.use': (s, typed) => needMachines(s).inviteUse(typed),
  'machines.join.start': (s, ticket) => needMachines(s).joinStart(ticket),
  'machines.join.approve': (s) => needMachines(s).joinApprove(),
  'machines.join.cancel': (s) => needMachines(s).joinCancel(),
  'machines.ssh.hosts': (s) => needMachines(s).sshHosts(),
  'machines.ssh.pair': (s, host) => needMachines(s).sshPairStart(host),
  'machines.ssh.factorySetup': (s, host, name) => needMachines(s).sshFactorySetup(host, name),
  'machines.update': (s, id, mode) => needMachines(s).update(id, mode),
  'machines.appUpdate.report': (s, report) => needMachines(s).appUpdateReport(report),
  'machines.leftBehind': (s, ipc) => needMachines(s).leftBehind(ipc),
  'machines.look': (s, id, look) => needMachines(s).look(id, look),
  // Run New Work On as this device reads it: here on a computer, or when it names this device or one it doesn't know (BLG-836).
  // Judged for your own agent (BLG-1325): a computer with only Codex signed in is ready when Codex is yours.
  'machines.placement': (s) => placeNewWork(runOnHere(s.store.getState().prefs.runOn, needMachines(s).runOnDevice()), needMachines(s).list(), { name: needMachines(s).hereName(), loadPerCore: hereLoad() }, { runtime: chosenAgent(s.store.getState().prefs).runtime }),
  // This computer: its kind for where work runs (BLG-1441), and its own row in Your Computers (BLG-1442) when it has any.
  'machines.here': async (s) => {
    const k = await kindHere();
    return { platform: platformHere(), kind: k.kind, ...(k.distro ? { distro: k.distro } : {}), ...(machinesOf(s)?.here() ?? {}) };
  },
  'machines.list': (s) => needMachines(s).list(),
  'machines.reach': async (s, id) => {
    const machines = needMachines(s);
    await machines.reach(id);
    return machines.list().find((m) => m.id === id) ?? null;
  },
  'machines.devices': (s) => needMachines(s).devicesInSet(),
  'machines.forget': (s, id) => needMachines(s).forget(id),
  // On a factory the asking member's GitHub token clones it (BLG-1568): who asks comes from the link's certificate, never an argument.
  'machines.ready.start': (s, origin, name, plastic) => readyingOf(s, () => machinesOf(s)?.hereName() ?? os.hostname()).start(origin, name, plastic, memberAsking()),
  'machines.ready.status': (s, id) => readyingOf(s).status(id) ?? null,
  'machines.ready.install': (s, id) => readyingOf(s).install(id),
  'machines.setup.start': (s, id, what) => setupWatchOf(s).start(id, what),
  'machines.setup.status': (s, id) => setupWatchOf(s).status(id),
  'machines.setup.paste': (s, id, code) => setupWatchOf(s).paste(id, code),
  'machines.setup.stop': (s, id) => setupWatchOf(s).stop(id),
  'machines.ports': async (s) => machinePorts(s.store.getState(), await previewServing(s)),
  'machines.forwards': (s) => s.store.getState().forwards,
  'machines.share': (s, wsId, port) => needForwarder(s).share(wsId, port),
  'machines.unshare': (s, wsId, port) => needForwarder(s).unshare(wsId, port),
  'machines.upload.put': (s, id, piece) => receivePiece(s, id, piece),
  'machines.upload.send': (s, id, n, file, off, opts) => sendPiece((method, args) => needMachines(s).door.call(id, method, args), n, file, off, opts?.env ? { env: true } : {}),
  'machines.upload.check': (_s, files) => Promise.all(files.map((f) => checkDrop(f))),
  'machines.upload.walk': (_s, dir) => walkFolder(dir),
  'machines.upload.folder': async (s, id, name, files) => (await needMachines(s).door.call(id, 'machines.upload.place', [name, files])) as { path: string },
  'machines.upload.place': (_s, name, files) => placeFolder(name, files),
  'machines.download.piece': (_s, file, off) => readPieceHere(file, off),
  'machines.exec': (s, command, opts) => execHere({ command, ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(opts?.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) }, { store: s.store }),
  'machines.ask': (s, ask) => askHere(ask, askDeps(s)),
  'machines.ask.wait': (s, message, waitSec) => askOutcome(message, waitSec, askDeps(s)),
  'machines.ask.stop': (s, message) => askStop(message, askDeps(s)),
  'machines.download.thumb': (_s, file, px, have) => previewHere(file, px, have),
  'machines.download.preview': (s, id, file) => {
    const machines = needMachines(s);
    const name = machines.book.get(id)?.name ?? 'That computer';
    return machines.copies.preview(id, name, file, PREVIEW_PX, (method, args) => machines.door.call(id, method, args));
  },
  'machines.download.fetch': (s, id, file) => downloadThere((method, args) => needMachines(s).door.call(id, method, args), file, DEFAULT_DOWNLOAD_DIR),
  'machines.download.copy': (s, id, file, opts) => {
    const machines = needMachines(s);
    const name = machines.book.get(id)?.name ?? 'That computer';
    return machines.copies.fetch(id, name, file, (method, args) => machines.door.call(id, method, args), opts?.maxBytes ? { maxBytes: opts.maxBytes } : {});
  },
  'machines.editor': () => editorHere(process.env, (app) => existsSync(app === 'cursor' ? '/Applications/Cursor.app' : '/Applications/Visual Studio Code.app')),
  'machines.env.here': (s, wsId) => envHere(s.store.getState(), wsId),
  'machines.env.receive': (s, wsIds, files) => receiveEnv(s.store.getState(), wsIds, files),
  'machines.env.decide': (s, askId, choice) => needEnvSend(s).decide(askId, choice),
  'machines.env.always': (s) => needEnvSend(s).always(),
  'machines.env.forget': (s, root) => needEnvSend(s).forget(root),
  'machines.secrets': (s, id, on) => needMachines(s).keepSecrets(id, on),
  'machines.settingsSync': (s) => needMachines(s).settingsSync(),
  'machines.settingsSync.clear': (s) => needMachines(s).clearSettingsConflicts(),
  'machines.standIn': (s, id, allow) => needMachines(s).allowStandIn(id, allow),
  'machines.outbox': (s, id, channel) => needMachines(s).outbox.list(id, channel),
  'machines.outbox.add': (s, id, call) => leaveForMachine(needMachines(s), id, call.method, call.args),
  'machines.outbox.cancel': (s, id) => needMachines(s).outbox.cancel(id),
  'machines.copy': (s) => copyViewOf(s),
  'machines.copy.keepHere': (s) => keepHere(s, belugaHome()),
  'machines.copy.makeMine': (s) => makeItMine(s, belugaHome(), { name: computerName(), platform: platformHere(), mark: hardwareMarkHere() }),
  'machines.copy.startFresh': (s) => startFresh(s, belugaHome(), { name: computerName(), platform: platformHere(), mark: hardwareMarkHere() }),
  'machines.keepRunning': (s) => keepRunningStatus(keepRunningDeps(s, belugaHome(), serviceEnv)),
  'machines.keepRunning.set': (s, choice) => setKeepRunning(keepRunningDeps(s, belugaHome(), serviceEnv), choice),
  // A computer's desktop (BLG-1534): Xvnc on 127.0.0.1 there, started on request; another computer's goes over your device link.
  ...desktopHandlers({ desktop: desktopHere, bridge: desktopBridgeOf, demo: { is: isDemoMachine, desktops: demoDesktops } }),
  // SSH keys and local models reach a computer through one-port tunnels (forward.ts openPort).
  // On the computer itself, its own id: the key goes into its authorized_keys; from this Mac, it's asked there.
  'machines.ssh.authorize': (s, id, key) => (id === needMachines(s).here().id ? authorizeHere(key) : needMachines(s).door.callAnyway(id, 'machines.ssh.authorize', [id, key], installedVersion()).then(Boolean)),
  'machines.ssh.here': () => sshHere(),
  'machines.ssh.status': (s) => sshStatus(sshDepsOf(s)),
  'machines.ssh.setUp': (s, id, include) => setUpSsh(sshDepsOf(s), id, include === true),
  'machines.ssh.proxy': (s, target) => openProxy(sshDepsOf(s), target),
  'machines.models.useHere': (s, id, remote) => modelsHere(s).useHere(id, remote),
  'machines.models.stop': (s, id) => modelsHere(s).stop(id),
  'machines.models.list': (s) => modelsHere(s).list(),
  'machines.models.key': (s, id) => modelsHere(s).key(id),
} satisfies MachineHandlers;

/** The factory member asking, from their link's certificate (undefined: not a member). */
const memberAsking = (): string | undefined => {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
};
