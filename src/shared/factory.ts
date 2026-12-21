import { z } from 'zod';

/**
 * A factory (BLG-1521): one always-on computer that runs Beluga and that a team works on together.
 * It is its own person in Beluga: every member adds it, and its chats, worktrees, plans, sentinels,
 * queue and files are open to every member unless an item is Claimed or Private.
 *
 * This file is the contract the daemon and both screens share: what a factory is, and what each
 * screen sees of it. Browser-safe: zod only (tests/browser-safe.test.ts).
 *
 * There is no switch for it: `inFactory(state)` says whether this Beluga is in at least one factory,
 * and every factory screen and daemon feature asks it. A Beluga in no factory shows and runs nothing new.
 */

/** A factory's id: its public key (64 hex). */
export const FactoryId = z.string().regex(/^[0-9a-f]{64}$/);
export type FactoryId = z.infer<typeof FactoryId>;

/** A person on the Beluga network: their peer id (base64url of their key's hash, src/net/crypto.ts peerIdFor; hex in older demos). */
export const PeerId = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
export type PeerId = z.infer<typeof PeerId>;

export const ROLES = ['admin', 'member'] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

/** A member of a factory, and what they have running and waiting there now. */
export const Member = z
  .object({
    peerId: PeerId,
    name: z.string().min(1).max(120),
    role: Role,
    online: z.boolean(),
    running: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
  })
  .strict();
export type Member = z.infer<typeof Member>;

/**
 * Who may see and work on an item. `open`: every member sees it and works on it (the default).
 * `claimed`: everyone sees it, only its owner (and whom they let in) works on it; the rest Knock.
 * `private`: only its owner and whom they let in see it.
 */
export const ACCESS = ['open', 'claimed', 'private'] as const;
export const Access = z.enum(ACCESS);
export type Access = z.infer<typeof Access>;

/** What every chat, worktree, plan and sentinel on a factory carries: its owner, its access, and whom they let in. */
export const Owned = z
  .object({
    owner: PeerId,
    access: Access,
    letIn: z.array(PeerId).max(100),
  })
  .strict();
export type Owned = z.infer<typeof Owned>;

/** The kinds of item a factory keeps owners for (a `task` is a board task, by its key: BLG-1569). */
export const ITEM_KINDS = ['chat', 'worktree', 'plan', 'sentinel', 'task'] as const;
export const ItemRef = z
  .object({
    kind: z.enum(ITEM_KINDS),
    id: z.string().min(1).max(200),
  })
  .strict();
export type ItemRef = z.infer<typeof ItemRef>;

export const AGENTS = ['claude', 'codex', 'opencode'] as const;
export const FactoryAgent = z.enum(AGENTS);
export type FactoryAgent = z.infer<typeof FactoryAgent>;

/**
 * What a piece of work runs with: my own sign-in there (`mine`), one of the factory's own runners
 * (its subscription or key), or a local model on the factory.
 */
export const RunsWith = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mine'), agent: FactoryAgent }).strict(),
  z.object({ kind: z.literal('factory'), id: z.string().min(1).max(64) }).strict(),
  z
    .object({
      kind: z.literal('local'),
      endpoint: z.string().url().max(400),
      model: z.string().min(1).max(200),
      agent: FactoryAgent.optional(),
    })
    .strict(),
]);
export type RunsWith = z.infer<typeof RunsWith>;

/** `stuck` and `waiting` (Waiting for you: a parked question) are how an unattended run ended (BLG-1541). */
export const QUEUE_STATES = ['queued', 'running', 'done', 'failed', 'stuck', 'waiting'] as const;
export const QueueState = z.enum(QUEUE_STATES);
export type QueueState = z.infer<typeof QueueState>;

