import { useCallback } from 'react';
import type { Method } from '@beluga/ipc/api.js';
import { toast, useApp, useBeluga } from '../../lib/beluga.js';
import { refreshFactories } from '../join/factories.js';
import { youIn } from './page-model.js';
import type { FactoryView } from '@beluga/shared/factory.js';

type FactoryMethod = Extract<Method, `factory.${string}`>;

/**
 * A factory action from the page (BLG-1528): call it, read the factories again, and say a failure
 * as a toast. `said`: a toast for when it worked. Answers the result, or undefined when it failed.
 */
export function useFactoryCall(): (method: FactoryMethod, args: readonly unknown[], said?: string) => Promise<unknown> {
  const { home: client } = useBeluga();
  return useCallback(
    (method, args, said) =>
      client.call(method, ...(args as [])).then(
        async (v) => {
          await refreshFactories(client);
          if (said) toast(client, said, 'success');
          return v;
        },
        (err: unknown) => {
          toast(client, err instanceof Error ? err.message : String(err), 'error');
          return undefined;
        },
      ),
    [client],
  );
}

/** Your peer id in a factory. */
export function useYouIn(view: FactoryView): string | undefined {
  const self = useApp((st) => st.network.self?.peerId);
  return youIn(view, self);
}

/** A member's name by peer id ("Someone" once they left). */
export const nameIn = (view: Pick<FactoryView, 'members'>, peerId: string): string => view.members.find((m) => m.peerId === peerId)?.name ?? 'Someone';
