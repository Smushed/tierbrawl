import { validateItemImageUrl } from '../../shared/imageUrl.js';
import { STARTER_PACKS } from '../../shared/packs.js';
import { GROUP_SUGGESTIONS } from '../../shared/suggestions.js';
import type { CatalogSuggestion } from '../../shared/types.js';
import { LruCache } from './cache.js';

const WIKI_USER_AGENT = 'TIERLOCK/1.0 (https://tierlock-live.web.app; smushedcode@gmail.com)';

interface LocalIndexEntry {
  name: string;
  lower: string;
  subtitle: string;
  wikiTitle: string;
}

const LOCAL_INDEX: LocalIndexEntry[] = [];
const seenLocal = new Set<string>();

for (const pack of STARTER_PACKS) {
  for (const item of pack.items) {
    const key = item.name.toLowerCase();
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    LOCAL_INDEX.push({
      name: item.name,
      lower: key,
      subtitle: item.subtitle ? `${pack.shortTitle} • ${item.subtitle}` : pack.shortTitle,
      wikiTitle: item.wikiTitle ?? item.name,
    });
  }
}

for (const sug of GROUP_SUGGESTIONS) {
  for (const itemName of sug.items) {
    const key = itemName.toLowerCase();
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    LOCAL_INDEX.push({
      name: itemName,
      lower: key,
      subtitle: sug.category,
      wikiTitle: itemName,
    });
  }
}

const imageCache = new LruCache<string, string | null>(500, 12 * 60 * 60 * 1000);
const suggestCache = new LruCache<string, CatalogSuggestion[]>(500, 30 * 60 * 1000);
const inflightImages = new Map<string, Promise<string | null>>();
const inflightSuggest = new Map<string, Promise<CatalogSuggestion[]>>();

function normalizeLookupKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function cleanWikiImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const check = validateItemImageUrl(trimmed);
  return check.ok && !check.isInline ? trimmed : null;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function searchLocalCatalog(query: string, limit = 8): CatalogSuggestion[] {
  const q = normalizeLookupKey(query);
  if (!q) return [];

  const startsWith: CatalogSuggestion[] = [];
  const contains: CatalogSuggestion[] = [];

  for (const entry of LOCAL_INDEX) {
    if (entry.lower.startsWith(q)) {
      const cachedImg = imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
      startsWith.push({
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: cachedImg ?? undefined,
        source: 'pack',
      });
    } else if (entry.lower.includes(q)) {
      const cachedImg = imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
      contains.push({
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: cachedImg ?? undefined,
        source: 'pack',
      });
    }
    if (startsWith.length >= limit) break;
  }

  return [...startsWith, ...contains].slice(0, limit);
}

interface MediaWikiQueryResponse {
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    redirects?: Array<{ from: string; to: string }>;
    pages?: Record<
      string,
      {
        title?: string;
        description?: string;
        thumbnail?: { source?: string };
      }
    >;
  };
}

export async function suggestFromCatalogAndWiki(query: string): Promise<CatalogSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return searchLocalCatalog(trimmed, 8);

  const key = normalizeLookupKey(trimmed);
  const cached = suggestCache.get(key);
  if (cached) return cached;

  const existing = inflightSuggest.get(key);
  if (existing) return existing;

  const task = (async (): Promise<CatalogSuggestion[]> => {
    const local = searchLocalCatalog(trimmed, 6);

    // Skip outbound network during automated unit tests
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
      suggestCache.set(key, local);
      return local;
    }

    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      generator: 'prefixsearch',
      gpssearch: trimmed,
      gpslimit: '7',
      prop: 'pageimages|description',
      pilicense: 'any',
      piprop: 'thumbnail',
      pithumbsize: '160',
      redirects: '1',
    });

    const data = (await fetchJsonWithTimeout(
      `https://en.wikipedia.org/w/api.php?${params.toString()}`,
      3_500
    )) as MediaWikiQueryResponse | null;

    const wikiItems: CatalogSuggestion[] = [];
    const seen = new Set(local.map((l) => l.name.toLowerCase()));

    if (data?.query?.pages) {
      for (const page of Object.values(data.query.pages)) {
        const title = page.title?.trim();
        if (!title) continue;
        const img = cleanWikiImageUrl(page.thumbnail?.source);
        if (img) {
          imageCache.set(normalizeLookupKey(title), img);
        }
        const lower = title.toLowerCase();
        if (seen.has(lower)) {
          // Hydrate matching local entry thumbnail if missing
          const match = local.find((l) => l.name.toLowerCase() === lower);
          if (match && !match.imageUrl && img) {
            match.imageUrl = img;
          }
          continue;
        }
        seen.add(lower);
        wikiItems.push({
          name: title,
          subtitle: page.description?.trim().slice(0, 60) || 'Wikipedia',
          imageUrl: img ?? undefined,
          source: 'wikipedia',
        });
      }
    }

    const combined = [...local, ...wikiItems].slice(0, 10);
    suggestCache.set(key, combined);
    return combined;
  })();

  inflightSuggest.set(key, task);
  try {
    return await task;
  } finally {
    inflightSuggest.delete(key);
  }
}

