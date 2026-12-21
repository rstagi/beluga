import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { AcctLink, AcctOffer, DeviceRepos, Was } from './account.js';

/**
 * teams.json (BLG-1484): your account's team-ups as this computer keeps them (`v: 2`): links by
 * repository, the links left (and when), offers, each computer's repositories, and which project
 * here carries a repository's team (`pins`).
 *
 * Read from before:
 * - BLG-1476 (the hub): `at` is the computer that wrote it; each link's `machine` says which computer
 *   of yours had its project and `projectId` its id there. Offers are keyed by project as the writer
 *   keyed them: `<computer>:<project>` for another computer's, the bare id for its own.
 * - Before that: no `at`, no `machine`: every project is this computer's.
 * Each becomes `was` (where it was), and the computer that has that project fills in its repository
 * when it starts (service.ts `claim`): nothing is lost, and your other computers learn the rest
 * through sync.
 */

/** What a computer of yours that wasn't you sent while BLG-1476 ran: it waits with the rest now. */
const RELAY_OUTBOX = 'team-relay-outbox.json';
const OUTBOX = 'team-outbox.json';

export interface TeamsFile {
  readonly links: readonly AcctLink[];
  readonly gone: ReadonlyArray<readonly [string, number]>;
  readonly offers: readonly AcctOffer[];
  readonly devices: Readonly<Record<string, DeviceRepos>>;
  readonly pins: Readonly<Record<string, string>>;
}

export interface LoadedTeams extends TeamsFile {
  /** Read from before BLG-1484: who wrote it ('' this computer), as its project keys meant it. */
  readonly legacy?: { readonly writer: string };
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
/** A computer's own ids as saved (BLG-1489): only when it said some. */
const idsOf = (v: unknown): { ids?: string[] } => {
  const ids = Array.isArray(v) ? v.filter(str) : [];
  return ids.length ? { ids } : {};
};

/** teams.json in `dir`, as this version keeps it (files from before read over). */
export function loadTeams(dir: string): LoadedTeams | undefined {
  takeRelayOutbox(dir);
  const saved = readJson(path.join(dir, 'teams.json')) as Record<string, unknown> | undefined;
  if (!saved || typeof saved !== 'object') return undefined;
  if (saved.v === 2) return current(saved);
  return legacy(saved);
}

function current(saved: Record<string, unknown>): LoadedTeams {
  const links = (Array.isArray(saved.links) ? saved.links : []).filter((l): l is AcctLink => l && str(l.id) && str(l.peerId) && (str(l.repo) || (l.was && typeof l.was.machine === 'string' && str(l.was.project))));
  const offers = (Array.isArray(saved.offers) ? saved.offers : []).filter((o): o is AcctOffer => o && str(o.peerId) && str(o.state) && (str(o.repo) || (o.was && typeof o.was.machine === 'string' && str(o.was.project))));
  const gone = (Array.isArray(saved.gone) ? saved.gone : []).filter((g): g is [string, number] => Array.isArray(g) && str(g[0]) && typeof g[1] === 'number');
  const devices = saved.devices && typeof saved.devices === 'object' ? (saved.devices as Record<string, DeviceRepos>) : {};
  const pins = saved.pins && typeof saved.pins === 'object' ? Object.fromEntries(Object.entries(saved.pins as Record<string, unknown>).filter((e): e is [string, string] => str(e[1]))) : {};
  return {
    links: links.map((l) => ({ ...l, theirProject: typeof l.theirProject === 'string' ? l.theirProject : '', since: num(l.since), rev: num(l.rev) })),
    gone,
    offers: offers.map((o) => ({ ...o, at: num(o.at), rev: num(o.rev) })),
    devices: Object.fromEntries(Object.entries(devices).filter(([, d]) => d && Array.isArray(d.repos)).map(([k, d]) => [k, { repos: d.repos.filter((r) => r && str(r.key)).map((r) => ({ key: r.key, label: typeof r.label === 'string' ? r.label : r.key })), at: num(d.at), ...idsOf(d.ids) }])),
    pins,
  };
}

/** A teams.json from before BLG-1484: every project key becomes where it was. */
function legacy(saved: Record<string, unknown>): LoadedTeams {
  const writer = str(saved.at) ? saved.at : '';
  const raw = (Array.isArray(saved.links) ? saved.links : []) as Array<Record<string, unknown>>;
  const links: AcctLink[] = raw
    .filter((l) => l && str(l.id) && str(l.peerId) && str(l.projectId))
    .map((l) => {
      const ref = l.projectId as string;
      // A link that says its computer holds that computer's own project id; one that doesn't is the writer's.
      const was = str(l.machine) ? { machine: l.machine, project: ref.includes(':') ? wasOf(ref, writer).project : ref } : wasOf(ref, writer);
      return { id: l.id as string, peerId: l.peerId as string, was, theirProject: typeof l.theirProject === 'string' ? l.theirProject : '', since: num(l.since), rev: 0 };
    });
  const offers: AcctOffer[] = ((Array.isArray(saved.offers) ? saved.offers : []) as Array<Record<string, unknown>>)
    .filter((o) => o && str(o.peerId) && str(o.projectId) && (o.state === 'found' || o.state === 'asked' || o.state === 'invited'))
    .map((o) => {
      const { projectId, ...rest } = o as { projectId: string } & Record<string, unknown>;
      return { ...(rest as unknown as Omit<AcctOffer, 'was' | 'rev'>), was: wasOf(projectId, writer), at: num(o.at), rev: 0 };
    });
  return { links, gone: [], offers, devices: {}, pins: {}, legacy: { writer } };
}

/** A project key as a computer wrote it before BLG-1484 (`<computer>:<project>`, or the writer's own project), as where it was. */
export function wasOf(ref: string, writer: string): Was {
  const i = ref.indexOf(':');
  return i < 0 ? { machine: writer, project: ref } : { machine: ref.slice(0, i), project: ref.slice(i + 1) };
}

export function saveTeams(dir: string, file: TeamsFile): void {
  writeJson(path.join(dir, 'teams.json'), { v: 2, ...file });
}

/** What a computer of yours that wasn't you sent (BLG-1476) waits with the rest: the same frames, the same friends. */
function takeRelayOutbox(dir: string): void {
  const file = path.join(dir, RELAY_OUTBOX);
  if (!existsSync(file)) return;
  const relayed = readJson(file);
  const mine = readJson(path.join(dir, OUTBOX));
  try {
    if (Array.isArray(relayed) && relayed.length) writeJson(path.join(dir, OUTBOX), [...(Array.isArray(mine) ? mine : []), ...relayed]);
    rmSync(file, { force: true });
  } catch {
    // Best effort: it's read again the next time.
  }
}
