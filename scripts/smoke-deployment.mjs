#!/usr/bin/env node
import assert from 'node:assert/strict';

const baseUrl = (process.argv[2] || '').replace(/\/+$/, '');
if (!baseUrl) {
  console.error('Usage: node scripts/smoke-deployment.mjs <https://url>');
  process.exit(1);
}

async function check(label, fn) {
  process.stdout.write(`  [smoke] ${label}... `);
  await fn();
  console.log('OK');
}

async function main() {
  console.log(`Running deployment smoke checks against ${baseUrl}`);

  await check('GET /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.storageMode, 'firestore');
    assert.equal(json.authMode, 'firebase');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
  });

  await check('GET /api/config', async () => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.appName, 'Tier Brawl');
    assert.equal(json.authMode, 'firebase');
    assert.ok(json.firebase?.apiKey);
  });

  await check('GET / (SSR SEO meta + JSON-LD)', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<title>Tier Brawl/i);
    assert.match(html, /og:image/);
    assert.match(html, /application\/ld\+json/);
  });

  await check('GET /api/packs', async () => {
    const res = await fetch(`${baseUrl}/api/packs`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.packs.length >= 12);
    assert.ok(json.suggestions.length >= 16);
  });

  await check('GET /api/og/default.svg & /api/og/pack/fast-food-chains.svg', async () => {
    const r1 = await fetch(`${baseUrl}/api/og/default.svg`);
    assert.equal(r1.status, 200);
    assert.match(r1.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(await r1.text(), /<svg/);

    const r2 = await fetch(`${baseUrl}/api/og/pack/fast-food-chains.svg`);
    assert.equal(r2.status, 200);
    assert.match(await r2.text(), /Fast Food Chains/);
  });

  await check('GET /ads.txt, /robots.txt, /sitemap.xml', async () => {
    const ads = await fetch(`${baseUrl}/ads.txt`);
    assert.equal(ads.status, 200);
    const robots = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.match(await robots.text(), /Sitemap:/);
    const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(await sitemap.text(), /<urlset/);
  });

  await check('GET /api/privacy with Sec-GPC: 1', async () => {
    const res = await fetch(`${baseUrl}/api/privacy`, {
      headers: { 'Sec-GPC': '1' },
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.doNotSell, true);
    assert.equal(json.commercialSaleEligible, false);
  });

  await check('POST /api/rooms rejects unauthenticated caller (401)', async () => {
    const res = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
      },
      body: JSON.stringify({
        title: 'Smoke Guard',
        items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      }),
    });
    assert.equal(res.status, 401);
  });

  console.log('All deployment smoke checks PASSED!');
}

main().catch((err) => {
  console.error('\nSmoke check FAILED:', err);
  process.exit(1);
});
