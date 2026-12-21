import type { Plan } from '@beluga/core/plans/model.js';
import type { ActionItem } from '../components/SpecMenu.js';
import type { usePlanActions } from './use-plans.js';

/**
 * The softer ways out of a plan (BLG-75), for its page's menu and its row in the sidebar: Pause or
 * Resume, Clear Requests (when it asks something of you) and Archive or Restore. Delete stays where it was.
 * `requests`: how many things it asks of you (planRequestCount).
 */
export function planWayOutItems(plan: Plan, requests: number, { api, act }: Pick<ReturnType<typeof usePlanActions>, 'api' | 'act'>): ActionItem[] {
  const runs = Boolean(plan.body) && plan.status === 'active' && !plan.closedAt && !plan.archivedAt;
  return [
    ...(runs
      ? [
          plan.paused
            ? { label: 'Resume', icon: 'play' as const, hint: 'It goes on from where it was', onSelect: () => void act(() => api.setPaused(plan.id, false), 'Plan resumed') }
            : { label: 'Pause', icon: 'pause' as const, hint: 'Nothing starts and it stops asking for you until you resume it', onSelect: () => void act(() => api.setPaused(plan.id, true), 'Plan paused') },
        ]
      : []),
    ...(requests
      ? [
          {
            label: 'Clear Requests',
            hint: `Declines or takes off ${requests === 1 ? 'the one thing' : `the ${requests} things`} it asks of you`,
            onSelect: () => void act(() => api.clearRequests(plan.id), 'Requests cleared'),
          },
        ]
      : []),
    plan.archivedAt
      ? { label: 'Restore Plan', hint: 'Back in the sidebar and the Inbox', onSelect: () => void act(() => api.restore(plan.id), 'Plan restored') }
      : { label: 'Archive Plan', hint: 'Off the sidebar and the Inbox, paused. Restore it from Plans', onSelect: () => void act(() => api.archive(plan.id), 'Plan archived') },
  ];
}
