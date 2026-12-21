import { getStarterPack } from '../../../shared/packs';
import type { PackItemSeed, StarterPack, SuggestionCategory } from '../../../shared/types';

export const CATEGORY_COVER_ART: Record<
  SuggestionCategory,
  { url: string; fit: 'cover' | 'contain' }
> = {
  Sports: { url: '/art/packs/nba-legends/lebron-james.webp', fit: 'cover' },
  'Food & Drink': { url: '/art/packs/breakfast-foods/belgian-waffles.webp', fit: 'cover' },
  'Movies & TV': { url: '/art/packs/sitcom-characters/michael-scott.webp', fit: 'cover' },
  'Gaming & Music': { url: '/art/packs/music-icons-2000s-2020s/daft-punk.webp', fit: 'cover' },
  'Group Chat Chaos': {
    url: '/art/packs/excuses-for-being-late/traffic-was-insane.webp',
    fit: 'cover',
  },
  'Tech & Work': { url: '/art/packs/everyday-luxuries/second-monitor.webp', fit: 'cover' },
};

export function isEditorialPack(packId: string | null | undefined): boolean {
  if (!packId) return false;
  return getStarterPack(packId)?.artStyle === 'editorial';
}

/**
 * Picks recognizable contenders spanning top crowd favorites, a mid-pack debate
 * spark, and a low-seeded wildcard. When a search query is active on /packs,
 * matching items float to the front so users immediately see why a pack matched.
 */
export function getPackHintItems(
  pack: StarterPack,
  query = '',
  maxVisible = 4
): { visible: PackItemSeed[]; remainingCount: number } {
  const sorted = [...pack.items].sort((a, b) => b.seedMean - a.seedMean);
  const picks: PackItemSeed[] = [];

  const addUnique = (item?: PackItemSeed) => {
    if (!item || picks.some((p) => p.id === item.id)) return;
    picks.push(item);
  };

  const q = query.trim().toLowerCase();
  if (q) {
    for (const item of sorted) {
      if (item.name.toLowerCase().includes(q)) addUnique(item);
      if (picks.length >= maxVisible) break;
    }
  }

  // 1. Crowd #1 favorite
  addUnique(sorted[0]);

  // 2. Crowd #2 favorite (avoid near-duplicate leading keyword like Pepperoni / Cup-and-Char Pepperoni)
  const leadingKeyword =
    sorted[0]?.name
      .toLowerCase()
      .replace(/^(the|a|an)\s+/i, '')
      .split(/\s+/)[0] ?? '';
  const second =
    sorted
      .slice(1)
      .find(
        (it) =>
          leadingKeyword.length < 3 ||
          !it.name.toLowerCase().includes(leadingKeyword)
      ) ?? sorted[1];
  addUnique(second);

  // 3. Mid-pack debate spark
  addUnique(sorted[Math.min(6, Math.floor(sorted.length * 0.25))]);

  // 4. Low-seeded / polarizing anchor
  const bottomCandidates = sorted.slice(-3).reverse();
  const anchor = bottomCandidates.find((it) => it.name.length <= 24) ?? sorted[sorted.length - 1];
  addUnique(anchor);

  const visible = picks.slice(0, maxVisible);
  return {
    visible,
    remainingCount: Math.max(0, pack.items.length - visible.length),
  };
}

/**
 * Selects up to 4 imaged contenders for a pack's 4-tile mosaic banner, backfilling
 * from the pack's remaining imaged items so the 4-column banner never leaves blank cells.
 */
export function getPackMosaicItems(
  pack: StarterPack,
  hintItems: readonly PackItemSeed[]
): PackItemSeed[] {
  const chosen: PackItemSeed[] = [];
  const seen = new Set<string>();

  for (const item of hintItems) {
    if (item.imageUrl && !seen.has(item.id)) {
      seen.add(item.id);
      chosen.push(item);
      if (chosen.length >= 4) return chosen;
    }
  }

  for (const item of pack.items) {
    if (item.imageUrl && !seen.has(item.id)) {
      seen.add(item.id);
      chosen.push(item);
      if (chosen.length >= 4) return chosen;
    }
  }

  return chosen;
}

const HOME_FLAGSHIP_ORDER: Array<{
  category: SuggestionCategory;
  preferredIds: string[];
}> = [
  { category: 'Food & Drink', preferredIds: ['fast-food-chains', 'elite-snacks', 'breakfast-foods'] },
  { category: 'Sports', preferredIds: ['nba-legends', 'nfl-all-time-icons', 'nfl-qbs-now'] },
  { category: 'Gaming & Music', preferredIds: ['music-icons-2000s-2020s', 'road-trip-anthems'] },
  { category: 'Movies & TV', preferredIds: ['sitcom-characters', 'all-time-movies'] },
  { category: 'Group Chat Chaos', preferredIds: ['everyday-luxuries', 'excuses-for-being-late', 'worst-inconveniences'] },
  { category: 'Tech & Work', preferredIds: ['programming-languages', 'product-roadmap-triage'] },
];

/**
 * Picks 6 balanced cross-category flagship packs for the Homepage `All` view,
 * skipping today's Daily Debate spotlight and promoting that category's runner-up.
 */
export function getFeaturedHomePacks(
  packs: readonly StarterPack[],
  spotlightPackId: string
): StarterPack[] {
  const byId = new Map(packs.map((p) => [p.id, p]));
  const picked: StarterPack[] = [];
  const used = new Set<string>([spotlightPackId]);

  for (const slot of HOME_FLAGSHIP_ORDER) {
    let match: StarterPack | undefined;
    for (const id of slot.preferredIds) {
      const candidate = byId.get(id);
      if (candidate && !used.has(candidate.id)) {
        match = candidate;
        break;
      }
    }
    if (!match) {
      match = packs.find((p) => p.category === slot.category && !used.has(p.id));
    }
    if (match) {
      used.add(match.id);
      picked.push(match);
    }
  }

  if (picked.length < 6) {
    for (const p of packs) {
      if (!used.has(p.id)) {
        used.add(p.id);
        picked.push(p);
        if (picked.length >= 6) break;
      }
    }
  }

  return picked;
}

/**
 * Picks a random pack from the pool, avoiding `excludeId` when multiple packs exist.
 */
export function pickRandomPack(
  packs: readonly StarterPack[],
  excludeId?: string | null
): StarterPack | null {
  if (packs.length === 0) return null;
  const pool = excludeId && packs.length > 1 ? packs.filter((p) => p.id !== excludeId) : packs;
  const target = pool.length > 0 ? pool : packs;
  return target[Math.floor(Math.random() * target.length)] ?? null;
}
