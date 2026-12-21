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

test('Multiplayer blind ranking -> manual reveal -> tabbed Verdict/Chirps/Fan Poll, 9:16 story PNG, & rematch', async ({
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
    // 1. Host signs in locally & launches a 6-item room via blank board-first /create + Paste List
    await hostPage.goto(`${baseURL}/create`);
    await hostPage.locator('.header-signin-link').click();
    const authDialog = hostPage.locator('dialog.auth-dialog');
    await authDialog.getByRole('button', { name: /Continue with Google/i }).click();
    await expect(authDialog).not.toBeVisible();

    // Fresh /create opens cleanly on a blank board + drop canvas
    await expect(hostPage.locator('.tier-board')).toBeVisible();
    await expect(hostPage.locator('.builder-drop-box.is-empty-canvas')).toBeVisible();

    await hostPage.getByRole('button', { name: 'Paste List' }).click();
    await hostPage
      .locator('.bulk-paste-box textarea')
      .fill("In-N-Out Burger\nChick-fil-A\nTaco Bell\nPopeyes\nWendy's\nSubway");
    await hostPage.getByRole('button', { name: 'Import Items' }).click();
    await hostPage.locator('.builder-title-input').fill('Friday Fast Food Showdown');

    await hostPage.locator('.builder-top-bar').getByRole('button', { name: /Launch Room/i }).click();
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

    // 6. Tabbed Post-Reveal: Live Chirps & Fan Poll mutate state cleanly
    await guestPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Live Chirps/i }).click();
    await guestPage.locator('[data-reaction="CRIMINAL"]').click();
    await expect(guestPage.locator('[data-reaction="CRIMINAL"] .chirp-count')).toHaveText('1');

    await guestPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Fan Poll/i }).click();
    const firstBestBtn = guestPage.locator('[data-fanpoll^="best:"]').first();
    await firstBestBtn.click();
    await expect(firstBestBtn).toHaveClass(/is-voted/);

    // 7. Share Poster modal renders 9:16 Story PNG (1080x1920) and re-renders for personal ballot mode
    await hostPage.getByRole('button', { name: /^Share PNG$/i }).click();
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
    await shareDialog.getByRole('tab', { name: /My Ballot/i }).click();
    await expect.poll(() => posterImg.getAttribute('src')).not.toBe(consensusStorySrc);
    await shareDialog.getByRole('button', { name: 'Close share dialog' }).click();
    await expect(shareDialog).not.toBeVisible();

    // 8. Rematch button in Reveal Hero launches a brand-new room code
    await hostPage.getByRole('button', { name: /^Rematch$/i }).click();
    await hostPage.waitForURL(
      (u) => /\/r\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith(roomCode)
    );

    expect(pageErrors).toEqual([]);
  } finally {
    await hostCtx.close();
    await guestCtx.close();
  }
});

