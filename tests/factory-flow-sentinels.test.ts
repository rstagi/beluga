import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { AccessBook } from '../src/factory/access.js';
import { FollowBook, NewsBook, freshNews, recipients, watchFactoryNews } from '../src/factory/follow.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import type { FactoryNews } from '../src/shared/factory.js';

/** The factory's sentinels, followed by the team (BLG-1539): a run's result reaches who may see it and asked to hear. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), 'flow-follow-'));
  dirs.push(d);
  return d;
};
const { you, theo, mia, zoe } = DEMO_FACTORY_PEOPLE;
const members = [you, theo, mia, zoe];
const run = (id: string): FactoryNews => ({ id, sentinel: 'nightly', title: 'Nightly build and tests', body: '312 passed', ok: true, at: 1_000 });

describe('who hears of a sentinel’s run', () => {
  it('its owner and followers; For the Team, everyone', () => {
    const follows = new FollowBook(path.join(tmp(), 'follows.json'));
    follows.set('nightly', mia, true);
    follows.set('nightly', zoe, true);
    follows.set('nightly', zoe, false);
    const open = { owner: theo, access: 'open' as const, letIn: [] };
    expect(recipients(open, members, follows.followers('nightly')).sort()).toEqual([theo, mia].sort());
    expect(recipients(open, members, [], true).sort()).toEqual([...members].sort());
    // Someone who left the factory hears nothing.
    expect(recipients(open, [theo], ['de30a1c0ffee9999'])).toEqual([theo]);
  });

  it('never a member who can’t see a Private sentinel, followed before or not', () => {
    const access = new AccessBook(path.join(tmp(), 'access.json'));
    const owned = { ...access.ownedById('nightly', theo), access: 'private' as const };
    expect(recipients(owned, members, [mia, you])).toEqual([theo]);
    expect(recipients({ ...owned, letIn: [mia] }, members, [mia, you]).sort()).toEqual([theo, mia].sort());
    expect(recipients(owned, members, [], true)).toEqual([theo]);
  });

  it('keeps each member’s own news, and their Mac tells each new one once', () => {
    const news = new NewsBook();
    news.post(run('r1'), [theo, mia]);
    expect(news.for(mia).map((n) => n.id)).toEqual(['r1']);
    expect(news.for(you)).toEqual([]);
    expect(freshNews(news.for(mia), new Set(['r1']))).toEqual([]);

    const store = new Store(initialState('room'));
    const told: string[] = [];
    const stop = watchFactoryNews(store, (n, f) => told.push(`${f}: ${n.title}`), 500);
    const box = demoFactory(0);
    store.dispatch({ type: 'factories', factories: [{ ...box, news: [run('r1')] }] });
    store.dispatch({ type: 'factories', factories: [{ ...box, news: [run('r2'), run('r1')] }] });
    store.dispatch({ type: 'factories', factories: [{ ...box, news: [{ ...run('r0'), at: 100 }] }] });
    stop();
    expect(told).toEqual(['build-box: Nightly build and tests', 'build-box: Nightly build and tests']);
  });
});
