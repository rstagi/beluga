import { type CSSProperties, type KeyboardEvent, memo, useEffect, useRef, useState } from 'react';
import { type Issue, PRIORITY_INFO, STATUS_INFO, type Stage, stageName, stageOf } from '@beluga/core/board/model.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext } from '../components/SpecMenu.js';
import { IconButton, Tip, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { AssigneeMark, PriorityIcon, StatusIcon, assigneeWords } from './marks.js';
import { ArchiveDoneButton, IssueMeta, PrivateMark, TuckButton, useIssueMenu } from './parts.js';
import { AssigneePicker, PriorityPicker, StatusPicker } from './pickers.js';
import { ago, taskOrder } from './tasks-model.js';
import { taskDropProps } from './use-task-drop.js';
import { revealing, setTasksPrefs, tuckOrder, useSelfId, useSolo, useTaskActions, useTasksPrefs, useTucking } from './use-tasks.js';
import { hasKids } from './board-index.js';
import t from './tasks.module.css';
import { WaitingMark, WorkingMark } from '../team/Team.js';

/**
 * Tasks as a list, grouped by stage of the board's pipeline, a status each on the built-in one (each group folds, and its + adds a task there). A row's
 * status, priority and assignee change from their own menus; the rest of the row opens the task.
 * ↑↓ move, Return opens, right-click for everything else.
 */
/** `projectId`: the board shown; `repo`: the one repo you're looking at on a board of several (new tasks run there). */
export function TaskList({ issues, entering, leaving, stages, pipeline, projectId, repo, emptyGroups, archived = false }: { issues: readonly Issue[]; /** A filter just changed: the tasks it brings and the ones it hides (filter-motion.ts). */ entering?: ReadonlySet<string>; leaving?: ReadonlySet<string>; stages: readonly Stage[]; pipeline: readonly Stage[]; projectId?: string; repo?: string; emptyGroups: boolean; archived?: boolean }) {
  const prefs = useTasksPrefs();
  const { open } = useTaskActions();
  const [cursor, setCursor] = useState<string>();
  const order = taskOrder(prefs.sort, 'list');
  const groups = stages
    .map((stage) => ({ stage, status: stage.id, items: issues.filter((i) => stageOf(i, pipeline).id === stage.id).sort(order) }))
    .filter((g) => g.items.length || emptyGroups);
  const visible = groups.flatMap((g) => (prefs.folded.includes(g.status) ? [] : g.items));
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cursor) return;
    list.current?.querySelector<HTMLElement>(`[data-issue="${cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.issue) return;
    const at = visible.findIndex((i) => i.id === cursor);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = visible[Math.min(visible.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))] ?? visible[0];
      if (next) setCursor(next.id);
    } else if (e.key === 'Enter' && at >= 0) {
      e.preventDefault();
      open(visible[at]!);
    }
  };

  const fold = (status: string): void => setTasksPrefs({ folded: prefs.folded.includes(status) ? prefs.folded.filter((s) => s !== status) : [...prefs.folded, status] });

  // Sub-tasks just opened out pop in one after another, top to bottom; tucked back, bottom to top.
  let pop = 0;
  // A filter changed: rows fold open or away, one after another down the list.
  let turn = 0;
  const outs = tuckOrder(useTucking(), visible);
  return (
    <div ref={list} className={t.list} role="grid" aria-label="Tasks" tabIndex={0} onKeyDown={onKeyDown}>
      {groups.map((g) => {
        const folded = prefs.folded.includes(g.status);
        // A group all its tasks come into or leave folds with them (where empty groups don't stay).
        const all = (ids?: ReadonlySet<string>): boolean => !emptyGroups && g.items.length > 0 && g.items.every((i) => ids?.has(i.id));
        const head = all(leaving) ? t.filterOut : all(entering) ? t.filterIn : undefined;
        const headTurn = turn;
        return (
          <section key={g.status} className={cx(t.group, head && (head === t.filterOut ? t.filterGroupOut : t.filterGroupIn))} style={head ? ({ '--turn': headTurn } as CSSProperties) : undefined} aria-label={g.stage.name}>
            <header className={cx(t.groupHead, head)} style={head ? ({ '--turn': headTurn } as CSSProperties) : undefined}>
              <button type="button" className={t.groupToggle} onClick={() => fold(g.status)} aria-expanded={!folded}>
                <Icon name={folded ? 'chevronRight' : 'chevronDown'} size={11} />
                <StatusIcon status={g.stage.status} />
                <span className={t.groupName}>{g.stage.name}</span>
                <span className={t.groupCount}>{g.items.length}</span>
              </button>
              {g.stage.status === 'done' && !archived ? <ArchiveDoneButton projectId={projectId} /> : null}
              {archived ? null : <IconButton size="small" icon="plus" label={`New Task in ${g.stage.name}`} onClick={() => openSheet({ kind: 'new_task', status: g.stage.status, ...(g.stage.id !== g.stage.status ? { stage: g.stage.id } : {}), ...(projectId ? { boardId: projectId } : {}), ...(repo ? { projectId: repo } : {}) })} />}
            </header>
            {folded ? null : g.items.map((issue) => <Row key={issue.id} issue={issue} {...(revealing(issue.parent) ? { pop: pop++ } : {})} {...(outs?.has(issue.id) ? { out: outs.get(issue.id)! } : {})} {...(leaving?.has(issue.id) ? { going: turn++ } : entering?.has(issue.id) ? { coming: turn++ } : {})} cursor={cursor === issue.id} onCursor={() => setCursor(issue.id)} />)}
            {!folded && !g.items.length ? <div className={t.groupEmpty}>Nothing here</div> : null}
          </section>
        );
      })}
    </div>
  );
}

const Row = memo(function Row({ issue, pop, out, coming, going, cursor, onCursor }: { issue: Issue; pop?: number; out?: number; /** Its turn folding open or away as a filter changes. */ coming?: number; going?: number; cursor: boolean; onCursor: () => void }) {
  const selfId = useSelfId();
  const solo = useSolo(issue.projectId);
  const { api, act, open } = useTaskActions();
  const menu = useIssueMenu();
  const stop = (e: { stopPropagation: () => void }): void => e.stopPropagation();
  const epic = useApp((s) => hasKids(s.board, issue));
  const stage = useApp((s) => stageName(s.board, issue));
  return (
    <ActionsContext items={() => menu(issue)}>
      <div
        role="row"
        tabIndex={-1}
        data-issue={issue.id}
        {...taskDropProps(issue)}
        className={cx(t.row, cursor && t.rowCursor, out !== undefined ? t.tuckOut : going !== undefined ? t.filterOut : pop !== undefined ? t.pop : coming !== undefined && t.filterIn)}
        style={(out ?? pop) !== undefined ? ({ '--pop': out ?? pop } as CSSProperties) : (going ?? coming) !== undefined ? ({ '--turn': going ?? coming } as CSSProperties) : undefined}
        onClick={() => open(issue)}
        onMouseDown={onCursor}
        aria-label={`${issue.key} ${issue.title}, ${stage}${issue.private ? ', private' : ''}`}
      >
        <span className={t.rowCell} onClick={stop}>
          <PriorityPicker issue={issue}>
            <button type="button" className={t.iconHit} aria-label={`Priority: ${PRIORITY_INFO[issue.priority].label}`}>
              <PriorityIcon priority={issue.priority} />
            </button>
          </PriorityPicker>
        </span>
        <span className={t.key}>{issue.key}</span>
        <span className={t.rowCell} onClick={stop}>
          <StatusPicker issue={issue}>
            <button type="button" className={t.iconHit} aria-label={`Status: ${stage}`}>
              <StatusIcon status={issue.status} />
            </button>
          </StatusPicker>
        </span>
        {epic ? (
          <Tip label="Epic: a task with sub-tasks">
            <span className={t.epicMark}>
              <Icon name="epic" size={13} />
            </span>
          </Tip>
        ) : null}
        <PrivateMark issue={issue} />
        <span className={cx(t.title, !STATUS_INFO[issue.status].open && t.titleClosed)}>{issue.title}</span>
        <IssueMeta issue={issue} labelIcons />
        {epic ? <TuckButton issue={issue} /> : null}
        <WaitingMark issueId={issue.id} />
        <WorkingMark issueId={issue.id} />
        {solo ? null : <span className={t.rowCell} onClick={stop}>
          <AssigneePicker projectId={issue.projectId} value={issue.assignee} onChange={(a) => void act(() => api.update(issue.id, { assignee: a }))} align="end">
            <button type="button" className={t.iconHit} aria-label={`${assigneeWords(issue.assignee, selfId)}. Change who it's for`}>
              <AssigneeMark assignee={issue.assignee} selfId={selfId} changeable />
            </button>
          </AssigneePicker>
        </span>}
        <span className={t.when}>{ago(issue.updatedAt)}</span>
      </div>
    </ActionsContext>
  );
});
