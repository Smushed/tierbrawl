import { useEffect, useId, useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';

interface AttributionItem {
  itemId: string;
  packId: string;
  name: string;
  asset: string;
  source: string;
  file?: string;
  license: string;
  author?: string;
  sourceUrl?: string;
}

interface AttributionManifest {
  generatedAt: string;
  totalItems: number;
  wikimediaCommonsFreeCount: number;
  originalIllustrationCount?: number;
  bespokeEditorialCount?: number;
  items: AttributionItem[];
}

const PACK_TITLE_BY_ID = new Map(STARTER_PACKS.map((p) => [p.id, p.title]));

export function CreditsPage() {
  const [manifest, setManifest] = useState<AttributionManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPack, setSelectedPack] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'commons' | 'original'>('all');
  const [query, setQuery] = useState('');

  const packSelectId = useId();
  const sourceSelectId = useId();
  const searchInputId = useId();

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Image Credits & Attribution | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/art/packs/ATTRIBUTION.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load attribution manifest (${res.status})`);
        return res.json() as Promise<AttributionManifest>;
      })
      .then((data) => {
        if (!active) return;
        setManifest(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load image credits.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredItems = useMemo(() => {
    if (!manifest) return [];
    const q = query.trim().toLowerCase();
    return manifest.items.filter((item) => {
      if (selectedPack !== 'all' && item.packId !== selectedPack) return false;
      if (sourceFilter === 'commons' && item.source !== 'Wikimedia Commons') return false;
      if (sourceFilter === 'original' && item.source === 'Wikimedia Commons') return false;
      if (!q) return true;
      const packTitle = (PACK_TITLE_BY_ID.get(item.packId) ?? item.packId).toLowerCase();
      return (
        item.name.toLowerCase().includes(q) ||
        packTitle.includes(q) ||
        (item.author ?? '').toLowerCase().includes(q) ||
        item.license.toLowerCase().includes(q)
      );
    });
  }, [manifest, selectedPack, sourceFilter, query]);

  const firstPartyCount = manifest
    ? (manifest.originalIllustrationCount ?? 0) + (manifest.bespokeEditorialCount ?? 0)
    : 0;

  return (
    <div className="container page-pad legal-page credits-page">
      <span className="eyebrow-tag">LICENSING &amp; ATTRIBUTION</span>
      <h1 className="page-title">Image Credits &amp; Pack Art Attribution</h1>
      <p className="legal-updated">
        All photo and logo pack tiles are strictly free-licensed Wikimedia Commons media (Public
        Domain, CC0, CC BY, CC BY-SA, BSD, Apache 2.0). Copyrighted entertainment titles use
        deterministic first-party editorial poster cards. Zero fair-use studio posters and zero
        AI-generated artwork are used.
      </p>

      {manifest && (
        <section className="panel-card credits-summary" aria-label="Artwork licensing summary">
          <div className="credits-stat">
            <span className="credits-stat-num">{manifest.totalItems}</span>
            <span className="credits-stat-label">Total Pack Tiles</span>
          </div>
          <div className="credits-stat">
            <span className="credits-stat-num">{manifest.wikimediaCommonsFreeCount}</span>
            <span className="credits-stat-label">Wikimedia Commons (Free Licenses)</span>
          </div>
          <div className="credits-stat">
            <span className="credits-stat-num">{firstPartyCount}</span>
            <span className="credits-stat-label">Editorial Poster Cards (Zero AI)</span>
          </div>
        </section>
      )}

      <section className="panel-card credits-controls" aria-label="Filter image credits">
        <div className="credits-filter-field">
          <label htmlFor={packSelectId}>Pack</label>
          <select
            id={packSelectId}
            className="text-input"
            value={selectedPack}
            onChange={(e) => setSelectedPack(e.target.value)}
          >
            <option value="all">All Packs ({STARTER_PACKS.length})</option>
            {STARTER_PACKS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        <div className="credits-filter-field">
          <label htmlFor={sourceSelectId}>Source</label>
          <select
            id={sourceSelectId}
            className="text-input"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as 'all' | 'commons' | 'original')}
          >
            <option value="all">All Sources</option>
            <option value="commons">Wikimedia Commons Only</option>
            <option value="original">Editorial Poster Cards Only</option>
          </select>
        </div>

        <div className="credits-filter-field is-search">
          <label htmlFor={searchInputId}>Search item, author, or license</label>
          <input
            id={searchInputId}
            type="search"
            className="text-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. CC BY-SA, Jordan, Elden Ring"
          />
        </div>
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="empty-copy">Loading pack artwork credits…</p>
      ) : (
        <>
          <p className="credits-count-line" role="status" aria-live="polite">
            Showing {filteredItems.length} of {manifest?.totalItems ?? 0} starter pack tiles.
          </p>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="credits-table-caption"
            className="credits-table-wrap panel-card"
          >
            <table className="credits-table">
              <caption id="credits-table-caption" className="visually-hidden">
                Starter pack tile image attributions and licenses
              </caption>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Pack</th>
                  <th scope="col">License</th>
                  <th scope="col">Author / Credit</th>
                  <th scope="col">Source</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const packTitle = PACK_TITLE_BY_ID.get(item.packId) ?? item.packId;
                  return (
                    <tr key={item.itemId}>
                      <th scope="row" className="credits-item-cell">
                        <span className="credits-item-inner">
                          <img
                            src={item.asset}
                            alt=""
                            width={32}
                            height={32}
                            loading="lazy"
                            decoding="async"
                            className="credits-thumb"
                          />
                          <span>{item.name}</span>
                        </span>
                      </th>
                      <td>{packTitle}</td>
                      <td>
                        <span className="credits-license-pill">{item.license}</span>
                      </td>
                      <td>{item.author || 'Tier Brawl'}</td>
                      <td>
                        {item.sourceUrl ? (
                          <a
                            href={item.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="credits-source-link"
                          >
                            <span>Wikimedia Commons</span>
                            <span className="visually-hidden"> source file for {item.name}</span>
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="credits-source-muted">{item.source}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
