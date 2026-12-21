import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Shuffle, Trash2, Upload, X } from 'lucide-react';
import { matchCustomBoardToCatalog } from '../../../shared/consensus';
import {
  MAX_GUEST_ROOM_INLINE_IMAGES,
  MAX_ROOM_INLINE_IMAGES,
} from '../../../shared/imageUrl';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  TIER_COLOR_SWATCHES,
  TIMER_PRESETS,
  type BallotPlacements,
  type ImageFitMode,
  type StarterPack,
  type TierConfig,
  type TierItem,
  type TierKey,
  type TimerPreset,
} from '../../../shared/types';
import { ImageCropModal } from '../components/ImageCropModal';
import { ItemAutocomplete } from '../components/ItemAutocomplete';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { pickContrastInk } from '../lib/color';
import {
  clearCreateDraft,
  getCachedWikiImages,
  loadCreateDraft,
  loadCustomSoloBoard,
  saveCachedWikiImages,
  saveCreateDraft,
  saveCustomSoloBoard,
  warmDraftDb,
  type CreateRoomDraft,
  type StoredDraftItem,
} from '../lib/draftStore';
import {
  compressTileImageFile,
  isSupportedImageFile,
  smartTitleFromFilename,
} from '../lib/imageCompression';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';

type DraftItem = StoredDraftItem;

const PENDING_LAUNCH_KEY = 'tb_pending_launch';
const HOST_NAME_STORAGE_KEY = 'tb_host_name';
const CUSTOM_SOLO_PLACEMENTS_KEY = 'tb_custom_solo_placements_v1';

const QUICK_PICK_PACKS = [
  { id: 'fast-food-chains', label: 'Fast Food' },
  { id: 'all-time-movies', label: 'Movies' },
  { id: 'greatest-video-games', label: 'Video Games' },
  { id: 'breakfast-foods', label: 'Breakfast' },
] as const;

