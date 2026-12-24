import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractCanonicalMediaKey,
  extractSortedMediaWikiPages,
  normalizeSeriesKey,
  parseRetryAfterMs,
  rankAndFilterImageCandidates,
  resolveImagesBatch,
  sanitizeImageSearchQuery,
  searchCatalogImages,
  searchLocalCatalog,
  searchLocalPackImages,
  SlidingWindowRateBudget,
  type RawImageCandidate,
} from '../backend/src/catalog.js';

test('sanitizeImageSearchQuery neutralizes CirrusSearch boolean operators and syntax noise while keeping hyphens', () => {
  assert.equal(sanitizeImageSearchQuery('Spider-Man: Into the Spider-Verse'), 'Spider-Man Into the Spider-Verse');
  assert.equal(sanitizeImageSearchQuery('knight OR icon AND NOT photo'), 'knight or icon and not photo');
  assert.equal(sanitizeImageSearchQuery('In-N-Out -burger (2024) | "test"*'), 'In-N-Out burger 2024 test');
  assert.equal(sanitizeImageSearchQuery('   Back   to the   Future  '), 'Back to the Future');
});

test('extractSortedMediaWikiPages preserves MediaWiki search relevance index instead of ascending pageid order', () => {
  const unorderedRecord = {
    '12': { pageid: 12, index: 3, title: 'Old Page 12' },
    '9001': { pageid: 9001, index: 1, title: 'Most Relevant Modern Page' },
    '450': { pageid: 450, index: 2, title: 'Second Most Relevant Page' },
  };
  const sorted = extractSortedMediaWikiPages(unorderedRecord);
  assert.deepEqual(
    sorted.map((p) => p.title),
    ['Most Relevant Modern Page', 'Second Most Relevant Page', 'Old Page 12']
  );
});

test('rankAndFilterImageCandidates drops unrelated metadata hits, non-images, placeholders, and context junk while keeping on-topic hits', () => {
  const candidates: RawImageCandidate[] = [
    // Unrelated Orthodox religious icon (metadata leak regression guard)
    {
      title: 'Свети Стефан Дечански (Манастир Јасеновац)',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/11/Sveti.jpg/330px-Sveti.jpg',
      source: 'commons',
      rank: 0,
      mime: 'image/jpeg',
      width: 1200,
      height: 1600,
      description: 'Orthodox icon photo',
      filename: 'File:Sveti.jpg',
    },
    // Unrelated bulldozer matching only uploader name "Knight"
    {
      title: 'CAT-D10N-pic001',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/22/CAT-D10N-pic001.jpg/330px-CAT-D10N-pic001.jpg',
      source: 'commons',
      rank: 1,
      mime: 'image/jpeg',
      width: 1600,
      height: 1200,
      description: 'Bulldozer in quarry',
      filename: 'File:CAT-D10N-pic001.jpg',
    },
    // Copyright placeholder file on Commons
    {
      title: 'Knight movie poster - censored copyright',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/33/Knight_censored_copyright.jpg/330px-Knight_censored_copyright.jpg',
      source: 'commons',
      rank: 1,
      mime: 'image/jpeg',
      width: 800,
      height: 1000,
      filename: 'File:Knight_censored_copyright.jpg',
    },
    // Non-image PDF MIME
    {
      title: 'Knight manual',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/44/Knight_manual.pdf/page1-330px-Knight_manual.pdf.jpg',
      source: 'commons',
      rank: 1,
      mime: 'application/pdf',
      width: 800,
      height: 1000,
      filename: 'File:Knight_manual.pdf',
    },
    // Context noise (bar chart when user didn't ask for chart)
    {
      title: 'Knight population bar chart',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/55/Knight_bar_chart.png/330px-Knight_bar_chart.png',
      source: 'commons',
      rank: 2,
      mime: 'image/png',
      width: 900,
      height: 600,
      filename: 'File:Knight_bar_chart.png',
    },
    // Actual relevant medieval knight photo (title match)
    {
      title: 'Knight in Shining Armour',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/23/Knight-in-Shining-Armour.jpg/330px-Knight-in-Shining-Armour.jpg',
      source: 'commons',
      rank: 2,
      mime: 'image/jpeg',
      width: 2110,
      height: 2637,
      fromTitleSearch: true,
      filename: 'File:Knight-in-Shining-Armour.jpg',
    },
    // Duplicate of same Wikimedia file from upload.wikimedia.org
    {
      title: 'Knight',
      url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/23/Knight-in-Shining-Armour.jpg/250px-Knight-in-Shining-Armour.jpg',
      source: 'wikipedia',
      rank: 0,
      width: 250,
      height: 312,
      filename: 'File:Knight-in-Shining-Armour.jpg',
    },
    // Legitimate Accolade painting matching "knighted" in description
    {
      title: 'Edmund blair leighton accolade',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9a/Edmund_blair_leighton_accolade.jpg/330px-Edmund_blair_leighton_accolade.jpg',
      source: 'commons',
      rank: 3,
      mime: 'image/jpeg',
      width: 1632,
      height: 2326,
      description: 'The Accolade painting of a knight being knighted',
      filename: 'File:Edmund_blair_leighton_accolade.jpg',
    },
  ];

  const ranked = rankAndFilterImageCandidates('knight', candidates, 'all');
  assert.equal(ranked.length, 2);
  // Deduplicated to one instance of Knight-in-Shining-Armour, ranked above description-only match
  assert.equal(
    extractCanonicalMediaKey(ranked[0]!.url),
    'wikimedia:knight-in-shining-armour.jpg'
  );
  assert.equal(ranked[1]!.title, 'Edmund blair leighton accolade');
});

