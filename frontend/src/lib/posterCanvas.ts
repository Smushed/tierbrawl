import { scoreToTier } from '../../../shared/consensus';
import {
  DEFAULT_TIER_CONFIGS,
  PASS_TIER_KEY,
  TIER_KEYS,
  type BallotPlacements,
  type ConsensusReport,
  type ImageFitMode,
  type SoloCrowdComparison,
  type SuperlativeAward,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { MAX_INLINE_IMAGE_BYTES } from '../../../shared/imageUrl';
import { isEditorialPack } from './packHints';

export type PosterTheme = 'dark';
export type PosterFormat = 'feed' | 'story';

export interface PosterRowItem {
  name: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
  hideLabel?: boolean;
  editorialArt?: boolean;
  scoreBadge?: string;
  highlight?: 'hot' | 'lock' | null;
}

export interface PosterInput {
  mode: 'consensus' | 'personal' | 'solo' | 'host-vs-chat';
  title: string;
  subtitle: string;
  badgeText: string;
  codeOrSlug: string;
  sharePath: string;
  tiers: TierConfig[];
  rows: Record<TierKey, PosterRowItem[]>;
  callouts: Array<{ tag: string; headline: string; detail: string }>;
  footerRight: string;
  editorialArt?: boolean;
  theme?: PosterTheme;
  format?: PosterFormat;
}

const JEWEL_SWATCHES = [
  { bg: '#221820', accent: '#EE342C' },
  { bg: '#1B1C24', accent: '#60A5FA' },
  { bg: '#16211E', accent: '#34D399' },
  { bg: '#251B16', accent: '#FF7A1A' },
  { bg: '#24181C', accent: '#FB7185' },
  { bg: '#182026', accent: '#38BDF8' },
  { bg: '#241F14', accent: '#FFB800' },
  { bg: '#1E1C26', accent: '#A78BFA' },
];

function hashJewel(name: string): { bg: string; accent: string } {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return JEWEL_SWATCHES[Math.abs(h) % JEWEL_SWATCHES.length]!;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawBrandIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  radius = 2
): void {
  ctx.save();
  roundRect(ctx, x, y, size, size, radius);
  ctx.clip();
  ctx.translate(x, y);
  ctx.scale(size / 128, size / 128);

  ctx.fillStyle = '#101012';
  ctx.fillRect(0, 0, 128, 128);

  ctx.fillStyle = '#EE342C';
  ctx.fillRect(13, 16, 28, 28);

  ctx.fillStyle = '#FFB800';
  ctx.fillRect(13, 50, 28, 28);

  ctx.fillStyle = '#F5F5F0';
  ctx.fillRect(13, 84, 28, 28);

  const trapezoids: Array<[number, number, number, number]> = [
    [16, 44, 115, 101],
    [50, 78, 98, 84],
    [84, 112, 81, 67],
  ];
  ctx.fillStyle = '#F5F5F0';
  for (const [y0, y1, rxTop, rxBot] of trapezoids) {
    ctx.beginPath();
    ctx.moveTo(47, y0);
    ctx.lineTo(rxTop, y0);
    ctx.lineTo(rxBot, y1);
    ctx.lineTo(47, y1);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, Math.max(1, lo))}…`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  if (lines.length === maxLines) {
    const usedWordCount = lines.join(' ').split(/\s+/).length;
    if (usedWordCount < words.length) {
      lines[maxLines - 1] = fitText(ctx, `${lines[maxLines - 1]}…`, maxWidth);
    } else {
      lines[maxLines - 1] = fitText(ctx, lines[maxLines - 1]!, maxWidth);
    }
  }
  return lines;
}

async function loadCanvasImage(url: string): Promise<HTMLImageElement | null> {
  let srcToLoad = url;
  let revokeUrl: string | null = null;
  if (!url.startsWith('data:')) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2800);
      const isSameOriginArt =
        url.startsWith('/art/') ||
        (typeof window !== 'undefined' && url.startsWith(`${window.location.origin}/art/`));
      const res = await fetch(url, {
        mode: isSameOriginArt ? 'same-origin' : 'cors',
        credentials: 'omit',
        cache: isSameOriginArt ? 'force-cache' : 'no-store',
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      if (!res.ok) return null;
      const blob = await res.blob();
      revokeUrl = URL.createObjectURL(blob);
      srcToLoad = revokeUrl;
    } catch {
      return null;
    }
  }

  return await new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => {
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      resolve(null);
    }, 2400);
    img.onload = () => {
      window.clearTimeout(timer);
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      resolve(null);
    };
    img.src = srcToLoad;
  });
}

function drawFittedImageRect(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  fit: ImageFitMode = 'cover'
): void {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  if (fit === 'contain') {
    ctx.fillStyle = '#F5F5F0';
    ctx.fillRect(x, y, w, h);
    const padX = Math.round(w * 0.08);
    const padY = Math.round(h * 0.08);
    const boxW = Math.max(1, w - padX * 2);
    const boxH = Math.max(1, h - padY * 2);
    const scale = Math.min(boxW / iw, boxH / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    return;
  }
  // Portrait-aware cover crop for target aspect ratio (50% horizontal, 22% vertical bias)
  const targetAspect = w / h;
  const srcAspect = iw / ih;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (srcAspect > targetAspect) {
    sw = ih * targetAspect;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / targetAspect;
    sy = Math.max(0, Math.min(ih - sh, (ih - sh) * 0.22));
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function sortByPlacementOrder<T extends { id: string }>(items: T[], order?: string[]): T[] {
  if (!order || order.length === 0) return items;
  const idxMap = new Map(order.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (idxMap.get(a.id) ?? 9999) - (idxMap.get(b.id) ?? 9999));
}

function createEmptyRows(): Record<TierKey, PosterRowItem[]> {
  const out = {} as Record<TierKey, PosterRowItem[]>;
  for (const k of TIER_KEYS) {
    out[k] = [];
  }
  return out;
}

export function buildRoomPosterInput(
  mode: 'consensus' | 'personal' | 'host-vs-chat',
  room: {
    code: string;
    title: string;
    packId?: string | null;
    editorialArt?: boolean;
    tiers: TierConfig[];
    items: TierItem[];
    consensus: ConsensusReport;
  },
  personal?: {
    displayName: string;
    placements: BallotPlacements;
    placementOrder?: string[];
    participantId?: string | null;
  },
  host?: {
    displayName: string;
    placements: BallotPlacements;
    placementOrder?: string[];
    participantId?: string | null;
  }
): PosterInput {
  const rows = createEmptyRows();
  const editorialArt = room.editorialArt ?? isEditorialPack(room.packId);

  if (mode === 'host-vs-chat') {
    const tierLabelMap = new Map(room.tiers.map((t) => [t.key, t.label]));
    const tierIndexMap = new Map(room.tiers.map((t, idx) => [t.key, idx]));
    const hostData = host ?? personal;
    const hostId = hostData?.participantId ?? null;
    const hostName = hostData?.displayName?.trim() || 'Host';
    const hostPlacements = hostData?.placements ?? {};
    const orderedItems = sortByPlacementOrder(room.items, hostData?.placementOrder);

    let overlapCount = 0;
    let exactMatches = 0;
    let totalTierGap = 0;
    const clashes: Array<{
      itemName: string;
      hostLabel: string;
      chatLabel: string;
      tierGap: number;
      chatMean: number;
    }> = [];

    for (const item of orderedItems) {
      const hostTier = hostPlacements[item.id];
      if (!hostTier || hostTier === PASS_TIER_KEY || !rows[hostTier]) continue;
      const consensusItem = room.consensus.itemsById[item.id];
      const chatVotes = (consensusItem?.votes ?? []).filter(
        (v) => !hostId || v.participantId !== hostId
      );
      const chatMean =
        chatVotes.length > 0
          ? chatVotes.reduce((sum, v) => sum + v.score, 0) / chatVotes.length
          : null;
      const chatTier = chatMean !== null ? scoreToTier(chatMean, room.tiers) : null;
      const hostLabel = tierLabelMap.get(hostTier) ?? hostTier;
      const chatLabel = chatTier ? (tierLabelMap.get(chatTier) ?? chatTier) : null;
      const hostIdx = tierIndexMap.get(hostTier);
      const chatIdx = chatTier ? tierIndexMap.get(chatTier) : undefined;
      const tierGap =
        hostIdx !== undefined && chatIdx !== undefined ? Math.abs(hostIdx - chatIdx) : 0;

      if (chatTier && chatMean !== null && hostIdx !== undefined && chatIdx !== undefined) {
        overlapCount += 1;
        totalTierGap += tierGap;
        if (tierGap === 0) exactMatches += 1;
        if (tierGap >= 1 && chatLabel) {
          clashes.push({
            itemName: item.name,
            hostLabel,
            chatLabel,
            tierGap,
            chatMean,
          });
        }
      }

      rows[hostTier].push({
        name: item.name,
        imageUrl: item.imageUrl,
        imageFit: item.imageFit,
        hideLabel: item.hideLabel,
        editorialArt,
        scoreBadge:
          chatTier && chatLabel ? (chatTier === hostTier ? 'MATCH' : `CHAT:${chatLabel}`) : undefined,
        highlight: chatTier ? (tierGap >= 2 ? 'hot' : chatTier === hostTier ? 'lock' : null) : null,
      });
    }

    const maxGap = Math.max(1, room.tiers.length - 1);
    const compatibilityPct =
      overlapCount > 0
        ? Math.max(0, Math.min(100, Math.round((1 - totalTierGap / (overlapCount * maxGap)) * 100)))
        : 0;
    const chatBallotCount = Math.max(0, room.consensus.activeBallotCount - (hostId ? 1 : 0));

    clashes.sort((a, b) => b.tierGap - a.tierGap);
    const callouts: PosterInput['callouts'] = [];
    if (clashes[0]) {
      const c0 = clashes[0];
      callouts.push({
        tag: `BIGGEST STREAMER CLASH · ${c0.tierGap}-TIER GAP`,
        headline: c0.itemName,
        detail: `${hostName} put ${c0.hostLabel}-Tier while Chat landed on ${c0.chatLabel}-Tier (${c0.chatMean.toFixed(1)}/5).`,
      });
    }
    if (clashes[1]) {
      const c1 = clashes[1];
      callouts.push({
        tag: `CLASH #2 · ${c1.tierGap}-TIER GAP`,
        headline: c1.itemName,
        detail: `${hostName}: ${c1.hostLabel}-Tier vs. Chat: ${c1.chatLabel}-Tier (${c1.chatMean.toFixed(1)}/5).`,
      });
    }
    callouts.push({
      tag: 'HOST VS. CHAT COMPATIBILITY',
      headline: `${compatibilityPct}% SYNC`,
      detail: `${exactMatches}/${overlapCount} exact tier matches vs. ${chatBallotCount} chat ${chatBallotCount === 1 ? 'ballot' : 'ballots'}.`,
    });

    return {
      mode: 'host-vs-chat',
      title: `${hostName} vs. Chat: ${room.title}`,
      subtitle: `${compatibilityPct}% Compatibility · ${exactMatches}/${overlapCount} Exact Matches · ${chatBallotCount} Chat ${chatBallotCount === 1 ? 'Ballot' : 'Ballots'}`,
      badgeText: 'HOST VS. CHAT',
      codeOrSlug: room.code,
      sharePath: `/r/${room.code}`,
      tiers: room.tiers,
      rows,
      callouts: callouts.slice(0, 3),
      footerRight: `tierbrawl.com/r/${room.code}`,
      editorialArt,
    };
  }

  if (mode === 'consensus') {
    for (const cfg of room.tiers) {
      const k = cfg.key;
      rows[k] = (room.consensus.tiers[k] ?? []).map((entry) => ({
        name: entry.item.name,
        imageUrl: entry.item.imageUrl,
        imageFit: entry.item.imageFit,
        hideLabel: entry.item.hideLabel,
        editorialArt,
        scoreBadge: entry.mean !== null ? entry.mean.toFixed(1) : undefined,
        highlight:
          entry.badge === 'WARZONE' ? 'hot' : entry.badge === 'UNANIMOUS' ? 'lock' : null,
      }));
    }

    // Prioritize Wildest Hot Take first for the hero spotlight banner
    const sortedAwards: SuperlativeAward[] = [...room.consensus.superlatives].sort((a, b) => {
      if (a.id === 'wildestHotTake') return -1;
      if (b.id === 'wildestHotTake') return 1;
      return 0;
    });
    const featuredAwards = sortedAwards.slice(0, 3);
    return {
      mode: 'consensus',
      title: room.title,
      subtitle: `${room.consensus.activeBallotCount} Blind Ballots · ${room.consensus.averageAgreementPct}% Room Agreement`,
      badgeText: 'OFFICIAL CONSENSUS',
      codeOrSlug: room.code,
      sharePath: `/r/${room.code}`,
      tiers: room.tiers,
      rows,
      callouts: featuredAwards.map((a) => ({
        tag: `${a.title.toUpperCase()} · ${a.metricLabel}`,
        headline: a.subjectName,
        detail: a.callout,
      })),
      footerRight: `tierbrawl.com/r/${room.code}`,
      editorialArt,
    };
  }

  // Personal ballot ("Roast My Tiers")
  const tierLabelMap = new Map(room.tiers.map((t) => [t.key, t.label]));
  const tierIndexMap = new Map(room.tiers.map((t, idx) => [t.key, idx]));
  const placements = personal?.placements ?? {};
  const orderedItems = sortByPlacementOrder(room.items, personal?.placementOrder);
  for (const item of orderedItems) {
    const tier = placements[item.id];
    if (!tier || tier === PASS_TIER_KEY || !rows[tier]) continue;
    const consensusItem = room.consensus.itemsById[item.id];
    const roomLabel = consensusItem?.consensusTier
      ? (tierLabelMap.get(consensusItem.consensusTier) ?? consensusItem.consensusTier)
      : null;
    const diffStr =
      consensusItem?.consensusTier && consensusItem.consensusTier !== tier && roomLabel
        ? `RM:${roomLabel}`
        : undefined;
    const playerIdx = tierIndexMap.get(tier);
    const roomIdx = consensusItem?.consensusTier
      ? tierIndexMap.get(consensusItem.consensusTier)
      : undefined;
    const isHotDiff =
      playerIdx !== undefined && roomIdx !== undefined && Math.abs(playerIdx - roomIdx) >= 2;
    rows[tier].push({
      name: item.name,
      imageUrl: item.imageUrl,
      imageFit: item.imageFit,
      hideLabel: item.hideLabel,
      editorialArt,
      scoreBadge: diffStr,
      highlight: isHotDiff ? 'hot' : null,
    });
  }

  const pStats = room.consensus.participantStats.find(
    (s) => s.participantId === personal?.participantId
  );

  const callouts: PosterInput['callouts'] = [];
  if (pStats?.wildestPick) {
    const pLbl = tierLabelMap.get(pStats.wildestPick.playerTier) ?? pStats.wildestPick.playerTier;
    const rLbl = tierLabelMap.get(pStats.wildestPick.roomTier) ?? pStats.wildestPick.roomTier;
    callouts.push({
      tag: 'WILDEST PERSONAL HOT TAKE',
      headline: pStats.wildestPick.itemName,
      detail: `Put in ${pLbl}-Tier while the room landed on ${rLbl}-Tier (${pStats.wildestPick.roomMean.toFixed(1)}/5).`,
    });
  }
  if (pStats) {
    callouts.push({
      tag: 'CONTRARIAN INDEX',
      headline: `${pStats.contrarianIndex}/100`,
      detail: `Avg grade ${pStats.averageScore.toFixed(1)}/5 · ${pStats.maeFromConsensus.toFixed(1)} tiers off room consensus.`,
    });
  }

  return {
    mode: 'personal',
    title: `${personal?.displayName || 'My'}'s Ballot: ${room.title}`,
    subtitle: 'Roast My Tiers · Blind Locked Ballot vs. Group Consensus',
    badgeText: 'ROAST MY TIERS',
    codeOrSlug: room.code,
    sharePath: `/r/${room.code}`,
    tiers: room.tiers,
    rows,
    callouts,
    footerRight: `tierbrawl.com/r/${room.code}`,
    editorialArt,
  };
}

