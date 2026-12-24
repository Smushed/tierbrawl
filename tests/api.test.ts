import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../backend/src/app.js';
import {
  sanitizeReturnPath,
  signLocalDevToken,
  signSessionCookie,
  verifyDecodedFirebaseUser,
  verifyLocalDevToken,
  verifySessionCookie,
  writeDiscordExchangeCookie,
  writeTwitchExchangeCookie,
} from '../backend/src/auth.js';
import { loadConfig, type AppConfig } from '../backend/src/config.js';
import {
  logOperationalEvent,
  redactSecrets,
  setLogSinkForTests,
} from '../backend/src/logger.js';
import { renderOgSvgToPng } from '../backend/src/ogRaster.js';
import { escapeXml } from '../backend/src/seo.js';
import { MemoryStore } from '../backend/src/store/memoryStore.js';
import { containsDisallowedLanguage } from '../backend/src/validation.js';
import { DEFAULT_TIER_CONFIGS, OPTIONAL_TIER_PRESETS, PASS_TIER_KEY } from '../shared/types.js';
import { getStarterPack, STARTER_PACKS } from '../shared/packs.js';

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
    twitch: null,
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
    port: addr.port,
    store,
    config,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function rawHttpGet(
  port: number,
  reqPath: string,
  headers: Record<string, string>
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function signInLocalDev(
  baseUrl: string,
  provider: 'google' | 'discord' | 'twitch',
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

async function joinAsGuest(
  baseUrl: string,
  code: string,
  displayName: string,
  extraHeaders?: Record<string, string>
) {
  const res = await fetch(`${baseUrl}/api/rooms/${code}/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'TIERBRAWL',
      ...extraHeaders,
    },
    body: JSON.stringify({ displayName }),
  });
  assert.equal(res.status, 200);
  const cookie = extractCookiePair(res);
  assert.match(cookie, /^__session=/);
  return { cookie, room: ((await res.json()) as { room: any }).room };
}

test('DEFAULT_TIER_CONFIGS meets WCAG 2.2 AA ink contrast on S-tier and D-tier', () => {
  const sTier = DEFAULT_TIER_CONFIGS.find((t) => t.key === 'S');
  assert.equal(sTier?.color, '#C9241D');
  assert.equal(sTier?.textColor, '#FFFFFF');
  const dTier = DEFAULT_TIER_CONFIGS.find((t) => t.key === 'D');
  assert.equal(dTier?.textColor, '#0A0A0C');
});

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
        streamerMode: true,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(createRes.status, 201);
    const code = createdJson.room.code as string;
    assert.equal(createdJson.room.lobbyLocked, false);
    assert.equal(createdJson.room.streamerMode, true);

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

    // 4. Blind OG SVG & PNG must have no-store HTTP header, XSS-safe, and omit all items/verdicts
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

    // 5. Missing room OG PNG falls back to cached og:default with public max-age=300
    const missingOgRes = await fetch(`${srv.baseUrl}/api/og/room/ZZZZZZ.png`);
    assert.equal(missingOgRes.status, 200);
    assert.equal(missingOgRes.headers.get('content-type'), 'image/png');
    assert.match(missingOgRes.headers.get('cache-control') ?? '', /public, max-age=300/);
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
        allowLateJoin: false,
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

test('Countdown timer expiry auto-reveal respects TIMER_GRACE_MS parity across GET, join, ballot, and lock', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'TimerHost');

    // Room 1: inside 1500ms TIMER_GRACE_MS, GET must NOT prematurely reveal even if votes exist,
    // so a player's final ballot flush still succeeds and triggers reveal.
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

    // Host places 1 item before timer ends
    await fetch(`${srv.baseUrl}/api/rooms/${code1}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[1]!.id]: 'A' } }),
    });

    // Backdate timerEndsAt by 300ms (inside 1500ms TIMER_GRACE_MS)
    await srv.store.mutateRoom(code1, (r) => {
      r.timerEndsAt = Date.now() - 300;
      return { room: r, result: undefined };
    });

    // Inside grace window -> GET must NOT auto-reveal prematurely
    const graceGet = await fetch(`${srv.baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(((await graceGet.json()) as { room: any }).room.phase, 'ranking');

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

    // Room 2: past grace window -> late PUT ignores edits while triggering reveal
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
    assert.equal(pastGraceRoom.viewer.placements[FOUR_ITEMS[0]!.id], 'A');

    // Room 3: GET /api/rooms/:code auto-reveals past timerEndsAt + TIMER_GRACE_MS when votes exist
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

    // Room 4: POST /join past timerEndsAt + TIMER_GRACE_MS auto-reveals persistently and rejects new joiner (409) when allowLateJoin is false
    const { json: created4 } = await createRoom(
      srv.baseUrl,
      {
        title: 'Join Auto Reveal Room',
        allowLateJoin: false,
        timerSeconds: 90,
        startTimerImmediately: true,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    const code4 = created4.room.code as string;
    await fetch(`${srv.baseUrl}/api/rooms/${code4}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await srv.store.mutateRoom(code4, (r) => {
      r.timerEndsAt = Date.now() - 2_000;
      return { room: r, result: undefined };
    });

    const lateJoin = await fetch(`${srv.baseUrl}/api/rooms/${code4}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'TooLate' }),
    });
    assert.equal(lateJoin.status, 409);
    const stored4 = await srv.store.getRoom(code4);
    assert.equal(stored4?.phase, 'revealed');
  } finally {
    await srv.close();
  }
});

test('Host moderation: lock-lobby (403 LOBBY_LOCKED) and kick (ranking + post-reveal cleanup)', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'ModHost');
    const otherUser = await signInLocalDev(srv.baseUrl, 'discord', 'RegularPlayer');

    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Moderated Room', items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = created.room.code as string;

    const p1 = await joinAsGuest(srv.baseUrl, code, 'GuestOne');
    const p2 = await joinAsGuest(srv.baseUrl, code, 'GuestTwo');

    // Non-host cannot lock lobby or kick
    const badLock = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock-lobby`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p1.cookie },
      body: JSON.stringify({ locked: true }),
    });
    assert.equal(badLock.status, 403);

    const p1Id = p1.room.viewer.participantId as string;
    const p2Id = p2.room.viewer.participantId as string;
    const hostId = created.room.viewer.participantId as string;

    const badKick = await fetch(`${srv.baseUrl}/api/rooms/${code}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p1.cookie },
      body: JSON.stringify({ participantId: p2Id }),
    });
    assert.equal(badKick.status, 403);

    // Host cannot kick self
    const selfKick = await fetch(`${srv.baseUrl}/api/rooms/${code}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ participantId: hostId }),
    });
    assert.equal(selfKick.status, 400);

    // Host locks lobby -> new joiner gets 403 LOBBY_LOCKED; existing participant can still rejoin
    const lockRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock-lobby`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ locked: true }),
    });
    assert.equal(lockRes.status, 200);
    assert.equal(((await lockRes.json()) as { room: any }).room.lobbyLocked, true);

    const blockedJoin = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherUser.token}` },
      body: JSON.stringify({ displayName: 'BlockedNewcomer' }),
    });
    assert.equal(blockedJoin.status, 403);
    assert.equal(((await blockedJoin.json()) as any).error.code, 'LOBBY_LOCKED');

    const existingRejoin = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p1.cookie },
      body: JSON.stringify({ displayName: 'GuestOneRenamed' }),
    });
    assert.equal(existingRejoin.status, 200);

    // Kick p1 during ranking -> removed from participants, cannot rejoin while lobby is locked
    const kickRanking = await fetch(`${srv.baseUrl}/api/rooms/${code}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ participantId: p1Id }),
    });
    assert.equal(kickRanking.status, 200);
    const afterKickRanking = ((await kickRanking.json()) as { room: any }).room;
    assert.equal(afterKickRanking.participants.some((p: any) => p.id === p1Id), false);

    const kickedRejoin = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p1.cookie },
      body: JSON.stringify({ displayName: 'GuestOneBack' }),
    });
    assert.equal(kickedRejoin.status, 403);

    // Host and p2 rank & reveal, then p2 votes & chirps, then host kicks p2 post-reveal
    await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p2.cookie },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
    });
    const revRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(revRes.status, 200);

    await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p2.cookie },
      body: JSON.stringify({ kind: 'CRIMINAL', targetParticipantId: hostId }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ category: 'unhinged', targetParticipantId: p2Id }),
    });

    const kickPostReveal = await fetch(`${srv.baseUrl}/api/rooms/${code}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ participantId: p2Id }),
    });
    assert.equal(kickPostReveal.status, 200);
    const afterPostRevealKick = ((await kickPostReveal.json()) as { room: any }).room;
    assert.equal(afterPostRevealKick.participants.length, 1);
    assert.equal(afterPostRevealKick.consensus.activeBallotCount, 1);
    assert.equal(afterPostRevealKick.consensus.itemsById[FOUR_ITEMS[0]!.id].consensusTier, 'S');
    assert.equal(afterPostRevealKick.reactions.length, 0);
    assert.equal(afterPostRevealKick.fanPoll.totalUnhingedVotes, 0);
  } finally {
    await srv.close();
  }
});

