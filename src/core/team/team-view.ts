import { fingerprint, pairKey } from './fingerprint.js';
import type { ProjectTeam, TeamOffer, TeamState } from './model.js';
import type { Member, Roster } from './roster.js';

/**
 * What the screens of one computer of yours show of your team-ups: offers for its projects, the team
 * of each project, and who could still be asked. Team-ups are your account's, by repository
 * (account.ts, BLG-1484), so every computer that has the repository shows the same team.
 */

export interface ViewOffer {
  readonly peerId: string;
  readonly projectId: string;
  readonly state: TeamOffer['state'];
  readonly at: number;
  readonly dismissed?: boolean;
  readonly auto?: boolean;
  readonly team?: readonly string[];
}

export interface ViewLink {
  readonly id: string;
  readonly peerId: string;
  readonly projectId: string;
  readonly theirProject: string;
  readonly since: number;
}

type Invitable = Array<{ peerId: string; name: string; state?: TeamOffer['state'] }>;

export interface ViewSource {
  readonly self: string;
  readonly offers: readonly ViewOffer[];
  /** The links of this computer's projects. */
  readonly links: readonly ViewLink[];
  readonly repos: ReadonlyMap<string, { readonly key: string; readonly label: string }>;
  /** What each friend's Mac sent: fingerprints of its repositories. */
  readonly theirs: ReadonlyMap<string, ReadonlySet<string>>;
  isFriend(peerId: string): boolean;
  nameFor(peerId: string): string;
  /** Who's on a project's team (not me). */
  members(ref: string): readonly Member[];
  roster(ref: string): Roster;
  teamNames(ref: string): string[];
  projectName(ref: string): string;
}

/** Friends whose Mac has this project's repository and who aren't on its team (an invite you sent: asked). */
export function invitable(src: ViewSource, ref: string, on: ReadonlySet<string>): Invitable {
  const repo = src.repos.get(ref);
  if (!repo) return [];
  const out: Invitable = [];
  for (const [peerId, prints] of src.theirs) {
    if (on.has(peerId) || !src.isFriend(peerId) || !prints.has(fingerprint(pairKey(src.self, peerId), repo.key))) continue;
    const rec = src.offers.find((o) => o.peerId === peerId && o.projectId === ref);
    out.push({ peerId, name: src.nameFor(peerId), ...(rec?.state === 'asked' ? { state: 'asked' as const } : {}) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The view for this computer's projects `refs`. */
export function teamView(src: ViewSource, refs: readonly string[], out: (ref: string) => string = (ref) => ref): Pick<TeamState, 'offers' | 'teams' | 'teamUp'> {
  const wanted = new Set(refs);
  const offers: TeamOffer[] = src.offers
    .filter((o) => !o.dismissed && !o.auto && wanted.has(o.projectId) && src.isFriend(o.peerId) && src.repos.has(o.projectId))
    .map((o) => {
      // Invited: who's on their team. Otherwise: who's on yours (you'd bring them in).
      const team = o.state === 'invited' ? o.team : src.teamNames(o.projectId);
      return { peerId: o.peerId, name: src.nameFor(o.peerId), projectId: out(o.projectId), repo: src.repos.get(o.projectId)!.label, state: o.state, at: o.at, ...(team?.length ? { team: [...team] } : {}) };
    });
  const teams: Record<string, ProjectTeam> = {};
  for (const ref of wanted) {
    const source = ref;
    if (!src.links.some((l) => l.projectId === ref)) continue;
    // A team is the whole group (BLG-510): your own links, and whoever the roster says is on it through them.
    const direct = src.links.filter((l) => l.projectId === source).map((l) => ({ peerId: l.peerId, name: src.nameFor(l.peerId), since: l.since }));
    const seen = new Set(direct.map((m) => m.peerId));
    const through = src.members(source).filter((m) => !seen.has(m.peerId));
    const mates = [...direct, ...through.map((m) => ({ peerId: m.peerId, name: src.isFriend(m.peerId) ? src.nameFor(m.peerId) : m.name, since: m.since, indirect: true as const }))].sort((a, b) => a.since - b.since);
    const asked = invitable(src, source, new Set(mates.map((m) => m.peerId)));
    teams[out(ref)] = { projectId: out(ref), repo: src.repos.get(ref)?.label ?? src.projectName(source), mates, ...(asked.length ? { invitable: asked } : {}) };
  }
  // Projects with no team yet: friends with the repository can still be asked, offer or not (BLG-1039).
  const teamUp = Object.fromEntries(
    [...wanted].filter((ref) => src.repos.has(ref) && !teams[out(ref)]).flatMap((ref) => {
      const friends = invitable(src, ref, new Set());
      return friends.length ? [[out(ref), friends]] : [];
    }),
  );
  return { offers, teams, ...(Object.keys(teamUp).length ? { teamUp } : {}) };
}
