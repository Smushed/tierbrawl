import type { PackItemSeed, StarterPack } from '../../../shared/types';

/**
 * Picks 4 recognizable contenders spanning top crowd favorites, a mid-pack debate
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
 * Picks 4 sample item names for Debate Starters, prioritizing search matches when active.
 */
export function getSuggestionPreviewItems(items: string[], query = '', maxVisible = 4): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, maxVisible);
  const matched = items.filter((name) => name.toLowerCase().includes(q));
  const rest = items.filter((name) => !name.toLowerCase().includes(q));
  return [...matched, ...rest].slice(0, maxVisible);
}
