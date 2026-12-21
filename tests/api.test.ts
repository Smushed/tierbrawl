import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../backend/src/app.js';
import {
  sanitizeReturnPath,
  signLocalDevToken,
  verifyDecodedFirebaseUser,
  verifyLocalDevToken,
} from '../backend/src/auth.js';
import { loadConfig, type AppConfig } from '../backend/src/config.js';
import {
  hashEmailSha256,
  logCommercialEvent,
  redactSecrets,
  setLogSinkForTests,
} from '../backend/src/logger.js';
import { MemoryStore } from '../backend/src/store/memoryStore.js';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test.before(() => setLogSinkForTests(() => {}));
test.after(() => setLogSinkForTests(null));

const FOUR_ITEMS = [
  { id: 'fast-food-chains-in-n-out-burger-1', name: 'In-N-Out Burger' },
  { id: 'fast-food-chains-chick-fil-a-2', name: 'Chick-fil-A' },
  { id: 'fast-food-chains-taco-bell-7', name: 'Taco Bell' },
  { id: 'fast-food-chains-subway-27', name: 'Subway' },
];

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

async function createRoom(
  baseUrl: string,
  body: Record<string, unknown>,
  auth?: { token?: string; cookie?: string }
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'TIERBRAWL',
  };
  if (auth?.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth?.cookie) headers.Cookie = auth.cookie;
  const res = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { res, json: (await res.json()) as any };
}

