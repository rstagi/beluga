import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, hkdfSync, randomBytes, scryptSync, sign, timingSafeEqual, verify } from 'node:crypto';
import { z } from 'zod';
import { DeviceRoster } from '../companion/protocol.js';
import { CarriedSettings, IDENTITY_FILE, MAX_FILES, MAX_TOTAL_BYTES } from '../machines/network-files.js';
import { type Identity, identityFromPem } from '../net/crypto.js';
import { portableKey, unportableReason } from './portable-path.js';

/**
 * The .beluga-account file (BLG-1343): your identity and what is you on the network, in one file you
 * can save, carry to another device or system, and sign in with. It holds identity.json, the
 * network's files and folders, the carried settings and the device set's roster.
 *
 * Layout, in order:
 *   prelude   "BELUGA-ACCOUNT\n", one byte of format version, the header's length (u32 BE)
 *   header    JSON anyone can read: the account's name and peer id, whether a passphrase is
 *             needed, the KDF (salt and params), a key check, the IV and the sealed length
 *   sealed    the contents, sealed with AES-256-GCM (prelude and header are its associated data)
 *   tag       the GCM tag (16 bytes)
 *   checksum  SHA-256 of everything before it, so a damaged copy is told apart from a wrong passphrase
 *
 * The key comes from your passphrase with scrypt, or (with none) from a fixed app constant: then
 * the file is sealed, not secret, and the file itself is your key. Inside, the contents carry a
 * signature by the account's own key over their hash, checked against the identity they hold.
 *
 * Only bytes in and bytes out: the account store (BLG-1344) does the reading and writing of files.
 */

export const ACCOUNT_FILE_EXTENSION = '.beluga-account';
export const ACCOUNT_FORMAT_VERSION = 1;

const MAGIC = Buffer.from('BELUGA-ACCOUNT\n', 'ascii');
const PRELUDE = MAGIC.length + 1 + 4;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SUM_BYTES = 32;
const KEY_BYTES = 32;
const MAX_HEADER_BYTES = 16 * 1024;
const SIGNATURE_BYTES = 64;
/** Room for the list of files and the settings around the files' own bytes. */
const MAX_META_BYTES = 64 * 1024 * 1024;
/** Sealed, not secret: with no passphrase anyone with Beluga opens the file. It only stops a casual look. */
const APP_CONSTANT = Buffer.from('beluga-account-file:sealed-not-secret:v1', 'utf8');
const SIGN_DOMAIN = 'beluga-account-v1:';
const CHECK_LABEL = 'beluga-account-key-check';

/** Strong enough for a passphrase a person chooses, and about a third of a second to open. */
export const DEFAULT_SCRYPT = { N: 2 ** 17, r: 8, p: 1 } as const;
const MAX_SCRYPT_MEMORY = 1024 * 1024 * 1024;

export type AccountFileProblem = 'not-account' | 'newer-version' | 'truncated' | 'changed' | 'needs-passphrase' | 'wrong-passphrase' | 'wrong-identity' | 'too-big' | 'bad-path' | 'no-identity';

const WORDS: Record<AccountFileProblem, string> = {
  'not-account': "This isn't a Beluga account file.",
  'newer-version': 'This account file was saved by a newer Beluga. Update Beluga, then try again.',
  truncated: 'This account file is cut short: part of it is missing. Use a whole copy of the file.',
  changed: "This account file was changed or damaged after it was saved, so Beluga won't use it.",
  'needs-passphrase': 'This account file is locked with a passphrase. Enter the passphrase to open it.',
  'wrong-passphrase': "That passphrase doesn't open this account file.",
  'wrong-identity': "The identity in this account file doesn't match its signature, so Beluga won't use it.",
  'too-big': 'This account has too many files, or files too big, to save in one account file.',
  'bad-path': "A file in this account has a name that won't work on every system.",
  'no-identity': 'This account has no identity to save.',
};

/** A refused account file, with plain words for the screen and a code for the code. */
export class AccountFileError extends Error {
  constructor(
    readonly problem: AccountFileProblem,
    detail?: string,
  ) {
    super(detail ? `${WORDS[problem]} (${detail})` : WORDS[problem]);
    this.name = 'AccountFileError';
  }
}

const Base64 = z.string().max(200).regex(/^[A-Za-z0-9+/]*={0,2}$/);
const Kdf = z.discriminatedUnion('alg', [
  z.object({ alg: z.literal('none'), salt: Base64 }),
  z.object({ alg: z.literal('scrypt'), salt: Base64, N: z.number().int().min(2).max(2 ** 20), r: z.number().int().min(1).max(32), p: z.number().int().min(1).max(16) }),
]);
const Header = z.object({
  name: z.string().max(200),
  peerId: z.string().min(1).max(64),
  passphrase: z.boolean(),
  kdf: Kdf,
  keyCheck: Base64,
  iv: Base64,
  sealedBytes: z.number().int().min(0),
  savedAt: z.number().int().min(0),
});
export type AccountHeader = z.infer<typeof Header>;

