import assert from 'node:assert/strict';
import test from 'node:test';
import { computeConsensusReport, computeSoloVsCrowd } from '../shared/consensus.js';
import { DEFAULT_TIER_CONFIGS, type StarterPack, type TierItem } from '../shared/types.js';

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