async function joinAsGuest(baseUrl: string, code: string, displayName: string) {
  const res = await fetch(`${baseUrl}/api/rooms/${code}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
    body: JSON.stringify({ displayName }),
  });
  assert.equal(res.status, 200);
  const cookie = extractCookiePair(res);
  assert.match(cookie, /^__session=/);
  return { cookie, room: ((await res.json()) as { room: any }).room };
}

test('Blind-phase confidentiality: JSON API, SSR HTML, and OG SVG/PNG never leak secret picks or PII', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'CoachMike');
    const { res: createRes, json: createdJson } = await createRoom(
      srv.baseUrl,
      {
        title: 'Secret Debate "><script>alert(1)</script>',
        packId: 'fast-food-chains',
        isPublic: true,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(createRes.status, 201);
    const code = createdJson.room.code as string;

    // Host locks secret picks
    const hostLock = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          'fast-food-chains-in-n-out-burger-1': 'S',
          'fast-food-chains-subway-27': 'F',
        },
        placementOrder: ['fast-food-chains-in-n-out-burger-1', 'fast-food-chains-subway-27'],
      }),
    });
    assert.equal(hostLock.status, 200);

    // Guest joins and saves a secret draft placement
    const guest = await joinAsGuest(srv.baseUrl, code, 'Jordan');
    const guestSave = await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({
        placements: { 'fast-food-chains-in-n-out-burger-1': 'F' },
      }),
    });
    assert.equal(guestSave.status, 200);

    // 1. Guest sees own placements, NEVER host's placements or internal IDs
    const guestGet = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guest.cookie },
    });
    const guestBodyText = await guestGet.text();
    const { room: guestView } = JSON.parse(guestBodyText) as { room: any };
    assert.equal(guestView.phase, 'ranking');
    assert.equal(guestView.consensus, null);
    assert.deepEqual(guestView.reactions, []);
    assert.equal(guestView.fanPoll, null);
    assert.deepEqual(guestView.viewer.placements, { 'fast-food-chains-in-n-out-burger-1': 'F' });
    for (const p of guestView.participants) {
      assert.equal('placements' in p, false, 'Opponent placements must be redacted before reveal');
      assert.equal('placementOrder' in p, false, 'Opponent placementOrder must be redacted');
      assert.equal('uid' in p, false);
      assert.equal('guestId' in p, false);
    }
    assert.equal(guestBodyText.includes(host.uid), false);
    assert.equal(guestBodyText.includes(host.email), false);

    // 2. Host sees own placements, NEVER guest's placements
    const hostGet = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    const { room: hostView } = (await hostGet.json()) as { room: any };
    assert.deepEqual(hostView.viewer.placements, {
      'fast-food-chains-in-n-out-burger-1': 'S',
      'fast-food-chains-subway-27': 'F',
    });
    for (const p of hostView.participants) {
      assert.equal('placements' in p, false);
    }

    // 3. SSR HTML is noindex before reveal, escapes XSS, and leaks no PII or picks
    const ssrRes = await fetch(`${srv.baseUrl}/r/${code}`);
    const ssrHtml = await ssrRes.text();
    assert.match(ssrHtml, /content="noindex, nofollow"/);
    assert.doesNotMatch(ssrHtml, /<script>alert\(1\)<\/script>/);
    assert.equal(ssrHtml.includes(host.uid), false);
    assert.equal(ssrHtml.includes(host.email), false);

    // 4. Blind OG SVG & PNG must be non-cacheable, XSS-safe, and omit all items/verdicts
    const blindSvgRes = await fetch(`${srv.baseUrl}/api/og/room/${code}.svg`);
    assert.match(blindSvgRes.headers.get('cache-control') ?? '', /no-store/);
    const blindSvg = await blindSvgRes.text();
    assert.doesNotMatch(blindSvg, /<script>/);
    assert.equal(blindSvg.includes('In-N-Out Burger'), false);
    assert.equal(blindSvg.includes('Subway'), false);
    assert.equal(blindSvg.includes(host.uid), false);
    assert.equal(blindSvg.includes(host.email), false);

    const blindPngRes = await fetch(`${srv.baseUrl}/api/og/room/${code}.png`);
    assert.equal(blindPngRes.status, 200);
    assert.equal(blindPngRes.headers.get('content-type'), 'image/png');
    assert.match(blindPngRes.headers.get('cache-control') ?? '', /no-store/);
    const pngBuf = Buffer.from(await blindPngRes.arrayBuffer());
    assert.equal(pngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  } finally {
    await srv.close();
  }
});

test('Room state machine, host-only authorization, reveal rules, ballot sanitization, and ETag 304', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'RevealHost');
    const bystander = await signInLocalDev(srv.baseUrl, 'discord', 'Bystander');

    // Manual reveal default room with timer
    const { res: createRes, json: created } = await createRoom(
      srv.baseUrl,
      {
        title: 'Squad Showdown',
        packId: 'fast-food-chains',
        timerSeconds: 90,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(createRes.status, 201);
    const code = created.room.code as string;

    const guest = await joinAsGuest(srv.baseUrl, code, 'PlayerTwo');

    // Non-host cannot start timer, reveal room, or delete room
    const guestTimerRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/start-timer`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
    });
    assert.equal(guestTimerRes.status, 403);

    const guestRevealRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
    });
    assert.equal(guestRevealRes.status, 403);

    const nonHostDeleteRes = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bystander.token}` },
    });
    assert.equal(nonHostDeleteRes.status, 404);

    // Ballot save sanitizes out invalid/foreign itemIds
    const saveRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({
        placements: {
          'fast-food-chains-in-n-out-burger-1': 'A',
          'non-existent-item': 'S',
        },
      }),
    });
    assert.equal(saveRes.status, 200);
    const { room: afterSave } = (await saveRes.json()) as { room: any };
    assert.deepEqual(afterSave.viewer.placements, {
      'fast-food-chains-in-n-out-burger-1': 'A',
    });

    // Viewer-scoped ETag returns 304 when unchanged
    const poll1 = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guest.cookie },
    });
    assert.equal(poll1.status, 200);
    const etag = poll1.headers.get('etag');
    assert.ok(etag);
    const poll2 = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guest.cookie, 'If-None-Match': etag! },
    });
    assert.equal(poll2.status, 304);

    // Locking blocks edits until unlocked
    const lockGuest = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({ lockedIn: true }),
    });
    assert.equal(lockGuest.status, 200);

    const editWhileLocked = await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({ placements: { 'fast-food-chains-in-n-out-burger-1': 'F' } }),
    });
    assert.equal(editWhileLocked.status, 409);

    const unlockGuest = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({ lockedIn: false }),
    });
    assert.equal(unlockGuest.status, 200);

    // Re-lock both players: manual-default room MUST NOT auto-reveal at 2/2
    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({
        lockedIn: true,
        placements: { 'fast-food-chains-in-n-out-burger-1': 'F' },
      }),
    });
    const hostLock = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: { 'fast-food-chains-in-n-out-burger-1': 'S' },
      }),
    });
    assert.equal(((await hostLock.json()) as { room: any }).room.phase, 'ranking');

    // Host reveals -> packStats updated ONCE; second reveal is idempotent
    const rev1 = await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(rev1.status, 200);
    assert.equal(((await rev1.json()) as { room: any }).room.phase, 'revealed');

    const rev2 = await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(rev2.status, 200);
    const stats = await srv.store.getPackCrowdStats('fast-food-chains');
    assert.equal(stats?.roomsCompleted, 1);
    assert.equal(stats?.items['fast-food-chains-in-n-out-burger-1']?.voteCount, 2);

    // Post-reveal join and ballot edit are rejected
    const lateJoin = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'LatePlayer' }),
    });
    assert.equal(lateJoin.status, 409);

    const lateBallot = await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { 'fast-food-chains-in-n-out-burger-1': 'F' } }),
    });
    assert.equal(lateBallot.status, 409);

    // Opt-in autoRevealMinPlayers: 3 waits for 3rd player before auto-revealing
    const { json: min3 } = await createRoom(
      srv.baseUrl,
      {
        title: 'Wait For 3',
        autoRevealWhenAllLocked: true,
        autoRevealMinPlayers: 3,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    const min3Code = min3.room.code as string;
    await fetch(`${srv.baseUrl}/api/rooms/${min3Code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    const p2 = await joinAsGuest(srv.baseUrl, min3Code, 'P2');
    const l2 = await fetch(`${srv.baseUrl}/api/rooms/${min3Code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p2.cookie },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'A' } }),
    });
    assert.equal(((await l2.json()) as { room: any }).room.phase, 'ranking');

    const p3 = await joinAsGuest(srv.baseUrl, min3Code, 'P3');
    const l3 = await fetch(`${srv.baseUrl}/api/rooms/${min3Code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p3.cookie },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
    });
    assert.equal(((await l3.json()) as { room: any }).room.phase, 'revealed');
  } finally {
    await srv.close();
  }
});

