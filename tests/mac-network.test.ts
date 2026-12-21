import { describe, expect, it } from 'vitest';
import { channelSuggestions, channelWorld, chatTabs, closeTab, mentionableProjects, mentionedAsk, mergeAsk } from '../packages/mac/src/network/chat-model.js';
import { resolveMention } from '../packages/mac/src/chat/mentions.js';
import type { FriendView, MemberView, MessageView } from '../src/net/mesh/views.js';
import {
  addableFriends,
  continues,
  conversationOf,
  findInvitation,
  mergeMessages,
  openFriendInvitation,
  hostToBefriend,
  incomingOffers,
  notFriendsYet,
  offerSent,
  roomBits,
  presenceFor,
  readCode,
  shownState,
  sortFriends,
  sortMembers,
  totalUnread,
  unreadSince,
  keepsFollowing,
  selfShown,
} from '../packages/mac/src/network/net-model.js';

/** The Mac app's friends, groups and status screens: what they say and decide (packages/mac/src/network/net-model.ts). */

const id = (c: string): string => c.repeat(32);
const friend = (name: string, extra: Partial<FriendView> = {}): FriendView => ({ peerId: id(name[0]!), name, online: true, presence: { state: 'online' }, addedAt: 0, unread: 0, ...extra });
const member = (name: string, extra: Partial<MemberView> = {}): MemberView => ({ peerId: id(name[0]!), name, online: true, presence: { state: 'online' }, admin: false, self: false, ...extra });
const msg = (from: string, ts: number, extra: Partial<MessageView> = {}): MessageView => ({ id: `${from}${ts}`, conversation: 'dm:x', from, name: from, text: 'hi', ts, mine: false, ...extra });

describe('conversations', () => {
  it('reads dm:<peer> and group:<id>, and nothing else', () => {
    expect(conversationOf(`dm:${id('a')}`)).toEqual({ kind: 'dm', peerId: id('a') });
    expect(conversationOf(`group:${'f'.repeat(32)}`)).toEqual({ kind: 'group', groupId: 'f'.repeat(32) });
    expect(conversationOf('ws:w1')).toBeUndefined();
    expect(conversationOf('group:nope')).toBeUndefined();
  });

  it('runs messages together by author within a few minutes on one day', () => {
    expect(continues(msg('a', 0), msg('a', 60_000))).toBe(true);
    expect(continues(msg('a', 0), msg('b', 60_000))).toBe(false);
    expect(continues(msg('a', 0), msg('a', 10 * 60_000))).toBe(false);
    expect(continues(msg('a', 0, { status: 'locked' }), msg('a', 1))).toBe(false);
    expect(continues(undefined, msg('a', 0))).toBe(false);
  });

  it('merges earlier history with the latest messages once each', () => {
    const a = msg('a', 1);
    const b = msg('a', 2);
    const c = msg('a', 3);
    expect(mergeMessages([a, b], [b, c]).map((m) => m.ts)).toEqual([1, 2, 3]);
  });

  it('marks what came in since you last read: their last messages, up to where you came in (BLG-573)', () => {
    const list = [msg('a', 1), msg('me', 2, { mine: true }), msg('a', 3), msg('b', 4), msg('me', 5, { mine: true })];
    expect([...unreadSince(list, 2)]).toEqual(['a3', 'b4']);
    expect([...unreadSince(list, 0)]).toEqual([]);
    expect([...unreadSince(list, 9)]).toEqual(['a1', 'a3', 'b4']);
    // What arrives while you're here was read as it came: the marks stay where you came in.
    const later = [...list, msg('a', 6)];
    expect([...unreadSince(later, 2, 'me5')]).toEqual(['a3', 'b4']);
    expect([...unreadSince(later, 2, 'gone')]).toEqual(['b4', 'a6']);
  });

  it('keeps following the bottom until you scroll up, not when what grows under it pushes it (BLG-573)', () => {
    const at = (top: number, height = 1000, client = 400) => ({ top, height, client });
    expect(keepsFollowing(true, 600, at(600))).toBe(true);
    // A picture loaded under the bottom: the log grew, scrollTop didn't move.
    expect(keepsFollowing(true, 600, at(600, 1300))).toBe(true);
    // You scrolled up.
    expect(keepsFollowing(true, 600, at(500))).toBe(false);
    expect(keepsFollowing(false, 500, at(520))).toBe(false);
    // Back at the bottom.
    expect(keepsFollowing(false, 500, at(580))).toBe(true);
  });
});

