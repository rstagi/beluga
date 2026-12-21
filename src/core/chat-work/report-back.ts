import { type Action, type DomainState, type LogItem, workEnded } from '../store.js';
import type { TrustLevel } from '../trust.js';
import { type AskedFrom, type ReportKind, isReportChat, reportText } from '../../shared/chat-work.js';

/**
 * Worktrees started from a chat report back to it (BLG-1172). A chat agent (the room, a DM, a
 * group, a friend's request, Your Mac) starts code work in a worktree of its own instead of doing
 * it in its short run. That worktree remembers the chat (its record's `askedFrom`, so it lasts a
 * restart), and Beluga posts a short message there, as your agent, each time its agent finishes,
 * stops on an error, or waits for an answer. The person who asked, when it wasn't you, may follow
 * the worktree as a viewer (the `view` share role), as far as your trust in them goes.
 */

export interface ReportBackDeps {
  readonly store: { readonly getState: () => DomainState; readonly onAction: (listener: (action: Action) => void) => () => void };
  readonly selfId: () => string;
  /** The worktree's name and where its work was asked (undefined: not a live worktree of yours). */
  readonly worktree: (id: string) => { readonly name: string; readonly askedFrom?: AskedFrom } | undefined;
  /** Keep where its work was asked on the worktree's record. */
  readonly remember: (id: string, from: AskedFrom) => void;
  /** Post a message into a chat as your agent. */
  readonly post: (chat: string, text: string) => void;
  /** Let someone follow the worktree (the `view` role). → whether they can now. */
  readonly addViewer: (worktree: string, peerId: string) => boolean;
  readonly trustOf: (peerId: string) => TrustLevel;
}

/** Trust levels whose asker follows the worktree without you sharing it by hand. */
const FOLLOWS: ReadonlySet<TrustLevel> = new Set<TrustLevel>(['trusted', 'full']);
/** Reports remembered as sent (one per run's end, per approval, per question). */
const KEEP_SENT = 500;

const WS = 'ws:';
const worktreeOf = (channel: string | undefined): string | undefined => (channel?.startsWith(WS) ? channel.slice(WS.length) : undefined);

export class ReportBack {
  private readonly sent = new Set<string>();
  private readonly off: () => void;

  constructor(private readonly deps: ReportBackDeps) {
    this.off = deps.store.onAction((action) => this.onAction(action));
  }

  stop(): void {
    this.off();
  }

  /**
   * A worktree was started from a chat: it remembers the chat, and the person who asked follows it
   * when you trust them. → a line for the agent's answer (who can follow it), if any.
   */
  started(worktree: string, from: AskedFrom): string | undefined {
    if (!isReportChat(from.chat)) return undefined;
    this.deps.remember(worktree, from);
    const by = from.by;
    if (!by || by.id === this.deps.selfId() || !FOLLOWS.has(this.deps.trustOf(by.id))) return undefined;
    return this.deps.addViewer(worktree, by.id) ? `${by.name} can follow it as a viewer.` : undefined;
  }

  private onAction(action: Action): void {
    if (action.type === 'agent_event' && (action.event === 'done' || action.event === 'error') && action.owner === this.deps.selfId()) {
      // A message steered into the run only ends its own card: the worktree still works, and says so when it ends.
      if (!action.channel || !workEnded(this.deps.store.getState().log, action.channel, action.requestId, action.text)) return;
      const said = action.text || this.answerOf(action.requestId);
      this.report(action.channel, action.event === 'done' ? 'done' : 'failed', said, `run:${action.requestId}`);
    } else if (action.type === 'approval_add') {
      this.report(action.approval.channel, 'input', action.approval.title, `ok:${action.approval.id}`);
    } else if (action.type === 'question_add') {
      const q = action.question.question;
      this.report(action.question.channel, 'input', q.kind === 'plan' ? 'Its plan waits for approval.' : (q.questions[0]?.question ?? ''), `q:${action.question.qid}`);
    }
  }

  /** What a run said last (its card's text), when the event that ended it said nothing. */
  private answerOf(requestId: string): string {
    const item = [...this.deps.store.getState().log].reverse().find((l): l is Extract<LogItem, { type: 'agent' }> => l.type === 'agent' && l.requestId === requestId);
    return item?.text ?? '';
  }

  private report(channel: string | undefined, kind: ReportKind, said: string, once: string): void {
    const id = worktreeOf(channel);
    const ws = id ? this.deps.worktree(id) : undefined;
    const from = ws?.askedFrom;
    if (!id || !ws || !from || this.sent.has(once)) return;
    this.sent.add(once);
    if (this.sent.size > KEEP_SENT) this.sent.delete(this.sent.values().next().value!);
    this.deps.post(from.chat, reportText(kind, { name: ws.name, id, ...(from.key ? { key: from.key } : {}) }, said));
  }
}
