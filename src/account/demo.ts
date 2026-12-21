import type { AccountService, AccountStatus, AccountView, SignedIn, SignInFrom } from './engine.js';

/**
 * The demo's accounts (BLG-1346): two kept on this Mac, Kayra's signed in, and nothing on disk. The
 * screens and the e2e tests drive it like the real one: saving writes no file, a file whose name
 * says "locked" asks for a passphrase ("whale"), and one whose name says "changed" is refused.
 */

const KAYRA = 'kAyRaDemoPeerId0000000000000000a';
const WORK = 'wOrKDemoPeerId00000000000000000b';
const DAY = 24 * 60 * 60 * 1000;

export class DemoAccounts implements AccountService {
  private active: string | null = KAYRA;
  private accounts: AccountView[];

  constructor(private readonly now: () => number = Date.now) {
    const t = now();
    this.accounts = [
      { peerId: KAYRA, name: 'Kayra', lastUsed: t, active: true },
      { peerId: WORK, name: 'Kayra at Ratel', lastUsed: t - 3 * DAY, active: false },
    ];
  }

  status(): AccountStatus {
    const me = this.accounts.find((a) => a.peerId === this.active);
    return {
      signedIn: me !== undefined,
      ...(me ? { peerId: me.peerId, name: me.name, ...(me.saved ? { saved: me.saved } : {}) } : {}),
      accounts: this.accounts.map((a) => ({ ...a, active: a.peerId === this.active })),
    };
  }

  saveTo(file: string): { path: string; status: AccountStatus } {
    if (!this.active) throw new Error('Sign in first: there is no account here to save.');
    const at = this.now();
    this.accounts = this.accounts.map((a) => (a.peerId === this.active ? { ...a, saved: at } : a));
    return { path: file, status: this.status() };
  }

  async signOut(): Promise<AccountStatus> {
    this.active = null;
    return this.status();
  }

  async signInFrom(from: SignInFrom): Promise<SignedIn> {
    if (this.active) throw new Error('Another account is signed in here. Sign out first, or switch.');
    if ('peerId' in from) return this.use(from.peerId, 'kept');
    const name = from.path.toLowerCase();
    if (name.includes('changed')) throw new Error("This account file was changed or damaged after it was saved, so Beluga won't use it.");
    if (name.includes('locked') && !from.passphrase) throw new Error('This account file is locked with a passphrase. Enter the passphrase to open it.');
    if (name.includes('locked') && from.passphrase !== 'whale') throw new Error("That passphrase doesn't open this account file.");
    return this.use(KAYRA, 'kept');
  }

  async switchTo(peerId: string): Promise<SignedIn> {
    this.active = null;
    return this.use(peerId, 'kept');
  }

  forget(peerId: string): AccountStatus {
    if (peerId === this.active) throw new Error('Sign out of this account before forgetting it.');
    this.accounts = this.accounts.filter((a) => a.peerId !== peerId);
    return this.status();
  }

  /** The demo has no devices to join: it starts as Start a New Account does. */
  startToJoin(): Promise<AccountStatus> {
    return this.startNew();
  }

  async startNew(): Promise<AccountStatus> {
    if (this.active) throw new Error('An account is signed in here. Sign out first.');
    const peerId = `nEwDemoPeerId${String(this.accounts.length).padStart(19, '0')}`;
    this.accounts = [{ peerId, name: 'New account', lastUsed: this.now(), active: true }, ...this.accounts];
    this.active = peerId;
    return this.status();
  }

  private use(peerId: string, from: SignedIn['from']): SignedIn {
    if (!this.accounts.some((a) => a.peerId === peerId)) throw new Error('That account is not kept on this device.');
    this.active = peerId;
    const at = this.now();
    this.accounts = [...this.accounts.filter((a) => a.peerId === peerId).map((a) => ({ ...a, lastUsed: at })), ...this.accounts.filter((a) => a.peerId !== peerId)];
    return { ...this.status(), from };
  }
}