const Meta = z.object({
  savedAt: z.number().int().min(0),
  // Checked as is, never with defaults filled in: what was saved comes back exactly.
  settings: z.unknown().refine((v) => CarriedSettings.safeParse(v).success),
  roster: z.unknown().optional().refine((v) => v === undefined || DeviceRoster.safeParse(v).success),
  files: z.array(z.object({ path: z.string().max(400), size: z.number().int().min(0) })).max(MAX_FILES),
});

export interface AccountFileEntry {
  /** Relative to ~/.beluga, always with `/`: identity.json, a network file, or a file under a network folder. */
  readonly path: string;
  readonly data: Uint8Array;
}

/** What an account file holds. */
export interface AccountContents {
  readonly files: readonly AccountFileEntry[];
  readonly settings: CarriedSettings;
  readonly roster?: DeviceRoster;
  readonly savedAt: number;
}

export interface WriteOptions {
  /** The name the header shows (your display name). */
  name: string;
  /** Optional; can't be recovered. An empty one is no passphrase. */
  passphrase?: string;
  /** Lower only in tests. */
  scrypt?: { N: number; r: number; p: number };
}

/** What anyone can read from an account file without its passphrase. */
export interface AccountFileSummary {
  readonly name: string;
  readonly peerId: string;
  readonly needsPassphrase: boolean;
  readonly savedAt: number;
  readonly version: number;
}

/** A new account file from `contents`. Refuses an account it couldn't open again on another system. */
export function writeAccountFile(contents: AccountContents, options: WriteOptions): Buffer {
  const identity = identityIn(contents.files);
  const body = packBody(contents);
  const signature = sign(null, signedHash(body), identity.privateKey);
  return sealAccount({ name: options.name, peerId: identity.peerId, savedAt: contents.savedAt, passphrase: options.passphrase, scrypt: options.scrypt }, Buffer.concat([u32(body.length), body, signature]));
}

/** The header of an account file: no passphrase needed. Throws AccountFileError for a damaged file. */
export function readAccountHeader(bytes: Uint8Array): AccountFileSummary {
  const { header } = parseFrame(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return { name: header.name, peerId: header.peerId, needsPassphrase: header.passphrase, savedAt: header.savedAt, version: ACCOUNT_FORMAT_VERSION };
}

/** The contents of an account file, checked whole. Throws AccountFileError with plain words when refused. */
export function readAccountFile(bytes: Uint8Array, passphrase?: string): AccountContents & { readonly identity: Identity; readonly summary: AccountFileSummary } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frame = parseFrame(buf);
  const plain = openSealed(frame, passphrase);
  const contents = unpackSigned(plain, frame.header.peerId);
  const summary: AccountFileSummary = { name: frame.header.name, peerId: frame.header.peerId, needsPassphrase: frame.header.passphrase, savedAt: frame.header.savedAt, version: ACCOUNT_FORMAT_VERSION };
  return { ...contents, summary };
}

// ── Sealing ─────────────────────────────────────────────────────────────────

interface SealFields {
  name: string;
  peerId: string;
  savedAt: number;
  passphrase?: string;
  scrypt?: { N: number; r: number; p: number };
}

/** The sealed frame around `plaintext` (exported for tests that build a file by hand). */
export function sealAccount(fields: SealFields, plaintext: Buffer): Buffer {
  const pass = normalPassphrase(fields.passphrase);
  const salt = randomBytes(16).toString('base64');
  const kdf: z.infer<typeof Kdf> = pass ? { alg: 'scrypt', salt, ...(fields.scrypt ?? DEFAULT_SCRYPT) } : { alg: 'none', salt };
  const key = deriveKey(kdf, pass);
  const iv = randomBytes(IV_BYTES);
  const header: AccountHeader = { name: fields.name.slice(0, 200), peerId: fields.peerId, passphrase: pass !== undefined, kdf, keyCheck: keyCheck(key), iv: iv.toString('base64'), sealedBytes: plaintext.length, savedAt: fields.savedAt };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const prelude = Buffer.concat([MAGIC, Buffer.from([ACCOUNT_FORMAT_VERSION]), u32(headerBytes.length)]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.concat([prelude, headerBytes]));
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const framed = Buffer.concat([prelude, headerBytes, sealed, cipher.getAuthTag()]);
  return Buffer.concat([framed, createHash('sha256').update(framed).digest()]);
}

interface Frame {
  header: AccountHeader;
  aad: Buffer;
  sealed: Buffer;
  tag: Buffer;
}

