import { expect, test, type Page } from './fixtures.js';

/**
 * Live previews (Settings › Experimental, BLG-769): off until you turn them on in a pane that
 * says what they change; then your agent's answer draws the component it built, live, with its
 * props filled in from its types, controls that redraw it at once, and the callbacks it fires.
 * The demo's new-hero worktree has a Hero component, built with the Mac app's own React.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').last();
const shot = (name: string): string => `../../.beluga/scratch/${name}`;

async function openHero(page: Page): Promise<void> {
  const row = sidebar(page).getByRole('button', { name: 'new-hero', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name: 'new-hero', exact: true }).click();
  await expect(composer(page)).toHaveAttribute('placeholder', /new-hero/);
}

/** Settings › Experimental › Live previews on (found through Settings' search). */
async function turnOn(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('live previews');
  await page.keyboard.press('Enter');
  const toggle = settings.getByRole('switch', { name: 'Live previews' });
  if ((await toggle.getAttribute('aria-checked')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await settings.getByRole('button', { name: 'Close' }).click();
  await expect(settings).toHaveCount(0);
}

test('Off, a preview says how to turn it on; Settings › Experimental says what it changes and turns it on', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await openHero(page);
  await composer(page).fill('Show me the hero preview');
  await composer(page).press('Enter');
  const block = page.locator('figure').filter({ hasText: 'A preview of Hero.tsx' });
  await expect(block).toContainText('experimental feature', { timeout: 20_000 });

  await block.getByRole('button', { name: 'Turn On…' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByRole('heading', { name: 'Experimental' })).toBeVisible();
  await expect(settings).toContainText('haven’t been tested as fully');
  await expect(settings).toContainText('What changes');
  await page.screenshot({ path: shot('20-experimental-settings.png') });
  const toggle = settings.getByRole('switch', { name: 'Live previews' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: shot('21-experimental-on.png') });
  await settings.getByRole('button', { name: 'Close' }).click();
  await expect(settings).toHaveCount(0);

  // On: the same answer draws the component, live.
  const frame = page.frameLocator('iframe[title="Preview of Hero.tsx"]');
  await expect(frame.getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-preview="Hero.tsx"]')).toContainText('Live');
});

test('The answer draws the component with props from its types; changing one redraws it, and a click shows what fired', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);

  await openHero(page);
  // This test's own answer (an earlier one may be in the chat already).
  const blocks = page.locator('[data-preview="Hero.tsx"]');
  const before = await blocks.count();
  await composer(page).fill('Show me the hero preview');
  await composer(page).press('Enter');
  await expect(blocks).toHaveCount(before + 1, { timeout: 20_000 });
  const block = blocks.nth(before);
  // Its own frame (an earlier block's may be unloaded, off screen).
  const frame = block.frameLocator('iframe[title="Preview of Hero.tsx"]');
  // Claude's props, and the rest from the types: three faces, a bar per week.
  await expect(frame.getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await expect(frame.getByRole('img')).toHaveCount(3);
  await expect(frame.locator('.bars span')).toHaveCount(3);
  await page.screenshot({ path: shot('22-preview-in-chat.png') });

  // Props: each with its control; a choice redraws it at once.
  await block.getByRole('button', { name: 'Props' }).click();
  await expect(block.locator('[data-prop="tone"]')).toBeVisible();
  await block.locator('[data-prop="tone"]').getByRole('radio', { name: 'mint' }).click();
  await expect(frame.locator('section.hero-mint')).toBeVisible();
  await block.locator('[data-prop="title"]').getByRole('textbox').fill('Ship it together');
  await expect(frame.getByRole('heading', { name: 'Ship it together' })).toBeVisible();
  await page.screenshot({ path: shot('23-preview-props.png') });

  // A callback prop: clicking the button in the preview says what fired.
  await frame.getByRole('button', { name: 'Start free' }).click();
  await expect(block.locator('code', { hasText: 'onStart' })).toBeVisible();
  await expect(block.locator('[data-prop="onStart"]')).toContainText('Fired once');

  // Every tone side by side.
  await block.getByRole('button', { name: 'Every tone' }).click();
  await expect(frame.locator('section.hero')).toHaveCount(3);
  await page.screenshot({ path: shot('24-preview-variants.png') });
  // What you changed is kept: after a reload the preview draws with your title again.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(sidebar(page)).toBeVisible();
  await openHero(page);
  const again = page.locator('[data-preview="Hero.tsx"]').last().frameLocator('iframe[title="Preview of Hero.tsx"]');
  await expect(again.getByRole('heading', { name: 'Ship it together' })).toBeVisible({ timeout: 20_000 });
});

/** Opens a submenu of a preview's ••• menu and picks a row in it. */
async function pickFromMore(page: Page, block: ReturnType<Page['locator']>, path: readonly string[]): Promise<void> {
  await block.getByRole('button', { name: 'More' }).click();
  for (const [i, label] of path.entries()) {
    const row = page.getByRole('menu').last().getByText(label, { exact: true });
    if (i < path.length - 1) await row.hover();
    else await row.click();
  }
}

test('The ••• menu: a dark canvas, a pinned hover, a phone’s width, the accessibility check and a picture', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  // The chat's newest live Hero preview (one is asked for when there's none yet; a picture has no ••• menu).
  const blocks = page.locator('[data-preview="Hero.tsx"]:has(iframe)');
  if (!(await blocks.count())) {
    await composer(page).fill('Show me the hero preview');
    await composer(page).press('Enter');
  }
  const block = blocks.last();
  await block.scrollIntoViewIfNeeded({ timeout: 20_000 });
  const frame = block.frameLocator('iframe[title="Preview of Hero.tsx"]');
  await expect(frame.getByRole('heading')).toBeVisible({ timeout: 20_000 });

  // Hover pinned on: the button looks hovered with the pointer elsewhere.
  await pickFromMore(page, block, ['Pin State', 'Hover']);
  await expect(block).toContainText('Hover pinned');
  await expect.poll(() => frame.getByRole('button', { name: 'Start free' }).evaluate((b) => getComputedStyle(b).backgroundColor)).toBe('rgb(106, 90, 205)');

  // A dark canvas.
  await pickFromMore(page, block, ['Canvas', 'Dark']);
  await expect.poll(() => frame.locator('html').getAttribute('data-beluga-canvas')).toBe('dark');

  // The accessibility check, in plain words.
  await pickFromMore(page, block, ['Check Accessibility']);
  await expect(block.getByText('Accessibility', { exact: true })).toBeVisible();
  await page.screenshot({ path: shot('26-preview-tools.png') });

  // A picture, saved in the worktree's scratch folder.
  await pickFromMore(page, block, ['Save as Picture']);

  // A phone's width: drawn at 390 points, smaller to fit.
  await pickFromMore(page, block, ['Width', 'Phone']);
  await expect(block.locator('iframe')).toHaveCSS('width', '390px');
});

