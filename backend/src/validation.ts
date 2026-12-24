import { z } from 'zod';
import { getStarterPack } from '../../shared/packs.js';
import {
  FAN_POLL_CATEGORIES,
  PASS_TIER_KEY,
  REACTION_KINDS,
  TIER_KEYS,
  TIMER_PRESETS,
  type TierConfig,
  type TierKey,
} from '../../shared/types.js';
import { validateRoomImageBudget } from '../../shared/imageUrl.js';

const XML_ILLEGAL_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function stripControlChars(value: string): string {
  return value.replace(XML_ILLEGAL_CONTROL_RE, '');
}

function cleanString(
  minLen: number,
  maxLen: number,
  minMsg?: string,
  maxMsg?: string
) {
  let inner = z.string();
  if (minLen > 0) {
    inner = minMsg ? inner.min(minLen, minMsg) : inner.min(minLen);
  }
  inner = maxMsg ? inner.max(maxLen, maxMsg) : inner.max(maxLen);
  return z
    .string()
    .transform((s) => stripControlChars(s).trim())
    .pipe(inner);
}

// Lightweight severe-slur & explicit abuse filter tuned for zero false positives on
// everyday words / starter-pack titles (avoids Scunthorpe false hits via word boundaries).
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const LEET_MAP: Record<string, string> = {
  '@': 'a',
  '4': 'a',
  '3': 'e',
  '1': 'i',
  '!': 'i',
  '0': 'o',
  '$': 's',
  '5': 's',
  '7': 't',
};

function normalizeModerationText(raw: string): string {
  const lowered = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(ZERO_WIDTH_RE, '')
    .toLowerCase();
  let mapped = '';
  for (const ch of lowered) {
    mapped += LEET_MAP[ch] ?? ch;
  }
  // Collapse 3+ repeated letters (e.g. "fuuuuck" -> "fuuck") while preserving legitimate doubles
  return mapped.replace(/([a-z])\1{2,}/g, '$1$1');
}

// Unambiguous severe slurs matched across letter-normalized text (no \b so handles like
// "xFaggotx" or "devonnigger" are caught), excluding rare benign substrings via lookbehinds.
const SUBSTRING_SEVERE_SLUR_RE =
  /(?:n+i+g+g+(?:e+r+|a+)|f+a+g+g+o+t+|k+i+k+e+|c+h+i+n+k+|w+e+t+b+a+c+k+|t+r+a+n+n+(?:y|i+e+s?)|r+e+t+a+r+d+|(?<!s)c+u+n+t+(?!horpe)|w+h+i+t+e+p+o+w+e+r+|h+e+i+l+h+i+t+l+e+r+|(?<!ashke)n+a+z+i+)/i;

// Unambiguous explicit profanity stems matched inside compound usernames ("fuckdevon", "shitlord", "bitchboy")
// while excluding benign English words ("shiitake", "mishit", "therapist").
const SUBSTRING_PROFANITY_STEM_RE =
  /(?:f+u+c+k+|(?<!m)s+h+i+t+(?!ake)|b+i+t+c+h+|w+h+o+r+e+|s+l+u+t+|(?<!the)r+a+p+i+s+t+)/i;

// Short Scunthorpe-prone tokens strictly require word boundaries (so "spicy", "despicable", "fagan" pass)
const WORD_BOUNDED_SLUR_RE = /\b(?:s+p+i+c+s?|k+k+k+|f+a+g+s?)\b/i;

export function containsDisallowedLanguage(text: string): boolean {
  if (!text) return false;
  const normalized = normalizeModerationText(text);
  const compactWords = normalized.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!compactWords) return false;
  if (WORD_BOUNDED_SLUR_RE.test(compactWords)) {
    return true;
  }
  const lettersOnly = normalized.replace(/[^a-z]+/g, '');
  if (!lettersOnly) return false;
  return (
    SUBSTRING_SEVERE_SLUR_RE.test(lettersOnly) ||
    SUBSTRING_PROFANITY_STEM_RE.test(lettersOnly)
  );
}

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex value');

export const tierKeySchema = z.enum(TIER_KEYS);
export const placementValueSchema = z.union([tierKeySchema, z.literal(PASS_TIER_KEY)]);

export const tierConfigSchema = z.object({
  key: tierKeySchema,
  label: cleanString(1, 12),
  subtitle: cleanString(0, 18).optional().default(''),
  color: hexColorSchema,
  textColor: hexColorSchema.default('#090B10'),
});

export const tierItemInputSchema = z.object({
  id: cleanString(1, 80).optional(),
  name: cleanString(1, 80, 'Item name required', 'Item name max 80 chars'),
  subtitle: cleanString(0, 60).optional(),
  imageUrl: z.string().trim().max(30_000).optional(),
  imageFit: z.enum(['cover', 'contain']).optional(),
  hideLabel: z.boolean().optional(),
});

