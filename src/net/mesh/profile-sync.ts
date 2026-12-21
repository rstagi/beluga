import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { SyncStore } from './account-sync.js';
import { AVATAR_MAX } from './avatars.js';
import { canonical, readJson, writeJson } from './files.js';
import { NameSchema, PresenceSchema } from './schemas.js';
import type { Presence } from './views.js';

/**
 * Who you are to friends is your account's, not one computer's (BLG-1483): the name you go by,
 * your status and your picture. Set on one computer, every computer of yours shows the same, and
 * so every friend does too ("profile", account-sync.ts). Each of the three keeps when it was last
 * set; the later one wins (the same moment: the higher digest), on every computer alike.
 *
 * profile.json keeps those times, and the name this computer's settings gave the network when it
 * last started (`local`): a different one at the next start means you renamed while it was off,
 * and that counts as a change made then.
 */

export const PROFILE_STORE = 'profile';

const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Sha = z.string().regex(/^[0-9a-f]{64}$/);

const StampsFile = z.object({
  v: z.literal(1),
  name: z.object({ v: NameSchema, at: Ts, local: z.string().max(200) }).optional(),
  presence: Ts.optional(),
  avatar: Ts.optional(),
});
type Stamps = z.infer<typeof StampsFile>;

export const ProfileItem = z.discriminatedUnion('k', [
  z.object({ k: z.literal('name'), name: NameSchema, at: Ts }),
  z.object({ k: z.literal('presence'), presence: PresenceSchema, at: Ts }),
  z.object({ k: z.literal('avatar'), at: Ts, sha: Sha.optional(), d: z.string().max(Math.ceil(AVATAR_MAX / 3) * 4).optional() }),
]);
export type ProfileItem = z.infer<typeof ProfileItem>;

const short = (value: unknown): string => createHash('sha256').update(canonical(value ?? null)).digest('base64url').slice(0, 12);

/** Two stamped values: does `a` win over `b`? Later wins; the same moment, the higher digest. */
export const wins = (a: { at: number; h: string }, b: { at: number; h: string }): boolean => a.at > b.at || (a.at === b.at && a.h > b.h);

/** What profile.json keeps: when each part was set. */
export class ProfileStamps {
  private stamps: Stamps;

  constructor(private readonly dir: string) {
    const parsed = StampsFile.safeParse(readJson(this.file));
    this.stamps = parsed.success ? parsed.data : { v: 1 };
  }

  /**
   * The name to start with: the account's (as kept here) unless this computer's settings say another
   * than last time (you renamed while it was off): then that one, set now.
   */
  startName(local: string, now = Date.now()): { readonly name: string; readonly at: number } {
    const kept = this.stamps.name;
    if (kept && kept.local === local) return { name: kept.v, at: kept.at };
    // First start with this file: the name counts as old, so the one your other computers have wins.
    const at = kept ? Math.max(now, kept.at + 1) : 0;
    this.save({ ...this.stamps, name: { v: local, at, local } });
    return { name: local, at };
  }

  get nameAt(): number {
    return this.stamps.name?.at ?? 0;
  }

  setName(v: string, at: number, local?: string): void {
    this.save({ ...this.stamps, name: { v, at, local: local ?? this.stamps.name?.local ?? v } });
  }

  get presenceAt(): number | undefined {
    return this.stamps.presence;
  }

  setPresenceAt(at: number): void {
    if (this.stamps.presence !== at) this.save({ ...this.stamps, presence: at });
  }

  get avatarAt(): number {
    return this.stamps.avatar ?? 0;
  }

  setAvatarAt(at: number): void {
    if (this.stamps.avatar !== at) this.save({ ...this.stamps, avatar: at });
  }

  private get file(): string {
    return path.join(this.dir, 'profile.json');
  }

  private save(next: Stamps): void {
    this.stamps = next;
    writeJson(this.file, next);
  }
}

/** The mesh's side of the profile store: what's set now, and setting it as another computer of yours did. */
export interface ProfileHost {
  name(): { readonly name: string; readonly at: number };
  setName(name: string, at: number): void;
  presence(): { readonly presence: Presence; readonly at: number };
  setPresence(presence: Presence, at: number): void;
  avatar(): { readonly sha?: string; readonly at: number };
  avatarBytes(sha: string): Buffer | undefined;
  /** Your picture as set on another computer (undefined: taken away). → false when the bytes aren't a picture. */
  setAvatar(bytes: Buffer | undefined, at: number): boolean;
}

export class ProfileSync implements SyncStore {
  readonly name = PROFILE_STORE;

  constructor(private readonly host: ProfileHost) {}

  private stamped(): Map<string, { at: number; h: string }> {
    const name = this.host.name();
    const presence = this.host.presence();
    const avatar = this.host.avatar();
    return new Map([
      ['name', { at: name.at, h: short(name.name) }],
      ['presence', { at: presence.at, h: short(presence.presence) }],
      ['avatar', { at: avatar.at, h: (avatar.sha ?? '-').slice(0, 12) }],
    ]);
  }

  versions(): Map<string, string> {
    return new Map([...this.stamped()].map(([k, s]) => [k, `${s.at}.${s.h}`]));
  }

  items(keys: readonly string[]): ProfileItem[] {
    return keys.flatMap((k): ProfileItem[] => {
      if (k === 'name') {
        const { name, at } = this.host.name();
        return [{ k, name, at }];
      }
      if (k === 'presence') {
        const { presence, at } = this.host.presence();
        return [{ k, presence, at }];
      }
      if (k === 'avatar') {
        const { sha, at } = this.host.avatar();
        const bytes = sha ? this.host.avatarBytes(sha) : undefined;
        if (sha && !bytes) return [];
        return [{ k, at, ...(sha && bytes ? { sha, d: bytes.toString('base64') } : {}) }];
      }
      return [];
    });
  }

  /** Who you are as another computer of yours has it: each part that's newer there is taken. */
  take(raw: readonly unknown[]): void {
    const have = this.stamped();
    for (const one of raw) {
      const parsed = ProfileItem.safeParse(one);
      if (!parsed.success) continue;
      const item = parsed.data;
      const mine = have.get(item.k);
      if (item.k === 'name') {
        if (mine && wins({ at: item.at, h: short(item.name) }, mine)) this.host.setName(item.name, item.at);
      } else if (item.k === 'presence') {
        if (mine && wins({ at: item.at, h: short(item.presence) }, mine)) this.host.setPresence(item.presence, item.at);
      } else if (mine && wins({ at: item.at, h: (item.sha ?? '-').slice(0, 12) }, mine)) {
        const bytes = item.sha && item.d ? Buffer.from(item.d, 'base64') : undefined;
        if (item.sha && (!bytes || createHash('sha256').update(bytes).digest('hex') !== item.sha)) continue;
        this.host.setAvatar(bytes, item.at);
      }
    }
  }
}
