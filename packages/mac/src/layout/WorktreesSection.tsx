import { chatWorktreesOf, findWorkspace, stateOf } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { Panel } from './inspector-parts.js';
import { BranchControl } from './BranchControl.js';
import { toolbarActions } from './toolbar-actions.js';
import s from './Inspector.module.css';

/**
 * Info › Worktrees: the worktrees a chat works in (its working folder first), each with its project,
 * branch, where it stands and its next step (the same control as in the chat's header).
 */
export function WorktreesSection({ id }: { id: string }) {
  const actions = useActions();
  const rows = useApp(
    (st) => {
      const chat = findWorkspace(st.projects, id);
      if (chat?.kind !== 'chat') return [];
      return chatWorktreesOf(st.projects, chat).map((w, i) => {
        const branch = toolbarActions(st, w).branch;
        return { ws: w, project: st.projects.find((p) => p.id === w.projectId)?.name ?? '', state: stateOf(st, w, 0), branch, next: branch?.steps[0]?.label, primary: i === 0 };
      });
    },
    (a, b) => sameDeep(a, b, 3),
  );
  if (!rows.length) return null;
  return (
    <Panel title={rows.length === 1 ? 'Worktree' : `Worktrees · ${rows.length}`}>
      {rows.map((r) => (
        <div key={r.ws.id} className={s.worktreeRow} data-worktree-row={r.ws.id}>
          <div className={s.worktreeHead}>
            <Icon name="branch" size={12} />
            <button type="button" className={s.worktreeName} title="Show its files" onClick={() => actions.run({ type: 'open_ws', id: r.ws.chat ?? r.ws.id })}>
              {r.project} · {(r.ws.branch ?? r.ws.name).split('/').pop()}
            </button>
            {r.primary && rows.length > 1 ? <span className={s.worktreeTag}>Working folder</span> : null}
          </div>
          <div className={s.worktreeLine}>
            <span className={s[`tone_${r.state.tone}`]}>{r.state.label}</span>
            {r.next ? <span> · Next: {r.next}</span> : null}
          </div>
          {r.branch ? <BranchControl wsId={r.ws.id} branch={r.branch} fold="all" /> : null}
        </div>
      ))}
    </Panel>
  );
}
