import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import {
  computeConsensusReport,
  computeSoloVsCrowd,
  computeTierWeights,
  isScoredTierPlacement,
} from '../../shared/consensus.js';
import {
  MAX_GUEST_ROOM_INLINE_ENCODED_CHARS,
  MAX_GUEST_ROOM_INLINE_IMAGES,
  validateRoomImageBudget,
} from '../../shared/imageUrl.js';
import { getStarterPack, selectQuickBrawlItems, STARTER_PACKS } from '../../shared/packs.js';
import { getDailySpotlight, GROUP_SUGGESTIONS } from '../../shared/suggestions.js';
import {
  DEFAULT_TIER_CONFIGS,
  PASS_TIER_KEY,
  type BallotPlacements,
  type FanPollSummary,
  type ParticipantRecord,
  type PublicParticipant,
  type ReactionChirp,
  type ReactionKind,
  type ReportRoomResponse,
  type RoomDocument,
  type RoomPrediction,
  type RoomPublicResponse,
  type SeriesPlayerStanding,
  type TierItem,
  type TierKey,
} from '../../shared/types.js';
import {
  clearSessionCookie,
  completeDiscordOAuth,
  completeTwitchOAuth,
  consumeDiscordExchangeCookie,
  consumeTwitchExchangeCookie,
  ensureGuestId,
  exchangeDiscordActivityCode,
  isLoopbackRemoteAddress,
  resolveRequestIdentity,
  signLocalDevToken,
  startDiscordOAuth,
  startTwitchOAuth,
  writeDiscordExchangeCookie,
  writeTwitchExchangeCookie,
  type RequestIdentity,
} from './auth.js';
import { LruCache } from './cache.js';
import { resolveImagesBatch, searchCatalogImages, suggestFromCatalogAndWiki } from './catalog.js';
import { getPublicConfig, type AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { getAdminAuth } from './firebaseAdmin.js';
import { getClientIp, logOperationalEvent } from './logger.js';
import { renderOgSvgToPng } from './ogRaster.js';
import {
  buildPageMeta,
  injectSeoIntoHtml,
  renderDefaultOgSvg,
  renderPackOgSvg,
  renderRobotsTxt,
  renderRoomOgSvg,
  renderSitemapXml,
} from './seo.js';
import { pruneRoomAuditUids } from './store/firestoreStore.js';
import {
  hashSeriesIdentity,
  toPublicTemplate,
  type DataStore,
  type RoomMutationOutcome,
  type StoredCommunityTemplate,
} from './store/types.js';
import {
  containsDisallowedLanguage,
  createRoomSchema,
  createTemplateSchema,
  discordActivityTokenSchema,
  fanVoteSchema,
  joinRoomSchema,
  kickParticipantSchema,
  lobbyLockSchema,
  localSignInSchema,
  lockBallotSchema,
  normalizeTierOrder,
  propBetSchema,
  reactionChirpSchema,
  rematchSchema,
  reportRoomSchema,
  reportTemplateSchema,
  resolveImagesSchema,
  saveBallotSchema,
  showtimeSchema,
  soloSubmitSchema,
  telemetrySchema,
} from './validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const SSR_ROOM_PATH_RE = /^\/r\/([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6})\/?$/i;
const MAX_PARTICIPANTS_PER_ROOM = 60;
const MAX_REACTIONS_PER_ROOM = 80;
const MAX_FAN_VOTES_PER_ROOM = 500;
const MAX_GUESTS_PER_IP_PER_ROOM = 3;
const CHIRP_COOLDOWN_MS = 2_000;
const REPORT_DELIST_THRESHOLD = 3;
const MAX_REPORT_HASHES_PER_ROOM = 50;
const TIMER_GRACE_MS = 1_500;
const GUEST_ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BLIND_OG_CACHE_TTL_MS = 15_000;

function isAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 6 || e.code === 'ALREADY_EXISTS' || e.code === 'already-exists') return true;
  if (typeof e.message === 'string' && /already exists/i.test(e.message)) return true;
  return false;
}

function generateRoomCode(length = 6): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

function slugItemId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return `item-${slug || 'entry'}-${idx + 1}`;
}

const MAX_SERIES_STANDINGS = 20;

function countScoredPlacements(
  room: Pick<RoomDocument, 'tiers'>,
  placements: BallotPlacements
): number {
  const validTiers = new Set<TierKey>(
    (room.tiers.length > 0 ? room.tiers : DEFAULT_TIER_CONFIGS).map((t) => t.key)
  );
  let count = 0;
  for (const value of Object.values(placements)) {
    if (isScoredTierPlacement(value, validTiers)) count += 1;
  }
  return count;
}

function countPassedPlacements(placements: BallotPlacements): number {
  let count = 0;
  for (const value of Object.values(placements)) {
    if (value === PASS_TIER_KEY) count += 1;
  }
  return count;
}

function hasAnyScoredVote(room: RoomDocument): boolean {
  return room.participants.some((p) => countScoredPlacements(room, p.placements) > 0);
}

function buildCrowdDeltaForReveal(
  room: RoomDocument
): RoomMutationOutcome['crowdDelta'] | undefined {
  if (!room.packId || room.crowdStatsApplied) return undefined;
  const pack = getStarterPack(room.packId);
  if (!pack) return undefined;
  const validPackItemIds = new Set(pack.items.map((i) => i.id));
  const activeTiers = room.tiers.length > 0 ? room.tiers : DEFAULT_TIER_CONFIGS;
  const validTiers = new Set<TierKey>(activeTiers.map((t) => t.key));
  const weights = computeTierWeights(activeTiers);

  const totals = new Map<string, { scoreSum: number; voteCount: number }>();
  for (const p of room.participants) {
    for (const [itemId, value] of Object.entries(p.placements)) {
      if (!validPackItemIds.has(itemId)) continue;
      if (!isScoredTierPlacement(value, validTiers)) continue;
      const prev = totals.get(itemId) ?? { scoreSum: 0, voteCount: 0 };
      prev.scoreSum += weights[value];
      prev.voteCount += 1;
      totals.set(itemId, prev);
    }
  }

  if (totals.size === 0) return undefined;
  return {
    packId: room.packId,
    itemScores: Array.from(totals.entries()).map(([itemId, agg]) => ({
      itemId,
      scoreSum: agg.scoreSum,
      voteCount: agg.voteCount,
    })),
  };
}

function buildCrowdDeltaForBallot(
  room: RoomDocument,
  placements: BallotPlacements
): RoomMutationOutcome['crowdDelta'] | undefined {
  if (!room.packId) return undefined;
  const pack = getStarterPack(room.packId);
  if (!pack) return undefined;
  const validPackItemIds = new Set(pack.items.map((i) => i.id));
  const activeTiers = room.tiers.length > 0 ? room.tiers : DEFAULT_TIER_CONFIGS;
  const validTiers = new Set<TierKey>(activeTiers.map((t) => t.key));
  const weights = computeTierWeights(activeTiers);

  const itemScores: Array<{ itemId: string; scoreSum: number; voteCount: number }> = [];
  for (const [itemId, value] of Object.entries(placements)) {
    if (!validPackItemIds.has(itemId)) continue;
    if (!isScoredTierPlacement(value, validTiers)) continue;
    itemScores.push({
      itemId,
      scoreSum: weights[value],
      voteCount: 1,
    });
  }
  if (itemScores.length === 0) return undefined;
  return {
    packId: room.packId,
    itemScores,
    roomIncrement: 0,
  };
}

function transitionToRevealed(
  room: RoomDocument,
  now: number
): RoomMutationOutcome['crowdDelta'] | undefined {
  if (room.phase === 'revealed') return undefined;
  room.phase = 'revealed';
  room.revealedAt = now;
  for (const p of room.participants) {
    if (!p.lockedIn && countScoredPlacements(room, p.placements) > 0) {
      p.lockedIn = true;
      p.lockedAt = now;
    }
  }
  const crowdDelta = buildCrowdDeltaForReveal(room);
  room.crowdStatsApplied = true;
  return crowdDelta;
}

function accumulateSeriesStandings(sourceRoom: RoomDocument): {
  seriesRound: number;
  seriesStandings: SeriesPlayerStanding[];
  seriesStandingKeys: string[];
} {
  const nextRound = (sourceRoom.seriesRound ?? 1) + 1;
  const rows: Array<{ key: string; standing: SeriesPlayerStanding }> = [];
  const prevStandings = Array.isArray(sourceRoom.seriesStandings) ? sourceRoom.seriesStandings : [];
  const prevKeys = Array.isArray(sourceRoom.seriesStandingKeys)
    ? sourceRoom.seriesStandingKeys
    : [];

  for (let i = 0; i < prevStandings.length; i += 1) {
    const s = prevStandings[i]!;
    const key = prevKeys[i] || hashSeriesIdentity('name', s.displayName);
    rows.push({ key, standing: { ...s } });
  }

  if (sourceRoom.phase === 'revealed') {
    const lockedParticipants = sourceRoom.participants.filter((p) => p.lockedIn);
    const report = computeConsensusReport(
      sourceRoom.items,
      lockedParticipants.map((p) => ({
        participantId: p.id,
        displayName: p.displayName,
        placements: p.placements,
      })),
      sourceRoom.tiers,
      sourceRoom.predictions
    );

    const activeParticipantIds = new Set(report.participantStats.map((ps) => ps.participantId));
    const awardsByParticipant = new Map<
      string,
      { awardsWon: number; hotTakes: number; psychics: number; haterCount: number }
    >();
    const bump = (pid: string) => {
      let cur = awardsByParticipant.get(pid);
      if (!cur) {
        cur = { awardsWon: 0, hotTakes: 0, psychics: 0, haterCount: 0 };
        awardsByParticipant.set(pid, cur);
      }
      return cur;
    };

    for (const award of report.superlatives) {
      if (!award.subjectParticipantId) continue;
      const tally = bump(award.subjectParticipantId);
      tally.awardsWon += 1;
      if (award.id === 'wildestHotTake') tally.hotTakes += 1;
      if (award.id === 'biggestHater') tally.haterCount += 1;
    }
    for (const psychic of report.psychicWinners) {
      const tally = bump(psychic.participantId);
      tally.psychics += 1;
      tally.awardsWon += 1;
    }

    for (const p of lockedParticipants) {
      if (!activeParticipantIds.has(p.id)) continue;
      const candidateKeys: string[] = [];
      if (p.uid && p.uid !== 'deleted') candidateKeys.push(hashSeriesIdentity('uid', p.uid));
      if (p.guestId) candidateKeys.push(hashSeriesIdentity('guest', p.guestId));
      const nameKey = hashSeriesIdentity('name', p.displayName);
      candidateKeys.push(nameKey);
      const primaryKey = candidateKeys[0]!;

      let matchIdx = rows.findIndex((r) => candidateKeys.includes(r.key));
      if (matchIdx < 0) {
        const normName = p.displayName.trim().toLowerCase();
        matchIdx = rows.findIndex(
          (r) => r.standing.displayName.trim().toLowerCase() === normName
        );
      }

      const tally = awardsByParticipant.get(p.id);
      if (matchIdx >= 0) {
        const entry = rows[matchIdx]!;
        // Upgrade name-based key to stronger uid/guest key when available
        if (entry.key.startsWith('n:') && !primaryKey.startsWith('n:')) {
          entry.key = primaryKey;
        }
        entry.standing.displayName = p.displayName;
        entry.standing.roundsPlayed += 1;
        if (tally) {
          entry.standing.awardsWon += tally.awardsWon;
          entry.standing.hotTakes += tally.hotTakes;
          entry.standing.psychics += tally.psychics;
          entry.standing.haterCount += tally.haterCount;
        }
      } else {
        rows.push({
          key: primaryKey,
          standing: {
            displayName: p.displayName,
            roundsPlayed: 1,
            awardsWon: tally?.awardsWon ?? 0,
            hotTakes: tally?.hotTakes ?? 0,
            psychics: tally?.psychics ?? 0,
            haterCount: tally?.haterCount ?? 0,
          },
        });
      }
    }
  }

  rows.sort(
    (a, b) =>
      b.standing.awardsWon - a.standing.awardsWon ||
      b.standing.psychics - a.standing.psychics ||
      b.standing.roundsPlayed - a.standing.roundsPlayed ||
      a.standing.displayName.localeCompare(b.standing.displayName)
  );
  const capped = rows.slice(0, MAX_SERIES_STANDINGS);
  return {
    seriesRound: nextRound,
    seriesStandings: capped.map((r) => r.standing),
    seriesStandingKeys: capped.map((r) => r.key),
  };
}

function findViewerParticipant(room: RoomDocument, identity: RequestIdentity) {
  if (identity.user) {
    const byUid = room.participants.find((p) => p.uid === identity.user!.uid);
    if (byUid) return byUid;
  }
  if (identity.guestId) {
    return room.participants.find((p) => p.guestId === identity.guestId) ?? null;
  }
  return null;
}

function getViewerVoterKey(identity: RequestIdentity): string | null {
  if (identity.user) return `uid:${identity.user.uid}`;
  if (identity.guestId) return `guest:${identity.guestId}`;
  return null;
}