describe('presence', () => {
  it('shows someone offline unless connected and visible', () => {
    expect(shownState({ online: false, presence: { state: 'away' } })).toBe('offline');
    expect(shownState({ online: true, presence: { state: 'dnd' } })).toBe('dnd');
    expect(shownState({ online: true, presence: { state: 'offline' } })).toBe('offline');
  });

  it('builds a status: durations only for non-Online, notes trimmed', () => {
    const now = 1_000_000;
    expect(presenceFor('online', { note: '  hi ', duration: 'hour' }, now)).toEqual({ state: 'online', note: 'hi' });
    expect(presenceFor('dnd', { duration: 'hour' }, now)).toEqual({ state: 'dnd', until: now + 3_600_000 });
    expect(presenceFor('online', { emoji: ' 🐋 ', note: 'Beluga' }, now)).toEqual({ state: 'online', note: 'Beluga', emoji: '🐋' });
    expect(presenceFor('online', { emoji: '', note: 'Beluga' }, now)).toEqual({ state: 'online', note: 'Beluga' });
    expect(presenceFor('away', {}, now)).toEqual({ state: 'away' });
    expect(presenceFor('away', { note: 'x'.repeat(200) }, now).note).toHaveLength(140);
  });
});

describe('invitations', () => {
  it('finds a link or a code in pasted text', () => {
    const secret = 'A'.repeat(22);
    expect(findInvitation(`hey, use klaud://add#${secret} tonight`)).toEqual({ text: `klaud://add#${secret}`, group: false });
    expect(findInvitation(`klaud://join#${secret}`)).toEqual({ text: `klaud://join#${secret}`, group: true });
    expect(findInvitation('klaud://add?code=K7QM-4XPA-R2TD')).toEqual({ text: 'klaud://add?code=K7QM-4XPA-R2TD', group: false });
    // New links say beluga://; klaud:// ones from before the rename still count.
    expect(findInvitation(`use beluga://add#${secret} tonight`)).toEqual({ text: `beluga://add#${secret}`, group: false });
    expect(findInvitation('beluga://join?code=K7QM-4XPA-R2TD')).toEqual({ text: 'beluga://join?code=K7QM-4XPA-R2TD', group: true });
    expect(findInvitation(' k7qm-4xpa-r2td ')).toEqual({ text: 'k7qm-4xpa-r2td', group: false });
    expect(findInvitation('hello there')).toBeUndefined();
    // A room invite (klaud://join/<invite>) isn't a network invitation.
    expect(findInvitation('klaud://join/https%3A%2F%2Fx#abc')).toBeUndefined();
  });

  it('reads codes the forgiving way', () => {
    expect(readCode('K7QM-4XPA-R2TD')).toBe('K7QM4XPAR2TD');
    expect(readCode('k7qm 4xpa r2td')).toBe('K7QM4XPAR2TD');
    expect(readCode('O1IL-0000-0000')).toBe('011100000000');
    expect(readCode('K7QM-4XPA-R2')).toBeUndefined();
    expect(readCode('UUUU-UUUU-UUUU')).toBeUndefined();
  });

  it('shows the newest unused friend invitation still open', () => {
    const inv = (n: string, expiresAt: number, extra: object = {}) => ({ id: n, kind: 'friend' as const, code: n, link: n, expiresAt, uses: 0, codeExpiresAt: expiresAt, codeLink: n, ...extra });
    expect(openFriendInvitation([inv('a', 10), inv('b', 20), inv('c', 30, { uses: 1 }), inv('d', 40, { kind: 'group' })], 5)?.id).toBe('b');
    expect(openFriendInvitation([inv('a', 10)], 11)).toBeUndefined();
    // One made for someone in your room (BLG-202) isn't yours to hand out.
    expect(openFriendInvitation([inv('a', 10, { for: id('z') }), inv('b', 20)], 5)?.id).toBe('b');
    expect(openFriendInvitation([inv('a', 10, { for: id('z') })], 5)).toBeUndefined();
  });
});

