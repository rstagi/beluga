import { describe, expect, it } from 'vitest';
import { followBrief, slackBrief } from '../src/core/slack/brief.js';
import { readThreadFiles, sharedText } from '../src/core/slack/thread-files.js';
import type { SlackMessage } from '../src/core/slack/web.js';
import { SlackWeb } from '../src/core/slack/web.js';
import { placeFor } from '../src/core/slack/work.js';

/** A Slack thread's images, files and shared messages reach the brief (docs/slack.md, The brief). */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const msg = (extra: Record<string, unknown>): SlackMessage => ({ ts: '1.0', user: 'U1', text: 'look', ...extra }) as SlackMessage;

describe('the thread’s files', () => {
  it('saves images, reads text files, lists the rest, and downloads only from Slack', async () => {
    const asked: string[] = [];
    const bodies: Record<string, Uint8Array> = {
      'https://files.slack.com/shot.png': PNG,
      'https://files.slack.com/error.log': new TextEncoder().encode('TypeError: x is undefined'),
    };
    const thread = [
      msg({
        files: [
          { name: 'shot.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/shot.png' },
          { name: 'error.log', filetype: 'text', mimetype: 'text/plain', url_private_download: 'https://files.slack.com/error.log' },
          { name: 'spec.pdf', filetype: 'pdf', mimetype: 'application/pdf', url_private_download: 'https://files.slack.com/spec.pdf' },
          { name: 'evil.png', mimetype: 'image/png', url_private_download: 'https://evil.example/steal.png' },
          { name: 'gone.png', mimetype: 'image/png', mode: 'tombstone', url_private: 'https://files.slack.com/gone.png' },
        ],
      }),
    ];
    const files = await readThreadFiles(
      {
        download: async (url) => (asked.push(url), bodies[url]),
        saveImage: async (_b, ext) => `klaud-attachment:me/slack-1.${ext}`,
        maxImageBytes: 1_000,
      },
      thread,
      () => 'Ana',
    );
    expect(files.images).toEqual([{ who: 'Ana', name: 'shot.png', link: 'klaud-attachment:me/slack-1.png' }]);
    expect(files.texts).toEqual([{ who: 'Ana', name: 'error.log', text: 'TypeError: x is undefined' }]);
    expect(files.other.map((f) => f.name)).toEqual(['spec.pdf', 'evil.png']);
    expect(asked.some((u) => u.includes('evil'))).toBe(false);

    const brief = slackBrief({ ask: 'fix this', asker: 'Mia', where: '#bugs', thread: [{ who: 'Ana', text: 'look [image: shot.png]', ts: '1.0' }], files });
    expect(brief).toContain('[shot.png](klaud-attachment:me/slack-1.png)');
    expect(brief).toContain('TypeError: x is undefined');
    expect(brief).toMatch(/spec\.pdf: not read/);
  });

  it('never sends the token outside Slack’s file host', async () => {
    const seen: string[] = [];
    const web = new SlackWeb('xoxb-1', { download: async (url) => (seen.push(url), { status: 200, headers: { get: () => null }, arrayBuffer: async () => PNG.buffer }) });
    expect(await web.download('https://evil.example/x.png', 1_000)).toBeUndefined();
    expect(await web.download('https://files.slack.com/x.png', 1_000)).toEqual(PNG);
    expect(await web.download('https://files.slack.com/x.png', 4)).toBeUndefined();
    expect(seen).toEqual(['https://files.slack.com/x.png', 'https://files.slack.com/x.png']);
  });

  it('reads a forwarded or unfurled message’s text', () => {
    expect(sharedText(msg({ attachments: [{ author_name: 'Bob', text: 'prod is down', from_url: 'https://acme.slack.com/archives/C1/p1' }] }))).toEqual(['Bob: prod is down https://acme.slack.com/archives/C1/p1']);
  });

  it('gives a follow-up what the thread said since', () => {
    const text = followBrief({ ask: 'and the logout too', asker: 'Mia', since: [{ who: 'Ana', text: 'logout breaks as well', ts: '3.0' }] });
    expect(text).toContain('Mia in Slack: and the logout too');
    expect(text).toContain('Ana: logout breaks as well');
  });
});

describe('where a mention goes', () => {
  const prefs = { channels: { C2: 'api' }, defaultProject: null };
  it('without chats (no Beluga app): the project found gets a worktree, else it asks which project', () => {
    expect(placeFor('fix it in web', 'C1', prefs, ['web', 'api'], false)).toEqual({ project: 'web' });
    expect(placeFor('fix it', 'C2', prefs, ['web', 'api'], false)).toEqual({ project: 'api' });
    expect(placeFor('make a task for this', 'C1', prefs, ['web', 'api'], false)).toBeUndefined();
  });
});
