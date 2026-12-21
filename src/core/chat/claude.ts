import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type AgentRef, CLAUDE_AGENT } from '../../protocol.js';
import { agentLabel } from '../../shared/agent-label.js';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { LiveProgress, Mesh } from '../../net/mesh/mesh.js';
import { liveStep } from '../../shared/live-step.js';
import { asks } from '../../net/mesh/extras.js';
import type { ChatFile, MessageView } from '../../net/mesh/views.js';
import type { TrustLevel } from '../trust.js';
import { ACT_HISTORY, type ChatAnswerRequest, type ChatImage, type EarlierAsk, IMAGE_BYTES, MAX_IMAGES, type PromptFile, TEXT_FILE_BYTES, earlierPage, fitTexts, historyLines, isImageFile, isTextFile, olderThanWindow, parseRequest, sinceLines, sizeLabel, splitAnswer, systemPrompt, userPrompt } from './claude-prompt.js';
import type { ChatFiles } from './files.js';
import type { CallNotesTools } from '../../agent/types.js';
import type { NamedTasks } from './named-tasks.js';

/**
 * Claudes called into chats. Nobody's Claude reads along: it answers only a message that asks
 * for it (the Ask Claude button: your Claude, everyone's, or one person's). Each Mac whose
 * owner's Claude was asked runs it there, on that owner's login, from the conversation as every
 * member's Mac holds it, and posts the answer back into the chat as "<owner>'s Claude". So all
 * Claudes share one history, and each answer becomes part of what the next one reads.
 *
 * Who may call your Claude: you always; others as your setting says (friends in the chat, people
 * you trust, or only you), never someone you blocked, at most PER_HOUR times an hour each and
 * ALL_PER_HOUR from everyone together. Someone in a channel who isn't your friend needs your trust.
 */

export type ChatClaudePolicy = 'everyone' | 'trusted' | 'off';

/** An ask older than this when it reaches you (you were offline) isn't answered any more. */
export const FRESH_MS = 10 * 60_000;
/** Asks one person may make of your Claude in an hour, and everyone else together. */
export const PER_HOUR = 20;
export const ALL_PER_HOUR = 60;
const PARALLEL = 2;
const MAX_QUEUE = 20;
/** How long to wait for an ask's files to arrive before answering without them. */
const FILES_WAIT_MS = 45_000;
/** Asks remembered as answered (so a resync or a restart doesn't answer twice). */
const KEEP_HANDLED = 1_000;
/** "Still thinking" is said again this often (screens forget a Claude that went quiet). */
const HEARTBEAT_MS = 60_000;
/** A new step is told at most this often (BLG-1191); the latest one goes out when the wait ends. */
export const STEP_EVERY_MS = 1_000;

export interface ChatClaudeOptions {
  readonly mesh: Mesh;
  readonly files?: ChatFiles;
  /**
   * Your agent's answer (undefined: this Beluga has no agent to answer with); with `agent`, the one
   * that really answered (Claude, when your default couldn't), named on the answer instead.
   */
  readonly answer: ((req: ChatAnswerRequest) => Promise<string | { readonly text: string; readonly agent?: AgentRef }>) | undefined;
  /**
   * Your own asks of your own Claude (BLG-207): a real turn with its tools in this conversation
   * (agent-host runChat), its final answer back for the chat. Missing: they're answered like
   * anyone's, without tools.
   */
  readonly act?: (conversation: string, prompt: string, onStep?: (stepLine: string) => void) => Promise<string>;
  /** Whether `act` can run now (default: yes). */
  readonly canAct?: () => boolean;
  readonly policy: () => ChatClaudePolicy;
  readonly trustOf: (peerId: string) => TrustLevel;
  /** Is this person your friend? (default: the mesh says) */
  readonly isFriend?: (peerId: string) => boolean;
  readonly model?: () => string | undefined;
  /** Which agent answers (named on each answer; default: Claude). */
  readonly agent?: () => AgentRef;
  /** Your Claude started or stopped answering (the others hear it over the network). */
  readonly onLive?: (conversation: string, id: string, state: 'thinking' | 'idle', agent: AgentRef, progress: LiveProgress) => void;
  /** Something you should know (your Claude couldn't answer). */
  readonly onProblem?: (conversation: string, text: string) => void;
  /**
   * This conversation's call notes (BLG-715): a line saying they exist, and tools to look them up.
   * The notes themselves never go in the prompt; an agent searches and reads what it needs.
   */
  readonly notes?: (conversation: string) => { readonly hint: string; readonly tools: CallNotesTools } | undefined;
  /**
   * The tasks a message names that the chat may see (BLG-1454, chat/named-tasks.ts), for an answer
   * without tools: what Claude reads of them, and the repo a request about them runs in.
   * `peers`: the others in the chat.
   */
  readonly namedTasks?: (text: string, peers: readonly string[]) => NamedTasks | undefined;
  /** Words as this Mac reads them (a team task by its own key: core/team/mentions.ts). */
  readonly localize?: (text: string) => string;
  /** Where answered asks are remembered. */
  readonly handledFile?: string;
  readonly now?: () => number;
}

