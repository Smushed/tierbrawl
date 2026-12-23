import { STARTER_PACKS } from './packs.js';
import {
  DEFAULT_TIER_CONFIGS,
  TIER_KEYS,
  TIER_WEIGHTS,
  type BallotPlacements,
  type ConsensusBadge,
  type ConsensusReport,
  type ItemConsensus,
  type ItemPlayerVote,
  type PackCrowdStatsDoc,
  type PackItemSeed,
  type ParticipantConsensusStats,
  type SoloCrowdComparison,
  type SoloCustomItemEntry,
  type SoloItemDiff,
  type StarterPack,
  type SuperlativeAward,
  type TierConfig,
  type TierItem,
  type TierKey,
} from './types.js';

export interface ConsensusBallotInput {
  participantId: string;
  displayName: string;
  placements: BallotPlacements;
}

export function scoreToTier(mean: number): TierKey {
  if (mean >= 4.5) return 'S';
  if (mean >= 3.5) return 'A';
  if (mean >= 2.5) return 'B';
  if (mean >= 1.5) return 'C';
  if (mean >= 0.5) return 'D';
  return 'F';
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function fmt1(value: number): string {
  return value.toFixed(1);
}

function emptyHistogram(): Record<TierKey, number> {
  return { S: 0, A: 0, B: 0, C: 0, D: 0, F: 0 };
}

function getTierLabel(tiers: readonly TierConfig[], key: TierKey): string {
  const found = tiers.find((t) => t.key === key);
  return found?.label ? `${found.label}-Tier` : `${key}-Tier`;
}

function computeBadge(stdDev: number, voteCount: number): ConsensusBadge | null {
  if (voteCount < 2) return null;
  if (stdDev === 0) return 'UNANIMOUS';
  if (stdDev <= 0.55) return 'LOCKED';
  if (stdDev >= 1.75) return 'WARZONE';
  if (stdDev >= 1.25) return 'SPLIT';
  return null;
}

export function computeConsensusReport(
  items: readonly TierItem[],
  ballots: readonly ConsensusBallotInput[],
  tierConfigs: readonly TierConfig[] = DEFAULT_TIER_CONFIGS
): ConsensusReport {
  const activeBallots = ballots.filter((b) => Object.keys(b.placements).length > 0);
  const tiers: Record<TierKey, ItemConsensus[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };
  const unrankedItems: ItemConsensus[] = [];
  const itemsById: Record<string, ItemConsensus> = {};

  let totalVotesCast = 0;

  items.forEach((item, poolIndex) => {
    const histogram = emptyHistogram();
    const rawVotes: Array<{ participantId: string; displayName: string; tier: TierKey; score: number }> = [];

    for (const ballot of activeBallots) {
      const placedTier = ballot.placements[item.id];
      if (!placedTier || !(placedTier in TIER_WEIGHTS)) continue;
      const score = TIER_WEIGHTS[placedTier];
      histogram[placedTier] += 1;
      rawVotes.push({
        participantId: ballot.participantId,
        displayName: ballot.displayName,
        tier: placedTier,
        score,
      });
    }

    totalVotesCast += rawVotes.length;

    if (rawVotes.length === 0) {
      const entry: ItemConsensus = {
        item,
        poolIndex,
        consensusTier: null,
        mean: null,
        stdDev: 0,
        spread: 0,
        voteCount: 0,
        badge: null,
        histogram,
        votes: [],
      };
      unrankedItems.push(entry);
      itemsById[item.id] = entry;
      return;
    }

    const sum = rawVotes.reduce((acc, v) => acc + v.score, 0);
    const exactMean = sum / rawVotes.length;
    const mean = round2(exactMean);
    const variance =
      rawVotes.reduce((acc, v) => acc + (v.score - exactMean) ** 2, 0) / rawVotes.length;
    const stdDev = round2(Math.sqrt(variance));
    const scores = rawVotes.map((v) => v.score);
    const spread = Math.max(...scores) - Math.min(...scores);
    const consensusTier = scoreToTier(exactMean);
    const badge = computeBadge(stdDev, rawVotes.length);

    const votes: ItemPlayerVote[] = rawVotes
      .map((v) => ({
        ...v,
        deltaFromMean: round2(v.score - exactMean),
      }))
      .sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName));

    const entry: ItemConsensus = {
      item,
      poolIndex,
      consensusTier,
      mean,
      stdDev,
      spread,
      voteCount: rawVotes.length,
      badge,
      histogram,
      votes,
    };

    tiers[consensusTier].push(entry);
    itemsById[item.id] = entry;
  });

  // Sort items within each tier: mean desc -> stdDev asc (stronger consensus wins ties) -> S votes desc -> poolIndex asc
  for (const key of TIER_KEYS) {
    tiers[key].sort((a, b) => {
      const meanDiff = (b.mean ?? -1) - (a.mean ?? -1);
      if (Math.abs(meanDiff) > 1e-9) return meanDiff;
      const stdDiff = a.stdDev - b.stdDev;
      if (Math.abs(stdDiff) > 1e-9) return stdDiff;
      const sDiff = b.histogram.S - a.histogram.S;
      if (sDiff !== 0) return sDiff;
      return a.poolIndex - b.poolIndex;
    });
  }

  // Per-participant statistics
  const participantStats: ParticipantConsensusStats[] = activeBallots.map((ballot) => {
    const tierCounts = emptyHistogram();
    let scoreSum = 0;
    let placedCount = 0;
    let absDeltaSum = 0;
    let comparableCount = 0;

    let wildestPick: ParticipantConsensusStats['wildestPick'] = null;

    for (const item of items) {
      const tier = ballot.placements[item.id];
      if (!tier || !(tier in TIER_WEIGHTS)) continue;
      const score = TIER_WEIGHTS[tier];
      tierCounts[tier] += 1;
      scoreSum += score;
      placedCount += 1;

      const consensus = itemsById[item.id];
      if (
        consensus &&
        consensus.mean !== null &&
        consensus.consensusTier !== null &&
        consensus.voteCount >= 2
      ) {
        const delta = Math.abs(score - consensus.mean);
        absDeltaSum += delta;
        comparableCount += 1;

        if (!wildestPick || delta > wildestPick.delta + 1e-9) {
          wildestPick = {
            itemId: item.id,
            itemName: item.name,
            playerTier: tier,
            roomTier: consensus.consensusTier,
            roomMean: consensus.mean,
            delta: round2(delta),
          };
        }
      }
    }

    const averageScore = placedCount > 0 ? round2(scoreSum / placedCount) : 0;
    const maeFromConsensus = comparableCount > 0 ? round2(absDeltaSum / comparableCount) : 0;
    const contrarianIndex = Math.min(100, Math.round((maeFromConsensus / 2.2) * 100));

    return {
      participantId: ballot.participantId,
      displayName: ballot.displayName,
      placedCount,
      averageScore,
      maeFromConsensus,
      contrarianIndex,
      tierCounts,
      wildestPick,
    };
  });

  // Compute room average agreement percentage across items with >=2 votes
  const multiVoteItems = Object.values(itemsById).filter((c) => c.voteCount >= 2);
  let averageAgreementPct = 0;
  if (multiVoteItems.length > 0) {
    const meanStd =
      multiVoteItems.reduce((acc, c) => acc + c.stdDev, 0) / multiVoteItems.length;
    averageAgreementPct = Math.max(0, Math.min(100, Math.round((1 - meanStd / 2.5) * 100)));
  } else if (activeBallots.length === 1) {
    averageAgreementPct = 100;
  }

  // Superlatives
  const superlatives: SuperlativeAward[] = [];

  if (participantStats.length === 1) {
    // 1-player rooms omit contradictory Biggest Hater / Biggest Glazer / Hive-Mind cards
    const solo = participantStats[0]!;
    superlatives.push({
      id: 'wildestHotTake',
      title: 'Solo Verdict',
      tag: 'SOLO BALLOT',
      subjectName: solo.displayName,
      subjectParticipantId: solo.participantId,
      metricLabel: '1 BALLOT',
      callout: 'Invite a friend to clash ballots and expose the wildest hot takes.',
    });
  } else if (participantStats.length >= 2) {
    // Minimum completion floor prevents 1-item sniper ballots from hijacking player awards
    const maxPlacedCount = Math.max(...participantStats.map((p) => p.placedCount));
    const minAwardPlaced = Math.max(3, Math.ceil(maxPlacedCount * 0.5));
    const eligibleStats = participantStats.filter((p) => p.placedCount >= minAwardPlaced);
    const awardPool = eligibleStats.length > 0 ? eligibleStats : participantStats;
    const eligibleIds = new Set(awardPool.map((p) => p.participantId));

    // 1. Biggest Hater & 2. Biggest Glazer (only when >=2 players exist in award pool)
    if (awardPool.length >= 2) {
      const sortedByLow = [...awardPool].sort((a, b) => {
        if (a.averageScore !== b.averageScore) return a.averageScore - b.averageScore;
        const lowA = a.tierCounts.F * 2 + a.tierCounts.D;
        const lowB = b.tierCounts.F * 2 + b.tierCounts.D;
        if (lowB !== lowA) return lowB - lowA;
        if (b.placedCount !== a.placedCount) return b.placedCount - a.placedCount;
        return a.displayName.localeCompare(b.displayName);
      });
      const hater = sortedByLow[0]!;
      const fLabel = getTierLabel(tierConfigs, 'F');
      superlatives.push({
        id: 'biggestHater',
        title: 'Biggest Hater',
        tag: 'HARSHEST CRITIC',
        subjectName: hater.displayName,
        subjectParticipantId: hater.participantId,
        metricLabel: `${fmt1(hater.averageScore)}/5 AVG`,
        callout:
          hater.tierCounts.F > 0
            ? `Tossed ${hater.tierCounts.F} pick${hater.tierCounts.F === 1 ? '' : 's'} straight into ${fLabel} (${fmt1(hater.averageScore)}/5 avg). Zero mercy.`
            : `Harshest critic in the room at ${fmt1(hater.averageScore)}/5 avg. Tough crowd.`,
      });

      const sortedByHigh = [...awardPool].sort((a, b) => {
        if (b.averageScore !== a.averageScore) return b.averageScore - a.averageScore;
        const highA = a.tierCounts.S * 2 + a.tierCounts.A;
        const highB = b.tierCounts.S * 2 + b.tierCounts.A;
        if (highB !== highA) return highB - highA;
        if (b.placedCount !== a.placedCount) return b.placedCount - a.placedCount;
        return a.displayName.localeCompare(b.displayName);
      });
      const glazer =
        sortedByHigh[0]!.participantId === hater.participantId ? sortedByHigh[1]! : sortedByHigh[0]!;
      const sLabel = getTierLabel(tierConfigs, 'S');
      superlatives.push({
        id: 'biggestGlazer',
        title: 'Biggest Glazer',
        tag: 'CHIEF OPTIMIST',
        subjectName: glazer.displayName,
        subjectParticipantId: glazer.participantId,
        metricLabel: `${fmt1(glazer.averageScore)}/5 AVG`,
        callout:
          glazer.tierCounts.S > 0
            ? `Handed out ${glazer.tierCounts.S} ${sLabel} crown${glazer.tierCounts.S === 1 ? '' : 's'} (${fmt1(glazer.averageScore)}/5 avg). Everybody eats.`
            : `Biggest optimist in the room at ${fmt1(glazer.averageScore)}/5 avg. Pure good vibes.`,
      });
    }

    // 3. Wildest Hot Take (prefer eligible full-ballot voters so 1-item snipers cannot hijack)
    type HotTakeCandidate = {
      participantId: string;
      displayName: string;
      itemId: string;
      itemName: string;
      playerTier: TierKey;
      roomTier: TierKey;
      roomMean: number;
      delta: number;
      otherMean: number;
      itemVotes: ItemPlayerVote[];
    };

    const pickWildestHotTake = (restrictToEligible: boolean): HotTakeCandidate | null => {
      let best: HotTakeCandidate | null = null;
      for (const itemConsensus of multiVoteItems) {
        if (itemConsensus.mean === null || !itemConsensus.consensusTier) continue;
        const exactMean =
          itemConsensus.votes.reduce((acc, v) => acc + v.score, 0) / itemConsensus.votes.length;
        for (const vote of itemConsensus.votes) {
          if (restrictToEligible && !eligibleIds.has(vote.participantId)) continue;
          const delta = Math.abs(vote.score - exactMean);
          if (delta <= 1e-9) continue;
          const otherSum =
            itemConsensus.votes.reduce((acc, v) => acc + v.score, 0) - vote.score;
          const otherMean = otherSum / (itemConsensus.votes.length - 1);
          const otherDelta = Math.abs(vote.score - otherMean);
          const bestOtherDelta = best
            ? Math.abs(TIER_WEIGHTS[best.playerTier] - best.otherMean)
            : -1;

          const isStrictlyBetter =
            !best ||
            delta > best.delta + 1e-9 ||
            (Math.abs(delta - best.delta) <= 1e-9 &&
              (otherDelta > bestOtherDelta + 1e-9 ||
                (Math.abs(otherDelta - bestOtherDelta) <= 1e-9 &&
                  vote.score < TIER_WEIGHTS[best.playerTier])));

          if (isStrictlyBetter) {
            best = {
              participantId: vote.participantId,
              displayName: vote.displayName,
              itemId: itemConsensus.item.id,
              itemName: itemConsensus.item.name,
              playerTier: vote.tier,
              roomTier: itemConsensus.consensusTier,
              roomMean: itemConsensus.mean,
              delta,
              otherMean,
              itemVotes: itemConsensus.votes,
            };
          }
        }
      }
      return best;
    };

    const bestHotTake =
      (eligibleIds.size >= 2 ? pickWildestHotTake(true) : null) ?? pickWildestHotTake(false);

    if (bestHotTake && bestHotTake.delta > 0) {
      if (bestHotTake.itemVotes.length === 2) {
        // 2-player clash: frame head-to-head instead of blaming only the lower voter
        const highVote = bestHotTake.itemVotes[0]!;
        const lowVote = bestHotTake.itemVotes[1]!;
        const tierGap = Math.abs(highVote.score - lowVote.score);
        const highLabel = getTierLabel(tierConfigs, highVote.tier);
        const lowLabel = getTierLabel(tierConfigs, lowVote.tier);
        superlatives.push({
          id: 'wildestHotTake',
          title: 'Wildest Hot Take',
          tag: 'HEAD-TO-HEAD CLASH',
          subjectName: `${highVote.displayName} (${highLabel}) vs. ${lowVote.displayName} (${lowLabel})`,
          subjectItemId: bestHotTake.itemId,
          metricLabel: `${tierGap} TIER${tierGap === 1 ? '' : 'S'} APART`,
          callout: `"${bestHotTake.itemName}" split you two by ${tierGap} tier${tierGap === 1 ? '' : 's'} — ${highVote.displayName} (${highLabel}) vs. ${lowVote.displayName} (${lowLabel}).`,
        });
      } else {
        const pTierLabel = getTierLabel(tierConfigs, bestHotTake.playerTier);
        const rTierLabel = getTierLabel(tierConfigs, bestHotTake.roomTier);
        const tierGap = Math.abs(
          TIER_WEIGHTS[bestHotTake.playerTier] - TIER_WEIGHTS[bestHotTake.roomTier]
        );
        superlatives.push({
          id: 'wildestHotTake',
          title: 'Wildest Hot Take',
          tag: 'MOST CONTRARIAN PICK',
          subjectName: bestHotTake.displayName,
          subjectParticipantId: bestHotTake.participantId,
          subjectItemId: bestHotTake.itemId,
          metricLabel:
            tierGap >= 1
              ? `${tierGap} TIER${tierGap === 1 ? '' : 'S'} OFF`
              : `${fmt1(bestHotTake.delta)} OFF`,
          callout: `Put "${bestHotTake.itemName}" in ${pTierLabel} while the squad went ${rTierLabel} (${fmt1(bestHotTake.roomMean)}/5).`,
        });
      }
    }

    // 4. Room Hive-Mind (from eligible pool; NEVER break identical MAE + placedCount ties alphabetically)
    const hiveCandidates =
      multiVoteItems.length > 0
        ? awardPool.filter((p) =>
            multiVoteItems.some((item) =>
              item.votes.some((v) => v.participantId === p.participantId)
            )
          )
        : awardPool;

    if (hiveCandidates.length >= 2) {
      const sortedHive = [...hiveCandidates].sort((a, b) => {
        if (Math.abs(a.maeFromConsensus - b.maeFromConsensus) > 1e-9) {
          return a.maeFromConsensus - b.maeFromConsensus;
        }
        return b.placedCount - a.placedCount;
      });
      const top = sortedHive[0]!;
      const runnerUp = sortedHive[1]!;
      const isDeadTie =
        Math.abs(top.maeFromConsensus - runnerUp.maeFromConsensus) <= 1e-9 &&
        top.placedCount === runnerUp.placedCount;

      if (!isDeadTie) {
        const syncPct = Math.max(
          0,
          Math.min(100, Math.round((1 - top.maeFromConsensus / 2.5) * 100))
        );
        superlatives.push({
          id: 'hiveMind',
          title: 'Room Hive-Mind',
          tag: top.maeFromConsensus <= 0.35 ? 'NPC TASTE' : 'SQUAD MIRROR',
          subjectName: top.displayName,
          subjectParticipantId: top.participantId,
          metricLabel: top.maeFromConsensus <= 0.35 ? 'NPC TASTE' : `${syncPct}% IN SYNC`,
          callout:
            top.maeFromConsensus <= 0.35
              ? `Practically IS the group chat average — certified NPC taste.`
              : `Closest ballot to the final board (${fmt1(top.maeFromConsensus)} tiers off on average).`,
        });
      }
    }
  }

  // 5. Most Polarizing Item & 6. Unanimous Lock
  const rankedItems = Object.values(itemsById).filter((c) => c.voteCount > 0 && c.mean !== null);
  const candidates = multiVoteItems.length > 0 ? multiVoteItems : rankedItems;

  if (candidates.length > 0) {
    const polarizing = [...candidates].sort((a, b) => {
      if (b.stdDev !== a.stdDev) return b.stdDev - a.stdDev;
      if (b.spread !== a.spread) return b.spread - a.spread;
      return a.poolIndex - b.poolIndex;
    })[0]!;

    const minVote = polarizing.votes[polarizing.votes.length - 1];
    const maxVote = polarizing.votes[0];
    superlatives.push({
      id: 'mostPolarizing',
      title: 'Most Polarizing',
      tag: 'WAR ZONE ITEM',
      subjectName: polarizing.item.name,
      subjectItemId: polarizing.item.id,
      metricLabel:
        polarizing.spread > 0 && maxVote && minVote
          ? `${maxVote.tier} VS ${minVote.tier} SPLIT`
          : 'UNANIMOUS',
      callout:
        polarizing.spread > 0 && maxVote && minVote
          ? `Tore the room apart — ${polarizing.spread} tier${polarizing.spread === 1 ? '' : 's'} between ${getTierLabel(tierConfigs, maxVote.tier)} and ${getTierLabel(tierConfigs, minVote.tier)}.`
          : `Zero drama here — everyone parked "${polarizing.item.name}" in the exact same tier.`,
    });

    const lockPool =
      candidates.length >= 2
        ? candidates.filter((c) => c.item.id !== polarizing.item.id)
        : candidates;
    const locked = [...lockPool].sort((a, b) => {
      if (a.stdDev !== b.stdDev) return a.stdDev - b.stdDev;
      const meanDiff = (b.mean ?? 0) - (a.mean ?? 0);
      if (Math.abs(meanDiff) > 1e-9) return meanDiff;
      return a.poolIndex - b.poolIndex;
    })[0]!;

    const lockedTierLabel = locked.consensusTier
      ? getTierLabel(tierConfigs, locked.consensusTier)
      : 'Ranked';
    superlatives.push({
      id: 'unanimousLock',
      title: 'Unanimous Lock',
      tag: locked.stdDev === 0 && locked.voteCount >= 2 ? '100% AGREEMENT' : 'TIGHTEST CONSENSUS',
      subjectName: locked.item.name,
      subjectItemId: locked.item.id,
      metricLabel:
        locked.stdDev === 0
          ? `${lockedTierLabel.toUpperCase()} LOCK`
          : `${fmt1(locked.mean ?? 0)}/5 LOCK`,
      callout:
        locked.stdDev === 0 && locked.voteCount >= 2
          ? `All ${locked.voteCount} ballots stamped "${locked.item.name}" straight into ${lockedTierLabel}.`
          : `Tightest agreement on the board — locked in ${lockedTierLabel} (${fmt1(locked.mean ?? 0)}/5).`,
    });
  }

  return {
    tiers,
    unrankedItems,
    itemsById,
    participantStats,
    superlatives,
    activeBallotCount: activeBallots.length,
    totalVotesCast,
    averageAgreementPct,
  };
}

