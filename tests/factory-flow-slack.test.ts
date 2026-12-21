import { describe, expect, it } from 'vitest';
import type { FactorySlackHere } from '../src/core/slack/factory-mentions.js';
import { MOVE_ACTION } from '../src/core/slack/move.js';
import type { FriendFrame, MentionRef } from '../src/core/slack/protocol.js';
import { LINK, STARTED, TOOK, WAIT } from '../src/core/slack/roster.js';
import { type SlackDeps, type SlackNet, SlackService } from '../src/core/slack/service.js';
import type { SocketLike } from '../src/core/slack/socket.js';
import { type FetchLike, SlackWeb } from '../src/core/slack/web.js';
import { whereMention } from '../src/core/slack/where.js';

/** Slack mentions that run on a factory (BLG-1540): where.ts, and a mention's way through a stood-in Slack. */

const BUILD_BOX = { id: 'f-build-box', name: 'build-box', usedAt: 50 };
const MAC_ON = { address: 'mac', name: 'Mia’s MacBook', on: true };
const MAC_OFF = { ...MAC_ON, on: false };

describe('where a mention runs', () => {
  it('takes a place at the start of the mention over the setting, and takes the words out of the ask', () => {
    expect(whereMention({ ask: 'on build-box: fix the login in beluga', setting: 'mine', computers: [MAC_ON], factories: [BUILD_BOX] })).toEqual({ place: { to: 'factory', factory: BUILD_BOX }, ask: 'fix the login in beluga', by: 'words' });
    expect(whereMention({ ask: 'on my Mac fix the login', setting: { factory: BUILD_BOX.id }, computers: [MAC_ON], factories: [BUILD_BOX] })).toEqual({ place: { to: 'mine' }, ask: 'fix the login', by: 'words' });
    expect(whereMention({ ask: 'on the factory, run the tests', setting: 'mine', computers: [MAC_ON], factories: [{ id: 'old', name: 'old-box', usedAt: 1 }, BUILD_BOX] }).place).toEqual({ to: 'factory', factory: BUILD_BOX });
  });

  it('chooses nothing from a factory named later in the sentence', () => {
    const w = whereMention({ ask: 'look at the crash on build-box', setting: 'mine', computers: [MAC_ON], factories: [BUILD_BOX] });
    expect(w).toEqual({ place: { to: 'mine' }, ask: 'look at the crash on build-box', by: 'setting' });
    // A name inside a longer word isn't one either.
    expect(whereMention({ ask: 'on build-boxes, look', setting: 'mine', computers: [MAC_ON], factories: [BUILD_BOX] }).by).toBe('setting');
  });

  it('sends a member’s mention to the factory when none of their computers is on', () => {
    expect(whereMention({ ask: 'fix it', setting: 'mine', computers: [MAC_OFF], factories: [BUILD_BOX] })).toEqual({ place: { to: 'factory', factory: BUILD_BOX }, ask: 'fix it', by: 'off' });
    // Not a member of one: it waits for their computers, as before.
    expect(whereMention({ ask: 'fix it', setting: 'mine', computers: [MAC_OFF], factories: [] }).place).toEqual({ to: 'wait' });
    // "on my Mac" while it's off: wait for it, offering the factory.
    expect(whereMention({ ask: 'on my Mac fix it', setting: 'mine', computers: [MAC_OFF], factories: [BUILD_BOX] }).place).toEqual({ to: 'wait', offer: BUILD_BOX });
  });

  it('follows the thread, then the setting, and asks when told to', () => {
    expect(whereMention({ ask: 'and the logout', setting: 'mine', computers: [MAC_ON], factories: [BUILD_BOX], thread: { factory: BUILD_BOX.id } }).place).toEqual({ to: 'factory', factory: BUILD_BOX });
    expect(whereMention({ ask: 'fix it', setting: { factory: BUILD_BOX.id }, computers: [MAC_ON], factories: [BUILD_BOX] }).by).toBe('setting');
    expect(whereMention({ ask: 'fix it', setting: 'ask', computers: [MAC_ON], factories: [BUILD_BOX] }).place).toEqual({ to: 'ask', factory: BUILD_BOX });
    expect(whereMention({ ask: 'here, fix it', setting: { factory: BUILD_BOX.id }, computers: [MAC_ON], factories: [BUILD_BOX] })).toMatchObject({ place: { to: 'mine' }, ask: 'fix it' });
  });
});

