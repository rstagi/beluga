import { describe, expect, it } from 'vitest';
import { linkTarget, localCrumbs, remoteCrumbs, shareAt, whoSees } from '../packages/mac/src/views/files-page/files-page-model.js';

const HOME = '/Users/kayra';

describe('the Files page’s words (BLG-1313)', () => {
  it('walks up from your home by its name, and from the disk’s top elsewhere', () => {
    expect(localCrumbs(HOME, `${HOME}/Desktop/Key and Board`, 'kayra')).toEqual([
      { label: 'kayra', path: HOME },
      { label: 'Desktop', path: `${HOME}/Desktop` },
      { label: 'Key and Board', path: `${HOME}/Desktop/Key and Board` },
    ]);
    expect(localCrumbs(HOME, '/Applications', 'kayra')).toEqual([
      { label: 'Macintosh HD', path: '/' },
      { label: 'Applications', path: '/Applications' },
    ]);
    expect(remoteCrumbs('Kayra · Key and Board', 'art/logos')).toEqual([
      { label: 'Kayra · Key and Board', path: '' },
      { label: 'art', path: 'art' },
      { label: 'logos', path: 'art/logos' },
    ]);
  });

  it('puts a friend’s folder in the folder picked, unless that is the one', () => {
    expect(linkTarget('/Users/b/Desktop', 'Key and Board')).toBe('/Users/b/Desktop/Key and Board');
    expect(linkTarget('/Users/b/Desktop/Key and Board/', 'Key and Board')).toBe('/Users/b/Desktop/Key and Board');
    expect(linkTarget('/Users/b', 'a/b:c')).toBe('/Users/b/a-b-c');
  });

  it('finds the shared folder a folder is in, and who sees it', () => {
    const mine = [
      { name: 'Desktop', root: `${HOME}/Desktop` },
      { name: 'kb', root: `${HOME}/Desktop/Key and Board`, private: true, allowed: ['b', 'm'], sync: true },
    ];
    expect(shareAt(mine, `${HOME}/Desktop/Key and Board/art`)?.name).toBe('kb');
    expect(shareAt(mine, `${HOME}/Desktop/Other`)?.name).toBe('Desktop');
    expect(shareAt(mine, `${HOME}/Documents`)).toBeUndefined();
    expect(shareAt(mine, `${HOME}/Desktop/Key and Board 2`)?.name).toBe('Desktop');
    const names: Record<string, string> = { b: 'Theo', m: 'Mia' };
    expect(whoSees(mine[1]!, (id) => names[id]!)).toBe('Theo and Mia');
    expect(whoSees(mine[0]!, () => '')).toBe('everyone in the room');
  });
});
