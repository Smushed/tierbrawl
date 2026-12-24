export const TIER_KEYS = ['SP', 'S', 'A', 'B', 'C', 'D', 'E', 'F'] as const;
export const DEFAULT_TIER_KEYS = ['S', 'A', 'B', 'C', 'D', 'F'] as const;
export type TierKey = (typeof TIER_KEYS)[number];
export const PASS_TIER_KEY = 'PASS' as const;
export type PlacementValue = TierKey | typeof PASS_TIER_KEY;

export const TIER_WEIGHTS: Record<TierKey, number> = {
  SP: 5,
  S: 5,
  A: 4,
  B: 3,
  C: 2,
  D: 1,
  E: 0.5,
  F: 0,
};

export interface TierConfig {
  key: TierKey;
  label: string;
  subtitle: string;
  color: string;
  textColor: string;
}

export const DEFAULT_TIER_CONFIGS: TierConfig[] = [
  { key: 'S', label: 'S', subtitle: 'TOP', color: '#C9241D', textColor: '#FFFFFF' },
  { key: 'A', label: 'A', subtitle: 'HIGH', color: '#FF7A1A', textColor: '#0A0A0C' },
  { key: 'B', label: 'B', subtitle: 'MID+', color: '#FFB800', textColor: '#0A0A0C' },
  { key: 'C', label: 'C', subtitle: 'MID', color: '#29C766', textColor: '#0A0A0C' },
  { key: 'D', label: 'D', subtitle: 'LOW', color: '#2D88FF', textColor: '#0A0A0C' },
  { key: 'F', label: 'F', subtitle: 'TRASH', color: '#525260', textColor: '#F5F5F0' },
];

export const OPTIONAL_TIER_PRESETS: Record<'SP' | 'E', TierConfig> = {
  SP: { key: 'SP', label: 'S+', subtitle: 'GOAT', color: '#FFB800', textColor: '#0A0A0C' },
  E: { key: 'E', label: 'E', subtitle: 'MEH', color: '#4F46E5', textColor: '#FFFFFF' },
};

export const TIER_COLOR_SWATCHES = [
  '#EE342C',
  '#FF7A1A',
  '#FFB800',
  '#29C766',
  '#2D88FF',
  '#525260',
  '#EC4899',
  '#06B6D4',
  '#8B5CF6',
  '#84CC16',
  '#EF4444',
  '#64748B',
] as const;

export const TIMER_PRESETS = [0, 90, 180, 300] as const;
export type TimerPreset = (typeof TIMER_PRESETS)[number];