export function computePackCrowdMean(
  seedMean: number,
  seedVotes: number,
  liveAgg?: { scoreSum: number; voteCount: number }
): { mean: number; votes: number; tier: TierKey } {
  const baseSum = seedMean * seedVotes;
  const totalVotes = seedVotes + (liveAgg?.voteCount ?? 0);
  const totalSum = baseSum + (liveAgg?.scoreSum ?? 0);
  const exactMean = totalVotes > 0 ? totalSum / totalVotes : seedMean;
  return {
    mean: round2(exactMean),
    votes: totalVotes,
    tier: scoreToTier(exactMean),
  };
}

export function computeSoloVsCrowd(
  pack: StarterPack,
  placements: BallotPlacements,
  liveStats?: PackCrowdStatsDoc | null,
  imageMap?: Record<string, string>
): SoloCrowdComparison {
  const crowdTiers: Record<TierKey, SoloItemDiff[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };
  const playerTiers: Record<TierKey, SoloItemDiff[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };

  let placedCount = 0;
  let exactMatches = 0;
  let absDeltaSum = 0;
  let wildestTake: SoloCrowdComparison['wildestTake'] = null;

  const diffs: SoloItemDiff[] = pack.items.map((seed) => {
    const liveAgg = liveStats?.items?.[seed.id];
    const crowd = computePackCrowdMean(seed.seedMean, seed.seedVotes, liveAgg);
    const playerTier = placements[seed.id] ?? null;
    const playerScore = playerTier ? TIER_WEIGHTS[playerTier] : null;
    const delta = playerScore !== null ? round2(playerScore - crowd.mean) : null;

    const item: TierItem = {
      id: seed.id,
      name: seed.name,
      subtitle: seed.subtitle,
      imageUrl: imageMap?.[seed.id] ?? seed.imageUrl,
      imageFit: seed.imageFit,
    };

    const diff: SoloItemDiff = {
      item,
      playerTier,
      playerScore,
      crowdTier: crowd.tier,
      crowdMean: crowd.mean,
      crowdVotes: crowd.votes,
      delta,
    };

    crowdTiers[crowd.tier].push(diff);
    if (playerTier && playerScore !== null && delta !== null) {
      playerTiers[playerTier].push(diff);
      placedCount += 1;
      if (playerTier === crowd.tier) exactMatches += 1;
      const absDelta = Math.abs(delta);
      absDeltaSum += absDelta;
      if (!wildestTake || absDelta > wildestTake.delta + 1e-9) {
        wildestTake = {
          itemId: seed.id,
          itemName: seed.name,
          playerTier,
          crowdTier: crowd.tier,
          crowdMean: crowd.mean,
          delta: round2(absDelta),
        };
      }
    }

    return diff;
  });

  for (const key of TIER_KEYS) {
    crowdTiers[key].sort((a, b) => b.crowdMean - a.crowdMean || a.item.name.localeCompare(b.item.name));
    playerTiers[key].sort((a, b) => b.crowdMean - a.crowdMean || a.item.name.localeCompare(b.item.name));
  }

  const maeVsCrowd = placedCount > 0 ? round2(absDeltaSum / placedCount) : 0;
  const exactTierMatchPct = placedCount > 0 ? Math.round((exactMatches / placedCount) * 100) : 0;
  const contrarianScore = Math.min(100, Math.round((maeVsCrowd / 2.2) * 100));

  const agreement = describeSoloAgreement(contrarianScore);

  return {
    packId: pack.id,
    packTitle: pack.title,
    placedCount,
    totalItems: pack.items.length,
    contrarianScore,
    exactTierMatchPct,
    maeVsCrowd,
    agreementLabel: agreement.label,
    agreementSummary: agreement.summary,
    wildestTake,
    crowdTiers,
    playerTiers,
    diffs,
  };
}

