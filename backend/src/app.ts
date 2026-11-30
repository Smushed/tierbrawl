import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { computeConsensusReport, computeSoloVsCrowd } from '../../shared/consensus.js';
import { getStarterPack, STARTER_PACKS } from '../../shared/packs.js';
import { getDailySpotlight, GROUP_SUGGESTIONS } from '../../shared/suggestions.js';
import {
  DEFAULT_TIER_CONFIGS,
  TIER_WEIGHTS,
  type BallotPlacements,
  type FanPollSummary,
  type PublicParticipant,
  type ReactionChirp,
  type ReactionKind,
  type RoomDocument,
  type RoomPublicResponse,
  type TierItem,
  type TierKey,
} from '../../shared/types.js';
import {
  clearSessionCookie,
  completeDiscordOAuth,
  ensureGuestId,
  resolveRequestIdentity,
  startDiscordOAuth,
  verifyFacebookSignedRequest,
  writeSessionCookie,
  type RequestIdentity,
} from './auth.js';
import { resolveImagesBatch, suggestFromCatalogAndWiki } from './catalog.js';
import { getPublicConfig, type AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { getAdminAuth } from './firebaseAdmin.js';
import {
  computeMonetizationFlags,
  getClientIp,
  logCommercialEvent,
  type MonetizationFlags,
} from './logger.js';
import {
  buildPageMeta,
  escapeHtml,
  injectSeoIntoHtml,
  renderAdsTxt,
  renderDefaultOgSvg,
  renderPackOgSvg,
  renderRobotsTxt,
  renderRoomOgSvg,
  renderSitemapXml,
} from './seo.js';
import type { DataStore, RoomMutationOutcome } from './store/types.js';
import {
  createRoomSchema,
  fanVoteSchema,
  joinRoomSchema,
  lockBallotSchema,
  normalizeTierOrder,
  privacyUpdateSchema,
  reactionChirpSchema,
  rematchSchema,
  resolveImagesSchema,
  saveBallotSchema,
  soloSubmitSchema,
  telemetrySchema,
} from './validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_PARTICIPANTS_PER_ROOM = 24;
const MAX_REACTIONS_PER_ROOM = 80;
const MAX_FAN_VOTES_PER_ROOM = 500;
const TIMER_GRACE_MS = 1_500;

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

function buildCrowdDeltaForReveal(
  room: RoomDocument
): RoomMutationOutcome['crowdDelta'] | undefined {
  if (!room.packId || room.crowdStatsApplied) return undefined;
  const pack = getStarterPack(room.packId);
  if (!pack) return undefined;
  const validPackItemIds = new Set(pack.items.map((i) => i.id));

  const totals = new Map<string, { scoreSum: number; voteCount: number }>();
  for (const p of room.participants) {
    for (const [itemId, tier] of Object.entries(p.placements)) {
      if (!validPackItemIds.has(itemId)) continue;
      if (!(tier in TIER_WEIGHTS)) continue;
      const prev = totals.get(itemId) ?? { scoreSum: 0, voteCount: 0 };
      prev.scoreSum += TIER_WEIGHTS[tier];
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

function transitionToRevealed(room: RoomDocument, now: number): RoomMutationOutcome['crowdDelta'] | undefined {
  if (room.phase === 'revealed') return undefined;
  room.phase = 'revealed';
  room.revealedAt = now;
  for (const p of room.participants) {
    if (!p.lockedIn && Object.keys(p.placements).length > 0) {
      p.lockedIn = true;
      p.lockedAt = now;
    }
  }
  const crowdDelta = buildCrowdDeltaForReveal(room);
  // Always mark applied so post-reveal mutations never re-read pack_stats
  room.crowdStatsApplied = true;
  return crowdDelta;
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

function sanitizePlacementsForRoom(
  room: RoomDocument,
  placements: Record<string, TierKey>
): BallotPlacements {
  const validItemIds = new Set(room.items.map((i) => i.id));
  const clean: BallotPlacements = {};
  for (const [itemId, tier] of Object.entries(placements)) {
    if (validItemIds.has(itemId) && tier in TIER_WEIGHTS) {
      clean[itemId] = tier;
    }
  }
  return clean;
}

export function serializeRoomForViewer(
  room: RoomDocument,
  identity: RequestIdentity
): RoomPublicResponse {
  const isRevealed = room.phase === 'revealed';
  const viewerSeat = findViewerParticipant(room, identity);
  const isHost = Boolean(
    (identity.user && room.ownerUid === identity.user.uid) || viewerSeat?.isHost
  );

  // CRITICAL BLIND REDACTION: Never attach opponent placements when phase !== 'revealed'
  const participants: PublicParticipant[] = room.participants.map((p) => {
    const isYou = viewerSeat?.id === p.id;
    const base: PublicParticipant = {
      id: p.id,
      displayName: p.displayName,
      isHost: p.isHost,
      isYou,
      joinedAt: p.joinedAt,
      lockedIn: p.lockedIn,
      lockedAt: p.lockedAt,
      placedCount: Object.keys(p.placements).length,
    };
    if (isRevealed) {
      base.placements = { ...p.placements };
    }
    return base;
  });

  const consensus = isRevealed
    ? computeConsensusReport(
        room.items,
        room.participants.map((p) => ({
          participantId: p.id,
          displayName: p.displayName,
          placements: p.placements,
        })),
        room.tiers
      )
    : null;

  const reactionCounts: Record<ReactionKind, number> = {
    VALID: 0,
    CRIMINAL: 0,
    BASED: 0,
    RIGGED: 0,
  };
  const publicReactions: ReactionChirp[] = [];
  if (isRevealed) {
    for (const r of room.reactions) {
      reactionCounts[r.kind] = (reactionCounts[r.kind] ?? 0) + 1;
      publicReactions.push({
        id: r.id,
        kind: r.kind,
        authorName: r.authorName,
        authorKey: 'redacted',
        targetParticipantId: r.targetParticipantId ?? null,
        targetItemId: r.targetItemId ?? null,
        createdAt: r.createdAt,
      });
    }
  }

  let fanPoll: FanPollSummary | null = null;
  if (isRevealed) {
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

  return {
    code: room.code,
    title: room.title,
    description: room.description,
    category: room.category,
    packId: room.packId,
    isPublic: room.isPublic,
    hostDisplayName: room.hostDisplayName,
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
    version: room.version,
    serverNow: Date.now(),
    viewer: {
      isAuthenticated: Boolean(identity.user),
      isHost,
      participantId: viewerSeat?.id ?? null,
      displayName: viewerSeat?.displayName ?? identity.user?.displayName ?? null,
      lockedIn: viewerSeat?.lockedIn ?? false,
      placements: viewerSeat ? { ...viewerSeat.placements } : {},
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

function buildContentSecurityPolicy(config: AppConfig): string {
  const ads = Boolean(config.adsense.clientId);
  const scriptSrc = [
    "'self'",
    'https://apis.google.com',
    'https://accounts.google.com',
    ...(ads
      ? [
          'https://pagead2.googlesyndication.com',
          'https://partner.googleadservices.com',
          'https://adservice.google.com',
          'https://tpc.googlesyndication.com',
          'https://ep2.adtrafficquality.google',
          'https://fundingchoicesmessages.google.com',
        ]
      : []),
  ];
  const connectSrc = [
    "'self'",
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://www.googleapis.com',
    'https://*.firebaseapp.com',
    ...(ads
      ? [
          'https://pagead2.googlesyndication.com',
          'https://googleads.g.doubleclick.net',
          'https://ep1.adtrafficquality.google',
          'https://ep2.adtrafficquality.google',
          'https://fundingchoicesmessages.google.com',
        ]
      : []),
  ];
  const frameSrc = [
    "'self'",
    'https://*.firebaseapp.com',
    'https://accounts.google.com',
    'https://appleid.apple.com',
    'https://github.com',
    'https://www.facebook.com',
    ...(ads
      ? [
          'https://googleads.g.doubleclick.net',
          'https://tpc.googlesyndication.com',
          'https://ep2.adtrafficquality.google',
          'https://fundingchoicesmessages.google.com',
          'https://www.google.com',
        ]
      : []),
  ];

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self' https://discord.com",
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
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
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
  // Firebase Hosting CDN -> Cloud Run GFE traverses 2 trusted proxy hops in production
  app.set('trust proxy', config.isProd ? 2 : 1);
  app.disable('x-powered-by');

  const resolvedDistDir =
    frontendDistDir ?? path.resolve(__dirname, '../../../dist/frontend');
  const htmlTemplate = loadFrontendHtmlTemplate(resolvedDistDir);
  const cspHeader = buildContentSecurityPolicy(config);

  // Core middleware
  app.use(compression());
  app.use(express.json({ limit: '600kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  // Request ID & Security Headers
  app.use((req, res, next) => {
    const reqId = crypto.randomBytes(8).toString('hex');
    res.locals.requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', cspHeader);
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
    // Meta Data Deletion Webhook uses signed_request HMAC verification instead of browser Origin
    if (req.path === '/auth/facebook/data-deletion') return next();

    const host = req.headers.host;
    const dynamicAllowed = new Set(allowedOrigins);
    if (host) {
      dynamicAllowed.add(`https://${host}`);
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

    // Allow non-browser / fetch calls that include Authorization Bearer or explicit X-Requested-With header
    // (or in test environment with JSON Content-Type), blocking cross-site plain form submissions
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
  const authJoinLimiter = makeLimiter(15 * 60 * 1000, 60);
  const ballotLimiter = makeLimiter(5 * 60 * 1000, 180);
  const soloLimiter = makeLimiter(15 * 60 * 1000, 15);
  const roomReadLimiter = makeLimiter(5 * 60 * 1000, 300);
  const socialLimiter = makeLimiter(5 * 60 * 1000, 60);
  const catalogLimiter = makeLimiter(5 * 60 * 1000, 90);
  const telemetryLimiter = makeLimiter(5 * 60 * 1000, 120);

  // Async route helper
  const asyncHandler =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };

  async function resolveContext(
    req: Request,
    options?: { checkRevoked?: boolean }
  ): Promise<{
    identity: RequestIdentity;
    monetizationFlags: MonetizationFlags;
    accountDoNotSell: boolean;
  }> {
    const identity = await resolveRequestIdentity(req, config, options);
    let accountDoNotSell = false;
    if (identity.user) {
      const profile = await store.getUserProfile(identity.user.uid);
      accountDoNotSell = profile?.doNotSell ?? false;
    }
    const monetizationFlags = computeMonetizationFlags(
      req,
      Boolean(identity.session.dns),
      accountDoNotSell
    );
    return { identity, monetizationFlags, accountDoNotSell };
  }

  function logEvt(
    req: Request,
    res: Response,
    identity: RequestIdentity,
    monetizationFlags: MonetizationFlags,
    extra: Parameters<typeof logCommercialEvent>[0]
  ): void {
    logCommercialEvent({
      ...extra,
      requestId: String(res.locals.requestId ?? ''),
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] ?? ''),
      accountUid: identity.user?.uid ?? null,
      email: identity.user?.email ?? null,
      guestId: identity.guestId,
      monetizationFlags,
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

  // ---- Account & Privacy ----
  app.get(
    '/api/me',
    asyncHandler(async (req, res) => {
      const { identity, monetizationFlags } = await resolveContext(req);
      res.setHeader('Cache-Control', 'private, no-store');

      if (!identity.user) {
        res.json({
          authenticated: false,
          user: null,
          hasGuestSession: Boolean(identity.guestId),
          privacy: {
            doNotSell: monetizationFlags.doNotSell,
            gpcDetected: monetizationFlags.gpcSignal,
            commercialSaleEligible: monetizationFlags.commercialSaleEligible,
          },
        });
        return;
      }

      const profile = await store.upsertUserProfile(identity.user.uid, {
        displayName: identity.user.displayName,
        email: identity.user.email,
        providerIds: identity.user.providerIds,
      });

      // Keep __session dns flag synced with account-level opt-out across devices
      if (profile.doNotSell && !identity.session.dns) {
        writeSessionCookie(res, { ...identity.session, v: 1, dns: true }, config);
      }

      res.json({
        authenticated: true,
        user: {
          uid: profile.uid,
          displayName: profile.displayName,
          email: profile.email,
          providerIds: profile.providerIds,
          doNotSell: profile.doNotSell || monetizationFlags.doNotSell,
          createdAt: profile.createdAt,
        },
        hasGuestSession: Boolean(identity.guestId),
        privacy: {
          doNotSell: monetizationFlags.doNotSell,
          gpcDetected: monetizationFlags.gpcSignal,
          commercialSaleEligible: monetizationFlags.commercialSaleEligible,
        },
      });
    })
  );

  app.get(
    '/api/privacy',
    asyncHandler(async (req, res) => {
      const { monetizationFlags } = await resolveContext(req);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        doNotSell: monetizationFlags.doNotSell,
        gpcDetected: monetizationFlags.gpcSignal,
        commercialSaleEligible: monetizationFlags.commercialSaleEligible,
      });
    })
  );

  app.put(
    '/api/privacy',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const parsed = privacyUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid privacy settings.', parsed.error.flatten());
      }
      const { identity } = await resolveContext(req, { checkRevoked: true });
      const nextSession = {
        ...identity.session,
        v: 1 as const,
        dns: parsed.data.doNotSell,
      };
      writeSessionCookie(res, nextSession, config);

      if (identity.user) {
        await store.upsertUserProfile(identity.user.uid, {
          displayName: identity.user.displayName,
          email: identity.user.email,
          providerIds: identity.user.providerIds,
          doNotSell: parsed.data.doNotSell,
        });
      }

      const updatedFlags = computeMonetizationFlags(req, parsed.data.doNotSell, parsed.data.doNotSell);
      logEvt(req, res, identity, updatedFlags, {
        event: 'privacy.preference_updated',
        meta: { doNotSell: updatedFlags.doNotSell },
      });

      res.json({
        doNotSell: updatedFlags.doNotSell,
        gpcDetected: updatedFlags.gpcSignal,
        commercialSaleEligible: updatedFlags.commercialSaleEligible,
      });
    })
  );

  app.delete(
    '/api/me',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity, monetizationFlags } = await resolveContext(req, { checkRevoked: true });
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in required to delete your account.');
      }

      const { roomsAnonymized } = await store.deleteAndAnonymizeAccount(
        identity.user.uid,
        identity.guestId
      );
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

      if (config.authMode === 'firebase') {
        try {
          await getAdminAuth(config.gcpProjectId).deleteUser(identity.user.uid);
        } catch {
          // Account may already have been deleted in Firebase Auth
        }
      }

      clearSessionCookie(res, config);

      logEvt(req, res, identity, monetizationFlags, {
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
      const { identity, monetizationFlags } = await resolveContext(req, { checkRevoked: true });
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

      // Clear guest ID from __session while preserving privacy pref
      writeSessionCookie(
        res,
        {
          v: 1,
          ...(identity.session.dns !== undefined ? { dns: identity.session.dns } : {}),
        },
        config
      );

      logEvt(req, res, identity, monetizationFlags, {
        event: 'auth.guest_claimed',
        meta: { ...outcome },
      });

      res.json({ claimed: true, ...outcome });
    })
  );

  // ---- Discord OAuth2 ----
  app.get(
    '/api/auth/discord/start',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity } = await resolveContext(req);
      const url = startDiscordOAuth(req, res, identity.session, config);
      res.redirect(302, url);
    })
  );

  app.get(
    '/api/auth/discord/callback',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const { identity, monetizationFlags } = await resolveContext(req);
      const result = await completeDiscordOAuth(req, res, identity.session, config);
      await store.upsertUserProfile(result.uid, {
        displayName: result.displayName,
        email: result.email,
        providerIds: ['discord'],
      });
      logCommercialEvent({
        event: 'auth.discord_signin',
        requestId: String(res.locals.requestId ?? ''),
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] ?? ''),
        accountUid: result.uid,
        email: result.email,
        guestId: identity.guestId,
        monetizationFlags,
      });
      const fragment = new URLSearchParams({
        token: result.customToken,
        next: result.nextPath,
      }).toString();
      res.redirect(302, `/auth/discord-complete#${fragment}`);
    })
  );

  // ---- Facebook Meta Data Deletion Callback ----
  app.post(
    '/api/auth/facebook/data-deletion',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      if (!config.facebookAppSecret) {
        throw new HttpError(503, 'FACEBOOK_NOT_CONFIGURED', 'Facebook app secret is not configured.');
      }
      const signedRequest =
        typeof req.body?.signed_request === 'string' ? req.body.signed_request : '';
      const payload = verifyFacebookSignedRequest(signedRequest, config.facebookAppSecret);

      // Resolve candidate UIDs first, anonymize Firestore BEFORE deleting Firebase Auth user
      let roomsAnonymized = 0;
      const candidateUids = new Set<string>([`facebook:${payload.user_id}`]);
      let fbAuthUid: string | null = null;

      if (config.authMode === 'firebase') {
        try {
          const fbUser = await getAdminAuth(config.gcpProjectId).getUserByProviderUid(
            'facebook.com',
            payload.user_id
          );
          candidateUids.add(fbUser.uid);
          fbAuthUid = fbUser.uid;
        } catch {
          // User not found in Firebase Auth
        }
      }

      for (const uid of candidateUids) {
        const outcome = await store.deleteAndAnonymizeAccount(uid);
        roomsAnonymized += outcome.roomsAnonymized;
      }

      if (config.authMode === 'firebase' && fbAuthUid) {
        await getAdminAuth(config.gcpProjectId).deleteUser(fbAuthUid).catch(() => {});
      }

      const confirmationCode = `FB-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const now = Date.now();
      const providerUserHash = crypto
        .createHash('sha256')
        .update(`fb:${payload.user_id}`)
        .digest('hex');
      await store.saveDeletionConfirmation({
        confirmationCode,
        provider: 'facebook',
        providerUserHash,
        status: 'completed',
        requestedAt: now,
        completedAt: now,
        roomsAnonymized,
      });

      logCommercialEvent({
        event: 'auth.facebook_data_deletion',
        requestId: String(res.locals.requestId ?? ''),
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] ?? ''),
        meta: { confirmationCode, roomsAnonymized },
      });

      res.json({
        url: `${config.appOrigin}/api/auth/facebook/deletion-status/${confirmationCode}`,
        confirmation_code: confirmationCode,
      });
    })
  );

  app.get(
    '/api/auth/facebook/deletion-status/:code',
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim();
      const doc = await store.getDeletionConfirmation(code);
      if (!doc) {
        throw new HttpError(404, 'NOT_FOUND', 'Deletion confirmation code not found.');
      }
      if (req.headers.accept?.includes('text/html')) {
        res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Data Deletion Status — Tier Brawl</title></head><body style="background:#090B10;color:#F8FAFC;font-family:system-ui,sans-serif;padding:2rem;"><h1>Tier Brawl Data Deletion Confirmation</h1><p>Confirmation Code: <code>${escapeHtml(doc.confirmationCode)}</code></p><p>Status: <strong>${escapeHtml(doc.status)}</strong></p><p>Rooms anonymized: ${doc.roomsAnonymized}</p></body></html>`);
        return;
      }
      res.json({
        confirmationCode: doc.confirmationCode,
        provider: doc.provider,
        status: doc.status,
        completedAt: doc.completedAt,
        roomsAnonymized: doc.roomsAnonymized,
      });
    })
  );

  // ---- Discovery, Packs & Solo Mode ----
  app.get(
    '/api/packs',
    asyncHandler(async (_req, res) => {
      const spotlight = getDailySpotlight();
      const statsEntries = await Promise.all(
        STARTER_PACKS.map(async (p) => [p.id, await store.getPackCrowdStats(p.id)] as const)
      );
      const statsById = Object.fromEntries(statsEntries);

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
      for (const [id, tier] of Object.entries(parsed.data.placements)) {
        if (validIds.has(id)) cleanPlacements[id] = tier;
      }
      if (Object.keys(cleanPlacements).length === 0) {
        throw new HttpError(400, 'EMPTY_BALLOT', 'Rank at least one item to compare with the crowd.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      const updatedStats = await store.recordSoloPackSubmission(pack.id, cleanPlacements);
      const comparison = computeSoloVsCrowd(pack, cleanPlacements, updatedStats);

      logEvt(req, res, identity, monetizationFlags, {
        event: 'solo.ballot_scored',
        packId: pack.id,
        roomTopic: pack.title,
        placements: cleanPlacements,
        meta: {
          contrarianScore: comparison.contrarianScore,
          exactTierMatchPct: comparison.exactTierMatchPct,
          placedCount: comparison.placedCount,
        },
      });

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
        throw new HttpError(400, 'INVALID_INPUT', 'Provide 1 to 36 item names to resolve.');
      }
      const images = await resolveImagesBatch(parsed.data.queries);
      res.json({ images });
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

  // ---- Room Lifecycle ----
  app.post(
    '/api/rooms',
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const { identity, monetizationFlags } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(
          401,
          'HOST_SIGNIN_REQUIRED',
          'Sign in to host a multiplayer Tier Brawl war room. Friends join free with zero signup.'
        );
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
      const hostDisplayName = (input.hostDisplayName || identity.user.displayName || 'Host')
        .trim()
        .slice(0, 32);

      // Deduplicate item IDs cleanly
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
        const doc: RoomDocument = {
          code,
          title: input.title,
          description: input.description,
          category: input.category,
          packId: input.packId && getStarterPack(input.packId) ? input.packId : null,
          isPublic: input.isPublic,
          ownerUid: identity.user.uid,
          hostDisplayName,
          memberUids: [identity.user.uid],
          auditUids: [identity.user.uid],
          autoRevealWhenAllLocked: input.autoRevealWhenAllLocked,
          tiers,
          items,
          phase: 'ranking',
          timerSeconds: input.timerSeconds,
          timerStartedAt,
          timerEndsAt,
          createdAt: now,
          updatedAt: now,
          revealedAt: null,
          crowdStatsApplied: false,
          clonedFromCode: input.clonedFromCode,
          version: 1,
          participants: [
            {
              id: `p-${crypto.randomBytes(6).toString('hex')}`,
              displayName: hostDisplayName,
              uid: identity.user.uid,
              guestId: null,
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
        throw new HttpError(500, 'CODE_GEN_FAILED', 'Could not allocate room code. Retry.');
      }

      await store.upsertUserProfile(identity.user.uid, {
        displayName: identity.user.displayName,
        email: identity.user.email,
        providerIds: identity.user.providerIds,
      });

      logEvt(req, res, identity, monetizationFlags, {
        event: 'room.created',
        roomCode: created.code,
        roomTopic: created.title,
        packId: created.packId,
        itemPool: created.items.map((i) => i.name),
        meta: {
          itemCount: created.items.length,
          timerSeconds: created.timerSeconds,
          isPublic: created.isPublic,
          clonedFromCode: created.clonedFromCode,
        },
      });

      res.status(201).json({ room: serializeRoomForViewer(created, identity) });
    })
  );

  app.get(
    '/api/rooms/:code',
    roomReadLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9]{4,10}$/.test(code)) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      let room = await store.getRoom(code);
      if (!room) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      // Auto-reveal if countdown timer expired on server and at least 1 vote exists
      const now = Date.now();
      if (room.phase === 'ranking' && room.timerEndsAt !== null && now >= room.timerEndsAt) {
        const revealedOutcome = await store.mutateRoom<boolean>(
          code,
          (current) => {
            if (current.phase !== 'ranking') return null;
            if (current.timerEndsAt === null || Date.now() < current.timerEndsAt) return null;
            const hasAnyVote = current.participants.some(
              (p) => Object.keys(p.placements).length > 0
            );
            if (!hasAnyVote) return null;
            const crowdDelta = transitionToRevealed(current, Date.now());
            current.version += 1;
            current.updatedAt = Date.now();
            return { room: current, result: true, crowdDelta };
          },
          { mayReveal: true }
        );
        if (revealedOutcome) {
          room = revealedOutcome.room;
          const report = computeConsensusReport(
            room.items,
            room.participants.map((p) => ({
              participantId: p.id,
              displayName: p.displayName,
              placements: p.placements,
            })),
            room.tiers
          );
          logEvt(req, res, identity, monetizationFlags, {
            event: 'room.revealed_timer',
            roomCode: room.code,
            roomTopic: room.title,
            packId: room.packId,
            superlatives: report.superlatives.map((s) => ({
              id: s.id,
              subject: s.subjectName,
              metric: s.metricLabel,
            })),
          });
        }
      }

      // Viewer-scoped ETag so polling uses 304 Not Modified without leaking across users
      const viewerSeat = findViewerParticipant(room, identity);
      const viewerScope = identity.user
        ? `u:${identity.user.uid}`
        : identity.guestId
          ? `g:${identity.guestId}`
          : 'anon';
      const etagRaw = `${room.code}:v${room.version}:${room.phase}:${viewerScope}:${viewerSeat?.updatedAt ?? 0}`;
      const etag = `W/"${crypto.createHash('sha1').update(etagRaw).digest('base64url')}"`;

      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('Vary', 'Cookie, Authorization');
      res.setHeader('ETag', etag);

      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      res.json({ room: serializeRoomForViewer(room, identity) });
    })
  );

  app.delete(
    '/api/rooms/:code',
    authJoinLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const { identity, monetizationFlags } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in required.');
      }
      const deleted = await store.deleteRoom(code, identity.user.uid);
      if (!deleted) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found or you are not the host.');
      }
      logEvt(req, res, identity, monetizationFlags, {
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
      const parsed = joinRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'INVALID_NAME',
          parsed.error.issues[0]?.message ?? 'Enter a valid display name.'
        );
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      let guestId = identity.guestId;
      let nextIdentity = identity;

      if (!identity.user) {
        const ensured = ensureGuestId(res, identity.session, config);
        guestId = ensured.guestId;
        nextIdentity = { ...identity, guestId, session: ensured.session };
      }

      const displayName = parsed.data.displayName;
      const now = Date.now();

      const outcome = await store.mutateRoom<'joined' | 'rejoined'>(
        code,
        (room) => {
          const ts = Date.now();
          if (room.phase === 'ranking' && room.timerEndsAt !== null && ts >= room.timerEndsAt) {
            const hasAnyVote = room.participants.some((p) => Object.keys(p.placements).length > 0);
            if (hasAnyVote) {
              throw new HttpError(
                409,
                'ROOM_ALREADY_REVEALED',
                'The countdown timer has expired. Refresh to view the consensus reveal!'
              );
            }
          }

          // Check if already in room
          const existing = findViewerParticipant(room, nextIdentity);
          if (existing) {
            if (room.phase === 'ranking') {
              existing.displayName = displayName;
              existing.updatedAt = ts;
              room.version += 1;
              room.updatedAt = ts;
            }
            return { room, result: 'rejoined' };
          }

          if (room.phase !== 'ranking') {
            throw new HttpError(
              409,
              'ROOM_ALREADY_REVEALED',
              'This room has already revealed its consensus board. You can view the results and vote in the fan poll!'
            );
          }

          if (room.participants.length >= MAX_PARTICIPANTS_PER_ROOM) {
            throw new HttpError(
              409,
              'ROOM_FULL',
              `This room is at the ${MAX_PARTICIPANTS_PER_ROOM}-player maximum.`
            );
          }

          room.participants.push({
            id: `p-${crypto.randomBytes(6).toString('hex')}`,
            displayName,
            uid: nextIdentity.user?.uid ?? null,
            guestId: nextIdentity.user ? null : guestId,
            isHost: false,
            joinedAt: ts,
            lockedIn: false,
            lockedAt: null,
            placements: {},
            updatedAt: ts,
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
          return { room, result: 'joined' };
        }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (!nextIdentity.user && guestId) {
        await store.recordGuestRoomLink(guestId, outcome.room.code);
      }

      logEvt(req, res, nextIdentity, monetizationFlags, {
        event: 'room.joined',
        roomCode: outcome.room.code,
        roomTopic: outcome.room.title,
        meta: { status: outcome.result, displayName },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, nextIdentity) });
    })
  );

  app.put(
    '/api/rooms/:code/ballot',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const parsed = saveBallotSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_BALLOT', 'Invalid tier placements.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      const outcome = await store.mutateRoom<{
        placements: BallotPlacements;
        timerRevealed: boolean;
      }>(
        code,
        (room) => {
          const now = Date.now();
          if (room.phase !== 'ranking') {
            throw new HttpError(409, 'ALREADY_REVEALED', 'Consensus has already been revealed.');
          }

          const seat = findViewerParticipant(room, identity);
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
            room.timerEndsAt !== null && now > room.timerEndsAt + TIMER_GRACE_MS;
          if (!pastGrace) {
            seat.placements = sanitizePlacementsForRoom(room, parsed.data.placements);
            seat.updatedAt = now;
          }

          if (room.timerEndsAt !== null && now >= room.timerEndsAt) {
            const hasAnyVote = room.participants.some((p) => Object.keys(p.placements).length > 0);
            if (hasAnyVote) {
              const crowdDelta = transitionToRevealed(room, now);
              room.version += 1;
              room.updatedAt = now;
              return {
                room,
                result: { placements: { ...seat.placements }, timerRevealed: true },
                crowdDelta,
              };
            }
          }

          room.version += 1;
          room.updatedAt = now;
          return {
            room,
            result: { placements: { ...seat.placements }, timerRevealed: false },
          };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (outcome.result.timerRevealed) {
        const serialized = serializeRoomForViewer(outcome.room, identity);
        logEvt(req, res, identity, monetizationFlags, {
          event: 'room.revealed_timer',
          roomCode: outcome.room.code,
          roomTopic: outcome.room.title,
          packId: outcome.room.packId,
          superlatives: serialized.consensus?.superlatives.map((s) => ({
            id: s.id,
            subject: s.subjectName,
            metric: s.metricLabel,
          })),
        });
        res.json({ room: serialized });
        return;
      }

      logEvt(req, res, identity, monetizationFlags, {
        event: 'ballot.saved',
        roomCode: outcome.room.code,
        roomTopic: outcome.room.title,
        placements: outcome.result.placements,
        meta: { placedCount: Object.keys(outcome.result.placements).length },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/lock',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const parsed = lockBallotSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid lock payload.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);

      // Compute all outcome flags purely inside transaction updater so Firestore retries never drift
      const outcome = await store.mutateRoom<{
        autoRevealed: boolean;
        timerRevealed: boolean;
        savedPlacements: BallotPlacements;
      }>(
        code,
        (room) => {
          const now = Date.now();
          if (room.phase !== 'ranking') {
            throw new HttpError(409, 'ALREADY_REVEALED', 'Consensus has already been revealed.');
          }

          const seat = findViewerParticipant(room, identity);
          if (!seat) {
            throw new HttpError(403, 'NOT_IN_ROOM', 'Join the room before locking in.');
          }

          if (
            room.timerEndsAt !== null &&
            now > room.timerEndsAt + TIMER_GRACE_MS
          ) {
            const hasAnyVote = room.participants.some((p) => Object.keys(p.placements).length > 0);
            if (hasAnyVote) {
              const crowdDelta = transitionToRevealed(room, now);
              room.version += 1;
              room.updatedAt = now;
              return {
                room,
                result: {
                  autoRevealed: false,
                  timerRevealed: true,
                  savedPlacements: { ...seat.placements },
                },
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
          }

          if (parsed.data.lockedIn && Object.keys(seat.placements).length === 0) {
            throw new HttpError(400, 'EMPTY_BALLOT', 'Rank at least one item before locking in.');
          }

          seat.lockedIn = parsed.data.lockedIn;
          seat.lockedAt = parsed.data.lockedIn ? now : null;
          seat.updatedAt = now;

          let crowdDelta: RoomMutationOutcome['crowdDelta'];
          let autoRevealed = false;
          // Auto-reveal when enabled and >= 2 joined participants are ALL locked in
          if (
            parsed.data.lockedIn &&
            room.autoRevealWhenAllLocked !== false &&
            room.participants.length >= 2 &&
            room.participants.every((p) => p.lockedIn)
          ) {
            crowdDelta = transitionToRevealed(room, now);
            autoRevealed = true;
          }

          room.version += 1;
          room.updatedAt = now;
          return {
            room,
            result: {
              autoRevealed,
              timerRevealed: false,
              savedPlacements: { ...seat.placements },
            },
            crowdDelta,
          };
        },
        { mayReveal: true }
      );

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      logEvt(req, res, identity, monetizationFlags, {
        event: parsed.data.lockedIn ? 'ballot.locked' : 'ballot.unlocked',
        roomCode: outcome.room.code,
        roomTopic: outcome.room.title,
        placements: outcome.result.savedPlacements,
        meta: {
          autoRevealed: outcome.result.autoRevealed,
          timerRevealed: outcome.result.timerRevealed,
        },
      });

      if (outcome.result.autoRevealed || outcome.result.timerRevealed) {
        const serialized = serializeRoomForViewer(outcome.room, identity);
        logEvt(req, res, identity, monetizationFlags, {
          event: outcome.result.timerRevealed ? 'room.revealed_timer' : 'room.revealed_all_locked',
          roomCode: outcome.room.code,
          roomTopic: outcome.room.title,
          packId: outcome.room.packId,
          superlatives: serialized.consensus?.superlatives.map((s) => ({
            id: s.id,
            subject: s.subjectName,
            metric: s.metricLabel,
          })),
        });
        res.json({ room: serialized });
        return;
      }

      res.json({ room: serializeRoomForViewer(outcome.room, identity) });
    })
  );

  app.post(
    '/api/rooms/:code/start-timer',
    ballotLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const { identity, monetizationFlags } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can start the clock.');
      }

      const outcome = await store.mutateRoom<void>(code, (room) => {
        if (room.ownerUid !== identity.user!.uid) {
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

      logEvt(req, res, identity, monetizationFlags, {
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
      const { identity, monetizationFlags } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Only the room host can trigger Reveal Consensus.');
      }

      const outcome = await store.mutateRoom<boolean>(
        code,
        (room) => {
          if (room.ownerUid !== identity.user!.uid) {
            throw new HttpError(403, 'HOST_ONLY', 'Only the room host can trigger Reveal Consensus.');
          }
          if (room.phase === 'revealed') {
            return { room, result: false };
          }
          const hasAnyVote = room.participants.some((p) => Object.keys(p.placements).length > 0);
          if (!hasAnyVote) {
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
        logEvt(req, res, identity, monetizationFlags, {
          event: 'room.revealed_host',
          roomCode: outcome.room.code,
          roomTopic: outcome.room.title,
          packId: outcome.room.packId,
          superlatives: serialized.consensus?.superlatives.map((s) => ({
            id: s.id,
            subject: s.subjectName,
            metric: s.metricLabel,
          })),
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
      const parsed = reactionChirpSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_REACTION', 'Invalid reaction payload.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      let nextIdentity = identity;
      if (!identity.user && !identity.guestId) {
        const ensured = ensureGuestId(res, identity.session, config);
        nextIdentity = { ...identity, guestId: ensured.guestId, session: ensured.session };
      }

      const authorKey = getViewerVoterKey(nextIdentity) ?? 'anon';
      const now = Date.now();

      const outcome = await store.mutateRoom<ReactionChirp>(code, (room) => {
        if (room.phase !== 'revealed') {
          throw new HttpError(
            409,
            'NOT_REVEALED_YET',
            'Reactions unlock once consensus is revealed.'
          );
        }
        const seat = findViewerParticipant(room, nextIdentity);
        const authorName = (
          seat?.displayName ||
          parsed.data.authorName ||
          nextIdentity.user?.displayName ||
          'Spectator'
        )
          .trim()
          .slice(0, 32);

        const targetParticipantId =
          parsed.data.targetParticipantId &&
          room.participants.some((p) => p.id === parsed.data.targetParticipantId)
            ? parsed.data.targetParticipantId
            : null;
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
          targetItemId,
          createdAt: now,
        };

        room.reactions.push(chirp);
        if (room.reactions.length > MAX_REACTIONS_PER_ROOM) {
          room.reactions = room.reactions.slice(-MAX_REACTIONS_PER_ROOM);
        }
        if (nextIdentity.user) {
          if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];
          if (!room.auditUids.includes(nextIdentity.user.uid)) {
            room.auditUids.push(nextIdentity.user.uid);
          }
        }
        room.version += 1;
        room.updatedAt = now;
        return { room, result: chirp };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (!nextIdentity.user && nextIdentity.guestId) {
        await store.recordGuestRoomLink(nextIdentity.guestId, outcome.room.code);
      }

      logEvt(req, res, nextIdentity, monetizationFlags, {
        event: 'room.reaction_posted',
        roomCode: outcome.room.code,
        meta: {
          kind: outcome.result.kind,
          targetParticipantId: outcome.result.targetParticipantId,
          targetItemId: outcome.result.targetItemId,
        },
      });

      res.status(201).json({ room: serializeRoomForViewer(outcome.room, nextIdentity) });
    })
  );

  app.post(
    '/api/rooms/:code/fan-vote',
    socialLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code ?? '').trim().toUpperCase();
      const parsed = fanVoteSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_VOTE', 'Invalid fan poll vote.');
      }

      const { identity, monetizationFlags } = await resolveContext(req);
      let nextIdentity = identity;
      if (!identity.user) {
        const ensured = ensureGuestId(res, identity.session, config);
        nextIdentity = { ...identity, guestId: ensured.guestId, session: ensured.session };
      }

      const voterKey = getViewerVoterKey(nextIdentity);
      if (!voterKey) {
        throw new HttpError(400, 'VOTER_IDENTITY_FAILED', 'Could not establish voter session.');
      }

      const now = Date.now();
      const outcome = await store.mutateRoom<void>(code, (room) => {
        if (room.phase !== 'revealed') {
          throw new HttpError(409, 'NOT_REVEALED_YET', 'Fan poll opens after Consensus Reveal.');
        }
        const targetExists = room.participants.some(
          (p) => p.id === parsed.data.targetParticipantId
        );
        if (!targetExists) {
          throw new HttpError(404, 'TARGET_NOT_FOUND', 'Selected ballot participant not found.');
        }

        // 1 vote per voter per category (updates existing vote cleanly without duplicating)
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

        if (nextIdentity.user) {
          if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];
          if (!room.auditUids.includes(nextIdentity.user.uid)) {
            room.auditUids.push(nextIdentity.user.uid);
          }
        }

        room.version += 1;
        room.updatedAt = now;
        return { room, result: undefined };
      });

      if (!outcome) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Room not found.');
      }

      if (!nextIdentity.user && nextIdentity.guestId) {
        await store.recordGuestRoomLink(nextIdentity.guestId, outcome.room.code);
      }

      logEvt(req, res, nextIdentity, monetizationFlags, {
        event: 'room.fan_vote_cast',
        roomCode: outcome.room.code,
        roomTopic: outcome.room.title,
        fanVote: {
          category: parsed.data.category,
          targetParticipantId: parsed.data.targetParticipantId,
        },
      });

      res.json({ room: serializeRoomForViewer(outcome.room, nextIdentity) });
    })
  );

  app.post(
    '/api/rooms/:code/rematch',
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const sourceCode = String(req.params.code ?? '').trim().toUpperCase();
      const { identity, monetizationFlags } = await resolveContext(req);
      if (!identity.user) {
        throw new HttpError(401, 'HOST_SIGNIN_REQUIRED', 'Sign in to launch a rematch room.');
      }

      const parsed = rematchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_INPUT', 'Invalid rematch options.');
      }

      const sourceRoom = await store.getRoom(sourceCode);
      if (!sourceRoom) {
        throw new HttpError(404, 'ROOM_NOT_FOUND', 'Source room not found.');
      }

      const now = Date.now();
      const hostDisplayName = (identity.user.displayName || 'Host').trim().slice(0, 32);

      let created: RoomDocument | null = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const code = generateRoomCode(6);
        const doc: RoomDocument = {
          code,
          title: parsed.data.title ?? sourceRoom.title,
          description: sourceRoom.description,
          category: sourceRoom.category,
          packId: sourceRoom.packId,
          isPublic: parsed.data.isPublic ?? sourceRoom.isPublic,
          ownerUid: identity.user.uid,
          hostDisplayName,
          memberUids: [identity.user.uid],
          auditUids: [identity.user.uid],
          autoRevealWhenAllLocked: sourceRoom.autoRevealWhenAllLocked ?? true,
          tiers: structuredClone(sourceRoom.tiers),
          items: structuredClone(sourceRoom.items),
          phase: 'ranking',
          timerSeconds: parsed.data.timerSeconds ?? sourceRoom.timerSeconds,
          timerStartedAt: null,
          timerEndsAt: null,
          createdAt: now,
          updatedAt: now,
          revealedAt: null,
          crowdStatsApplied: false,
          clonedFromCode: sourceRoom.code,
          version: 1,
          participants: [
            {
              id: `p-${crypto.randomBytes(6).toString('hex')}`,
              displayName: hostDisplayName,
              uid: identity.user.uid,
              guestId: null,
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

      logEvt(req, res, identity, monetizationFlags, {
        event: 'room.rematch_created',
        roomCode: created.code,
        roomTopic: created.title,
        meta: { clonedFromCode: sourceRoom.code },
      });

      res.status(201).json({ room: serializeRoomForViewer(created, identity) });
    })
  );

  // ---- First-Party Commercial Telemetry ----
  app.post(
    '/api/telemetry',
    telemetryLimiter,
    asyncHandler(async (req, res) => {
      const parsed = telemetrySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_TELEMETRY', 'Invalid telemetry payload.');
      }
      const { identity, monetizationFlags } = await resolveContext(req);
      logEvt(req, res, identity, monetizationFlags, {
        event: `telemetry.${parsed.data.event}`,
        roomCode: parsed.data.roomCode,
        packId: parsed.data.packId,
        shareAction: parsed.data.event.includes('share') ? parsed.data.meta : undefined,
        meta: parsed.data.meta,
      });
      res.status(204).end();
    })
  );

  // ---- Dynamic SVG OpenGraph Preview Images ----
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
      const room = /^[A-Z0-9]{4,10}$/.test(code) ? await store.getRoom(code) : null;
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader(
        'Cache-Control',
        room?.phase === 'revealed' ? 'public, max-age=180' : 'no-store'
      );
      res.send(renderRoomOgSvg(room));
    })
  );

  // Unknown API routes -> JSON 404
  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404, 'API_NOT_FOUND', 'API endpoint not found.'));
  });

  // ---- SEO & Monetization Files ----
  app.get('/ads.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(renderAdsTxt(config));
  });

  app.get('/robots.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(renderRobotsTxt(config));
  });

  app.get(
    '/sitemap.xml',
    asyncHandler(async (_req, res) => {
      const publicRooms = await store.listPublicRevealedRooms(50);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=900');
      res.send(renderSitemapXml(config, publicRooms));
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
      const roomMatch = /^\/r\/([A-Za-z0-9]{4,10})\/?$/.exec(req.path);
      if (roomMatch) {
        room = await store.getRoom(roomMatch[1]!.toUpperCase());
      }
      const identity: RequestIdentity = await resolveRequestIdentity(req, config).catch(() => ({
        user: null,
        guestId: null,
        session: { v: 1 as const },
      }));
      const flags = computeMonetizationFlags(req, Boolean(identity.session.dns), false);
      const meta = buildPageMeta(req.path, config, room);
      const html = injectSeoIntoHtml(htmlTemplate, meta, config, flags.doNotSell);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Vary', 'Cookie, Sec-GPC');
      // Prevent CDN caching AdSense-injected HTML across GPC / Do Not Sell visitors
      const noCdnCache = Boolean(roomMatch || flags.doNotSell || config.adsense.clientId);
      res.setHeader(
        'Cache-Control',
        noCdnCache ? 'private, no-cache' : 'public, max-age=60'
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

    const message = err instanceof Error ? err.message : 'Unexpected server error';
    logCommercialEvent({
      severity: 'ERROR',
      event: 'server.unhandled_error',
      requestId: String(res.locals.requestId ?? ''),
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] ?? ''),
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