// ---- a stood-in Slack: messages are kept per channel, and chat.update changes them.

type Msg = Record<string, unknown>;
interface Posted {
  readonly method: string;
  readonly args: Record<string, unknown>;
}

function standInSlack() {
  const posted: Posted[] = [];
  const messages = new Map<string, Msg[]>();
  let n = 100;
  const add = (channel: string, msg: Msg): void => void messages.set(channel, [...(messages.get(channel) ?? []), msg]);
  const answer = (method: string, a: Record<string, unknown>): unknown => {
    const channel = String(a['channel']);
    switch (method) {
      case 'auth.test':
        return { ok: true, team_id: 'T1', team: 'Acme', user_id: 'UBOT' };
      case 'apps.connections.open':
        return { ok: true, url: 'wss://example.test/link' };
      case 'conversations.open':
        return { ok: true, channel: { id: `D${String(a['users'])}` } };
      case 'users.info':
        return { ok: true, user: { id: a['user'], name: String(a['user']).toLowerCase(), real_name: a['user'] === 'UMIA' ? 'Mia' : 'Bob' } };
      case 'conversations.info':
        return { ok: true, channel: { id: channel, name: 'bugs' } };
      case 'chat.getPermalink':
        return { ok: true, permalink: 'https://acme.slack.com/x' };
      case 'conversations.replies':
        return { ok: true, messages: (messages.get(channel) ?? []).filter((m) => m['ts'] === a['ts'] || m['thread_ts'] === a['ts']) };
      case 'conversations.history':
        return { ok: true, messages: [...(messages.get(channel) ?? [])].reverse() };
      case 'chat.postMessage': {
        const msg = { ts: `${n++}.0`, user: 'UBOT', bot_id: 'B1', text: a['text'], ...(a['thread_ts'] ? { thread_ts: a['thread_ts'] } : {}), ...(a['metadata'] ? { metadata: a['metadata'] } : {}), ...(a['blocks'] ? { blocks: a['blocks'] } : {}) };
        add(channel, msg);
        return { ok: true, ts: msg.ts, channel };
      }
      case 'chat.update': {
        messages.set(
          channel,
          (messages.get(channel) ?? []).map((m) => (m['ts'] === a['ts'] ? { ...m, text: a['text'], ...(a['metadata'] ? { metadata: a['metadata'] } : {}), ...(a['blocks'] ? { blocks: a['blocks'] } : {}) } : m)),
        );
        return { ok: true };
      }
      case 'chat.postEphemeral':
      case 'reactions.add':
      case 'reactions.remove':
        return { ok: true };
      default:
        return { ok: false, error: 'unknown_method' };
    }
  };
  const fetch: FetchLike = async (url, init) => {
    const method = url.split('/').pop()!;
    const raw = init.headers['content-type']?.startsWith('application/json') ? (JSON.parse(init.body) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(init.body));
    // The form encoding sends objects as JSON text.
    const args = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' && /^[[{]/.test(v) ? (JSON.parse(v) as unknown) : v]));
    posted.push({ method, args });
    return { status: 200, headers: { get: () => null }, json: async () => answer(method, args) };
  };
  return { fetch, posted, messages, add, of: (method: string) => posted.filter((p) => p.method === method) };
}

const quietSocket = (): SocketLike => ({ on: () => undefined, send: () => undefined, close: () => undefined }) as unknown as SocketLike;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

const APP = { team: 'T1', teamName: 'Acme', botUser: 'UBOT', botToken: 'xoxb-1111111111-abc', appToken: 'xapp-1-A1-2222222222-def' };
const MIA = 'peer-mia-00000001';
const BOB = 'peer-bob-00000001';
const NOW = 20_000;

