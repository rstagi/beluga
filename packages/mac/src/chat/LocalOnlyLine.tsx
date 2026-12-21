import { memo, useEffect, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { useHistoryVersion } from '../views/history/use-history.js';
import { type LocalOnly, localOnlyOf, localOnlyText } from './local-only-model.js';
import s from './context.module.css';

/** Enough of the branch to find its merged commits (a branch rarely has more). */
const LIMIT = 300;

/**
 * A worktree's work merged into main on this Mac and not pushed (History's "current" view of it).
 * Read again when a commit, a merge, a push or a fetch moves it; unset once main is pushed.
 */
export function useLocalOnly(channel: string): LocalOnly | undefined {
  const api = useApi();
  const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
  const project = useApp((st) => (id ? st.projects.find((p) => p.root && p.workspaces.some((w) => w.id === id && w.kind === 'worktree' && !w.archived)) : undefined));
  const version = useHistoryVersion(project);
  const branch = project?.sync?.branch ?? 'main';
  const [localOnly, setLocalOnly] = useState<LocalOnly>();
  useEffect(() => {
    if (!id || !project?.sync?.upstream) {
      setLocalOnly(undefined);
      return;
    }
    let alive = true;
    api.git.log(id, { branch: 'current', limit: LIMIT }).then(
      (page) => alive && setLocalOnly(localOnlyOf(page.commits, page.upstream, branch)),
      // No history to read (the folder is gone): no line, rather than a wrong one.
      () => alive && setLocalOnly(undefined),
    );
    return () => {
      alive = false;
    };
  }, [id, project?.sync?.upstream, branch, version]);
  return localOnly;
}

/** The line in a worktree's chat: its work is in main on this Mac only, so it isn't shipped yet. */
export const LocalOnlyLine = memo(function LocalOnlyLine({ localOnly }: { localOnly: LocalOnly }) {
  const text = localOnlyText(localOnly);
  return (
    <div className={cx(s.divider, s.unpushed)} data-local-only-line="" role="separator" aria-label={text}>
      <div className={s.rule}>
        <span className={s.label} title={`Push ${localOnly.branch} to put it on ${localOnly.upstream}. Until then it isn’t shipped.`}>
          <Icon name="up" size={11} />
          <span>{text}</span>
        </span>
      </div>
    </div>
  );
});