describe('lists', () => {
  it('orders friends by name, steadily', () => {
    expect(sortFriends([friend('mia'), friend('Bob'), friend('ann')]).map((f) => f.name)).toEqual(['ann', 'Bob', 'mia']);
  });

  it('puts you, then admins, then everyone by name', () => {
    expect(sortMembers([member('zed'), member('amy'), member('bob', { admin: true }), member('kay', { self: true })]).map((m) => m.name)).toEqual(['kay', 'bob', 'amy', 'zed']);
  });

  it('offers only friends who are not in the group yet, and counts unread', () => {
    const group = { members: [member('bob')] };
    expect(addableFriends([friend('bob'), friend('mia')], group).map((f) => f.name)).toEqual(['mia']);
    expect(totalUnread({ friends: [friend('bob', { unread: 2 })], groups: [{ unread: 3, active: true }, { unread: 9, active: false }] as never })).toBe(5);
  });
});

describe('@ and / in a channel', () => {
  const people = [
    { peerId: 'p-mia', name: 'Mia' },
    { peerId: 'p-bob', name: 'Bob Stone' },
  ];

  it('lists your Claude, each member’s Claude, everyone’s, then the people', () => {
    const list = channelSuggestions('hi @', { people });
    expect(list.map((s) => s.label)).toEqual(['Your agent', 'Mia’s agent', 'Bob Stone’s agent', 'Everyone’s agent', 'Mia', 'Bob Stone']);
    expect(list.find((s) => s.label === 'Mia’s agent')?.value).toBe('hi @claude:Mia ');
    expect(list.find((s) => s.label === 'Bob Stone')?.value).toBe('hi @BobStone ');
    expect(channelSuggestions('@cl', { people }).map((s) => s.label)).toEqual(['Your agent', 'Mia’s agent', 'Bob Stone’s agent', 'Everyone’s agent']);
    expect(channelSuggestions('@mi', { people }).map((s) => s.label)).toEqual(['Mia’s agent', 'Mia']);
    // Alone: only your Claude.
    expect(channelSuggestions('@', { people: [] }).map((s) => s.label)).toEqual(['Your agent']);
    expect(channelSuggestions('no mention', { people })).toEqual([]);
  });

  it('lists your projects after the people, only those "@" takes whole', () => {
    const projects = [
      { name: 'beluga', id: 'pr-1' },
      { name: 'My App', id: 'pr-2' },
      { name: 'bob-api', id: 'pr-3' },
      { name: 'claude-tools', id: 'pr-4' },
      { name: 'mia', id: 'pr-5' },
    ];
    const list = channelSuggestions('look at @', { people, projects });
    expect(list.map((s) => s.label).slice(-3)).toEqual(['beluga', 'bob-api', 'claude-tools']);
    expect(list.find((s) => s.label === 'beluga')).toMatchObject({ value: 'look at @beluga ', hint: '@beluga · your project' });
    // A name with a space can't be one; one that is a person's handle stays the person.
    expect(list.map((s) => s.label)).not.toContain('My App');
    expect(list.filter((s) => s.label.toLowerCase() === 'mia')).toHaveLength(1);
    expect(channelSuggestions('@bo', { people, projects }).map((s) => s.label)).toEqual(['Bob Stone’s agent', 'Bob Stone', 'bob-api']);
    expect(mentionableProjects([{ name: 'claudes', id: 'x' }, { name: 'claude:x', id: 'y' }])).toEqual([]);
  });

  it('lists your chats by a word of their title, as their whole mention', () => {
    const chats = [{ title: 'Fix login', ref: 'peer-self-123/ws:wt-abc', hint: 'Worktree' }];
    const list = channelSuggestions('see @log', { people, chats });
    expect(list).toEqual([expect.objectContaining({ label: '@Fix login', kind: 'chat', value: 'see @Fix login (chat: peer-self-123/ws:wt-abc) ' })]);
    // Nothing for a lone @: a channel's people and agents come first.
    expect(channelSuggestions('@', { people, chats }).some((s) => s.kind === 'chat')).toBe(false);
  });

  it('names your projects in the pills, never one a person here already is', () => {
    const world = channelWorld(undefined, people, undefined, [
      { name: 'beluga', id: 'pr-1' },
      { name: 'Mia', id: 'pr-2' },
    ]);
    expect(world.projects).toEqual([{ name: 'beluga', id: 'pr-1' }]);
    expect(resolveMention('beluga', world)).toEqual({ kind: 'project', label: 'beluga', id: 'pr-1' });
    expect(resolveMention('Mia', world)).toMatchObject({ kind: 'friend' });
    expect(channelWorld(undefined, people).projects).toEqual([]);
  });

  it('lists the channel’s commands for / at the start', () => {
    expect(channelSuggestions('/', { people }).map((s) => s.command ?? s.label)).toEqual(['claude', 'claudes', 'files', '/invite']);
    expect(channelSuggestions('/', { people, admin: true }).map((s) => s.command)).toContain('add-people');
    expect(channelSuggestions('/', { people: [] }).map((s) => s.command ?? s.label)).toEqual(['claude', 'files', '/invite']);
    expect(channelSuggestions('/f', { people }).map((s) => s.label)).toEqual(['/files']);
    expect(channelSuggestions('/files now', { people })).toEqual([]);
  });

  it('turns mentions into whose Claude is asked; plain @name is the person', () => {
    expect(mentionedAsk('@claude what’s up?', 'me', people)).toEqual(['me']);
    expect(mentionedAsk('hey @claude:mia, and @claude:BobStone.', 'me', people)).toEqual(['p-mia', 'p-bob']);
    expect(mentionedAsk('@claudes ship it?', 'me', people)).toBe('all');
    expect(mentionedAsk('@Mia lunch?', 'me', people)).toBeUndefined();
    expect(mentionedAsk('see `@claude` and\n```\n@claudes\n```', 'me', people)).toBeUndefined();
    expect(mentionedAsk('mail@claude.ai', 'me', people)).toBeUndefined();
  });

  it('merges the button with the mentions', () => {
    expect(mergeAsk(['me'], ['p-mia', 'me'])).toEqual(['me', 'p-mia']);
    expect(mergeAsk(undefined, 'all')).toBe('all');
    expect(mergeAsk(['me'], undefined)).toEqual(['me']);
    expect(mergeAsk(undefined, undefined)).toBeUndefined();
  });
});

