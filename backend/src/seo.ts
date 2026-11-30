import { computeConsensusReport, computePackCrowdMean } from '../../shared/consensus.js';
import { getStarterPack, STARTER_PACKS } from '../../shared/packs.js';
import {
  DEFAULT_TIER_CONFIGS,
  TIER_KEYS,
  type PackCrowdStatsDoc,
  type RoomDocument,
  type RoomListItem,
  type TierKey,
} from '../../shared/types.js';
import type { AppConfig } from './config.js';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(str: string): string {
  return escapeHtml(str);
}

export function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface PageSeoMeta {
  title: string;
  description: string;
  canonicalUrl: string;
  ogImageUrl: string;
  robots: string;
  ogType: 'website' | 'article';
  jsonLd: Record<string, unknown>;
}

export function buildPageMeta(
  pathname: string,
  config: AppConfig,
  room: RoomDocument | null,
  publicRooms: RoomListItem[] = []
): PageSeoMeta {
  const origin = config.appOrigin;
  const cleanPath = pathname.split('?')[0] || '/';

  // Room page /r/:code
  const roomMatch = /^\/r\/([A-Za-z0-9]{4,10})\/?$/.exec(cleanPath);
  if (roomMatch) {
    const code = roomMatch[1]!.toUpperCase();
    if (!room) {
      return {
        title: `Room ${code} — Tier Brawl`,
        description: 'Multiplayer blind tier-list and consensus reveal war room.',
        canonicalUrl: `${origin}/r/${code}`,
        ogImageUrl: `${origin}/api/og/default.svg`,
        robots: 'noindex, nofollow',
        ogType: 'website',
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: `Tier Brawl Room ${code}`,
          url: `${origin}/r/${code}`,
        },
      };
    }

    const indexable = room.isPublic && room.phase === 'revealed';
    const title =
      room.phase === 'revealed'
        ? `${room.title} — Consensus Reveal | Tier Brawl`
        : `${room.title} — Join Blind Tier-List (${code}) | Tier Brawl`;
    const description =
      room.phase === 'revealed'
        ? `${room.participants.length} players locked in blind on "${room.title}". View the averaged S–F consensus tier board, superlatives, and wildest hot takes.`
        : `Join "${room.title}" on Tier Brawl (${room.items.length} items). Rank S–F in total secrecy with zero signup required.`;

    const jsonLd: Record<string, unknown> = indexable
      ? {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `${room.title} — Consensus Tier List`,
          description,
          url: `${origin}/r/${room.code}`,
          numberOfItems: room.items.length,
          itemListElement: room.items.slice(0, 15).map((item, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: item.name,
          })),
        }
      : {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: title,
          url: `${origin}/r/${room.code}`,
        };

    return {
      title,
      description,
      canonicalUrl: `${origin}/r/${room.code}`,
      ogImageUrl: `${origin}/api/og/room/${room.code}.svg`,
      robots: indexable ? 'index, follow' : 'noindex, nofollow',
      ogType: 'article',
      jsonLd,
    };
  }

  // Solo pack page /solo/:packId
  const soloMatch = /^\/solo\/([a-z0-9-]+)\/?$/i.exec(cleanPath);
  if (soloMatch) {
    const pack = getStarterPack(soloMatch[1]!);
    if (pack) {
      return {
        title: `${pack.title} — Solo vs. Global Crowd Tier List | Tier Brawl`,
        description: `Rank ${pack.items.length} ${pack.title} contenders S–F and compare your ballot against global Tier Brawl crowd averages.`,
        canonicalUrl: `${origin}/solo/${pack.slug}`,
        ogImageUrl: `${origin}/api/og/pack/${pack.slug}.svg`,
        robots: 'index, follow',
        ogType: 'article',
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: `${pack.title} Tier List`,
          description: pack.tagline,
          url: `${origin}/solo/${pack.slug}`,
        },
      };
    }
  }

  if (cleanPath === '/packs') {
    return {
      title: 'Curated Tier-List Packs & Group Chat Topics | Tier Brawl',
      description:
        'Browse 12+ starter packs and 18+ ready-to-rank multiplayer debate boards across sports, fast food, movies, video games, snacks, and group chat chaos.',
      canonicalUrl: `${origin}/packs`,
      ogImageUrl: `${origin}/api/og/default.svg`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Tier Brawl Starter Packs',
        url: `${origin}/packs`,
      },
    };
  }

  if (cleanPath === '/create') {
    return {
      title: 'Create Blind Tier-List War Room | Tier Brawl',
      description:
        'Launch a 6-character invite multiplayer tier-list war room in 30 seconds with custom tiers, countdown clocks, and blind reveal consensus math.',
      canonicalUrl: `${origin}/create`,
      ogImageUrl: `${origin}/api/og/default.svg`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Create Tier Brawl Room',
        url: `${origin}/create`,
      },
    };
  }

  if (cleanPath === '/my-boards') {
    return {
      title: 'My Boards — Tier Brawl',
      description: 'Saved and hosted multiplayer blind tier-list war rooms.',
      canonicalUrl: `${origin}/my-boards`,
      ogImageUrl: `${origin}/api/og/default.svg`,
      robots: 'noindex, nofollow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'My Boards',
        url: `${origin}/my-boards`,
      },
    };
  }

  if (cleanPath === '/privacy') {
    return {
      title: 'Privacy Policy & Your Privacy Choices | Tier Brawl',
      description:
        'Plain-English Tier Brawl privacy policy, commercial logging and advertising disclosure, CCPA/CPRA Do Not Sell toggle, and self-service account deletion.',
      canonicalUrl: `${origin}/privacy`,
      ogImageUrl: `${origin}/api/og/default.svg`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Tier Brawl Privacy Policy',
        url: `${origin}/privacy`,
      },
    };
  }

  if (cleanPath === '/terms') {
    return {
      title: 'Terms of Service | Tier Brawl',
      description: 'Plain-English Tier Brawl terms of service, content guidelines, and ad-supported commercial terms.',
      canonicalUrl: `${origin}/terms`,
      ogImageUrl: `${origin}/api/og/default.svg`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Tier Brawl Terms of Service',
        url: `${origin}/terms`,
      },
    };
  }

  // Default Home
  return {
    title: 'Tier Brawl — Multiplayer Blind Tier-List & Consensus Reveal',
    description:
      'Rank anything S–F simultaneously in secret with friends, then reveal the averaged group consensus board, superlatives, and who holds the wildest hot take.',
    canonicalUrl: `${origin}/`,
    ogImageUrl: `${origin}/api/og/default.svg`,
    robots: 'index, follow',
    ogType: 'website',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Tier Brawl',
      applicationCategory: 'GameApplication',
      operatingSystem: 'Any',
      url: `${origin}/`,
      description:
        'Multiplayer blind tier-list war room with simultaneous secret ranking, averaged consensus reveal, and broadcast superlatives.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      ...(publicRooms.length > 0
        ? {
            mainEntity: {
              '@type': 'ItemList',
              numberOfItems: publicRooms.length,
            },
          }
        : {}),
    },
  };
}

