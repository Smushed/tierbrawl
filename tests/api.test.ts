import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../backend/src/app.js';
import { loadConfig, type AppConfig } from '../backend/src/config.js';
import { hashEmailSha256, setLogSinkForTests } from '../backend/src/logger.js';
import { MemoryStore } from '../backend/src/store/memoryStore.js';

function makeLocalToken(uid: string, displayName: string, email: string): string {
  const b64 = Buffer.from(JSON.stringify({ uid, displayName, email }), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `local.${b64}`;
}

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    isProd: false,
    isTest: true,
    port: 0,
    storageMode: 'memory',
    authMode: 'local',
    appOrigin: 'http://127.0.0.1:4999',
    gcpProjectId: 'tierbrawl-test',
    appDomain: 'tierbrawl.com',
    guestCookieSecret: 'test-tierbrawl-hmac-secret-key-0123456789abcdef',
    firebase: null,
    discord: null,
    facebookAppSecret: 'test-fb-app-secret-0123456789',
    adsense: { clientId: null, leaderboardSlot: null, rectangleSlot: null },
    adsTxtLine: null,
    ...overrides,
  };
}

function extractCookiePair(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

async function startTestServer(configOverrides: Partial<AppConfig> = {}) {
  const store = new MemoryStore();
  const config = makeTestConfig(configOverrides);
  const app = createApp({ config, store });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    store,
    config,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Full blind multiplayer lifecycle: redaction, ETag, auto-reveal, reactions, fan-vote dedup on claim, privacy, SEO & XSS', async () => {
  const logs: Array<Record<string, unknown>> = [];
  setLogSinkForTests((entry) => logs.push(entry));

  const srv = await startTestServer();
  const hostToken = makeLocalToken('uid-host-1', 'CoachMike', 'Mike@Example.COM');
  const guestUpgradeToken = makeLocalToken('uid-guest-2', 'JordanUpgraded', 'jordan@example.com');

  try {
    // 1. Unauthenticated host creation is rejected
    const unauthCreate = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        title: 'Should Fail',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(unauthCreate.status, 401);

    // 2. CSRF cross-origin request is blocked
    const csrfBlocked = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({
        title: 'CSRF Attempt',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(csrfBlocked.status, 403);

    // 3. Host creates room with XSS-probe + '$' replacement pattern title and fast-food packId
    const createRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({
        title: "Fast Food $' \"><script>alert(1)</script>",
        packId: 'fast-food-chains',
        isPublic: false,
        timerSeconds: 0,
        items: [
          { id: 'fast-food-chains-in-n-out-burger-1', name: 'In-N-Out Burger' },
          { id: 'fast-food-chains-chick-fil-a-2', name: 'Chick-fil-A' },
          { id: 'fast-food-chains-taco-bell-7', name: 'Taco Bell' },
          { id: 'fast-food-chains-subway-27', name: 'Subway' },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { room: created } = (await createRes.json()) as { room: any };
    const code = created.code as string;
    assert.equal(code.length, 6);
    assert.equal(created.phase, 'ranking');

    // 4. Host ranks & locks in (must NOT auto-reveal with only 1 participant!)
    const hostLockRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          'fast-food-chains-in-n-out-burger-1': 'S',
          'fast-food-chains-chick-fil-a-2': 'S',
          'fast-food-chains-taco-bell-7': 'A',
          'fast-food-chains-subway-27': 'F',
        },
      }),
    });
    assert.equal(hostLockRes.status, 200);
    const { room: afterHostLock } = (await hostLockRes.json()) as { room: any };
    assert.equal(afterHostLock.phase, 'ranking');
    assert.equal(afterHostLock.viewer.lockedIn, true);

    // 5. Guest joins with ZERO signup -> gets signed __session cookie
    const joinRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'Jordan' }),
    });
    assert.equal(joinRes.status, 200);
    const guestCookie = extractCookiePair(joinRes);
    assert.match(guestCookie, /^__session=/);
    const { room: guestJoinedView } = (await joinRes.json()) as { room: any };

    // 6. CRITICAL BLIND-PHASE REDACTION CHECK!
    assert.equal(guestJoinedView.phase, 'ranking');
    assert.equal(guestJoinedView.consensus, null);
    assert.deepEqual(guestJoinedView.reactions, []);
    assert.equal(guestJoinedView.fanPoll, null);
    for (const p of guestJoinedView.participants) {
      assert.equal('placements' in p, false, 'Opponent placements MUST be redacted before reveal');
      assert.equal('uid' in p, false);
      assert.equal('guestId' in p, false);
    }
    assert.equal(guestJoinedView.progress.lockedCount, 1);
    assert.equal(guestJoinedView.progress.joinedCount, 2);

    // 7. Blind-phase OG SVG & SSR HTML XSS + noindex checks
    const blindSvgRes = await fetch(`${srv.baseUrl}/api/og/room/${code}.svg`);
    const blindSvg = await blindSvgRes.text();
    assert.match(blindSvg, /BLIND RANKING LIVE/);
    assert.doesNotMatch(blindSvg, /<script>/);

    const ssrHtmlRes = await fetch(`${srv.baseUrl}/r/${code}`);
    const ssrHtml = await ssrHtmlRes.text();
    assert.match(ssrHtml, /content="noindex, nofollow"/);
    assert.doesNotMatch(ssrHtml, /<script>alert\(1\)<\/script>/);
    // Verify '$' replacement pattern did not duplicate <body> inside <head>
    assert.equal((ssrHtml.match(/<body>/g) ?? []).length, 1);

    // 8. Viewer-scoped ETag returns 304 Not Modified on unchanged poll
    const poll1 = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(poll1.status, 200);
    const etag = poll1.headers.get('etag');
    assert.ok(etag);
    const poll2 = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guestCookie, 'If-None-Match': etag! },
    });
    assert.equal(poll2.status, 304);

    // 9. Guest locks in -> both participants locked -> AUTO-REVEAL!
    const guestLockRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guestCookie,
      },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          'fast-food-chains-in-n-out-burger-1': 'F', // Hot take!
          'fast-food-chains-chick-fil-a-2': 'S', // Unanimous S!
          'fast-food-chains-taco-bell-7': 'B',
          'fast-food-chains-subway-27': 'F',
        },
      }),
    });
    assert.equal(guestLockRes.status, 200);
    const { room: revealed } = (await guestLockRes.json()) as { room: any };
    assert.equal(revealed.phase, 'revealed');
    assert.ok(revealed.consensus);
    assert.equal(revealed.consensus.activeBallotCount, 2);

    // Verify pack crowd stats updated once
    const packStats = await srv.store.getPackCrowdStats('fast-food-chains');
    assert.equal(packStats?.roomsCompleted, 1);
    assert.equal(packStats?.items['fast-food-chains-chick-fil-a-2']?.voteCount, 2);

    // 10. Reaction chirp + Fan Poll + ZERO DOUBLE-VOTING on guest->account claim
    const hostParticipantId = revealed.participants.find((p: any) => p.isHost).id as string;
    const guestParticipantId = revealed.participants.find((p: any) => !p.isHost).id as string;

    const chirpRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guestCookie,
      },
      body: JSON.stringify({ kind: 'CRIMINAL', targetParticipantId: hostParticipantId }),
    });
    assert.equal(chirpRes.status, 201);

    // Guest votes best=hostParticipantId, unhinged=guestParticipantId
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guestCookie,
      },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostParticipantId }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guestCookie,
      },
      body: JSON.stringify({ category: 'unhinged', targetParticipantId: guestParticipantId }),
    });

    // Account ALREADY voted in 'best' BEFORE claiming guest session -> claim must drop duplicate 'best' vote!
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestUpgradeToken}`,
      },
      body: JSON.stringify({ category: 'best', targetParticipantId: guestParticipantId }),
    });

    const claimRes = await fetch(`${srv.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestUpgradeToken}`,
        Cookie: guestCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as any;
    assert.equal(claimJson.roomsClaimed, 1);
    assert.equal(claimJson.votesMigrated, 1); // 'unhinged' migrated
    assert.equal(claimJson.duplicateVotesDropped, 1); // duplicate 'best' dropped!

    const afterClaimRoomRes = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Authorization: `Bearer ${guestUpgradeToken}` },
    });
    const { room: afterClaim } = (await afterClaimRoomRes.json()) as { room: any };
    assert.equal(afterClaim.fanPoll.totalBestVotes, 1, 'Zero double-voting on fan poll claim');
    assert.equal(afterClaim.fanPoll.totalUnhingedVotes, 1);

    // Upgraded guest now sees the room in /api/my-boards!
    const myBoardsRes = await fetch(`${srv.baseUrl}/api/my-boards`, {
      headers: { Authorization: `Bearer ${guestUpgradeToken}` },
    });
    const { boards } = (await myBoardsRes.json()) as { boards: any[] };
    assert.equal(boards.length, 1);
    assert.equal(boards[0].code, code);

    // 11. Commercial logging & GPC / Do Not Sell enforcement + secret redaction
    const createdLog = logs.find((l) => l.event === 'room.created');
    assert.ok(createdLog);
    assert.equal(createdLog!.emailSha256, hashEmailSha256('mike@example.com'));
    assert.equal((createdLog!.monetizationFlags as any).commercialSaleEligible, true);

    // Send Sec-GPC: 1 -> commercialSaleEligible MUST flip to false
    const gpcRes = await fetch(`${srv.baseUrl}/api/privacy`, {
      headers: { 'Sec-GPC': '1' },
    });
    const gpcJson = (await gpcRes.json()) as any;
    assert.equal(gpcJson.doNotSell, true);
    assert.equal(gpcJson.gpcDetected, true);
    assert.equal(gpcJson.commercialSaleEligible, false);

    // 12. Instant Self-Service Account Deletion anonymizes rooms, reactions, AND fanVotes!
    const delRes = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as any;
    assert.equal(delJson.deleted, true);
    assert.equal(delJson.roomsAnonymized, 1);

    const postDeleteRoom = await srv.store.getRoom(code);
    assert.equal(postDeleteRoom?.ownerUid, 'deleted');
    assert.equal(postDeleteRoom?.hostDisplayName, 'Deleted User');

    // Also delete upgraded guest account -> verifies migrated guest reaction & fanVotes are completely scrubbed!
    const delGuestRes = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guestUpgradeToken}` },
    });
    assert.equal(delGuestRes.status, 200);
    const postBothDeleteRoom = await srv.store.getRoom(code);
    assert.ok(
      postBothDeleteRoom?.fanVotes.every((v) => !v.voterKey.includes('uid-guest-2')),
      'Deleted UID must be scrubbed from fanVotes'
    );
    assert.ok(
      postBothDeleteRoom?.reactions.every((r) => !r.authorKey.includes('uid-guest-2')),
      'Deleted UID must be scrubbed from reactions'
    );
  } finally {
    setLogSinkForTests(null);
    await srv.close();
  }
});

