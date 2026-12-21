import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures.js';

/**
 * Tests and builds take turns (BLG-1212): Settings › Agent › Tests and builds picks a preset, or your
 * own numbers with Custom, and says what this Mac gets and what runs now. Saved through session.setPrefs.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

test('Tests and builds: presets, Custom’s sliders and Off', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const search = dialog.getByRole('combobox', { name: 'Search settings' });
  await search.fill('Take turns on this Mac');
  await page.keyboard.press('Enter');

  const group = dialog.locator('[data-setting-group]').filter({ hasText: 'Take turns on this Mac' });
  await expect(group).toBeVisible();
  const presets = group.getByRole('radiogroup', { name: 'Tests and builds' });
  // Auto by default, with what this Mac gets in words.
  await expect(presets.getByRole('radio', { name: /Auto/ })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByText(/at once, \d+ workers? each \(\d+ GB, \d+ cores\)/)).toBeVisible();
  await expect(group.getByText(/Nothing heavy running now|\d+ running|\d+ waiting/)).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-1-auto.png') });

  // Custom starts from what the preset gave, so nothing changes until a slider moves.
  const auto = (await group.getByText(/at once, \d+ workers? each/).textContent()) ?? '';
  await presets.getByRole('radio', { name: /Custom/ }).click();
  await expect(group.getByText(/at once, \d+ workers? each/)).toHaveText(auto);
  await expect(group.getByRole('slider', { name: 'Runs at once' })).toBeVisible();
  await expect(group.getByRole('slider', { name: 'Workers each' })).toBeVisible();
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-2-custom.png') });

  await presets.getByRole('radio', { name: /Off/ }).click();
  await expect(group.getByText(/^Not limited/)).toBeVisible();
  await expect(group.getByRole('slider')).toHaveCount(0);
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-3-off.png') });
});

test('Now: what runs and waits in plain words, and Run now (BLG-1427)', async ({ page, demo }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  // What the gate files while commands run and wait (workspaces/heavy-work.ts), held by this live process.
  const slots = path.join(demo.home, 'heavy', 'slots');
  mkdirSync(slots, { recursive: true });
  const at = Date.now() - 3 * 60_000;
  const file = (name: string, body: object): void => writeFileSync(path.join(slots, name), JSON.stringify({ pid: process.pid, ...body }));
  file('slot-0.json', { id: 'toolu_a', label: 'blg-1426-two-your-dev: npm run e2e -- one-you.spec.ts', since: at, what: { kind: 'e2e', targets: ['one-you.spec.ts'], where: 'blg-1426-two-your-dev' } });
  file('slot-1.json', { id: 'toolu_b', label: 'beluga: npm run build', since: at + 60_000, what: { kind: 'build', targets: [], where: 'beluga' } });
  file('wait-toolu_c.json', { id: 'toolu_c', label: 'blg-1422: npm test', since: Date.now() - 40_000, reason: 'turns', what: { kind: 'tests', targets: [], where: 'blg-1422-task-s-update' } });

  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('combobox', { name: 'Search settings' }).fill('Take turns on this Mac');
  await page.keyboard.press('Enter');
  const group = dialog.locator('[data-setting-group]').filter({ hasText: 'Take turns on this Mac' });
  await expect(group).toBeVisible();
  // The test before leaves it Off (one demo per file): Now shows only while turns are on.
  await group.getByRole('radiogroup', { name: 'Tests and builds' }).getByRole('radio', { name: /Auto/ }).click();
  await expect(group.getByText(/at once, \d+ workers? each/)).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  const now = group.getByRole('list', { name: 'Tests and builds now' });
  await expect(now.getByText('E2E tests · one-you.spec.ts')).toBeVisible();
  await expect(now.getByText('Build', { exact: true })).toBeVisible();
  await expect(now.getByText('Tests · all')).toBeVisible();
  await expect(group.getByText(/2 running, 1 waiting/)).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  await group.screenshot({ path: path.join(SHOTS, 'heavy-work-4-now.png') });

  await now.getByRole('button', { name: 'Run now' }).click();
  await expect.poll(() => existsSync(path.join(slots, 'go-toolu_c'))).toBe(true);
});