function readStoredHostName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(HOST_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredHostName(value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.localStorage.setItem(HOST_NAME_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(HOST_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

function formatTimerPreset(seconds: TimerPreset): string {
  if (seconds === 0) return 'Untimed';
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function areTiersModified(tiers: readonly TierConfig[] | undefined): boolean {
  if (!tiers || tiers.length !== DEFAULT_TIER_CONFIGS.length) return false;
  return tiers.some((t, idx) => {
    const def = DEFAULT_TIER_CONFIGS[idx];
    return (
      !def ||
      t.label !== def.label ||
      t.subtitle !== def.subtitle ||
      t.color.toUpperCase() !== def.color.toUpperCase()
    );
  });
}

function hasMeaningfulDraftContent(draft: {
  title: string;
  items: readonly StoredDraftItem[];
  tiers?: readonly TierConfig[];
}): boolean {
  return draft.items.length > 0 || draft.title.trim().length > 0 || areTiersModified(draft.tiers);
}

function isUnmodifiedPack(
  pack: StarterPack | undefined,
  items: readonly DraftItem[],
  tiersModified: boolean
): boolean {
  if (!pack || tiersModified || items.length !== pack.items.length) return false;
  return pack.items.every((seed, idx) => {
    const it = items[idx];
    return Boolean(it && it.id === seed.id && it.name.trim() === seed.name);
  });
}

function sanitizeDraftPlacements(
  draft: CreateRoomDraft
): { placements: BallotPlacements; placementOrder: string[] } {
  const validLocalIds = new Set(draft.items.map((it) => it.localId));
  const nextPlacements: BallotPlacements = {};
  if (draft.placements && typeof draft.placements === 'object') {
    for (const [k, v] of Object.entries(draft.placements)) {
      if (validLocalIds.has(k)) nextPlacements[k] = v;
    }
  }
  const nextOrder = Array.isArray(draft.placementOrder)
    ? draft.placementOrder.filter((id) => validLocalIds.has(id))
    : [];
  return { placements: nextPlacements, placementOrder: nextOrder };
}

export function CreateRoomPage() {
  const { isAuthenticated, openAuthModal } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [templateValue, setTemplateValue] = useState<string>('custom');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Custom');
  const [packId, setPackId] = useState<string | null>(null);
  const [sourcePackId, setSourcePackId] = useState<string | null>(null);
  const [clonedFromCode, setClonedFromCode] = useState<string | null>(null);
  const [guestHostName, setGuestHostName] = useState<string>(() => readStoredHostName());
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(180);
  const [startTimerImmediately, setStartTimerImmediately] = useState(false);
  const [autoRevealWhenAllLocked, setAutoRevealWhenAllLocked] = useState(false);
  const [autoRevealMinPlayers, setAutoRevealMinPlayers] = useState(2);
  const [isPublic, setIsPublic] = useState(false);
  const [tiers, setTiers] = useState<TierConfig[]>(() => structuredClone(DEFAULT_TIER_CONFIGS));
  const [items, setItems] = useState<DraftItem[]>([]);
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [autoPhotos, setAutoPhotos] = useState(true);
  const [draftReady, setDraftReady] = useState(false);
  const [hasUserEdited, setHasUserEdited] = useState(false);
  const [pendingDraftBanner, setPendingDraftBanner] = useState<CreateRoomDraft | null>(null);
  const [dismissingDraft, setDismissingDraft] = useState(false);

  const hasUserEditedRef = useRef(false);
  const loadedFromDraftRef = useRef(false);
  const pendingSaveRef = useRef(false);

  const markDirty = useCallback(() => {
    hasUserEditedRef.current = true;
    pendingSaveRef.current = true;
    setHasUserEdited(true);
    setPendingDraftBanner(null);
  }, []);

  // Direct-click tier stamp popover state
  const [editingTierKey, setEditingTierKey] = useState<TierKey | null>(null);
  const tierPopoverRef = useRef<HTMLDivElement | null>(null);

  // Builder UI states
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [editingImageIdx, setEditingImageIdx] = useState<number | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [isDragHovering, setIsDragHovering] = useState(false);
  const dragDepthRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoLaunchTriggeredRef = useRef(false);
  const resolvingEpochRef = useRef(0);
  const autoPhotosRef = useRef(autoPhotos);
  autoPhotosRef.current = autoPhotos;

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const inlineImageCount = useMemo(
    () => items.filter((it) => Boolean(it.imageUrl?.startsWith('data:image/'))).length,
    [items]
  );

  const tiersModified = useMemo(() => areTiersModified(tiers), [tiers]);

  // Stable board items keyed by localId so renaming never breaks placements
  const boardItems = useMemo<TierItem[]>(
    () =>
      items.map((it) => ({
        id: it.localId,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
        hideLabel: it.hideLabel,
      })),
    [items]
  );

  const itemIndexByLocalId = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((it, idx) => map.set(it.localId, idx));
    return map;
  }, [items]);

  // Catalog matching preserves catalog `it.id` when present so Compare vs. Crowd works accurately
  const catalogCheckItems = useMemo<TierItem[]>(
    () =>
      items.map((it) => ({
        id: it.id || it.localId,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
        hideLabel: it.hideLabel,
      })),
    [items]
  );

  const crowdMatchCount = useMemo(() => {
    if (catalogCheckItems.length === 0) return 0;
    return matchCustomBoardToCatalog(catalogCheckItems, STARTER_PACKS, sourcePackId).matched.length;
  }, [catalogCheckItems, sourcePackId]);

  const customPosterInput = useMemo(() => {
    if (boardItems.length === 0) return null;
    const validIds = new Set(boardItems.map((it) => it.id));
    const validPlacements: BallotPlacements = {};
    for (const [k, v] of Object.entries(placements)) {
      if (validIds.has(k)) validPlacements[k] = v;
    }
    const validOrder = placementOrder.filter((id) => validIds.has(id));
    const placedCount = Object.keys(validPlacements).length;
    return buildCustomSoloPosterInput({
      title: title.trim() || 'Untitled Tier List',
      tiers,
      items: boardItems,
      placements: validPlacements,
      placementOrder: validOrder,
      packId,
      editorialArt: isEditorialPack(packId),
      subtitle:
        placedCount > 0
          ? `${placedCount}/${boardItems.length} Ranked Contenders`
          : `${boardItems.length} Contenders · Custom Tier List`,
      codeOrSlug: packId ?? sourcePackId ?? 'custom',
      sharePath: '/create',
      footerRight: 'tierbrawl.com/create',
    });
  }, [boardItems, packId, placementOrder, placements, sourcePackId, tiers, title]);

  // Close direct-click tier popover on Escape or outside click
  useEffect(() => {
    if (!editingTierKey) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (tierPopoverRef.current && target && tierPopoverRef.current.contains(target)) {
        return;
      }
      if (target?.closest('.tier-stamp.is-editable')) {
        return;
      }
      setEditingTierKey(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setEditingTierKey(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [editingTierKey]);

  const hydrateMissingPhotos = useCallback((targetItems: DraftItem[]) => {
    const missing = targetItems.filter((it) => !it.imageUrl);
    if (missing.length === 0) return;

    const cached = getCachedWikiImages(missing.map((m) => m.name));
    if (Object.keys(cached).length > 0) {
      setItems((prev) =>
        prev.map((it) =>
          it.imageUrl ? it : cached[it.name] ? { ...it, imageUrl: cached[it.name] } : it
        )
      );
    }

    const stillMissing = missing.filter((m) => !cached[m.name]).map((m) => m.name);
    if (stillMissing.length === 0) return;

    const epoch = ++resolvingEpochRef.current;
    void api
      .resolveImages(stillMissing.slice(0, 40))
      .then((res) => {
        saveCachedWikiImages(res.images);
        if (epoch !== resolvingEpochRef.current) return;
        setItems((prev) =>
          prev.map((it) => {
            if (it.imageUrl) return it;
            const found = res.images[it.name];
            return found ? { ...it, imageUrl: found } : it;
          })
        );
      })
      .catch(() => {
        // Non-blocking background hydration
      });
  }, []);

  const packsByCategory = useMemo(
    () =>
      SUGGESTION_CATEGORIES.map((cat) => ({
        category: cat,
        packs: STARTER_PACKS.filter((p) => p.category === cat),
      })).filter((g) => g.packs.length > 0),
    []
  );

  const loadPack = useCallback(
    (id: string, options?: { silent?: boolean }) => {
      const pack = getStarterPack(id);
      if (!pack) return;
      const nextItems: DraftItem[] = pack.items.map((it, idx) => ({
        localId: `seed-${idx}-${it.id}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
      }));
      setTemplateValue(`pack:${pack.id}`);
      setTitle(pack.title);
      setDescription(pack.tagline);
      setCategory(pack.category);
      setPackId(pack.id);
      setSourcePackId(pack.id);
      setClonedFromCode(null);
      setTimerSeconds(pack.defaultTimerSeconds ?? 180);
      setStartTimerImmediately(false);
      setAutoRevealWhenAllLocked(false);
      setAutoRevealMinPlayers(2);
      setIsPublic(false);
      setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
      setItems(nextItems);
      setPlacements({});
      setPlacementOrder([]);
      setEditingImageIdx(null);
      setEditingTierKey(null);
      setError(null);
      pendingSaveRef.current = false;
      hasUserEditedRef.current = false;
      loadedFromDraftRef.current = false;
      setHasUserEdited(false);
      if (!options?.silent) {
        showToast(`Loaded ${pack.title}`);
      }
      if (autoPhotosRef.current) {
        hydrateMissingPhotos(nextItems);
      }
    },
    [hydrateMissingPhotos, showToast]
  );

  const loadBlankCanvas = useCallback((initialTitle = '') => {
    setTemplateValue('custom');
    setTitle(initialTitle.trim().slice(0, 90));
    setDescription('');
    setCategory('Custom');
    setPackId(null);
    setSourcePackId(null);
    setClonedFromCode(null);
    setTimerSeconds(180);
    setStartTimerImmediately(false);
    setAutoRevealWhenAllLocked(false);
    setAutoRevealMinPlayers(2);
    setIsPublic(false);
    setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
    setItems([]);
    setPlacements({});
    setPlacementOrder([]);
    setEditingImageIdx(null);
    setEditingTierKey(null);
    setError(null);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = false;
    setHasUserEdited(false);
  }, []);

  const restoreDraft = useCallback((draft: CreateRoomDraft) => {
    const { placements: restoredPlacements, placementOrder: restoredOrder } =
      sanitizeDraftPlacements(draft);
    setTitle(draft.title);
    setDescription(draft.description);
    setCategory(draft.category || 'Custom');
    setPackId(draft.packId);
    setSourcePackId(draft.packId);
    setTemplateValue(draft.packId ? `pack:${draft.packId}` : 'custom');
    setClonedFromCode(draft.clonedFromCode);
    setTimerSeconds(draft.timerSeconds);
    setStartTimerImmediately(draft.startTimerImmediately);
    setAutoRevealWhenAllLocked(draft.autoRevealWhenAllLocked);
    setAutoRevealMinPlayers(draft.autoRevealMinPlayers ?? 2);
    setIsPublic(draft.isPublic);
    setTiers(
      draft.tiers?.length === 6 ? structuredClone(draft.tiers) : structuredClone(DEFAULT_TIER_CONFIGS)
    );
    setItems(draft.items);
    setPlacements(restoredPlacements);
    setPlacementOrder(restoredOrder);
    setEditingImageIdx(null);
    setEditingTierKey(null);
    setError(null);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = true;
    setHasUserEdited(false);
  }, []);

  const latestDraftSnapshotRef = useRef<Omit<CreateRoomDraft, 'updatedAt'>>({
    title,
    description,
    category,
    packId,
    clonedFromCode,
    timerSeconds,
    startTimerImmediately,
    autoRevealWhenAllLocked,
    autoRevealMinPlayers,
    isPublic,
    tiers,
    items,
    placements,
    placementOrder,
  });
  latestDraftSnapshotRef.current = {
    title,
    description,
    category,
    packId,
    clonedFromCode,
    timerSeconds,
    startTimerImmediately,
    autoRevealWhenAllLocked,
    autoRevealMinPlayers,
    isPublic,
    tiers,
    items,
    placements,
    placementOrder,
  };

  const flushPendingDraft = useCallback((): Promise<void> => {
    if (!pendingSaveRef.current || !hasUserEditedRef.current) {
      return Promise.resolve();
    }
    pendingSaveRef.current = false;
    const snapshot = latestDraftSnapshotRef.current;
    if (hasMeaningfulDraftContent(snapshot)) {
      loadedFromDraftRef.current = true;
      return saveCreateDraft(snapshot);
    }
    if (loadedFromDraftRef.current) {
      loadedFromDraftRef.current = false;
      return clearCreateDraft();
    }
    return Promise.resolve();
  }, []);

  const handleUnifiedTemplateChange = (value: string) => {
    if (value === 'custom') {
      loadBlankCanvas();
      return;
    }
    if (value.startsWith('pack:')) {
      loadPack(value.slice(5));
    }
  };

  // Load initial draft, custom blank canvas, pack (?pack / ?suggestion), ?resume=1 handoff, or cloned room
  useEffect(() => {
    let cancelled = false;
    const paramPack = searchParams.get('pack') || searchParams.get('suggestion');
    const paramClone = searchParams.get('clone');
    const paramCustom = searchParams.get('custom');
    const paramResume = searchParams.get('resume');
    const paramTitle = searchParams.get('title') || '';
    const hasPendingLaunch =
      typeof window !== 'undefined' && window.sessionStorage.getItem(PENDING_LAUNCH_KEY) === '1';

    // Flush any pending dirty edits synchronously before switching query modes on /create
    const pendingFlush = flushPendingDraft();
    warmDraftDb();

    setDraftReady(false);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = false;
    setHasUserEdited(false);
    setPendingDraftBanner(null);

    if (!hasPendingLaunch && paramResume !== '1' && !paramClone) {
      if (paramCustom === '1') {
        loadBlankCanvas(paramTitle);
        setDraftReady(true);
        return;
      }

      if (paramPack && getStarterPack(paramPack)) {
        loadPack(paramPack, { silent: true });
        setDraftReady(true);
        return;
      }

      // Cold /create visit (no query params): open clean immediately and check for unsaved draft asynchronously
      loadBlankCanvas();
    }

    async function init() {
      await pendingFlush;
      if (cancelled) return;

      if (hasPendingLaunch) {
        const draft = await loadCreateDraft();
        if (cancelled) return;
        if (draft) {
          restoreDraft(draft);
          setDraftReady(true);
          return;
        }
      }

      if (paramResume === '1') {
        const draft = await loadCreateDraft();
        if (cancelled) return;
        if (draft && hasMeaningfulDraftContent(draft)) {
          restoreDraft(draft);
          setDraftReady(true);
          return;
        }
        loadBlankCanvas();
        setDraftReady(true);
        return;
      }

      if (paramClone) {
        try {
          const { room } = await api.getRoom(paramClone, false);
          if (cancelled) return;
          setTitle(room.title);
          setDescription(room.description);
          setCategory(room.category || 'Custom');
          setPackId(room.packId);
          setSourcePackId(room.packId);
          setTemplateValue(room.packId ? `pack:${room.packId}` : 'custom');
          setClonedFromCode(room.code);
          setTiers(structuredClone(room.tiers));
          setTimerSeconds(
            (TIMER_PRESETS.includes(room.timerSeconds as TimerPreset)
              ? room.timerSeconds
              : 0) as TimerPreset
          );
          setStartTimerImmediately(false);
          setAutoRevealWhenAllLocked(false);
          setAutoRevealMinPlayers(2);
          setIsPublic(room.isPublic);
          setItems(
            room.items.map((it, idx) => ({
              localId: `clone-${idx}-${it.id}`,
              id: it.id,
              name: it.name,
              subtitle: it.subtitle,
              imageUrl: it.imageUrl,
              imageFit: it.imageFit,
              hideLabel: it.hideLabel,
            }))
          );
          setPlacements({});
          setPlacementOrder([]);
          setEditingImageIdx(null);
          setEditingTierKey(null);
          pendingSaveRef.current = false;
          hasUserEditedRef.current = false;
          loadedFromDraftRef.current = false;
          setHasUserEdited(false);
        } catch {
          if (!cancelled) loadBlankCanvas();
        }
        if (!cancelled) setDraftReady(true);
        return;
      }

      if (paramCustom === '1') {
        loadBlankCanvas(paramTitle);
        setDraftReady(true);
        return;
      }

      if (paramPack && getStarterPack(paramPack)) {
        loadPack(paramPack, { silent: true });
        setDraftReady(true);
        return;
      }

      const savedDraft = await loadCreateDraft();
      if (cancelled) return;
      if (!hasUserEditedRef.current && savedDraft && hasMeaningfulDraftContent(savedDraft)) {
        setPendingDraftBanner(savedDraft);
      }
      setDraftReady(true);
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, [flushPendingDraft, loadBlankCanvas, loadPack, restoreDraft, searchParams]);

  // Debounced auto-save draft (gated strictly behind explicit real user edits)
  useEffect(() => {
    if (!draftReady || !hasUserEdited) return;
    pendingSaveRef.current = true;
    const timer = window.setTimeout(() => {
      void flushPendingDraft();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    autoRevealMinPlayers,
    autoRevealWhenAllLocked,
    category,
    clonedFromCode,
    description,
    draftReady,
    flushPendingDraft,
    hasUserEdited,
    isPublic,
    items,
    packId,
    placementOrder,
    placements,
    startTimerImmediately,
    tiers,
    timerSeconds,
    title,
  ]);

  // Flush pending dirty draft immediately on unmount or pagehide so rapid navigation never drops edits
  useEffect(() => {
    const onPageHide = () => {
      void flushPendingDraft();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      void flushPendingDraft();
    };
  }, [flushPendingDraft]);

  const existingNames = useMemo(
    () => new Set(items.map((it) => it.name.trim().toLowerCase())),
    [items]
  );

  const removeItemByLocalId = useCallback(
    (localId: string) => {
      setItems((prev) => prev.filter((it) => it.localId !== localId));
      setPlacements((prev) => {
        if (!(localId in prev)) return prev;
        const next = { ...prev };
        delete next[localId];
        return next;
      });
      setPlacementOrder((prev) =>
        prev.includes(localId) ? prev.filter((id) => id !== localId) : prev
      );
      setPackId(null);
      setTemplateValue('custom');
      setEditingImageIdx(null);
      markDirty();
    },
    [markDirty]
  );

  // Batch multi-file image compression & ingest (drag-drop, file picker, or clipboard paste)
  const ingestImageFiles = useCallback(
    async (rawFiles: File[]) => {
      const validFiles = rawFiles.filter(isSupportedImageFile);
      if (validFiles.length === 0) {
        setError('Drop or select PNG, JPG, WebP, or GIF image files (SVG blocked).');
        return;
      }

      // Allow up to 40 photos locally for Solo / PNG export regardless of auth state
      const slotsRemaining = Math.max(0, 40 - items.length);
      if (slotsRemaining === 0) {
        setError('Maximum 40 items per board reached.');
        return;
      }

      const toProcess = validFiles.slice(0, slotsRemaining);
      const expectedTotalInline = Math.min(
        MAX_ROOM_INLINE_IMAGES,
        inlineImageCount + toProcess.length
      );

      setError(null);
      setBatchProgress({ done: 0, total: toProcess.length });

      const added: DraftItem[] = [];
      const takenNames = new Set(items.map((i) => i.name.trim().toLowerCase()));
      let skipped = 0;

      for (let i = 0; i < toProcess.length; i += 1) {
        const file = toProcess[i]!;
        const nextIdx = items.length + added.length + 1;
        try {
          const compressed = await compressTileImageFile(file, {
            fit: 'cover',
            expectedInlineCount: expectedTotalInline,
            isAuthenticated,
          });
          let baseName = file.name
            ? smartTitleFromFilename(file.name, nextIdx)
            : `Photo ${nextIdx}`;
          if (!baseName) baseName = `Photo ${nextIdx}`;
          let finalName = baseName;
          let suffix = 2;
          while (takenNames.has(finalName.toLowerCase())) {
            finalName = `${baseName} ${suffix}`;
            suffix += 1;
          }
          takenNames.add(finalName.toLowerCase());
          added.push({
            localId: `img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            name: finalName,
            imageUrl: compressed.dataUrl,
            imageFit: compressed.fit,
            hideLabel: true,
          });
        } catch {
          skipped += 1;
        }
        setBatchProgress({ done: i + 1, total: toProcess.length });
      }

      setBatchProgress(null);

      if (added.length > 0) {
        setItems((prev) => [...prev, ...added].slice(0, 40));
        setPackId(null);
        setTemplateValue('custom');
        markDirty();
        showToast(
          skipped > 0
            ? `Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'} (${skipped} skipped)`
            : `Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'}`
        );
      } else if (skipped > 0) {
        setError('Could not process the dropped images. Use PNG, JPG, WebP, or GIF.');
      }
    },
    [inlineImageCount, isAuthenticated, items, markDirty, showToast]
  );

  // Silent global clipboard paste handler (images OR multi-line text list outside inputs)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (editingImageIdx !== null || shareOpen) return;
      const target = e.target as HTMLElement | null;
      const isFormField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      const dt = e.clipboardData;
      if (!dt) return;

      const imageFiles: File[] = [];
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }

      if (imageFiles.length > 0) {
        e.preventDefault();
        void ingestImageFiles(imageFiles);
        return;
      }

      if (!isFormField) {
        const pastedText = dt.getData('text/plain');
        if (pastedText && /[\n\r]/.test(pastedText)) {
          const lines = pastedText
            .split(/[\n\r]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (lines.length >= 2) {
            e.preventDefault();
            const existing = new Set(items.map((i) => i.name.toLowerCase()));
            const added: DraftItem[] = [];
            for (const line of lines) {
              if (items.length + added.length >= 40) break;
              const lower = line.toLowerCase();
              if (existing.has(lower)) continue;
              existing.add(lower);
              added.push({
                localId: `paste-${Date.now()}-${added.length}`,
                name: line.slice(0, 80),
              });
            }
            if (added.length > 0) {
              const next = [...items, ...added];
              setItems(next);
              setPackId(null);
              setTemplateValue('custom');
              markDirty();
              showToast(`Pasted ${added.length} contenders`);
              if (autoPhotosRef.current) hydrateMissingPhotos(next);
            }
          }
        }
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [editingImageIdx, hydrateMissingPhotos, ingestImageFiles, items, markDirty, shareOpen, showToast]);

  // Whole-page OS file drag-and-drop overlay handlers (does not conflict with @dnd-kit pointer events)
  const handlePageDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragHovering(true);
  };

  const handlePageDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handlePageDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragHovering(false);
    }
  };

  const handlePageDrop = (e: React.DragEvent) => {
    dragDepthRef.current = 0;
    setIsDragHovering(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    e.preventDefault();
    void ingestImageFiles(files);
  };

  const handleAddItem = (entry: {
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
  }) => {
    const clean = entry.name.trim();
    if (!clean) return;
    if (items.length >= 40) {
      setError('Maximum 40 items per board.');
      return;
    }
    if (existingNames.has(clean.toLowerCase())) {
      setError(`"${clean}" is already on this board.`);
      return;
    }
    setError(null);
    setPackId(null);
    setTemplateValue('custom');
    const newItem: DraftItem = {
      localId: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      subtitle: entry.subtitle,
      imageUrl: entry.imageUrl,
      imageFit: entry.imageFit,
    };
    const next = [...items, newItem];
    setItems(next);
    markDirty();
    if (autoPhotosRef.current && !entry.imageUrl) {
      hydrateMissingPhotos([newItem]);
    }
  };

  const handleBulkImport = () => {
    const lines = bulkText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const existing = new Set(items.map((i) => i.name.toLowerCase()));
    const added: DraftItem[] = [];
    for (const line of lines) {
      if (items.length + added.length >= 40) break;
      const lower = line.toLowerCase();
      if (existing.has(lower)) continue;
      existing.add(lower);
      added.push({
        localId: `bulk-${Date.now()}-${added.length}`,
        name: line.slice(0, 80),
      });
    }
    if (added.length > 0) {
      const next = [...items, ...added];
      setItems(next);
      setPackId(null);
      setTemplateValue('custom');
      setBulkText('');
      setShowBulkPaste(false);
      markDirty();
      showToast(`Imported ${added.length} contenders`);
      if (autoPhotosRef.current) {
        hydrateMissingPhotos(next);
      }
    }
  };

  const handleSurpriseTopic = () => {
    const pick = pickRandomPack(STARTER_PACKS, sourcePackId);
    if (pick) loadPack(pick.id);
  };

  const launchRoomNow = useCallback(async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to launch a room.');
      return;
    }

    const clampedMinPlayers = Math.max(2, Math.min(20, Math.round(autoRevealMinPlayers || 2)));

    // Check guest inline upload cap before round-trip so draft saves cleanly & prompts sign-in
    if (!isAuthenticated && inlineImageCount > MAX_GUEST_ROOM_INLINE_IMAGES) {
      await saveCreateDraft({
        title,
        description,
        category,
        packId,
        clonedFromCode,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        autoRevealMinPlayers: clampedMinPlayers,
        isPublic,
        tiers,
        items,
        placements,
        placementOrder,
      });
      window.sessionStorage.setItem(PENDING_LAUNCH_KEY, '1');
      openAuthModal(
        `Your ${items.length} contenders (${inlineImageCount} uploaded photos) are saved. Sign in free to host rooms with up to ${MAX_ROOM_INLINE_IMAGES} uploaded photos.`
      );
      return;
    }

    const cleanGuestName = guestHostName.trim();
    if (!isAuthenticated) {
      writeStoredHostName(cleanGuestName);
    }

    setSubmitting(true);
    try {
      const payloadItems: Array<
        Pick<TierItem, 'name' | 'subtitle' | 'imageUrl' | 'imageFit' | 'hideLabel'> & {
          id?: string;
        }
      > = items.map((it) => ({
        ...(it.id ? { id: it.id } : {}),
        name: it.name.trim() || 'Item',
        ...(it.subtitle ? { subtitle: it.subtitle } : {}),
        ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
        ...(it.imageFit ? { imageFit: it.imageFit } : {}),
        ...(it.hideLabel ? { hideLabel: true } : {}),
      }));

      const resolvedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
      const effectivePackId =
        sourcePackId && isUnmodifiedPack(resolvedPack, items, tiersModified)
          ? sourcePackId
          : null;

      const trimmedTitle = title.trim();
      const safeTitle = trimmedTitle.length >= 2 ? trimmedTitle : 'Untitled Tier List';

      const { room } = await api.createRoom({
        title: safeTitle,
        description: description.trim(),
        category: category.trim() || 'Custom',
        packId: effectivePackId,
        isPublic: isAuthenticated ? isPublic : false,
        hostDisplayName: isAuthenticated ? undefined : cleanGuestName || undefined,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        autoRevealMinPlayers: clampedMinPlayers,
        tiers,
        items: payloadItems,
        clonedFromCode,
      });

      window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
      const shouldClearDraft = hasUserEditedRef.current || loadedFromDraftRef.current;
      pendingSaveRef.current = false;
      hasUserEditedRef.current = false;
      loadedFromDraftRef.current = false;
      setHasUserEdited(false);
      if (shouldClearDraft) {
        await clearCreateDraft();
      }
      navigate(`/r/${room.code}`);
    } catch (err) {
      window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
      if (err instanceof ApiError && err.status === 401) {
        await saveCreateDraft({
          title,
          description,
          category,
          packId,
          clonedFromCode,
          timerSeconds,
          startTimerImmediately,
          autoRevealWhenAllLocked,
          autoRevealMinPlayers: clampedMinPlayers,
          isPublic,
          tiers,
          items,
          placements,
          placementOrder,
        });
        window.sessionStorage.setItem(PENDING_LAUNCH_KEY, '1');
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not create room.');
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    autoRevealMinPlayers,
    autoRevealWhenAllLocked,
    category,
    clonedFromCode,
    description,
    guestHostName,
    inlineImageCount,
    isAuthenticated,
    isPublic,
    items,
    navigate,
    openAuthModal,
    packId,
    placementOrder,
    placements,
    sourcePackId,
    startTimerImmediately,
    tiers,
    tiersModified,
    timerSeconds,
    title,
  ]);

  // 1-Click Post-Auth Auto-Launch across Google popup & Discord full-page redirect
  useEffect(() => {
    if (!draftReady || !isAuthenticated || submitting || autoLaunchTriggeredRef.current) return;
    const pending =
      typeof window !== 'undefined' && window.sessionStorage.getItem(PENDING_LAUNCH_KEY) === '1';
    if (!pending || items.length < 4) return;
    autoLaunchTriggeredRef.current = true;
    window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
    void launchRoomNow();
  }, [draftReady, isAuthenticated, items.length, launchRoomNow, submitting]);

  const handleCompareVsCrowd = async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to compare against the crowd.');
      return;
    }

    const matchedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
    if (matchedPack && isUnmodifiedPack(matchedPack, items, tiersModified)) {
      // Carry current placements/order into /solo/:slug via its localStorage draft key
      const mappedPlacements: BallotPlacements = {};
      const localToPackId = new Map<string, string>();
      for (const it of items) {
        if (it.id) {
          localToPackId.set(it.localId, it.id);
          const tier = placements[it.localId];
          if (tier) mappedPlacements[it.id] = tier;
        }
      }
      const mappedOrder = placementOrder
        .map((lid) => localToPackId.get(lid))
        .filter((id): id is string => Boolean(id));
      if (Object.keys(mappedPlacements).length > 0) {
        try {
          window.localStorage.setItem(
            `tb_solo_draft_${matchedPack.id}`,
            JSON.stringify({ placements: mappedPlacements, order: mappedOrder })
          );
        } catch {
          // Ignore storage quota errors
        }
      }
      navigate(`/solo/${matchedPack.slug}`);
      return;
    }

    await saveCustomSoloBoard({
      title: title.trim() || 'Untitled Tier List',
      category: category.trim() || 'Custom',
      sourcePackId,
      tiers,
      items,
    });

    // Map localId placements/order onto CustomSoloPage's item IDs (`it.id || it.localId || custom-N`)
    const saved = await loadCustomSoloBoard();
    if (saved) {
      const localToSoloId = new Map<string, string>();
      const mappedPlacements: BallotPlacements = {};
      items.forEach((it, idx) => {
        const soloId = it.id || it.localId || `custom-${idx + 1}`;
        localToSoloId.set(it.localId, soloId);
        const tier = placements[it.localId];
        if (tier) mappedPlacements[soloId] = tier;
      });
      const mappedOrder = placementOrder
        .map((lid) => localToSoloId.get(lid))
        .filter((id): id is string => Boolean(id));
      if (Object.keys(mappedPlacements).length > 0) {
        try {
          window.localStorage.setItem(
            CUSTOM_SOLO_PLACEMENTS_KEY,
            JSON.stringify({
              updatedAt: saved.updatedAt,
              placements: mappedPlacements,
              order: mappedOrder,
            })
          );
        } catch {
          // Ignore storage quota errors
        }
      }
    }

    navigate('/solo/custom');
  };

  const editingItem = editingImageIdx !== null ? (items[editingImageIdx] ?? null) : null;
  const activeTierObj = editingTierKey
    ? (tiers.find((t) => t.key === editingTierKey) ?? null)
    : null;
  const activeTierIdx = editingTierKey ? tiers.findIndex((t) => t.key === editingTierKey) : -1;
  const timerLabel = formatTimerPreset(timerSeconds);

  const templatePickerStrip = (
    <div className="builder-template-strip" role="group" aria-label="Starter templates">
      <button
        type="button"
        className={`builder-template-btn ${
          templateValue === 'custom' && items.length === 0 ? 'is-active' : ''
        }`}
        aria-pressed={templateValue === 'custom' && items.length === 0}
        onClick={() => loadBlankCanvas()}
      >
        {items.length > 0 ? 'Start Blank' : 'Blank'}
      </button>

      {QUICK_PICK_PACKS.map((qp) => {
        const active = templateValue === `pack:${qp.id}`;
        return (
          <button
            key={qp.id}
            type="button"
            className={`builder-template-btn ${active ? 'is-active' : ''}`}
            aria-pressed={active}
            onClick={() => loadPack(qp.id)}
          >
            {qp.label}
          </button>
        );
      })}

      <select
        className="builder-pack-select"
        aria-label="Choose a starter pack"
        value={templateValue.startsWith('pack:') ? templateValue : ''}
        onChange={(e) => {
          if (e.target.value) handleUnifiedTemplateChange(e.target.value);
        }}
      >
        <option value="" disabled>
          All {STARTER_PACKS.length} Packs
        </option>
        {packsByCategory.map((group) => (
          <optgroup key={group.category} label={group.category}>
            {group.packs.map((p) => (
              <option key={p.id} value={`pack:${p.id}`}>
                {p.title} ({p.items.length})
              </option>
            ))}
          </optgroup>
        ))}
      </select>

      <button
        type="button"
        className="btn btn-ghost btn-icon builder-shuffle-btn"
        title="Random pack"
        aria-label="Random pack"
        onClick={handleSurpriseTopic}
      >
        <Shuffle size={15} aria-hidden="true" />
      </button>
    </div>
  );

  const renderSelectedItemBar = (selectedBoardItem: TierItem) => {
    const idx = itemIndexByLocalId.get(selectedBoardItem.id);
    if (idx === undefined) return null;
    const draft = items[idx];
    if (!draft) return null;

    const isContain = draft.imageFit === 'contain';
    return (
      <div className="builder-selected-bar" role="region" aria-label="Selected contender controls">
        <input
          type="text"
          className="builder-inline-rename"
          maxLength={80}
          value={draft.hideLabel ? '' : draft.name}
          placeholder="Add label (optional)…"
          aria-label="Selected contender label"
          onChange={(e) => {
            const raw = e.target.value.replace(/[\r\n]+/g, ' ');
            const hasText = raw.trim().length > 0;
            setItems((prev) =>
              prev.map((row, i) => {
                if (i !== idx) return row;
                if (hasText) {
                  return {
                    ...row,
                    id: undefined,
                    name: raw,
                    hideLabel: false,
                  };
                }
                if (row.imageUrl) {
                  return {
                    ...row,
                    id: undefined,
                    name: `Photo ${idx + 1}`,
                    hideLabel: true,
                  };
                }
                return {
                  ...row,
                  id: undefined,
                  name: '',
                  hideLabel: false,
                };
              })
            );
            setPackId(null);
            markDirty();
          }}
          onBlur={() => {
            setItems((prev) =>
              prev.map((row, i) => {
                if (i !== idx) return row;
                if (!row.imageUrl && !row.name.trim()) {
                  return { ...row, name: `Contender ${idx + 1}` };
                }
                return row;
              })
            );
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />

        {draft.imageUrl && (
          <div className="mini-seg builder-fit-toggle" role="group" aria-label="Tile framing">
            <button
              type="button"
              aria-pressed={!isContain}
              className={`mini-seg-btn ${!isContain ? 'is-active' : ''}`}
              onClick={() => {
                setItems((prev) =>
                  prev.map((row, i) => (i === idx ? { ...row, imageFit: 'cover' } : row))
                );
                markDirty();
              }}
            >
              Fill
            </button>
            <button
              type="button"
              aria-pressed={isContain}
              className={`mini-seg-btn ${isContain ? 'is-active' : ''}`}
              onClick={() => {
                setItems((prev) =>
                  prev.map((row, i) => (i === idx ? { ...row, imageFit: 'contain' } : row))
                );
                markDirty();
              }}
            >
              Logo Fit
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={() => setEditingImageIdx(idx)}
        >
          Swap Art
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-icon builder-selected-remove"
          onClick={() => removeItemByLocalId(draft.localId)}
          aria-label={`Remove ${draft.name}`}
          title={`Remove ${draft.name}`}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    );
  };

  const ingestZone = (
    <div className="builder-ingest-zone">
      <label className={`builder-drop-box ${items.length === 0 ? 'is-empty-canvas' : ''}`}>
        <Upload size={16} aria-hidden="true" />
        <span>
          {batchProgress
            ? `Adding photos (${batchProgress.done}/${batchProgress.total})…`
            : 'Drop images here or Choose Files'}
        </span>
        <input
          type="file"
          multiple
          accept="image/*"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void ingestImageFiles(files);
            e.target.value = '';
          }}
          className="sr-only"
        />
      </label>

      <div className="builder-add-row">
        <ItemAutocomplete
          onSelect={handleAddItem}
          existingNames={existingNames}
          placeholder="Add contender…"
        />
        <button
          type="button"
          className={`btn btn-sm ${showBulkPaste ? 'btn-secondary' : 'btn-ghost'}`}
          aria-expanded={showBulkPaste}
          onClick={() => setShowBulkPaste((v) => !v)}
        >
          Paste List
        </button>
        {items.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setItems([]);
              setDescription('');
              setPlacements({});
              setPlacementOrder([]);
              setPackId(null);
              setSourcePackId(null);
              setTemplateValue('custom');
              setEditingImageIdx(null);
              setError(null);
              markDirty();
            }}
          >
            Clear
          </button>
        )}
      </div>

      {showBulkPaste && (
        <div className="bulk-paste-box">
          <label className="field">
            <span>One contender per line or comma-separated</span>
            <textarea
              rows={4}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'Mario Kart\nZelda\nSuper Smash Bros.\nMetroid'}
            />
          </label>
          <div className="bulk-paste-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleBulkImport}>
              Import Items
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowBulkPaste(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      className={`container page-pad create-page builder-page ${
        isDragHovering ? 'is-drag-hovering' : ''
      }`}
      onDragEnter={handlePageDragEnter}
      onDragOver={handlePageDragOver}
      onDragLeave={handlePageDragLeave}
      onDrop={handlePageDrop}
    >
      <h1 className="sr-only">Build a Tier List</h1>

      {isDragHovering && (
        <div className="page-drop-overlay" aria-live="polite">
          <div className="page-drop-card">
            <Upload size={32} aria-hidden="true" />
            <strong>Drop images to add to board</strong>
          </div>
        </div>
      )}

      {/* Top Builder Bar: Inline Title + Countdown + Desktop Share PNG / Launch Room */}
      <header className="builder-top-bar">
        <div className="builder-title-wrap">
          <input
            type="text"
            className="builder-title-input"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              markDirty();
            }}
            placeholder="Untitled Tier List"
            aria-label="Board title"
            maxLength={90}
          />
        </div>

        <div className="builder-timer-group">
          <div className="timer-pill-row" role="group" aria-label="Countdown timer">
            {TIMER_PRESETS.map((sec) => {
              const active = timerSeconds === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  className={`timer-pill ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    setTimerSeconds(sec);
                    markDirty();
                  }}
                >
                  {formatTimerPreset(sec)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="builder-top-actions">
          {!isAuthenticated && inlineImageCount > MAX_GUEST_ROOM_INLINE_IMAGES && (
            <button
              type="button"
              className="text-link-btn builder-guest-cap-note"
              onClick={() =>
                openAuthModal(
                  `Sign in free to host rooms with up to ${MAX_ROOM_INLINE_IMAGES} uploaded photos.`
                )
              }
            >
              Sign in free to host &gt;{MAX_GUEST_ROOM_INLINE_IMAGES} uploaded photos
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={items.length === 0}
            onClick={() => setShareOpen(true)}
          >
            Share PNG
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={items.length < 4 || submitting}
            onClick={() => void launchRoomNow()}
          >
            {submitting ? 'Launching…' : 'Launch Room'}
          </button>
        </div>
      </header>

      {/* Non-blocking unsaved draft banner on cold /create visits */}
      {pendingDraftBanner && (
        <div className="builder-draft-banner" role="region" aria-label="Unsaved draft">
          <span className="builder-draft-banner-text">
            Resume unsaved draft:{' '}
            <strong>{pendingDraftBanner.title.trim() || 'Untitled Tier List'}</strong>
            {pendingDraftBanner.items.length > 0 ? (
              <span className="mono-dim"> · {pendingDraftBanner.items.length} items</span>
            ) : areTiersModified(pendingDraftBanner.tiers) ? (
              <span className="mono-dim"> · Custom tiers</span>
            ) : null}
          </span>
          <div className="builder-draft-banner-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={dismissingDraft}
              onClick={() => {
                restoreDraft(pendingDraftBanner);
                setPendingDraftBanner(null);
              }}
            >
              Resume
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={dismissingDraft}
              onClick={() => {
                if (dismissingDraft) return;
                setDismissingDraft(true);
                void clearCreateDraft().finally(() => {
                  setDismissingDraft(false);
                  setPendingDraftBanner(null);
                });
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Collapsed Native Disclosure: Secondary Room & Tier Options */}
      <details className="builder-options-drawer">
        <summary className="builder-options-summary">
          <span className="builder-options-label">Room &amp; Tier Options</span>
          <span className="builder-options-status mono-dim">
            {timerLabel} · {autoRevealWhenAllLocked ? 'Auto-reveal' : 'Manual reveal'}
            {tiersModified ? ' · Custom tiers' : ''}
          </span>
        </summary>

        <div className="builder-options-body">
          <div className="builder-options-fields">
            {!isAuthenticated && (
              <label className="field builder-opt-field">
                <span>Your Name</span>
                <input
                  type="text"
                  maxLength={32}
                  autoComplete="nickname"
                  value={guestHostName}
                  onChange={(e) => {
                    const val = e.target.value.slice(0, 32);
                    setGuestHostName(val);
                    writeStoredHostName(val);
                  }}
                  placeholder="Host"
                />
              </label>
            )}

            <label className="field builder-opt-field">
              <span>Category</span>
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  markDirty();
                }}
              >
                <option value="Custom">Custom</option>
                {SUGGESTION_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                {category &&
                  category !== 'Custom' &&
                  !(SUGGESTION_CATEGORIES as readonly string[]).includes(category) && (
                    <option value={category}>{category}</option>
                  )}
              </select>
            </label>
          </div>

          <div className="builder-options-toggles">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoPhotos}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoPhotos(next);
                  if (next) hydrateMissingPhotos(items);
                }}
              />
              <span>Auto-fetch photos for typed items</span>
            </label>

            {timerSeconds > 0 && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={startTimerImmediately}
                  onChange={(e) => {
                    setStartTimerImmediately(e.target.checked);
                    markDirty();
                  }}
                />
                <span>Start clock immediately</span>
              </label>
            )}

            <div className="builder-autoreveal-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoRevealWhenAllLocked}
                  onChange={(e) => {
                    setAutoRevealWhenAllLocked(e.target.checked);
                    markDirty();
                  }}
                />
                <span>Auto-reveal once everyone locks in</span>
              </label>

              {autoRevealWhenAllLocked && (
                <label className="builder-min-players-field">
                  <span className="mono-dim">Min players</span>
                  <input
                    type="number"
                    className="builder-min-players-input"
                    min={2}
                    max={20}
                    value={autoRevealMinPlayers}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      if (!Number.isNaN(num)) {
                        setAutoRevealMinPlayers(Math.max(1, Math.min(20, Math.round(num))));
                        markDirty();
                      }
                    }}
                    onBlur={() =>
                      setAutoRevealMinPlayers((v) => Math.max(2, Math.min(20, v || 2)))
                    }
                  />
                </label>
              )}
            </div>

            {isAuthenticated && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => {
                    setIsPublic(e.target.checked);
                    markDirty();
                  }}
                />
                <span>List publicly after reveal</span>
              </label>
            )}
          </div>

          {crowdMatchCount > 0 && (
            <div className="builder-options-crowd">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={items.length < 4}
                onClick={() => void handleCompareVsCrowd()}
              >
                Compare vs. Crowd →
              </button>
            </div>
          )}
        </div>
      </details>

      {error && (
        <p className="form-error builder-error" role="alert">
          {error}
        </p>
      )}

      {/* Live Interactive S–F Board + Anchored Inline Tier Stamp Popover */}
      <div className="builder-board-stage">
        {activeTierObj && activeTierIdx >= 0 && (
          <div
            ref={tierPopoverRef}
            className="tier-edit-popover"
            role="region"
            aria-label={`Edit ${activeTierObj.key} tier`}
            data-editing-tier={activeTierObj.key}
          >
            <div className="tier-edit-popover-head">
              <span className="tier-edit-popover-title">
                <span
                  className="tier-edit-swatch-dot"
                  style={{ backgroundColor: activeTierObj.color }}
                  aria-hidden="true"
                />
                Editing {activeTierObj.key}-Tier
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setEditingTierKey(null)}
                aria-label="Close tier editor"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <div className="tier-edit-fields">
              <label className="field">
                <span>Label</span>
                <input
                  type="text"
                  maxLength={12}
                  value={activeTierObj.label}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTiers((prev) =>
                      prev.map((row, i) => (i === activeTierIdx ? { ...row, label: val } : row))
                    );
                    markDirty();
                  }}
                />
              </label>

              <label className="field">
                <span>Subtitle</span>
                <input
                  type="text"
                  maxLength={18}
                  value={activeTierObj.subtitle}
                  placeholder="e.g. TOP"
                  onChange={(e) => {
                    const val = e.target.value;
                    setTiers((prev) =>
                      prev.map((row, i) => (i === activeTierIdx ? { ...row, subtitle: val } : row))
                    );
                    markDirty();
                  }}
                />
              </label>
            </div>

            <div className="tier-edit-colors">
              <span className="mono-dim">Color</span>
              <div className="color-swatches-mini">
                {TIER_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`swatch-dot ${
                      activeTierObj.color.toUpperCase() === hex.toUpperCase() ? 'is-selected' : ''
                    }`}
                    style={{ backgroundColor: hex }}
                    aria-label={`Set ${activeTierObj.key} tier color to ${hex}`}
                    onClick={() => {
                      setTiers((prev) =>
                        prev.map((row, i) =>
                          i === activeTierIdx
                            ? { ...row, color: hex, textColor: pickContrastInk(hex) }
                            : row
                        )
                      );
                      markDirty();
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={activeTierObj.color}
                  aria-label={`Custom color for ${activeTierObj.key} tier`}
                  onChange={(e) => {
                    const hex = e.target.value;
                    setTiers((prev) =>
                      prev.map((row, i) =>
                        i === activeTierIdx
                          ? { ...row, color: hex, textColor: pickContrastInk(hex) }
                          : row
                      )
                    );
                    markDirty();
                  }}
                />
              </div>
            </div>

            <div className="tier-edit-popover-foot">
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
                  setEditingTierKey(null);
                  markDirty();
                }}
              >
                Reset Tiers
              </button>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => setEditingTierKey(null)}
              >
                Done
              </button>
            </div>
          </div>
        )}

        <TierBoardRanking
          items={boardItems}
          tiers={tiers}
          placements={placements}
          placementOrder={placementOrder}
          onChangePlacements={(next) => {
            setPlacements(next);
            markDirty();
          }}
          onChangePlacementOrder={(next) => {
            setPlacementOrder(next);
            markDirty();
          }}
          allowEmptyBoard={true}
          hideMobileDock={true}
          editorialArt={isEditorialPack(packId)}
          onClickTierStamp={(tierKey) =>
            setEditingTierKey((prev) => (prev === tierKey ? null : tierKey))
          }
          onRemoveItem={removeItemByLocalId}
          unrankedHeaderSlot={templatePickerStrip}
          selectedItemActions={renderSelectedItemBar}
          unrankedFooterSlot={ingestZone}
        />
      </div>

      {/* Ephemeral auto-clearing feedback toast (2.5s) */}
      {toastMsg && (
        <div className="builder-toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}

      {/* Mobile sticky bottom action bar (shown via CSS on <640px) */}
      <div className="builder-mobile-bar" role="region" aria-label="Board actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={items.length === 0}
          onClick={() => setShareOpen(true)}
        >
          Share PNG
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={items.length < 4 || submitting}
          onClick={() => void launchRoomNow()}
        >
          {submitting ? 'Launching…' : 'Launch Room'}
        </button>
      </div>

      {editingItem && editingImageIdx !== null && (
        <ImageCropModal
          open={true}
          itemKey={editingItem.localId}
          itemName={editingItem.name}
          itemIndex={editingImageIdx}
          itemCount={items.length}
          currentImageUrl={editingItem.imageUrl}
          currentImageFit={editingItem.imageFit}
          expectedInlineCount={Math.max(inlineImageCount, 12)}
          isAuthenticated={isAuthenticated}
          onSave={(imageUrl, imageFit, nextName) => {
            const targetIdx = editingImageIdx;
            const trimmedNext = nextName?.trim();
            let renamed = false;
            setItems((prev) =>
              prev.map((row, idx) => {
                if (idx !== targetIdx) return row;
                const nameChanged = Boolean(trimmedNext && trimmedNext !== row.name);
                if (nameChanged) renamed = true;
                return {
                  ...row,
                  ...(nameChanged ? { id: undefined, name: trimmedNext, hideLabel: false } : {}),
                  imageUrl,
                  imageFit,
                  ...(!imageUrl ? { hideLabel: false } : {}),
                };
              })
            );
            if (renamed) setPackId(null);
            markDirty();
          }}
          onNavigate={(delta) => {
            setEditingImageIdx((prev) => {
              if (prev === null || items.length === 0) return null;
              return (prev + delta + items.length) % items.length;
            });
          }}
          onClose={() => setEditingImageIdx(null)}
        />
      )}

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        customPosterInput={customPosterInput}
        personalPlacementOrder={placementOrder}
      />
    </div>
  );
}
