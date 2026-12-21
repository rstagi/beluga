import { expect, test, type Page } from './fixtures.js';

/**
 * The factory screens the plain factory scene can't show (BLG-1595), light and dark: build-box locked
 * at the device (the lock's read-only line in its Settings pane and in Upkeep), a computer's •••
 * with the SSH rows and Use Its Models Here, and the Device Lock page as the app on the device shows
 * it (the native shell's answer faked, as chat-folder-drop.spec.ts fakes it).
 */

test.use({ demoScene: 'factory-locked' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-screens/${name}.png`;

async function snap(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    await page.screenshot({ path: shot(`${name}-${scheme}`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openComputers(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
}

/** The app's native shell, as far as the Device Lock page needs: its daemon, and `factory_lock status` on a locked device. */
async function asTheAppOnTheDevice(page: Page): Promise<void> {
  await page.evaluate((since) => {
    const w = window as unknown as Record<string, unknown>;
    const status = {
      factory: true,
      file: '/etc/beluga/factory-lock.json',
      lock: { state: 'locked', domains: ['example.com'], tailnet: 'example.com', since },
      here: { atDevice: true, why: 'At the device’s own screen and keyboard.' },
      platform: 'linux',
      tailscale: { connected: true, name: 'build-box', tailnet: 'example.com', login: 'admin@example.com' },
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: async (cmd: string) => {
        if (cmd === 'daemon_endpoint') return (await fetch('/__beluga/endpoint', { cache: 'no-store' })).json();
        if (cmd === 'factory_lock') return { code: 0, out: JSON.stringify(status), err: '' };
        return null;
      },
    };
  }, Date.now() - 3 * 24 * 3_600_000);
}

test('a locked factory, a computer’s SSH and models rows, and the Device Lock page, light and dark', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();

  // The lock's line in the factory's pane, then in Upkeep.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane.locator('[data-setting]', { hasText: 'Device Lock' })).toContainText('Only through example.com’s Tailscale');
  await snap(page, '12-lock-line-pane');
  await pane.locator('[data-setting]', { hasText: 'Upkeep' }).getByRole('button', { name: 'Change…' }).click();
  await expect(page.locator('[data-factory-lock="locked"]')).toBeVisible();
  await snap(page, '13-lock-line-upkeep');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A computer's •••: the SSH rows and Use Its Models Here.
  await openComputers(page);
  await page.getByRole('button', { name: 'More for build-box' }).first().click();
  await expect(page.getByRole('menuitem', { name: /Copy SSH Command/ })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: /Use Its Models Here/ }).or(page.getByRole('menuitem', { name: /Use Its Models Here/ }))).toBeVisible();
  await snap(page, '14-ssh-and-models-rows');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The Device Lock page, in the app on the device.
  await asTheAppOnTheDevice(page);
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Factory', exact: true }).click();
  await expect(page.getByText(/reached only over example\.com’s Tailscale/)).toBeVisible();
  await snap(page, '15-device-lock-page');
});
