import { getStarterPack, STARTER_PACKS } from './packs.js';
import type { GroupSuggestion, StarterPack, SuggestionCategory } from './types.js';

export const SUGGESTION_CATEGORIES: SuggestionCategory[] = [
  'Sports',
  'Food & Drink',
  'Movies & TV',
  'Gaming & Music',
  'Group Chat Chaos',
  'Tech & Work',
];

const LEGACY_SUGGESTION_IDS: ReadonlySet<string> = new Set([
  'nfl-qbs-now',
  'mlb-ballparks',
  'sports-video-games',
  'all-time-sports-moments',
  'breakfast-foods',
  'ice-cream-flavors',
  'coffee-shop-orders',
  'regional-sandwiches',
  'pixar-movies',
  'mcu-films',
  'sitcom-characters',
  'movie-villains',
  'nintendo-franchises',
  'starter-pokemon',
  'road-trip-anthems',
  'excuses-for-being-late',
  'worst-inconveniences',
  'product-roadmap-triage',
]);

/**
 * Deprecated backwards-compatible projection of the 18 promoted packs for legacy
 * `/api/packs` consumers and deployment smoke checks. All 30 boards now live as
 * first-class Packs in `STARTER_PACKS`.
 */
export const GROUP_SUGGESTIONS: GroupSuggestion[] = STARTER_PACKS.filter((p) =>
  LEGACY_SUGGESTION_IDS.has(p.id)
).map((pack) => {
  const wikiTitles: Record<string, string> = {};
  for (const item of pack.items) {
    if (item.wikiTitle && item.wikiTitle !== item.name) {
      wikiTitles[item.name] = item.wikiTitle;
    }
  }
  return {
    id: pack.id,
    title: pack.title,
    category: pack.category,
    tagline: pack.tagline,
    timerSeconds: pack.defaultTimerSeconds ?? 180,
    items: pack.items.map((it) => it.name),
    ...(Object.keys(wikiTitles).length > 0 ? { wikiTitles } : {}),
  };
});

export interface DailySpotlight {
  dateKey: string;
  pack: StarterPack;
  promptHook: string;
}

const DAILY_HOOKS = [
  'Drop this link in the group chat. Someone is about to commit a federal offense in F-Tier.',
  "Today's heated debate. Lock your picks blind before anyone steals your S-Tier.",
  'Zero peeking. Lock your picks blind and expose who holds the most unhinged take in the squad.',
  'Play Solo vs. the Global Crowd right now, or launch a live multiplayer war room.',
];

// Keep Daily Debate spotlight on real Wikimedia Commons photo packs (excluding sitcom-characters
// so Movies & TV's homepage flagship slot always stays 100% real photos too).
const SPOTLIGHT_PACKS = STARTER_PACKS.filter(
  (p) => p.artStyle !== 'editorial' && p.id !== 'sitcom-characters'
);

export function getDailySpotlight(now = new Date()): DailySpotlight {
  const dateKey = now.toISOString().slice(0, 10); // UTC YYYY-MM-DD
  let hash = 2166136261;
  for (let i = 0; i < dateKey.length; i += 1) {
    hash ^= dateKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const pool = SPOTLIGHT_PACKS.length > 0 ? SPOTLIGHT_PACKS : STARTER_PACKS;
  const index = Math.abs(hash) % pool.length;
  const hookIndex = Math.abs(hash >> 4) % DAILY_HOOKS.length;
  return {
    dateKey,
    pack: pool[index]!,
    promptHook: DAILY_HOOKS[hookIndex]!,
  };
}

export function getSuggestionById(id: string): GroupSuggestion | undefined {
  const pack = getStarterPack(id);
  if (!pack) return undefined;
  return GROUP_SUGGESTIONS.find((s) => s.id === pack.id);
}
