import type { Store } from '../core/store.js';
import type { Workspace } from '../workspaces/types.js';
import { LocalTaskLinks, type LinkedWork, type TaskReport } from './task-link.js';

/**
 * Do It on My Mac, this Mac's side (BLG-1537): the factory claims the task for you (factory.task.doHere
 * there → its key, title and project), then its worktree starts here from it, linked to the task; as
 * it moves (its pull request opened, merged) this Mac reports it back, so the team sees how it stands.
 */

export interface TaskHereDeps {
  readonly store: Store;
  readonly links: LocalTaskLinks;
  /** The factory's answer to doHere, through its membership link. */
  readonly callFactory: (factory: string, args: readonly unknown[]) => Promise<unknown>;
  /** Start a worktree here (as task_start does) → it. */
  readonly startWorktree: (projectId: string, prompt: string, name: string) => Promise<Workspace | undefined>;
  /** This computer's name as the team reads it ("Kayra’s MacBook"). */
  readonly place: () => string;
}

export interface TaskThere {
  readonly key: string;
  readonly title: string;
  readonly project?: string;
}

/** What its agent starts from: the task, and that the team follows it on the factory. */
export const taskPrompt = (t: TaskThere, factoryName: string): string => `Do ${t.key}: ${t.title}. It is a task on ${factoryName}'s board, claimed for you; the team sees how it stands there as this worktree moves (its pull request, then merged).`;

export class TaskHere {
  private stopWatch?: () => void;
  constructor(private readonly deps: TaskHereDeps) {}

  /** Claim it there, then its worktree here → its id. This Mac needs the project; else it says so (Start Here on the factory still works). */
  async doHere(factory: string, factoryName: string, key: string): Promise<string> {
    const t = (await this.deps.callFactory(factory, [factory, key])) as TaskThere;
    const projects = this.deps.store.getState().projects.filter((p) => p.root);
    const project = projects.find((p) => p.name === t.project) ?? (projects.length === 1 ? projects[0] : undefined);
    if (!project) throw new Error(`${t.project ?? 'Its project'} isn’t on this computer. Add it in Beluga first, or press Start Here to do it on ${factoryName}.`);
    const ws = await this.deps.startWorktree(project.id, taskPrompt(t, factoryName), t.key.toLowerCase());
    if (!ws) throw new Error(`Couldn’t start ${t.key} here.`);
    this.deps.links.link(ws.id, factory, key);
    void this.send();
    return ws.id;
  }

  /** Report each linked worktree's state as it changes. */
  watch(): () => void {
    let last = '';
    const off = this.deps.store.subscribe(() => {
      const now = JSON.stringify(Object.keys(this.deps.links.all()).map((id) => this.workOf(id)));
      if (now === last) return;
      last = now;
      void this.send();
    });
    this.stopWatch = off;
    return off;
  }

  stop(): void {
    this.stopWatch?.();
  }

  private workOf(wsId: string): LinkedWork | undefined {
    const st = this.deps.store.getState();
    const ws = st.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId);
    if (!ws) return undefined;
    const pr = (st as { prs?: Readonly<Record<string, { state: 'OPEN' | 'CLOSED' | 'MERGED'; url: string }>> }).prs?.[wsId];
    return { ...(ws.archived ? { archived: true } : {}), ...(pr ? { pr: { state: pr.state, url: pr.url } } : {}) };
  }

  private send(): Promise<void> {
    return this.deps.links.sendDue((id) => this.workOf(id), (factory, key, report: TaskReport) => this.deps.callFactory(factory, [factory, key, report]), this.deps.place());
  }
}
