import { describe, expect, it } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import type { FactoryView } from '../src/shared/factory.js';
import { HERE, ME, MINE_ONLY, type PlaceFilter, factoryListItems, factorySource, groupRows, hereShows, peopleOf, placeFilterOn, placeShows } from '../packages/mac/src/factory/sidebar/sidebar-model.js';
import { FACTORIES_SECTION, factoryFoldKey, factoryGroupsOf, factoryPresence, othersOpen, othersOpenKey, ownListSources, presenceLine, toggled } from '../packages/mac/src/factory/sidebar/factory-groups.js';
import { remoteChats, remoteWorkIn, sourcesOf } from '../packages/mac/src/machines/remote-work.js';
import { youIn } from '../packages/mac/src/factory/page/page-model.js';
import { factoryMachineId, withFactories } from '../packages/mac/src/machines/runs-on-model.js';

/**
 * A factory's work in the sidebar with your own (BLG-1587): which rows a filter shows, how Group By
 * regroups them, and a factory's chats and worktrees turned into its computer's rows with their marks.
 */

const YOU = 'you0000000000000';
const MIA = 'mia0000000000000';
const BOX = 'b'.repeat(16);
const FACTORY = `${BOX}${'0'.repeat(48)}`;
const MINI = 'm'.repeat(16);

const rows = [
  { id: 'local-chat', place: HERE, person: ME },
  { id: 'mini-wt', place: MINI, person: ME },
  { id: 'my-factory-chat', place: FACTORY, person: ME },
  { id: 'mia-wt', place: FACTORY, person: MIA },
];
const ids = (list: ReadonlyArray<{ id: string }>): string[] => list.map((r) => r.id);
const shown = (f: PlaceFilter): string[] => ids(rows.filter((r) => placeShows(f, r)));

describe('the place filter', () => {
  it('shows only mine by default, everywhere, and is off', () => {
    expect(shown(MINE_ONLY)).toEqual(['local-chat', 'mini-wt', 'my-factory-chat']);
    expect(placeFilterOn(MINE_ONLY)).toBe(false);
    expect(hereShows(MINE_ONLY)).toBe(true);
  });

  it('adds other members’ items with Everyone’s', () => {
    expect(shown({ whose: 'everyone', group: 'none' })).toEqual(ids(rows));
  });

  it('narrows to one place', () => {
    expect(shown({ whose: 'everyone', place: FACTORY, group: 'none' })).toEqual(['my-factory-chat', 'mia-wt']);
    expect(shown({ whose: 'mine', place: FACTORY, group: 'none' })).toEqual(['my-factory-chat']);
    expect(hereShows({ whose: 'mine', place: FACTORY, group: 'none' })).toBe(false);
  });

  it('narrows to one person, even while Whose is Mine', () => {
    const f: PlaceFilter = { whose: 'mine', person: MIA, group: 'none' };
    expect(shown(f)).toEqual(['mia-wt']);
    expect(hereShows(f)).toBe(false);
    expect(placeFilterOn(f)).toBe(true);
  });

  it('groups the same rows by place or person, in the order given, leaving empty groups out', () => {
    const names = {
      places: [
        { id: HERE, label: 'This Mac' },
        { id: MINI, label: 'Mac mini' },
        { id: 'empty', label: 'Nothing here' },
        { id: FACTORY, label: 'build-box' },
      ],
      people: [
        { id: ME, label: 'You' },
        { id: MIA, label: 'Mia' },
      ],
    };
    const byPlace = groupRows(rows, { whose: 'everyone', group: 'place' }, names);
    expect(byPlace.map((g) => [g.label, ids(g.rows)])).toEqual([
      ['This Mac', ['local-chat']],
      ['Mac mini', ['mini-wt']],
      ['build-box', ['my-factory-chat', 'mia-wt']],
    ]);
    const byPerson = groupRows(rows, { whose: 'everyone', group: 'person' }, names);
    expect(byPerson.map((g) => [g.label, ids(g.rows)])).toEqual([
      ['You', ['local-chat', 'mini-wt', 'my-factory-chat']],
      ['Mia', ['mia-wt']],
    ]);
    expect(groupRows(rows, MINE_ONLY, names).map((g) => ids(g.rows))).toEqual([['local-chat', 'mini-wt', 'my-factory-chat']]);
    expect(groupRows(rows, { whose: 'mine', person: 'nobody', group: 'none' }, names)).toEqual([]);
  });
});