export const createRoomSchema = z
  .object({
    title: cleanString(2, 90, 'Title must be at least 2 characters'),
    description: cleanString(0, 240).optional().default(''),
    category: cleanString(1, 40).optional().default('Custom'),
    packId: cleanString(1, 60).nullable().optional().default(null),
    quickBrawl: z.boolean().optional().default(false),
    isPublic: z.boolean().optional().default(false),
    allowLateJoin: z.boolean().optional().default(true),
    streamerMode: z.boolean().optional().default(false),
    hostDisplayName: cleanString(1, 32).optional(),
    timerSeconds: z
      .number()
      .int()
      .refine((n) => (TIMER_PRESETS as readonly number[]).includes(n), {
        message: 'Timer must be Untimed (0), 90s, 3m (180), or 5m (300).',
      })
      .optional()
      .default(0),
    startTimerImmediately: z.boolean().optional().default(false),
    autoRevealWhenAllLocked: z.boolean().optional().default(false),
    autoRevealMinPlayers: z.number().int().min(2).max(60).optional().default(2),
    tiers: z
      .array(tierConfigSchema)
      .min(3, 'Include at least 3 tiers')
      .max(8, 'Maximum 8 tiers allowed')
      .optional(),
    items: z
      .array(tierItemInputSchema)
      .max(40, 'Maximum 40 items per room')
      .optional()
      .default([]),
    hostPlacements: z.record(z.string().min(1).max(80), placementValueSchema).optional(),
    hostPlacementOrder: z.array(z.string().min(1).max(80)).max(60).optional(),
    clonedFromCode: cleanString(1, 12).nullable().optional().default(null),
  })
  .superRefine((data, ctx) => {
    if (data.hostDisplayName && containsDisallowedLanguage(data.hostDisplayName)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Please choose a different host display name.',
        path: ['hostDisplayName'],
      });
    }

    if (data.isPublic && containsDisallowedLanguage(data.title)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Public room titles cannot contain slurs or explicit profanity.',
        path: ['title'],
      });
    }

    if (data.tiers) {
      const seen = new Set<TierKey>();
      for (const tier of data.tiers) {
        if (seen.has(tier.key)) {
          ctx.addIssue({
            code: 'custom',
            message: `Duplicate tier key "${tier.key}"`,
            path: ['tiers'],
          });
        }
        seen.add(tier.key);
      }
      if (seen.size < 3 || seen.size > 8) {
        ctx.addIssue({
          code: 'custom',
          message: 'Provide between 3 and 8 unique tiers.',
          path: ['tiers'],
        });
      }
    }

    const hasValidStarterPack = Boolean(data.packId && getStarterPack(data.packId));
    if (data.items.length < 4 && !(data.quickBrawl && hasValidStarterPack)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Add at least 4 items to create a room',
        path: ['items'],
      });
    }

    if (data.items.length > 0) {
      const imgCheck = validateRoomImageBudget(data.items);
      if (!imgCheck.ok) {
        ctx.addIssue({
          code: 'custom',
          message: imgCheck.reason ?? 'Invalid image URL or image budget exceeded.',
          path: ['items'],
        });
      }
    }
  });

export const joinRoomSchema = z.object({
  displayName: cleanString(1, 32, 'Enter a display name', 'Max 32 characters').refine(
    (name) => !containsDisallowedLanguage(name),
    { message: 'Please choose a different display name.' }
  ),
});

export const saveBallotSchema = z.object({
  placements: z.record(z.string().min(1).max(80), placementValueSchema),
  placementOrder: z.array(z.string().min(1).max(80)).max(60).optional(),
});

export const lockBallotSchema = z.object({
  lockedIn: z.boolean(),
  placements: z.record(z.string().min(1).max(80), placementValueSchema).optional(),
  placementOrder: z.array(z.string().min(1).max(80)).max(60).optional(),
});

export const propBetSchema = z
  .object({
    haterParticipantId: cleanString(1, 80).nullable().optional(),
    polarizingItemId: cleanString(1, 80).nullable().optional(),
  })
  .refine((data) => Boolean(data.haterParticipantId || data.polarizingItemId), {
    message: 'Select at least one blind prop bet.',
  });

export const kickParticipantSchema = z.object({
  participantId: cleanString(1, 80, 'Participant ID is required'),
});

export const lobbyLockSchema = z.object({
  locked: z.boolean(),
});

export const showtimeSchema = z.object({
  stage: z.number().int().min(0).max(8).nullable(),
});