interface Job {
  readonly ask: MessageView;
  readonly abort: AbortController;
}

/** Why an attached file isn't in what Claude reads. */
function whyNot(file: ChatFile, wanted: boolean, here: boolean): string {
  if (wanted && here) return `more pictures than an agent looks at in one answer (${MAX_IMAGES})`;
  if (wanted) return 'didn’t arrive in time';
  return isTextFile(file) || isImageFile(file) ? `too big (${sizeLabel(file.size)})` : 'a kind an agent can’t read in a chat';
}

export class ChatClaude {
  private readonly handled: string[];
  private readonly handledSet: Set<string>;
  private readonly queue: Job[] = [];
  private readonly running = new Set<Job>();
  private readonly perPerson = new Map<string, number[]>();
  private readonly off: () => void;
  private stopped = false;

  private agentRef(): AgentRef {
    const ref = this.opts.agent?.() ?? CLAUDE_AGENT;
    // Settings' model is Claude's: another agent without its own model answers on its default.
    const model = ref.model ?? (ref.runtime === CLAUDE_AGENT.runtime ? this.opts.model?.() : undefined);
    return model ? { ...ref, model } : ref;
  }

  constructor(private readonly opts: ChatClaudeOptions) {
    const saved = opts.handledFile ? readJson(opts.handledFile) : undefined;
    this.handled = Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string').slice(-KEEP_HANDLED) : [];
    this.handledSet = new Set(this.handled);
    const onMessage = (m: MessageView): void => this.consider(m);
    opts.mesh.on('message', onMessage);
    this.off = () => opts.mesh.off('message', onMessage);
  }

  /** Your own asks can be real turns with tools here and now. */
  acts(): boolean {
    return Boolean(this.opts.act && (this.opts.canAct?.() ?? true));
  }

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Is this message one your Claude should answer now? (and why not, for tests and logs) */
  verdict(m: MessageView): 'answer' | 'not asked' | 'answered' | 'stale' | 'not allowed' | 'too many' | 'busy' | 'no claude' {
    const me = this.opts.mesh.peerId;
    if (m.claude || !asks(m, me) || m.status === 'locked') return 'not asked';
    if (this.handledSet.has(m.id)) return 'answered';
    if (this.now - m.ts > FRESH_MS) return 'stale';
    if (!this.opts.answer && !(m.from === me && this.acts())) return 'no claude';
    if (m.from !== me) {
      const level = this.opts.trustOf(m.from);
      const policy = this.opts.policy();
      const trusted = level === 'trusted' || level === 'full';
      const friend = (this.opts.isFriend ?? ((p: string) => this.opts.mesh.isFriend(p)))(m.from);
      if (level === 'blocked' || policy === 'off' || (!trusted && (policy === 'trusted' || !friend))) return 'not allowed';
      const hour = (list: readonly number[]): number => list.filter((t) => this.now - t < 3_600_000).length;
      if (hour(this.perPerson.get(m.from) ?? []) >= PER_HOUR) return 'too many';
      if ([...this.perPerson.values()].reduce((n, list) => n + hour(list), 0) >= ALL_PER_HOUR) return 'too many';
    }
    if (this.queue.length >= MAX_QUEUE) return 'busy';
    return 'answer';
  }

  stop(): void {
    this.stopped = true;
    this.off();
    // Nobody is left waiting on a "thinking" that won't end.
    for (const job of this.running) this.opts.mesh.sendLive(job.ask.conversation, job.ask.id, 'idle');
    for (const job of [...this.running, ...this.queue]) job.abort.abort();
    this.queue.length = 0;
  }