test('Anti-stuffing: session cookie required for fan-vote/reactions & per-(IP, roomCode) 3-guest cap', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'CapHost');
    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Anti Stuffing Room', items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = created.room.code as string;
    const hostId = created.room.viewer.participantId as string;

    // 3 distinct guests from same IP join successfully
    await joinAsGuest(srv.baseUrl, code, 'GuestA');
    await joinAsGuest(srv.baseUrl, code, 'GuestB');
    await joinAsGuest(srv.baseUrl, code, 'GuestC');

    // 4th distinct guest from same IP is blocked with 429 IP_GUEST_CAP_EXCEEDED
    const fourthJoin = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'GuestD' }),
    });
    assert.equal(fourthJoin.status, 429);
    assert.equal(((await fourthJoin.json()) as any).error.code, 'IP_GUEST_CAP_EXCEEDED');

    // Different IP (via X-Forwarded-For) can still join cleanly
    const otherIpJoin = await joinAsGuest(srv.baseUrl, code, 'RemoteFriend', {
      'X-Forwarded-For': '203.0.113.42',
    });
    assert.ok(otherIpJoin.cookie);

    // Reveal room to test fan-vote & reaction session requirement
    await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });

    // Direct fan-vote or reaction WITHOUT signed __session cookie or Bearer token -> 403 SESSION_REQUIRED
    const anonVote = await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostId }),
    });
    assert.equal(anonVote.status, 403);
    assert.equal(((await anonVote.json()) as any).error.code, 'SESSION_REQUIRED');

    const anonReact = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ kind: 'VALID' }),
    });
    assert.equal(anonReact.status, 403);
    assert.equal(((await anonReact.json()) as any).error.code, 'SESSION_REQUIRED');

    // Visiting revealed GET /api/rooms/:code mints signed __session -> spectator on fresh IP can vote
    const specGet = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { 'X-Forwarded-For': '198.51.100.77' },
    });
    assert.equal(specGet.status, 200);
    const specCookie = extractCookiePair(specGet);
    assert.match(specCookie, /^__session=/);

    const specVote = await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: specCookie,
        'X-Forwarded-For': '198.51.100.77',
      },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostId }),
    });
    assert.equal(specVote.status, 200);

    // 4th distinct guest cookie on the capped IP cannot vote in fan-poll either
    const cappedSpecVote = await fetch(`${srv.baseUrl}/api/rooms/${code}/fan-vote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Cookie: specCookie,
      },
      body: JSON.stringify({ category: 'best', targetParticipantId: hostId }),
    });
    assert.equal(cappedSpecVote.status, 429);
  } finally {
    await srv.close();
  }
});

test('Guest hosting guardrails, rematch private-photo protection, and zero double-voting on guest claim', async () => {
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

    // 3. Rematch prevents non-host from republishing a private photo room as public
    const { json: privatePhotoRoom } = await createRoom(
      srv.baseUrl,
      {
        title: 'Private Family Photos',
        isPublic: false,
        items: Array.from({ length: 11 }, (_, i) => ({ name: `Photo ${i + 1}`, imageUrl: TINY_PNG })),
      },
      { token: host.token }
    );
    const bulkCode = privatePhotoRoom.room.code as string;

    const guestRematchBlocked = await fetch(`${srv.baseUrl}/api/rooms/${bulkCode}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({}),
    });
    assert.equal(guestRematchBlocked.status, 401);

    const nonHostPublicRematch = await fetch(`${srv.baseUrl}/api/rooms/${bulkCode}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${upgradedAccount.token}` },
      body: JSON.stringify({ isPublic: true }),
    });
    assert.equal(nonHostPublicRematch.status, 201);
    assert.equal(
      ((await nonHostPublicRematch.json()) as { room: any }).room.isPublic,
      false,
      'Non-host rematch of private room must force isPublic=false'
    );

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
    assert.ok(myBoards.some((b) => b.code === code));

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

