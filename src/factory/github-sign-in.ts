import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Live } from '../machines/setup.js';
import { ghDeviceCode, signInTrouble } from '../machines/setup-model.js';
import type { GitOwnerBook } from './git-owner.js';

/**
 * A member's own GitHub sign-in on a factory, or the factory's own (BLG-1568): gh's device sign-in
 * runs on the factory with a gh config folder of its own (never the Linux user's), its link and code
 * go to the app in front of the person, and once it's done its token goes only to their file in the
 * GitOwnerBook; that folder is deleted. Stored in the folder's file, not the system's keyring, so
 * nothing is left there (on a Mac factory the Keychain item would be the Linux user's gh's).
 */

export interface GitHubSignInDeps {
  readonly book: GitOwnerBook;
  /** gh here (undefined: not installed). */
  readonly gh: () => string | undefined;
  readonly spawn: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Live;
  readonly run: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Promise<{ readonly code: number; readonly out: string }>;
  readonly name: () => string;
  /** Where the short-lived gh folders are made. */
  readonly tmp?: string;
  readonly linkMs?: number;
}

const LINK_MS = 30_000;

export class GitHubSignIn {
  private readonly going = new Map<string, Live>();

  constructor(private readonly deps: GitHubSignInDeps) {}

  /** gh's device sign-in for `who` (a member's peer id, or the factory's own): its link and code. It ends by itself once the code is typed on GitHub's page. */
  async start(who: string): Promise<{ readonly url: string; readonly code?: string }> {
    const gh = this.deps.gh();
    if (!gh) throw new Error(`gh isn’t installed on ${this.deps.name()}: an admin runs Set Up there first.`);
    this.going.get(who)?.kill();
    const dir = mkdtempSync(path.join(this.deps.tmp ?? os.tmpdir(), 'beluga-gh-'));
    const env = { GH_CONFIG_DIR: dir, GH_BROWSER: 'true', BROWSER: 'true', GH_PROMPT_DISABLED: '1' };
    const live = this.deps.spawn(gh, ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https', '--insecure-storage'], env);
    this.going.set(who, live);
    let out = '';
    let said: ((s: { url: string; code?: string }) => void) | undefined;
    const linked = new Promise<{ url: string; code?: string }>((resolve) => (said = resolve));
    let failed: ((e: Error) => void) | undefined;
    const ended = new Promise<never>((_r, reject) => (failed = reject));
    // A failure after the link was given is the person's to see on GitHub's page; it's not thrown again here.
    ended.catch(() => undefined);
    live.onOut((text) => {
      out = `${out}${text}`.slice(-20_000);
      const code = ghDeviceCode(out);
      if (code) said?.(code);
    });
    live.onExit((code) => {
      if (this.going.get(who) === live) this.going.delete(who);
      void this.finish(who, gh, env, code, out).then(
        () => undefined,
        (err: unknown) => failed?.(err instanceof Error ? err : new Error(String(err))),
      );
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_r, reject) => {
      timer = setTimeout(() => reject(new Error(`gh didn’t give a sign-in code on ${this.deps.name()}. Try again.`)), this.deps.linkMs ?? LINK_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([linked, ended, late]);
    } catch (err) {
      live.kill();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Signed out on the factory: the token is deleted from its file. */
  signOut(who: string): void {
    this.going.get(who)?.kill();
    this.going.delete(who);
    this.deps.book.setToken(who, undefined);
  }

  stop(): void {
    for (const l of this.going.values()) l.kill();
    this.going.clear();
  }

  /** gh ended: signed in, its token into `who`'s file; either way its folder is gone. */
  private async finish(who: string, gh: string, env: Readonly<Record<string, string>>, code: number | null, out: string): Promise<void> {
    try {
      if (code !== 0) throw new Error(signInTrouble('gh', out, this.deps.name()));
      const token = await this.deps.run(gh, ['auth', 'token', '--hostname', 'github.com'], env);
      if (token.code !== 0 || !token.out.trim()) throw new Error(`gh signed in on ${this.deps.name()}, but didn’t give its token. Sign in again.`);
      this.deps.book.setToken(who, token.out.trim());
    } finally {
      rmSync(env.GH_CONFIG_DIR!, { recursive: true, force: true });
    }
  }
}