export function buildSoloPosterInput(
  comparison: SoloCrowdComparison,
  placementOrder?: string[],
  options?: { tiers?: TierConfig[]; editorialArt?: boolean }
): PosterInput {
  const tiers =
    options?.tiers && options.tiers.length >= 3 && options.tiers.length <= 8
      ? options.tiers
      : DEFAULT_TIER_CONFIGS;
  const tierLabelMap = new Map(tiers.map((t) => [t.key, t.label]));
  const rows = createEmptyRows();
  const idxMap = placementOrder ? new Map(placementOrder.map((id, i) => [id, i])) : null;
  const editorialArt = options?.editorialArt ?? isEditorialPack(comparison.packId);

  for (const cfg of tiers) {
    const k = cfg.key;
    const matchedEntries = (comparison.playerTiers[k] ?? []).map((d) => ({
      id: d.item.id,
      rowItem: {
        name: d.item.name,
        imageUrl: d.item.imageUrl,
        imageFit: d.item.imageFit,
        hideLabel: d.item.hideLabel,
        editorialArt,
        scoreBadge:
          d.crowdTier !== k
            ? `CRWD:${tierLabelMap.get(d.crowdTier) ?? d.crowdTier}`
            : '✓',
        highlight: d.delta !== null && Math.abs(d.delta) >= 1.8 ? ('hot' as const) : null,
      },
    }));

    const customEntries = (comparison.customItems ?? [])
      .filter((entry) => entry.playerTier === k)
      .map((entry) => ({
        id: entry.item.id,
        rowItem: {
          name: entry.item.name,
          imageUrl: entry.item.imageUrl,
          imageFit: entry.item.imageFit,
          hideLabel: entry.item.hideLabel,
          editorialArt,
          scoreBadge: 'CUSTOM',
          highlight: null,
        },
      }));

    const combined = [...matchedEntries, ...customEntries];
    if (idxMap) {
      combined.sort((a, b) => (idxMap.get(a.id) ?? 9999) - (idxMap.get(b.id) ?? 9999));
    }
    rows[k] = combined.map((c) => c.rowItem);
  }

  const callouts: PosterInput['callouts'] = [];
  if (comparison.wildestTake) {
    const pLbl = tierLabelMap.get(comparison.wildestTake.playerTier) ?? comparison.wildestTake.playerTier;
    const cLbl = tierLabelMap.get(comparison.wildestTake.crowdTier) ?? comparison.wildestTake.crowdTier;
    callouts.push({
      tag: 'WILDEST TAKE VS. GLOBAL CROWD',
      headline: comparison.wildestTake.itemName,
      detail: `You chose ${pLbl}-Tier vs Global Crowd ${cLbl}-Tier (${comparison.wildestTake.crowdMean.toFixed(1)}/5).`,
    });
  }
  callouts.push({
    tag: 'CROWD VERDICT',
    headline: `${comparison.agreementLabel} (${comparison.contrarianScore}/100)`,
    detail: `${comparison.exactTierMatchPct}% exact match vs global Tier Brawl crowd averages.`,
  });

  const isPartialCustom =
    comparison.matchedItemCount !== undefined && comparison.matchedItemCount < comparison.totalItems;
  const sharePath = comparison.packId === 'custom' ? '/solo/custom' : `/solo/${comparison.packId}`;

  return {
    mode: 'solo',
    title: `${comparison.packTitle}: Solo Verdict`,
    subtitle: isPartialCustom
      ? `${comparison.placedCount} Crowd-Matched Ranked · ${comparison.matchedItemCount}/${comparison.totalItems} Matched`
      : `${comparison.placedCount}/${comparison.totalItems} Ranked vs. Global Crowd`,
    badgeText: 'SOLO VS. CROWD',
    codeOrSlug: comparison.packId,
    sharePath,
    tiers,
    rows,
    callouts,
    footerRight: `tierbrawl.com${sharePath}`,
    editorialArt,
  };
}

