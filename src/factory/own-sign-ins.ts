import { execFile } from 'node:child_process';
import type { SubscriptionRuntime } from '../shared/subscriptions.js';

/**
 * The factory's own sign-ins (its Linux user's Claude and Codex): which account each is, for its
 * admins, and Sign Out (the provider's own logout in that config folder). Only what the provider's
 * CLI says is read: never its token or credentials file.
 */

export interface OwnSignInPort {
  /** The account's email, as the provider's CLI says it; undefined: it didn't say. */
  account(agent: SubscriptionRuntime, env: Readonly<Record<string, string>>): Promise<string | undefined>;
  /** Run the provider's logout in that folder. False: it didn't end well. */
  signOut(agent: SubscriptionRuntime, env: Readonly<Record<string, string>>): Promise<boolean>;
}

/** "maya@example.com" → "m•••@example.com" (as Stripe's activity shows it). */
export function maskEmail(email: string): string | undefined {
  const e = email.trim();
  const at = e.lastIndexOf('@');
  return at < 1 ? undefined : `${e[0]}•••${e.slice(at)}`.slice(0, 80);
}

/** How often an account is asked again (view() only reads what was last heard). */
const ASK_EVERY_MS = 60_000;

/** The accounts last heard, by subscription key; asked again in the background now and then. */
export class OwnAccounts {
  private readonly heard = new Map<string, string | undefined>();
  private readonly asked = new Map<string, number>();

  constructor(
    private readonly port: OwnSignInPort | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** The masked account last heard for `key`; asks again (not waited for) when it's old. */
  shown(key: string, agent: SubscriptionRuntime, env: () => Readonly<Record<string, string>>): string | undefined {
    const at = this.asked.get(key);
    if (this.port && (at === undefined || this.now() - at > ASK_EVERY_MS)) {
      this.asked.set(key, this.now());
      void this.port.account(agent, env()).then(
        (email) => this.heard.set(key, email ? maskEmail(email) : undefined),
        () => this.heard.delete(key),
      );
    }
    return this.heard.get(key);
  }

  /** Sign it out; what was heard of it goes. */
  async signOut(key: string, agent: SubscriptionRuntime, env: Readonly<Record<string, string>>): Promise<void> {
    if (!this.port) throw new Error('Signing out isn’t set up on this factory.');
    if (!(await this.port.signOut(agent, env))) throw new Error('The sign-out didn’t finish. Try again, or run its logout on the factory.');
    this.heard.delete(key);
    this.asked.delete(key);
  }
}

/** What `claude auth status --json` says the account is. */
export function readAccountEmail(stdout: string): string | undefined {
  try {
    const json = JSON.parse(stdout) as { loggedIn?: unknown; email?: unknown };
    return json.loggedIn === true && typeof json.email === 'string' ? json.email : undefined;
  } catch {
    return undefined;
  }
}

const OWN_CLI_MS = 30_000;

const runOut = (command: readonly string[], env: Readonly<Record<string, string>>): Promise<{ readonly ok: boolean; readonly out: string }> =>
  new Promise((resolve) => {
    execFile(command[0]!, command.slice(1), { windowsHide: true, env, timeout: OWN_CLI_MS, maxBuffer: 256 * 1024 }, (err, stdout) => resolve({ ok: !err, out: String(stdout ?? '') }));
  });

/** The real CLIs: `claude auth status --json` for the account (Codex doesn't say one), and each one's logout. */
export async function cliOwnSignIn(): Promise<OwnSignInPort> {
  const { signOutCommand } = await import('../agent/runtime/registry.js');
  const { claudeBinary } = await import('../agent/runtime/claude/status.js');
  const { settingsArgs } = await import('../agent/runtime/claude/settings-over.js');
  const { onSignIn } = await import('../agent/runtime/routing-env.js');
  return {
    account: async (agent, its) => {
      const bin = agent === 'claude' ? claudeBinary() : undefined;
      if (!bin) return undefined;
      const args = Object.keys(its).length ? settingsArgs(its) : [];
      return readAccountEmail((await runOut([bin, ...args, 'auth', 'status', '--json'], onSignIn(agent, process.env, its))).out);
    },
    signOut: async (agent, its) => {
      const command = signOutCommand(agent, its);
      return command ? (await runOut(command, onSignIn(agent, process.env, its))).ok : false;
    },
  };
}
