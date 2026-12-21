import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShareInput, ShareTools } from '../agent/types.js';
import { isNeverSent, isSecretPath } from './shares.js';
import type { MyShare } from './store.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * Your shared folders as your agent's tools (agent/share-tools.ts, server `beluga_shares`): list
 * them, share one or change how, stop sharing one. They run in the daemon, as the Files page and the
 * Share a Folder sheet do, so no token is involved. A run you asked for acts at once (your usual
 * approvals apply); a run someone else asked for (a friend, an external agent, a sentinel run) asks
 * you first, every time, with no Always: a friend never changes what you share by themselves.
 */

/** What the tools need from the session. */
export interface ShareFolderOps {
  readonly myShares: () => readonly MyShare[];
  readonly shareFolder: (dir: string, writable: boolean, only: readonly string[] | undefined, opts: { readonly sync?: boolean }) => void;
  readonly unshareFolder: (name: string) => void;
  /** People you can share with (the room and your friends): id and name. */
  readonly people: () => ReadonlyArray<{ readonly peerId: string; readonly name: string }>;
}

/** Who the run is for: your own run acts; anyone else's asks you through `confirm` (a NeedsYou approval). */
export interface ShareAsker {
  readonly owner: boolean;
  readonly confirm: (title: string, detail: string) => Promise<boolean>;
}

const userHome = (): string => process.env.HOME || os.homedir();

/** A folder path as typed: `~` and `~/…` are your home. */
export function expandFolder(raw: string, home = userHome()): string {
  const p = raw.trim();
  if (p === '~') return home;
  if (/^~[\\/]/.test(p)) return path.join(home, p.slice(2));
  return p;
}

/** Why `root` can't be shared (the whole disk or home, a secret or Beluga's own folder), else undefined. Same rules as a synced folder's (core/sync). */
export function shareRootProblem(root: string, home = userHome()): string | undefined {
  if (!path.isAbsolute(root)) return 'Give a full path (/… or ~/…)';
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root || resolved === path.resolve(home)) return 'Pick a folder of its own, not your whole home or disk';
  if (isNeverSent(resolved) || isSecretPath(resolved)) return `That folder is private to ${THIS_COMPUTER} and is never shared`;
  if (!existsSync(resolved)) return `${resolved} doesn't exist`;
  if (!statSync(resolved).isDirectory()) return `${resolved} is a file, not a folder`;
  return undefined;
}

const tilde = (p: string, home = userHome()): string => (p === home ? '~' : p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

/** One share in a line. `nameOf` unset: who sees a private one stays unsaid (a friend's run). */
function describe(share: MyShare, nameOf?: (id: string) => string): string {
  const who = !share.private ? 'the room' : nameOf ? `only ${(share.allowed ?? []).map(nameOf).join(', ') || 'nobody'}` : 'only some people';
  const how = share.sync ? 'synced (they may add, change and remove files)' : 'read-only';
  return `${share.name}: ${tilde(share.root)} · ${who} · ${how} · agent may edit: ${share.writable ? 'yes' : 'no'}`;
}

/** One name from the room or your friends (with or without @, any case). */
function resolvePerson(raw: string, people: ReadonlyArray<{ readonly peerId: string; readonly name: string }>): string {
  const want = raw.trim().replace(/^@/, '').toLowerCase();
  const byId = people.find((p) => p.peerId === raw.trim());
  if (byId) return byId.peerId;
  const hits = [...new Map(people.filter((p) => p.name.toLowerCase() === want).map((p) => [p.peerId, p])).values()];
  if (hits.length === 1) return hits[0]!.peerId;
  if (hits.length > 1) throw new Error(`More than one person is called ${raw}: use their peer id`);
  throw new Error(`${raw} is not in the room or among your friends`);
}

export function shareToolsFor(ops: ShareFolderOps, asker: ShareAsker): ShareTools {
  const nameOf = (id: string): string => ops.people().find((p) => p.peerId === id)?.name ?? id.slice(0, 6);
  const same = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b);
  const find = (ref: string): MyShare | undefined => {
    const asPath = expandFolder(ref);
    return ops.myShares().find((s) => s.name === ref.trim() || (path.isAbsolute(asPath) && same(s.root, asPath)));
  };
  return {
    list: () => {
      const mine = ops.myShares();
      if (!mine.length) return 'You share no folders now.';
      // A friend's run sees the folders, not who else sees them.
      return mine.map((s) => describe(s, asker.owner ? nameOf : undefined)).join('\n');
    },
    share: async (input: ShareInput) => {
      const root = path.resolve(expandFolder(input.path));
      const problem = shareRootProblem(expandFolder(input.path));
      if (problem) throw new Error(problem);
      const before = ops.myShares().find((s) => same(s.root, root));
      // What isn't given stays as it was (a change), or the sheet's default (a new share: the room, read-only).
      const friends = input.friends?.length ? input.friends : input.who === 'room' ? undefined : before?.private ? before.allowed : undefined;
      if (input.who === 'friends' && !input.friends?.length) throw new Error('Name the friends to share it with');
      const only = friends?.length ? [...new Set(friends.map((f) => resolvePerson(f, ops.people())))] : undefined;
      const sync = input.mode ? input.mode === 'synced' : Boolean(before?.sync);
      const writable = input.agent_may_edit ?? Boolean(before?.writable);
      const words = `${tilde(root)} with ${only ? only.map(nameOf).join(', ') : 'the room'}, ${sync ? 'synced' : 'read-only'}${writable ? ', your agent may edit it' : ''}`;
      if (!asker.owner && !(await asker.confirm(`${before ? 'Change sharing of' : 'Share'} ${words}?`, `Your agent was asked to ${before ? 'change how you share' : 'share'} ${words}.`))) {
        throw new Error('Declined: the owner said no to this share change');
      }
      ops.shareFolder(root, writable, only, sync ? { sync: true } : {});
      const now = ops.myShares().find((s) => same(s.root, root));
      if (!now) throw new Error(`Beluga could not share ${tilde(root)}`);
      return `${before ? 'Changed' : 'Shared'}: ${describe(now, asker.owner ? nameOf : undefined)}`;
    },
    stop: async (ref: string) => {
      const share = find(ref);
      if (!share) throw new Error(`Nothing called ${ref} is shared (share_list has the names)`);
      if (!asker.owner && !(await asker.confirm(`Stop sharing ${share.name}?`, `Your agent was asked to stop sharing ${tilde(share.root)}.`))) {
        throw new Error('Declined: the owner said no to this share change');
      }
      ops.unshareFolder(share.name);
      if (ops.myShares().some((s) => s.name === share.name)) throw new Error(`Beluga could not stop sharing ${share.name}`);
      return `Stopped sharing ${share.name} (${tilde(share.root)})`;
    },
  };
}
