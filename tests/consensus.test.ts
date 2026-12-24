import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeConsensusReport,
  computeCustomSoloVsCrowd,
  computeSoloVsCrowd,
  computeTierWeights,
  matchCustomBoardToCatalog,
  scoreToTier,
} from '../shared/consensus.js';
import { PACK_ART_MANIFEST } from '../shared/packArtManifest.js';
import { getStarterPack, selectQuickBrawlItems, STARTER_PACKS } from '../shared/packs.js';
import {
  getDailySpotlight,
  GROUP_SUGGESTIONS,
  SUGGESTION_CATEGORIES,
} from '../shared/suggestions.js';
import {
  DEFAULT_TIER_CONFIGS,
  OPTIONAL_TIER_PRESETS,
  PASS_TIER_KEY,
  type StarterPack,
  type TierConfig,
  type TierItem,
} from '../shared/types.js';

const SAMPLE_ITEMS: TierItem[] = [
  { id: 'innout', name: 'In-N-Out' },
  { id: 'cfa', name: 'Chick-fil-A' },
  { id: 'tacobell', name: 'Taco Bell' },
  { id: 'wendys', name: "Wendy's" },
  { id: 'subway', name: 'Subway' },
  { id: 'unranked', name: 'Unranked Pick' },
];

test('computeConsensusReport computes means, badges, unranked items, and all 6 superlatives', () => {
  const report = computeConsensusReport(
    SAMPLE_ITEMS,
    [
      {
        participantId: 'p-glazer',
        displayName: 'Alex',
        placements: {
          innout: 'S', // 5
          cfa: 'S', // 5
          tacobell: 'S', // 5
          wendys: 'A', // 4
          subway: 'B', // 3
        },
      },
      {
        participantId: 'p-hive',
        displayName: 'Sam',
        placements: {
          innout: 'S', // 5
          cfa: 'S', // 5
          tacobell: 'B', // 3
          wendys: 'B', // 3
          subway: 'F', // 0
        },
      },
      {
        participantId: 'p-hater',
        displayName: 'Jordan',
        placements: {
          innout: 'F', // 0 -> wildest hot take against S/S/S
          cfa: 'S', // 5 -> unanimous S
          tacobell: 'F', // 0
          wendys: 'C', // 2
          subway: 'F', // 0
        },
      },
      {
        participantId: 'p-four',
        displayName: 'Casey',
        placements: {
          innout: 'S', // 5
          cfa: 'S', // 5
          tacobell: 'A', // 4
          wendys: 'B', // 3
          subway: 'F', // 0
        },
      },
      // Empty ballot must not dilute activeBallotCount or averages
      {
        participantId: 'p-empty',
        displayName: 'Lurker',
        placements: {},
      },
    ],
    DEFAULT_TIER_CONFIGS
  );

  assert.equal(report.activeBallotCount, 4);
  assert.equal(report.totalVotesCast, 20);
  assert.deepEqual(
    report.unrankedItems.map((e) => e.item.id),
    ['unranked']
  );

  // Chick-fil-A: unanimous 5.00 S-Tier
  const cfa = report.itemsById['cfa']!;
  assert.equal(cfa.consensusTier, 'S');
  assert.equal(cfa.mean, 5);
  assert.equal(cfa.stdDev, 0);
  assert.equal(cfa.badge, 'UNANIMOUS');

  // In-N-Out: (5+5+0+5)/4 = 3.75 -> A-Tier, high stdDev (WARZONE)
  const innout = report.itemsById['innout']!;
  assert.equal(innout.consensusTier, 'A');
  assert.equal(innout.mean, 3.75);
  assert.equal(innout.badge, 'WARZONE');

  // All 6 superlative winners by stable IDs (not prose)
  const byId = new Map(report.superlatives.map((s) => [s.id, s]));
  assert.equal(byId.get('biggestHater')?.subjectParticipantId, 'p-hater');
  assert.equal(byId.get('biggestGlazer')?.subjectParticipantId, 'p-glazer');
  assert.equal(byId.get('wildestHotTake')?.subjectParticipantId, 'p-hater');
  assert.equal(byId.get('wildestHotTake')?.subjectItemId, 'innout');
  assert.equal(byId.get('hiveMind')?.subjectParticipantId, 'p-hive');
  assert.equal(byId.get('unanimousLock')?.subjectItemId, 'cfa');
  assert.equal(byId.get('mostPolarizing')?.subjectItemId, 'innout');
});

