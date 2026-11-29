import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeConsensusReport,
  computeSoloVsCrowd,
  scoreToTier,
} from '../shared/consensus.js';
import { getStarterPack } from '../shared/packs.js';
import { DEFAULT_TIER_CONFIGS, type TierItem } from '../shared/types.js';

const SAMPLE_ITEMS: TierItem[] = [
  { id: 'innout', name: 'In-N-Out' },
  { id: 'cfa', name: 'Chick-fil-A' },
  { id: 'tacobell', name: 'Taco Bell' },
  { id: 'wendys', name: "Wendy's" },
  { id: 'subway', name: 'Subway' },
];

test('scoreToTier maps exact numeric thresholds accurately', () => {
  assert.equal(scoreToTier(5.0), 'S');
  assert.equal(scoreToTier(4.5), 'S');
  assert.equal(scoreToTier(4.49), 'A');
  assert.equal(scoreToTier(3.5), 'A');
  assert.equal(scoreToTier(3.49), 'B');
  assert.equal(scoreToTier(2.5), 'B');
  assert.equal(scoreToTier(2.49), 'C');
  assert.equal(scoreToTier(1.5), 'C');
  assert.equal(scoreToTier(1.49), 'D');
  assert.equal(scoreToTier(0.5), 'D');
  assert.equal(scoreToTier(0.49), 'F');
  assert.equal(scoreToTier(0.0), 'F');
});

test('computeConsensusReport calculates means, tie-breakers, badges, and all 6 superlatives', () => {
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
          innout: 'F', // 0 -> wildest hot take against S/S/S!
          cfa: 'S', // 5 -> unanimous S!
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
    ],
    DEFAULT_TIER_CONFIGS
  );

  assert.equal(report.activeBallotCount, 4);
  assert.equal(report.totalVotesCast, 20);

  // Chick-fil-A is unanimous 5.00 S-Tier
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

  // Superlatives
  const byId = new Map(report.superlatives.map((s) => [s.id, s]));
  assert.equal(byId.get('biggestHater')?.subjectName, 'Jordan');
  assert.equal(byId.get('biggestGlazer')?.subjectName, 'Alex');
  assert.equal(byId.get('wildestHotTake')?.subjectName, 'Jordan');
  assert.equal(byId.get('wildestHotTake')?.subjectItemId, 'innout');
  assert.match(byId.get('wildestHotTake')!.callout, /In-N-Out.*F-Tier/i);
  assert.equal(byId.get('hiveMind')?.subjectName, 'Sam');
  assert.equal(byId.get('unanimousLock')?.subjectName, 'Chick-fil-A');
  assert.ok(byId.get('mostPolarizing'));
});

test('computeConsensusReport tie-breaks equal means by lower stdDev then S-vote count', () => {
  const items: TierItem[] = [
    { id: 'volatile', name: 'Volatile Pick' },
    { id: 'steady', name: 'Steady Pick' },
  ];
  // Both average 3.00 (B-Tier), but Steady has stdDev 0 while Volatile has stdDev 2
  const report = computeConsensusReport(items, [
    { participantId: 'a', displayName: 'A', placements: { volatile: 'S', steady: 'B' } },
    { participantId: 'b', displayName: 'B', placements: { volatile: 'D', steady: 'B' } },
  ]);

  assert.equal(report.tiers.B.length, 2);
  assert.equal(report.tiers.B[0]?.item.id, 'steady');
  assert.equal(report.tiers.B[1]?.item.id, 'volatile');
});

test('computeSoloVsCrowd detects contrarian score and wildest crowd defiance', () => {
  const pack = getStarterPack('fast-food-chains')!;
  const innout = pack.items[0]!; // In-N-Out (seed ~4.62 -> S)
  const subway = pack.items.find((i) => i.name === 'Subway')!; // seed ~1.54 -> C

  const comp = computeSoloVsCrowd(pack, {
    [innout.id]: 'F',
    [subway.id]: 'S',
  });

  assert.equal(comp.placedCount, 2);
  assert.equal(comp.exactTierMatchPct, 0);
  assert.ok(comp.contrarianScore >= 80);
  assert.equal(comp.wildestTake?.itemId, innout.id);
  assert.equal(comp.wildestTake?.playerTier, 'F');
  assert.equal(comp.wildestTake?.crowdTier, 'S');
});
