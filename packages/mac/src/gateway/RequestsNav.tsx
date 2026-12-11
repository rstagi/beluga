import { Icon } from '../components/Icon.js';
import { Badge } from '../components/ui.js';
import { t } from '../i18n/index.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { Row } from '../layout/sidebar-parts.js';
import { waitingForYou } from './RequestsView.js';

/**
 * Whether Requests has a row in the sidebar. Calm: none until there's a request at all (or you're
 * looking at them); then it stays, so what you sent (and your rules) is a click away.
 */
export const useRequestsShown = (): boolean => useApp((st) => st.gateway.enabled && (st.gateway.tasks.length > 0 || st.view.kind === 'requests'));

/** How many requests wait for you. */
export const useRequestsWaiting = (): number => useApp((st) => waitingForYou(st.gateway.tasks));

/** The sidebar's Requests row (tasks between Claudes), with how many wait for you. Only while the gateway runs. */
export function RequestsNav() {
  const actions = useActions();
  const shown = useRequestsShown();
  const selected = useApp((st) => st.view.kind === 'requests');
  const waiting = useRequestsWaiting();
  const live = useApp((st) => st.gateway.tasks.filter((t) => t.state === 'sent' || t.state === 'queued' || t.state === 'working' || t.state === 'awaiting_approval').length);
  if (!shown) return null;
  const words = waiting ? `${waiting} waiting for you` : live ? `${live} in progress` : 'Tasks between agents';
  return (
    <Row
      icon={<Icon name="hand" size={14} />}
      label="Requests"
      second={{ line: t(words) }}
      detail={words}
      selected={selected}
      onClick={() => actions.run({ type: 'view', view: { kind: 'requests' } })}
      trailing={waiting ? <Badge count={waiting} urgent /> : null}
    />
  );
}