export function injectSeoIntoHtml(
  htmlTemplate: string,
  meta: PageSeoMeta,
  config: AppConfig,
  doNotSell = false
): string {
  // Respect CCPA/CPRA/GPC opt-out: do not inject AdSense ad script when opted out
  const adsScript =
    config.adsense.clientId && !doNotSell
      ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${escapeHtml(config.adsense.clientId)}" crossorigin="anonymous"></script>`
      : '';

  const headBlock = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="robots" content="${escapeHtml(meta.robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(meta.canonicalUrl)}" />`,
    `<meta property="og:site_name" content="Tier Brawl" />`,
    `<meta property="og:type" content="${escapeHtml(meta.ogType)}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(meta.canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(meta.ogImageUrl)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(meta.ogImageUrl)}" />`,
    `<script type="application/ld+json">${safeJsonForScript(meta.jsonLd)}</script>`,
    adsScript,
  ]
    .filter(Boolean)
    .join('\n    ');

  // Use function replacer so '$' sequences in user-controlled titles are NEVER interpreted by String.replace
  if (htmlTemplate.includes('<!--SEO_HEAD-->')) {
    return htmlTemplate.replace('<!--SEO_HEAD-->', () => headBlock);
  }
  return htmlTemplate.replace('</head>', () => `    ${headBlock}\n  </head>`);
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function renderDefaultOgSvg(): string {
  const rows = [
    { key: 'S', color: '#FF3B5C', fg: '#FFFFFF', items: ['IN-N-OUT', 'THE DARK KNIGHT', 'ELDEN RING'] },
    { key: 'A', color: '#FF8A2B', fg: '#090B10', items: ['CHICK-FIL-A', 'INTERSTELLAR', 'HALO 3'] },
    { key: 'B', color: '#FACC15', fg: '#090B10', items: ['TACO BELL', 'JURASSIC PARK', 'MARIO KART'] },
    { key: 'F', color: '#64748B', fg: '#FFFFFF', items: ['HOT TAKE EXPOSED', 'ZERO PEEKING'] },
  ];

  const rowsMarkup = rows
    .map((row, idx) => {
      const y = 266 + idx * 78;
      const pills = row.items
        .map((label, pIdx) => {
          const x = 158 + pIdx * 314;
          return `
            <rect x="${x}" y="${y + 10}" width="298" height="46" rx="6" fill="#171C28" stroke="#2B364C" stroke-width="1.5"/>
            <text x="${x + 18}" y="${y + 40}" fill="#F4F7FB" font-family="system-ui, -apple-system, sans-serif" font-size="20" font-weight="700">${escapeXml(label)}</text>
          `;
        })
        .join('');
      return `
        <rect x="64" y="${y}" width="1072" height="66" rx="8" fill="#10141D" stroke="#242E42" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="66" rx="8" fill="${row.color}"/>
        <text x="103" y="${y + 44}" text-anchor="middle" fill="${row.fg}" font-family="system-ui, -apple-system, sans-serif" font-size="34" font-weight="900">${row.key}</text>
        ${pills}
      `;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#090B10"/>
  <rect x="28" y="28" width="1144" height="574" rx="14" fill="#0D1119" stroke="#242E42" stroke-width="2"/>
  <rect x="64" y="64" width="248" height="36" rx="4" fill="#D9FF3F"/>
  <text x="80" y="89" fill="#090B10" font-family="system-ui, -apple-system, sans-serif" font-size="18" font-weight="900" letter-spacing="2">TIER BRAWL WAR ROOM</text>
  <text x="64" y="168" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="58" font-weight="900" letter-spacing="-1">MULTIPLAYER BLIND TIER-LISTS</text>
  <text x="64" y="216" fill="#94A3B8" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-weight="500">Rank S–F in total secret with friends. Reveal group consensus &amp; wildest hot takes.</text>
  ${rowsMarkup}
</svg>`;
}

