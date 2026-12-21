import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { agentLabel } from '../../shared/agent-label.js';
import type { AgentRef } from '../../protocol.js';
import os from 'node:os';
import path from 'node:path';
import { asks } from '../../net/mesh/extras.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { assistantOf } from '../assistant/registry.js';
import { gatewayOf } from '../gateway/registry.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { loadSettings, saveSettings } from '../settings.js';
import type { Store } from '../store.js';
import { trustOf } from '../trust.js';
import { ChatClaude } from './claude.js';
import { ChatFiles } from './files.js';
import { retireMainChannel } from './main-channel.js';
import { AnswerRequests } from './requests.js';
import { localMentions, sharedProjects } from '../team/mentions.js';
import { namedTasks } from './named-tasks.js';
import { chatNotesOf } from '../calls/launch.js';

/**
 * Chats for the daemon (the Mac app's Beluga), whenever the network is on: files in chats and
 * Claudes called into chats (and, once, retiring the old main channel: BLG-1038). The demo keeps its files in a temporary
 * folder; otherwise they live in ~/.beluga/chat-files/.
 */

export interface Chat {
  readonly mesh: Mesh;
  readonly files: ChatFiles;
  readonly claude: ChatClaude;
  readonly requests: AnswerRequests;
  stop(): void;
}

const chats = new WeakMap<object, Chat>();

/** This session's chats, or a clear error while the network is off. */
export function chatOf(session: object): Chat {
  const chat = chats.get(session);
  if (!chat) throw new Error('Turn on talking with friends first');
  return chat;
}

export interface ChatHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: boolean;
}

/**
 * Start chats on a mesh: files and Claudes, mirrored into the store. `loadMain`: the old main
 * channel's id, if one was saved; it's retired now and `clearMain` forgets it (BLG-1038).
 */
export function startChat(opts: { mesh: Mesh; store: Store; session?: Session; dir: string; loadMain?: () => string | undefined; clearMain?: () => void }): Chat {
  const { mesh, store, session } = opts;
  const files = new ChatFiles({ mesh, dir: path.join(opts.dir, 'chat-files'), onState: (patch) => store.dispatch({ type: 'net_files', files: patch }) });
  // A message that goes to a mailbox carries its files in sealed pieces, and one that comes from one leaves them here (BLG-1565).
  mesh.setMailFiles({
    read: async (sha) => {
      const where = files.store.pathOf(sha);
      return where ? readFile(where) : undefined;
    },
    keep: (_from, sha, bytes) => void files.store.addData(`file-${sha.slice(0, 12)}`, bytes).catch(() => undefined),
  });
  const nameOf = (peerId: string): string => (peerId === mesh.peerId ? (mesh.summary().self?.name ?? 'you') : mesh.nameFor(peerId));
  const claude = new ChatClaude({
    mesh,
    files,
    // On your default agent (Claude when it can't), named by the one that answered (BLG-503).
    answer: session?.answersChats ? (req) => session.answerChat(req) : undefined,
    // You asking your own Claude: a real turn with its tools, in this chat (BLG-207).
    // It works in Your Mac's folder: only where that is (the Mac app's daemon).
    ...(session?.backend ? { act: (conversation: string, prompt: string, onStep?: (stepLine: string) => void) => session.host.runChat(conversation, prompt, onStep), canAct: () => Boolean(assistantOf(session)) } : {}),
    policy: () => store.getState().prefs.chatClaude,
    trustOf: (peerId) => trustOf(store.getState(), peerId),
    model: () => store.getState().prefs.model,
    ...(session ? { agent: () => session.agentRef } : {}),
    localize: (text) => localMentions(text, store.getState().board.issues),
    // A friend naming a task they know (BLG-1454): your Claude reads it, and a request about it runs in its repo.
    namedTasks: (text, peers) => {
      const st = store.getState();
      return namedTasks(text, {
        issues: st.board.issues,
        peers,
        shared: sharedProjects(st.team, peers),
        projectName: (id) => st.projects.find((p) => p.id === id && p.root)?.name,
        owner: st.self?.name ?? mesh.summary().self?.name ?? 'the owner',
      });
    },
    ...(session ? { notes: (conversation: string) => chatNotesOf(session, conversation) } : {}),
    handledFile: path.join(opts.dir, 'chat-claude.json'),
    onLive: (conversation, id, state, agent, progress) => store.dispatch({ type: 'net_live', conversation, state, live: { peerId: mesh.peerId, name: nameOf(mesh.peerId), for: id, since: Date.now(), agent, ...progress } }),
    onProblem: (conversation, text) => session?.notifier.notify({ kind: 'problems', title: `${agentLabel(session.agentRef, undefined, true, { capital: true })} couldn’t answer`, body: text, channel: conversation }),
  });
  // A friend's Claude answering your ask with something for their Mac: it goes there as your request (BLG-353).
  const requests = new AnswerRequests({
    mesh,
    ask: (input) => {
      const gateway = session && gatewayOf(session);
      if (!gateway) throw new Error('Tasks between agents are off here');
      return gateway.ask(input);
    },
    onProblem: (conversation, name, text) => session?.notifier.notify({ kind: 'problems', title: `Couldn’t send it to ${name}’s computer`, body: text, channel: conversation }),
    handledFile: path.join(opts.dir, 'chat-requests.json'),
  });
  // Someone's Claude is answering: only for an ask you have that called their Claude in.
  const onLive = (e: { conversation: string; from: string; for: string; state: 'thinking' | 'idle'; agent?: AgentRef; step?: string; steps?: number }): void => {
    const known = store.getState().network.messages[e.conversation]?.some((m) => m.id === e.for && asks(m, e.from));
    if (known || e.state === 'idle') store.dispatch({ type: 'net_live', conversation: e.conversation, state: e.state, live: { peerId: e.from, name: nameOf(e.from), for: e.for, since: Date.now(), ...(e.agent ? { agent: e.agent } : {}), ...(e.step ? { step: e.step } : {}), ...(e.steps ? { steps: e.steps } : {}) } });
  };
  mesh.on('live', onLive);
  const old = opts.loadMain?.();
  if (old) {
    retireMainChannel(mesh, old);
    opts.clearMain?.();
  }
  return {
    mesh,
    files,
    claude,
    requests,
    stop: () => {
      claude.stop();
      requests.stop();
      files.stop();
      mesh.off('live', onLive);
    },
  };
}

export function launchChat(host: ChatHost): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-chat-')) : belugaHome();
  let current: Chat | undefined;
  const off = watchNetwork(session, (service) => {
    if (current) {
      current.stop();
      chats.delete(session);
      current = undefined;
    }
    if (!service) return;
    current = startChat({
      mesh: service.mesh,
      store,
      session,
      dir,
      ...(host.demo ? {} : { loadMain: () => loadSettings().mainChannel, clearMain: () => saveSettings({ mainChannel: undefined }) }),
    });
    chats.set(session, current);
  });
  return () => {
    off();
    current?.stop();
    chats.delete(session);
    if (host.demo) rmSync(dir, { recursive: true, force: true });
  };
}