  private consider(m: MessageView): void {
    if (this.stopped || this.verdict(m) !== 'answer') return;
    this.remember(m.id);
    if (!m.mine) this.perPerson.set(m.from, [...(this.perPerson.get(m.from) ?? []).filter((t) => this.now - t < 3_600_000), this.now]);
    this.queue.push({ ask: m, abort: new AbortController() });
    this.next();
  }

  private remember(id: string): void {
    this.handled.push(id);
    this.handledSet.add(id);
    while (this.handled.length > KEEP_HANDLED) this.handledSet.delete(this.handled.shift()!);
    if (this.opts.handledFile) writeJson(this.opts.handledFile, this.handled);
  }

  private next(): void {
    while (!this.stopped && this.running.size < PARALLEL && this.queue.length) {
      const job = this.queue.shift()!;
      this.running.add(job);
      void this.run(job).finally(() => {
        this.running.delete(job);
        this.next();
      });
    }
  }

  private live(conversation: string, id: string, state: 'thinking' | 'idle', progress: LiveProgress = {}): void {
    const agent = this.agentRef();
    const now = state === 'thinking' ? progress : {};
    this.opts.mesh.sendLive(conversation, id, state, agent, now);
    this.opts.onLive?.(conversation, id, state, agent, now);
  }

  /**
   * A turn's steps as the chat hears them (BLG-1191): each one in a few words from its tool's name
   * (shared/live-step.ts) with the count so far, told at most every STEP_EVERY_MS.
   */
  private stepsOf(conversation: string, id: string): { readonly onStep: (stepLine: string) => void; readonly now: () => LiveProgress; readonly stop: () => void } {
    let progress: LiveProgress = {};
    let told = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const tell = (): void => {
      timer = undefined;
      if (done || this.stopped) return;
      told = Date.now();
      this.live(conversation, id, 'thinking', progress);
    };
    return {
      onStep: (stepLine) => {
        if (done) return;
        progress = { step: liveStep(stepLine), steps: (progress.steps ?? 0) + 1 };
        if (timer) return;
        const wait = STEP_EVERY_MS - (Date.now() - told);
        if (wait <= 0) tell();
        else {
          timer = setTimeout(tell, wait);
          timer.unref?.();
        }
      },
      now: () => progress,
      stop: () => {
        done = true;
        if (timer) clearTimeout(timer);
      },
    };
  }

  private async run(job: Job): Promise<void> {
    const { mesh } = this.opts;
    const m = job.ask;
    const conversation = m.conversation;
    this.live(conversation, m.id, 'thinking');
    const steps = this.stepsOf(conversation, m.id);
    const beat = setInterval(() => this.live(conversation, m.id, 'thinking', steps.now()), HEARTBEAT_MS);
    beat.unref?.();
    try {
      // You asked your own Claude: a real turn, with its tools (BLG-207). Anyone else: one answer, no tools.
      const acting = m.from === mesh.peerId && this.acts();
      // Without tools, the tasks it names come along as data, and a request about them runs in their repo (BLG-1454).
      const named = acting ? undefined : this.named(m);
      const request = await this.request(m, job.abort.signal, acting, named?.note);
      const said = acting ? await this.opts.act!(conversation, `${request.system}\n\n${request.prompt}`, steps.onStep) : await this.opts.answer!(request);
      const answer = typeof said === 'string' ? said : said.text;
      const by = (typeof said === 'string' ? undefined : said.agent) ?? this.agentRef();
      if (this.stopped || job.abort.signal.aborted) return;
      // Still in the conversation? (you may have left the group, or they unfriended you, meanwhile)
      if (!mesh.conversations().includes(conversation)) return;
      // What needs this Mac comes back as a request the asker's Mac offers to send (gateway), on the last part.
      const { text, request: asked } = acting ? { text: answer } : parseRequest(answer);
      const offer = asked && named?.project ? { ...asked, project: named.project } : asked;
      const parts = splitAnswer(text);
      parts.forEach((part, i) => mesh.post(conversation, part, { claude: { for: m.id, agent: by, ...(offer && i === parts.length - 1 ? { request: offer } : {}) } }));
    } catch (err) {
      if (!this.stopped) this.opts.onProblem?.(conversation, `${agentLabel(this.agentRef(), undefined, true, { capital: true })} couldn’t answer ${m.mine ? 'you' : m.name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearInterval(beat);
      steps.stop();
      if (!this.stopped) this.live(conversation, m.id, 'idle');
    }
  }

  /**
   * A turn of your Claude that Beluga starts in a chat itself (BLG-207): a friend's result or their
   * Claude's question came back for a request it made from here. It takes it with its tools, and its
   * answer goes into the chat, as one to your latest message there.
   */
  continueWith(conversation: string, prompt: string): void {
    const { mesh } = this.opts;
    if (this.stopped || !this.opts.act || !this.acts() || !mesh.conversations().includes(conversation)) return;
    const all = mesh.conversation(conversation);
    const about = [...all].reverse().find((m) => m.mine && !m.claude)?.id ?? all.at(-1)?.id ?? 'beluga';
    this.live(conversation, about, 'thinking');
    const steps = this.stepsOf(conversation, about);
    void this.opts
      .act(conversation, prompt, steps.onStep)
      .then((answer) => {
        if (this.stopped || !mesh.conversations().includes(conversation)) return;
        for (const part of splitAnswer(answer)) mesh.post(conversation, part, { claude: { for: about, agent: this.agentRef() } });
      })
      .catch((err: unknown) => {
        if (!this.stopped) this.opts.onProblem?.(conversation, `${agentLabel(this.agentRef(), undefined, true, { capital: true })} couldn’t carry on: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        steps.stop();
        if (!this.stopped) this.live(conversation, about, 'idle');
      });
  }