test('Security boundaries: CSRF, Discord OAuth PKCE + cookie exchange, direct *.run.app guard, 16kb limit, telemetry cap, XML control chars, profanity filter', async () => {
  // 1. CSRF, 16kb body limit, telemetry meta <= 12 keys, XML control chars, profanity filter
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

    // Non-create routes reject >16kb JSON payloads with 413
    const hugeTelemetry = await fetch(`${localSrv.baseUrl}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ event: 'huge', meta: { big: 'x'.repeat(20_000) } }),
    });
    assert.equal(hugeTelemetry.status, 413);

    // Telemetry rejects >12 meta keys
    const thirteenKeys: Record<string, string> = {};
    for (let i = 0; i < 13; i += 1) thirteenKeys[`k${i}`] = 'v';
    const tooManyMeta = await fetch(`${localSrv.baseUrl}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ event: 'share.click', meta: thirteenKeys }),
    });
    assert.equal(tooManyMeta.status, 400);

    // XML-illegal control characters are stripped in escapeXml and room validation
    assert.equal(escapeXml('Hi\u0000\u0007\u001F<World>'), 'Hi&lt;World&gt;');
    const { res: ctrlRes, json: ctrlJson } = await createRoom(
      localSrv.baseUrl,
      {
        title: 'Clean\u0000\u0007Title\u001F',
        items: FOUR_ITEMS.map((it) => ({ ...it, name: `${it.name}\u0000` })),
      },
      { token: validAuth.token }
    );
    assert.equal(ctrlRes.status, 201);
    assert.equal(ctrlJson.room.title, 'CleanTitle');
    assert.equal(ctrlJson.room.items[0].name, 'In-N-Out Burger');

    // Profanity/slur filter blocks compound-username slurs & profanity stems without Scunthorpe false positives
    for (const benign of [
      'Classic Rock',
      "Hell's Kitchen",
      'Assassins Creed',
      'Spicy Analyst',
      'Scunthorpe',
      'Shiitake Mushroom',
      'Therapist',
      'CoachMike',
      'Devon',
      'Spike',
      'Despicable Me',
    ]) {
      assert.equal(containsDisallowedLanguage(benign), false, `False positive on "${benign}"`);
    }
    for (const blocked of [
      'f4ggot',
      'xFaggotx',
      'devonnigger',
      'n.i.g.g.e.r',
      'fuckdevon',
      'shitlord',
      'bitchboy',
      'xRetardx',
      'spic',
    ]) {
      assert.equal(containsDisallowedLanguage(blocked), true, `Expected "${blocked}" to be blocked`);
    }

    const badPublicTitle = await createRoom(
      localSrv.baseUrl,
      { title: 'Fucking Terrible List', isPublic: true, items: FOUR_ITEMS },
      { token: validAuth.token }
    );
    assert.equal(badPublicTitle.res.status, 400);

    const badJoinName = await fetch(`${localSrv.baseUrl}/api/rooms/${ctrlJson.room.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'fuckdevon' }),
    });
    assert.equal(badJoinName.status, 400);

    const badCompoundSlurJoin = await fetch(`${localSrv.baseUrl}/api/rooms/${ctrlJson.room.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'xFaggotx' }),
    });
    assert.equal(badCompoundSlurJoin.status, 400);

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

    // Local dev Twitch sign-in mints a verified local-twitch-* session token
    const twitchLocal = await signInLocalDev(localSrv.baseUrl, 'twitch', 'TwitchStreamer');
    assert.equal(twitchLocal.uid, 'local-twitch-twitchstreamer');
    assert.deepEqual(twitchLocal.providerIds, ['twitch']);
    const twitchMe = (await (
      await fetch(`${localSrv.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${twitchLocal.token}` },
      })
    ).json()) as { authenticated: boolean; user: { uid: string; providerIds: string[] } };
    assert.equal(twitchMe.authenticated, true);
    assert.equal(twitchMe.user.uid, 'local-twitch-twitchstreamer');
    assert.deepEqual(twitchMe.user.providerIds, ['twitch']);

    // Invalid /r/:code containing non-alphabet chars (e.g. '0', '1', 'O') is regex-gated before store.getRoom
    let getRoomCalls = 0;
    const origGetRoom = localSrv.store.getRoom.bind(localSrv.store);
    localSrv.store.getRoom = async (c: string) => {
      getRoomCalls += 1;
      return origGetRoom(c);
    };
    const invalidSsr = await fetch(`${localSrv.baseUrl}/r/000000`);
    assert.equal(invalidSsr.status, 200);
    assert.equal(getRoomCalls, 0, 'Invalid CODE_ALPHABET room code must not hit store');

    // Resvg fallback on invalid SVG returns valid default PNG
    const fallbackPng = renderOgSvgToPng('<svg><broken', null);
    assert.equal(fallbackPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  } finally {
    await localSrv.close();
  }

  // 2. Firebase mode: Discord & Twitch OAuth PKCE S256 + single-use encrypted cookie exchange
  const firebaseSrv = await startTestServer({
    authMode: 'firebase',
    firebase: {
      projectId: 'tierbrawl-test',
      apiKey: 'test-api-key',
      authDomain: 'tierbrawl-test.firebaseapp.com',
      appId: '1:123:web:abc',
    },
    discord: { clientId: 'discord-client-id', clientSecret: 'discord-client-secret' },
    twitch: { clientId: 'twitch-client-id', clientSecret: 'twitch-client-secret' },
  });
  try {
    const cfg = (await (await fetch(`${firebaseSrv.baseUrl}/api/config`)).json()) as any;
    assert.deepEqual(Object.keys(cfg.providers).sort(), ['discord', 'google', 'twitch']);
    assert.equal(cfg.providers.twitch, true);
    assert.equal('adsense' in cfg, false);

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

    const oauthStart = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/start?next=//evil.example`, {
      redirect: 'manual',
    });
    assert.equal(oauthStart.status, 302);
    const oauthCookie = extractCookiePair(oauthStart);
    const authUrl = new URL(oauthStart.headers.get('location') ?? '');
    const issuedState = authUrl.searchParams.get('state');
    assert.ok(issuedState && issuedState.length >= 32);
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok((authUrl.searchParams.get('code_challenge') ?? '').length >= 32);
    assert.equal(authUrl.searchParams.get('prompt'), null, 'prompt=consent must be omitted');

    const badStateRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/discord/callback?code=fake-code&state=wrong-state`,
      { headers: { Cookie: oauthCookie }, redirect: 'manual' }
    );
    assert.equal(badStateRes.status, 400);
    const clearedCookie = extractCookiePair(badStateRes);
    assert.match(clearedCookie, /^__session=/);

    // Replaying with the cleared cookie is rejected without calling Discord
    const replayRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/discord/callback?code=fake-code&state=${encodeURIComponent(issuedState)}`,
      { headers: { Cookie: clearedCookie }, redirect: 'manual' }
    );
    assert.equal(replayRes.status, 400);

    // Mint a signed+encrypted single-use Discord exchange cookie and redeem via POST /api/auth/discord/exchange
    let mintedSetCookie = '';
    const fakeRes = {
      setHeader(_name: string, val: string) {
        mintedSetCookie = val;
      },
    } as any;
    writeDiscordExchangeCookie(
      fakeRes,
      { v: 1, gid: '11111111-2222-3333-4444-555555555555' },
      { customToken: 'fake-firebase-custom-token-abc123', nextPath: '/my-boards' },
      firebaseSrv.config
    );
    const exchangeCookiePair = mintedSetCookie.split(';')[0]!;
    // Token must be encrypted inside __session (never plaintext in cookie!)
    assert.equal(exchangeCookiePair.includes('fake-firebase-custom-token-abc123'), false);

    const exchangeRes = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/exchange`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: exchangeCookiePair },
    });
    assert.equal(exchangeRes.status, 200);
    const exchangeJson = (await exchangeRes.json()) as { customToken: string; nextPath: string };
    assert.equal(exchangeJson.customToken, 'fake-firebase-custom-token-abc123');
    assert.equal(exchangeJson.nextPath, '/my-boards');

    // Returned Set-Cookie cleared dex while preserving gid
    const postExchangeCookie = extractCookiePair(exchangeRes);
    const rawCookieVal = decodeURIComponent(postExchangeCookie.slice('__session='.length));
    const parsedSession = verifySessionCookie(rawCookieVal, firebaseSrv.config.guestCookieSecret);
    assert.equal(parsedSession.dex, undefined);
    assert.equal(parsedSession.gid, '11111111-2222-3333-4444-555555555555');

    // Replaying the original exchange cookie is blocked (single-use nonce!)
    const replayExchange = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/exchange`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: exchangeCookiePair },
    });
    assert.equal(replayExchange.status, 400);

    // Expired exchange cookie is rejected
    const expiredCookie = signSessionCookie(
      {
        v: 1,
        dex: { n: 'old-nonce', ct: 'a.b.c', next: '/', exp: Date.now() - 1000 },
      },
      firebaseSrv.config.guestCookieSecret
    );
    const expiredExchange = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/exchange`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'TIERBRAWL',
        Cookie: `__session=${encodeURIComponent(expiredCookie)}`,
      },
    });
    assert.equal(expiredExchange.status, 400);

    // Twitch OAuth2 / OIDC: PKCE S256, openid + user:read:email + claims, state checks, cancel redirect, single-use exchange
    const twitchStart = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/twitch/start?next=${encodeURIComponent('/packs?from=twitch')}`,
      { redirect: 'manual' }
    );
    assert.equal(twitchStart.status, 302);
    const twitchOauthCookie = extractCookiePair(twitchStart);
    const twitchAuthUrl = new URL(twitchStart.headers.get('location') ?? '');
    assert.equal(twitchAuthUrl.origin, 'https://id.twitch.tv');
    assert.equal(twitchAuthUrl.pathname, '/oauth2/authorize');
    assert.equal(twitchAuthUrl.searchParams.get('client_id'), 'twitch-client-id');
    assert.equal(twitchAuthUrl.searchParams.get('response_type'), 'code');
    assert.equal(twitchAuthUrl.searchParams.get('scope'), 'openid user:read:email');
    assert.equal(twitchAuthUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok((twitchAuthUrl.searchParams.get('code_challenge') ?? '').length >= 32);
    assert.equal(twitchAuthUrl.searchParams.get('force_verify'), null);
    const claimsParam = JSON.parse(twitchAuthUrl.searchParams.get('claims') ?? '{}') as {
      userinfo?: Record<string, null>;
    };
    assert.equal('email' in (claimsParam.userinfo ?? {}), true);
    assert.equal('email_verified' in (claimsParam.userinfo ?? {}), true);
    const twitchState = twitchAuthUrl.searchParams.get('state') ?? '';
    assert.ok(twitchState.length >= 32);

    // Cross-provider state isolation: a Twitch oauth cookie cannot be redeemed on Discord callback
    const crossProviderRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/discord/callback?code=fake-code&state=${encodeURIComponent(twitchState)}`,
      { headers: { Cookie: twitchOauthCookie }, redirect: 'manual' }
    );
    assert.equal(crossProviderRes.status, 400);

    // Bad state on Twitch callback is rejected and clears oauth state
    const badTwitchStateRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/twitch/callback?code=fake-code&state=wrong-state`,
      { headers: { Cookie: twitchOauthCookie }, redirect: 'manual' }
    );
    assert.equal(badTwitchStateRes.status, 400);

    // User cancellation (?error=access_denied with valid state) redirects cleanly back to sanitized nextPath
    const cancelTwitchStart = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/twitch/start?next=${encodeURIComponent('/packs')}`,
      { redirect: 'manual' }
    );
    const cancelCookie = extractCookiePair(cancelTwitchStart);
    const cancelState =
      new URL(cancelTwitchStart.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const cancelRes = await fetch(
      `${firebaseSrv.baseUrl}/api/auth/twitch/callback?error=access_denied&state=${encodeURIComponent(cancelState)}`,
      { headers: { Cookie: cancelCookie }, redirect: 'manual' }
    );
    assert.equal(cancelRes.status, 302);
    assert.equal(cancelRes.headers.get('location'), '/packs');

    // Mint a signed+encrypted single-use Twitch exchange cookie and redeem via POST /api/auth/twitch/exchange
    let mintedTwitchCookie = '';
    const fakeTwitchRes = {
      setHeader(_name: string, val: string) {
        mintedTwitchCookie = val;
      },
    } as any;
    writeTwitchExchangeCookie(
      fakeTwitchRes,
      { v: 1, gid: '22222222-3333-4444-5555-666666666666' },
      { customToken: 'fake-twitch-custom-token-xyz789', nextPath: '/create' },
      firebaseSrv.config
    );
    const twitchExchangePair = mintedTwitchCookie.split(';')[0]!;
    assert.equal(twitchExchangePair.includes('fake-twitch-custom-token-xyz789'), false);

    // Discord exchange endpoint cannot redeem a Twitch exchange cookie
    const wrongEndpointExchange = await fetch(`${firebaseSrv.baseUrl}/api/auth/discord/exchange`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: twitchExchangePair },
    });
    assert.equal(wrongEndpointExchange.status, 400);

    const twitchExchangeRes = await fetch(`${firebaseSrv.baseUrl}/api/auth/twitch/exchange`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: twitchExchangePair },
    });
    assert.equal(twitchExchangeRes.status, 200);
    const twitchExchangeJson = (await twitchExchangeRes.json()) as {
      customToken: string;
      nextPath: string;
    };
    assert.equal(twitchExchangeJson.customToken, 'fake-twitch-custom-token-xyz789');
    assert.equal(twitchExchangeJson.nextPath, '/create');

    // Returned Set-Cookie cleared tex while preserving gid
    const postTwitchCookie = extractCookiePair(twitchExchangeRes);
    const rawTwitchCookieVal = decodeURIComponent(postTwitchCookie.slice('__session='.length));
    const parsedTwitchSession = verifySessionCookie(
      rawTwitchCookieVal,
      firebaseSrv.config.guestCookieSecret
    );
    assert.equal(parsedTwitchSession.tex, undefined);
    assert.equal(parsedTwitchSession.gid, '22222222-3333-4444-5555-666666666666');

    // Replay of Twitch exchange cookie is rejected (single-use nonce)
    const replayTwitchExchange = await fetch(`${firebaseSrv.baseUrl}/api/auth/twitch/exchange`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'TIERBRAWL', Cookie: twitchExchangePair },
    });
    assert.equal(replayTwitchExchange.status, 400);

    // SSR /auth/twitch-complete returns 200 with noindex and private no-cache
    const twitchCompleteHtml = await fetch(`${firebaseSrv.baseUrl}/auth/twitch-complete`);
    assert.equal(twitchCompleteHtml.status, 200);
    assert.match(twitchCompleteHtml.headers.get('cache-control') ?? '', /private, no-cache/);
    assert.match(await twitchCompleteHtml.text(), /noindex, nofollow/);
  } finally {
    await firebaseSrv.close();
  }

  // 3. Direct *.run.app origin guard in production
  const prodSrv = await startTestServer({
    nodeEnv: 'production',
    isProd: true,
    isTest: false,
    authMode: 'firebase',
    storageMode: 'memory',
    appOrigin: 'https://tierbrawl.com',
    appDomain: 'tierbrawl.com',
    firebase: {
      projectId: 'tierbrawl-live',
      apiKey: 'k',
      authDomain: 'tierbrawl-live.firebaseapp.com',
      appId: '1:1:web:1',
    },
  });
  try {
    const healthDirect = await rawHttpGet(prodSrv.port, '/api/health', {
      Host: 'tierbrawl-abc123-uc.a.run.app',
    });
    assert.equal(healthDirect.status, 200);

    const htmlDirect = await rawHttpGet(prodSrv.port, '/packs', {
      Host: 'tierbrawl-abc123-uc.a.run.app',
    });
    assert.equal(htmlDirect.status, 301);
    assert.equal(htmlDirect.headers.location, 'https://tierbrawl.com/packs');

    const apiDirect = await rawHttpGet(prodSrv.port, '/api/config', {
      Host: 'tierbrawl-abc123-uc.a.run.app',
    });
    assert.equal(apiDirect.status, 403);

    // Via Firebase Hosting (X-Forwarded-Host: tierbrawl.com) succeeds cleanly
    const apiViaHosting = await rawHttpGet(prodSrv.port, '/api/config', {
      Host: 'tierbrawl-abc123-uc.a.run.app',
      'X-Forwarded-Host': 'tierbrawl.com',
    });
    assert.equal(apiViaHosting.status, 200);
  } finally {
    await prodSrv.close();
  }

  // 4. Open-redirect sanitization & Firebase decoded user allowlist & fail-closed config
  assert.equal(sanitizeReturnPath('/r/ABC123?tab=1'), '/r/ABC123?tab=1');
  assert.equal(sanitizeReturnPath('https://evil.example/phish'), '/');
  assert.equal(sanitizeReturnPath('//evil.example/phish'), '/');
  assert.equal(sanitizeReturnPath('/\\evil.example'), '/');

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
  assert.deepEqual(
    verifyDecodedFirebaseUser({
      uid: 'twitch:141981764',
      name: 'Twitch Host',
      provider: 'twitch',
      twitchId: '141981764',
      firebase: { sign_in_provider: 'custom' },
    }).providerIds,
    ['twitch']
  );
  for (const rejected of [
    { uid: 'pw-1', email: 'a@b.com', firebase: { sign_in_provider: 'password' } },
    { uid: 'spoof-1', provider: 'discord', discordId: '123456789012345678', firebase: { sign_in_provider: 'custom' } },
    { uid: 'discord:999', firebase: { sign_in_provider: 'custom' } },
    { uid: 'spoof-2', provider: 'twitch', twitchId: '141981764', firebase: { sign_in_provider: 'custom' } },
    { uid: 'twitch:999', firebase: { sign_in_provider: 'custom' } },
    { uid: 'twitch:abc', provider: 'twitch', twitchId: 'abc', firebase: { sign_in_provider: 'custom' } },
  ]) {
    assert.throws(
      () => verifyDecodedFirebaseUser(rejected),
      /Only Google, Discord, and Twitch/
    );
  }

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

test('Zero-AdSense/Zero-Data-Sale cleanup, CDN-cacheable HTML, PII-free operational logging, and DELETE /api/me full anonymization', async () => {
  const logs: Array<Record<string, unknown>> = [];
  setLogSinkForTests((entry) => logs.push(entry));

  const srv = await startTestServer();
  try {
    // 1. Legacy /api/privacy and /ads.txt are removed (404), and public HTML routes cache cleanly at CDN
    assert.equal((await fetch(`${srv.baseUrl}/api/privacy`)).status, 404);
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/privacy`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
          body: JSON.stringify({ doNotSell: true }),
        })
      ).status,
      404
    );

    const homeRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get('cache-control') ?? '', /public, max-age=60, s-maxage=300/);
    assert.doesNotMatch(homeRes.headers.get('vary') ?? '', /cookie|sec-gpc/i);
    const homeCsp = homeRes.headers.get('content-security-policy') ?? '';
    assert.doesNotMatch(homeCsp, /googlesyndication|doubleclick|sha256-/i);
    const homeHtml = await homeRes.text();
    assert.doesNotMatch(homeHtml, /pagead2\.googlesyndication\.com/);

    // 2. Log secret & PII redaction scrubs tokens, JWTs, emails, guestId, placements, and IPs
    const redacted = redactSecrets({
      authorization: 'Bearer super-secret-value',
      cookie: '__session=signed.cookie',
      code: 'oauth-authorization-code-1234567890',
      email: 'user@example.com',
      guestId: 'guest-abc-123',
      ip: '203.0.113.5',
      placements: { item1: 'S' },
      roomCode: 'ABC123',
      nested: {
        message: 'Failed with Bearer abc.def.ghi and eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxIn0.sig123',
        shortCode: 'XYZ789',
      },
    }) as Record<string, any>;
    assert.equal(redacted.authorization, '[REDACTED]');
    assert.equal(redacted.cookie, '[REDACTED]');
    assert.equal(redacted.code, '[REDACTED]');
    assert.equal(redacted.email, '[REDACTED]');
    assert.equal(redacted.guestId, '[REDACTED]');
    assert.equal(redacted.ip, '[REDACTED]');
    assert.equal(redacted.placements, '[REDACTED]');
    assert.equal(redacted.roomCode, 'ABC123');
    assert.equal(redacted.nested.message, 'Failed with Bearer [REDACTED] and [REDACTED_JWT]');

    logOperationalEvent({
      event: 'test.redaction_check',
      meta: { id_token: 'raw-token-value', note: 'Bearer leaked123' },
    });
    const lastLog = logs[logs.length - 1]!;
    assert.equal('email' in lastLog, false);
    assert.equal('emailSha256' in lastLog, false);
    assert.equal('ip' in lastLog, false);
    assert.equal('guestId' in lastLog, false);
    assert.equal('monetizationFlags' in lastLog, false);
    assert.equal((lastLog.meta as any).id_token, '[REDACTED]');
    assert.equal((lastLog.meta as any).note, 'Bearer [REDACTED]');

    // 3. DELETE /api/me scrubs host ownership, participant name, reactions, fanVotes, and emits zero-PII log
    const host = await signInLocalDev(srv.baseUrl, 'google', 'DeleteHost');
    const guestAccount = await signInLocalDev(srv.baseUrl, 'discord', 'DeleteGuest');

    const meRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    const meJson = (await meRes.json()) as any;
    assert.equal('privacy' in meJson, false);
    assert.equal('doNotSell' in meJson.user, false);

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

    logs.length = 0;
    const delHost = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(delHost.status, 200);
    assert.equal(((await delHost.json()) as any).roomsAnonymized, 1);

    const deleteLog = logs.find((l) => l.event === 'account.deleted');
    assert.ok(deleteLog);
    assert.equal(JSON.stringify(deleteLog).includes(host.uid), false);
    assert.equal(JSON.stringify(deleteLog).includes(host.email), false);
    assert.equal('ip' in deleteLog, false);
    assert.equal('guestId' in deleteLog, false);

    const delGuest = await fetch(`${srv.baseUrl}/api/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guestAccount.token}` },
    });
    assert.equal(delGuest.status, 200);

    const scrubbed = await srv.store.getRoom(code);
    assert.equal(scrubbed?.ownerUid, 'deleted');
    assert.equal(scrubbed?.hostDisplayName, 'Deleted User');
    assert.ok(scrubbed?.participants.every((p) => p.uid === null && p.guestId === null && p.displayName === 'Deleted User'));
    assert.ok(scrubbed?.fanVotes.every((v) => v.voterKey.startsWith('deleted:') && v.voterKey.length === 'deleted:'.length + 16));
    assert.ok(scrubbed?.reactions.every((r) => !r.authorKey.includes(guestAccount.uid) && r.authorName === 'Deleted User'));
  } finally {
    setLogSinkForTests(() => {});
    await srv.close();
  }
});