test('rankAndFilterImageCandidates enforces photo/logo filtering and caps repetitive series duplicates', () => {
  const candidates: RawImageCandidate[] = [
    {
      title: 'Nintendo Switch logo',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Nintendo_Switch_logo.svg/330px-Nintendo_Switch_logo.svg.png',
      source: 'commons',
      rank: 0,
      mime: 'image/svg+xml',
      width: 512,
      height: 512,
      filename: 'File:Nintendo_Switch_logo.svg',
    },
    {
      title: 'Golden Retriever -- 2022 -- 5945',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b1/GR_5945.jpg/330px-GR_5945.jpg',
      source: 'commons',
      rank: 0,
      mime: 'image/jpeg',
      width: 1000,
      height: 800,
      filename: 'File:GR_5945.jpg',
    },
    {
      title: 'Golden Retriever -- 2022 -- 5530',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b2/GR_5530.jpg/330px-GR_5530.jpg',
      source: 'commons',
      rank: 1,
      mime: 'image/jpeg',
      width: 1000,
      height: 800,
      filename: 'File:GR_5530.jpg',
    },
    {
      title: 'Golden Retriever -- 2022 -- 5767',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/GR_5767.jpg/330px-GR_5767.jpg',
      source: 'commons',
      rank: 2,
      mime: 'image/jpeg',
      width: 1000,
      height: 800,
      filename: 'File:GR_5767.jpg',
    },
  ];

  // Photos mode excludes SVG logo
  const photos = rankAndFilterImageCandidates('Nintendo', [candidates[0]!], 'photo');
  assert.equal(photos.length, 0);

  // Logos mode marks SVG logo with isLogo: true
  const logos = rankAndFilterImageCandidates('Nintendo', [candidates[0]!], 'logo');
  assert.equal(logos.length, 1);
  assert.equal(logos[0]!.isLogo, true);

  // Series cap keeps at most 2 near-identical shots from the same series
  assert.equal(
    normalizeSeriesKey('Golden Retriever -- 2022 -- 5945'),
    normalizeSeriesKey('Golden Retriever -- 2022 -- 5767')
  );
  const dogs = rankAndFilterImageCandidates('golden retriever', candidates.slice(1), 'photo');
  assert.equal(dogs.length, 2);
});

test('searchLocalPackImages returns real-photo pack tiles and excludes editorial text poster packs', async () => {
  // Real-photo pack item (e.g. Fast Food Chains / In-N-Out Burger)
  const burgerHits = searchLocalPackImages('In-N-Out Burger', 'all');
  assert.ok(burgerHits.length >= 1, 'Expected verified local pack match for In-N-Out Burger');
  assert.equal(burgerHits[0]!.source, 'pack');
  assert.ok(burgerHits[0]!.url.startsWith('/art/packs/'));

  // Word-boundary matching avoids substring false positives like "out" matching "Southern Sweet Tea"
  const inNOutHits = searchLocalPackImages('In-N-Out', 'all');
  assert.ok(
    !inNOutHits.some((item) => /southern/i.test(item.title)),
    'Short token "out" must not match "Southern Sweet Tea"'
  );

  // Editorial text-poster pack item (e.g. Spider-Man: Into the Spider-Verse) must NOT leak into photo search
  const editorialHits = searchLocalPackImages('Spider-Man: Into the Spider-Verse', 'all');
  assert.equal(editorialHits.length, 0);

  // With outbound wiki lookup disabled, searchCatalogImages returns deterministic local paginated results
  const prevDisable = process.env.DISABLE_WIKI_LOOKUP;
  process.env.DISABLE_WIKI_LOOKUP = '1';
  try {
    const res = await searchCatalogImages('In-N-Out Burger', { kind: 'all', page: 1 });
    assert.equal(res.page, 1);
    assert.equal(res.hasMore, false);
    assert.ok(res.images.length >= 1);
    assert.equal(res.total, res.images.length);
  } finally {
    if (prevDisable === undefined) delete process.env.DISABLE_WIKI_LOOKUP;
    else process.env.DISABLE_WIKI_LOOKUP = prevDisable;
  }
});

