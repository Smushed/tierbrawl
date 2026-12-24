import crypto from 'node:crypto';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  TIER_WEIGHTS,
  type BallotPlacements,
  type CommunityTemplate,
  type PackCrowdStatsDoc,
  type ReportTemplateResponse,
  type RoomDocument,
  type RoomListItem,
  type TierKey,
} from '../../../shared/types.js';
import { LruCache } from '../cache.js';
import { getAdminFirestore } from '../firebaseAdmin.js';
import {
  hashSeriesIdentity,
  roomToListItem,
  toPublicTemplate,
  type ClaimGuestResult,
  type DataStore,
  type DeletionConfirmationDoc,
  type MutateRoomOptions,
  type PackCrowdSummary,
  type RoomMutationOutcome,
  type StoredCommunityTemplate,
  type StoredUserProfile,
} from './types.js';

const ROOMS_COL = 'rooms';
const BALLOTS_SUBCOL = 'ballots';
const BALLOT_SHARD_THRESHOLD = 25;
const PACK_STATS_COL = 'pack_stats';
const META_COL = 'meta';
const PACK_STATS_SUMMARY_DOC = 'pack_stats_summary';
const USERS_COL = 'users';
const GUEST_LINKS_COL = 'guest_links';
const DELETIONS_COL = 'deletion_confirmations';
const TEMPLATES_COL = 'templates';
const GUEST_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface BallotShardDoc {
  participantId: string;
  placements: BallotPlacements;
  placementOrder?: string[];
  updatedAt: number;
}

interface NullableCacheEntry<T> {
  doc: T | null;
}

function anonVoterHash(): string {
  return `deleted:${crypto.randomBytes(8).toString('hex')}`;
}

function isRoomExpired(room: RoomDocument, now = Date.now()): boolean {
  return typeof room.expiresAt === 'number' && room.expiresAt > 0 && room.expiresAt <= now;
}

/**
 * Recompute auditUids strictly from active references remaining on the room document so
 * evicted reactions or kicked participants never leave unbounded orphan UIDs behind.
 */
export function pruneRoomAuditUids(room: RoomDocument): void {
  const active = new Set<string>();
  if (room.ownerUid && room.ownerUid !== 'deleted') {
    active.add(room.ownerUid);
  }
  for (const uid of room.memberUids ?? []) {
    if (uid && uid !== 'deleted') active.add(uid);
  }
  for (const p of room.participants ?? []) {
    if (p.uid && p.uid !== 'deleted') active.add(p.uid);
  }
  for (const r of room.reactions ?? []) {
    if (r.authorKey.startsWith('uid:')) {
      const u = r.authorKey.slice(4);
      if (u && u !== 'deleted') active.add(u);
    }
  }
  for (const v of room.fanVotes ?? []) {
    if (v.voterKey.startsWith('uid:')) {
      const u = v.voterKey.slice(4);
      if (u && u !== 'deleted') active.add(u);
    }
  }
  room.auditUids = Array.from(active);
}

export class FirestoreStore implements DataStore {
  private readonly db: Firestore;
  // Bounded LRU caches with negative caching & monotonic room version guards
  private readonly roomCache = new LruCache<string, NullableCacheEntry<RoomDocument>>(500, 15_000);
  private readonly packStatsCache = new LruCache<string, NullableCacheEntry<PackCrowdStatsDoc>>(
    100,
    5 * 60_000
  );
  private readonly userCache = new LruCache<string, NullableCacheEntry<StoredUserProfile>>(
    500,
    60_000
  );
  private readonly guestLinkSeen = new LruCache<string, true>(500, 30 * 60_000);
  private readonly publicRoomsCache = new LruCache<string, RoomListItem[]>(4, 60_000);
  private readonly packSummaryCache = new LruCache<string, Record<string, PackCrowdSummary>>(
    2,
    5 * 60_000
  );
  private readonly templateCache = new LruCache<string, NullableCacheEntry<StoredCommunityTemplate>>(
    300,
    60_000
  );
  private readonly templatesListCache = new LruCache<string, CommunityTemplate[]>(4, 60_000);

  // Singleflight in-flight coalescing maps to prevent cold-cache read thundering herds
  private readonly inflightRooms = new Map<string, Promise<RoomDocument | null>>();
  private readonly inflightPackStats = new Map<string, Promise<PackCrowdStatsDoc | null>>();
  private readonly inflightUsers = new Map<string, Promise<StoredUserProfile | null>>();
  private readonly inflightPublicRooms = new Map<string, Promise<RoomListItem[]>>();
  private inflightPackSummary: Promise<Record<string, PackCrowdSummary>> | null = null;
  private readonly inflightTemplates = new Map<string, Promise<StoredCommunityTemplate | null>>();

  constructor(projectId: string, db?: Firestore) {
    this.db = db ?? getAdminFirestore(projectId);
  }

  private setRoomCacheMonotonic(code: string, doc: RoomDocument | null): void {
    if (!doc) {
      this.roomCache.set(code, { doc: null }, 15_000);
      return;
    }
    const existing = this.roomCache.get(code)?.doc;
    if (existing && doc.version < existing.version) {
      return;
    }
    // Shorter TTL during active ranking to minimize multi-instance staleness; longer once revealed
    const ttlMs = doc.phase === 'revealed' ? 30_000 : 2_000;
    this.roomCache.set(code, { doc: structuredClone(doc) }, ttlMs);
  }

