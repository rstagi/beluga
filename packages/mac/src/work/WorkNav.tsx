import { Icon } from '../components/Icon.js';
import { Segmented } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import type { View } from '@beluga/core/store.js';
import { projectOfView } from '../tasks/use-tasks.js';
import w from './work.module.css';
import { useFactories } from '../factory/join/factories.js';

/**
 * Work: Tasks, Issues, Pull Requests, Actions and Plans behind one place of the sidebar (BLG-197).
 * It opens the one you used last; a switch over each list moves between them.
 */

export type WorkPage = 'tasks' | 'issues' | 'pulls' | 'actions' | 'plans' | 'queue';

const KEY = 'beluga.work.last';
const lastPage = (): WorkPage => {
  const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
  return v === 'issues' || v === 'pulls' || v === 'actions' || v === 'plans' ? v : 'tasks';
};
const remember = (p: WorkPage): void => {
  try {
    localStorage.setItem(KEY, p);
  } catch {
    // Private storage: it just opens Tasks next time.
  }
};

function useOpenWork(): (page: WorkPage) => void {
  const actions = useActions();
  const here = useApp(projectOfView);
  return (page) => {
    remember(page);
    const at = page !== 'tasks' && page !== 'queue' && here ? { projectId: here } : {};
    actions.run({ type: 'view', view: { kind: page, ...at } as View });
  };
}

/** Work as a place of the sidebar (layout/PlacesBar.tsx), or nothing while tasks and plans are both off. */
export function useWorkPlace(): { readonly hint: string; readonly open: () => void } | undefined {
  const open = useOpenWork();
  const board = useApp((s) => s.board.enabled);
  const plans = useApp((s) => s.plans.enabled);
  const running = useApp((s) => s.plans.plans.filter((x) => x.status === 'active').length);
  if (!board && !plans) return undefined;
  const pick = (): WorkPage => {
    const last = lastPage();
    return (last === 'plans' ? plans : board) ? last : board ? 'tasks' : 'plans';
  };
  return {
    hint: running ? `Tasks, issues, pull requests, actions and plans · ${running} plan${running === 1 ? '' : 's'} running` : 'Tasks, issues, pull requests, actions and plans',
    open: () => open(pick()),
  };
}

/** The switch over Tasks, Issues, Pull Requests, Actions and Plans: the lists of Work. */
export function WorkSwitch({ page }: { page: WorkPage }) {
  const open = useOpenWork();
  const board = useApp((s) => s.board.enabled);
  const plans = useApp((s) => s.plans.enabled);
  // Queue (BLG-1588): only while you're in a factory.
  const inFactory = useFactories().length > 0;
  const options = [
    ...(board ? [{ value: 'tasks' as const, label: 'Tasks', icon: 'task' as const }, { value: 'issues' as const, label: 'Issues', icon: 'issue' as const }, { value: 'pulls' as const, label: 'Pull Requests', icon: 'pr' as const }, { value: 'actions' as const, label: 'Actions', icon: 'pulse' as const }] : []),
    ...(plans ? [{ value: 'plans' as const, label: 'Plans', icon: 'flag' as const }] : []),
    ...(inFactory ? [{ value: 'queue' as const, label: 'Queue', icon: 'rows' as const }] : []),
  ];
  if (options.length < 2) return null;
  return (
    <div className={w.switch}>
      <Segmented<WorkPage> size="small" label="Work" value={page} onChange={open} options={options} />
    </div>
  );
}

/** A Work list with its switch above it. */
export function WorkFrame({ page, children }: { page: WorkPage; children: React.ReactNode }) {
  return (
    <div className={w.frame}>
      <WorkSwitch page={page} />
      <div className={w.page}>{children}</div>
    </div>
  );
}
