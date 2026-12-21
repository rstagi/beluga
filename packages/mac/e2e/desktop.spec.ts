import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * A computer's desktop in Beluga (BLG-1535), on the demo's build-box. With nothing to show, its
 * Desktop tab offers Set Up. With BELUGA_DEMO_VNC (a real Linux desktop through an ssh tunnel) and
 * BELUGA_DESKTOP_DOCKER (its container), Start Desktop shows it; in Control a click and typed text
 * reach it, and in View Only they don't.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

/** The same screen in dark too (BLG-1595), then light again. */
async function inDark(page: Page, take: () => Promise<unknown>): Promise<void> {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  await take();
  await page.emulateMedia({ colorScheme: 'light' });
}
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const docker = process.env.BELUGA_DESKTOP_DOCKER;
const onBox = (script: string): string => execFileSync('docker', ['exec', '-e', 'DISPLAY=:0', docker!, 'sh', '-c', script], { encoding: 'utf8' }).trim();

async function openDesktop(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Your Computers', exact: true }).click();
  await settings.getByRole('button', { name: 'Open webhook-retries on build-box' }).click();
  await expect(page.getByTitle(/Runs on build-box \(/)).toBeVisible();
  await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
}

test('a Linux computer’s Desktop tab offers Set Up when it has no desktop', async ({ page }) => {
  test.skip(Boolean(process.env.BELUGA_DEMO_VNC), 'a real desktop is set up');
  await openDesktop(page);
  const pane = panel(page).locator('[data-desktop]').or(page.locator('[data-desktop]')).first();
  await expect(pane.getByText('build-box needs a desktop')).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Set Up Desktop' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-tab.png') });
  await inDark(page, () => page.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-tab-dark.png') }));
});

test('Start Desktop shows it; Control clicks and types, View Only doesn’t', async ({ page }) => {
  test.skip(!process.env.BELUGA_DEMO_VNC || !docker, 'needs a real desktop (BELUGA_DEMO_VNC, BELUGA_DESKTOP_DOCKER)');
  test.setTimeout(90_000);
  await openDesktop(page);
  const pane = page.locator('[data-desktop]').first();
  await pane.getByRole('button', { name: 'Start Desktop' }).click();
  const screen = pane.locator('[data-desktop-screen]');
  await expect(screen).toHaveAttribute('data-desktop-connected', 'true', { timeout: 20_000 });
  await expect(pane).toHaveAttribute('data-desktop-mode', 'control');
  await expect(pane.getByText('You control it')).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Desktop Options' })).toBeInViewport();
  await page.waitForTimeout(1500);
  await pane.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-control.png') });
  await inDark(page, () => pane.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-control-dark.png') }));

  // Control: a click moves the computer's pointer there, and typed text reaches its terminal.
  const box = (await screen.locator('canvas').boundingBox())!;
  const pointer = (): string => onBox('xdotool getmouselocation --shell | head -2 | tr "\\n" " "');
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.waitForTimeout(500);
  const afterClick = pointer();
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.waitForTimeout(500);
  expect(pointer()).not.toBe(afterClick);
  await page.keyboard.type('echo control > /tmp/control.txt\n', { delay: 30 });
  await expect.poll(() => onBox('cat /tmp/control.txt 2>/dev/null || true'), { timeout: 10_000 }).toBe('control');

  // View Only: the same do nothing there.
  await pane.getByRole('tab', { name: 'View Only' }).click();
  await expect(pane).toHaveAttribute('data-desktop-mode', 'view');
  await expect(screen).toHaveAttribute('data-desktop-connected', 'true', { timeout: 20_000 });
  const still = pointer();
  await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.6);
  await page.keyboard.type('echo view > /tmp/view.txt\n', { delay: 30 });
  await page.waitForTimeout(1500);
  expect(pointer()).toBe(still);
  expect(onBox('cat /tmp/view.txt 2>/dev/null || echo none')).toBe('none');
  await pane.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-view-only.png') });
  await inDark(page, () => pane.screenshot({ path: path.join(SHOTS, 'blg-1535-desktop-view-only-dark.png') }));
});
