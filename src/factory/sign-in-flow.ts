import type { Live } from '../machines/setup.js';
import { type SetupSignIn, claudeSignInLink, cleanCode, signInTrouble } from '../machines/setup-model.js';
import type { FactoryAgent } from '../shared/factory.js';
import { type SubscriptionRuntime, hasSubscriptions } from '../shared/subscriptions.js';
import { type FactorySignIns, memberSubscriptions } from './sign-ins.js';

/**
 * A member signs in to their own Claude or Codex on a factory from their app (BLG-1564). The
 * factory has no screen and no browser: it runs the provider's own sign-in in that member's
 * subscription folder (CLAUDE_CONFIG_DIR, CODEX_HOME), and its link (and Codex's one-time code) go
 * back to the member's app, as Set Up does (machines/setup.ts). Claude's page shows a code that the
 * member pastes back (factory.signIn.paste); Codex's device sign-in ends by itself.
 *
 * Beluga never sees the account's token: the provider's CLI keeps it in that folder (on a Mac
 * factory, in the Keychain under that folder's name). One sign-in at a time per member and agent.
 */

/** Codex's device sign-in as `codex login --device-auth` prints it: a link, and a one-time code to type there. */
export function codexDeviceCode(output: string): SetupSignIn | undefined {
  const url = /(https:\/\/\S+\/device)\b/.exec(output)?.[1];
  const code = url ? /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,6})\b/.exec(output)?.[1] : undefined;
  return url && code ? { url, code } : undefined;
}

export interface SignInFlowDeps {
  readonly signIns: FactorySignIns;
  /** Where a subscription signs in, its folder ready (Subscriptions.env). */
  readonly env: (runtime: SubscriptionRuntime, id: string) => Readonly<Record<string, string>>;
  /** The provider's own sign-in command for a folder (agent/runtime/registry.ts signInCommand). */
  readonly command: (runtime: SubscriptionRuntime, env: Readonly<Record<string, string>>) => readonly string[] | undefined;
  readonly spawn: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Live;
  /** It signed in: Subscriptions asks the CLIs again. */
  readonly signedIn: () => Promise<void>;
  /** This factory's name, for what's said. */
  readonly name: () => string;
  readonly platform?: NodeJS.Platform;
  /** How long the provider may take to print its link, and to finish after the code. */
  readonly linkMs?: number;
  readonly finishMs?: number;
}

/** What factory.signIn.start answers: the link to open (and a code to type there, or paste back). */
export type SignInStarted = SetupSignIn & { readonly agent: FactoryAgent };

interface Going {
  readonly live: Live;
  readonly ended: Promise<{ readonly code: number | null; readonly out: string }>;
}

const LINK_MS = 30_000;
const FINISH_MS = 60_000;
const LABEL: Readonly<Record<SubscriptionRuntime, string>> = { claude: 'Claude', codex: 'Codex' };

export class SignInFlow {
  private readonly going = new Map<string, Going>();

  constructor(private readonly deps: SignInFlowDeps) {}

  /** Start the member's sign-in (their subscription made first if they have none for it): the link, once it's printed. */
  async start(peer: string, agent: FactoryAgent): Promise<SignInStarted> {
    if (!hasSubscriptions(agent)) throw new Error('OpenCode has no sign-ins of members here yet: it runs on the factory’s own setup.');
    const key = `${peer} ${agent}`;
    this.going.get(key)?.live.kill();
    this.going.delete(key);
    const id = await this.subscriptionOf(peer, agent);
    const env = this.deps.env(agent, id);
    const command = this.deps.command(agent, env);
    if (!command?.length) throw new Error(`${LABEL[agent]} isn’t installed on ${this.deps.name()}.`);
    // Never a browser here: the link is opened in the member's app.
    const noBrowser = (this.deps.platform ?? process.platform) === 'win32' ? 'cmd /c rem' : 'true';
    const args = agent === 'codex' ? [...command.slice(1), '--device-auth'] : command.slice(1);
    const live = this.deps.spawn(command[0]!, args, { ...env, BROWSER: noBrowser });
    let out = '';
    let link: ((s: SetupSignIn) => void) | undefined;
    const linked = new Promise<SetupSignIn>((resolve) => (link = resolve));
    const ended = new Promise<{ code: number | null; out: string }>((resolve) => live.onExit((code) => resolve({ code, out })));
    live.onOut((text) => {
      out = `${out}${text}`.slice(-20_000);
      const said = agent === 'codex' ? codexDeviceCode(out) : claudeSignInLink(out);
      if (said) link?.(said);
    });
    this.going.set(key, { live, ended });
    void ended.then(async ({ code }) => {
      if (this.going.get(key)?.live !== live) return;
      // Codex's ends by itself once the code is typed on its page.
      if (agent === 'codex') this.going.delete(key);
      if (code === 0) await this.deps.signedIn().catch(() => undefined);
    });
    const said = await race(linked, ended.then(({ out: o }) => new Error(signInTrouble('claude', o, this.deps.name()).replace('Claude Code', LABEL[agent]))), this.deps.linkMs ?? LINK_MS);
    if (said instanceof Error || said === undefined) {
      live.kill();
      this.going.delete(key);
      throw said ?? new Error(`${LABEL[agent]} didn’t give a sign-in link on ${this.deps.name()}. Try again.`);
    }
    return { ...said, agent };
  }

  /** Claude's code, pasted in the member's app, goes into its sign-in here; it answers once it's done. */
  async paste(peer: string, agent: FactoryAgent, code: string): Promise<void> {
    const key = `${peer} ${agent}`;
    const going = this.going.get(key);
    if (!going) throw new Error('No sign-in is waiting for a code. Start it again.');
    going.live.write(`${cleanCode(code)}\n`);
    const ended = await race(going.ended, undefined as Promise<never> | undefined, this.deps.finishMs ?? FINISH_MS);
    this.going.delete(key);
    if (!ended) {
      going.live.kill();
      throw new Error('The sign-in didn’t finish. Start it again.');
    }
    if (ended.code !== 0) throw new Error(signInTrouble('claude', ended.out, this.deps.name()));
    await this.deps.signedIn().catch(() => undefined);
  }

  /** Signed out and removed: every one of the member's for that agent. */
  async remove(peer: string, agent: FactoryAgent): Promise<void> {
    if (!hasSubscriptions(agent)) return;
    this.going.get(`${peer} ${agent}`)?.live.kill();
    this.going.delete(`${peer} ${agent}`);
    const book = this.deps.signIns.book();
    for (const s of memberSubscriptions(book, this.deps.signIns.settings(), agent, peer)) await this.deps.signIns.remove({ peer, admin: false }, agent, s.id);
  }

  stop(): void {
    for (const g of this.going.values()) g.live.kill();
    this.going.clear();
  }

  /** The member's first one for that agent, or a new one (its sign-in isn't opened here: this flow runs it). */
  private async subscriptionOf(peer: string, agent: SubscriptionRuntime): Promise<string> {
    const own = memberSubscriptions(this.deps.signIns.book(), this.deps.signIns.settings(), agent, peer)[0];
    return own?.id ?? this.deps.signIns.addFor(peer, agent, `${LABEL[agent]} ${peer.slice(0, 6)}`);
  }
}

/** The first of `a` and `b` to settle, or undefined after `ms`. */
async function race<A, B>(a: Promise<A>, b: Promise<B> | undefined, ms: number): Promise<A | B | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([a, ...(b ? [b] : []), late]);
  } finally {
    clearTimeout(timer);
  }
}
