import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FACTORY_TOOLS, type FactoryTool, type SetupChecklist } from '../shared/factory.js';
import type { SignInReading } from './health.js';
import { type InstallPorts, type InstallResult, TOOLS, installTool, toolsThere } from './install.js';

/**
 * Set a factory up from afar (BLG-1557), on the factory's daemon: the checklist (tools, sign-ins,
 * models, projects and their variables' names, history), installing a tool of the fixed list,
 * adding a project by its git URL and setting a project's variable. The member book checks the role
 * before a call gets here (member-coverage.ts: admin), whatever the member's app says.
 *
 * A variable's value goes straight to the factory's variables (core/env-vars.ts) and nowhere else:
 * not the answer, not the history, not a log line, not the checklist. Only its name is said.
 */

const HISTORY_MAX = 200;
const History = z.object({ items: z.array(z.object({ at: z.number(), by: z.string().max(200), what: z.string().max(300) })).max(HISTORY_MAX).catch([]) });

export interface ReadyPort {
  /** Clone and make a project ready, as `asker`: its run id. */
  start(origin: string, asker?: string): { readonly id: string };
  status(id: string): { readonly id: string; readonly origin: string; readonly state: string; readonly steps?: ReadonlyArray<{ readonly words?: string; readonly error?: string; readonly state?: string }> } | undefined;
}

export interface SetupDeps extends InstallPorts {
  /** The factory's folder (its history file). */
  readonly dir: string;
  /** The projects there, with the names of their variables (never values). */
  readonly projects: () => ReadonlyArray<{ readonly id: string; readonly name: string; readonly variables: readonly string[] }>;
  /** Set one variable of a project ('' removes it). */
  readonly setVariable: (projectId: string, name: string, value: string | undefined) => void;
  /** A whole .env pasted for a project: the names it set (project-env.ts). */
  readonly importEnv?: (projectId: string, text: string) => readonly string[];
  readonly ready?: ReadyPort;
  readonly runners: () => ReadonlyArray<{ readonly kind: string }>;
  readonly signIns: () => readonly SignInReading[];
  readonly slack?: () => boolean | undefined;
  /** Who asks (a member's name, else the factory's own terminal). */
  readonly who: () => { readonly peer?: string; readonly name: string };
  readonly now?: () => number;
}

export class FactorySetupHere {
  private readonly adding: string[] = [];

  constructor(private readonly deps: SetupDeps) {}

  private get file(): string {
    return path.join(this.deps.dir, 'setup-history.json');
  }

  private history(): z.infer<typeof History>['items'] {
    try {
      const parsed = History.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data.items : [];
    } catch {
      return [];
    }
  }

  /** Noted with who did it: names only, never a value. */
  private note(what: string): void {
    const items = [...this.history(), { at: this.deps.now?.() ?? Date.now(), by: this.deps.who().name.slice(0, 200), what: what.slice(0, 300) }].slice(-HISTORY_MAX);
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ items })}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  async status(): Promise<SetupChecklist> {
    const there = await toolsThere(this.deps);
    const tools = FACTORY_TOOLS.map((id) => ({ id, label: TOOLS[id].label, there: there[id] }));
    const missingTools = tools.filter((t) => !t.there && t.id !== 'codex' && t.id !== 'opencode' && t.id !== 'sshd');
    const runners = this.deps.runners();
    const signIns = this.deps.signIns().filter((s) => !s.owner);
    const github = runners.some((r) => r.kind === 'github');
    const agentIn = signIns.some((s) => s.signedIn === true);
    const projects = this.deps.projects().map((p) => ({ id: p.id.slice(0, 200), name: p.name.slice(0, 200), variables: p.variables.slice(0, 500) }));
    const slack = this.deps.slack?.();
    const lines: SetupChecklist['lines'] = [
      { id: 'tools', state: missingTools.length ? 'missing' : 'ok', words: missingTools.length ? `Missing: ${missingTools.map((t) => t.label).join(', ')}` : 'git, gh, Node.js, Python, Docker and Claude Code are there' },
      { id: 'signIns', state: github && agentIn ? 'ok' : 'missing', words: [github ? undefined : 'GitHub isn’t signed in for the factory', agentIn ? undefined : 'no agent of its own is signed in (members can still use theirs)'].filter(Boolean).join('; ') || 'GitHub and its own agent are signed in' },
      { id: 'models', state: runners.some((r) => r.kind === 'local') ? 'ok' : 'unknown', words: runners.some((r) => r.kind === 'local') ? `${runners.filter((r) => r.kind === 'local').length} local model(s) added` : 'No local model added (optional)' },
      { id: 'projects', state: projects.length ? 'ok' : 'missing', words: projects.length ? `${projects.length} project(s)` : 'No project yet: add one by its git URL' },
      { id: 'slack', state: slack === undefined ? 'unknown' : slack ? 'ok' : 'missing', words: slack ? 'Slack is connected' : 'Slack isn’t connected (optional)' },
    ];
    const adding = this.adding
      .map((id) => this.deps.ready?.status(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({ id: r.id.slice(0, 64), origin: r.origin.slice(0, 500), state: r.state.slice(0, 40), words: (r.steps?.find((s) => s.error)?.error ?? r.steps?.at(-1)?.words ?? r.state).slice(0, 600) }));
    return { lines, tools, projects, adding, history: this.history() };
  }

  async install(id: FactoryTool): Promise<InstallResult> {
    const result = await installTool(id, this.deps);
    if (result.state === 'installed') this.note(`Installed ${TOOLS[id].label}`);
    return result;
  }

  addProject(url: string): { readonly id: string } {
    if (!this.deps.ready) throw new Error('Adding projects isn’t ready on this factory.');
    const run = this.deps.ready.start(url, this.deps.who().peer);
    this.adding.push(run.id);
    if (this.adding.length > 20) this.adding.shift();
    this.note(`Added the project ${url}`);
    return { id: run.id };
  }

  /** A whole .env pasted: its names noted and answered, its values kept only where variables are. */
  importEnv(projectId: string, text: string): { readonly names: readonly string[] } {
    const project = this.deps.projects().find((p) => p.id === projectId);
    if (!project || !this.deps.importEnv) throw new Error('That project isn’t on this factory.');
    const names = this.deps.importEnv(projectId, text);
    this.note(`Set ${names.length} variable(s) for ${project.name} from a .env: ${names.join(', ').slice(0, 200)}`);
    return { names };
  }

  /** Set (or with '' remove) one variable: its name is noted, its value goes only where variables are kept. */
  setVariable(projectId: string, name: string, value: string): { readonly name: string; readonly set: boolean } {
    const project = this.deps.projects().find((p) => p.id === projectId);
    if (!project) throw new Error('That project isn’t on this factory.');
    this.deps.setVariable(projectId, name, value === '' ? undefined : value);
    this.note(value === '' ? `Removed ${name} from ${project.name}` : `Set ${name} for ${project.name}`);
    return { name, set: value !== '' };
  }
}