test('computeConsensusReport tie-breaks equal means by lower stdDev, then S-vote count', () => {
  const items: TierItem[] = [
    { id: 'no-s', name: 'No S Votes' },
    { id: 'has-s', name: 'Has S Vote' },
    { id: 'steady', name: 'Steady Consensus' },
  ];

  // All three average exactly 3.00 (B-Tier):
  // - steady: [B(3), B(3), B(3)] -> stdDev 0
  // - has-s:  [S(5), C(2), C(2)] -> stdDev 1.41, 1 S-vote
  // - no-s:   [A(4), A(4), D(1)] -> stdDev 1.41, 0 S-votes
  const report = computeConsensusReport(items, [
    { participantId: 'a', displayName: 'A', placements: { 'no-s': 'A', 'has-s': 'S', steady: 'B' } },
    { participantId: 'b', displayName: 'B', placements: { 'no-s': 'A', 'has-s': 'C', steady: 'B' } },
    { participantId: 'c', displayName: 'C', placements: { 'no-s': 'D', 'has-s': 'C', steady: 'B' } },
  ]);

  assert.deepEqual(
    report.tiers.B.map((entry) => entry.item.id),
    ['steady', 'has-s', 'no-s']
  );
});

test('computeSoloVsCrowd blends seed + live crowd stats and detects wildest defiance', () => {
  const fixturePack: StarterPack = {
    id: 'test-pack',
    slug: 'test-pack',
    title: 'Test Pack',
    shortTitle: 'Test',
    category: 'Food & Drink',
    tagline: 'Fixture',
    accentColor: '#D92D42',
    items: [
      { id: 'top-pick', name: 'Top Pick', seedMean: 4.8, seedVotes: 10 }, // S
      { id: 'mid-pick', name: 'Mid Pick', seedMean: 2.0, seedVotes: 2 }, // C -> pushed up by live S votes
      { id: 'low-pick', name: 'Low Pick', seedMean: 0.4, seedVotes: 10 }, // F
    ],
  };

  // Live votes pull mid-pick from seed 2.0 (2 votes) to (4 + 40) / 10 = 4.40 (A-Tier)
  const comp = computeSoloVsCrowd(
    fixturePack,
    {
      'top-pick': 'F', // 0 vs 4.80 (delta 4.80 -> wildest take)
      'mid-pick': 'A', // exact match ONLY because liveStats raised it from C -> A
      'low-pick': 'S', // 5 vs 0.40 (delta 4.60)
    },
    {
      packId: 'test-pack',
      roomsCompleted: 1,
      soloCompleted: 0,
      updatedAt: 1,
      items: {
        'mid-pick': { scoreSum: 40, voteCount: 8 },
      },
    }
  );

  assert.equal(comp.placedCount, 3);
  assert.equal(comp.exactTierMatchPct, 33);
  assert.ok(comp.contrarianScore >= 80);

  const midDiff = comp.diffs.find((d) => d.item.id === 'mid-pick')!;
  assert.equal(midDiff.crowdTier, 'A');
  assert.equal(midDiff.crowdMean, 4.4);
  assert.equal(midDiff.crowdVotes, 10);

  assert.equal(comp.wildestTake?.itemId, 'top-pick');
  assert.equal(comp.wildestTake?.playerTier, 'F');
  assert.equal(comp.wildestTake?.crowdTier, 'S');
});

