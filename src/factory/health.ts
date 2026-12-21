/**
 * A factory's health (BLG-1542), checked every few minutes: its disk, its local model servers and
 * its sign-ins. Each problem holds only what it must in the queue (queue.ts hold), with why, and lets
 * it go again when it clears; nothing running is stopped and nothing fails for it. The admins hear
 * of each change once (a notice), and the factory's page shows one line.
 *
 * - Disk: below a set amount free, new work waits.
 * - Runners: a model server that stops answering holds the items that run on it, and only those.
 * - Sign-ins: one signed out or at its limit holds its owner's work that runs on it, and tells them
 *   (Sign In Again, or when the limit resets).
 */

export type HealthLevel = 'ok' | 'warn' | 'bad';

/** Where the queue holds work, and why. */
export type HoldScope = { readonly kind: 'all' } | { readonly kind: 'update' } | { readonly kind: 'endpoint'; readonly url: string } | { readonly kind: 'signIn'; readonly key: string };
export const holdKey = (s: HoldScope): string => (s.kind === 'all' || s.kind === 'update' ? s.kind : s.kind === 'endpoint' ? `endpoint:${s.url}` : `signIn:${s.key}`);

export interface DiskReading {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

/** A sign-in on the factory, as Subscriptions knows it. `owner`: a member's peer id, or '' the factory's own. */
export interface SignInReading {
  /** Its stateKey ("claude:sub-0123abcd", "claude:main"). */
  readonly key: string;
  readonly owner: string;
  readonly label: string;
  readonly signedIn?: boolean;
  readonly limitedUntil?: number;
}

export interface HealthPorts {
  readonly disk: () => Promise<DiskReading | undefined>;
  /** The local model servers work runs on now. */
  readonly endpoints: () => readonly string[];
  /** Whether one answers (any answer counts). */
  readonly probe: (url: string) => Promise<boolean>;
  readonly signIns: () => readonly SignInReading[];
  /** Hold (why) or let go (undefined) a part of the queue. */
  readonly hold: (scope: HoldScope, why: string | undefined) => void;
  /** Tell the admins (and a sign-in's owner, `to`) about a change. */
  readonly notify: (text: string, level: HealthLevel, to?: string) => void;
  /** The device lock (BLG-1583): undefined when not locked; else ports still open beyond the tailnet and whether Tailscale is down. */
  readonly lock?: () => Promise<{ readonly open: number; readonly down: boolean } | undefined>;
  readonly now?: () => number;
}

export interface HealthSettings {
  /** New work waits below this much free disk. */
  readonly minFreeBytes: number;
}
export const HEALTH_DEFAULTS: HealthSettings = { minFreeBytes: 5 * 1024 ** 3 };

export interface HealthReport {
  readonly level: HealthLevel;
  /** One line for the factory's page. */
  readonly line: string;
  readonly at: number;
  readonly problems: readonly string[];
}

const GB = 1024 ** 3;
const gb = (n: number): string => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;
const when = (at: number): string => new Date(at).toISOString().slice(11, 16);

export class FactoryHealth {
  /** What each hold says now (by holdKey). */
  private readonly held = new Map<string, string>();
  private last?: HealthReport;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly ports: HealthPorts,
    private readonly settings: () => HealthSettings = () => HEALTH_DEFAULTS,
  ) {}

  /** The last check's report (undefined: not checked yet). */
  report(): HealthReport | undefined {
    return this.last;
  }

  /** One check: holds set and let go, admins told of what changed. */
  async check(): Promise<HealthReport> {
    const problems: string[] = [];
    let level: HealthLevel = 'ok';
    const worse = (l: HealthLevel): void => void (level = l === 'bad' || level === 'bad' ? 'bad' : l === 'warn' || level === 'warn' ? 'warn' : 'ok');

    const disk = await this.ports.disk().catch(() => undefined);
    const min = this.settings().minFreeBytes;
    const low = disk !== undefined && disk.freeBytes < min;
    this.set({ kind: 'all' }, low ? `Waiting: the factory has ${gb(disk!.freeBytes)} free, under ${gb(min)}` : undefined, 'bad');
    if (low) {
      problems.push(`${gb(disk!.freeBytes)} free`);
      worse('bad');
    }

    const urls = [...new Set(this.ports.endpoints())];
    const answers = await Promise.all(urls.map((u) => this.ports.probe(u).catch(() => false)));
    urls.forEach((url, n) => {
      const down = !answers[n];
      this.set({ kind: 'endpoint', url }, down ? `Waiting: the model server at ${url} doesn’t answer; it goes on when it does` : undefined, 'warn');
      if (down) {
        problems.push(`model server ${url} not answering`);
        worse('warn');
      }
    });
    // A server no longer used: its hold goes.
    for (const k of [...this.held.keys()]) if (k.startsWith('endpoint:') && !urls.includes(k.slice('endpoint:'.length))) this.set({ kind: 'endpoint', url: k.slice('endpoint:'.length) }, undefined, 'ok');

    const now = this.ports.now?.() ?? Date.now();
    for (const s of this.ports.signIns()) {
      const limited = s.limitedUntil !== undefined && s.limitedUntil > now;
      const why = s.signedIn === false ? `Waiting: ${s.label} is signed out there. Sign In Again on the factory.` : limited ? `Waiting: ${s.label} is at its limit until ${when(s.limitedUntil!)} UTC` : undefined;
      this.set({ kind: 'signIn', key: s.key }, why, 'warn', s.owner || undefined);
      if (why) {
        problems.push(s.signedIn === false ? `${s.label} signed out` : `${s.label} at its limit`);
        worse('warn');
      }
    }

    // The device lock: members see Locked, and what is still open beyond the tailnet.
    const lock = await this.ports.lock?.().catch(() => undefined);
    if (lock?.down) {
      problems.unshift('Tailscale down: nobody gets in');
      worse('bad');
    } else if (lock && lock.open > 0) {
      problems.push(`${lock.open} port${lock.open === 1 ? '' : 's'} still open on the office network`);
      worse('warn');
    }
    const locked = lock ? 'Locked · ' : '';
    const line = problems.length ? `${locked}${problems.join(' · ')}` : disk ? `Healthy · ${locked}${gb(disk.freeBytes)} free` : `Healthy${lock ? ' · Locked' : ''}`;
    const report: HealthReport = { level, line, at: now, problems };
    this.last = report;
    return report;
  }

  /** Check every `everyMs` until stopped. */
  watch(everyMs = 3 * 60_000): this {
    clearInterval(this.timer);
    void this.check();
    this.timer = setInterval(() => void this.check(), everyMs);
    this.timer.unref();
    return this;
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** A hold set, changed or let go: the queue told, and the admins (and its owner) told once. */
  private set(scope: HoldScope, why: string | undefined, level: HealthLevel, owner?: string): void {
    const key = holdKey(scope);
    const was = this.held.get(key);
    if (was === why) return;
    if (why) this.held.set(key, why);
    else this.held.delete(key);
    this.ports.hold(scope, why);
    if (why) this.ports.notify(why.replace(/^Waiting: /, ''), level, owner);
    else if (was) this.ports.notify(`Back to normal: ${was.replace(/^Waiting: /, '').replace(/[;,] it goes on when it does$/, '')}`, 'ok', owner);
  }
}
