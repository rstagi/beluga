import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Git and GitHub on a factory as the work's owner (BLG-1526). Today a computer has one git identity
 * and one gh sign-in, the Linux user's. On a factory each member has their own beside their agent
 * sign-ins: a git name and email (sent from their app at join, editable) and a GitHub token (from
 * gh's device-code flow run from their app, kept here in their own file, never in the Linux user's
 * gh config). The factory may have a GitHub sign-in of its own, for clones and for work whose owner
 * has none there: its commits still carry the owner's name and email.
 *
 * At run start the run's environment gets GIT_AUTHOR_* and GIT_COMMITTER_* from the owner, GH_TOKEN,
 * and a git credential helper that answers only that run (the token is in its environment, nowhere
 * else). The owner is the item's owner, never whoever sent the last message. A token never goes into
 * a prompt, a log, a state snapshot, the phone, or a remote URL written to .git/config.
 *
 * Plainly: every run on a factory runs as one Linux user, so a run could read a token file there.
 */

export const GitIdentity = z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().email().max(200) }).strict();
export type GitIdentity = z.infer<typeof GitIdentity>;

/** The factory's own, in the book (members are peer ids). */
export const FACTORY_GIT = 'factory';
/** A member's peer id (base64url, or hex in older demos), or the factory's own. */
const WHO = /^([A-Za-z0-9_-]{16,128}|factory)$/;
const TOKEN = /^[A-Za-z0-9_.-]{20,400}$/;

/** Members' git names, emails and tokens, one file each in `<dir>` (only the Linux user may read them). */
export class GitOwnerBook {
  constructor(private readonly dir: string) {}

  setIdentity(peer: string, identity: GitIdentity): void {
    this.write(`${this.who(peer)}.json`, JSON.stringify(GitIdentity.parse(identity)));
  }

  identity(peer: string): GitIdentity | undefined {
    const raw = this.read(`${this.who(peer)}.json`);
    const parsed = raw === undefined ? undefined : GitIdentity.safeParse(safeJson(raw));
    return parsed?.success ? parsed.data : undefined;
  }

  /** A member's own GitHub token (or the factory's: FACTORY_GIT); undefined removes it. */
  setToken(peer: string, token: string | undefined): void {
    const file = path.join(this.dir, `${this.who(peer)}.token`);
    if (token === undefined) return void rmSync(file, { force: true });
    if (!TOKEN.test(token.trim())) throw new Error('That doesn’t look like a GitHub token.');
    this.write(`${this.who(peer)}.token`, token.trim());
  }

  token(peer: string): string | undefined {
    const t = this.read(`${this.who(peer)}.token`)?.trim();
    return t && TOKEN.test(t) ? t : undefined;
  }

  hasToken(peer: string): boolean {
    return this.token(peer) !== undefined;
  }

  /** A member removed: their token and identity deleted at once. */
  forget(peer: string): void {
    for (const ext of ['json', 'token']) rmSync(path.join(this.dir, `${this.who(peer)}.${ext}`), { force: true });
  }

  private who(peer: string): string {
    if (!WHO.test(peer)) throw new Error('Not a member of this factory.');
    return peer;
  }

  private read(name: string): string | undefined {
    try {
      return readFileSync(path.join(this.dir, name), 'utf8');
    } catch {
      return undefined;
    }
  }

  private write(name: string, body: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, name);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, file);
  }
}

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/**
 * The credential helper: a node script run by path (so it works on a Windows factory too). It
 * answers GitHub's https asks with the token in its run's environment, and nothing else.
 */
const HELPER = `#!/usr/bin/env node
// Beluga's git credential helper on a factory: the token of the run that started git, from its environment.
if (process.argv[2] !== 'get') process.exit(0);
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => {
  const host = /^host=(.*)$/m.exec(input)?.[1];
  const token = process.env.BELUGA_GIT_TOKEN;
  if (token && host === 'github.com') process.stdout.write('username=x-access-token\\npassword=' + token + '\\n');
});
`;

/** The helper's file in `dir`, written when it isn't there or is another version. */
export function credentialHelper(dir: string): string {
  const file = path.join(dir, 'git-credential-beluga.cjs');
  if (!existsSync(file) || readFileSync(file, 'utf8') !== HELPER) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, HELPER, { mode: 0o700 });
    chmodSync(file, 0o700);
  }
  return file;
}

/** As git's `!` helper runs it: forward slashes, quoted, so a Windows path with spaces works too. */
const helperCommand = (helper: string, node: string): string => {
  const p = (s: string): string => `"${s.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
  return `!${p(node)} ${p(helper)}`;
};

/** Where a run's GitHub token comes from: the owner's own, else the factory's. */
export type TokenFrom = 'owner' | 'factory' | 'none';

export interface OwnerGit {
  readonly env: Readonly<Record<string, string>>;
  readonly token: TokenFrom;
}

/**
 * The environment a run for `owner` gets: their name on every commit; the owner's token, else the
 * factory's, for GitHub (GH_TOKEN for gh; the helper for git). No owner identity: the author is left
 * as the computer has it, and the run's notes say so.
 */
export function ownerGitEnv(owner: string, book: GitOwnerBook, helper: string, node: string = process.execPath): OwnerGit {
  const id = book.identity(owner);
  const own = book.token(owner);
  const token = own ?? book.token(FACTORY_GIT);
  const env: Record<string, string> = {
    ...(id ? { GIT_AUTHOR_NAME: id.name, GIT_AUTHOR_EMAIL: id.email, GIT_COMMITTER_NAME: id.name, GIT_COMMITTER_EMAIL: id.email } : {}),
    ...(token ? credentialEnv(token, helper, node) : {}),
  };
  return { env, token: own ? 'owner' : token ? 'factory' : 'none' };
}

/**
 * Just the token and the helper: for a clone the asking member starts. The helper list is cleared
 * first (an empty value), so the Linux user's own gh or keychain helper never answers for it.
 */
export function credentialEnv(token: string, helper: string, node: string = process.execPath): Record<string, string> {
  return {
    GH_TOKEN: token,
    BELUGA_GIT_TOKEN: token,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_1: helperCommand(helper, node),
  };
}

/** The names of what's secret in a run's environment: kept out of what Beluga shows or logs of it. */
export const SECRET_GIT_ENV = ['GH_TOKEN', 'BELUGA_GIT_TOKEN'] as const;

/** For the clone of a project made ready on a factory: the asking member's token, else the factory's; undefined: neither. */
export function cloneGitEnv(asker: string | undefined, book: GitOwnerBook, helper: string): Record<string, string> | undefined {
  const token = (asker ? book.token(asker) : undefined) ?? book.token(FACTORY_GIT);
  return token ? credentialEnv(token, helper) : undefined;
}
