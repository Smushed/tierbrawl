import {
  TIER_KEYS,
  type ConsensusReport,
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
    const items = room.consensus.tiers[cfg.key as TierKey];
    if (items.length === 0) continue;
    const names = items.slice(0, 6).map((e) => e.item.name).join(', ');
    const more = items.length > 6 ? ` (+${items.length - 6})` : '';
    lines.push(`**[${cfg.label}]** ${names}${more}`);
  }

  const hotTake = room.consensus.superlatives.find((s) => s.id === 'wildestHotTake');
  const hater = room.consensus.superlatives.find((s) => s.id === 'biggestHater');
  if (hotTake || hater) {
    lines.push('');
    if (hotTake) lines.push(`🔥 **Wildest Hot Take:** ${hotTake.subjectName} — ${hotTake.callout}`);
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
    const items = comparison.playerTiers[k];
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