/** One piece of work in the factory's queue. `position` counts from 1 among the queued; `at` is when it was asked (ms). */
export const QueueItem = z
  .object({
    id: z.string().min(1).max(64),
    what: z.string().min(1).max(400),
    owner: PeerId,
    runsWith: RunsWith,
    state: QueueState,
    position: z.number().int().nonnegative(),
    at: z.number().int().nonnegative(),
    /** Why it ended as it did (stuck, failed, waiting for you), in plain words. */
    why: z.string().max(400).optional(),
    /** It runs unattended (BLG-1541). */
    unattended: z.boolean().optional(),
    /** Its draft pull request, when an unattended run opened one. */
    pr: z.string().url().max(400).optional(),
  })
  .strict();
export type QueueItem = z.infer<typeof QueueItem>;

/** How an unattended item ended (BLG-1541): what `factory.item.ending` answers, and what an agent reads. */
export const NIGHT_ENDS = ['done', 'stuck', 'waiting', 'failed'] as const;
export const ItemEnding = z
  .object({
    state: z.enum(NIGHT_ENDS),
    why: z.string().max(400).optional(),
    at: z.number(),
    /** Questions it parked, as asked. */
    questions: z.array(z.string().max(400)).max(20).catch([]),
    /** What was refused and noted. */
    refused: z.array(z.object({ tool: z.string().max(80), why: z.string().max(400), at: z.number() }).strict()).max(20).catch([]),
    /** Its NOTES.md when it ended (what it did, what it assumed, what is left). */
    notes: z.string().max(4000).optional(),
    pr: z.string().url().max(400).optional(),
    commit: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
  })
  .strict();
export type ItemEnding = z.infer<typeof ItemEnding>;

/** Take Over (BLG-1541): what it did with the conversation. */
export const TakeOverResult = z.object({ mode: z.enum(['resume', 'fork']), runsWith: RunsWith }).strict();
export type TakeOverResult = z.infer<typeof TakeOverResult>;

/** How a factory looks after itself (BLG-1542, admins): cleanup, backups, disk and updates. */
export const Upkeep = z
  .object({
    /** Finished items are archived after this many days (their worktrees removed when nothing would be lost). */
    cleanupDays: z.number().int().min(1).max(365),
    /** Where the daily backup goes (a folder on the factory); unset: no daily backup. */
    backupFolder: z.string().trim().min(1).max(400).optional(),
    /** New work waits below this much free disk. */
    minFreeGb: z.number().min(1).max(10_000),
    /** Update Beluga by itself, when nothing runs. */
    autoUpdate: z.boolean(),
    /** A daily limit per member on the factory's own API keys, in the provider's currency (BLG-1574); unset: none. Subscriptions aren't counted. */
    spendPerDay: z.number().min(0.01).max(100_000).optional(),
  })
  .strict();
export type Upkeep = z.infer<typeof Upkeep>;
export const UPKEEP_DEFAULTS: Upkeep = { cleanupDays: 14, minFreeGb: 5, autoUpdate: false };

/** The factory's health in one line (BLG-1542). */
export const Health = z.object({ level: z.enum(['ok', 'warn', 'bad']), line: z.string().max(400), at: z.number() }).strict();
export type Health = z.infer<typeof Health>;

/** Tools Beluga installs on a factory, by id only (BLG-1557, factory/install.ts). */
export const FACTORY_TOOLS = ['git', 'gh', 'node', 'python', 'docker', 'sshd', 'claude', 'codex', 'opencode'] as const;
export const FactoryTool = z.enum(FACTORY_TOOLS);
export type FactoryTool = z.infer<typeof FactoryTool>;

/** A factory's Set Up checklist (BLG-1557): each line's state in plain words; names of variables, never values. */
export const SetupChecklist = z
  .object({
    lines: z.array(z.object({ id: z.enum(['tools', 'signIns', 'models', 'projects', 'slack']), state: z.enum(['ok', 'missing', 'unknown']), words: z.string().max(400) }).strict()).max(10),
    tools: z.array(z.object({ id: FactoryTool, label: z.string().max(80), there: z.boolean() }).strict()).max(20),
    projects: z.array(z.object({ id: z.string().max(200), name: z.string().max(200), variables: z.array(z.string().max(200)).max(500) }).strict()).max(200),
    /** Projects being added (cloned and made ready). */
    adding: z.array(z.object({ id: z.string().max(64), origin: z.string().max(500), state: z.string().max(40), words: z.string().max(600) }).strict()).max(20),
    /** What admins changed here, newest last: who, and what (names only). */
    history: z.array(z.object({ at: z.number(), by: z.string().max(200), what: z.string().max(300) }).strict()).max(200),
  })
  .strict();