function netFor(peerId: string, friends: Record<string, (frame: FriendFrame) => void> = {}): SlackNet {
  return {
    peerId,
    address: `${peerId}-addr`,
    myName: () => peerId,
    isFriend: (p) => p in friends,
    friendName: () => undefined,
    send: (p, frame) => (friends[p] ? (friends[p]!(frame), true) : false),
    sendOwn: () => 0,
    invite: async () => 'beluga://add#x',
    accept: async () => 'x',
    removeFriend: () => undefined,
    pick: () => `${peerId}-addr`,
  };
}

function bot(slack: ReturnType<typeof standInSlack>, net: SlackNet, more: Partial<SlackDeps>): SlackService {
  const s = new SlackService({
    dispatch: () => undefined,
    file: null,
    net: () => net,
    projects: () => ['beluga'],
    start: async () => undefined,
    follow: () => true,
    chatLink: (chat) => `beluga://chat/${net.peerId}/${chat}`,
    computer: () => 'Mia’s MacBook',
    kind: () => 'desktop',
    web: (token) => new SlackWeb(token, { fetch: slack.fetch }),
    connect: () => quietSocket(),
    mailboxMs: 3_600_000,
    now: () => NOW,
    later: (fn) => fn(),
    log: () => undefined,
    ...more,
  });
  return s;
}

/** The factory build-box (members: Mia), with the team's app of its own, and Mia's Beluga that hands mentions to it. */
function team(opts: { mia?: Partial<SlackDeps>; miaReachable?: boolean } = {}) {
  const slack = standInSlack();
  // Who is linked to which Beluga, kept in Slack (roster.ts).
  slack.add('DUMIA', { ts: '1.0', user: 'UBOT', bot_id: 'B1', text: 'Connected', metadata: { event_type: LINK, event_payload: { peer: MIA } } });
  slack.add('DUBOB', { ts: '1.0', user: 'UBOT', bot_id: 'B1', text: 'Connected', metadata: { event_type: LINK, event_payload: { peer: BOB } } });
  const factoryChats: Array<{ owner: string; brief: string; ask: string }> = [];
  const factoryFollows: Array<{ chat: string; text: string }> = [];
  const miaChats: string[] = [];
  const here: FactorySlackHere = {
    id: BUILD_BOX.id,
    name: () => 'build-box',
    member: (peer) => (peer === MIA ? { id: MIA, name: 'Mia' } : undefined),
    start: async (owner, brief, ask) => (factoryChats.push({ owner: owner.id, brief, ask }), `ws:f${factoryChats.length}`),
    queue: () => 3,
  };
  let miaBot: SlackService | undefined;
  const friends: Record<string, (frame: FriendFrame) => void> = opts.miaReachable ? { [MIA]: (frame) => miaBot!.heardFriend('peer-factory-0001', frame) } : {};
  const factory = bot(slack, netFor('peer-factory-0001', friends), { factoryHere: here, computer: () => 'build-box', kind: () => 'server', follow: (chat, text) => (factoryFollows.push({ chat, text }), true) });
  factory.heardOwn('self', 'slack.keys', { at: 1, app: APP, me: null });
  miaBot = bot(slack, netFor(MIA), {
    chat: async (brief) => (miaChats.push(brief), `ws:m${miaChats.length}`),
    factories: () => [BUILD_BOX],
    computers: () => [MAC_ON],
    handOff: async (_fid, m) => void (await factory.factoryTake(m, MIA)),
    ...opts.mia,
  });
  miaBot.heardOwn('self', 'slack.keys', { at: 1, app: APP, me: { user: 'UMIA', name: 'Mia' } });
  return { slack, factory, mia: miaBot, factoryChats, factoryFollows, miaChats };
}