const factory: Pick<FactoryView, 'id' | 'name' | 'items' | 'members'> = {
  id: FACTORY,
  name: 'build-box',
  members: [
    { peerId: YOU, name: 'Ada', role: 'admin', online: true, running: 0, queued: 0 },
    { peerId: MIA, name: 'Mia', role: 'member', online: true, running: 0, queued: 0 },
  ],
  items: [
    { item: { kind: 'chat', id: 'c-mine' }, title: 'How do deploys work?', project: 'bob-api', owned: { owner: YOU, access: 'open', letIn: [] }, running: false },
    { item: { kind: 'worktree', id: 'w-mia' }, title: 'add-auth', project: 'bob-api', owned: { owner: MIA, access: 'claimed', letIn: [] }, running: true },
    { item: { kind: 'worktree', id: 'w-private' }, title: 'pricing', project: 'landing', owned: { owner: MIA, access: 'private', letIn: [YOU] }, running: false },
    { item: { kind: 'plan', id: 'p1' }, title: 'Card checkout', project: 'bob-api', owned: { owner: MIA, access: 'open', letIn: [] }, running: true },
    { item: { kind: 'sentinel', id: 's1' }, title: 'Nightly', owned: { owner: YOU, access: 'open', letIn: [] }, running: false },
  ],
};
const box = { id: BOX, name: 'build-box', platform: 'linux', version: '0.6.2', pairedAt: 0, status: 'online', skew: 'same', info: { projects: [{ name: 'bob-api', origin: 'git@github.com:team/bob-api.git' }] } } as unknown as MachineView;
const src = {
  machine: box,
  live: true,
  snapshot: {
    projects: [{ id: 'chats', name: 'Chats', workspaces: [{ id: 'c-new', name: 'Started just now', kind: 'chat' as const }] }],
    plans: [],
    sentinels: [],
    tasks: [],
    dashboards: [],
  },
};

describe('a factory’s chats and worktrees as its computer’s rows', () => {
  const { source, marks } = factorySource(src, factory, YOU);

  it('puts each under its project, matched by origin, and a chat started there under Chats', () => {
    const inBob = remoteWorkIn({ name: 'bob-api-local', origin: 'https://github.com/team/bob-api' }, [source]);
    expect(inBob.map((t) => t.item.id)).toEqual(['c-mine', 'w-mia']);
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-new']);
  });

  it('marks whose each is and who may work on it', () => {
    expect(marks.get('c-mine')).toMatchObject({ person: ME, owner: 'You', access: 'open', place: FACTORY });
    expect(marks.get('w-mia')).toMatchObject({ person: MIA, owner: 'Mia', access: 'claimed' });
    expect(marks.get('w-private')).toMatchObject({ access: 'private' });
    expect(marks.get('c-new')).toMatchObject({ person: ME });
  });

  it('shows a running item as working', () => {
    const w = remoteWorkIn({ name: 'bob-api' }, [source]).find((t) => t.item.id === 'w-mia');
    expect(w?.item.signal?.working).toBe(true);
  });

  it('lists its plans and sentinels with their marks, and the people to pick', () => {
    expect(factoryListItems(factory, 'plan', YOU).map((x) => [x.title, x.mark.owner])).toEqual([['Card checkout', 'Mia']]);
    expect(factoryListItems(factory, 'sentinel', YOU).map((x) => x.mark.person)).toEqual([ME]);
    expect(peopleOf([factory], () => YOU)).toEqual([
      { id: ME, label: 'You' },
      { id: MIA, label: 'Mia' },
    ]);
  });
});

describe('a member’s factory in the sidebar, with no computer of their own', () => {
  // machines.list leaves the factory out: it is never a member's paired computer.
  const machines = withFactories([], [{ ...factory, online: true }]);
  const kept = new Map([[factoryMachineId(factory), { snapshot: src.snapshot, at: 1 }]]);
  const [only] = sourcesOf(machines, kept, () => true);

  it('gets a source, with what its screen kept', () => {
    expect(only).toMatchObject({ machine: { id: BOX, name: 'build-box' }, live: true, at: 1 });
  });

  it('lists the chat started there and the factory’s items, marked, with and without its filter', () => {
    const { source, marks } = factorySource(only!, factory, YOU);
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-new']);
    expect(marks.get('c-new')).toMatchObject({ person: ME, place: FACTORY, factoryName: 'build-box' });
    expect(remoteWorkIn({ name: 'bob-api' }, [source]).map((t) => t.item.id)).toEqual(['c-mine', 'w-mia']);
    for (const filter of [MINE_ONLY, { ...MINE_ONLY, place: FACTORY }]) expect(placeShows(filter, marks.get('c-new')!)).toBe(true);
  });
});

