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
      .filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        );
      })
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
        expect(ratios.length, `${label} (${selector}) matched 0 visible elements`).toBeGreaterThan(0);
        return Math.min(...ratios);
      },
      { message: `${label} (${selector}) settled contrast must be >= ${min}:1`, timeout: 3_000 }
    )
    .toBeGreaterThanOrEqual(min);
}

async function assertVisibleTextControlsMin16px(page: Page, label: string) {
  const offenders = await page.evaluate(() => {
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]):not([type="range"]):not([type="color"]), select, textarea'
      ),
    ];
    return controls
      .filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        );
      })
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        cls: el.className || null,
        fontSize: parseFloat(getComputedStyle(el).fontSize),
      }))
      .filter((info) => info.fontSize < 16);
  });
  expect(offenders, `${label}: all visible mobile inputs/selects/textareas must be >= 16px`).toEqual(
    []
  );
}

async function assertSingleRowHeader(page: Page, label: string) {
  const headerBox = (await page.locator('.site-header').boundingBox())!;
  expect(headerBox).toBeTruthy();
  expect(
    headerBox.height,
    `${label}: mobile .site-header height (${headerBox.height}px) must be single-row <= 64px`
  ).toBeLessThanOrEqual(64);
}

test('Mobile 390x844 & 375x667 portrait: single-row header, menu code join, tap-row/edit/Pass/Undo, dock unmount on completion, contrast & >=16px inputs', async ({
  browser,
  baseURL,
}) => {
  const desktopHostCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const iphone15Ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const iphoneSeCtx = await browser.newContext({
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });

  const hostPage = await desktopHostCtx.newPage();
  const mobilePage = await iphone15Ctx.newPage();
  const sePage = await iphoneSeCtx.newPage();

  const pageErrors: string[] = [];
  hostPage.on('pageerror', (err) => pageErrors.push(`HOST: ${err.message}`));
  mobilePage.on('pageerror', (err) => pageErrors.push(`MOBILE-390: ${err.message}`));
  sePage.on('pageerror', (err) => pageErrors.push(`MOBILE-375: ${err.message}`));

  try {
    // 1. Desktop host launches a 6-item visual War Room and verifies 1440x900 desktop invariants stay intact
    await hostPage.goto(`${baseURL}/packs?mode=host`);
    await hostPage.locator('.pack-sleeve').first().locator('.pack-title-btn').click();
    const hostModal = hostPage.locator('dialog.quick-host-dialog');
    await expect(hostModal).toBeVisible();
    await hostModal.locator('.quick-brawl-pill', { hasText: /Quick Brawl/i }).click();
    await hostModal.getByRole('button', { name: 'Launch Room' }).click();
    await hostPage.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomCode = hostPage.url().split('/r/')[1]!;

    // Desktop regression guards: mobile dock hidden; empty-dropzone click does NOT place
    await expect(hostPage.locator('.quick-tier-dock')).toBeHidden();
    await hostPage.locator('[data-tier-row="S"] .tier-dropzone').click();
    await expect(hostPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(0);

    // 2. 390x844 Home & Packs: single-row header (<=64px), >=16px inputs, >=44px menu target, zero overflow
    await mobilePage.goto(`${baseURL}/`);
    await assertSingleRowHeader(mobilePage, 'home-390');
    await assertNoHorizontalOverflow(mobilePage, 'home-390');
    await assertVisibleTextControlsMin16px(mobilePage, 'home-390');
    await expect(mobilePage.locator('.site-footer')).toBeVisible();
    await expect(mobilePage.locator('.site-header .header-nav')).toBeHidden();

    const menuBtn = mobilePage.locator('.header-menu-btn');
    const menuBtnBox = (await menuBtn.boundingBox())!;
    expect(menuBtnBox.width).toBeGreaterThanOrEqual(44);
    expect(menuBtnBox.height).toBeGreaterThanOrEqual(44);
    await menuBtn.click();
    await expect(menuBtn).toHaveAttribute('aria-expanded', 'true');
    const mobileMenu = mobilePage.locator('#mobile-nav-menu');
    await expect(mobileMenu).toBeVisible();
    await expect(mobileMenu.locator('#mobile-menu-room-code')).toBeVisible();
    await assertVisibleTextControlsMin16px(mobilePage, 'home-mobile-menu-390');
    await assertMinContrast(mobilePage, '.mobile-menu-link, .mobile-menu-code-submit', 'mobile-menu');
    const firstMenuLinkBox = (await mobileMenu.locator('.mobile-menu-link').first().boundingBox())!;
    expect(firstMenuLinkBox.height).toBeGreaterThanOrEqual(44);

    // Escape closes mobile menu cleanly
    await mobilePage.keyboard.press('Escape');
    await expect(mobileMenu).toHaveCount(0);

    // /packs + QuickHostModal input font-size & zero overflow
    await mobilePage.goto(`${baseURL}/packs`);
    await assertSingleRowHeader(mobilePage, 'packs-390');
    await assertNoHorizontalOverflow(mobilePage, 'packs-390');
    await assertVisibleTextControlsMin16px(mobilePage, 'packs-390');
    await mobilePage.locator('.pack-sleeve').first().getByRole('button', { name: /Host Room/i }).click();
    await expect(mobilePage.locator('dialog.quick-host-dialog')).toBeVisible();
    await assertVisibleTextControlsMin16px(mobilePage, 'quick-host-modal-390');
    await mobilePage.locator('dialog.quick-host-dialog').getByRole('button', { name: 'Close' }).click();

    // 3. Join the live War Room via the mobile menu's inline Join Room by Code form
    await mobilePage.locator('.header-menu-btn').click();
    await mobilePage.locator('#mobile-menu-room-code').fill(roomCode);
    const joinSubmitBox = (await mobilePage.locator('.mobile-menu-code-submit').boundingBox())!;
    expect(joinSubmitBox.height).toBeGreaterThanOrEqual(44);
    await mobilePage.locator('.mobile-menu-code-submit').click();
    await mobilePage.waitForURL(new RegExp(`/r/${roomCode}$`));

    // Join Gate: single-row header, >=16px nickname input, no auto-focus steal on coarse touch, zero overflow
    await assertSingleRowHeader(mobilePage, 'warroom-joingate-390');
    await assertNoHorizontalOverflow(mobilePage, 'warroom-joingate-390');
    await assertVisibleTextControlsMin16px(mobilePage, 'warroom-joingate-390');
    await mobilePage.locator('input[placeholder*="Jordan"]').fill('PhoneAlex');
    await mobilePage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(mobilePage.locator('.ranking-workspace')).toBeVisible();

    // Active ranking workspace hides global footer on <640px & stays zero-overflow with single-row header
    await assertSingleRowHeader(mobilePage, 'warroom-ranking-390');
    await assertNoHorizontalOverflow(mobilePage, 'warroom-ranking-390');
    await expect(mobilePage.locator('.site-footer')).toBeHidden();

    // 4. Verify single-mode mobile invariants on War Room (390x844):
    //    a) Zero Board|Deck toggle or Deck stage; minimal footer has ONLY slim swipe cue + big 96px tile carousel
    await expect(mobilePage.locator('[data-mobile-mode-deck]')).toHaveCount(0);
    await expect(mobilePage.locator('[data-mobile-mode-board]')).toHaveCount(0);
    await expect(mobilePage.locator('[data-mobile-deck-stage]')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock')).toBeVisible();
    await expect(mobilePage.locator('.quick-tier-dock .quick-dock-swipe-cue')).toBeVisible();
    await expect(mobilePage.locator('.quick-tier-dock [data-dock-strip]')).toBeVisible();
    await expect(mobilePage.locator('.quick-tier-dock [data-quick-tier]')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock .quick-dock-title')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock [data-quick-pass]')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock [data-quick-skip]')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock [data-dock-all-btn]')).toHaveCount(0);
    await expect(mobilePage.locator('.quick-tier-dock button:not(.item-tile)')).toHaveCount(0);

    //    b) NO item-count numbers inside mobile .tier-stamp (before and after placing items)
    const initialStampTexts = await mobilePage
      .locator('.tier-board .tier-stamp')
      .allInnerTexts();
    expect(initialStampTexts.map((t) => t.trim())).toEqual(['S', 'A', 'B', 'C', 'D', 'F']);
    const initialRawStampTexts = await mobilePage
      .locator('.tier-board .tier-stamp')
      .allTextContents();
    expect(initialRawStampTexts.some((t) => /\d/.test(t))).toBe(false);

    //    c) Large unranked dock carousel tiles (>= 90px) with active tile selected at index 0
    const firstDockTile = mobilePage.locator('[data-dock-strip] .item-tile').first();
    await expect(firstDockTile).toHaveClass(/is-selected/);
    const firstDockTileBox = (await firstDockTile.boundingBox())!;
    expect(firstDockTileBox.width).toBeGreaterThanOrEqual(90);
    expect(firstDockTileBox.height).toBeGreaterThanOrEqual(90);
    const firstActiveId = (await firstDockTile.getAttribute('data-item-id'))!;

    //    d) Horizontal touch swipe on dock tile aborts drag so carousel can scroll without placing
    await mobilePage.evaluate(() => {
      const tile = document.querySelector<HTMLElement>('[data-dock-strip] .item-tile');
      if (!tile) return;
      const r = tile.getBoundingClientRect();
      const mkTouch = (x: number, y: number) =>
        new Touch({ identifier: 1, target: tile, clientX: x, clientY: y, pageX: x, pageY: y });
      tile.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [mkTouch(r.left + 60, r.top + 30)],
          changedTouches: [mkTouch(r.left + 60, r.top + 30)],
        })
      );
      tile.dispatchEvent(
        new TouchEvent('touchmove', {
          bubbles: true,
          cancelable: true,
          touches: [mkTouch(r.left - 40, r.top + 28)],
          changedTouches: [mkTouch(r.left - 40, r.top + 28)],
        })
      );
      tile.dispatchEvent(
        new TouchEvent('touchend', {
          bubbles: true,
          cancelable: true,
          touches: [],
          changedTouches: [mkTouch(r.left - 40, r.top + 28)],
        })
      );
    });
    await expect(mobilePage.locator('.tier-dropzone .item-tile')).toHaveCount(0);

    //    e) Tapping a tier row's dropzone directly places the selected item & auto-advances
    await mobilePage.locator('[data-tier-row-tap="S"] .tier-dropzone').click({
      position: { x: 40, y: 30 },
    });
    await expect(mobilePage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(1);
    const placedBoardTileBox = (await mobilePage
      .locator('[data-tier-row="S"] .item-tile')
      .first()
      .boundingBox())!;
    expect(placedBoardTileBox.width).toBeGreaterThanOrEqual(80);
    expect(placedBoardTileBox.height).toBeGreaterThanOrEqual(80);

    // Still NO item-count numbers inside .tier-stamp after placement!
    const afterPlaceStampTexts = await mobilePage
      .locator('.tier-board .tier-stamp')
      .allInnerTexts();
    expect(afterPlaceStampTexts.map((t) => t.trim())).toEqual(['S', 'A', 'B', 'C', 'D', 'F']);
    const afterRawStampTexts = await mobilePage
      .locator('.tier-board .tier-stamp')
      .allTextContents();
    expect(afterRawStampTexts.some((t) => /\d/.test(t))).toBe(false);

    const secondActiveId = await mobilePage
      .locator('[data-dock-strip] .item-tile.is-selected')
      .getAttribute('data-item-id');
    expect(secondActiveId).toBeTruthy();
    expect(secondActiveId).not.toBe(firstActiveId);

    //    f) Tapping another tile in [data-dock-strip] selects it; top toolbar Pass & Undo work cleanly
    const thirdStripTile = mobilePage.locator('[data-dock-strip] .item-tile').nth(1);
    const thirdStripId = (await thirdStripTile.getAttribute('data-item-id'))!;
    await thirdStripTile.click();
    await expect(thirdStripTile).toHaveClass(/is-selected/);

    await mobilePage.locator('[data-toolbar-more-btn]').click();
    await mobilePage.locator('[data-mobile-pass-btn]').click();
    await expect(mobilePage.locator('[data-pass-shelf]')).toBeVisible();
    await expect(mobilePage.locator('[data-toolbar-pass-badge]')).toContainText('1 Passed');
    await mobilePage.locator('[data-mobile-undo-btn]').click();
    await expect(mobilePage.locator('[data-pass-shelf]')).toHaveCount(0);
    expect(thirdStripId).not.toBe(firstActiveId);

    //    h) Natural vertical wrapping overflow when 5 items are placed into S-tier + placed-tile edit bar
    for (let i = 0; i < 4; i += 1) {
      await mobilePage.locator('[data-tier-row="S"] .tier-stamp').click();
    }
    await expect(mobilePage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(5);

    // Regression guard: after rapid placements, active gold-highlighted tile in [data-dock-strip] is never clipped off left/right edges
    await expect
      .poll(async () => {
        const stripBox = await mobilePage.locator('[data-dock-strip]').boundingBox();
        const activeDockBox = await mobilePage
          .locator('[data-dock-strip] .item-tile.is-selected')
          .boundingBox();
        if (!stripBox || !activeDockBox) return false;
        return (
          activeDockBox.x >= stripBox.x - 1 &&
          activeDockBox.x + activeDockBox.width <= stripBox.x + stripBox.width + 1
        );
      })
      .toBe(true);
    const wrappedSRowBox = (await mobilePage.locator('[data-tier-row="S"]').boundingBox())!;
    // 5 x 84px tiles on 390px wide row (334px dropzone) wrap naturally onto 2 lines (>= 172px height)
    expect(wrappedSRowBox.height).toBeGreaterThanOrEqual(170);
    await assertNoHorizontalOverflow(mobilePage, 'warroom-wrapped-s-row-390');

    // Tap the 2nd placed tile in S-tier -> compact inline edit bar opens with Move Left, Move Right, Unrank, Done
    const sTiles = mobilePage.locator('[data-tier-row="S"] .item-tile');
    const firstPlacedId = await sTiles.nth(0).getAttribute('data-item-id');
    const secondPlacedId = await sTiles.nth(1).getAttribute('data-item-id');
    await sTiles.nth(1).click();
    await expect(mobilePage.locator('[data-dock-edit-state]')).toBeVisible();
    await expect(mobilePage.locator('[data-dock-edit-state] .quick-dock-edit-badge')).toHaveText(
      'S'
    );
    await assertMinContrast(
      mobilePage,
      '.quick-dock-edit-name, .quick-dock-edit-badge, .dock-action-btn:not(:disabled)',
      'placed-edit-bar-contrast'
    );
    await mobilePage.locator('[data-dock-move-left]').click();
    await expect(sTiles.nth(0)).toHaveAttribute('data-item-id', secondPlacedId!);
    await expect(sTiles.nth(1)).toHaveAttribute('data-item-id', firstPlacedId!);

    await mobilePage.locator('[data-dock-move-right]').click();
    await expect(sTiles.nth(0)).toHaveAttribute('data-item-id', firstPlacedId!);
    await expect(sTiles.nth(1)).toHaveAttribute('data-item-id', secondPlacedId!);

    // Unrank puts the tile cleanly back into the unranked pool (count drops from 5 -> 4)
    await mobilePage.locator('[data-dock-unrank]').click();
    await expect(mobilePage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(4);
    await expect(mobilePage.locator('[data-dock-edit-state]')).toHaveCount(0);

    // WCAG 2.2 AA contrast & >=44px touch targets on mobile ranking controls
    await assertMinContrast(mobilePage, '.quick-dock-swipe-cue', 'mobile-dock-cue-contrast');
    for (const sel of ['[data-mobile-undo-btn]', '[data-toolbar-more-btn]']) {
      const box = (await mobilePage.locator(sel).boundingBox())!;
      expect(box.width, `${sel} width >= 44px`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${sel} height >= 44px`).toBeGreaterThanOrEqual(44);
    }

    // 5. Rank remaining 8 contenders directly on the board -> .quick-tier-dock unmounts completely
    //    and top Lock In CTA handles finishing!
    const remainingTiers = ['A', 'B', 'C', 'D', 'F', 'A', 'B', 'C'] as const;
    for (const t of remainingTiers) {
      const stamp = mobilePage.locator(`[data-quick-tier="${t}"]`);
      await stamp.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await stamp.click();
    }
    await expect(mobilePage.locator('.tier-board')).toBeVisible();
    await expect(mobilePage.locator('.quick-tier-dock')).toHaveCount(0);
    await expect(mobilePage.locator('[data-lock-btn]')).toBeVisible();

    // 6. iPhone SE (375x667) portrait check on Solo (/solo/fast-food-chains):
    //    single-row header, >=16px pack select, zero horizontal overflow
    await sePage.goto(`${baseURL}/solo/fast-food-chains`);
    await assertSingleRowHeader(sePage, 'solo-se-375');
    await assertNoHorizontalOverflow(sePage, 'solo-se-375-board');
    await assertVisibleTextControlsMin16px(sePage, 'solo-se-375');
    await expect(sePage.locator('[data-mobile-mode-deck]')).toHaveCount(0);
    await expect(sePage.locator('.quick-tier-dock [data-quick-tier]')).toHaveCount(0);

    const seDockTileBox = (await sePage.locator('[data-dock-strip] .item-tile').first().boundingBox())!;
    expect(seDockTileBox.width).toBeGreaterThanOrEqual(90);
    expect(seDockTileBox.height).toBeGreaterThanOrEqual(90);

    await sePage.locator('[data-tier-row-tap="A"] .tier-dropzone').click({
      position: { x: 40, y: 30 },
    });
    await expect(sePage.locator('[data-tier-row="A"] .item-tile')).toHaveCount(1);
    await assertNoHorizontalOverflow(sePage, 'solo-se-375-after-place');

    expect(pageErrors).toEqual([]);
  } finally {
    await desktopHostCtx.close();
    await iphone15Ctx.close();
    await iphoneSeCtx.close();
  }
});

test('Mobile 844x390 landscape: side-by-side Board (~64% left) + Contender Dock (~36% right) split view with zero overflow', async ({
  browser,
  baseURL,
}) => {
  const landscapeCtx = await browser.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await landscapeCtx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`LANDSCAPE: ${err.message}`));

  try {
    await page.goto(`${baseURL}/solo/fast-food-chains`);
    await expect(page.locator('.tier-board')).toBeVisible();
    await expect(page.locator('.quick-tier-dock')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'solo-landscape-844x390');
    await assertVisibleTextControlsMin16px(page, 'solo-landscape-844x390');

    // Verify side-by-side split layout: board occupies left ~64% above the fold, dock occupies fixed right ~36% rail
    const boardBox = (await page.locator('.tier-board').boundingBox())!;
    const dockBox = (await page.locator('.quick-tier-dock').boundingBox())!;
    expect(boardBox.y).toBeLessThan(210);
    expect(boardBox.width).toBeGreaterThanOrEqual(450);
    expect(dockBox.width).toBeGreaterThanOrEqual(245);
    expect(dockBox.width).toBeLessThanOrEqual(350);
    expect(dockBox.x).toBeGreaterThanOrEqual(boardBox.x + boardBox.width - 2);
    // Dock does not sit across the bottom full width (its top starts near header, well above y=100)
    expect(dockBox.y).toBeLessThanOrEqual(80);

    // Direct tap-tier-row placement in landscape split view works cleanly with zero overflow
    await expect(page.locator('[data-mobile-mode-deck]')).toHaveCount(0);
    await page.locator('[data-tier-row-tap="S"] .tier-dropzone').click({
      position: { x: 60, y: 30 },
    });
    await expect(page.locator('[data-tier-row="S"] .item-tile')).toHaveCount(1);
    await assertNoHorizontalOverflow(page, 'solo-landscape-after-place-844x390');

    expect(pageErrors).toEqual([]);
  } finally {
    await landscapeCtx.close();
  }
});

test('Mobile 390x844 real touch & mouse drag-and-drop: 0ms dock drag-up, horizontal carousel swipe, 150ms+ board-tile drag, scrolled dock-to-tier drag, and narrow mouse drag', async ({
  browser,
  baseURL,
}) => {
  const touchCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const narrowMouseCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: false,
    isMobile: false,
  });

  const touchPage = await touchCtx.newPage();
  const mousePage = await narrowMouseCtx.newPage();
  const cdp = await touchCtx.newCDPSession(touchPage);

  const pageErrors: string[] = [];
  touchPage.on('pageerror', (err) => pageErrors.push(`TOUCH-DRAG: ${err.message}`));
  mousePage.on('pageerror', (err) => pageErrors.push(`MOUSE-DRAG: ${err.message}`));

  /** Dispatches real Chromium compositor touch gestures (honoring CSS touch-action & passive listeners). */
  async function cdpTouchDrag(
    from: { x: number; y: number },
    to: { x: number; y: number },
    options?: { holdMs?: number; steps?: number }
  ) {
    const steps = options?.steps ?? 10;
    const startX = Math.round(from.x);
    const startY = Math.round(from.y);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: startY, id: 1 }],
    });
    if (options?.holdMs && options.holdMs > 0) {
      await touchPage.waitForTimeout(options.holdMs);
    }
    for (let i = 1; i <= steps; i += 1) {
      const x = Math.round(startX + ((to.x - startX) * i) / steps);
      const y = Math.round(startY + ((to.y - startY) * i) / steps);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y, id: 1 }],
      });
      await touchPage.waitForTimeout(12);
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  }

  try {
    await touchPage.goto(`${baseURL}/solo/fast-food-chains`);
    await expect(touchPage.locator('.tier-board')).toBeVisible();
    await expect(touchPage.locator('[data-dock-strip] .item-tile').first()).toBeVisible();

    // Regression guard: fresh shuffled Solo board starts stationary at index 0 (scrollLeft === 0)
    await expect(touchPage.locator('[data-dock-strip] .item-tile').first()).toHaveClass(
      /is-selected/
    );
    expect(await touchPage.locator('[data-dock-strip]').evaluate((el) => el.scrollLeft)).toBe(0);

    // 1. Immediate touch drag-up (0ms hold!) from first dock tile in [data-dock-strip] onto S-Tier & A-Tier
    const firstDockTile = touchPage.locator('[data-dock-strip] .item-tile').first();
    const firstItemId = (await firstDockTile.getAttribute('data-item-id'))!;
    const firstDockBox = (await firstDockTile.boundingBox())!;
    expect(firstDockBox.x).toBeGreaterThanOrEqual(0);
    expect(firstDockBox.x).toBeLessThan(40);
    const sDropBox = (await touchPage.locator('[data-tier-row="S"] .tier-dropzone').boundingBox())!;

    await cdpTouchDrag(
      { x: firstDockBox.x + firstDockBox.width / 2, y: firstDockBox.y + firstDockBox.height / 2 },
      { x: sDropBox.x + 80, y: sDropBox.y + sDropBox.height / 2 },
      { holdMs: 0, steps: 10 }
    );
    await expect(
      touchPage.locator(`[data-tier-row="S"] .item-tile[data-item-id="${firstItemId}"]`)
    ).toBeVisible();

    const secondDockTile = touchPage.locator('[data-dock-strip] .item-tile').first();
    const secondItemId = (await secondDockTile.getAttribute('data-item-id'))!;
    const secondDockBox = (await secondDockTile.boundingBox())!;
    expect(secondDockBox.x).toBeGreaterThanOrEqual(0);
    expect(secondDockBox.x).toBeLessThan(40);
    const aDropBox = (await touchPage.locator('[data-tier-row="A"] .tier-dropzone').boundingBox())!;

    await cdpTouchDrag(
      { x: secondDockBox.x + secondDockBox.width / 2, y: secondDockBox.y + secondDockBox.height / 2 },
      { x: aDropBox.x + 80, y: aDropBox.y + aDropBox.height / 2 },
      { holdMs: 0, steps: 10 }
    );
    await expect(
      touchPage.locator(`[data-tier-row="A"] .item-tile[data-item-id="${secondItemId}"]`)
    ).toBeVisible();
    await expect(touchPage.locator('.tier-dropzone .item-tile')).toHaveCount(2);

    // 2. Horizontal touch swipe across [data-dock-strip] scrolls scrollLeft WITHOUT placing a tile
    const stripBox = (await touchPage.locator('[data-dock-strip]').boundingBox())!;
    const initialStripScroll = await touchPage
      .locator('[data-dock-strip]')
      .evaluate((el) => el.scrollLeft);
    await cdpTouchDrag(
      { x: stripBox.x + stripBox.width - 36, y: stripBox.y + stripBox.height / 2 },
      { x: stripBox.x + 28, y: stripBox.y + stripBox.height / 2 - 2 },
      { holdMs: 0, steps: 8 }
    );
    await expect
      .poll(() => touchPage.locator('[data-dock-strip]').evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(initialStripScroll + 30);
    await expect(touchPage.locator('.tier-dropzone .item-tile')).toHaveCount(2);

    // 3. Board-to-board touch drag:
    //    3a. Quick vertical swipe (0ms hold) over placed S-tier tile does NOT drag it out of S-tier
    const placedSTile = touchPage.locator(
      `[data-tier-row="S"] .item-tile[data-item-id="${firstItemId}"]`
    );
    const sTileBoxQuick = (await placedSTile.boundingBox())!;
    const bDropBox = (await touchPage.locator('[data-tier-row="B"] .tier-dropzone').boundingBox())!;
    await cdpTouchDrag(
      { x: sTileBoxQuick.x + sTileBoxQuick.width / 2, y: sTileBoxQuick.y + sTileBoxQuick.height / 2 },
      { x: sTileBoxQuick.x + sTileBoxQuick.width / 2, y: bDropBox.y + bDropBox.height / 2 },
      { holdMs: 0, steps: 6 }
    );
    await expect(touchPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(1);
    await expect(touchPage.locator('[data-tier-row="B"] .item-tile')).toHaveCount(0);

    //    3b. Press-and-hold (~210ms > 150ms boardHoldDelay) then drag placed tile from S-Tier -> B-Tier
    await touchPage.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const sTileBoxHold = (await placedSTile.boundingBox())!;
    const bDropBoxAfter = (await touchPage
      .locator('[data-tier-row="B"] .tier-dropzone')
      .boundingBox())!;
    await cdpTouchDrag(
      { x: sTileBoxHold.x + sTileBoxHold.width / 2, y: sTileBoxHold.y + sTileBoxHold.height / 2 },
      { x: bDropBoxAfter.x + 90, y: bDropBoxAfter.y + bDropBoxAfter.height / 2 },
      { holdMs: 210, steps: 10 }
    );
    await expect(touchPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(0);
    await expect(
      touchPage.locator(`[data-tier-row="B"] .item-tile[data-item-id="${firstItemId}"]`)
    ).toBeVisible();
    // Regression guard: dragging a placed board tile keeps [data-dock-strip] open (does NOT trap dock in edit bar)
    await expect(touchPage.locator('[data-dock-edit-state]')).toHaveCount(0);
    await expect(touchPage.locator('[data-dock-strip]')).toBeVisible();

    // 4. Scrolled-page dock-to-tier drag (scrollY > 0 dragging a visible dock tile onto F-Tier)
    await touchPage.evaluate(() => window.scrollTo({ top: 320, behavior: 'instant' }));
    const scrolledY = await touchPage.evaluate(() => window.scrollY);
    expect(scrolledY).toBeGreaterThan(150);

    const scrolled = await touchPage.evaluate(() => {
      const tiles = [...document.querySelectorAll<HTMLElement>('[data-dock-strip] .item-tile')];
      const vis = tiles.find((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 4 && r.right <= 360;
      })!;
      const r = vis.getBoundingClientRect();
      return {
        id: vis.getAttribute('data-item-id')!,
        box: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
    });
    const scrolledItemId = scrolled.id;
    const scrolledDockBox = scrolled.box;
    const fDropBox = (await touchPage.locator('[data-tier-row="F"] .tier-dropzone').boundingBox())!;
    const currentDockRect = (await touchPage.locator('.quick-tier-dock').boundingBox())!;
    // Ensure F-Tier drop point is clearly above the fixed bottom dock when scrolled
    expect(fDropBox.y + fDropBox.height / 2).toBeLessThan(currentDockRect.y - 12);

    await cdpTouchDrag(
      {
        x: scrolledDockBox.x + scrolledDockBox.width / 2,
        y: scrolledDockBox.y + scrolledDockBox.height / 2,
      },
      { x: fDropBox.x + 90, y: fDropBox.y + fDropBox.height / 2 },
      { holdMs: 0, steps: 10 }
    );
    await expect(
      touchPage.locator(`[data-tier-row="F"] .item-tile[data-item-id="${scrolledItemId}"]`)
    ).toBeVisible();

    // 5. Mouse drag from [data-dock-strip] onto C-Tier on narrow 390x844 non-touch viewport (hasTouch: false)
    await mousePage.goto(`${baseURL}/solo/fast-food-chains`);
    await expect(mousePage.locator('[data-dock-strip] .item-tile').first()).toBeVisible();
    const mouseDockTile = mousePage.locator('[data-dock-strip] .item-tile.is-selected');
    const mouseItemId = (await mouseDockTile.getAttribute('data-item-id'))!;
    const mouseDockBox = (await mouseDockTile.boundingBox())!;
    const cDropBox = (await mousePage.locator('[data-tier-row="C"] .tier-dropzone').boundingBox())!;

    await mousePage.mouse.move(
      mouseDockBox.x + mouseDockBox.width / 2,
      mouseDockBox.y + mouseDockBox.height / 2
    );
    await mousePage.mouse.down();
    await mousePage.mouse.move(cDropBox.x + 90, cDropBox.y + cDropBox.height / 2, { steps: 10 });
    await mousePage.mouse.up();
    await expect(
      mousePage.locator(`[data-tier-row="C"] .item-tile[data-item-id="${mouseItemId}"]`)
    ).toBeVisible();

    expect(pageErrors).toEqual([]);
  } finally {
    await touchCtx.close();
    await narrowMouseCtx.close();
  }
});
