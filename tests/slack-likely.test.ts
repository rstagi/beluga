import { describe, expect, it } from 'vitest';
import { slackBrief } from '../src/core/slack/brief.js';
import { likelyProjects, nameWords } from '../src/core/slack/likely.js';
import { placeFor } from '../src/core/slack/work.js';

/** A Slack mention starts a chat that picks the project (docs/slack.md, Which project). */

const RATEL = ['ratel', 'ratel-sdk', 'ratel-platform', 'ratel-website', 'beluga'];
const base = { thread: '', channel: 'C1', channels: {}, defaultProject: null, projects: RATEL };

describe('likely projects', () => {
  it('splits names into words', () => {
    expect(nameWords('ratel-sdk')).toEqual(['ratel', 'sdk']);
    expect(nameWords('RatelPlatform')).toEqual(['ratel', 'platform']);
  });

  it('reads “ratel sdk” as ratel-sdk, and a rare word as a hint', () => {
    expect(likelyProjects({ ...base, ask: 'the ratel sdk throws on retry' })[0]).toEqual({ name: 'ratel-sdk', why: 'named in the ask' });
    const got = likelyProjects({ ...base, ask: 'the sdk throws on retry' });
    expect(got[0]).toEqual({ name: 'ratel-sdk', why: 'matches: sdk' });
    expect(got.map((g) => g.name)).not.toContain('beluga');
  });

  it('puts a named project first, then the channel’s, and lists nothing when nothing fits', () => {
    const got = likelyProjects({ ...base, ask: 'fix the docs page in ratel-website', channels: { C1: 'ratel-platform' } });
    expect(got.slice(0, 2).map((g) => g.name)).toEqual(['ratel-website', 'ratel-platform']);
    expect(likelyProjects({ ...base, ask: 'pause my sentinels' })).toEqual([]);
  });

  it('uses words from the thread when the ask has none', () => {
    expect(likelyProjects({ ...base, ask: 'can you fix this?', thread: 'Alert: platform deploy failed' })[0]?.name).toBe('ratel-platform');
  });
});

describe('where a mention goes', () => {
  it('is a chat whenever one can be made, even when a project is named', () => {
    expect(placeFor('fix it in beluga', 'C1', { channels: {}, defaultProject: null }, RATEL, true)).toBe('chat');
    expect(placeFor('fix it in beluga', 'C1', { channels: {}, defaultProject: null }, RATEL, false)).toEqual({ project: 'beluga' });
  });

  it('gives the chat the likely projects and tells it to ask when unsure', () => {
    const brief = slackBrief({ ask: 'sdk bug', asker: 'Mia', where: '#bugs', thread: [], place: 'chat', likely: [{ name: 'ratel-sdk', why: 'matches: sdk' }], projects: RATEL });
    expect(brief).toContain('- ratel-sdk (matches: sdk)');
    expect(brief).toContain('ask Mia which one first');
    expect(brief).toContain('Other projects here: ratel, ratel-platform, ratel-website, beluga.');
  });
});

describe('the projects a mention can go to', () => {
  it('leaves out Chats, which has no folder for a worktree', async () => {
    const { slackProjects } = await import('../src/core/slack/launch.js');
    expect(slackProjects([{ id: 'chats', name: 'Chats', root: '' }, { id: 'p1', name: 'ratel', root: '/code/ratel' }])).toEqual(['ratel']);
  });
});

describe('a later mention in the thread', () => {
  it('goes to the computer whose chat the bot said it started for you', async () => {
    const { threadHome } = await import('../src/core/slack/work.js');
    const said = (ts: string, payload: Record<string, unknown>) => ({ ts, user: 'UBOT', bot_id: 'B1', text: 'On it', metadata: { event_type: 'beluga_started', event_payload: payload } });
    const thread = [
      { ts: '1.0', user: 'UMIA', text: '@Beluga look' },
      said('1.1', { ts: '1.0', on: 'mac-a' }),
      { ts: '2.0', user: 'UBOB', text: '@Beluga mine' },
      // Bob's chat is on his computer: never where Mia's mention goes.
      said('2.1', { ts: '2.0', on: 'bob-mac' }),
      // An older Beluga's reply has no computer.
      said('2.2', { ts: '1.0' }),
    ];
    const v = { message: thread[0]!, thread } as unknown as Parameters<typeof threadHome>[0];
    expect(threadHome(v, 'UBOT', 'UMIA')).toBe('mac-a');
    expect(threadHome({ ...v, thread: thread.slice(0, 1) }, 'UBOT', 'UMIA')).toBeUndefined();
  });
});
