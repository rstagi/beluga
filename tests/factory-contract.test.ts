import { describe, expect, it } from 'vitest';
import { METHODS } from '../src/ipc/api.js';
import { FACTORY_HANDLERS } from '../src/ipc/factory-handlers.js';
import { MEMBER, memberMay } from '../src/factory/member-coverage.js';
import { attachFactoryHost } from '../src/factory/host.js';
import { demoFactoryHost } from '../src/machines/demo-scene.js';
import { DEMO_FACTORY_CODE, DEMO_FACTORY_ID, DEMO_FACTORY_LINK, DEMO_FACTORY_PEOPLE } from '../src/machines/demo.js';
import { FACTORY_NOT_READY, FactoryView, inFactory, mayWork, maySee, normalizeJoin } from '../src/shared/factory.js';
import type { Session } from '../src/core/session.js';

/** The factory contract (BLG-1521): one check, a table for members, and the demo's build-box. */

const session = (): Session => ({}) as Session;

describe('in a factory or not', () => {
  it('is in none without factories, and the API says none', () => {
    expect(inFactory(undefined)).toBe(false);
    expect(inFactory({})).toBe(false);
    expect(inFactory({ factories: [] })).toBe(false);
    expect(FACTORY_HANDLERS['factory.list'](session())).toEqual([]);
  });

  it('answers every other method in plain words until factories are built', () => {
    expect(() => FACTORY_HANDLERS['factory.join'](session(), DEMO_FACTORY_CODE)).toThrow(FACTORY_NOT_READY);
  });
});

describe('what a member may do', () => {
  it('names every API method, and nothing else', () => {
    expect(Object.keys(MEMBER).sort()).toEqual([...METHODS].sort());
    expect(memberMay('no.such')).toBe('refuse');
    expect(memberMay('factory.invite')).toBe('admin');
    expect(memberMay('account.signOut')).toBe('refuse');
  });

  it('lets only the owner and whom they let in work on a claimed item, and see a private one', () => {
    const claimed = { owner: 'aa'.repeat(8), access: 'claimed' as const, letIn: ['bb'.repeat(8)] };
    expect(mayWork(claimed, 'cc'.repeat(8))).toBe(false);
    expect(maySee(claimed, 'cc'.repeat(8))).toBe(true);
    expect(mayWork(claimed, 'bb'.repeat(8))).toBe(true);
    expect(maySee({ ...claimed, access: 'private' }, 'cc'.repeat(8))).toBe(false);
  });

  it('reads a code however it was typed', () => {
    expect(normalizeJoin('build-box 2468')).toEqual({ code: 'BUILDBOX2468' });
    expect(normalizeJoin(DEMO_FACTORY_LINK)).toEqual({ link: DEMO_FACTORY_LINK });
    expect(normalizeJoin('nope')).toBeUndefined();
  });
});

describe('the demo factory', () => {
  it('is in none until the code joins build-box, with its members, items, queue and requests', async () => {
    const s = session();
    attachFactoryHost(s, demoFactoryHost(() => 1_800_000_000_000));
    expect(FACTORY_HANDLERS['factory.list'](s)).toEqual([]);
    expect(await FACTORY_HANDLERS['factory.join'](s, 'WRONGCODE234')).toMatchObject({ ok: false });
    expect(await FACTORY_HANDLERS['factory.join'](s, DEMO_FACTORY_CODE)).toMatchObject({ ok: true });

    const [box] = FACTORY_HANDLERS['factory.list'](s) as FactoryView[];
    expect(FactoryView.parse(box)).toBeTruthy();
    expect(inFactory({ factories: [box!] })).toBe(true);
    expect(box).toMatchObject({ id: DEMO_FACTORY_ID, name: 'build-box', kind: 'Ubuntu 24.04' });
    expect(box!.members.map((m) => `${m.name}:${m.role}`)).toEqual(['Ada:admin', 'Theo:admin', 'Mia:member']);
    // Open work in the Chats tab (chats and worktrees, page-model's TAB_KINDS), from more than one member.
    const openWork = box!.items.filter((i) => (i.item.kind === 'chat' || i.item.kind === 'worktree') && i.owned.access === 'open');
    expect(openWork.map((i) => i.title)).toEqual(['How do deploys work?', 'webhook-retries', 'new-hero']);
    expect(new Set(openWork.map((i) => i.owned.owner)).size).toBe(3);
    expect(box!.items.map((i) => i.owned.access).filter((a) => a !== 'open').sort()).toEqual(['claimed', 'private']);
    expect(box!.items.find((i) => i.item.kind === 'plan')?.tasks?.some((t) => !t.claimedBy)).toBe(true);
    expect(box!.items.some((i) => i.item.kind === 'sentinel')).toBe(true);
    expect(box!.queue).toHaveLength(4);
    expect(box!.knocks).toHaveLength(1);
    expect(box!.requests).toHaveLength(1);
    expect(box!.runners.map((r) => r.kind).sort()).toEqual(['local', 'subscription']);
  });

  it('moves and cancels in the queue, and answers a knock and a request', async () => {
    const s = session();
    attachFactoryHost(s, demoFactoryHost(() => 1_800_000_000_000));
    await FACTORY_HANDLERS['factory.join'](s, DEMO_FACTORY_LINK);
    const id = DEMO_FACTORY_ID;
    const moved = FACTORY_HANDLERS['factory.queue.move'](s, id, 'q-4', 1) as FactoryView['queue'];
    expect(moved.filter((q) => q.state === 'queued').map((q) => `${q.id}@${q.position}`)).toEqual(['q-4@1', 'q-2@2', 'q-3@3']);
    FACTORY_HANDLERS['factory.queue.cancel'](s, id, 'q-2');
    const [knock] = (FACTORY_HANDLERS['factory.list'](s) as FactoryView[])[0]!.knocks;
    FACTORY_HANDLERS['factory.knock.answer'](s, id, knock!.item, knock!.from, true);
    FACTORY_HANDLERS['factory.requests.approve'](s, id, DEMO_FACTORY_PEOPLE.zoe);
    const [box] = FACTORY_HANDLERS['factory.list'](s) as FactoryView[];
    expect(box!.queue.map((q) => q.id)).toEqual(['q-1', 'q-4', 'q-3']);
    expect(box!.knocks).toEqual([]);
    expect(box!.items.find((i) => i.item.id === knock!.item.id)?.owned.letIn).toContain(DEMO_FACTORY_PEOPLE.mia);
    expect(box!.members.map((m) => m.name)).toContain('Zoe');
    expect(() => FACTORY_HANDLERS['factory.members.setRole'](s, id, DEMO_FACTORY_PEOPLE.you, 'member')).not.toThrow();
    expect(() => FACTORY_HANDLERS['factory.members.setRole'](s, id, DEMO_FACTORY_PEOPLE.theo, 'member')).toThrow();
  });
});
