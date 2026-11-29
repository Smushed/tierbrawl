import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Check,
  Image as ImageIcon,
  ListPlus,
  Lock,
  Palette,
  Rocket,
  Shuffle,
  SlidersHorizontal,
  Timer,
  Trash2,
  Wand2,
} from 'lucide-react';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { getSuggestionById, GROUP_SUGGESTIONS } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  TIER_COLOR_SWATCHES,
  TIMER_PRESETS,
  type TierConfig,
  type TierItem,
  type TimerPreset,
} from '../../../shared/types';
import { ImageCropModal } from '../components/ImageCropModal';
import { ItemAutocomplete } from '../components/ItemAutocomplete';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';

function pickTextColor(hex: string): string {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? '#090B10' : '#FFFFFF';
}

interface DraftItem {
  localId: string;
  id?: string;
  name: string;
  subtitle?: string;
  imageUrl?: string;
}

export function CreateRoomPage() {
  const { user, isAuthenticated, openAuthModal } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [title, setTitle] = useState('Fast Food Chains');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Food & Drink');
  const [packId, setPackId] = useState<string | null>('fast-food-chains');
  const [clonedFromCode, setClonedFromCode] = useState<string | null>(null);
  const [hostDisplayName, setHostDisplayName] = useState('');
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(180);
  const [startTimerImmediately, setStartTimerImmediately] = useState(false);
  const [autoRevealWhenAllLocked, setAutoRevealWhenAllLocked] = useState(true);
  const [isPublic, setIsPublic] = useState(false);
  const [tiers, setTiers] = useState<TierConfig[]>(() => structuredClone(DEFAULT_TIER_CONFIGS));
  const [items, setItems] = useState<DraftItem[]>([]);

  const [showTierEditor, setShowTierEditor] = useState(false);
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [editingImageIdx, setEditingImageIdx] = useState<number | null>(null);
  const [resolvingImages, setResolvingImages] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (user?.displayName && !hostDisplayName) {
      setHostDisplayName(user.displayName);
    }
  }, [hostDisplayName, user?.displayName]);

  const loadPack = (id: string) => {
    const pack = getStarterPack(id);
    if (!pack) return;
    setTitle(pack.title);
    setDescription(pack.tagline);
    setCategory(pack.category);
    setPackId(pack.id);
    setClonedFromCode(null);
    setItems(
      pack.items.map((it, idx) => ({
        localId: `seed-${idx}-${it.id}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
      }))
    );
    setStatusMsg(`Loaded ${pack.items.length} contenders from "${pack.title}".`);
  };

  const loadSuggestion = (id: string) => {
    const sug = getSuggestionById(id);
    if (!sug) return;
    setTitle(sug.title);
    setDescription(sug.tagline);
    setCategory(sug.category);
    setPackId(null);
    setClonedFromCode(null);
    setTimerSeconds(sug.timerSeconds);
    setItems(
      sug.items.map((name, idx) => ({
        localId: `sug-${idx}-${name}`,
        name,
      }))
    );
    setStatusMsg(`Loaded ${sug.items.length} items from "${sug.title}".`);
  };

  // Load initial pack, suggestion, or cloned room from URL query
  useEffect(() => {
    const paramPack = searchParams.get('pack');
    const paramSug = searchParams.get('suggestion');
    const paramClone = searchParams.get('clone');

    if (paramClone) {
      void api
        .getRoom(paramClone, false)
        .then(({ room }) => {
          setTitle(room.title);
          setDescription(room.description);
          setCategory(room.category);
          setPackId(room.packId);
          setClonedFromCode(room.code);
          setTiers(structuredClone(room.tiers));
          setTimerSeconds((TIMER_PRESETS.includes(room.timerSeconds as TimerPreset)
            ? room.timerSeconds
            : 0) as TimerPreset);
          setIsPublic(room.isPublic);
          setItems(
            room.items.map((it, idx) => ({
              localId: `clone-${idx}-${it.id}`,
              id: it.id,
              name: it.name,
              subtitle: it.subtitle,
              imageUrl: it.imageUrl,
            }))
          );
          setStatusMsg(`Cloned setup from room #${room.code}.`);
        })
        .catch(() => loadPack('fast-food-chains'));
      return;
    }

    if (paramSug && getSuggestionById(paramSug)) {
      loadSuggestion(paramSug);
      return;
    }

    if (paramPack && getStarterPack(paramPack)) {
      loadPack(paramPack);
      return;
    }

    loadPack('fast-food-chains');
  }, [searchParams]);

  const existingNames = useMemo(
    () => new Set(items.map((it) => it.name.trim().toLowerCase())),
    [items]
  );

  const handleAddItem = (entry: { name: string; subtitle?: string; imageUrl?: string }) => {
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
    setPackId(null); // Custom pool diverges from pure starter pack
    setItems((prev) => [
      ...prev,
      {
        localId: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: clean,
        subtitle: entry.subtitle,
        imageUrl: entry.imageUrl,
      },
    ]);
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
      setItems((prev) => [...prev, ...added]);
      setPackId(null);
      setBulkText('');
      setShowBulkPaste(false);
      setStatusMsg(`Imported ${added.length} items into the pool.`);
    }
  };

  const handleAutoFillImages = async () => {
    const missing = items.filter((it) => !it.imageUrl);
    if (missing.length === 0) {
      setStatusMsg('Every item already has an image.');
      return;
    }
    setResolvingImages(true);
    setError(null);
    try {
      // Support full 40-item pools by chunking at the API's 36-query limit
      const combinedImages: Record<string, string | null> = {};
      for (let i = 0; i < missing.length; i += 36) {
        const queries = missing.slice(i, i + 36).map((m) => m.name);
        const res = await api.resolveImages(queries);
        Object.assign(combinedImages, res.images);
      }
      let resolvedCount = 0;
      setItems((prev) =>
        prev.map((it) => {
          if (it.imageUrl) return it;
          const found = combinedImages[it.name];
          if (found) {
            resolvedCount += 1;
            return { ...it, imageUrl: found };
          }
          return it;
        })
      );
      setStatusMsg(
        resolvedCount > 0
          ? `Auto-resolved ${resolvedCount} item thumbnails from Wikimedia.`
          : 'No additional Wikimedia thumbnails matched — you can upload custom images on any item.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image auto-fill failed.');
    } finally {
      setResolvingImages(false);
    }
  };

  const handleSurpriseTopic = () => {
    const usePack = Math.random() < 0.5;
    if (usePack) {
      const pick = STARTER_PACKS[Math.floor(Math.random() * STARTER_PACKS.length)]!;
      loadPack(pick.id);
    } else {
      const pick = GROUP_SUGGESTIONS[Math.floor(Math.random() * GROUP_SUGGESTIONS.length)]!;
      loadSuggestion(pick.id);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isAuthenticated) {
      openAuthModal('Sign in as the host to launch your multiplayer war room (friends join free with zero signup).');
      return;
    }

    if (items.length < 4) {
      setError('Add at least 4 items to launch a war room (15–30 recommended).');
      return;
    }

    setSubmitting(true);
    try {
      const payloadItems: Array<Pick<TierItem, 'name' | 'subtitle' | 'imageUrl'> & { id?: string }> =
        items.map((it) => ({
          ...(it.id ? { id: it.id } : {}),
          name: it.name,
          ...(it.subtitle ? { subtitle: it.subtitle } : {}),
          ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
        }));

      const { room } = await api.createRoom({
        title: title.trim(),
        description: description.trim(),
        category: category.trim() || 'Custom',
        packId,
        isPublic,
        hostDisplayName: hostDisplayName.trim() || undefined,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        tiers,
        items: payloadItems,
        clonedFromCode,
      });

      navigate(`/r/${room.code}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not create room.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const editingItem = editingImageIdx !== null ? items[editingImageIdx] ?? null : null;

  return (
    <div className="container page-pad create-page">
      <div className="page-head-row">
        <div>
          <span className="eyebrow-tag">HOST SETUP • 30-SECOND LAUNCH</span>
          <h1 className="page-title">Build a Blind Tier-List War Room</h1>
          <p className="page-sub">
            Pick a starter pack, paste 15–30 custom contenders, customize your S–F rows, and drop
            the 6-character link to your squad.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={handleSurpriseTopic}>
          <Shuffle size={15} aria-hidden="true" />
          <span>Surprise Topic</span>
        </button>
      </div>

      {!isAuthenticated && (
        <div className="host-auth-callout">
          <div>
            <strong>
              <Lock size={15} aria-hidden="true" /> Host Sign-In Required to Launch
            </strong>
            <p>
              You can configure your board right now, then sign in once to generate the live invite
              link. Your invited friends NEVER need an account.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openAuthModal('Sign in to host rooms and archive your boards.')}
          >
            Sign In to Host
          </button>
        </div>
      )}

      <form className="create-grid" onSubmit={(e) => void handleCreate(e)}>
        {/* Left column: Room settings + Presets */}
        <div className="create-left-col">
          <section className="panel-card">
            <div className="panel-head">
              <h2>1. TOPIC &amp; RULES</h2>
              <span className="mono-dim">{items.length}/40 items</span>
            </div>

            <div className="preset-picker-row">
              <label className="field">
                <span>Load Curated Starter Pack</span>
                <select
                  value={packId ?? ''}
                  onChange={(e) => {
                    if (e.target.value) loadPack(e.target.value);
                  }}
                >
                  <option value="">Custom Topic / Manual</option>
                  {STARTER_PACKS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.items.length} items)
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Or Group Chat Topic</span>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) loadSuggestion(e.target.value);
                  }}
                >
                  <option value="">Pick a debate starter…</option>
                  {GROUP_SUGGESTIONS.map((s) => (
                    <option key={s.id} value={s.id}>
                      [{s.category}] {s.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="field">
              <span>War Room Title</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={90}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Greatest Fast Food Chains of All Time"
              />
            </label>

            <div className="two-col-fields">
              <label className="field">
                <span>Your Host Nickname</span>
                <input
                  type="text"
                  maxLength={32}
                  value={hostDisplayName}
                  onChange={(e) => setHostDisplayName(e.target.value)}
                  placeholder={user?.displayName || 'Commissioner'}
                />
              </label>

              <label className="field">
                <span>Category Tag</span>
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
                <Timer size={14} aria-hidden="true" /> Countdown Clock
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
                  <span>Start clock immediately (off = start once squad joins)</span>
                </label>
              )}
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoRevealWhenAllLocked}
                onChange={(e) => setAutoRevealWhenAllLocked(e.target.checked)}
              />
              <span>
                Auto-reveal consensus when everyone in the room locks in (uncheck to wait for host
                manual Reveal)
              </span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
              />
              <span>
                Allow public discovery &amp; search indexing once consensus is revealed (private /
                unlisted by default)
              </span>
            </label>
          </section>

          {/* Customizable Tier Labels & Colors */}
          <section className="panel-card">
            <div className="panel-head">
              <h2>
                <Palette size={15} aria-hidden="true" /> 2. TIER LABELS &amp; COLORS
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setShowTierEditor((v) => !v)}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
                <span>{showTierEditor ? 'Hide Editor' : 'Customize S–F'}</span>
              </button>
            </div>

            <div className="tier-preview-strip">
              {tiers.map((t) => (
                <span
                  key={t.key}
                  className="tier-preview-chip"
                  style={{ backgroundColor: t.color, color: t.textColor }}
                >
                  {t.label}
                </span>
              ))}
            </div>

            {showTierEditor && (
              <div className="tier-custom-list">
                {tiers.map((t, idx) => (
                  <div key={t.key} className="tier-custom-row">
                    <span
                      className="tier-custom-badge"
                      style={{ backgroundColor: t.color, color: t.textColor }}
                    >
                      {t.key}
                    </span>
                    <input
                      type="text"
                      maxLength={12}
                      value={t.label}
                      aria-label={`Label for ${t.key} tier`}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTiers((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, label: val } : row))
                        );
                      }}
                    />
                    <input
                      type="text"
                      maxLength={18}
                      value={t.subtitle}
                      placeholder="Subtitle"
                      aria-label={`Subtitle for ${t.key} tier`}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTiers((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, subtitle: val } : row))
                        );
                      }}
                    />
                    <div className="color-swatches-mini">
                      {TIER_COLOR_SWATCHES.slice(0, 6).map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`swatch-dot ${t.color === hex ? 'is-selected' : ''}`}
                          style={{ backgroundColor: hex }}
                          aria-label={`Set ${t.key} tier color to ${hex}`}
                          onClick={() =>
                            setTiers((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, color: hex, textColor: pickTextColor(hex) }
                                  : row
                              )
                            )
                          }
                        />
                      ))}
                      <input
                        type="color"
                        value={t.color}
                        aria-label={`Custom color for ${t.key} tier`}
                        onChange={(e) => {
                          const hex = e.target.value;
                          setTiers((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, color: hex, textColor: pickTextColor(hex) }
                                : row
                            )
                          );
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right column: Contender Pool + Autocomplete + Images */}
        <div className="create-right-col">
          <section className="panel-card">
            <div className="panel-head">
              <h2>3. CONTENDER POOL ({items.length})</h2>
              <div className="pool-head-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={resolvingImages || items.length === 0}
                  onClick={() => void handleAutoFillImages()}
                >
                  <Wand2 size={13} aria-hidden="true" />
                  <span>{resolvingImages ? 'Fetching…' : 'Auto-Fill Photos'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setShowBulkPaste((v) => !v)}
                >
                  <ListPlus size={13} aria-hidden="true" />
                  <span>Bulk Paste</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  disabled={items.length === 0}
                  onClick={() => {
                    setItems([]);
                    setPackId(null);
                    setDescription('');
                  }}
                >
                  Clear All
                </button>
              </div>
            </div>

            <ItemAutocomplete onSelect={handleAddItem} existingNames={existingNames} />

            {showBulkPaste && (
              <div className="bulk-paste-box">
                <label className="field">
                  <span>Paste 15–30 items (one per line or comma-separated)</span>
                  <textarea
                    rows={5}
                    placeholder={'In-N-Out Burger\nChick-fil-A\nPopeyes\nTaco Bell'}
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                  />
                </label>
                <div className="bulk-paste-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={handleBulkImport}
                  >
                    Import Items
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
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

            <div className="builder-items-list">
              {items.length === 0 ? (
                <p className="empty-copy">
                  Pool is empty. Search above, pick a Starter Pack, or use Bulk Paste.
                </p>
              ) : (
                items.map((item, idx) => (
                  <div key={item.localId} className="builder-item-row">
                    <span className="builder-idx">{String(idx + 1).padStart(2, '0')}</span>
                    <button
                      type="button"
                      className="builder-thumb-btn"
                      onClick={() => setEditingImageIdx(idx)}
                      title="Set or upload item photo"
                      aria-label={`Edit photo for ${item.name}`}
                    >
                      {item.imageUrl ? (
                        <img src={item.imageUrl} alt="" referrerPolicy="no-referrer" />
                      ) : (
                        <ImageIcon size={15} aria-hidden="true" />
                      )}
                    </button>
                    <div className="builder-item-text">
                      <strong>{item.name}</strong>
                      {item.subtitle && <span>{item.subtitle}</span>}
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => {
                        setItems((prev) => prev.filter((_, i) => i !== idx));
                        setPackId(null);
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <div className="create-submit-bar">
              <div className="create-submit-hint">
                Sweet spot: <strong>15–30 items</strong> (4–40 supported). Everyone ranks blind on
                their own device.
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-lg"
                disabled={submitting || items.length < 4}
              >
                <Rocket size={17} aria-hidden="true" />
                <span>
                  {submitting
                    ? 'Launching War Room…'
                    : isAuthenticated
                      ? 'Launch War Room'
                      : 'Sign In & Launch War Room'}
                </span>
              </button>
            </div>
          </section>
        </div>
      </form>

      {editingItem && (
        <ImageCropModal
          open={editingImageIdx !== null}
          itemName={editingItem.name}
          currentImageUrl={editingItem.imageUrl}
          onSave={(imageUrl) => {
            if (editingImageIdx === null) return;
            setItems((prev) =>
              prev.map((row, idx) => (idx === editingImageIdx ? { ...row, imageUrl } : row))
            );
          }}
          onClose={() => setEditingImageIdx(null)}
        />
      )}
    </div>
  );
}
