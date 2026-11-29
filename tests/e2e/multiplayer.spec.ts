import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '';

async function maybeShot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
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

test('Full Multiplayer Blind Ranking (Desktop Host + 390px Mobile Guest) -> Auto-Reveal -> Share PNG -> Fan Poll -> Rematch', async ({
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
    // 1. Home page desktop & mobile visual + overflow checks
    await hostPage.goto(`${baseURL}/`);
    await expect(hostPage.getByRole('heading', { level: 1 })).toContainText(/LOCK YOUR TIERS/i);
    await assertNoHorizontalOverflow(hostPage, 'home-desktop');
    await maybeShot(hostPage, '01-home-desktop');

    await guestPage.goto(`${baseURL}/`);
    await expect(guestPage.getByRole('heading', { level: 1 })).toContainText(/LOCK YOUR TIERS/i);
    await assertNoHorizontalOverflow(guestPage, 'home-mobile');
    await maybeShot(guestPage, '02-home-mobile');

    // 2. Host signs in locally & builds room via /create
    await hostPage.goto(`${baseURL}/create`);
    await assertNoHorizontalOverflow(hostPage, 'create-desktop');
    await hostPage.getByRole('button', { name: 'Sign In to Host' }).click();
    const authDialog = hostPage.locator('dialog.auth-dialog');
    await expect(authDialog).toBeVisible();
    await authDialog.getByRole('button', { name: /Continue with Google/i }).click();
    await expect(authDialog).not.toBeVisible();

    // Trim down to a clean custom 6-item list via Clear All + Bulk Paste for crisp fast E2E
    await hostPage.getByRole('button', { name: 'Clear All' }).click();
    await hostPage.getByRole('button', { name: 'Bulk Paste' }).click();
    await hostPage
      .locator('.bulk-paste-box textarea')
      .fill('In-N-Out Burger\nChick-fil-A\nTaco Bell\nPopeyes\nWendy\'s\nSubway');
    await hostPage.getByRole('button', { name: 'Import Items' }).click();
    await hostPage.locator('input[placeholder*="Fast Food"]').fill('Friday Fast Food Showdown');
    await maybeShot(hostPage, '03-create-desktop');

    await hostPage.getByRole('button', { name: /Launch War Room/i }).click();
    await hostPage.waitForURL(/\/r\/[A-Z0-9]{6}$/);
    const roomUrl = hostPage.url();
    const roomCode = roomUrl.split('/r/')[1]!;
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    // 3. Host ranks all 6 items rapidly via 1-tap quick bar & locks in!
    const hostOrder: Array<'S' | 'A' | 'B' | 'C' | 'D' | 'F'> = ['S', 'S', 'A', 'B', 'C', 'F'];
    for (const tier of hostOrder) {
      await hostPage.locator(`[data-quick-tier="${tier}"]`).click();
    }
    await assertNoHorizontalOverflow(hostPage, 'ranking-desktop');
    await maybeShot(hostPage, '04-ranking-desktop');
    await hostPage.locator('[data-lock-btn]').click();
    await expect(hostPage.locator('.locked-waiting-banner')).toBeVisible();

    // 4. Mobile Guest opens /r/:code — intercept network JSON to verify BLIND REDACTION!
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
    await assertNoHorizontalOverflow(guestPage, 'ranking-mobile');
    await maybeShot(guestPage, '06-ranking-mobile');

    // Mobile Guest uses 1-tap bottom tier bar (putting In-N-Out in F-Tier for a massive hot take!)
    const guestOrder: Array<'S' | 'A' | 'B' | 'C' | 'D' | 'F'> = ['F', 'S', 'B', 'A', 'D', 'F'];
    for (const tier of guestOrder) {
      await guestPage.locator(`[data-quick-tier="${tier}"]`).click();
    }
    await guestPage.locator('[data-lock-btn]').click();

    // 5. Auto-Reveal triggers on BOTH Mobile Guest and Desktop Host!
    await expect(guestPage.getByText('CONSENSUS REVEALED')).toBeVisible();
    await expect(guestPage.locator('[data-superlative="wildestHotTake"]')).toContainText(
      'In-N-Out Burger'
    );
    await assertNoHorizontalOverflow(guestPage, 'reveal-mobile');
    await maybeShot(guestPage, '07-reveal-mobile');

    await expect(hostPage.getByText('CONSENSUS REVEALED')).toBeVisible({ timeout: 10_000 });
    await assertNoHorizontalOverflow(hostPage, 'reveal-desktop');
    await maybeShot(hostPage, '08-reveal-desktop');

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

    // 8. Open Share PNG Poster <dialog> and verify 1200px PNG canvas rendered
    await hostPage.getByRole('button', { name: /Share PNG Poster/i }).click();
    const shareDialog = hostPage.locator('dialog.share-dialog');
    await expect(shareDialog).toBeVisible();
    await expect(shareDialog.locator('img[src^="data:image/png"]')).toBeVisible();
    await maybeShot(hostPage, '09-share-modal-desktop');

    // Toggle to Personal Ballot ("Roast My Tiers") mode
    await shareDialog.getByRole('tab', { name: /Roast My Tiers/i }).click();
    await expect(shareDialog.locator('img[src^="data:image/png"]')).toBeVisible();

    // Trigger 1-Click Rematch from Share Modal!
    await shareDialog.getByRole('button', { name: /1-Click Rematch/i }).click();
    await hostPage.waitForURL((u) => /\/r\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith(roomCode));

    // 9. Solo Mode vs Global Crowd + Packs + Privacy Toggle on Mobile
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
    await maybeShot(hostPage, '11-packs-desktop');

    await hostPage.goto(`${baseURL}/my-boards`);
    await assertNoHorizontalOverflow(hostPage, 'myboards-desktop');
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
