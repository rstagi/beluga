import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { holdToRun, pick } from './helpers.js';

/**
 * Create PR leads, and its chevron has one merge with no pull request (BLG-1201, BLG-1234): into main
 * in the main folder, checked first. Then the button is whatever half is missing (Push main, or
 * Update main after a merge on GitHub), and once both have it, Merged with Archive stays.
 * The demo's projects are real git folders with a local origin, so every merge here really happens.
 */

const SHOTS = path.resolve(import.meta.dirname, '../../../.beluga/scratch/merge-ui');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const toolbar = (page: Page) => page.locator('main header').first();
const mainStep = (page: Page) => toolbar(page).locator('[data-branch-step]');
const pill = (page: Page) => toolbar(page).locator('[data-branch-state]');
const branchGroup = (page: Page) => toolbar(page).getByRole('group', { name: /^Branch:/ });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd }).toString();
const shot = async (page: Page, name: string): Promise<void> => {
  if (!(await page.getByRole('menu').or(page.getByRole('alertdialog')).count())) await expect(toolbar(page).locator('[data-branch-step]')).toBeEnabled({ timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS, name) });
};

/** A worktree's folder, after Beluga looks at it again (its status, then its PR). */
const lookAgain = (page: Page, name: string): Promise<string> =>
  page.evaluate(async (n) => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    await c.api.workspaces.refresh();
    const w = c.store.getState().projects.flatMap((p) => p.workspaces).find((x) => x.name === n)!;
    await c.api.workbench.refreshPrs(w.id);
    return w.path;
  }, name);

/** Make a demo project read as on GitHub: origin is a github.com address that git maps to its local bare repo. */
async function onGitHub(page: Page, project: string, slug: string): Promise<void> {
  const root = await page.evaluate(async (n) => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    return c.store.getState().projects.find((p) => p.name === n)!.root;
  }, project);
  const bare = git(root, 'remote', 'get-url', 'origin').trim();
  const url = `https://github.com/${slug}.git`;
  git(root, 'config', `url.${bare}.insteadOf`, url);
  git(root, 'remote', 'set-url', 'origin', url);
}

async function open(page: Page, project: string, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  const unfold = sidebar(page).getByRole('button', { name: `Show what's in ${project}` }).first();
  if (!(await row.isVisible()) && (await unfold.isVisible())) await unfold.click();
  await row.click();
  await expect(toolbar(page)).toContainText(name);
}

test('merge into main here, then the missing half leads', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('Meta+,');
  await page.getByRole('button', { name: 'Appearance' }).click();
  await pick(page, 'Appearance', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await onGitHub(page, 'bob-api', 'bob/api');
  await onGitHub(page, 'landing', 'you/landing');

  // 1. Committed work, no PR: Create PR leads; its chevron has one merge.
  await open(page, 'bob-api', 'webhook-retries');
  const hooks = await lookAgain(page, 'webhook-retries');
  git(hooks, 'add', 'src/webhooks.ts');
  git(hooks, 'commit', '-qm', 'Retry webhooks with backoff');
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'pr', { timeout: 20_000 });
  await toolbar(page).getByRole('button', { name: 'Other steps for this branch' }).click();
  const hereOnly = page.getByRole('menuitem', { name: /^Squash and Merge into main…/ });
  await expect(hereOnly).toHaveCount(1);
  await expect(page.getByRole('menuitem', { name: /^Create PR with Your Agent…/ })).toHaveCount(1);
  await hereOnly.hover();
  await shot(page, '01-create-pr-menu.png');

  // 2. The merge sheet, then Not on origin/main yet (BLG-1390), with Push main leading.
  await hereOnly.click();
  const panel = page.getByRole('dialog', { name: /^Merge/ });
  await expect(panel).toBeVisible();
  await panel.locator('[data-merge-confirm]').click();
  await lookAgain(page, 'webhook-retries');
  await expect(pill(page)).toHaveAttribute('data-branch-state', 'merged', { timeout: 20_000 });
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'push_main');
  await expect(branchGroup(page)).toHaveAttribute('aria-label', /^Branch: Not on .* yet$/);
  await shot(page, '02-merged-here-push-main.png');

  // 3. Pushed: in both places, so Merged and Archive stay. Push main can't be taken back: a click does nothing, holding runs it.
  await mainStep(page).click();
  await expect(mainStep(page)).toHaveText('Hold to Push');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'push_main');
  await holdToRun(page, mainStep(page));
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });
  await expect(branchGroup(page)).toHaveAttribute('aria-label', 'Branch: Merged');
  await shot(page, '03-merged-both-archive.png');

  // 4. Its PR merged on GitHub, main here is behind: Update main on This Mac leads.
  await open(page, 'landing', 'new-hero');
  const hero = await lookAgain(page, 'new-hero');
  git(hero, 'add', '-A', 'content');
  git(hero, 'commit', '-qm', 'New hero line');
  git(hero, 'fetch', '-q', 'origin');
  git(hero, 'merge', '-q', '--no-edit', 'origin/main');
  git(hero, 'push', '-q', 'origin', 'HEAD:main');
  git(hero, 'stash', '-u', '-q');
  writeFileSync(path.join(process.env.BELUGA_HOME!, 'fake-gh.json'), JSON.stringify({ prs: { 'new-hero': { number: 12, url: 'https://github.com/you/landing/pull/12', state: 'MERGED', title: 'New hero line', isDraft: false, reviewDecision: '', mergeable: 'MERGEABLE', autoMergeRequest: null, statusCheckRollup: [] } } }));
  await lookAgain(page, 'new-hero');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'update_main', { timeout: 20_000 });
  await expect(branchGroup(page)).toHaveAttribute('aria-label', 'Branch: Merged on GitHub');
  await shot(page, '04-merged-github-update-main.png');
  await mainStep(page).click();
  await lookAgain(page, 'new-hero');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });
  await shot(page, '05-updated-archive.png');
});