export function buildCustomSoloPosterInput(board: {
  title: string;
  tiers: TierConfig[];
  items: TierItem[];
  placements: BallotPlacements;
  placementOrder?: string[];
  badgeText?: string;
  subtitle?: string;
  codeOrSlug?: string;
  packId?: string | null;
  editorialArt?: boolean;
  sharePath?: string;
  footerRight?: string;
}): PosterInput {
  const rows = createEmptyRows();
  const editorialArt = board.editorialArt ?? isEditorialPack(board.packId ?? board.codeOrSlug);
  const ordered = sortByPlacementOrder(board.items, board.placementOrder);
  let placedCount = 0;
  for (const item of ordered) {
    const tier = board.placements[item.id];
    if (!tier || tier === PASS_TIER_KEY || !rows[tier]) continue;
    placedCount += 1;
    rows[tier].push({
      name: item.name,
      imageUrl: item.imageUrl,
      imageFit: item.imageFit,
      hideLabel: item.hideLabel,
      editorialArt,
    });
  }
  const sharePath = board.sharePath ?? '/create';
  return {
    mode: 'solo',
    title: board.title || 'My Tier Brawl Board',
    subtitle: board.subtitle ?? `${placedCount} Ranked Contenders · Custom Tier List`,
    badgeText: board.badgeText ?? 'CUSTOM TIER LIST',
    codeOrSlug: board.codeOrSlug ?? 'custom',
    sharePath,
    tiers: board.tiers,
    rows,
    callouts: [],
    footerRight: board.footerRight ?? `tierbrawl.com${sharePath}`,
    editorialArt,
  };
}

