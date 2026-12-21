import { describe, expect, it } from 'vitest';
import type { AppState } from '../src/core/store.js';
import { METRICS, metricsFor } from '../packages/mac/src/views/usage/stats-model.js';

describe('Stats in the words of the projects (B2-83)', () => {
  const plastic = { id: 'p', name: 'game', root: '/game', plastic: { native: true }, workspaces: [] };
  const git = { id: 'g', name: 'app', root: '/app', workspaces: [] };
  const label = (projects: unknown[], id: string): string => metricsFor(projects as unknown as AppState['projects']).find((m) => m.id === id)!.label;

  it('with only Plastic projects the merged count is reviews, and nothing says pull request', () => {
    const all = metricsFor([plastic] as unknown as AppState['projects']);
    expect(label([plastic], 'prsMerged')).toBe('Reviews merged');
    const words = all.flatMap((m) => [m.label, m.empty?.({ prsOpened: 0 } as never) ?? '']);
    expect(words.filter((w) => /\bPRs?\b|pull request/i.test(w))).toEqual([]);
  });

  it('a git project among them, or no project, keeps the usual words', () => {
    expect(metricsFor([plastic, git] as unknown as AppState['projects'])).toBe(METRICS);
    expect(metricsFor([])).toBe(METRICS);
  });
});
