import { validateItemImageUrl } from '../../shared/imageUrl.js';
import { STARTER_PACKS } from '../../shared/packs.js';
import type { CatalogSuggestion } from '../../shared/types.js';
import { LruCache } from './cache.js';

const WIKI_USER_AGENT = 'TierBrawl/1.0 (https://tierbrawl.com; smushedcode@gmail.com)';
const FREE_COMMONS_LICENSE_RE =
  /^(?:public domain|cc0|cc[- ]?by(?:[- ]?sa)?|pd[- ]|gfdl|mit|bsd|apache|gpl|lgpl|free art|fal|attribution|copyrighted free use)/i;
const BLOCKED_COMMONS_LICENSE_RE = /non-free|fair use|all rights reserved|unknown|restricted/i;

function stripHtmlTags(raw: unknown): string {
  return String(raw ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFreeCommonsMetadata(extmetadata?: Record<string, { value?: string }>): boolean {
  if (!extmetadata) return false;
  const licenseShort = stripHtmlTags(extmetadata.LicenseShortName?.value);
  const usageTerms = stripHtmlTags(extmetadata.UsageTerms?.value);
  const nonFree = String(extmetadata.NonFree?.value ?? '').toLowerCase() === 'true';
  if (
    nonFree ||
    BLOCKED_COMMONS_LICENSE_RE.test(licenseShort) ||
    BLOCKED_COMMONS_LICENSE_RE.test(usageTerms)
  ) {
    return false;
  }
  return FREE_COMMONS_LICENSE_RE.test(licenseShort);
}

interface LocalIndexEntry {
  name: string;
  lower: string;
  subtitle: string;
  wikiTitle: string;
  wikiLower: string;
  staticImageUrl?: string;
}

const LOCAL_INDEX: LocalIndexEntry[] = [];
const seenLocal = new Set<string>();

for (const pack of STARTER_PACKS) {
  for (const item of pack.items) {
    const key = item.name.toLowerCase();
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    const wikiTitle = item.wikiTitle ?? item.name;
    LOCAL_INDEX.push({
      name: item.name,
      lower: key,
      subtitle: item.subtitle ? `${pack.shortTitle} • ${item.subtitle}` : pack.shortTitle,
      wikiTitle,
      wikiLower: wikiTitle.toLowerCase(),
      staticImageUrl: item.imageUrl,
    });
  }
}

const imageCache = new LruCache<string, string | null>(800, 12 * 60 * 60 * 1000);
const suggestCache = new LruCache<string, CatalogSuggestion[]>(500, 30 * 60 * 1000);
const imageSearchCache = new LruCache<string, Array<{ title: string; url: string }>>(
  300,
  30 * 60 * 1000
);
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

async function fetchJsonWithTimeout(url: string, timeoutMs = 4_500): Promise<unknown> {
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
      const cachedImg =
        entry.staticImageUrl ?? imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
      startsWith.push({
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: cachedImg ?? undefined,
        source: 'pack',
      });
    } else if (entry.lower.includes(q)) {
      const cachedImg =
        entry.staticImageUrl ?? imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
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
        pageid?: number;
        missing?: string;
        title?: string;
        description?: string;
        thumbnail?: { source?: string };
        images?: Array<{ title?: string }>;
        imageinfo?: Array<{
          thumburl?: string;
          url?: string;
          mime?: string;
          extmetadata?: Record<string, { value?: string }>;
        }>;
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
      pilicense: 'free',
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
    const localWikiTitleToItem = new Map<string, CatalogSuggestion>();
    for (const l of local) {
      const idxHit = LOCAL_INDEX.find((e) => e.lower === l.name.toLowerCase());
      if (idxHit) {
        localWikiTitleToItem.set(idxHit.wikiLower, l);
      }
    }

    if (data?.query?.pages) {
      for (const page of Object.values(data.query.pages)) {
        const title = page.title?.trim();
        if (!title) continue;
        const img = cleanWikiImageUrl(page.thumbnail?.source);
        if (img) {
          imageCache.set(normalizeLookupKey(title), img);
        }
        const lower = title.toLowerCase();
        const wikiMatch = localWikiTitleToItem.get(lower);
        if (seen.has(lower) || wikiMatch) {
          const match = wikiMatch ?? local.find((l) => l.name.toLowerCase() === lower);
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

const EXCLUDED_WIKI_FILE_RE =
  /commons-logo|creative[_\s]commons|wikiquote|wikipedia|wiktionary|wikibooks|wikinews|wikisource|wikiversity|wikivoyage|wikidata|flag[_\s]of|symbol[_\s]|ambox|nuvola|crystal[_\s]|question[_\s]book|noun-|wpvg|portal|disambig|stub|folder|edit-clear|padlock|semi-protection|merge-arrows|lock-green|oojs|speaker_icon|sound-icon|blue_pencil|red_pencil|star_full|star_empty/i;

function scoreCandidateWikiFile(fileTitle: string, pageTitle: string): number {
  if (EXCLUDED_WIKI_FILE_RE.test(fileTitle)) return -1;
  if (!/\.(png|jpg|jpeg|webp|svg)$/i.test(fileTitle)) return -1;

  const f = fileTitle.toLowerCase();
  const tokens = pageTitle
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  let score = 0;
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (f.includes(tok)) {
      matchedTokens += 1;
      score += 12;
    }
  }
  if (matchedTokens === 0) return -1;

  if (/series[\s_-]?logo|official[\s_-]?logo|wordmark/i.test(f)) score += 30;
  else if (/logo/i.test(f)) score += 24;
  else if (/emblem|icon|crest/i.test(f)) score += 16;
  else if (/boxart|box[\s_-]?art|cover|poster/i.test(f)) score += 18;
  else if (/gameplay|screenshot|controller|console/i.test(f)) score += 4;

  // Prefer raster PNG/JPG slightly over SVG unless SVG is clearly the main logo
  if (/\.(png|webp)$/i.test(f)) score += 4;
  if (/\.svg$/i.test(f) && /logo|emblem/i.test(f)) score += 5;

  return score;
}

/**
 * Secondary fallback for Wikipedia articles whose infobox logo/emblem fails MediaWiki's
 * strict prop=pageimages heuristics (common on Nintendo / gaming / franchise pages).
 */
async function resolveWikiFallbackLogoImages(
  missingPageTitles: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (missingPageTitles.length === 0) return out;

  const imgParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    titles: missingPageTitles.join('|'),
    prop: 'images',
    imlimit: 'max',
    redirects: '1',
  });

  const imgData = (await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?${imgParams.toString()}`,
    4_500
  )) as MediaWikiQueryResponse | null;

  if (!imgData?.query?.pages) return out;

  const pageToBestFile = new Map<string, string>();
  const uniqueFiles = new Set<string>();

  for (const page of Object.values(imgData.query.pages)) {
    const pTitle = page.title;
    if (!pTitle || !page.images || page.images.length === 0) continue;

    let bestFile: string | null = null;
    let bestScore = -1;
    for (const imgEntry of page.images) {
      const fTitle = imgEntry.title;
      if (!fTitle) continue;
      const sc = scoreCandidateWikiFile(fTitle, pTitle);
      if (sc > bestScore) {
        bestScore = sc;
        bestFile = fTitle;
      }
    }

    if (bestFile && bestScore >= 16) {
      pageToBestFile.set(pTitle, bestFile);
      uniqueFiles.add(bestFile);
    }
  }

  if (uniqueFiles.size === 0) return out;

  const infoParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    titles: Array.from(uniqueFiles).join('|'),
    prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: '240',
  });

  // Strictly verify against Wikimedia Commons free-license metadata (zero fair-use leaks)
  const infoData = (await fetchJsonWithTimeout(
    `https://commons.wikimedia.org/w/api.php?${infoParams.toString()}`,
    4_500
  )) as MediaWikiQueryResponse | null;

  if (!infoData?.query?.pages) return out;

  const fileUrlMap = new Map<string, string>();
  for (const page of Object.values(infoData.query.pages)) {
    const fTitle = page.title;
    const info = page.imageinfo?.[0];
    if (!fTitle || page.missing !== undefined || !info) continue;
    if (!isFreeCommonsMetadata(info.extmetadata)) continue;
    // Prefer rasterized thumburl (especially for File:*.svg so browsers & canvas receive crisp PNG!)
    const candidate = cleanWikiImageUrl(info.thumburl) ?? cleanWikiImageUrl(info.url);
    if (candidate) {
      fileUrlMap.set(fTitle, candidate);
    }
  }

  for (const [pTitle, fTitle] of pageToBestFile.entries()) {
    const url = fileUrlMap.get(fTitle);
    if (url) out.set(pTitle, url);
  }

  return out;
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
    pilicense: 'free',
    piprop: 'thumbnail',
    pithumbsize: '240',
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
  const existingWithoutThumb: string[] = [];
  for (const page of Object.values(data.query.pages)) {
    const title = page.title;
    const img = cleanWikiImageUrl(page.thumbnail?.source);
    if (title && img) {
      pageImgByTitle.set(title, img);
    } else if (title && page.missing === undefined && page.pageid && page.pageid > 0) {
      existingWithoutThumb.push(title);
    }
  }

  // Fallback for valid Wikipedia pages that lacked prop=pageimages (e.g. Nintendo franchise logos)
  if (existingWithoutThumb.length > 0) {
    const fallbackUrls = await resolveWikiFallbackLogoImages(existingWithoutThumb.slice(0, 18));
    for (const [title, url] of fallbackUrls.entries()) {
      pageImgByTitle.set(title, url);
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

  for (const raw of rawQueries.slice(0, 40)) {
    const orig = raw.trim();
    if (!orig) continue;
    const lower = normalizeLookupKey(orig);
    const localHit = LOCAL_INDEX.find((e) => e.lower === lower);
    if (localHit?.staticImageUrl) {
      out[orig] = localHit.staticImageUrl;
      continue;
    }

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

  // Deduplicate by cacheKey and dispatch 18-item MediaWiki chunks in parallel!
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
  const chunks: Array<typeof entriesArr> = [];
  for (let i = 0; i < entriesArr.length; i += chunkSize) {
    chunks.push(entriesArr.slice(i, i + chunkSize));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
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
    })
  );

  return out;
}

/**
 * Lightweight visual thumbnail search (Wikipedia + Wikimedia Commons) for the Photo Picker modal.
 */
export async function searchCatalogImages(
  rawQuery: string
): Promise<Array<{ title: string; url: string }>> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const key = normalizeLookupKey(q);
  const cached = imageSearchCache.get(key);
  if (cached) return cached;

  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
    return [];
  }

  const results: Array<{ title: string; url: string }> = [];
  const seenUrls = new Set<string>();

  const wikiParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrsearch: q,
    gsrlimit: '10',
    prop: 'pageimages',
    pilicense: 'free',
    piprop: 'thumbnail',
    pithumbsize: '240',
  });

  const commonsParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrsearch: `${q} logo OR photo OR icon`,
    gsrnamespace: '6',
    gsrlimit: '10',
    prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: '240',
  });

  const [wikiData, commonsData] = (await Promise.all([
    fetchJsonWithTimeout(`https://en.wikipedia.org/w/api.php?${wikiParams.toString()}`, 3_800),
    fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${commonsParams.toString()}`, 3_800),
  ])) as [MediaWikiQueryResponse | null, MediaWikiQueryResponse | null];

  if (wikiData?.query?.pages) {
    for (const page of Object.values(wikiData.query.pages)) {
      const url = cleanWikiImageUrl(page.thumbnail?.source);
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        results.push({ title: page.title ?? q, url });
      }
    }
  }

  if (commonsData?.query?.pages) {
    for (const page of Object.values(commonsData.query.pages)) {
      const title = page.title ?? '';
      if (EXCLUDED_WIKI_FILE_RE.test(title)) continue;
      const info = page.imageinfo?.[0];
      if (!info || !isFreeCommonsMetadata(info.extmetadata)) continue;
      const url = cleanWikiImageUrl(info.thumburl) ?? cleanWikiImageUrl(info.url);
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        results.push({
          title: title.replace(/^File:/i, '').replace(/\.[^.]+$/, '').replace(/_/g, ' '),
          url,
        });
      }
    }
  }

  const trimmedResults = results.slice(0, 12);
  imageSearchCache.set(key, trimmedResults);
  return trimmedResults;
}
