import { asActingAgent } from '../acting-agent.js';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TASK_FEATURES } from '../../net/mesh/features.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { type Chat, chatOf } from '../chat/launch.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { loadSettings, saveSettings } from '../settings.js';
import type { Store } from '../store.js';
import { pretendSystem } from './demo-system.js';
import { Gateway, type MeshNode } from './gateway.js';
import { attachGateway, detachGateway } from './registry.js';
import { boardOf } from '../board/registry.js';
import type { ApproveOpts, Pending } from './serve.js';
import { machinesOf } from '../../machines/registry.js';
import { ownWorkOf } from '../../machines/own-work.js';
import { OwnAsks } from './own-asks.js';
import { ownDevicesPort } from '../../machines/own-devices.js';
import { installedVersion } from '../version.js';
import { computerName } from '../computer-name.js';

/**
 * Start the gateway for the daemon (the Mac app's Beluga): tasks between Claudes over today's
 * room at once, and over the Beluga network whenever it's on. The demo keeps its tasks in a
 * temporary folder; otherwise they live in ~/.beluga/tasks/.
 */

/** The session's chats, while the network is on. */
const chatIn = (session: Session): Chat | undefined => {
  try {
    return chatOf(session);
  } catch {
    return undefined;
  }
};

/** The mesh node as the gateway sees it; `own`: your other computers, which reach a friend this one isn't linked to (BLG-1486). */
export function meshNode(mesh: Mesh, own?: OwnAsks): MeshNode {
  return {
    get peerId() {
      return mesh.peerId;
    },
    isFriend: (id) => mesh.isFriend(id),
    isLinked: (id) => mesh.isLinked(id) || own?.linkedVia(id) !== undefined,
    sendGateway: (id, payload) => mesh.sendGateway(id, payload) || Boolean(own?.relay(id, payload)),
    nameFor: (id) => mesh.nameFor(id),
    belugaOf: (id) => mesh.belugaOf(id),
    post: (conversation, text, extras) => void mesh.post(conversation, text, extras),
    shares: (conversation, id) => mesh.shares(conversation, id),
    mail: (id, t, payload) => mesh.mail(id, t, payload),
    get mailAfterMs() {
      return mesh.mailAfterMs;
    },
    listen: ({ frame, link, leaving }) => {
      mesh.on('gateway', frame);
      mesh.on('link', link);
      const offLeaving = leaving ? mesh.onLeaving(leaving) : () => undefined;
      // Friends' Macs learn this one takes requests now (and no longer, once it stops listening).
      mesh.offer(TASK_FEATURES, true);
      return () => {
        mesh.off('gateway', frame);
        mesh.off('link', link);
        offLeaving();
        mesh.offer(TASK_FEATURES, false);
      };
    },
  };
}

/** A friend's ask on your computers (own-asks.ts), over this network's channel between them. */
function ownAsks(session: Session, mesh: Mesh, gateway: Gateway): OwnAsks {
  return new OwnAsks(
    {
      get self() {
        return mesh.deviceAddress;
      },
      send: (channel, payload, to) => mesh.sendOwn(channel, payload, to),
      // Read when asked: OwnWork starts with your devices (companion/launch.ts), after the gateway.
      target: (project) => ownWorkOf(session)?.askTarget(project) ?? mesh.deviceAddress,
      linkedVia: (peerId) => ownWorkOf(session)?.linkedVia(peerId),
    },
    { deliver: (from, raw) => gateway.onForwarded(from, raw), sendOut: (to, raw) => mesh.sendGateway(to, raw) },
  );
}

/** Ask through today's approval cards (linked to the task), with a way to take the question back (it's answered "no"). */
export function approvals(session: Pick<Session, 'host' | 'store'>): (kind: 'request' | 'tool', title: string, detail: string, peer: string, task?: string, opts?: ApproveOpts) => Pending {
  return (kind, title, detail, peer, task, opts = {}) => {
    const before = new Set(session.store.getState().approvals.map((a) => a.id));
    // A request from a chat points at that chat (its card is there); the rest at the room as before.
    let expired = false;
    const answer = session.host.ask(kind, title, detail, peer, opts.conversation ?? 'room', { ...(task ? { task } : {}), ...(opts.once ? { once: true } : {}), onExpired: () => (expired = true) });
    // ask() shows its card right away: find it, so it can be withdrawn.
    const id = session.store.getState().approvals.find((a) => !before.has(a.id))?.id;
    return { answer, withdraw: () => void (id && session.host.answerApproval('no', id)), expired: () => expired };
  };
}

