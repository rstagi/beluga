import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_SCHEME, MAX_ATTACHMENT_BYTES, attachmentsDir } from '../attachments.js';
import { CHATS_PROJECT } from '../../workspaces/manager.js';
import { computerName } from '../computer-name.js';
import { belugaHome } from '../home.js';
import { watchNetwork } from '../network.js';
import type { Session } from '../session.js';
import { type Action, type LogItem, type Store, busyChannels, workEnded } from '../store.js';
import type { Workspace } from '../../workspaces/types.js';
import { familyIds } from '../threads/family.js';
import { parentIdOf } from '../threads/holder.js';
import type { SlackMsg } from './reactions.js';
import type { AgentEventKind } from '../../protocol.js';
import { chatLink } from '../../shared/chat-ref.js';
import { kindHereNow } from '../../machines/kind.js';
import { ownWorkOf } from '../../machines/own-work.js';
import type { Mesh } from '../../net/mesh/mesh.js';
import { slackFile } from './files.js';
import { type ComputerHere, pickComputer } from './pick.js';
import { findKeys } from '../../shared/key-detect.js';
import { SlackTurns, answerOf, asksForReply, chatTranscript, endReply, shipLine, toMrkdwn } from './report.js';
import { type SlackNet, SlackService } from './service.js';
import { existsSync } from 'node:fs';
import { deviceId } from '../../companion/devices.js';
import { currentAsker, runAsAsker } from '../client-context.js';
import { machinesOf } from '../../machines/registry.js';
import { attachFactoryExtension, hostFactoriesOf } from '../../factory/host.js';
import type { FactorySlackHere } from './factory-mentions.js';
import type { WhereComputer, WhereFactory } from './where.js';
import type { MentionRef } from './protocol.js';

/**
 * Start the Slack bot for the daemon (docs/slack.md): its tokens from ~/.beluga/slack.json, the
 * friends network for passing mentions on (when it's on), your computers for picking where one
 * starts, worktrees for the work, and the thread for what happened. The demo keeps it off: it has
 * no Slack.
 */

/** Reports remembered as sent (one per run's end, per approval, per question). */
const KEEP_SENT = 500;

const all = new WeakMap<object, SlackService>();
export const slackOf = (session: object): SlackService | undefined => all.get(session);
export function needSlack(session: object): SlackService {
  const s = all.get(session);
  if (!s) throw new Error('Slack lives in the Beluga desktop app (its daemon)');
  return s;
}

