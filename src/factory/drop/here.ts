import { existsSync, realpathSync, renameSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { PASS_TTL_MS, TakeBack, signedTakeBack } from '../../net/mesh/drop-pass.js';
import type { MemberBook } from '../members.js';
import type { Answer } from './core.js';
import type { DropPort } from './port.js';
import { DropSupervisor } from './supervisor.js';

/**
 * The factory's side of its drop (BLG-1565): the admins' switch for the whole factory (Let Members
 * Keep a Mailbox for Outside Friends), each member's own switch (Keep My Messages on the factory While
 * I'm Offline), their take-back lists, and the drop's process. The daemon gives the drop only members'
 * public keys, switches and limits, and moves a member's own mail to and from it.
 */

const MAX_LISTS = 20;

/** Of the daemon's node flags, only those that load Beluga's code (a loader in development): never --inspect, --require and the like. */
export function loaderFlags(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if ((a === '--import' || a === '--loader') && argv[i + 1]) out.push(a, argv[++i]!);
    else if (/^--(import|loader)=/.test(a) || a === '--no-warnings' || a === '--enable-source-maps') out.push(a);
  }
  return out;
}

/** The folder of the package a file is in (its nearest package.json), or the file's own folder. */
function packageRoot(file: string): string {
  let dir = path.dirname(file);
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.dirname(file);
}

const DropFile = z.object({
  v: z.literal(1),
  on: z.boolean().default(false),
  members: z.array(z.string().regex(/^[\w-]{32}$/)).max(5000).default([]),
  /** Each member's signed take-back lists (from each computer of theirs): all of them count, until their passes have surely ended. */
  takeBacks: z.record(z.string(), z.array(TakeBack).max(MAX_LISTS)).default({}),
});
type DropFile = z.infer<typeof DropFile>;

export interface FactoryDropOptions {
  /** ~/.beluga/factory/drop.json */
  readonly file: string;
  /** The drop's own folder (its key and sealed mail only). */
  readonly folder: string;
  readonly members: MemberBook;
  /** The drop (default: its own process). */
  readonly port?: () => DropPort;
  readonly log?: (line: string) => void;
  /** Why it is forced off now whatever the admins' switch says (the device lock, BLG-1582), or undefined. */
  readonly held?: () => string | undefined;
}

const refuse = (status: number, error: string): Answer => ({ status, body: { error } });
/** A list older than this names only passes that have ended (30 days, and a day of clocks). */
const LIST_LIFE_MS = PASS_TTL_MS + 86_400_000;
const CLOCK_SKEW_MS = 5 * 60_000;
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const usageOf = (v: unknown): { items: number; bytes: number } => ({ items: count((v as { items?: unknown } | undefined)?.items), bytes: count((v as { bytes?: unknown } | undefined)?.bytes) });

export class FactoryDrop {
  private state: DropFile;
  private port: DropPort | undefined;
  private totalNow = { items: 0, bytes: 0 };
  private readonly use = new Map<string, { items: number; bytes: number }>();

  constructor(private readonly opts: FactoryDropOptions) {
    const raw = readJson(opts.file);
    const parsed = DropFile.safeParse(raw);
    this.state = parsed.success ? parsed.data : { v: 1, on: false, members: [], takeBacks: {} };
    // A file that doesn't read stays off (its take-backs may be in it): an admin turns it on again, knowingly.
    if (!parsed.success && existsSync(opts.file)) {
      renameSync(opts.file, `${opts.file}.unreadable-${Date.now()}`);
      opts.log?.('factory drop: its settings didn’t read; it stays off until an admin turns it on');
    }
  }

  private save(): void {
    writeJson(this.opts.file, this.state);
  }