test('Public room discovery & sitemap gate strictly to starter-pack rooms (packId !== null)', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'DiscoveryHost');

    // Create 1 public custom room (packId: null) and 1 public starter-pack room, reveal both
    const { json: customCreated } = await createRoom(
      srv.baseUrl,
      { title: 'Custom Photo Board', isPublic: true, packId: null, items: FOUR_ITEMS },
      { token: host.token }
    );
    const { json: packCreated } = await createRoom(
      srv.baseUrl,
      { title: 'Fast Food Debate', isPublic: true, packId: 'fast-food-chains', items: FOUR_ITEMS },
      { token: host.token }
    );

    for (const c of [customCreated.room.code, packCreated.room.code]) {
      await fetch(`${srv.baseUrl}/api/rooms/${c}/ballot`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
        body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
      });
      await fetch(`${srv.baseUrl}/api/rooms/${c}/reveal`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${host.token}` },
      });
    }

    const pubRes = await fetch(`${srv.baseUrl}/api/rooms/public`);
    assert.equal(pubRes.status, 200);
    const pubJson = (await pubRes.json()) as { rooms: Array<{ code: string; packId: string | null }> };
    assert.deepEqual(
      pubJson.rooms.map((r) => r.code),
      [packCreated.room.code]
    );

    const sitemapText = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
    assert.equal(sitemapText.includes(`/r/${packCreated.room.code}`), true);
    assert.equal(sitemapText.includes(`/r/${customCreated.room.code}`), false);
  } finally {
    await srv.close();
  }
});

test('Unified 42-pack API, promoted pack solo crowd scoring, recordVote deduplication, OG, and sitemap', async () => {
  const srv = await startTestServer();
  try {
    const packsRes = await fetch(`${srv.baseUrl}/api/packs`);
    assert.equal(packsRes.status, 200);
    const packsJson = (await packsRes.json()) as { packs: any[]; suggestions: any[] };
    assert.equal(packsJson.packs.length, 42);
    assert.ok(packsJson.suggestions.length >= 18);

    const pixarRes = await fetch(`${srv.baseUrl}/api/packs/pixar-movies`);
    assert.equal(pixarRes.status, 200);
    const pixarJson = (await pixarRes.json()) as { pack: any; crowdStats: any };
    assert.equal(pixarJson.pack.id, 'pixar-movies');
    assert.equal(pixarJson.pack.items.length, 18);
    const firstPixarId = pixarJson.pack.items[0].id as string;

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
    assert.match(ogSvg, /Barlow Condensed/);
    assert.match(ogSvg, /Plus Jakarta Sans/);
    assert.doesNotMatch(ogSvg, /Bricolage Grotesque|DM Sans/);
    assert.match(ogSvg, /#C9241D/);

    const ogPngRes = await fetch(`${srv.baseUrl}/api/og/default.png`);
    assert.equal(ogPngRes.status, 200);
    assert.equal(ogPngRes.headers.get('content-type'), 'image/png');
  } finally {
    await srv.close();
  }
});

test('Next Round rematch with pack switching persists nextRoomCode for squad & host-only Showtime sync works', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'PartyHost');
    const otherUser = await signInLocalDev(srv.baseUrl, 'discord', 'Bystander');

    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Round 1 Fast Food', packId: 'fast-food-chains', items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = created.room.code as string;
    const guest = await joinAsGuest(srv.baseUrl, code, 'Maya');

    // Showtime is blocked pre-reveal (409)
    const earlyShowtime = await fetch(`${srv.baseUrl}/api/rooms/${code}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ stage: 0 }),
    });
    assert.equal(earlyShowtime.status, 409);

    // Reveal room
    await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });

    // Non-host cannot control Showtime (403); invalid stage rejected (400)
    const guestShowtime = await fetch(`${srv.baseUrl}/api/rooms/${code}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: guest.cookie },
      body: JSON.stringify({ stage: 1 }),
    });
    assert.equal(guestShowtime.status, 403);

    const invalidShowtime = await fetch(`${srv.baseUrl}/api/rooms/${code}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ stage: 9 }),
    });
    assert.equal(invalidShowtime.status, 400);

    // Host sets Showtime stage 2 -> polling guest sees showtimeStage === 2; host clears -> null
    const setShowtime = await fetch(`${srv.baseUrl}/api/rooms/${code}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ stage: 2 }),
    });
    assert.equal(setShowtime.status, 200);
    assert.equal(((await setShowtime.json()) as { room: any }).room.showtimeStage, 2);

    const guestPollShowtime = (
      await (await fetch(`${srv.baseUrl}/api/rooms/${code}`, { headers: { Cookie: guest.cookie } })).json()
    ).room;
    assert.equal(guestPollShowtime.showtimeStage, 2);

    const clearShowtime = await fetch(`${srv.baseUrl}/api/rooms/${code}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ stage: null }),
    });
    assert.equal(clearShowtime.status, 200);
    assert.equal(((await clearShowtime.json()) as { room: any }).room.showtimeStage, null);

    // Non-host rematching does NOT overwrite sourceRoom.nextRoomCode (prevents squad hijacking)
    const nonHostRematch = await fetch(`${srv.baseUrl}/api/rooms/${code}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherUser.token}` },
      body: JSON.stringify({ packId: 'pizza-toppings' }),
    });
    assert.equal(nonHostRematch.status, 201);
    const sourceAfterNonHost = await srv.store.getRoom(code);
    assert.equal(sourceAfterNonHost?.nextRoomCode ?? null, null);

    // Host launches Round 2 with a new starter pack -> updates sourceRoom.nextRoomCode & nextRoomTitle
    const hostRematch = await fetch(`${srv.baseUrl}/api/rooms/${code}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ packId: 'pizza-toppings' }),
    });
    assert.equal(hostRematch.status, 201);
    const { room: round2 } = (await hostRematch.json()) as { room: any };
    assert.equal(round2.packId, 'pizza-toppings');
    assert.equal(round2.title, 'Pizza Toppings Showdown');
    assert.ok(round2.items.length >= 20);
    assert.equal(round2.clonedFromCode, code);

    // Guest polling old room sees live Round 2 banner metadata
    const guestPollRound2 = (
      await (await fetch(`${srv.baseUrl}/api/rooms/${code}`, { headers: { Cookie: guest.cookie } })).json()
    ).room;
    assert.equal(guestPollRound2.nextRoomCode, round2.code);
    assert.equal(guestPollRound2.nextRoomTitle, 'Pizza Toppings Showdown');
  } finally {
    await srv.close();
  }
});

test('GET /api/catalog/search-images and POST /api/catalog/resolve-images return structured meta', async () => {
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

    // resolve-images populates meta with imageFit + isEditorial and skips text-baked editorial cards
    const resolveRes = await fetch(`${srv.baseUrl}/api/catalog/resolve-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        queries: ['In-N-Out Burger', 'Spider-Man: Into the Spider-Verse'],
      }),
    });
    assert.equal(resolveRes.status, 200);
    const resolveJson = (await resolveRes.json()) as {
      images: Record<string, string | null>;
      meta?: Record<string, { imageFit?: string; isEditorial?: boolean }>;
    };
    assert.ok(resolveJson.images['In-N-Out Burger']?.startsWith('/art/packs/'));
    assert.equal(resolveJson.meta?.['In-N-Out Burger']?.isEditorial, false);
    assert.equal(resolveJson.images['Spider-Man: Into the Spider-Verse'], null);
    assert.equal(resolveJson.meta?.['Spider-Man: Into the Spider-Verse']?.isEditorial, true);
  } finally {
    await srv.close();
    if (prevDisable === undefined) delete process.env.DISABLE_WIKI_LOOKUP;
    else process.env.DISABLE_WIKI_LOOKUP = prevDisable;
  }
});

