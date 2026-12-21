import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CARRIED_SETTINGS } from '../machines/network-files.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { ACCOUNT_ENTRIES, CARRIED_FILE, MANIFEST_FILE, avatarsDir, checkPeerId, entryPath, journalFile, listFile, parkStaging, parkedDir, restoreStaging, settingsFile } from './paths.js';

/**
 * The accounts kept on this device (BLG-1344). Signing out parks the account's files under
 * ~/.beluga/accounts/<peer id>/; signing in restores them exactly. A remembered list (name, avatar,
 * when last used) and which account is active live beside them, so the sign-in screen names each
 * account without opening its files.
 *
 * Park and restore copy first and check the copy, then write a journal, then commit with renames,
 * staged and checked before anything swaps. A crash before the journal leaves the
 * account where it was (the copy is dropped at next start); a crash after it is finished at next
 * start. Either way the account is whole in one place, never half in each.
 */

const Remembered = z.object({
  peerId: z.string(),
  name: z.string().max(200),
  /** A file under accounts/avatars/, when the account had a picture. */
  avatar: z.string().max(100).optional(),
  lastUsed: z.number(),
  /** When an account file of it was last saved (Sign Out asks to save one first when never). */
  saved: z.number().optional(),
});
export type RememberedAccount = z.infer<typeof Remembered>;
const List = z.object({ v: z.literal(1), active: z.string().nullable(), accounts: z.array(Remembered).max(100) });
export type AccountList = z.infer<typeof List>;

const Journal = z.object({ op: z.enum(['park', 'restore']), peerId: z.string() });
const Manifest = z.object({
  v: z.literal(1),
  peerId: z.string(),
  entries: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), sha256: z.string() })),
});
type Manifest = z.infer<typeof Manifest>;

export interface AccountInfo {
  peerId: string;
  name: string;
  /** The account's own picture, kept beside the list. */
  avatar?: { data: Uint8Array; ext: string };
}

/** Tests stop a move at a step, as a crash would. */
export type Crash = (step: 'copied' | 'journal' | 'committed' | 'half-moved') => void;

// ── The remembered list ─────────────────────────────────────────────────────

export function listAccounts(home: string): AccountList {
  const parsed = List.safeParse(readJson(listFile(home)));
  return parsed.success ? parsed.data : { v: 1, active: null, accounts: [] };
}

function saveList(home: string, list: AccountList): void {
  writeJson(listFile(home), list);
}

/** Add or update an account in the list (it becomes the newest used). */
export function rememberAccount(home: string, info: AccountInfo, now = Date.now()): AccountList {
  checkPeerId(info.peerId);
  const list = listAccounts(home);
  const old = list.accounts.find((a) => a.peerId === info.peerId);
  let avatar = old?.avatar;
  if (info.avatar && /^[a-z0-9]{1,8}$/.test(info.avatar.ext)) {
    avatar = `${info.peerId}.${info.avatar.ext}`;
    mkdirSync(avatarsDir(home), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(avatarsDir(home), avatar), info.avatar.data, { mode: 0o600 });
  }
  const entry: RememberedAccount = { peerId: info.peerId, name: info.name, ...(avatar ? { avatar } : {}), lastUsed: now, ...(old?.saved ? { saved: old.saved } : {}) };
  const next: AccountList = { ...list, accounts: [entry, ...list.accounts.filter((a) => a.peerId !== info.peerId)] };
  saveList(home, next);
  return next;
}

export function setActiveAccount(home: string, peerId: string | null): void {
  saveList(home, { ...listAccounts(home), active: peerId === null ? null : checkPeerId(peerId) });
}

/** Note that an account file of `peerId` was just saved. */
export function markSaved(home: string, peerId: string, now = Date.now()): void {
  const list = listAccounts(home);
  saveList(home, { ...list, accounts: list.accounts.map((a) => (a.peerId === peerId ? { ...a, saved: now } : a)) });
}

/** Whether `peerId` has a parked copy here to sign back in with. */
export const isParked = (home: string, peerId: string): boolean => existsSync(path.join(parkedDir(home, peerId), MANIFEST_FILE));

/** Whether an account is in place in ~/.beluga (signed in). */
export const accountInPlace = (home: string): boolean => existsSync(entryPath(home, 'identity.json'));

/** Drop a parked account and its place in the list. The account in place can't be forgotten here. */
export function forgetAccount(home: string, peerId: string): void {
  const list = listAccounts(home);
  if (list.active === peerId) throw new Error('Sign out of this account before forgetting it.');
  rmSync(parkedDir(home, peerId), { recursive: true, force: true });
  const gone = list.accounts.find((a) => a.peerId === peerId);
  if (gone?.avatar) rmSync(path.join(avatarsDir(home), gone.avatar), { force: true });
  saveList(home, { ...list, accounts: list.accounts.filter((a) => a.peerId !== peerId) });
}