export type SetupChecklist = z.infer<typeof SetupChecklist>;

/** How much the factory runs at once: in all, and per member. */
export const QueueLimits = z
  .object({
    running: z.number().int().min(1).max(64),
    perMember: z.number().int().min(1).max(64),
    /**
     * How `running` is meant (BLG-1567): `auto` the factory finds it (running is where it is now),
     * `pinned` always that many, `ceiling` Auto never passes it. Left out: auto. `perMember` at 64: no
     * per-member ceiling.
     */
    mode: z.enum(['auto', 'pinned', 'ceiling']).optional(),
  })
  .strict();
export type QueueLimits = z.infer<typeof QueueLimits>;

/** A factory's own way to run work: a sign-in or key of its own, or a local model on it. Never a token. */
export const Runner = z.discriminatedUnion('kind', [
  z
    .object({
      id: z.string().min(1).max(64),
      kind: z.literal('subscription'),
      agent: FactoryAgent,
      label: z.string().min(1).max(120),
      /** As its provider's CLI last said; unset: not asked yet. */
      signedIn: z.boolean().optional(),
      /** Its account, masked ("k•••@example.com"): admins only. */
      account: z.string().max(80).optional(),
    })
    .strict(),
  z.object({ id: z.string().min(1).max(64), kind: z.literal('key'), agent: FactoryAgent, label: z.string().min(1).max(120) }).strict(),
  z.object({ id: z.string().min(1).max(64), kind: z.literal('local'), endpoint: z.string().url().max(400), model: z.string().min(1).max(200), label: z.string().min(1).max(120) }).strict(),
  // The factory's own GitHub sign-in (BLG-1568): for clones and for work whose owner has none there.
  z.object({ id: z.literal('github'), kind: z.literal('github'), label: z.string().min(1).max(120) }).strict(),
]);
export type Runner = z.infer<typeof Runner>;

/** What an admin adds as a runner: a sign-in to start, a key (kept on the factory, never shown again), or a local model. */
export const RunnerAdd = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('subscription'), agent: FactoryAgent }).strict(),
  z.object({ kind: z.literal('key'), agent: FactoryAgent, key: z.string().trim().min(8).max(400) }).strict(),
  z.object({ kind: z.literal('local'), endpoint: z.string().url().max(400), model: z.string().min(1).max(200) }).strict(),
  // The factory's own GitHub sign-in: gh's device sign-in, its link and code to the admin's app (BLG-1568).
  z.object({ kind: z.literal('github') }).strict(),
]);
export type RunnerAdd = z.infer<typeof RunnerAdd>;

/** How a factory task done on a member's Mac stands there (BLG-1537). */
export const TASK_LINK_STATES = ['in_progress', 'in_review', 'done'] as const;

/** A board task on a factory's plan that a member may claim (unclaimed: nobody has it yet). */
export const ClaimableTask = z
  .object({
    key: z.string().min(1).max(40),
    title: z.string().min(1).max(200),
    claimedBy: PeerId.optional(),
    /** Done on a member's own computer (BLG-1537): where ("Kayra’s MacBook"), and how it stands there. */
    on: z.string().max(80).optional(),
    state: z.enum(TASK_LINK_STATES).optional(),
  })
  .strict();
export type ClaimableTask = z.infer<typeof ClaimableTask>;