test('Countdown timer expiry auto-reveal respects grace window and ignores empty rooms', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'TimerHost');

    // Room 1: empty room must NOT reveal on timer expiry; within grace window PUT /ballot saves & reveals
    const { json: created1 } = await createRoom(
      srv.baseUrl,
      { title: 'Grace Window Room', timerSeconds: 90, items: FOUR_ITEMS },
      { token: host.token }
    );
    const code1 = created1.room.code as string;

    const startRes = await fetch(`${srv.baseUrl}/api/rooms/${code1}/start-timer`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(startRes.status, 200);
    const startedRoom = ((await startRes.json()) as { room: any }).room;
    assert.ok(startedRoom.timerStartedAt && startedRoom.timerEndsAt);

    // Backdate timerEndsAt by 300ms (expired, inside 1500ms TIMER_GRACE_MS)
    await srv.store.mutateRoom(code1, (r) => {
      r.timerEndsAt = Date.now() - 300;
      return { room: r, result: undefined };
    });

    // Zero votes -> GET must NOT auto-reveal
    const emptyGet = await fetch(`${srv.baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(((await emptyGet.json()) as { room: any }).room.phase, 'ranking');

    // Final ballot flush inside grace window MUST be accepted AND trigger reveal
    const gracePut = await fetch(`${srv.baseUrl}/api/rooms/${code1}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    assert.equal(gracePut.status, 200);
    const { room: graceRevealed } = (await gracePut.json()) as { room: any };
    assert.equal(graceRevealed.phase, 'revealed');
    assert.equal(graceRevealed.viewer.placements[FOUR_ITEMS[0]!.id], 'S');

    // Room 2: past grace window -> late PUT ignores edits while triggering reveal; GET auto-reveals
    const { json: created2 } = await createRoom(
      srv.baseUrl,
      { title: 'Past Grace Room', timerSeconds: 90, startTimerImmediately: true, items: FOUR_ITEMS },
      { token: host.token }
    );
    const code2 = created2.room.code as string;
    await fetch(`${srv.baseUrl}/api/rooms/${code2}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'A' } }),
    });

    await srv.store.mutateRoom(code2, (r) => {
      r.timerEndsAt = Date.now() - 5_000;
      return { room: r, result: undefined };
    });

    const pastGracePut = await fetch(`${srv.baseUrl}/api/rooms/${code2}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
    });
    assert.equal(pastGracePut.status, 200);
    const { room: pastGraceRoom } = (await pastGracePut.json()) as { room: any };
    assert.equal(pastGraceRoom.phase, 'revealed');
    assert.equal(
      pastGraceRoom.viewer.placements[FOUR_ITEMS[0]!.id],
      'A',
      'Edits after grace window must be ignored'
    );

    // Room 3: GET /api/rooms/:code auto-reveals expired timer when votes exist
    const { json: created3 } = await createRoom(
      srv.baseUrl,
      {
        title: 'Get Auto Reveal Room',
        packId: 'fast-food-chains',
        timerSeconds: 90,
        startTimerImmediately: true,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    const code3 = created3.room.code as string;
    await fetch(`${srv.baseUrl}/api/rooms/${code3}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await srv.store.mutateRoom(code3, (r) => {
      r.timerEndsAt = Date.now() - 2_000;
      return { room: r, result: undefined };
    });

    const getExpired = await fetch(`${srv.baseUrl}/api/rooms/${code3}`);
    assert.equal(getExpired.status, 200);
    assert.equal(((await getExpired.json()) as { room: any }).room.phase, 'revealed');
    assert.equal((await srv.store.getPackCrowdStats('fast-food-chains'))?.roomsCompleted, 1);
  } finally {
    await srv.close();
  }
});

test('Guest hosting guardrails, rematch gating, and zero double-voting on guest claim', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'PhotoHost');
    const upgradedAccount = await signInLocalDev(srv.baseUrl, 'discord', 'JordanUpgraded');

    // 1. Guest >10 inline photos is blocked (401)
    const { res: bulkBlocked } = await createRoom(srv.baseUrl, {
      title: 'Guest Bulk Blocked',
      items: Array.from({ length: 11 }, (_, i) => ({ name: `Pic ${i + 1}`, imageUrl: TINY_PNG })),
    });
    assert.equal(bulkBlocked.status, 401);

    // 2. Guest room forces isPublic=false, sets __session, and promotes cleanly via claim-guest
    const { res: guestCreateRes, json: guestCreated } = await createRoom(srv.baseUrl, {
      title: 'Guest Hosted Board',
      isPublic: true,
      items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
    });
    assert.equal(guestCreateRes.status, 201);
    const guestHostCookie = extractCookiePair(guestCreateRes);
    assert.match(guestHostCookie, /^__session=/);
    assert.equal(guestCreated.room.isPublic, false);
    assert.equal(guestCreated.room.viewer.isHost, true);

    const promotedAuth = await signInLocalDev(srv.baseUrl, 'google', 'PromotedHost');
    const promoteRes = await fetch(`${srv.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${promotedAuth.token}`,
        Cookie: guestHostCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(((await promoteRes.json()) as { roomsClaimed: number }).roomsClaimed, 1);

    const promotedRoomRes = await fetch(`${srv.baseUrl}/api/rooms/${guestCreated.room.code}`, {
      headers: { Authorization: `Bearer ${promotedAuth.token}` },
    });
    assert.equal(((await promotedRoomRes.json()) as { room: any }).room.viewer.isHost, true);

    // 3. Rematch resets ballots/phase cleanly and enforces guest >10 inline photo gate (401)
    const { json: bulkHostRoom } = await createRoom(
      srv.baseUrl,
      {
        title: 'Big Photo Board',
        items: Array.from({ length: 11 }, (_, i) => ({ name: `Photo ${i + 1}`, imageUrl: TINY_PNG })),
      },
      { token: host.token }
    );
    const bulkCode = bulkHostRoom.room.code as string;

    const guestRematchBlocked = await fetch(`${srv.baseUrl}/api/rooms/${bulkCode}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({}),
    });
    assert.equal(guestRematchBlocked.status, 401);

    // Reveal a room, cast overlapping guest + account fan votes, then claim-guest
    const { json: debate } = await createRoom(
      srv.baseUrl,
      { title: 'Vote Dedup Room', autoRevealWhenAllLocked: true, items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = debate.room.code as string;
    const guest = await joinAsGuest(srv.baseUrl, code, 'Jordan');

    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    const guestLock = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: guest.cookie,
      },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
    });
    const { room: revealed } = (await guestLock.json()) as { room: any };
    assert.equal(revealed.phase, 'revealed');

    const hostParticipantId = revealed.participants.find((p: any) => p.isHost).id as string;
    const guestParticipantId = revealed.participants.find((p: any) => !p.isHost).id as string;

    // Guest votes best + unhinged; signed-in account already voted best -> claim must drop duplicate best
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostParticipantId }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
      body: JSON.stringify({ category: 'unhinged', targetParticipantId: guestParticipantId }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${upgradedAccount.token}` },
      body: JSON.stringify({ category: 'best', targetParticipantId: guestParticipantId }),
    });

    const claimRes = await fetch(`${srv.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${upgradedAccount.token}`,
        Cookie: guest.cookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as any;
    assert.equal(claimJson.roomsClaimed, 1);
    assert.equal(claimJson.votesMigrated, 1);
    assert.equal(claimJson.duplicateVotesDropped, 1);

    const afterClaim = (
      await (
        await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
          headers: { Authorization: `Bearer ${upgradedAccount.token}` },
        })
      ).json()
    ).room;
    assert.equal(afterClaim.fanPoll.totalBestVotes, 1);
    assert.equal(afterClaim.fanPoll.totalUnhingedVotes, 1);

    const myBoards = (
      await (
        await fetch(`${srv.baseUrl}/api/my-boards`, {
          headers: { Authorization: `Bearer ${upgradedAccount.token}` },
        })
      ).json()
    ).boards as any[];
    assert.deepEqual(
      myBoards.map((b) => b.code),
      [code]
    );

    // Rematch of revealed room creates a clean ranking board linked via clonedFromCode
    const rematchRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(rematchRes.status, 201);
    const { room: rematch } = (await rematchRes.json()) as { room: any };
    assert.notEqual(rematch.code, code);
    assert.equal(rematch.clonedFromCode, code);
    assert.equal(rematch.phase, 'ranking');
    assert.equal(rematch.participants.length, 1);
    assert.equal(rematch.consensus, null);
    assert.deepEqual(rematch.reactions, []);
  } finally {
    await srv.close();
  }
});

test('Security boundaries: CSRF, token validation, Discord OAuth state/redirects, and fail-closed config', async () => {
  // 1. CSRF + local dev token verification
  const localSrv = await startTestServer();
  try {
    const validAuth = await signInLocalDev(localSrv.baseUrl, 'google', 'ValidHost');

    const csrfBlocked = await fetch(`${localSrv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example',
        Authorization: `Bearer ${validAuth.token}`,
      },
      body: JSON.stringify({ title: 'CSRF', items: FOUR_ITEMS }),
    });
    assert.equal(csrfBlocked.status, 403);

    // Unsigned legacy token and tampered HMAC signature rejected
    const unsignedB64 = Buffer.from(
      JSON.stringify({ uid: 'local-google-forged', displayName: 'Attacker', providerIds: ['google.com'] }),
      'utf8'
    ).toString('base64url');
    assert.equal(
      (await fetch(`${localSrv.baseUrl}/api/me`, { headers: { Authorization: `Bearer local.${unsignedB64}` } }))
        .status,
      401
    );
    assert.equal(
      (
        await fetch(`${localSrv.baseUrl}/api/me`, {
          headers: { Authorization: `Bearer ${validAuth.token.slice(0, -4)}AAAA` },
        })
      ).status,
      401
    );

    // Expired local token rejected
    const expired = signLocalDevToken(
      {
        uid: 'local-google-expired',
        displayName: 'OldHost',
        email: 'old@tierbrawl.local',
        providerIds: ['google.com'],
      },
      'ephemeral-secret',
      -1000
    );
    assert.throws(() => verifyLocalDevToken(expired, 'ephemeral-secret'), /Invalid or expired/);
  } finally {
    await localSrv.close();
  }

  // 2. Firebase mode disables local-signin, rejects local.* tokens, and enforces Discord OAuth CSRF state
  const firebaseSrv = await startTestServer({
    authMode: 'firebase',
    firebase: {
      projectId: 'tierbrawl-test',
      apiKey: 'test-api-key',
      authDomain: 'tierbrawl-test.firebaseapp.com',
      appId: '1:123:web:abc',
    },
    discord: { clientId: 'discord-client-id', clientSecret: 'discord-client-secret' },
  });
  try {
    const cfg = (await (await fetch(`${firebaseSrv.baseUrl}/api/config`)).json()) as {
      providers: Record<string, boolean>;
    };
    assert.deepEqual(Object.keys(cfg.providers).sort(), ['discord', 'google']);

    assert.equal(
      (
        await fetch(`${firebaseSrv.baseUrl}/api/auth/local-signin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
          body: JSON.stringify({ provider: 'google' }),
        })
      ).status,
      404
    );

    assert.equal(
      (
        await fetch(`${firebaseSrv.baseUrl}/api/me`, {
          headers: { Authorization: 'Bearer local.eyJ1aWQiOiJsb2NhbC1nb29nbGUtZmFrZSJ9.ZmFrZQ' },
        })
      ).status,
      401
    );

    // Discord OAuth start sets signed state cookie; callback rejects state mismatch and clears state (single-use)
    const oauthStart = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/start?next=//evil.example`, {
      redirect: 'manual',
    });
    assert.equal(oauthStart.status, 302);
    const oauthCookie = extractCookiePair(oauthStart);
    const authUrl = new URL(oauthStart.headers.get('location') ?? '');
    const issuedState = authUrl.searchParams.get('state');
    assert.ok(issuedState && issuedState.length >= 32);

    const badStateRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/discord/callback?code=fake-code&state=wrong-state`,
      { headers: { Cookie: oauthCookie }, redirect: 'manual' }
    );
    assert.equal(badStateRes.status, 400);
    const clearedCookie = extractCookiePair(badStateRes);
    assert.match(clearedCookie, /^__session=/);

    // Replaying with the cleared cookie (even with the original state) is rejected without calling Discord
    const replayRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/discord/callback?code=fake-code&state=${encodeURIComponent(issuedState)}`,
      { headers: { Cookie: clearedCookie }, redirect: 'manual' }
    );
    assert.equal(replayRes.status, 400);
  } finally {
    await firebaseSrv.close();
  }

  // 3. Open-redirect sanitization
  assert.equal(sanitizeReturnPath('/r/ABC123?tab=1'), '/r/ABC123?tab=1');
  assert.equal(sanitizeReturnPath('https://evil.example/phish'), '/');
  assert.equal(sanitizeReturnPath('//evil.example/phish'), '/');
  assert.equal(sanitizeReturnPath('/\\evil.example'), '/');

  // 4. Firebase decoded token allowlist (Google + properly shaped Discord custom tokens only)
  assert.deepEqual(
    verifyDecodedFirebaseUser({
      uid: 'google-uid-123',
      name: 'Google Host',
      email: 'host@gmail.com',
      firebase: { sign_in_provider: 'google.com' },
    }).providerIds,
    ['google.com']
  );
  assert.deepEqual(
    verifyDecodedFirebaseUser({
      uid: 'discord:123456789012345678',
      name: 'Discord Host',
      provider: 'discord',
      discordId: '123456789012345678',
      firebase: { sign_in_provider: 'custom' },
    }).providerIds,
    ['discord']
  );
  for (const rejected of [
    { uid: 'pw-1', email: 'a@b.com', firebase: { sign_in_provider: 'password' } },
    { uid: 'spoof-1', provider: 'discord', discordId: '123456789012345678', firebase: { sign_in_provider: 'custom' } },
    { uid: 'discord:999', firebase: { sign_in_provider: 'custom' } },
  ]) {
    assert.throws(() => verifyDecodedFirebaseUser(rejected), /Only Google and Discord/);
  }

  // 5. Fail-closed loadConfig() production / cloud / loopback safety guardrails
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
    { NODE_ENV: 'production', AUTH_MODE: 'local', STORAGE_MODE: 'firestore', GUEST_COOKIE_SECRET: 'a'.repeat(40) },
    () => assert.throws(() => loadConfig(), /AUTH_MODE=local/)
  );
  withCleanEnv(
    { NODE_ENV: 'development', AUTH_MODE: 'local', STORAGE_MODE: 'memory', K_SERVICE: 'tierbrawl' },
    () => assert.throws(() => loadConfig(), /managed cloud runtime/)
  );
  withCleanEnv(
    { NODE_ENV: 'development', AUTH_MODE: 'local', STORAGE_MODE: 'firestore' },
    () => assert.throws(() => loadConfig(), /STORAGE_MODE=firestore/)
  );
  withCleanEnv(
    { NODE_ENV: 'development', AUTH_MODE: 'local', STORAGE_MODE: 'memory', APP_ORIGIN: 'https://tierbrawl.com' },
    () => assert.throws(() => loadConfig(), /loopback/)
  );
  withCleanEnv(
    { NODE_ENV: 'production', AUTH_MODE: 'firebase', STORAGE_MODE: 'firestore', GUEST_COOKIE_SECRET: 'a'.repeat(40) },
    () => assert.throws(() => loadConfig(), /Firebase Web SDK config/)
  );
});

