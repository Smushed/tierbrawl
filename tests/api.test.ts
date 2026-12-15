import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../backend/src/app.js';
import {
  signLocalDevToken,
  verifyDecodedFirebaseUser,
  verifyLocalDevToken,
} from '../backend/src/auth.js';
import { loadConfig, type AppConfig } from '../backend/src/config.js';
import { hashEmailSha256, setLogSinkForTests } from '../backend/src/logger.js';
import { MemoryStore } from '../backend/src/store/memoryStore.js';

async function signInLocalDev(
  baseUrl: string,
  provider: 'google' | 'discord',
  displayName: string
): Promise<{ token: string; uid: string; email: string; displayName: string; providerIds: string[] }> {
  const res = await fetch(`${baseUrl}/api/auth/local-signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
    body: JSON.stringify({ provider, displayName }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as {
    token: string;
    user: { uid: string; email: string; displayName: string; providerIds: string[] };
  };
  return { token: json.token, ...json.user };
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
  const hostAuth = await signInLocalDev(srv.baseUrl, 'google', 'CoachMike');
  const guestUpgradeAuth = await signInLocalDev(srv.baseUrl, 'discord', 'JordanUpgraded');
  const hostToken = hostAuth.token;
  const guestUpgradeToken = guestUpgradeAuth.token;

  try {
    // 1. Guarded guest hosting: guest can create unlisted room (isPublic coerced false),
    //    is blocked at >10 inline photos (401), and can promote ownership via /api/auth/claim-guest
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const bulkGuestRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        title: 'Guest Bulk Photos Blocked',
        items: Array.from({ length: 11 }, (_, idx) => ({
          name: `Pic ${idx + 1}`,
          imageUrl: tinyPng,
        })),
      }),
    });
    assert.equal(bulkGuestRes.status, 401);

    const guestHostCreate = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        title: 'Guest Hosted Board',
        isPublic: true, // MUST be coerced to false for guest rooms
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(guestHostCreate.status, 201);
    const guestHostCookie = extractCookiePair(guestHostCreate);
    assert.match(guestHostCookie, /^__session=/, 'Guest host must receive signed __session cookie');
    const { room: guestHostedRoom } = (await guestHostCreate.json()) as { room: any };
    assert.equal(guestHostedRoom.isPublic, false);
    assert.equal(guestHostedRoom.viewer.isHost, true);

    // Guest host can reveal their own room after ranking, and ownership claims cleanly on sign-in
    const guestHostClaimAuth = await signInLocalDev(srv.baseUrl, 'google', 'PromotedHost');
    const promoteRes = await fetch(`${srv.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestHostClaimAuth.token}`,
        Cookie: guestHostCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(promoteRes.status, 200);
    const promoteJson = (await promoteRes.json()) as { roomsClaimed: number };
    assert.equal(promoteJson.roomsClaimed, 1);

    const promotedFetch = await fetch(`${srv.baseUrl}/api/rooms/${guestHostedRoom.code}`, {
      headers: { Authorization: `Bearer ${guestHostClaimAuth.token}` },
    });
    const { room: promotedRoom } = (await promotedFetch.json()) as { room: any };
    assert.equal(promotedRoom.viewer.isHost, true);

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
        autoRevealWhenAllLocked: true,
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
        placementOrder: [
          'fast-food-chains-chick-fil-a-2',
          'fast-food-chains-in-n-out-burger-1',
          'fast-food-chains-taco-bell-7',
          'fast-food-chains-subway-27',
        ],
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
      assert.equal('placementOrder' in p, false, 'Opponent placementOrder MUST be redacted before reveal');
      assert.equal('uid' in p, false);
      assert.equal('guestId' in p, false);
    }
    assert.equal(guestJoinedView.progress.lockedCount, 1);
    assert.equal(guestJoinedView.progress.joinedCount, 2);

    // 7. Blind-phase OG PNG & SVG + SSR HTML XSS + noindex checks
    const blindSvgRes = await fetch(`${srv.baseUrl}/api/og/room/${code}.svg`);
    const blindSvg = await blindSvgRes.text();
    assert.match(blindSvg, /BLIND RANKING LIVE/);
    assert.doesNotMatch(blindSvg, /<script>/);

    const blindPngRes = await fetch(`${srv.baseUrl}/api/og/room/${code}.png`);
    assert.equal(blindPngRes.status, 200);
    assert.equal(blindPngRes.headers.get('content-type'), 'image/png');
    assert.match(blindPngRes.headers.get('cache-control') ?? '', /no-store/);
    const blindPngBuf = Buffer.from(await blindPngRes.arrayBuffer());
    assert.equal(blindPngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(blindPngBuf.length > 10_000, `Expected blind OG PNG > 10KB, got ${blindPngBuf.length}`);

    const ssrHtmlRes = await fetch(`${srv.baseUrl}/r/${code}`);
    const ssrHtml = await ssrHtmlRes.text();
    assert.match(ssrHtml, /content="noindex, nofollow"/);
    assert.match(ssrHtml, new RegExp(`/api/og/room/${code}\\.png`));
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
    const createdLog = logs.find((l) => l.event === 'room.created' && l.roomCode === code);
    assert.ok(createdLog);
    assert.equal(createdLog!.emailSha256, hashEmailSha256(hostAuth.email));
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
      postBothDeleteRoom?.fanVotes.every((v) => !v.voterKey.includes(guestUpgradeAuth.uid)),
      'Deleted UID must be scrubbed from fanVotes'
    );
    assert.ok(
      postBothDeleteRoom?.reactions.every((r) => !r.authorKey.includes(guestUpgradeAuth.uid)),
      'Deleted UID must be scrubbed from reactions'
    );
  } finally {
    setLogSinkForTests(null);
    await srv.close();
  }
});

test('Auth providers scope, AdSense-adaptive CSP & security guardrails', async () => {
  // 1. Default strict CSP (no AdSense) and only Google + Discord providers (zero email/password)
  const strictSrv = await startTestServer();
  try {
    const healthRes = await fetch(`${strictSrv.baseUrl}/api/health`);
    const csp = healthRes.headers.get('content-security-policy') ?? '';
    assert.doesNotMatch(csp, /googlesyndication/);
    assert.doesNotMatch(csp, /facebook\.com|appleid\.apple\.com|github\.com/);

    const cfgRes = await fetch(`${strictSrv.baseUrl}/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as { providers: Record<string, boolean> };
    assert.deepEqual(Object.keys(cfgJson.providers).sort(), ['discord', 'google']);

    // Unsigned legacy local.<b64> token is strictly rejected
    const unsignedB64 = Buffer.from(
      JSON.stringify({ uid: 'local-google-forged', displayName: 'Attacker', providerIds: ['google.com'] }),
      'utf8'
    ).toString('base64url');
    const unsignedRes = await fetch(`${strictSrv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer local.${unsignedB64}` },
    });
    assert.equal(unsignedRes.status, 401);

    // Tampered HMAC signature is strictly rejected
    const validAuth = await signInLocalDev(strictSrv.baseUrl, 'google', 'ValidHost');
    const tamperedToken = `${validAuth.token.slice(0, -4)}AAAA`;
    const tamperedRes = await fetch(`${strictSrv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    });
    assert.equal(tamperedRes.status, 401);

    // Expired local dev token is rejected
    const expiredToken = signLocalDevToken(
      {
        uid: 'local-google-expired',
        displayName: 'OldHost',
        email: 'old.google@tierbrawl.local',
        providerIds: ['google.com'],
      },
      'ephemeral-test-secret',
      -1000
    );
    assert.throws(() => verifyLocalDevToken(expiredToken, 'ephemeral-test-secret'), /Invalid or expired/);
  } finally {
    await strictSrv.close();
  }

  // 2. Firebase auth mode omits /api/auth/local-signin (404) & rejects local.* tokens (401)
  const firebaseSrv = await startTestServer({
    authMode: 'firebase',
    firebase: {
      projectId: 'tierbrawl-test',
      apiKey: 'test-api-key',
      authDomain: 'tierbrawl-test.firebaseapp.com',
      appId: '1:123:web:abc',
    },
  });
  try {
    const localSigninRes = await fetch(`${firebaseSrv.baseUrl}/api/auth/local-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ provider: 'google' }),
    });
    assert.equal(localSigninRes.status, 404);

    const forgedTokenRes = await fetch(`${firebaseSrv.baseUrl}/api/me`, {
      headers: {
        Authorization: 'Bearer local.eyJ1aWQiOiJsb2NhbC1nb29nbGUtZmFrZSJ9.ZmFrZQ',
      },
    });
    assert.equal(forgedTokenRes.status, 401);
  } finally {
    await firebaseSrv.close();
  }

  // 3. Backend Firebase token provider allowlist: allow ONLY Google & Discord custom tokens
  const googleUser = verifyDecodedFirebaseUser({
    uid: 'google-uid-123',
    name: 'Google Host',
    email: 'host@gmail.com',
    firebase: { sign_in_provider: 'google.com' },
  });
  assert.deepEqual(googleUser.providerIds, ['google.com']);

  const discordUser = verifyDecodedFirebaseUser({
    uid: 'discord:123456789012345678',
    name: 'Discord Host',
    email: 'discord@example.com',
    provider: 'discord',
    discordId: '123456789012345678',
    firebase: { sign_in_provider: 'custom' },
  });
  assert.deepEqual(discordUser.providerIds, ['discord']);

  for (const rejected of [
    { uid: 'pw-1', email: 'a@b.com', firebase: { sign_in_provider: 'password' } },
    { uid: 'anon-1', firebase: { sign_in_provider: 'anonymous' } },
    { uid: 'link-1', email: 'a@b.com', firebase: { sign_in_provider: 'emailLink' } },
    { uid: 'fb-1', firebase: { sign_in_provider: 'facebook.com' } },
    { uid: 'spoof-1', provider: 'discord', discordId: '123456789012345678', firebase: { sign_in_provider: 'custom' } },
    { uid: 'discord:999', firebase: { sign_in_provider: 'custom' } },
  ]) {
    assert.throws(
      () => verifyDecodedFirebaseUser(rejected),
      /Only Google and Discord accounts are supported/
    );
  }

  // 4. AdSense enabled -> CSP expands cleanly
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

  // 5. Fail-closed loadConfig() guardrails against prod, cloud, Firestore, non-loopback, and typos
  const withCleanEnv = (overrides: Record<string, string | undefined>, fn: () => void) => {
    const prevEnv = { ...process.env };
    try {
      for (const key of [
        'NODE_ENV',
        'AUTH_MODE',
        'STORAGE_MODE',
        'APP_ORIGIN',
        'GUEST_COOKIE_SECRET',
        'FIREBASE_PROJECT_ID',
        'FIREBASE_API_KEY',
        'FIREBASE_AUTH_DOMAIN',
        'FIREBASE_APP_ID',
        'K_SERVICE',
        'K_REVISION',
      ]) {
        delete process.env[key];
      }
      for (const [k, v] of Object.entries(overrides)) {
        if (v !== undefined) process.env[k] = v;
      }
      fn();
    } finally {
      process.env = prevEnv;
    }
  };

  withCleanEnv(
    {
      NODE_ENV: 'production',
      AUTH_MODE: 'local',
      STORAGE_MODE: 'firestore',
      GUEST_COOKIE_SECRET: 'a'.repeat(40),
    },
    () => assert.throws(() => loadConfig(), /AUTH_MODE=local/)
  );

  withCleanEnv(
    {
      NODE_ENV: 'development',
      AUTH_MODE: 'local',
      STORAGE_MODE: 'memory',
      K_SERVICE: 'tierbrawl',
    },
    () => assert.throws(() => loadConfig(), /managed cloud runtime/)
  );

  withCleanEnv(
    {
      NODE_ENV: 'development',
      AUTH_MODE: 'local',
      STORAGE_MODE: 'firestore',
    },
    () => assert.throws(() => loadConfig(), /STORAGE_MODE=firestore/)
  );

  withCleanEnv(
    {
      NODE_ENV: 'development',
      AUTH_MODE: 'local',
      STORAGE_MODE: 'memory',
      APP_ORIGIN: 'https://tierbrawl.com',
    },
    () => assert.throws(() => loadConfig(), /loopback/)
  );

  withCleanEnv(
    {
      NODE_ENV: 'development',
      AUTH_MODE: 'firebse',
    },
    () => assert.throws(() => loadConfig(), /Invalid AUTH_MODE/)
  );

  withCleanEnv(
    {
      NODE_ENV: 'production',
      AUTH_MODE: 'firebase',
      STORAGE_MODE: 'firestore',
      GUEST_COOKIE_SECRET: 'a'.repeat(40),
    },
    () => assert.throws(() => loadConfig(), /Firebase Web SDK config/)
  );
});

