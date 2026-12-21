import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { openGroupChat, newWorktreeNoChat } from './helpers.js';

/**
 * Child threads in the Mac app (BLG-166 to BLG-168): the demo's agent starts real threads through
 * the real tools. Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const shots = process.env.BELUGA_SHOTS_DIR;
/** A screenshot, and a beat on it so that the recording shows the same moment. */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.screenshot({ path: `${shots}/${name}.png` });
  await page.waitForTimeout(1500);
}

/** The demo's project starts folded, with only the chat you're in. */
async function unfold(page: Page): Promise<void> {
  const show = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  if (await show.isVisible()) await show.click();
}

/** How far left of the agent's message text the first 'Started thread' line starts, in pixels. */
function textOffset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const line = document.querySelector('[data-thread-start]')?.firstElementChild;
    const body = document.querySelector('[data-turn]')?.children[1];
    if (!line || !body) return Number.NaN;
    return Math.round(body.getBoundingClientRect().left - line.getBoundingClientRect().left);
  });
}

async function startParent(page: Page, name: string, threads: string): Promise<void> {
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().hover();
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByLabel('Worktree name').fill(name);
  await composer(page).fill(`start threads: ${threads}`);
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  await expect(sidebar(page).getByRole('button', { name, exact: true })).toBeVisible({ timeout: 20_000 });
}

test.describe.configure({ mode: 'serial' });
test.use({ video: process.env.BELUGA_SHOTS_DIR ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });

test('with threads off, no row has a mark', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  // A chat that is on the screen twice: in its project, and unread.
  await startParent(page, 'e2e-off', 'none=claude:finish now');
  await openGroupChat(page);
  await unfold(page);
  await expect(sidebar(page).getByRole('button', { name: 'e2e-off', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('region', { name: 'Unread' }).getByRole('button', { name: /^e2e-off · / })).toBeVisible({ timeout: 40_000 });
  await expect(sidebar(page).locator('[data-harness]')).toHaveCount(0);
  await shot(page, 'flag-off');
});

test('a row shows its harness, and its threads are in the panel and under its row in the sidebar', async ({ page, demo }) => {
  test.setTimeout(120_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await client.api.session.setPrefs({ agentThreads: true });
  client.close();
  await page.goto('/');
  await startParent(page, 'e2e-parent', 'one=codex:finish now; two=opencode:finish now; three=claude:finish now; four=claude:keep working; five=claude:keep working');

  await unfold(page);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const row = (title: string) => inspector.locator('[data-thread-row]').filter({ has: page.getByRole('button', { name: new RegExp(`^Open ${title},`) }) });
  // The panel turns to Changes when the new worktree's setup leaves a file: back to Info then.
  await expect(async () => {
    await page.getByRole('tab', { name: 'Info', exact: true }).click();
    await expect(inspector.getByRole('heading', { name: 'Threads · 2 running' })).toBeVisible({ timeout: 2_000 });
    for (const [title, harness] of [['one', 'codex'], ['two', 'opencode'], ['three', 'claude']] as const) {
      await expect(row(title)).toHaveAttribute('data-state', 'done', { timeout: 2_000 });
      await expect(row(title).locator(`[data-harness="${harness}"]`)).toBeVisible({ timeout: 2_000 });
    }
  }).toPass({ timeout: 60_000 });

  // The parent's row speaks for them: it works while they do. They sit under it (the working ones, then the
  // last two finished), and nowhere else: not as rows of their own in the project.
  const parent = sidebar(page).getByRole('button', { name: 'e2e-parent', exact: true });
  await expect(parent.locator('[data-harness="claude"]')).toBeVisible();
  const family = sidebar(page).getByRole('group', { name: 'Threads of e2e-parent' }).last();
  await expect(family.locator('[data-thread-row="thread"][data-state="running"]')).toHaveCount(2);
  await expect(family.locator('[data-thread-row="thread"][data-state="done"]')).toHaveCount(2);
  for (const name of ['one', 'two', 'three', 'four', 'five']) await expect(sidebar(page).getByRole('button', { name: new RegExp(`^${name}( ·|$)`) })).toHaveCount(0);
  await shot(page, 'sidebar-threads-under-chat');

  // In a thread, its own row under the parent is the selected one, even a finished one the list had tucked away.
  await row('one').getByRole('button', { name: /^Open one/ }).click();
  await expect(page.locator('[data-started-by]')).toContainText('Started by e2e-parent');
  await expect(family.getByRole('button', { name: /^Thread one,/ })).toHaveClass(/selected/);
  await expect(parent).not.toHaveClass(/selected/);
  await shot(page, 'sidebar-in-a-thread');
});

test('the panel lists the children, Stop stops one, and Stop All the rest', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await unfold(page);
  await sidebar(page).getByRole('button', { name: 'e2e-parent', exact: true }).click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Threads · 2 running' })).toBeVisible();
  const row = (title: string) => inspector.locator('[data-thread-row]').filter({ has: page.getByRole('button', { name: new RegExp(`^Open ${title},`) }) });
  await expect(row('four')).toHaveAttribute('data-state', 'running');
  await shot(page, 'panel-parent');

  // The keyboard reaches open, then Stop; Stop replaces the timer.
  await row('four').getByRole('button', { name: /^Open four/ }).focus();
  await page.keyboard.press('Tab');
  await expect(row('four').getByRole('button', { name: 'Stop four' })).toBeFocused();
  await expect(row('four').getByRole('button', { name: 'Stop four' })).toHaveCSS('opacity', '1');
  await shot(page, 'panel-stop-focus');

  // Stop one: its sibling goes on, and the parent hears of it.
  await page.keyboard.press('Enter');
  await expect(row('four')).toHaveAttribute('data-state', 'stopped', { timeout: 20_000 });
  await expect(row('five')).toHaveAttribute('data-state', 'running');
  await expect(inspector.getByRole('heading', { name: 'Threads · 1 running' })).toBeVisible();
  await expect(row('four').getByRole('button', { name: 'Stop four' })).toHaveCount(0);
  const report = page.getByText(/1 child thread reported: four \(stopped\)/);
  await expect(report).toBeVisible({ timeout: 20_000 });
  // Past the wake's 2 s batch: still one report, the sibling still works.
  await page.waitForTimeout(3000);
  await expect(report).toHaveCount(1);
  await expect(row('five')).toHaveAttribute('data-state', 'running');
  await shot(page, 'panel-one-stopped');

  // Stop All needs no second action.
  await inspector.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: 'Stop All Running' }).click();
  await expect(row('five')).toHaveAttribute('data-state', 'stopped', { timeout: 20_000 });
  await expect(inspector.getByRole('heading', { name: 'Threads', exact: true })).toBeVisible();

  // A child shows its parent, which opens it.
  await row('five').getByRole('button', { name: /^Open five/ }).click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const up = inspector.getByRole('button', { name: 'Open the parent chat, e2e-parent' });
  await expect(up).toBeVisible();
  await expect(inspector.locator('[data-thread-row="parent"]')).toContainText('Idle');
  await shot(page, 'panel-child');
  await up.click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  await expect(inspector.getByRole('button', { name: /^Open five/ })).toBeVisible();
});

