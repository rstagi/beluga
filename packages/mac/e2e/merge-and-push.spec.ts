import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { pick } from './helpers.js';

/**
 * Squash, Merge and Push (BLG-1260): from Create PR's chevron, the merge sheet asks first, says main goes
 * to origin too, and after the merge main really is on origin. The demo's projects are real git
 * folders with a local origin, so the merge and the push both happen.
 */

const SHOTS = path.resolve(import.meta.dirname, '../../../.beluga/scratch/merge-push-ui');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const toolbar = (page: Page) => page.locator('main header').first();
const mainStep = (page: Page) => toolbar(page).locator('[data-branch-step]');
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd }).toString();

const lookAgain = (page: Page, name: string): Promise<{ path: string; root: string }> =>
  page.evaluate(async (n) => {
    const boot = await import('/src/lib/boot.ts');
    const c = await boot.connect(boot.capabilities(() => ({ ok: true, message: '' })));
    await c.api.workspaces.refresh();
    const p = c.store.getState().projects.find((x) => x.workspaces.some((w) => w.name === n))!;
    const w = p.workspaces.find((x) => x.name === n)!;
    await c.api.workbench.refreshPrs(w.id);
    return { path: w.path, root: p.root };
  }, name);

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

async function theme(page: Page, name: 'Dark' | 'Light'): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Appearance' }).click();
  await pick(page, 'Appearance', name);
  await expect(page.locator('html')).toHaveAttribute('data-theme', name.toLowerCase());
  await page.keyboard.press('Escape');
}

