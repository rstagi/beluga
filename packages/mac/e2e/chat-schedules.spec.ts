import path from 'node:path';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';

/**
 * Chat schedules (plan "Chat schedules on Sentinel", BLG-399…401): a chat's Info panel lists the
 * sentinels that wake it, with Run Now and an on/off switch; '/schedule ' turns the message box into a
 * schedule with a When chip (BLG-1023), and Custom… opens the sheet; a scheduled chat's row has a clock mark. Screenshots go to .beluga/scratch/chat-schedules-*.png.
 */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const CHAT = 'Daily status';

/** A picture for the proof, with the terminal masked: its prompt is the real shell's, with personal data. */
const shoot = (page: Page, name: string) => page.screenshot({ path: path.join(shots, `chat-schedules-${name}.png`), mask: [page.locator('.xterm')] });

type Demo = { readonly endpoint: { readonly url: string; readonly token: string } };
const connect = (demo: Demo) => SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });

/** A chat in bob-api with one schedule that wakes it every day at 9:00 (made through the API, as the agent would). */
async function seed(demo: Demo): Promise<void> {
  const client = await connect(demo);
  // An off mark an older Beluga saved for the experiment changes nothing (BLG-1023).
  await client.api.session.setPrefs({ experiments: ['-chat-schedules'], folded: [] });
  const state = client.store.getState();
  const project = state.projects.find((p) => p.name === 'bob-api')!.id;
  const ws = (await client.api.workspaces.newChat(project, CHAT)) as string;
  const made = (await client.api.sentinel.create({ name: 'Morning status', trigger: { kind: 'schedule', every: 'day', at: '09:00', missed: 'skip' }, steps: [{ kind: 'chat', to: `${client.store.getState().selfId}/ws:${ws}`, text: 'Send XYZ' }] } as never)) as { id: string };
  await client.api.sentinel.pause(made.id, false);
  client.close();
}

async function openChat(page: Page): Promise<void> {
  await page.goto('/');
  // The demo's project starts folded.
  const show = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  await show.click();
  await sidebar(page).getByRole('button', { name: new RegExp(`^${CHAT}`) }).first().click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
}

test.describe.configure({ mode: 'serial' });

