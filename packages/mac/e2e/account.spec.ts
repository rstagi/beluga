import path from 'node:path';
import { type Page, expect, test } from './fixtures.js';

/**
 * Settings › Account and the signed-out screen (BLG-1346), against the demo's accounts
 * (src/account/demo.ts): Save, Sign Out, Sign In (kept and with a locked file), Switch and Forget,
 * each saying what it did. Light and dark screenshots go to the scratch folder.
 */

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/account');

async function both(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The Save and Open panels: the demo stands in with a path (development builds only). */
const pickFile = (page: Page, file: string) => page.evaluate((f) => ((window as unknown as { __belugaAccountFile?: string }).__belugaAccountFile = f), file);

test('Save, Sign Out, Sign In, Switch and Forget each work from the window and say what they did', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(settings.getByText('Kayra', { exact: true })).toBeVisible();
  await expect(settings.getByText('Kayra at Ratel', { exact: true })).toBeVisible();
  await expect(settings.getByText(/There is no password\. Your account file is your key/)).toBeVisible();
  await both(page, 'settings-account');

  // Save: the no-password words, the passphrase's strength in plain words.
  await settings.getByRole('button', { name: 'Save My Account…' }).click();
  const save = page.getByRole('dialog', { name: 'Save My Account' });
  await expect(save.getByText(/anyone who has it is you/)).toBeVisible();
  await save.getByLabel('Passphrase').fill('abc');
  await expect(save.getByText(/^Weak:/)).toBeVisible();
  await save.getByLabel('Passphrase').fill('tide whale harbour lantern');
  await expect(save.getByText(/^Strong:/)).toBeVisible();
  await expect(save.getByText(/can’t be recovered/).first()).toBeVisible();
  await both(page, 'save-sheet');
  await pickFile(page, '/tmp/Kayra.beluga-account');
  await save.getByRole('button', { name: 'Save…' }).click();
  await expect(settings.getByText(/Account file saved today/)).toBeVisible();

  // Switch to the other account kept here.
  await settings.getByRole('button', { name: 'Switch' }).click();
  await expect(settings.getByText(/Never saved to an account file/)).toBeVisible();

  // Sign Out: what leaves, what stays, and Save My Account First… (this one was never saved).
  await settings.getByRole('button', { name: 'More for your account' }).click();
  await page.getByRole('menuitem', { name: 'Sign Out…' }).click();
  const out = page.getByRole('dialog', { name: /Sign Out of/ });
  await expect(out.getByText(/There is no password/)).toBeVisible();
  await expect(out.getByText(/Leaves this window:/)).toBeVisible();
  await expect(out.getByText(/Stays on/)).toBeVisible();
  await expect(out.getByRole('button', { name: 'Save My Account First…' })).toBeVisible();
  await both(page, 'sign-out-sheet');
  await out.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(settings).toHaveCount(0);

  // Signed out: the accounts to pick, Sign In with a File…, Start a New Account.
  const screen = page.getByRole('dialog', { name: 'Signed out' });
  await expect(screen).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Sign In with a File…' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Start a New Account' })).toBeVisible();
  await both(page, 'signed-out');

  // A locked file asks for its passphrase; the wrong one is refused in plain words.
  await pickFile(page, '/tmp/locked.beluga-account');
  await screen.getByRole('button', { name: 'Sign In with a File…' }).click();
  const pass = page.getByRole('dialog', { name: 'Enter the Passphrase' });
  await pass.getByLabel('Passphrase').fill('wrong');
  await pass.getByRole('button', { name: 'Sign In' }).click();
  await expect(pass.getByText('That passphrase doesn’t open this account file.'.replace('’', "'"))).toBeVisible();
  await pass.getByLabel('Passphrase').fill('whale');
  await pass.getByRole('button', { name: 'Sign In' }).click();
  await expect(screen).toHaveCount(0);

  // Forget the other account, from its •••.
  await page.keyboard.press('Meta+,');
  await settings.getByRole('button', { name: 'Account', exact: true }).click();
  await settings.getByRole('button', { name: 'More for Kayra at Ratel' }).click();
  await page.getByRole('menuitem', { name: 'Forget This Account…' }).click();
  const forget = page.getByRole('dialog', { name: 'Forget Kayra at Ratel?' });
  await forget.getByRole('button', { name: 'Forget', exact: true }).click();
  await expect(settings.getByText('No other accounts')).toBeVisible();
});

test('a changed account file is refused with its own words, and you stay signed out', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Account', exact: true }).click();
  await settings.getByRole('button', { name: 'More for your account' }).click();
  await page.getByRole('menuitem', { name: 'Sign Out…' }).click();
  await page.getByRole('dialog', { name: /Sign Out of/ }).getByRole('button', { name: 'Sign Out', exact: true }).click();
  const screen = page.getByRole('dialog', { name: 'Signed out' });
  await pickFile(page, '/tmp/changed.beluga-account');
  await screen.getByRole('button', { name: 'Sign In with a File…' }).click();
  await expect(screen).toBeVisible();
  await screen.getByRole('button', { name: 'Start a New Account' }).click();
  await expect(screen).toHaveCount(0);
});