test('Privacy (Sec-GPC), log secret redaction, and DELETE /api/me full anonymization', async () => {
  const logs: Array<Record<string, unknown>> = [];
  setLogSinkForTests((entry) => logs.push(entry));

  const srv = await startTestServer({
    adsense: {
      clientId: 'ca-pub-1234567890123456',
      leaderboardSlot: '1111',
      rectangleSlot: '2222',
    },
  });

  try {
    // 1. Sec-GPC: 1 opts out of commercial sale and suppresses AdSense HTML with private/Vary headers
    const gpcPrivacy = (await (await fetch(`${srv.baseUrl}/api/privacy`, { headers: { 'Sec-GPC': '1' } })).json()) as any;
    assert.equal(gpcPrivacy.doNotSell, true);
    assert.equal(gpcPrivacy.gpcDetected, true);
    assert.equal(gpcPrivacy.commercialSaleEligible, false);

    const gpcHtmlRes = await fetch(`${srv.baseUrl}/`, { headers: { 'Sec-GPC': '1' } });
    assert.doesNotMatch(await gpcHtmlRes.text(), /pagead2\.googlesyndication\.com/);
    assert.match(gpcHtmlRes.headers.get('cache-control') ?? '', /private, no-cache/);
    assert.match(gpcHtmlRes.headers.get('vary') ?? '', /Sec-GPC/);

    const normalHtmlRes = await fetch(`${srv.baseUrl}/`);
    assert.match(await normalHtmlRes.text(), /pagead2\.googlesyndication\.com/);
    assert.match(normalHtmlRes.headers.get('cache-control') ?? '', /private, no-cache/);

    // 2. Log secret redaction scrubs tokens, JWTs, credentials, and long OAuth codes (keeps 6-char room code)
    const redacted = redactSecrets({
      authorization: 'Bearer super-secret-value',
      cookie: '__session=signed.cookie',
      code: 'oauth-authorization-code-1234567890',
      roomCode: 'ABC123',
      nested: {
        message: 'Failed with Bearer abc.def.ghi and eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxIn0.sig123',
        shortCode: 'XYZ789',
      },
    }) as Record<string, any>;
    assert.equal(redacted.authorization, '[REDACTED]');
    assert.equal(redacted.cookie, '[REDACTED]');
    assert.equal(redacted.code, '[REDACTED]');
    assert.equal(redacted.roomCode, 'ABC123');
    assert.equal(redacted.nested.message, 'Failed with Bearer [REDACTED] and [REDACTED_JWT]');

    logCommercialEvent({
      event: 'test.redaction_check',
      email: 'TestUser@Example.com',
      meta: { id_token: 'raw-token-value', note: 'Bearer leaked123' },
    });
    const lastLog = logs[logs.length - 1]!;
    assert.equal(lastLog.emailSha256, hashEmailSha256('testuser@example.com'));
    assert.equal((lastLog.meta as any).id_token, '[REDACTED]');
    assert.equal((lastLog.meta as any).note, 'Bearer [REDACTED]');

    // 3. DELETE /api/me scrubs host ownership, participant name, reactions, AND migrated guest fanVotes
    const host = await signInLocalDev(srv.baseUrl, 'google', 'DeleteHost');
    const guestAccount = await signInLocalDev(srv.baseUrl, 'discord', 'DeleteGuest');

    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Delete Anon Room', autoRevealWhenAllLocked: true, items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = created.room.code as string;
    const guest = await joinAsGuest(srv.baseUrl, code, 'TempGuest');

    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    const rev = (
      await (
        await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
          body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
        })
      ).json()
    ).room;
    const hostParticipantId = rev.participants.find((p: any) => p.isHost).id as string;

    await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
      body: JSON.stringify({ kind: 'CRIMINAL', targetParticipantId: hostParticipantId }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostParticipantId }),
    });
    await fetch(`${srv.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestAccount.token}`, Cookie: guest.cookie },
      body: JSON.stringify({}),
    });

    const delHost = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(delHost.status, 200);
    assert.equal(((await delHost.json()) as any).roomsAnonymized, 1);

    const delGuest = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guestAccount.token}` },
    });
    assert.equal(delGuest.status, 200);

    const scrubbed = await srv.store.getRoom(code);
    assert.equal(scrubbed?.ownerUid, 'deleted');
    assert.equal(scrubbed?.hostDisplayName, 'Deleted User');
    assert.ok(scrubbed?.participants.every((p) => p.uid === null && p.guestId === null && p.displayName === 'Deleted User'));
    assert.ok(scrubbed?.fanVotes.every((v) => !v.voterKey.includes(guestAccount.uid)));
    assert.ok(scrubbed?.reactions.every((r) => !r.authorKey.includes(guestAccount.uid) && r.authorName === 'Deleted User'));
  } finally {
    setLogSinkForTests(() => {});
    await srv.close();
  }
});

test('Unified 30-pack API, promoted pack solo crowd scoring, recordVote deduplication, OG, and sitemap', async () => {
  const srv = await startTestServer();
  try {
    // 1. GET /api/packs returns all 30 packs + backwards-compatible suggestions
    const packsRes = await fetch(`${srv.baseUrl}/api/packs`);
    assert.equal(packsRes.status, 200);
    const packsJson = (await packsRes.json()) as { packs: any[]; suggestions: any[] };
    assert.equal(packsJson.packs.length, 30);
    assert.ok(packsJson.suggestions.length >= 18);

    // 2. Promoted pack GET /api/packs/pixar-movies returns full pack payload
    const pixarRes = await fetch(`${srv.baseUrl}/api/packs/pixar-movies`);
    assert.equal(pixarRes.status, 200);
    const pixarJson = (await pixarRes.json()) as { pack: any; crowdStats: any };
    assert.equal(pixarJson.pack.id, 'pixar-movies');
    assert.equal(pixarJson.pack.items.length, 18);
    const firstPixarId = pixarJson.pack.items[0].id as string;

    // 3. POST /api/solo/pixar-movies/score records vote when recordVote is true (default)
    const score1 = await fetch(`${srv.baseUrl}/api/solo/pixar-movies/score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ placements: { [firstPixarId]: 'F' } }),
    });
    assert.equal(score1.status, 200);
    const score1Json = (await score1.json()) as { comparison: any; crowdStats: any };
    assert.equal(score1Json.comparison.packId, 'pixar-movies');
    assert.equal(score1Json.comparison.placedCount, 1);
    assert.equal(score1Json.crowdStats.soloCompleted, 1);
    assert.equal(score1Json.crowdStats.items[firstPixarId]?.voteCount, 1);

    // 4. Re-scoring with recordVote: false returns updated comparison WITHOUT double-counting
    const score2 = await fetch(`${srv.baseUrl}/api/solo/pixar-movies/score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ placements: { [firstPixarId]: 'S' }, recordVote: false }),
    });
    assert.equal(score2.status, 200);
    const score2Json = (await score2.json()) as { comparison: any; crowdStats: any };
    assert.equal(score2Json.comparison.exactTierMatchPct, 100);
    assert.equal(score2Json.crowdStats.soloCompleted, 1);
    assert.equal(score2Json.crowdStats.items[firstPixarId]?.voteCount, 1);

    // 5. OG PNG/SVG & sitemap include promoted packs
    const ogPng = await fetch(`${srv.baseUrl}/api/og/pack/pixar-movies.png`);
    assert.equal(ogPng.status, 200);
    assert.equal(ogPng.headers.get('content-type'), 'image/png');

    const ogSvg = await fetch(`${srv.baseUrl}/api/og/pack/pixar-movies.svg`);
    assert.equal(ogSvg.status, 200);
    const ogSvgText = await ogSvg.text();
    assert.match(ogSvgText, /Pixar Movies Ranked/);
    assert.doesNotMatch(ogSvgText, /#D9FF3F/i);

    const sitemap = await fetch(`${srv.baseUrl}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(await sitemap.text(), /\/solo\/pixar-movies/);
  } finally {
    await srv.close();
  }
});

