import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import type { CatalogSuggestion, ImageFitMode } from '../../../shared/types';
import { api } from '../lib/api';

interface ItemAutocompleteProps {
  onSelect: (item: {
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
  }) => void;
  existingNames: ReadonlySet<string>;
  placeholder?: string;
}

interface LocalEntry {
  name: string;
  lower: string;
  subtitle: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
}

const LOCAL_ENTRIES: LocalEntry[] = (() => {
  const list: LocalEntry[] = [];
  const seen = new Set<string>();
  for (const p of STARTER_PACKS) {
    for (const it of p.items) {
      const lower = it.name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      list.push({
        name: it.name,
        lower,
        subtitle: p.shortTitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
      });
    }
  }
  return list;
})();

const LOCAL_IMAGE_BY_LOWER = new Map<string, { imageUrl?: string; imageFit?: ImageFitMode }>(
  LOCAL_ENTRIES.filter((e) => Boolean(e.imageUrl)).map((e) => [
    e.lower,
    { imageUrl: e.imageUrl, imageFit: e.imageFit },
  ])
);

export function ItemAutocomplete({
  onSelect,
  existingNames,
  placeholder = 'Search any franchise, movie, brand, or type a custom contender…',
}: ItemAutocompleteProps) {
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState<CatalogSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openAbove, setOpenAbove] = useState(false);

  const listboxId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const localMatches = useMemo<Array<CatalogSuggestion & { imageFit?: ImageFitMode }>>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const starts: Array<CatalogSuggestion & { imageFit?: ImageFitMode }> = [];
    const contains: Array<CatalogSuggestion & { imageFit?: ImageFitMode }> = [];
    for (const entry of LOCAL_ENTRIES) {
      const item = {
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: entry.imageUrl,
        imageFit: entry.imageFit,
        source: 'pack' as const,
      };
      if (entry.lower.startsWith(q)) {
        starts.push(item);
      } else if (entry.lower.includes(q)) {
        contains.push(item);
      }
      if (starts.length >= 6) break;
    }
    return [...starts, ...contains].slice(0, 6);
  }, [query]);

  // Debounced Wikipedia + server catalog lookup
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemote([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .suggestCatalog(trimmed)
        .then((res) => {
          if (!cancelled) {
            setRemote(res.suggestions);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) setLoading(false);
        });
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const combined = useMemo<Array<CatalogSuggestion & { imageFit?: ImageFitMode }>>(() => {
    const seen = new Set<string>();
    const out: Array<CatalogSuggestion & { imageFit?: ImageFitMode }> = [];
    // Prefer server results when they contain thumbnails for local matches, falling back to bundled pack art
    for (const r of remote) {
      const k = r.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const localArt = LOCAL_IMAGE_BY_LOWER.get(k);
      out.push({
        ...r,
        imageUrl: r.imageUrl ?? localArt?.imageUrl,
        imageFit: localArt?.imageFit,
      });
    }
    for (const l of localMatches) {
      const k = l.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(l);
    }
    return out.slice(0, 10);
  }, [localMatches, remote]);

  const updateViewportDirection = () => {
    const el = wrapperRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    setOpenAbove(spaceBelow < 280 && rect.top > 280);
  };

  useEffect(() => {
    if (!open) return;
    updateViewportDirection();
    const handleOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', updateViewportDirection);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      window.removeEventListener('resize', updateViewportDirection);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [open]);

  const commitItem = (item: {
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
  }) => {
    const clean = item.name.trim();
    if (!clean || existingNames.has(clean.toLowerCase())) return;
    onSelect({
      name: clean,
      subtitle: item.subtitle,
      imageUrl: item.imageUrl,
      imageFit: item.imageFit,
    });
    setQuery('');
    setRemote([]);
    setActiveIndex(0);
    setOpen(false);
    inputRef.current?.focus();
  };

  const trimmedQuery = query.trim();
  const queryAlreadyAdded = trimmedQuery.length > 0 && existingNames.has(trimmedQuery.toLowerCase());

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const hasCustomAdd = trimmedQuery.length > 0;
    const totalOptions = combined.length + (hasCustomAdd ? 1 : 0);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (totalOptions > 0 ? (prev + 1) % totalOptions : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (totalOptions > 0 ? (prev - 1 + totalOptions) % totalOptions : 0));
    } else if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && activeIndex < combined.length && combined[activeIndex]) {
        const chosen = combined[activeIndex]!;
        if (!existingNames.has(chosen.name.toLowerCase())) {
          commitItem(chosen);
        }
      } else if (trimmedQuery && !queryAlreadyAdded) {
        commitItem({ name: trimmedQuery });
      }
    }
  };

  const showDropdown = open && query.trim().length > 0;
  const activeDescendant =
    showDropdown && activeIndex < combined.length
      ? `${listboxId}-opt-${activeIndex}`
      : showDropdown
        ? `${listboxId}-custom`
        : undefined;

  return (
    <div ref={wrapperRef} className="autocomplete-wrap">
      <div className="autocomplete-input-row">
        <Search size={16} className="autocomplete-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search or add contender"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeDescendant}
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={() => {
            updateViewportDirection();
            if (query.trim()) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className="autocomplete-input"
        />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={!trimmedQuery || queryAlreadyAdded}
          onClick={() => commitItem({ name: trimmedQuery })}
        >
          <Plus size={15} aria-hidden="true" />
          <span>Add</span>
        </button>
      </div>

      {showDropdown && (
        <ul
          id={listboxId}
          role="listbox"
          className={`autocomplete-menu ${openAbove ? 'is-above' : ''}`}
        >
          {combined.map((item, idx) => {
            const alreadyAdded = existingNames.has(item.name.toLowerCase());
            return (
              <li
                key={`${item.source}-${item.name}-${idx}`}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                aria-selected={activeIndex === idx}
                aria-disabled={alreadyAdded || undefined}
                className={`autocomplete-option ${activeIndex === idx ? 'is-active' : ''} ${
                  alreadyAdded ? 'is-added' : ''
                }`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (!alreadyAdded) commitItem(item);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
              >
                <div className="autocomplete-thumb">
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span>{item.name.slice(0, 1).toUpperCase()}</span>
                  )}
                </div>
                <div className="autocomplete-copy">
                  <span className="autocomplete-name">{item.name}</span>
                  {item.subtitle && <span className="autocomplete-sub">{item.subtitle}</span>}
                </div>
                <span className="autocomplete-src">
                  {alreadyAdded ? 'ADDED' : item.source === 'wikipedia' ? 'WIKI' : 'PACK'}
                </span>
              </li>
            );
          })}

          <li
            id={`${listboxId}-custom`}
            role="option"
            aria-selected={activeIndex === combined.length}
            aria-disabled={queryAlreadyAdded || undefined}
            className={`autocomplete-option autocomplete-custom ${
              activeIndex === combined.length ? 'is-active' : ''
            } ${queryAlreadyAdded ? 'is-added' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              if (!queryAlreadyAdded) commitItem({ name: trimmedQuery });
            }}
            onMouseEnter={() => setActiveIndex(combined.length)}
          >
            <Plus size={15} aria-hidden="true" />
            <span>
              {queryAlreadyAdded ? (
                <>
                  Already on board: <strong>&ldquo;{trimmedQuery}&rdquo;</strong>
                </>
              ) : (
                <>
                  Add custom item: <strong>&ldquo;{trimmedQuery}&rdquo;</strong>
                </>
              )}
            </span>
            {loading && <span className="autocomplete-src">SEARCHING…</span>}
          </li>
        </ul>
      )}
    </div>
  );
}