test('POST /api/rooms carries sanitized hostPlacements & hostPlacementOrder while keeping them blind', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'DraftHost');
    const { res, json } = await createRoom(
      srv.baseUrl,
      {
        title: 'Carried Picks Room',
        items: FOUR_ITEMS,
        hostPlacements: {
          'fast-food-chains-subway-27': 'F',
          'fast-food-chains-in-n-out-burger-1': 'S',
          'non-existent-item': 'A',
        },
        hostPlacementOrder: [
          'fast-food-chains-subway-27',
          'fast-food-chains-chick-fil-a-2',
          'fast-food-chains-in-n-out-burger-1',
          'fast-food-chains-subway-27',
          'non-existent-item',
        ],
      },
      { token: host.token }
    );
    assert.equal(res.status, 201);
    const code = json.room.code as string;
    assert.equal(json.room.viewer.lockedIn, false);
    assert.deepEqual(json.room.viewer.placements, {
      'fast-food-chains-subway-27': 'F',
      'fast-food-chains-in-n-out-burger-1': 'S',
    });
    assert.deepEqual(json.room.viewer.placementOrder, [
      'fast-food-chains-subway-27',
      'fast-food-chains-in-n-out-burger-1',
    ]);
    assert.equal(json.room.participants[0].placedCount, 2);
    assert.equal('placements' in json.room.participants[0], false);
    assert.equal('placementOrder' in json.room.participants[0], false);

    const guest = await joinAsGuest(srv.baseUrl, code, 'BlindGuest');
    const guestGet = await fetch(`${srv.baseUrl}/api/rooms/${code}`, {
      headers: { Cookie: guest.cookie },
    });
    assert.equal(guestGet.status, 200);
    const { room: guestView } = (await guestGet.json()) as { room: any };
    assert.deepEqual(guestView.viewer.placements, {});
    assert.equal(guestView.participants[0].placedCount, 2);
    assert.equal('placements' in guestView.participants[0], false);
    assert.equal('placementOrder' in guestView.participants[0], false);

    const { res: guestCreateRes, json: guestCreated } = await createRoom(srv.baseUrl, {
      title: 'Guest Carried Picks',
      hostDisplayName: 'GuestChef',
      items: [
        { id: 'item-alpha-1', name: 'Alpha' },
        { id: 'item-beta-2', name: 'Beta' },
        { id: 'item-gamma-3', name: 'Gamma' },
        { id: 'item-delta-4', name: 'Delta' },
      ],
      hostPlacements: {
        'item-alpha-1': 'A',
        'item-gamma-3': 'S',
      },
      hostPlacementOrder: ['item-gamma-3', 'item-alpha-1'],
    });
    assert.equal(guestCreateRes.status, 201);
    const guestHostCookie = extractCookiePair(guestCreateRes);
    assert.match(guestHostCookie, /^__session=/);
    const guestHostGet = await fetch(`${srv.baseUrl}/api/rooms/${guestCreated.room.code}`, {
      headers: { Cookie: guestHostCookie },
    });
    assert.equal(guestHostGet.status, 200);
    const { room: guestHostView } = (await guestHostGet.json()) as { room: any };
    assert.deepEqual(guestHostView.viewer.placements, {
      'item-alpha-1': 'A',
      'item-gamma-3': 'S',
    });
    assert.deepEqual(guestHostView.viewer.placementOrder, ['item-gamma-3', 'item-alpha-1']);
  } finally {
    await srv.close();
  }
});

test('Async Group-Chat Mode (Blind-Until-You-Vote): redacts latecomers until lock-in, supports ?peek=1 only pre-join, updates consensus & crowd stats', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'AsyncHost');
    const { res: createRes, json: created } = await createRoom(
      srv.baseUrl,
      {
        title: 'Group Chat Catch-Up',
        packId: 'fast-food-chains',
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(createRes.status, 201);
    assert.equal(created.room.allowLateJoin, true, 'allowLateJoin should default to true');
    const code = created.room.code as string;

    // Host and original player lock in & reveal
    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: { 'fast-food-chains-in-n-out-burger-1': 'S', 'fast-food-chains-subway-27': 'F' },
      }),
    });
    const p2 = await joinAsGuest(srv.baseUrl, code, 'EarlyFriend');
    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL', Cookie: p2.cookie },
      body: JSON.stringify({
        lockedIn: true,
        placements: { 'fast-food-chains-in-n-out-burger-1': 'S', 'fast-food-chains-subway-27': 'D' },
      }),
    });
    const revRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(revRes.status, 200);
    const { room: hostRevealed } = (await revRes.json()) as { room: any };
    assert.equal(hostRevealed.viewer.lateJoinBlind, false);
    assert.equal(hostRevealed.consensus.activeBallotCount, 2);

    // 1. Fresh latecomer GET without ?peek=1 is strictly blind-redacted (zero leaks!)
    const blindGet = await fetch(`${srv.baseUrl}/api/rooms/${code}`);
    assert.equal(blindGet.status, 200);
    const blindEtag = blindGet.headers.get('etag');
    const { room: blindView } = (await blindGet.json()) as { room: any };
    assert.equal(blindView.phase, 'revealed');
    assert.equal(blindView.viewer.lateJoinEligible, true);
    assert.equal(blindView.viewer.lateJoinBlind, true);
    assert.equal(blindView.consensus, null);
    assert.deepEqual(blindView.reactions, []);
    assert.equal(blindView.fanPoll, null);
    assert.equal(blindView.showtimeStage, null);
    for (const p of blindView.participants) {
      assert.equal('placements' in p, false, 'Late-join blind view must redact opponent placements');
      assert.equal('placementOrder' in p, false);
    }

    // 2. Unjoined spectator passing ?peek=1 sees full revealed consensus with a distinct ETag
    const peekGet = await fetch(`${srv.baseUrl}/api/rooms/${code}?peek=1`);
    assert.equal(peekGet.status, 200);
    assert.notEqual(peekGet.headers.get('etag'), blindEtag);
    const { room: peekView } = (await peekGet.json()) as { room: any };
    assert.equal(peekView.viewer.lateJoinEligible, true);
    assert.equal(peekView.viewer.lateJoinBlind, false);
    assert.equal(peekView.consensus.activeBallotCount, 2);

    // 3. Latecomer joins revealed room -> remains strictly blind even if attempting ?peek=1!
    const lateUser = await signInLocalDev(srv.baseUrl, 'discord', 'LateFriend');
    const lateJoinRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lateUser.token}` },
      body: JSON.stringify({ displayName: 'LateFriend' }),
    });
    assert.equal(lateJoinRes.status, 200);
    const { room: joinedBlind } = (await lateJoinRes.json()) as { room: any };
    assert.equal(joinedBlind.viewer.lateJoinBlind, true);
    assert.equal(joinedBlind.consensus, null);

    const cheatPeek = await fetch(`${srv.baseUrl}/api/rooms/${code}?peek=1`, {
      headers: { Authorization: `Bearer ${lateUser.token}` },
    });
    const { room: cheatView } = (await cheatPeek.json()) as { room: any };
    assert.equal(cheatView.viewer.lateJoinBlind, true, 'Joined unlocked latecomer cannot bypass blind mode via ?peek=1');
    assert.equal(cheatView.consensus, null);

    // 4. Latecomer saves draft ballot via PUT /ballot -> stays blind, AND draft is hidden from host!
    const lateDraftRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lateUser.token}` },
      body: JSON.stringify({
        placements: { 'fast-food-chains-in-n-out-burger-1': 'F', 'fast-food-chains-subway-27': 'S' },
      }),
    });
    assert.equal(lateDraftRes.status, 200);
    const { room: lateDraftView } = (await lateDraftRes.json()) as { room: any };
    assert.equal(lateDraftView.viewer.lateJoinBlind, true);
    assert.equal(lateDraftView.viewer.placements['fast-food-chains-in-n-out-burger-1'], 'F');

    const hostDuringLateDraft = (
      await (await fetch(`${srv.baseUrl}/api/rooms/${code}`, { headers: { Authorization: `Bearer ${host.token}` } })).json()
    ).room;
    assert.equal(hostDuringLateDraft.consensus.activeBallotCount, 2);
    const lateSeatInHostView = hostDuringLateDraft.participants.find((p: any) => p.displayName === 'LateFriend');
    assert.equal('placements' in lateSeatInHostView, false, 'Unlocked latecomer drafts must stay hidden from revealed players');

    // Latecomer cannot post chirps or fan-votes before locking in
    const prematureChirp = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lateUser.token}` },
      body: JSON.stringify({ kind: 'CRIMINAL' }),
    });
    assert.equal(prematureChirp.status, 409);

    // 5. Latecomer locks in -> unlocks full consensus INCLUDING their ballot + incremental crowd stats!
    const lateLockRes = await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lateUser.token}` },
      body: JSON.stringify({ lockedIn: true }),
    });
    assert.equal(lateLockRes.status, 200);
    const { room: unlocked } = (await lateLockRes.json()) as { room: any };
    assert.equal(unlocked.viewer.lateJoinBlind, false);
    assert.equal(unlocked.viewer.lateJoinEligible, false);
    assert.equal(unlocked.viewer.lockedIn, true);
    assert.equal(unlocked.consensus.activeBallotCount, 3);
    assert.equal(unlocked.consensus.itemsById['fast-food-chains-in-n-out-burger-1'].voteCount, 3);

    const statsAfterLate = await srv.store.getPackCrowdStats('fast-food-chains');
    assert.equal(statsAfterLate?.roomsCompleted, 1, 'Late-join lock-in must not double-count roomsCompleted');
    assert.equal(statsAfterLate?.items['fast-food-chains-in-n-out-burger-1']?.voteCount, 3);

    // 6. Locking lobby blocks further latecomers with 403 LOBBY_LOCKED
    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock-lobby`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ locked: true }),
    });
    const blockedLate = await fetch(`${srv.baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ displayName: 'LockedOut' }),
    });
    assert.equal(blockedLate.status, 403);
    assert.equal(((await blockedLate.json()) as any).error.code, 'LOBBY_LOCKED');
  } finally {
    await srv.close();
  }
});