async function resolveWikiBatchTitles(
  titles: string[]
): Promise<{ ok: boolean; map: Map<string, string | null> }> {
  const result = new Map<string, string | null>();
  if (titles.length === 0) return { ok: true, map: result };

  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
    for (const t of titles) result.set(t, null);
    return { ok: true, map: result };
  }

  const sanitizedPairs = titles.map((orig) => ({
    orig,
    safe: orig.replace(/\|/g, ' ').trim(),
  }));

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    titles: sanitizedPairs.map((p) => p.safe).join('|'),
    prop: 'pageimages',
    pilicense: 'any',
    piprop: 'thumbnail',
    pithumbsize: '200',
    redirects: '1',
  });

  const data = (await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?${params.toString()}`,
    4_500
  )) as MediaWikiQueryResponse | null;

  if (!data?.query?.pages) {
    for (const t of titles) result.set(t, null);
    return { ok: false, map: result };
  }

  const normMap = new Map<string, string>();
  for (const n of data.query.normalized ?? []) {
    normMap.set(n.from, n.to);
  }
  const redirectMap = new Map<string, string>();
  for (const r of data.query.redirects ?? []) {
    redirectMap.set(r.from, r.to);
  }

  const pageImgByTitle = new Map<string, string>();
  for (const page of Object.values(data.query.pages)) {
    const title = page.title;
    const img = cleanWikiImageUrl(page.thumbnail?.source);
    if (title && img) {
      pageImgByTitle.set(title, img);
    }
  }

  for (const { orig, safe } of sanitizedPairs) {
    let cur = normMap.get(safe) ?? safe;
    cur = redirectMap.get(cur) ?? cur;
    const img = pageImgByTitle.get(cur) ?? null;
    result.set(orig, img);
  }

  return { ok: true, map: result };
}

export async function resolveImagesBatch(
  rawQueries: string[]
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const toResolve: Array<{ orig: string; lookupTitle: string; cacheKey: string }> = [];

  for (const raw of rawQueries.slice(0, 36)) {
    const orig = raw.trim();
    if (!orig) continue;
    const lower = normalizeLookupKey(orig);
    const localHit = LOCAL_INDEX.find((e) => e.lower === lower);
    const lookupTitle = localHit?.wikiTitle ?? orig;
    const cacheKey = normalizeLookupKey(lookupTitle);

    const cached = imageCache.get(cacheKey);
    if (cached !== undefined) {
      out[orig] = cached;
      continue;
    }

    const inflight = inflightImages.get(cacheKey);
    if (inflight) {
      out[orig] = await inflight;
      continue;
    }

    toResolve.push({ orig, lookupTitle, cacheKey });
  }

  if (toResolve.length === 0) return out;

  // Deduplicate by cacheKey and process in chunks of 18 (MediaWiki sweet spot)
  const uniqueEntries = new Map<string, { lookupTitle: string; origs: string[] }>();
  for (const item of toResolve) {
    const existing = uniqueEntries.get(item.cacheKey);
    if (existing) {
      existing.origs.push(item.orig);
    } else {
      uniqueEntries.set(item.cacheKey, { lookupTitle: item.lookupTitle, origs: [item.orig] });
    }
  }

  const entriesArr = Array.from(uniqueEntries.entries());
  const chunkSize = 18;

  for (let i = 0; i < entriesArr.length; i += chunkSize) {
    const chunk = entriesArr.slice(i, i + chunkSize);
    const titles = chunk.map(([, v]) => v.lookupTitle);

    const batchPromise = resolveWikiBatchTitles(titles);
    for (const [cacheKey, info] of chunk) {
      inflightImages.set(
        cacheKey,
        batchPromise.then((res) => res.map.get(info.lookupTitle) ?? null)
      );
    }

    try {
      const resolved = await batchPromise;
      for (const [cacheKey, info] of chunk) {
        const img = resolved.map.get(info.lookupTitle) ?? null;
        if (img) {
          imageCache.set(cacheKey, img, 12 * 60 * 60 * 1000);
        } else if (resolved.ok) {
          // Only negatively cache confirmed non-matches briefly (10m); never poison cache on network outage
          imageCache.set(cacheKey, null, 10 * 60 * 1000);
        }
        for (const orig of info.origs) {
          out[orig] = img;
        }
      }
    } finally {
      for (const [cacheKey] of chunk) {
        inflightImages.delete(cacheKey);
      }
    }
  }

  return out;
}