  /**
   * A short message from your Claude that Beluga writes itself (BLG-1172: a worktree started from
   * this chat finished, stopped, or waits for an answer). It goes in as your Claude's, under your
   * latest message there; nothing runs for it.
   */
  report(conversation: string, text: string): boolean {
    const { mesh } = this.opts;
    if (this.stopped || !mesh.conversations().includes(conversation)) return false;
    const all = mesh.conversation(conversation);
    const about = [...all].reverse().find((m) => m.mine && !m.claude)?.id ?? all.at(-1)?.id ?? 'beluga';
    for (const part of splitAnswer(text)) mesh.post(conversation, part, { claude: { for: about, agent: this.agentRef() } });
    return true;
  }

  /** The others in a chat: a group's members, or the friend of a direct message. */
  private peersIn(conversation: string): string[] {
    const { mesh } = this.opts;
    if (conversation.startsWith('dm:')) return [conversation.slice(3)];
    const group = mesh.summary().groups.find((g) => `group:${g.id}` === conversation);
    return group ? group.members.filter((p) => !p.self).map((p) => p.peerId) : [];
  }

  /** The tasks an ask names that this chat may see (none without the board: tests, the terminal's network). */
  private named(m: MessageView): NamedTasks | undefined {
    if (!this.opts.namedTasks) return undefined;
    const text = this.opts.localize ? this.opts.localize(m.text) : m.text;
    return this.opts.namedTasks(text, this.peersIn(m.conversation));
  }