test('Targeted Live Chirps populate targetParticipantName and enforce 2-second per-viewer CHIRP_COOLDOWN (429)', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'ChirpHost');
    const friend = await signInLocalDev(srv.baseUrl, 'discord', 'ChirpFriend');
    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Chirp Arena', items: FOUR_ITEMS },
      { token: host.token }
    );
    const code = created.room.code as string;
    const hostSeatId = created.room.viewer.participantId as string;

    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'F' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });

    // Friend fires targeted chirp at host -> targetParticipantName populated
    const chirp1 = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friend.token}` },
      body: JSON.stringify({
        kind: 'CRIMINAL',
        targetParticipantId: hostSeatId,
        targetItemId: FOUR_ITEMS[0]!.id,
      }),
    });
    assert.equal(chirp1.status, 201);
    const { room: after1 } = (await chirp1.json()) as { room: any };
    assert.equal(after1.reactions.length, 1);
    assert.equal(after1.reactions[0].targetParticipantId, hostSeatId);
    assert.equal(after1.reactions[0].targetParticipantName, 'ChirpHost');

    // Immediate second chirp from same viewer hits 429 CHIRP_COOLDOWN with retryAfterMs
    const chirp2 = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friend.token}` },
      body: JSON.stringify({ kind: 'RIGGED' }),
    });
    assert.equal(chirp2.status, 429);
    const err2 = (await chirp2.json()) as any;
    assert.equal(err2.error.code, 'CHIRP_COOLDOWN');
    assert.ok(typeof err2.retryAfterMs === 'number' && err2.retryAfterMs > 0);
    assert.ok(chirp2.headers.get('retry-after'));

    // Different viewer (host) can chirp immediately without being blocked
    const hostChirp = await fetch(`${srv.baseUrl}/api/rooms/${code}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ kind: 'BASED' }),
    });
    assert.equal(hostChirp.status, 201);
  } finally {
    await srv.close();
  }
});

test('POST /api/rooms/:code/report deduplicates per reporter and auto-delists public rooms at 3 reports', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'PublicHost');
    const r1 = await signInLocalDev(srv.baseUrl, 'google', 'ReporterOne');
    const r2 = await signInLocalDev(srv.baseUrl, 'discord', 'ReporterTwo');
    const r3 = await signInLocalDev(srv.baseUrl, 'google', 'ReporterThree');

    const { json: created } = await createRoom(
      srv.baseUrl,
      {
        title: 'Public Starter Pack Room',
        packId: 'fast-food-chains',
        isPublic: true,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    const code = created.room.code as string;

    await fetch(`${srv.baseUrl}/api/rooms/${code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [FOUR_ITEMS[0]!.id]: 'S' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });

    // Appears in public discovery & sitemap before reporting
    const pubBefore = (await (await fetch(`${srv.baseUrl}/api/rooms/public`)).json()) as { rooms: any[] };
    assert.ok(pubBefore.rooms.some((r) => r.code === code));
    const sitemapBefore = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
    assert.ok(sitemapBefore.includes(`/r/${code}`));

    // Report #1 + duplicate Report #1 (deduplicated)
    const rep1 = await fetch(`${srv.baseUrl}/api/rooms/${code}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r1.token}` },
      body: JSON.stringify({ reason: 'Spam title' }),
    });
    assert.equal(rep1.status, 200);
    assert.deepEqual(await rep1.json(), { reported: true, reportCount: 1, delisted: false });

    const rep1Dup = await fetch(`${srv.baseUrl}/api/rooms/${code}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r1.token}` },
      body: JSON.stringify({ reason: 'Spam title again' }),
    });
    assert.equal(rep1Dup.status, 200);
    assert.deepEqual(await rep1Dup.json(), { reported: false, reportCount: 1, delisted: false });

    // Internal moderation fields are NEVER leaked on GET /api/rooms/:code
    const roomCheckText = await (
      await fetch(`${srv.baseUrl}/api/rooms/${code}`, { headers: { Authorization: `Bearer ${host.token}` } })
    ).text();
    assert.equal(roomCheckText.includes('reportedByHashes'), false);
    assert.equal(roomCheckText.includes('reportCount'), false);

    // Report #2 -> not delisted yet
    const rep2 = await fetch(`${srv.baseUrl}/api/rooms/${code}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r2.token}` },
      body: JSON.stringify({ reason: 'Off-topic' }),
    });
    assert.deepEqual(await rep2.json(), { reported: true, reportCount: 2, delisted: false });

    // Report #3 -> auto-delisted & removed from /api/rooms/public, sitemap.xml, and SSR indexing!
    const rep3 = await fetch(`${srv.baseUrl}/api/rooms/${code}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r3.token}` },
      body: JSON.stringify({ reason: 'Abusive' }),
    });
    assert.deepEqual(await rep3.json(), { reported: true, reportCount: 3, delisted: true });

    const pubAfter = (await (await fetch(`${srv.baseUrl}/api/rooms/public`)).json()) as { rooms: any[] };
    assert.equal(pubAfter.rooms.some((r) => r.code === code), false);
    const sitemapAfter = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
    assert.equal(sitemapAfter.includes(`/r/${code}`), false);
    const ssrAfter = await (await fetch(`${srv.baseUrl}/r/${code}`)).text();
    assert.match(ssrAfter, /content="noindex, nofollow"/);
  } finally {
    await srv.close();
  }
});

test('Flexible 3–8 custom tiers, PASS bucket exclusion from crowd stats, and custom-tier OG rendering', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'TierArchitect');

    // Reject <3 or >8 tiers
    const tooFew = await createRoom(
      srv.baseUrl,
      {
        title: 'Two Tiers Invalid',
        tiers: [DEFAULT_TIER_CONFIGS[0]!, DEFAULT_TIER_CONFIGS[5]!],
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(tooFew.res.status, 400);

    // 8-tier custom board [SP, S, A, B, C, D, E, F] succeeds
    const eightTiers = [
      OPTIONAL_TIER_PRESETS.SP,
      ...DEFAULT_TIER_CONFIGS.slice(0, 5),
      OPTIONAL_TIER_PRESETS.E,
      DEFAULT_TIER_CONFIGS[5]!,
    ];
    const { res: res8, json: json8 } = await createRoom(
      srv.baseUrl,
      {
        title: '8-Tier Arcade Board',
        packId: 'fast-food-chains',
        tiers: eightTiers,
        items: FOUR_ITEMS,
      },
      { token: host.token }
    );
    assert.equal(res8.status, 201);
    assert.equal(json8.room.tiers.length, 8);
    assert.equal(json8.room.tiers[0].key, 'SP');
    assert.equal(json8.room.tiers[6].key, 'E');
    const code8 = json8.room.code as string;

    // All-PASS ballot saves via PUT /ballot but cannot lock in (400 EMPTY_BALLOT)
    const allPassSave = await fetch(`${srv.baseUrl}/api/rooms/${code8}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        placements: {
          [FOUR_ITEMS[0]!.id]: PASS_TIER_KEY,
          [FOUR_ITEMS[1]!.id]: PASS_TIER_KEY,
        },
      }),
    });
    assert.equal(allPassSave.status, 200);
    const allPassRoom = ((await allPassSave.json()) as { room: any }).room;
    assert.equal(allPassRoom.participants[0].placedCount, 0);
    assert.equal(allPassRoom.participants[0].passedCount, 2);

    const allPassLock = await fetch(`${srv.baseUrl}/api/rooms/${code8}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true }),
    });
    assert.equal(allPassLock.status, 400);

    // Host scores item 0 as SP, item 1 as E, and passes item 3 -> locks & reveals
    const lock8 = await fetch(`${srv.baseUrl}/api/rooms/${code8}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          [FOUR_ITEMS[0]!.id]: 'SP',
          [FOUR_ITEMS[1]!.id]: 'E',
          [FOUR_ITEMS[3]!.id]: PASS_TIER_KEY,
        },
      }),
    });
    assert.equal(lock8.status, 200);
    const rev8 = await fetch(`${srv.baseUrl}/api/rooms/${code8}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(rev8.status, 200);
    const rev8Room = ((await rev8.json()) as { room: any }).room;
    assert.equal(rev8Room.consensus.itemsById[FOUR_ITEMS[0]!.id].consensusTier, 'SP');
    assert.equal(rev8Room.consensus.itemsById[FOUR_ITEMS[1]!.id].consensusTier, 'E');
    assert.equal(rev8Room.consensus.itemsById[FOUR_ITEMS[3]!.id].voteCount, 0);
    assert.equal(rev8Room.consensus.itemsById[FOUR_ITEMS[3]!.id].passCount, 1);

    // PASS vote MUST NOT enter pack_stats
    const packStats = await srv.store.getPackCrowdStats('fast-food-chains');
    assert.equal(packStats?.items[FOUR_ITEMS[0]!.id]?.voteCount, 1);
    assert.equal(packStats?.items[FOUR_ITEMS[3]!.id], undefined);

    // OG SVG & PNG render cleanly for 8-tier board, and Showtime supports stage 7..8 on 8-tier rooms
    const ogPng8 = await fetch(`${srv.baseUrl}/api/og/room/${code8}.png`);
    assert.equal(ogPng8.status, 200);
    assert.equal(ogPng8.headers.get('content-type'), 'image/png');

    const showtime8 = await fetch(`${srv.baseUrl}/api/rooms/${code8}/showtime`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ stage: 8 }),
    });
    assert.equal(showtime8.status, 200);
    assert.equal(((await showtime8.json()) as { room: any }).room.showtimeStage, 8);

    // 3-tier custom board [S, B, F] sanitizes out non-configured tier 'A'
    const threeTiers = [DEFAULT_TIER_CONFIGS[0]!, DEFAULT_TIER_CONFIGS[2]!, DEFAULT_TIER_CONFIGS[5]!];
    const { res: res3, json: json3 } = await createRoom(
      srv.baseUrl,
      { title: '3-Tier Quick Board', tiers: threeTiers, items: FOUR_ITEMS },
      { token: host.token }
    );
    assert.equal(res3.status, 201);
    const code3 = json3.room.code as string;
    const put3 = await fetch(`${srv.baseUrl}/api/rooms/${code3}/ballot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        placements: {
          [FOUR_ITEMS[0]!.id]: 'S',
          [FOUR_ITEMS[1]!.id]: 'A', // not in 3-tier config -> sanitized out
          [FOUR_ITEMS[2]!.id]: PASS_TIER_KEY,
        },
      }),
    });
    assert.equal(put3.status, 200);
    const room3 = ((await put3.json()) as { room: any }).room;
    assert.deepEqual(room3.viewer.placements, {
      [FOUR_ITEMS[0]!.id]: 'S',
      [FOUR_ITEMS[2]!.id]: PASS_TIER_KEY,
    });

    // Solo scoring excludes PASS from pack_stats & contrarian score
    const soloRes = await fetch(`${srv.baseUrl}/api/solo/pizza-toppings/score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        placements: {
          'pizza-toppings-pepperoni-1': 'S',
          'pizza-toppings-anchovies-25': PASS_TIER_KEY,
        },
        recordVote: true,
      }),
    });
    assert.equal(soloRes.status, 200);
    const soloJson = (await soloRes.json()) as any;
    assert.equal(soloJson.comparison.placedCount, 1);
    assert.equal(soloJson.comparison.passedCount, 1);
    const pizzaStats = await srv.store.getPackCrowdStats('pizza-toppings');
    assert.equal(pizzaStats?.items['pizza-toppings-pepperoni-1']?.voteCount, 1);
    assert.equal(pizzaStats?.items['pizza-toppings-anchovies-25'], undefined);
  } finally {
    await srv.close();
  }
});

