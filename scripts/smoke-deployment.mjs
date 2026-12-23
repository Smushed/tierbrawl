#!/usr/bin/env node
import assert from 'node:assert/strict';

const baseUrl = (process.argv[2] || '').replace(/\/+$/, '');
const healthOnly = process.argv.includes('--health-only');
if (!baseUrl) {
  console.error('Usage: node scripts/smoke-deployment.mjs <https://url> [--health-only]');
  process.exit(1);
}

async function check(label, fn) {
  process.stdout.write(`  [smoke] ${label}... `);
  await fn();
  console.log('OK');
}

async function main() {
  console.log(`Running deployment smoke checks against ${baseUrl}${healthOnly ? ' (health-only)' : ''}`);

  await check('GET /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.storageMode, 'firestore');
    assert.equal(json.authMode, 'firebase');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.doesNotMatch(csp, /googlesyndication|doubleclick/i);
  });

  if (healthOnly) {
    await check('Direct *.run.app origin guard redirects HTML and blocks API', async () => {
      const htmlRes = await fetch(`${baseUrl}/`, { redirect: 'manual' });
      assert.equal(htmlRes.status, 301);
      const apiRes = await fetch(`${baseUrl}/api/config`);
      assert.equal(apiRes.status, 403);
    });
    console.log('Direct Cloud Run health & origin-guard checks PASSED!');
    return;
  }

  await check('GET /api/config', async () => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.appName, 'Tier Brawl');
    assert.equal(json.authMode, 'firebase');
    assert.ok(json.firebase?.apiKey);
    assert.equal(json.providers?.google, true);
    assert.equal('emailPassword' in (json.providers ?? {}), false);
    assert.equal('adsense' in json, false);
  });

  await check('GET / (SSR SEO meta + JSON-LD + public CDN Cache-Control + zero AdSense)', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /public/);
    const html = await res.text();
    assert.match(html, /<title>Tier Brawl/i);
    assert.match(html, /og:image/);
    assert.match(html, /application\/ld\+json/);
    assert.doesNotMatch(html, /adsbygoogle|googlesyndication/i);
  });

  await check('GET /api/packs', async () => {
    const res = await fetch(`${baseUrl}/api/packs`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.packs.length >= 30);
    assert.ok(json.suggestions.length >= 16);
  });

  await check('GET /api/og/default.png, /api/og/pack/fast-food-chains.png & .svg', async () => {
    const p1 = await fetch(`${baseUrl}/api/og/default.png`);
    assert.equal(p1.status, 200);
    assert.equal(p1.headers.get('content-type'), 'image/png');
    const b1 = Buffer.from(await p1.arrayBuffer());
    assert.equal(b1.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const p2 = await fetch(`${baseUrl}/api/og/pack/fast-food-chains.png`);
    assert.equal(p2.status, 200);
    assert.equal(p2.headers.get('content-type'), 'image/png');
    const b2 = Buffer.from(await p2.arrayBuffer());
    assert.equal(b2.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const r1 = await fetch(`${baseUrl}/api/og/default.svg`);
    assert.equal(r1.status, 200);
    assert.match(r1.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(await r1.text(), /<svg/);

    const r2 = await fetch(`${baseUrl}/api/og/pack/fast-food-chains.svg`);
    assert.equal(r2.status, 200);
    assert.match(await r2.text(), /Fast Food Chains/);
  });

  await check('GET /robots.txt & /sitemap.xml', async () => {
    const robots = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.match(await robots.text(), /Sitemap:/);
    const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(await sitemap.text(), /<urlset/);
  });

  await check('Legacy /api/privacy endpoint is removed (404)', async () => {
    const res = await fetch(`${baseUrl}/api/privacy`);
    assert.equal(res.status, 404);
  });

  await check('POST /api/rooms enforces guest bulk-photo 401 gate without polluting Firestore', async () => {
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const res = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
      },
      body: JSON.stringify({
        title: 'Smoke Guard',
        items: Array.from({ length: 11 }, (_, i) => ({
          name: `Photo ${i + 1}`,
          imageUrl: tinyPng,
        })),
      }),
    });
    assert.equal(res.status, 401);
  });

  await check('Local dev auth endpoint & local.* bearer tokens are blocked in production', async () => {
    const localSigninRes = await fetch(`${baseUrl}/api/auth/local-signin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
      },
      body: JSON.stringify({ provider: 'google' }),
    });
    assert.equal(localSigninRes.status, 404);

    const forgedRes = await fetch(`${baseUrl}/api/me`, {
      headers: {
        Authorization: 'Bearer local.eyJ1aWQiOiJsb2NhbC1nb29nbGUtYXR0YWNrZXIifQ.ZmFrZQ',
      },
    });
    assert.equal(forgedRes.status, 401);
  });

  console.log('All deployment smoke checks PASSED!');
}

main().catch((err) => {
  console.error('\nSmoke check FAILED:', err);
  process.exit(1);
});