/** A chat, worktree, plan or sentinel on a factory, as members see it (private ones only to whom may see them). */
export const FactoryItem = z
  .object({
    item: ItemRef,
    title: z.string().min(1).max(200),
    project: z.string().min(1).max(200).optional(),
    owned: Owned,
    /** Running now (a chat's or worktree's agent, a sentinel's run). */
    running: z.boolean(),
    /** A plan's tasks a member may claim. */
    tasks: z.array(ClaimableTask).optional(),
    /** It runs unattended (BLG-1541). */
    unattended: z.boolean().optional(),
    /** An unattended run opens a draft pull request when it ends. */
    draftPr: z.boolean().optional(),
    /** How its last unattended run ended, until someone takes it over (BLG-1541). */
    ended: z.object({ state: z.enum(['done', 'stuck', 'waiting', 'failed']), why: z.string().max(400).optional(), pr: z.string().url().max(400).optional() }).strict().optional(),
  })
  .strict();
export type FactoryItem = z.infer<typeof FactoryItem>;

/** Someone who asked to join, waiting for an admin. */
export const JoinRequest = z
  .object({
    peerId: PeerId,
    name: z.string().min(1).max(120),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type JoinRequest = z.infer<typeof JoinRequest>;

/** A member asking the owner of a claimed or private item to let them in. */
export const Knock = z
  .object({
    item: ItemRef,
    from: PeerId,
    at: z.number().int().nonnegative(),
  })
  .strict();
export type Knock = z.infer<typeof Knock>;

/** Something in a member's item that waits for them while they're away (admins see it). */
export const Waiting = z
  .object({
    item: ItemRef,
    /** What waits: the question or approval in words. */
    title: z.string().min(1).max(300),
    /** The item's own title. */
    in: z.string().min(1).max(200),
    owner: PeerId,
  })
  .strict();
export type Waiting = z.infer<typeof Waiting>;

/** A run of a factory sentinel you hear of (BLG-1539: yours, followed, or For the Team): its result. */
export const FactoryNews = z
  .object({
    id: z.string().min(1).max(120),
    sentinel: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    body: z.string().max(1000),
    ok: z.boolean(),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type FactoryNews = z.infer<typeof FactoryNews>;

/**
 * Your work the factory ran while you were away (BLG-1617, factory/pick-up.ts): Ready to pick up on
 * your computer and phone. `at`: when it was marked; `running`: its agent is at work there now.
 */
export const PickUp = z
  .object({
    item: ItemRef,
    title: z.string().min(1).max(200),
    project: z.string().min(1).max(200).optional(),
    at: z.number().int().nonnegative(),
    /** When its agent last wrote in it there. */
    finished: z.number().int().nonnegative().optional(),
    running: z.boolean(),
  })
  .strict();
export type PickUp = z.infer<typeof PickUp>;

/** A pick-up's card id on your computer (Not Now dismisses it there). */
export const pickUpNeedId = (factory: string, p: Pick<PickUp, 'item' | 'at'>): string => `factory-pickup:${factory.slice(0, 16)}:${p.item.id}:${p.at}`;

/** The 12-character code an invite also gives (letters and digits a person can read out). */
export const INVITE_CODE_RE = /^[A-Z2-9]{12}$/;
/**
 * An invite link: beluga://factory#<factory key>.<token>, and the factory's relay (`?r=`, URL-encoded)
 * when it has one (BLG-1570), or its tailnet door (`?t=name:port`) while it is locked (BLG-1582).
 */
export const INVITE_LINK_RE = /^beluga:\/\/factory#([0-9a-f]{64})\.([A-Za-z0-9_-]{16,128})(?:\?r=([A-Za-z0-9%._~-]{1,600}))?(?:[?&]t=([A-Za-z0-9.-]{1,253}:\d{1,5}))?$/;

export const Invite = z
  .object({
    link: z.string().regex(INVITE_LINK_RE),
    code: z.string().regex(INVITE_CODE_RE),
    expires: z.number().int().nonnegative(),
  })
  .strict();
export type Invite = z.infer<typeof Invite>;

/** A link or a code as a person pasted or typed it: the code without spaces or dashes, upper case. */
export function normalizeJoin(typed: string): { readonly link: string } | { readonly code: string } | undefined {
  const text = typed.trim();
  if (INVITE_LINK_RE.test(text)) return { link: text };
  const code = text.replace(/[\s-]/g, '').toUpperCase();
  return INVITE_CODE_RE.test(code) ? { code } : undefined;
}

/** A locked factory's invite (BLG-1583): the tailnet it needs this computer on, before Join; undefined: an ordinary invite. */
export function joinTailnet(typed: string): string | undefined {
  const host = INVITE_LINK_RE.exec(typed.trim())?.[4]?.replace(/:\d+$/, '');
  if (!host) return undefined;
  const parts = host.split('.');
  return parts.length > 2 ? parts.slice(1).join('.') : host;
}

/** What the Join sheet says before Join, for a locked factory's invite. */
export const joinTailnetLine = (tailnet: string): string => `This factory is locked to your company’s Tailscale (${tailnet}). Turn Tailscale on here and log in with your company account before you join.`;

/** Where a Slack mention of you runs: your own computers, a factory, or ask each time. */
export const RunMentionsOn = z.union([z.literal('mine'), z.literal('ask'), z.object({ factory: FactoryId }).strict()]);
export type RunMentionsOn = z.infer<typeof RunMentionsOn>;

export const FACTORY_KINDS = ['linux', 'mac', 'windows'] as const;

/**
 * The device lock as every member sees it (BLG-1581): read-only. It is set only at the device by
 * its administrator; no method changes it. `closed`: its lock file can't be read, nobody gets in.
 */
export const FactoryLock = z
  .object({
    state: z.enum(['none', 'locked', 'closed']),
    require: z.literal('tailscale').optional(),
    domains: z.array(z.string().min(1).max(253)).max(20).optional(),
    tailnet: z.string().max(120).optional(),
    since: z.number().int().nonnegative().optional(),
    /** Something the administrator should fix (a file Beluga ignores, a missing file, Tailscale down). */
    problem: z.string().max(400).optional(),
    /** Where members dial while locked: its Tailscale name and port (BLG-1582). */
    address: z.string().max(300).optional(),
    /** Tailscale on the factory, while locked: down means nobody gets in. */
    tailscale: z.enum(['up', 'down']).optional(),
  })
  .strict();
export type FactoryLock = z.infer<typeof FactoryLock>;

/**
 * The lock in one line, as every screen says it (the Mac's page, the phone): read-only, never a
 * control. Undefined: not locked. `date`: how a day is written on this screen.
 */
export function lockLine(lock: FactoryLock | undefined, date: (ms: number) => string = (ms) => new Date(ms).toISOString().slice(0, 10)): string | undefined {
  if (!lock || lock.state === 'none') return undefined;
  if (lock.state === 'closed') return 'Locked shut: the lock on the device can’t be read. Only its administrator can fix it, at the device.';
  const who = (lock.domains ?? []).join(', ') || 'the company';
  return `Only through ${who}’s Tailscale.${lock.since !== undefined ? ` Set on the device on ${date(lock.since)}.` : ''} To change it, use the device itself.`;
}

/** Any method about the lock: none exists, and none may ever be callable by anyone (BLG-1581). */
export const isLockMethod = (method: string): boolean => /^factory\.(?:lock|unlock)(?:\.|$|[A-Z])/.test(method);
export const LOCK_REFUSED = 'The factory’s lock is set only at the device itself, by its administrator (`sudo beluga factory lock`). Nothing in Beluga can change it.';

/** A factory as one member's screens see it. `requests` is only filled for admins. */
export const FactoryView = z
  .object({
    id: FactoryId,
    name: z.string().min(1).max(80),
    /** What kind of computer, as it says (e.g. "Ubuntu 24.04"). */
    kind: z.string().min(1).max(80),
    icon: z.string().min(1).max(40),
    online: z.boolean(),
    version: z.string().max(40),
    you: z
      .object({
        /** Your own peer id there (BLG-1528: Mine, and whose an item is); an older daemon leaves it out. */
        peerId: PeerId.optional(),
        role: Role,
        /** Your own sign-ins there (agents you signed in to on the factory). */
        signIns: z.array(FactoryAgent),
      })
      .strict(),
    members: z.array(Member),
    /** Its chats, worktrees, plans and sentinels you may see. */
    items: z.array(FactoryItem),
    requests: z.array(JoinRequest),
    knocks: z.array(Knock),
    /** Admins (BLG-1569): questions and approvals in a member's item while that member has been away 15 minutes. */
    waiting: z.array(Waiting).optional(),
    /** Your work it ran while you were away (BLG-1617): Ready to pick up. */
    pickUp: z.array(PickUp).max(50).optional(),
    /** Results of the factory's sentinels you hear of (BLG-1539), newest first. */
    news: z.array(FactoryNews).max(50).optional(),
    runners: z.array(Runner),
    queue: z.array(QueueItem),
    limits: QueueLimits,
    /** Load per core now (0 = idle, 1 = every core busy). */
    load: z.number().nonnegative(),
    slack: z.object({ connected: z.boolean(), team: z.string().max(120).optional() }).strict(),
    /** Its health in one line (BLG-1542); left out: not checked yet. */
    health: Health.optional(),
    /** How it looks after itself: admins only. */
    upkeep: Upkeep.optional(),
    /** Admins (BLG-1561): the sealed mail waiting there for members, one total for all (never per member). */
    mail: z.object({ items: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() }).strict().optional(),
    /** Its relay's address on the friends network (BLG-1562): members link to each other through it when they can't directly. */
    relay: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /**
     * Its mailbox for members' outside friends (BLG-1565): the admins' switch, the drop's address,
     * your own switch and your box's use (only yours), and how isolated the drop runs here.
     */
    drop: z
      .object({
        on: z.boolean(),
        address: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        mine: z.boolean(),
        use: z.object({ items: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() }).strict().optional(),
        isolation: z.enum(['systemd', 'process']),
        /** Forced off now whatever the switch says (the device lock, BLG-1582): the plain line. */
        held: z.string().max(300).optional(),
      })
      .strict()
      .optional(),
    /** The device lock (BLG-1581), read-only; left out: an older factory. */
    lock: FactoryLock.optional(),
  })
  .strict();
export type FactoryView = z.infer<typeof FactoryView>;

/** What a screen's state carries about factories; left out (an older daemon, no factory): none. */
export interface FactoryState {
  readonly factories?: readonly FactoryView[];
}

/** Whether this Beluga is in at least one factory: the one check every factory screen and feature asks. */
export const inFactory = (state: FactoryState | undefined): boolean => (state?.factories?.length ?? 0) > 0;

/** The factory's members' roles you may change: only an admin, and never the last admin's own. */
export function mayChangeRole(view: Pick<FactoryView, 'you' | 'members'>, target: string, to: Role): boolean {
  if (view.you.role !== 'admin') return false;
  const admins = view.members.filter((m) => m.role === 'admin');
  const lastAdmin = admins.length === 1 && admins[0]!.peerId === target;
  return !(lastAdmin && to !== 'admin');
}

/** An item's owner, access and whom they let in, as the checks read it. */
export interface OwnedLike {
  readonly owner: string;
  readonly access: Access;
  readonly letIn: readonly string[];
}

/** May `peer` see an item (private: only its owner and whom they let in). */
export const maySee = (item: OwnedLike, peer: string): boolean => item.access !== 'private' || item.owner === peer || item.letIn.includes(peer);

/** May `peer` work on an item (claimed or private: only its owner and whom they let in; the rest Knock). */
export const mayWork = (item: OwnedLike, peer: string): boolean => item.access === 'open' || item.owner === peer || item.letIn.includes(peer);

/** A factory task done on a member's Mac (BLG-1537): its state there, its pull request, and where. */
export const TaskReport = z
  .object({
    state: z.enum(TASK_LINK_STATES),
    pr: z.string().url().max(400).optional(),
    place: z.string().trim().min(1).max(80),
  })
  .strict();
export type TaskReport = z.infer<typeof TaskReport>;

/** The plain answer every factory action gives until it is built (the demo answers for real). */
export const FACTORY_NOT_READY = 'Factories aren’t ready in this version of Beluga yet.';