export const reportRoomSchema = z.object({
  reason: cleanString(0, 200).optional(),
});

export const reportTemplateSchema = z.object({
  reason: cleanString(0, 200).optional(),
});

export const createTemplateSchema = z
  .object({
    title: cleanString(3, 90, 'Template title must be at least 3 characters'),
    description: cleanString(0, 240).optional().default(''),
    category: cleanString(1, 40).optional().default('Custom'),
    tiers: z
      .array(tierConfigSchema)
      .min(3, 'Include at least 3 tiers')
      .max(8, 'Maximum 8 tiers allowed')
      .optional(),
    items: z
      .array(tierItemInputSchema)
      .min(4, 'Add at least 4 contenders to publish a template')
      .max(40, 'Maximum 40 contenders per template'),
  })
  .superRefine((data, ctx) => {
    if (containsDisallowedLanguage(data.title)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Template titles cannot contain slurs or explicit profanity.',
        path: ['title'],
      });
    }
    if (data.description && containsDisallowedLanguage(data.description)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Template descriptions cannot contain slurs or explicit profanity.',
        path: ['description'],
      });
    }
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i]!;
      if (
        containsDisallowedLanguage(item.name) ||
        (item.subtitle && containsDisallowedLanguage(item.subtitle))
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Contender names cannot contain slurs or explicit profanity.',
          path: ['items', i, 'name'],
        });
        break;
      }
    }
    if (data.tiers) {
      const seen = new Set<TierKey>();
      for (const tier of data.tiers) {
        if (seen.has(tier.key)) {
          ctx.addIssue({
            code: 'custom',
            message: `Duplicate tier key "${tier.key}"`,
            path: ['tiers'],
          });
        }
        seen.add(tier.key);
      }
    }
    const imgCheck = validateRoomImageBudget(data.items);
    if (!imgCheck.ok) {
      ctx.addIssue({
        code: 'custom',
        message: imgCheck.reason ?? 'Invalid image URL or image budget exceeded.',
        path: ['items'],
      });
    }
  });

export const discordActivityTokenSchema = z.object({
  code: cleanString(1, 256, 'Authorization code is required'),
});

export const reactionChirpSchema = z.object({
  kind: z.enum(REACTION_KINDS),
  authorName: cleanString(1, 32)
    .refine((name) => !containsDisallowedLanguage(name), {
      message: 'Please choose a different display name.',
    })
    .optional(),
  targetParticipantId: cleanString(0, 80).nullable().optional(),
  targetItemId: cleanString(0, 80).nullable().optional(),
});

export const fanVoteSchema = z.object({
  category: z.enum(FAN_POLL_CATEGORIES),
  targetParticipantId: cleanString(1, 80),
});

export const soloSubmitSchema = z.object({
  placements: z.record(z.string().min(1).max(80), placementValueSchema),
  recordVote: z.boolean().optional().default(true),
});

export const localSignInSchema = z.object({
  provider: z.enum(['google', 'discord', 'twitch']),
  displayName: cleanString(1, 32, 'Display name required', 'Max 32 characters')
    .refine((name) => !containsDisallowedLanguage(name), {
      message: 'Please choose a different display name.',
    })
    .optional(),
});

export const telemetrySchema = z.object({
  event: cleanString(1, 60).refine((s) => /^[a-z0-9._-]+$/i.test(s), {
    message: 'Invalid telemetry event name.',
  }),
  roomCode: cleanString(0, 12).optional(),
  packId: cleanString(0, 60).optional(),
  meta: z
    .record(
      cleanString(1, 40),
      z.union([cleanString(0, 160), z.number(), z.boolean(), z.null()])
    )
    .refine((rec) => Object.keys(rec).length <= 12, {
      message: 'Telemetry metadata may contain at most 12 keys.',
    })
    .optional(),
});

export const resolveImagesSchema = z.object({
  queries: z.array(cleanString(1, 100)).min(1).max(40),
});

export const rematchSchema = z
  .object({
    title: cleanString(2, 90).optional(),
    timerSeconds: z
      .number()
      .int()
      .refine((n) => (TIMER_PRESETS as readonly number[]).includes(n))
      .optional(),
    isPublic: z.boolean().optional(),
    packId: cleanString(1, 60).nullable().optional(),
    quickBrawl: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.isPublic && data.title && containsDisallowedLanguage(data.title)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Public room titles cannot contain slurs or explicit profanity.',
        path: ['title'],
      });
    }
  });

export function normalizeTierOrder(tiers: TierConfig[]): TierConfig[] {
  const byKey = new Map(tiers.map((t) => [t.key, t]));
  return TIER_KEYS.filter((key) => byKey.has(key)).map((key) => byKey.get(key)!);
}
