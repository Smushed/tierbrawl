import {
  DEFAULT_TIER_CONFIGS,
  TIER_KEYS,
  type BallotPlacements,
  type ConsensusReport,
  type SoloCrowdComparison,
  type SuperlativeAward,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { MAX_INLINE_IMAGE_BYTES } from '../../../shared/imageUrl';

export interface PosterRowItem {
  name: string;
  imageUrl?: string;
  scoreBadge?: string;
  highlight?: 'hot' | 'lock' | null;
}

export interface PosterInput {
  mode: 'consensus' | 'personal' | 'solo';
  title: string;
  subtitle: string;
  badgeText: string;
  codeOrSlug: string;
  tiers: TierConfig[];
  rows: Record<TierKey, PosterRowItem[]>;
  callouts: Array<{ tag: string; headline: string; detail: string }>;
  footerRight: string;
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

async function loadCanvasImage(url: string): Promise<HTMLImageElement | null> {
  // For remote URLs, fetch with CORS + no-store into a Blob URL so non-CORS browser cache entries
  // from <img> tiles never poison canvas exports
  let srcToLoad = url;
  let revokeUrl: string | null = null;
  if (!url.startsWith('data:')) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2400);
      const res = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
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
    }, 2200);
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

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
}

export function buildRoomPosterInput(
  mode: 'consensus' | 'personal',
  room: {
    code: string;
    title: string;
    tiers: TierConfig[];
    items: TierItem[];
    consensus: ConsensusReport;
  },
  personal?: {
    displayName: string;
    placements: BallotPlacements;
    participantId?: string | null;
  }
): PosterInput {
  const rows: Record<TierKey, PosterRowItem[]> = { S: [], A: [], B: [], C: [], D: [], F: [] };

  if (mode === 'consensus') {
    for (const k of TIER_KEYS) {
      rows[k] = room.consensus.tiers[k].map((entry) => ({
        name: entry.item.name,
        imageUrl: entry.item.imageUrl,
        scoreBadge: entry.mean !== null ? entry.mean.toFixed(1) : undefined,
        highlight:
          entry.badge === 'WARZONE' ? 'hot' : entry.badge === 'UNANIMOUS' ? 'lock' : null,
      }));
    }

    const featuredAwards: SuperlativeAward[] = room.consensus.superlatives.slice(0, 4);
    return {
      mode: 'consensus',
      title: room.title,
      subtitle: `${room.consensus.activeBallotCount} Blind Ballots • ${room.consensus.averageAgreementPct}% Room Agreement`,
      badgeText: 'OFFICIAL GROUP CONSENSUS',
      codeOrSlug: room.code,
      tiers: room.tiers,
      rows,
      callouts: featuredAwards.map((a) => ({
        tag: `${a.title.toUpperCase()} • ${a.metricLabel}`,
        headline: a.subjectName,
        detail: a.callout,
      })),
      footerRight: `TIER BRAWL // ROOM ${room.code}`,
    };
  }

  // Personal ballot ("Roast My Tiers")
  const tierLabelMap = new Map(room.tiers.map((t) => [t.key, t.label]));
  const placements = personal?.placements ?? {};
  for (const item of room.items) {
    const tier = placements[item.id];
    if (!tier) continue;
    const consensusItem = room.consensus.itemsById[item.id];
    const roomLabel = consensusItem?.consensusTier
      ? (tierLabelMap.get(consensusItem.consensusTier) ?? consensusItem.consensusTier)
      : null;
    const diffStr =
      consensusItem?.consensusTier && consensusItem.consensusTier !== tier && roomLabel
        ? `RM:${roomLabel}`
        : undefined;
    rows[tier].push({
      name: item.name,
      imageUrl: item.imageUrl,
      scoreBadge: diffStr,
      highlight:
        consensusItem?.consensusTier &&
        Math.abs(TIER_KEYS.indexOf(tier) - TIER_KEYS.indexOf(consensusItem.consensusTier)) >= 2
          ? 'hot'
          : null,
    });
  }

  const pStats = room.consensus.participantStats.find(
    (s) => s.participantId === personal?.participantId
  );

  const callouts: PosterInput['callouts'] = [];
  if (pStats) {
    callouts.push({
      tag: 'CONTRARIAN INDEX',
      headline: `${pStats.contrarianIndex}/100`,
      detail: `Avg grade ${pStats.averageScore.toFixed(2)} • ${pStats.maeFromConsensus.toFixed(2)} tiers off room mean.`,
    });
    if (pStats.wildestPick) {
      const pLbl = tierLabelMap.get(pStats.wildestPick.playerTier) ?? pStats.wildestPick.playerTier;
      const rLbl = tierLabelMap.get(pStats.wildestPick.roomTier) ?? pStats.wildestPick.roomTier;
      callouts.push({
        tag: 'WILDEST PERSONAL HOT TAKE',
        headline: pStats.wildestPick.itemName,
        detail: `Put in ${pLbl}-Tier while the room averaged ${rLbl}-Tier (${pStats.wildestPick.roomMean.toFixed(2)}).`,
      });
    }
  }

  return {
    mode: 'personal',
    title: `${personal?.displayName || 'My'}'s Ballot — ${room.title}`,
    subtitle: 'Roast My Tiers • Blind Locked Ballot vs. Group Consensus',
    badgeText: 'ROAST MY TIERS',
    codeOrSlug: room.code,
    tiers: room.tiers,
    rows,
    callouts,
    footerRight: `TIER BRAWL // ROOM ${room.code}`,
  };
}

