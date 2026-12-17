import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Check,
  Image as ImageIcon,
  ImagePlus,
  ListPlus,
  Maximize2,
  Minimize2,
  Palette,
  Pencil,
  Play,
  Rocket,
  RotateCcw,
  Shuffle,
  Sparkles,
  Timer,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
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
  type ImageFitMode,
  type StarterPack,
  type TierConfig,
  type TierItem,
  type TierKey,
  type TimerPreset,
} from '../../../shared/types';
import { ImageCropModal } from '../components/ImageCropModal';
import { ItemAutocomplete } from '../components/ItemAutocomplete';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { pickContrastInk } from '../lib/color';
import {
  clearCreateDraft,
  getCachedWikiImages,
  loadCreateDraft,
  saveCachedWikiImages,
  saveCreateDraft,
  saveCustomSoloBoard,
} from '../lib/draftStore';
import {
  compressTileImageFile,
  isSupportedImageFile,
  smartTitleFromFilename,
} from '../lib/imageCompression';
import { pickRandomPack } from '../lib/packHints';

interface DraftItem {
  localId: string;
  id?: string;
  name: string;
  subtitle?: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
}

const PENDING_LAUNCH_KEY = 'tb_pending_launch';

const JEWEL_CARD_PALETTE = [
  { bg: '#261724', accent: '#FF4D6A' },
  { bg: '#152336', accent: '#4C9AFF' },
  { bg: '#142921', accent: '#2DD48F' },
  { bg: '#292214', accent: '#F5C518' },
  { bg: '#211833', accent: '#A78BFA' },
  { bg: '#2B1D14', accent: '#FB923C' },
] as const;

function hashName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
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

