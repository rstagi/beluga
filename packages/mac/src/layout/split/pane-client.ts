import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { AppState, View } from '@beluga/core/store.js';

/**
 * A pane's client (BLG-1498): this Mac's own client and store, seen through the pane. Everything
 * is the window's (the state, the calls, toasts, dialogs) except the page: the pane's chat. So the
 * chat's parts, which all read the page from the state, draw the pane's chat with no change.
 *
 * Going somewhere from inside a pane (a link, a new chat sent) is the window's: `onGo` gives the
 * pane the focus and sends the window there (SplitView.tsx).
 */
export interface PaneClient {
  readonly client: SocketClient;
  /** The pane shows another chat now (the window went there, or a row replaced it). */
  setView(view: View): void;
  /** The pane is gone: it stops hearing the window's state (its views' redraws would go on, for nothing). */
  dispose(): void;
  /** Drawn again (React's StrictMode, while developing): hearing it again. */
  revive(): void;
}

type Store = SocketClient['store'];

export function paneClient(home: SocketClient, first: View, onGo: (view: View) => void): PaneClient {
  let view = first;
  // One subscription to the window's store for the pane's listeners (the views subscribe once, for good: lib/beluga.tsx).
  const own = new Set<() => void>();
  let homeOff: (() => void) | undefined;
  const relay = (): void => {
    for (const l of [...own]) l();
  };
  const attach = (): void => {
    homeOff ??= home.store.subscribe(relay);
  };
  // The last state composed, for the state it was composed from (a pick that holds still: lib/stable.ts).
  let seen: { readonly from: AppState; readonly view: View; readonly state: AppState } | undefined;
  const getState = (): AppState => {
    const from = home.store.getState();
    // The focused pane's page is the window's: its very state.
    if (from.view === view) return from;
    if (seen && seen.from === from && seen.view === view) return seen.state;
    seen = { from, view, state: { ...from, view } };
    return seen.state;
  };
  const subscribe = (listener: () => void): (() => void) => {
    own.add(listener);
    attach();
    return () => void own.delete(listener);
  };
  const dispatch: Store['dispatch'] = (action) => {
    if (action.type === 'view') onGo(action.view);
    else home.store.dispatch(action);
  };
  const overrides: Partial<Record<keyof Store, unknown>> = { getState, subscribe, dispatch };
  const store = new Proxy(home.store, {
    get(target, prop, receiver) {
      if (prop in overrides) return overrides[prop as keyof Store];
      const value = Reflect.get(target, prop, receiver === store ? target : receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const client = new Proxy(home, {
    get(target, prop) {
      if (prop === 'store') return store;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    client,
    setView(next) {
      if (next === view) return;
      view = next;
      relay();
    },
    dispose() {
      homeOff?.();
      homeOff = undefined;
    },
    revive() {
      if (own.size) attach();
    },
  };
}