test('Image-only uploaded items persist hideLabel: true across create, GET, and rematch', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'ArcadeHost');
    const { res, json } = await createRoom(
      srv.baseUrl,
      {
        title: 'Photo Drop Board',
        items: [
          { name: 'Photo 1', imageUrl: TINY_PNG, hideLabel: true },
          { name: 'Photo 2', imageUrl: TINY_PNG, hideLabel: true },
          { name: 'Named Item', imageUrl: TINY_PNG, hideLabel: false },
          { name: 'Plain Text' },
        ],
      },
      { token: host.token }
    );
    assert.equal(res.status, 201);
    const code = json.room.code as string;
    assert.equal(json.room.items[0].hideLabel, true);
    assert.equal(json.room.items[1].hideLabel, true);
    assert.equal(json.room.items[2].hideLabel, undefined);

    const fetched = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(fetched.status, 200);
    const fetchedJson = (await fetched.json()) as { room: any };
    assert.equal(fetchedJson.room.items[0].hideLabel, true);

    const rematchRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(rematchRes.status, 201);
    const rematchJson = (await rematchRes.json()) as { room: any };
    assert.equal(rematchJson.room.items[0].hideLabel, true);
  } finally {
    await srv.close();
  }
});

test('Home SSR SEO metadata and default OG SVG match updated hero positioning copy', async () => {
  const srv = await startTestServer();
  try {
    const homeRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /<title>Tier Brawl: Tier Lists With Friends/);
    assert.match(homeHtml, /Rank in secret\. Reveal at once\. Expose the worst takes\./);

    const ogSvgRes = await fetch(`${srv.baseUrl}/api/og/default.svg`);
    assert.equal(ogSvgRes.status, 200);
    const ogSvg = await ogSvgRes.text();
    assert.match(ogSvg, /Tier Lists With Friends\./);
    assert.match(ogSvg, /Rank in secret\. Reveal at once\. Expose the worst takes\./);

    const ogPngRes = await fetch(`${srv.baseUrl}/api/og/default.png`);
    assert.equal(ogPngRes.status, 200);
    assert.equal(ogPngRes.headers.get('content-type'), 'image/png');
  } finally {
    await srv.close();
  }
});

