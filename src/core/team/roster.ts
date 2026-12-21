import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';

/**
 * Who's on a project's team, the same on every Mac (BLG-510). Teaming up is still done in pairs
 * (two friends with the repository say yes), but a team is the whole group those pairs join: a
 * friend of Ata's who teams up with Ata is on the team with you too, though you two aren't friends.
 * Each Mac passes on what it knows of the group over its own team links, the way the board does
 * (board-sync.ts), so everyone ends up with the same roster.
 *
 * Each member's line is last-writer-wins on `at`: "on" when they joined, "off" when they left the
 * whole team (Leave Team). A Mac is the only one who says it's on; one leaving is said by them, or
 * by a teammate they told. A teammate can claim anything about others (teammates are trusted friends).
 *
 * Kept per repository (BLG-1484), the same on every computer of yours (account.ts keeps it in step).
 *
 * File: `team-roster.json` (each team's members as this Mac knows them, by repository).
 */

export interface Member {
  readonly peerId: string;
  readonly name: string;
  /** When they joined the team. */
  readonly since: number;
  /** false: they left the whole team. */
  readonly on: boolean;
  /** When this line was last true (the newer line wins). */
  readonly at: number;
  /** Off because a teammate took them off: that teammate's name (BLG-1292). */
  readonly by?: string;
}

export type Roster = Readonly<Record<string, Member>>;

/** Me: the running network's id, or every id of mine (own-ids.ts, BLG-1478). */
export type Me = string | ReadonlySet<string>;
const isMe = (me: Me, peerId: string): boolean => (typeof me === 'string' ? peerId === me : me.has(peerId));

/** Whether `x` wins over `y`: the newer line, and on a tie, leaving. */
export const newerMember = (x: Member, y: Member | undefined): boolean => !y || x.at > y.at || (x.at === y.at && !x.on && y.on);

/** Take in a teammate's lines (never one about me, under any id of mine: I say whether I'm on). → the roster, and the lines that won. */
export function mergeRoster(mine: Roster, theirs: readonly Member[], self: Me): { readonly roster: Roster; readonly won: readonly Member[] } {
  const next: Record<string, Member> = { ...mine };
  const won: Member[] = [];
  for (const m of theirs) {
    if (isMe(self, m.peerId) || !newerMember(m, next[m.peerId])) continue;
    // A name only travels with a line that's newer: keep the one we had if theirs is blank.
    next[m.peerId] = { ...m, name: m.name || next[m.peerId]?.name || 'Teammate' };
    won.push(next[m.peerId]!);
  }
  return { roster: next, won };
}

export class TeamRosters {
  private rosters: Record<string, Roster> = {};
  /** The file was from before BLG-1484: keyed by project, not by repository (account.ts moves it over). */
  legacy = false;

  constructor(private readonly dir: string | null) {
    this.load();
  }

  of(projectId: string): Roster {
    return this.rosters[projectId] ?? {};
  }

  /** Members on the team now (not me, under any id of mine), oldest first. */
  members(projectId: string, self: Me): Member[] {
    return Object.values(this.of(projectId))
      .filter((m) => m.on && !isMe(self, m.peerId))
      .sort((a, b) => a.since - b.since);
  }

  /** Set one line here (mine, or what I saw myself: a link forming, a teammate saying they left). → whether it changed. */
  put(projectId: string, m: Member): boolean {
    const had = this.of(projectId)[m.peerId];
    if (had && had.on === m.on && had.name === m.name) return false;
    if (had && !newerMember(m, had)) return false;
    this.rosters = { ...this.rosters, [projectId]: { ...this.of(projectId), [m.peerId]: m } };
    this.save();
    return true;
  }

  merge(projectId: string, theirs: readonly Member[], self: Me): readonly Member[] {
    const { roster, won } = mergeRoster(this.of(projectId), theirs, self);
    if (won.length) {
      this.rosters = { ...this.rosters, [projectId]: roster };
      this.save();
    }
    return won;
  }