export function renderPackOgSvg(slug: string, liveStats: PackCrowdStatsDoc | null): string {
  const pack = getStarterPack(slug);
  if (!pack) return renderDefaultOgSvg();

  const grouped: Record<TierKey, Array<{ name: string; mean: number }>> = {
    S: [],
    A: [],
    B: [],
    C: [],
    D: [],
    F: [],
  };

  for (const item of pack.items) {
    const crowd = computePackCrowdMean(item.seedMean, item.seedVotes, liveStats?.items?.[item.id]);
    grouped[crowd.tier].push({ name: item.name, mean: crowd.mean });
  }
  for (const k of TIER_KEYS) {
    grouped[k].sort((a, b) => b.mean - a.mean);
  }

  const displayTiers: TierKey[] = ['S', 'A', 'B', 'C'];
  const rowsMarkup = displayTiers
    .map((key, idx) => {
      const cfg = DEFAULT_TIER_CONFIGS.find((t) => t.key === key)!;
      const y = 250 + idx * 82;
      const top = grouped[key].slice(0, 3);
      const pills = top
        .map((it, pIdx) => {
          const x = 158 + pIdx * 320;
          return `
            <rect x="${x}" y="${y + 11}" width="304" height="48" rx="6" fill="#171C28" stroke="#2B364C" stroke-width="1.5"/>
            <text x="${x + 16}" y="${y + 42}" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="19" font-weight="700">${escapeXml(truncateText(it.name, 20))}</text>
            <text x="${x + 288}" y="${y + 41}" text-anchor="end" fill="#D9FF3F" font-family="monospace" font-size="16" font-weight="700">${it.mean.toFixed(1)}</text>
          `;
        })
        .join('');
      return `
        <rect x="64" y="${y}" width="1072" height="70" rx="8" fill="#10141D" stroke="#242E42" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="70" rx="8" fill="${cfg.color}"/>
        <text x="103" y="${y + 47}" text-anchor="middle" fill="${cfg.textColor}" font-family="system-ui, -apple-system, sans-serif" font-size="36" font-weight="900">${cfg.label}</text>
        ${pills}
      `;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#090B10"/>
  <rect x="28" y="28" width="1144" height="574" rx="14" fill="#0D1119" stroke="#242E42" stroke-width="2"/>
  <rect x="64" y="58" width="320" height="36" rx="4" fill="#D9FF3F"/>
  <text x="80" y="83" fill="#090B10" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="900" letter-spacing="1.5">TIER BRAWL • GLOBAL CROWD</text>
  <text x="1136" y="84" text-anchor="end" fill="#94A3B8" font-family="monospace" font-size="18" font-weight="700">${pack.items.length} CONTENDERS • ${escapeXml(pack.category.toUpperCase())}</text>
  <text x="64" y="162" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="900">${escapeXml(truncateText(pack.title, 34))}</text>
  <text x="64" y="210" fill="#94A3B8" font-family="system-ui, -apple-system, sans-serif" font-size="24">${escapeXml(truncateText(pack.tagline, 78))}</text>
  ${rowsMarkup}
</svg>`;
}

export function renderRoomOgSvg(room: RoomDocument | null): string {
  if (!room) return renderDefaultOgSvg();

  // BLIND-PHASE SECURITY INVARIANT: Never render any picks before reveal!
  if (room.phase !== 'revealed') {
    const lockedCount = room.participants.filter((p) => p.lockedIn).length;
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#090B10"/>
  <rect x="28" y="28" width="1144" height="574" rx="14" fill="#0D1119" stroke="#242E42" stroke-width="2"/>
  <rect x="64" y="64" width="265" height="38" rx="4" fill="#FF3B5C"/>
  <text x="82" y="90" fill="#FFFFFF" font-family="system-ui, -apple-system, sans-serif" font-size="18" font-weight="900" letter-spacing="1.8">BLIND RANKING LIVE</text>
  <text x="1136" y="90" text-anchor="end" fill="#D9FF3F" font-family="monospace" font-size="22" font-weight="800">CODE: ${escapeXml(room.code)}</text>
  <text x="64" y="206" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="58" font-weight="900">${escapeXml(truncateText(room.title, 34))}</text>
  <text x="64" y="264" fill="#94A3B8" font-family="system-ui, -apple-system, sans-serif" font-size="28">Hosted by ${escapeXml(truncateText(room.hostDisplayName, 24))} • ${room.items.length} items • Zero signup to join</text>
  <rect x="64" y="328" width="1072" height="122" rx="10" fill="#10141D" stroke="#2B364C" stroke-width="2"/>
  <text x="104" y="382" fill="#D9FF3F" font-family="monospace" font-size="30" font-weight="800">${lockedCount}/${room.participants.length} RANKED &amp; LOCKED IN</text>
  <text x="104" y="424" fill="#CBD5E1" font-family="system-ui, -apple-system, sans-serif" font-size="23">All ballots are sealed on the server until Consensus Reveal. Click to lock your tiers.</text>
  <text x="64" y="554" fill="#64748B" font-family="monospace" font-size="20" font-weight="700">TIER BRAWL // MULTIPLAYER BLIND TIER-LIST WAR ROOM</text>
</svg>`;
  }

  // Revealed consensus board OG preview
  const report = computeConsensusReport(
    room.items,
    room.participants.map((p) => ({
      participantId: p.id,
      displayName: p.displayName,
      placements: p.placements,
    })),
    room.tiers
  );

  const displayKeys: TierKey[] = ['S', 'A', 'B'];
  const rowsMarkup = displayKeys
    .map((key, idx) => {
      const cfg = room.tiers.find((t) => t.key === key) ?? DEFAULT_TIER_CONFIGS[idx]!;
      const y = 216 + idx * 82;
      const top = report.tiers[key].slice(0, 3);
      const pills =
        top.length > 0
          ? top
              .map((entry, pIdx) => {
                const x = 158 + pIdx * 320;
                return `
                  <rect x="${x}" y="${y + 11}" width="304" height="48" rx="6" fill="#171C28" stroke="#2B364C" stroke-width="1.5"/>
                  <text x="${x + 16}" y="${y + 42}" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="19" font-weight="700">${escapeXml(truncateText(entry.item.name, 20))}</text>
                  <text x="${x + 288}" y="${y + 41}" text-anchor="end" fill="#D9FF3F" font-family="monospace" font-size="16" font-weight="700">${(entry.mean ?? 0).toFixed(2)}</text>
                `;
              })
              .join('')
          : `<text x="164" y="${y + 43}" fill="#64748B" font-family="system-ui, -apple-system, sans-serif" font-size="19">No consensus items in ${escapeXml(cfg.label)}-Tier</text>`;

      return `
        <rect x="64" y="${y}" width="1072" height="70" rx="8" fill="#10141D" stroke="#242E42" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="70" rx="8" fill="${escapeXml(cfg.color)}"/>
        <text x="103" y="${y + 47}" text-anchor="middle" fill="${escapeXml(cfg.textColor)}" font-family="system-ui, -apple-system, sans-serif" font-size="34" font-weight="900">${escapeXml(truncateText(cfg.label, 4))}</text>
        ${pills}
      `;
    })
    .join('');

  const hotTake =
    report.superlatives.find((s) => s.id === 'wildestHotTake') ??
    report.superlatives[0] ??
    null;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#090B10"/>
  <rect x="28" y="28" width="1144" height="574" rx="14" fill="#0D1119" stroke="#242E42" stroke-width="2"/>
  <rect x="64" y="54" width="260" height="34" rx="4" fill="#D9FF3F"/>
  <text x="80" y="77" fill="#090B10" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="900" letter-spacing="1.6">CONSENSUS REVEALED</text>
  <text x="1136" y="78" text-anchor="end" fill="#94A3B8" font-family="monospace" font-size="18" font-weight="700">${report.activeBallotCount} BALLOTS • ${report.averageAgreementPct}% AGREEMENT • #${escapeXml(room.code)}</text>
  <text x="64" y="154" fill="#F8FAFC" font-family="system-ui, -apple-system, sans-serif" font-size="52" font-weight="900">${escapeXml(truncateText(room.title, 36))}</text>
  ${rowsMarkup}
  <rect x="64" y="480" width="1072" height="86" rx="8" fill="#171C28" stroke="#FF3B5C" stroke-width="1.5"/>
  <text x="86" y="512" fill="#FF3B5C" font-family="monospace" font-size="16" font-weight="800">${escapeXml(hotTake ? `${hotTake.title.toUpperCase()} — ${hotTake.subjectName.toUpperCase()} (${hotTake.metricLabel})` : 'OFFICIAL CONSENSUS VERDICT')}</text>
  <text x="86" y="546" fill="#E2E8F0" font-family="system-ui, -apple-system, sans-serif" font-size="21" font-weight="600">${escapeXml(truncateText(hotTake?.callout ?? 'Open the full board to compare every player ballot and vote in the fan poll.', 88))}</text>
</svg>`;
}

export function renderSitemapXml(config: AppConfig, publicRooms: RoomListItem[]): string {
  const origin = config.appOrigin;
  const staticPaths = ['/', '/packs', '/create', '/privacy', '/terms'];
  const urls: string[] = [
    ...staticPaths.map((p) => `${origin}${p}`),
    ...STARTER_PACKS.map((p) => `${origin}/solo/${p.slug}`),
    ...publicRooms.map((r) => `${origin}/r/${r.code}`),
  ];

  const entries = urls
    .map(
      (loc) => `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <changefreq>daily</changefreq>\n  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export function renderRobotsTxt(config: AppConfig): string {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /my-boards',
    `Sitemap: ${config.appOrigin}/sitemap.xml`,
    '',
  ].join('\n');
}

export function renderAdsTxt(config: AppConfig): string {
  if (config.adsTxtLine) {
    return `${config.adsTxtLine}\n`;
  }
  if (config.adsense.clientId) {
    const pubId = config.adsense.clientId.replace(/^ca-/, '');
    return `google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`;
  }
  return '# Tier Brawl (tierbrawl.com) ads.txt — configure ADS_TXT_LINE or ADSENSE_CLIENT_ID when AdSense is active\n';
}