test('Squash, Merge and Push asks first, then main is on origin', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await onGitHub(page, 'bob-api', 'bob/api');

  await open(page, 'bob-api', 'webhook-retries');
  const { path: hooks, root } = await lookAgain(page, 'webhook-retries');
  git(hooks, 'add', 'src/webhooks.ts');
  git(hooks, 'commit', '-qm', 'Retry webhooks with backoff');
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'pr', { timeout: 20_000 });

  const andPush = page.getByRole('menuitem', { name: /^Squash, Merge and Push to origin\/main…/ });
  const panel = page.getByRole('dialog', { name: /^Merge into main and push to origin\/main/ });
  for (const name of ['Light', 'Dark'] as const) {
    await theme(page, name);
    const tag = name.toLowerCase();
    // 1. The chevron: the local merge, and the one that pushes too.
    await toolbar(page).getByRole('button', { name: 'Other steps for this branch' }).click();
    await expect(page.getByRole('menuitem', { name: /^Squash and Merge into main…/ })).toHaveCount(1);
    await expect(andPush).toHaveCount(1);
    await andPush.hover();
    await page.screenshot({ path: path.join(SHOTS, `01-menu-${tag}.png`) });
    // 2. The sheet is the confirmation: it says main goes to origin.
    await andPush.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-merge-push]')).toContainText('pushes main to origin/main');
    await expect(panel.locator('[data-merge-confirm]')).toHaveText('Merge and Push', { timeout: 20_000 });
    await expect(panel.locator('[data-merge-confirm]')).toBeEnabled();
    // Its colour eases in once the checks pass.
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `02-sheet-${tag}.png`) });
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel).toHaveCount(0);
  }

  // 3. Pin a way to ship: the menu stays open and the main button eases into it (BLG-1260).
  const more = toolbar(page).getByRole('button', { name: 'Other steps for this branch' });
  const rowOf = (name: RegExp) => page.getByRole('menuitem', { name });
  const pinOf = (name: RegExp) => rowOf(name).getByRole('button', { name: 'Make this the main button' });
  await more.click();
  await expect(pinOf(/^Create PR(?! with)/)).toHaveAttribute('aria-pressed', 'true');
  await rowOf(/^Squash, Merge and Push/).hover();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOTS, '04-pin-hover-dark.png') });
  // Filmed at real speed (Chrome's screencast), for the GIF.
  const film = await filmOf(page, path.join(SHOTS, 'film-ship'));
  await page.waitForTimeout(500);
  await pinOf(/^Squash, Merge and Push/).click();
  await page.waitForTimeout(800);
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'merge_push');
  await expect(pinOf(/^Squash, Merge and Push/)).toHaveAttribute('aria-pressed', 'true');
  await rowOf(/^Create PR(?! with)/).hover();
  await page.waitForTimeout(400);
  await pinOf(/^Create PR(?! with)/).click();
  await page.waitForTimeout(800);
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'pr');
  await rowOf(/^Squash, Merge and Push/).hover();
  await page.waitForTimeout(400);
  await pinOf(/^Squash, Merge and Push/).click();
  await page.waitForTimeout(900);
  await film.stop();
  await page.screenshot({ path: path.join(SHOTS, '05-pinned-dark.png') });
  await page.keyboard.press('Escape');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'merge_push');

  // The same choice in Settings › Workspaces.
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Workspaces' }).click();
  const row = page.getByLabel('Main button').first();
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, '06-settings-row-dark.png') });
  await page.keyboard.press('Escape');

  // 4. Merged and pushed from the main button: main here and on origin are the same commit.
  await mainStep(page).click();
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-merge-confirm]')).toBeEnabled({ timeout: 20_000 });
  await panel.locator('[data-merge-confirm]').click();
  await expect(page.getByText(/^Pushed 1 commit to origin\/main/)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS, '03-pushed-dark.png') });
  git(root, 'fetch', '-q', 'origin');
  expect(git(root, 'rev-parse', 'main').trim()).toBe(git(root, 'rev-parse', 'origin/main').trim());
  await lookAgain(page, 'webhook-retries');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive', { timeout: 20_000 });

  // 5. Once merged, Archive, Continue After Merge and Delete carry pins too.
  await more.click();
  await expect(pinOf(/^Archive Worktree/)).toHaveAttribute('aria-pressed', 'true');
  await rowOf(/^Delete/).hover();
  const filmDone = await filmOf(page, path.join(SHOTS, 'film-done'));
  await page.waitForTimeout(400);
  await pinOf(/^Delete/).click();
  await page.waitForTimeout(800);
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'delete');
  // Delete leads in its own red.
  await expect(mainStep(page)).toHaveClass(/mainError/);
  await rowOf(/^Archive Worktree/).hover();
  await page.waitForTimeout(400);
  await pinOf(/^Archive Worktree/).click();
  await page.waitForTimeout(900);
  await filmDone.stop();
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'archive');
  await page.keyboard.press('Escape');

  // 6. Every state pins the same way: an open PR whose checks run leads with Merge When Ready; pin Open PR.
  const ago = (sec: number): string => new Date(Date.now() - sec * 1000).toISOString();
  writeFileSync(
    path.join(process.env.BELUGA_HOME!, 'fake-gh.json'),
    JSON.stringify({
      prs: {
        'add-auth': {
          number: 803, url: 'https://github.com/bob/api/pull/803', state: 'OPEN', title: 'Protect the payments routes', isDraft: false, reviewDecision: '', mergeable: 'MERGEABLE', autoMergeRequest: null,
          statusCheckRollup: [{ __typename: 'CheckRun', name: 'e2e', workflowName: 'CI', status: 'IN_PROGRESS', conclusion: '', startedAt: ago(40), completedAt: '0001-01-01T00:00:00Z', detailsUrl: 'https://github.com/bob/api/actions/runs/1/job/2' }],
        },
      },
    }),
  );
  await open(page, 'bob-api', 'add-auth');
  await lookAgain(page, 'add-auth');
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'merge_auto', { timeout: 20_000 });
  await more.click();
  await expect(pinOf(/^Merge When Ready/)).toHaveAttribute('aria-pressed', 'true');
  await rowOf(/^Open PR/).hover();
  const filmPr = await filmOf(page, path.join(SHOTS, 'film-pr'));
  await page.waitForTimeout(400);
  await pinOf(/^Open PR/).click();
  await page.waitForTimeout(800);
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'open_pr');
  await rowOf(/^Merge Now, Skipping Checks/).hover();
  await page.waitForTimeout(400);
  await pinOf(/^Merge Now, Skipping Checks/).click();
  await page.waitForTimeout(800);
  // It can't be undone, so it leads in red.
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'merge_admin');
  await expect(mainStep(page)).toHaveClass(/mainError/);
  await rowOf(/^Merge When Ready/).hover();
  await page.waitForTimeout(400);
  await pinOf(/^Merge When Ready/).click();
  await page.waitForTimeout(900);
  await filmPr.stop();
  await expect(mainStep(page)).toHaveAttribute('data-branch-step', 'merge_auto');
  await page.keyboard.press('Escape');
});

/** Chrome's own screencast of the page, frame by frame with its times: a real-speed film for a GIF (ffmpeg's concat list). */
async function filmOf(page: Page, dir: string): Promise<{ stop: () => Promise<void> }> {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  cdp.on('Page.screencastFrame', (f) => {
    const file = `${String(frames.length).padStart(4, '0')}.png`;
    writeFileSync(path.join(dir, file), Buffer.from(f.data, 'base64'));
    frames.push({ file, at: f.metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  return {
    stop: async () => {
      await cdp.send('Page.stopScreencast');
      const lines = frames.flatMap((f, i) => [`file '${f.file}'`, `duration ${Math.max(0.001, (frames[i + 1]?.at ?? f.at + 0.5) - f.at).toFixed(4)}`]);
      writeFileSync(path.join(dir, 'frames.txt'), [...lines, `file '${frames.at(-1)?.file ?? ''}'`, ''].join('\n'));
    },
  };
}
