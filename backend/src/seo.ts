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
        title: `Room ${code} | Tier Brawl`,
        description: 'Multiplayer blind tier-list and consensus reveal war room.',
        canonicalUrl: `${origin}/r/${code}`,
        ogImageUrl: `${origin}/api/og/default.png`,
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
        ? `${room.title}: Consensus Reveal | Tier Brawl`
        : `${room.title}: Join Blind Tier-List (${code}) | Tier Brawl`;
    const description =
      room.phase === 'revealed'
        ? `${room.participants.length} players locked in blind on "${room.title}". View the averaged S–F consensus tier board, superlatives, and wildest hot takes.`
        : `Join "${room.title}" on Tier Brawl (${room.items.length} items). Rank S–F in secret with zero signup required.`;

    const jsonLd: Record<string, unknown> = indexable
      ? {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `${room.title}: Consensus Tier List`,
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
      ogImageUrl: `${origin}/api/og/room/${room.code}.png`,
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
        title: `${pack.title}: Solo vs. Global Crowd Tier List | Tier Brawl`,
        description: `Rank ${pack.items.length} ${pack.title} contenders S–F and compare your ballot against global Tier Brawl crowd averages.`,
        canonicalUrl: `${origin}/solo/${pack.slug}`,
        ogImageUrl: `${origin}/api/og/pack/${pack.slug}.png`,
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
      title: 'Curated Tier-List Packs | Tier Brawl',
      description:
        'Browse 30 curated tier-list packs across sports, food & drink, movies & TV, gaming & music, group chat chaos, and tech & work. Play solo vs. the global crowd or host a live room.',
      canonicalUrl: `${origin}/packs`,
      ogImageUrl: `${origin}/api/og/default.png`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Tier Brawl Packs',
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
      ogImageUrl: `${origin}/api/og/default.png`,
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
      title: 'My Boards | Tier Brawl',
      description: 'Saved and hosted multiplayer blind tier-list war rooms.',
      canonicalUrl: `${origin}/my-boards`,
      ogImageUrl: `${origin}/api/og/default.png`,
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
      ogImageUrl: `${origin}/api/og/default.png`,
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
      ogImageUrl: `${origin}/api/og/default.png`,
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

  if (cleanPath === '/credits') {
    return {
      title: 'Image Credits & Attribution | Tier Brawl',
      description:
        'Open-license Wikimedia Commons attributions and first-party original artwork credits for all Tier Brawl starter packs.',
      canonicalUrl: `${origin}/credits`,
      ogImageUrl: `${origin}/api/og/default.png`,
      robots: 'index, follow',
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Tier Brawl Image Credits & Attribution',
        url: `${origin}/credits`,
      },
    };
  }

  // Default Home
  return {
    title: 'Tier Brawl: Lock Your Tiers in Secret. Expose the Worst Takes.',
    description:
      'Blind multiplayer tier lists with friends. Lock in S–F picks without peeking, then reveal the group consensus and wildest hot takes.',
    canonicalUrl: `${origin}/`,
    ogImageUrl: `${origin}/api/og/default.png`,
    robots: 'index, follow',
    ogType: 'website',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Tier Brawl',
      applicationCategory: 'GameApplication',
      operatingSystem: 'Any',
      url: `${origin}/`,
      image: `${origin}/tierbrawl.png`,
      description:
        'Blind multiplayer tier lists with friends. Lock in S–F picks in secret, reveal the consensus board, and expose the worst takes.',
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
    `<meta property="og:image:type" content="image/png" />`,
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

function renderBrandIconSvg(x: number, y: number, size: number, rx = 18): string {
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 128 128" fill="none">
    <rect width="128" height="128" rx="${rx}" fill="#090B10"/>
    <rect x="13" y="16" width="28" height="28" fill="#FF3B5C"/>
    <polygon points="47,16 115,16 101,44 47,44" fill="#F5F7FB"/>
    <rect x="13" y="50" width="28" height="28" fill="#D9FF3F"/>
    <polygon points="47,50 98,50 84,78 47,78" fill="#F5F7FB"/>
    <rect x="13" y="84" width="28" height="28" fill="#F5F7FB"/>
    <polygon points="47,84 81,84 67,112 47,112" fill="#F5F7FB"/>
  </svg>`;
}

function renderObsidianFrame(): string {
  return `
  <rect width="1200" height="630" fill="#0B0D12"/>
  <rect x="24" y="24" width="1152" height="582" rx="12" fill="#12151E" stroke="#262D3D" stroke-width="2"/>
  <rect x="24" y="24" width="384" height="6" fill="#FF3B5C"/>
  <rect x="408" y="24" width="384" height="6" fill="#F5C518"/>
  <rect x="792" y="24" width="384" height="6" fill="#D9FF3F"/>`;
}

const OG_TIER_PALETTE: Record<TierKey, { color: string; fg: string }> = {
  S: { color: '#D92D42', fg: '#FFFFFF' },
  A: { color: '#F97316', fg: '#0B0D12' },
  B: { color: '#F5C518', fg: '#0B0D12' },
  C: { color: '#22C55E', fg: '#0B0D12' },
  D: { color: '#2563EB', fg: '#FFFFFF' },
  F: { color: '#475063', fg: '#F5F7FB' },
};

const FONT_DISPLAY = 'Bricolage Grotesque, DM Sans, sans-serif';
const FONT_BODY = 'DM Sans, sans-serif';
const FONT_MONO = 'IBM Plex Mono, monospace';

export function renderDefaultOgSvg(): string {
  const rows: Array<{ key: TierKey; items: Array<{ name: string; tag?: 'UNANIMOUS' | 'WAR' }> }> = [
    {
      key: 'S',
      items: [
        { name: 'CHICK-FIL-A', tag: 'UNANIMOUS' },
        { name: 'IN-N-OUT' },
        { name: 'ELDEN RING' },
      ],
    },
    {
      key: 'A',
      items: [{ name: "CULVER'S" }, { name: 'POPEYES' }, { name: 'THE DARK KNIGHT' }],
    },
    {
      key: 'B',
      items: [{ name: 'TACO BELL', tag: 'WAR' }, { name: "WENDY'S" }, { name: 'MARIO KART' }],
    },
    {
      key: 'F',
      items: [{ name: 'SUBWAY', tag: 'UNANIMOUS' }, { name: 'CANDY CORN' }],
    },
  ];

  const rowsMarkup = rows
    .map((row, idx) => {
      const y = 266 + idx * 78;
      const style = OG_TIER_PALETTE[row.key];
      const pills = row.items
        .map((it, pIdx) => {
          const x = 158 + pIdx * 314;
          const border =
            it.tag === 'WAR' ? '#FF3B5C' : it.tag === 'UNANIMOUS' ? '#F5C518' : '#2C3448';
          const badge =
            it.tag === 'WAR'
              ? `<rect x="${x + 206}" y="${y + 19}" width="78" height="24" rx="4" fill="#2A151B" stroke="#FF3B5C" stroke-width="1"/><text x="${x + 245}" y="${y + 35}" text-anchor="middle" fill="#FF7B8E" font-family="${FONT_MONO}" font-size="11" font-weight="700">WAR ZONE</text>`
              : it.tag === 'UNANIMOUS'
                ? `<rect x="${x + 200}" y="${y + 19}" width="84" height="24" rx="4" fill="#282211" stroke="#F5C518" stroke-width="1"/><text x="${x + 242}" y="${y + 35}" text-anchor="middle" fill="#FBD051" font-family="${FONT_MONO}" font-size="11" font-weight="700">UNANIMOUS</text>`
                : '';
          return `
            <rect x="${x}" y="${y + 10}" width="298" height="46" rx="6" fill="#191E2B" stroke="${border}" stroke-width="1.5"/>
            <text x="${x + 16}" y="${y + 40}" fill="#F2F4F8" font-family="${FONT_BODY}" font-size="19" font-weight="700">${escapeXml(it.name)}</text>
            ${badge}
          `;
        })
        .join('');
      return `
        <rect x="64" y="${y}" width="1072" height="66" rx="8" fill="#141822" stroke="#262D3D" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="66" rx="8" fill="${style.color}"/>
        <text x="103" y="${y + 45}" text-anchor="middle" fill="${style.fg}" font-family="${FONT_DISPLAY}" font-size="34" font-weight="800">${row.key}</text>
        ${pills}
      `;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  ${renderObsidianFrame()}
  ${renderBrandIconSvg(64, 58, 38)}
  <rect x="112" y="58" width="174" height="38" rx="6" fill="#D9FF3F"/>
  <text x="199" y="83" text-anchor="middle" fill="#0B0D12" font-family="${FONT_MONO}" font-size="17" font-weight="700" letter-spacing="1.5">TIER BRAWL</text>
  <text x="1136" y="83" text-anchor="end" fill="#8B96AC" font-family="${FONT_MONO}" font-size="17" font-weight="700">ZERO SIGNUP · BLIND REVEAL</text>
  <text x="64" y="164" fill="#F2F4F8" font-family="${FONT_DISPLAY}" font-size="52" font-weight="800">Lock your tiers in secret.</text>
  <text x="64" y="218" fill="#FF7B8E" font-family="${FONT_DISPLAY}" font-size="38" font-weight="800">Expose the worst takes.</text>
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

  const displayTiers: TierKey[] = ['S', 'A', 'B', 'F'];
  const rowsMarkup = displayTiers
    .map((key, idx) => {
      const style = OG_TIER_PALETTE[key];
      const y = 250 + idx * 82;
      const top = grouped[key].slice(0, 3);
      const pills =
        top.length > 0
          ? top
              .map((it, pIdx) => {
                const x = 158 + pIdx * 320;
                return `
                  <rect x="${x}" y="${y + 11}" width="304" height="48" rx="6" fill="#191E2B" stroke="#2C3448" stroke-width="1.5"/>
                  <text x="${x + 16}" y="${y + 42}" fill="#F2F4F8" font-family="${FONT_BODY}" font-size="18" font-weight="700">${escapeXml(truncateText(it.name, 19))}</text>
                  <text x="${x + 288}" y="${y + 41}" text-anchor="end" fill="#8B96AC" font-family="${FONT_MONO}" font-size="15" font-weight="700">${it.mean.toFixed(1)}/5</text>
                `;
              })
              .join('')
          : `<text x="166" y="${y + 42}" fill="#8B96AC" font-family="${FONT_BODY}" font-size="18" font-weight="500">No items ranked in ${key}-Tier yet</text>`;
      return `
        <rect x="64" y="${y}" width="1072" height="70" rx="8" fill="#141822" stroke="#262D3D" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="70" rx="8" fill="${style.color}"/>
        <text x="103" y="${y + 47}" text-anchor="middle" fill="${style.fg}" font-family="${FONT_DISPLAY}" font-size="36" font-weight="800">${key}</text>
        ${pills}
      `;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  ${renderObsidianFrame()}
  ${renderBrandIconSvg(64, 56, 36)}
  <rect x="110" y="56" width="328" height="36" rx="6" fill="#D9FF3F"/>
  <text x="274" y="80" text-anchor="middle" fill="#0B0D12" font-family="${FONT_MONO}" font-size="16" font-weight="700" letter-spacing="1.2">TIER BRAWL · GLOBAL CROWD</text>
  <text x="1136" y="81" text-anchor="end" fill="#8B96AC" font-family="${FONT_MONO}" font-size="17" font-weight="700">${pack.items.length} ITEMS · ${escapeXml(pack.category.toUpperCase())}</text>
  <text x="64" y="160" fill="#F2F4F8" font-family="${FONT_DISPLAY}" font-size="54" font-weight="800">${escapeXml(truncateText(pack.title, 34))}</text>
  <text x="64" y="208" fill="#B5BDCE" font-family="${FONT_BODY}" font-size="24" font-weight="500">${escapeXml(truncateText(pack.tagline, 78))}</text>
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
  ${renderObsidianFrame()}
  ${renderBrandIconSvg(64, 60, 40)}
  <rect x="116" y="60" width="276" height="40" rx="6" fill="#D9FF3F"/>
  <text x="254" y="86" text-anchor="middle" fill="#0B0D12" font-family="${FONT_MONO}" font-size="17" font-weight="700" letter-spacing="1.6">BLIND RANKING LIVE</text>
  <text x="1136" y="87" text-anchor="end" fill="#F2F4F8" font-family="${FONT_MONO}" font-size="22" font-weight="700">#${escapeXml(room.code)}</text>
  <text x="64" y="204" fill="#F2F4F8" font-family="${FONT_DISPLAY}" font-size="56" font-weight="800">${escapeXml(truncateText(room.title, 34))}</text>
  <text x="64" y="260" fill="#B5BDCE" font-family="${FONT_BODY}" font-size="27" font-weight="500">Host: ${escapeXml(truncateText(room.hostDisplayName, 24))} · ${room.items.length} items · Zero signup</text>
  <rect x="64" y="322" width="1072" height="130" rx="10" fill="#191E2B" stroke="#333D54" stroke-width="1.5"/>
  <text x="102" y="378" fill="#D9FF3F" font-family="${FONT_MONO}" font-size="30" font-weight="700">${lockedCount}/${room.participants.length} PLAYERS LOCKED IN</text>
  <text x="102" y="422" fill="#B5BDCE" font-family="${FONT_BODY}" font-size="23" font-weight="500">Ballots stay sealed until Consensus Reveal. Click to drop your picks.</text>
  <text x="64" y="556" fill="#8B96AC" font-family="${FONT_MONO}" font-size="18" font-weight="700">TIERBRAWL.COM/R/${escapeXml(room.code)}</text>
</svg>`;
  }

  // Revealed consensus board OG preview: show S, A, and F for maximum debate contrast!
  const report = computeConsensusReport(
    room.items,
    room.participants.map((p) => ({
      participantId: p.id,
      displayName: p.displayName,
      placements: p.placements,
    })),
    room.tiers
  );

  const displayKeys: TierKey[] = ['S', 'A', 'F'];
  const rowsMarkup = displayKeys
    .map((key, idx) => {
      const cfg = room.tiers.find((t) => t.key === key) ?? DEFAULT_TIER_CONFIGS[idx]!;
      const fallbackPalette = OG_TIER_PALETTE[key];
      const stampColor = cfg.color === '#262930' ? fallbackPalette.color : cfg.color;
      const stampInk = cfg.color === '#262930' ? fallbackPalette.fg : cfg.textColor;
      const y = 212 + idx * 80;
      const top = report.tiers[key].slice(0, 3);
      const pills =
        top.length > 0
          ? top
              .map((entry, pIdx) => {
                const x = 158 + pIdx * 320;
                const border =
                  entry.badge === 'WARZONE'
                    ? '#FF3B5C'
                    : entry.badge === 'UNANIMOUS'
                      ? '#F5C518'
                      : '#2C3448';
                return `
                  <rect x="${x}" y="${y + 10}" width="304" height="48" rx="6" fill="#191E2B" stroke="${border}" stroke-width="1.5"/>
                  <text x="${x + 16}" y="${y + 41}" fill="#F2F4F8" font-family="${FONT_BODY}" font-size="18" font-weight="700">${escapeXml(truncateText(entry.item.name, 18))}</text>
                  <text x="${x + 288}" y="${y + 40}" text-anchor="end" fill="#8B96AC" font-family="${FONT_MONO}" font-size="15" font-weight="700">${(entry.mean ?? 0).toFixed(1)}/5</text>
                `;
              })
              .join('')
          : `<text x="166" y="${y + 42}" fill="#8B96AC" font-family="${FONT_BODY}" font-size="18" font-weight="500">No consensus items in ${escapeXml(cfg.label)}-Tier</text>`;

      return `
        <rect x="64" y="${y}" width="1072" height="68" rx="8" fill="#141822" stroke="#262D3D" stroke-width="1.5"/>
        <rect x="64" y="${y}" width="78" height="68" rx="8" fill="${escapeXml(stampColor)}"/>
        <text x="103" y="${y + 46}" text-anchor="middle" fill="${escapeXml(stampInk)}" font-family="${FONT_DISPLAY}" font-size="34" font-weight="800">${escapeXml(truncateText(cfg.label, 4))}</text>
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
  ${renderObsidianFrame()}
  ${renderBrandIconSvg(64, 52, 36)}
  <rect x="110" y="52" width="260" height="36" rx="6" fill="#D9FF3F"/>
  <text x="240" y="76" text-anchor="middle" fill="#0B0D12" font-family="${FONT_MONO}" font-size="16" font-weight="700" letter-spacing="1.4">CONSENSUS REVEALED</text>
  <text x="1136" y="77" text-anchor="end" fill="#8B96AC" font-family="${FONT_MONO}" font-size="17" font-weight="700">${report.activeBallotCount} BALLOTS · ${report.averageAgreementPct}% AGREEMENT · #${escapeXml(room.code)}</text>
  <text x="64" y="152" fill="#F2F4F8" font-family="${FONT_DISPLAY}" font-size="50" font-weight="800">${escapeXml(truncateText(room.title, 36))}</text>
  ${rowsMarkup}
  <rect x="64" y="472" width="1072" height="96" rx="8" fill="#2A151B" stroke="#FF3B5C" stroke-width="2"/>
  <rect x="64" y="472" width="8" height="96" rx="2" fill="#FF3B5C"/>
  <text x="92" y="508" fill="#FF7B8E" font-family="${FONT_MONO}" font-size="16" font-weight="700" letter-spacing="1.2">${escapeXml(hotTake ? `${hotTake.title.toUpperCase()}: ${hotTake.subjectName.toUpperCase()} (${hotTake.metricLabel})` : 'OFFICIAL CONSENSUS VERDICT')}</text>
  <text x="92" y="544" fill="#F2F4F8" font-family="${FONT_BODY}" font-size="22" font-weight="700">${escapeXml(truncateText(hotTake?.callout ?? 'Open the board to compare ballots and vote in the fan poll.', 82))}</text>
</svg>`;
}

export function renderSitemapXml(config: AppConfig, publicRooms: RoomListItem[]): string {
  const origin = config.appOrigin;
  const staticPaths = ['/', '/packs', '/create', '/privacy', '/terms', '/credits'];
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
  return '# Tier Brawl (tierbrawl.com) ads.txt: configure ADS_TXT_LINE or ADSENSE_CLIENT_ID when AdSense is active\n';
}
