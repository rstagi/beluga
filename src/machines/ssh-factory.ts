import { INSTALL_LINE, type Ran, SSH_KEEPALIVE, checkHost, remoteBeluga, runSsh } from './ssh-pair.js';

/**
 * Set Up a Factory over SSH (BLG-1566): from Add a Computer › ••• › Set Up a Factory…, one of your
 * ssh hosts becomes your team's factory without a Terminal. Over your own ssh (your keys and agent,
 * batch mode: it never asks for or keeps a password), as Add Over SSH does (ssh-pair.ts, whose steps
 * it reuses as they are): Beluga installed when it's missing, then `beluga factory setup --json`
 * there, and the first invite (an admin's) back here.
 *
 * It refuses before changing anything: a host ssh can't reach in batch mode, a system the install
 * line doesn't support, and a Beluga there that is already a factory or someone's computer.
 */

const BATCH = ['-o', 'BatchMode=yes'] as const;

/** The admin's invite to the new factory. */
export interface FactorySetUp {
  readonly factory: string;
  readonly link: string;
  readonly code: string;
  readonly expires: number;
}

/** Refused, before anything changed there: why, and what to do instead. */
export class FactorySetupRefused extends Error {
  constructor(
    message: string,
    readonly kind: 'unreachable' | 'system' | 'factory' | 'computer',
  ) {
    super(message);
  }
}

export interface SshFactoryDeps {
  readonly ssh: string;
  readonly signal?: AbortSignal;
  /** Says what it's doing ("Installing Beluga on build-box…"). */
  readonly step?: (text: string) => void;
  /** Runs one ssh command (default: ssh-pair's runSsh). */
  readonly run?: (args: readonly string[]) => Promise<Ran>;
}

/** A factory's name as it goes over ssh: letters, digits, spaces and . _ - only (nothing the shell reads). */
export function factoryNameArg(name: string | undefined): string | undefined {
  const clean = (name ?? '').replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 80);
  return clean ? `"${clean}"` : undefined;
}

const notInstalled = (r: Ran): boolean => r.code === 127 || /beluga: (command )?not found|not found: beluga/i.test(r.err);
const tail = (r: Ran): string => (r.err || r.out).trim().slice(-600);
const SUPPORTED = new Set(['Linux', 'Darwin']);

/** The last JSON line a command printed. */
function lastJson(out: string): Record<string, unknown> | undefined {
  for (const line of out.trim().split('\n').reverse()) {
    try {
      const v = JSON.parse(line.trim()) as unknown;
      if (v && typeof v === 'object') return v as Record<string, unknown>;
    } catch {
      // not JSON: a line of the setup's own
    }
  }
  return undefined;
}

export async function setUpFactoryOverSsh(hostTyped: string, name: string | undefined, deps: SshFactoryDeps): Promise<FactorySetUp> {
  const host = checkHost(hostTyped);
  const base = [...SSH_KEEPALIVE, ...BATCH, host];
  const run = (command: string): Promise<Ran> => (deps.run ? deps.run([...base, command]) : runSsh(deps.ssh, [...base, command], deps.signal));

  deps.step?.(`Reaching ${host}…`);
  const system = await run('uname -s');
  if (system.code === 255) throw new FactorySetupRefused(`ssh couldn’t reach ${host} with your keys. Check that \`ssh ${host}\` works without a password (your key, or your ssh agent).`, 'unreachable');
  const os = system.out.trim();
  if (system.code !== 0 || !SUPPORTED.has(os)) throw new FactorySetupRefused(`${host} runs ${os || 'a system Beluga can’t tell'}: a factory runs on Linux or macOS for now.`, 'system');

  let version = await run(remoteBeluga('version'));
  if (notInstalled(version)) {
    deps.step?.(`Installing Beluga on ${host}…`);
    const installed = await run(INSTALL_LINE);
    if (installed.code !== 0) throw new Error(`Beluga couldn’t be installed on ${host}:\n${tail(installed)}`);
    version = await run(remoteBeluga('version'));
  }
  if (version.code !== 0) throw new Error(`Beluga on ${host} didn’t answer:\n${tail(version)}`);

  deps.step?.(`Making ${host} a factory…`);
  const named = factoryNameArg(name);
  const made = await run(remoteBeluga(`factory setup --json${named ? ` --name ${named}` : ''}`));
  const said = lastJson(made.out);
  if (said?.refused === 'factory') throw new FactorySetupRefused(`${host} is already the factory ${String(said.name ?? '')}: join it with an invite from one of its admins.`, 'factory');
  if (said?.refused === 'computer') throw new FactorySetupRefused(`Beluga on ${host} is someone’s own computer, with their account. A factory is its own person: use a fresh computer, or run \`beluga computers start-fresh\` there first.`, 'computer');
  if (typeof said?.link === 'string' && typeof said.code === 'string') {
    return { factory: String(said.factory ?? host), link: said.link, code: said.code, expires: typeof said.expires === 'number' ? said.expires : Date.now() + 86_400_000 };
  }
  throw new Error(typeof said?.error === 'string' ? said.error : `${host} didn’t become a factory:\n${tail(made)}`);
}
