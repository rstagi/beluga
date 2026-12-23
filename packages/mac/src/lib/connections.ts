import { useCallback, useEffect, useState } from 'react';
import type { ConnectionsView } from '@beluga/shared/capabilities.js';
import { useApi } from './beluga.js';

/** While a server starts, or a sign-in waits for your browser: asked again this soon. */
const SOON_MS = 1_000;

export interface Connections {
  readonly view: ConnectionsView | undefined;
  readonly failed: boolean;
  /** Ask again now. `fresh`: look at your agents' settings and try each server again. */
  readonly load: (fresh?: boolean) => void;
}

/** Beluga's own connections to your MCP servers, kept up to date while something is on its way. */
export function useConnections(): Connections {
  const api = useApi();
  const [got, setGot] = useState<{ readonly view?: ConnectionsView; readonly failed: boolean }>({ failed: false });
  const load = useCallback(
    (fresh = false) => {
      api.capabilities
        .connections(fresh ? { fresh } : {})
        .then((view) => setGot({ view: view as ConnectionsView, failed: false }))
        .catch(() => setGot((prev) => ({ ...prev, failed: true })));
    },
    [api],
  );
  useEffect(() => load(), [load]);
  useEffect(() => {
    if (!got.view?.busy) return;
    const t = setTimeout(load, SOON_MS);
    return () => clearTimeout(t);
  }, [got, load]);
  return { view: got.view, failed: got.failed, load };
}