function parseFrame(buf: Buffer): Frame {
  if (buf.length < MAGIC.length) {
    throw new AccountFileError(buf.length > 0 && MAGIC.subarray(0, buf.length).equals(buf) ? 'truncated' : 'not-account');
  }
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new AccountFileError('not-account');
  if (buf.length < PRELUDE) throw new AccountFileError('truncated');
  const version = buf[MAGIC.length] ?? 0;
  if (version > ACCOUNT_FORMAT_VERSION) throw new AccountFileError('newer-version');
  if (version !== ACCOUNT_FORMAT_VERSION) throw new AccountFileError('changed', 'unknown format');
  const headerLen = buf.readUInt32BE(MAGIC.length + 1);
  if (headerLen > MAX_HEADER_BYTES) throw new AccountFileError('changed', 'header too long');
  if (buf.length < PRELUDE + headerLen) throw new AccountFileError('truncated');
  const header = parseHeader(buf.subarray(PRELUDE, PRELUDE + headerLen));
  const end = PRELUDE + headerLen + header.sealedBytes + TAG_BYTES;
  if (buf.length < end + SUM_BYTES) throw new AccountFileError('truncated');
  if (buf.length > end + SUM_BYTES) throw new AccountFileError('changed', 'extra bytes at the end');
  const sum = createHash('sha256').update(buf.subarray(0, end)).digest();
  if (!timingSafeEqual(sum, buf.subarray(end))) throw new AccountFileError('changed');
  return { header, aad: buf.subarray(0, PRELUDE + headerLen), sealed: buf.subarray(PRELUDE + headerLen, end - TAG_BYTES), tag: buf.subarray(end - TAG_BYTES, end) };
}

function parseHeader(bytes: Buffer): AccountHeader {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new AccountFileError('changed', 'header is not readable');
  }
  const parsed = Header.safeParse(raw);
  if (!parsed.success) throw new AccountFileError('changed', 'header is not readable');
  const h = parsed.data;
  if (h.passphrase !== (h.kdf.alg === 'scrypt')) throw new AccountFileError('changed', 'header is not readable');
  if (h.kdf.alg === 'scrypt' && (!isPowerOfTwo(h.kdf.N) || 128 * h.kdf.N * h.kdf.r > MAX_SCRYPT_MEMORY)) throw new AccountFileError('changed', 'header is not readable');
  if (h.sealedBytes > MAX_TOTAL_BYTES + MAX_META_BYTES) throw new AccountFileError('too-big');
  return h;
}

function openSealed(frame: Frame, passphrase: string | undefined): Buffer {
  const { header } = frame;
  const pass = normalPassphrase(passphrase);
  if (header.passphrase && pass === undefined) throw new AccountFileError('needs-passphrase');
  const key = deriveKey(header.kdf, header.passphrase ? pass : undefined);
  const want = Buffer.from(header.keyCheck, 'base64');
  const got = Buffer.from(keyCheck(key), 'base64');
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new AccountFileError(header.passphrase ? 'wrong-passphrase' : 'changed');
  const iv = Buffer.from(header.iv, 'base64');
  if (iv.length !== IV_BYTES) throw new AccountFileError('changed');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(frame.aad);
    decipher.setAuthTag(frame.tag);
    return Buffer.concat([decipher.update(frame.sealed), decipher.final()]);
  } catch {
    throw new AccountFileError('changed');
  }
}

function deriveKey(kdf: z.infer<typeof Kdf>, passphrase: string | undefined): Buffer {
  const salt = Buffer.from(kdf.salt, 'base64');
  if (kdf.alg === 'none') return Buffer.from(hkdfSync('sha256', APP_CONSTANT, salt, 'beluga-account-key', KEY_BYTES));
  return scryptSync(Buffer.from(passphrase ?? '', 'utf8'), salt, KEY_BYTES, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: MAX_SCRYPT_MEMORY + 1024 * 1024 });
}

const keyCheck = (key: Buffer): string => createHmac('sha256', key).update(CHECK_LABEL).digest().subarray(0, 16).toString('base64');

/** The same passphrase typed on any system: NFC, and an empty one is none. */
function normalPassphrase(passphrase: string | undefined): string | undefined {
  const p = passphrase?.normalize('NFC');
  return p ? p : undefined;
}

// ── Contents ────────────────────────────────────────────────────────────────