const ref = (ts: string, user = 'UMIA', thread?: string): MentionRef => ({ team: 'T1', channel: 'C1', ts, ...(thread ? { thread } : {}), user });
const event = (user: string, text: string, ts: string, thread?: string): unknown => ({ type: 'event_callback', team_id: 'T1', event_id: `Ev${ts}`, event: { type: 'app_mention', user, text, ts, channel: 'C1', ...(thread ? { thread_ts: thread } : {}) } });
const startedReplies = (slack: ReturnType<typeof standInSlack>): Msg[] => (slack.messages.get('C1') ?? []).filter((m) => (m['metadata'] as { event_type?: string } | undefined)?.event_type === STARTED);
const buttonsOf = (m: Msg | undefined): Array<{ text: { text: string }; value: string; action_id: string }> => ((m?.['blocks'] as Array<{ type: string; elements?: unknown[] }> | undefined) ?? []).filter((b) => b.type === 'actions').flatMap((b) => b.elements as never[]);

describe('a mention on the factory, with Slack stood in', () => {
  it('starts a mention that begins with on build-box on the factory, owned by its author, and keeps the thread there', async () => {
    const { slack, mia, factory, factoryChats, factoryFollows, miaChats } = team();
    slack.add('C1', { ts: '10.0', user: 'UMIA', text: '<@UBOT> on build-box fix the login in beluga' });
    mia.heardFriend('peer-listener-01', { k: 'mention', m: ref('10.0') });
    await flush();
    // The factory's chat is Mia's (her default Runs With there follows from that), and its ask has no place words.
    expect(factoryChats).toHaveLength(1);
    expect(factoryChats[0]).toMatchObject({ owner: MIA, ask: 'fix the login in beluga' });
    expect(factoryChats[0]!.brief).toContain('Mia asked you in Slack (#bugs): fix the login in beluga');
    expect(miaChats).toEqual([]);
    // The reply says where it runs, with no button: work on the factory comes back with Continue Here.
    const [reply] = startedReplies(slack);
    expect(String(reply?.['text'])).toContain('On it for Mia, on build-box (3rd in the queue)');
    expect(buttonsOf(reply)).toEqual([]);

    // A later mention in that thread, heard by the factory while Mia's Beluga is away, reaches the same chat.
    slack.add('C1', { ts: '12.0', thread_ts: '10.0', user: 'UMIA', text: '<@UBOT> and the logout too' });
    factory.onEvent(event('UMIA', '<@UBOT> and the logout too', '12.0', '10.0'));
    await flush();
    expect(factoryFollows.map((f) => f.chat)).toEqual(['ws:f1']);
    expect(factoryChats).toHaveLength(1);
    // Her mailbox copy is marked taken: her Beluga won't start it when it's back.
    expect((slack.messages.get('DUMIA') ?? []).some((m) => (m['metadata'] as { event_type?: string } | undefined)?.event_type === TOOK)).toBe(true);
  });

  it('runs a member’s mention on the factory when none of their computers is on', async () => {
    const { slack, factory, factoryChats } = team();
    slack.add('C1', { ts: '10.0', user: 'UMIA', text: '<@UBOT> fix the login' });
    factory.onEvent(event('UMIA', '<@UBOT> fix the login', '10.0'));
    await flush();
    expect(factoryChats).toEqual([expect.objectContaining({ owner: MIA, ask: 'fix the login' })]);
    // Heard again (Slack's retry, the mailbox): it starts once.
    factory.onEvent({ ...(event('UMIA', '<@UBOT> fix the login', '10.0') as object), event_id: 'EvOther' });
    await factory.factoryTake(ref('10.0'), MIA);
    await flush();
    expect(factoryChats).toHaveLength(1);
    expect(startedReplies(slack)).toHaveLength(1);
  });
});