  private toFirestoreRoomPayload(
    room: RoomDocument,
    stripBallotsForSharding = false
  ): Record<string, unknown> {
    pruneRoomAuditUids(room);
    const participants = stripBallotsForSharding
      ? room.participants.map((p) => {
          const { placementOrder: _omitOrder, ...rest } = p;
          return { ...rest, placements: {} };
        })
      : room.participants;
    const payload: Record<string, unknown> = {
      ...room,
      participants,
      allowLateJoin: room.allowLateJoin !== false,
      lobbyLocked: Boolean(room.lobbyLocked),
      ...(stripBallotsForSharding || room.shardedBallots ? { shardedBallots: true } : {}),
    };
    if (typeof room.expiresAt === 'number' && room.expiresAt > 0) {
      payload.ttlAt = Timestamp.fromMillis(room.expiresAt);
    } else {
      delete payload.ttlAt;
    }
    return payload;
  }

  private mergeBallotShards(
    room: RoomDocument,
    shardsByParticipantId: Map<string, BallotShardDoc>
  ): void {
    for (const p of room.participants) {
      const shard = shardsByParticipantId.get(p.id);
      if (!shard) continue;
      p.placements = shard.placements ? structuredClone(shard.placements) : {};
      if (Array.isArray(shard.placementOrder) && shard.placementOrder.length > 0) {
        p.placementOrder = [...shard.placementOrder];
      } else {
        delete p.placementOrder;
      }
    }
  }

  private stripFirestoreMeta(raw: Record<string, unknown>): RoomDocument {
    const copy = { ...raw };
    delete copy.ttlAt;
    if (typeof copy.lobbyLocked !== 'boolean') {
      copy.lobbyLocked = false;
    }
    if (typeof copy.allowLateJoin !== 'boolean') {
      copy.allowLateJoin = true;
    }
    return copy as unknown as RoomDocument;
  }

  private async applyPackCrowdIncrement(
    packId: string,
    itemScores: Array<{ itemId: string; scoreSum: number; voteCount: number }>,
    fromRoom: boolean,
    roomIncrement = fromRoom ? 1 : 0
  ): Promise<void> {
    if (itemScores.length === 0) return;
    const now = Date.now();
    const roomsInc = fromRoom ? roomIncrement : 0;
    const soloInc = fromRoom ? 0 : 1;
    const packRef = this.db.collection(PACK_STATS_COL).doc(packId);
    const itemIncrements: Record<string, { scoreSum: FieldValue; voteCount: FieldValue }> = {};
    for (const delta of itemScores) {
      itemIncrements[delta.itemId] = {
        scoreSum: FieldValue.increment(delta.scoreSum),
        voteCount: FieldValue.increment(delta.voteCount),
      };
    }

    const packUpdate = {
      packId,
      roomsCompleted: FieldValue.increment(roomsInc),
      soloCompleted: FieldValue.increment(soloInc),
      updatedAt: now,
      items: itemIncrements,
    };

    if (roomsInc > 0 || soloInc > 0) {
      const summaryRef = this.db.collection(META_COL).doc(PACK_STATS_SUMMARY_DOC);
      const batch = this.db.batch();
      batch.set(packRef, packUpdate, { merge: true });
      batch.set(
        summaryRef,
        {
          updatedAt: now,
          packs: {
            [packId]: {
              roomsCompleted: FieldValue.increment(roomsInc),
              soloCompleted: FieldValue.increment(soloInc),
            },
          },
        },
        { merge: true }
      );
      await batch.commit();
      this.packSummaryCache.clear();
    } else {
      await packRef.set(packUpdate, { merge: true });
    }
    this.packStatsCache.delete(packId);
  }

  async createRoom(room: RoomDocument): Promise<RoomDocument> {
    const code = room.code.toUpperCase();
    const shouldShard =
      Boolean(room.shardedBallots) || room.participants.length >= BALLOT_SHARD_THRESHOLD;
    const docData: RoomDocument = {
      ...room,
      code,
      allowLateJoin: room.allowLateJoin !== false,
      lobbyLocked: Boolean(room.lobbyLocked),
      ...(shouldShard ? { shardedBallots: true } : {}),
    };
    const ref = this.db.collection(ROOMS_COL).doc(code);
    await ref.create(this.toFirestoreRoomPayload(docData, shouldShard));
    if (shouldShard && docData.participants.length > 0) {
      const batch = this.db.batch();
      const ballotsCol = ref.collection(BALLOTS_SUBCOL);
      for (const p of docData.participants) {
        batch.set(ballotsCol.doc(p.id), {
          participantId: p.id,
          placements: p.placements,
          ...(p.placementOrder && p.placementOrder.length > 0
            ? { placementOrder: p.placementOrder }
            : {}),
          updatedAt: p.updatedAt,
        });
      }
      await batch.commit();
    }
    this.setRoomCacheMonotonic(code, docData);
    return structuredClone(docData);
  }