function describeSoloAgreement(contrarianScore: number): { label: string; summary: string } {
  if (contrarianScore >= 72) {
    return {
      label: 'PURE CHAOS AGENT',
      summary: 'You woke up and chose maximum group-chat violence against the crowd.',
    };
  }
  if (contrarianScore >= 52) {
    return {
      label: 'CERTIFIED MENACE',
      summary: 'Multiple nuclear hot takes. Expect immediate group-chat outrage.',
    };
  }
  if (contrarianScore >= 32) {
    return {
      label: 'SPICY ANALYST',
      summary: 'Mostly sound fundamentals with a few bold hills you are ready to die on.',
    };
  }
  if (contrarianScore >= 16) {
    return {
      label: 'PLAYED IT SAFE',
      summary: 'Clean, defensible tiers that keep the war room civil.',
    };
  }
  return {
    label: 'NPC TASTE',
    summary: 'Played it super safe — your ballot practically copies the global crowd.',
  };
}

export interface CatalogItemMatch {
  item: TierItem;
  packId: string;
  seed: PackItemSeed;
}

export interface CustomCatalogMatchResult {
  matched: CatalogItemMatch[];
  unmatched: TierItem[];
  matchedPackIds: string[];
}

export function matchCustomBoardToCatalog(
  items: readonly TierItem[],
  packs: readonly StarterPack[] = STARTER_PACKS,
  sourcePackId?: string | null
): CustomCatalogMatchResult {
  const byId = new Map<string, { packId: string; seed: PackItemSeed }>();
  const byName = new Map<string, { packId: string; seed: PackItemSeed }>();
  const sourceById = new Map<string, { packId: string; seed: PackItemSeed }>();
  const sourceByName = new Map<string, { packId: string; seed: PackItemSeed }>();

  for (const pack of packs) {
    const isSource = Boolean(sourcePackId && pack.id === sourcePackId);
    for (const seed of pack.items) {
      const entry = { packId: pack.id, seed };
      if (!byId.has(seed.id)) byId.set(seed.id, entry);
      const normName = seed.name.trim().toLowerCase();
      if (normName && !byName.has(normName)) byName.set(normName, entry);
      if (isSource) {
        sourceById.set(seed.id, entry);
        if (normName && !sourceByName.has(normName)) sourceByName.set(normName, entry);
      }
    }
  }

  const matched: CatalogItemMatch[] = [];
  const unmatched: TierItem[] = [];
  const packIdSet = new Set<string>();

  for (const item of items) {
    const normName = item.name.trim().toLowerCase();
    const hit =
      sourceById.get(item.id) ??
      byId.get(item.id) ??
      (normName ? sourceByName.get(normName) : undefined) ??
      (normName ? byName.get(normName) : undefined);

    if (hit) {
      matched.push({ item, packId: hit.packId, seed: hit.seed });
      packIdSet.add(hit.packId);
    } else {
      unmatched.push(item);
    }
  }

  return {
    matched,
    unmatched,
    matchedPackIds: Array.from(packIdSet),
  };
}

