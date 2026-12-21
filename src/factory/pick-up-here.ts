import type { NoticeEvent } from '../core/notify.js';
import { continueHere } from '../machines/continue-there.js';
import type { MoveCaller } from '../machines/move-plan.js';

/**
 * Continue Here on a Ready to pick up card (BLG-1617), on your own computer: continueHere
 * (machines/continue-there.ts), the same pull Slack's Move to my computer makes (BLG-1616). The factory
 * is the side it comes from, this computer the side it lands on: its project got ready here first
 * (found by its origin, else cloned), then its branch, changes not committed, scratch folder and
 * conversation; the factory's copy is archived. While its agent is at work there, it waits for the
 * turn to end. Then the chat opens here, ready to type into, and a notice says how it went.
 */

export interface PickUpHereDeps {
  /** This daemon, called the way a screen calls it. */
  readonly local: MoveCaller;
  /** The factory, as you, over your membership link. */
  readonly factory: (factoryId: string) => MoveCaller;
  /** This computer's name, as the move's steps say it. */
  readonly here: () => string;
  /** Show the new worktree's chat on the screens open here. */
  readonly open: (workspaceId: string) => void;
  readonly notify: (event: NoticeEvent) => void;
  /** The factory's view again (its card goes once the work left). */
  readonly refresh: () => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** → start(factory, its name, workspace id): the move runs in the background; a second Continue Here on the same one is refused. */
export function pickUpHere(deps: PickUpHereDeps): (factoryId: string, factoryName: string, workspaceId: string) => void {
  const moving = new Set<string>();
  return (factoryId, factoryName, workspaceId) => {
    if (moving.has(workspaceId)) throw new Error('It is already on its way here.');
    moving.add(workspaceId);
    const here = deps.here();
    void continueHere({ local: deps.local, remote: deps.factory(factoryId), workspaceId, thereName: factoryName, hereName: here, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
      .then(
        (made) => {
          deps.open(made);
          deps.notify({ kind: 'done', tag: 'ran', title: `Picked up from ${factoryName}`, body: 'It continues here, with its branch, changes, scratch folder and conversation.', channel: `ws:${made}`, key: `factory-pickup-done:${workspaceId}` });
        },
        (err: unknown) => deps.notify({ kind: 'problems', tag: 'ran', title: `Couldn’t pick it up from ${factoryName}`, body: `${err instanceof Error ? err.message : String(err)}. It stays on ${factoryName} as it was.` }),
      )
      .finally(() => {
        moving.delete(workspaceId);
        deps.refresh();
      });
  };
}