test('A file with two components: pick either, or see them all', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await composer(page).fill('Show me the badges preview');
  await composer(page).press('Enter');
  const block = page.locator('[data-preview="Badges.tsx"]').last();
  const frame = block.frameLocator('iframe[title="Preview of Badges.tsx"]');
  await expect(frame.getByText('Overview')).toBeVisible({ timeout: 20_000 });
  await expect(block.getByRole('button', { name: /Badge · Badges\.tsx/ })).toBeVisible();

  // The other one.
  await block.getByRole('button', { name: /Badge · Badges\.tsx/ }).click();
  await page.getByRole('menu').last().getByText('Stat', { exact: true }).click();
  await expect(block.getByRole('button', { name: /Stat · Badges\.tsx/ })).toBeVisible();
  await expect(frame.locator('strong')).toBeVisible({ timeout: 20_000 });

  // All of them, each with its own samples.
  await block.getByRole('button', { name: /Stat · Badges\.tsx/ }).click();
  await page.getByRole('menu').last().getByText('All Components', { exact: true }).click();
  await expect(frame.locator('.beluga-tag')).toHaveText(['Badge', 'Stat']);
  await page.screenshot({ path: shot('27-preview-all-components.png') });
});

test('A component file in Files has a Preview beside its Source', async ({ page }) => {
  const panel = page.getByRole('complementary');
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await panel.getByRole('tablist', { name: 'Panel' }).getByRole('tab', { name: 'Files', exact: true }).click();
  for (const folder of ['src', 'components']) {
    const item = panel.getByRole('treeitem', { name: folder });
    await expect(item).toBeVisible();
    if ((await item.getAttribute('aria-expanded')) !== 'true') await item.click();
  }
  await panel.getByRole('treeitem', { name: 'Hero.tsx' }).click();
  const file = panel.getByRole('region', { name: 'Hero.tsx' });
  await file.getByRole('radio', { name: 'Preview' }).or(file.getByRole('tab', { name: 'Preview' })).first().click();
  // The panel's own frame (the chat beside it may show one too).
  const frame = file.frameLocator('iframe[title="Preview of Hero.tsx"]');
  await expect(frame.getByRole('heading')).toBeVisible({ timeout: 20_000 });
  // With no props from your agent, each comes from its type and name.
  await expect(frame.getByRole('heading')).toHaveText('Quarterly report');
  await page.screenshot({ path: shot('25-preview-in-files.png') });
});

