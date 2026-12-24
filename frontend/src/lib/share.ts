import { getStarterPack } from '../../../shared/packs';
import {
  PASS_TIER_KEY,
  TIER_KEYS,
  type ConsensusReport,
  type PlacementValue,
  type SoloCrowdComparison,
  type TierConfig,
  type TierKey,
} from '../../../shared/types';

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  const prev = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    prev?.focus({ preventScroll: true });
  }
}

export async function copyPngBlobToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function downloadPngBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function canNativeShareFiles(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  );
}

export async function sharePosterNative(
  blob: Blob,
  filename: string,
  title: string,
  text: string,
  url: string
): Promise<boolean> {
  if (typeof navigator.share !== 'function') return false;
  try {
    const file = new File([blob], filename, { type: 'image/png' });
    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      await navigator.share({ title, text, url, files: [file] });
      return true;
    }
    await navigator.share({ title, text, url });
    return true;
  } catch {
    return false;
  }
}

export function stripDiscordMarkdown(text: string): string {
  return text.replace(/\*\*/g, '');
}

const CHALLENGE_ENCODE_MAP: Record<PlacementValue, string> = {
  SP: '+',
  S: 'S',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  F: 'F',
  [PASS_TIER_KEY]: 'P',
};

const CHALLENGE_DECODE_MAP: Record<string, PlacementValue> = {
  '+': 'SP',
  S: 'S',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  F: 'F',
  P: PASS_TIER_KEY,
};

export function encodeSoloChallenge(
  packSlug: string,
  placements: Record<string, PlacementValue>,
  challengerName?: string
): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://tierbrawl.com';
  const pack = getStarterPack(packSlug);
  const resolvedSlug = pack?.slug ?? packSlug;
  const baseUrl = `${origin}/solo/${encodeURIComponent(resolvedSlug)}`;
  if (!pack) return baseUrl;

  const chars = pack.items.map((item) => {
    const val = placements[item.id];
    return val && val in CHALLENGE_ENCODE_MAP ? CHALLENGE_ENCODE_MAP[val] : '-';
  });
  const compact = chars.join('').replace(/-+$/, '');
  if (!compact) return baseUrl;

  const params = new URLSearchParams();
  params.set('b', compact);
  const cleanName = challengerName?.trim().slice(0, 32);
  if (cleanName) {
    params.set('by', cleanName);
  }
  return `${baseUrl}?${params.toString()}`;
}

export function decodeSoloChallenge(
  search: string,
  validItemIds: string[]
): { challengerName: string; placements: Record<string, PlacementValue> } | null {
  if (!search || validItemIds.length === 0) return null;
  const query = search.includes('?') ? search.slice(search.indexOf('?')) : search;
  const params = new URLSearchParams(query);
  const rawBallot = (params.get('b') ?? '').trim().toUpperCase();
  if (!rawBallot) return null;

  const placements: Record<string, PlacementValue> = {};
  const limit = Math.min(rawBallot.length, validItemIds.length);
  for (let i = 0; i < limit; i += 1) {
    const ch = rawBallot[i]!;
    const decoded = CHALLENGE_DECODE_MAP[ch];
    if (decoded) {
      placements[validItemIds[i]!] = decoded;
    }
  }
  if (Object.keys(placements).length === 0) return null;

  const rawBy = (params.get('by') ?? '').trim().slice(0, 32);
  return {
    challengerName: rawBy || 'A Friend',
    placements,
  };
}

export function buildRoomDiscordSummary(
  room: {
    code: string;
    title: string;
    tiers: TierConfig[];
    consensus: ConsensusReport;
  },
  shareUrl: string
): string {
  const lines: string[] = [
    `🏆 **TIER BRAWL CONSENSUS: ${room.title.toUpperCase()}**`,
    `${room.consensus.activeBallotCount} blind ballots • ${room.consensus.averageAgreementPct}% room agreement`,
    '',
  ];

  for (const cfg of room.tiers) {
    const items = room.consensus.tiers[cfg.key as TierKey] ?? [];
    if (items.length === 0) continue;
    const names = items.slice(0, 6).map((e) => e.item.name).join(', ');
    const more = items.length > 6 ? ` (+${items.length - 6})` : '';
    lines.push(`**[${cfg.label}]** ${names}${more}`);
  }

  const hotTake = room.consensus.superlatives.find((s) => s.id === 'wildestHotTake');
  const hater = room.consensus.superlatives.find((s) => s.id === 'biggestHater');
  if (hotTake || hater) {
    lines.push('');
    if (hotTake) lines.push(`🔥 **Wildest Hot Take:** ${hotTake.subjectName} · ${hotTake.callout}`);
    if (hater) lines.push(`💀 **Biggest Hater:** ${hater.subjectName} (${hater.metricLabel})`);
  }

  lines.push('', `Vote on the best/most unhinged ballot or rematch: ${shareUrl}`);
  return lines.join('\n');
}

export function buildSoloDiscordSummary(
  comparison: SoloCrowdComparison,
  shareUrl: string
): string {
  const lines: string[] = [
    `🎯 **TIER BRAWL SOLO VERDICT: ${comparison.packTitle.toUpperCase()}**`,
    `Verdict: **${comparison.agreementLabel}** (Contrarian Index ${comparison.contrarianScore}/100 • ${comparison.exactTierMatchPct}% crowd match)`,
    '',
  ];
  for (const k of TIER_KEYS) {
    const items = comparison.playerTiers[k] ?? [];
    if (items.length === 0) continue;
    lines.push(`**[${k}]** ${items.slice(0, 5).map((i) => i.item.name).join(', ')}`);
  }
  if (comparison.wildestTake) {
    lines.push(
      '',
      `🔥 **Wildest Take vs Crowd:** Put "${comparison.wildestTake.itemName}" in ${comparison.wildestTake.playerTier}-Tier (Crowd avg: ${comparison.wildestTake.crowdTier}-Tier)`
    );
  }
  lines.push('', `Beat my ballot: ${shareUrl}`);
  return lines.join('\n');
}

export function buildSocialShareUrls(text: string, url: string) {
  const encodedText = encodeURIComponent(text);
  const encodedUrl = encodeURIComponent(url);
  return {
    x: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`,
    imessage: `sms:&body=${encodeURIComponent(`${text} ${url}`)}`,
    reddit: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodedText}`,
  };
}
