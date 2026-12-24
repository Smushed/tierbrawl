import crypto from 'node:crypto';
import type {
  CommunityTemplate,
  PackCrowdStatsDoc,
  ReportTemplateResponse,
  RoomDocument,
  RoomListItem,
  TierKey,
} from '../../../shared/types.js';

export interface StoredCommunityTemplate extends CommunityTemplate {
  ownerUid: string;
  reportCount?: number;
  reportedByHashes?: string[];
  delisted?: boolean;
}

export function toPublicTemplate(doc: StoredCommunityTemplate): CommunityTemplate {
  return {
    slug: doc.slug,
    title: doc.title,
    description: doc.description,
    category: doc.category,
    creatorDisplayName: doc.creatorDisplayName,
    tiers: structuredClone(doc.tiers),
    items: structuredClone(doc.items),
    roomsLaunched: doc.roomsLaunched ?? 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function hashSeriesIdentity(kind: 'uid' | 'guest' | 'name', raw: string): string {
  const normalized = kind === 'name' ? raw.trim().toLowerCase() : raw;
  return `${kind[0]}:${crypto
    .createHash('sha256')
    .update(`tb:series:v1:${kind}:${normalized}`)
    .digest('hex')
    .slice(0, 20)}`;
}

export interface StoredUserProfile {
  uid: string;
  displayName: string;
  email: string | null;
  providerIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface DeletionConfirmationDoc {
  confirmationCode: string;
  provider: 'self';
  status: 'completed';
  requestedAt: number;
  completedAt: number;
  roomsAnonymized: number;
}

export interface ClaimGuestResult {
  roomsClaimed: number;
  votesMigrated: number;
  duplicateVotesDropped: number;
}

export interface PackCrowdSummary {
  roomsCompleted: number;
  soloCompleted: number;
}

export interface RoomMutationOutcome<T = void> {
  room: RoomDocument;
  result: T;
  crowdDelta?: {
    packId: string;
    itemScores: Array<{ itemId: string; scoreSum: number; voteCount: number }>;
    /** Defaults to 1 for initial room reveal; set 0 for incremental late-join ballot lock-in. */
    roomIncrement?: number;
  };
}

export interface MutateRoomOptions {
  /** Set true ONLY on paths that may transition phase from ranking -> revealed */
  mayReveal?: boolean;
}

export interface DataStore {
  createRoom(room: RoomDocument): Promise<RoomDocument>;
  getRoom(code: string): Promise<RoomDocument | null>;
  mutateRoom<T = void>(
    code: string,
    updater: (room: RoomDocument) => RoomMutationOutcome<T> | null,
    options?: MutateRoomOptions
  ): Promise<{ room: RoomDocument; result: T } | null>;
  deleteRoom(code: string, requesterUid: string): Promise<boolean>;
  listUserRooms(uid: string, limit?: number): Promise<RoomListItem[]>;
  listPublicRevealedRooms(limit?: number): Promise<RoomListItem[]>;

  recordGuestRoomLink(guestId: string, roomCode: string): Promise<void>;
  claimGuestToAccount(
    guestId: string,
    uid: string,
    displayName: string
  ): Promise<ClaimGuestResult>;
  clearGuestLinks(guestId: string): Promise<void>;

  getPackCrowdStats(packId: string): Promise<PackCrowdStatsDoc | null>;
  getAllPackCrowdStats(packIds: string[]): Promise<Record<string, PackCrowdSummary>>;
  recordSoloPackSubmission(
    packId: string,
    placements: Record<string, TierKey>
  ): Promise<PackCrowdStatsDoc>;

  getUserProfile(uid: string): Promise<StoredUserProfile | null>;
  upsertUserProfile(
    uid: string,
    patch: {
      displayName?: string;
      email?: string | null;
      providerIds?: string[];
    }
  ): Promise<StoredUserProfile>;
  deleteAndAnonymizeAccount(
    uid: string,
    guestId?: string | null
  ): Promise<{ roomsAnonymized: number }>;

  saveDeletionConfirmation(doc: DeletionConfirmationDoc): Promise<void>;
  getDeletionConfirmation(code: string): Promise<DeletionConfirmationDoc | null>;

  createTemplate(template: StoredCommunityTemplate): Promise<StoredCommunityTemplate>;
  getTemplateBySlug(slug: string): Promise<StoredCommunityTemplate | null>;
  listTemplates(options?: {
    category?: string;
    q?: string;
    limit?: number;
  }): Promise<CommunityTemplate[]>;
  reportTemplate(slug: string, reporterHash: string): Promise<ReportTemplateResponse | null>;
}

export function roomToListItem(room: RoomDocument, viewerUid: string | null): RoomListItem {
  return {
    code: room.code,
    title: room.title,
    category: room.category,
    packId: room.packId,
    phase: room.phase,
    isPublic: room.isPublic,
    isHost: viewerUid !== null && room.ownerUid === viewerUid,
    itemCount: room.items.length,
    participantCount: room.participants.length,
    lockedCount: room.participants.filter((p) => p.lockedIn).length,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    revealedAt: room.revealedAt,
  };
}