test('Board-first /create inline edit, slim Contender Modal stepper, Guest hosting, and overflow Streamer Mode', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(`${baseURL}/create?pack=pizza-toppings`);

    // 1. Clicking a tile selects it and reveals inline rename + Swap Art bar (zero forced modal!)
    const firstTile = page.locator('.unranked-grid button.item-tile').first();
    await expect(firstTile).toBeVisible();
    await firstTile.click();
    const inlineRename = page.locator('.builder-inline-rename');
    await expect(inlineRename).toBeVisible();
    await inlineRename.fill('George Costanza');
    await expect(firstTile).toContainText('George Costanza');

    // 2. Clicking Swap Art opens slim ImageCropModal with header stepper + sticky active tab + [Cancel] [Done]
    await page.locator('.unranked-grid button.item-tile').nth(1).click();
    await page.getByRole('button', { name: 'Swap Art' }).click();
    const cropDialog = page.locator('dialog.image-dialog');
    await expect(cropDialog).toBeVisible();

    // Switch to Upload tab, rename contender 2, step Next -> verify Upload tab stays sticky!
    await cropDialog.getByRole('tab', { name: 'Upload' }).click();
    await expect(cropDialog.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
    await cropDialog.getByLabel('Name').fill('Cup & Char Pepperoni');
    await cropDialog.getByRole('button', { name: 'Next contender' }).click();
    await expect(cropDialog.locator('.modal-stepper-count')).toContainText('3 /');
    await expect(cropDialog.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
    await cropDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(cropDialog).not.toBeVisible();
    await expect(page.locator('.unranked-grid')).toContainText('Cup & Char Pepperoni');

    // 3. Open Room & Tier Options accordion to set guest host name & launch room
    await page.locator('.builder-options-summary').click();
    await page.locator('.builder-options-body input[placeholder="Host"]').fill('GuestChef');
    await page.locator('.builder-top-bar').getByRole('button', { name: /Launch Room/i }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomCode = page.url().split('/r/')[1]!;
    await expect(page.locator('.unranked-grid')).toContainText('George Costanza');
    await expect(page.locator('.unranked-grid')).toContainText('Cup & Char Pepperoni');

    await expect(page.locator('[data-reveal-now-btn]')).toBeVisible();

    // 4. Streamer Mode inside ⋯ overflow menu masks and restores room code (menuitemcheckbox stays open)
    await page.locator('[data-room-overflow-btn]').click();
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
    // 1. Solo ranking against crowd renders comparison board above mobile fold and switches to crowd view
    await page.goto(`${baseURL}/solo/fast-food-chains`);
    for (let i = 0; i < 5; i += 1) {
      await page.locator('[data-quick-tier="S"]').click();
    }
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.solo-wildest-banner')).toBeVisible();

    await page.getByRole('tab', { name: /Crowd Consensus/i }).click();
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

test('Unified 30-pack discovery on Home and /packs: visual category cards, QuickHostModal, search, and 390px zero-overflow', async ({
  browser,
  baseURL,
}) => {
  const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await desktopCtx.newPage();
  const mobilePage = await mobileCtx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`DESKTOP: ${err.message}`));
  mobilePage.on('pageerror', (err) => pageErrors.push(`MOBILE: ${err.message}`));

  try {
    // 1. Homepage shows ONE unified Packs section & Header Solo matches Hero Solo
    await page.goto(`${baseURL}/`);
    await expect(page.getByRole('heading', { name: 'Packs', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Debate Starters/i })).toHaveCount(0);
    await expect(page.locator('#home-packs-grid .pack-sleeve')).toHaveCount(6);

    const headerSoloHref = await page.locator('.header-nav a', { hasText: 'Solo' }).getAttribute('href');
    const heroSoloHref = await page.locator('.hero-alt-link').getAttribute('href');
    expect(headerSoloHref).toBeTruthy();
    expect(headerSoloHref).toBe(heroSoloHref);

    // Visual Category Card tab filters Movies & TV cleanly
    await page.getByRole('tab', { name: 'Movies & TV' }).click();
    await expect(page.locator('#home-packs-grid')).toContainText('All-Time Movies');
    await expect(page.locator('#home-packs-grid')).toContainText('Pixar Movies Ranked');
    await expect(page.locator('#home-packs-grid .pack-sleeve')).toHaveCount(6);

    // QuickHostModal opens from Host Room button on pack card
    await page.locator('#home-packs-grid .pack-sleeve').first().getByRole('button', { name: /Host Room/i }).click();
    const quickHostDialog = page.locator('dialog.quick-host-dialog');
    await expect(quickHostDialog).toBeVisible();
    await quickHostDialog.getByRole('button', { name: 'Close' }).click();
    await expect(quickHostDialog).not.toBeVisible();

    // 2. /packs unified catalog: search Pixar, empty state CTA pre-fills /create title
    await page.goto(`${baseURL}/packs`);
    await expect(page.locator('.pack-sleeve')).toHaveCount(30);

    await page.locator('#packs-filter-search').fill('Pixar');
    await expect(page.locator('.pack-sleeve')).toHaveCount(1);
    await expect(page.locator('.pack-sleeve').first()).toContainText('Pixar Movies Ranked');
    await expect(page.locator('.packs-count-summary')).toContainText('1 of 30');

    await page.locator('#packs-filter-search').fill('Anime Openings');
    await expect(page.locator('.packs-empty-state')).toBeVisible();
    await page.locator('.packs-empty-state a').click();
    await page.waitForURL(/\/create\?custom=1&title=Anime/);
    await expect(page.locator('.builder-title-input')).toHaveValue('Anime Openings');

    // 3. Mobile 390px zero-overflow check across Home, /packs & /create
    await mobilePage.goto(`${baseURL}/`);
    await assertNoHorizontalOverflow(mobilePage, 'home-mobile');
    await mobilePage.goto(`${baseURL}/packs`);
    await assertNoHorizontalOverflow(mobilePage, 'packs-mobile');
    await mobilePage.goto(`${baseURL}/create?pack=fast-food-chains`);
    await assertNoHorizontalOverflow(mobilePage, 'create-mobile');

    expect(pageErrors).toEqual([]);
  } finally {
    await desktopCtx.close();
    await mobileCtx.close();
  }
});

test('Universal Solo Crowd Reveal: promoted pack pre-reveal PNG export, Edit Picks, Next Random, legacy redirects & custom solo matching', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // 1. Legacy /solo/custom?suggestion=pixar-movies redirects to unified /solo/pixar-movies
    await page.goto(`${baseURL}/solo/custom?suggestion=pixar-movies`);
    await page.waitForURL(/\/solo\/pixar-movies$/);
    await expect(page.locator('.unranked-grid .item-tile').first()).toBeVisible();

    // Rank 4 Pixar movies via keyboard shortcuts
    for (const key of ['f', 's', 'a', 'b']) {
      await page.keyboard.press(key);
    }
    await expect(page.locator('.ranking-progress-text')).toContainText('4/18');

    // Reload preserves localStorage draft on promoted packs
    await page.reload();
    await expect(page.locator('.ranking-progress-text')).toContainText('4/18');

    // Pre-reveal Export PNG works WITHOUT revealing the crowd first
    await page.locator('[data-solo-export]').click();
    const shareDialog = page.locator('dialog.share-dialog');
    await expect(shareDialog.locator('img[src^="data:image/png"]')).toBeVisible();
    await expect(shareDialog.getByRole('tab', { name: /Clean Ballot/i })).toHaveCount(0);
    await shareDialog.getByRole('button', { name: 'Close share dialog' }).click();
    await expect(shareDialog).not.toBeVisible();

    // Reveal Crowd Verdict works on promoted pack, exposes ShareModal Clean Ballot tab, and Edit Picks preserves placements!
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.solo-wildest-banner')).toBeVisible();

    await page.getByRole('button', { name: /^Share PNG$/i }).click();
    await expect(shareDialog.getByRole('tab', { name: /My Ballot vs\. Crowd/i })).toBeVisible();
    await shareDialog.getByRole('tab', { name: /Clean Ballot/i }).click();
    await expect(shareDialog.locator('img[src^="data:image/png"]')).toBeVisible();
    await shareDialog.getByRole('button', { name: 'Close share dialog' }).click();

    await page.getByRole('button', { name: /Edit Picks/i }).click();
    await expect(page.locator('.ranking-progress-text')).toContainText('4/18');

    // Next Random after re-reveal switches to a different pack
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await page.getByRole('button', { name: /Next Random/i }).click();
    await page.waitForURL((u) => /^\/solo\/[a-z0-9-]+$/.test(u.pathname) && !u.pathname.endsWith('/pixar-movies'));

    // 2. Board-first /create with modified Pixar pack -> Compare vs. Crowd routes to /solo/custom with partial matching
    await page.goto(`${baseURL}/create?pack=pixar-movies`);
    await expect(page.locator('.builder-title-input')).toHaveValue('Pixar Movies Ranked');
    await page.locator('.autocomplete-input').fill('My Friend Dave Movie');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('.builder-options-summary').click();
    await page.getByRole('button', { name: /Compare vs\. Crowd/i }).click();
    await page.waitForURL(/\/solo\/custom$/);
    await expect(page.locator('.custom-crowd-banner.is-matched')).toContainText('Comparing 18 of 19');

    // Place a couple Pixar movies + the custom item, then Reveal Crowd Verdict
    await page.keyboard.press('f');
    await page.keyboard.press('s');
    await page.locator('.unranked-grid button.item-tile', { hasText: 'My Friend Dave Movie' }).click();
    await page.keyboard.press('a');

    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.tier-board.is-revealed')).toContainText('CUSTOM');
    await expect(page.locator('.reveal-meta-line')).toContainText('18/19 matched');

    // 3. Board-first /create allows direct solo Share PNG on 100% original custom boards without routing away!
    await page.goto(`${baseURL}/create?custom=1`);
    await page.getByRole('button', { name: 'Paste List' }).click();
    await page
      .locator('.bulk-paste-box textarea')
      .fill('Unique Item Alpha\nUnique Item Beta\nUnique Item Gamma\nUnique Item Delta');
    await page.getByRole('button', { name: 'Import Items' }).click();
    await page.keyboard.press('s');
    await page.locator('.builder-top-bar').getByRole('button', { name: /^Share PNG$/i }).click();
    await expect(shareDialog.locator('img[src^="data:image/png"]')).toBeVisible();
    await shareDialog.getByRole('button', { name: 'Close share dialog' }).click();

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('Home hero hierarchy/navigation, permanent + Custom Board links, and IndexedDB dirty-gated draft lifecycle', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // 1. Home hero copy, subordinated compact 3-row preview, and navigation links
    await page.goto(`${baseURL}/`);
    await expect(page.locator('.hero-title')).toHaveText('Tier Lists With Friends.');
    await expect(page.locator('.hero-sub')).toHaveText(
      'Rank in secret. Reveal at once. Expose the worst takes.'
    );
    await expect(page.locator('.hero-verdict .mini-tier-row')).toHaveCount(3);
    await expect(page.locator('.hero-verdict')).toContainText('CFA 6/6');
    await expect(page.locator('.hero-verdict')).toContainText('SPLIT');

    // Preview card height stays compact and does not sit above H1 across desktop widths (960px & 1440px)
    for (const width of [1440, 960]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      const layout = await page.evaluate(() => {
        const title = document.querySelector('.hero-title')!.getBoundingClientRect();
        const verdict = document.querySelector('.hero-verdict')!.getBoundingClientRect();
        return { titleTop: title.top, verdictTop: verdict.top, verdictHeight: verdict.height };
      });
      expect(layout.verdictHeight).toBeLessThanOrEqual(315);
      expect(layout.verdictTop).toBeGreaterThanOrEqual(layout.titleTop);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Header & Footer Custom Board links point to /create?custom=1
    await expect(page.locator('.site-header .btn-header-host')).toHaveAttribute(
      'href',
      '/create?custom=1'
    );
    await expect(page.locator('.site-header .btn-header-host')).toContainText('Custom Board');
    await expect(
      page.locator('.site-footer a', { hasText: 'Custom Board' })
    ).toHaveAttribute('href', '/create?custom=1');

    // Clicking preview card converts to /solo/fast-food-chains
    await page.locator('.verdict-rank-link').click();
    await page.waitForURL(/\/solo\/fast-food-chains$/);

    // Hero Start a Room navigates to /packs, and /packs has permanent + Custom Board CTA
    await page.goto(`${baseURL}/`);
    await page.locator('.hero-cta-row a', { hasText: 'Start a Room' }).click();
    await page.waitForURL(/\/packs$/);
    const packsCustomBtn = page.locator('.packs-toolbar-controls a', { hasText: 'Custom Board' });
    await expect(packsCustomBtn).toBeVisible();
    await packsCustomBtn.click();
    await page.waitForURL(/\/create\?custom=1$/);

    // 2. Browsing an unmodified stock pack MUST NOT poison IndexedDB create_room_v1
    await page.goto(`${baseURL}/create?pack=fast-food-chains`);
    await expect(page.locator('.builder-title-input')).toHaveValue('Fast Food Chains');
    await page.waitForTimeout(450);

    await page.goto(`${baseURL}/create`);
    await expect(page.locator('.builder-title-input')).toHaveValue('');
    await expect(page.locator('.builder-drop-box.is-empty-canvas')).toBeVisible();
    await expect(page.locator('.builder-draft-banner')).toHaveCount(0);

    // 3. Real user edit saves draft; browsing /create?pack=X or /create?custom=1 MUST NOT overwrite it
    await page.locator('.builder-title-input').fill('My Secret Taco Rankings');
    await page.getByRole('button', { name: 'Paste List' }).click();
    await page.locator('.bulk-paste-box textarea').fill('Al Pastor\nCarnitas\nCarne Asada\nBirria');
    await page.getByRole('button', { name: 'Import Items' }).click();
    await page.waitForTimeout(450);

    await page.goto(`${baseURL}/create?pack=pizza-toppings`);
    await expect(page.locator('.builder-title-input')).toHaveValue('Pizza Toppings Showdown');
    await page.waitForTimeout(450);

    await page.goto(`${baseURL}/create?custom=1`);
    await expect(page.locator('.builder-title-input')).toHaveValue('');
    await page.waitForTimeout(450);

    // 3b. Launching an unmodified stock pack MUST NOT wipe the unrelated saved custom draft
    await page.goto(`${baseURL}/create?pack=fast-food-chains`);
    await page.locator('.builder-top-bar').getByRole('button', { name: /Launch Room/i }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);

    // 4. Cold /create opens clean with non-blocking Resume / Dismiss banner for the genuine draft
    await page.goto(`${baseURL}/create`);
    await expect(page.locator('.builder-title-input')).toHaveValue('');
    await expect(page.locator('.builder-drop-box.is-empty-canvas')).toBeVisible();
    const banner = page.locator('.builder-draft-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Resume unsaved draft: My Secret Taco Rankings');

    // Clicking Resume restores the draft cleanly; customizing tier/timer then clicking Start Blank resets cleanly
    await banner.getByRole('button', { name: 'Resume' }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.locator('.builder-title-input')).toHaveValue('My Secret Taco Rankings');
    await expect(page.locator('.unranked-grid')).toContainText('Al Pastor');

    await page.locator('.timer-pill', { hasText: '90s' }).click();
    await page.locator('.tier-stamp.is-editable').first().click();
    await page.locator('.tier-edit-popover input[type="text"]').first().fill('GOAT');
    await page.locator('.tier-edit-popover').getByRole('button', { name: 'Done' }).click();
    await page.locator('.builder-template-btn', { hasText: /Blank/ }).click();
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('S');
    await expect(page.locator('.timer-pill.is-active')).toHaveText('3m');

    // Rapid edit + immediate SPA navigation (<250ms debounce) flushes draft instead of dropping it
    await page.locator('.builder-title-input').fill('Rapid Flush Draft');
    await page.locator('.header-nav a', { hasText: 'Packs' }).click();
    await page.waitForURL(/\/packs$/);
    await expect(page.getByRole('heading', { name: 'Packs', exact: true })).toBeVisible();
    await page.goto(`${baseURL}/create`);
    await expect(page.locator('.builder-draft-banner')).toContainText(
      'Resume unsaved draft: Rapid Flush Draft'
    );

    // 5. Custom Solo -> Edit Board handoff uses /create?resume=1 and auto-restores seamlessly
    await page.goto(`${baseURL}/create?pack=pixar-movies`);
    await page.locator('.autocomplete-input').fill('Custom Pixar Spin-Off');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('.builder-options-summary').click();
    await page.getByRole('button', { name: /Compare vs\. Crowd/i }).click();
    await page.waitForURL(/\/solo\/custom$/);

    await page.getByRole('button', { name: 'Edit Board' }).click();
    await page.waitForURL(/\/create\?resume=1$/);
    await expect(page.locator('.unranked-grid')).toContainText('Custom Pixar Spin-Off');
    await expect(page.locator('.builder-draft-banner')).toHaveCount(0);

    // 6. Dismissing banner on cold /create clears IndexedDB so reload stays clean
    await page.goto(`${baseURL}/create`);
    await expect(page.locator('.builder-draft-banner')).toBeVisible();
    await page.locator('.builder-draft-banner').getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.builder-draft-banner')).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.builder-draft-banner')).toHaveCount(0);
    await expect(page.locator('.builder-drop-box.is-empty-canvas')).toBeVisible();

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