const POSTER_COLORS = {
  bleed: '#101012',
  card: '#17171B',
  cardBorder: '#2C2C34',
  rowBg: '#141418',
  rowBorder: '#000000',
  tileBg: '#1E1E24',
  tileBorder: '#2C2C34',
  title: '#F5F5F0',
  sub: '#B8B8C2',
  muted: '#9494A0',
  badgeBg: '#FFB800',
  badgeFg: '#0A0A0C',
  badgeHotBg: '#C9241D',
  badgeHotFg: '#FFFFFF',
  spotlightBg: '#231316',
  spotlightBorder: '#EE342C',
  spotlightTag: '#FF6B63',
  calloutBg: '#141418',
  calloutBorder: '#2C2C34',
  ctaInk: '#FFB800',
} as const;

function drawSquarePosterTile(
  ctx: CanvasRenderingContext2D,
  item: PosterRowItem,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  size: number,
  editorialArt = false
): void {
  const radius = 2;
  const suppressLabel = Boolean(item.hideLabel || editorialArt || item.editorialArt);

  ctx.save();
  roundRect(ctx, x, y, size, size, radius);
  ctx.clip();

  if (img) {
    if (suppressLabel) {
      // Image-only or editorial art: crisp artwork with zero dark scrim and zero overlaid text
      drawFittedImageRect(ctx, img, x, y, size, size, item.imageFit ?? 'cover');
    } else {
      // Below-art solid nameplate strip: artwork cleanly framed above #0A0A0C bar
      const plateH = size >= 130 ? 34 : 22;
      const artH = size - plateH;
      drawFittedImageRect(ctx, img, x, y, size, artH, item.imageFit ?? 'cover');

      ctx.fillStyle = '#0A0A0C';
      ctx.fillRect(x, y + artH, size, plateH);
      ctx.fillStyle = '#2C2C34';
      ctx.fillRect(x, y + artH, size, 1);

      ctx.fillStyle = '#F5F5F0';
      if (size >= 130) {
        ctx.font = '700 13px "Plus Jakarta Sans", system-ui, sans-serif';
        const lines = wrapLines(ctx, item.name, size - 12, 2);
        const lineH = 14;
        const startY =
          lines.length === 1 ? y + artH + Math.round(plateH / 2) + 5 : y + artH + 14;
        lines.forEach((line, idx) => {
          ctx.fillText(line, x + 6, startY + idx * lineH);
        });
      } else {
        ctx.font = '700 10.5px "Plus Jakarta Sans", system-ui, sans-serif';
        const fitted = fitText(ctx, item.name, size - 10);
        ctx.fillText(fitted, x + 5, y + artH + 15);
      }
    }
  } else {
    // Crisp dark typographic poster tile
    const jewel = hashJewel(item.name);
    ctx.fillStyle = jewel.bg;
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = jewel.accent;
    ctx.fillRect(x, y, size, 3);

    ctx.fillStyle = '#F5F5F0';
    const fontSize =
      size >= 130
        ? item.name.length <= 12
          ? 20
          : 16
        : item.name.length <= 10
          ? 14.5
          : item.name.length <= 22
            ? 12.5
            : 11;
    ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    const lines = wrapLines(ctx, item.name, size - 14, 3);
    const lineH = fontSize + 3;
    const startY = y + size / 2 - ((lines.length - 1) * lineH) / 2 + fontSize * 0.34;
    ctx.textAlign = 'center';
    lines.forEach((line, idx) => {
      ctx.fillText(line, x + size / 2, startY + idx * lineH);
    });
    ctx.textAlign = 'left';
  }

  // Corner score/status micro-stamps
  if (item.highlight === 'hot') {
    roundRect(ctx, x + 4, y + 4, 32, 16, 2);
    ctx.fillStyle = '#C9241D';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('WAR', x + 20, y + 15);
    ctx.textAlign = 'left';
  } else if (item.highlight === 'lock') {
    roundRect(ctx, x + 4, y + 4, 18, 16, 2);
    ctx.fillStyle = '#FFB800';
    ctx.fill();
    ctx.fillStyle = '#0A0A0C';
    ctx.font = '700 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('★', x + 13, y + 15);
    ctx.textAlign = 'left';
  }

  if (item.scoreBadge) {
    ctx.font = '700 10px "IBM Plex Mono", monospace';
    const badgeW = Math.min(size - 12, ctx.measureText(item.scoreBadge).width + 10);
    roundRect(ctx, x + size - badgeW - 4, y + 4, badgeW, 16, 2);
    ctx.fillStyle = item.highlight === 'hot' ? 'rgba(201, 36, 29, 0.94)' : 'rgba(10, 10, 12, 0.88)';
    ctx.fill();
    ctx.fillStyle = '#F5F5F0';
    ctx.textAlign = 'center';
    ctx.fillText(item.scoreBadge, x + size - badgeW / 2 - 4, y + 15);
    ctx.textAlign = 'left';
  }

  ctx.restore();

  // Crisp 2px outer frame
  roundRect(ctx, x, y, size, size, radius);
  ctx.strokeStyle =
    item.highlight === 'hot'
      ? '#EE342C'
      : item.highlight === 'lock'
        ? '#FFB800'
        : '#2C2C34';
  ctx.lineWidth = item.highlight ? 2.5 : 1.25;
  ctx.stroke();
}