test('Phase 0 guardrails: manual reveal default, autoRevealMinPlayers, PNG OG rasterizer & Wikimedia CSP', async () => {
  const srv = await startTestServer();
  const hostAuth = await signInLocalDev(srv.baseUrl, 'google', 'RevealHost');
  try {
    // 1. CSP allows Wikimedia hosts in connect-src for PNG poster export
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    const csp = healthRes.headers.get('content-security-policy') ?? '';
    assert.match(csp, /connect-src[^;]*https:\/\/upload\.wikimedia\.org/);
    assert.match(csp, /connect-src[^;]*https:\/\/thumb\.wikimedia\.org/);

    // 2. Default & pack OG PNG endpoints return valid PNGs
    for (const p of ['/api/og/default.png', '/api/og/pack/fast-food-chains.png']) {
      const r = await fetch(`${srv.baseUrl}${p}`);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('content-type'), 'image/png');
      const buf = Buffer.from(await r.arrayBuffer());
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.ok(buf.length > 10_000, `${p} too small (${buf.length})`);
    }

    // 3. Default room keeps autoRevealWhenAllLocked=false (does NOT lock out friends #3+ at 2/2)
    const manualRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostAuth.token}` },
      body: JSON.stringify({
        title: 'Group Chat Safe Reveal',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(manualRes.status, 201);
    const { room: manualRoom } = (await manualRes.json()) as { room: any };
    assert.equal(manualRoom.autoRevealWhenAllLocked, false);

    await fetch(`${srv.baseUrl}/api/rooms/${manualRoom.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostAuth.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [manualRoom.items[0].id]: 'S' } }),
    });
    const join2 = await fetch(`${srv.baseUrl}/api/rooms/${manualRoom.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'Friend2' }),
    });
    const cookie2 = extractCookiePair(join2);
    const lock2 = await fetch(`${srv.baseUrl}/api/rooms/${manualRoom.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: cookie2 },
      body: JSON.stringify({ lockedIn: true, placements: { [manualRoom.items[0].id]: 'F' } }),
    });
    const { room: afterTwoLocked } = (await lock2.json()) as { room: any };
    assert.equal(afterTwoLocked.phase, 'ranking', '2/2 locked MUST NOT auto-reveal by default');

    // 4. Opt-in autoRevealMinPlayers: 3 waits for 3rd player
    const min3Res = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostAuth.token}` },
      body: JSON.stringify({
        title: 'Wait For 3 Squad',
        autoRevealWhenAllLocked: true,
        autoRevealMinPlayers: 3,
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    const { room: min3Room } = (await min3Res.json()) as { room: any };
    assert.equal(min3Room.autoRevealWhenAllLocked, true);
    assert.equal(min3Room.autoRevealMinPlayers, 3);

    await fetch(`${srv.baseUrl}/api/rooms/${min3Room.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostAuth.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [min3Room.items[0].id]: 'S' } }),
    });
    const j2 = await fetch(`${srv.baseUrl}/api/rooms/${min3Room.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'P2' }),
    });
    const c2 = extractCookiePair(j2);
    const l2 = await fetch(`${srv.baseUrl}/api/rooms/${min3Room.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: c2 },
      body: JSON.stringify({ lockedIn: true, placements: { [min3Room.items[0].id]: 'A' } }),
    });
    assert.equal(((await l2.json()) as { room: any }).room.phase, 'ranking');

    const j3 = await fetch(`${srv.baseUrl}/api/rooms/${min3Room.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'P3' }),
    });
    const c3 = extractCookiePair(j3);
    const l3 = await fetch(`${srv.baseUrl}/api/rooms/${min3Room.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: c3 },
      body: JSON.stringify({ lockedIn: true, placements: { [min3Room.items[0].id]: 'F' } }),
    });
    assert.equal(((await l3.json()) as { room: any }).room.phase, 'revealed');

    // Revealed room OG PNG check
    const revPngRes = await fetch(`${srv.baseUrl}/api/og/room/${min3Room.code}.png`);
    assert.equal(revPngRes.status, 200);
    assert.equal(revPngRes.headers.get('content-type'), 'image/png');
    const revPngBuf = Buffer.from(await revPngRes.arrayBuffer());
    assert.equal(revPngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(revPngBuf.length > 10_000);

    // 5. Resolve-images accepts up to 40 items
    const resolve40 = await fetch(`${srv.baseUrl}/api/catalog/resolve-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ queries: Array.from({ length: 40 }, (_, i) => `Item ${i + 1}`) }),
    });
    assert.equal(resolve40.status, 200);
  } finally {
    await srv.close();
  }
});