export const REACTION_KINDS = ['VALID', 'CRIMINAL', 'BASED', 'RIGGED'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

export const FAN_POLL_CATEGORIES = ['best', 'unhinged'] as const;
export type FanPollCategory = (typeof FAN_POLL_CATEGORIES)[number];

export type RoomPhase = 'ranking' | 'revealed';

export type ImageFitMode = 'cover' | 'contain';

export interface TierItem {
  id: string;
  name: string;
  subtitle?: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
  /** When true, raw uploaded photo tiles omit visible text captions while keeping name for a11y/SEO */
  hideLabel?: boolean;
}

export type BallotPlacements = Record<string, PlacementValue>;

export interface SaveBallotRequest {
  placements: BallotPlacements;
  placementOrder?: string[];
}

export interface ParticipantRecord {
  id: string;
  displayName: string;
  uid: string | null;
  guestId: string | null;
  isHost: boolean;
  joinedAt: number;
  lockedIn: boolean;
  lockedAt: number | null;
  placements: BallotPlacements;
  /** Optional left-to-right item ordering within tiers */
  placementOrder?: string[];
  updatedAt: number;
}

export interface PublicParticipant {
  id: string;
  displayName: string;
  isHost: boolean;
  isYou: boolean;
  joinedAt: number;
  lockedIn: boolean;
  lockedAt: number | null;
  placedCount: number;
  passedCount?: number;
  /** ONLY populated when room.phase === 'revealed' */
  placements?: BallotPlacements;
  /** ONLY populated when room.phase === 'revealed' */
  placementOrder?: string[];
}

export interface ReactionChirp {
  id: string;
  kind: ReactionKind;
  authorName: string;
  authorKey: string;
  targetParticipantId?: string | null;
  targetParticipantName?: string | null;
  targetItemId?: string | null;
  createdAt: number;
}

export type RoomReaction = ReactionChirp;

export interface FanVoteRecord {
  voterKey: string;
  category: FanPollCategory;
  targetParticipantId: string;
  createdAt: number;
}

export interface FanPollSummary {
  best: Record<string, number>;
  unhinged: Record<string, number>;
  totalBestVotes: number;
  totalUnhingedVotes: number;
  myVotes: {
    best: string | null;
    unhinged: string | null;
  };
}

export interface RoomPrediction {
  participantId: string;
  displayName: string;
  haterParticipantId: string | null;
  polarizingItemId: string | null;
  submittedAt: number;
}

export interface PropBetRequest {
  haterParticipantId?: string | null;
  polarizingItemId?: string | null;
}

export interface PsychicWinner {
  participantId: string;
  displayName: string;
  hits: number;
  haterHit: boolean;
  polarizingHit: boolean;
}

export interface SeriesPlayerStanding {
  displayName: string;
  roundsPlayed: number;
  awardsWon: number;
  hotTakes: number;
  psychics: number;
  haterCount: number;
}

export interface RoomDocument {
  code: string;
  title: string;
  description: string;
  category: string;
  packId: string | null;
  quickBrawl?: boolean;
  isPublic: boolean;
  allowLateJoin: boolean;
  lobbyLocked: boolean;
  streamerMode?: boolean;
  /** Moderation tracking fields — strictly internal, NEVER serialized publicly. */
  reportCount?: number;
  reportedByHashes?: string[];
  delisted?: boolean;
  /** Internal flag indicating participant ballots are stored in rooms/{code}/ballots/{participantId}. */
  shardedBallots?: boolean;
  ownerUid: string | null;
  ownerGuestId?: string | null;
  expiresAt?: number | null;
  hostDisplayName: string;
  memberUids: string[];
  /** Includes hosts, participants, and signed-in spectators who reacted or voted (used strictly for complete DELETE /api/me anonymization). */
  auditUids: string[];
  autoRevealWhenAllLocked?: boolean;
  autoRevealMinPlayers?: number;
  tiers: TierConfig[];
  items: TierItem[];
  phase: RoomPhase;
  timerSeconds: number;
  timerStartedAt: number | null;
  timerEndsAt: number | null;
  createdAt: number;
  updatedAt: number;
  revealedAt: number | null;
  crowdStatsApplied: boolean;
  clonedFromCode: string | null;
  nextRoomCode?: string | null;
  nextRoomTitle?: string | null;
  showtimeStage?: number | null;
  seriesRound?: number;
  seriesStandings?: SeriesPlayerStanding[];
  /** Strictly internal hashed identity keys parallel to seriesStandings — NEVER serialized publicly. */
  seriesStandingKeys?: string[];
  /** Strictly redacted pre-reveal; keyed by participantId. */
  predictions?: Record<string, RoomPrediction>;
  version: number;
  participants: ParticipantRecord[];
  reactions: ReactionChirp[];
  fanVotes: FanVoteRecord[];
}

export type ConsensusBadge = 'UNANIMOUS' | 'LOCKED' | 'SPLIT' | 'WARZONE';

export interface ItemPlayerVote {
  participantId: string;
  displayName: string;
  tier: TierKey;
  score: number;
  deltaFromMean: number;
}

export interface ItemConsensus {
  item: TierItem;
  poolIndex: number;
  consensusTier: TierKey | null;
  mean: number | null;
  stdDev: number;
  spread: number;
  voteCount: number;
  passCount: number;
  badge: ConsensusBadge | null;
  histogram: Record<TierKey, number>;
  votes: ItemPlayerVote[];
}

export interface SuperlativeAward {
  id:
    | 'biggestHater'
    | 'biggestGlazer'
    | 'wildestHotTake'
    | 'hiveMind'
    | 'mostPolarizing'
    | 'unanimousLock';
  title: string;
  tag: string;
  subjectName: string;
  subjectParticipantId?: string;
  subjectItemId?: string;
  metricLabel: string;
  callout: string;
}

export interface ParticipantConsensusStats {
  participantId: string;
  displayName: string;
  placedCount: number;
  passedCount?: number;
  averageScore: number;
  maeFromConsensus: number;
  contrarianIndex: number;
  tierCounts: Record<TierKey, number>;
  wildestPick: {
    itemId: string;
    itemName: string;
    playerTier: TierKey;
    roomTier: TierKey;
    roomMean: number;
    delta: number;
  } | null;
}

export interface ConsensusReport {
  tiers: Record<TierKey, ItemConsensus[]>;
  unrankedItems: ItemConsensus[];
  itemsById: Record<string, ItemConsensus>;
  participantStats: ParticipantConsensusStats[];
  superlatives: SuperlativeAward[];
  psychicWinners: PsychicWinner[];
  activeBallotCount: number;
  totalVotesCast: number;
  averageAgreementPct: number;
}

export interface RoomViewerState {
  isAuthenticated: boolean;
  isHost: boolean;
  participantId: string | null;
  displayName: string | null;
  lockedIn: boolean;
  lateJoinEligible: boolean;
  lateJoinBlind: boolean;
  placements: BallotPlacements;
  placementOrder?: string[];
  prediction?: RoomPrediction | null;
}

export interface RoomPublicResponse {
  code: string;
  title: string;
  description: string;
  category: string;
  packId: string | null;
  quickBrawl?: boolean;
  isPublic: boolean;
  allowLateJoin: boolean;
  lobbyLocked: boolean;
  streamerMode?: boolean;
  hostDisplayName: string;
  autoRevealWhenAllLocked: boolean;
  autoRevealMinPlayers: number;
  tiers: TierConfig[];
  items: TierItem[];
  phase: RoomPhase;
  timerSeconds: number;
  timerStartedAt: number | null;
  timerEndsAt: number | null;
  createdAt: number;
  updatedAt: number;
  revealedAt: number | null;
  clonedFromCode: string | null;
  nextRoomCode?: string | null;
  nextRoomTitle?: string | null;
  showtimeStage?: number | null;
  seriesRound: number;
  seriesStandings?: SeriesPlayerStanding[];
  version: number;
  serverNow: number;
  viewer: RoomViewerState;
  progress: {
    joinedCount: number;
    lockedCount: number;
  };
  participants: PublicParticipant[];
  /** ONLY present when phase === 'revealed' */
  consensus: ConsensusReport | null;
  /** ONLY present when phase === 'revealed' */
  reactions: ReactionChirp[];
  /** ONLY present when phase === 'revealed' */
  reactionCounts: Record<ReactionKind, number>;
  /** ONLY present when phase === 'revealed' */
  fanPoll: FanPollSummary | null;
}

export interface RoomListItem {
  code: string;
  title: string;
  category: string;
  packId: string | null;
  phase: RoomPhase;
  isPublic: boolean;
  isHost: boolean;
  itemCount: number;
  participantCount: number;
  lockedCount: number;
  createdAt: number;
  updatedAt: number;
  revealedAt: number | null;
}

export type SuggestionCategory =
  | 'Sports'
  | 'Food & Drink'
  | 'Movies & TV'
  | 'Gaming & Music'
  | 'Group Chat Chaos'
  | 'Tech & Work';

export interface PackItemSeed {
  id: string;
  name: string;
  subtitle?: string;
  wikiTitle?: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
  seedMean: number;
  seedVotes: number;
}

export interface StarterPack {
  id: string;
  slug: string;
  title: string;
  shortTitle: string;
  category: SuggestionCategory;
  tagline: string;
  accentColor: string;
  defaultTimerSeconds?: TimerPreset;
  artStyle?: 'auto' | 'editorial';
  items: PackItemSeed[];
}

export interface GroupSuggestion {
  id: string;
  title: string;
  category: SuggestionCategory;
  tagline: string;
  timerSeconds: TimerPreset;
  items: string[];
  wikiTitles?: Record<string, string>;
}

export interface PackItemCrowdAggregate {
  scoreSum: number;
  voteCount: number;
}

export interface PackCrowdStatsDoc {
  packId: string;
  roomsCompleted: number;
  soloCompleted: number;
  updatedAt: number;
  items: Record<string, PackItemCrowdAggregate>;
}

export interface SoloItemDiff {
  item: TierItem;
  playerTier: TierKey | null;
  playerScore: number | null;
  passed?: boolean;
  crowdTier: TierKey;
  crowdMean: number;
  crowdVotes: number;
  delta: number | null;
}

export interface SoloCustomItemEntry {
  item: TierItem;
  playerTier: TierKey | null;
  passed?: boolean;
}

export interface SoloCrowdComparison {
  packId: string;
  packTitle: string;
  placedCount: number;
  passedCount?: number;
  totalItems: number;
  /** Number of items on the board that matched Tier Brawl's global crowd catalog (set on custom boards). */
  matchedItemCount?: number;
  /** Unmatched custom items excluded from crowd math (set on custom boards). */
  customItems?: SoloCustomItemEntry[];
  contrarianScore: number;
  exactTierMatchPct: number;
  maeVsCrowd: number;
  agreementLabel: string;
  agreementSummary: string;
  wildestTake: {
    itemId: string;
    itemName: string;
    playerTier: TierKey;
    crowdTier: TierKey;
    crowdMean: number;
    delta: number;
  } | null;
  crowdTiers: Record<TierKey, SoloItemDiff[]>;
  playerTiers: Record<TierKey, SoloItemDiff[]>;
  diffs: SoloItemDiff[];
}

export interface CatalogSuggestion {
  name: string;
  subtitle?: string;
  imageUrl?: string;
  source: 'pack' | 'wikipedia';
}

export type ImageSearchKind = 'all' | 'photo' | 'logo';

export interface ImageSearchResult {
  title: string;
  url: string;
  source?: 'pack' | 'wikipedia' | 'commons' | 'openverse';
  isLogo?: boolean;
}

export interface ImageSearchResponse {
  images: ImageSearchResult[];
  page: number;
  hasMore: boolean;
  total: number;
}

export interface CreateRoomRequest {
  title: string;
  description?: string;
  category?: string;
  packId?: string | null;
  quickBrawl?: boolean;
  isPublic?: boolean;
  allowLateJoin?: boolean;
  streamerMode?: boolean;
  hostDisplayName?: string;
  timerSeconds?: number;
  startTimerImmediately?: boolean;
  autoRevealWhenAllLocked?: boolean;
  autoRevealMinPlayers?: number;
  tiers?: TierConfig[];
  items: Array<{
    id?: string;
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
    hideLabel?: boolean;
  }>;
  hostPlacements?: BallotPlacements;
  hostPlacementOrder?: string[];
  clonedFromCode?: string | null;
}

export interface KickParticipantRequest {
  participantId: string;
}

export interface LobbyLockRequest {
  locked: boolean;
}

export interface RematchRoomRequest {
  title?: string;
  timerSeconds?: number;
  isPublic?: boolean;
  packId?: string;
  quickBrawl?: boolean;
}

export interface ShowtimeUpdateRequest {
  stage: number | null;
}

export interface ReportRoomRequest {
  reason?: string;
}

export interface ReportRoomResponse {
  reported: boolean;
  reportCount: number;
  delisted: boolean;
}

export interface CommunityTemplate {
  slug: string;
  title: string;
  description: string;
  category: string;
  creatorDisplayName: string;
  tiers: TierConfig[];
  items: TierItem[];
  roomsLaunched: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateTemplateRequest {
  title: string;
  description?: string;
  category?: string;
  tiers?: TierConfig[];
  items: Array<{
    id?: string;
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
    hideLabel?: boolean;
  }>;
}

export interface CommunityTemplateListResponse {
  templates: CommunityTemplate[];
}

export interface ReportTemplateResponse {
  reported: boolean;
  reportCount: number;
  delisted: boolean;
}

export interface DiscordActivityTokenRequest {
  code: string;
}

export interface DiscordActivityTokenResponse {
  accessToken?: string;
  customToken?: string;
  displayName?: string;
  mode: 'discord' | 'local';
}

export interface ResolveImageMeta {
  imageFit?: ImageFitMode;
  isEditorial?: boolean;
}

export interface ResolveImagesResponse {
  images: Record<string, string | null>;
  meta?: Record<string, ResolveImageMeta>;
}

export interface DiscordExchangeResponse {
  customToken: string;
  nextPath: string;
}

export interface TwitchExchangeResponse {
  customToken: string;
  nextPath: string;
}

export interface AppPublicConfig {
  appName: string;
  appOrigin: string;
  authMode: 'firebase' | 'local';
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    appId: string;
  } | null;
  providers: {
    google: boolean;
    discord: boolean;
    twitch: boolean;
  };
}

export interface UserProfileSummary {
  uid: string;
  displayName: string;
  email: string | null;
  providerIds: string[];
  createdAt?: number;
}
