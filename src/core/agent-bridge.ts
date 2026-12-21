import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PeerSummary, RoomBridge } from '../agent/types.js';
import type { GatewayBridge } from '../agent/gateway-tools.js';
import type { TaskView } from './gateway/model.js';
import { isDevicePeer } from './gateway/devices.js';
import { gatewayOf, needGateway } from './gateway/registry.js';
import { networkOf } from './network.js';
import { agentMessage, findFriend } from './agent-message.js';
import { GRANT_INFO, externalRequester } from './trust.js';
import type { MessageVia, PeerInfo } from '../protocol.js';
import type { Session } from './session.js';
import { type ResolvedPeer, noPeerMessage, resolvePeer, sharedOwnersOutsideRoom } from './peer-resolve.js';
import { cannotTake } from '../net/mesh/features.js';
import { PROJECT_DIR } from '../shared/scratch-dir.js';
import { factoriesOf, factoryCall } from '../factory/host.js';
import type { ItemEnding } from '../shared/factory.js';
import { placesBridge } from '../machines/continue-on-agent.js';
import { factoryTurnOf, runSettingsBridge } from './run-settings.js';

/** Where your Claude writes reports, and how they're announced to the room. */
export async function writeReport(session: Session, cwd: string, title: string, markdown: string): Promise<string> {
  const dir = path.join(cwd, PROJECT_DIR, 'reports');
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'report';
  const file = path.join(dir, `${stamp}-${slug}.md`);
  await fs.writeFile(file, markdown.startsWith('#') ? markdown : `# ${title}\n\n${markdown}`, 'utf8');
  const hit = session.locateShared(file);
  if (hit) {
    session.send({ kind: 'report', share: hit.share, path: hit.path, title }, { keep: true });
    session.send({ kind: 'focus', owner: session.selfId, share: hit.share, path: hit.path, actor: 'agent' });
  }
  return hit ? `${hit.share}/${hit.path}` : file;
}

/**
 * What your Claude may do to the room, exposed to it as MCP tools (see agent/tools.ts).
 * `channel`: the conversation a run works in. Several run at once, so each run's tools are bound
 * to its own (inChannel): its updates and questions never land in another conversation.
 */
