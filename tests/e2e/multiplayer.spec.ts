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

/** Computes WCAG 2.2 contrast between an element's computed text color and its nearest opaque background. */
async function computedContrast(page: Page, selector: string): Promise<number[]> {
  return page.evaluate((sel) => {
    const parse = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
      return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => el.offsetParent !== null)
      .map((el) => {
        const fg = parse(getComputedStyle(el).color)!;
        let node: HTMLElement | null = el;
        let bg: [number, number, number, number] | null = null;
        while (node) {
          const c = parse(getComputedStyle(node).backgroundColor);
          if (c && c[3] > 0.99) {
            bg = c;
            break;
          }
          node = node.parentElement;
        }
        const bgc = bg ?? [16, 16, 18, 1];
        const l1 = lum(fg);
        const l2 = lum(bgc);
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
      });
  }, selector);
}

async function assertMinContrast(page: Page, selector: string, label: string, min = 4.5) {
  await expect
    .poll(
      async () => {
        const ratios = await computedContrast(page, selector);
        return ratios.length > 0 ? Math.min(...ratios) : min;
      },
      { message: `${label} (${selector}) settled contrast must be >= ${min}:1`, timeout: 2_000 }
    )
    .toBeGreaterThanOrEqual(min);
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
  const lateCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });

  const hostPage = await hostCtx.newPage();
  const guestPage = await guestCtx.newPage();
  const latePage = await lateCtx.newPage();

  const pageErrors: string[] = [];
  hostPage.on('pageerror', (err) => pageErrors.push(`HOST: ${err.message}`));
  guestPage.on('pageerror', (err) => pageErrors.push(`GUEST: ${err.message}`));
  latePage.on('pageerror', (err) => pageErrors.push(`LATE: ${err.message}`));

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
    await hostPage.locator('[data-smart-import-btn]').click();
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

    // Mobile dock carousel selection: tapping contender #2 focuses it, tapping #1 restores In-N-Out Burger
    const dockTiles = guestPage.locator('[data-dock-strip] .item-tile');
    await expect(dockTiles.nth(0)).toHaveClass(/is-selected/);
    await dockTiles.nth(1).click();
    await expect(dockTiles.nth(1)).toHaveClass(/is-selected/);
    await dockTiles.nth(0).click();
    await expect(dockTiles.nth(0)).toHaveClass(/is-selected/);

    // Guest ranks via 1-tap tier stamps (In-N-Out in F-Tier -> wildest hot take) and locks in
    for (const tier of ['F', 'S', 'B', 'A', 'D', 'F'] as const) {
      const stamp = guestPage.locator(`[data-quick-tier="${tier}"]`);
      await stamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await stamp.click();
    }
    await guestPage.locator('[data-lock-btn]').click();
    await expect(guestPage.locator('.locked-waiting-banner')).toBeVisible();

    // 3b. Phase 2A Blind Waiting-Room Prop Bets stay sealed pre-reveal and score Psychic badge on reveal
    const propCard = guestPage.locator('[data-prop-bet-card]');
    await expect(propCard).toBeVisible();
    await propCard.locator('[data-prop-bet-hater]').selectOption({ label: 'MobileJordan (You)' });
    await propCard.locator('[data-prop-bet-polarizing]').selectOption({ label: 'In-N-Out Burger' });
    await propCard.locator('[data-prop-bet-submit]').click();
    await expect(propCard.locator('[data-prop-bet-status]')).toContainText('Prop Bet Locked');
    await expect(hostPage.locator('[data-psychic-banner]')).toHaveCount(0);

    // 4. Manual reveal with confirmation modal updates both clients via live polling
    await hostPage.locator('[data-reveal-now-btn]').click();
    await hostPage.locator('dialog.confirm-dialog [data-confirm-reveal-btn]').click();

    await expect(hostPage.locator('.tier-board.is-revealed')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.locator('.tier-board.is-revealed')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.locator('[data-superlative="wildestHotTake"]')).toContainText(
      'In-N-Out Burger'
    );
    await expect(hostPage.locator('[data-psychic-banner]')).toContainText(
      'MobileJordan nailed Biggest Hater + Most Polarizing!'
    );
    await assertNoHorizontalOverflow(guestPage, 'reveal-mobile');
    // CSS cascade-layer regression guard: inverse/gold buttons must keep readable ink on reveal
    await assertMinContrast(guestPage, '.btn-ink, .btn-primary', 'guest-reveal-buttons');
    await assertMinContrast(hostPage, '.btn-ink, .btn-primary', 'host-reveal-buttons');

    // 5. Vote breakdown modal renders both players' votes
    await hostPage.locator('.tier-board button.item-tile').first().click();
    const inspectDialog = hostPage.locator('dialog.inspect-dialog');
    await expect(inspectDialog.locator('.inspect-vote-row')).toHaveCount(2);
    await expect(inspectDialog).toContainText('MobileJordan');
    await inspectDialog.getByRole('button', { name: 'Close item breakdown' }).click();
    await expect(inspectDialog).not.toBeVisible();

    // 6. Tabbed Post-Reveal: Host vs. Chat, Live Chirps & Fan Poll mutate state cleanly
    await hostPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Host vs\. Chat/i }).click();
    await expect(hostPage.locator('[data-host-vs-chat-panel]')).toBeVisible();
    await expect(hostPage.locator('[data-hvc-compat]')).toContainText('%');
    await expect(hostPage.locator('[data-hvc-exact]')).toContainText('/6');
    await expect(hostPage.locator('[data-hvc-clash-grid] .hvc-clash-card').first()).toBeVisible();

    await guestPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Live Chirps/i }).click();
    await guestPage.locator('[data-reaction="CRIMINAL"]').click();
    await expect(guestPage.locator('[data-reaction="CRIMINAL"] .chirp-count')).toHaveText('1');

    await guestPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Fan Poll/i }).click();
    const firstBestBtn = guestPage.locator('[data-fanpoll^="best:"]').first();
    await firstBestBtn.click();
    await expect(firstBestBtn).toHaveClass(/is-voted/);

    // 7. Share Poster modal renders 9:16 Story PNG (1080x1920) across Consensus, My Ballot, & Host vs. Chat modes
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
    const personalStorySrc = await posterImg.getAttribute('src');
    await shareDialog.getByRole('tab', { name: /Host vs\. Chat/i }).click();
    await expect.poll(() => posterImg.getAttribute('src')).not.toBe(personalStorySrc);
    await shareDialog.getByRole('button', { name: 'Close share dialog' }).click();
    await expect(shareDialog).not.toBeVisible();

    // 8. First-class Showtime in Reveal Hero syncs to guest with Pause + manual Next Tier controls
    const showtimeBtn = hostPage.locator('[data-showtime-btn]');
    await expect(showtimeBtn).toBeVisible();
    await showtimeBtn.click();
    await expect(hostPage.locator('[data-showtime-pause-btn]')).toBeVisible();
    await hostPage.locator('[data-showtime-pause-btn]').click();
    await expect(hostPage.locator('[data-showtime-pause-btn]')).toContainText('Resume');
    await expect(guestPage.locator('.showtime-control-bar')).toContainText('LIVE SHOWTIME', {
      timeout: 8_000,
    });
    await hostPage.locator('[data-showtime-next-btn]').click();
    await showtimeBtn.click();
    await expect(hostPage.locator('.showtime-control-bar')).toHaveCount(0);

    // 8b. Phase 1 Polish: SFX toggle, 1-tap targeted drama chirp, Report Room dialog, & Async Blind-Until-You-Vote catch-up
    const sfxToggle = hostPage.locator('[data-sfx-toggle]');
    await expect(sfxToggle).toHaveAttribute('aria-pressed', 'true');
    await sfxToggle.click();
    await expect(sfxToggle).toHaveAttribute('aria-pressed', 'false');
    await sfxToggle.click();
    await expect(sfxToggle).toHaveAttribute('aria-pressed', 'true');

    await hostPage.locator('[data-drama-chirp="BASED"]').click();
    await expect(
      hostPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Live Chirps \(2\)/i })
    ).toBeVisible();

    await hostPage.getByRole('button', { name: 'More room actions' }).click();
    await hostPage.locator('[data-report-room-btn]').click();
    const reportDialog = hostPage.locator('dialog.report-dialog');
    await expect(reportDialog).toBeVisible();
    await reportDialog.locator('[data-submit-report-btn]').click();
    await expect(reportDialog).toContainText('your report has been logged');
    await hostPage.keyboard.press('Escape');
    await expect(reportDialog).not.toBeVisible();

    await latePage.goto(roomUrl);
    await expect(latePage.locator('.join-gate-card')).toContainText('BLIND CATCH-UP');
    await expect(latePage.locator('[data-peek-results-btn]')).toBeVisible();
    await expect(latePage.locator('.tier-board.is-revealed')).toHaveCount(0);
    await latePage.locator('input[placeholder*="Jordan"]').fill('LateMaya');
    await latePage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(latePage.locator('[data-late-join-banner]')).toBeVisible();
    for (const key of ['s', 'a', 'b', 'c', 'd', 'f']) {
      await latePage.keyboard.press(key);
    }
    await latePage.locator('[data-lock-btn]').click();
    await expect(latePage.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(latePage.locator('.reveal-meta-line')).toContainText('3 ballots');

    // 9. Next Round modal launches a 12-item Quick Brawl Round 2 & broadcasts live Jump In banner to squad
    await hostPage.locator('[data-next-round-btn]').click();
    const nextRoundDialog = hostPage.locator('dialog[aria-labelledby="next-round-dialog-title"]');
    await expect(nextRoundDialog).toBeVisible();
    await nextRoundDialog.locator('[data-next-round-quick-brawl]').check();
    await nextRoundDialog.locator('[data-next-round-pick]').click();
    await hostPage.waitForURL(
      (u) => /\/r\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith(roomCode)
    );
    const nextRoomCode = hostPage.url().split('/r/')[1]!;
    await expect(hostPage.locator('[data-series-round-pill]')).toHaveText('ROUND 2');
    await expect(hostPage.locator('[data-quick-brawl-pill]')).toContainText('Quick Brawl');
    await expect(hostPage.locator('.ranking-progress-text')).toContainText('0/12');

    // Unweighted Pass / Never Tried ('p' hotkey): dedicated PASS shelf above Unranked, Undo toast, toolbar badge, direct re-rank & restore
    await hostPage.keyboard.press('p');
    const passShelf = hostPage.locator('[data-pass-shelf]');
    await expect(passShelf).toBeVisible();
    await expect(passShelf.locator('.item-tile')).toHaveCount(1);
    await expect(hostPage.locator('[data-toolbar-pass-badge]')).toContainText('1 Passed');
    await expect(hostPage.locator('[data-ranking-toast]')).toContainText('Passed');
    await assertMinContrast(hostPage, '.pass-count-pill, .pass-shelf-heading', 'desktop-pass-ui');

    // Verify PASS shelf sits directly below .tier-board and ABOVE .unranked-tray
    const [boardBox, shelfBox, trayBox] = await Promise.all([
      hostPage.locator('.tier-board').boundingBox(),
      passShelf.boundingBox(),
      hostPage.locator('.unranked-tray').boundingBox(),
    ]);
    expect(boardBox && shelfBox && trayBox).toBeTruthy();
    expect(shelfBox!.y).toBeGreaterThanOrEqual(boardBox!.y + boardBox!.height - 1);
    expect(trayBox!.y).toBeGreaterThanOrEqual(shelfBox!.y + shelfBox!.height - 1);

    // Clicking Undo on the toast cleanly reverts the pass
    await hostPage.locator('[data-toast-undo]').click();
    await expect(passShelf).toHaveCount(0);
    await expect(hostPage.locator('[data-toolbar-pass-badge]')).toHaveCount(0);

    // Pass again, collapse shelf, then click toolbar Passed badge to re-expand it
    await hostPage.keyboard.press('p');
    await expect(passShelf.locator('.item-tile')).toHaveCount(1);
    await hostPage.locator('[data-pass-shelf-toggle]').click();
    await expect(passShelf.locator('.item-tile')).toHaveCount(0);
    await hostPage.locator('[data-toolbar-pass-badge]').click();
    await expect(passShelf.locator('.item-tile')).toHaveCount(1);

    // Click passed tile to select it and rank straight into S-Tier via keyboard
    await passShelf.locator('.item-tile').first().click();
    await expect(hostPage.locator('.toolbar-next-up')).toContainText('PASSED');
    await hostPage.keyboard.press('s');
    await expect(passShelf).toHaveCount(0);
    await expect(hostPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(1);

    // Pass two items, drag one out of PASS straight to B-Tier, then drag it back into PASS
    await hostPage.keyboard.press('p');
    await hostPage.keyboard.press('p');
    await expect(passShelf.locator('.item-tile')).toHaveCount(2);
    const firstPassedTile = passShelf.locator('.item-tile').first();
    const bZone = hostPage.locator('[data-tier-row="B"] .tier-dropzone');
    const pTileBox = (await firstPassedTile.boundingBox())!;
    const bZoneBox = (await bZone.boundingBox())!;
    await hostPage.mouse.move(pTileBox.x + pTileBox.width / 2, pTileBox.y + pTileBox.height / 2);
    await hostPage.mouse.down();
    await hostPage.mouse.move(bZoneBox.x + 80, bZoneBox.y + bZoneBox.height / 2, { steps: 8 });
    await hostPage.mouse.up();
    await expect(hostPage.locator('[data-tier-row="B"] .item-tile')).toHaveCount(1);
    await expect(passShelf.locator('.item-tile')).toHaveCount(1);

    // Drag the B-Tier tile back down into the PASS shelf
    const bTile = hostPage.locator('[data-tier-row="B"] .item-tile').first();
    const bTileBox = (await bTile.boundingBox())!;
    const passDropBox = (await passShelf.boundingBox())!;
    await hostPage.mouse.move(bTileBox.x + bTileBox.width / 2, bTileBox.y + bTileBox.height / 2);
    await hostPage.mouse.down();
    await hostPage.mouse.move(passDropBox.x + 140, passDropBox.y + passDropBox.height / 2, { steps: 8 });
    await hostPage.mouse.up();
    await expect(hostPage.locator('[data-tier-row="B"] .item-tile')).toHaveCount(0);
    await expect(passShelf.locator('.item-tile')).toHaveCount(2);

    // Restore both passed items cleanly via quick-restore corner button
    await passShelf.locator('[data-pass-restore]').first().click();
    await expect(passShelf.locator('.item-tile')).toHaveCount(1);
    await passShelf.locator('[data-pass-restore]').first().click();
    await expect(passShelf).toHaveCount(0);

    const nextRoundBanner = guestPage.locator('[data-next-round-banner]');
    await expect(nextRoundBanner).toBeVisible({ timeout: 10_000 });
    await nextRoundBanner.getByRole('link', { name: /Jump In/i }).click();
    await guestPage.waitForURL(new RegExp(`/r/${nextRoomCode}$`));
    await expect(guestPage.locator('input[placeholder*="Jordan"]')).toHaveValue('MobileJordan');

    // Mobile Pass flow: top toolbar Pass -> Passed shelf & toolbar badge appear -> tap passed tile to rank into A-Tier
    await guestPage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await guestPage.locator('[data-toolbar-more-btn]').click();
    await guestPage.locator('[data-mobile-pass-btn]').click();
    await expect(guestPage.locator('[data-pass-shelf]')).toBeVisible();
    await expect(guestPage.locator('[data-toolbar-pass-badge]')).toContainText('1 Passed');
    await assertNoHorizontalOverflow(guestPage, 'ranking-mobile-with-pass');
    await guestPage.locator('[data-pass-shelf] .item-tile').first().click();
    await expect(guestPage.locator('[data-dock-edit-state] .quick-dock-edit-badge')).toHaveText(
      'PASS'
    );
    const aStamp = guestPage.locator('[data-quick-tier="A"]');
    await aStamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await aStamp.click();
    await expect(guestPage.locator('[data-pass-shelf]')).toHaveCount(0);
    await expect(guestPage.locator('[data-tier-row="A"] .item-tile')).toHaveCount(1);

    expect(pageErrors).toEqual([]);
  } finally {
    await hostCtx.close();
    await guestCtx.close();
    await lateCtx.close();
  }
});

