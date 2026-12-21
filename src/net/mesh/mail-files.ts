import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Files by mail (BLG-1565): a file sent in a message that goes to a mailbox is sealed with a key of
 * its own (AES-256-GCM), which travels inside the sealed message, and cut into pieces put one by one,
 * so a link that drops goes on where it stopped. The receiver checks the whole file's hash before it
 * keeps it. Each piece is a mail item of its own, sealed to the receiver like any other.
 */

/** Files over this wait for a direct link (the sender's message says so). */
export const MAX_MAIL_FILE = 100 * 1024 * 1024;
/** One piece's bytes (a sealed piece stays under the mailbox's 1 MB a mail). */
export const PIECE = 384 * 1024;
/** Pieces waiting for their message, or a message for its pieces, at most this long. */
const PENDING_MS = 7 * 86_400_000;
/** Files part-way here from one sender, and pieces' bytes waiting from everyone, at most. */
const MAX_FILES_PER_SENDER = 20;
const MAX_PENDING_BYTES = 300 * 1024 * 1024;

/** What the message says of a file it carries by mail. */
export interface MailedFile {
  readonly sha: string;
  readonly size: number;
  /** The file's key (base64). */
  readonly key: string;
  /** How many pieces. */
  readonly of: number;
}

/** One piece, as it is mailed (inside a sealed mail). */
export interface Piece {
  readonly t: 'mpiece';
  readonly sha: string;
  readonly n: number;
  readonly of: number;
  /** AES-GCM ciphertext and tag (base64). */
  readonly d: string;
}

const ivOf = (n: number): Buffer => {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(n, 8);
  return iv;
};

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** A file cut and sealed with a fresh key: the pieces to put, and what the message says of it. */
export function sealFile(bytes: Buffer, key: Buffer = randomBytes(32)): { readonly file: MailedFile; readonly pieces: readonly Piece[] } {
  const sha = sha256Hex(bytes);
  const of = Math.max(1, Math.ceil(bytes.length / PIECE));
  const pieces: Piece[] = [];
  for (let n = 0; n < of; n++) {
    const c = createCipheriv('aes-256-gcm', key, ivOf(n));
    c.setAAD(Buffer.from(`${sha}:${n}:${of}`));
    const out = Buffer.concat([c.update(bytes.subarray(n * PIECE, (n + 1) * PIECE)), c.final(), c.getAuthTag()]);
    pieces.push({ t: 'mpiece', sha, n, of, d: out.toString('base64') });
  }
  return { file: { sha, size: bytes.length, key: key.toString('base64'), of }, pieces };
}

/** A piece's bytes back, or undefined when it was changed. */
function openPiece(file: MailedFile, p: Piece): Buffer | undefined {
  try {
    const raw = Buffer.from(p.d, 'base64');
    if (raw.length < 16) return undefined;
    const d = createDecipheriv('aes-256-gcm', Buffer.from(file.key, 'base64'), ivOf(p.n));
    d.setAAD(Buffer.from(`${file.sha}:${p.n}:${file.of}`));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]);
  } catch {
    return undefined;
  }
}

export const isPiece = (v: unknown): v is Piece => {
  const p = v as Partial<Piece> | undefined;
  return p?.t === 'mpiece' && typeof p.sha === 'string' && /^[0-9a-f]{64}$/.test(p.sha) && Number.isInteger(p.n) && Number.isInteger(p.of) && p.of! > 0 && p.of! <= Math.ceil(MAX_MAIL_FILE / PIECE) && p.n! >= 0 && p.n! < p.of! && typeof p.d === 'string' && p.d.length <= Math.ceil((PIECE + 16) / 3) * 4;
};

export const isMailedFile = (v: unknown): v is MailedFile => {
  const f = v as Partial<MailedFile> | undefined;
  return typeof f?.sha === 'string' && /^[0-9a-f]{64}$/.test(f.sha) && typeof f.key === 'string' && f.key.length <= 64 && Number.isInteger(f.of) && f.of! > 0 && f.of! <= Math.ceil(MAX_MAIL_FILE / PIECE) && Number.isInteger(f.size) && f.size! >= 0 && f.size! <= MAX_MAIL_FILE;
};

/** The receiver's side: pieces and messages by sender, put together once both are here. */
export class MailFiles {
  private readonly pieces = new Map<string, { at: number; got: Map<number, Piece> }>();
  private readonly files = new Map<string, { at: number; file: MailedFile }>();

  constructor(
    private readonly keep: (from: string, sha: string, bytes: Buffer) => void,
    private readonly note: (line: string) => void = () => undefined,
  ) {}

  /** A message named a file it carries. */
  file(from: string, file: MailedFile): void {
    this.files.set(`${from}:${file.sha}`, { at: Date.now(), file });
    this.tryFinish(from, file.sha);
  }

  private pendingBytes = 0;

  /** A piece came (one over the caps is dropped: it comes again over the link). */
  piece(from: string, p: Piece): void {
    const key = `${from}:${p.sha}`;
    const had = this.pieces.get(key);
    if (!had && [...this.pieces.keys()].filter((k) => k.startsWith(`${from}:`)).length >= MAX_FILES_PER_SENDER) return this.note('too many files part-way from one sender; a piece was dropped');
    if (this.pendingBytes + p.d.length > MAX_PENDING_BYTES) return this.note('too many pieces waiting; a piece was dropped');
    const entry = had ?? { at: Date.now(), got: new Map<number, Piece>() };
    if (entry.got.has(p.n)) return;
    this.pendingBytes += p.d.length;
    entry.got.set(p.n, p);
    this.pieces.set(key, entry);
    this.tryFinish(from, p.sha);
  }

  private tryFinish(from: string, sha: string): void {
    const key = `${from}:${sha}`;
    const f = this.files.get(key)?.file;
    const got = this.pieces.get(key)?.got;
    if (!f || !got || got.size < f.of) return;
    if ([...got.values()].some((p) => p.of !== f.of)) return this.fail(key, 'a mailed file’s pieces didn’t agree with its message');
    const parts: Buffer[] = [];
    for (let n = 0; n < f.of; n++) {
      const p = got.get(n);
      const bytes = p ? openPiece(f, p) : undefined;
      if (!bytes) return this.fail(key, 'a piece of a mailed file was changed or missing');
      parts.push(bytes);
    }
    const all = Buffer.concat(parts);
    if (all.length !== f.size || sha256Hex(all) !== f.sha) return this.fail(key, 'a mailed file didn’t match its hash');
    this.drop(key);
    this.files.delete(key);
    this.keep(from, sha, all);
  }

  private drop(key: string): void {
    for (const p of this.pieces.get(key)?.got.values() ?? []) this.pendingBytes -= p.d.length;
    this.pieces.delete(key);
  }

  private fail(key: string, why: string): void {
    this.drop(key);
    this.files.delete(key);
    this.note(why);
  }

  /** Forget what waited too long. */
  sweep(now = Date.now()): void {
    for (const [k, v] of this.pieces) if (now - v.at > PENDING_MS) this.drop(k);
    for (const [k, v] of this.files) if (now - v.at > PENDING_MS) this.files.delete(k);
  }
}