describe('the sidebar’s Factories section (BLG-1629)', () => {
  const full = { ...factory, online: true } as unknown as FactoryView;
  const { source, marks: byId } = factorySource(src, factory, YOU);
  const marks = new Map([...byId].map(([id, m]) => [`${BOX}/${id}`, m]));
  const [group] = factoryGroupsOf([full], [source], marks, factoryMachineId);

  it('splits a factory’s chats and worktrees into yours and other members’', () => {
    expect(group!.mine.map((r) => r.item.id).sort()).toEqual(['c-mine', 'c-new']);
    expect(group!.others.map((r) => r.item.id)).toEqual(['w-mia', 'w-private']);
    expect(group!.others.every((r) => r.mark?.person === MIA)).toBe(true);
  });

  it('keeps a factory with no screen open yet, empty', () => {
    expect(factoryGroupsOf([full], [], marks, factoryMachineId)).toEqual([{ factory: full, mine: [], others: [] }]);
  });

  it('leaves factories out of your own lists unless you ask for them there', () => {
    const mini = { ...src, machine: { ...box, id: MINI } };
    const isFactory = (id: string): boolean => id === BOX;
    expect(ownListSources([source, mini], isFactory, false).map((s) => s.machine.id)).toEqual([MINI]);
    expect(ownListSources([source, mini], isFactory, true).map((s) => s.machine.id)).toEqual([BOX, MINI]);
  });

  it('folds Others’ until opened, and remembers each factory’s folds apart', () => {
    expect(othersOpen([], FACTORY)).toBe(false);
    const opened = toggled([], othersOpenKey(FACTORY));
    expect(othersOpen(opened, FACTORY)).toBe(true);
    expect(othersOpen(opened, 'other-factory')).toBe(false);
    expect(toggled(opened, othersOpenKey(FACTORY))).toEqual([]);
    expect(new Set([FACTORIES_SECTION, factoryFoldKey(FACTORY), othersOpenKey(FACTORY)]).size).toBe(3);
  });

  it('counts you online while the factory is, even when its member list says otherwise', () => {
    const stale = { name: 'lucebox', online: true, members: [{ ...factory.members[0]!, online: false }] };
    expect(factoryPresence(stale, YOU)).toEqual({ online: 1, total: 1 });
    expect(presenceLine(stale, YOU)).toBe('1 of 1 online');
    expect(presenceLine({ ...stale, online: false }, YOU)).toBe('lucebox is offline');
  });
});

describe('a member’s factory chats stay in the sidebar once the factory lists them', () => {
  // At first the app knows the factory only as joined (no items): the chats come from its screen, as yours.
  const machines = withFactories([], [{ ...factory, online: true }]);
  const kept = new Map([[factoryMachineId(factory), { snapshot: { ...src.snapshot, projects: [{ id: 'chats', name: 'Chats', workspaces: [{ id: 'c-mine', name: 'How do deploys work?', kind: 'chat' as const }] }] }, at: 1 }]]);
  const [only] = sourcesOf(machines, kept, () => true);
  const listed = { ...factory, items: factory.items.filter((it) => it.item.id === 'c-mine').map((it) => ({ ...it, project: undefined })) };
  const mine = (f: typeof factory, self: string | undefined): boolean => {
    const { marks } = factorySource(only!, f, youIn({ you: { role: 'member', signIns: [], ...(f === listed ? { peerId: YOU } : {}) }, members: f.members }, self));
    return placeShows(MINE_ONLY, marks.get('c-mine')!);
  };

  it('shows it as yours before and after the factory lists it (opening a chat asks again), even when this app’s own network id differs', () => {
    expect(mine({ ...factory, items: [] }, undefined)).toBe(true);
    expect(mine(listed, undefined)).toBe(true);
    expect(mine(listed, 'other-network-id-0')).toBe(true);
  });
});

describe('a member’s factory chat as the factory really sends it (project "Chats", you.peerId set)', () => {
  // The factory's list names a chat's project by its name there: "Chats", not the id `chats`.
  const machines = withFactories([], [{ ...factory, online: true }]);
  const kept = new Map([[factoryMachineId(factory), { snapshot: { ...src.snapshot, projects: [{ id: 'chats', name: 'Chats', workspaces: [{ id: 'c-gpu', name: 'tell me your gpu model', kind: 'chat' as const }] }] }, at: 1 }]]);
  const [only] = sourcesOf(machines, kept, () => true);
  const sent = {
    ...factory,
    you: { peerId: YOU, role: 'admin' as const, signIns: [] },
    items: [{ item: { kind: 'chat' as const, id: 'c-gpu' }, title: 'tell me your gpu model', project: 'Chats', owned: { owner: YOU, access: 'open' as const, letIn: [] }, running: true }],
  };

  it('is in Chats, yours, under Mine', () => {
    const { source, marks } = factorySource(only!, sent, youIn(sent, 'this-macs-network-id'));
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-gpu']);
    expect(placeShows(MINE_ONLY, marks.get('c-gpu')!)).toBe(true);
  });

  it('is in the factory’s group under Mine, even before its screen has it', () => {
    const { source, marks } = factorySource({ ...only!, snapshot: undefined }, sent, YOU);
    const keyed = new Map([...marks].map(([id, m]) => [`${BOX}/${id}`, m]));
    const [group] = factoryGroupsOf([{ ...sent, online: true } as unknown as FactoryView], [source], keyed, factoryMachineId);
    expect(group!.mine.map((r) => r.item.id)).toEqual(['c-gpu']);
    expect(remoteChats([source]).map((t) => t.item.id)).toEqual(['c-gpu']);
  });
});