export function launchSlack(host: { readonly session: Session; readonly store: Store; readonly demo: boolean }): () => void {
  const { session, store } = host;
  let mesh: Mesh | undefined;
  const net = (): SlackNet | undefined => {
    const m = mesh;
    if (!m) return undefined;
    return {
      peerId: m.peerId,
      address: m.deviceAddress,
      myName: () => m.summary().self?.name ?? computerName(),
      isFriend: (p) => m.isFriend(p),
      friendName: (p) => m.summary().friends.find((f) => f.peerId === p)?.name,
      send: (p, frame) => m.sendSlack(p, frame),
      sendOwn: (channel, payload, to) => m.sendOwn(channel, payload, to),
      invite: async () => {
        const link = (await m.createInvite({ ttlMs: 60 * 60_000 })).link;
        if (!link) throw new Error('No invitation link');
        return link;
      },
      accept: async (link) => {
        const a = await m.accept(link);
        if (a.kind !== 'friend') throw new Error('That isn’t a friend invitation');
        return a.peerId;
      },
      removeFriend: (p) => m.removeFriend(p),
      pick: (project) => pickHere(session, m.deviceAddress, project),
    };
  };
  const projects = (): string[] => slackProjects(store.getState().projects);
  const turns = new SlackTurns(KEEP_SENT);
  // This Beluga is a factory: its members' mentions run here (factory-mentions.ts).
  const factory = host.demo || !existsSync(path.join(belugaHome(), 'factory', 'factory.json')) ? undefined : factorySlack(session, turns);
  const service = new SlackService({
    dispatch: (action) => store.dispatch(action),
    file: host.demo ? null : slackFile(belugaHome()),
    net,
    projects,
    start: async (project, brief, ask, msg, where) => {
      const ctl = session.workspaces;
      const p = store.getState().projects.find((x) => x.name === project && isRealProject(x));
      if (!ctl || !p) throw new Error(`${project} isn’t a project here`);
      const ws = await ctl.startWorktree(p.id, brief, (_prompt, rule, proj) => session.nameTask(ask || _prompt, rule, proj), { quiet: true, nameLater: true });
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    // An ask for no project: a plain chat, your own agent with Beluga's tools (Your Mac's, when they're in Chats).
    chat: async (brief, ask, msg, where) => {
      const ctl = session.workspaces;
      if (!ctl) throw new Error('Chats need the Beluga app');
      const ws = await ctl.startChat(CHATS_PROJECT, brief, undefined, { quiet: true, title: ask || brief });
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    saveImage: (bytes, ext) => saveSlackImage(session.selfId, bytes, ext),
    maxImageBytes: MAX_ATTACHMENT_BYTES,
    follow: (chat, text, msg, ask) => {
      const ws = session.workspaces?.manager.find(chat.replace(/^ws:/, ''));
      if (!ws || ws.archived) return false;
      const id = session.askOwnClaude(text, chat);
      if (id) turns.asked(chat, id, msg, asksForReply(ask));
      return id !== undefined;
    },
    chatLink: (chat) => (mesh ? chatLink({ owner: mesh.peerId, channel: chat }) : undefined),
    computer: () => (factory ? factory.name() : computerName()),
    kind: () => (factory ? 'server' : kindHereNow()?.kind === 'macbook' ? 'laptop' : 'desktop'),
    factories: () => memberOf(session),
    computers: () => (mesh ? computersOf(mesh) : []),
    handOff: (fid, m) => handOff(session, fid, m),
    ...(factory ? { factoryHere: factory } : {}),
  });
  if (factory) attachFactoryExtension(session, slackOnFactory(service, factory), 'slack');

  const onSlack = (from: string, payload: unknown): void => service.heardFriend(from, payload);
  const onOwn = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => void service.heardOwn(e.from, e.channel, e.payload);
  const onSibling = (e: { readonly address: string; readonly up: boolean }): void => {
    if (e.up) service.sibling(e.address);
  };
  const unwatch = watchNetwork(session, (svc) => {
    if (mesh) {
      mesh.off('slack', onSlack);
      mesh.off('own', onOwn);
      mesh.off('sibling', onSibling);
    }
    mesh = svc?.mesh;
    if (!mesh) return;
    mesh.on('slack', onSlack);
    mesh.on('own', onOwn);
    mesh.on('sibling', onSibling);
    service.networkUp();
  });

  const offReports = reportBack(store, service, turns, {
    selfId: () => mesh?.peerId ?? '',
    linkOf: (chat) => (mesh ? chatLink({ owner: mesh.peerId, channel: chat }) : undefined),
    ask: (title, detail, channel) => session.host.ask('request', title, detail, undefined, channel ?? 'room', { once: true, words: { yes: 'Send', no: 'No' } }),
    summarize: (content) => session.slackSummary(content),
    factory: factory !== undefined,
  });
  all.set(session, service);
  service.start();
  return () => {
    offReports();
    unwatch();
    if (mesh) {
      mesh.off('slack', onSlack);
      mesh.off('own', onOwn);
      mesh.off('sibling', onSibling);
    }
    service.stop();
    if (factory) attachFactoryExtension(session, undefined, 'slack');
    all.delete(session);
  };
}

/** A project with a folder of its own: never Chats (the sidebar's no-project chats), which has no root for a worktree. */
export const isRealProject = (p: { readonly id: string; readonly root: string }): boolean => p.id !== CHATS_PROJECT && Boolean(p.root);

/** The projects a Slack mention can go to, by name. */
export const slackProjects = (projects: readonly { readonly id: string; readonly name: string; readonly root: string }[]): string[] => projects.filter(isRealProject).map((p) => p.name);

/** A thread's image in the attachments folder, linked so your agent gets the picture (attachments.ts linkedImages). */
async function saveSlackImage(selfId: string, bytes: Uint8Array, ext: 'png' | 'jpg' | 'gif' | 'webp'): Promise<string> {
  const dir = attachmentsDir();
  await mkdir(dir, { recursive: true });
  const file = `slack-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${ext}`;
  await writeFile(path.join(dir, file), bytes, { mode: 0o600 });
  return `${ATTACHMENT_SCHEME}${selfId}/${file}`;
}

/** Which of your computers a mention for `project` starts on (pick.ts over what your computers said). */
function pickHere(session: Session, self: string, project?: string): string {
  const own = ownWorkOf(session);
  if (!own) return self;
  const here = own.here();
  const me: ComputerHere = { address: self, projects: here.projects, used: here.used };
  const others: ComputerHere[] = [...own.heardFrom()].map(([address, h]) => ({ address, projects: h.projects, used: h.used }));
  return pickComputer({ self: me, others, project, fallback: own.askTarget(project) });
}

/** Runs that end a Slack ask, and how its reaction ends. */
const ENDS: Readonly<Partial<Record<AgentEventKind, 'done' | 'failed'>>> = { done: 'done', error: 'failed', denied: 'failed' };
/** Run events that mean Claude is at work again (after an approval or an answer). */
const AT_WORK: ReadonlySet<AgentEventKind> = new Set(['started', 'text', 'tool', 'progress']);
/** How far up a thread tree the chat Slack started is looked for. */
const MAX_DEPTH = 8;

/** What reportBack needs from the daemon besides the store. */
interface ReportDeps {
  readonly selfId: () => string;
  readonly linkOf: (chat: string) => string | undefined;
  /** This Beluga is a factory: its members' threads hear the first summary only, and nothing after. */
  readonly factory: boolean;
  /** Ask the chat's owner in Beluga, with Send / No (a card where it ended, NeedsYou and the phone). No `channel`: wherever they are. */
  readonly ask: (title: string, detail: string, channel?: string) => Promise<'yes' | 'no' | 'always'>;
  /** The AI's summary of a chat's work for its thread (undefined: it couldn't). */
  readonly summarize: (content: string) => Promise<string | undefined>;
}

/** Every workspace here. */
const allWorkspaces = (store: Store): Workspace[] => store.getState().projects.flatMap((p) => p.workspaces);

/** The chat above `channel` that has a Slack thread (itself, the chat a worktree is in, or a thread's parent at any depth). */
export function slackRootOf(all: readonly Workspace[], channel: string, hasThread: (chat: string) => boolean): string | undefined {
  const byId = new Map(all.map((w) => [w.id, w]));
  let at = channel;
  for (let i = 0; i <= MAX_DEPTH && at.startsWith('ws:'); i++) {
    if (hasThread(at)) return at;
    const w = byId.get(at.slice(3));
    const up = w ? (parentIdOf(w) ?? w.chat ?? (w.external ? undefined : w.inChat)) : undefined;
    if (!up) return undefined;
    at = `ws:${up}`;
  }
  return undefined;
}

/** Whether a thread or worktree under `chat` still works (its summary waits for them). */
function familyBusy(store: Store, chat: string): boolean {
  if (!chat.startsWith('ws:')) return false;
  const busy = busyChannels(store.getState().log);
  return familyIds(allWorkspaces(store), chat.slice(3)).some((id) => busy.has(`ws:${id}`));
}

/** Claude's newest answer in a chat or any thread under it (the work's result, wherever it was done). */
function newestAnswer(store: Store, chat: string): string {
  const here = new Set([chat, ...familyIds(allWorkspaces(store), chat.slice(3)).map((id) => `ws:${id}`)]);
  const log = store.getState().log;
  for (let i = log.length - 1; i >= 0; i--) {
    const l = log[i]!;
    if (l.type === 'agent' && here.has(l.channel) && l.text.trim()) return l.text;
  }
  return '';
}

/** A thread finished under a chat whose summary waits: how long the chat gets to start its own run with the result. */
const SETTLE_MS = 20_000;

/** A thread anyone in the channel reads never gets a key: an answer that holds one stays in Beluga. */
const safeAnswer = (answer: string): string => (findKeys(answer).length === 0 && !/PRIVATE KEY-----/.test(answer) ? answer : '');

/** How a piece of work ended, as the summary's first line says it. */
const ENDED = { archived: 'The chat was archived.', deleted: 'The chat was deleted.' } as const;

/**
 * A chat started from Slack keeps its thread quiet (docs/slack.md). One reaction on the ask moves
 * from working to needs you to done or failed. The first ask gets a short summary when its work is
 * done (after the threads it started). After that nothing goes on its own (a later mention that asks
 * for a reply in words still gets one): when the work ends (a merge anywhere in the chat's family, or
 * the chat archived or deleted) Beluga asks once, "Send a summary of this chat to Slack?". On Send,
 * the AI writes the summary in the background from a copy of the chat taken then, and the bot posts
 * it, whatever happens to the chat after. On a factory nobody here can decide for the member, so the
 * first summary is all the thread hears. → stop.
 */
function reportBack(store: Store, service: SlackService, turns: SlackTurns, deps: ReportDeps): () => void {
  const sent = new Set<string>();
  const once = (key: string): boolean => {
    if (sent.has(key)) return false;
    sent.add(key);
    if (sent.size > KEEP_SENT) sent.delete(sent.values().next().value!);
    return true;
  };
  /** Chats asked at their end already: archiving one after its merge asks nothing again. */
  const endAsked = new Set<string>();
  /** Each Slack chat's work, copied as its runs end: a deleted chat's log may be gone when it is asked. */
  const copies = new Map<string, string>();
  const familyChannels = (chat: string): Set<string> => new Set([chat, ...familyIds(allWorkspaces(store), chat.slice(3)).map((id) => `ws:${id}`)]);
  const copyOf = (chat: string): string => {
    const now = chatTranscript(store.getState().log, familyChannels(chat));
    if (now) {
      copies.delete(chat);
      copies.set(chat, now);
      if (copies.size > KEEP_SENT) copies.delete(copies.keys().next().value!);
    }
    return now || (copies.get(chat) ?? '');
  };
  /**
   * The work ended: ask once whether its thread gets a summary. `channel`: where the card shows
   * (where it merged); none for an archive or a delete (the chat is gone from view).
   */
  const askAtEnd = (chat: string, how: string, channel?: string): void => {
    if (deps.factory || !service.replies(chat)) return;
    const where = service.threadOf(chat);
    if (!where) return;
    endAsked.add(chat);
    // Taken now: the chat may be deleted before, or after, Send.
    const content = `${how}\n\n${copyOf(chat)}`;
    const named = allWorkspaces(store).find((w) => `ws:${w.id}` === chat)?.fromSlack?.where;
    // "#payments"; a direct message has no channel name to say.
    const to = named?.startsWith('#') ? `Slack ${named}` : 'its Slack thread';
    void deps
      .ask(`Send a summary of this chat to ${to}?`, 'Beluga writes it after you click Send, and posts it in the thread.', channel)
      .then((answer) => {
        if (answer === 'no') return;
        void (async () => {
          const written = await deps.summarize(content).catch(() => undefined);
          const text = safeAnswer(written ?? '') || how;
          const live = allWorkspaces(store).some((w) => `ws:${w.id}` === chat);
          const link = live ? deps.linkOf(chat) : undefined;
          await service.postIn(where, `${toMrkdwn(text)}${link ? `\n<${link}|Open in Beluga>` : ''}`);
        })();
      });
  };
  const waitsForYou = (chat: string | undefined): void => {
    // Only while an ask from Slack is open: a turn you asked in Beluga waits in Beluga. The reaction says it; the thread hears nothing.
    const msg = chat ? turns.current(chat) : undefined;
    if (msg) void service.reactions.set(msg, 'needsYou');
  };
  /** The first ask's summary: now, or once the threads it started are done. */
  const firstSummary = (chat: string, msg: SlackMsg, end: 'done' | 'failed', answer: string): void => {
    if (end === 'done' && familyBusy(store, chat)) {
      turns.wait(chat, msg);
      void service.reactions.set(msg, 'working');
      return;
    }
    void service.reactions.set(msg, end);
    void service.report(chat, endReply(end === 'done' ? 'done' : 'error', safeAnswer(answer), deps.linkOf(chat)));
  };
  /**
   * A run ended somewhere under a chat whose first summary waits: send it once nothing there works.
   * A thread's end usually wakes its chat with the result, so it waits a little for that run first.
   */
  const settleWaiting = (channel: string): void => {
    if (!turns.isWaiting()) return;
    const chat = slackRootOf(allWorkspaces(store), channel, (c) => turns.isWaiting(c));
    if (!chat) return;
    const settle = (): void => {
      if (!turns.isWaiting(chat) || familyBusy(store, chat) || busyChannels(store.getState().log).has(chat)) return;
      const msg = turns.takeWaiting(chat);
      if (msg) firstSummary(chat, msg, 'done', newestAnswer(store, chat));
    };
    if (channel === chat) settle();
    else setTimeout(settle, SETTLE_MS).unref?.();
  };
  const offActions = store.onAction((action: Action) => {
    if (action.type === 'agent_event' && action.owner === deps.selfId() && action.channel) {
      const chat = action.channel;
      const end = ENDS[action.event];
      if (!end) {
        const msg = AT_WORK.has(action.event) && service.threadOf(chat) ? turns.current(chat) : undefined;
        if (msg) void service.reactions.resume(msg);
        return;
      }
      const log = store.getState().log;
      if (!workEnded(log, chat, action.requestId, action.text)) return;
      // Keep a copy of the Slack chat's work as it goes.
      const root = slackRootOf(allWorkspaces(store), chat, (c) => service.threadOf(c) !== undefined);
      if (root) queueMicrotask(() => copyOf(root));
      const ask = service.threadOf(chat) ? turns.ended(chat, action.requestId) : undefined;
      if (!ask || !once(`run:${action.requestId}`)) return void queueMicrotask(() => settleWaiting(chat));
      const answer = end === 'done' ? answerOf(log, chat, action.requestId, action.text) : '';
      if (ask.first) return void queueMicrotask(() => firstSummary(chat, ask.msg, end, answer));
      void service.reactions.set(ask.msg, end);
      // A later mention that asked for a reply in words gets it; the others stay in Beluga.
      if (end === 'done' && ask.wantsReply && !deps.factory) void service.report(chat, endReply('done', safeAnswer(answer), deps.linkOf(chat)));
    } else if (action.type === 'approval_add') {
      waitsForYou(action.approval.channel);
    } else if (action.type === 'question_add') {
      waitsForYou(action.question.channel);
    } else if (action.type === 'system' && action.channel && action.merged) {
      const chat = slackRootOf(allWorkspaces(store), action.channel, (c) => service.threadOf(c) !== undefined);
      if (!chat || !once(`merged:${action.channel}:${action.merged.number ?? action.merged.into}`)) return;
      askAtEnd(chat, shipLine({ merged: action.merged }) ?? 'Merged.', action.channel);
    }
  });
  // A Slack chat archived or deleted (not moved to another computer): its end, unless a merge asked already.
  let live = liveSlackChats(store, service);
  const offState = store.subscribe(() => {
    const now = liveSlackChats(store, service);
    if (now === live) return;
    const all = new Map(allWorkspaces(store).map((w) => [`ws:${w.id}`, w]));
    for (const chat of live.keys()) {
      if (now.has(chat) || endAsked.has(chat)) continue;
      const w = all.get(chat);
      if (w?.continuedOn) continue;
      askAtEnd(chat, w ? ENDED.archived : ENDED.deleted);
    }
    live = now;
  });
  return () => {
    offActions();
    offState();
  };
}

/** The chats started from Slack that are here and not archived (the same map while nothing changed). */
const liveCache = new WeakMap<object, Map<string, true>>();
function liveSlackChats(store: Store, service: SlackService): Map<string, true> {
  const projects = store.getState().projects;
  const had = liveCache.get(projects);
  if (had) return had;
  const out = new Map<string, true>();
  for (const w of projects.flatMap((p) => p.workspaces)) if (!w.archived && w.fromSlack && service.threadOf(`ws:${w.id}`)) out.set(`ws:${w.id}`, true);
  liveCache.set(projects, out);
  return out;
}

/** The factories you're a member of, for where a mention runs (where.ts). */
function memberOf(session: Session): WhereFactory[] {
  return (machinesOf(session)?.factories() ?? []).map((r) => ({ id: r.cert.device, name: r.name.slice(0, 80), ...(r.lastSeen !== undefined ? { usedAt: r.lastSeen } : {}) }));
}

/** Your computers and which are on (linked now): this one by name, the others as your network knows them. */
function computersOf(mesh: Mesh): WhereComputer[] {
  return mesh.ownDevices().map((d) => ({ address: d.address, name: d.self ? computerName() : 'your other computer', on: d.self || d.linked }));
}

/** Hand a mention to a factory you're in, as Slack ids only, over the door. */
async function handOff(session: Session, fid: string, m: MentionRef): Promise<void> {
  const machines = machinesOf(session);
  const record = machines?.factories().find((r) => r.cert.device === fid);
  if (!machines || !record) throw new Error('You aren’t in that factory');
  await machines.callFactory(deviceId(record.cert), 'factory.slack.take', [fid, { team: m.team, channel: m.channel, ts: m.ts, ...(m.thread ? { thread: m.thread } : {}), user: m.user }]);
}

/** The factory here, as the Slack bot sees it: its members, chats owned by them, and its queue. */
export function factorySlack(session: Session, turns: SlackTurns): FactorySlackHere {
  // The host's view, never factoriesOf: that runs this extension's view, which reads `id` (BLG-1621).
  const view = (): ReturnType<typeof hostFactoriesOf>[number] | undefined => hostFactoriesOf(session)[0];
  return {
    get id() {
      return view()?.id ?? '';
    },
    name: () => view()?.name ?? computerName(),
    member: (peer) => {
      const m = view()?.members.find((x) => x.peerId === peer);
      return m ? { id: m.peerId, name: m.name } : undefined;
    },
    // The member asks: the chat is theirs (askedBy), Open, and runs with their default Runs With here.
    start: async (owner, brief, ask, msg, where) => {
      const ctl = session.workspaces;
      if (!ctl) throw new Error('Chats need the Beluga app');
      const ws = await runAsAsker({ kind: 'member', id: owner.id, name: owner.name }, () => ctl.startChat(CHATS_PROJECT, brief, undefined, { quiet: true, title: ask || brief }));
      if (ws) {
        ctl.manager.setFromSlack(ws.id, where);
        turns.started(`ws:${ws.id}`, msg);
      }
      return ws ? `ws:${ws.id}` : undefined;
    },
    queue: (chat) => view()?.queue.find((q) => q.id === chat && q.state === 'queued')?.position,
  };
}

/** `factory.slack.*` on the factory here: a mention handed over (by the member the door says), disconnect, and its view. */
export function slackOnFactory(service: SlackService, factory: FactorySlackHere): import('../../factory/host.js').FactoryExtension {
  return {
    handles: (method) => method === 'factory.slack.take' || method === 'factory.slack.disconnect',
    call: async (method, args) => {
      if (method === 'factory.slack.disconnect') return service.disconnect();
      const asker = currentAsker();
      const result = await service.factoryTake(args[1] as MentionRef, asker?.kind === 'member' ? asker.id : undefined);
      return { result };
    },
    view: (v) => (v.id === factory.id ? { ...v, slack: service.factorySlackView() } : v),
  };
}