function isRoomHost(room: RoomDocument, identity: RequestIdentity): boolean {
  if (identity.user && room.ownerUid && room.ownerUid === identity.user.uid) return true;
  if (identity.guestId && room.ownerGuestId && room.ownerGuestId === identity.guestId) return true;
  return false;
}

function sanitizePlacementsForRoom(
  room: Pick<RoomDocument, 'items' | 'tiers'>,
  placements: BallotPlacements
): BallotPlacements {
  const validItemIds = new Set(room.items.map((i) => i.id));
  const validTiers = new Set<TierKey>(
    (room.tiers.length > 0 ? room.tiers : DEFAULT_TIER_CONFIGS).map((t) => t.key)
  );
  const clean: BallotPlacements = {};
  for (const [itemId, value] of Object.entries(placements)) {
    if (!validItemIds.has(itemId)) continue;
    if (value === PASS_TIER_KEY || isScoredTierPlacement(value, validTiers)) {
      clean[itemId] = value;
    }
  }
  return clean;
}

function sanitizePlacementOrder(
  room: Pick<RoomDocument, 'items'>,
  order: string[] | undefined,
  placements: BallotPlacements
): string[] | undefined {
  if (!Array.isArray(order)) return undefined;
  const validIds = new Set(room.items.map((i) => i.id));
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (typeof id !== 'string' || !validIds.has(id) || seen.has(id) || !placements[id]) continue;
    seen.add(id);
    clean.push(id);
  }
  return clean;
}

function isUnlockedLateJoinParticipant(
  room: RoomDocument,
  seat: ParticipantRecord | null
): boolean {
  if (!seat || seat.lockedIn || seat.isHost) return false;
  if (room.phase !== 'revealed' || room.revealedAt === null) return false;
  return seat.joinedAt > room.revealedAt;
}

function computeLateJoinState(
  room: RoomDocument,
  identity: RequestIdentity,
  peek = false
): {
  viewerSeat: ParticipantRecord | null;
  isHost: boolean;
  lateJoinEligible: boolean;
  lateJoinBlind: boolean;
} {
  const viewerSeat = findViewerParticipant(room, identity);
  const isHost = isRoomHost(room, identity) || Boolean(viewerSeat?.isHost);
  const allowLateJoin = room.allowLateJoin !== false;
  const lateJoinEligible =
    room.phase === 'revealed' &&
    allowLateJoin &&
    !room.lobbyLocked &&
    !isHost &&
    (!viewerSeat || isUnlockedLateJoinParticipant(room, viewerSeat));
  const lateJoinBlind = lateJoinEligible && !(peek && !viewerSeat);
  return { viewerSeat, isHost, lateJoinEligible, lateJoinBlind };
}

export function serializeRoomForViewer(
  room: RoomDocument,
  identity: RequestIdentity,
  options?: { peek?: boolean }
): RoomPublicResponse {
  const isRevealed = room.phase === 'revealed';
  const { viewerSeat, isHost, lateJoinEligible, lateJoinBlind } = computeLateJoinState(
    room,
    identity,
    Boolean(options?.peek)
  );
  const showRevealData = isRevealed && !lateJoinBlind;
  const participantNamesById = new Map(room.participants.map((p) => [p.id, p.displayName]));

  // CRITICAL BLIND REDACTION: Never attach opponent placements, placementOrder, or predictions
  // when phase !== 'revealed' OR when viewer is in late-join blind mode.
  const participants: PublicParticipant[] = room.participants.map((p) => {
    const isYou = viewerSeat?.id === p.id;
    const passedCount = countPassedPlacements(p.placements);
    const base: PublicParticipant = {
      id: p.id,
      displayName: p.displayName,
      isHost: p.isHost,
      isYou,
      joinedAt: p.joinedAt,
      lockedIn: p.lockedIn,
      lockedAt: p.lockedAt,
      placedCount: countScoredPlacements(room, p.placements),
      ...(passedCount > 0 ? { passedCount } : {}),
    };
    if (showRevealData && p.lockedIn) {
      base.placements = { ...p.placements };
      if (Array.isArray(p.placementOrder) && p.placementOrder.length > 0) {
        base.placementOrder = [...p.placementOrder];
      }
    }
    return base;
  });

  const consensus = showRevealData
    ? computeConsensusReport(
        room.items,
        room.participants
          .filter((p) => p.lockedIn)
          .map((p) => ({
            participantId: p.id,
            displayName: p.displayName,
            placements: p.placements,
          })),
        room.tiers,
        room.predictions
      )
    : null;

  const reactionCounts: Record<ReactionKind, number> = {
    VALID: 0,
    CRIMINAL: 0,
    BASED: 0,
    RIGGED: 0,
  };
  const publicReactions: ReactionChirp[] = [];
  if (showRevealData) {
    for (const r of room.reactions) {
      reactionCounts[r.kind] = (reactionCounts[r.kind] ?? 0) + 1;
      const targetName =
        r.targetParticipantName ??
        (r.targetParticipantId ? (participantNamesById.get(r.targetParticipantId) ?? null) : null);
      publicReactions.push({
        id: r.id,
        kind: r.kind,
        authorName: r.authorName,
        authorKey: 'redacted',
        targetParticipantId: r.targetParticipantId ?? null,
        targetParticipantName: targetName,
        targetItemId: r.targetItemId ?? null,
        createdAt: r.createdAt,
      });
    }
  }

  let fanPoll: FanPollSummary | null = null;
  if (showRevealData) {
    const best: Record<string, number> = {};
    const unhinged: Record<string, number> = {};
    let totalBestVotes = 0;
    let totalUnhingedVotes = 0;
    const voterKey = getViewerVoterKey(identity);
    let myBest: string | null = null;
    let myUnhinged: string | null = null;

    for (const v of room.fanVotes) {
      if (v.category === 'best') {
        best[v.targetParticipantId] = (best[v.targetParticipantId] ?? 0) + 1;
        totalBestVotes += 1;
        if (voterKey && v.voterKey === voterKey) myBest = v.targetParticipantId;
      } else if (v.category === 'unhinged') {
        unhinged[v.targetParticipantId] = (unhinged[v.targetParticipantId] ?? 0) + 1;
        totalUnhingedVotes += 1;
        if (voterKey && v.voterKey === voterKey) myUnhinged = v.targetParticipantId;
      }
    }

    fanPoll = {
      best,
      unhinged,
      totalBestVotes,
      totalUnhingedVotes,
      myVotes: { best: myBest, unhinged: myUnhinged },
    };
  }

  const seriesRound = Math.max(1, room.seriesRound ?? 1);
  const publicSeriesStandings =
    showRevealData && seriesRound >= 2
      ? accumulateSeriesStandings(room).seriesStandings
      : Array.isArray(room.seriesStandings) && room.seriesStandings.length > 0
        ? room.seriesStandings.map((s) => ({ ...s }))
        : undefined;

  return {
    code: room.code,
    title: room.title,
    description: room.description,
    category: room.category,
    packId: room.packId,
    ...(room.quickBrawl ? { quickBrawl: true } : {}),
    isPublic: room.isPublic,
    allowLateJoin: room.allowLateJoin !== false,
    lobbyLocked: Boolean(room.lobbyLocked),
    ...(room.streamerMode ? { streamerMode: true } : {}),
    hostDisplayName: room.hostDisplayName,
    autoRevealWhenAllLocked: Boolean(room.autoRevealWhenAllLocked),
    autoRevealMinPlayers: Math.max(2, room.autoRevealMinPlayers ?? 2),
    tiers: room.tiers,
    items: room.items,
    phase: room.phase,
    timerSeconds: room.timerSeconds,
    timerStartedAt: room.timerStartedAt,
    timerEndsAt: room.timerEndsAt,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    revealedAt: room.revealedAt,
    clonedFromCode: room.clonedFromCode,
    nextRoomCode: room.nextRoomCode ?? null,
    nextRoomTitle: room.nextRoomTitle ?? null,
    showtimeStage: showRevealData ? (room.showtimeStage ?? null) : null,
    seriesRound,
    ...(publicSeriesStandings && publicSeriesStandings.length > 0
      ? { seriesStandings: publicSeriesStandings }
      : {}),
    version: room.version,
    serverNow: Date.now(),
    viewer: {
      isAuthenticated: Boolean(identity.user),
      isHost,
      participantId: viewerSeat?.id ?? null,
      displayName: viewerSeat?.displayName ?? identity.user?.displayName ?? null,
      lockedIn: viewerSeat?.lockedIn ?? false,
      lateJoinEligible,
      lateJoinBlind,
      placements: viewerSeat ? { ...viewerSeat.placements } : {},
      ...(viewerSeat?.placementOrder ? { placementOrder: [...viewerSeat.placementOrder] } : {}),
      prediction:
        viewerSeat && room.predictions?.[viewerSeat.id]
          ? { ...room.predictions[viewerSeat.id]! }
          : null,
    },
    progress: {
      joinedCount: room.participants.length,
      lockedCount: room.participants.filter((p) => p.lockedIn).length,
    },
    participants,
    consensus,
    reactions: publicReactions,
    reactionCounts,
    fanPoll,
  };
}

function slugifyTemplateTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'tier-list';
}

function buildContentSecurityPolicy(
  config: AppConfig,
  options?: { allowDiscordActivityFrame?: boolean }
): string {
  const scriptSrc = [
    "'self'",
    'https://apis.google.com',
    'https://accounts.google.com',
  ];
  const connectSrc = [
    "'self'",
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://www.googleapis.com',
    'https://*.firebaseapp.com',
    'https://upload.wikimedia.org',
    'https://thumb.wikimedia.org',
    ...(config.imageSearch?.openverseClientId && config.imageSearch?.openverseClientSecret
      ? ['https://api.openverse.org']
      : []),
  ];
  const frameSrc = [
    "'self'",
    'https://*.firebaseapp.com',
    'https://accounts.google.com',
  ];
  const frameAncestors = options?.allowDiscordActivityFrame
    ? "frame-ancestors 'self' https://discord.com https://*.discordsays.com"
    : "frame-ancestors 'none'";

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    frameAncestors,
    "form-action 'self' https://discord.com https://id.twitch.tv",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' https: data: blob:",
    `connect-src ${connectSrc.join(' ')}`,
    `frame-src ${frameSrc.join(' ')}`,
  ].join('; ');
}

function loadFrontendHtmlTemplate(frontendDistDir: string): string {
  const indexPath = path.join(frontendDistDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    return fs.readFileSync(indexPath, 'utf8');
  }
  return `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <!--SEO_HEAD-->
  </head>
  <body>
    <div id="root">Tier Brawl</div>
  </body>
</html>`;
}

export interface CreateAppOptions {
  config: AppConfig;
  store: DataStore;
  frontendDistDir?: string;
}