  async getRoom(code: string): Promise<RoomDocument | null> {
    const upper = code.toUpperCase();
    const cached = this.roomCache.get(upper);
    if (cached !== undefined) {
      if (cached.doc && isRoomExpired(cached.doc)) {
        this.roomCache.set(upper, { doc: null }, 15_000);
        return null;
      }
      return cached.doc ? structuredClone(cached.doc) : null;
    }

    const existingInflight = this.inflightRooms.get(upper);
    if (existingInflight) {
      const result = await existingInflight;
      return result ? structuredClone(result) : null;
    }

    const task = (async (): Promise<RoomDocument | null> => {
      const roomRef = this.db.collection(ROOMS_COL).doc(upper);
      const snap = await roomRef.get();
      if (!snap.exists) {
        this.setRoomCacheMonotonic(upper, null);
        return null;
      }
      const data = this.stripFirestoreMeta(snap.data() as Record<string, unknown>);
      if (isRoomExpired(data)) {
        this.roomCache.set(upper, { doc: null }, 15_000);
        return null;
      }
      if (data.shardedBallots) {
        const shardsSnap = await roomRef.collection(BALLOTS_SUBCOL).get();
        const shardsMap = new Map<string, BallotShardDoc>();
        for (const shardDoc of shardsSnap.docs) {
          shardsMap.set(shardDoc.id, shardDoc.data() as BallotShardDoc);
        }
        this.mergeBallotShards(data, shardsMap);
      }
      this.setRoomCacheMonotonic(upper, data);
      return data;
    })();

    this.inflightRooms.set(upper, task);
    try {
      const result = await task;
      return result ? structuredClone(result) : null;
    } finally {
      this.inflightRooms.delete(upper);
    }
  }

  async mutateRoom<T = void>(
    code: string,
    updater: (room: RoomDocument) => RoomMutationOutcome<T> | null,
    _options?: MutateRoomOptions
  ): Promise<{ room: RoomDocument; result: T } | null> {
    const upper = code.toUpperCase();
    const roomRef = this.db.collection(ROOMS_COL).doc(upper);

    // Room transaction strictly touches ONLY the room (+ ballot shards when sharded), NEVER hot pack_stats!
    const txOutcome = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) return null;
      const current = structuredClone(
        this.stripFirestoreMeta(snap.data() as Record<string, unknown>)
      );
      if (isRoomExpired(current)) return null;

      const wasSharded = Boolean(current.shardedBallots);
      const ballotsCol = roomRef.collection(BALLOTS_SUBCOL);
      if (wasSharded && current.participants.length > 0) {
        const shardSnaps = await Promise.all(
          current.participants.map((p) => tx.get(ballotsCol.doc(p.id)))
        );
        const shardsMap = new Map<string, BallotShardDoc>();
        for (const s of shardSnaps) {
          if (s.exists) {
            shardsMap.set(s.id, s.data() as BallotShardDoc);
          }
        }
        this.mergeBallotShards(current, shardsMap);
      }

      const prevParticipantIds = new Set(current.participants.map((p) => p.id));
      const prevBallotFingerprints = new Map<string, string>();
      for (const p of current.participants) {
        prevBallotFingerprints.set(
          p.id,
          JSON.stringify([p.placements, p.placementOrder ?? []])
        );
      }

      const wasPublic = Boolean(current.isPublic) && !current.delisted;
      const outcome = updater(current);
      if (!outcome) return null;

      const shouldShard =
        wasSharded ||
        Boolean(outcome.room.shardedBallots) ||
        outcome.room.participants.length >= BALLOT_SHARD_THRESHOLD;
      if (shouldShard) {
        outcome.room.shardedBallots = true;
      }

      tx.set(roomRef, this.toFirestoreRoomPayload(outcome.room, shouldShard));

      if (shouldShard) {
        const nextParticipantIds = new Set(outcome.room.participants.map((p) => p.id));
        for (const p of outcome.room.participants) {
          const nextFp = JSON.stringify([p.placements, p.placementOrder ?? []]);
          if (!wasSharded || prevBallotFingerprints.get(p.id) !== nextFp) {
            tx.set(ballotsCol.doc(p.id), {
              participantId: p.id,
              placements: p.placements,
              ...(p.placementOrder && p.placementOrder.length > 0
                ? { placementOrder: p.placementOrder }
                : {}),
              updatedAt: p.updatedAt,
            });
          }
        }
        if (wasSharded) {
          for (const prevId of prevParticipantIds) {
            if (!nextParticipantIds.has(prevId)) {
              tx.delete(ballotsCol.doc(prevId));
            }
          }
        }
      }

