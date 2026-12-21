import type { MouseEvent } from 'react';
import type { AppState, View } from '@beluga/core/store.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApp } from '../../lib/beluga.js';
import { computerWord } from '../../lib/os-words.js';
import { sameDeep } from '../../lib/stable.js';
import { Row } from '../sidebar-parts.js';
import { allSplits, endGroup } from './split-model.js';
import { goTo } from './split-actions.js';
import { getSplit, setSplit, useSplit } from './split-store.js';
import { useSplitShowing } from './split-sync.js';
import s from './split-rows.module.css';

/**
 * Each split as a row at the top of the sidebar (BLG-1498): its chats' names, and the projects
 * they're in. A click brings the whole split back, at the chat you were last in; the one on screen
 * is the selected row. × takes it apart (its chats stay, as chats). Nothing when there's no split.
 */
export function SplitRows() {
  const actions = useActions();
  const split = useSplit((st) => st);
  const showing = useSplitShowing();
  const groups = allSplits(split);
  const titles = useApp((st) => groups.map((g) => ({ names: g.panes.map((p) => nameOf(st, p.view)), projects: [...new Set(g.panes.flatMap((p) => projectOf(st, p.view) ?? []))] })), sameDeep);
  if (!groups.length) return null;
  return (
    <>
      {groups.map((g, i) => {
        const title = titles[i];
        if (!title) return null;
        const label = title.names.join(' + ');
        const end = (e: MouseEvent): void => {
          e.stopPropagation();
          setSplit(endGroup(getSplit(), i));
        };
        return (
          <Row
            key={g.panes.map((p) => p.id).join()}
            className={s.row}
            icon={<Icon name="splitView" size={14} />}
            label={label}
            second={{ line: title.projects.length ? title.projects.join(' · ') : 'Side by side' }}
            detail={`${label}, side by side`}
            selected={i === 0 && showing}
            data-split-row={i}
            onClick={() => goTo(actions, g.panes[g.focus]?.view ?? g.panes[0]!.view)}
            trailing={<IconButton size="small" icon="x" label="Take apart: the chats stay" className={s.end} data-no-drag onClick={end} />}
          />
        );
      })}
    </>
  );
}

function nameOf(st: AppState, view: View): string {
  if (view.kind === 'assistant') return `Your ${computerWord()}`;
  if (view.kind === 'workspace') return findWorkspace(st.projects, view.id)?.name ?? 'Chat';
  return 'Chat';
}

function projectOf(st: AppState, view: View): string | undefined {
  if (view.kind !== 'workspace') return undefined;
  return st.projects.find((p) => p.root && p.workspaces.some((w) => w.id === view.id))?.name;
}
