import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    dims.scrollWidth,
    `${label}: scrollWidth (${dims.scrollWidth}) must be <= innerWidth (${dims.innerWidth})`
  ).toBeLessThanOrEqual(dims.innerWidth);
}

test('Multiplayer blind ranking -> manual reveal -> live reactions, fan poll, 9:16 story PNG, & rematch', async ({
  browser,
  baseURL,
}) => {
  const hostCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const guestCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  const hostPage = await hostCtx.newPage();
  const guestPage = await guestCtx.newPage();

  const pageErrors: string[] = [];
  hostPage.on('pageerror', (err) => pageErrors.push(`HOST: ${err.message}`));
  guestPage.on('pageerror', (err) => pageErrors.push(`GUEST: ${err.message}`));

  try {
    // 1. Host signs in locally & launches a 6-item room via Paste List
    await hostPage.goto(`${baseURL}/create`);
    await hostPage.locator('.header-signin-link').click();
    const authDialog = hostPage.locator('dialog.auth-dialog');
    await authDialog.getByRole('button', { name: /Continue with Google/i }).click();
    await expect(authDialog).not.toBeVisible();

    await hostPage.getByRole('button', { name: 'Clear', exact: true }).click();
    await hostPage.getByRole('button', { name: 'Paste List' }).click();
    await hostPage
      .locator('.bulk-paste-box textarea')
      .fill("In-N-Out Burger\nChick-fil-A\nTaco Bell\nPopeyes\nWendy's\nSubway");
    await hostPage.getByRole('button', { name: 'Import Items' }).click();
    await hostPage.locator('input[placeholder*="Fast Food"]').fill('Friday Fast Food Showdown');

    await hostPage.getByRole('button', { name: /Launch War Room/i }).click();
    await hostPage.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomUrl = hostPage.url();
    const roomCode = roomUrl.split('/r/')[1]!;

    // 2. Regression guard: clicking an empty tier row must NOT accidentally place an item
    await hostPage.locator('[data-tier-row="S"] .tier-dropzone').click();
    await expect(hostPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(0);

    // Desktop ranks via keyboard hotkeys and locks in (mobile dock stays hidden on desktop)
    await expect(hostPage.locator('.quick-tier-dock')).toBeHidden();
    for (const key of ['s', 's', 'a', 'b', 'c', 'f']) {
      await hostPage.keyboard.press(key);
    }
    await hostPage.locator('[data-lock-btn]').click();
    await expect(hostPage.locator('.locked-waiting-banner')).toBeVisible();

    // 3. Mobile guest joins with zero signup
    await guestPage.goto(roomUrl);
    await guestPage.locator('input[placeholder*="Jordan"]').fill('MobileJordan');
    await guestPage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(guestPage.locator('[data-lock-progress]')).toContainText('1/2');
    await assertNoHorizontalOverflow(guestPage, 'ranking-mobile');

    // Regression guard: mobile Skip advances without jumping back to item #1
    const firstDockTitle = await guestPage.locator('.quick-dock-title').textContent();
    await guestPage.locator('[data-quick-skip]').click();
    const secondDockTitle = await guestPage.locator('.quick-dock-title').textContent();
    expect(secondDockTitle).not.toBe(firstDockTitle);
    await guestPage.getByRole('button', { name: 'Previous unranked item' }).click();

    // Guest ranks via 1-tap bottom dock (In-N-Out in F-Tier -> wildest hot take) and locks in
    for (const tier of ['F', 'S', 'B', 'A', 'D', 'F'] as const) {
      await guestPage.locator(`[data-quick-tier="${tier}"]`).click();
    }
    await guestPage.locator('[data-lock-btn]').click();
    await expect(guestPage.locator('.locked-waiting-banner')).toBeVisible();

    // 4. Manual reveal with confirmation modal updates both clients via live polling
    await hostPage.locator('[data-reveal-now-btn]').click();
    await hostPage.locator('dialog.confirm-dialog [data-confirm-reveal-btn]').click();

    await expect(hostPage.locator('.tier-board.is-revealed')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.locator('.tier-board.is-revealed')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.locator('[data-superlative="wildestHotTake"]')).toContainText(
      'In-N-Out Burger'
    );
    await assertNoHorizontalOverflow(guestPage, 'reveal-mobile');

    // 5. Vote breakdown modal renders both players' votes
    await hostPage.locator('.tier-board button.item-tile').first().click();
    const inspectDialog = hostPage.locator('dialog.inspect-dialog');
    await expect(inspectDialog.locator('.inspect-vote-row')).toHaveCount(2);
    await expect(inspectDialog).toContainText('MobileJordan');
    await inspectDialog.getByRole('button', { name: 'Close item breakdown' }).click();
    await expect(inspectDialog).not.toBeVisible();

    // 6. Live reaction chirp & fan poll vote mutate state
    await guestPage.locator('[data-reaction="CRIMINAL"]').click();
    await expect(guestPage.locator('[data-reaction="CRIMINAL"] .chirp-count')).toHaveText('1');

    const firstBestBtn = guestPage.locator('[data-fanpoll^="best:"]').first();
    await firstBestBtn.click();
    await expect(firstBestBtn).toHaveClass(/is-voted/);

    // 7. Share Poster modal renders 9:16 Story PNG (1080x1920) and re-renders for personal ballot mode
    await hostPage.getByRole('button', { name: /Share PNG Poster/i }).click();
    const shareDialog = hostPage.locator('dialog.share-dialog');
    const posterImg = shareDialog.locator('img[src^="data:image/png"]');
    await expect(posterImg).toBeVisible();

    await shareDialog.getByRole('button', { name: /Story Card \(9:16\)/i }).click();
    await expect
      .poll(async () =>
        posterImg.evaluate((el: HTMLImageElement) => `${el.naturalWidth}x${el.naturalHeight}`)
      )
      .toBe('1080x1920');

    const consensusStorySrc = await posterImg.getAttribute('src');
    await shareDialog.getByRole('tab', { name: /Roast My Tiers/i }).click();
    await expect.poll(() => posterImg.getAttribute('src')).not.toBe(consensusStorySrc);

    // 8. 1-Click Rematch launches a brand-new room code
    await shareDialog.getByRole('button', { name: /1-Click Rematch/i }).click();
    await hostPage.waitForURL(
      (u) => /\/r\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith(roomCode)
    );

    expect(pageErrors).toEqual([]);
  } finally {
    await hostCtx.close();
    await guestCtx.close();
  }
});

test('Guest hosting (zero signup) grants host controls and Streamer Mode masks room code', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(`${baseURL}/create?pack=pizza-toppings`);
    await page.locator('input[placeholder="Host"]').fill('GuestChef');
    await page.getByRole('button', { name: /Launch War Room/i }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomCode = page.url().split('/r/')[1]!;

    await expect(page.locator('[data-reveal-now-btn]')).toBeVisible();

    await page.locator('[data-streamer-mode-btn]').click();
    await expect(page.locator('[data-room-code-badge]')).toContainText('#••••••');
    await page.locator('[data-streamer-mode-btn]').click();
    await expect(page.locator('[data-room-code-badge]')).toContainText(`#${roomCode}`);

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('Solo vs. crowd scoring and Do Not Sell privacy opt-out persist across reload', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // 1. Solo ranking against crowd renders comparison board and switches to crowd view
    await page.goto(`${baseURL}/solo/fast-food-chains`);
    for (let i = 0; i < 5; i += 1) {
      await page.locator('[data-quick-tier="S"]').click();
    }
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.solo-wildest-banner')).toBeVisible();

    await page.getByRole('tab', { name: /Global Crowd Consensus/i }).click();
    await expect(page.locator('.tier-board.is-revealed .item-tile').first()).toBeVisible();

    // 2. Do Not Sell toggle persists via signed __session cookie across full page reload
    await page.goto(`${baseURL}/privacy`);
    const toggle = page.locator('[data-do-not-sell-toggle]');
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes('/api/privacy') && res.request().method() === 'PUT' && res.status() === 200
      ),
      toggle.check(),
    ]);
    await expect(toggle).toBeChecked();

    await page.reload();
    await expect(page.locator('[data-do-not-sell-toggle]')).toBeChecked();

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
