import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * A factory's backup (BLG-1542): its own state in one file, to bring it back on a new computer
 * (`beluga factory restore <file>`), where members sign in again. Kept: its name and key, its
 * members, who owns what and who may see it, the queue's order and limits, what each item runs
 * with, its local runners, unattended work and upkeep settings. Never kept: sign-ins, GitHub
 * tokens, invites, keys of the agents' accounts. Files are named on an allow list, and any field or
 * value that looks like a token is dropped on top of that.
 *
 * Once a day it goes to a folder an admin picks (the last BACKUPS_KEPT stay).
 */

/** Files of the factory's folder a backup holds; nothing else in it is read. */
export const BACKED_UP = ['factory.json', 'members.json', 'access.json', 'queue.json', 'runs-with.json', 'runners.json', 'unattended.json', 'upkeep.json'] as const;
export const BACKUPS_KEPT = 14;

const Backup = z.object({
  v: z.literal(2),
  kind: z.literal('beluga-factory-backup'),
  at: z.number(),
  files: z.partialRecord(z.enum(BACKED_UP), z.unknown()),
  identity: z.unknown().optional(),
});
export type Backup = z.infer<typeof Backup>;

/** A field that holds a secret by its name. */
const SECRET_FIELD = /token|secret|password|passphrase|credential|private_?key|refresh|api_?key|cookie/i;
/** A value that is a token by its shape (GitHub, Anthropic, OpenAI, Slack, a bearer). */
const SECRET_VALUE = /^(gh[pousr]_|github_pat_|sk-|xox[abpr]-|Bearer\s)/;

/** The same JSON without anything that looks like a token. */
export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 20) return undefined;
  if (typeof value === 'string') return SECRET_VALUE.test(value) ? undefined : value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !SECRET_FIELD.test(k))
        .map(([k, v]) => [k, scrub(v, depth + 1)] as const)
        .filter(([, v]) => v !== undefined),
    );
  }
  return value;
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

/** The backup of a factory whose folder is `dir` (~/.beluga/factory); `identity`: the factory's own identity file. */
export function makeBackup(dir: string, identity?: string, now = Date.now()): Backup {
  const files: Partial<Record<(typeof BACKED_UP)[number], unknown>> = {};
  for (const name of BACKED_UP) {
    const body = readJson(path.join(dir, name));
    if (body !== undefined) files[name] = scrub(body);
  }
  // The factory's own identity stays as it is (it is who the factory is), never a sign-in's.
  const id = identity && existsSync(identity) ? readJson(identity) : undefined;
  return { v: 2, kind: 'beluga-factory-backup', at: now, files, ...(id !== undefined ? { identity: id } : {}) };
}

const writePrivate = (file: string, body: unknown): void => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
};

/** Write a backup to `file` (only its owner may read it). */
export const saveBackup = (file: string, backup: Backup): void => writePrivate(file, backup);

/**
 * Bring a backup back into a factory's folder. A folder that is already a factory is refused unless
 * `replace`. Sign-ins are not in it: members sign in again.
 */
export function restoreBackup(file: string, dir: string, identity?: string, replace = false): { readonly restored: readonly string[] } {
  const parsed = Backup.safeParse(readJson(file));
  if (!parsed.success) throw new Error('That isn’t a factory backup Beluga can read.');
  if (!replace && existsSync(path.join(dir, 'factory.json'))) throw new Error('This computer is a factory already: restore onto a new one, or say --replace.');
  const restored: string[] = [];
  for (const [name, body] of Object.entries(parsed.data.files)) {
    writePrivate(path.join(dir, name), body);
    restored.push(name);
  }
  if (identity && parsed.data.identity !== undefined) writePrivate(identity, parsed.data.identity);
  return { restored };
}

/** The daily backup into an admin's folder: today's file written, older ones past BACKUPS_KEPT removed. */
export function dailyBackup(dir: string, folder: string, identity?: string, now = Date.now()): string {
  const file = path.join(folder, `factory-backup-${new Date(now).toISOString().slice(0, 10)}.json`);
  saveBackup(file, makeBackup(dir, identity, now));
  const old = readdirSync(folder)
    .filter((f) => /^factory-backup-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .slice(0, -BACKUPS_KEPT);
  for (const f of old) rmSync(path.join(folder, f), { force: true });
  return file;
}