  /** Drop the lines about my former ids (`own` but not `self`): I was never my own teammate (BLG-1478). */
  dropOwn(own: ReadonlySet<string>, self: string): void {
    let changed = false;
    const next: Record<string, Roster> = {};
    for (const [projectId, roster] of Object.entries(this.rosters)) {
      const kept = Object.values(roster).filter((m) => m.peerId === self || !own.has(m.peerId));
      changed ||= kept.length !== Object.keys(roster).length;
      next[projectId] = Object.fromEntries(kept.map((m) => [m.peerId, m]));
    }
    if (!changed) return;
    this.rosters = next;
    this.save();
  }

  /** One line as another computer of yours has it (account.ts decided it's newer). */
  set(key: string, m: Member): void {
    this.rosters = { ...this.rosters, [key]: { ...this.of(key), [m.peerId]: m } };
    this.save();
  }

  /** Every team's key. */
  keys(): string[] {
    return Object.keys(this.rosters);
  }

  /** Every key written another way (a file from before BLG-1484, account.ts). */
  rekey(fn: (key: string) => string): void {
    this.legacy = false;
    this.rosters = Object.fromEntries(Object.entries(this.rosters).map(([p, r]) => [fn(p), r]));
    this.save();
  }

  /** Move one team's lines to another key (a team-up from before found its repository): the newer line of each wins. */
  move(from: string, to: string): boolean {
    const had = this.rosters[from];
    if (!had || from === to) return false;
    const next: Record<string, Member> = { ...this.of(to) };
    for (const m of Object.values(had)) {
      const cur = next[m.peerId];
      if (!cur || m.at > cur.at || (m.at === cur.at && !m.on && cur.on)) next[m.peerId] = m;
    }
    const { [from]: _gone, ...rest } = this.rosters;
    this.rosters = { ...rest, [to]: next };
    this.save();
    return true;
  }

  /**
   * A teammate's identity moved (BLG-1477): their lines go to the new id, unless one there is newer.
   * Not one of my ids: they're the same teammate, under their new id. → whether anything changed.
   */
  movePeer(from: string, to: string): boolean {
    let changed = false;
    const next: Record<string, Roster> = {};
    for (const [projectId, roster] of Object.entries(this.rosters)) {
      const old = roster[from];
      if (!old) {
        next[projectId] = roster;
        continue;
      }
      changed = true;
      const { [from]: _gone, ...rest } = roster;
      const moved: Member = { ...old, peerId: to };
      next[projectId] = newerMember(moved, rest[to]) ? { ...rest, [to]: { ...moved, since: Math.min(old.since, rest[to]?.since ?? old.since) } } : rest;
    }
    if (!changed) return false;
    this.rosters = next;
    this.save();
    return true;
  }

  /** Not on that team any more: forget who was. */
  forget(projectId: string): void {
    if (!this.rosters[projectId]) return;
    const { [projectId]: _gone, ...rest } = this.rosters;
    this.rosters = rest;
    this.save();
  }

  private load(): void {
    if (!this.dir) return;
    const saved = readJson(path.join(this.dir, 'team-roster.json')) as { rosters?: unknown; v?: unknown } | undefined;
    if (!saved?.rosters || typeof saved.rosters !== 'object') return;
    this.legacy = saved.v !== 2;
    for (const [projectId, list] of Object.entries(saved.rosters as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const ok = (list as Member[]).filter((m) => m && typeof m.peerId === 'string' && typeof m.name === 'string' && typeof m.at === 'number' && typeof m.on === 'boolean');
      this.rosters[projectId] = Object.fromEntries(ok.map((m) => [m.peerId, { ...m, since: typeof m.since === 'number' ? m.since : m.at }]));
    }
  }

  private save(): void {
    if (!this.dir) return;
    try {
      writeJson(path.join(this.dir, 'team-roster.json'), { v: 2, rosters: Object.fromEntries(Object.entries(this.rosters).map(([p, r]) => [p, Object.values(r)])) });
    } catch {
      // Best effort: it's in memory, and written again on the next change.
    }
  }
}