  private makePort(): DropPort {
    if (this.opts.port) return this.opts.port();
    const folder = path.resolve(this.opts.folder);
    const cli = realpathSync(path.resolve(process.argv[1] ?? 'cli.js'));
    return new DropSupervisor({
      folder,
      self: { command: process.execPath, args: [...loaderFlags(process.execArgv), cli, 'factory', 'drop', folder] },
      // Node and Beluga's own code, read-only (its package folder, never more).
      readOnly: [path.dirname(realpathSync(process.execPath)), packageRoot(cli)],
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
  }

  /** The admins' switch. */
  get on(): boolean {
    return this.state.on;
  }

  /** A member's own switch (and the factory's on). */
  mine(peer: string): boolean {
    return this.state.on && this.state.members.includes(peer) && this.opts.members.get(peer) !== undefined;
  }

  /** Forced off now (the device lock), whatever the switch says: the plain line where its switch is. */
  get held(): string | undefined {
    return this.opts.held?.();
  }

  get address(): string | undefined {
    return this.port?.address;
  }

  get isolation(): DropPort['isolation'] {
    return this.port?.isolation ?? 'process';
  }

  /** All mail in the drop: one total (admins see it). */
  total(): { readonly items: number; readonly bytes: number } {
    return this.totalNow;
  }

  /** A member's own box in use (only they see it). */
  usage(peer: string): { readonly items: number; readonly bytes: number } | undefined {
    return this.mine(peer) ? (this.use.get(peer) ?? { items: 0, bytes: 0 }) : undefined;
  }

  /** Start the drop when the admins' switch is on. */
  async start(): Promise<void> {
    if (!this.state.on || this.opts.held?.()) return;
    this.port ??= this.makePort();
    await this.port.start();
    this.pushView();
    await this.refresh();
  }

  async stop(): Promise<void> {
    await this.port?.stop();
    this.port = undefined;
  }

  /** The admins' switch: off turns every outside box off and stops the drop. */
  async setOn(on: boolean): Promise<void> {
    this.state = { ...this.state, on };
    this.save();
    if (on) return this.start();
    this.pushView();
    await this.stop();
  }

  /** A member's own switch. Off: their box is deleted (their Beluga took what was there first). */
  async setMine(peer: string, on: boolean): Promise<void> {
    if (!this.opts.members.get(peer)) throw new Error('That person isn’t a member of this factory');
    const members = this.state.members.filter((m) => m !== peer);
    this.state = { ...this.state, members: on ? [...members, peer] : members };
    this.save();
    this.pushView();
    if (!on) await this.port?.call({ op: 'dropMember', member: peer }).catch(() => undefined);
    await this.refresh();
  }

  /** A new address for the drop: every pass is refused until members' Belugas give new ones. */
  async newAddress(): Promise<string> {
    if (!this.port) throw new Error('The mailbox for outside friends is off');
    const { address } = await this.port.call<{ address: string }>({ op: 'rekey' });
    return address;
  }

  /** A member's signed list of passes they took back: kept beside their others (every one counts). */
  takeBack(peer: string, raw: unknown, now = Date.now()): boolean {
    const t = signedTakeBack(raw);
    if (!t || t.member !== peer || t.at > now + CLOCK_SKEW_MS) return false;
    const had = (this.state.takeBacks[peer] ?? []).filter((x) => now - x.at < LIST_LIFE_MS);
    if (had.some((x) => x.sig === t.sig)) return true;
    // Each computer's newest list holds its older ones' ids: a list all of whose ids a newer one names goes.
    const lists = [...had, t].filter((x, _, all) => !all.some((y) => y !== x && y.at >= x.at && x.ids.every((id) => y.ids.includes(id))));
    this.state = { ...this.state, takeBacks: { ...this.state.takeBacks, [peer]: lists.slice(-MAX_LISTS) } };
    this.save();
    this.pushView();
    return true;
  }

  /** Members changed: a removed member's box goes, and their passes with it. */
  membersChanged(): void {
    const gone = this.state.members.filter((m) => !this.opts.members.get(m));
    if (!gone.length) return;
    // Their take-backs stay: a member who comes back doesn't bring old passes back to life.
    this.state = { ...this.state, members: this.state.members.filter((m) => !gone.includes(m)) };
    this.save();
    this.pushView();
    for (const g of gone) void this.port?.call({ op: 'dropMember', member: g }).catch(() => undefined);
  }

  private pushView(): void {
    const members = this.state.members.flatMap((peer) => {
      const m = this.opts.members.get(peer);
      return m ? [[peer, m.card.publicKey] as const] : [];
    });
    this.port?.setView({ t: 'view', on: this.state.on, members, takeBacks: Object.values(this.state.takeBacks).flat() });
  }

  /** What the drop holds: the total for admins, and each member's own use. */
  private async refresh(): Promise<void> {
    if (!this.port) return;
    try {
      this.totalNow = usageOf(await this.port.call({ op: 'total' }));
      for (const peer of this.state.members) this.use.set(peer, usageOf(await this.port.call({ op: 'usage', member: peer })));
    } catch {
      // The drop is restarting: the numbers come next time.
    }
  }

  /**
   * A member's request over their own link: mail for a friend of theirs who isn't a member (`box`:
   * the friend), or their own mail taken from the drop (`box`: themselves).
   */
  async call(asker: string, action: '' | 'take' | 'done', box: string, body: Record<string, unknown>): Promise<Answer> {
    if (!this.port || !this.state.on) return refuse(403, 'This factory doesn’t keep mail for outside friends');
    if (action === '' && !this.mine(asker)) return refuse(403, 'Your mailbox for outside friends is off');
    if (action === '' && this.opts.members.get(box)) return refuse(403, 'A member’s mail goes to the factory’s own mailbox');
    if (action !== '' && box !== asker) return refuse(403, 'Not yours');
    try {
      const raw = action === '' ? await this.port.call<Answer>({ op: 'put', member: asker, friend: box, body }) : await this.port.call<Answer>({ op: action, member: asker, body });
      void this.refresh();
      // What the drop said is checked for shape: a drop is never trusted more than its folder.
      const status = typeof raw?.status === 'number' && Number.isInteger(raw.status) && raw.status >= 200 && raw.status < 600 ? raw.status : 502;
      const answer = raw?.body && typeof raw.body === 'object' && !Array.isArray(raw.body) ? raw.body : {};
      return { status, body: answer };
    } catch {
      return refuse(503, 'The mailbox is starting: try again in a moment');
    }
  }
}