test('Facebook Meta HMAC data-deletion callback & AdSense-adaptive CSP & prod guardrails', async () => {
  // 1. Default strict CSP (no AdSense)
  const strictSrv = await startTestServer();
  try {
    const healthRes = await fetch(`${strictSrv.baseUrl}/api/health`);
    const csp = healthRes.headers.get('content-security-policy') ?? '';
    assert.doesNotMatch(csp, /googlesyndication/);

    // Invalid Meta signature -> 403
    const badFb = await fetch(`${strictSrv.baseUrl}/api/auth/facebook/data-deletion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'signed_request=invalid.payload',
    });
    assert.equal(badFb.status, 403);

    // Valid Meta HMAC-SHA256 signed_request -> 200 + status check works
    const payloadB64 = Buffer.from(
      JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: 'fb-user-999' }),
      'utf8'
    )
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const sigB64 = crypto
      .createHmac('sha256', 'test-fb-app-secret-0123456789')
      .update(payloadB64, 'utf8')
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const goodFb = await fetch(`${strictSrv.baseUrl}/api/auth/facebook/data-deletion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `signed_request=${encodeURIComponent(`${sigB64}.${payloadB64}`)}`,
    });
    assert.equal(goodFb.status, 200);
    const fbJson = (await goodFb.json()) as { url: string; confirmation_code: string };
    assert.match(fbJson.confirmation_code, /^FB-/);

    const statusRes = await fetch(
      `${strictSrv.baseUrl}/api/auth/facebook/deletion-status/${fbJson.confirmation_code}`
    );
    assert.equal(statusRes.status, 200);
  } finally {
    await strictSrv.close();
  }

  // 2. AdSense enabled -> CSP expands cleanly
  const adSrv = await startTestServer({
    adsense: {
      clientId: 'ca-pub-1234567890123456',
      leaderboardSlot: '1111',
      rectangleSlot: '2222',
    },
  });
  try {
    const res = await fetch(`${adSrv.baseUrl}/api/health`);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /pagead2\.googlesyndication\.com/);

    const adsTxt = await (await fetch(`${adSrv.baseUrl}/ads.txt`)).text();
    assert.match(adsTxt, /pub-1234567890123456/);

    // Verify SSR HTML suppresses AdSense when Sec-GPC: 1 is set and never caches AdSense across users
    const gpcHtmlRes = await fetch(`${adSrv.baseUrl}/`, { headers: { 'Sec-GPC': '1' } });
    const gpcHtml = await gpcHtmlRes.text();
    assert.doesNotMatch(gpcHtml, /pagead2\.googlesyndication\.com/);
    assert.match(gpcHtmlRes.headers.get('cache-control') ?? '', /private, no-cache/);
    assert.match(gpcHtmlRes.headers.get('vary') ?? '', /Sec-GPC/);

    const normalHtmlRes = await fetch(`${adSrv.baseUrl}/`);
    const normalHtml = await normalHtmlRes.text();
    assert.match(normalHtml, /pagead2\.googlesyndication\.com/);
    assert.match(normalHtmlRes.headers.get('cache-control') ?? '', /private, no-cache/);
  } finally {
    await adSrv.close();
  }

  // 3. Production guardrail refuses AUTH_MODE=local
  const prevEnv = { ...process.env };
  try {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'local';
    process.env.STORAGE_MODE = 'firestore';
    process.env.GUEST_COOKIE_SECRET = 'a'.repeat(40);
    assert.throws(() => loadConfig(), /AUTH_MODE=local/);
  } finally {
    process.env = prevEnv;
  }
});
