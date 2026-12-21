import { z } from 'zod';

/**
 * Work that only one of your computers does (BLG-1486). Every computer of yours runs your friends
 * network, so a scheduled sentinel kept on two of them, or a friend's ask that reaches two, must
 * still run once. Your computers tell each other what they have (`own.here`, over the network's own
 * channel between your computers), and two duties (net/mesh/duties.ts) pick one runner among the
 * linked ones, with a quiet takeover when it goes:
 *
 *  - `sentinels`: a scheduled run of a sentinel that more than one linked computer keeps runs on the
 *    duty's holder; one the holder doesn't keep runs on the first of those that do (by address). A
 *    sentinel only one computer keeps runs there, as ever. Run Now runs where you asked.
 *  - `asks`: a friend's ask goes to the computer that has the project it names, else the one Run New
 *    Work On picks, else the duty's holder (core/gateway/own-asks.ts passes it there).
 *
 * Never the friends identity and never message delivery: every computer does those.
 */

export const SENTINELS_DUTY = 'sentinels';
export const ASKS_DUTY = 'asks';
export const HERE_CHANNEL = 'own.here';

const MAX_LIST = 500;
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** What one computer of yours says it has. */
export const OwnHere = z.object({
  /** Its device key (your device set's), so Run New Work On's pick is found. */
  dev: Hex64.optional(),
  /** Its projects, by name. */
  projects: z.array(z.string().min(1).max(200)).max(MAX_LIST).default([]),
  /** Its sentinels that run on a schedule, by id. */
  sentinels: z.array(z.string().min(1).max(100)).max(MAX_LIST).default([]),
  /** The friends it's linked to now (their peer ids): what it can pass on for the others. */
  linked: z.array(z.string().min(1).max(200)).max(5_000).default([]),
  /** When someone last used its keyboard or mouse (ms, to the minute; none: it can't tell, or an older Beluga). Slack mentions go to the one used last. */
  used: z.number().int().nonnegative().optional(),
});
export type OwnHere = z.infer<typeof OwnHere>;

/**
 * Whether this computer runs the scheduled sentinel `id` now: `have` says which of your other linked
 * computers keep it too, `holder` holds the sentinels duty (an address, or none known).
 */
export function runsScheduled(id: string, self: string, holder: string | undefined, have: ReadonlyMap<string, Pick<OwnHere, 'sentinels'>>): boolean {
  const others = [...have].filter(([, h]) => h.sentinels.includes(id)).map(([addr]) => addr);
  if (!others.length || holder === self) return true;
  if (holder !== undefined && others.includes(holder)) return false;
  return [self, ...others].sort()[0] === self;
}

export interface AskPlace {
  readonly self: string;
  /** This computer's device key, and its projects by name. */
  readonly here: Pick<OwnHere, 'dev' | 'projects'>;
  /** Your other linked computers, by address. */
  readonly siblings: ReadonlyMap<string, Pick<OwnHere, 'dev' | 'projects'>>;
  /** The asks duty's holder, if one is known. */
  readonly holder?: string | undefined;
  /** The project the ask names. */
  readonly project?: string | undefined;
  /** Run New Work On as synced: a computer's device id, or `here` / `best` (no computer named). */
  readonly runOn?: string | undefined;
}

/** Which computer of yours (its address) a friend's ask goes to: the same answer on every computer that knows the same. */
export function askGoesTo(p: AskPlace): string {
  const all = new Map<string, Pick<OwnHere, 'dev' | 'projects'>>([[p.self, p.here], ...p.siblings]);
  if (p.project) {
    const having = [...all].filter(([, h]) => h.projects.includes(p.project!)).map(([addr]) => addr);
    if (having.length) return p.holder !== undefined && having.includes(p.holder) ? p.holder : having.sort()[0]!;
  }
  if (p.runOn && /^[0-9a-f]{16}$/.test(p.runOn)) {
    const picked = [...all].find(([, h]) => h.dev?.slice(0, 16) === p.runOn)?.[0];
    if (picked) return picked;
  }
  return p.holder !== undefined && all.has(p.holder) ? p.holder : p.self;
}

/** What OwnWork needs of this computer's network (net/mesh/mesh.ts, wired in own-work-launch.ts). */
export interface OwnWorkPort {
  /** This computer's address on the network. */
  readonly self: string;
  readonly duties: { offer(duty: string, on?: boolean): void; holder(duty: string): string | undefined };
  send(channel: string, payload: unknown, to?: string): number;
}

export interface OwnWorkOptions {
  readonly port: OwnWorkPort;
  /** What this computer has now. */
  readonly here: () => OwnHere;
  /** Run New Work On as synced (prefs.runOn). */
  readonly runOn: () => string | undefined;
}

/** Your other computers' word on what they have, and the two one-runner rules over it. */
export class OwnWork {
  private readonly theirs = new Map<string, OwnHere>();
  private said = '';

  constructor(private readonly opts: OwnWorkOptions) {
    opts.port.duties.offer(SENTINELS_DUTY);
    opts.port.duties.offer(ASKS_DUTY);
  }

  get self(): string {
    return this.opts.port.self;
  }

  /** Say what this computer has: to one that just linked (`to`), or to all when it changed (`force`: anyway). */
  announce(to?: string, force = false): void {
    const here = this.opts.here();
    const text = JSON.stringify(here);
    if (!to && !force && text === this.said) return;
    if (!to) this.said = text;
    this.opts.port.send(HERE_CHANNEL, here, to);
  }

  /** A computer of yours linked (it hears this one at once) or went (what it said goes with it). */
  sibling(addr: string, up: boolean): void {
    if (up) this.announce(addr);
    else this.theirs.delete(addr);
  }

  /** What another computer of yours said on `own.here`. → whether it was that. */
  heard(from: string, channel: string, payload: unknown): boolean {
    if (channel !== HERE_CHANNEL) return false;
    const parsed = OwnHere.safeParse(payload);
    if (parsed.success) this.theirs.set(from, parsed.data);
    return true;
  }

  /** Run the scheduled sentinel `id` here now. */
  scheduledHere(id: string): boolean {
    return runsScheduled(id, this.self, this.opts.port.duties.holder(SENTINELS_DUTY), this.theirs);
  }

  /** Where a friend's ask naming `project` goes (an address; this computer's own when here). */
  askTarget(project?: string): string {
    return askGoesTo({ self: this.self, here: this.opts.here(), siblings: this.theirs, holder: this.opts.port.duties.holder(ASKS_DUTY), project, runOn: this.opts.runOn() });
  }

  /** Another computer of yours that is linked to `peerId` now and said so. */
  linkedVia(peerId: string): string | undefined {
    for (const [addr, h] of this.theirs) if (h.linked.includes(peerId)) return addr;
    return undefined;
  }

  /** What each of your other linked computers said it has, by address. */
  heardFrom(): ReadonlyMap<string, OwnHere> {
    return this.theirs;
  }

  /** What this computer says it has. */
  here(): OwnHere {
    return this.opts.here();
  }

  /** The computers of yours heard from, by address. */
  siblings(): string[] {
    return [...this.theirs.keys()];
  }
}

const all = new WeakMap<object, OwnWork>();
export const attachOwnWork = (session: object, own: OwnWork | undefined): void => void (own ? all.set(session, own) : all.delete(session));
/** This session's OwnWork while your friends network runs here. */
export const ownWorkOf = (session: object): OwnWork | undefined => all.get(session);