test('the Info panel lists the chat’s schedule; Run Now runs it and the switch turns it off', async ({ page, demo }) => {
  test.setTimeout(90_000);
  await seed(demo);
  await openChat(page);
  const row = inspector(page).locator('[data-schedule]');
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await expect(row).toContainText('Morning status');
  await expect(row).toContainText(/Every day at 9:00 · next/);
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  // The chat's row in the sidebar has the clock mark.
  await expect(sidebar(page).locator('[data-scheduled="on"]')).toHaveCount(1);
  await shoot(page, '01-info');

  await row.getByRole('button', { name: 'Run Morning status now' }).click();

  await row.getByRole('switch').click();
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await expect(row).toContainText('Every day at 9:00 · paused');
  await expect(sidebar(page).locator('[data-scheduled="off"]')).toHaveCount(1);
  await shoot(page, '02-off');

  // A click on the row opens the sentinel's page.
  await row.getByRole('button', { name: /Morning status/ }).first().click();
  await expect(page.locator('main').getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Morning status');
});

const box = (page: Page) => page.locator('textarea[data-composer]');
const composer = (page: Page) => page.locator('[data-chat-box]').filter({ has: page.locator('textarea[data-composer]') });

test('/schedule turns the box into a schedule: a banner says when, the When chip picks, Schedule makes it on', async ({ page }) => {
  test.setTimeout(90_000);
  await openChat(page);
  await box(page).fill('/schedule ');
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  await expect(box(page)).toHaveValue('');
  await expect(composer(page).getByRole('status')).toContainText('Sends this here tomorrow at 9:00');
  await box(page).fill('Check the build');
  await shoot(page, '03-mode');
  await composer(page).getByRole('button', { name: /^When: / }).click();
  await shoot(page, '04-when');
  await page.getByRole('menuitem', { name: /In 3 hours/ }).click();
  await expect(composer(page).getByRole('status')).toContainText(/Sends this here (today|tomorrow) at \d+:\d\d/);
  await composer(page).getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(box(page)).toHaveValue('');
  await expect(composer(page)).not.toHaveAttribute('data-mode', 'schedule');
  const row = inspector(page).locator('[data-schedule]').filter({ hasText: 'Check the build' });
  await expect(row).toContainText(/Once, .* · next/);
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await shoot(page, '05-made');
});

test('a time at the start of a schedule is its When on Space; esc gives the words back, a preset wins, Custom… opens at it', async ({ page }) => {
  test.setTimeout(90_000);
  // The page's clock: Thursday 14 January 2027, 08:00 here (later than the daemon's own now, so the moment is ahead).
  await page.clock.setFixedTime(new Date(2027, 0, 14, 8, 0));
  await openChat(page);
  const chip = composer(page).getByRole('button', { name: /^When: / });
  const schedule = composer(page).getByRole('button', { name: 'Schedule', exact: true });
  const banner = composer(page).getByRole('status');
  const timeChip = composer(page).locator('[data-time-chip]');
  /** A Space typed right after the time words, with the message already after them. */
  const spaceAfterTime = async (): Promise<void> => {
    await box(page).focus();
    await box(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(13, 13));
    await page.keyboard.type(' ');
  };
  await box(page).pressSequentially('/schedule in 10 minutes');
  // Not yet: the Space after the words makes them the When, with no question.
  await expect(timeChip).toHaveCount(0);
  await expect(banner).toContainText('tomorrow at 9:00');
  await box(page).pressSequentially(' ');
  await expect(timeChip).toHaveText('in 10 minutes');
  await expect(banner).toContainText('today at 8:10');
  await expect(chip).toHaveAccessibleName('When: Today at 8:10');
  // Only a time: nothing to send yet.
  await expect(schedule).toBeDisabled();
  await box(page).pressSequentially('check the nightly build');
  await expect(box(page)).toHaveValue('in 10 minutes check the nightly build');
  await expect(timeChip).toHaveText('in 10 minutes');
  await expect(schedule).toBeEnabled();
  await shoot(page, '08-words');

  // Custom… takes the message and the time apart.
  await chip.click();
  await page.getByRole('menuitem', { name: /Custom/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Schedule a Message' });
  await expect(sheet.getByRole('textbox', { name: 'Message' })).toHaveValue('check the nightly build');
  await expect(sheet.getByRole('radio', { name: 'In an amount of time' })).toBeChecked();
  await expect(sheet.getByRole('spinbutton', { name: 'How many' })).toHaveValue('10');
  await shoot(page, '09-custom-words');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // A preset picked wins over the words: they're words again, until a Space right after them.
  await chip.click();
  await page.getByRole('menuitem', { name: /Tomorrow morning/ }).click();
  await expect(banner).toContainText('tomorrow at 9:00');
  await expect(timeChip).toHaveCount(0);
  await spaceAfterTime();
  await expect(timeChip).toHaveText('in 10 minutes');
  await expect(banner).toContainText('today at 8:10');

  // esc gives the words back and the box stays a schedule; typing on doesn't read them again.
  await box(page).press('Escape');
  await expect(timeChip).toHaveCount(0);
  await expect(banner).toContainText('tomorrow at 9:00');
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  await box(page).press('End');
  await box(page).pressSequentially(' tonight ');
  await expect(timeChip).toHaveCount(0);
  // A Space right after them does.
  await spaceAfterTime();
  await expect(timeChip).toHaveText('in 10 minutes');

  await schedule.click();
  await expect(box(page)).toHaveValue('');
  const row = inspector(page).locator('[data-schedule]').filter({ hasText: 'check the nightly build' });
  await expect(row).toContainText('Once, Thu 14 Jan 8:10 · next');
  await expect(row).not.toContainText('in 10 minutes');
});

test('esc leaves the mode; Custom… opens the sheet with the words, and making it there clears the box', async ({ page }) => {
  test.setTimeout(90_000);
  await openChat(page);
  await box(page).fill('/schedule ');
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  await page.keyboard.press('Escape');
  await expect(composer(page)).not.toHaveAttribute('data-mode', 'schedule');

  // Schedule is one of the modes, beside Act and the plans; Act takes the box back.
  await composer(page).getByRole('button', { name: /^Mode: / }).click();
  await shoot(page, '07-modes');
  await page.getByRole('menuitem', { name: /^Schedule/ }).click();
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  // One chip while scheduling: the When chip takes the mode chip's place, and Send Now Instead takes the box back.
  await expect(composer(page).getByRole('button', { name: /^Mode: / })).toHaveCount(0);
  await composer(page).getByRole('button', { name: /^When: / }).click();
  await page.getByRole('menuitem', { name: /Send Now Instead/ }).click();
  await expect(composer(page)).not.toHaveAttribute('data-mode', 'schedule');

  await box(page).fill('/schedule Weekly recap');
  await composer(page).getByRole('button', { name: /^When: / }).click();
  await page.getByRole('menuitem', { name: /Custom/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Schedule a Message' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: 'Message' })).toHaveValue('Weekly recap');
  await sheet.getByRole('radio', { name: 'Repeats' }).click();
  await shoot(page, '06-custom');
  await sheet.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(box(page)).toHaveValue('');
  await expect(inspector(page).locator('[data-schedule]').filter({ hasText: 'Weekly recap' })).toContainText(/Every day at 9:00/);
});

test('a time is read only at the start of a schedule: never in an ordinary message, never later in the words; a second esc leaves', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.setFixedTime(new Date(2027, 0, 14, 8, 0));
  await openChat(page);
  const timeChip = composer(page).locator('[data-time-chip]');
  await box(page).pressSequentially('in 10 minutes check the nightly build');
  await expect(composer(page)).not.toHaveAttribute('data-mode', 'schedule');
  await expect(composer(page).locator('mark[data-kind="time"]')).toHaveCount(0);
  await shoot(page, '10-ordinary');

  await box(page).fill('');
  await box(page).pressSequentially('/schedule check the build in 10 minutes ');
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  await expect(timeChip).toHaveCount(0);

  await box(page).fill('');
  await box(page).pressSequentially('in 10 minutes ');
  await expect(timeChip).toHaveText('in 10 minutes');
  // The chip has grown in.
  await timeChip.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await shoot(page, '11-chip');
  await box(page).press('Escape');
  await expect(timeChip).toHaveCount(0);
  await expect(composer(page)).toHaveAttribute('data-mode', 'schedule');
  await box(page).press('Escape');
  await expect(composer(page)).not.toHaveAttribute('data-mode', 'schedule');
  await expect(box(page)).toHaveValue('in 10 minutes ');
});
