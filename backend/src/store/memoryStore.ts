import crypto from 'node:crypto';
import {
  TIER_WEIGHTS,
  type CommunityTemplate,
  type PackCrowdStatsDoc,
  type ReportTemplateResponse,
  type RoomDocument,
  type RoomListItem,
  type TierKey,
} from '../../../shared/types.js';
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

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function makeRoomConflictError(code: string): Error & { code: string } {
  const err = new Error(`Room code ${code} already exists`) as Error & { code: string };
  err.code = 'ALREADY_EXISTS';
  return err;
}

function anonVoterHash(): string {
  return `deleted:${crypto.randomBytes(8).toString('hex')}`;
}

function isRoomExpired(room: RoomDocument, now = Date.now()): boolean {
  return typeof room.expiresAt === 'number' && room.expiresAt > 0 && room.expiresAt <= now;
}

export class MemoryStore implements DataStore {
  private readonly rooms = new Map<string, RoomDocument>();
  private readonly guestLinks = new Map<string, Set<string>>();
  private readonly packStats = new Map<string, PackCrowdStatsDoc>();
  private readonly users = new Map<string, StoredUserProfile>();
  private readonly deletions = new Map<string, DeletionConfirmationDoc>();
  private readonly templates = new Map<string, StoredCommunityTemplate>();

  async createRoom(room: RoomDocument): Promise<RoomDocument> {
    const code = room.code.toUpperCase();
    const existing = this.rooms.get(code);
    if (existing && !isRoomExpired(existing)) {
      throw makeRoomConflictError(code);
    }
    const copy = deepClone({
      ...room,
      code,
      allowLateJoin: room.allowLateJoin !== false,
      lobbyLocked: Boolean(room.lobbyLocked),
    });
    this.rooms.set(code, copy);
    return deepClone(copy);
  }

  async getRoom(code: string): Promise<RoomDocument | null> {
    const upper = code.toUpperCase();
    const found = this.rooms.get(upper);
    if (!found) return null;
    if (isRoomExpired(found)) {
      this.rooms.delete(upper);
      return null;
    }
    return deepClone(found);
  }

  async mutateRoom<T = void>(
    code: string,
    updater: (room: RoomDocument) => RoomMutationOutcome<T> | null,
    _options?: MutateRoomOptions
  ): Promise<{ room: RoomDocument; result: T } | null> {
    const upper = code.toUpperCase();
    const existing = this.rooms.get(upper);
    if (!existing) return null;
    if (isRoomExpired(existing)) {
      this.rooms.delete(upper);
      return null;
    }

    const draft = deepClone(existing);
    const outcome = updater(draft);
    if (!outcome) return null;

    this.rooms.set(upper, deepClone(outcome.room));

    if (outcome.crowdDelta && outcome.crowdDelta.itemScores.length > 0) {
      this.applyCrowdDelta(
        outcome.crowdDelta.packId,
        outcome.crowdDelta.itemScores,
        true,
        outcome.crowdDelta.roomIncrement ?? 1
      );
    }

    return {
      room: deepClone(outcome.room),
      result: outcome.result,
    };
  }

  async deleteRoom(code: string, requesterUid: string): Promise<boolean> {
    const upper = code.toUpperCase();
    const existing = this.rooms.get(upper);
    if (!existing) return false;
    if (existing.ownerUid !== requesterUid) return false;
    this.rooms.delete(upper);
    return true;
  }