test('Unified 42-pack catalog integrity, original IDs, Milestone 3 editorial packs, art manifest coverage, and Daily Spotlight', () => {
  assert.equal(STARTER_PACKS.length, 42);
  assert.equal(SUGGESTION_CATEGORIES.length, 6);
  assert.ok(SUGGESTION_CATEGORIES.includes('Tech & Work'));
  assert.equal(GROUP_SUGGESTIONS.length, 18);

  const original12Ids = [
    'fast-food-chains',
    'all-time-movies',
    'greatest-video-games',
    'nba-legends',
    'nfl-all-time-icons',
    'elite-snacks',
    'tv-shows-prestige',
    'sodas-and-drinks',
    'music-icons-2000s-2020s',
    'pizza-toppings',
    'programming-languages',
    'everyday-luxuries',
  ];
  for (const id of original12Ids) {
    assert.ok(getStarterPack(id), `Original pack ${id} must remain intact`);
  }

  const milestone3PackIds = [
    'shonen-anime-icons',
    'studio-ghibli-films',
    'horror-movie-icons',
    'multiplayer-gaming-icons',
    'boss-fights-rpg-legends',
    'indie-game-hall-of-fame',
    'world-football-icons',
    'f1-motorsport-legends',
    'animals-you-could-beat',
    'superpowers-ranked',
    'dating-red-flags',
    'board-and-party-games',
  ];
  for (const id of milestone3PackIds) {
    const pack = getStarterPack(id);
    assert.ok(pack, `Milestone 3 pack ${id} must exist`);
    assert.equal(pack.artStyle, 'editorial', `Milestone 3 pack ${id} must use uniform editorial art`);
    assert.equal(pack.items.length, 18, `Milestone 3 pack ${id} must have 18 curated contenders`);
  }
  const ff = getStarterPack('fast-food-chains')!;
  assert.equal(ff.items[0]?.id, 'fast-food-chains-in-n-out-burger-1');
  assert.equal(ff.items[26]?.id, 'fast-food-chains-subway-27');
  assert.equal(getStarterPack('programming-languages')?.category, 'Tech & Work');
  assert.equal(getStarterPack('product-roadmap-triage')?.category, 'Tech & Work');

  const packIds = new Set<string>();
  const itemIds = new Set<string>();
  const validCategories = new Set<string>(SUGGESTION_CATEGORIES);
  for (const pack of STARTER_PACKS) {
    assert.equal(packIds.has(pack.id), false, `Duplicate pack id: ${pack.id}`);
    packIds.add(pack.id);
    assert.equal(pack.slug, pack.id);
    assert.ok(validCategories.has(pack.category), `Invalid category ${pack.category}`);
    assert.match(pack.accentColor, /^#[0-9A-Fa-f]{6}$/);
    assert.ok(pack.items.length >= 16, `${pack.id} must have >=16 items`);
    for (const item of pack.items) {
      assert.equal(itemIds.has(item.id), false, `Duplicate item id: ${item.id}`);
      itemIds.add(item.id);
      assert.ok(item.seedMean >= 0 && item.seedMean <= 5);
      assert.ok(item.seedVotes > 0);
      assert.ok(PACK_ART_MANIFEST[item.id], `Missing PACK_ART_MANIFEST entry for ${item.id}`);
      assert.ok(item.imageUrl, `Missing imageUrl for ${item.id}`);
    }
  }

  // All 30 starter packs must populate ALL 6 crowd tiers (S, A, B, C, D, F)
  for (const pack of STARTER_PACKS) {
    const counts = { S: 0, A: 0, B: 0, C: 0, D: 0, F: 0 };
    for (const item of pack.items) {
      counts[scoreToTier(item.seedMean)] += 1;
    }
    for (const tier of ['S', 'A', 'B', 'C', 'D', 'F'] as const) {
      assert.ok(
        counts[tier] >= 1,
        `Pack ${pack.id} must populate ${tier}-Tier (got ${JSON.stringify(counts)})`
      );
    }
  }

  // Daily spotlight rotates across both original and promoted packs over a 90-day window
  const seenSpotlightIds = new Set<string>();
  for (let day = 0; day < 90; day += 1) {
    const d = new Date(Date.UTC(2026, 0, 1 + day));
    const spot = getDailySpotlight(d);
    assert.ok(getStarterPack(spot.pack.id));
    seenSpotlightIds.add(spot.pack.id);
  }
  assert.ok(seenSpotlightIds.size >= 20, 'Daily spotlight should rotate broadly across all 30 packs');
});

test('computeCustomSoloVsCrowd matches catalog items by id/name, blends live stats, and isolates custom items', () => {
  const pixar = getStarterPack('pixar-movies')!;
  const incredibles = pixar.items[0]!;
  const cars2 = pixar.items[pixar.items.length - 1]!;

  const customBoardItems: TierItem[] = [
    { id: incredibles.id, name: incredibles.name }, // exact ID match
    { id: 'local-2', name: '  cars 2 ' }, // case-insensitive trimmed name match
    { id: 'local-custom', name: 'My Friend Dave Home Movie' }, // unmatched custom item
  ];

  const match = matchCustomBoardToCatalog(customBoardItems, STARTER_PACKS, 'pixar-movies');
  assert.equal(match.matched.length, 2);
  assert.equal(match.unmatched.length, 1);
  assert.equal(match.unmatched[0]?.id, 'local-custom');
  assert.deepEqual(match.matchedPackIds, ['pixar-movies']);

  const comp = computeCustomSoloVsCrowd(
    {
      title: 'Pixar + Dave',
      items: customBoardItems,
      sourcePackId: 'pixar-movies',
    },
    {
      [incredibles.id]: 'F', // wildly defiant vs S-Tier crowd
      'local-2': 'D',
      'local-custom': 'S', // excluded from crowd math!
    },
    {
      'pixar-movies': {
        packId: 'pixar-movies',
        roomsCompleted: 0,
        soloCompleted: 1,
        updatedAt: 1,
        items: {
          [cars2.id]: { scoreSum: 0, voteCount: 40 }, // pulls Cars 2 down into D/F
        },
      },
    }
  );

  assert.equal(comp.matchedItemCount, 2);
  assert.equal(comp.placedCount, 2); // excludes unmatched custom item from scored count
  assert.equal(comp.totalItems, 3);
  assert.equal(comp.customItems?.length, 1);
  assert.equal(comp.customItems?.[0]?.playerTier, 'S');
  assert.equal(comp.wildestTake?.itemId, incredibles.id);
  assert.equal(comp.wildestTake?.playerTier, 'F');

  // 100% original board produces 0 matches cleanly
  const zeroMatch = matchCustomBoardToCatalog([
    { id: 'z1', name: 'Completely Unique Alpha' },
    { id: 'z2', name: 'Completely Unique Beta' },
  ]);
  assert.equal(zeroMatch.matched.length, 0);
  assert.equal(zeroMatch.unmatched.length, 2);
});

test('Consensus superlatives block 1-item snipers, fix 1-player & 2-player rooms, and use party roast copy', () => {
  const sixItems: TierItem[] = [
    { id: 'i1', name: 'In-N-Out Burger' },
    { id: 'i2', name: 'Chick-fil-A' },
    { id: 'i3', name: 'Popeyes' },
    { id: 'i4', name: 'Taco Bell' },
    { id: 'i5', name: "Wendy's" },
    { id: 'i6', name: 'Subway' },
  ];

  // 1. 1-item sniper placing a single F cannot hijack Biggest Hater, Glazer, Hive-Mind, or Wildest Hot Take
  const sniperReport = computeConsensusReport(sixItems, [
    {
      participantId: 'honest-1',
      displayName: 'Maya',
      placements: { i1: 'S', i2: 'S', i3: 'A', i4: 'B', i5: 'C', i6: 'F' },
    },
    {
      participantId: 'honest-2',
      displayName: 'Devon',
      placements: { i1: 'S', i2: 'A', i3: 'A', i4: 'C', i5: 'D', i6: 'F' },
    },
    {
      participantId: 'honest-3',
      displayName: 'Priya',
      placements: { i1: 'A', i2: 'S', i3: 'S', i4: 'S', i5: 'A', i6: 'B' },
    },
    {
      participantId: 'sniper',
      displayName: 'ChatVoter38',
      placements: { i1: 'F' },
    },
  ]);
  for (const award of sniperReport.superlatives) {
    assert.notEqual(
      award.subjectParticipantId,
      'sniper',
      `1-item sniper must not hijack ${award.id}`
    );
    assert.doesNotMatch(award.metricLabel, /TIER DRIFT|\d\.\d{2}\s+(TIERS OFF|SPLIT)/i);
  }

  // 2. 2-player room: no alphabetical Hive-Mind tie-break, and Wildest Hot Take is framed head-to-head
  const twoPlayerReport = computeConsensusReport(sixItems.slice(0, 4), [
    {
      participantId: 'zack',
      displayName: 'Zack',
      placements: { i1: 'S', i2: 'A', i3: 'B', i4: 'C' },
    },
    {
      participantId: 'alex',
      displayName: 'Alex',
      placements: { i1: 'F', i2: 'A', i3: 'B', i4: 'C' },
    },
  ]);
  const twoById = new Map(twoPlayerReport.superlatives.map((s) => [s.id, s]));
  assert.equal(
    twoById.has('hiveMind'),
    false,
    'Identical-MAE 2-player tie must not arbitrarily crown Alex alphabetically'
  );
  const clash = twoById.get('wildestHotTake');
  assert.ok(clash);
  assert.equal(clash.tag, 'HEAD-TO-HEAD CLASH');
  assert.equal(clash.subjectParticipantId, undefined);
  assert.match(clash.subjectName, /Zack \(S-Tier\) vs\. Alex \(F-Tier\)/);
  assert.match(clash.callout, /In-N-Out Burger/);
  assert.equal(clash.metricLabel, '5 TIERS APART');

  // 3. 1-player room omits contradictory Biggest Hater, Biggest Glazer, and Hive-Mind
  const soloRoomReport = computeConsensusReport(sixItems.slice(0, 4), [
    {
      participantId: 'solo',
      displayName: 'LonelyHost',
      placements: { i1: 'S', i2: 'A', i3: 'B', i4: 'F' },
    },
  ]);
  const soloIds = new Set(soloRoomReport.superlatives.map((s) => s.id));
  assert.equal(soloIds.has('biggestHater'), false);
  assert.equal(soloIds.has('biggestGlazer'), false);
  assert.equal(soloIds.has('hiveMind'), false);

  // 4. Low-contrarian solo agreement uses punchy party copy (not "CONSENSUS ARCHITECT")
  const ff = getStarterPack('fast-food-chains')!;
  const perfectMatch = computeSoloVsCrowd(ff, {
    [ff.items[0]!.id]: 'S',
    [ff.items[1]!.id]: 'S',
  });
  assert.notEqual(perfectMatch.agreementLabel, 'CONSENSUS ARCHITECT');
  assert.ok(['NPC TASTE', 'PLAYED IT SAFE'].includes(perfectMatch.agreementLabel));
});

test('Flexible 3–8 custom tiers, unweighted PASS exclusion, Quick Brawl 12-item stratification, and Psychic prop-bet scoring', () => {
  // 1. computeTierWeights & scoreToTier for default 6, custom 3, and custom 8 tiers
  const defaultWeights = computeTierWeights(DEFAULT_TIER_CONFIGS);
  assert.equal(defaultWeights.S, 5);
  assert.equal(defaultWeights.A, 4);
  assert.equal(defaultWeights.B, 3);
  assert.equal(defaultWeights.C, 2);
  assert.equal(defaultWeights.D, 1);
  assert.equal(defaultWeights.F, 0);

  const threeTiers: TierConfig[] = [
    DEFAULT_TIER_CONFIGS[0]!, // S
    DEFAULT_TIER_CONFIGS[2]!, // B
    DEFAULT_TIER_CONFIGS[5]!, // F
  ];
  const w3 = computeTierWeights(threeTiers);
  assert.equal(w3.S, 5);
  assert.equal(w3.B, 2.5);
  assert.equal(w3.F, 0);
  assert.equal(scoreToTier(4.2, threeTiers), 'S');
  assert.equal(scoreToTier(2.6, threeTiers), 'B');
  assert.equal(scoreToTier(0.8, threeTiers), 'F');

  const eightTiers: TierConfig[] = [
    OPTIONAL_TIER_PRESETS.SP,
    DEFAULT_TIER_CONFIGS[0]!,
    DEFAULT_TIER_CONFIGS[1]!,
    DEFAULT_TIER_CONFIGS[2]!,
    DEFAULT_TIER_CONFIGS[3]!,
    DEFAULT_TIER_CONFIGS[4]!,
    OPTIONAL_TIER_PRESETS.E,
    DEFAULT_TIER_CONFIGS[5]!,
  ];
  const w8 = computeTierWeights(eightTiers);
  assert.equal(w8.SP, 5);
  assert.equal(w8.F, 0);
  assert.ok(w8.SP > w8.S && w8.S > w8.A && w8.D > w8.E && w8.E > w8.F);
  assert.equal(scoreToTier(4.9, eightTiers), 'SP');
  assert.equal(scoreToTier(0.7, eightTiers), 'E');

  // 2. Consensus with 8 tiers + PASS exclusion + Psychic winners
  const items: TierItem[] = [
    { id: 'goat', name: 'GOAT Pick' },
    { id: 'war', name: 'War Zone Pick' },
    { id: 'mid', name: 'Mid Pick' },
    { id: 'unknown', name: 'Obscure Pick' },
  ];
  const report = computeConsensusReport(
    items,
    [
      {
        participantId: 'maya',
        displayName: 'Maya',
        placements: { goat: 'SP', war: 'SP', mid: 'A', unknown: PASS_TIER_KEY },
      },
      {
        participantId: 'jordan',
        displayName: 'Jordan',
        placements: { goat: 'SP', war: 'F', mid: 'E', unknown: PASS_TIER_KEY },
      },
      {
        participantId: 'sam',
        displayName: 'Sam',
        placements: { goat: 'SP', war: 'SP', mid: 'B', unknown: 'C' },
      },
      {
        // All-PASS ballot must NOT count as active ballot, but DOES count in passCount
        participantId: 'passer',
        displayName: 'Passer',
        placements: { unknown: PASS_TIER_KEY },
      },
    ],
    eightTiers,
    {
      maya: {
        participantId: 'maya',
        displayName: 'Maya',
        haterParticipantId: 'jordan',
        polarizingItemId: 'war',
        submittedAt: 100,
      },
      sam: {
        participantId: 'sam',
        displayName: 'Sam',
        haterParticipantId: 'jordan',
        polarizingItemId: 'goat',
        submittedAt: 90,
      },
      jordan: {
        participantId: 'jordan',
        displayName: 'Jordan',
        haterParticipantId: 'maya',
        polarizingItemId: 'goat',
        submittedAt: 80,
      },
    }
  );

  assert.equal(report.activeBallotCount, 3, 'All-PASS ballot must not inflate activeBallotCount');
  assert.equal(report.itemsById['goat']?.consensusTier, 'SP');
  assert.equal(report.itemsById['unknown']?.voteCount, 1, 'PASS votes excluded from scored voteCount');
  assert.equal(report.itemsById['unknown']?.passCount, 3);
  assert.equal(report.itemsById['unknown']?.mean, Math.round(w8.C * 100) / 100);

  const mayaStats = report.participantStats.find((p) => p.participantId === 'maya')!;
  assert.equal(mayaStats.placedCount, 3);
  assert.equal(mayaStats.passedCount, 1);

  assert.equal(report.psychicWinners.length, 2);
  assert.deepEqual(report.psychicWinners[0], {
    participantId: 'maya',
    displayName: 'Maya',
    hits: 2,
    haterHit: true,
    polarizingHit: true,
  });
  assert.deepEqual(report.psychicWinners[1], {
    participantId: 'sam',
    displayName: 'Sam',
    hits: 1,
    haterHit: true,
    polarizingHit: false,
  });

  // 3. Solo PASS exclusion
  const ff = getStarterPack('fast-food-chains')!;
  const soloPass = computeSoloVsCrowd(ff, {
    [ff.items[0]!.id]: 'S',
    [ff.items[1]!.id]: PASS_TIER_KEY,
    [ff.items[2]!.id]: PASS_TIER_KEY,
  });
  assert.equal(soloPass.placedCount, 1);
  assert.equal(soloPass.passedCount, 2);
  assert.equal(soloPass.diffs[1]?.passed, true);
  assert.equal(soloPass.diffs[1]?.playerTier, null);

  // 4. Quick Brawl stratified 12-item selection across all >=18-item packs
  const largePacks = STARTER_PACKS.filter((p) => p.items.length >= 18);
  assert.ok(largePacks.length >= 15);
  for (const pack of largePacks) {
    const drawA = selectQuickBrawlItems(pack, 'ROOM23', 12);
    const drawB = selectQuickBrawlItems(pack, 'ROOM23', 12);
    assert.equal(drawA.length, 12, `Quick Brawl on ${pack.id} must return 12 items`);
    assert.deepEqual(drawA, drawB, 'Quick Brawl selection must be deterministic for same seed');
    const uniqueIds = new Set(drawA.map((i) => i.id));
    assert.equal(uniqueIds.size, 12);

    // Must cover all 6 S–F seed bands!
    const bandsHit = new Set(
      drawA.map((it) => {
        const seed = pack.items.find((s) => s.id === it.id)!;
        return scoreToTier(seed.seedMean);
      })
    );
    assert.equal(bandsHit.size, 6, `Quick Brawl on ${pack.id} must span all 6 S–F bands`);
  }

  // Different seeds produce different draws on a 28-item pack
  const drawSeed1 = selectQuickBrawlItems(ff, 'SEEDAA', 12).map((i) => i.id);
  const drawSeed2 = selectQuickBrawlItems(ff, 'SEEDBB', 12).map((i) => i.id);
  assert.notDeepEqual(drawSeed1, drawSeed2);
});