// ── Park and restore ────────────────────────────────────────────────────────

/** Move the account in place to accounts/<peer id>/. Afterwards nothing of it is left in ~/.beluga. */
export function parkAccount(home: string, info: AccountInfo, crash: Crash = () => {}): void {
  recoverAccountMove(home);
  checkPeerId(info.peerId);
  if (!accountInPlace(home)) throw new Error('No account is signed in here to park.');
  const staging = parkStaging(home);
  rmSync(staging, { recursive: true, force: true });
  secureMkdir(staging);
  const entries = ACCOUNT_ENTRIES.filter((rel) => exists(entryPath(home, rel)));
  for (const rel of entries) secureCopy(entryPath(home, rel), entryPath(staging, rel));
  const settings = asRecord(readJson(settingsFile(home)));
  writeJson(path.join(staging, CARRIED_FILE), pick(settings, CARRIED_SETTINGS));
  const manifest: Manifest = { v: 1, peerId: info.peerId, entries, files: hashes(staging, entries) };
  if (JSON.stringify(hashes(home, entries)) !== JSON.stringify(manifest.files)) throw new Error('The account changed while it was being parked. Try again.');
  writeJson(path.join(staging, MANIFEST_FILE), manifest);
  crash('copied');
  rememberAccount(home, info);
  writeJson(journalFile(home), { op: 'park', peerId: info.peerId });
  crash('journal');
  finishPark(home, info.peerId, crash);
}

function finishPark(home: string, peerId: string, crash: Crash): void {
  const staging = parkStaging(home);
  const target = parkedDir(home, peerId);
  // Never clear ~/.beluga unless a whole copy is parked or about to be.
  if (!existsSync(path.join(staging, MANIFEST_FILE)) && !isParked(home, peerId)) {
    rmSync(journalFile(home), { force: true });
    throw new Error('The account could not be parked. Nothing changed.');
  }
  if (existsSync(staging)) {
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  }
  crash('committed');
  ACCOUNT_ENTRIES.forEach((rel, i) => {
    rmSync(entryPath(home, rel), { recursive: true, force: true });
    if (i === 0) crash('half-moved');
  });
  const settings = asRecord(readJson(settingsFile(home)));
  if (CARRIED_SETTINGS.some((k) => k in settings)) writeJson(settingsFile(home), omit(settings, CARRIED_SETTINGS));
  setActiveAccount(home, null);
  rmSync(journalFile(home), { force: true });
}

/** Put a parked account back in place, exactly as it was parked. Refused while another account is in place. */
export function restoreAccount(home: string, peerId: string, crash: Crash = () => {}): void {
  recoverAccountMove(home);
  const parked = parkedDir(home, peerId);
  if (accountInPlace(home)) throw new Error('An account is signed in here. Sign out first.');
  const manifest = readManifest(parked);
  if (!manifest || manifest.peerId !== peerId) throw new Error('This account is not kept on this device.');
  if (JSON.stringify(hashes(parked, manifest.entries)) !== JSON.stringify(manifest.files)) throw new Error('The copy of this account kept on this device is damaged.');
  const staging = restoreStaging(home);
  rmSync(staging, { recursive: true, force: true });
  secureMkdir(staging);
  for (const rel of manifest.entries) secureCopy(entryPath(parked, rel), entryPath(staging, rel));
  if (JSON.stringify(hashes(staging, manifest.entries)) !== JSON.stringify(manifest.files)) throw new Error('The account could not be copied back whole. Nothing changed.');
  crash('copied');
  writeJson(journalFile(home), { op: 'restore', peerId });
  crash('journal');
  finishRestore(home, peerId, crash);
}