test('SlidingWindowRateBudget enforces per-minute cap, UTC daily cap, and Retry-After backoff', () => {
  const budget = new SlidingWindowRateBudget(2, 3);
  const t0 = Date.UTC(2026, 11, 20, 23, 59, 0);

  // Consumes 2 requests in first minute, blocks 3rd
  assert.equal(budget.tryConsume(t0), true);
  assert.equal(budget.tryConsume(t0 + 10_000), true);
  assert.equal(budget.tryConsume(t0 + 20_000), false);

  // Minute window slides past 60s, allowing 3rd request (hits daily cap of 3)
  assert.equal(budget.tryConsume(t0 + 61_000), true);
  // Still same UTC day? 23:59:00 + 61s = next UTC day 00:00:01! Test same-day cap explicitly:
  const dayBudget = new SlidingWindowRateBudget(2, 3);
  const noon = Date.UTC(2026, 11, 20, 12, 0, 0);
  assert.equal(dayBudget.tryConsume(noon), true);
  assert.equal(dayBudget.tryConsume(noon + 1_000), true);
  assert.equal(dayBudget.tryConsume(noon + 65_000), true);
  assert.equal(dayBudget.tryConsume(noon + 130_000), false); // 3/3 daily budget exhausted
  // Next UTC day resets daily counter
  assert.equal(dayBudget.tryConsume(noon + 24 * 60 * 60 * 1000), true);

  // Reactive backoff blocks calls until backoff elapses
  dayBudget.backoff(120_000, noon + 24 * 60 * 60 * 1000);
  assert.equal(dayBudget.canSpend(noon + 24 * 60 * 60 * 1000 + 60_000), false);
  assert.equal(dayBudget.canSpend(noon + 24 * 60 * 60 * 1000 + 125_000), true);

  // Retry-After header parsing (numeric seconds and HTTP-date)
  assert.equal(parseRetryAfterMs('90'), 90_000);
  const futureDate = new Date(noon + 45_000).toUTCString();
  assert.equal(parseRetryAfterMs(futureDate, noon), 45_000);
  assert.equal(parseRetryAfterMs(null), null);
});

test('rankAndFilterImageCandidates deduplicates identical Openverse album photos per creator', () => {
  const candidates: RawImageCandidate[] = [
    {
      title: 'The Dark Knight Rises',
      url: 'https://api.openverse.org/v1/images/11111111-1111-1111-1111-111111111111/thumb/',
      source: 'openverse',
      rank: 0,
      mime: 'image/jpeg',
      width: 1000,
      height: 667,
      creatorKey: 'openverse:flickr:sameuser',
    },
    {
      title: 'The Dark Knight Rises',
      url: 'https://api.openverse.org/v1/images/22222222-2222-2222-2222-222222222222/thumb/',
      source: 'openverse',
      rank: 1,
      mime: 'image/jpeg',
      width: 1000,
      height: 667,
      creatorKey: 'openverse:flickr:sameuser',
    },
    {
      title: 'Rust Knight',
      url: 'https://api.openverse.org/v1/images/33333333-3333-3333-3333-333333333333/thumb/',
      source: 'openverse',
      rank: 2,
      mime: 'image/jpeg',
      width: 638,
      height: 1024,
      creatorKey: 'openverse:flickr:sameuser',
    },
    {
      title: 'White Knight',
      url: 'https://api.openverse.org/v1/images/44444444-4444-4444-4444-444444444444/thumb/',
      source: 'openverse',
      rank: 3,
      mime: 'image/jpeg',
      width: 1024,
      height: 1024,
      creatorKey: 'openverse:flickr:sameuser',
    },
  ];

  const ranked = rankAndFilterImageCandidates('knight', candidates, 'all');
  // Duplicate identical title from same creator dropped, and creator capped at 2 total
  // (square 1024x1024 White Knight edges out tall 638x1024 Rust Knight for tile framing)
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0]!.title, 'The Dark Knight Rises');
  assert.equal(ranked[1]!.title, 'White Knight');
});