test('Board-first /create click-to-edit modal, drag-to-rank guard, Guest hosting, and overflow Streamer Mode', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(`${baseURL}/create?pack=pizza-toppings`);

    // 1. Clicking a tile opens Edit Contender modal directly (no bottom bar, no manual Fit/Logo Fit toggle)
    const carryNote = page.locator('[data-builder-carry-note]');
    await expect(carryNote).toHaveText('Picks carry into the room');
    await expect(carryNote).not.toHaveClass(/is-active/);

    const firstTile = page.locator('.unranked-grid button.item-tile').first();
    await expect(firstTile).toBeVisible();
    await expect(page.locator('.builder-selected-bar')).toHaveCount(0);
    await firstTile.click();
    const cropDialog = page.locator('dialog.image-dialog');
    await expect(cropDialog).toBeVisible();
    await expect(cropDialog.getByRole('button', { name: 'Logo Fit' })).toHaveCount(0);

    // Rename contender 1 and press Enter to save & close cleanly
    const nameInput = cropDialog.getByLabel('Name');
    await nameInput.fill('George Costanza');
    await nameInput.press('Enter');
    await expect(cropDialog).not.toBeVisible();
    await expect(firstTile).toContainText('George Costanza');

    // 2. Dragging a tile on /create still ranks it into S-tier without accidentally opening the modal
    const thirdTile = page.locator('.unranked-grid button.item-tile').nth(2);
    const draggedTileName = (await thirdTile.textContent())?.trim() ?? '';
    expect(draggedTileName.length).toBeGreaterThan(0);
    const sZone = page.locator('[data-tier-row="S"] .tier-dropzone');
    const tileBox = (await thirdTile.boundingBox())!;
    const zoneBox = (await sZone.boundingBox())!;
    await page.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(zoneBox.x + 120, zoneBox.y + zoneBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('[data-tier-row="S"] button.item-tile')).toHaveCount(1);
    await expect(carryNote).toHaveText('1 pick carries into the room');
    await expect(carryNote).toHaveClass(/is-active/);
    await expect(cropDialog).not.toBeVisible();
    // Wait past @dnd-kit's 50ms post-drag document capture click-suppression window
    await page.waitForTimeout(80);

    // 3. Clicking contender 2 opens modal with header stepper + sticky active tab + modal-safe keyboard guard
    await page.locator('.unranked-grid button.item-tile').nth(1).click();
    await expect(cropDialog).toBeVisible();

    // Switch to Upload tab; pressing 's' while a modal button is focused must NOT rank tiles behind the modal
    await cropDialog.getByRole('tab', { name: 'Upload' }).click();
    await expect(cropDialog.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('s');
    await expect(page.locator('[data-tier-row="S"] button.item-tile')).toHaveCount(1);

    await cropDialog.getByLabel('Name').fill('Cup & Char Pepperoni');
    await cropDialog.getByRole('button', { name: 'Next contender' }).click();
    await expect(cropDialog.locator('.modal-stepper-count')).toContainText('3 /');
    await expect(cropDialog.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
    await cropDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(cropDialog).not.toBeVisible();
    await expect(page.locator('.unranked-grid')).toContainText('Cup & Char Pepperoni');

    // 3b. Clicking a tier stamp (S, A, etc.) opens a centered native modal dialog (not an inline top popover)
    const boardDocTopBeforeTierEdit = await page.evaluate(() =>
      Math.round(document.querySelector('.tier-board')!.getBoundingClientRect().top + window.scrollY)
    );
    await page.locator('.tier-stamp.is-editable').first().click();
    const tierDialog = page.locator('dialog.tier-dialog');
    await expect(tierDialog).toBeVisible();
    await expect(page.locator('.tier-edit-popover')).toHaveCount(0);
    const boardDocTopDuringTierEdit = await page.evaluate(() =>
      Math.round(document.querySelector('.tier-board')!.getBoundingClientRect().top + window.scrollY)
    );
    expect(boardDocTopDuringTierEdit).toBe(boardDocTopBeforeTierEdit);
    const tierDialogBox = (await tierDialog.boundingBox())!;
    expect(tierDialogBox.y).toBeGreaterThan(100);

    // Editing S-tier and stepping Next saves S-tier and advances to A-tier (2 / 6)
    await tierDialog.getByLabel('Label').fill('GOAT');
    await tierDialog.getByLabel('Subtitle').fill('ELITE');
    await tierDialog.getByRole('button', { name: /Set S tier color to #EC4899/i }).click();
    // Pressing 's' while a swatch button is focused must NOT rank tiles behind the modal
    await page.keyboard.press('s');
    await expect(page.locator('[data-tier-row="S"] button.item-tile')).toHaveCount(1);

    await tierDialog.getByRole('button', { name: /next tier/i }).click();
    await expect(tierDialog.locator('.modal-stepper-count')).toHaveText('2 / 6');
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('GOAT');
    await expect(page.locator('.tier-stamp.is-editable .tier-sub').first()).toHaveText('ELITE');

    // Editing A-tier and clicking Cancel discards unsaved edits
    await tierDialog.getByLabel('Label').fill('DISCARDME');
    await tierDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(tierDialog).not.toBeVisible();
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').nth(1)).toHaveText('A');

    // Reset Tiers inside the modal restores default S-F labels
    await page.locator('.tier-stamp.is-editable').first().click();
    await expect(tierDialog).toBeVisible();
    await tierDialog.getByRole('button', { name: /Reset Tiers/i }).click();
    await expect(tierDialog).not.toBeVisible();
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('S');

    // Add a custom contender and rank it to D-tier (visible right above the tray), verifying both pack & custom picks carry over
    await page.locator('.autocomplete-input').fill('Hot Honey Drizzle');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const customTile = page.locator('.unranked-grid button.item-tile', { hasText: 'Hot Honey Drizzle' });
    await expect(customTile).toBeVisible();
    const dZone = page.locator('[data-tier-row="D"] .tier-dropzone');
    // Ensure D-tier and the newly added tile are both inside the 800px viewport so @dnd-kit doesn't auto-scroll into C-tier
    await dZone.evaluate((el) => {
      const top = el.getBoundingClientRect().top + window.scrollY - 80;
      window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    });
    const customBox = (await customTile.boundingBox())!;
    const dZoneBox = (await dZone.boundingBox())!;
    await page.mouse.move(customBox.x + customBox.width / 2, customBox.y + customBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(dZoneBox.x + 120, dZoneBox.y + dZoneBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('[data-tier-row="D"] button.item-tile')).toContainText('Hot Honey Drizzle');
    await expect(carryNote).toHaveText('2 picks carry into the room');
    await page.waitForTimeout(80);

    // 3c. Phase 2A Flexible 8-tier expansion (+S+ GOAT, +E Meh) preserves placed picks with WCAG AA stamp contrast
    await page.locator('[data-add-tier-sp]').click();
    await page.locator('[data-add-tier-e]').click();
    await expect(page.locator('[data-tier-manage-bar]')).toContainText('Tiers (8/8)');
    await expect(page.locator('[data-tier-row="SP"]')).toBeVisible();
    await expect(page.locator('[data-tier-row="E"]')).toBeVisible();
    await assertMinContrast(page, '[data-tier-row="SP"] .tier-stamp .tier-letter', 'sp-tier-stamp');
    await assertMinContrast(page, '[data-tier-row="E"] .tier-stamp .tier-letter', 'e-tier-stamp');

    // 3. Open Room & Tier Options accordion to set guest host name & launch room
    await page.locator('.builder-options-summary').click();
    await page.locator('.builder-options-body input[placeholder="Host"]').fill('GuestChef');
    await page.locator('.builder-top-bar').getByRole('button', { name: /Launch Room/i }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomCode = page.url().split('/r/')[1]!;
    await expect(page.locator('.unranked-grid')).toContainText('George Costanza');
    await expect(page.locator('.unranked-grid')).toContainText('Cup & Char Pepperoni');
    await expect(page.locator('[data-tier-row="S"] button.item-tile')).toHaveCount(1);
    await expect(page.locator('[data-tier-row="S"] button.item-tile')).toContainText(draggedTileName);
    await expect(page.locator('[data-tier-row="D"] button.item-tile')).toHaveCount(1);
    await expect(page.locator('[data-tier-row="D"] button.item-tile')).toContainText('Hot Honey Drizzle');
    await expect(page.locator('[data-lock-btn]')).toBeEnabled();

    await expect(page.locator('[data-reveal-now-btn]')).toBeVisible();

    // 4. Streamer Mode inside ⋯ overflow menu masks and restores room code (menuitemcheckbox stays open)
    await page.locator('[data-room-overflow-btn]').click();
    await page.locator('[data-streamer-mode-btn]').click();
    await expect(page.locator('[data-room-code-badge]')).toContainText('#••••••');
    await page.locator('[data-streamer-mode-btn]').click();
    await expect(page.locator('[data-room-code-badge]')).toContainText(`#${roomCode}`);
    await page.keyboard.press('Escape');

    // 5. 8-tier room Showtime steps cleanly all the way to stage 8 (S+ top tier) without 400 validation failure
    await page.keyboard.press('1');
    await page.keyboard.press('p');
    await page.locator('[data-reveal-now-btn]').click();
    await page.locator('dialog.confirm-dialog [data-confirm-reveal-btn]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();

    let showtime400 = false;
    page.on('response', (res) => {
      if (res.url().includes('/showtime') && res.status() >= 400) showtime400 = true;
    });
    await page.locator('[data-showtime-btn]').click();
    await page.locator('[data-showtime-pause-btn]').click();
    while ((await page.locator('[data-showtime-next-btn]').count()) > 0) {
      await page.locator('[data-showtime-next-btn]').click();
    }
    await page.waitForTimeout(150);
    expect(showtime400).toBe(false);
    await page.locator('[data-showtime-btn]').click();
    await expect(page.locator('.showtime-control-bar')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('Solo vs. crowd scoring, zero-ad/zero-data-sale privacy page, Escape modal close, and host Lock Lobby / Kick moderation', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const outsiderCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const guestPage = await guestCtx.newPage();
  const outsiderPage = await outsiderCtx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`MOBILE: ${err.message}`));
  guestPage.on('pageerror', (err) => pageErrors.push(`GUEST: ${err.message}`));
  outsiderPage.on('pageerror', (err) => pageErrors.push(`OUTSIDER: ${err.message}`));

  try {
    // 1. Solo ranking against crowd renders comparison board above mobile fold and switches to crowd view
    await page.goto(`${baseURL}/solo/fast-food-chains`);
    await expect(page.locator('.ad-slot')).toHaveCount(0);
    // Top Finish CTA: after placing >= 1 item, top Reveal Crowd Verdict CTA is visible in .ranking-toolbar
    const soloFStamp = page.locator('[data-quick-tier="F"]');
    await soloFStamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await soloFStamp.click();
    await expect(page.locator('[data-solo-submit]')).toBeVisible();
    const soloSStamp = page.locator('[data-quick-tier="S"]');
    await soloSStamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    for (let i = 0; i < 4; i += 1) {
      await soloSStamp.click();
    }
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.solo-wildest-banner')).toBeVisible();

    await page.getByRole('tab', { name: /Crowd Consensus/i }).click();
    await expect(page.locator('.tier-board.is-revealed .item-tile').first()).toBeVisible();

    // 2. Solo -> Host Room carries completed solo picks into a live blind room
    await page.getByRole('button', { name: 'Host Room' }).click();
    const quickHost = page.locator('dialog.quick-host-dialog');
    await expect(quickHost).toBeVisible();
    await expect(quickHost).toContainText('Bring my ranked picks (5/');
    await quickHost.getByRole('button', { name: 'Launch Room' }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomUrl = page.url();

    // Blind Mode pill is visible and 5 carried solo picks are already placed
    await expect(page.locator('[data-blind-mode-pill]')).toContainText('Blind Mode');
    await expect(page.locator('.ranking-progress-text')).toContainText('5/');

    // 3. Guest 1 joins, then Host locks lobby -> Outsider is blocked from joining; Host kicks Guest 1
    await guestPage.goto(roomUrl);
    await guestPage.locator('input[placeholder*="Jordan"]').fill('GuestOne');
    await guestPage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(guestPage.locator('[data-lock-progress]')).toContainText('0/2');

    await page.locator('[data-room-overflow-btn]').click();
    await page.locator('[data-lobby-lock-btn]').click();
    await expect(page.locator('[data-lobby-locked-badge]')).toBeVisible();
    // Escape closes overflow menu cleanly
    await page.keyboard.press('Escape');

    await outsiderPage.goto(roomUrl);
    await expect(outsiderPage.locator('.join-gate-form')).toContainText('locked by the host');

    // Expand mobile squad roster and kick GuestOne
    await page.locator('.squad-roster-toggle').click();
    await page.locator('[data-kick-participant]').click();
    await expect(page.locator('[data-lock-progress]')).toContainText('0/1');

    // Unlock lobby, reveal room, verify Escape closes lazily-mounted Vote Breakdown modal, and verify unjoined outsider Skip & Peek Results
    await page.locator('[data-room-overflow-btn]').click();
    await page.locator('[data-lobby-lock-btn]').click();
    await page.keyboard.press('Escape');

    await page.locator('[data-reveal-now-btn]').click();
    await page.locator('dialog.confirm-dialog [data-confirm-reveal-btn]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await page.locator('.tier-board.is-revealed button.item-tile').first().click();
    const inspectDialog = page.locator('dialog.inspect-dialog');
    await expect(inspectDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(inspectDialog).not.toBeVisible();

    await outsiderPage.goto(roomUrl);
    await expect(outsiderPage.locator('[data-peek-results-btn]')).toBeVisible();
    await outsiderPage.locator('[data-peek-results-btn]').click();
    await expect(outsiderPage.locator('.tier-board.is-revealed')).toBeVisible();

    // 4. Rewritten Privacy Policy has zero ads / zero Do-Not-Sell toggle & clean 404 NotFoundPage works
    await page.goto(`${baseURL}/privacy`);
    await expect(page.locator('.privacy-pledge-card')).toContainText(
      'Zero ads. Zero trackers. Zero data sales.'
    );
    await expect(page.locator('[data-do-not-sell-toggle]')).toHaveCount(0);
    await expect(page.locator('.site-footer')).not.toContainText('Privacy Choices');

    await page.goto(`${baseURL}/unknown-route-404`);
    await expect(page.locator('.not-found-page')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'not-found-mobile');

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    await guestCtx.close();
    await outsiderCtx.close();
  }
});

test('Unified 42-pack discovery on Home and /packs: visual category cards, QuickHostModal, search, and 390px zero-overflow', async ({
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
    expect(headerSoloHref).toBe('/packs?mode=solo');
    expect(heroSoloHref).toMatch(/^\/solo\/[a-z0-9-]+$/);

    // Visual Category Card tab filters Movies & TV cleanly with editorial typographic sleeves
    await page.getByRole('tab', { name: 'Movies & TV' }).click();
    await expect(page.locator('#home-packs-grid')).toContainText('All-Time Movies');
    await expect(page.locator('#home-packs-grid')).toContainText('Pixar Movies Ranked');
    await expect(page.locator('#home-packs-grid .pack-sleeve')).toHaveCount(9);
    await expect(page.locator('#home-packs-grid .pack-editorial-banner').first()).toBeVisible();

    // QuickHostModal opens from Host Room button with Untimed + Auto-reveal smart defaults
    await page.locator('#home-packs-grid .pack-sleeve').first().getByRole('button', { name: /Host Room/i }).click();
    const quickHostDialog = page.locator('dialog.quick-host-dialog');
    await expect(quickHostDialog).toBeVisible();
    await expect(quickHostDialog.locator('.timer-pill.is-active')).toHaveText('Untimed');
    await expect(quickHostDialog.locator('input[type="checkbox"]').first()).toBeChecked();
    await quickHostDialog.getByRole('button', { name: 'Close' }).click();
    await expect(quickHostDialog).not.toBeVisible();

    // 2. /packs unified catalog: search Pixar, empty state CTA pre-fills /create title
    await page.goto(`${baseURL}/packs`);
    await expect(page.locator('.pack-sleeve')).toHaveCount(42);

    await page.locator('#packs-filter-search').fill('Pixar');
    await expect(page.locator('.pack-sleeve')).toHaveCount(1);
    await expect(page.locator('.pack-sleeve').first()).toContainText('Pixar Movies Ranked');
    await expect(page.locator('.packs-count-summary')).toContainText('1 of 42');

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
    await mobilePage.locator('.tier-stamp.is-editable').first().click();
    await expect(mobilePage.locator('dialog.tier-dialog')).toBeVisible();
    await assertNoHorizontalOverflow(mobilePage, 'create-mobile-tier-modal');
    await mobilePage.locator('dialog.tier-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(mobilePage.locator('dialog.tier-dialog')).not.toBeVisible();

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

    // Reveal Crowd Verdict works on promoted pack, clickable tile opens Crowd Breakdown dialog, exposes ShareModal Clean Ballot tab, and Edit Picks preserves placements!
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.tier-board.is-revealed')).toBeVisible();
    await expect(page.locator('.solo-wildest-banner')).toBeVisible();

    await page.locator('.tier-board.is-revealed button.item-tile').first().click();
    const soloInspectDialog = page.locator('dialog.inspect-dialog');
    await expect(soloInspectDialog).toBeVisible();
    await expect(soloInspectDialog).toContainText('Crowd Avg');
    await page.keyboard.press('Escape');
    await expect(soloInspectDialog).not.toBeVisible();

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

    // 1b. Encoded "Beat my ballot" Solo 1v1 challenge URL renders blind challenge banner & H2H clash summary
    await page.goto(`${baseURL}/solo/pixar-movies?b=SFFFF&by=Priya`);
    await expect(page.locator('.solo-challenge-banner')).toContainText("Challenging Priya's ballot");
    for (let i = 0; i < 18; i += 1) {
      await page.keyboard.press(i % 2 === 0 ? 's' : 'd');
    }
    await page.locator('[data-solo-submit]').click();
    await expect(page.locator('.solo-h2h-card')).toContainText('You vs. Priya:');

    // 2. Board-first /create with modified Pixar pack -> Compare vs. Crowd routes to /solo/custom with partial matching
    await page.goto(`${baseURL}/create?pack=pixar-movies`);
    await expect(page.locator('.builder-title-input')).toHaveValue('Pixar Movies Ranked');
    await page.locator('.autocomplete-input').fill('My Friend Dave Movie');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('.builder-options-summary').click();
    await page.getByRole('button', { name: /Compare vs\. Crowd/i }).click();
    await page.waitForURL(/\/solo\/custom$/);
    await expect(page.locator('.custom-crowd-banner.is-matched')).toContainText('Comparing 18 of 19');

    // Place the custom item first (immune to shuffle order), then a couple Pixar movies, then Reveal Crowd Verdict
    await page.locator('.unranked-grid button.item-tile', { hasText: 'My Friend Dave Movie' }).click();
    await page.keyboard.press('a');
    await page.keyboard.press('f');
    await page.keyboard.press('s');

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
    await page.locator('[data-smart-import-btn]').click();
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

    // Header & Home Packs section Custom Board links point to /create?custom=1; dynamic 42-pack copy & 5-link Footer
    await expect(page.locator('.site-header .btn-header-host')).toHaveAttribute(
      'href',
      '/create?custom=1'
    );
    await expect(page.locator('.site-header .btn-header-host')).toContainText('Custom Board');
    await expect(page.locator('.packs-home-top')).toContainText('All 42 packs');
    await expect(
      page.locator('.packs-home-top a', { hasText: 'Custom Board' })
    ).toHaveAttribute('href', '/create?custom=1');
    await expect(page.locator('.site-footer .footer-links a')).toHaveText([
      'Packs',
      'Templates',
      'Credits',
      'Privacy',
      'Terms',
    ]);

    // Clicking preview card converts to /solo/fast-food-chains
    await page.locator('.verdict-rank-link').click();
    await page.waitForURL(/\/solo\/fast-food-chains$/);

    // Hero Start a Room navigates to /packs?mode=host (clicking card opens QuickHostModal, not Solo), and /packs has permanent + Custom Board CTA
    await page.goto(`${baseURL}/`);
    await page.locator('.hero-cta-row a', { hasText: 'Start a Room' }).click();
    await page.waitForURL(/\/packs\?mode=host$/);
    await expect(page.locator('.packs-mode-banner.is-host')).toBeVisible();
    await page.locator('.pack-sleeve').first().locator('.pack-title-btn').click();
    await expect(page.locator('dialog.quick-host-dialog')).toBeVisible();
    await page.locator('dialog.quick-host-dialog').getByRole('button', { name: 'Close' }).click();
    const packsCustomBtn = page.locator('.packs-toolbar-controls a', { hasText: 'Custom Board' });
    await expect(packsCustomBtn).toBeVisible();
    await packsCustomBtn.click();
    await page.waitForURL(/\/create\?custom=1$/);

    // 2. Browsing unmodified stock packs stays 1-click instant and MUST NOT poison IndexedDB create_room_v1
    await page.goto(`${baseURL}/create?pack=fast-food-chains`);
    await expect(page.locator('.builder-title-input')).toHaveValue('Fast Food Chains');
    await expect(page.locator('.builder-template-strip')).toBeVisible();
    await page.locator('.builder-template-btn', { hasText: 'Movies' }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.locator('.builder-title-input')).toHaveValue('All-Time Movies');
    await page.waitForTimeout(450);

    await page.goto(`${baseURL}/create`);
    await expect(page.locator('.builder-title-input')).toHaveValue('');
    await expect(page.locator('.builder-drop-box.is-empty-canvas')).toBeVisible();
    await expect(page.locator('.builder-draft-banner')).toHaveCount(0);

    // 3. Real user edit saves draft; browsing /create?pack=X or /create?custom=1 MUST NOT overwrite it
    await page.locator('.builder-title-input').fill('My Secret Taco Rankings');
    await page.getByRole('button', { name: 'Paste List' }).click();
    await page.locator('.bulk-paste-box textarea').fill('Al Pastor\nCarnitas\nCarne Asada\nBirria');
    await page.locator('[data-smart-import-btn]').click();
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

    // Clicking Resume restores the draft cleanly & collapses topic strip into quiet Switch topic toggle
    await banner.getByRole('button', { name: 'Resume' }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.locator('.builder-title-input')).toHaveValue('My Secret Taco Rankings');
    await expect(page.locator('.unranked-grid')).toContainText('Al Pastor');
    await expect(page.locator('.builder-template-strip')).toHaveCount(0);
    await expect(page.locator('.builder-topic-toggle')).toBeVisible();

    await page.locator('.timer-pill', { hasText: '90s' }).click();
    // CSS cascade-layer regression guard: active gold pills/tabs keep dark ink (WCAG 2.2 AA)
    await assertMinContrast(page, '.timer-pill.is-active', 'create-active-timer-pill');
    await assertMinContrast(page, '.btn-ink, .btn-primary', 'create-primary-buttons');
    await page.locator('.tier-stamp.is-editable').first().click();
    const tierEditDialog = page.locator('dialog.tier-dialog');
    await expect(tierEditDialog).toBeVisible();
    await tierEditDialog.getByLabel('Label').fill('GOAT');
    await tierEditDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(tierEditDialog).not.toBeVisible();

    // Switching topic on an edited board requires confirmation; Keep Editing preserves work
    await page.locator('.builder-topic-toggle').click();
    await expect(page.locator('.builder-template-strip')).toBeVisible();
    await page.locator('.builder-template-btn', { hasText: 'Movies' }).click();
    const confirmDialog = page.locator('dialog.confirm-dialog[open]');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('My Secret Taco Rankings');
    await confirmDialog.getByRole('button', { name: 'Keep Editing' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(page.locator('.builder-title-input')).toHaveValue('My Secret Taco Rankings');
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('GOAT');

    // Confirming Start Blank resets cleanly and offers Undo to restore the full board
    await page.locator('.builder-template-btn', { hasText: /Blank/ }).click();
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.locator('[data-confirm-replace-btn]').click();
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('S');
    await expect(page.locator('.timer-pill.is-active')).toHaveText('3m');
    await expect(page.locator('.builder-toast')).toContainText('Started blank board');

    await page.locator('.builder-toast').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.builder-title-input')).toHaveValue('My Secret Taco Rankings');
    await expect(page.locator('.tier-stamp.is-editable .tier-letter').first()).toHaveText('GOAT');
    await expect(page.locator('.timer-pill.is-active')).toHaveText('90s');
    await expect(page.locator('.unranked-grid')).toContainText('Al Pastor');
    await expect(page.locator('.builder-topic-toggle')).toBeVisible();

    // Confirmed reset back to blank before rapid-flush check
    await page.locator('.builder-topic-toggle').click();
    await page.locator('.builder-template-btn', { hasText: /Blank/ }).click();
    await confirmDialog.locator('[data-confirm-replace-btn]').click();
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

test('Tier rows stay height-locked with 0px unranked-tray shift on drop across desktop and mobile', async ({
  browser,
  baseURL,
}) => {
  const viewports = [
    { name: 'desktop-1440', width: 1440, height: 900, mobile: false },
    { name: 'desktop-1280', width: 1280, height: 800, mobile: false },
    { name: 'mobile-390', width: 390, height: 844, mobile: true },
  ] as const;

  for (const vp of viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      ...(vp.mobile ? { hasTouch: true, isMobile: true } : {}),
    });
    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(`${vp.name}: ${err.message}`));

    try {
      await page.goto(`${baseURL}/solo/fast-food-chains`, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      await assertNoHorizontalOverflow(page, `${vp.name}-empty`);

      const snapshot = () =>
        page.evaluate(() => {
          const board = document.querySelector('.tier-board')!.getBoundingClientRect();
          const trayEl = document.querySelector<HTMLElement>('.unranked-tray');
          const trayVisible = Boolean(trayEl && getComputedStyle(trayEl).display !== 'none');
          const tray = trayEl?.getBoundingClientRect();
          const rowHeights = [...document.querySelectorAll('.tier-row')].map((row) =>
            Math.round(row.getBoundingClientRect().height)
          );
          const tiles = [...document.querySelectorAll('.tier-dropzone .item-tile')].map((tile) => {
            const r = tile.getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height) };
          });
          return {
            boardHeight: Math.round(board.height),
            boardBottom: Math.round(board.bottom + window.scrollY),
            trayTop: trayVisible && tray ? Math.round(tray.top + window.scrollY) : null,
            rowHeights,
            tiles,
          };
        });

      const before = await snapshot();
      if (vp.name === 'desktop-1440') {
        expect(before.trayTop!).toBeLessThan(vp.height);
      } else if (vp.name === 'desktop-1280') {
        expect(before.boardBottom).toBeLessThanOrEqual(vp.height);
      } else {
        expect(before.trayTop).toBeNull();
      }

      if (!vp.mobile) {
        // Real pointer drag of first unranked tile onto an empty visible tier must keep row & tray static
        const dragTier = vp.name === 'desktop-1280' ? 'C' : 'S';
        const firstTile = page.locator('.unranked-grid .item-tile').first();
        const targetZone = page.locator(`[data-tier-row="${dragTier}"] .tier-dropzone`);
        await firstTile.scrollIntoViewIfNeeded();
        const tileBox = (await firstTile.boundingBox())!;
        const zoneBox = (await targetZone.boundingBox())!;
        await page.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(zoneBox.x + 120, zoneBox.y + zoneBox.height / 2, { steps: 8 });
        const duringDrag = await snapshot();
        expect(duringDrag.boardHeight).toBe(before.boardHeight);
        expect(duringDrag.trayTop).toBe(before.trayTop);
        await page.mouse.up();
        await expect(page.locator(`[data-tier-row="${dragTier}"] .item-tile`)).toHaveCount(1);

        // Jump selection from the just-dropped tile to the next unranked item, then fill remaining tiers
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('.unranked-grid .item-tile.is-selected')).toHaveCount(1);
        for (const key of ['s', 'a', 'b', 'c', 'd', 'f']) {
          if (key.toUpperCase() === dragTier) continue;
          await page.keyboard.press(key);
        }
      } else {
        for (const tier of ['S', 'A', 'B', 'C', 'D', 'F'] as const) {
          const stamp = page.locator(`[data-quick-tier="${tier}"]`);
          await stamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await stamp.click();
        }
      }

      const after = await snapshot();
      expect(after.boardHeight).toBe(before.boardHeight);
      expect(after.trayTop).toBe(before.trayTop);
      expect(after.rowHeights).toEqual(before.rowHeights);
      expect(after.tiles.length).toBe(6);
      for (const tile of after.tiles) {
        expect(tile.w).toBe(tile.h);
      }

      // Toggling tile labels (Aa) must not shift board height or unranked tray
      if (!vp.mobile) {
        await page.locator('.label-toggle-btn').click();
      } else {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await page.locator('[data-toolbar-more-btn]').click();
        await page.locator('[data-mobile-label-toggle]').click();
        await page.keyboard.press('Escape');
      }
      const labelsOff = await snapshot();
      expect(labelsOff.boardHeight).toBe(before.boardHeight);
      expect(labelsOff.trayTop).toBe(before.trayTop);

      await assertNoHorizontalOverflow(page, `${vp.name}-filled`);

      // On Desktop 1440x900 live /r/:code, row 1 of unranked contenders must ALSO fit above 900px with 0px drop shift
      if (vp.name === 'desktop-1440') {
        await page.goto(`${baseURL}/packs?mode=host`, { waitUntil: 'networkidle' });
        await page.locator('.pack-sleeve').first().locator('.pack-title-btn').click();
        const qh = page.locator('dialog.quick-host-dialog');
        await expect(qh).toBeVisible();
        await qh.getByRole('button', { name: 'Launch Room' }).click();
        await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
        await expect(page.locator('.tier-board')).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const roomEmpty = await page.evaluate(() => {
          const board = document.querySelector('.tier-board')!.getBoundingClientRect();
          const tray = document.querySelector('.unranked-tray')!.getBoundingClientRect();
          const firstTile = document
            .querySelector('.unranked-grid .item-tile')!
            .getBoundingClientRect();
          return {
            boardHeight: Math.round(board.height),
            trayTop: Math.round(tray.top + window.scrollY),
            firstTileBottom: Math.round(firstTile.bottom),
          };
        });
        expect(roomEmpty.firstTileBottom).toBeLessThanOrEqual(vp.height);

        for (const key of ['s', 'a', 'b', 'c', 'd', 'f']) {
          await page.keyboard.press(key);
        }
        const roomFilled = await page.evaluate(() => {
          const board = document.querySelector('.tier-board')!.getBoundingClientRect();
          const tray = document.querySelector('.unranked-tray')!.getBoundingClientRect();
          const firstTile = document
            .querySelector('.unranked-grid .item-tile')!
            .getBoundingClientRect();
          return {
            boardHeight: Math.round(board.height),
            trayTop: Math.round(tray.top + window.scrollY),
            firstTileBottom: Math.round(firstTile.bottom),
          };
        });
        expect(roomFilled.boardHeight).toBe(roomEmpty.boardHeight);
        expect(roomFilled.trayTop).toBe(roomEmpty.trayTop);
        expect(roomFilled.firstTileBottom).toBeLessThanOrEqual(vp.height);
      }

      expect(pageErrors).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
});

test('Milestone 3: Smart CSV importer, Publish Community Template -> /templates & /tier-list/:slug, OBS transparent overlay Showtime sync, and Discord Activity framing', async ({
  browser,
  baseURL,
}) => {
  const hostCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const obsCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  const hostPage = await hostCtx.newPage();
  const obsPage = await obsCtx.newPage();
  const guestPage = await guestCtx.newPage();
  const mobilePage = await mobileCtx.newPage();

  const pageErrors: string[] = [];
  hostPage.on('pageerror', (err) => pageErrors.push(`HOST: ${err.message}`));
  obsPage.on('pageerror', (err) => pageErrors.push(`OBS: ${err.message}`));
  guestPage.on('pageerror', (err) => pageErrors.push(`GUEST: ${err.message}`));
  mobilePage.on('pageerror', (err) => pageErrors.push(`MOBILE: ${err.message}`));

  try {
    // 1. Curated 42-pack SEO landing page (/tier-list/:slug) renders 18 editorial WebP tiles with zero duplicate nameplates
    const curatedResp = await hostPage.goto(`${baseURL}/tier-list/shonen-anime-icons`, {
      waitUntil: 'networkidle',
    });
    expect(curatedResp?.status()).toBe(200);
    await expect(hostPage.locator('.template-hero h1')).toContainText('Shonen Anime Classics');
    await expect(hostPage.locator('.template-preview-tile')).toHaveCount(18);
    await expect(hostPage.locator('.template-preview-name')).toHaveCount(0);
    const loadedImgs = await hostPage.evaluate(() =>
      [...document.querySelectorAll<HTMLImageElement>('.template-preview-art img')].every(
        (img) => img.complete && img.naturalWidth > 0 && img.alt.trim().length > 0
      )
    );
    expect(loadedImgs).toBe(true);

    // Unknown /tier-list/:badSlug returns real HTTP 404
    const missingTplResp = await hostPage.goto(`${baseURL}/tier-list/definitely-missing-slug-xyz`);
    expect(missingTplResp?.status()).toBe(404);
    await expect(hostPage.getByRole('heading', { name: 'Template Not Found' })).toBeVisible();

    // 2. Sign in locally on /create?custom=1, disable auto-photos for pure text template test, Smart-Import CSV, and Publish Template
    await hostPage.goto(`${baseURL}/create?custom=1`);
    await hostPage.locator('.header-signin-link').click();
    await hostPage
      .locator('dialog.auth-dialog')
      .getByRole('button', { name: /Continue with Google/i })
      .click();
    await expect(hostPage.locator('dialog.auth-dialog')).not.toBeVisible();

    await hostPage.locator('.builder-options-summary').click();
    await hostPage.getByLabel('Auto-fetch photos for typed items').uncheck();

    await hostPage.locator('.builder-title-input').fill('Indie & JRPG Masterpieces');
    await hostPage.getByRole('button', { name: 'Paste List' }).click();
    await hostPage
      .locator('.bulk-paste-box textarea')
      .fill(
        'name,genre\nChrono Trigger,JRPG\nHollow Knight,Metroidvania\nHades,Roguelike\nOuter Wilds,Exploration\nChrono Trigger,Duplicate'
      );
    await expect(hostPage.locator('.smart-import-hint')).toContainText('CSV table');
    await expect(hostPage.locator('.smart-import-hint')).toContainText('4');
    await hostPage.getByRole('button', { name: /Import/i }).click();
    await expect(hostPage.locator('.unranked-grid .item-tile')).toHaveCount(4);

    await hostPage.locator('[data-publish-template-btn]').click();
    const publishedBanner = hostPage.locator('[data-published-template]');
    await expect(publishedBanner).toBeVisible();
    await expect(publishedBanner).toContainText('Indie & JRPG Masterpieces');

    // 3. Browse /templates (44px coarse search input on mobile) -> /tier-list/:slug (dark-jewel poster cards, Play Solo -> /solo/custom, report modal) -> launch room
    await mobilePage.goto(`${baseURL}/templates`);
    await assertNoHorizontalOverflow(mobilePage, 'templates-mobile');
    const searchInputBox = (await mobilePage.locator('#templates-search').boundingBox())!;
    expect(searchInputBox.height).toBeGreaterThanOrEqual(38);

    await hostPage.goto(`${baseURL}/templates`);
    await expect(hostPage.locator('.templates-grid')).toContainText('Indie & JRPG Masterpieces');
    await hostPage
      .locator('.template-card', { hasText: 'Indie & JRPG Masterpieces' })
      .getByRole('link', { name: 'View Template' })
      .click();
    await hostPage.waitForURL(/\/tier-list\/indie-jrpg-masterpieces/);
    const templateUrl = hostPage.url();
    await expect(hostPage.locator('.template-hero h1')).toHaveText('Indie & JRPG Masterpieces');
    await expect(hostPage.locator('.template-preview-tile.is-poster-card')).toHaveCount(4);
    await expect(hostPage.locator('.template-preview-initials')).toHaveCount(0);
    await expect(hostPage.locator('.template-preview-name')).toHaveCount(0);
    await assertMinContrast(
      hostPage,
      '.template-preview-poster-title',
      'template-poster-card-title'
    );

    // Community Template Play Solo launches /solo/custom preloaded with all 4 contenders
    await hostPage.getByRole('button', { name: 'Play Solo' }).click();
    await hostPage.waitForURL(/\/solo\/custom$/);
    await expect(hostPage.locator('.unranked-grid .item-tile')).toHaveCount(4);
    await hostPage.goto(templateUrl);

    await guestPage.goto(templateUrl);
    await guestPage.getByRole('button', { name: /Report template/i }).click();
    const tplReportDialog = guestPage.locator('dialog.report-dialog');
    await expect(tplReportDialog).toBeVisible();
    await tplReportDialog.getByRole('button', { name: 'Submit Report' }).click();
    await expect(guestPage.locator('.form-success')).toContainText('Report submitted');

    await hostPage.getByRole('button', { name: 'Host Multiplayer Room' }).click();
    await hostPage.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomUrl = hostPage.url();
    const roomCode = roomUrl.split('/r/')[1]!;

    // 4. OBS Browser-Source Overlay (/r/:code/overlay): chrome-free, transparent bg, live lock ticker & Showtime sync
    await obsPage.goto(`${baseURL}/r/${roomCode}/overlay`);
    await expect(obsPage.locator('.site-header')).toHaveCount(0);
    await expect(obsPage.locator('.site-footer')).toHaveCount(0);
    await expect(obsPage.locator('[data-obs-overlay]')).toHaveAttribute(
      'data-obs-bg',
      'transparent'
    );
    await expect(obsPage.locator('[data-obs-overlay]')).toHaveAttribute(
      'data-obs-phase',
      'ranking'
    );
    const obsBodyBg = await obsPage.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(obsBodyBg).toBe('rgba(0, 0, 0, 0)');
    await expect(obsPage.locator('[data-obs-lock-count]')).toContainText('0/1 LOCKED');

    // Host ranks all 4 in S; guest ranks 1 in F and 3 in A -> verifies leave-host-out Host vs. Chat math (0/4 exact, 60% sync, 5-tier clash!)
    await expect(hostPage.locator('.unranked-grid .item-tile').first()).toBeVisible();
    for (const key of ['s', 's', 's', 's']) {
      await hostPage.keyboard.press(key);
    }
    await hostPage.locator('[data-lock-btn]').click();

    await guestPage.goto(roomUrl);
    await guestPage.locator('input[placeholder*="Jordan"]').fill('StreamChatAlex');
    await guestPage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(guestPage.locator('.unranked-grid .item-tile').first()).toBeVisible();
    for (const key of ['f', 'a', 'a', 'a']) {
      await guestPage.keyboard.press(key);
    }
    await guestPage.locator('[data-lock-btn]').click();

    await expect(hostPage.locator('.tier-board.is-revealed')).toBeVisible({ timeout: 10_000 });

    // Verify leave-host-out Host vs. Chat math (Chat excludes Host's own S picks: 0/4 exact matches, 60% sync, 5-tier gap)
    await hostPage.locator('.reveal-panel-tabs').getByRole('tab', { name: /Host vs\. Chat/i }).click();
    await expect(hostPage.locator('[data-hvc-exact]')).toHaveText('0/4');
    await expect(hostPage.locator('[data-hvc-compat]')).toHaveText('60%');
    await expect(hostPage.locator('[data-hvc-clash-grid]')).toContainText(
      '5 tiers higher than chat'
    );

    // Start Showtime on Host (stage 0 = all sealed), step 1 tier (stage 1 = F unsealed, S sealed), then Exit Showtime unveils drama callout
    await hostPage.locator('[data-showtime-btn]').click();
    await hostPage.locator('[data-showtime-pause-btn]').click();
    await hostPage.locator('[data-showtime-next-btn]').click();
    await expect(obsPage.locator('[data-obs-overlay]')).toHaveAttribute(
      'data-obs-phase',
      'revealed',
      { timeout: 10_000 }
    );
    await expect(obsPage.locator('[data-obs-tier="F"]')).toHaveAttribute(
      'data-obs-sealed',
      'false',
      { timeout: 8_000 }
    );
    await expect(obsPage.locator('[data-obs-tier="S"]')).toHaveAttribute('data-obs-sealed', 'true');

    await hostPage.locator('[data-showtime-btn]').click();
    await expect(obsPage.locator('[data-obs-tier="S"]')).toHaveAttribute(
      'data-obs-sealed',
      'false',
      { timeout: 8_000 }
    );
    await expect(obsPage.locator('[data-obs-drama-callout]')).toBeVisible({ timeout: 8_000 });

    // 5. Native Discord Activity route (/discord-activity): scoped iframe CSP, no X-Frame-Options, local token handshake
    const discordResp = await guestPage.goto(
      `${baseURL}/discord-activity?frame_id=frame123&instance_id=inst456&channel_id=987654321&code=local_dev_code`
    );
    expect(discordResp?.status()).toBe(200);
    const discordHeaders = discordResp?.headers() ?? {};
    expect(discordHeaders['x-frame-options']).toBeUndefined();
    expect(discordHeaders['content-security-policy']).toContain(
      "frame-ancestors 'self' https://discord.com https://*.discordsays.com"
    );
    await expect(guestPage.locator('[data-discord-activity-mode]')).toContainText(
      'DISCORD VOICE ACTIVITY'
    );
    await expect(guestPage.locator('[data-discord-activity-status]')).toContainText(
      'Signed in for Discord Voice as Discord Activity Player'
    );
    await expect(
      guestPage.locator('[data-discord-activity-stage]').getByRole('link', { name: /Browse 42 Packs/i })
    ).toBeVisible();
    await assertMinContrast(guestPage, '.btn-primary', 'discord-activity-primary-cta');

    // 6. Twitch Login modal CTA (local dev mode) & /auth/twitch-complete graceful error state
    const twitchCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const twitchPage = await twitchCtx.newPage();
    twitchPage.on('pageerror', (err) => pageErrors.push(`TWITCH: ${err.message}`));
    try {
      await twitchPage.goto(`${baseURL}/`);
      await twitchPage.locator('.header-signin-link').click();
      const authDialog = twitchPage.locator('dialog.auth-dialog');
      await expect(authDialog.getByRole('button', { name: /Continue with Twitch/i })).toBeVisible();
      await authDialog.locator('#local-dev-display-name').fill('StreamerSam');
      await authDialog.getByRole('button', { name: /Continue with Twitch/i }).click();
      await expect(authDialog).not.toBeVisible();
      await expect(twitchPage.locator('.header-user-chip, .site-header')).toContainText('StreamerSam');

      await twitchPage.goto(`${baseURL}/auth/twitch-complete`);
      await expect(twitchPage.getByRole('heading', { name: /Twitch Sign-In Failed/i })).toBeVisible();
    } finally {
      await twitchCtx.close();
    }

    expect(pageErrors).toEqual([]);
  } finally {
    await hostCtx.close();
    await obsCtx.close();
    await guestCtx.close();
    await mobileCtx.close();
  }
});
