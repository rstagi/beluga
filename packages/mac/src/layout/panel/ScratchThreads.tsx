import type { KeyboardEvent, ReactNode } from 'react';
import { activeAssistantChannel, assistantChannel } from '@beluga/shared/assistant.js';
import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { ALL, type ScratchThread, scratchThreads, stepThread } from './scratch-threads.js';
import k from './scratch.module.css';

/**
 * The Scratch tab's row of folders when a chat has threads (BLG-1688): the chat's own first, then
 * each thread's (theirs marked under them), and All: every folder in one list. One click, or the
 * arrow keys, shows another.
 */

/** The threads under a chat, by its channel (none: threads are off, or it has none). */
export function useScratchThreads(channel: string | undefined): readonly ScratchThread[] {
  return useApp((st) => (channel && st.prefs.agentThreads ? scratchThreads(st.projects.flatMap((p) => p.workspaces), channel) : []), sameDeep);
}

/** The channel whose threads the tab lists: the worktree's, or the Your Mac chat on screen. */
export function useScratchChannel(of: { readonly wsId: string; readonly owner?: string } | { readonly assistant: true; readonly chat?: string }): string | undefined {
  return useApp((st) => {
    if (!('assistant' in of)) return of.owner ? undefined : `ws:${of.wsId}`;
    return of.chat ? assistantChannel(of.chat) : activeAssistantChannel(st.assistant);
  });
}

interface ThreadChipsProps {
  readonly threads: readonly ScratchThread[];
  /** The thread shown (undefined: the chat's own folder; ALL: every folder). */
  readonly current: string | undefined;
  readonly onPick: (id: string | undefined) => void;
  /** A folder's new-file dot (undefined: the chat's own), drawn on the chips not shown. */
  readonly dot: (id: string | undefined) => ReactNode;
}

export function ThreadChips({ threads, current, onPick, dot }: ThreadChipsProps) {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = stepThread(threads, current, e.key === 'ArrowRight' ? 1 : -1);
    onPick(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-thread="${next ?? ''}"]`)?.focus();
  };
  const chip = (id: string | undefined, title: string, depth: number) => {
    const on = id === current;
    return (
      <button
        key={id ?? ''}
        type="button"
        role="tab"
        aria-selected={on}
        tabIndex={on ? 0 : -1}
        data-thread={id ?? ''}
        className={cx(k.chip, on && k.chipOn)}
        title={id === ALL ? 'Every folder at once: this chat’s and its threads’' : id ? `${title}: this thread’s scratch folder` : 'This chat’s own scratch folder'}
        onClick={() => onPick(id)}
      >
        <Icon name={id === ALL ? 'rows' : id ? (depth > 1 ? 'chevronRight' : 'bot') : 'chat'} size={12} />
        <span className={k.chipName}>{title}</span>
        {on || id === ALL ? null : dot(id)}
      </button>
    );
  };
  return (
    <div className={k.chips} role="tablist" aria-label="Whose scratch folder" onKeyDown={onKey}>
      {chip(ALL, 'All', 0)}
      {chip(undefined, 'This chat', 0)}
      {threads.map((t) => chip(t.id, t.title, t.depth))}
    </div>
  );
}