export function buildSoloPosterInput(comparison: SoloCrowdComparison): PosterInput {
  const rows: Record<TierKey, PosterRowItem[]> = { S: [], A: [], B: [], C: [], D: [], F: [] };
  for (const k of TIER_KEYS) {
    rows[k] = comparison.playerTiers[k].map((d) => ({
      name: d.item.name,
      imageUrl: d.item.imageUrl,
      scoreBadge: `CRWD:${d.crowdTier}`,
      highlight: d.delta !== null && Math.abs(d.delta) >= 1.8 ? 'hot' : null,
    }));
  }

  const callouts: PosterInput['callouts'] = [
    {
      tag: 'CROWD VERDICT',
      headline: `${comparison.agreementLabel} (${comparison.contrarianScore}/100)`,
      detail: `${comparison.exactTierMatchPct}% exact match vs global Tier Brawl crowd averages.`,
    },
  ];
  if (comparison.wildestTake) {
    callouts.push({
      tag: 'BIGGEST CROWD DEFIANCE',
      headline: comparison.wildestTake.itemName,
      detail: `You chose ${comparison.wildestTake.playerTier}-Tier vs Global Crowd ${comparison.wildestTake.crowdTier}-Tier (${comparison.wildestTake.crowdMean.toFixed(2)}).`,
    });
  }

  return {
    mode: 'solo',
    title: `${comparison.packTitle} — Solo Verdict`,
    subtitle: `${comparison.placedCount}/${comparison.totalItems} Ranked vs. Global Crowd`,
    badgeText: 'SOLO VS. GLOBAL CROWD',
    codeOrSlug: comparison.packId,
    tiers: DEFAULT_TIER_CONFIGS,
    rows,
    callouts,
    footerRight: `TIER BRAWL // SOLO/${comparison.packId.toUpperCase()}`,
  };
}

