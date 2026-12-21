import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { Store } from '../core/store.js';
import { type FactoryNews, type FactoryView, type OwnedLike, maySee } from '../shared/factory.js';

/**
 * The factory's sentinels, followed by the team (BLG-1539). Every member may Follow a sentinel they
 * can see; a run's result (its summary, a failure) reaches its owner and its followers, and every
 * member when it was made For the Team. A member who can't see a Private sentinel never hears of it,
 * followed before or not. Each member's own news is in the factory's view they're sent; their Mac
 * turns what's new into a notification (and the phone with it).
 */

const FollowFile = z.object({ v: z.literal(1), follows: z.record(z.string().max(64), z.array(z.string().max(200)).max(500)).default({}) });

/** Who follows which sentinel (~/.beluga/factory/follows.json). */
export class FollowBook {
  private state: z.infer<typeof FollowFile>;

  constructor(private readonly file: string) {
    const parsed = FollowFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, follows: {} };
  }

  set(sentinel: string, peer: string, on: boolean): void {
    const had = this.state.follows[sentinel] ?? [];
    const next = on ? [...new Set([...had, peer])] : had.filter((p) => p !== peer);
    this.state = { ...this.state, follows: { ...this.state.follows, [sentinel]: next } };
    writeJson(this.file, this.state);
  }

  followers(sentinel: string): readonly string[] {
    return this.state.follows[sentinel] ?? [];
  }
}

/** Who hears of a run: its owner, its followers and (For the Team) every member — only those who may see it. */
export function recipients(owned: OwnedLike, members: readonly string[], followers: readonly string[], forTeam = false): string[] {
  const asked = [owned.owner, ...followers, ...(forTeam ? members : [])].filter((p) => p && members.includes(p));
  return [...new Set(asked)].filter((p) => maySee(owned, p));
}

const KEPT = 30;

/** Each member's latest news of the sentinels they hear of (in memory: a restart starts fresh). */
export class NewsBook {
  private readonly news = new Map<string, FactoryNews[]>();

  post(item: FactoryNews, to: readonly string[]): void {
    for (const peer of to) this.news.set(peer, [item, ...(this.news.get(peer) ?? []).filter((n) => n.id !== item.id)].slice(0, KEPT));
  }

  for(peer: string | undefined): FactoryNews[] {
    return peer ? (this.news.get(peer) ?? []) : [];
  }
}

/** What a member's Mac hasn't told yet, of what a factory's view says: new news only, once each. */
export function freshNews(news: readonly FactoryNews[] | undefined, told: ReadonlySet<string>): FactoryNews[] {
  return (news ?? []).filter((n) => !told.has(n.id));
}

/** This Mac: each new result in the factories' views (state.factories), told once (`tell`), from now on. → stop. */
export function watchFactoryNews(store: Pick<Store, 'getState' | 'subscribe'>, tell: (news: FactoryNews, factory: string) => void, since = Date.now()): () => void {
  const told = new Set<string>();
  let last: unknown;
  return store.subscribe(() => {
    const factories = (store.getState() as { factories?: readonly FactoryView[] }).factories;
    if (factories === last) return;
    last = factories;
    for (const f of factories ?? []) {
      for (const n of freshNews(f.news, told)) {
        told.add(n.id);
        if (n.at >= since) tell(n, f.name);
      }
    }
  });
}
