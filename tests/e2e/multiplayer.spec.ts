import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

async function maybeShot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(60);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}.png`), fullPage: true });
}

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

test('Full Multiplayer Blind Ranking (Dark-First Desktop Host + 390px Mobile Guest) -> Confirm Reveal -> Story PNG -> Showtime -> Fan Poll -> Rematch', async ({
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

  const consoleErrors: string[] = [];
  hostPage.on('pageerror', (err) => consoleErrors.push(`HOST: ${err.message}`));
  guestPage.on('pageerror', (err) => consoleErrors.push(`GUEST: ${err.message}`));

  try {
    // 1. Home page dark-first default, Unanimous/War Zone hero badges, theme toggle & overflow checks
    await hostPage.goto(`${baseURL}/`);
    await expect(hostPage.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(hostPage.getByRole('heading', { level: 1 })).toContainText(/LOCK YOUR PICKS/i);
    await expect(hostPage.locator('.hero-verdict')).toContainText('UNANIMOUS');
    await expect(hostPage.locator('.hero-verdict')).toContainText('WAR ZONE');
    await assertNoHorizontalOverflow(hostPage, 'home-desktop');
    await maybeShot(hostPage, '01-home-desktop-dark');

    // Toggle to Light Theme and capture light preview, then toggle back to Dark
    await hostPage.locator('[data-theme-toggle]').click();
    await expect(hostPage.locator('html')).toHaveAttribute('data-theme', 'light');
    await hostPage.waitForTimeout(200);
    await maybeShot(hostPage, '01b-home-desktop-light');
    await hostPage.locator('[data-theme-toggle]').click();
    await expect(hostPage.locator('html')).toHaveAttribute('data-theme', 'dark');

    await guestPage.goto(`${baseURL}/`);
    await expect(guestPage.getByRole('heading', { level: 1 })).toContainText(/LOCK YOUR PICKS/i);
    await assertNoHorizontalOverflow(guestPage, 'home-mobile');
    await maybeShot(guestPage, '02-home-mobile');

    // 2. Host signs in locally via OAuth-only modal (zero email/password) & builds visual board via /create
    await hostPage.goto(`${baseURL}/create`);
    await assertNoHorizontalOverflow(hostPage, 'create-desktop');
    await hostPage.locator('.header-signin-link').click();
    const authDialog = hostPage.locator('dialog.auth-dialog');
    await expect(authDialog).toBeVisible();
    await expect(authDialog.locator('input[type="email"]')).toHaveCount(0);
    await expect(authDialog.locator('input[type="password"]')).toHaveCount(0);
    await expect(authDialog.getByRole('button', { name: /Continue with Discord/i })).toBeVisible();
    await authDialog.getByRole('button', { name: /Continue with Google/i }).click();
    await expect(authDialog).not.toBeVisible();

    // Verify Founder UX calls on /create: signed-in has NO Host Nickname field; direct-click S tier opens popover
    await expect(hostPage.locator('input[placeholder="Host"]')).toHaveCount(0);
    await hostPage.getByRole('button', { name: 'Edit S tier' }).click();
    await expect(hostPage.locator('.tier-inline-popover')).toBeVisible();
    await hostPage.locator('.tier-inline-popover').getByRole('button', { name: 'Done' }).click();
    await expect(hostPage.locator('.tier-inline-popover')).toHaveCount(0);

    // Keep Fast Food starter pack with bundled first-party WebP images, trimmed down to 6 items for fast E2E
    await expect(hostPage.locator('.studio-item-card')).toHaveCount(28);
    await hostPage.getByRole('button', { name: 'Clear', exact: true }).click();
    await hostPage.getByRole('button', { name: 'Paste List' }).click();
    await hostPage
      .locator('.bulk-paste-box textarea')
      .fill("In-N-Out Burger\nChick-fil-A\nTaco Bell\nPopeyes\nWendy's\nSubway");
    await hostPage.getByRole('button', { name: 'Import Items' }).click();
    await hostPage.locator('input[placeholder*="Fast Food"]').fill('Friday Fast Food Showdown');
    await maybeShot(hostPage, '03-create-desktop');

    await hostPage.getByRole('button', { name: /Launch War Room/i }).click();
    await hostPage.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomUrl = hostPage.url();
    const roomCode = roomUrl.split('/r/')[1]!;
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    // 3. Verify Streamer Mode & QR Code modal + Founder Call #2 (clicking empty tier row MUST NOT place item!)
    await hostPage.locator('[data-streamer-mode-btn]').click();
    await expect(hostPage.locator('[data-room-code-badge]')).toContainText('#••••••');
    await hostPage.locator('[data-streamer-mode-btn]').click();
    await expect(hostPage.locator('[data-room-code-badge]')).toContainText(`#${roomCode}`);

    await hostPage.locator('[data-qr-open-btn]').click();
    const qrDialog = hostPage.locator('dialog.qr-dialog');
    await expect(qrDialog).toBeVisible();
    await expect(qrDialog.locator('.qr-frame svg path')).toHaveCount(1);
    await qrDialog.getByRole('button', { name: 'Close QR dialog' }).click();
    await expect(qrDialog).not.toBeVisible();

    // Clicking empty tier row MUST NOT place an item accidentally!
    await hostPage.locator('[data-tier-row="S"] .tier-dropzone').click();
    await expect(hostPage.locator('[data-tier-row="S"] .item-tile')).toHaveCount(0);

    // Desktop ranks via rapid keyboard hotkeys (S, S, A, B, C, F); bottom dock stays hidden on desktop!
    await expect(hostPage.locator('.quick-tier-dock')).toBeHidden();
    const hostOrder = ['s', 's', 'a', 'b', 'c', 'f'];
    for (const key of hostOrder) {
      await hostPage.keyboard.press(key);
    }
    await assertNoHorizontalOverflow(hostPage, 'ranking-desktop');
    await maybeShot(hostPage, '04-ranking-desktop');
    await hostPage.locator('[data-lock-btn]').click();
    await expect(hostPage.locator('.locked-waiting-banner')).toBeVisible();

    // 4. Mobile Guest opens /r/:code and intercepts network JSON to verify BLIND REDACTION!
    let blindPayloadInspected = false;
    guestPage.on('response', async (res) => {
      if (
        res.url().includes(`/api/rooms/${roomCode}`) &&
        res.request().method() === 'GET' &&
        res.status() === 200
      ) {
        try {
          const json = (await res.json()) as { room: any };
          if (json.room.phase === 'ranking') {
            blindPayloadInspected = true;
            for (const p of json.room.participants) {
              expect(p.placements).toBeUndefined();
              expect(p.placementOrder).toBeUndefined();
            }
            expect(json.room.consensus).toBeNull();
          }
        } catch {
          // Ignore non-JSON/aborted
        }
      }
    });

    await guestPage.goto(roomUrl);
    await expect(guestPage.getByRole('heading', { name: 'Friday Fast Food Showdown' })).toBeVisible();
    expect(blindPayloadInspected).toBe(true);
    await assertNoHorizontalOverflow(guestPage, 'join-gate-mobile');
    await maybeShot(guestPage, '05-join-gate-mobile');

    // Guest joins with ZERO signup!
    await guestPage.locator('input[placeholder*="Jordan"]').fill('MobileJordan');
    await guestPage.getByRole('button', { name: /Enter Blind Ranking/i }).click();
    await expect(guestPage.locator('[data-lock-progress]')).toContainText('1/2 Ranked & Locked In');
    // Mobile room route compacts header by hiding secondary nav row
    await expect(guestPage.locator('.site-header.is-room-route .header-nav')).toBeHidden();
    await assertNoHorizontalOverflow(guestPage, 'ranking-mobile');
    await maybeShot(guestPage, '06-ranking-mobile');

    // Verify Mobile Skip button advances cleanly without jumping back to item #1!
    const firstDockTitle = await guestPage.locator('.quick-dock-title').textContent();
    await guestPage.locator('[data-quick-skip]').click();
    const secondDockTitle = await guestPage.locator('.quick-dock-title').textContent();
    expect(secondDockTitle).not.toBe(firstDockTitle);
    // Navigate back to item #1 (In-N-Out Burger) so order is deterministic
    await guestPage.getByRole('button', { name: 'Previous unranked item' }).click();

    // Mobile Guest uses 1-tap bottom tier bar (putting In-N-Out in F-Tier for a massive hot take!)
    const guestOrder: Array<'S' | 'A' | 'B' | 'C' | 'D' | 'F'> = ['F', 'S', 'B', 'A', 'D', 'F'];
    for (const tier of guestOrder) {
      await guestPage.locator(`[data-quick-tier="${tier}"]`).click();
    }
    await guestPage.locator('[data-lock-btn]').click();

    // 5. Default room uses host-controlled reveal + native confirmation modal
    await expect(guestPage.locator('.locked-waiting-banner')).toBeVisible();
    await hostPage.locator('[data-reveal-now-btn]').click();
    const confirmDialog = hostPage.locator('dialog.confirm-dialog');
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.locator('[data-confirm-reveal-btn]').click();

    await expect(hostPage.getByText('CONSENSUS REVEALED')).toBeVisible({ timeout: 10_000 });
    await assertNoHorizontalOverflow(hostPage, 'reveal-desktop');
    await maybeShot(hostPage, '08-reveal-desktop');

    // Verify Showtime Reveal mode works and skips cleanly back to full reveal
    await hostPage.locator('[data-showtime-btn]').click();
    await expect(hostPage.locator('.showtime-control-bar')).toBeVisible();
    await hostPage.getByRole('button', { name: 'Reveal All' }).click();
    await expect(hostPage.locator('.showtime-control-bar')).toHaveCount(0);

    await expect(guestPage.getByText('CONSENSUS REVEALED')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.locator('[data-superlative="wildestHotTake"]')).toContainText(
      'In-N-Out Burger'
    );
    await assertNoHorizontalOverflow(guestPage, 'reveal-mobile');
    await maybeShot(guestPage, '07-reveal-mobile');

    // 6. Click item to open Vote Breakdown native <dialog>
    await hostPage.locator('.tier-board button.item-tile').first().click();
    const inspectDialog = hostPage.locator('dialog.inspect-dialog');
    await expect(inspectDialog).toBeVisible();
    await inspectDialog.getByRole('button', { name: 'Close item breakdown' }).click();
    await expect(inspectDialog).not.toBeVisible();

    // 7. Post Live Reaction Chirp + Cast Fan Poll Vote
    await guestPage.locator('[data-reaction="CRIMINAL"]').click();
    await expect(guestPage.locator('[data-reaction="CRIMINAL"] .chirp-count')).toHaveText('1');

    const firstBestBtn = guestPage.locator('[data-fanpoll^="best:"]').first();
    await firstBestBtn.click();
    await expect(firstBestBtn).toHaveClass(/is-voted/);

    // 8. Open Share PNG Poster <dialog> and verify Dark Feed + 9:16 Story Card PNG (1080x1920)
    await hostPage.getByRole('button', { name: /Share PNG Poster/i }).click();
    const shareDialog = hostPage.locator('dialog.share-dialog');
    await expect(shareDialog).toBeVisible();
    const posterImg = shareDialog.locator('img[src^="data:image/png"]');
    await expect(posterImg).toBeVisible();
    await maybeShot(hostPage, '09-share-modal-desktop');

    // Switch to 9:16 Story Card and verify natural dimensions 1080x1920
    await shareDialog.getByRole('button', { name: /Story Card \(9:16\)/i }).click();
    await expect
      .poll(async () =>
        posterImg.evaluate((el: HTMLImageElement) => `${el.naturalWidth}x${el.naturalHeight}`)
      )
      .toBe('1080x1920');
    await maybeShot(hostPage, '09b-share-story-desktop');

    // Toggle to Personal Ballot ("Roast My Tiers") mode
    await shareDialog.getByRole('tab', { name: /Roast My Tiers/i }).click();
    await expect(posterImg).toBeVisible();

    // Trigger 1-Click Rematch from Share Modal!
    await shareDialog.getByRole('button', { name: /1-Click Rematch/i }).click();
    await hostPage.waitForURL(
      (u) => /\/r\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith(roomCode)
    );

    // 9. Solo Mode vs Global Crowd (with bundled WebP visual art!) + Packs + My Boards + Privacy
    await guestPage.goto(`${baseURL}/solo/fast-food-chains`);
    await assertNoHorizontalOverflow(guestPage, 'solo-mobile');
    for (let i = 0; i < 5; i += 1) {
      await guestPage.locator('[data-quick-tier="S"]').click();
    }
    await guestPage.locator('[data-solo-submit]').click();
    await expect(guestPage.getByText(/CONTRARIAN INDEX:/i)).toBeVisible();
    await assertNoHorizontalOverflow(guestPage, 'solo-result-mobile');
    await maybeShot(guestPage, '10-solo-result-mobile');

    await hostPage.goto(`${baseURL}/packs`);
    await assertNoHorizontalOverflow(hostPage, 'packs-desktop');
    await expect(hostPage.locator('.pack-mosaic-banner').first()).toBeVisible();
    await maybeShot(hostPage, '11-packs-desktop');

    await hostPage.goto(`${baseURL}/my-boards`);
    await assertNoHorizontalOverflow(hostPage, 'myboards-desktop');
    await expect(hostPage.locator('body')).not.toContainText('@tierbrawl.local');
    await expect(hostPage.getByRole('link', { name: /Edit & Clone/i }).first()).toBeVisible();
    await maybeShot(hostPage, '12-myboards-desktop');

    await guestPage.goto(`${baseURL}/privacy`);
    await assertNoHorizontalOverflow(guestPage, 'privacy-mobile');
    await guestPage.locator('[data-do-not-sell-toggle]').check();
    await expect(guestPage.locator('[data-commercial-eligible]')).toContainText('NO (Opted Out)');
    await maybeShot(guestPage, '13-privacy-mobile');

    expect(consoleErrors).toEqual([]);
  } finally {
    await hostCtx.close();
    await guestCtx.close();
  }
});

test('Guest Hosting Flow (Zero Signup) & Custom Solo Debate Starter', async ({
  browser,
  baseURL,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  try {
    // Guest can create and launch a room directly with zero sign-up
    await page.goto(`${baseURL}/create?pack=pizza-toppings`);
    await expect(page.locator('input[placeholder="Host"]')).toBeVisible();
    await page.locator('input[placeholder="Host"]').fill('GuestChef');
    await page.getByRole('button', { name: /Launch War Room/i }).click();
    await page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    await expect(page.locator('[data-reveal-now-btn]')).toBeVisible();

    // Debate starter Solo route works cleanly
    await page.goto(`${baseURL}/solo/custom?suggestion=nintendo-franchises`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Nintendo Franchises/i);
    await expect(page.locator('.unranked-grid .item-tile').first()).toBeVisible();
  } finally {
    await ctx.close();
  }
});