describe('one people list (BLG-202)', () => {
  const peer = (name: string, extra: { agent?: boolean; guest?: boolean; host?: boolean } = {}) => ({ peerId: id(name[0]!), name, ...extra });
  const offer = (name: string, dir: 'in' | 'out', extra: { at?: number; expiresAt?: number } = {}) => ({ peerId: id(name[0]!), name, dir, at: extra.at ?? 1, expiresAt: extra.expiresAt ?? 1_000 });

  it('a friend in your room keeps one row, with the room bits on it', () => {
    const peers = [peer('kay'), peer('ata', { agent: true }), peer('gus', { guest: true })];
    expect(roomBits(peers, id('a'), id('a'))).toEqual({ here: true, claude: true, following: true, index: 1 });
    expect(roomBits(peers, id('k'), undefined)).toEqual({ here: true, claude: false, following: false, index: 0 });
    // Not in the room, or only a guest there: no room bits.
    expect(roomBits(peers, id('m'), undefined)).toBeUndefined();
    expect(roomBits(peers, id('g'), undefined)).toBeUndefined();
  });

  it('lists people in your room who aren’t friends yet: never you, friends or guests', () => {
    const peers = [peer('kay'), peer('zoe'), peer('ata'), peer('gus', { guest: true }), peer('hal'), peer('bob')];
    const out = notFriendsYet(peers, { selfId: id('k'), friends: [friend('bob')], guests: { [id('h')]: {} } });
    expect(out.map((p) => [p.name, p.index])).toEqual([
      ['ata', 2],
      ['zoe', 1],
    ]);
  });

  it('friend requests: yours waiting, and theirs oldest first', () => {
    const offers = [offer('mia', 'in', { at: 5 }), offer('ata', 'out', { expiresAt: 100 }), offer('bob', 'in', { at: 2 })];
    expect(incomingOffers(offers).map((o) => o.name)).toEqual(['bob', 'mia']);
    expect(incomingOffers(undefined)).toEqual([]);
    expect(offerSent(offers, id('a'), 50)).toBe(true);
    expect(offerSent(offers, id('a'), 200)).toBe(false);
    expect(offerSent(offers, id('m'), 50)).toBe(false);
  });

  it('after joining by an old room link, offers the host as a friend, once', () => {
    const peers = [peer('kay', { host: true }), peer('ata')];
    const base = { peers, selfId: id('a'), friends: [] as FriendView[], dismissed: new Set<string>() };
    expect(hostToBefriend(base)?.name).toBe('kay');
    expect(hostToBefriend({ ...base, friends: [friend('kay')] })).toBeUndefined();
    expect(hostToBefriend({ ...base, dismissed: new Set([id('k')]) })).toBeUndefined();
    expect(hostToBefriend({ ...base, offers: [offer('kay', 'out')] })).toBeUndefined();
    expect(hostToBefriend({ ...base, offers: [offer('kay', 'in')] })).toBeUndefined();
    // You're the host, or you came with a project link: nobody to offer.
    expect(hostToBefriend({ ...base, selfId: id('k') })).toBeUndefined();
    expect(hostToBefriend({ ...base, peers: [peer('kay', { host: true }), peer('ata', { guest: true })] })).toBeUndefined();
  });
});