  async listUserRooms(uid: string, limit = 40): Promise<RoomListItem[]> {
    const now = Date.now();
    const items: RoomDocument[] = [];
    for (const room of this.rooms.values()) {
      if (isRoomExpired(room, now)) continue;
      if (room.memberUids.includes(uid) || room.ownerUid === uid) {
        items.push(room);
      }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items.slice(0, limit).map((r) => roomToListItem(r, uid));
  }

  async listPublicRevealedRooms(limit = 20): Promise<RoomListItem[]> {
    const now = Date.now();
    const items: RoomDocument[] = [];
    for (const room of this.rooms.values()) {
      if (isRoomExpired(room, now)) continue;
      // Only surface starter-pack rooms publicly until image moderation exists
      if (room.isPublic && !room.delisted && room.phase === 'revealed' && Boolean(room.packId)) {
        items.push(room);
      }
    }
    items.sort((a, b) => (b.revealedAt ?? b.updatedAt) - (a.revealedAt ?? a.updatedAt));
    return items.slice(0, limit).map((r) => roomToListItem(r, null));
  }

  async recordGuestRoomLink(guestId: string, roomCode: string): Promise<void> {
    const upper = roomCode.toUpperCase();
    let set = this.guestLinks.get(guestId);
    if (!set) {
      set = new Set<string>();
      this.guestLinks.set(guestId, set);
    }
    set.add(upper);
    if (set.size > 50) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
  }

  async clearGuestLinks(guestId: string): Promise<void> {
    this.guestLinks.delete(guestId);
  }

  async claimGuestToAccount(
    guestId: string,
    uid: string,
    displayName: string
  ): Promise<ClaimGuestResult> {
    const codes = this.guestLinks.get(guestId);
    if (!codes || codes.size === 0) {
      return { roomsClaimed: 0, votesMigrated: 0, duplicateVotesDropped: 0 };
    }

    let roomsClaimed = 0;
    let votesMigrated = 0;
    let duplicateVotesDropped = 0;

    const guestKey = `guest:${guestId}`;
    const uidKey = `uid:${uid}`;

    for (const code of codes) {
      const room = this.rooms.get(code);
      if (!room || isRoomExpired(room)) continue;
      let changed = false;
      let roomClaimedHere = false;

      // Promote guest-hosted room ownership to permanent account ownership
      if (room.ownerGuestId === guestId && !room.ownerUid) {
        room.ownerUid = uid;
        room.ownerGuestId = null;
        room.expiresAt = null;
        if (!room.memberUids.includes(uid)) room.memberUids.push(uid);
        if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
        roomClaimedHere = true;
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
          roomClaimedHere = true;
          changed = true;
        } else {
          // Merge picks into account seat if account seat was empty, then remove duplicate guest seat
          // so no orphaned un-anonymizable seat remains and 1 account = 1 ballot.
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

      if (roomClaimedHere) {
        roomsClaimed += 1;
      }

      // Migrate reactions authored by guest so DELETE /api/me finds & scrubs them
      for (const rx of room.reactions) {
        if (rx.authorKey === guestKey) {
          rx.authorKey = uidKey;
          if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
          changed = true;
        }
      }

      // Migrate fan votes with zero double-voting
      const nextVotes = [];
      const uidVoteCategories = new Set(
        room.fanVotes.filter((v) => v.voterKey === uidKey).map((v) => v.category)
      );
      for (const vote of room.fanVotes) {
        if (vote.voterKey === guestKey) {
          if (uidVoteCategories.has(vote.category)) {
            duplicateVotesDropped += 1;
            changed = true;
            continue;
          }
          uidVoteCategories.add(vote.category);
          nextVotes.push({ ...vote, voterKey: uidKey });
          if (!room.auditUids.includes(uid)) room.auditUids.push(uid);
          votesMigrated += 1;
          changed = true;
        } else {
          nextVotes.push(vote);
        }
      }

      if (changed) {
        room.fanVotes = nextVotes;
        room.version += 1;
        room.updatedAt = Date.now();
      }
    }

    this.guestLinks.delete(guestId);
    return { roomsClaimed, votesMigrated, duplicateVotesDropped };
  }

  private applyCrowdDelta(
    packId: string,
    itemScores: Array<{ itemId: string; scoreSum: number; voteCount: number }>,
    fromRoom: boolean,
    roomIncrement = fromRoom ? 1 : 0
  ): PackCrowdStatsDoc {
    const existing = this.packStats.get(packId) ?? {
      packId,
      roomsCompleted: 0,
      soloCompleted: 0,
      updatedAt: Date.now(),
      items: {},
    };
    const next = deepClone(existing);
    if (fromRoom) next.roomsCompleted += roomIncrement;
    else next.soloCompleted += 1;
    next.updatedAt = Date.now();

    for (const delta of itemScores) {
      const prev = next.items[delta.itemId] ?? { scoreSum: 0, voteCount: 0 };
      next.items[delta.itemId] = {
        scoreSum: prev.scoreSum + delta.scoreSum,
        voteCount: prev.voteCount + delta.voteCount,
      };
    }

    this.packStats.set(packId, next);
    return deepClone(next);
  }

  async getPackCrowdStats(packId: string): Promise<PackCrowdStatsDoc | null> {
    const found = this.packStats.get(packId);
    return found ? deepClone(found) : null;
  }

  async getAllPackCrowdStats(packIds: string[]): Promise<Record<string, PackCrowdSummary>> {
    const out: Record<string, PackCrowdSummary> = {};
    for (const id of packIds) {
      const found = this.packStats.get(id);
      out[id] = {
        roomsCompleted: found?.roomsCompleted ?? 0,
        soloCompleted: found?.soloCompleted ?? 0,
      };
    }
    return out;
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
    return this.applyCrowdDelta(packId, deltas, false);
  }

  async getUserProfile(uid: string): Promise<StoredUserProfile | null> {
    const found = this.users.get(uid);
    return found ? deepClone(found) : null;
  }

  async upsertUserProfile(
    uid: string,
    patch: {
      displayName?: string;
      email?: string | null;
      providerIds?: string[];
    }
  ): Promise<StoredUserProfile> {
    const existing = this.users.get(uid);
    const nextDisplay = patch.displayName ?? existing?.displayName ?? 'Player';
    const nextEmail = patch.email !== undefined ? patch.email : (existing?.email ?? null);
    const nextProviders = patch.providerIds ?? existing?.providerIds ?? [];

    if (
      existing &&
      existing.displayName === nextDisplay &&
      existing.email === nextEmail &&
      existing.providerIds.join(',') === nextProviders.join(',')
    ) {
      return deepClone(existing);
    }

    const now = Date.now();
    const next: StoredUserProfile = {
      uid,
      displayName: nextDisplay,
      email: nextEmail,
      providerIds: nextProviders,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.users.set(uid, deepClone(next));
    return deepClone(next);
  }

  async deleteAndAnonymizeAccount(
    uid: string,
    guestId?: string | null
  ): Promise<{ roomsAnonymized: number }> {
    this.users.delete(uid);
    if (guestId) this.guestLinks.delete(guestId);

    const uidKey = `uid:${uid}`;
    const guestKey = guestId ? `guest:${guestId}` : null;

    let roomsAnonymized = 0;

    for (const room of this.rooms.values()) {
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
      if (room.auditUids?.includes(uid)) {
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
      if (touched) {
        room.version += 1;
        room.updatedAt = Date.now();
        roomsAnonymized += 1;
      }
    }

    for (const tpl of this.templates.values()) {
      if (tpl.ownerUid === uid) {
        tpl.ownerUid = 'deleted';
        tpl.creatorDisplayName = 'Deleted User';
        tpl.updatedAt = Date.now();
      }
    }

    return { roomsAnonymized };
  }

  async saveDeletionConfirmation(doc: DeletionConfirmationDoc): Promise<void> {
    this.deletions.set(doc.confirmationCode, deepClone(doc));
  }

  async getDeletionConfirmation(code: string): Promise<DeletionConfirmationDoc | null> {
    const found = this.deletions.get(code);
    return found ? deepClone(found) : null;
  }

  async createTemplate(template: StoredCommunityTemplate): Promise<StoredCommunityTemplate> {
    const slug = template.slug.toLowerCase();
    if (this.templates.has(slug)) {
      throw makeRoomConflictError(slug);
    }
    const copy = deepClone({ ...template, slug });
    this.templates.set(slug, copy);
    return deepClone(copy);
  }

  async getTemplateBySlug(slug: string): Promise<StoredCommunityTemplate | null> {
    const found = this.templates.get(slug.toLowerCase());
    if (!found || found.delisted) return null;
    return deepClone(found);
  }

  async listTemplates(options?: {
    category?: string;
    q?: string;
    limit?: number;
  }): Promise<CommunityTemplate[]> {
    const cat = options?.category?.trim().toLowerCase();
    const query = options?.q?.trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));

    const results: StoredCommunityTemplate[] = [];
    for (const tpl of this.templates.values()) {
      if (tpl.delisted) continue;
      if (cat && cat !== 'all' && tpl.category.toLowerCase() !== cat) continue;
      if (query) {
        const hay = `${tpl.title} ${tpl.description} ${tpl.category} ${tpl.items.map((i) => i.name).join(' ')}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      results.push(tpl);
    }
    results.sort((a, b) => b.createdAt - a.createdAt);
    return results.slice(0, limit).map((t) => toPublicTemplate(t));
  }

  async reportTemplate(slug: string, reporterHash: string): Promise<ReportTemplateResponse | null> {
    const key = slug.toLowerCase();
    const tpl = this.templates.get(key);
    if (!tpl) return null;
    const hashes = Array.isArray(tpl.reportedByHashes) ? [...tpl.reportedByHashes] : [];
    const curCount = typeof tpl.reportCount === 'number' ? tpl.reportCount : hashes.length;
    if (hashes.includes(reporterHash)) {
      return { reported: false, reportCount: curCount, delisted: Boolean(tpl.delisted) };
    }
    if (hashes.length < 50) hashes.push(reporterHash);
    const nextCount = curCount + 1;
    tpl.reportedByHashes = hashes;
    tpl.reportCount = nextCount;
    if (nextCount >= 3) {
      tpl.delisted = true;
    }
    tpl.updatedAt = Date.now();
    return { reported: true, reportCount: nextCount, delisted: Boolean(tpl.delisted) };
  }
}