test('a child says who started it, and its first message is not yours', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await unfold(page);
  await sidebar(page).getByRole('button', { name: 'e2e-parent', exact: true }).click();
  // The parent's one line for each thread, with a way to it.
  const line = page.locator('[data-thread-start]').filter({ hasText: 'five' });
  await expect(line).toBeVisible();
  // The line starts where the agent's text starts, at the wide and the narrow width (Kayra's review of PR 369).
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await line.scrollIntoViewIfNeeded();
    await shot(page, `parent-line-${width}`);
    await expect.poll(() => textOffset(page)).toBe(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await line.getByRole('button', { name: 'five' }).click();

  await expect(page.locator('[data-started-by]')).toContainText('Started by e2e-parent');
  await expect(page.locator('[data-sent-by]').first()).toHaveText('Sent by e2e-parent’s agent');
  await expect(page.locator('[data-mine="true"]')).toHaveCount(0);
  await shot(page, 'child-chat');

  // A person's message in a child runs here, as in any chat.
  await composer(page).fill('hello from a person');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-mine="true"]').filter({ hasText: 'hello from a person' })).toBeVisible();
  await shot(page, 'child-person');

  // The line opens the parent (tests/threads-delivery.test.ts: a person's turn does not wake it).
  await page.locator('[data-started-by]').getByRole('button', { name: 'e2e-parent' }).click();
  await expect(page.locator('[data-started-by]')).toHaveCount(0);
  await expect(page.locator('[data-thread-start]').filter({ hasText: 'five' })).toBeVisible();
});