export function computeCustomSoloVsCrowd(
  board: {
    title: string;
    items: readonly TierItem[];
    sourcePackId?: string | null;
  },
  placements: BallotPlacements,
  liveStatsByPackId: Record<string, PackCrowdStatsDoc | null | undefined> = {},
  packs: readonly StarterPack[] = STARTER_PACKS
): SoloCrowdComparison {
  const { matched, unmatched } = matchCustomBoardToCatalog(
    board.items,
    packs,
    board.sourcePackId
  );

  const crowdTiers: Record<TierKey, SoloItemDiff[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };
  const playerTiers: Record<TierKey, SoloItemDiff[]> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };

  let placedCount = 0;
  let exactMatches = 0;
  let absDeltaSum = 0;
  let wildestTake: SoloCrowdComparison['wildestTake'] = null;

  const diffs: SoloItemDiff[] = matched.map(({ item, packId, seed }) => {
    const liveAgg = liveStatsByPackId[packId]?.items?.[seed.id];
    const crowd = computePackCrowdMean(seed.seedMean, seed.seedVotes, liveAgg);
    const playerTier = placements[item.id] ?? null;
    const playerScore = playerTier ? TIER_WEIGHTS[playerTier] : null;
    const delta = playerScore !== null ? round2(playerScore - crowd.mean) : null;

    const hydratedItem: TierItem = {
      ...item,
      subtitle: item.subtitle ?? seed.subtitle,
      imageUrl: item.imageUrl ?? seed.imageUrl,
      imageFit: item.imageFit ?? seed.imageFit,
    };

    const diff: SoloItemDiff = {
      item: hydratedItem,
      playerTier,
      playerScore,
      crowdTier: crowd.tier,
      crowdMean: crowd.mean,
      crowdVotes: crowd.votes,
      delta,
    };

    crowdTiers[crowd.tier].push(diff);
    if (playerTier && playerScore !== null && delta !== null) {
      playerTiers[playerTier].push(diff);
      placedCount += 1;
      if (playerTier === crowd.tier) exactMatches += 1;
      const absDelta = Math.abs(delta);
      absDeltaSum += absDelta;
      if (!wildestTake || absDelta > wildestTake.delta + 1e-9) {
        wildestTake = {
          itemId: item.id,
          itemName: item.name,
          playerTier,
          crowdTier: crowd.tier,
          crowdMean: crowd.mean,
          delta: round2(absDelta),
        };
      }
    }

    return diff;
  });

  for (const key of TIER_KEYS) {
    crowdTiers[key].sort(
      (a, b) => b.crowdMean - a.crowdMean || a.item.name.localeCompare(b.item.name)
    );
    playerTiers[key].sort(
      (a, b) => b.crowdMean - a.crowdMean || a.item.name.localeCompare(b.item.name)
    );
  }

  const customItems: SoloCustomItemEntry[] = unmatched.map((item) => ({
    item,
    playerTier: placements[item.id] ?? null,
  }));

  const maeVsCrowd = placedCount > 0 ? round2(absDeltaSum / placedCount) : 0;
  const exactTierMatchPct = placedCount > 0 ? Math.round((exactMatches / placedCount) * 100) : 0;
  const contrarianScore = Math.min(100, Math.round((maeVsCrowd / 2.2) * 100));
  const agreement = describeSoloAgreement(contrarianScore);

  return {
    packId: board.sourcePackId ?? 'custom',
    packTitle: board.title || 'Custom Tier List',
    placedCount,
    totalItems: board.items.length,
    matchedItemCount: matched.length,
    customItems,
    contrarianScore,
    exactTierMatchPct,
    maeVsCrowd,
    agreementLabel: agreement.label,
    agreementSummary: agreement.summary,
    wildestTake,
    crowdTiers,
    playerTiers,
    diffs,
  };
}
