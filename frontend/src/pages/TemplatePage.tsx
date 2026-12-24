import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Flag, Play, Users, X } from 'lucide-react';
import '../styles/packs.css';
import { getStarterPack } from '../../../shared/packs';
import type { CommunityTemplate, StarterPack } from '../../../shared/types';
import { hashTilePalette } from '../components/ItemTile';
import { QuickHostModal } from '../components/QuickHostModal';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { saveCustomSoloBoard } from '../lib/draftStore';
import { useNativeDialog } from '../lib/useNativeDialog';

const HOST_NAME_STORAGE_KEY = 'tb_host_name';
const CUSTOM_SOLO_PLACEMENTS_KEY = 'tb_custom_solo_placements_v1';

function readStoredHostName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(HOST_NAME_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

const REPORT_REASONS = [
  'Spam or misleading board',
  'Harassment, slurs, or hate speech',
  'Copyrighted or inappropriate images',
  'Other rule violation',
] as const;

export function TemplatePage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, openAuthModal } = useAuth();

  const starterPack: StarterPack | null = useMemo(
    () => (slug ? getStarterPack(slug) ?? null : null),
    [slug]
  );

  const [community, setCommunity] = useState<CommunityTemplate | null>(null);
  const [loading, setLoading] = useState(!starterPack);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostPackOpen, setHostPackOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [brokenImgIds, setBrokenImgIds] = useState<Set<string>>(() => new Set());

  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<string>(REPORT_REASONS[0]);
  const [reporting, setReporting] = useState(false);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  const reportDialogRef = useNativeDialog(reportOpen, () => setReportOpen(false));

  useEffect(() => {
    if (starterPack) {
      setCommunity(null);
      setLoading(false);
      setNotFound(false);
      setError(null);
      return;
    }
    if (!slug) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    let active = true;
    setCommunity(null);
    setBrokenImgIds(new Set());
    setLoading(true);
    setNotFound(false);
    setError(null);

    void api
      .getTemplate(slug)
      .then((res) => {
        if (!active) return;
        setCommunity(res.template);
      })
      .catch(() => {
        if (!active) return;
        setNotFound(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [slug, starterPack]);

  const title = starterPack?.title ?? community?.title ?? 'Tier List Template';

  useEffect(() => {
    const prevTitle = document.title;
    document.title = notFound ? 'Template Not Found | Tier Brawl' : `${title} | Tier Brawl`;
    return () => {
      document.title = prevTitle;
    };
  }, [notFound, title]);

  const handleHostCommunity = async () => {
    if (!community || launching) return;
    setLaunching(true);
    setError(null);
    try {
      const storedHostName = !isAuthenticated ? readStoredHostName() : '';
      const res = await api.createRoom({
        title: community.title,
        description: community.description,
        category: community.category,
        packId: null,
        hostDisplayName: storedHostName || undefined,
        timerSeconds: 0,
        autoRevealWhenAllLocked: true,
        allowLateJoin: true,
        tiers: community.tiers,
        items: community.items.map((it) => ({
          id: it.id,
          name: it.name,
          subtitle: it.subtitle,
          imageUrl: it.imageUrl,
          imageFit: it.imageFit,
          hideLabel: it.hideLabel,
        })),
      });
      navigate(`/r/${res.room.code}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        openAuthModal(err.message);
        setLaunching(false);
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not launch room from template.');
      setLaunching(false);
    }
  };

  const handlePlayCommunitySolo = async () => {
    if (!community) return;
    await saveCustomSoloBoard({
      title: community.title,
      category: community.category,
      sourcePackId: null,
      tiers: community.tiers,
      items: community.items.map((it, idx) => ({
        localId: it.id || `tpl-${idx}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
        hideLabel: it.hideLabel,
      })),
    });
    try {
      window.localStorage.removeItem(CUSTOM_SOLO_PLACEMENTS_KEY);
    } catch {
      // Ignore storage errors
    }
    navigate('/solo/custom');
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!community || reporting) return;
    setReporting(true);
    setError(null);
    try {
      const res = await api.reportTemplate(community.slug, reportReason);
      setReportNotice(
        res.delisted
          ? 'Thanks — this template has been delisted pending review.'
          : 'Report submitted. Thanks for keeping Tier Brawl clean.'
      );
      setReportOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report.');
    } finally {
      setReporting(false);
    }
  };

  if (loading) {
    return (
      <div className="container page-pad loading-stage">
        <span>Loading template…</span>
      </div>
    );
  }

  if (notFound || (!starterPack && !community)) {
    return (
      <div className="container page-pad not-found-page">
        <h1 className="page-title">Template Not Found</h1>
        <p className="page-sub">
          That tier list template doesn&apos;t exist or may have been removed.
        </p>
        <div className="empty-state-actions">
          <Link to="/templates" className="btn btn-primary">
            Community Templates
          </Link>
          <Link to="/packs" className="btn btn-secondary">
            Browse Official Packs
          </Link>
        </div>
      </div>
    );
  }

  const category = starterPack?.category ?? community!.category;
  const description = starterPack?.tagline ?? community!.description;
  const items = starterPack?.items ?? community!.items;

  return (
    <div className="container page-pad page-stack">
      <section className="template-hero">
        <div className="template-hero-top">
          <span className="pill pill-stone">{category}</span>
          <span className="mono-dim">
            {items.length} contenders
            {community ? ` · by ${community.creatorDisplayName}` : ' · Official Pack'}
          </span>
        </div>

        <h1>{title}</h1>
        {description && <p className="template-hero-desc">{description}</p>}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {reportNotice && (
          <p className="form-success" role="status">
            {reportNotice}
          </p>
        )}

        <div className="template-hero-actions">
          {starterPack ? (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setHostPackOpen(true)}
              >
                <Users size={16} aria-hidden="true" />
                <span>Host Multiplayer Room</span>
              </button>
              <Link to={`/solo/${starterPack.slug}`} className="btn btn-secondary">
                <Play size={15} aria-hidden="true" />
                <span>Play Solo</span>
              </Link>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={launching}
                onClick={() => void handleHostCommunity()}
              >
                <Users size={16} aria-hidden="true" />
                <span>{launching ? 'Launching…' : 'Host Multiplayer Room'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handlePlayCommunitySolo()}
              >
                <Play size={15} aria-hidden="true" />
                <span>Play Solo</span>
              </button>
            </>
          )}
        </div>

        {community && (
          <div className="template-report-row">
            <span>Published community template · {community.tiers.length} tiers</span>
            <button
              type="button"
              className="text-link-btn"
              onClick={() => setReportOpen(true)}
            >
              <Flag size={13} aria-hidden="true" />
              <span>Report template</span>
            </button>
          </div>
        )}
      </section>

      <section aria-label="Template contenders">
        <div className="section-head-row">
          <h2 className="section-title">Contenders ({items.length})</h2>
        </div>

        <div className="template-preview-grid">
          {items.map((item) => {
            const hasImage = Boolean(item.imageUrl) && !brokenImgIds.has(item.id);
            const isBakedLabel =
              hasImage &&
              (starterPack?.artStyle === 'editorial' ||
                ('hideLabel' in item && Boolean(item.hideLabel)));
            if (!hasImage) {
              const palette = hashTilePalette(item.name);
              return (
                <div
                  key={item.id}
                  className="template-preview-tile is-poster-card"
                  style={
                    {
                      '--tile-jewel-bg': palette.bg,
                      '--tile-jewel-accent': palette.accent,
                    } as React.CSSProperties
                  }
                >
                  <span className="template-preview-rail" aria-hidden="true" />
                  <span
                    className={`template-preview-poster-title ${item.name.length > 22 ? 'is-long' : ''}`}
                  >
                    {item.name}
                  </span>
                </div>
              );
            }
            return (
              <div key={item.id} className="template-preview-tile">
                <div
                  className={`template-preview-art ${item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                >
                  <img
                    src={item.imageUrl}
                    alt={isBakedLabel ? item.name : ''}
                    width={128}
                    height={128}
                    loading="lazy"
                    decoding="async"
                    onError={() => {
                      setBrokenImgIds((prev) => {
                        if (prev.has(item.id)) return prev;
                        const next = new Set(prev);
                        next.add(item.id);
                        return next;
                      });
                    }}
                  />
                </div>
                {!isBakedLabel && <span className="template-preview-name">{item.name}</span>}
              </div>
            );
          })}
        </div>
      </section>

      {starterPack && (
        <QuickHostModal
          open={hostPackOpen}
          pack={starterPack}
          onClose={() => setHostPackOpen(false)}
        />
      )}

      {community && (
        <dialog
          ref={reportDialogRef}
          className="native-dialog report-dialog"
          aria-labelledby="report-template-title"
          {...({ closedby: 'any' } as Record<string, string>)}
        >
          <div className="dialog-header">
            <div className="dialog-title-wrap">
              <h2 id="report-template-title">Report Template</h2>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setReportOpen(false)}
              aria-label="Close report dialog"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <form className="dialog-body" onSubmit={handleSubmitReport}>
            <p className="dialog-lead">
              Help keep public templates clean. Flagged templates are automatically delisted
              after 3 independent reports.
            </p>
            <fieldset className="report-reasons">
              <legend className="sr-only">Reason for reporting</legend>
              {REPORT_REASONS.map((reason) => (
                <label key={reason} className="checkbox-row">
                  <input
                    type="radio"
                    name="template-report-reason"
                    checked={reportReason === reason}
                    onChange={() => setReportReason(reason)}
                  />
                  <span>{reason}</span>
                </label>
              ))}
            </fieldset>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setReportOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-danger btn-sm" disabled={reporting}>
                {reporting ? 'Submitting…' : 'Submit Report'}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </div>
  );
}
