import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, Users, X } from 'lucide-react';
import '../styles/packs.css';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { CommunityTemplate, SuggestionCategory } from '../../../shared/types';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';

const HOST_NAME_STORAGE_KEY = 'tb_host_name';

function readStoredHostName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(HOST_NAME_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

const TEMPLATE_CATEGORIES: ReadonlyArray<SuggestionCategory | 'All'> = [
  'All',
  ...SUGGESTION_CATEGORIES,
];

export function TemplatesPage() {
  const navigate = useNavigate();
  const { isAuthenticated, openAuthModal } = useAuth();
  const [templates, setTemplates] = useState<CommunityTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<SuggestionCategory | 'All'>('All');
  const [query, setQuery] = useState('');
  const [launchingSlug, setLaunchingSlug] = useState<string | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Community Templates | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const handle = window.setTimeout(() => {
      setLoading(true);
      void api
        .listTemplates({
          ...(category !== 'All' ? { category } : {}),
          ...(query.trim() ? { q: query.trim() } : {}),
        })
        .then((res) => {
          if (!active) return;
          setTemplates(res.templates);
          setError(null);
        })
        .catch((err) => {
          if (!active) return;
          setError(err instanceof Error ? err.message : 'Failed to load community templates.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 120);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [category, query]);

  const handleHostTemplate = async (tpl: CommunityTemplate) => {
    if (launchingSlug) return;
    setLaunchingSlug(tpl.slug);
    setError(null);
    try {
      const storedHostName = !isAuthenticated ? readStoredHostName() : '';
      const res = await api.createRoom({
        title: tpl.title,
        description: tpl.description,
        category: tpl.category,
        packId: null,
        hostDisplayName: storedHostName || undefined,
        timerSeconds: 0,
        autoRevealWhenAllLocked: true,
        allowLateJoin: true,
        tiers: tpl.tiers,
        items: tpl.items.map((it) => ({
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
        setLaunchingSlug(null);
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not launch room from template.');
      setLaunchingSlug(null);
    }
  };

  return (
    <div className="container page-pad page-stack">
      <div className="packs-toolbar">
        <div className="page-head-row packs-head-compact">
          <div className="packs-title-group">
            <h1 className="page-title">Community Templates</h1>
            <p className="page-sub">
              Player-built boards ready to host live in one click.
            </p>
          </div>

          <div className="packs-toolbar-controls">
            <div className="search-box-inline">
              <Search size={15} aria-hidden="true" />
              <label htmlFor="templates-search" className="sr-only">
                Search community templates
              </label>
              <input
                id="templates-search"
                type="search"
                placeholder="Search templates…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query.length > 0 && (
                <button
                  type="button"
                  className="search-clear-btn"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            <Link to="/packs" className="btn btn-ghost btn-sm">
              Official Packs
            </Link>

            <Link to="/create?custom=1" className="btn btn-primary btn-sm">
              <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
              <span>Publish Template</span>
            </Link>
          </div>
        </div>

        <div className="timer-pill-row" role="group" aria-label="Filter templates by category">
          {TEMPLATE_CATEGORIES.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                className={`timer-pill ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="loading-stage">Loading community templates…</div>
      ) : templates.length === 0 ? (
        <section className="panel-card empty-state-card">
          <h2>No community templates yet — build and publish the first one!</h2>
          <p className="page-sub">
            Create any custom S–F board in the studio and click &ldquo;Publish Template&rdquo; to
            share it here.
          </p>
          <div className="empty-state-actions">
            <Link to="/create?custom=1" className="btn btn-primary">
              Build Custom Board
            </Link>
            <Link to="/packs" className="btn btn-secondary">
              Browse Official Packs
            </Link>
          </div>
        </section>
      ) : (
        <section className="templates-grid" aria-label="Published community templates">
          {templates.map((tpl) => (
            <article key={tpl.slug} className="template-card">
              <div className="template-card-meta">
                <span className="pill pill-stone">{tpl.category}</span>
                <span className="mono-dim">
                  {tpl.items.length} items · by {tpl.creatorDisplayName}
                </span>
              </div>

              <h2>
                <Link to={`/tier-list/${tpl.slug}`} className="pack-title-link">
                  {tpl.title}
                </Link>
              </h2>

              {tpl.description && <p className="template-card-desc">{tpl.description}</p>}

              <div className="template-card-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  disabled={launchingSlug === tpl.slug}
                  onClick={() => void handleHostTemplate(tpl)}
                >
                  <Users size={13} aria-hidden="true" />
                  <span>{launchingSlug === tpl.slug ? 'Launching…' : 'Host Room'}</span>
                </button>
                <Link to={`/tier-list/${tpl.slug}`} className="btn btn-secondary btn-xs">
                  View Template
                </Link>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
