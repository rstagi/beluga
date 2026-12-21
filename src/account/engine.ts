import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { SwappableIdentity } from '../core/identity.js';
import { DeviceRoster } from '../companion/protocol.js';
import { CARRIED_SETTINGS, IDENTITY_FILE, NETWORK_DIRS, NETWORK_FILES } from '../machines/network-files.js';
import { generateIdentity, type Identity, identityFromPem, saveIdentity } from '../net/crypto.js';
import { readJson } from '../net/mesh/files.js';
import type { AccountStatus, SignedIn } from './views.js';
import { type AccountContents, type AccountFileEntry, readAccountFile, writeAccountFile } from './file.js';
import { entryPath, listFile, settingsFile } from './paths.js';
import { type Placement, placementWords } from './second-device.js';
import { STANDBY_IDENTITY } from '../machines/identity-load.js';
import { accountInPlace, forgetAccount, importParked, isParked, listAccounts, markSaved, parkAccount, recoverAccountMove, rememberAccount, restoreAccount, setActiveAccount } from './store.js';

/**
 * Signing out, in and switching while Beluga runs (BLG-1345). The daemon's parts that are you on
 * the network (the friends network, the companion host with Machines,
 * calls) stop, the account's files are parked (store.ts) or restored, the identity is swapped
 * (core/identity.ts), and the parts start again: no restart. Everything else is the device's and goes
 * on: projects, worktrees, runs, the board.
 *
 * Signed out, the daemon runs on a one-off key nobody knows, never saved, and starts nothing of
 * the account: a run that needs a friend finds the network off.
 */

export interface AccountHooks {
  /** ~/.beluga. */
  readonly home: string;
  readonly you: SwappableIdentity;
  /** Stop everything that is you on the network (it may already be stopped). */
  readonly stopAccount: () => Promise<void>;
  /** Start it again with the identity now in place (`network: false`: only what pairs this device, BLG-1402). */
  readonly startAccount: (opts?: { readonly network?: boolean }) => Promise<void>;
  /** Who you are, for the list and the file's header. */
  readonly name?: () => string | undefined;
  /** The account changed: screens read account.status again. */
  readonly onChange?: () => void;
  readonly log?: (line: string) => void;
  /** Lower only in tests. */
  readonly scrypt?: { N: number; r: number; p: number };
  /** Signing in from a file: where the account lives decides holder or one more peer (second-device.ts). */
  readonly placeFromFile?: (identity: Identity, roster: DeviceRoster | undefined) => Promise<Placement>;
  /** This device's name in plain words ("This Mac"). */
  readonly here?: string;
}

export type { AccountStatus, AccountView, SignedIn } from './views.js';

export type SignIn = { readonly peerId: string } | { readonly file: Uint8Array; readonly passphrase?: string };
/** As the screens and the terminal ask: a kept account, or a file by its full path. */
export type SignInFrom = { readonly peerId: string } | { readonly path: string; readonly passphrase?: string };

/** What the API's account.* methods reach: the daemon's engine, or the demo's stand-in. */
export interface AccountService {
  status(): AccountStatus;
  saveTo(file: string, passphrase?: string): { path: string; status: AccountStatus };
  signOut(): Promise<AccountStatus>;
  signInFrom(from: SignInFrom): Promise<SignedIn>;
  switchTo(peerId: string): Promise<SignedIn>;
  forget(peerId: string): AccountStatus;
  startNew(): Promise<AccountStatus>;
  startToJoin(): Promise<AccountStatus>;
}

/** An account file is a few MB in practice; the file's own caps stop the rest. */
const MAX_READ_BYTES = 2 * 1024 * 1024 * 1024 + 64 * 1024 * 1024;

function absolute(file: string): string {
  if (!path.isAbsolute(file)) throw new Error('Choose where the account file is with its full path.');
  return path.normalize(file);
}

/** Written whole or not at all, readable only by you. */
function writeWhole(file: string, bytes: Buffer): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readAccountBytes(file: string): Buffer {
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error('There is no account file there.');
  if (st.size > MAX_READ_BYTES) throw new Error('That file is too big to be an account file.');
  return readFileSync(file);
}


/** Signed out at start: an account list here, and no account in place. A fresh install is not signed out. */
export function signedOutAtStart(home: string): boolean {
  recoverAccountMove(home);
  return !accountInPlace(home) && existsSync(listFile(home));
}