export function CreateRoomPage() {
  const { user, isAuthenticated, openAuthModal } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [templateValue, setTemplateValue] = useState<string>('pack:fast-food-chains');
  const [title, setTitle] = useState('Fast Food Chains');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Food & Drink');
  const [packId, setPackId] = useState<string | null>('fast-food-chains');
  const [sourcePackId, setSourcePackId] = useState<string | null>('fast-food-chains');
  const [clonedFromCode, setClonedFromCode] = useState<string | null>(null);
  const [guestHostName, setGuestHostName] = useState('');
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(180);
  const [startTimerImmediately, setStartTimerImmediately] = useState(false);
  const [autoRevealWhenAllLocked, setAutoRevealWhenAllLocked] = useState(false);
  const [autoRevealMinPlayers, setAutoRevealMinPlayers] = useState(2);
  const [isPublic, setIsPublic] = useState(false);
  const [tiers, setTiers] = useState<TierConfig[]>(() => structuredClone(DEFAULT_TIER_CONFIGS));
  const [items, setItems] = useState<DraftItem[]>([]);
  const [autoPhotos, setAutoPhotos] = useState(true);
  const [draftReady, setDraftReady] = useState(false);

  // Direct-click tier popover state (replaces awkward Customize button!)
  const [editingTierKey, setEditingTierKey] = useState<TierKey | null>(null);
  const tierWrapRef = useRef<HTMLDivElement | null>(null);

  // Visual studio states
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [editingImageIdx, setEditingImageIdx] = useState<number | null>(null);
  const [resolvingImages, setResolvingImages] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [isDragHovering, setIsDragHovering] = useState(false);
  const dragDepthRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const autoLaunchTriggeredRef = useRef(false);
  const resolvingEpochRef = useRef(0);

  const inlineImageCount = useMemo(
    () => items.filter((it) => Boolean(it.imageUrl?.startsWith('data:image/'))).length,
    [items]
  );
  const maxInlineForSession = isAuthenticated
    ? MAX_ROOM_INLINE_IMAGES
    : MAX_GUEST_ROOM_INLINE_IMAGES;

  const tiersModified = useMemo(
    () =>
      tiers.some((t, idx) => {
        const def = DEFAULT_TIER_CONFIGS[idx];
        return (
          !def ||
          t.label !== def.label ||
          t.subtitle !== def.subtitle ||
          t.color.toUpperCase() !== def.color.toUpperCase()
        );
      }),
    [tiers]
  );

  // Close direct-click tier popover on Escape or outside click
  useEffect(() => {
    if (!editingTierKey) return;
    const onMouseDown = (e: MouseEvent) => {
      if (tierWrapRef.current && !tierWrapRef.current.contains(e.target as Node)) {
        setEditingTierKey(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingTierKey(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [editingTierKey]);

  const hydrateMissingPhotos = useCallback((targetItems: DraftItem[], silent = true) => {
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
    setResolvingImages(true);
    void api
      .resolveImages(stillMissing.slice(0, 40))
      .then((res) => {
        saveCachedWikiImages(res.images);
        if (epoch !== resolvingEpochRef.current) return;
        let resolvedCount = 0;
        setItems((prev) =>
          prev.map((it) => {
            if (it.imageUrl) return it;
            const found = res.images[it.name];
            if (found) {
              resolvedCount += 1;
              return { ...it, imageUrl: found };
            }
            return it;
          })
        );
        if (!silent) {
          setStatusMsg(
            resolvedCount > 0
              ? `Auto-filled ${resolvedCount} item photos.`
              : 'No additional photos matched. Click any tile to search or drop images.'
          );
        }
      })
      .catch(() => {
        // Non-blocking background hydration
      })
      .finally(() => {
        if (epoch === resolvingEpochRef.current) {
          setResolvingImages(false);
        }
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
    (id: string) => {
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
      setItems(nextItems);
      setError(null);
      setStatusMsg(`Loaded ${pack.items.length} contenders from "${pack.title}".`);
      if (autoPhotos) {
        hydrateMissingPhotos(nextItems, true);
      }
    },
    [autoPhotos, hydrateMissingPhotos]
  );

  const loadBlankCanvas = useCallback((initialTitle = '') => {
    setTemplateValue('custom');
    setTitle(initialTitle.trim().slice(0, 90));
    setDescription('');
    setCategory('Custom');
    setPackId(null);
    setSourcePackId(null);
    setClonedFromCode(null);
    setItems([]);
    setError(null);
    setStatusMsg('Blank canvas ready. Drop photos, paste from clipboard, or search below.');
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

  // Load initial draft, custom blank canvas, pack (or legacy ?suggestion=), or cloned room
  useEffect(() => {
    let cancelled = false;
    const paramPack = searchParams.get('pack') || searchParams.get('suggestion');
    const paramClone = searchParams.get('clone');
    const paramCustom = searchParams.get('custom');
    const paramTitle = searchParams.get('title') || '';
    const hasPendingLaunch =
      typeof window !== 'undefined' && window.sessionStorage.getItem(PENDING_LAUNCH_KEY) === '1';

    async function init() {
      if (hasPendingLaunch) {
        const draft = await loadCreateDraft();
        if (cancelled) return;
        if (draft) {
          setTitle(draft.title);
          setDescription(draft.description);
          setCategory(draft.category);
          setPackId(draft.packId);
          setSourcePackId(draft.packId);
          setTemplateValue(draft.packId ? `pack:${draft.packId}` : 'custom');
          setClonedFromCode(draft.clonedFromCode);
          setTimerSeconds(draft.timerSeconds);
          setStartTimerImmediately(draft.startTimerImmediately);
          setAutoRevealWhenAllLocked(draft.autoRevealWhenAllLocked);
          setAutoRevealMinPlayers(draft.autoRevealMinPlayers ?? 2);
          setIsPublic(draft.isPublic);
          setTiers(draft.tiers);
          setItems(draft.items);
          setDraftReady(true);
          return;
        }
      }

      if (paramClone) {
        try {
          const { room } = await api.getRoom(paramClone, false);
          if (cancelled) return;
          setTitle(room.title);
          setDescription(room.description);
          setCategory(room.category);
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
          setIsPublic(room.isPublic);
          setItems(
            room.items.map((it, idx) => ({
              localId: `clone-${idx}-${it.id}`,
              id: it.id,
              name: it.name,
              subtitle: it.subtitle,
              imageUrl: it.imageUrl,
              imageFit: it.imageFit,
            }))
          );
          setStatusMsg(`Cloned setup from room #${room.code}.`);
        } catch {
          if (!cancelled) loadPack('fast-food-chains');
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
        loadPack(paramPack);
        setDraftReady(true);
        return;
      }

      const savedDraft = await loadCreateDraft();
      if (cancelled) return;
      if (savedDraft && savedDraft.items.length > 0) {
        setTitle(savedDraft.title);
        setDescription(savedDraft.description);
        setCategory(savedDraft.category);
        setPackId(savedDraft.packId);
        setSourcePackId(savedDraft.packId);
        setTemplateValue(savedDraft.packId ? `pack:${savedDraft.packId}` : 'custom');
        setClonedFromCode(savedDraft.clonedFromCode);
        setTimerSeconds(savedDraft.timerSeconds);
        setStartTimerImmediately(savedDraft.startTimerImmediately);
        setAutoRevealWhenAllLocked(savedDraft.autoRevealWhenAllLocked);
        setAutoRevealMinPlayers(savedDraft.autoRevealMinPlayers ?? 2);
        setIsPublic(savedDraft.isPublic);
        setTiers(savedDraft.tiers);
        setItems(savedDraft.items);
        setDraftReady(true);
        return;
      }

      loadPack('fast-food-chains');
      setDraftReady(true);
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, [loadBlankCanvas, loadPack, searchParams]);

  // Debounced auto-save draft to IndexedDB (survives browser reloads & OAuth redirects)
  useEffect(() => {
    if (!draftReady) return;
    const timer = window.setTimeout(() => {
      void saveCreateDraft({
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
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    autoRevealMinPlayers,
    autoRevealWhenAllLocked,
    category,
    clonedFromCode,
    description,
    draftReady,
    isPublic,
    items,
    packId,
    startTimerImmediately,
    tiers,
    timerSeconds,
    title,
  ]);

  const existingNames = useMemo(
    () => new Set(items.map((it) => it.name.trim().toLowerCase())),
    [items]
  );

  // Batch multi-file image compression & ingest (drag-drop, file picker, or clipboard paste)
  const ingestImageFiles = useCallback(
    async (rawFiles: File[]) => {
      const validFiles = rawFiles.filter(isSupportedImageFile);
      if (validFiles.length === 0) {
        setError('Drop or select PNG, JPG, WebP, or GIF image files (SVG blocked).');
        return;
      }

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
        try {
          const compressed = await compressTileImageFile(file, {
            fit: 'cover',
            expectedInlineCount: expectedTotalInline,
          });
          let baseName = file.name
            ? smartTitleFromFilename(file.name)
            : `Image ${items.length + added.length + 1}`;
          if (!baseName) baseName = `Image ${items.length + added.length + 1}`;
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
        setStatusMsg(
          skipped > 0
            ? `Added ${added.length} compressed photos (${skipped} skipped).`
            : `Added ${added.length} compressed ${added.length === 1 ? 'photo' : 'photos'} (160×160 WebP).`
        );
      } else if (skipped > 0) {
        setError('Could not process the dropped images. Use PNG, JPG, WebP, or GIF.');
      }
    },
    [inlineImageCount, items]
  );

  // Global clipboard paste handler (images OR multi-line text list when not inside an input)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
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

      // Paste multi-line list directly anywhere outside text inputs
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
              setStatusMsg(`Pasted ${added.length} contenders from clipboard.`);
              if (autoPhotos) hydrateMissingPhotos(next, true);
            }
          }
        }
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [autoPhotos, hydrateMissingPhotos, ingestImageFiles, items]);

  // Whole-page drag-and-drop image overlay handlers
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
      setError('Maximum 40 items per room.');
      return;
    }
    if (existingNames.has(clean.toLowerCase())) {
      setError(`"${clean}" is already in this room pool.`);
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
    if (autoPhotos && !entry.imageUrl) {
      hydrateMissingPhotos([newItem], true);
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
      setStatusMsg(`Imported ${added.length} contenders.`);
      if (autoPhotos) {
        hydrateMissingPhotos(next, true);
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
      setError('Add at least 4 contenders to launch a war room (12–30 recommended).');
      return;
    }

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
        autoRevealMinPlayers,
        isPublic,
        tiers,
        items,
      });
      window.sessionStorage.setItem(PENDING_LAUNCH_KEY, '1');
      openAuthModal(
        `Your ${items.length} contenders (${inlineImageCount} uploaded photos) are saved. Sign in free to host rooms with up to 40 uploaded photos.`
      );
      return;
    }

    setSubmitting(true);
    try {
      const payloadItems: Array<
        Pick<TierItem, 'name' | 'subtitle' | 'imageUrl' | 'imageFit'> & { id?: string }
      > = items.map((it) => ({
        ...(it.id ? { id: it.id } : {}),
        name: it.name.trim() || 'Item',
        ...(it.subtitle ? { subtitle: it.subtitle } : {}),
        ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
        ...(it.imageFit ? { imageFit: it.imageFit } : {}),
      }));

      const resolvedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
      const effectivePackId =
        sourcePackId && isUnmodifiedPack(resolvedPack, items, tiersModified)
          ? sourcePackId
          : null;

      const { room } = await api.createRoom({
        title: title.trim() || 'Custom Tier Brawl',
        description: description.trim(),
        category: category.trim() || 'Custom',
        packId: effectivePackId,
        isPublic: isAuthenticated ? isPublic : false,
        // Signed-in hosts always use their account username; guests can optionally type a display name
        hostDisplayName: isAuthenticated
          ? undefined
          : guestHostName.trim() || undefined,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        autoRevealMinPlayers,
        tiers,
        items: payloadItems,
        clonedFromCode,
      });

      window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
      await clearCreateDraft();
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
          autoRevealMinPlayers,
          isPublic,
          tiers,
          items,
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await launchRoomNow();
  };

  const handleRankSoloNow = async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to rank this board solo.');
      return;
    }
    const matchedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
    if (matchedPack && isUnmodifiedPack(matchedPack, items, tiersModified)) {
      navigate(`/solo/${matchedPack.slug}`);
      return;
    }
    await saveCustomSoloBoard({
      title: title.trim() || 'Custom Tier List',
      category: category.trim() || 'Custom',
      sourcePackId,
      tiers,
      items,
    });
    navigate('/solo/custom');
  };

  const editingItem = editingImageIdx !== null ? items[editingImageIdx] ?? null : null;
  const activeTierObj = editingTierKey
    ? tiers.find((t) => t.key === editingTierKey) ?? null
    : null;
  const activeTierIdx = editingTierKey
    ? tiers.findIndex((t) => t.key === editingTierKey)
    : -1;

  return (
    <div
      className={`container page-pad create-page ${isDragHovering ? 'is-drag-hovering' : ''}`}
      onDragEnter={handlePageDragEnter}
      onDragOver={handlePageDragOver}
      onDragLeave={handlePageDragLeave}
      onDrop={handlePageDrop}
    >
      {isDragHovering && (
        <div className="page-drop-overlay" aria-live="polite">
          <div className="page-drop-card">
            <Upload size={34} aria-hidden="true" />
            <strong>Drop photos to add contenders</strong>
            <span>Auto-compressed to crisp 160×160 WebP tiles · Up to 40 items</span>
          </div>
        </div>
      )}

      <div className="page-head-row">
        <div>
          <h1 className="page-title">Build a Tier List</h1>
          <p className="page-sub">
            Drop images, paste from clipboard, or pick a template. Host live with friends or rank
            solo right away.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={handleSurpriseTopic}>
          <Shuffle size={15} aria-hidden="true" />
          <span>Surprise Topic</span>
        </button>
      </div>

      <form className="create-studio-grid" onSubmit={(e) => void handleCreate(e)}>
        {/* PRIMARY COLUMN (65%): Visual Contender Studio */}
        <section className="panel-card studio-primary-col">
          <div className="panel-head">
            <h2>
              Contenders <span className="mono-dim">({items.length}/40)</span>
            </h2>
            <div className="pool-head-actions">
              <label className="btn btn-secondary btn-xs upload-label">
                <Upload size={13} aria-hidden="true" />
                <span>Upload Photos</span>
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void ingestImageFiles(files);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>

              <button
                type="button"
                className={`btn btn-xs ${autoPhotos ? 'btn-secondary' : 'btn-ghost'}`}
                aria-pressed={autoPhotos}
                onClick={() => {
                  const next = !autoPhotos;
                  setAutoPhotos(next);
                  if (next) hydrateMissingPhotos(items, false);
                }}
              >
                <Wand2 size={13} aria-hidden="true" />
                <span>
                  {resolvingImages ? 'Fetching…' : `Auto-Photos: ${autoPhotos ? 'ON' : 'OFF'}`}
                </span>
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setShowBulkPaste((v) => !v)}
              >
                <ListPlus size={13} aria-hidden="true" />
                <span>Paste List</span>
              </button>

              {items.length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => {
                    setItems([]);
                    setPackId(null);
                    setSourcePackId(null);
                    setTemplateValue('custom');
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <ItemAutocomplete
            onSelect={handleAddItem}
            existingNames={existingNames}
            placeholder="Search any franchise, movie, brand, or type a contender…"
          />

          {/* Compact Drop Bar + Live Photo Upload Budget Meter */}
          <div className="studio-drop-strip">
            <label className="studio-drop-trigger">
              <ImagePlus size={16} aria-hidden="true" />
              <span>
                <strong>Drop photos anywhere</strong>, press <kbd>Ctrl+V</kbd> to paste images, or{' '}
                <u>browse files</u>
              </span>
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) void ingestImageFiles(files);
                  e.target.value = '';
                }}
                className="sr-only"
              />
            </label>

            <div className="photo-budget-pill">
              <span className="mono-dim">
                {batchProgress
                  ? `Compressing ${batchProgress.done}/${batchProgress.total}…`
                  : `${inlineImageCount}/${maxInlineForSession} uploaded`}
              </span>
              {!isAuthenticated && inlineImageCount > 0 && (
                <button
                  type="button"
                  className="text-link-btn budget-upgrade-link"
                  onClick={() =>
                    openAuthModal('Sign in free to upload up to 40 photos and save boards forever.')
                  }
                >
                  40 free w/ sign-in
                </button>
              )}
            </div>
          </div>

          {showBulkPaste && (
            <div className="bulk-paste-box">
              <label className="field">
                <span>Paste one contender per line (or comma-separated)</span>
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

          {statusMsg && (
            <p className="status-banner" role="status">
              <Check size={14} aria-hidden="true" /> {statusMsg}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          {/* Visual 112x112 Contender Card Grid */}
          {items.length === 0 ? (
            <div className="studio-empty-stage">
              <ImagePlus size={30} aria-hidden="true" />
              <strong>Your board is empty</strong>
              <p>
                Drop a folder of images here, paste from clipboard, search above, or choose a
                Template on the right.
              </p>
            </div>
          ) : (
            <div className="studio-card-grid">
              {items.map((item, idx) => {
                const jewel =
                  JEWEL_CARD_PALETTE[hashName(item.name) % JEWEL_CARD_PALETTE.length]!;
                const isContain = item.imageFit === 'contain';
                return (
                  <div key={item.localId} className="studio-item-card">
                    <div
                      className={`studio-card-art ${item.imageUrl ? 'has-image' : 'is-empty'} ${
                        isContain ? 'is-fit-contain' : ''
                      }`}
                      style={
                        !item.imageUrl
                          ? ({
                              '--tile-jewel-bg': jewel.bg,
                              '--tile-jewel-accent': jewel.accent,
                            } as React.CSSProperties)
                          : undefined
                      }
                    >
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                        />
                      ) : (
                        <button
                          type="button"
                          className="studio-add-art-btn"
                          onClick={() => setEditingImageIdx(idx)}
                          aria-label={`Add photo for ${item.name}`}
                        >
                          <span className="tile-jewel-rail" aria-hidden="true" />
                          <ImageIcon size={18} aria-hidden="true" />
                          <span>Add Photo</span>
                        </button>
                      )}

                      <div className="studio-card-overlay-tools">
                        <button
                          type="button"
                          className="studio-mini-btn"
                          onClick={() => setEditingImageIdx(idx)}
                          title="Search, upload, or crop photo"
                          aria-label={`Change photo for ${item.name}`}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </button>
                        {item.imageUrl && (
                          <button
                            type="button"
                            className="studio-mini-btn"
                            onClick={() => {
                              setItems((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        imageFit: row.imageFit === 'contain' ? 'cover' : 'contain',
                                      }
                                    : row
                                )
                              );
                            }}
                            title={isContain ? 'Switch to Fill crop' : 'Switch to Logo Fit'}
                            aria-label={`Toggle image fit for ${item.name}`}
                          >
                            {isContain ? (
                              <Maximize2 size={12} aria-hidden="true" />
                            ) : (
                              <Minimize2 size={12} aria-hidden="true" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          className="studio-mini-btn is-danger"
                          onClick={() => {
                            setItems((prev) => prev.filter((_, i) => i !== idx));
                            setPackId(null);
                            setTemplateValue('custom');
                          }}
                          title={`Remove ${item.name}`}
                          aria-label={`Remove ${item.name}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <input
                      type="text"
                      className="studio-card-name-input"
                      value={item.name}
                      maxLength={80}
                      aria-label={`Contender ${idx + 1} name`}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, id: undefined, name: val } : row
                          )
                        );
                        setPackId(null);
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* Action Bar: Host Live OR Rank Solo Immediately */}
          <div className="create-submit-bar">
            <div className="create-submit-meta">
              <span className="mono-dim">
                {items.length < 4
                  ? `Add ${4 - items.length} more to start`
                  : `${items.length} contenders ready`}
              </span>
              {!isAuthenticated && (
                <span className="guest-host-note">
                  No sign-up needed. Guest rooms stay live 30 days.{' '}
                  <button
                    type="button"
                    className="text-link-btn"
                    onClick={() => openAuthModal('Sign in to save boards permanently & list publicly.')}
                  >
                    Sign in
                  </button>
                </span>
              )}
            </div>

            <div className="create-submit-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={submitting || items.length < 4}
                onClick={() => void handleRankSoloNow()}
              >
                <Play size={15} aria-hidden="true" />
                <span>Rank Solo</span>
              </button>

              <button
                type="submit"
                className="btn btn-primary btn-lg"
                disabled={submitting || items.length < 4}
              >
                <Rocket size={17} aria-hidden="true" />
                <span>{submitting ? 'Launching…' : 'Launch War Room'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* SIDEBAR COLUMN (35%): Unified Template, Rules & Direct-Click Tiers */}
        <aside className="studio-sidebar-col">
          <section className="panel-card">
            <div className="panel-head">
              <h2>Setup &amp; Rules</h2>
              {isAuthenticated && user?.displayName && (
                <span className="mono-dim">Host: {user.displayName}</span>
              )}
            </div>

            {/* Unified Categorized Template Picker (All 30 Packs + Blank Custom) */}
            <label className="field">
              <span>Template</span>
              <select
                value={templateValue}
                onChange={(e) => handleUnifiedTemplateChange(e.target.value)}
              >
                <option value="custom">Start Blank / Custom</option>
                {packsByCategory.map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.packs.map((p) => (
                      <option key={p.id} value={`pack:${p.id}`}>
                        {p.title} ({p.items.length} items)
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Board Title</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={90}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Greatest Fast Food Chains"
              />
            </label>

            <div className={isAuthenticated ? '' : 'two-col-fields'}>
              {!isAuthenticated && (
                <label className="field">
                  <span>Your Name</span>
                  <input
                    type="text"
                    maxLength={32}
                    value={guestHostName}
                    onChange={(e) => setGuestHostName(e.target.value)}
                    placeholder="Host"
                  />
                </label>
              )}

              <label className="field">
                <span>Category</span>
                <input
                  type="text"
                  maxLength={40}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Food & Drink"
                />
              </label>
            </div>

            <div className="field">
              <span>
                <Timer size={14} aria-hidden="true" /> Countdown
              </span>
              <div className="timer-pills">
                {TIMER_PRESETS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    className={`timer-pill ${timerSeconds === sec ? 'is-active' : ''}`}
                    onClick={() => setTimerSeconds(sec)}
                  >
                    {sec === 0 ? 'Untimed' : sec === 90 ? '90s' : `${sec / 60}m`}
                  </button>
                ))}
              </div>
              {timerSeconds > 0 && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={startTimerImmediately}
                    onChange={(e) => setStartTimerImmediately(e.target.checked)}
                  />
                  <span>Start clock immediately</span>
                </label>
              )}
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoRevealWhenAllLocked}
                onChange={(e) => setAutoRevealWhenAllLocked(e.target.checked)}
              />
              <span>Auto-reveal once everyone locks in</span>
            </label>

            {autoRevealWhenAllLocked && (
              <label className="field inline-min-players">
                <span>Wait for at least</span>
                <select
                  value={autoRevealMinPlayers}
                  onChange={(e) => setAutoRevealMinPlayers(Number(e.target.value))}
                >
                  {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      {n} players
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className={`checkbox-row ${!isAuthenticated ? 'is-muted-option' : ''}`}>
              <input
                type="checkbox"
                checked={isAuthenticated ? isPublic : false}
                disabled={!isAuthenticated}
                onChange={(e) => setIsPublic(e.target.checked)}
              />
              <span>
                List publicly after reveal
                {!isAuthenticated && (
                  <em className="inline-hint-note"> (sign in to publish)</em>
                )}
              </span>
            </label>
          </section>

          {/* Direct-Click Interactive Tier Chips + Anchored Popover */}
          <section className="panel-card">
            <div className="panel-head">
              <h2>
                <Palette size={15} aria-hidden="true" /> Tiers
              </h2>
              {tiersModified ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => {
                    setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
                    setEditingTierKey(null);
                  }}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Reset</span>
                </button>
              ) : (
                <span className="mono-dim">Click any tier to edit</span>
              )}
            </div>

            <div ref={tierWrapRef} className="tier-chips-anchor-wrap">
              <div className="tier-preview-strip" role="group" aria-label="Customize tiers">
                {tiers.map((t) => {
                  const isEditing = editingTierKey === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      className={`tier-preview-chip is-interactive ${isEditing ? 'is-editing' : ''}`}
                      style={
                        {
                          backgroundColor: t.color,
                          color: t.textColor,
                          anchorName: `--tier-chip-${t.key}`,
                        } as React.CSSProperties
                      }
                      aria-expanded={isEditing}
                      aria-label={`Edit ${t.label} tier`}
                      onClick={() =>
                        setEditingTierKey((prev) => (prev === t.key ? null : t.key))
                      }
                    >
                      <span>{t.label}</span>
                      <Pencil size={10} className="tier-chip-pencil" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>

              {activeTierObj && activeTierIdx >= 0 && (
                <div
                  className="tier-inline-popover"
                  role="region"
                  aria-label={`Edit ${activeTierObj.key} tier`}
                  style={
                    {
                      positionAnchor: `--tier-chip-${activeTierObj.key}`,
                    } as React.CSSProperties
                  }
                >
                  <div className="tier-popover-head">
                    <span className="mono-dim">
                      <Sparkles size={12} aria-hidden="true" /> Editing {activeTierObj.key}-Tier
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => setEditingTierKey(null)}
                      aria-label="Close tier editor"
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="two-col-fields">
                    <label className="field">
                      <span>Label</span>
                      <input
                        type="text"
                        maxLength={12}
                        value={activeTierObj.label}
                        onChange={(e) => {
                          const val = e.target.value;
                          setTiers((prev) =>
                            prev.map((row, i) =>
                              i === activeTierIdx ? { ...row, label: val } : row
                            )
                          );
                        }}
                      />
                    </label>

                    <label className="field">
                      <span>Subtitle</span>
                      <input
                        type="text"
                        maxLength={18}
                        value={activeTierObj.subtitle}
                        placeholder="e.g. GOAT"
                        onChange={(e) => {
                          const val = e.target.value;
                          setTiers((prev) =>
                            prev.map((row, i) =>
                              i === activeTierIdx ? { ...row, subtitle: val } : row
                            )
                          );
                        }}
                      />
                    </label>
                  </div>

                  <div className="tier-popover-colors">
                    <span className="mono-dim">Color</span>
                    <div className="color-swatches-mini">
                      {TIER_COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`swatch-dot ${
                            activeTierObj.color.toUpperCase() === hex.toUpperCase()
                              ? 'is-selected'
                              : ''
                          }`}
                          style={{ backgroundColor: hex }}
                          aria-label={`Set ${activeTierObj.key} tier color to ${hex}`}
                          onClick={() =>
                            setTiers((prev) =>
                              prev.map((row, i) =>
                                i === activeTierIdx
                                  ? { ...row, color: hex, textColor: pickContrastInk(hex) }
                                  : row
                              )
                            )
                          }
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
                        }}
                      />
                    </div>
                  </div>

                  <div className="tier-popover-foot">
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => {
                        const def = DEFAULT_TIER_CONFIGS[activeTierIdx];
                        if (!def) return;
                        setTiers((prev) =>
                          prev.map((row, i) => (i === activeTierIdx ? { ...def } : row))
                        );
                      }}
                    >
                      Reset {activeTierObj.key}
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
            </div>
          </section>
        </aside>
      </form>

      {editingItem && editingImageIdx !== null && (
        <ImageCropModal
          open={true}
          itemName={editingItem.name}
          currentImageUrl={editingItem.imageUrl}
          currentImageFit={editingItem.imageFit}
          expectedInlineCount={Math.max(inlineImageCount, 12)}
          onSave={(imageUrl, imageFit) => {
            setItems((prev) =>
              prev.map((row, idx) =>
                idx === editingImageIdx ? { ...row, imageUrl, imageFit } : row
              )
            );
          }}
          onClose={() => setEditingImageIdx(null)}
        />
      )}
    </div>
  );
}