test('deleting the parent takes its threads, and says so', async ({ page, demo }) => {
  test.setTimeout(60_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await unfold(page);
  const parent = sidebar(page).getByRole('button', { name: 'e2e-parent', exact: true });
  await parent.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Delete…/ }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask.locator('[data-family-notice]')).toContainText('Its 5 threads are deleted with it');
  await expect(ask.getByRole('checkbox', { name: /thread/ })).toHaveCount(0);
  // The demo's setup leaves a file of its own in each, so the dialog names them and leads with Archive.
  await expect(ask.locator('[data-family-notice]')).toContainText('Work you would lose in these threads', { timeout: 20_000 });
  await ask.getByRole('button', { name: 'Delete Anyway' }).click();
  await expect(ask).toHaveCount(0);
  await expect(parent).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.thread?.parentTitle === 'e2e-parent').length, { timeout: 30_000 }).toBe(0);
  client.close();
});

test('a native sub-agent and the threads share one row and one running count; the sub-agent has no Stop', async ({ page, demo }) => {
  test.setTimeout(120_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await client.api.session.setPrefs({ agentThreads: true });
  await page.goto('/');
  await startParent(page, 'e2e-family', 'scout=claude:keep working; notes=codex:finish now');
  await unfold(page);
  const group = sidebar(page).getByRole('group', { name: 'Threads of e2e-family' });

  // A Claude Code session in the parent's folder starts a native sub-agent (as e2e/subagents.spec.ts does).
  // Made, not only on its way (no folder yet).
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).some((w) => w.name === 'e2e-family' && !w.pending), { timeout: 20_000 }).toBe(true);
  const cwd = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === 'e2e-family')!.path;
  client.close();
  const sid = '7b1c2d3e-4f50-4a6b-9c7d-8e9f00a1b2c4';
  const agent = 'b4e0d2f18c3e';
  const folder = path.join(process.env.BELUGA_CLAUDE_HOME!, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(path.join(folder, sid, 'subagents'), { recursive: true });
  const now = Date.now();
  const iso = (ms: number): string => new Date(ms).toISOString();
  const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
  writeFileSync(
    path.join(folder, `${sid}.jsonl`),
    line({ type: 'user', timestamp: iso(now - 4000), sessionId: sid, cwd, message: { role: 'user', content: 'Map the pairing screens' } }) +
      line({ type: 'assistant', timestamp: iso(now - 3000), sessionId: sid, cwd, message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_F', name: 'Agent', input: { description: 'Find the pairing screens', subagent_type: 'Explore', run_in_background: true } }] } }),
  );
  writeFileSync(path.join(folder, sid, 'subagents', `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'Find the pairing screens', toolUseId: 'toolu_F', requestShape: 'background', model: 'sonnet' }));
  writeFileSync(
    path.join(folder, sid, 'subagents', `agent-${agent}.jsonl`),
    line({ type: 'user', timestamp: iso(now - 2500), sessionId: sid, agentId: agent, isSidechain: true, cwd, message: { role: 'user', content: 'Find the pairing screens' } }) +
      line({ type: 'assistant', timestamp: iso(now - 2000), sessionId: sid, agentId: agent, isSidechain: true, cwd, message: { role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'Pairing' } }] } }),
  );

  // The fold holds the sub-agent, with its harness mark and state, and no thread.
  const native = group.getByRole('button', { name: /^Sub-agent Find the pairing screens, Running/ });
  await expect(native).toBeVisible({ timeout: 25_000 });
  await expect(native.locator('[data-family-kind="agent"][data-harness]')).toBeVisible();
  await expect(native).toContainText('sub-agent');
  await expect(group.getByRole('button', { name: 'scout', exact: true })).toHaveCount(0);
  await shot(page, 'unified-fold');

  // The panel: the same rows, one count for both, and Stop only on the thread.
  await sidebar(page).getByRole('button', { name: 'e2e-family', exact: true }).click();
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Threads · 2 running' })).toBeVisible({ timeout: 20_000 });
  const nativeRow = inspector.locator('[data-thread-row="agent"]');
  await expect(nativeRow).toContainText('sub-agent');
  await expect(nativeRow.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
  await expect(inspector.locator('[data-thread-row="thread"]').filter({ hasText: 'scout' }).getByRole('button', { name: 'Stop scout' })).toHaveCount(1);
  await shot(page, 'unified-panel');
});