test('Quick Brawl (12-Item) stratified mode works on create and rematch', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'QuickHost');
    const ff = getStarterPack('fast-food-chains')!;

    // 1. Passing full 28-item pack + quickBrawl: true stratifies down to 12 balanced items
    const { res, json } = await createRoom(
      srv.baseUrl,
      {
        title: 'Quick Fast Food Brawl',
        packId: ff.id,
        quickBrawl: true,
        items: ff.items.map((it) => ({ id: it.id, name: it.name })),
      },
      { token: host.token }
    );
    assert.equal(res.status, 201);
    assert.equal(json.room.quickBrawl, true);
    assert.equal(json.room.items.length, 12);

    // 2. Omitting items entirely with valid packId + quickBrawl: true also populates 12 items
    const { res: res2, json: json2 } = await createRoom(
      srv.baseUrl,
      {
        title: 'Quick Pizza Brawl',
        packId: 'pizza-toppings',
        quickBrawl: true,
      },
      { token: host.token }
    );
    assert.equal(res2.status, 201);
    assert.equal(json2.room.items.length, 12);
    assert.equal(json2.room.quickBrawl, true);

    // 3. Rematch with quickBrawl: true draws a fresh 12-item stratified board
    const rematchRes = await fetch(`${srv.baseUrl}/api/rooms/${json.room.code}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ packId: 'all-time-movies', quickBrawl: true }),
    });
    assert.equal(rematchRes.status, 201);
    const { room: rematchRoom } = (await rematchRes.json()) as { room: any };
    assert.equal(rematchRoom.packId, 'all-time-movies');
    assert.equal(rematchRoom.quickBrawl, true);
    assert.equal(rematchRoom.items.length, 12);
  } finally {
    await srv.close();
  }
});

test('Blind lock-in prop bets (Psychic badge) stay confidential pre-reveal and Multi-Round Series carries Night MVP standings', async () => {
  const srv = await startTestServer();
  try {
    const host = await signInLocalDev(srv.baseUrl, 'google', 'MayaHost');
    const jordan = await signInLocalDev(srv.baseUrl, 'discord', 'JordanHater');
    const sam = await signInLocalDev(srv.baseUrl, 'google', 'SamFriend');

    const { json: created } = await createRoom(
      srv.baseUrl,
      { title: 'Series Round 1', packId: 'fast-food-chains', items: FOUR_ITEMS },
      { token: host.token }
    );
    const code1 = created.room.code as string;
    assert.equal(created.room.seriesRound, 1);

    const jordanJoin = await fetch(`${srv.baseUrl}/api/rooms/${code1}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jordan.token}` },
      body: JSON.stringify({ displayName: 'Jordan' }),
    });
    const jordanSeatId = ((await jordanJoin.json()) as { room: any }).room.viewer.participantId as string;

    const samJoin = await fetch(`${srv.baseUrl}/api/rooms/${code1}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sam.token}` },
      body: JSON.stringify({ displayName: 'Sam' }),
    });
    assert.equal(samJoin.status, 200);

    // Prop bet rejected BEFORE locking in (409 LOCK_REQUIRED)
    const earlyPred = await fetch(`${srv.baseUrl}/api/rooms/${code1}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ haterParticipantId: jordanSeatId, polarizingItemId: FOUR_ITEMS[0]!.id }),
    });
    assert.equal(earlyPred.status, 409);
    assert.equal(((await earlyPred.json()) as any).error.code, 'LOCK_REQUIRED');

    // All 3 players lock in: Jordan is Biggest Hater and FOUR_ITEMS[0] is Most Polarizing (S/S/F)
    await fetch(`${srv.baseUrl}/api/rooms/${code1}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          [FOUR_ITEMS[0]!.id]: 'S',
          [FOUR_ITEMS[1]!.id]: 'S',
          [FOUR_ITEMS[2]!.id]: 'A',
          [FOUR_ITEMS[3]!.id]: 'B',
        },
      }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code1}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sam.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          [FOUR_ITEMS[0]!.id]: 'S',
          [FOUR_ITEMS[1]!.id]: 'S',
          [FOUR_ITEMS[2]!.id]: 'B',
          [FOUR_ITEMS[3]!.id]: 'C',
        },
      }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${code1}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jordan.token}` },
      body: JSON.stringify({
        lockedIn: true,
        placements: {
          [FOUR_ITEMS[0]!.id]: 'F',
          [FOUR_ITEMS[1]!.id]: 'S',
          [FOUR_ITEMS[2]!.id]: 'F',
          [FOUR_ITEMS[3]!.id]: 'F',
        },
      }),
    });

    // Locked-in host submits blind prop bet calling Jordan + FOUR_ITEMS[0]
    const predRes = await fetch(`${srv.baseUrl}/api/rooms/${code1}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({
        haterParticipantId: jordanSeatId,
        polarizingItemId: FOUR_ITEMS[0]!.id,
      }),
    });
    assert.equal(predRes.status, 200);
    const predRoom = ((await predRes.json()) as { room: any }).room;
    assert.equal(predRoom.viewer.prediction?.haterParticipantId, jordanSeatId);
    assert.equal(predRoom.viewer.prediction?.polarizingItemId, FOUR_ITEMS[0]!.id);
    assert.equal('predictions' in predRoom, false, 'Raw predictions map must never be exposed');

    // Another player polling pre-reveal MUST NOT see host's prop bet
    const samPollRes = await fetch(`${srv.baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${sam.token}` },
    });
    const samPollText = await samPollRes.text();
    const samPollRoom = (JSON.parse(samPollText) as { room: any }).room;
    assert.equal(samPollRoom.viewer.prediction, null);
    assert.equal('predictions' in samPollRoom, false);

    // Reveal Round 1 -> Host crowned 2-hit Psychic!
    const rev1Res = await fetch(`${srv.baseUrl}/api/rooms/${code1}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(rev1Res.status, 200);
    const rev1 = ((await rev1Res.json()) as { room: any }).room;
    assert.equal(rev1.consensus.psychicWinners.length, 1);
    assert.equal(rev1.consensus.psychicWinners[0].displayName, 'MayaHost');
    assert.equal(rev1.consensus.psychicWinners[0].hits, 2);
    assert.equal(rev1.consensus.psychicWinners[0].haterHit, true);
    assert.equal(rev1.consensus.psychicWinners[0].polarizingHit, true);

    // Prop bets closed post-reveal (409)
    const latePred = await fetch(`${srv.baseUrl}/api/rooms/${code1}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sam.token}` },
      body: JSON.stringify({ haterParticipantId: jordanSeatId }),
    });
    assert.equal(latePred.status, 409);

    // Non-host rematch starts fresh at Round 1 with no hijacked series standings
    const nonHostRematch = await fetch(`${srv.baseUrl}/api/rooms/${code1}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sam.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(nonHostRematch.status, 201);
    const nonHostR2 = ((await nonHostRematch.json()) as { room: any }).room;
    assert.equal(nonHostR2.seriesRound, 1);
    assert.equal(nonHostR2.seriesStandings, undefined);

    // Host launches Round 2 -> seriesRound === 2 & seriesStandings carries Round 1 Night MVP totals without PII!
    const hostRematchRes = await fetch(`${srv.baseUrl}/api/rooms/${code1}/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ packId: 'pizza-toppings', quickBrawl: true }),
    });
    assert.equal(hostRematchRes.status, 201);
    const r2Text = await hostRematchRes.text();
    assert.equal(r2Text.includes('seriesStandingKeys'), false, 'Internal series keys must never leak');
    assert.equal(r2Text.includes(host.uid), false);
    const { room: r2 } = JSON.parse(r2Text) as { room: any };
    assert.equal(r2.seriesRound, 2);
    assert.equal(r2.items.length, 12);
    assert.ok(Array.isArray(r2.seriesStandings) && r2.seriesStandings.length === 3);
    const mayaStanding = r2.seriesStandings.find((s: any) => s.displayName === 'MayaHost');
    const jordanStanding = r2.seriesStandings.find((s: any) => s.displayName === 'Jordan');
    assert.equal(mayaStanding.roundsPlayed, 1);
    assert.equal(mayaStanding.psychics, 1);
    assert.ok(mayaStanding.awardsWon >= 2);
    assert.equal(jordanStanding.haterCount, 1);
    assert.equal(jordanStanding.hotTakes, 1);

    // Complete & reveal Round 2 -> live seriesStandings updates to roundsPlayed: 2!
    await fetch(`${srv.baseUrl}/api/rooms/${r2.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [r2.items[0].id]: 'S', [r2.items[1].id]: 'A', [r2.items[2].id]: 'B' } }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${r2.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jordan.token}` },
      body: JSON.stringify({ displayName: 'Jordan' }),
    });
    await fetch(`${srv.baseUrl}/api/rooms/${r2.code}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jordan.token}` },
      body: JSON.stringify({ lockedIn: true, placements: { [r2.items[0].id]: 'F', [r2.items[1].id]: 'F', [r2.items[2].id]: 'F' } }),
    });
    const rev2 = (
      await (
        await fetch(`${srv.baseUrl}/api/rooms/${r2.code}/reveal`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${host.token}` },
        })
      ).json()
    ).room;
    const jordanR2 = rev2.seriesStandings.find((s: any) => s.displayName === 'Jordan');
    assert.equal(jordanR2.roundsPlayed, 2);
    assert.equal(jordanR2.haterCount, 2);
  } finally {
    await srv.close();
  }
});

test('Milestone 3: 42-pack zero profanity false positives, /tier-list/:slug & /solo/:slug SSR ItemList + noscript, sitemap, and real HTTP 404', async () => {
  // Zero profanity filter false positives across all 42 packs and all 850 contender names
  assert.equal(STARTER_PACKS.length, 42);
  for (const pack of STARTER_PACKS) {
    assert.equal(
      containsDisallowedLanguage(pack.title),
      false,
      `Pack title "${pack.title}" tripped profanity filter`
    );
    assert.equal(
      containsDisallowedLanguage(pack.tagline),
      false,
      `Pack tagline "${pack.tagline}" tripped profanity filter`
    );
    for (const item of pack.items) {
      assert.equal(
        containsDisallowedLanguage(item.name),
        false,
        `Item "${item.name}" in pack "${pack.id}" tripped profanity filter`
      );
    }
  }

  const srv = await startTestServer();
  try {
    // Curated pack landing page on /tier-list/:slug returns 200 with ItemList JSON-LD + <noscript class="ssr-seo-preview"> outside #root
    const tlRes = await fetch(`${srv.baseUrl}/tier-list/shonen-anime-icons`);
    assert.equal(tlRes.status, 200);
    const tlHtml = await tlRes.text();
    assert.match(tlHtml, /"@type":"ItemList"/);
    assert.match(tlHtml, /Fullmetal Alchemist: Brotherhood/);
    assert.match(tlHtml, /<noscript class="ssr-seo-preview">/);
    assert.match(
      tlHtml,
      /<div id="root">[^<]*<\/div>\s*<noscript class="ssr-seo-preview">/,
      'SEO noscript preview must stay strictly outside #root'
    );

    // /solo/:slug also emits ItemList JSON-LD + <noscript class="ssr-seo-preview">
    const soloRes = await fetch(`${srv.baseUrl}/solo/animals-you-could-beat`);
    assert.equal(soloRes.status, 200);
    const soloHtml = await soloRes.text();
    assert.match(soloHtml, /"@type":"ItemList"/);
    assert.match(soloHtml, /Canada Goose/);
    assert.match(soloHtml, /<noscript class="ssr-seo-preview">/);

    // /solo/custom is a first-class SPA route and must return HTTP 200 (noindex)
    const customSolo = await fetch(`${srv.baseUrl}/solo/custom`);
    assert.equal(customSolo.status, 200);
    const customSoloHtml = await customSolo.text();
    assert.match(customSoloHtml, /Custom Solo Board \| Tier Brawl/);
    assert.match(customSoloHtml, /content="noindex, nofollow"/);

    // Unknown /solo/:badSlug and /tier-list/:badSlug return real HTTP 404 with no-store
    const badSolo = await fetch(`${srv.baseUrl}/solo/totally-nonexistent-pack-xyz`);
    assert.equal(badSolo.status, 404);
    assert.equal(badSolo.headers.get('cache-control'), 'no-store');

    const badTl = await fetch(`${srv.baseUrl}/tier-list/totally-nonexistent-template-xyz`);
    assert.equal(badTl.status, 404);
    assert.equal(badTl.headers.get('cache-control'), 'no-store');

    // Sitemap includes /templates plus /solo/:slug and /tier-list/:slug for all 12 new Milestone 3 packs
    const sitemapRes = await fetch(`${srv.baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemap = await sitemapRes.text();
    assert.match(sitemap, /\/templates</);
    assert.match(sitemap, /\/solo\/shonen-anime-icons</);
    assert.match(sitemap, /\/tier-list\/shonen-anime-icons</);
    assert.match(sitemap, /\/tier-list\/animals-you-could-beat</);
    assert.match(sitemap, /\/tier-list\/board-and-party-games</);
  } finally {
    await srv.close();
  }
});

test('Milestone 3: Moderated Community Templates CRUD, SSR /tier-list/:slug, sitemap, and >=3 report auto-delist', async () => {
  const srv = await startTestServer();
  try {
    const creator = await signInLocalDev(srv.baseUrl, 'google', 'TemplateCreator');
    const reporterA = await signInLocalDev(srv.baseUrl, 'google', 'ReporterAlpha');
    const reporterB = await signInLocalDev(srv.baseUrl, 'google', 'ReporterBravo');
    const reporterC = await signInLocalDev(srv.baseUrl, 'discord', 'ReporterCharlie');

    // Unauthenticated publish rejected with 401
    const unauth = await fetch(`${srv.baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({
        title: 'Best Indie Coffee Roasters',
        category: 'Food & Drink',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(unauth.status, 401);

    // Profanity & disallowed SVG image blocked at publish time
    const badProfanity = await fetch(`${srv.baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creator.token}` },
      body: JSON.stringify({
        title: 'Worst fuckboy excuses',
        category: 'Group Chat Chaos',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(badProfanity.status, 400);

    const badImg = await fetch(`${srv.baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creator.token}` },
      body: JSON.stringify({
        title: 'Clean Board With Bad Image',
        category: 'Custom',
        items: [
          { name: 'One', imageUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
          { name: 'Two' },
          { name: 'Three' },
          { name: 'Four' },
        ],
      }),
    });
    assert.equal(badImg.status, 400);

    // Valid publish succeeds with clean public payload (zero internal ownerUid / report hashes)
    const pubRes = await fetch(`${srv.baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creator.token}` },
      body: JSON.stringify({
        title: 'Best Studio Anime Openings',
        description: 'Zero skips allowed',
        category: 'Movies & TV',
        items: [
          { name: 'Cruel Angel Thesis', imageUrl: TINY_PNG },
          { name: 'Unravel' },
          { name: 'Again' },
          { name: 'Kick Back' },
        ],
      }),
    });
    assert.equal(pubRes.status, 201);
    const pubText = await pubRes.text();
    assert.equal(pubText.includes(creator.uid), false, 'ownerUid must never leak');
    assert.equal(pubText.includes('reportedByHashes'), false);
    const { template } = JSON.parse(pubText) as { template: any };
    assert.match(template.slug, /^best-studio-anime-openings/);
    assert.equal(template.creatorDisplayName, 'TemplateCreator');
    assert.equal(template.items.length, 4);

    // List, filter, get-by-slug, SSR /tier-list/:slug, and sitemap include the published template
    const listRes = await fetch(
      `${srv.baseUrl}/api/templates?category=${encodeURIComponent('Movies & TV')}&q=unravel`
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { templates: any[] };
    assert.equal(listJson.templates.length, 1);
    assert.equal(listJson.templates[0].slug, template.slug);

    const getRes = await fetch(`${srv.baseUrl}/api/templates/${template.slug}`);
    assert.equal(getRes.status, 200);

    const ssrRes = await fetch(`${srv.baseUrl}/tier-list/${template.slug}`);
    assert.equal(ssrRes.status, 200);
    const ssrHtml = await ssrRes.text();
    assert.match(ssrHtml, /Best Studio Anime Openings/);
    assert.match(ssrHtml, /"@type":"ItemList"/);
    assert.match(ssrHtml, /Cruel Angel Thesis/);
    assert.match(ssrHtml, /<noscript class="ssr-seo-preview">/);

    const sitemapBefore = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
    assert.equal(sitemapBefore.includes(`/tier-list/${template.slug}`), true);

    // Report deduplication & auto-delist at >=3 unique reporters
    const rep1 = await fetch(`${srv.baseUrl}/api/templates/${template.slug}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reporterA.token}` },
      body: JSON.stringify({ reason: 'Spam test' }),
    });
    assert.equal(rep1.status, 200);
    assert.deepEqual(await rep1.json(), { reported: true, reportCount: 1, delisted: false });

    const rep1Dup = await fetch(`${srv.baseUrl}/api/templates/${template.slug}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reporterA.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(rep1Dup.status, 200);
    assert.deepEqual(await rep1Dup.json(), { reported: false, reportCount: 1, delisted: false });

    const rep2 = await fetch(`${srv.baseUrl}/api/templates/${template.slug}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reporterB.token}` },
      body: JSON.stringify({}),
    });
    assert.deepEqual(await rep2.json(), { reported: true, reportCount: 2, delisted: false });

    const rep3 = await fetch(`${srv.baseUrl}/api/templates/${template.slug}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reporterC.token}` },
      body: JSON.stringify({}),
    });
    assert.deepEqual(await rep3.json(), { reported: true, reportCount: 3, delisted: true });

    // Once delisted: API returns 404, SSR /tier-list/:slug returns real HTTP 404, sitemap drops it
    assert.equal((await fetch(`${srv.baseUrl}/api/templates/${template.slug}`)).status, 404);
    assert.equal((await fetch(`${srv.baseUrl}/tier-list/${template.slug}`)).status, 404);
    const sitemapAfter = await (await fetch(`${srv.baseUrl}/sitemap.xml`)).text();
    assert.equal(sitemapAfter.includes(`/tier-list/${template.slug}`), false);
  } finally {
    await srv.close();
  }
});