function drawLandscapeTextTile(
  ctx: CanvasRenderingContext2D,
  item: PosterRowItem,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const c = POSTER_COLORS;
  const jewel = hashJewel(item.name);

  roundRect(ctx, x, y, w, h, 2);
  ctx.fillStyle = c.tileBg;
  ctx.fill();
  ctx.strokeStyle =
    item.highlight === 'hot'
      ? '#EE342C'
      : item.highlight === 'lock'
        ? '#FFB800'
        : c.tileBorder;
  ctx.lineWidth = item.highlight ? 2 : 1.25;
  ctx.stroke();

  ctx.save();
  roundRect(ctx, x, y, w, h, 2);
  ctx.clip();
  ctx.fillStyle =
    item.highlight === 'hot' ? '#EE342C' : item.highlight === 'lock' ? '#FFB800' : jewel.accent;
  ctx.fillRect(x, y, w, 3);
  ctx.restore();

  ctx.fillStyle = c.title;
  ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
  const lines = wrapLines(ctx, item.name, w - 20, 2);
  const baseY = lines.length === 1 ? y + 32 : y + 25;
  lines.forEach((line, idx) => {
    ctx.fillText(line, x + 10, baseY + idx * 17);
  });

  if (item.scoreBadge || item.highlight) {
    const label = [
      item.scoreBadge ?? '',
      item.highlight === 'hot' ? 'WAR' : item.highlight === 'lock' ? 'LOCK' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    ctx.fillStyle =
      item.highlight === 'hot' ? '#FF6B63' : item.highlight === 'lock' ? '#FFB800' : c.muted;
    ctx.font = '700 11px "IBM Plex Mono", monospace';
    ctx.fillText(fitText(ctx, label, w - 20), x + 10, y + h - 10);
  }
}

async function renderStoryPoster(
  input: PosterInput,
  imageMap: Map<string, HTMLImageElement>,
  failedExternalImageCount: number
): Promise<{ canvas: HTMLCanvasElement; blob: Blob; dataUrl: string; failedExternalImageCount: number }> {
  const editorialArt = Boolean(input.editorialArt);
  const c = POSTER_COLORS;
  const width = 1080;
  const height = 1920;
  const padX = 64;
  const innerW = width - padX * 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Arcade Cabinet Carbon Bleed + Surface Card
  ctx.fillStyle = c.bleed;
  ctx.fillRect(0, 0, width, height);

  roundRect(ctx, 28, 28, width - 56, height - 56, 4);
  ctx.fillStyle = c.card;
  ctx.fill();
  ctx.strokeStyle = c.cardBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top 3-color Arcade Spectrum Rail (#EE342C -> #FF7A1A -> #FFB800)
  ctx.save();
  roundRect(ctx, 28, 28, width - 56, height - 56, 4);
  ctx.clip();
  const segW = (width - 56) / 3;
  ctx.fillStyle = '#EE342C';
  ctx.fillRect(28, 28, segW, 8);
  ctx.fillStyle = '#FF7A1A';
  ctx.fillRect(28 + segW, 28, segW, 8);
  ctx.fillStyle = '#FFB800';
  ctx.fillRect(28 + segW * 2, 28, segW + 2, 8);
  ctx.restore();

  // Safe-Zone Header Brand + Badge (placed cleanly below y=240 IG/TikTok Story header chrome)
  drawBrandIcon(ctx, padX, 248, 44, 2);
  ctx.font = '700 17px "IBM Plex Mono", monospace';
  const badgeW = Math.min(380, ctx.measureText(input.badgeText).width + 36);
  roundRect(ctx, padX + 60, 251, badgeW, 38, 2);
  ctx.fillStyle =
    input.mode === 'personal' || input.mode === 'host-vs-chat' ? c.badgeHotBg : c.badgeBg;
  ctx.fill();
  ctx.fillStyle =
    input.mode === 'personal' || input.mode === 'host-vs-chat' ? c.badgeHotFg : c.badgeFg;
  ctx.fillText(input.badgeText, padX + 78, 276);

  // Title + Subtitle
  ctx.fillStyle = c.title;
  ctx.font = '800 54px "Barlow Condensed", system-ui, sans-serif';
  const titleLines = wrapLines(ctx, input.title, innerW, 2);
  let curY = 350;
  for (const line of titleLines) {
    ctx.fillText(line, padX, curY);
    curY += 58;
  }
  ctx.fillStyle = c.sub;
  ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(fitText(ctx, input.subtitle, innerW), padX, curY + 2);
  curY += 36;

  // Top-Tier & Bottom-Tier Highlight Showcase (falls back to 2nd tier if bottom tier is empty)
  const topCfg = input.tiers[0] ?? DEFAULT_TIER_CONFIGS[0]!;
  const bottomCfg =
    input.tiers[input.tiers.length - 1] ?? DEFAULT_TIER_CONFIGS[DEFAULT_TIER_CONFIGS.length - 1]!;
  const secondCfg = input.tiers[1] ?? topCfg;
  const topItems = (input.rows[topCfg.key] ?? []).slice(0, 5);
  const bottomItems = (input.rows[bottomCfg.key] ?? []).slice(0, 5);
  const secondItems = (input.rows[secondCfg.key] ?? []).slice(0, 5);

  const showcaseSections: Array<{ cfg: TierConfig; items: PosterRowItem[]; heading: string }> = [
    {
      cfg: topCfg,
      items: topItems,
      heading: `${topCfg.label}-TIER · ${topCfg.subtitle || 'TOP PICKS'}`,
    },
  ];
  if (bottomCfg.key !== topCfg.key && bottomItems.length > 0) {
    showcaseSections.push({
      cfg: bottomCfg,
      items: bottomItems,
      heading: `${bottomCfg.label}-TIER · ${bottomCfg.subtitle || 'BOTTOM PICKS'}`,
    });
  } else if (secondCfg.key !== topCfg.key) {
    showcaseSections.push({
      cfg: secondCfg,
      items: secondItems,
      heading: `${secondCfg.label}-TIER · ${secondCfg.subtitle || 'ELITE PICKS'}`,
    });
  }

  for (const sec of showcaseSections) {
    const boxH = 246;
    roundRect(ctx, padX, curY, innerW, boxH, 2);
    ctx.fillStyle = c.rowBg;
    ctx.fill();
    ctx.strokeStyle = c.rowBorder;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Tier stamp header
    const pillColor = sec.cfg.color === '#262930' ? '#475063' : sec.cfg.color;
    roundRect(ctx, padX + 20, curY + 18, 260, 36, 2);
    ctx.fillStyle = pillColor;
    ctx.fill();
    ctx.fillStyle = sec.cfg.textColor;
    ctx.font = '800 17px "IBM Plex Mono", monospace';
    ctx.fillText(fitText(ctx, sec.heading, 236), padX + 34, curY + 42);

    if (sec.items.length === 0) {
      ctx.fillStyle = c.muted;
      ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText('No items landed here.', padX + 24, curY + 144);
    } else {
      const tileSize = 156;
      const gap = 18;
      sec.items.forEach((it, idx) => {
        const tx = padX + 20 + idx * (tileSize + gap);
        const ty = curY + 70;
        const img = it.imageUrl ? (imageMap.get(it.imageUrl) ?? null) : null;
        drawSquarePosterTile(ctx, it, img, tx, ty, tileSize, editorialArt);
      });
    }

    curY += boxH + 18;
  }

  // Remaining compact board mini-summary (fits all 3-8 tiers cleanly above safe-zone CTA)
  const miniTiers = input.tiers.filter((t) => (input.rows[t.key]?.length ?? 0) > 0);
  if (miniTiers.length > 0) {
    const compactMini = miniTiers.length > 6;
    const rowH = compactMini ? 34 : 44;
    const rowGap = compactMini ? 5 : 7;
    ctx.fillStyle = c.muted;
    ctx.font = '700 16px "IBM Plex Mono", monospace';
    ctx.fillText('FULL BOARD SNAPSHOT', padX, curY + 14);
    curY += 24;
    for (const cfg of miniTiers) {
      roundRect(ctx, padX, curY, innerW, rowH, 2);
      ctx.fillStyle = c.rowBg;
      ctx.fill();
      ctx.strokeStyle = c.rowBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      roundRect(ctx, padX, curY, 60, rowH, 2);
      ctx.fillStyle = cfg.color === '#262930' ? '#475063' : cfg.color;
      ctx.fill();
      ctx.fillStyle = cfg.textColor;
      ctx.font = compactMini
        ? '800 20px "Barlow Condensed", system-ui, sans-serif'
        : '800 24px "Barlow Condensed", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(fitText(ctx, cfg.label, 48), padX + 30, curY + (compactMini ? 24 : 31));
      ctx.textAlign = 'left';

      const summaryNames = (input.rows[cfg.key] ?? []).map((r) => r.name).join(' · ');
      ctx.fillStyle = c.title;
      ctx.font = compactMini
        ? '600 17px "Plus Jakarta Sans", system-ui, sans-serif'
        : '600 19px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(fitText(ctx, summaryNames, innerW - 92), padX + 78, curY + (compactMini ? 23 : 29));
      curY += rowH + rowGap;
    }
    curY += 10;
  }

  // Safe-Zone Bottom Viral CTA Bar (pinned well above 1920 - 230 = 1690 so Story reply bar never clips)
  const footY = 1636;

  // Spotlight Wildest Hot Take Card (positioned cleanly above CTA bar)
  const heroCallout = input.callouts[0];
  if (heroCallout) {
    const cardH = 196;
    const cardY = Math.min(curY + 6, footY - cardH - 28);
    roundRect(ctx, padX, cardY, innerW, cardH, 2);
    ctx.fillStyle = c.spotlightBg;
    ctx.fill();
    ctx.strokeStyle = c.spotlightBorder;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = c.spotlightTag;
    ctx.font = '700 18px "IBM Plex Mono", monospace';
    ctx.fillText(fitText(ctx, heroCallout.tag, innerW - 56), padX + 26, cardY + 40);

    ctx.fillStyle = c.title;
    ctx.font = '800 40px "Barlow Condensed", system-ui, sans-serif';
    ctx.fillText(fitText(ctx, heroCallout.headline, innerW - 56), padX + 26, cardY + 90);

    ctx.fillStyle = c.sub;
    ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
    const dLines = wrapLines(ctx, heroCallout.detail, innerW - 56, 2);
    dLines.forEach((l, i) => {
      ctx.fillText(l, padX + 26, cardY + 132 + i * 30);
    });
  }

  ctx.fillStyle = c.muted;
  ctx.font = '700 17px "IBM Plex Mono", monospace';
  ctx.fillText('ROAST THIS BOARD OR PLAY BLIND', padX, footY);
  ctx.fillStyle = c.ctaInk;
  ctx.font = '700 25px "IBM Plex Mono", monospace';
  ctx.fillText(input.footerRight, padX, footY + 34);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to encode Story PNG'));
    }, 'image/png');
  });

  return {
    canvas,
    blob,
    dataUrl: canvas.toDataURL('image/png'),
    failedExternalImageCount,
  };
}

