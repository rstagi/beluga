import { z } from 'zod';

/**
 * Your account on this device (BLG-1345): save it to a .beluga-account file, sign out, sign in (an
 * account kept here, or a file), switch, and forget one kept here. Managed on the device itself:
 * never from a computer you drive, never by an agent, never from the phone. Browser-safe: zod only.
 */

const peerId = z.string().regex(/^[\w-]{8,64}$/);
/** Where a file is or goes, as the person chose it (a save or open sheet): absolute, never guessed. */
const filePath = z.string().min(1).max(4096);
/** Optional, never kept or logged. */
const passphrase = z.string().max(1024);

export const ACCOUNT_API = {
  // Who you are here (signed in or not), and the accounts kept on this device: → AccountStatus.
  'account.status': { args: z.tuple([]) },
  // Save your account to a file at `path` (an optional passphrase locks it): → { path, status }.
  'account.save': { args: z.tuple([filePath, passphrase.optional()]) },
  // Sign out: the account's files are kept on this device, its parts stop, local work goes on: → AccountStatus.
  'account.signOut': { args: z.tuple([]) },
  // Sign in with an account kept here ({ peerId }) or a file ({ path, passphrase? }): → AccountStatus with `from`.
  'account.signIn': { args: z.tuple([z.union([z.object({ peerId }), z.object({ path: filePath, passphrase: passphrase.optional() })])]) },
  // Sign out of this account and into another kept here: → AccountStatus with `from`.
  'account.switch': { args: z.tuple([peerId]) },
  // Signed out: start a new account on this device (a new identity, nobody's friends yet): → AccountStatus.
  'account.startNew': { args: z.tuple([]) },
  // Signed out, I Already Use Beluga (BLG-1402): get ready to join your devices, without a new account on the network: → AccountStatus.
  'account.startToJoin': { args: z.tuple([]) },
  // Remove an account kept on this device (not the one signed in): → AccountStatus.
  'account.forget': { args: z.tuple([peerId]) },
} as const;