export function createApp({ config, store, frontendDistDir }: CreateAppOptions): express.Express {
  const app = express();
  // Never blindly trust 2 hops so direct *.run.app access cannot spoof X-Forwarded-For;
  // client IP derivation explicitly handles Firebase Hosting's 2nd hop only for verified public hosts.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const resolvedDistDir =
    frontendDistDir ?? path.resolve(__dirname, '../../../dist/frontend');
  const htmlTemplate = loadFrontendHtmlTemplate(resolvedDistDir);
  const cspHeader = buildContentSecurityPolicy(config);
  const discordActivityCspHeader = buildContentSecurityPolicy(config, {
    allowDiscordActivityFrame: true,
  });
  // Ephemeral per-process HMAC secret for local dev tokens (strictly null outside memory-only non-prod local mode)
  const localAuthSecret =
    config.authMode === 'local' && !config.isProd && config.storageMode === 'memory'
      ? crypto.randomBytes(32).toString('hex')
      : null;

  // Allowed public hosts & CSRF origins
  const allowedPublicHosts = new Set<string>([
    `${config.gcpProjectId}.web.app`.toLowerCase(),
    `${config.gcpProjectId}.firebaseapp.com`.toLowerCase(),
  ]);
  try {
    allowedPublicHosts.add(new URL(config.appOrigin).hostname.toLowerCase());
  } catch {
    // Ignore malformed origin in tests
  }
  if (config.appDomain) {
    const bare = config.appDomain.replace(/^www\./i, '').toLowerCase();
    allowedPublicHosts.add(bare);
    allowedPublicHosts.add(`www.${bare}`);
  }

  function extractForwardedHost(req: Request): string {
    const raw = req.headers['x-forwarded-host'];
    const first = (Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '')).split(',')[0] ?? '';
    return first.trim().toLowerCase().replace(/:\d+$/, '');
  }

  function extractRawHost(req: Request): string {
    return String(req.headers.host ?? '')
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, '');
  }

  function resolveRequestClientIp(req: Request): string {
    if (!config.isProd) {
      return getClientIp(req, 1);
    }
    const fwdHost = extractForwardedHost(req);
    const viaFirebaseHosting = Boolean(
      fwdHost &&
        (allowedPublicHosts.has(fwdHost) ||
          fwdHost.endsWith('.web.app') ||
          fwdHost.endsWith('.firebaseapp.com'))
    );
    return getClientIp(req, viaFirebaseHosting ? 2 : 1);
  }

  // Block or redirect direct *.run.app traffic in production (except /api/health probes)
  // so clients cannot bypass Firebase Hosting CDN or spoof 2-hop trust-proxy chains.
  if (config.isProd) {
    app.use((req, res, next) => {
      if (req.path === '/api/health') return next();
      const effectiveHost = extractForwardedHost(req) || extractRawHost(req);
      if (effectiveHost.endsWith('.run.app')) {
        if ((req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api/')) {
          res.redirect(301, `${config.appOrigin}${req.originalUrl}`);
          return;
        }
        next(
          new HttpError(
            403,
            'DIRECT_ORIGIN_BLOCKED',
            `Direct Cloud Run access is disabled. Use ${config.appOrigin}.`
          )
        );
        return;
      }
      next();
    });
  }

  // Core middleware: tight 16kb JSON limit everywhere except room/template creation & rematch
  app.use(compression());
  const smallJsonParser = express.json({ limit: '16kb' });
  const largeJsonParser = express.json({ limit: '700kb' });
  app.use((req, res, next) => {
    if (
      req.method === 'POST' &&
      (req.path === '/api/rooms' ||
        req.path === '/api/templates' ||
        /^\/api\/rooms\/[^/]+\/rematch$/i.test(req.path))
    ) {
      largeJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  // Request ID & Security Headers (strictly permit Discord iframe embedding ONLY on /discord-activity)
  app.use((req, res, next) => {
    const reqId = crypto.randomBytes(8).toString('hex');
    const isDiscordActivityRoute =
      req.path === '/discord-activity' || req.path.startsWith('/discord-activity/');
    res.locals.requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!isDiscordActivityRoute) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      isDiscordActivityRoute ? discordActivityCspHeader : cspHeader
    );
    if (config.isProd) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // CSRF Origin validation for mutating API requests
  const allowedOrigins = new Set<string>([
    config.appOrigin,
    `https://${config.gcpProjectId}.web.app`,
    `https://${config.gcpProjectId}.firebaseapp.com`,
  ]);
  if (config.appDomain) {
    const bare = config.appDomain.replace(/^www\./i, '');
    allowedOrigins.add(`https://${bare}`);
    allowedOrigins.add(`https://www.${bare}`);
  }
  if (!config.isProd) {
    allowedOrigins.add('http://localhost:5173');
    allowedOrigins.add('http://127.0.0.1:5173');
    allowedOrigins.add('http://localhost:8080');
    allowedOrigins.add('http://127.0.0.1:8080');
    allowedOrigins.add('http://localhost:4190');
    allowedOrigins.add('http://127.0.0.1:4190');
  }

  app.use('/api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    const host = req.headers.host;
    const dynamicAllowed = new Set(allowedOrigins);
    if (host) {
      const hostNoPort = host.toLowerCase().replace(/:\d+$/, '');
      if (!config.isProd || !hostNoPort.endsWith('.run.app')) {
        dynamicAllowed.add(`https://${host}`);
      }
      if (!config.isProd) dynamicAllowed.add(`http://${host}`);
    }

    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    if (originHeader) {
      if (!dynamicAllowed.has(originHeader)) {
        return next(new HttpError(403, 'CSRF_BLOCKED', 'Cross-origin request blocked.'));
      }
      return next();
    }

    if (refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin;
        if (!dynamicAllowed.has(refOrigin)) {
          return next(new HttpError(403, 'CSRF_BLOCKED', 'Cross-origin referer blocked.'));
        }
        return next();
      } catch {
        return next(new HttpError(403, 'CSRF_BLOCKED', 'Invalid referer header.'));
      }
    }

    const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
    const hasXhr = req.headers['x-requested-with'] === 'TIERBRAWL';
    const isJson = Boolean(req.headers['content-type']?.includes('application/json'));
    if (hasBearer || hasXhr || (config.isTest && isJson)) {
      return next();
    }

    return next(
      new HttpError(403, 'CSRF_REQUIRED', 'Missing Origin or X-Requested-With header.')
    );
  });

  // Rate limiters
  const makeLimiter = (windowMs: number, max: number) =>
    rateLimit({
      windowMs,
      max: config.isTest ? max * 20 : max,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => resolveRequestClientIp(req),
      validate: {
        xForwardedForHeader: false,
        trustProxy: false,
        keyGeneratorIpFallback: false,
      },
      skip: () => process.env.DISABLE_RATE_LIMIT === '1',
      handler: (_req, res) => {
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please slow down and try again shortly.',
          },
        });
      },
    });

  const createRoomLimiter = makeLimiter(15 * 60 * 1000, 20);
  const guestCreateRoomLimiter = makeLimiter(60 * 60 * 1000, 5);
  const authJoinLimiter = makeLimiter(15 * 60 * 1000, 60);
  const ballotLimiter = makeLimiter(5 * 60 * 1000, 180);
  const soloLimiter = makeLimiter(15 * 60 * 1000, 15);
  const roomReadLimiter = makeLimiter(5 * 60 * 1000, 300);
  const ssrRoomReadLimiter = makeLimiter(5 * 60 * 1000, 120);
  const socialLimiter = makeLimiter(5 * 60 * 1000, 60);
  const reportRoomLimiter = makeLimiter(15 * 60 * 1000, 20);
  const catalogLimiter = makeLimiter(5 * 60 * 1000, 90);
  const telemetryLimiter = makeLimiter(5 * 60 * 1000, 120);

  // Per-(IP, roomCode) distinct-guest anti-stuffing cap (max 3 distinct guests per IP per room)
  const roomIpGuestTracker = new LruCache<string, Set<string>>(4_000, 2 * 60 * 60 * 1000);
  // Per-(roomCode, authorKey) 2-second chirp cooldown cache
  const chirpCooldownTracker = new LruCache<string, number>(8_000, 10_000);

  function assertIpRoomGuestCapacity(
    req: Request,
    roomCode: string,
    existingGuestId: string | null
  ): void {
    if (process.env.DISABLE_RATE_LIMIT === '1') return;
    const ip = resolveRequestClientIp(req);
    const key = `${ip}:${roomCode}`;
    const seen = roomIpGuestTracker.get(key);
    if (!seen) return;
    if (existingGuestId && seen.has(existingGuestId)) return;
    if (seen.size >= MAX_GUESTS_PER_IP_PER_ROOM) {
      throw new HttpError(
        429,
        'IP_GUEST_CAP_EXCEEDED',
        'Too many guest sessions from this network for this room. Sign in with Google or Discord to participate.'
      );
    }
  }

  function recordIpRoomGuest(req: Request, roomCode: string, guestId: string): void {
    if (process.env.DISABLE_RATE_LIMIT === '1') return;
    const ip = resolveRequestClientIp(req);
    const key = `${ip}:${roomCode}`;
    let seen = roomIpGuestTracker.get(key);
    if (!seen) {
      seen = new Set<string>();
      roomIpGuestTracker.set(key, seen);
    }
    seen.add(guestId);
  }

  // Async route helper
  const asyncHandler =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };

  const applyLimiter = (
    limiter: ReturnType<typeof makeLimiter>,
    req: Request,
    res: Response
  ): Promise<boolean> =>
    new Promise((resolve, reject) => {
      limiter(req, res, (err?: unknown) => {
        if (err) reject(err);
        else resolve(!res.headersSent);
      });
    });

  async function resolveContext(
    req: Request,
    options?: { checkRevoked?: boolean }
  ): Promise<{ identity: RequestIdentity }> {
    const identity = await resolveRequestIdentity(req, config, {
      checkRevoked: options?.checkRevoked,
      localAuthSecret,
    });
    return { identity };
  }

  function logEvt(
    res: Response,
    extra: Parameters<typeof logOperationalEvent>[0]
  ): void {
    logOperationalEvent({
      ...extra,
      requestId: String(res.locals.requestId ?? ''),
    });
  }

  // ---- Health & Public Config ----
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'tierbrawl',
      storageMode: config.storageMode,
      authMode: config.authMode,
      now: Date.now(),
    });
  });

  app.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(getPublicConfig(config));
  });

  // ---- Account & Auth ----
  app.get(
    '/api/me',
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req, { checkRevoked: true });
      res.setHeader('Cache-Control', 'private, no-store');

      if (!identity.user) {
        res.json({
          authenticated: false,
          user: null,
          hasGuestSession: Boolean(identity.guestId),
        });
        return;
      }

      const profile = await store.upsertUserProfile(identity.user.uid, {
        displayName: identity.user.displayName,
        email: identity.user.email,
        providerIds: identity.user.providerIds,
      });

      res.json({
        authenticated: true,
        user: {
          uid: profile.uid,
          displayName: profile.displayName,
          email: profile.email,
          providerIds: profile.providerIds,
          createdAt: profile.createdAt,
        },
        hasGuestSession: Boolean(identity.guestId),
      });
    })
  );

  app.delete(
    '/api/me',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req, { checkRevoked: true });
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in required to delete your account.');
      }

      const { roomsAnonymized } = await store.deleteAndAnonymizeAccount(
        identity.user.uid,
        identity.guestId
      );

      if (config.authMode === 'firebase') {
        try {
          await getAdminAuth(config.gcpProjectId).deleteUser(identity.user.uid);
        } catch (err) {
          const errCode = (err as { code?: unknown } | null)?.code;
          if (errCode !== 'auth/user-not-found') {
            throw err;
          }
        }
      }

      const confirmationCode = `DEL-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const now = Date.now();
      await store.saveDeletionConfirmation({
        confirmationCode,
        provider: 'self',
        status: 'completed',
        requestedAt: now,
        completedAt: now,
        roomsAnonymized,
      });

      clearSessionCookie(res, config);

      // Zero PII in account.deleted logs (no uid, email, ip, or guestId)
      logEvt(res, {
        event: 'account.deleted',
        meta: { roomsAnonymized, confirmationCode },
      });

      res.json({
        deleted: true,
        roomsAnonymized,
        confirmationCode,
      });
    })
  );

  app.post(
    '/api/auth/claim-guest',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req, { checkRevoked: true });
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in required to claim guest session.');
      }

      if (!identity.guestId) {
        res.json({ claimed: false, roomsClaimed: 0, votesMigrated: 0, duplicateVotesDropped: 0 });
        return;
      }

      await store.upsertUserProfile(identity.user.uid, {
        displayName: identity.user.displayName,
        email: identity.user.email,
        providerIds: identity.user.providerIds,
      });

      const outcome = await store.claimGuestToAccount(
        identity.guestId,
        identity.user.uid,
        identity.user.displayName
      );

      clearSessionCookie(res, config);

      logEvt(res, {
        event: 'auth.guest_claimed',
        meta: { ...outcome },
      });

      res.json({ claimed: true, ...outcome });
    })
  );

  // ---- Local Dev Auth (strictly loopback + memory-only + non-production; omitted in Firebase mode) ----
  if (localAuthSecret) {
    app.post(
      '/api/auth/local-signin',
      authJoinLimiter,
      asyncHandler(async (req, res) => {
        if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
          throw new HttpError(
            403,
            'LOOPBACK_REQUIRED',
            'Local dev sign-in is restricted to loopback connections.'
          );
        }
        const parsed = localSignInSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new HttpError(
            400,
            'INVALID_INPUT',
            parsed.error.issues[0]?.message ?? 'Invalid local dev sign-in request.',
            parsed.error.flatten()
          );
        }
        const { provider, displayName } = parsed.data;
        const defaultName =
          provider === 'discord'
            ? 'Discord Host'
            : provider === 'twitch'
              ? 'Twitch Host'
              : 'Google Host';
        const cleanName = (displayName?.trim() || defaultName).slice(0, 32);
        const slug =
          cleanName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 24) || 'user';
        const uid = `local-${provider}-${slug}`;
        const email = `${slug}.${provider}@tierbrawl.local`;
        const providerIds =
          provider === 'discord'
            ? ['discord']
            : provider === 'twitch'
              ? ['twitch']
              : ['google.com'];

        const token = signLocalDevToken(
          { uid, displayName: cleanName, email, providerIds },
          localAuthSecret
        );

        await store.upsertUserProfile(uid, {
          displayName: cleanName,
          email,
          providerIds,
        });

        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
          token,
          user: { uid, displayName: cleanName, email, providerIds },
        });
      })
    );
  }

  // ---- Discord OAuth2 (PKCE S256 + single-use HttpOnly cookie exchange) ----
  app.get(
    '/api/auth/discord/start',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const url = startDiscordOAuth(req, res, identity.session, config);
      res.setHeader('Cache-Control', 'private, no-store');
      res.redirect(302, url);
    })
  );

  app.get(
    '/api/auth/discord/callback',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const result = await completeDiscordOAuth(req, res, identity.session, config);
      await store.upsertUserProfile(result.uid, {
        displayName: result.displayName,
        email: result.email,
        providerIds: ['discord'],
      });
      // Deliver custom token via 60s single-use encrypted HttpOnly __session cookie (never URL fragment)
      writeDiscordExchangeCookie(
        res,
        result.clearedSession,
        { customToken: result.customToken, nextPath: result.nextPath },
        config
      );
      logEvt(res, { event: 'auth.discord_signin' });
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.redirect(302, '/auth/discord-complete');
    })
  );

  app.post(
    '/api/auth/discord/exchange',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const exchanged = consumeDiscordExchangeCookie(res, identity.session, config);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(exchanged);
    })
  );

  // ---- Twitch OAuth2 / OIDC (PKCE S256 + single-use HttpOnly cookie exchange) ----
  app.get(
    '/api/auth/twitch/start',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const url = startTwitchOAuth(req, res, identity.session, config);
      res.setHeader('Cache-Control', 'private, no-store');
      res.redirect(302, url);
    })
  );

  app.get(
    '/api/auth/twitch/callback',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const result = await completeTwitchOAuth(req, res, identity.session, config);
      if (result.cancelled) {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.redirect(302, result.nextPath);
        return;
      }
      await store.upsertUserProfile(result.uid, {
        displayName: result.displayName,
        email: result.email,
        providerIds: ['twitch'],
      });
      // Deliver custom token via 60s single-use encrypted HttpOnly __session cookie (never URL fragment)
      writeTwitchExchangeCookie(
        res,
        result.clearedSession,
        { customToken: result.customToken, nextPath: result.nextPath },
        config
      );
      logEvt(res, { event: 'auth.twitch_signin' });
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.redirect(302, '/auth/twitch-complete');
    })
  );

  app.post(
    '/api/auth/twitch/exchange',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const exchanged = consumeTwitchExchangeCookie(res, identity.session, config);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(exchanged);
    })
  );

  app.post(
    '/api/auth/discord/activity-token',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const parsed = discordActivityTokenSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? 'Authorization code is required.'
        );
      }
      const exchanged = await exchangeDiscordActivityCode(
        parsed.data.code,
        config,
        localAuthSecret
      );
      await store.upsertUserProfile(exchanged.uid, {
        displayName: exchanged.displayName,
        email: exchanged.email,
        providerIds: ['discord'],
      });
      logEvt(res, {
        event: 'auth.discord_activity_token',
        meta: { mode: exchanged.mode },
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        accessToken: exchanged.accessToken,
        customToken: exchanged.customToken,
        displayName: exchanged.displayName,
        mode: exchanged.mode,
      });
    })
  );

  // ---- Discovery, Packs & Solo Mode ----
  app.get(
    '/api/packs',
    asyncHandler(async (_req, res) => {
      const spotlight = getDailySpotlight();
      const statsById = await store.getAllPackCrowdStats(STARTER_PACKS.map((p) => p.id));

      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({
        spotlight: {
          dateKey: spotlight.dateKey,
          packId: spotlight.pack.id,
          promptHook: spotlight.promptHook,
        },
        packs: STARTER_PACKS.map((p) => ({
          ...p,
          crowdMeta: {
            roomsCompleted: statsById[p.id]?.roomsCompleted ?? 0,
            soloCompleted: statsById[p.id]?.soloCompleted ?? 0,
          },
        })),
        suggestions: GROUP_SUGGESTIONS,
      });
    })
  );

  app.get(
    '/api/packs/:packId',
    asyncHandler(async (req, res) => {
      const pack = getStarterPack(String(req.params.packId ?? ''));
      if (!pack) {
        throw new HttpError(404, 'PACK_NOT_FOUND', 'Starter pack not found.');
      }
      const crowdStats = await store.getPackCrowdStats(pack.id);
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({ pack, crowdStats });
    })
  );

  app.post(
    '/api/solo/:packId/score',
    soloLimiter,
    asyncHandler(async (req, res) => {
      const pack = getStarterPack(String(req.params.packId ?? ''));
      if (!pack) {
        throw new HttpError(404, 'PACK_NOT_FOUND', 'Starter pack not found.');
      }
      const parsed = soloSubmitSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid solo ballot placements.', parsed.error.flatten());
      }

      const validIds = new Set(pack.items.map((i) => i.id));
      const cleanPlacements: BallotPlacements = {};
      const scoredPlacements: Record<string, TierKey> = {};
      for (const [id, value] of Object.entries(parsed.data.placements)) {
        if (!validIds.has(id)) continue;
        cleanPlacements[id] = value;
        if (isScoredTierPlacement(value)) {
          scoredPlacements[id] = value;
        }
      }
      if (Object.keys(scoredPlacements).length === 0) {
        throw new HttpError(400, 'EMPTY_BALLOT', 'Rank at least one item to compare with the crowd.');
      }

      const updatedStats = parsed.data.recordVote
        ? await store.recordSoloPackSubmission(pack.id, scoredPlacements)
        : ((await store.getPackCrowdStats(pack.id)) ?? {
            packId: pack.id,
            roomsCompleted: 0,
            soloCompleted: 0,
            updatedAt: Date.now(),
            items: {},
          });
      const comparison = computeSoloVsCrowd(pack, cleanPlacements, updatedStats);

      if (parsed.data.recordVote) {
        logEvt(res, {
          event: 'solo.ballot_scored',
          packId: pack.id,
          meta: {
            contrarianScore: comparison.contrarianScore,
            exactTierMatchPct: comparison.exactTierMatchPct,
            placedCount: comparison.placedCount,
          },
        });
      }

      res.json({ comparison, crowdStats: updatedStats });
    })
  );

  // ---- Smart Autocomplete & Wikimedia Image Resolution ----
  app.get(
    '/api/catalog/suggest',
    catalogLimiter,
    asyncHandler(async (req, res) => {
      const q = String(req.query.q ?? '').trim().slice(0, 80);
      if (!q) {
        res.json({ suggestions: [] });
        return;
      }
      const suggestions = await suggestFromCatalogAndWiki(q);
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.json({ suggestions });
    })
  );

  app.post(
    '/api/catalog/resolve-images',
    catalogLimiter,
    asyncHandler(async (req, res) => {
      const parsed = resolveImagesSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Provide 1 to 40 item names to resolve.');
      }
      const resolved = await resolveImagesBatch(parsed.data.queries);
      res.json(resolved);
    })
  );

  app.get(
    '/api/catalog/search-images',
    catalogLimiter,
    asyncHandler(async (req, res) => {
      const q = String(req.query.q ?? '').trim().slice(0, 80);
      const rawKind = String(req.query.kind ?? 'all').trim().toLowerCase();
      const kind = rawKind === 'photo' || rawKind === 'logo' ? rawKind : 'all';
      const rawPage = Number.parseInt(String(req.query.page ?? '1'), 10);
      const page = Number.isFinite(rawPage) ? Math.max(1, Math.min(4, rawPage)) : 1;
      if (q.length < 2) {
        res.json({ images: [], page, hasMore: false, total: 0 });
        return;
      }
      const result = await searchCatalogImages(q, {
        kind,
        page,
        openverseClientId: config.imageSearch?.openverseClientId ?? null,
        openverseClientSecret: config.imageSearch?.openverseClientSecret ?? null,
      });
      res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=3600');
      res.json(result);
    })
  );

  // ---- My Boards & Public Discovery ----
  app.get(
    '/api/my-boards',
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to view your saved boards.');
      }
      const boards = await store.listUserRooms(identity.user.uid, 40);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ boards });
    })
  );

  app.get(
    '/api/rooms/public',
    asyncHandler(async (_req, res) => {
      const rooms = await store.listPublicRevealedRooms(12);
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({ rooms });
    })
  );

  // ---- Moderated Community Templates ----
  app.get(
    '/api/templates',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const category = typeof req.query.category === 'string' ? req.query.category.slice(0, 40) : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : undefined;
      const templates = await store.listTemplates({ category, q, limit: 50 });
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({ templates });
    })
  );

  app.get(
    '/api/templates/:slug',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const slug = String(req.params.slug ?? '').trim().toLowerCase();
      if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
        throw new HttpError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      }
      const found = await store.getTemplateBySlug(slug);
      if (!found) {
        throw new HttpError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      }
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({ template: toPublicTemplate(found) });
    })
  );

  app.post(
    '/api/templates',
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req, { checkRevoked: true });
      if (!identity.user) {
        throw new HttpError(
          401,
          'AUTH_REQUIRED',
          'Sign in free to publish a community tier-list template.'
        );
      }

      const parsed = createTemplateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_TEMPLATE_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid template submission.',
          parsed.error.flatten()
        );
      }

      const input = parsed.data;
      const now = Date.now();
      const tiers = input.tiers
        ? normalizeTierOrder(input.tiers)
        : structuredClone(DEFAULT_TIER_CONFIGS);

      const seenItemIds = new Set<string>();
      const items: TierItem[] = input.items.map((it, idx) => {
        let id = (it.id && it.id.trim()) || slugItemId(it.name, idx);
        while (seenItemIds.has(id)) {
          id = `${id}-${idx + 1}`;
        }
        seenItemIds.add(id);
        return {
          id,
          name: it.name.trim(),
          ...(it.subtitle?.trim() ? { subtitle: it.subtitle.trim() } : {}),
          ...(it.imageUrl?.trim() ? { imageUrl: it.imageUrl.trim() } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          ...(it.hideLabel ? { hideLabel: true } : {}),
        };
      });

      const baseSlug = slugifyTemplateTitle(input.title);
      const creatorDisplayName = (identity.user.displayName || 'Creator').trim().slice(0, 32);

      let created: StoredCommunityTemplate | null = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const candidateSlug =
          attempt === 0 && !getStarterPack(baseSlug)
            ? baseSlug
            : `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
        if (getStarterPack(candidateSlug)) continue;
        const doc: StoredCommunityTemplate = {
          slug: candidateSlug,
          title: input.title,
          description: input.description,
          category: input.category,
          creatorDisplayName,
          tiers,
          items,
          roomsLaunched: 0,
          createdAt: now,
          updatedAt: now,
          ownerUid: identity.user.uid,
          reportCount: 0,
          reportedByHashes: [],
          delisted: false,
        };
        try {
          created = await store.createTemplate(doc);
          break;
        } catch (err) {
          if (!isAlreadyExistsError(err)) throw err;
        }
      }

      if (!created) {
        throw new HttpError(500, 'SLUG_GEN_FAILED', 'Could not allocate unique template URL. Retry.');
      }

      logEvt(res, {
        event: 'template.created',
        meta: { slug: created.slug, itemCount: created.items.length, category: created.category },
      });

      res.status(201).json({ template: toPublicTemplate(created) });
    })
  );

  app.post(
    '/api/templates/:slug/report',
    reportRoomLimiter,
    asyncHandler(async (req, res) => {
      const slug = String(req.params.slug ?? '').trim().toLowerCase();
      if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
        throw new HttpError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      }
      const parsed = reportTemplateSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid report payload.'
        );
      }

      const { identity } = await resolveContext(req);
      const reporterRaw = identity.user
        ? `uid:${identity.user.uid}`
        : `ip:${resolveRequestClientIp(req)}`;
      const reporterHash = crypto
        .createHmac('sha256', config.guestCookieSecret)
        .update(`report-template:${slug}:${reporterRaw}`)
        .digest('hex')
        .slice(0, 24);

      const outcome = await store.reportTemplate(slug, reporterHash);
      if (!outcome) {
        throw new HttpError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      }

      logEvt(res, {
        event: 'template.reported',
        meta: {
          slug,
          reported: outcome.reported,
          reportCount: outcome.reportCount,
          delisted: outcome.delisted,
          hasReason: Boolean(parsed.data.reason),
        },
      });

      res.json(outcome);
    })
  );

  // ---- Room Lifecycle ----
  app.post(
    '/api/rooms',
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req, { checkRevoked: true });
      const isGuestHost = !identity.user;

      if (isGuestHost) {
        const ok = await applyLimiter(guestCreateRoomLimiter, req, res);
        if (!ok) return;
      }

      const parsed = createRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_ROOM_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid room configuration.',
          parsed.error.flatten()
        );
      }

      const input = parsed.data;
      const now = Date.now();

      // Guarded guest hosting: cap inline photo uploads at 10 (135 KB) & force unlisted 30-day TTL
      if (isGuestHost) {
        const guestImgCheck = validateRoomImageBudget(input.items, {
          maxInlineImages: MAX_GUEST_ROOM_INLINE_IMAGES,
          maxInlineEncodedChars: MAX_GUEST_ROOM_INLINE_ENCODED_CHARS,
        });
        if (!guestImgCheck.ok) {
          throw new HttpError(
            401,
            'HOST_SIGNIN_REQUIRED_FOR_BULK_PHOTOS',
            `Guest rooms support up to ${MAX_GUEST_ROOM_INLINE_IMAGES} uploaded photos. Sign in free to upload up to 40 photos and save boards permanently.`
          );
        }
      }

      let nextIdentity = identity;
      let ownerGuestId: string | null = null;
      if (isGuestHost) {
        const ensured = ensureGuestId(res, identity.session, config);
        ownerGuestId = ensured.guestId;
        nextIdentity = { ...identity, guestId: ensured.guestId, session: ensured.session };
      }

      const hostDisplayName = (
        input.hostDisplayName ||
        nextIdentity.user?.displayName ||
        'Host'
      )
        .trim()
        .slice(0, 32);

      const matchedPack = input.packId ? getStarterPack(input.packId) : null;
      const packItemIds = matchedPack ? new Set(matchedPack.items.map((it) => it.id)) : null;
      const shouldAutoStratifyQuickBrawl = Boolean(
        input.quickBrawl &&
          matchedPack &&
          matchedPack.items.length >= 18 &&
          (input.items.length === 0 ||
            (input.items.length >= 18 &&
              input.items.every((it) => Boolean(it.id && packItemIds?.has(it.id)))))
      );

      // Deduplicate item IDs cleanly for explicit/custom item lists
      const seenItemIds = new Set<string>();
      const explicitItems: TierItem[] = input.items.map((it, idx) => {
        let id = (it.id && it.id.trim()) || slugItemId(it.name, idx);
        while (seenItemIds.has(id)) {
          id = `${id}-${idx + 1}`;
        }
        seenItemIds.add(id);
        return {
          id,
          name: it.name.trim(),
          ...(it.subtitle?.trim() ? { subtitle: it.subtitle.trim() } : {}),
          ...(it.imageUrl?.trim() ? { imageUrl: it.imageUrl.trim() } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          ...(it.hideLabel ? { hideLabel: true } : {}),
        };
      });

      const tiers = input.tiers
        ? normalizeTierOrder(input.tiers)
        : structuredClone(DEFAULT_TIER_CONFIGS);

      const timerStartedAt =
        input.timerSeconds > 0 && input.startTimerImmediately ? now : null;
      const timerEndsAt =
        timerStartedAt !== null ? timerStartedAt + input.timerSeconds * 1000 : null;

      // Retry unique 6-character code generation (ONLY retry on ALREADY_EXISTS code collisions!)
      let created: RoomDocument | null = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const code = generateRoomCode(6);
        const roomItems =
          shouldAutoStratifyQuickBrawl && matchedPack
            ? selectQuickBrawlItems(matchedPack, code, 12)
            : explicitItems;
        const initialHostPlacements = input.hostPlacements
          ? sanitizePlacementsForRoom({ items: roomItems, tiers }, input.hostPlacements)
          : {};
        const initialHostOrder = sanitizePlacementOrder(
          { items: roomItems },
          input.hostPlacementOrder,
          initialHostPlacements
        );

        const doc: RoomDocument = {
          code,
          title: input.title,
          description: input.description,
          category: input.category,
          packId: matchedPack ? matchedPack.id : null,
          ...(input.quickBrawl ? { quickBrawl: true } : {}),
          isPublic: isGuestHost ? false : input.isPublic,
          allowLateJoin: input.allowLateJoin,
          lobbyLocked: false,
          ...(input.streamerMode ? { streamerMode: true } : {}),
          ownerUid: nextIdentity.user?.uid ?? null,
          ownerGuestId: isGuestHost ? ownerGuestId : null,
          expiresAt: isGuestHost ? now + GUEST_ROOM_TTL_MS : null,
          hostDisplayName,
          memberUids: nextIdentity.user ? [nextIdentity.user.uid] : [],
          auditUids: nextIdentity.user ? [nextIdentity.user.uid] : [],
          autoRevealWhenAllLocked: input.autoRevealWhenAllLocked,
          autoRevealMinPlayers: input.autoRevealMinPlayers,
          tiers,
          items: roomItems,
          phase: 'ranking',
          timerSeconds: input.timerSeconds,
          timerStartedAt,
          timerEndsAt,
          createdAt: now,
          updatedAt: now,
          revealedAt: null,
          crowdStatsApplied: false,
          clonedFromCode: input.clonedFromCode,
          seriesRound: 1,
          version: 1,
          participants: [
            {
              id: `p-${crypto.randomBytes(6).toString('hex')}`,
              displayName: hostDisplayName,
              uid: nextIdentity.user?.uid ?? null,
              guestId: isGuestHost ? ownerGuestId : null,
              isHost: true,
              joinedAt: now,
              lockedIn: false,
              lockedAt: null,
              placements: initialHostPlacements,
              ...(initialHostOrder && initialHostOrder.length > 0
                ? { placementOrder: initialHostOrder }
                : {}),
              updatedAt: now,
            },
          ],
          reactions: [],
          fanVotes: [],
        };
        try {
          created = await store.createRoom(doc);
          break;
        } catch (err) {
          if (!isAlreadyExistsError(err)) throw err;
        }
      }

      if (!created) {
        throw new HttpError(500, 'CODE_GEN_FAILED', 'Could not allocate room code. Retry.');
      }

      if (nextIdentity.user) {
        await store.upsertUserProfile(nextIdentity.user.uid, {
          displayName: nextIdentity.user.displayName,
          email: nextIdentity.user.email,
          providerIds: nextIdentity.user.providerIds,
        });
      } else if (ownerGuestId) {
        await store.recordGuestRoomLink(ownerGuestId, created.code);
      }

      logEvt(res, {
        event: 'room.created',
        roomCode: created.code,
        packId: created.packId,
        meta: {
          itemCount: created.items.length,
          timerSeconds: created.timerSeconds,
          isPublic: created.isPublic,
          guestHosted: isGuestHost,
          clonedFromCode: created.clonedFromCode,
        },
      });

      res.status(201).json({ room: serializeRoomForViewer(created, nextIdentity) });
    })
  );

  app.get(
    '/api/rooms/:code',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      const { identity } = await resolveContext(req);
      let room = await store.getRoom(code);
      if (!room) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      // Auto-reveal if countdown timer + grace window expired on server and at least 1 vote exists
      const now = Date.now();
      if (
        room.phase === 'ranking' &&
        room.timerEndsAt !== null &&
        now >= room.timerEndsAt + TIMER_GRACE_MS
      ) {
        const revealedOutcome = await store.mutateRoom<boolean>(
          code,
          (current) => {
            if (current.phase !== 'ranking') return null;
            if (
              current.timerEndsAt === null ||
              Date.now() < current.timerEndsAt + TIMER_GRACE_MS
            ) {
              return null;
            }
            if (!hasAnyScoredVote(current)) return null;
            const crowdDelta = transitionToRevealed(current, Date.now());
            current.version += 1;
            current.updatedAt = Date.now();
            return { room: current, result: true, crowdDelta };
          },
          { mayReveal: true }
        );
        if (revealedOutcome) {
          room = revealedOutcome.room;
          logEvt(res, {
            event: 'room.revealed_timer',
            roomCode: room.code,
            packId: room.packId,
            meta: { participantCount: room.participants.length },
          });
        }
      }

      // Ensure revealed-room spectators receive a signed __session cookie on page load so
      // fan-vote and reaction endpoints can strictly require an existing signed __session cookie.
      let effectiveIdentity = identity;
      if (room.phase === 'revealed' && !identity.user && !identity.guestId) {
        const ensured = ensureGuestId(res, identity.session, config);
        effectiveIdentity = { ...identity, guestId: ensured.guestId, session: ensured.session };
      }

      // Viewer-scoped ETag so polling uses 304 Not Modified without leaking across users or peek state
      const peek = req.query.peek === '1' || req.query.peek === 'true';
      const { viewerSeat, lateJoinEligible, lateJoinBlind } = computeLateJoinState(
        room,
        effectiveIdentity,
        peek
      );
      const viewerScope = effectiveIdentity.user
        ? `u:${effectiveIdentity.user.uid}`
        : effectiveIdentity.guestId
          ? `g:${effectiveIdentity.guestId}`
          : 'anon';
      const viewerPredictionTs = viewerSeat
        ? (room.predictions?.[viewerSeat.id]?.submittedAt ?? 0)
        : 0;
      const etagRaw = `${room.code}:v${room.version}:${room.phase}:${viewerScope}:${viewerSeat?.updatedAt ?? 0}:${viewerPredictionTs}:lj${lateJoinBlind ? 1 : 0}:${lateJoinEligible ? 1 : 0}`;
      const etag = `W/"${crypto.createHash('sha1').update(etagRaw).digest('base64url')}"`;

      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('Vary', 'Cookie, Authorization');
      res.setHeader('ETag', etag);

      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      res.json({ room: serializeRoomForViewer(room, effectiveIdentity, { peek }) });
    })
  );

  app.delete(
    '/api/rooms/:code',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const { identity } = await resolveContext(req, { checkRevoked: true });
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in required.');
      }
      const deleted = await store.deleteRoom(code, identity.user.uid);
      if (!deleted) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found or you are not the host.');
      }
      logEvt(res, {
        event: 'room.deleted',
        roomCode: code,
      });
      res.json({ deleted: true, code });
    })
  );

  app.post(
    '/api/rooms/:code/join',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = joinRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_NAME',
          parsed.error.issues[0]?.message ?? 'Enter a valid display name.'
        );
      }

      const { identity } = await resolveContext(req);
      let guestId = identity.guestId;
      let nextIdentity = identity;

      if (!identity.user) {
        assertIpRoomGuestCapacity(req, code, identity.guestId);
        const ensured = ensureGuestId(res, identity.session, config);
        guestId = ensured.guestId;
        nextIdentity = { ...identity, guestId, session: ensured.session };
      }

      const displayName = parsed.data.displayName;

      const outcome = await store.mutateRoom<'joined' | 'rejoined' | 'timer_revealed'>(
        code,
        (room) => {
          const ts = Date.now();
          let revealCrowdDelta: RoomMutationOutcome['crowdDelta'];
          let justTimerRevealed = false;
          if (
            room.phase === 'ranking' &&
            room.timerEndsAt !== null &&
            ts >= room.timerEndsAt + TIMER_GRACE_MS
          ) {
            if (hasAnyScoredVote(room)) {
              revealCrowdDelta = transitionToRevealed(room, ts);
              room.version += 1;
              room.updatedAt = ts;
              justTimerRevealed = true;
            }
          }

          // Check if already in room (existing members can always reconnect even when lobby is locked)
          const existing = findViewerParticipant(room, nextIdentity);
          if (existing) {
            const canRenameLate =
              room.allowLateJoin !== false &&
              !room.lobbyLocked &&
              isUnlockedLateJoinParticipant(room, existing);
            if (room.phase === 'ranking' || canRenameLate) {
              existing.displayName = displayName;
              existing.updatedAt = ts;
              room.version += 1;
              room.updatedAt = ts;
            }
            return {
              room,
              result: justTimerRevealed ? 'timer_revealed' : 'rejoined',
              crowdDelta: revealCrowdDelta,
            };
          }

          if (room.phase !== 'ranking') {
            if (room.allowLateJoin === false) {
              if (justTimerRevealed) {
                return { room, result: 'timer_revealed', crowdDelta: revealCrowdDelta };
              }
              throw new HttpError(
                409,
                'ROOM_ALREADY_REVEALED',
                'This room has already revealed its consensus board. You can view the results and vote in the fan poll!'
              );
            }
            if (room.lobbyLocked) {
              if (justTimerRevealed) {
                return { room, result: 'timer_revealed', crowdDelta: revealCrowdDelta };
              }
              throw new HttpError(
                403,
                'LOBBY_LOCKED',
                'The host has locked this lobby. New players cannot join right now.'
              );
            }
          } else if (room.lobbyLocked) {
            throw new HttpError(
              403,
              'LOBBY_LOCKED',
              'The host has locked this lobby. New players cannot join right now.'
            );
          }

          if (room.participants.length >= MAX_PARTICIPANTS_PER_ROOM) {
            throw new HttpError(
              409,
              'ROOM_FULL',
              `This room is at the ${MAX_PARTICIPANTS_PER_ROOM}-player maximum.`
            );
          }

          const joinTs =
            room.phase === 'revealed' && room.revealedAt !== null
              ? Math.max(ts, room.revealedAt + 1)
              : ts;

          room.participants.push({
            id: `p-${crypto.randomBytes(6).toString('hex')}`,
            displayName,
            uid: nextIdentity.user?.uid ?? null,
            guestId: nextIdentity.user ? null : guestId,
            isHost: false,
            joinedAt: joinTs,
            lockedIn: false,
            lockedAt: null,
            placements: {},
            updatedAt: joinTs,
          });

          if (nextIdentity.user) {
            if (!room.memberUids.includes(nextIdentity.user.uid)) {
              room.memberUids.push(nextIdentity.user.uid);
            }
            if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];
            if (!room.auditUids.includes(nextIdentity.user.uid)) {
              room.auditUids.push(nextIdentity.user.uid);
            }
          }

          room.version += 1;
          room.updatedAt = ts;
          return { room, result: 'joined', crowdDelta: revealCrowdDelta };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (outcome.result === 'timer_revealed') {
        logEvt(res, {
          event: 'room.revealed_timer',
          roomCode: outcome.room.code,
          packId: outcome.room.packId,
          meta: { participantCount: outcome.room.participants.length },
        });
        if (!findViewerParticipant(outcome.room, nextIdentity)) {
          throw new HttpError(
            409,
            'ROOM_ALREADY_REVEALED',
            'The countdown timer has expired. Refresh to view the consensus reveal!'
          );
        }
        res.json({ room: serializeRoomForViewer(outcome.room, nextIdentity) });
        return;
      }

      if (!nextIdentity.user && guestId) {
        recordIpRoomGuest(req, outcome.room.code, guestId);
        await store.recordGuestRoomLink(guestId, outcome.room.code);
      }

      logEvt(res, {
        event: 'room.joined',
        roomCode: outcome.room.code,
        meta: { status: outcome.result },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, nextIdentity) });
    })
  );

  app.put(
    '/api/rooms/:code/ballot',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = saveBallotSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_BALLOT', 'Invalid tier placements.');
      }

      const { identity } = await resolveContext(req);
      const outcome = await store.mutateRoom<{
        placedCount: number;
        timerRevealed: boolean;
      }>(
        code,
        (room) => {
          const now = Date.now();
          const seat = findViewerParticipant(room, identity);
          const isLateJoinActive =
            room.allowLateJoin !== false &&
            !room.lobbyLocked &&
            !isRoomHost(room, identity) &&
            isUnlockedLateJoinParticipant(room, seat);

          if (room.phase !== 'ranking' && !isLateJoinActive) {
            throw new HttpError(409, 'ALREADY_REVEALED', 'Consensus has already been revealed.');
          }
          if (!seat) {
            throw new HttpError(403, 'NOT_IN_ROOM', 'Join the room first to rank items.');
          }
          if (seat.lockedIn) {
            throw new HttpError(
              409,
              'BALLOT_LOCKED',
              'Your ballot is locked in. Unlock it first to make edits.'
            );
          }

          const pastGrace =
            room.phase === 'ranking' &&
            room.timerEndsAt !== null &&
            now > room.timerEndsAt + TIMER_GRACE_MS;
          if (!pastGrace) {
            seat.placements = sanitizePlacementsForRoom(room, parsed.data.placements);
            const cleanOrder = sanitizePlacementOrder(
              room,
              parsed.data.placementOrder,
              seat.placements
            );
            if (cleanOrder) {
              seat.placementOrder = cleanOrder;
            }
            seat.updatedAt = now;
          }

          if (room.phase === 'ranking' && room.timerEndsAt !== null && now >= room.timerEndsAt) {
            if (hasAnyScoredVote(room)) {
              const crowdDelta = transitionToRevealed(room, now);
              room.version += 1;
              room.updatedAt = now;
              return {
                room,
                result: {
                  placedCount: countScoredPlacements(room, seat.placements),
                  timerRevealed: true,
                },
                crowdDelta,
              };
            }
          }

          room.version += 1;
          room.updatedAt = now;
          return {
            room,
            result: {
              placedCount: countScoredPlacements(room, seat.placements),
              timerRevealed: false,
            },
          };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (outcome.result.timerRevealed) {
        const serialized = serializeRoomForViewer(outcome.room, identity);
        logEvt(res, {
          event: 'room.revealed_timer',
          roomCode: outcome.room.code,
          packId: outcome.room.packId,
          meta: { participantCount: outcome.room.participants.length },
        });
        res.json({ room: serialized });
        return;
      }

      // BLIND INVARIANT: Never log ballot placements
      logEvt(res, {
        event: 'ballot.saved',
        roomCode: outcome.room.code,
        meta: { placedCount: outcome.result.placedCount },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/lock',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = lockBallotSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid lock payload.');
      }

      const { identity } = await resolveContext(req);

      const outcome = await store.mutateRoom<{
        autoRevealed: boolean;
        timerRevealed: boolean;
        lateJoinCompleted: boolean;
      }>(
        code,
        (room) => {
          const now = Date.now();
          const seat = findViewerParticipant(room, identity);
          const isLateJoinActive =
            room.allowLateJoin !== false &&
            !room.lobbyLocked &&
            !isRoomHost(room, identity) &&
            isUnlockedLateJoinParticipant(room, seat);

          if (room.phase !== 'ranking' && !isLateJoinActive) {
            throw new HttpError(409, 'ALREADY_REVEALED', 'Consensus has already been revealed.');
          }
          if (!seat) {
            throw new HttpError(403, 'NOT_IN_ROOM', 'Join the room before locking in.');
          }
          if (isLateJoinActive && !parsed.data.lockedIn) {
            throw new HttpError(
              409,
              'ALREADY_REVEALED',
              'Lock in your blind ballot to unlock consensus results.'
            );
          }

          if (
            room.phase === 'ranking' &&
            room.timerEndsAt !== null &&
            now > room.timerEndsAt + TIMER_GRACE_MS
          ) {
            if (hasAnyScoredVote(room)) {
              const crowdDelta = transitionToRevealed(room, now);
              room.version += 1;
              room.updatedAt = now;
              return {
                room,
                result: { autoRevealed: false, timerRevealed: true, lateJoinCompleted: false },
                crowdDelta,
              };
            }
          }

          if (parsed.data.placements) {
            if (seat.lockedIn && parsed.data.lockedIn) {
              throw new HttpError(
                409,
                'BALLOT_LOCKED',
                'Your ballot is already locked. Unlock it first to modify placements.'
              );
            }
            seat.placements = sanitizePlacementsForRoom(room, parsed.data.placements);
            const cleanOrder = sanitizePlacementOrder(
              room,
              parsed.data.placementOrder,
              seat.placements
            );
            if (cleanOrder) {
              seat.placementOrder = cleanOrder;
            }
          } else if (parsed.data.placementOrder) {
            const cleanOrder = sanitizePlacementOrder(
              room,
              parsed.data.placementOrder,
              seat.placements
            );
            if (cleanOrder) {
              seat.placementOrder = cleanOrder;
            }
          }

          if (parsed.data.lockedIn && countScoredPlacements(room, seat.placements) === 0) {
            throw new HttpError(400, 'EMPTY_BALLOT', 'Rank at least one item before locking in.');
          }

          seat.lockedIn = parsed.data.lockedIn;
          seat.lockedAt = parsed.data.lockedIn ? now : null;
          seat.updatedAt = now;

          let crowdDelta: RoomMutationOutcome['crowdDelta'];
          let autoRevealed = false;
          const lateJoinCompleted = isLateJoinActive && parsed.data.lockedIn;

          if (lateJoinCompleted) {
            crowdDelta = buildCrowdDeltaForBallot(room, seat.placements);
          } else {
            const minPlayers = Math.max(2, room.autoRevealMinPlayers ?? 2);
            if (
              parsed.data.lockedIn &&
              room.autoRevealWhenAllLocked === true &&
              room.participants.length >= minPlayers &&
              room.participants.every((p) => p.lockedIn)
            ) {
              crowdDelta = transitionToRevealed(room, now);
              autoRevealed = true;
            }
          }

          room.version += 1;
          room.updatedAt = now;
          return {
            room,
            result: { autoRevealed, timerRevealed: false, lateJoinCompleted },
            crowdDelta,
          };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: outcome.result.lateJoinCompleted
          ? 'ballot.late_join_locked'
          : parsed.data.lockedIn
            ? 'ballot.locked'
            : 'ballot.unlocked',
        roomCode: outcome.room.code,
        meta: {
          autoRevealed: outcome.result.autoRevealed,
          timerRevealed: outcome.result.timerRevealed,
          lateJoinCompleted: outcome.result.lateJoinCompleted,
        },
      });

      if (outcome.result.autoRevealed || outcome.result.timerRevealed) {
        const serialized = serializeRoomForViewer(outcome.room, identity);
        logEvt(res, {
          event: outcome.result.timerRevealed ? 'room.revealed_timer' : 'room.revealed_all_locked',
          roomCode: outcome.room.code,
          packId: outcome.room.packId,
          meta: { participantCount: outcome.room.participants.length },
        });
        res.json({ room: serialized });
        return;
      }

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  // ---- Lock-In Blind Prop Bets (Psychic Badge) ----
  app.post(
    '/api/rooms/:code/predict',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = propBetSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid prop bet payload.'
        );
      }

      const { identity } = await resolveContext(req);
      const outcome = await store.mutateRoom<RoomPrediction>(code, (room) => {
        if (room.phase !== 'ranking') {
          throw new HttpError(
            409,
            'ALREADY_REVEALED',
            'Prop bets close once consensus is revealed.'
          );
        }
        const seat = findViewerParticipant(room, identity);
        if (!seat) {
          throw new HttpError(403, 'NOT_IN_ROOM', 'Join the room before submitting prop bets.');
        }
        if (!seat.lockedIn) {
          throw new HttpError(
            409,
            'LOCK_REQUIRED',
            'Lock in your ballot before submitting blind prop bets.'
          );
        }

        const haterParticipantId = parsed.data.haterParticipantId ?? null;
        if (
          haterParticipantId &&
          !room.participants.some((p) => p.id === haterParticipantId)
        ) {
          throw new HttpError(
            400,
            'INVALID_TARGET',
            'Selected Biggest Hater participant was not found in this room.'
          );
        }
        const polarizingItemId = parsed.data.polarizingItemId ?? null;
        if (polarizingItemId && !room.items.some((i) => i.id === polarizingItemId)) {
          throw new HttpError(
            400,
            'INVALID_TARGET',
            'Selected Most Polarizing contender was not found in this room.'
          );
        }

        const now = Date.now();
        const prediction: RoomPrediction = {
          participantId: seat.id,
          displayName: seat.displayName,
          haterParticipantId,
          polarizingItemId,
          submittedAt: now,
        };
        if (!room.predictions) room.predictions = {};
        room.predictions[seat.id] = prediction;
        room.version += 1;
        room.updatedAt = now;
        return { room, result: prediction };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      // BLIND INVARIANT: Never log prop bet targets before reveal
      logEvt(res, {
        event: 'room.prediction_submitted',
        roomCode: outcome.room.code,
        meta: {
          hasHaterPick: Boolean(outcome.result.haterParticipantId),
          hasPolarizingPick: Boolean(outcome.result.polarizingItemId),
        },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  // ---- Host Moderation: Kick Participant & Lock Lobby ----
  app.post(
    '/api/rooms/:code/kick',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = kickParticipantSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid participant ID.');
      }

      const { identity } = await resolveContext(req);
      if (!identity.user && !identity.guestId) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can remove a participant.');
      }

      const outcome = await store.mutateRoom<{ phase: string }>(code, (room) => {
        if (!isRoomHost(room, identity)) {
          throw new HttpError(403, 'HOST_ONLY', 'Only the room host can remove a participant.');
        }
        const targetIdx = room.participants.findIndex((p) => p.id === parsed.data.participantId);
        if (targetIdx < 0) {
          throw new HttpError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found in this room.');
        }
        const target = room.participants[targetIdx]!;
        if (target.isHost) {
          throw new HttpError(400, 'CANNOT_KICK_HOST', 'The room host cannot be removed.');
        }

        const removedId = target.id;
        const removedUidKey = target.uid ? `uid:${target.uid}` : null;
        const removedGuestKey = target.guestId ? `guest:${target.guestId}` : null;

        room.participants.splice(targetIdx, 1);
        if (target.uid && target.uid !== room.ownerUid) {
          room.memberUids = room.memberUids.filter((u) => u !== target.uid);
        }

        room.fanVotes = room.fanVotes.filter(
          (v) =>
            v.targetParticipantId !== removedId &&
            (!removedUidKey || v.voterKey !== removedUidKey) &&
            (!removedGuestKey || v.voterKey !== removedGuestKey)
        );
        room.reactions = room.reactions.filter(
          (r) =>
            r.targetParticipantId !== removedId &&
            (!removedUidKey || r.authorKey !== removedUidKey) &&
            (!removedGuestKey || r.authorKey !== removedGuestKey)
        );
        if (room.predictions) {
          delete room.predictions[removedId];
          for (const pred of Object.values(room.predictions)) {
            if (pred.haterParticipantId === removedId) {
              pred.haterParticipantId = null;
            }
          }
        }
        pruneRoomAuditUids(room);

        room.version += 1;
        room.updatedAt = Date.now();
        return { room, result: { phase: room.phase } };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: 'room.participant_kicked',
        roomCode: outcome.room.code,
        meta: { phase: outcome.result.phase },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/lock-lobby',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = lobbyLockSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid lobby lock payload.');
      }

      const { identity } = await resolveContext(req);
      if (!identity.user && !identity.guestId) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can lock or unlock the lobby.');
      }

      const outcome = await store.mutateRoom<boolean>(code, (room) => {
        if (!isRoomHost(room, identity)) {
          throw new HttpError(403, 'HOST_ONLY', 'Only the room host can lock or unlock the lobby.');
        }
        room.lobbyLocked = parsed.data.locked;
        room.version += 1;
        room.updatedAt = Date.now();
        return { room, result: room.lobbyLocked };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: 'room.lobby_lock_updated',
        roomCode: outcome.room.code,
        meta: { locked: outcome.result },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  // ---- Host-Synced Showtime Playback ----
  app.post(
    '/api/rooms/:code/showtime',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = showtimeSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Showtime stage must be null or integer 0..8.');
      }

      const { identity } = await resolveContext(req);
      if (!identity.user && !identity.guestId) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can control Showtime playback.');
      }

      const outcome = await store.mutateRoom<number | null>(code, (room) => {
        if (!isRoomHost(room, identity)) {
          throw new HttpError(403, 'HOST_ONLY', 'Only the room host can control Showtime playback.');
        }
        if (room.phase !== 'revealed') {
          throw new HttpError(409, 'NOT_REVEALED_YET', 'Showtime unlocks once consensus is revealed.');
        }
        room.showtimeStage =
          parsed.data.stage === null ? null : Math.min(parsed.data.stage, room.tiers.length);
        room.version += 1;
        room.updatedAt = Date.now();
        return { room, result: room.showtimeStage };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: 'room.showtime_updated',
        roomCode: outcome.room.code,
        meta: { stage: outcome.result },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/start-timer',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const { identity } = await resolveContext(req);
      if (!identity.user && !identity.guestId) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can start the clock.');
      }

      const outcome = await store.mutateRoom<void>(code, (room) => {
        if (!isRoomHost(room, identity)) {
          throw new HttpError(403, 'HOST_ONLY', 'Only the room host can start the clock.');
        }
        if (room.phase !== 'ranking') {
          throw new HttpError(409, 'ALREADY_REVEALED', 'Room is already revealed.');
        }
        if (room.timerSeconds <= 0) {
          throw new HttpError(400, 'UNTIMED_ROOM', 'This room is untimed.');
        }
        if (room.timerStartedAt !== null) {
          return { room, result: undefined };
        }
        const now = Date.now();
        room.timerStartedAt = now;
        room.timerEndsAt = now + room.timerSeconds * 1000;
        room.version += 1;
        room.updatedAt = now;
        return { room, result: undefined };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: 'room.timer_started',
        roomCode: outcome.room.code,
        meta: { timerSeconds: outcome.room.timerSeconds },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/reveal',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const { identity } = await resolveContext(req);
      if (!identity.user && !identity.guestId) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can trigger Reveal Consensus.');
      }

      const outcome = await store.mutateRoom<boolean>(
        code,
        (room) => {
          if (!isRoomHost(room, identity)) {
            throw new HttpError(403, 'HOST_ONLY', 'Only the room host can trigger Reveal Consensus.');
          }
          if (room.phase === 'revealed') {
            return { room, result: false };
          }
          if (!hasAnyScoredVote(room)) {
            throw new HttpError(
              400,
              'NO_BALLOTS_YET',
              'At least one participant needs to rank an item before revealing consensus.'
            );
          }
          const now = Date.now();
          const crowdDelta = transitionToRevealed(room, now);
          room.version += 1;
          room.updatedAt = now;
          return { room, result: true, crowdDelta };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      const serialized = serializeRoomForViewer(outcome.room, identity);
      if (outcome.result) {
        logEvt(res, {
          event: 'room.revealed_host',
          roomCode: outcome.room.code,
          packId: outcome.room.packId,
          meta: { participantCount: outcome.room.participants.length },
        });
      }

      res.json({ room: serialized });
    })
  );

  app.post(
    '/api/rooms/:code/reactions',
    socialLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = reactionChirpSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_REACTION',
          parsed.error.issues[0]?.message ?? 'Invalid reaction payload.'
        );
      }

      const { identity } = await resolveContext(req);
      if (!identity.user) {
        if (!identity.guestId) {
          throw new HttpError(
            403,
            'SESSION_REQUIRED',
            'Open the room before posting reactions.'
          );
        }
        assertIpRoomGuestCapacity(req, code, identity.guestId);
      }

      const authorKey = getViewerVoterKey(identity);
      if (!authorKey) {
        throw new HttpError(403, 'SESSION_REQUIRED', 'Open the room before posting reactions.');
      }

      const now = Date.now();
      const cooldownKey = `${code}:${authorKey}`;
      const cachedLastChirpAt = chirpCooldownTracker.get(cooldownKey);
      if (cachedLastChirpAt !== undefined && now - cachedLastChirpAt < CHIRP_COOLDOWN_MS) {
        const retryAfterMs = Math.max(1, CHIRP_COOLDOWN_MS - (now - cachedLastChirpAt));
        res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'CHIRP_COOLDOWN',
            message: 'Slow down — wait 2 seconds between chirps.',
            retryAfterMs,
          },
          retryAfterMs,
        });
        return;
      }

      let cooldownRetryAfterMs: number | null = null;
      const outcome = await store.mutateRoom<ReactionChirp | null>(code, (room) => {
        if (room.phase !== 'revealed') {
          throw new HttpError(
            409,
            'NOT_REVEALED_YET',
            'Reactions unlock once consensus is revealed.'
          );
        }
        const seat = findViewerParticipant(room, identity);
        if (
          room.allowLateJoin !== false &&
          !room.lobbyLocked &&
          !isRoomHost(room, identity) &&
          isUnlockedLateJoinParticipant(room, seat)
        ) {
          throw new HttpError(
            409,
            'BLIND_LOCK_REQUIRED',
            'Lock in your blind ballot before firing chirps.'
          );
        }

        // Cross-instance 2-second per-viewer chirp cooldown check on persisted room reactions
        for (let i = room.reactions.length - 1; i >= 0; i -= 1) {
          const prev = room.reactions[i]!;
          if (prev.authorKey === authorKey) {
            const elapsed = now - prev.createdAt;
            if (elapsed < CHIRP_COOLDOWN_MS) {
              cooldownRetryAfterMs = Math.max(1, CHIRP_COOLDOWN_MS - elapsed);
              return null;
            }
            break;
          }
        }

        const authorName = (
          seat?.displayName ||
          parsed.data.authorName ||
          identity.user?.displayName ||
          'Spectator'
        )
          .trim()
          .slice(0, 32);

        const targetParticipant = parsed.data.targetParticipantId
          ? (room.participants.find((p) => p.id === parsed.data.targetParticipantId) ?? null)
          : null;
        const targetParticipantId = targetParticipant?.id ?? null;
        const targetParticipantName = targetParticipant?.displayName ?? null;
        const targetItemId =
          parsed.data.targetItemId && room.items.some((i) => i.id === parsed.data.targetItemId)
            ? parsed.data.targetItemId
            : null;

        const chirp: ReactionChirp = {
          id: `rx-${crypto.randomBytes(5).toString('hex')}`,
          kind: parsed.data.kind,
          authorName,
          authorKey,
          targetParticipantId,
          targetParticipantName,
          targetItemId,
          createdAt: now,
        };

        room.reactions.push(chirp);
        if (room.reactions.length > MAX_REACTIONS_PER_ROOM) {
          room.reactions = room.reactions.slice(-MAX_REACTIONS_PER_ROOM);
          pruneRoomAuditUids(room);
        }
        if (identity.user) {
          if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];
          if (!room.auditUids.includes(identity.user.uid)) {
            room.auditUids.push(identity.user.uid);
          }
        }
        room.version += 1;
        room.updatedAt = now;
        return { room, result: chirp };
      });

      if (cooldownRetryAfterMs !== null) {
        chirpCooldownTracker.set(
          cooldownKey,
          now - (CHIRP_COOLDOWN_MS - cooldownRetryAfterMs),
          10_000
        );
        res.setHeader('Retry-After', String(Math.ceil(cooldownRetryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'CHIRP_COOLDOWN',
            message: 'Slow down — wait 2 seconds between chirps.',
            retryAfterMs: cooldownRetryAfterMs,
          },
          retryAfterMs: cooldownRetryAfterMs,
        });
        return;
      }

      if (!outcome || !outcome.result) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      chirpCooldownTracker.set(cooldownKey, now, 10_000);

      if (!identity.user && identity.guestId) {
        recordIpRoomGuest(req, outcome.room.code, identity.guestId);
        await store.recordGuestRoomLink(identity.guestId, outcome.room.code);
      }

      logEvt(res, {
        event: 'room.reaction_posted',
        roomCode: outcome.room.code,
        meta: {
          kind: outcome.result.kind,
          targetParticipantId: outcome.result.targetParticipantId,
          targetItemId: outcome.result.targetItemId,
        },
      });

      res.status(201).json({
        room: serializeRoomForViewer(outcome.room, identity, { peek: true }),
      });
    })
  );

  app.post(
    '/api/rooms/:code/fan-vote',
    socialLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = fanVoteSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_VOTE', 'Invalid fan poll vote.');
      }

      const { identity } = await resolveContext(req);
      if (!identity.user) {
        if (!identity.guestId) {
          throw new HttpError(
            403,
            'SESSION_REQUIRED',
            'Open the room before voting in the fan poll.'
          );
        }
        assertIpRoomGuestCapacity(req, code, identity.guestId);
      }

      const voterKey = getViewerVoterKey(identity);
      if (!voterKey) {
        throw new HttpError(403, 'SESSION_REQUIRED', 'Open the room before voting in the fan poll.');
      }

      const now = Date.now();
      const outcome = await store.mutateRoom<void>(code, (room) => {
        if (room.phase !== 'revealed') {
          throw new HttpError(409, 'NOT_REVEALED_YET', 'Fan poll opens after Consensus Reveal.');
        }
        const seat = findViewerParticipant(room, identity);
        if (
          room.allowLateJoin !== false &&
          !room.lobbyLocked &&
          !isRoomHost(room, identity) &&
          isUnlockedLateJoinParticipant(room, seat)
        ) {
          throw new HttpError(
            409,
            'BLIND_LOCK_REQUIRED',
            'Lock in your blind ballot before voting in the fan poll.'
          );
        }
        const targetExists = room.participants.some(
          (p) => p.id === parsed.data.targetParticipantId
        );
        if (!targetExists) {
          throw new HttpError(404, 'TARGET_NOT_FOUND', 'Selected ballot participant not found.');
        }

        const existingIdx = room.fanVotes.findIndex(
          (v) => v.voterKey === voterKey && v.category === parsed.data.category
        );
        if (existingIdx >= 0) {
          room.fanVotes[existingIdx] = {
            voterKey,
            category: parsed.data.category,
            targetParticipantId: parsed.data.targetParticipantId,
            createdAt: now,
          };
        } else {
          if (room.fanVotes.length >= MAX_FAN_VOTES_PER_ROOM) {
            throw new HttpError(409, 'POLL_CAP_REACHED', 'Fan poll vote limit reached for this board.');
          }
          room.fanVotes.push({
            voterKey,
            category: parsed.data.category,
            targetParticipantId: parsed.data.targetParticipantId,
            createdAt: now,
          });
        }

        if (identity.user) {
          if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];
          if (!room.auditUids.includes(identity.user.uid)) {
            room.auditUids.push(identity.user.uid);
          }
        }

        room.version += 1;
        room.updatedAt = now;
        return { room, result: undefined };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (!identity.user && identity.guestId) {
        recordIpRoomGuest(req, outcome.room.code, identity.guestId);
        await store.recordGuestRoomLink(identity.guestId, outcome.room.code);
      }

      logEvt(res, {
        event: 'room.fan_vote_cast',
        roomCode: outcome.room.code,
        meta: {
          category: parsed.data.category,
          targetParticipantId: parsed.data.targetParticipantId,
        },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity, { peek: true }) });
    })
  );

  // ---- Public Room Moderation (Report & Auto-Delist at 3 Unique Reporters) ----
  app.post(
    '/api/rooms/:code/report',
    reportRoomLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }
      const parsed = reportRoomSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid report payload.'
        );
      }

      const { identity } = await resolveContext(req);
      // Deduplicate by signed-in UID or client IP (so 1 IP cannot multi-tab delist a room)
      const reporterRaw = identity.user
        ? `uid:${identity.user.uid}`
        : `ip:${resolveRequestClientIp(req)}`;
      const reporterHash = crypto
        .createHmac('sha256', config.guestCookieSecret)
        .update(`report:${code}:${reporterRaw}`)
        .digest('hex')
        .slice(0, 24);

      const outcome = await store.mutateRoom<ReportRoomResponse>(code, (room) => {
        const existingHashes = Array.isArray(room.reportedByHashes)
          ? [...room.reportedByHashes]
          : [];
        const currentCount =
          typeof room.reportCount === 'number' ? room.reportCount : existingHashes.length;

        if (existingHashes.includes(reporterHash)) {
          return {
            room,
            result: {
              reported: false,
              reportCount: currentCount,
              delisted: Boolean(room.delisted),
            },
          };
        }

        if (existingHashes.length < MAX_REPORT_HASHES_PER_ROOM) {
          existingHashes.push(reporterHash);
        }
        const nextCount = currentCount + 1;
        room.reportedByHashes = existingHashes;
        room.reportCount = nextCount;
        if (nextCount >= REPORT_DELIST_THRESHOLD) {
          room.delisted = true;
          room.isPublic = false;
        }
        room.version += 1;
        room.updatedAt = Date.now();
        return {
          room,
          result: {
            reported: true,
            reportCount: nextCount,
            delisted: Boolean(room.delisted),
          },
        };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(res, {
        event: 'room.reported',
        roomCode: outcome.room.code,
        meta: {
          reported: outcome.result.reported,
          reportCount: outcome.result.reportCount,
          delisted: outcome.result.delisted,
          hasReason: Boolean(parsed.data.reason),
        },
      });

      res.json(outcome.result);
    })
  );

  app.post(
    '/api/rooms/:code/rematch',
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const sourceCode = String(req.params.code ?? '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(sourceCode)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Source room not found.');
      }
      const { identity } = await resolveContext(req, { checkRevoked: true });
      const isGuestHost = !identity.user;

      if (isGuestHost) {
        const ok = await applyLimiter(guestCreateRoomLimiter, req, res);
        if (!ok) return;
      }

      const parsed = rematchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? 'Invalid rematch options.'
        );
      }

      const sourceRoom = await store.getRoom(sourceCode);
      if (!sourceRoom) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Source room not found.');
      }

      const requestedPackId = parsed.data.packId ?? null;
      const nextPack = requestedPackId ? getStarterPack(requestedPackId) : null;
      if (requestedPackId && !nextPack) {
        throw new HttpError(400, 'PACK_NOT_FOUND', 'Selected starter pack was not found.');
      }

      const effectiveQuickBrawl = parsed.data.quickBrawl ?? Boolean(sourceRoom.quickBrawl);
      const targetPack = nextPack ?? (sourceRoom.packId ? getStarterPack(sourceRoom.packId) : null);
      const targetPackItemIds = targetPack ? new Set(targetPack.items.map((it) => it.id)) : null;
      const shouldStratifyRematch = Boolean(
        effectiveQuickBrawl &&
          targetPack &&
          targetPack.items.length >= 18 &&
          (Boolean(nextPack) ||
            sourceRoom.items.every((it) => Boolean(targetPackItemIds?.has(it.id))))
      );

      const fallbackNextItems: TierItem[] = nextPack
        ? nextPack.items.map((it) => ({
            id: it.id,
            name: it.name,
            ...(it.subtitle ? { subtitle: it.subtitle } : {}),
            ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
            ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          }))
        : structuredClone(sourceRoom.items);

      if (isGuestHost) {
        const guestImgCheck = validateRoomImageBudget(fallbackNextItems, {
          maxInlineImages: MAX_GUEST_ROOM_INLINE_IMAGES,
          maxInlineEncodedChars: MAX_GUEST_ROOM_INLINE_ENCODED_CHARS,
        });
        if (!guestImgCheck.ok) {
          throw new HttpError(
            401,
            'HOST_SIGNIN_REQUIRED_FOR_BULK_PHOTOS',
            'Sign in free to launch a rematch with more than 10 uploaded photos.'
          );
        }
      }

      let nextIdentity = identity;
      let ownerGuestId: string | null = null;
      if (isGuestHost) {
        const ensured = ensureGuestId(res, identity.session, config);
        ownerGuestId = ensured.guestId;
        nextIdentity = { ...identity, guestId: ensured.guestId, session: ensured.session };
      }

      const requesterIsSourceHost = isRoomHost(sourceRoom, nextIdentity);
      // Prevent private photo leaks via Rematch: non-hosts cannot make a private source room public
      // unless launching a fresh curated starter pack with zero private source items.
      const canPublishRematch =
        !isGuestHost && (Boolean(nextPack) || sourceRoom.isPublic || requesterIsSourceHost);
      const effectiveIsPublic = canPublishRematch
        ? (parsed.data.isPublic ?? sourceRoom.isPublic)
        : false;

      const rematchTitle = parsed.data.title ?? (nextPack ? nextPack.title : sourceRoom.title);
      if (effectiveIsPublic && containsDisallowedLanguage(rematchTitle)) {
        throw new HttpError(
          400,
          'INVALID_INPUT',
          'Public room titles cannot contain slurs or explicit profanity.'
        );
      }

      const viewerSeat = findViewerParticipant(sourceRoom, nextIdentity);
      const now = Date.now();
      const hostDisplayName = (
        nextIdentity.user?.displayName ||
        viewerSeat?.displayName ||
        'Host'
      )
        .trim()
        .slice(0, 32);

      // Carry over multi-round series & Night MVP standings when the source host launches Next Round
      const seriesCarryover = requesterIsSourceHost
        ? accumulateSeriesStandings(sourceRoom)
        : null;

      let created: RoomDocument | null = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const code = generateRoomCode(6);
        const rematchItems =
          shouldStratifyRematch && targetPack
            ? selectQuickBrawlItems(targetPack, code, 12)
            : fallbackNextItems;
        const doc: RoomDocument = {
          code,
          title: rematchTitle,
          description: nextPack ? nextPack.tagline : sourceRoom.description,
          category: nextPack ? nextPack.category : sourceRoom.category,
          packId: nextPack ? nextPack.id : sourceRoom.packId,
          ...(effectiveQuickBrawl ? { quickBrawl: true } : {}),
          isPublic: effectiveIsPublic,
          allowLateJoin: sourceRoom.allowLateJoin !== false,
          lobbyLocked: false,
          ...(sourceRoom.streamerMode ? { streamerMode: true } : {}),
          ownerUid: nextIdentity.user?.uid ?? null,
          ownerGuestId: isGuestHost ? ownerGuestId : null,
          expiresAt: isGuestHost ? now + GUEST_ROOM_TTL_MS : null,
          hostDisplayName,
          memberUids: nextIdentity.user ? [nextIdentity.user.uid] : [],
          auditUids: nextIdentity.user ? [nextIdentity.user.uid] : [],
          autoRevealWhenAllLocked: Boolean(sourceRoom.autoRevealWhenAllLocked),
          autoRevealMinPlayers: Math.max(2, sourceRoom.autoRevealMinPlayers ?? 2),
          tiers: nextPack
            ? structuredClone(DEFAULT_TIER_CONFIGS)
            : structuredClone(sourceRoom.tiers),
          items: rematchItems,
          phase: 'ranking',
          timerSeconds: parsed.data.timerSeconds ?? sourceRoom.timerSeconds,
          timerStartedAt: null,
          timerEndsAt: null,
          createdAt: now,
          updatedAt: now,
          revealedAt: null,
          crowdStatsApplied: false,
          clonedFromCode: sourceRoom.code,
          seriesRound: seriesCarryover?.seriesRound ?? 1,
          ...(seriesCarryover && seriesCarryover.seriesStandings.length > 0
            ? {
                seriesStandings: seriesCarryover.seriesStandings,
                seriesStandingKeys: seriesCarryover.seriesStandingKeys,
              }
            : {}),
          version: 1,
          participants: [
            {
              id: `p-${crypto.randomBytes(6).toString('hex')}`,
              displayName: hostDisplayName,
              uid: nextIdentity.user?.uid ?? null,
              guestId: isGuestHost ? ownerGuestId : null,
              isHost: true,
              joinedAt: now,
              lockedIn: false,
              lockedAt: null,
              placements: {},
              updatedAt: now,
            },
          ],
          reactions: [],
          fanVotes: [],
        };
        try {
          created = await store.createRoom(doc);
          break;
        } catch (err) {
          if (!isAlreadyExistsError(err)) throw err;
        }
      }

      if (!created) {
        throw new HttpError(500, 'CODE_GEN_FAILED', 'Could not create rematch room.');
      }

      // Persist nextRoomCode + nextRoomTitle on sourceRoom when launched by source host
      // so connected squad members see a live "Round 2 is live!" jump banner instead of getting stranded.
      if (requesterIsSourceHost) {
        const nextCode = created.code;
        const nextTitle = created.title;
        await store
          .mutateRoom<void>(sourceRoom.code, (room) => {
            room.nextRoomCode = nextCode;
            room.nextRoomTitle = nextTitle;
            room.version += 1;
            room.updatedAt = Date.now();
            return { room, result: undefined };
          })
          .catch(() => {});
      }

      if (!nextIdentity.user && ownerGuestId) {
        await store.recordGuestRoomLink(ownerGuestId, created.code);
      }

      logEvt(res, {
        event: 'room.rematch_created',
        roomCode: created.code,
        packId: created.packId,
        meta: {
          clonedFromCode: sourceRoom.code,
          guestHosted: isGuestHost,
          isPublic: created.isPublic,
        },
      });

      res.status(201).json({ room: serializeRoomForViewer(created, nextIdentity) });
    })
  );

  // ---- Lightweight Operational Telemetry (zero PII) ----
  app.post(
    '/api/telemetry',
    telemetryLimiter,
    asyncHandler(async (req, res) => {
      const parsed = telemetrySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_TELEMETRY', 'Invalid telemetry payload.');
      }
      logEvt(res, {
        event: `telemetry.${parsed.data.event}`,
        roomCode: parsed.data.roomCode,
        packId: parsed.data.packId,
        meta: parsed.data.meta,
      });
      res.status(204).end();
    })
  );

  // ---- Dynamic PNG & SVG OpenGraph Preview Images ----
  app.get('/api/og/default.png', (_req, res) => {
    const png = renderOgSvgToPng(renderDefaultOgSvg(), 'og:default');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(png);
  });

  app.get(
    '/api/og/pack/:slug.png',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const slug = String(req.params.slug ?? '').trim().toLowerCase();
      const pack = getStarterPack(slug);
      const stats = pack ? await store.getPackCrowdStats(pack.id) : null;
      const cacheKey = pack ? `og:pack:${pack.slug}:${stats?.updatedAt ?? 0}` : 'og:default';
      const png = renderOgSvgToPng(renderPackOgSvg(slug, stats), cacheKey);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.send(png);
    })
  );

  app.get(
    '/api/og/room/:code.png',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const room = ROOM_CODE_RE.test(code) ? await store.getRoom(code) : null;

      if (!room) {
        const png = renderOgSvgToPng(renderDefaultOgSvg(), 'og:default');
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(png);
        return;
      }

      const isRevealed = room.phase === 'revealed';
      const cacheKey = isRevealed
        ? `og:room:${room.code}:v${room.version}`
        : `og:room:${room.code}:v${room.version}:blind`;
      const ttlMs = isRevealed ? undefined : BLIND_OG_CACHE_TTL_MS;
      const png = renderOgSvgToPng(renderRoomOgSvg(room), cacheKey, ttlMs);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', isRevealed ? 'public, max-age=180' : 'no-store');
      res.send(png);
    })
  );

  app.get('/api/og/default.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(renderDefaultOgSvg());
  });

  app.get(
    '/api/og/pack/:slug.svg',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const slug = String(req.params.slug ?? '').trim().toLowerCase();
      const pack = getStarterPack(slug);
      const stats = pack ? await store.getPackCrowdStats(pack.id) : null;
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.send(renderPackOgSvg(slug, stats));
    })
  );

  app.get(
    '/api/og/room/:code.svg',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const room = ROOM_CODE_RE.test(code) ? await store.getRoom(code) : null;
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader(
        'Cache-Control',
        !room
          ? 'public, max-age=300'
          : room.phase === 'revealed'
            ? 'public, max-age=180'
            : 'no-store'
      );
      res.send(renderRoomOgSvg(room));
    })
  );

  // Unknown API routes -> JSON 404
  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404, 'API_NOT_FOUND', 'API endpoint not found.'));
  });

  // ---- SEO Discovery Files ----
  app.get('/robots.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(renderRobotsTxt(config));
  });

  app.get(
    '/sitemap.xml',
    asyncHandler(async (_req, res) => {
      const [publicRooms, templates] = await Promise.all([
        store.listPublicRevealedRooms(50),
        store.listTemplates({ limit: 100 }),
      ]);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=900');
      res.send(renderSitemapXml(config, publicRooms, templates));
    })
  );

  // ---- Static Frontend Assets ----
  if (fs.existsSync(resolvedDistDir)) {
    app.use(
      '/assets',
      express.static(path.join(resolvedDistDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
        index: false,
      })
    );
    app.use(
      express.static(resolvedDistDir, {
        index: false,
        maxAge: '1h',
      })
    );
  }

  // ---- SPA HTML with Server-Side SEO Injection ----
  app.get(
    '/{*splat}',
    asyncHandler(async (req, res) => {
      let room: RoomDocument | null = null;
      let template: StoredCommunityTemplate | null = null;
      const isRoomRoute = /^\/r\//i.test(req.path);
      const roomMatch = SSR_ROOM_PATH_RE.exec(req.path);
      if (roomMatch) {
        const ok = await applyLimiter(ssrRoomReadLimiter, req, res);
        if (!ok) return;
        room = await store.getRoom(roomMatch[1]!.toUpperCase());
      } else {
        const tplMatch = /^\/tier-list\/([a-z0-9-]+)\/?$/i.exec(req.path);
        if (tplMatch) {
          const slug = tplMatch[1]!.toLowerCase();
          if (!getStarterPack(slug)) {
            const ok = await applyLimiter(ssrRoomReadLimiter, req, res);
            if (!ok) return;
            template = await store.getTemplateBySlug(slug);
          }
        }
      }
      const meta = buildPageMeta(
        req.path,
        config,
        room,
        [],
        template ? toPublicTemplate(template) : null
      );
      const html = injectSeoIntoHtml(htmlTemplate, meta);
      const statusCode = meta.statusCode ?? 200;
      res.status(statusCode);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const isPrivateOrDynamic =
        statusCode !== 200 ||
        isRoomRoute ||
        req.path === '/my-boards' ||
        req.path === '/discord-activity' ||
        req.path.startsWith('/discord-activity/') ||
        req.path.startsWith('/auth/');
      res.setHeader(
        'Cache-Control',
        statusCode === 404
          ? 'no-store'
          : isPrivateOrDynamic
            ? 'private, no-cache'
            : 'public, max-age=60, s-maxage=300'
      );
      res.send(html);
    })
  );

  // ---- Global Error Handler ----
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
      return;
    }

    const bodyErr = err as { status?: number; type?: string } | null;
    if (bodyErr?.status === 413 || bodyErr?.type === 'entity.too.large') {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload exceeds size limit.',
        },
      });
      return;
    }
    if (bodyErr?.status === 400 && bodyErr?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body.',
        },
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'Unexpected server error';
    logOperationalEvent({
      severity: 'ERROR',
      event: 'server.unhandled_error',
      requestId: String(res.locals.requestId ?? ''),
      meta: { message, path: req.path, method: req.method },
    });

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: config.isProd ? 'Something went wrong. Please try again.' : message,
      },
    });
  });

  return app;
}