test('Milestone 3: Discord Activity strict iframe CSP scoping & /api/auth/discord/activity-token (local + prod unconfigured)', async () => {
  const srv = await startTestServer();
  try {
    // /discord-activity allows Discord framing ONLY and omits X-Frame-Options
    const actRes = await fetch(`${srv.baseUrl}/discord-activity`);
    assert.equal(actRes.status, 200);
    assert.equal(actRes.headers.get('x-frame-options'), null);
    assert.match(
      actRes.headers.get('content-security-policy') ?? '',
      /frame-ancestors 'self' https:\/\/discord\.com https:\/\/\*\.discordsays\.com/
    );
    assert.equal(actRes.headers.get('cache-control'), 'private, no-cache');

    // ALL other routes strictly keep X-Frame-Options: DENY & frame-ancestors 'none'
    for (const nonActivityPath of ['/', '/packs', '/templates', '/r/ABC234/overlay', '/api/health']) {
      const r = await fetch(`${srv.baseUrl}${nonActivityPath}`);
      assert.equal(
        r.headers.get('x-frame-options'),
        'DENY',
        `${nonActivityPath} must retain X-Frame-Options: DENY`
      );
      assert.match(
        r.headers.get('content-security-policy') ?? '',
        /frame-ancestors 'none'/,
        `${nonActivityPath} must retain frame-ancestors 'none'`
      );
    }

    // Local-dev activity-token exchange returns usable local customToken
    const exRes = await fetch(`${srv.baseUrl}/api/auth/discord/activity-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TIERBRAWL' },
      body: JSON.stringify({ code: 'discord-activity-oauth-code-12345' }),
    });
    assert.equal(exRes.status, 200);
    const exJson = (await exRes.json()) as {
      customToken?: string;
      displayName?: string;
      mode: string;
    };
    assert.equal(exJson.mode, 'local');
    assert.ok(exJson.customToken && exJson.customToken.length > 10);
    assert.ok(exJson.displayName && exJson.displayName.length > 0);

    const meRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${exJson.customToken}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { user: { uid: string; displayName: string } | null };
    assert.ok(meJson.user?.uid.startsWith('local-discord-'));
    assert.equal(meJson.user?.displayName, exJson.displayName);
  } finally {
    await srv.close();
  }

  // Production server without Discord OAuth credentials fails gracefully with 503
  const prodSrv = await startTestServer({
    isProd: true,
    authMode: 'firebase',
    discord: null,
  });
  try {
    const unconfRes = await fetch(`${prodSrv.baseUrl}/api/auth/discord/activity-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
        Host: 'tierbrawl.com',
      },
      body: JSON.stringify({ code: 'prod-code-12345' }),
    });
    assert.equal(unconfRes.status, 503);
    const unconfJson = (await unconfRes.json()) as { error: { code: string } };
    assert.equal(unconfJson.error.code, 'DISCORD_ACTIVITY_UNCONFIGURED');
  } finally {
    await prodSrv.close();
  }
});