/** An account in place that was never used: no friends, chats, groups, devices or computers, and not in the list. */
function untouched(home: string): boolean {
  const used = [...NETWORK_FILES, ...NETWORK_DIRS, 'device-set.json', 'devices.json', 'machines.json', 'always-on.json'].some((rel) => existsSync(entryPath(home, rel)));
  const me = identityInPlace(home).peerId;
  return !used && !listAccounts(home).accounts.some((a) => a.peerId === me);
}

/** The identity in place, read (never made). */
function identityInPlace(home: string, file: string = IDENTITY_FILE): Identity {
  const raw = readJson(entryPath(home, file)) as { privateKey?: unknown } | undefined;
  if (typeof raw?.privateKey !== 'string') throw new Error('The account here has no readable identity.');
  return identityFromPem(raw.privateKey);
}

/**
 * Whose devices these are, as the device set here says (its signed roster's owner): the account on a
 * device that never signed in through this engine, a peer whose identity.json is its own key.
 */
function ownerInSet(home: string): string | undefined {
  const set = readJson(entryPath(home, 'device-set.json')) as { roster?: { owner?: unknown } } | undefined;
  return typeof set?.roster?.owner === 'string' ? set.roster.owner : undefined;
}

/**
 * Which file holds the account's own identity: identity.json, or (one more device of yours, with
 * your network on another, BLG-1347) the standby copy, while identity.json holds this device's key.
 */
function accountIdentityFile(home: string): string {
  const active = listAccounts(home).active ?? ownerInSet(home);
  if (!active || !existsSync(entryPath(home, STANDBY_IDENTITY))) return IDENTITY_FILE;
  try {
    return identityInPlace(home).peerId !== active && identityInPlace(home, STANDBY_IDENTITY).peerId === active ? STANDBY_IDENTITY : IDENTITY_FILE;
  } catch {
    return IDENTITY_FILE;
  }
}

