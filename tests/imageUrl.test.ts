import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_INLINE_IMAGE_BYTES,
  MAX_ROOM_INLINE_IMAGES,
  validateItemImageUrl,
  validateRoomImageBudget,
} from '../shared/imageUrl.js';
import { STARTER_PACKS } from '../shared/packs.js';
import { getDailySpotlight } from '../shared/suggestions.js';
import { getFeaturedHomePacks } from '../frontend/src/lib/packHints.js';

// Tiny valid 1x1 PNG (68 bytes)
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeValidPngDataUri(sizeBytes: number): string {
  const buf = Buffer.alloc(sizeBytes, 0);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

test('validateItemImageUrl accepts safe HTTPS URLs, first-party pack art, and valid inline PNGs', () => {
  assert.equal(validateItemImageUrl('').ok, true);
  assert.equal(
    validateItemImageUrl('https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg').ok,
    true
  );
  assert.equal(
    validateItemImageUrl('/art/packs/fast-food-chains/in-n-out-burger.webp').ok,
    true
  );

  const inline = validateItemImageUrl(TINY_PNG_DATA_URI);
  assert.equal(inline.ok, true);
  assert.equal(inline.isInline, true);
  assert.ok((inline.decodedBytes ?? 0) > 0 && (inline.decodedBytes ?? 0) < 200);
});

test('validateItemImageUrl blocks XSS schemes, SVGs, traversal, credentials, private/metadata hosts, and spoofed headers', () => {
  const blocked = [
    // Schemes & credentials / non-443 ports
    'javascript:alert(1)',
    'http://example.com/photo.png',
    'file:///etc/passwd',
    'https://user:pass@example.com/a.png',
    'https://example.com:8443/a.png',
    // Relative path traversal & non-pack paths
    '/art/packs/fast-food/../../etc/passwd.webp',
    '/other/path/image.webp',
    // SVG vectors (inline + remote)
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'https://upload.wikimedia.org/wikipedia/commons/test.svg',
    // Loopback, RFC1918 private, cloud metadata, IPv6 & numeric-IP SSRF
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://10.0.0.5/a.png',
    'https://172.16.4.1/a.png',
    'https://192.168.1.25/a.png',
    'https://169.254.169.254/latest/meta-data/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://[::1]/a.png',
    'https://[::ffff:127.0.0.1]/a.png',
    'https://2130706433/a.png',
    // Spoofed magic bytes (claims PNG, actually ASCII text)
    'data:image/png;base64,SGVsbG8gd29ybGQhIFRoaXMgaXMgbm90IGEgUE5H',
  ];

  for (const url of blocked) {
    assert.equal(validateItemImageUrl(url).ok, false, `Expected "${url}" to be blocked`);
  }
});

test('validateRoomImageBudget enforces per-image size, per-room count (auth & guest), and total byte caps', () => {
  // Per-image 16 KB cap
  assert.equal(validateItemImageUrl(makeValidPngDataUri(MAX_INLINE_IMAGE_BYTES + 64)).ok, false);

  // Room count cap (40 auth / 10 guest override)
  const manyItems = Array.from({ length: MAX_ROOM_INLINE_IMAGES + 1 }, (_, i) => ({
    name: `Item ${i + 1}`,
    imageUrl: TINY_PNG_DATA_URI,
  }));
  assert.equal(validateRoomImageBudget(manyItems).ok, false);
  assert.equal(validateRoomImageBudget(manyItems.slice(0, MAX_ROOM_INLINE_IMAGES)).ok, true);
  assert.equal(validateRoomImageBudget(manyItems.slice(0, 11), { maxInlineImages: 10 }).ok, false);
  assert.equal(validateRoomImageBudget(manyItems.slice(0, 10), { maxInlineImages: 10 }).ok, true);

  // Total room inline byte budget (protects Firestore 1 MiB document limit even with <40 images)
  const heavyPng = makeValidPngDataUri(MAX_INLINE_IMAGE_BYTES);
  const heavyItems = Array.from({ length: 24 }, (_, i) => ({
    name: `Heavy ${i + 1}`,
    imageUrl: heavyPng,
  }));
  assert.equal(validateRoomImageBudget(heavyItems).ok, false);
});

test('starter pack art manifest has unique valid paths, existing WebP assets, and DMCA-safe attribution', () => {
  const publicDir = path.resolve(process.cwd(), 'frontend/public');
  const attributionPath = path.join(publicDir, 'art/packs/ATTRIBUTION.json');
  const attribution = JSON.parse(fs.readFileSync(attributionPath, 'utf8')) as {
    totalItems: number;
    bespokeEditorialCount: number;
    items: Array<{ itemId: string; packId: string; asset: string; source: string; license: string }>;
  };

  const attrById = new Map(attribution.items.map((entry) => [entry.itemId, entry]));
  const blockedLicenseRe = /non-free|fair use|all rights reserved|unknown|restricted/i;
  let total = 0;

  for (const pack of STARTER_PACKS) {
    const seenUrls = new Set<string>();
    for (const item of pack.items) {
      total += 1;
      assert.ok(item.imageUrl, `Missing imageUrl for ${item.id}`);
      assert.equal(
        validateItemImageUrl(item.imageUrl).ok,
        true,
        `Invalid pack art URL for ${item.id}: ${item.imageUrl}`
      );
      assert.equal(
        seenUrls.has(item.imageUrl),
        false,
        `Duplicate pack art path in ${pack.id}: ${item.imageUrl}`
      );
      seenUrls.add(item.imageUrl);

      const diskPath = path.join(publicDir, item.imageUrl.replace(/^\/+/, ''));
      assert.equal(fs.existsSync(diskPath), true, `Missing asset on disk: ${diskPath}`);

      const attr = attrById.get(item.id);
      assert.ok(attr, `Missing attribution record for ${item.id}`);
      assert.equal(attr.asset, item.imageUrl);
      assert.equal(
        blockedLicenseRe.test(attr.license),
        false,
        `Blocked license for ${item.id}: ${attr.license}`
      );
      assert.notEqual(
        attr.source,
        'Tier Brawl Original Illustration',
        `AI-generated illustration must not be bundled for ${item.id}`
      );
      if (pack.artStyle === 'editorial') {
        assert.equal(
          attr.source,
          'Tier Brawl Editorial Studio',
          `Editorial pack item ${item.id} must use uniform editorial poster card`
        );
      } else {
        assert.equal(
          attr.source,
          'Wikimedia Commons',
          `Real-photo pack item ${item.id} must use verified free Wikimedia Commons media`
        );
      }
    }
  }

  // Homepage Daily Spotlight + all 6 flagship cards must be 100% real Wikimedia Commons packs every day
  for (let day = 1; day <= 31; day += 1) {
    const spot = getDailySpotlight(new Date(`2026-12-${String(day).padStart(2, '0')}T12:00:00Z`));
    assert.notEqual(
      spot.pack.artStyle,
      'editorial',
      `Daily spotlight picked editorial pack "${spot.pack.id}" on day ${day}`
    );
    const featured = getFeaturedHomePacks(STARTER_PACKS, spot.pack.id);
    assert.equal(featured.length, 6);
    for (const fp of featured) {
      assert.notEqual(
        fp.artStyle,
        'editorial',
        `Homepage flagship card "${fp.id}" must be a 100% real-photo pack (day ${day})`
      );
    }
  }

  assert.equal(attribution.totalItems, total);
});