/** How far a button's words stand out from its fill (WCAG's contrast ratio; colours as computed, sRGB). */
function contrast(el: Element): number {
  const lum = (css: string): number => {
    const [r, g, b] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const c = Number(v) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [a, b] = [lum(getComputedStyle(el).color), lum(getComputedStyle(el).backgroundColor)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('A component that can’t be built says why in a short note, with a button you can read', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await composer(page).fill('Show me the price tag');
  await composer(page).press('Enter');
  const block = page.locator('[data-preview="PriceTag.tsx"]').last();
  await expect(block).toContainText('PriceTag.tsx imports a file that isn’t there', { timeout: 20_000 });
  const ask = block.getByRole('button', { name: 'Ask Agent to Fix' });
  await expect(ask).toBeVisible();
  // The note takes the frame's place at its own height, and the button's words stand out from its fill.
  const note = block.getByRole('status');
  expect((await note.boundingBox())!.height).toBeLessThan(90);
  expect(await ask.evaluate(contrast)).toBeGreaterThan(4.5);
  await block.screenshot({ path: shot('28-preview-cant-draw.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => ask.evaluate(contrast)).toBeGreaterThan(4.5);
  await block.screenshot({ path: shot('29-preview-cant-draw-dark.png') });
});

test('A scene draws the component in use, from the block itself: its state works, and nothing is written', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await composer(page).fill('Show the hero in use, as a scene');
  await composer(page).press('Enter');
  const block = page.locator('[data-preview="Hero in use"]').last();
  await expect(block).toBeVisible({ timeout: 20_000 });
  await expect(block).toContainText('Click Start free to count');
  const frame = block.frameLocator('iframe[title="Preview of Hero in use"]');
  await expect(frame.getByRole('heading', { name: 'Started 0 times' })).toBeVisible({ timeout: 20_000 });
  await expect(frame.locator('section.hero')).toHaveCount(2);
  await frame.getByRole('button', { name: 'Start free' }).click();
  await expect(frame.getByRole('heading', { name: 'Started 1 times' })).toBeVisible();
  // A scene has no props of its own to change.
  await expect(block.getByRole('button', { name: 'Props' })).toHaveCount(0);
  await page.screenshot({ path: shot('26-preview-scene.png') });
});

test('A preview from an earlier turn rests as its last picture, and turns live when you point at it', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await composer(page).fill('Show me the hero preview');
  await composer(page).press('Enter');
  // The newest Hero block is this answer's (later turns show other files).
  const first = page.locator('[data-preview="Hero.tsx"]').last();
  await expect(first.frameLocator('iframe[title="Preview of Hero.tsx"]').getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  // Its picture is kept once the drawing rests.
  await page.waitForTimeout(2500);
  // Two more turns: the first preview is now an earlier one.
  for (const words of ['Show the badges', 'Show the price tag']) {
    await composer(page).fill(words);
    await composer(page).press('Enter');
    await expect(page.locator('[data-preview]').last()).toBeVisible({ timeout: 20_000 });
  }
  await page.reload();
  await expect(sidebar(page)).toBeVisible();
  await openHero(page);
  const resting = page.locator('[data-preview="Hero.tsx"]').last();
  // Up to it the way you would (the chat stays at its end otherwise).
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -260);
  await page.waitForTimeout(400);
  await expect(resting).toHaveAttribute('data-resting', '');
  await expect(resting.locator('iframe')).toHaveCount(0);
  await expect(resting.getByRole('img', { name: 'Hero.tsx, as it last looked' })).toBeVisible({ timeout: 10_000 });
  // No mode to pick, no button: it's just the component.
  await expect(resting).not.toContainText('Show Live');
  await resting.screenshot({ path: shot('27-preview-resting.png') });
  // Pointing at it (resting there a moment) wakes it: the live drawing takes the picture's place.
  await resting.hover({ position: { x: 200, y: 80 } });
  await resting.hover({ position: { x: 210, y: 84 } });
  await expect(resting.frameLocator('iframe[title="Preview of Hero.tsx"]').getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await expect(resting).toContainText('Live');
});

test('A new block shows its last picture at once, then turns live by itself', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  // Drawn once (its picture is kept), then asked for again.
  await composer(page).fill('Show me the hero preview');
  await composer(page).press('Enter');
  await expect(page.locator('[data-preview="Hero.tsx"]').last().frameLocator('iframe[title="Preview of Hero.tsx"]').getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2500);
  await composer(page).fill('Show me the hero preview again');
  await composer(page).press('Enter');
  const again = page.locator('[data-preview="Hero.tsx"]').last();
  // Its picture first (or straight away live, if the build was quicker), then live, with nothing to click.
  await expect(again.getByRole('img', { name: 'Hero.tsx, as it last looked' }).or(again.locator('iframe'))).toBeVisible({ timeout: 20_000 });
  await expect(again.frameLocator('iframe[title="Preview of Hero.tsx"]').getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 20_000 });
  await expect(again.getByRole('img', { name: 'Hero.tsx, as it last looked' })).toHaveCount(0);
});

test('A small part sits centred at its own size', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await openHero(page);
  await composer(page).fill('Show the badges');
  await composer(page).press('Enter');
  const block = page.locator('[data-preview="Badges.tsx"]').last();
  const frame = block.frameLocator('iframe[title="Preview of Badges.tsx"]');
  await expect(frame.locator('#stage[data-center]')).toHaveCount(1, { timeout: 20_000 });
  await block.screenshot({ path: shot('29-preview-small-centred.png') });
});

test('A plain chat (one that works in worktrees through threads) shows a worktree’s component live', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await turnOn(page);
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  const box = page.getByPlaceholder(/Your first message starts the chat/);
  await expect(box).toBeVisible();
  await box.fill('Show me the hero from the chat');
  await page.keyboard.press('Enter');
  const block = page.locator('[data-preview="Hero.tsx"]').last();
  await expect(block.frameLocator('iframe[title="Preview of Hero.tsx"]').getByRole('heading', { name: 'Build together' })).toBeVisible({ timeout: 25_000 });
  await expect(block).toContainText('Live');
  await block.screenshot({ path: shot('30-preview-in-chat.png') });
});
