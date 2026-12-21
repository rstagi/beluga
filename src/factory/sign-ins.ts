import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { FactoryAgent, PeerId } from '../shared/factory.js';
import {
  MAIN_SUBSCRIPTION,
  type Subscription,
  type SubscriptionRuntime,
  type SubscriptionSettings,
  type SubscriptionState,
  hasSubscriptions,
  stateKey,
  subscriptionsFor,
} from '../shared/subscriptions.js';

/**
 * Whose each subscription on a factory is (BLG-1524): a thin layer over Subscriptions
 * (core/subscriptions.ts), which keeps the folders, the sign-ins and their state. This book only
 * says, by stateKey, which member owns an added one. The main one (the Linux user's own sign-in)
 * and an added one with no owner here are the factory's own.
 *
 * Only its owner's work runs on a member's subscription (runs-with.ts checks it at run start). A
 * member's subscription names and state are shown to that member only; others see "Kayra's Claude".
 *
 * Plainly: every run on a factory runs as one Linux user, so a run could read a sign-in kept in
 * another subscription's folder there. Beluga itself never reads a token, and never puts one in a
 * prompt, a log, a state snapshot or the phone: the book holds peer ids and nothing else.
 */

/** On a factory each member may add this many per provider (elsewhere SUBSCRIPTIONS_MAX holds). */
export const MEMBER_SUBSCRIPTIONS_MAX = 2;

export type SignInOwner = { readonly kind: 'factory' } | { readonly kind: 'member'; readonly peer: string };
const FACTORY: SignInOwner = { kind: 'factory' };

const Owners = z.record(z.string().regex(/^[a-z]+:sub-[0-9a-f]{8}$/), z.string().regex(/^[A-Za-z0-9_-]{16,128}$/));
/** By stateKey, the member who owns it. */
export type SignInBook = Readonly<Record<string, PeerId>>;

export const ownerOf = (book: SignInBook, runtime: string, id: string): SignInOwner => {
  const peer = id === MAIN_SUBSCRIPTION ? undefined : book[stateKey(runtime, id)];
  return peer ? { kind: 'member', peer } : FACTORY;
};

export const isMine = (book: SignInBook, runtime: string, id: string, peer: string): boolean => {
  const owner = ownerOf(book, runtime, id);
  return owner.kind === 'member' && owner.peer === peer;
};

/** The book with one owned by `owner` (the factory: nobody in the book). */
export function withOwner(book: SignInBook, runtime: string, id: string, owner: SignInOwner): SignInBook {
  const { [stateKey(runtime, id)]: _had, ...rest } = book;
  return owner.kind === 'member' && id !== MAIN_SUBSCRIPTION ? { ...rest, [stateKey(runtime, id)]: owner.peer } : rest;
}

/** Without the ones no longer in the settings (removed there). */
export const tidyBook = (book: SignInBook, settings: SubscriptionSettings): SignInBook =>
  Object.fromEntries(Object.entries(book).filter(([key]) => {
    const [runtime, id] = key.split(':') as [string, string];
    return subscriptionsFor(settings, runtime).some((s) => s.id === id);
  }));

/** A member's own subscriptions for one provider, in the order they were added. */
export const memberSubscriptions = (book: SignInBook, settings: SubscriptionSettings, runtime: string, peer: string): Subscription[] =>
  subscriptionsFor(settings, runtime).filter((s) => isMine(book, runtime, s.id, peer));

/** The factory's own ones for one provider (the main one first). */
export const factorySubscriptions = (book: SignInBook, settings: SubscriptionSettings, runtime: string): Subscription[] =>
  subscriptionsFor(settings, runtime).filter((s) => ownerOf(book, runtime, s.id).kind === 'factory');

export const mayAddFor = (book: SignInBook, settings: SubscriptionSettings, runtime: SubscriptionRuntime, peer: string): boolean =>
  memberSubscriptions(book, settings, runtime, peer).length < MEMBER_SUBSCRIPTIONS_MAX;

/** The agents a member signed in to on the factory (FactoryView.you.signIns). One signed out still counts until it's removed. */
export const signInsOf = (book: SignInBook, settings: SubscriptionSettings, peer: string): FactoryAgent[] =>
  (['claude', 'codex'] as const).filter((runtime) => memberSubscriptions(book, settings, runtime, peer).length > 0);

/** What everyone else sees of a member's sign-in: whose agent it is, never the account behind it. */
export const shownAs = (memberName: string, agent: FactoryAgent): string => `${memberName}’s ${agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : 'OpenCode'}`;

/** The subscriptions part of a state, as one member may see it. */
export interface SubscriptionsPart {
  readonly subscriptions: SubscriptionSettings;
  readonly subscriptionState: Readonly<Record<string, SubscriptionState>>;
}

/**
 * What one member's screens get of the factory's subscriptions: their own (names, state) and the
 * factory's own; another member's are left out altogether, names, plans, usage and models.
 */