function settingsHere(home: string): Record<string, unknown> {
  const raw = readJson(settingsFile(home));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** What an account file of the account in place holds: identity, network files, carried settings, roster. */
export function accountContentsHere(home: string, now = Date.now()): AccountContents {
  const files: AccountFileEntry[] = [];
  const own = accountIdentityFile(home);
  const add = (rel: string): void => {
    if (rel === IDENTITY_FILE && own !== IDENTITY_FILE) {
      files.push({ path: IDENTITY_FILE, data: new Uint8Array(readFileSync(entryPath(home, own))) });
      return;
    }
    const abs = entryPath(home, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const name of readdirSync(abs).sort()) add(`${rel}/${name}`);
    else if (st.isFile()) files.push({ path: rel, data: new Uint8Array(readFileSync(abs)) });
  };
  for (const rel of [IDENTITY_FILE, ...NETWORK_FILES, ...NETWORK_DIRS]) add(rel);
  const settings = Object.fromEntries(Object.entries(settingsHere(home)).filter(([k]) => (CARRIED_SETTINGS as readonly string[]).includes(k)));
  const set = readJson(entryPath(home, 'device-set.json')) as { roster?: unknown } | undefined;
  const roster = DeviceRoster.safeParse(set?.roster);
  return { files, settings, ...(roster.success ? { roster: roster.data } : {}), savedAt: now };
}

export class AccountEngine implements AccountService {
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly hooks: AccountHooks) {}

  status(): AccountStatus {
    const { home } = this.hooks;
    const list = listAccounts(home);
    const signedIn = accountInPlace(home);
    const me = signedIn ? this.accountId() : undefined;
    const mine = list.accounts.find((a) => a.peerId === me);
    const name = signedIn ? (this.name() ?? mine?.name) : undefined;
    return {
      signedIn,
      ...(me ? { peerId: me } : {}),
      ...(name ? { name } : {}),
      ...(mine?.saved ? { saved: mine.saved } : {}),
      accounts: list.accounts.map((a) => ({ peerId: a.peerId, name: a.name, lastUsed: a.lastUsed, ...(a.saved ? { saved: a.saved } : {}), active: a.peerId === me })),
    };
  }

  /** An account file of you, as bytes (the caller writes them where you chose). Signed in only. */
  save(passphrase?: string): Buffer {
    const { home } = this.hooks;
    if (!accountInPlace(home)) throw new Error('Sign in first: there is no account here to save.');
    const me = identityInPlace(home, accountIdentityFile(home));
    const name = this.name() ?? 'Your account';
    const bytes = writeAccountFile(accountContentsHere(home), { name, ...(passphrase ? { passphrase } : {}), ...(this.hooks.scrypt ? { scrypt: this.hooks.scrypt } : {}) });
    // Remembered here, so the list knows a file was saved (and, existing now, a restart signed out stays signed out).
    if (!listAccounts(home).accounts.some((a) => a.peerId === me.peerId)) {
      rememberAccount(home, { peerId: me.peerId, name });
      setActiveAccount(home, me.peerId);
    }
    markSaved(home, me.peerId);
    this.hooks.onChange?.();
    return bytes;
  }

  /** Save an account file at `file` (a full path, as chosen): written whole, 0600. */
  saveTo(file: string, passphrase?: string): { path: string; status: AccountStatus } {
    const where = absolute(file);
    writeWhole(where, this.save(passphrase));
    return { path: where, status: this.status() };
  }

  signInFrom(from: SignInFrom): Promise<SignedIn> {
    if ('peerId' in from) return this.signIn({ peerId: from.peerId });
    return this.signIn({ file: readAccountBytes(absolute(from.path)), ...(from.passphrase ? { passphrase: from.passphrase } : {}) });
  }

  /** A new account on this device, signed out: a new identity, nothing else of anyone's. */
  /**
   * Signed out, I Already Use Beluga (BLG-1402): this device gets an identity only so it can pair. It is
   * never listed as an account and never goes online as someone: joining your devices makes it yours.
   */
  startToJoin(): Promise<AccountStatus> {
    return this.queue(async () => {
      const { home, you } = this.hooks;
      if (accountInPlace(home)) return this.status();
      const fresh = generateIdentity();
      saveIdentity(entryPath(home, IDENTITY_FILE), fresh);
      you.swap(fresh);
      await this.hooks.startAccount({ network: false }).catch((err: unknown) => this.hooks.log?.(`account: couldn't get ready to join your devices: ${words(err)}`));
      this.hooks.onChange?.();
      return this.status();
    });
  }

  startNew(): Promise<AccountStatus> {
    return this.queue(async () => {
      const { home, you } = this.hooks;
      if (accountInPlace(home)) throw new Error('An account is signed in here. Sign out first.');
      const fresh = generateIdentity();
      saveIdentity(entryPath(home, IDENTITY_FILE), fresh);
      rememberAccount(home, { peerId: fresh.peerId, name: this.name() ?? 'New account' });
      setActiveAccount(home, fresh.peerId);
      you.swap(fresh);
      await this.hooks.startAccount().catch((err: unknown) => this.hooks.log?.(`account: started, but the network didn't: ${words(err)}`));
      this.hooks.onChange?.();
      return this.status();
    });
  }

  signOut(): Promise<AccountStatus> {
    return this.queue(() => this.doSignOut());
  }

  signIn(from: SignIn): Promise<SignedIn> {
    return this.queue(() => this.doSignIn(from));
  }

  /** Sign out of the account here and into `peerId`; if that fails, back into the one before. */
  switchTo(peerId: string): Promise<SignedIn> {
    return this.queue(async () => {
      const before = accountInPlace(this.hooks.home) ? this.accountId() : undefined;
      if (before === peerId) return { ...this.status(), from: 'already' as const };
      if (!isParked(this.hooks.home, peerId)) throw new Error('That account is not kept on this device.');
      await this.doSignOut();
      try {
        return await this.doSignIn({ peerId });
      } catch (err) {
        if (before) await this.doSignIn({ peerId: before }).catch((e: unknown) => this.hooks.log?.(`account: couldn't sign back in: ${words(e)}`));
        throw err;
      }
    });
  }

  /** Forget an account kept on this device (not the one signed in). */
  forget(peerId: string): AccountStatus {
    if (accountInPlace(this.hooks.home) && this.accountId() === peerId) throw new Error('Sign out of this account before forgetting it.');
    forgetAccount(this.hooks.home, peerId);
    this.hooks.onChange?.();
    return this.status();
  }

  // ---- the steps

  private async doSignOut(): Promise<AccountStatus> {
    const { home, you } = this.hooks;
    if (!accountInPlace(home)) return this.status();
    const me = this.accountId();
    const name = this.name() ?? listAccounts(home).accounts.find((a) => a.peerId === me)?.name ?? 'Your account';
    await this.hooks.stopAccount();
    try {
      parkAccount(home, { peerId: me, name });
    } catch (err) {
      // Still you: everything back on as it was.
      await this.hooks.startAccount().catch((e: unknown) => this.hooks.log?.(`account: didn't start again: ${words(e)}`));
      throw err;
    }
    // Nobody's key: whatever still reads `you` (a room joined before) is no longer the account.
    you.swap(generateIdentity());
    this.hooks.log?.('account: signed out');
    this.hooks.onChange?.();
    return this.status();
  }

  private async doSignIn(from: SignIn): Promise<SignedIn> {
    const { home, you } = this.hooks;
    let peerId: string;
    let source: SignedIn['from'] = 'kept';
    let roster: DeviceRoster | undefined;
    if ('file' in from) {
      // Read and checked whole before anything here changes: a changed file is refused here.
      const opened = readAccountFile(from.file, from.passphrase);
      peerId = opened.identity.peerId;
      roster = opened.roster;
      if (accountInPlace(home) && this.accountId() === peerId) return { ...this.status(), from: 'already' };
      // A new install's own account, never used (first run): set aside for the file's, never kept.
      const fresh = accountInPlace(home) && untouched(home) ? this.accountId() : undefined;
      if (accountInPlace(home) && !fresh) throw new Error('Another account is signed in here. Sign out first, or switch.');
      if (fresh) {
        await this.doSignOut();
        forgetAccount(home, fresh);
      }
      if (!isParked(home, peerId)) {
        importParked(home, {
          info: { peerId, name: opened.summary.name },
          files: opened.files,
          carried: opened.settings as Record<string, unknown>,
          ...(opened.roster ? { extra: [{ path: 'device-set.json', data: new Uint8Array(Buffer.from(JSON.stringify({ v: 1, roster: opened.roster, forgotten: opened.roster.forgotten }))) }] } : {}),
        });
        source = 'file';
      }
    } else {
      peerId = from.peerId;
      if (accountInPlace(home) && this.accountId() === peerId) return { ...this.status(), from: 'already' };
      if (accountInPlace(home)) throw new Error('Another account is signed in here. Sign out first, or switch.');
    }
    restoreAccount(home, peerId);
    setActiveAccount(home, peerId);
    let placed: Placement | undefined;
    if (source === 'file' && this.hooks.placeFromFile) {
      try {
        // Before anything of it starts: live elsewhere, this device joins as one more peer (BLG-1347).
        placed = await this.hooks.placeFromFile(identityInPlace(home), roster);
      } catch (err) {
        // Back to signed out, with nothing of that account kept: never a second you.
        parkAccount(home, { peerId, name: listAccounts(home).accounts.find((a) => a.peerId === peerId)?.name ?? 'Your account' });
        forgetAccount(home, peerId);
        throw err;
      }
    }
    // Enrolled as a peer, identity.json is this device's own key and yours stays the standby copy.
    you.swap(identityInPlace(home));
    await this.hooks.startAccount().catch((err: unknown) => this.hooks.log?.(`account: signed in, but the network didn't start: ${words(err)}`));
    this.hooks.log?.('account: signed in');
    this.hooks.onChange?.();
    return { ...this.status(), from: source, ...(placed ? { placed, said: placementWords(placed, this.hooks.here ?? 'This device') } : {}) };
  }

  /** The account signed in here: the list's active one, else the device set's owner, else the identity in place. */
  private accountId(): string {
    return listAccounts(this.hooks.home).active ?? ownerInSet(this.hooks.home) ?? this.hooks.you.current().peerId;
  }

  private name(): string | undefined {
    const n = this.hooks.name?.();
    return n?.trim() ? n.trim().slice(0, 200) : undefined;
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ---- the daemon's one engine, for the handlers

const engines = new WeakMap<object, AccountService>();

export function attachAccount(session: object, engine: AccountService): void {
  engines.set(session, engine);
}

/** Signed out on this daemon right now (false where no engine runs: tests, the terminal's own network). */
export function signedOutNow(session: object): boolean {
  const engine = engines.get(session);
  return engine !== undefined && !engine.status().signedIn;
}

export function accountOf(session: object): AccountService {
  const engine = engines.get(session);
  if (!engine) throw new Error('Only the Beluga app (its daemon) keeps accounts.');
  return engine;
}

