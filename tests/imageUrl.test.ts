import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_INLINE_IMAGE_BYTES,
  MAX_ROOM_INLINE_IMAGES,
  validateItemImageUrl,
  validateRoomImageBudget,
} from '../shared/imageUrl.js';

// Tiny valid 1x1 PNG (68 bytes)
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('validateItemImageUrl accepts safe HTTPS URLs, first-party pack art, and valid small PNG data URIs', () => {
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
  assert.ok((inline.decodedBytes ?? 0) < 200);
});

test('validateItemImageUrl blocks SVG, XSS schemes, path traversal, credentials, and private/loopback/metadata IPs', () => {
  const blocked = [
    'javascript:alert(1)',
    'http://example.com/photo.png',
    'file:///etc/passwd',
    '/art/packs/fast-food/../../etc/passwd.webp',
    '/art/packs/fast-food/logo.svg',
    '/other/path/image.webp',
    '/art/packs/fast-food/a.webp?foo=1',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'https://upload.wikimedia.org/wikipedia/commons/test.svg',
    'https://upload.wikimedia.org/wikipedia/commons/test.SVGZ',
    'https://user:pass@example.com/a.png',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://10.0.0.5/a.png',
    'https://192.168.1.25/a.png',
    'https://172.16.4.1/a.png',
    'https://169.254.169.254/latest/meta-data/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://[::1]/a.png',
    'https://[::ffff:127.0.0.1]/a.png',
    'https://2130706433/a.png',
    'https://0x7f000001/a.png',
    'https://example.com:8443/a.png',
    // Spoofed magic bytes (claims PNG, actually plain ASCII text)
    'data:image/png;base64,SGVsbG8gd29ybGQhIFRoaXMgaXMgbm90IGEgUE5H',
  ];

  for (const url of blocked) {
    const res = validateItemImageUrl(url);
    assert.equal(res.ok, false, `Expected "${url}" to be blocked`);
  }
});

test('validateItemImageUrl enforces 16 KB inline cap and 40-image room cap (plus guest 10-image override)', () => {
  // Valid PNG header + >16 KB zeroes
  const oversizedBuf = Buffer.alloc(MAX_INLINE_IMAGE_BYTES + 64, 0);
  oversizedBuf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const oversizedUri = `data:image/png;base64,${oversizedBuf.toString('base64')}`;
  assert.equal(validateItemImageUrl(oversizedUri).ok, false);

  // 41 valid small inline images exceed MAX_ROOM_INLINE_IMAGES (40)
  const manyItems = Array.from({ length: MAX_ROOM_INLINE_IMAGES + 1 }, (_, i) => ({
    name: `Item ${i + 1}`,
    imageUrl: TINY_PNG_DATA_URI,
  }));
  const budgetRes = validateRoomImageBudget(manyItems);
  assert.equal(budgetRes.ok, false);

  // 40 valid small inline images pass
  assert.equal(validateRoomImageBudget(manyItems.slice(0, MAX_ROOM_INLINE_IMAGES)).ok, true);

  // Guest override cap (10 inline images) blocks 11 and allows 10
  assert.equal(
    validateRoomImageBudget(manyItems.slice(0, 11), { maxInlineImages: 10 }).ok,
    false
  );
  assert.equal(
    validateRoomImageBudget(manyItems.slice(0, 10), { maxInlineImages: 10 }).ok,
    true
  );
});
