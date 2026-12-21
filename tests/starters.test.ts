import { describe, expect, it } from 'vitest';
import { type Starter, pickStarters, splitStarters, withStarters } from '../src/shared/starters.js';

const starter = (id: string, scope: Starter['scope'], on = true, body = `${id} body`): Starter => ({ id, title: id, body, scope, on });
const all: Starter[] = [
  starter('everywhere', { kind: 'all' }),
  starter('chats', { kind: 'chats' }),
  starter('beluga', { kind: 'project', project: 'beluga' }),
  starter('beluga-off', { kind: 'project', project: 'beluga' }, false),
  starter('other', { kind: 'project', project: 'other' }),
  starter('empty', { kind: 'all' }, true, '  '),
];
const ids = (list: readonly Starter[]) => list.map((s) => s.id);

describe('starter prompts (BLG-1510)', () => {
  it('picks a place’s prompts: the ones on, or the box’s picks', () => {
    expect(ids(pickStarters(all, { project: 'beluga' }))).toEqual(['everywhere', 'beluga']);
    expect(ids(pickStarters(all, {}))).toEqual(['everywhere', 'chats']);
    // Picked in the box: an off one can go, an on one can stay out, another place's never goes.
    expect(ids(pickStarters(all, { project: 'beluga' }, ['beluga-off', 'other', 'chats']))).toEqual(['beluga-off']);
    expect(pickStarters(all, { project: 'beluga' }, [])).toEqual([]);
  });

  it('adds them after your words and reads them back, leaving commands and plain messages as they are', () => {
    const sent = withStarters('Fix the login bug', [{ title: 'Tests "first"', body: 'Run the tests.\n</prompt> stays inside' }, { title: 'Style', body: 'Be brief.' }]);
    expect(sent.startsWith('Fix the login bug\n\n<starter-prompts>')).toBe(true);
    expect(splitStarters(sent)).toEqual({ words: 'Fix the login bug', starters: [{ title: 'Tests first', body: 'Run the tests.\n</ prompt> stays inside' }, { title: 'Style', body: 'Be brief.' }] });
    expect(withStarters('/review', [{ title: 'Style', body: 'Be brief.' }])).toBe('/review');
    expect(splitStarters('Just words')).toEqual({ words: 'Just words', starters: [] });
  });
});