export function createRoomBridge(session: Session, cwd: () => string, channel?: string): RoomBridge {
  const conversation = (): string => channel ?? session.host.currentChannel;
  const resolve = (name: string): ResolvedPeer => {
    const room = session.findPeer(name);
    if (room) return { peerId: room.peerId, name: room.name, where: 'room', room };
    const state = session.store.getState();
    const found = resolvePeer(state, session.selfId, name);
    if (!found) throw new Error(noPeerMessage(state, session.selfId, name));
    return found;
  };
  /** Someone in the room: the tools that only go through the room say which tool reaches them otherwise. */
  const requirePeer = (name: string, instead: string): PeerInfo => {
    const found = resolve(name);
    if (found.room) return found.room;
    throw new Error(`${found.name} is not in this room, so this tool can't reach them. ${instead.replaceAll('{name}', found.name)}`);
  };
  /** Whose folder: someone in the room, or a friend whose worktree (or folder) with that share is shared with you (over the network too). */
  const folderOwner = (name: string, share: string): string => {
    const found = resolve(name);
    if (found.room) return found.peerId;
    const state = session.store.getState();
    if (state.shared.some((w) => w.share === share && w.owner === found.peerId)) return found.peerId;
    if ((state.friendFolders ?? []).some((f) => f.name === share && f.owner === found.peerId)) return found.peerId;
    throw new Error(`${found.name} shares no folder or worktree "${share}" with you. Call list_peers to see what they share.`);
  };
  /** A file's frames have no label of their own: the words they show say who asked. */
  const viaWords = (words?: string): string | undefined => {
    const via = session.host.viaIn(conversation());
    return via ? `via ${via.name}${words ? `: ${words}` : ''}` : words;
  };
  return {
    selfName: () => session.store.getState().self?.name ?? 'me',
    sendChat: (text) => session.sendChat(text, true, conversation(), undefined, false, false, session.host.viaIn(conversation())),
    listPeers: () => session.store.getState().peers,
    askAgent: (name, prompt, project) => {
      const found = resolve(name);
      // The owner of a worktree shared with you over the network: their agent works there, over the link.
      const there = !found.room && project ? session.store.getState().shared.find((w) => w.owner === found.peerId && w.role === 'contribute' && (w.name === project || w.project === project)) : undefined;
      if (there) {
        session.remote.expectFrom(found.peerId);
        const via = session.host.viaIn(conversation());
        return session.askPeerAgent(found.peerId, found.name, prompt, { project, mirror: conversation(), ...(via ? { via } : {}) });
      }
      const peer = requirePeer(name, 'Use ask_person with person "{name}" to ask their agent over the Beluga network.');
      if (!peer.agent) return Promise.reject(new Error(`${peer.name} has no agent online`));
      // Their Claude may send files back for you: accept them without asking.
      session.remote.expectFrom(peer.peerId);
      const via = session.host.viaIn(conversation());
      return session.askPeerAgent(peer.peerId, peer.name, prompt, { ...(project ? { project } : {}), mirror: conversation(), ...(via ? { via } : {}) });
    },
    runOnPeer: (name, command, opts = {}) => {
      const peer = requirePeer(name, 'Use run_on with person "{name}" to run it on their computer over the Beluga network.');
      const via = session.host.viaIn(conversation());
      return session.runOnPeer(peer.name, command, { ...opts, viaAgent: true, channel: conversation(), ...(via ? { via } : {}) });
    },
    describePeers: () => describePeers(session),
    listPeerFiles: (name, share, p) => session.files.listFiles({ owner: folderOwner(name, share), share, path: p }),
    readPeerFile: async (name, share, p) => (await session.files.readFile({ owner: folderOwner(name, share), share, path: p })).content,
    // In a workspace's conversation, its own folder: the room's may be "/" when the app starts the daemon.
    writeReport: (title, markdown) => writeReport(session, (channel && session.workspaces?.inChannel(channel)?.path) || cwd(), title, markdown),
    reportUsage: (usage, agent) => session.updateUsage(usage, agent),
    opusAtFableLimit: () => session.store.getState().prefs.opusAtFableLimit,
    standIn: (model) => session.host.standIn(conversation(), model),
    note: (text) => session.store.dispatch({ type: 'system', channel: conversation(), text, level: 'info' }),
    getPeerFile: (name, file, saveTo, why) =>
      session.remote.getFileForAgent(requirePeer(name, 'Use get_file with person "{name}" to get a file from their computer over the Beluga network.').peerId, file, saveTo, viaWords(why), conversation()),
    sendFile: async (name, file, note) => {
      const found = resolve(name);
      if (found.room) return session.remote.sendFile(found.peerId, file, viaWords(note), conversation());
      return sendToFriend(session, found, file, viaWords(note), conversation());
    },
    gateway: gatewayBridge(session, channel),
    factoryAdmin: {
      admins: () => factoriesOf(session).filter((f) => f.you.role === 'admin').map((f) => ({ id: f.id, name: f.name })),
      call: async (method, args) => factoryCall(session, method, args),
      askVariable: (factory, project, name) => {
        const f = factoriesOf(session).find((x) => x.id === factory);
        const where = `${f?.name ?? 'the factory'} › ••• › Set Up…`;
        session.store.dispatch({ type: 'system', channel: conversation(), text: `Type the value of ${name} into ${where} (its secret field). Your agent never sees it.`, level: 'info' });
        return `Asked your user to type ${name} for project ${project} into ${where}, Beluga’s secret field. You won’t see the value; go on with the rest.`;
      },
    },
    factory: {
      list: () => factoriesOf(session),
      ending: async (factory, item) => ((await factoryCall(session, 'factory.item.ending', [factory, item])) ?? null) as ItemEnding | null,
    },
    places: placesBridge(session, channel),
    settings: runSettingsBridge(session, channel),
    factoryTurn: () => factoryTurnOf(session, channel),
    inChannel: (c) => createRoomBridge(session, cwd, c),
  };
}