describe('a mention the factory leaves alone', () => {
  it('waits for the Mac when it says on my Mac while every Mac is off, and offers the factory', async () => {
    const { slack, factory, factoryChats } = team();
    slack.add('C1', { ts: '10.0', user: 'UMIA', text: '<@UBOT> on my Mac fix the login' });
    factory.onEvent(event('UMIA', '<@UBOT> on my Mac fix the login', '10.0'));
    await flush();
    expect(factoryChats).toEqual([]);
    // It waits in her mailbox, not taken.
    const dm = slack.messages.get('DUMIA') ?? [];
    expect(dm.some((m) => (m['metadata'] as { event_type?: string } | undefined)?.event_type === WAIT)).toBe(true);
    expect(dm.some((m) => (m['metadata'] as { event_type?: string } | undefined)?.event_type === TOOK)).toBe(false);
    // Only she sees the offer, with a button that runs it on build-box.
    const offer = slack.of('chat.postEphemeral').pop();
    expect(offer?.args['user']).toBe('UMIA');
    expect(String(offer?.args['text'])).toContain('waits for them');
    const button = buttonsOf({ blocks: offer?.args['blocks'] })[0];
    expect(button?.text.text).toBe('Run on build-box');
    // Her click runs it there.
    factory.onAction({ type: 'block_actions', team: { id: 'T1' }, user: { id: 'UMIA' }, channel: { id: 'C1' }, container: { message_ts: '99.0', is_ephemeral: true }, actions: [{ action_id: button!.action_id, value: button!.value }] });
    await flush();
    expect(factoryChats).toEqual([expect.objectContaining({ owner: MIA, ask: 'fix the login' })]);
    expect(startedReplies(slack)).toHaveLength(1);
  });

  it('refuses a link record that points another Slack account at a member it already knows', async () => {
    const { slack, factory, factoryChats } = team();
    slack.add('C1', { ts: '10.0', user: 'UMIA', text: '<@UBOT> on build-box fix the login' });
    // Mia's own Beluga handed a mention over: the factory now knows her Slack account.
    await expect(factory.factoryTake(ref('10.0'), MIA)).resolves.toBe('started');
    // Bob writes a link record that says his Slack account is Mia's Beluga.
    slack.add('DUBOB', { ts: '2.0', user: 'UBOT', bot_id: 'B1', text: 'Connected', metadata: { event_type: LINK, event_payload: { peer: MIA } } });
    slack.add('C1', { ts: '11.0', user: 'UBOB', text: '<@UBOT> delete the logs' });
    factory.onEvent(event('UBOB', '<@UBOT> delete the logs', '11.0'));
    await flush();
    expect(factoryChats).toHaveLength(1);
  });

  it('starts nothing for someone who isn’t a member, and tells only them how to join', async () => {
    const { slack, factory, factoryChats } = team();
    slack.add('C1', { ts: '10.0', user: 'UBOB', text: '<@UBOT> on build-box delete the logs' });
    // Bob's Beluga hands it over: the factory checks who he is.
    await expect(factory.factoryTake(ref('10.0', 'UBOB'), BOB)).resolves.toBe('not-member');
    // A member can't hand over someone else's mention as theirs either.
    await expect(factory.factoryTake(ref('10.0', 'UBOB'), MIA)).resolves.toBe('not-member');
    // Heard here while his Beluga is away: it waits for his Beluga, as before.
    factory.onEvent(event('UBOB', '<@UBOT> on build-box delete the logs', '10.0'));
    await flush();
    expect(factoryChats).toEqual([]);
    expect(startedReplies(slack)).toEqual([]);
    const told = slack.of('chat.postEphemeral').filter((p) => p.args['user'] === 'UBOB');
    expect(String(told[0]?.args['text'])).toContain('Only members of build-box');
  });

  it('makes no chat on the author’s Beluga when it passes the mention to the factory, keeps nothing, and starts it once', async () => {
    const { slack, mia, factory, factoryChats, miaChats } = team({ mia: { computers: () => [MAC_ON] } });
    mia.setRunOn({ factory: BUILD_BOX.id });
    slack.add('C1', { ts: '10.0', user: 'UMIA', text: '<@UBOT> fix the login' });
    mia.heardFriend('peer-listener-01', { k: 'mention', m: ref('10.0') });
    // The same mention reaches her Beluga again, and the factory hears it too.
    mia.heardFriend('peer-listener-02', { k: 'mention', m: ref('10.0') });
    factory.onEvent(event('UMIA', '<@UBOT> fix the login', '10.0'));
    await flush();
    expect(miaChats).toEqual([]);
    expect(mia.threadOf('ws:f1')).toBeUndefined();
    expect(factoryChats).toHaveLength(1);
    expect(startedReplies(slack)).toHaveLength(1);
  });
});
