import type {
  BallotPlacements,
  ImageFitMode,
  TierConfig,
  TimerPreset,
} from '../../../shared/types';

export interface StoredDraftItem {
  localId: string;
  id?: string;
  name: string;
  subtitle?: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
  hideLabel?: boolean;
}

export interface CreateRoomDraft {
  title: string;
  description: string;
  category: string;
  packId: string | null;
  clonedFromCode: string | null;
  timerSeconds: TimerPreset;
  startTimerImmediately: boolean;
  autoRevealWhenAllLocked: boolean;
  autoRevealMinPlayers: number;
  isPublic: boolean;
  tiers: TierConfig[];
  items: StoredDraftItem[];
  placements?: BallotPlacements;
  placementOrder?: string[];
  updatedAt: number;
}

const DB_NAME = 'tierbrawl_drafts';
const STORE_NAME = 'kv';
const CREATE_DRAFT_KEY = 'create_room_v1';
const CUSTOM_SOLO_KEY = 'custom_solo_v1';
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let memoryFallbackDrafts = new Map<string, unknown>();
let cachedDb: IDBDatabase | null = null;
let openingDbPromise: Promise<IDBDatabase | null> | null = null;

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (cachedDb) {
    return Promise.resolve(cachedDb);
  }
  if (openingDbPromise) {
    return openingDbPromise;
  }
  openingDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (cachedDb === db) cachedDb = null;
        };
        db.onclose = () => {
          if (cachedDb === db) cachedDb = null;
        };
        cachedDb = db;
        openingDbPromise = null;
        resolve(db);
      };
      req.onerror = () => {
        openingDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        openingDbPromise = null;
        resolve(null);
      };
    } catch {
      openingDbPromise = null;
      resolve(null);
    }
  });
  return openingDbPromise;
}

export function warmDraftDb(): void {
  void openDraftDb();
}

function runWriteTx(
  db: IDBDatabase,
  op: (store: IDBObjectStore) => void
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      op(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      if (cachedDb === db) cachedDb = null;
      resolve(false);
    }
  });
}

function idbPut(key: string, value: unknown): Promise<void> {
  memoryFallbackDrafts.set(key, value);
  if (cachedDb) {
    const db = cachedDb;
    // Start IDB readwrite transaction synchronously on the current tick so unmount/pagehide flushes commit
    return runWriteTx(db, (store) => {
      store.put(value, key);
    }).then(async (ok) => {
      if (ok) return;
      const freshDb = await openDraftDb();
      if (freshDb) {
        await runWriteTx(freshDb, (store) => {
          store.put(value, key);
        });
      }
    });
  }
  return openDraftDb().then(async (db) => {
    if (!db) return;
    await runWriteTx(db, (store) => {
      store.put(value, key);
    });
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDraftDb();
  if (!db) {
    return (memoryFallbackDrafts.get(key) as T | undefined) ?? null;
  }
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const result = (req.result as T | undefined) ?? null;
        if (result === null) {
          memoryFallbackDrafts.delete(key);
        } else {
          memoryFallbackDrafts.set(key, result);
        }
        resolve(result);
      };
      req.onerror = () => {
        resolve((memoryFallbackDrafts.get(key) as T | undefined) ?? null);
      };
    } catch {
      if (cachedDb === db) cachedDb = null;
      resolve((memoryFallbackDrafts.get(key) as T | undefined) ?? null);
    }
  });
}

function idbDelete(key: string): Promise<void> {
  memoryFallbackDrafts.delete(key);
  if (cachedDb) {
    const db = cachedDb;
    return runWriteTx(db, (store) => {
      store.delete(key);
    }).then(async (ok) => {
      if (ok) return;
      const freshDb = await openDraftDb();
      if (freshDb) {
        await runWriteTx(freshDb, (store) => {
          store.delete(key);
        });
      }
    });
  }
  return openDraftDb().then(async (db) => {
    if (!db) return;
    await runWriteTx(db, (store) => {
      store.delete(key);
    });
  });
}

export async function saveCreateDraft(draft: Omit<CreateRoomDraft, 'updatedAt'>): Promise<void> {
  await idbPut(CREATE_DRAFT_KEY, { ...draft, updatedAt: Date.now() } satisfies CreateRoomDraft);
}

export async function loadCreateDraft(): Promise<CreateRoomDraft | null> {
  const raw = await idbGet<CreateRoomDraft>(CREATE_DRAFT_KEY);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
  if (typeof raw.updatedAt === 'number' && Date.now() - raw.updatedAt > DRAFT_MAX_AGE_MS) {
    await idbDelete(CREATE_DRAFT_KEY);
    return null;
  }
  return raw;
}

export async function clearCreateDraft(): Promise<void> {
  await idbDelete(CREATE_DRAFT_KEY);
}

export interface CustomSoloBoardDraft {
  title: string;
  category: string;
  sourcePackId?: string | null;
  tiers: TierConfig[];
  items: StoredDraftItem[];
  updatedAt: number;
}

export async function saveCustomSoloBoard(
  board: Omit<CustomSoloBoardDraft, 'updatedAt'>
): Promise<void> {
  await idbPut(CUSTOM_SOLO_KEY, { ...board, updatedAt: Date.now() } satisfies CustomSoloBoardDraft);
}

export async function loadCustomSoloBoard(): Promise<CustomSoloBoardDraft | null> {
  const raw = await idbGet<CustomSoloBoardDraft>(CUSTOM_SOLO_KEY);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
  return raw;
}

// 24h localStorage cache for resolved Wikimedia URLs (prevents monogram flash on repeat loads)
const WIKI_IMG_CACHE_KEY = 'tb_wiki_img_cache_v2';
const WIKI_IMG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const WIKI_IMG_CACHE_MAX = 400;

interface WikiCacheEntry {
  url: string;
  ts: number;
}

export function getCachedWikiImages(names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof window === 'undefined') return out;
  try {
    const raw = window.localStorage.getItem(WIKI_IMG_CACHE_KEY);
    if (!raw) return out;
    const map = JSON.parse(raw) as Record<string, WikiCacheEntry>;
    const now = Date.now();
    for (const name of names) {
      const key = name.trim().toLowerCase();
      const hit = map[key];
      if (hit && typeof hit.url === 'string' && now - hit.ts < WIKI_IMG_CACHE_TTL_MS) {
        out[name] = hit.url;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return out;
}

export function saveCachedWikiImages(entries: Record<string, string | null>): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(WIKI_IMG_CACHE_KEY);
    const map: Record<string, WikiCacheEntry> = raw
      ? (JSON.parse(raw) as Record<string, WikiCacheEntry>)
      : {};
    const now = Date.now();
    let changed = false;
    for (const [name, url] of Object.entries(entries)) {
      if (!url) continue;
      map[name.trim().toLowerCase()] = { url, ts: now };
      changed = true;
    }
    if (!changed) return;
    const keys = Object.keys(map);
    if (keys.length > WIKI_IMG_CACHE_MAX) {
      keys
        .sort((a, b) => (map[a]?.ts ?? 0) - (map[b]?.ts ?? 0))
        .slice(0, keys.length - WIKI_IMG_CACHE_MAX)
        .forEach((k) => delete map[k]);
    }
    window.localStorage.setItem(WIKI_IMG_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