export interface GatewayHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchGateway(host: GatewayHost): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-tasks-')) : path.join(belugaHome(), 'tasks');
  let note = host.demo ? 'a review of the landing page, or anything in my projects' : (loadSettings().askMeFor ?? '');
  let caps: unknown;
  let freely: readonly string[] = host.demo ? [] : (loadSettings().askFreely ?? []);
  const projects = (): Array<{ name: string; root: string }> => (session.workspaces?.manager.list ?? []).filter((p) => p.root && !p.error).map((p) => ({ name: p.name, root: p.root }));
  const gateway = new Gateway({
    store,
    dir,
    // The demo keeps its own (it never says yes to a big file); the real one shares the session's list and prompt.
    ...(host.demo ? {} : { transfers: session.remote.transfers }),
    scratch: dir,
    selfId: () => session.selfId,
    selfName: () => store.getState().self?.name ?? store.getState().network.self?.name ?? 'me',
    agent: () => session.backend,
    runs: (agent) => session.runsAgent(agent),
    approve: approvals(session),
    rulesFile: path.join(host.demo ? dir : belugaHome(), 'rules.json'),
    loadCaps: () => (host.demo ? caps : loadSettings().capabilities),
    saveCaps: (next) => {
      if (host.demo) caps = next;
      else saveSettings({ capabilities: next });
    },
    serveShell: (from, ask, hooks) => session.peerRun.serveTask(from, ask, hooks),
    runFolder: (from) => session.peerRun.defaultFolder(from),
    // The demo never looks at your real screen.
    ...(host.demo ? { system: pretendSystem() } : {}),
    resume: (channel, prompt, via) => {
      if (via) return asActingAgent(via, () => session.runFor(session.selfId, channel, prompt));
      // Your Claude asked from a friends' chat (BLG-207): it carries on there, and answers in the chat.
      const chat = /^(dm|group):/.test(channel) ? chatIn(session) : undefined;
      if (chat?.claude.acts()) return chat.claude.continueWith(channel, prompt);
      const name = /^\[(?:beluga|klaud)\] (.+?) \(task/.exec(prompt)?.[1] ?? 'A reply came';
      store.dispatch({ type: 'system', text: `${name}. Your agent continues with it.`, channel });
      session.runFor(session.selfId, channel, prompt);
    },
    projectRoot: (name) => projects().find((p) => p.name === name)?.root,
    board: (project, friend, chat) => boardOf(session)?.forFriendIn(project, friend, chat),
    projects: () => (store.getState().prefs.friendWorktrees === 'ask' ? projects().map((p) => p.name) : []),
    // From disk each time: a sign-in or another computer of yours (settings sync) may have written it.
    loadNote: () => (host.demo ? note : (loadSettings().askMeFor ?? '')),
    saveNote: (text) => {
      note = text;
      if (!host.demo) saveSettings({ askMeFor: text || undefined });
    },
    loadAskFreely: () => (host.demo ? freely : (loadSettings().askFreely ?? [])),
    saveAskFreely: (peers) => {
      freely = peers;
      if (!host.demo) saveSettings({ askFreely: peers.length ? [...peers] : undefined });
    },
    notify: (e) => session.notifier.notify(e),
    // Your own devices (BLG-1414): the demo has none to reach.
    devices: () => {
      const machines = host.demo ? undefined : machinesOf(session);
      return machines ? ownDevicesPort(machines, { version: installedVersion() }) : undefined;
    },
    deviceName: () => computerName(),
    room: () => ({
      present: (id) => {
        const state = store.getState();
        return state.status === 'connected' && state.peers.some((p) => p.peerId === id && !p.guest);
      },
      send: (id, frame) => session.send({ kind: 'gateway', frame }, { to: id }),
    }),
  });
  attachGateway(session, gateway);
  // Commands friends run here through the room (run_on_peer) follow the same rules and capabilities.
  session.peerRun.useAccess({
    decide: (facts, trust) => gateway.rules.decide(facts, trust),
    remember: (facts, name, decision) => void gateway.rules.remember(facts, name, decision),
  });
  // Your other computers (BLG-1486): a friend's ask runs on one of them, once (own-asks.ts).
  let offOwn = (): void => undefined;
  const offNetwork = watchNetwork(session, (service) => {
    offOwn();
    offOwn = () => undefined;
    if (!service) {
      gateway.attachOwn(undefined);
      return gateway.detachMesh();
    }
    const mesh = service.mesh;
    const own = host.demo ? undefined : ownAsks(session, mesh, gateway);
    if (own) {
      const heard = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => void own.heard(e.from, e.channel, e.payload);
      mesh.on('own', heard);
      offOwn = () => mesh.off('own', heard);
    }
    gateway.attachOwn(own);
    gateway.attachMesh(meshNode(mesh, own));
  });
  let peers = store.getState().peers;
  const offPeers = store.subscribe(() => {
    const now = store.getState().peers;
    if (now === peers) return;
    peers = now;
    gateway.roomChanged();
  });
  return () => {
    offNetwork();
    offOwn();
    offPeers();
    session.peerRun.useAccess(undefined);
    detachGateway(session);
    gateway.stop();
    if (host.demo) rmSync(dir, { recursive: true, force: true });
  };
}
