import { channelOf } from '@beluga/core/store.js';
import { type AskedBy, askedByOf } from '@beluga/shared/asked-by.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import c from './machines.module.css';

/**
 * Work another device of yours asked for (BLG-1342), on the computer that runs it: it sits in its
 * project (or Chats) with a laptop mark on its row, its toolbar says For <name>, and its conversation
 * is watch-only, with Take Over Here as the one action (which makes it this computer's own). The
 * asker's side is unchanged: inside a computer's pane (useMachine) none of this shows.
 */

/** A piece of work's asker, as this computer shows it: none inside another computer's pane. */
export function useAskedHere(ws: Pick<Workspace, 'askedBy'> | undefined): AskedBy | undefined {
  const machine = useMachine();
  return machine ? undefined : askedByOf(ws?.askedBy);
}

/** The workspace on this page and who asked for it, when another device did (this computer's own window only). */
export function useAskedPage(): { readonly id: string; readonly by: AskedBy } | undefined {
  const machine = useMachine();
  const found = useApp((st) => {
    const channel = channelOf(st.view);
    if (!channel.startsWith('ws:')) return undefined;
    const id = channel.slice(3);
    const ws = st.projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    const by = askedByOf(ws?.askedBy);
    return ws && by ? { id: ws.id, by } : undefined;
  }, sameDeep);
  return machine ? undefined : found;
}

/** In place of the message box: whose work this is, and Take Over Here. */
export function AskedStrip({ id, by }: { id: string; by: AskedBy }) {
  const api = useApi();
  const { client } = useBeluga();
  const [taking, setTaking] = useState(false);
  // Linked now: its questions ring there; otherwise they ring here (BLG-1426, core/notify.ts).
  const linked = useApp((st) => st.askers?.[by.id] === true);
  const takeOver = (): void => {
    setTaking(true);
    api.workspaces.takeOver(id).then(
      () => setTaking(false),
      (err: unknown) => {
        setTaking(false);
        toast(client, `Couldn’t take it over: ${err instanceof Error ? err.message : String(err)}`, 'error');
      },
    );
  };
  return (
    <div className={c.askedStrip} role="status" aria-label={`Work for ${by.name}`}>
      <Icon name="laptop" size={16} />
      <span className={c.askedWords}>
        <span className={c.askedTitle}>{by.name} asked for this</span>
        <span className={c.askedSub}>{linked ? `You can watch it here. Its questions and approvals go to ${by.name}.` : `You can watch it here. ${by.name} isn’t linked now, so its questions and approvals come here.`}</span>
      </span>
      <Button variant="primary" onClick={takeOver} disabled={taking}>
        Take Over Here
      </Button>
    </div>
  );
}

/** The toolbar's word for asked work: For <name>. */
export function AskedTag() {
  const page = useAskedPage();
  if (!page) return null;
  return (
    <span className={c.tag} title={`${page.by.name} asked for this work; it runs here`}>
      <Icon name="laptop" size={12} />
      For {page.by.name}
    </span>
  );
}