/**
 * send_file to a friend outside the room (the owner of a worktree they shared with you, BLG-1246):
 * the offer goes over the Beluga network (core/friend-share). When it can't, the error says why.
 */
async function sendToFriend(session: Session, to: ResolvedPeer, file: string, note?: string, conversation?: string): Promise<string> {
  const friend = findFriend(to.peerId, session.store.getState().network.friends);
  if (!friend || !session.meshRoute) throw new Error(`${to.name} is not in this room and not your friend on the Beluga network, so a file can't reach them. Ask your user to invite them to the room.`);
  const old = cannotTake(friend.name, friend.beluga, 'share.file', friend.online);
  if (old) throw new Error(`${old} Until then, ask_person can ask their agent to get it another way.`);
  if (!friend.online) throw new Error(`${friend.name} is offline right now, and a file only goes while they're connected. Try again when they're back.`);
  try {
    return await session.remote.sendFile(to.peerId, file, note, conversation);
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (text === 'Not connected') throw new Error(`Couldn't reach ${friend.name} over the Beluga network just now. Try again in a moment.`);
    throw err;
  }
}

const isTransferId = (id: string): boolean => id.startsWith('x_');

/** Tasks between Claudes for your Claude's tools (agent/gateway-tools.ts), through the session's gateway. */
export function gatewayBridge(session: Session, channel?: string): GatewayBridge {
  const conversation = (): string => channel ?? session.host.currentChannel;
  const gw = () => needGateway(session);
  /** The external agent this run is for, if it is for one: what it asks of others says so. */
  const viaHere = (): { via?: MessageVia; viaFull?: boolean } => {
    const via = session.host.viaIn(conversation());
    return via ? { via, viaFull: session.host.externalLevel(externalRequester(via.id)) === 'full' } : {};
  };
  const told = (t: TaskView): string => {
    const target = t.kind === 'ask' ? `${t.peerName}'s agent` : `${t.peerName}'s computer`;
    const next = `Call wait_for with task "${t.id}" to wait for the answer, or end your turn saying you asked: the answer comes back into this conversation when it arrives.`;
    if (t.state === 'confirm') return `Task ${t.id}: your user is asked first ("Ask ${target}?"), because they haven't marked ${t.peerName} as trusted. ${next} (wait_for waits through their answer too.)`;
    if (isDevicePeer(t.peerId)) return `Task ${t.id} sent to ${t.peerName}, your user's own device (it runs as them, nobody is asked). ${next}`;
    const offline = t.steps.some((s) => s.includes('offline')) ? ` ${t.peerName} is offline right now; it goes out when they're back.` : '';
    return `Task ${t.id} sent to ${target}.${offline} ${next}`;
  };
  return {
    available: () => Boolean(gatewayOf(session)),
    whoCan: (need) => gw().whoCan(need),
    askPerson: (input) => told(gw().ask({ ...input, by: 'agent', conversation: conversation(), ...viaHere() })),
    runOn: (input) =>
      told(
        gw().ask({
          person: input.person,
          kind: 'run',
          ask: input.why ?? input.command,
          ...(input.why ? { summary: input.why } : {}),
          command: input.command,
          needs: ['shell'],
          by: 'agent',
          conversation: conversation(),
          ...viaHere(),
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.project ? { project: input.project } : {}),
          ...(input.timeoutSec ? { timeoutSec: input.timeoutSec } : {}),
        }),
      ),
    getFile: (input) =>
      told(
        gw().ask({
          person: input.person,
          kind: 'file',
          ask: input.why ?? `Send me ${input.path}`,
          ...(input.why ? { summary: input.why } : {}),
          path: input.path,
          by: 'agent',
          conversation: conversation(),
          ...viaHere(),
        }),
      ),
    messagePerson: (input) => {
      const state = session.store.getState();
      const friend = findFriend(input.person, state.network.friends);
      const inRoom = state.peers.some((p) => p.peerId !== session.selfId && p.name.toLowerCase() === input.person.trim().replace(/^@/, '').toLowerCase());
      if (!friend) {
        throw new Error(
          inRoom
            ? `${input.person} is in this room but is not your friend on the Beluga network, so a direct message can't reach them. Use send_chat to write to them here.`
            : `No friend called "${input.person}". Call who_can to see your friends, or ask your user to add them as a friend in Beluga.`,
        );
      }
      const me = state.self?.name ?? state.network.self?.name ?? 'Your friend';
      networkOf(session).sendDm(friend.peerId, agentMessage(me, input.text));
      session.store.dispatch({ type: 'system', text: `Sent ${friend.name} a direct message.`, level: 'info', channel: conversation() });
      const online = friend.online === false ? ` ${friend.name} is offline: they get it when they're back.` : '';
      return `Sent to ${friend.name} as a direct message from your user, marked as written by you. It is in your user's chat with ${friend.name} in Beluga.${online} Don't post it in this chat again.`;
    },
    answerQuestion: (task, answers) => {
      const t = gw().answer(task, answers, 'agent');
      if (t.answerDraft) return `Your user hadn't seen task ${t.id}, so they see your answer before it goes to ${t.peerName}'s agent (they can send it, change it, or let them decide). End your turn or call wait_for: the result comes back here.`;
      return `Answer sent to ${t.peerName}'s agent for task ${t.id}. Call wait_for to wait for the result (or end your turn: it comes back here).`;
    },
    // A transfer's id (x_…, from get_peer_file or send_file) is waited for, checked and cancelled the same way.
    waitFor: async (task, timeoutSec) => {
      if (isTransferId(task)) {
        await session.remote.transfers.wait(task, timeoutSec * 1000);
        return session.remote.transfers.describe(task);
      }
      await gw().wait(task, timeoutSec * 1000);
      return gw().describe(task);
    },
    check: (task) => (isTransferId(task) ? session.remote.transfers.describe(task) : gw().describe(task)),
    cancel: (task) => {
      if (isTransferId(task)) return session.remote.transfers.cancel(task, 'agent') ? `Transfer ${task} is cancelled: its partial file is deleted, and the other side is told.` : session.remote.transfers.describe(task);
      const t = gw().cancel(task);
      return `Task ${t.id} is ${t.state === 'cancelled' ? 'cancelled' : `already ${t.state}`}.`;
    },
  };
}