export async function renderPosterCanvas(
  input: PosterInput
): Promise<{ canvas: HTMLCanvasElement; blob: Blob; dataUrl: string; failedExternalImageCount: number }> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready.catch(() => {});
  }

  const format = input.format ?? 'feed';
  const editorialArt = Boolean(input.editorialArt);

  // Preload thumbnails safely (tracking CORS-blocked external URLs)
  const uniqueUrls = new Set<string>();
  let totalPlaced = 0;
  for (const cfg of input.tiers) {
    for (const item of input.rows[cfg.key] ?? []) {
      totalPlaced += 1;
      if (item.imageUrl) uniqueUrls.add(item.imageUrl);
    }
  }
  const imageMap = new Map<string, HTMLImageElement>();
  let failedExternalImageCount = 0;
  await Promise.all(
    Array.from(uniqueUrls).map(async (url) => {
      const img = await loadCanvasImage(url);
      if (img) imageMap.set(url, img);
      else if (!url.startsWith('data:')) failedExternalImageCount += 1;
    })
  );

  if (format === 'story') {
    return renderStoryPoster(input, imageMap, failedExternalImageCount);
  }

  const c = POSTER_COLORS;
  const useVisualSquareGrid = imageMap.size > 0;
  const width = 1200;
  const padX = 48;
  const boardWidth = width - padX * 2;
  const labelW = 96;
  const tilesAreaW = boardWidth - labelW - 24;

  // 9 square visual tiles (96x96) per row OR 6 landscape text cards (156x68)
  const tileW = useVisualSquareGrid ? 96 : 156;
  const tileH = useVisualSquareGrid ? 96 : 68;
  const tileGap = 10;
  const colsPerRow = Math.max(1, Math.floor((tilesAreaW + tileGap) / (tileW + tileGap)));

  // Smart empty-row compaction across dynamic 3-8 tiers
  const rowHeights = new Map<TierKey, number>();
  let totalBoardHeight = 0;
  for (const cfg of input.tiers) {
    const count = (input.rows[cfg.key] ?? []).length;
    let h = 50;
    if (count > 0) {
      const lines = Math.max(1, Math.ceil(count / colsPerRow));
      h = lines * tileH + (lines - 1) * tileGap + 20;
    }
    rowHeights.set(cfg.key, h);
    totalBoardHeight += h + 8;
  }

  const headerHeight = 166;
  const spotlightCallout = input.callouts[0] ?? null;
  const secondaryCallouts = input.callouts.slice(1, 3);
  const spotlightH = spotlightCallout ? 96 : 0;
  const secondaryH = secondaryCallouts.length > 0 ? 94 : 0;
  const calloutsHeight =
    (spotlightH ? spotlightH + 14 : 0) + (secondaryH ? secondaryH + 14 : 0) + (spotlightCallout ? 10 : 0);
  const footerHeight = 64;
  const height = headerHeight + totalBoardHeight + calloutsHeight + footerHeight + 36;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Outer Bleed & Arcade Cabinet Surface Card
  ctx.fillStyle = c.bleed;
  ctx.fillRect(0, 0, width, height);

  roundRect(ctx, 20, 20, width - 40, height - 40, 4);
  ctx.fillStyle = c.card;
  ctx.fill();
  ctx.strokeStyle = c.cardBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Top 3-Color Arcade Spectrum Rail (#EE342C -> #FF7A1A -> #FFB800)
  ctx.save();
  roundRect(ctx, 20, 20, width - 40, height - 40, 4);
  ctx.clip();
  const railSeg = (width - 40) / 3;
  ctx.fillStyle = '#EE342C';
  ctx.fillRect(20, 20, railSeg, 5);
  ctx.fillStyle = '#FF7A1A';
  ctx.fillRect(20 + railSeg, 20, railSeg, 5);
  ctx.fillStyle = '#FFB800';
  ctx.fillRect(20 + railSeg * 2, 20, railSeg + 2, 5);
  ctx.restore();

  // Header Brand Icon + Badge Stamp
  drawBrandIcon(ctx, padX, 46, 36, 2);
  ctx.font = '700 14px "IBM Plex Mono", monospace';
  const badgeW = Math.min(340, ctx.measureText(input.badgeText).width + 30);
  roundRect(ctx, padX + 48, 48, badgeW, 32, 2);
  ctx.fillStyle =
    input.mode === 'personal' || input.mode === 'host-vs-chat' ? c.badgeHotBg : c.badgeBg;
  ctx.fill();
  ctx.fillStyle =
    input.mode === 'personal' || input.mode === 'host-vs-chat' ? c.badgeHotFg : c.badgeFg;
  ctx.fillText(input.badgeText, padX + 63, 69);

  // Right Meta Header
  ctx.textAlign = 'right';
  ctx.fillStyle = c.muted;
  ctx.font = '700 14px "IBM Plex Mono", monospace';
  const rightMeta = totalPlaced > 0 ? `#${input.codeOrSlug.toUpperCase()} · ${totalPlaced} ITEMS` : input.footerRight;
  ctx.fillText(rightMeta, width - padX, 69);
  ctx.textAlign = 'left';

  // Main Title
  ctx.fillStyle = c.title;
  ctx.font = '800 44px "Barlow Condensed", system-ui, sans-serif';
  ctx.fillText(fitText(ctx, input.title, boardWidth), padX, 126);

  // Subtitle
  ctx.fillStyle = c.sub;
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(fitText(ctx, input.subtitle, boardWidth), padX, 155);

  // Draw Tier Rows
  let curY = headerHeight + 10;
  for (const cfg of input.tiers) {
    const k = cfg.key;
    const h = rowHeights.get(k) ?? 50;
    const items = input.rows[k] ?? [];
    const isEmpty = items.length === 0;

    // Row container with crisp black trench border
    roundRect(ctx, padX, curY, boardWidth, h, 2);
    ctx.fillStyle = c.rowBg;
    ctx.fill();
    ctx.strokeStyle = c.rowBorder;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Left Tier Stamp (lift legacy F #262930 on dark)
    const stampFill = cfg.color === '#262930' ? '#475063' : cfg.color;
    ctx.save();
    if (isEmpty) ctx.globalAlpha = 0.5;
    roundRect(ctx, padX, curY, labelW, h, 2);
    ctx.fillStyle = stampFill;
    ctx.fill();

    ctx.fillStyle = cfg.textColor;
    ctx.textAlign = 'center';
    ctx.font = isEmpty
      ? '800 24px "Barlow Condensed", system-ui, sans-serif'
      : '800 36px "Barlow Condensed", system-ui, sans-serif';
    ctx.fillText(fitText(ctx, cfg.label, labelW - 12), padX + labelW / 2, curY + (isEmpty ? h / 2 + 9 : h / 2 + 8));
    if (cfg.subtitle && !isEmpty) {
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      ctx.fillText(fitText(ctx, cfg.subtitle.toUpperCase(), labelW - 12), padX + labelW / 2, curY + h / 2 + 24);
    }
    ctx.restore();
    ctx.textAlign = 'left';

    if (isEmpty) {
      ctx.fillStyle = c.muted;
      ctx.font = '600 15px "IBM Plex Mono", monospace';
      ctx.fillText('-', padX + labelW + 18, curY + h / 2 + 5);
    } else {
      items.forEach((item, idx) => {
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const tx = padX + labelW + 12 + col * (tileW + tileGap);
        const ty = curY + 10 + row * (tileH + tileGap);
        const img = item.imageUrl ? (imageMap.get(item.imageUrl) ?? null) : null;

        if (useVisualSquareGrid) {
          drawSquarePosterTile(ctx, item, img, tx, ty, tileW, editorialArt);
        } else {
          drawLandscapeTextTile(ctx, item, tx, ty, tileW, tileH);
        }
      });
    }

    curY += h + 8;
  }

  // Spotlight Callout (#1 Wildest Hot Take) + Secondary Awards
  if (spotlightCallout) {
    curY += 10;
    roundRect(ctx, padX, curY, boardWidth, spotlightH, 2);
    ctx.fillStyle = c.spotlightBg;
    ctx.fill();
    ctx.strokeStyle = c.spotlightBorder;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    roundRect(ctx, padX, curY, boardWidth, spotlightH, 2);
    ctx.clip();
    ctx.fillStyle = c.spotlightBorder;
    ctx.fillRect(padX, curY, 6, spotlightH);
    ctx.restore();

    ctx.fillStyle = c.spotlightTag;
    ctx.font = '700 13px "IBM Plex Mono", monospace';
    ctx.fillText(fitText(ctx, spotlightCallout.tag, boardWidth - 44), padX + 22, curY + 28);

    ctx.fillStyle = c.title;
    ctx.font = '800 24px "Barlow Condensed", system-ui, sans-serif';
    ctx.fillText(fitText(ctx, spotlightCallout.headline, boardWidth - 44), padX + 22, curY + 56);

    ctx.fillStyle = c.sub;
    ctx.font = '500 15px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(fitText(ctx, spotlightCallout.detail, boardWidth - 44), padX + 22, curY + 80);

    curY += spotlightH + 14;
  }

  if (secondaryCallouts.length > 0) {
    const gap = 14;
    const cardW = (boardWidth - gap) / 2;
    const cardH = 88;
    secondaryCallouts.forEach((sc, idx) => {
      const cx = padX + idx * (cardW + gap);
      roundRect(ctx, cx, curY, cardW, cardH, 2);
      ctx.fillStyle = c.calloutBg;
      ctx.fill();
      ctx.strokeStyle = c.calloutBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = c.muted;
      ctx.font = '700 11.5px "IBM Plex Mono", monospace';
      ctx.fillText(fitText(ctx, sc.tag, cardW - 28), cx + 16, curY + 24);

      ctx.fillStyle = c.title;
      ctx.font = '800 20px "Barlow Condensed", system-ui, sans-serif';
      ctx.fillText(fitText(ctx, sc.headline, cardW - 28), cx + 16, curY + 49);

      ctx.fillStyle = c.sub;
      ctx.font = '500 13px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(fitText(ctx, sc.detail, cardW - 28), cx + 16, curY + 71);
    });
    curY += cardH + 14;
  }

  // Viral Footer CTA Bar
  const footY = height - 40;
  ctx.fillStyle = c.muted;
  ctx.font = '700 13px "IBM Plex Mono", monospace';
  ctx.fillText('ROAST THIS BOARD OR VOTE IN THE POLL', padX, footY);
  ctx.textAlign = 'right';
  ctx.fillStyle = c.ctaInk;
  ctx.font = '700 15px "IBM Plex Mono", monospace';
  ctx.fillText(input.footerRight, width - padX, footY);
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to encode PNG poster'));
    }, 'image/png');
  });

  return {
    canvas,
    blob,
    dataUrl: canvas.toDataURL('image/png'),
    failedExternalImageCount,
  };
}

/**
 * Client-side 160x160 WebP (with JPEG fallback) crop/compressor under MAX_INLINE_IMAGE_BYTES
 */
export async function cropImageFileToWebpDataUri(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = objectUrl;
    });

    const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = ((img.naturalWidth || img.width) - side) / 2;
    const sy = ((img.naturalHeight || img.height) - side) / 2;

    const sizes = [160, 128, 112, 96];
    const qualities = [0.78, 0.65, 0.52, 0.4];

    for (const targetSize of sizes) {
      const canvas = document.createElement('canvas');
      canvas.width = targetSize;
      canvas.height = targetSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

      for (const mime of ['image/webp', 'image/jpeg'] as const) {
        for (const q of qualities) {
          const dataUrl = canvas.toDataURL(mime, q);
          if (!dataUrl.startsWith(`data:${mime};base64,`)) continue;
          const b64 = dataUrl.split(',')[1] ?? '';
          const approxBytes = Math.floor((b64.length * 3) / 4);
          if (approxBytes <= MAX_INLINE_IMAGE_BYTES) {
            return dataUrl;
          }
        }
      }
    }

    throw new Error('Image could not be compressed under 16 KB. Try a simpler image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