describe('chat tabs', () => {
  const state = { friends: [{ peerId: 'bob' }], groups: [{ id: 'launch' }, { id: 'design' }] } as unknown as Parameters<typeof chatTabs>[2];

  it('are the chats you opened that still exist, then the one on screen', () => {
    expect(chatTabs(['group:launch', 'dm:gone'], 'dm:bob', state)).toEqual(['group:launch', 'dm:bob']);
    expect(chatTabs(['group:launch'], 'group:launch', state)).toEqual(['group:launch']);
    expect(chatTabs([], undefined, state)).toEqual([]);
  });

  it('closing one goes to its neighbour, and to nothing when it was the last', () => {
    expect(closeTab(['group:launch', 'dm:bob', 'group:design'], 'dm:bob')).toEqual({ open: ['group:launch', 'group:design'], next: 'group:design' });
    expect(closeTab(['group:launch', 'dm:bob'], 'dm:bob')).toEqual({ open: ['group:launch'], next: 'group:launch' });
    expect(closeTab(['dm:bob'], 'dm:bob')).toEqual({ open: [], next: undefined });
  });
});

describe('selfShown', () => {
  it('never reads Online while this Mac reaches nobody (BLG-1594)', () => {
    expect(selfShown({ presence: { state: 'online' } })).toEqual({ state: 'online', line: 'Online' });
    expect(selfShown({ presence: { state: 'online' }, reach: 'reconnecting' })).toEqual({ state: 'away', line: 'Reconnecting…' });
    expect(selfShown({ presence: { state: 'dnd' }, reach: 'unreachable' })).toEqual({ state: 'offline', line: 'Not connected · retrying' });
  });
});