function finishRestore(home: string, peerId: string, crash: Crash): void {
  const staging = restoreStaging(home);
  const parked = parkedDir(home, peerId);
  // Gone already: a crash came after the account was back in place; only the list is left to do.
  const manifest = readManifest(parked) ?? { v: 1 as const, peerId, entries: [], files: [] };
  const inPlace = !existsSync(parked);
  let moved = 0;
  for (const rel of inPlace ? [] : ACCOUNT_ENTRIES) {
    const from = entryPath(staging, rel);
    // Only what was parked comes back: anything the device made meanwhile under an account name goes.
    if (!manifest.entries.includes(rel)) rmSync(entryPath(home, rel), { recursive: true, force: true });
    if (!exists(from)) continue;
    rmSync(entryPath(home, rel), { recursive: true, force: true });
    secureMkdir(path.dirname(entryPath(home, rel)));
    renameSync(from, entryPath(home, rel));
    if (++moved === 1) crash('half-moved');
  }
  const carried = asRecord(readJson(path.join(parked, CARRIED_FILE)));
  if (Object.keys(carried).length) writeJson(settingsFile(home), { ...asRecord(readJson(settingsFile(home))), ...carried });
  crash('committed');
  rmSync(parked, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
  const list = listAccounts(home);
  const known = list.accounts.find((a) => a.peerId === peerId);
  saveList(home, { ...list, active: peerId, accounts: known ? [{ ...known, lastUsed: Date.now() }, ...list.accounts.filter((a) => a !== known)] : list.accounts });
  rmSync(journalFile(home), { force: true });
}

export interface ImportedAccount {
  readonly info: AccountInfo;
  /** Relative to ~/.beluga with `/`: identity.json and the network's files. */
  readonly files: ReadonlyArray<{ path: string; data: Uint8Array }>;
  /** Extra account files made from what the account file carried (device-set.json). */
  readonly extra?: ReadonlyArray<{ path: string; data: Uint8Array }>;
  readonly carried: Record<string, unknown>;
}

/**
 * Keep an account that came in a file as a parked account here, ready to restore (written aside,
 * then renamed in, so it is there whole or not at all). Refused when this account is kept here already.
 */
export function importParked(home: string, account: ImportedAccount): void {
  recoverAccountMove(home);
  const { peerId } = account.info;
  if (isParked(home, peerId)) throw new Error('This account is kept on this device already.');
  const staging = parkStaging(home);
  rmSync(staging, { recursive: true, force: true });
  secureMkdir(staging);
  const all = [...account.files, ...(account.extra ?? [])];
  for (const f of all) {
    const top = f.path.split('/')[0] ?? '';
    if (!ACCOUNT_ENTRIES.includes(f.path) && !ACCOUNT_ENTRIES.includes(top)) throw new Error(`"${f.path}" is not part of an account.`);
    const to = entryPath(staging, f.path);
    secureMkdir(path.dirname(to));
    writeFileSync(to, f.data, { mode: 0o600 });
  }
  writeJson(path.join(staging, CARRIED_FILE), pick(account.carried, CARRIED_SETTINGS));
  const entries = ACCOUNT_ENTRIES.filter((rel) => exists(entryPath(staging, rel)));
  writeJson(path.join(staging, MANIFEST_FILE), { v: 1, peerId, entries, files: hashes(staging, entries) } satisfies Manifest);
  rmSync(parkedDir(home, peerId), { recursive: true, force: true });
  renameSync(staging, parkedDir(home, peerId));
  rememberAccount(home, account.info);
}

/**
 * At start, before anything reads ~/.beluga: a move a crash stopped is finished (it got past its
 * journal) or dropped (it did not). Returns what it did.
 */
export function recoverAccountMove(home: string): 'nothing' | 'finished' | 'dropped' {
  const journal = Journal.safeParse(readJson(journalFile(home)));
  if (journal.success) {
    if (journal.data.op === 'park') finishPark(home, journal.data.peerId, () => {});
    else finishRestore(home, journal.data.peerId, () => {});
    return 'finished';
  }
  rmSync(journalFile(home), { force: true });
  const stale = [parkStaging(home), restoreStaging(home)].filter((d) => existsSync(d));
  for (const d of stale) rmSync(d, { recursive: true, force: true });
  return stale.length ? 'dropped' : 'nothing';
}

// ── Files ───────────────────────────────────────────────────────────────────

function readManifest(dir: string): Manifest | undefined {
  const parsed = Manifest.safeParse(readJson(path.join(dir, MANIFEST_FILE)));
  return parsed.success && parsed.data.entries.every((e) => ACCOUNT_ENTRIES.includes(e)) ? parsed.data : undefined;
}

function exists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function secureMkdir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** Copy a file or folder (links are left out): folders 0700, files 0600. */
function secureCopy(from: string, to: string): void {
  const st = lstatSync(from);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    secureMkdir(to);
    for (const name of readdirSync(from)) secureCopy(path.join(from, name), path.join(to, name));
    return;
  }
  if (!st.isFile()) return;
  secureMkdir(path.dirname(to));
  copyFileSync(from, to);
  chmodSync(to, 0o600);
}

/** Every regular file under the entries, with its hash, in a stable order. */
function hashes(root: string, entries: readonly string[]): Array<{ path: string; sha256: string }> {
  const out: Array<{ path: string; sha256: string }> = [];
  const walk = (rel: string): void => {
    const abs = entryPath(root, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const name of readdirSync(abs).sort()) walk(`${rel}/${name}`);
    else if (st.isFile()) out.push({ path: rel, sha256: createHash('sha256').update(readFileSync(abs)).digest('hex') });
  };
  for (const rel of entries) walk(rel);
  return out;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const pick = (o: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
const omit = (o: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