  /** The history, the files and the question, as your Claude will read them. */
  private async request(asked: MessageView, signal: AbortSignal, tools = false, tasks?: string): Promise<ChatAnswerRequest> {
    const { mesh } = this.opts;
    const local = this.opts.localize;
    const words = <V extends MessageView>(x: V): V => (local ? { ...x, text: local(x.text) } : x);
    const m = words(asked);
    const all = mesh.conversation(m.conversation).map(words);
    const at = all.findIndex((x) => x.id === m.id);
    const owner = mesh.summary().self?.name ?? 'me';
    const group = m.conversation.startsWith('group:') ? mesh.summary().groups.find((g) => `group:${g.id}` === m.conversation) : undefined;
    const friend = m.conversation.startsWith('dm:') ? mesh.nameFor(m.conversation.slice(3)) : undefined;
    const people = group ? group.members.map((p) => (p.self ? owner : p.name)) : [owner, friend ?? 'a friend'];
    const asker = m.mine ? owner : m.name;
    const read = await this.readFiles(m.files ?? []);
    // With tools, pictures are files it opens itself (Read) rather than images in the prompt: a copy
    // outside Beluga's home (which stays private to every Claude), as anything else you show it.
    const pictures: PromptFile[] = [];
    if (tools) {
      for (const i of read.images) {
        const file = (m.files ?? []).find((f) => f.name === i.name);
        if (!file) continue;
        const copy = path.join(os.tmpdir(), 'beluga-chat-pictures', `${file.sha.slice(0, 16)}-${file.name}`);
        await fs.mkdir(path.dirname(copy), { recursive: true });
        await fs.writeFile(copy, Buffer.from(i.b64, 'base64'));
        pictures.push({ file, missing: `a picture: open it with Read at ${copy}` });
      }
    }
    const files = [...read.files, ...pictures];
    const images = tools ? [] : read.images;
    const before = at >= 0 ? all.slice(0, at) : all;
    // A short recent window (BLG-428); a toolless answer reads further back itself when it must
    // (read_earlier), a turn with its tools has none and gets the longer window instead.
    const earlier = !tools && olderThanWindow(before, owner) > 0;
    // Calls in this chat: only this chat's, looked up with tools (a turn with its own tools has them all).
    const notes = tools ? undefined : this.opts.notes?.(m.conversation);
    return {
      system: systemPrompt({ owner, where: group ? `the group “${group.name}”` : `a direct message with ${friend ?? 'a friend'}`, people, asker, askedAll: m.ask?.to === 'all', agent: this.agentRef(), ...(tools ? { tools: true } : {}) }),
      prompt: userPrompt({
        history: historyLines(before, owner, tools ? ACT_HISTORY : undefined),
        ask: m,
        asker,
        files,
        since: at >= 0 ? sinceLines(all.slice(at + 1), owner) : [],
        ...(notes ? { notesHint: notes.hint } : {}),
        ...(earlier ? { earlier: true } : {}),
        ...(tasks ? { tasks } : {}),
      }),
      images,
      ...(notes ? { notes: notes.tools } : {}),
      ...(earlier ? { earlier: (ask: EarlierAsk) => earlierPage(this.before(m.conversation, m.id), owner, ask) } : {}),
      ...(this.agentRef().model ? { model: this.agentRef().model } : {}),
      signal,
    };
  }

  /**
   * The messages before an ask, as this Mac holds its conversation now (read_earlier): only that
   * conversation's, read again on every page so what was deleted or can't be read stays out.
   */
  private before(conversation: string, askId: string): MessageView[] {
    const local = this.opts.localize;
    const all = this.opts.mesh.conversation(conversation);
    const at = all.findIndex((x) => x.id === askId);
    return (at >= 0 ? all.slice(0, at) : []).map((x) => (local ? { ...x, text: local(x.text) } : x));
  }

  /** The ask's files that Claude can read: text inline, pictures as images (waiting a little for them to arrive). */
  private async readFiles(list: readonly ChatFile[]): Promise<{ files: PromptFile[]; images: ChatImage[] }> {
    const store = this.opts.files;
    if (!list.length) return { files: [], images: [] };
    if (!store) return { files: list.map((file) => ({ file, missing: 'files are off' })), images: [] };
    const wanted = list.filter((f) => (isTextFile(f) && f.size <= TEXT_FILE_BYTES) || (isImageFile(f) && f.size <= IMAGE_BYTES));
    for (const f of wanted) {
      try {
        store.download(f.sha);
      } catch {
        // Shared somewhere this Mac doesn't know yet: it may still come with the message.
      }
    }
    const here = new Set(await store.whenHere(wanted.map((f) => f.sha), FILES_WAIT_MS));
    const texts: Array<{ file: ChatFile; text: string }> = [];
    const images: ChatImage[] = [];
    const missing: PromptFile[] = [];
    for (const file of list) {
      if (isTextFile(file) && file.size <= TEXT_FILE_BYTES && here.has(file.sha)) texts.push({ file, text: await fs.readFile(store.pathOf(file.sha), 'utf8') });
      else if (isImageFile(file) && file.size <= IMAGE_BYTES && here.has(file.sha) && images.length < MAX_IMAGES) images.push({ name: file.name, mime: file.mime!, b64: (await fs.readFile(store.pathOf(file.sha))).toString('base64') });
      else missing.push({ file, missing: whyNot(file, wanted.includes(file), here.has(file.sha)) });
    }
    return { files: [...fitTexts(texts), ...missing], images };
  }
}