export async function renderPosterCanvas(
  input: PosterInput
): Promise<{ canvas: HTMLCanvasElement; blob: Blob; dataUrl: string }> {
  // Ensure loaded webfonts (Barlow Condensed / Plus Jakarta Sans / JetBrains Mono) are ready
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready.catch(() => {});
  }

  const width = 1200;
  const padX = 48;
  const boardWidth = width - padX * 2;
  const labelW = 104;
  const tilesAreaW = boardWidth - labelW - 24;
  const tileW = 148;
  const tileH = 74;
  const tileGap = 10;
  const colsPerRow = Math.max(1, Math.floor((tilesAreaW + tileGap) / (tileW + tileGap)));

  // Preload thumbnails safely (tolerating CORS-blocked external images gracefully)
  const uniqueUrls = new Set<string>();
  for (const k of TIER_KEYS) {
    for (const item of input.rows[k]) {
      if (item.imageUrl) uniqueUrls.add(item.imageUrl);
    }
  }
  const imageMap = new Map<string, HTMLImageElement>();
  await Promise.all(
    Array.from(uniqueUrls).map(async (url) => {
      const img = await loadCanvasImage(url);
      if (img) imageMap.set(url, img);
    })
  );

  // Measure dynamic row heights
  const rowHeights: Record<TierKey, number> = { S: 92, A: 92, B: 92, C: 92, D: 92, F: 92 };
  let totalBoardHeight = 0;
  for (const k of TIER_KEYS) {
    const count = input.rows[k].length;
    const lines = Math.max(1, Math.ceil(count / colsPerRow));
    const h = Math.max(92, lines * tileH + (lines - 1) * tileGap + 20);
    rowHeights[k] = h;
    totalBoardHeight += h + 10;
  }

  const headerHeight = 166;
  const calloutRows = Math.ceil(input.callouts.length / 2);
  const calloutsHeight = calloutRows > 0 ? calloutRows * 102 + 28 : 0;
  const footerHeight = 64;
  const height = headerHeight + totalBoardHeight + calloutsHeight + footerHeight + 36;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Background obsidian studio
  ctx.fillStyle = '#090B10';
  ctx.fillRect(0, 0, width, height);

  // Subtle top studio stripe
  ctx.fillStyle = '#D9FF3F';
  ctx.fillRect(0, 0, width, 6);

  // Outer broadcast frame
  roundRect(ctx, 20, 22, width - 40, height - 42, 14);
  ctx.fillStyle = '#0D1119';
  ctx.fill();
  ctx.strokeStyle = '#252E42';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Header Badge
  const badgeColor = input.mode === 'consensus' ? '#D9FF3F' : '#FF3B5C';
  const badgeFg = input.mode === 'consensus' ? '#090B10' : '#FFFFFF';
  ctx.font = '700 16px "JetBrains Mono", monospace';
  const badgeW = Math.min(340, ctx.measureText(input.badgeText).width + 32);
  roundRect(ctx, padX, 46, badgeW, 32, 4);
  ctx.fillStyle = badgeColor;
  ctx.fill();
  ctx.fillStyle = badgeFg;
  ctx.fillText(input.badgeText, padX + 16, 67);

  // Right watermark tag
  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '700 16px "JetBrains Mono", monospace';
  ctx.fillText(input.footerRight, width - padX, 68);
  ctx.textAlign = 'left';

  // Main Title
  ctx.fillStyle = '#F8FAFC';
  ctx.font = '900 44px "Barlow Condensed", "Arial Narrow", sans-serif';
  ctx.fillText(fitText(ctx, input.title.toUpperCase(), boardWidth), padX, 122);

  // Subtitle
  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(fitText(ctx, input.subtitle, boardWidth), padX, 152);

  // Draw Tier Rows
  let curY = headerHeight + 10;
  for (const cfg of input.tiers) {
    const k = cfg.key;
    const h = rowHeights[k];
    const items = input.rows[k];

    // Row container
    roundRect(ctx, padX, curY, boardWidth, h, 8);
    ctx.fillStyle = '#111622';
    ctx.fill();
    ctx.strokeStyle = '#242E42';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Tier stamp block
    roundRect(ctx, padX, curY, labelW, h, 8);
    ctx.fillStyle = cfg.color;
    ctx.fill();

    ctx.fillStyle = cfg.textColor;
    ctx.textAlign = 'center';
    ctx.font = '900 38px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.fillText(fitText(ctx, cfg.label.toUpperCase(), labelW - 14), padX + labelW / 2, curY + h / 2 + 6);
    if (cfg.subtitle) {
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.globalAlpha = 0.85;
      ctx.fillText(fitText(ctx, cfg.subtitle.toUpperCase(), labelW - 12), padX + labelW / 2, curY + h / 2 + 24);
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';

    if (items.length === 0) {
      ctx.fillStyle = '#475569';
      ctx.font = '600 16px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText('— Empty Tier —', padX + labelW + 20, curY + h / 2 + 6);
    } else {
      items.forEach((item, idx) => {
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const tx = padX + labelW + 14 + col * (tileW + tileGap);
        const ty = curY + 10 + row * (tileH + tileGap);

        roundRect(ctx, tx, ty, tileW, tileH, 6);
        ctx.fillStyle = '#192030';
        ctx.fill();
        ctx.strokeStyle =
          item.highlight === 'hot'
            ? '#FF3B5C'
            : item.highlight === 'lock'
              ? '#D9FF3F'
              : '#2D384F';
        ctx.lineWidth = item.highlight ? 2 : 1;
        ctx.stroke();

        // Thumbnail or monogram square on left of tile
        const thumbSize = 46;
        const thumbX = tx + 8;
        const thumbY = ty + 14;
        const loaded = item.imageUrl ? imageMap.get(item.imageUrl) : undefined;

        ctx.save();
        roundRect(ctx, thumbX, thumbY, thumbSize, thumbSize, 5);
        ctx.clip();
        if (loaded) {
          const scale = Math.max(thumbSize / loaded.width, thumbSize / loaded.height);
          const dw = loaded.width * scale;
          const dh = loaded.height * scale;
          ctx.drawImage(loaded, thumbX + (thumbSize - dw) / 2, thumbY + (thumbSize - dh) / 2, dw, dh);
        } else {
          ctx.fillStyle = '#253048';
          ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
          ctx.fillStyle = '#CBD5E1';
          ctx.textAlign = 'center';
          ctx.font = '800 17px "Barlow Condensed", sans-serif';
          ctx.fillText(getInitials(item.name), thumbX + thumbSize / 2, thumbY + 29);
          ctx.textAlign = 'left';
        }
        ctx.restore();

        // Item label + optional score chip
        const textX = thumbX + thumbSize + 8;
        const maxTextW = tileW - (thumbSize + 22);
        ctx.fillStyle = '#F8FAFC';
        ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
        const words = item.name.split(' ');
        let line1 = '';
        let line2 = '';
        for (const w of words) {
          const next = line1 ? `${line1} ${w}` : w;
          if (ctx.measureText(next).width <= maxTextW) {
            line1 = next;
          } else if (!line1) {
            line1 = fitText(ctx, w, maxTextW);
          } else {
            line2 = line2 ? `${line2} ${w}` : w;
          }
        }
        if (line2) line2 = fitText(ctx, line2, maxTextW);

        ctx.fillText(line1, textX, ty + 28);
        if (line2) {
          ctx.fillStyle = '#CBD5E1';
          ctx.fillText(line2, textX, ty + 45);
        }

        if (item.scoreBadge) {
          ctx.fillStyle = item.highlight === 'hot' ? '#FF3B5C' : '#D9FF3F';
          ctx.font = '700 11px "JetBrains Mono", monospace';
          ctx.fillText(item.scoreBadge, textX, ty + 64);
        }
      });
    }

    curY += h + 10;
  }

  // Superlatives / Callout Strip
  if (input.callouts.length > 0) {
    curY += 12;
    const cardW = (boardWidth - 16) / 2;
    const cardH = 88;
    input.callouts.forEach((c, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = padX + col * (cardW + 16);
      const cy = curY + row * (cardH + 14);

      roundRect(ctx, cx, cy, cardW, cardH, 8);
      ctx.fillStyle = '#141926';
      ctx.fill();
      ctx.strokeStyle = col === 0 && row === 0 ? '#FF3B5C' : '#2A344B';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#D9FF3F';
      ctx.font = '700 12px "JetBrains Mono", monospace';
      ctx.fillText(fitText(ctx, c.tag, cardW - 28), cx + 16, cy + 24);

      ctx.fillStyle = '#F8FAFC';
      ctx.font = '800 22px "Barlow Condensed", sans-serif';
      ctx.fillText(fitText(ctx, c.headline.toUpperCase(), cardW - 28), cx + 16, cy + 50);

      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 13px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(fitText(ctx, c.detail, cardW - 28), cx + 16, cy + 72);
    });
    curY += calloutRows * (cardH + 14);
  }

  // Footer Bar
  const footY = height - 42;
  ctx.fillStyle = '#64748B';
  ctx.font = '700 14px "JetBrains Mono", monospace';
  ctx.fillText('LOCK YOUR TIERS IN SECRET. EXPOSE THE WORST TAKES.', padX, footY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#D9FF3F';
  ctx.fillText(window.location.host || 'tierbrawl.com', width - padX, footY);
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
  };
}

/**
 * Client-side 112x112 WebP (with JPEG fallback) crop/compressor strictly under 16 KB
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

    const size = 112;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    // Center square crop
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    const qualities = [0.82, 0.72, 0.6, 0.48, 0.36];
    for (const mime of ['image/webp', 'image/jpeg'] as const) {
      for (const q of qualities) {
        const uri = canvas.toDataURL(mime, q);
        if (!uri.startsWith(`data:${mime};base64,`)) continue;
        const b64 = uri.slice(uri.indexOf(',') + 1);
        const approxBytes = Math.floor((b64.length * 3) / 4);
        if (approxBytes <= MAX_INLINE_IMAGE_BYTES) {
          return uri;
        }
      }
    }

    throw new Error('Could not compress image under the 16 KB limit. Try a simpler image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