      const isNowPublic = Boolean(outcome.room.isPublic) && !outcome.room.delisted;
      return {
        room: outcome.room,
        result: outcome.result,
        crowdDelta: outcome.crowdDelta,
        publicVisibilityChanged: wasPublic !== isNowPublic,
      };
    });

    if (!txOutcome) return null;

    this.setRoomCacheMonotonic(upper, txOutcome.room);
    if (
      (txOutcome.room.isPublic && txOutcome.room.phase === 'revealed') ||
      txOutcome.room.delisted ||
      txOutcome.publicVisibilityChanged
    ) {
      this.publicRoomsCache.clear();
    }

    // Decoupled post-reveal crowd stats aggregation via lock-free FieldValue.increment()
    if (txOutcome.crowdDelta && txOutcome.crowdDelta.itemScores.length > 0) {
      try {
        await this.applyPackCrowdIncrement(
          txOutcome.crowdDelta.packId,
          txOutcome.crowdDelta.itemScores,
          true,
          txOutcome.crowdDelta.roomIncrement ?? 1
        );
      } catch {
        // Never fail a committed room reveal on transient aggregate stats errors
      }
    }

    return {
      room: structuredClone(txOutcome.room),
      result: txOutcome.result,
    };
  }

  async deleteRoom(code: string, requesterUid: string): Promise<boolean> {
    const upper = code.toUpperCase();
    const ref = this.db.collection(ROOMS_COL).doc(upper);
    const outcome = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { deleted: false, participantIds: [] as string[], sharded: false };
      const data = snap.data() as RoomDocument;
      if (data.ownerUid !== requesterUid) {
        return { deleted: false, participantIds: [] as string[], sharded: false };
      }
      const participantIds = (data.participants ?? []).map((p) => p.id);
      if (data.shardedBallots) {
        const ballotsCol = ref.collection(BALLOTS_SUBCOL);
        for (const pid of participantIds) {
          tx.delete(ballotsCol.doc(pid));
        }
      }
      tx.delete(ref);
      return { deleted: true, participantIds, sharded: Boolean(data.shardedBallots) };
    });
    if (outcome.deleted) {
      this.setRoomCacheMonotonic(upper, null);
      this.publicRoomsCache.clear();
    }
    return outcome.deleted;
  }

  async listUserRooms(uid: string, limit = 40): Promise<RoomListItem[]> {
    const now = Date.now();
    try {
      const snap = await this.db
        .collection(ROOMS_COL)
        .where('memberUids', 'array-contains', uid)
        .orderBy('updatedAt', 'desc')
        .limit(limit)
        .get();

      const out: RoomListItem[] = [];
      for (const doc of snap.docs) {
        const data = this.stripFirestoreMeta(doc.data() as Record<string, unknown>);
        if (isRoomExpired(data, now)) continue;
        if (!data.shardedBallots) {
          this.setRoomCacheMonotonic(data.code.toUpperCase(), data);
        }
        out.push(roomToListItem(data, uid));
      }
      return out;
    } catch {
      // Graceful fallback while composite index finishes building
      const snap = await this.db
        .collection(ROOMS_COL)
        .where('memberUids', 'array-contains', uid)
        .limit(limit)
        .get();
      const items: RoomListItem[] = [];
      for (const doc of snap.docs) {
        const data = this.stripFirestoreMeta(doc.data() as Record<string, unknown>);
        if (isRoomExpired(data, now)) continue;
        if (!data.shardedBallots) {
          this.setRoomCacheMonotonic(data.code.toUpperCase(), data);
        }
        items.push(roomToListItem(data, uid));
      }
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      return items;
    }
  }

  async listPublicRevealedRooms(limit = 20): Promise<RoomListItem[]> {
    const cacheKey = `public:${limit}`;
    const cached = this.publicRoomsCache.get(cacheKey);
    if (cached) return structuredClone(cached);

    const existingInflight = this.inflightPublicRooms.get(cacheKey);
    if (existingInflight) {
      return structuredClone(await existingInflight);
    }

    const task = (async (): Promise<RoomListItem[]> => {
      try {
        const now = Date.now();
        // Fetch extra window to account for custom (packId === null) public rooms filtered out
        const fetchLimit = Math.min(100, Math.max(limit * 3, 20));
        const snap = await this.db
          .collection(ROOMS_COL)
          .where('isPublic', '==', true)
          .where('phase', '==', 'revealed')
          .orderBy('revealedAt', 'desc')
          .limit(fetchLimit)
          .get();

        const list: RoomListItem[] = [];
        for (const doc of snap.docs) {
          const data = this.stripFirestoreMeta(doc.data() as Record<string, unknown>);
          if (isRoomExpired(data, now)) continue;
          if (data.delisted) continue;
          // Gate public discovery strictly to starter-pack rooms until image moderation exists
          if (!data.packId) continue;
          list.push(roomToListItem(data, null));
          if (list.length >= limit) break;
        }
        this.publicRoomsCache.set(cacheKey, structuredClone(list));
        return list;
      } catch {
        // Graceful fallback while composite index finishes initial creation
        return [];
      }
    })();

    this.inflightPublicRooms.set(cacheKey, task);
    try {
      return structuredClone(await task);
    } finally {
      this.inflightPublicRooms.delete(cacheKey);
    }
  }

  async recordGuestRoomLink(guestId: string, roomCode: string): Promise<void> {
    const upper = roomCode.toUpperCase();
    const seenKey = `${guestId}:${upper}`;
    if (this.guestLinkSeen.get(seenKey)) return;

    const now = Date.now();
    const ref = this.db.collection(GUEST_LINKS_COL).doc(guestId);
    // Single merge write using arrayUnion + 30d Firestore TTL timestamp (no read transaction needed!)
    await ref.set(
      {
        roomCodes: FieldValue.arrayUnion(upper),
        updatedAt: now,
        ttlAt: Timestamp.fromMillis(now + GUEST_LINK_TTL_MS),
      },
      { merge: true }
    );
    this.guestLinkSeen.set(seenKey, true);
  }

  async clearGuestLinks(guestId: string): Promise<void> {
    await this.db.collection(GUEST_LINKS_COL).doc(guestId).delete().catch(() => {});
  }

  async claimGuestToAccount(
    guestId: string,
    uid: string,
    displayName: string
  ): Promise<ClaimGuestResult> {
    const linkRef = this.db.collection(GUEST_LINKS_COL).doc(guestId);
    const linkSnap = await linkRef.get();
    if (!linkSnap.exists) {
      return { roomsClaimed: 0, votesMigrated: 0, duplicateVotesDropped: 0 };
    }
    const rawCodes: string[] = Array.isArray(linkSnap.data()?.roomCodes)
      ? (linkSnap.data()?.roomCodes as string[])
      : [];
    const codes = rawCodes.slice(-50);

    let roomsClaimed = 0;
    let votesMigrated = 0;
    let duplicateVotesDropped = 0;
    const guestKey = `guest:${guestId}`;
    const uidKey = `uid:${uid}`;

    for (const code of codes) {
      const res = await this.mutateRoom<{
        claimed: boolean;
        migrated: number;
        dropped: number;
      }>(code, (room) => {
        let changed = false;
        let claimed = false;
        let migrated = 0;
        let dropped = 0;
        if (!Array.isArray(room.auditUids)) room.auditUids = [...room.memberUids];

        // Promote guest-hosted room ownership to permanent account ownership
        if (room.ownerGuestId === guestId && !room.ownerUid) {
          room.ownerUid = uid;
          room.ownerGuestId = null;
          room.expiresAt = null;
          if (!room.memberUids.includes(uid)) room.memberUids.push(uid);
          if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
          claimed = true;
          changed = true;
        }

        const existingUidSeat = room.participants.find((p) => p.uid === uid);
        const guestSeatIdx = room.participants.findIndex((p) => p.guestId === guestId);
        if (guestSeatIdx >= 0) {
          const guestSeat = room.participants[guestSeatIdx]!;
          if (!existingUidSeat) {
            guestSeat.uid = uid;
            guestSeat.guestId = null;
            if (!guestSeat.displayName && displayName) {
              guestSeat.displayName = displayName;
            }
            if (!room.memberUids.includes(uid)) room.memberUids.push(uid);
            if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
            claimed = true;
            changed = true;
          } else {
            // Merge picks into account seat if empty, then drop duplicate guest seat so no orphaned
            // un-anonymizable seat remains and 1 account = 1 ballot.
            if (
              Object.keys(existingUidSeat.placements).length === 0 &&
              Object.keys(guestSeat.placements).length > 0
            ) {
              existingUidSeat.placements = { ...guestSeat.placements };
              if (guestSeat.placementOrder) {
                existingUidSeat.placementOrder = [...guestSeat.placementOrder];
              }
              existingUidSeat.lockedIn = guestSeat.lockedIn;
              existingUidSeat.lockedAt = guestSeat.lockedAt;
              existingUidSeat.updatedAt = Date.now();
            }
            if (guestSeat.isHost) {
              existingUidSeat.isHost = true;
            }
            const removedId = guestSeat.id;
            room.participants.splice(guestSeatIdx, 1);
            room.fanVotes = room.fanVotes.filter((v) => v.targetParticipantId !== removedId);
            for (const rx of room.reactions) {
              if (rx.targetParticipantId === removedId) {
                rx.targetParticipantId = null;
                rx.targetParticipantName = null;
              }
            }
            if (room.predictions) {
              const guestPred = room.predictions[removedId];
              if (guestPred && !room.predictions[existingUidSeat.id]) {
                room.predictions[existingUidSeat.id] = {
                  ...guestPred,
                  participantId: existingUidSeat.id,
                  displayName: existingUidSeat.displayName,
                };
              }
              delete room.predictions[removedId];
              for (const pred of Object.values(room.predictions)) {
                if (pred.haterParticipantId === removedId) {
                  pred.haterParticipantId = existingUidSeat.id;
                }
              }
            }
            if (!room.memberUids.includes(uid)) room.memberUids.push(uid);
            if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
            changed = true;
          }
        }

        if (Array.isArray(room.seriesStandingKeys)) {
          const guestSeriesKey = hashSeriesIdentity('guest', guestId);
          const uidSeriesKey = hashSeriesIdentity('uid', uid);
          for (let i = 0; i < room.seriesStandingKeys.length; i += 1) {
            if (room.seriesStandingKeys[i] === guestSeriesKey) {
              room.seriesStandingKeys[i] = uidSeriesKey;
              changed = true;
            }
          }
        }

        // Migrate guest reaction author keys for complete future account deletion
        for (const rx of room.reactions) {
          if (rx.authorKey === guestKey) {
            rx.authorKey = uidKey;
            if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
            changed = true;
          }
        }

        const uidVoteCategories = new Set(
          room.fanVotes.filter((v) => v.voterKey === uidKey).map((v) => v.category)
        );
        const nextVotes = [];
        for (const vote of room.fanVotes) {
          if (vote.voterKey === guestKey) {
            if (uidVoteCategories.has(vote.category)) {
              dropped += 1;
              changed = true;
              continue;
            }
            uidVoteCategories.add(vote.category);
            nextVotes.push({ ...vote, voterKey: uidKey });
            if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
            migrated += 1;
            changed = true;
          } else {
            nextVotes.push(vote);
          }
        }

        if (!changed) return null;
        room.fanVotes = nextVotes;
        room.version += 1;
        room.updatedAt = Date.now();
        return { room, result: { claimed, migrated, dropped } };
      });

      if (res) {
        if (res.result.claimed) roomsClaimed += 1;
        votesMigrated += res.result.migrated;
        duplicateVotesDropped += res.result.dropped;
      }
    }

    await linkRef.delete().catch(() => {});
    return { roomsClaimed, votesMigrated, duplicateVotesDropped };
  }

  async getPackCrowdStats(packId: string): Promise<PackCrowdStatsDoc | null> {
    const cached = this.packStatsCache.get(packId);
    if (cached !== undefined) return cached.doc ? structuredClone(cached.doc) : null;

    const existingInflight = this.inflightPackStats.get(packId);
    if (existingInflight) {
      const result = await existingInflight;
      return result ? structuredClone(result) : null;
    }

    const task = (async (): Promise<PackCrowdStatsDoc | null> => {
      const snap = await this.db.collection(PACK_STATS_COL).doc(packId).get();
      if (!snap.exists) {
        // Negative-cache missing pack stats docs so /api/packs costs 0 reads when warm
        this.packStatsCache.set(packId, { doc: null });
        return null;
      }
      const data = snap.data() as PackCrowdStatsDoc;
      this.packStatsCache.set(packId, { doc: structuredClone(data) });
      return data;
    })();

    this.inflightPackStats.set(packId, task);
    try {
      const result = await task;
      return result ? structuredClone(result) : null;
    } finally {
      this.inflightPackStats.delete(packId);
    }
  }

  async getAllPackCrowdStats(packIds: string[]): Promise<Record<string, PackCrowdSummary>> {
    const projectSummary = (
      source: Record<string, PackCrowdSummary>
    ): Record<string, PackCrowdSummary> => {
      const out: Record<string, PackCrowdSummary> = {};
      for (const id of packIds) {
        const entry = source[id];
        out[id] = {
          roomsCompleted: entry?.roomsCompleted ?? 0,
          soloCompleted: entry?.soloCompleted ?? 0,
        };
      }
      return out;
    };

    const cached = this.packSummaryCache.get('all');
    if (cached) {
      return projectSummary(cached);
    }

    if (this.inflightPackSummary) {
      return projectSummary(await this.inflightPackSummary);
    }

    const task = (async (): Promise<Record<string, PackCrowdSummary>> => {
      const summaryRef = this.db.collection(META_COL).doc(PACK_STATS_SUMMARY_DOC);
      const snap = await summaryRef.get();
      if (snap.exists) {
        const rawPacks = (snap.data()?.packs ?? {}) as Record<
          string,
          { roomsCompleted?: unknown; soloCompleted?: unknown }
        >;
        const summary: Record<string, PackCrowdSummary> = {};
        for (const [id, entry] of Object.entries(rawPacks)) {
          summary[id] = {
            roomsCompleted: typeof entry?.roomsCompleted === 'number' ? entry.roomsCompleted : 0,
            soloCompleted: typeof entry?.soloCompleted === 'number' ? entry.soloCompleted : 0,
          };
        }
        this.packSummaryCache.set('all', structuredClone(summary));
        return summary;
      }

      // First-time bootstrap fallback: read per-pack docs once and backfill meta/pack_stats_summary
      const docs = await Promise.all(
        packIds.map(async (id) => [id, await this.getPackCrowdStats(id)] as const)
      );
      const backfill: Record<string, PackCrowdSummary> = {};
      for (const [id, doc] of docs) {
        backfill[id] = {
          roomsCompleted: doc?.roomsCompleted ?? 0,
          soloCompleted: doc?.soloCompleted ?? 0,
        };
      }
      await summaryRef
        .set({ updatedAt: Date.now(), packs: backfill }, { merge: true })
        .catch(() => {});
      this.packSummaryCache.set('all', structuredClone(backfill));
      return backfill;
    })();

    this.inflightPackSummary = task;
    try {
      return projectSummary(await task);
    } finally {
      this.inflightPackSummary = null;
    }
  }

  async recordSoloPackSubmission(
    packId: string,
    placements: Record<string, TierKey>
  ): Promise<PackCrowdStatsDoc> {
    const deltas = Object.entries(placements)
      .filter(([, tier]) => tier in TIER_WEIGHTS)
      .map(([itemId, tier]) => ({
        itemId,
        scoreSum: TIER_WEIGHTS[tier],
        voteCount: 1,
      }));
    await this.applyPackCrowdIncrement(packId, deltas, false);
    const updated = await this.getPackCrowdStats(packId);
    if (updated) return updated;
    return {
      packId,
      roomsCompleted: 0,
      soloCompleted: 1,
      updatedAt: Date.now(),
      items: Object.fromEntries(
        deltas.map((d) => [d.itemId, { scoreSum: d.scoreSum, voteCount: d.voteCount }])
      ),
    };
  }

  async getUserProfile(uid: string): Promise<StoredUserProfile | null> {
    const cached = this.userCache.get(uid);
    if (cached !== undefined) return cached.doc ? structuredClone(cached.doc) : null;

    const existingInflight = this.inflightUsers.get(uid);
    if (existingInflight) {
      const result = await existingInflight;
      return result ? structuredClone(result) : null;
    }

    const task = (async (): Promise<StoredUserProfile | null> => {
      const snap = await this.db.collection(USERS_COL).doc(uid).get();
      if (!snap.exists) {
        this.userCache.set(uid, { doc: null });
        return null;
      }
      const data = snap.data() as StoredUserProfile;
      this.userCache.set(uid, { doc: structuredClone(data) });
      return data;
    })();

    this.inflightUsers.set(uid, task);
    try {
      const result = await task;
      return result ? structuredClone(result) : null;
    } finally {
      this.inflightUsers.delete(uid);
    }
  }

  async upsertUserProfile(
    uid: string,
    patch: {
      displayName?: string;
      email?: string | null;
      providerIds?: string[];
    }
  ): Promise<StoredUserProfile> {
    // Fast-path no-op check against cached/existing profile to avoid redundant Firestore write transactions
    const existing = await this.getUserProfile(uid);
    const nextDisplay = patch.displayName ?? existing?.displayName ?? 'Player';
    const nextEmail = patch.email !== undefined ? patch.email : (existing?.email ?? null);
    const nextProviders = patch.providerIds ?? existing?.providerIds ?? [];

    if (
      existing &&
      existing.displayName === nextDisplay &&
      existing.email === nextEmail &&
      existing.providerIds.join(',') === nextProviders.join(',')
    ) {
      return existing;
    }

    const ref = this.db.collection(USERS_COL).doc(uid);
    const now = Date.now();
    const next: StoredUserProfile = {
      uid,
      displayName: nextDisplay,
      email: nextEmail,
      providerIds: nextProviders,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await ref.set(next, { merge: true });
    this.userCache.set(uid, { doc: structuredClone(next) });
    return structuredClone(next);
  }

  async deleteAndAnonymizeAccount(
    uid: string,
    guestId?: string | null
  ): Promise<{ roomsAnonymized: number }> {
    await this.db.collection(USERS_COL).doc(uid).delete().catch(() => {});
    this.userCache.set(uid, { doc: null });

    const uidKey = `uid:${uid}`;
    const guestKey = guestId ? `guest:${guestId}` : null;

    const processedCodes = new Set<string>();
    let roomsAnonymized = 0;

    const scrubRoomCode = async (code: string) => {
      if (processedCodes.has(code)) return;
      processedCodes.add(code);

      const res = await this.mutateRoom<boolean>(code, (room) => {
        let touched = false;
        const uidAnon = anonVoterHash();
        const guestAnon = guestKey ? anonVoterHash() : null;

        if (room.ownerUid === uid) {
          room.ownerUid = 'deleted';
          room.hostDisplayName = 'Deleted User';
          touched = true;
        }
        if (guestId && room.ownerGuestId === guestId) {
          room.ownerGuestId = null;
          room.hostDisplayName = 'Deleted User';
          touched = true;
        }
        if (room.memberUids.includes(uid)) {
          room.memberUids = room.memberUids.filter((id) => id !== uid);
          touched = true;
        }
        if (Array.isArray(room.auditUids) && room.auditUids.includes(uid)) {
          room.auditUids = room.auditUids.filter((id) => id !== uid);
          touched = true;
        }
        const scrubbedParticipantIds = new Set<string>();
        for (const p of room.participants) {
          if (p.uid === uid || (guestId && p.guestId === guestId)) {
            p.uid = null;
            p.guestId = null;
            p.displayName = 'Deleted User';
            scrubbedParticipantIds.add(p.id);
            touched = true;
          }
        }
        for (const r of room.reactions) {
          if (r.authorKey === uidKey || (guestKey && r.authorKey === guestKey)) {
            r.authorKey = 'deleted';
            r.authorName = 'Deleted User';
            touched = true;
          }
          if (r.targetParticipantId && scrubbedParticipantIds.has(r.targetParticipantId)) {
            r.targetParticipantName = 'Deleted User';
            touched = true;
          }
        }
        if (room.predictions) {
          for (const pred of Object.values(room.predictions)) {
            if (scrubbedParticipantIds.has(pred.participantId)) {
              pred.displayName = 'Deleted User';
              touched = true;
            }
          }
        }
        if (Array.isArray(room.seriesStandingKeys) && Array.isArray(room.seriesStandings)) {
          const uidSeriesKey = hashSeriesIdentity('uid', uid);
          const guestSeriesKey = guestId ? hashSeriesIdentity('guest', guestId) : null;
          for (let i = 0; i < room.seriesStandingKeys.length; i += 1) {
            const k = room.seriesStandingKeys[i];
            if (k === uidSeriesKey || (guestSeriesKey && k === guestSeriesKey)) {
              room.seriesStandingKeys[i] = anonVoterHash();
              if (room.seriesStandings[i]) {
                room.seriesStandings[i]!.displayName = 'Deleted User';
              }
              touched = true;
            }
          }
        }
        for (const v of room.fanVotes) {
          if (v.voterKey === uidKey) {
            v.voterKey = uidAnon;
            touched = true;
          } else if (guestKey && guestAnon && v.voterKey === guestKey) {
            v.voterKey = guestAnon;
            touched = true;
          }
        }
        if (!touched) return null;
        room.version += 1;
        room.updatedAt = Date.now();
        return { room, result: true };
      });
      if (res?.result) roomsAnonymized += 1;
    };

    // Paginate cleanly over both auditUids and memberUids (no silent 200-room cap!)
    for (const field of ['auditUids', 'memberUids'] as const) {
      let guard = 0;
      while (guard < 50) {
        guard += 1;
        const snap = await this.db
          .collection(ROOMS_COL)
          .where(field, 'array-contains', uid)
          .limit(200)
          .get();
        if (snap.empty) break;
        let progressed = false;
        for (const doc of snap.docs) {
          if (!processedCodes.has(doc.id)) {
            progressed = true;
            await scrubRoomCode(doc.id);
          }
        }
        if (!progressed || snap.docs.length < 200) break;
      }
    }

    // Also scrub any active guest_links for this browser session
    if (guestId) {
      const linkRef = this.db.collection(GUEST_LINKS_COL).doc(guestId);
      const linkSnap = await linkRef.get();
      if (linkSnap.exists) {
        const codes = Array.isArray(linkSnap.data()?.roomCodes)
          ? (linkSnap.data()?.roomCodes as string[])
          : [];
        for (const code of codes) {
          await scrubRoomCode(code);
        }
        await linkRef.delete().catch(() => {});
      }
    }

    // Scrub creator display name on any Community Templates owned by this user
    try {
      const tplSnap = await this.db
        .collection(TEMPLATES_COL)
        .where('ownerUid', '==', uid)
        .limit(100)
        .get();
      for (const tplDoc of tplSnap.docs) {
        await this.db
          .collection(TEMPLATES_COL)
          .doc(tplDoc.id)
          .set(
            { ownerUid: 'deleted', creatorDisplayName: 'Deleted User', updatedAt: Date.now() },
            { merge: true }
          );
        this.templateCache.delete(tplDoc.id);
      }
      if (!tplSnap.empty) {
        this.templatesListCache.clear();
      }
    } catch {
      // Non-fatal if templates index unavailable
    }

    return { roomsAnonymized };
  }

  async saveDeletionConfirmation(doc: DeletionConfirmationDoc): Promise<void> {
    await this.db.collection(DELETIONS_COL).doc(doc.confirmationCode).set(doc);
  }

  async getDeletionConfirmation(code: string): Promise<DeletionConfirmationDoc | null> {
    const snap = await this.db.collection(DELETIONS_COL).doc(code).get();
    return snap.exists ? (snap.data() as DeletionConfirmationDoc) : null;
  }

  async createTemplate(template: StoredCommunityTemplate): Promise<StoredCommunityTemplate> {
    const slug = template.slug.toLowerCase();
    const docData: StoredCommunityTemplate = { ...template, slug };
    await this.db.collection(TEMPLATES_COL).doc(slug).create(docData as unknown as Record<string, unknown>);
    this.templateCache.set(slug, { doc: structuredClone(docData) });
    this.templatesListCache.clear();
    return structuredClone(docData);
  }

  async getTemplateBySlug(slug: string): Promise<StoredCommunityTemplate | null> {
    const key = slug.toLowerCase();
    const cached = this.templateCache.get(key);
    if (cached !== undefined) {
      if (!cached.doc || cached.doc.delisted) return null;
      return structuredClone(cached.doc);
    }

    const existingInflight = this.inflightTemplates.get(key);
    if (existingInflight) {
      const res = await existingInflight;
      return res && !res.delisted ? structuredClone(res) : null;
    }

    const task = (async (): Promise<StoredCommunityTemplate | null> => {
      const snap = await this.db.collection(TEMPLATES_COL).doc(key).get();
      if (!snap.exists) {
        this.templateCache.set(key, { doc: null });
        return null;
      }
      const data = snap.data() as StoredCommunityTemplate;
      this.templateCache.set(key, { doc: structuredClone(data) });
      return data;
    })();

    this.inflightTemplates.set(key, task);
    try {
      const res = await task;
      return res && !res.delisted ? structuredClone(res) : null;
    } finally {
      this.inflightTemplates.delete(key);
    }
  }

  async listTemplates(options?: {
    category?: string;
    q?: string;
    limit?: number;
  }): Promise<CommunityTemplate[]> {
    const cat = options?.category?.trim().toLowerCase();
    const query = options?.q?.trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));

    let allPublic = this.templatesListCache.get('all');
    if (!allPublic) {
      try {
        const snap = await this.db
          .collection(TEMPLATES_COL)
          .where('delisted', '==', false)
          .orderBy('createdAt', 'desc')
          .limit(100)
          .get();
        allPublic = snap.docs
          .map((d) => d.data() as StoredCommunityTemplate)
          .filter((t) => !t.delisted)
          .map((t) => toPublicTemplate(t));
      } catch {
        const snap = await this.db
          .collection(TEMPLATES_COL)
          .where('delisted', '==', false)
          .limit(100)
          .get();
        allPublic = snap.docs
          .map((d) => d.data() as StoredCommunityTemplate)
          .filter((t) => !t.delisted)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((t) => toPublicTemplate(t));
      }
      this.templatesListCache.set('all', structuredClone(allPublic));
    }

    const filtered = allPublic.filter((tpl) => {
      if (cat && cat !== 'all' && tpl.category.toLowerCase() !== cat) return false;
      if (query) {
        const hay = `${tpl.title} ${tpl.description} ${tpl.category} ${tpl.items.map((i) => i.name).join(' ')}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    return structuredClone(filtered.slice(0, limit));
  }

  async reportTemplate(slug: string, reporterHash: string): Promise<ReportTemplateResponse | null> {
    const key = slug.toLowerCase();
    const ref = this.db.collection(TEMPLATES_COL).doc(key);
    const result = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const tpl = structuredClone(snap.data() as StoredCommunityTemplate);
      const hashes = Array.isArray(tpl.reportedByHashes) ? [...tpl.reportedByHashes] : [];
      const curCount = typeof tpl.reportCount === 'number' ? tpl.reportCount : hashes.length;
      if (hashes.includes(reporterHash)) {
        return {
          tpl,
          res: { reported: false, reportCount: curCount, delisted: Boolean(tpl.delisted) },
        };
      }
      if (hashes.length < 50) hashes.push(reporterHash);
      const nextCount = curCount + 1;
      tpl.reportedByHashes = hashes;
      tpl.reportCount = nextCount;
      if (nextCount >= 3) {
        tpl.delisted = true;
      }
      tpl.updatedAt = Date.now();
      tx.set(ref, tpl as unknown as Record<string, unknown>);
      return {
        tpl,
        res: { reported: true, reportCount: nextCount, delisted: Boolean(tpl.delisted) },
      };
    });
    if (!result) return null;
    this.templateCache.set(key, { doc: structuredClone(result.tpl) });
    if (result.res.delisted) {
      this.templatesListCache.clear();
    }
    return result.res;
  }
}