/** The contents' bytes: the meta's length (u32 BE), the meta as JSON, then each file's bytes in order. */
export function packBody(contents: AccountContents): Buffer {
  checkFiles(contents.files.map((f) => ({ path: f.path, size: f.data.byteLength })));
  const meta = { savedAt: contents.savedAt, settings: validSettings(contents.settings), ...(contents.roster ? { roster: checked(DeviceRoster, contents.roster) } : {}), files: contents.files.map((f) => ({ path: f.path, size: f.data.byteLength })) };
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8');
  if (metaBytes.length > MAX_META_BYTES) throw new AccountFileError('too-big');
  return Buffer.concat([u32(metaBytes.length), metaBytes, ...contents.files.map((f) => Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength))]);
}

/** What the signature covers: a hash of the contents, under a name of its own. */
const signedHash = (body: Buffer): Buffer => Buffer.concat([Buffer.from(SIGN_DOMAIN, 'utf8'), createHash('sha256').update(body).digest()]);

function unpackSigned(plain: Buffer, peerId: string): AccountContents & { identity: Identity } {
  if (plain.length < 4) throw new AccountFileError('changed');
  const bodyLen = plain.readUInt32BE(0);
  if (plain.length !== 4 + bodyLen + SIGNATURE_BYTES) throw new AccountFileError('changed');
  const body = plain.subarray(4, 4 + bodyLen);
  const signature = plain.subarray(4 + bodyLen);
  const contents = unpackBody(body);
  const identity = identityIn(contents.files, 'wrong-identity');
  if (identity.peerId !== peerId) throw new AccountFileError('wrong-identity', 'it is not the account named on the file');
  const publicKey = createPublicKey({ key: Buffer.from(identity.publicKey, 'base64'), format: 'der', type: 'spki' });
  if (!verify(null, signedHash(body), publicKey, signature)) throw new AccountFileError('wrong-identity');
  return { ...contents, identity };
}

function unpackBody(body: Buffer): AccountContents {
  if (body.length < 4) throw new AccountFileError('changed');
  const metaLen = body.readUInt32BE(0);
  if (metaLen > MAX_META_BYTES || 4 + metaLen > body.length) throw new AccountFileError('changed');
  let meta: z.infer<typeof Meta>;
  try {
    meta = Meta.parse(JSON.parse(body.subarray(4, 4 + metaLen).toString('utf8')));
  } catch {
    throw new AccountFileError('changed', 'contents are not readable');
  }
  checkFiles(meta.files);
  let at = 4 + metaLen;
  const files = meta.files.map((f) => {
    const data = new Uint8Array(body.subarray(at, at + f.size));
    at += f.size;
    return { path: f.path, data };
  });
  if (at !== body.length) throw new AccountFileError('changed', 'contents are not whole');
  return { files, settings: meta.settings as CarriedSettings, ...(meta.roster ? { roster: meta.roster as DeviceRoster } : {}), savedAt: meta.savedAt };
}

/** The caps of network-files.ts, and paths every system can make, each once. */
function checkFiles(files: ReadonlyArray<{ path: string; size: number }>): void {
  if (files.length > MAX_FILES) throw new AccountFileError('too-big');
  let total = 0;
  const seen = new Set<string>();
  for (const f of files) {
    total += f.size;
    const why = unportableReason(f.path);
    if (why) throw new AccountFileError('bad-path', `${f.path}: ${why}`);
    const key = portableKey(f.path);
    if (seen.has(key)) throw new AccountFileError('bad-path', `${f.path}: two files would share this name on macOS and Windows`);
    seen.add(key);
  }
  if (total > MAX_TOTAL_BYTES) throw new AccountFileError('too-big');
}

function identityIn(files: readonly AccountFileEntry[], problem: AccountFileProblem = 'no-identity'): Identity {
  const file = files.find((f) => f.path === IDENTITY_FILE);
  if (!file) throw new AccountFileError(problem);
  try {
    const raw = JSON.parse(Buffer.from(file.data).toString('utf8')) as { privateKey?: unknown };
    if (typeof raw?.privateKey !== 'string') throw new Error('no key');
    return identityFromPem(raw.privateKey);
  } catch {
    throw new AccountFileError(problem, 'identity.json is not a key');
  }
}

/** The carried settings that hold, each exactly as given: one that doesn't (an old or broken value) is left out, not the whole save. */
function validSettings(settings: CarriedSettings): CarriedSettings {
  const shape = CarriedSettings.shape as Record<string, z.ZodTypeAny>;
  return Object.fromEntries(Object.entries(settings).filter(([k, v]) => shape[k] !== undefined && v !== undefined && shape[k].safeParse(v).success)) as CarriedSettings;
}

/** `value` itself when the schema accepts it (defaults left out), so it is saved exactly as given. */
function checked<T>(schema: z.ZodType<T>, value: T): T {
  if (!schema.safeParse(value).success) throw new AccountFileError('changed', 'settings are not valid');
  return value;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

const isPowerOfTwo = (n: number): boolean => n > 1 && (n & (n - 1)) === 0;
