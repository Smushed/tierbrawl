import type {
  AppPublicConfig,
  BallotPlacements,
  CatalogSuggestion,
  CommunityTemplate,
  CommunityTemplateListResponse,
  CreateTemplateRequest,
  DiscordActivityTokenResponse,
  DiscordExchangeResponse,
  FanPollCategory,
  GroupSuggestion,
  ImageSearchKind,
  ImageSearchResponse,
  KickParticipantRequest,
  LobbyLockRequest,
  PackCrowdStatsDoc,
  PropBetRequest,
  ReactionKind,
  RematchRoomRequest,
  ReportRoomRequest,
  ReportRoomResponse,
  ReportTemplateResponse,
  ResolveImagesResponse,
  RoomListItem,
  RoomPublicResponse,
  ShowtimeUpdateRequest,
  SoloCrowdComparison,
  StarterPack,
  TierConfig,
  TierItem,
  TwitchExchangeResponse,
  UserProfileSummary,
} from '../../../shared/types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterMs?: number;

  constructor(status: number, code: string, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

type TokenGetter = () => Promise<string | null>;

let tokenGetter: TokenGetter = async () => null;
const etagCache = new Map<string, { etag: string; data: unknown }>();

export function setApiTokenGetter(fn: TokenGetter): void {
  tokenGetter = fn;
}

export function clearRoomEtagCache(code?: string): void {
  if (!code) {
    etagCache.clear();
    return;
  }
  etagCache.delete(`/api/rooms/${code.toUpperCase()}`);
}

async function apiFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    useEtag?: boolean;
    keepalive?: boolean;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'TIERBRAWL',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const token = await tokenGetter();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const cached = options.useEtag ? etagCache.get(path) : undefined;
  if (cached) {
    headers['If-None-Match'] = cached.etag;
  }

  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    ...(options.keepalive ? { keepalive: true } : {}),
  });

  if (res.status === 304 && cached) {
    return cached.data as T;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const rawErr = parsed?.error;
    const errObj =
      typeof rawErr === 'object' && rawErr !== null
        ? (rawErr as { code?: string; message?: string; retryAfterMs?: number })
        : undefined;
    const errCode =
      typeof rawErr === 'string'
        ? rawErr
        : errObj?.code ?? 'REQUEST_FAILED';
    const errMessage =
      errObj?.message ??
      (typeof parsed?.message === 'string' ? parsed.message : undefined) ??
      `Request failed (${res.status})`;
    const retryAfterMs =
      typeof parsed?.retryAfterMs === 'number'
        ? parsed.retryAfterMs
        : typeof errObj?.retryAfterMs === 'number'
          ? errObj.retryAfterMs
          : undefined;
    throw new ApiError(res.status, errCode, errMessage, retryAfterMs);
  }

  if (options.useEtag) {
    const etag = res.headers.get('etag');
    if (etag) {
      etagCache.set(path, { etag, data: parsed });
    }
  }

  return parsed as T;
}

export interface MeResponse {
  authenticated: boolean;
  user: UserProfileSummary | null;
  hasGuestSession: boolean;
}

export interface PacksDiscoveryResponse {
  spotlight: {
    dateKey: string;
    packId: string;
    promptHook: string;
  };
  packs: Array<
    StarterPack & {
      crowdMeta: { roomsCompleted: number; soloCompleted: number };
    }
  >;
  suggestions: GroupSuggestion[];
}

export interface CreateRoomPayload {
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
  items: Array<
    Pick<TierItem, 'name' | 'subtitle' | 'imageUrl' | 'imageFit' | 'hideLabel'> & { id?: string }
  >;
  hostPlacements?: BallotPlacements;
  hostPlacementOrder?: string[];
  clonedFromCode?: string | null;
}

