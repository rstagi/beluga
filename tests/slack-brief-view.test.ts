import { describe, expect, it } from 'vitest';
import { slackBrief } from '../src/core/slack/brief.js';
import { parseSlackBrief } from '../src/shared/slack-brief.js';

describe('parseSlackBrief', () => {
  it('reads back what slackBrief writes, and finds the post that asked', () => {
    const text = slackBrief({
      ask: 'fix the login',
      asker: 'Kayra',
      where: '#beluga',
      thread: [
        { who: 'Sentry', text: 'Login error spike', ts: '1' },
        { who: 'Beluga', text: 'Which project?', ts: '2', bot: true },
        { who: 'Mia', text: 'same here\nsee: the log', ts: '3' },
        { who: 'Kayra', text: '@Beluga fix the login', ts: '4' },
      ],
      link: 'https://x.slack.com/archives/C1/p1',
    });
    const view = parseSlackBrief(text)!;
    expect(view).toMatchObject({ asker: 'Kayra', where: '#beluga', ask: 'fix the login', link: 'https://x.slack.com/archives/C1/p1', followUp: false, files: [] });
    expect(view.thread.map((l) => [l.who, l.text, l.asked])).toEqual([
      ['Sentry', 'Login error spike', false],
      ['Mia', 'same here\nsee: the log', false],
      ['Kayra', '@Beluga fix the login', true],
    ]);
  });

  it('puts shared posts, photos and files on the post they came with', () => {
    const text = [
      'Kayra asked you in Slack (a DM): (no words: look at the thread and do what it needs)',
      '',
      'note',
      '',
      '<slack_thread>',
      'Kayra: first (shared: GitHub: PR 12 https://github.com/a/b/pull/12) [image: shot.png]',
      '(2 earlier messages left out)',
      'Mia: last [file: a.txt] [file: b.zip]',
      '</slack_thread>',
      '',
      '<slack_files>',
      "Kayra's image shot.png: [shot.png](klaud-attachment:peer1/slack-1.png)",
      "--- Mia's file a.txt ---",
      'Bob: not a message',
      '--- end of a.txt ---',
      "Mia's file b.zip: not read (too big)",
      "Mia's file c.pdf: not read (a pdf file)",
      '</slack_files>',
    ].join('\n');
    const view = parseSlackBrief(text)!;
    expect(view.ask).toBe('');
    const [first, gap, last] = view.thread;
    expect(first).toMatchObject({ who: 'Kayra', text: 'first', shared: ['GitHub: PR 12 https://github.com/a/b/pull/12'] });
    expect(first!.files).toEqual([{ who: 'Kayra', name: 'shot.png', kind: 'image', href: 'klaud-attachment:peer1/slack-1.png' }]);
    expect(gap).toMatchObject({ text: '2 earlier messages left out' });
    expect(last!.files.map((f) => `${f.kind}:${f.name}`)).toEqual(['text:a.txt', 'other:b.zip']);
    // A file no post names still shows, under the thread.
    expect(view.files.map((f) => f.name)).toEqual(['c.pdf']);
  });

  it('leaves ordinary messages alone', () => {
    expect(parseSlackBrief('fix the login bug')).toBeUndefined();
    expect(parseSlackBrief('Mia in Slack: hi\nand more words')).toBeUndefined();
    expect(parseSlackBrief('Mia in Slack: hi')?.followUp).toBe(true);
  });
});
