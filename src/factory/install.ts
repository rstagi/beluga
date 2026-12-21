import type { FactoryTool } from '../shared/factory.js';

/**
 * Installing tools on a factory from afar (BLG-1557): a fixed list of known tools, each with its
 * install command per package manager. Only a tool on the list is installed, by its id; nothing an
 * admin (or their agent) types becomes part of a command. A step that needs the administrator
 * password is not run here: its command goes back to the admin's screen, to run in a terminal there
 * where they type the password (Beluga never sees or keeps it). Anything not on the list: Open a
 * Terminal There.
 */

export type PackageTool = 'apt' | 'dnf' | 'brew' | 'winget';

interface ToolSpec {
  readonly label: string;
  /** The program that says it is there. */
  readonly bin: string;
  /** Per package manager: the command, and whether it needs the administrator. */
  readonly how: Partial<Record<PackageTool, { readonly command: string; readonly admin: boolean }>>;
  /** Installed with npm (the agents' CLIs): the same everywhere node is. */
  readonly npm?: string;
}

const apt = (pkg: string): { command: string; admin: boolean } => ({ command: `sudo apt-get install -y ${pkg}`, admin: true });
const dnf = (pkg: string): { command: string; admin: boolean } => ({ command: `sudo dnf install -y ${pkg}`, admin: true });
const brew = (pkg: string): { command: string; admin: boolean } => ({ command: `brew install ${pkg}`, admin: false });
const winget = (id: string): { command: string; admin: boolean } => ({ command: `winget install --silent --accept-source-agreements --accept-package-agreements --id ${id}`, admin: false });

/** The fixed list. A tool's id is the only thing a request names. */
export const TOOLS: Readonly<Record<FactoryTool, ToolSpec>> = {
  git: { label: 'git', bin: 'git', how: { apt: apt('git'), dnf: dnf('git'), brew: brew('git'), winget: winget('Git.Git') } },
  gh: { label: 'GitHub CLI', bin: 'gh', how: { apt: apt('gh'), dnf: dnf('gh'), brew: brew('gh'), winget: winget('GitHub.cli') } },
  node: { label: 'Node.js', bin: 'node', how: { apt: apt('nodejs npm'), dnf: dnf('nodejs npm'), brew: brew('node'), winget: winget('OpenJS.NodeJS.LTS') } },
  python: { label: 'Python', bin: 'python3', how: { apt: apt('python3 python3-venv python3-pip'), dnf: dnf('python3 python3-pip'), brew: brew('python'), winget: winget('Python.Python.3.12') } },
  docker: { label: 'Docker', bin: 'docker', how: { apt: apt('docker.io'), dnf: dnf('docker'), brew: { command: 'brew install --cask docker', admin: false }, winget: winget('Docker.DockerDesktop') } },
  sshd: { label: 'SSH server', bin: 'sshd', how: { apt: apt('openssh-server'), dnf: dnf('openssh-server') } },
  claude: { label: 'Claude Code', bin: 'claude', how: {}, npm: '@anthropic-ai/claude-code' },
  codex: { label: 'Codex', bin: 'codex', how: {}, npm: '@openai/codex' },
  opencode: { label: 'OpenCode', bin: 'opencode', how: {}, npm: 'opencode-ai' },
};

export const isKnownTool = (id: string): id is FactoryTool => Object.hasOwn(TOOLS, id);

/** How one tool installs on a system: its command and whether it needs the administrator; undefined: this system has no way here. */
export function installStep(id: FactoryTool, manager: PackageTool | undefined): { readonly command: string; readonly admin: boolean } | undefined {
  const spec = TOOLS[id];
  if (spec.npm) return { command: `npm install -g ${spec.npm}`, admin: false };
  return manager ? spec.how[manager] : undefined;
}

export interface InstallPorts {
  /** Run one command as the factory's own user (sh -c), to its end. */
  readonly sh: (command: string) => Promise<{ readonly code: number; readonly out: string }>;
}

export type InstallResult =
  | { readonly state: 'installed' | 'already'; readonly tool: FactoryTool }
  | { readonly state: 'needsAdmin'; readonly tool: FactoryTool; readonly command: string; readonly why: string }
  | { readonly state: 'noWay' | 'failed'; readonly tool: FactoryTool; readonly why: string };

/** The package manager this system has (undefined: none Beluga knows). */
export async function packageTool(ports: InstallPorts): Promise<PackageTool | undefined> {
  for (const m of ['apt-get', 'dnf', 'brew', 'winget'] as const) {
    if ((await ports.sh(`command -v ${m}`)).code === 0) return m === 'apt-get' ? 'apt' : m;
  }
  return undefined;
}

/** Which tools of the list are there. */
export async function toolsThere(ports: InstallPorts): Promise<Record<FactoryTool, boolean>> {
  const ids = Object.keys(TOOLS) as FactoryTool[];
  const there = await Promise.all(ids.map(async (id) => (await ports.sh(`command -v ${TOOLS[id].bin}`)).code === 0));
  return Object.fromEntries(ids.map((id, n) => [id, there[n]!])) as Record<FactoryTool, boolean>;
}

/** Install one tool of the list, by id. Anything else is refused before a command runs. */
export async function installTool(id: string, ports: InstallPorts): Promise<InstallResult> {
  if (!isKnownTool(id)) throw new Error(`${String(id).slice(0, 40)} isn’t on the list Beluga installs. Open a Terminal There for anything else.`);
  const spec = TOOLS[id];
  if ((await ports.sh(`command -v ${spec.bin}`)).code === 0) return { state: 'already', tool: id };
  const step = installStep(id, await packageTool(ports));
  if (!step) return { state: 'noWay', tool: id, why: `This system has no package tool Beluga knows for ${spec.label}. Open a Terminal There to install it.` };
  if (step.admin && (await ports.sh('sudo -n true')).code !== 0) {
    return { state: 'needsAdmin', tool: id, command: step.command, why: `Installing ${spec.label} needs the administrator password: run it in a terminal there, where you type it.` };
  }
  const ran = await ports.sh(step.command);
  if (ran.code !== 0) return { state: 'failed', tool: id, why: `${spec.label} didn’t install:\n${ran.out.trim().slice(-600)}` };
  return { state: 'installed', tool: id };
}
