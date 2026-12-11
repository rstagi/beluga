import type { AppState, LogItem } from '@beluga/core/store.js';
import { isRunning } from '../../../../src/core/store.js';
import { HIDDEN_STEP, plainLine, stepWords } from '../../../../src/companion/strip.js';
import { STEERED_IN, TAKEN_BACK, steerWaiting } from '../../../../src/shared/claude-notices.js';
import { t } from '../i18n/index.js';
import { type Need, type UnreadEntry, needTip } from './attention-model.js';

/**
 * The second line of a conversation's row in the sidebar's lists: what your agent asks while it waits
 * for you, the step it is on while it works, else the last thing said there. Never the answer as it
 * streams, so a row draws again once a step at most. Beluga's own words are translated here (they are
 * drawn from an attribute, which i18n/dom.ts doesn't read); what people and agents wrote never is.
 */

type AgentItem = Extract<LogItem, { type: 'agent' }>;

/** As long as a wide sidebar can show. */
const MAX = 120;

export function secondLine(state: Pick<AppState, 'log' | 'questions'>, channel: string, need?: Need): string {
  if (need) return (need === 'question' ? askedIn(state, channel) : undefined) ?? t(needTip(need));
  const last = lastByChannel(state.log).get(channel);
  if (!last) return '';
  if (last.type === 'agent' && isRunning(last.status)) return stepOf(last);
  return wordsOf(last);
}

/** The same for a conversation with no row of its own: a friend's chat, a message, a group, a sentinel that needs you. */
export function entryLine(state: Pick<AppState, 'log' | 'questions' | 'network'>, e: UnreadEntry): string {
  switch (e.kind) {
    case 'dm':
      return messageLine(state.network.friends.find((f) => f.peerId === e.peerId)?.last);
    case 'group': {
      const last = state.network.groups.find((g) => g.id === e.groupId)?.last;
      const line = messageLine(last);
      return last && line && !last.mine ? `${last.name}: ${line}` : line;
    }
    case 'sentinel':
      return secondLine(state, e.at, e.signal.need);
    default:
      return secondLine(state, e.channel, e.signal.need);
  }
}

const messageLine = (m: { readonly text: string; readonly files?: readonly unknown[] } | undefined): string => {
  const files = m?.files?.length ?? 0;
  return m ? plainLine(m.text, MAX) || (files ? t(`${files} file${files === 1 ? '' : 's'}`) : '') : '';
};

const askedIn = (state: Pick<AppState, 'questions'>, channel: string): string | undefined => {
  const asked = state.questions.find((q) => q.channel === channel && q.question.kind === 'question')?.question;
  return asked?.kind === 'question' ? plainLine(asked.questions[0]?.question ?? '', MAX) || undefined : undefined;
};

/** What a running turn is doing, in words; between steps it stays the step it did last. */
function stepOf(item: AgentItem): string {
  if (item.status === 'queued') return t('Waiting its turn');
  const step = item.steps.filter((x) => !HIDDEN_STEP.test(x)).at(-1);
  return t(step ? stepWords(step).doing : 'Working');
}

/** The words of an item, or nothing when it isn't something said (a note about a steered message, a run with no words yet). */
function rawWords(item: LogItem): string {
  if (item.type === 'chat') return item.text;
  if (item.type !== 'agent' || steerWaiting(item) || item.text === STEERED_IN || item.text === TAKEN_BACK) return '';
  return item.text || item.prompt || '';
}

// An item is replaced, never changed, so its line is worked out once.
const words = new WeakMap<LogItem, string>();
function wordsOf(item: LogItem): string {
  let line = words.get(item);
  if (line === undefined) words.set(item, (line = plainLine(rawWords(item), MAX)));
  return line;
}

// The log is replaced, never changed, so one pass per log serves every row.
const lasts = new WeakMap<readonly LogItem[], ReadonlyMap<string, LogItem>>();
function lastByChannel(log: readonly LogItem[]): ReadonlyMap<string, LogItem> {
  let found = lasts.get(log);
  if (!found) {
    const map = new Map<string, LogItem>();
    for (const item of log) if ((item.type === 'agent' && isRunning(item.status)) || rawWords(item)) map.set(item.channel, item);
    lasts.set(log, (found = map));
  }
  return found;
}