test('GET /api/catalog/search-images supports kind and page parameters with structured pagination', async () => {
  const prevDisable = process.env.DISABLE_WIKI_LOOKUP;
  process.env.DISABLE_WIKI_LOOKUP = '1';
  const srv = await startTestServer();
  try {
    const shortRes = await fetch(`${srv.baseUrl}/api/catalog/search-images?q=a`);
    assert.equal(shortRes.status, 200);
    const shortJson = (await shortRes.json()) as {
      images: unknown[];
      page: number;
      hasMore: boolean;
      total: number;
    };
    assert.deepEqual(shortJson, { images: [], page: 1, hasMore: false, total: 0 });

    const packRes = await fetch(
      `${srv.baseUrl}/api/catalog/search-images?q=In-N-Out&kind=all&page=1`
    );
    assert.equal(packRes.status, 200);
    const packJson = (await packRes.json()) as {
      images: Array<{ title: string; url: string; source?: string }>;
      page: number;
      hasMore: boolean;
      total: number;
    };
    assert.equal(packJson.page, 1);
    assert.equal(packJson.hasMore, false);
    assert.ok(packJson.images.length >= 1);
    assert.equal(packJson.total, packJson.images.length);
    assert.equal(packJson.images[0]!.source, 'pack');
  } finally {
    await srv.close();
    if (prevDisable === undefined) delete process.env.DISABLE_WIKI_LOOKUP;
    else process.env.DISABLE_WIKI_LOOKUP = prevDisable;
  }
});