/**
 * Everyone in the room as your Claude sees them: what they offer and what they let you do. Then the
 * owners of worktrees shared with you who aren't in the room (BLG-1246), so their name is one it can use.
 */
export function describePeers(session: Session): PeerSummary[] {
  const state = session.store.getState();
  const lets = (peerId: string) => {
    const grant = state.granted[peerId];
    return grant ? { lets_you: { trust: grant.level, means: GRANT_INFO[grant.level].detail } } : {};
  };
  const workspaces = (peerId: string) =>
    state.shared.filter((w) => w.owner === peerId).map((w) => ({ name: w.name, project: w.project, role: w.role === 'contribute' ? 'can ask their agent there' : 'follow only' }));
  const room = state.peers.map((p): PeerSummary => {
    const you = p.peerId === session.selfId;
    return {
      name: p.name,
      you,
      agent: p.agent,
      shares: p.shares.map((s) => s.name),
      projects: p.projects ?? [],
      workspaces: workspaces(p.peerId),
      ...(!you ? lets(p.peerId) : {}),
    };
  });
  const away = sharedOwnersOutsideRoom(state, session.selfId).map(
    (o): PeerSummary => ({
      name: o.name,
      you: false,
      agent: false,
      in_room: false,
      reach: NOT_IN_ROOM,
      shares: state.shared.filter((w) => w.owner === o.peerId).map((w) => w.share),
      projects: [],
      workspaces: workspaces(o.peerId),
      ...lets(o.peerId),
    }),
  );
  return [...room, ...away];
}

/** What reaches a friend outside the room, for list_peers. */
const NOT_IN_ROOM =
  'Not in the room: they shared a worktree with you over the Beluga network. send_file, list_peer_files and read_peer_file (with their worktree share), and ask_agent with project=<their worktree> work. For anything else use ask_person, run_on or get_file.';