export function seenByMember(part: SubscriptionsPart, book: SignInBook, peer: string): SubscriptionsPart {
  const keep = (runtime: string, id: string): boolean => {
    const owner = ownerOf(book, runtime, id);
    return owner.kind === 'factory' || owner.peer === peer;
  };
  const subscriptions = Object.fromEntries(
    Object.entries(part.subscriptions).map(([runtime, own]) => {
      if (!own) return [runtime, own];
      const extra = own.extra.filter((s) => keep(runtime, s.id));
      const projects = own.projects && Object.fromEntries(Object.entries(own.projects).filter(([, id]) => keep(runtime, id)));
      const def = own.default && keep(runtime, own.default) ? own.default : undefined;
      return [runtime, { ...own, extra, ...(projects ? { projects } : {}), default: def }];
    }),
  ) as SubscriptionSettings;
  const subscriptionState = Object.fromEntries(Object.entries(part.subscriptionState).filter(([key]) => {
    const [runtime, id] = key.split(':') as [string, string];
    return keep(runtime, id);
  }));
  return { subscriptions, subscriptionState };
}

/** The book on disk (`<dir>/sign-ins.json`, only the Linux user may read it): peer ids by stateKey, never a token. */
export class SignInBookFile {
  private book: SignInBook;
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'sign-ins.json');
    this.book = readBook(this.file);
  }

  get(): SignInBook {
    return this.book;
  }

  set(book: SignInBook): void {
    this.book = book;
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ owners: book }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

function readBook(file: string): SignInBook {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { owners?: unknown };
    const owners = raw.owners && typeof raw.owners === 'object' ? raw.owners : {};
    // One written badly costs only itself: that one is the factory's until an admin sets it again.
    return Object.fromEntries(Object.entries(owners).filter((e) => Owners.safeParse(Object.fromEntries([e])).success)) as SignInBook;
  } catch {
    return {};
  }
}

/** What the factory's sign-ins ask of Subscriptions (core/subscriptions.ts). */
export interface SubscriptionsDesk {
  /** A new one; `open` false: its sign-in isn't opened here (a factory runs it from the member's app: sign-in-flow.ts). */
  readonly add: (runtime: SubscriptionRuntime, name: string, max?: number, open?: boolean) => Promise<string>;
  readonly remove: (runtime: SubscriptionRuntime, id: string) => Promise<void>;
  readonly settings: () => SubscriptionSettings;
}

/** A team of ten with two each, and the factory's own beside them. */
const FACTORY_SUBSCRIPTIONS_MAX = 64;

/** Adding and removing a member's sign-in, and an admin's change of owner, on Subscriptions with the book beside it. */
export class FactorySignIns {
  constructor(
    private readonly subs: SubscriptionsDesk,
    private readonly file: { get(): SignInBook; set(book: SignInBook): void },
  ) {}

  book(): SignInBook {
    return tidyBook(this.file.get(), this.subs.settings());
  }

  settings(): SubscriptionSettings {
    return this.subs.settings();
  }

  /** A new sign-in of the member's own (its folder made, its sign-in started). Its id. */
  async addFor(peer: string, runtime: string, name: string): Promise<string> {
    if (!hasSubscriptions(runtime)) throw new Error('OpenCode has no sign-ins of its own here yet: it runs on the factory’s own setup.');
    if (!mayAddFor(this.book(), this.subs.settings(), runtime, peer)) throw new Error(`You have ${MEMBER_SUBSCRIPTIONS_MAX} sign-ins for this agent on the factory already. Remove one first.`);
    const id = await this.subs.add(runtime, name, FACTORY_SUBSCRIPTIONS_MAX, false);
    this.file.set(withOwner(this.book(), runtime, id, { kind: 'member', peer }));
    return id;
  }

  /** A member removes their own; an admin may remove anyone's. */
  async remove(by: { readonly peer: string; readonly admin: boolean }, runtime: SubscriptionRuntime, id: string): Promise<void> {
    const owner = ownerOf(this.book(), runtime, id);
    const own = owner.kind === 'member' && owner.peer === by.peer;
    if (!own && !by.admin) throw new Error('That sign-in isn’t yours: only its owner or an admin removes it.');
    await this.subs.remove(runtime, id);
    this.file.set(withOwner(this.book(), runtime, id, FACTORY));
  }

  /** An admin sets whose one is: a member's, or the factory's own. */
  setOwner(runtime: SubscriptionRuntime, id: string, owner: SignInOwner): void {
    if (!subscriptionsFor(this.subs.settings(), runtime).some((s) => s.id === id)) throw new Error('That subscription isn’t here any more.');
    if (id === MAIN_SUBSCRIPTION && owner.kind === 'member') throw new Error('The factory’s own sign-in stays the factory’s.');
    this.file.set(withOwner(this.book(), runtime, id, owner));
  }
}