test('rankAndFilterImageCandidates boosts curated Openverse stock providers for photos while preserving pack priority and logo queries', () => {
  const candidates: RawImageCandidate[] = [
    {
      title: 'Iced Coffee Mug',
      url: 'https://api.openverse.org/v1/images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/thumb/',
      source: 'openverse',
      openverseSource: 'flickr',
      rank: 0,
      mime: 'image/jpeg',
      width: 1200,
      height: 800,
    },
    {
      title: 'Iced Coffee Glass',
      url: 'https://api.openverse.org/v1/images/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/thumb/',
      source: 'openverse',
      openverseSource: 'stocksnap',
      rank: 1,
      mime: 'image/jpeg',
      width: 1200,
      height: 800,
    },
    {
      title: 'Iced Coffee Pour',
      url: 'https://api.openverse.org/v1/images/cccccccc-cccc-cccc-cccc-cccccccccccc/thumb/',
      source: 'openverse',
      openverseSource: 'wordpress',
      rank: 2,
      mime: 'image/jpeg',
      width: 1200,
      height: 800,
    },
    {
      title: 'Iced Coffee',
      url: '/art/packs/coffee-drinks/iced-coffee.webp',
      source: 'pack',
      rank: 0,
    },
  ];

  // In 'photo' mode, local pack stays first, then curated stock (StockSnap, WP Photo Directory) beats Flickr
  const photoRanked = rankAndFilterImageCandidates('iced coffee', candidates, 'photo');
  assert.deepEqual(
    photoRanked.map((r) => r.url),
    [
      '/art/packs/coffee-drinks/iced-coffee.webp',
      'https://api.openverse.org/v1/images/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/thumb/',
      'https://api.openverse.org/v1/images/cccccccc-cccc-cccc-cccc-cccccccccccc/thumb/',
      'https://api.openverse.org/v1/images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/thumb/',
    ]
  );

  // In 'logo' mode, curated stock photo does NOT beat a matching Commons logo
  const logoRanked = rankAndFilterImageCandidates(
    'coffee',
    [
      {
        title: 'Coffee Latte',
        url: 'https://api.openverse.org/v1/images/dddddddd-dddd-dddd-dddd-dddddddddddd/thumb/',
        source: 'openverse',
        openverseSource: 'stocksnap',
        rank: 0,
        mime: 'image/jpeg',
        width: 1200,
        height: 800,
      },
      {
        title: 'Coffee House Logo',
        url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Coffee_House_logo.svg/330px-Coffee_House_logo.svg.png',
        source: 'commons',
        rank: 2,
        mime: 'image/svg+xml',
        width: 512,
        height: 512,
        filename: 'File:Coffee_House_logo.svg',
      },
    ],
    'logo'
  );
  assert.equal(logoRanked[0]!.source, 'commons');
  assert.equal(logoRanked[0]!.isLogo, true);
});

test('resolveImagesBatch returns imageFit/isEditorial meta and excludes editorial poster cards from custom auto-hydration', async () => {
  const prevDisable = process.env.DISABLE_WIKI_LOOKUP;
  process.env.DISABLE_WIKI_LOOKUP = '1';
  try {
    const res = await resolveImagesBatch([
      'In-N-Out Burger',
      'Spider-Man: Into the Spider-Verse',
    ]);
    assert.ok(res.images['In-N-Out Burger']?.startsWith('/art/packs/'));
    assert.equal(res.meta?.['In-N-Out Burger']?.isEditorial, false);
    assert.ok(
      res.meta?.['In-N-Out Burger']?.imageFit === 'cover' ||
        res.meta?.['In-N-Out Burger']?.imageFit === 'contain'
    );

    // Editorial poster item must not hydrate a text-baked card onto a custom tile
    assert.equal(res.images['Spider-Man: Into the Spider-Verse'], null);
    assert.equal(res.meta?.['Spider-Man: Into the Spider-Verse']?.isEditorial, true);

    // Milestone 3 editorial pack contenders are also excluded from photo search and custom auto-hydration
    assert.equal(searchLocalPackImages('Fullmetal Alchemist: Brotherhood', 'all').length, 0);
    const m3Res = await resolveImagesBatch(['Fullmetal Alchemist: Brotherhood', 'Canada Goose']);
    assert.equal(m3Res.images['Fullmetal Alchemist: Brotherhood'], null);
    assert.equal(m3Res.meta?.['Fullmetal Alchemist: Brotherhood']?.isEditorial, true);
    assert.equal(m3Res.images['Canada Goose'], null);
    assert.equal(m3Res.meta?.['Canada Goose']?.isEditorial, true);

    // Autocomplete searchLocalCatalog also omits editorial poster cards
    const suggestions = searchLocalCatalog('Spider-Man: Into the Spider-Verse', 5);
    assert.ok(suggestions.length >= 1);
    assert.equal(suggestions[0]!.imageUrl, undefined);
  } finally {
    if (prevDisable === undefined) delete process.env.DISABLE_WIKI_LOOKUP;
    else process.env.DISABLE_WIKI_LOOKUP = prevDisable;
  }
});