export const api = {
  getConfig: () => apiFetch<AppPublicConfig>('/api/config'),
  getMe: () => apiFetch<MeResponse>('/api/me'),
  deleteMe: () =>
    apiFetch<{ deleted: boolean; roomsAnonymized: number; confirmationCode: string }>('/api/me', {
      method: 'DELETE',
    }),
  exchangeDiscordToken: () =>
    apiFetch<DiscordExchangeResponse>('/api/auth/discord/exchange', {
      method: 'POST',
      body: {},
    }),
  exchangeTwitchToken: () =>
    apiFetch<TwitchExchangeResponse>('/api/auth/twitch/exchange', {
      method: 'POST',
      body: {},
    }),
  exchangeDiscordActivityCode: (code: string) =>
    apiFetch<DiscordActivityTokenResponse>('/api/auth/discord/activity-token', {
      method: 'POST',
      body: { code },
    }),
  claimGuest: () =>
    apiFetch<{
      claimed: boolean;
      roomsClaimed: number;
      votesMigrated: number;
      duplicateVotesDropped: number;
    }>('/api/auth/claim-guest', { method: 'POST', body: {} }),
  localSignIn: (provider: 'google' | 'discord' | 'twitch', displayName?: string) =>
    apiFetch<{
      token: string;
      user: {
        uid: string;
        displayName: string;
        email: string;
        providerIds: string[];
      };
    }>('/api/auth/local-signin', {
      method: 'POST',
      body: displayName ? { provider, displayName } : { provider },
    }),

  getPacks: () => apiFetch<PacksDiscoveryResponse>('/api/packs'),
  getPack: (packId: string) =>
    apiFetch<{ pack: StarterPack; crowdStats: PackCrowdStatsDoc | null }>(
      `/api/packs/${encodeURIComponent(packId)}`
    ),
  scoreSoloPack: (packId: string, placements: BallotPlacements, recordVote = true) =>
    apiFetch<{ comparison: SoloCrowdComparison; crowdStats: PackCrowdStatsDoc }>(
      `/api/solo/${encodeURIComponent(packId)}/score`,
      { method: 'POST', body: { placements, recordVote } }
    ),

  suggestCatalog: (q: string) =>
    apiFetch<{ suggestions: CatalogSuggestion[] }>(
      `/api/catalog/suggest?q=${encodeURIComponent(q)}`
    ),
  resolveImages: (queries: string[]) =>
    apiFetch<ResolveImagesResponse>('/api/catalog/resolve-images', {
      method: 'POST',
      body: { queries },
    }),
  searchImages: (q: string, options?: { kind?: ImageSearchKind; page?: number }) => {
    const params = new URLSearchParams({ q });
    if (options?.kind && options.kind !== 'all') {
      params.set('kind', options.kind);
    }
    if (options?.page && options.page > 1) {
      params.set('page', String(options.page));
    }
    return apiFetch<ImageSearchResponse>(`/api/catalog/search-images?${params.toString()}`);
  },

  getMyBoards: () => apiFetch<{ boards: RoomListItem[] }>('/api/my-boards'),
  getPublicRooms: () => apiFetch<{ rooms: RoomListItem[] }>('/api/rooms/public'),

  listTemplates: (params?: { category?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.category) sp.set('category', params.category);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return apiFetch<CommunityTemplateListResponse>(`/api/templates${qs ? `?${qs}` : ''}`);
  },
  getTemplate: (slug: string) =>
    apiFetch<{ template: CommunityTemplate }>(`/api/templates/${encodeURIComponent(slug)}`),
  createTemplate: (payload: CreateTemplateRequest) =>
    apiFetch<{ template: CommunityTemplate }>('/api/templates', {
      method: 'POST',
      body: payload,
    }),
  reportTemplate: (slug: string, reason?: string) =>
    apiFetch<ReportTemplateResponse>(`/api/templates/${encodeURIComponent(slug)}/report`, {
      method: 'POST',
      body: reason ? { reason } : {},
    }),

  createRoom: (payload: CreateRoomPayload) =>
    apiFetch<{ room: RoomPublicResponse }>('/api/rooms', {
      method: 'POST',
      body: payload,
    }),
  getRoom: (
    code: string,
    useEtagOrOptions: boolean | { useEtag?: boolean; peek?: boolean } = true
  ) => {
    const useEtag =
      typeof useEtagOrOptions === 'boolean'
        ? useEtagOrOptions
        : (useEtagOrOptions.useEtag ?? true);
    const peek =
      typeof useEtagOrOptions === 'boolean' ? false : Boolean(useEtagOrOptions.peek);
    const suffix = peek ? '?peek=1' : '';
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}${suffix}`,
      { useEtag: peek ? false : useEtag }
    );
  },
  deleteRoom: (code: string) =>
    apiFetch<{ deleted: boolean; code: string }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}`,
      { method: 'DELETE' }
    ),
  joinRoom: (code: string, displayName: string) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/join`,
      { method: 'POST', body: { displayName } }
    );
  },
  kickParticipant: (code: string, participantId: string) => {
    clearRoomEtagCache(code);
    const body: KickParticipantRequest = { participantId };
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/kick`,
      { method: 'POST', body }
    );
  },
  setLobbyLocked: (code: string, locked: boolean) => {
    clearRoomEtagCache(code);
    const body: LobbyLockRequest = { locked };
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/lock-lobby`,
      { method: 'POST', body }
    );
  },
  saveBallot: (
    code: string,
    placements: BallotPlacements,
    placementOrder?: string[],
    options?: { keepalive?: boolean }
  ) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/ballot`,
      {
        method: 'PUT',
        body: {
          placements,
          ...(placementOrder ? { placementOrder } : {}),
        },
        keepalive: options?.keepalive,
      }
    );
  },
  lockBallot: (
    code: string,
    lockedIn: boolean,
    placements?: BallotPlacements,
    placementOrder?: string[]
  ) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/lock`,
      {
        method: 'POST',
        body: {
          lockedIn,
          placements,
          ...(placementOrder ? { placementOrder } : {}),
        },
      }
    );
  },
  startTimer: (code: string) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/start-timer`,
      { method: 'POST', body: {} }
    );
  },
  revealRoom: (code: string) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/reveal`,
      { method: 'POST', body: {} }
    );
  },
  submitPropBet: (code: string, payload: PropBetRequest) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/predict`,
      { method: 'POST', body: payload }
    );
  },
  postReaction: (
    code: string,
    payload: {
      kind: ReactionKind;
      authorName?: string;
      targetParticipantId?: string | null;
      targetItemId?: string | null;
    }
  ) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/reactions`,
      { method: 'POST', body: payload }
    );
  },
  castFanVote: (code: string, category: FanPollCategory, targetParticipantId: string) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/fan-vote`,
      { method: 'POST', body: { category, targetParticipantId } }
    );
  },
  rematchRoom: (code: string, options?: RematchRoomRequest) => {
    clearRoomEtagCache(code);
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/rematch`,
      { method: 'POST', body: options ?? {} }
    );
  },
  setShowtimeStage: (code: string, stage: number | null) => {
    clearRoomEtagCache(code);
    const body: ShowtimeUpdateRequest = { stage };
    return apiFetch<{ room: RoomPublicResponse }>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/showtime`,
      { method: 'POST', body }
    );
  },
  reportRoom: (code: string, reason?: string) => {
    const body: ReportRoomRequest = reason ? { reason } : {};
    return apiFetch<ReportRoomResponse>(
      `/api/rooms/${encodeURIComponent(code.toUpperCase())}/report`,
      { method: 'POST', body }
    );
  },
};

export function sendTelemetry(
  event: string,
  extra?: {
    roomCode?: string;
    packId?: string;
    meta?: Record<string, string | number | boolean | null>;
  }
): void {
  const payload = JSON.stringify({ event, ...extra });
  void tokenGetter()
    .then((token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'TIERBRAWL',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      return fetch('/api/telemetry', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: payload,
        keepalive: true,
      });
    })
    .catch(() => {});
}
