import { z } from 'zod';
import {
  FAN_POLL_CATEGORIES,
  REACTION_KINDS,
  TIER_KEYS,
  TIMER_PRESETS,
  type TierConfig,
  type TierKey,
} from '../../shared/types.js';
import { validateRoomImageBudget } from '../../shared/imageUrl.js';

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex value');

export const tierKeySchema = z.enum(TIER_KEYS);

export const tierConfigSchema = z.object({
  key: tierKeySchema,
  label: z.string().trim().min(1).max(12),
  subtitle: z.string().trim().max(18).default(''),
  color: hexColorSchema,
  textColor: hexColorSchema.default('#090B10'),
});

export const tierItemInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1, 'Item name required').max(80, 'Item name max 80 chars'),
  subtitle: z.string().trim().max(60).optional(),
  imageUrl: z.string().trim().max(30_000).optional(),
  imageFit: z.enum(['cover', 'contain']).optional(),
  hideLabel: z.boolean().optional(),
});

export const createRoomSchema = z
  .object({
    title: z.string().trim().min(2, 'Title must be at least 2 characters').max(90),
    description: z.string().trim().max(240).optional().default(''),
    category: z.string().trim().min(1).max(40).optional().default('Custom'),
    packId: z.string().trim().max(60).nullable().optional().default(null),
    isPublic: z.boolean().optional().default(false),
    hostDisplayName: z.string().trim().min(1).max(32).optional(),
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
    tiers: z.array(tierConfigSchema).length(6).optional(),
    items: z
      .array(tierItemInputSchema)
      .min(4, 'Add at least 4 items to create a room')
      .max(40, 'Maximum 40 items per room'),
    clonedFromCode: z.string().trim().max(12).nullable().optional().default(null),
  })
  .superRefine((data, ctx) => {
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
      if (seen.size !== 6) {
        ctx.addIssue({
          code: 'custom',
          message: 'All 6 tiers (S, A, B, C, D, F) must be provided.',
          path: ['tiers'],
        });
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

export const joinRoomSchema = z.object({
  displayName: z.string().trim().min(1, 'Enter a display name').max(32, 'Max 32 characters'),
});

export const saveBallotSchema = z.object({
  placements: z.record(z.string().min(1).max(80), tierKeySchema),
  placementOrder: z.array(z.string().min(1).max(80)).max(60).optional(),
});

export const lockBallotSchema = z.object({
  lockedIn: z.boolean(),
  placements: z.record(z.string().min(1).max(80), tierKeySchema).optional(),
  placementOrder: z.array(z.string().min(1).max(80)).max(60).optional(),
});

export const reactionChirpSchema = z.object({
  kind: z.enum(REACTION_KINDS),
  authorName: z.string().trim().min(1).max(32).optional(),
  targetParticipantId: z.string().trim().max(80).nullable().optional(),
  targetItemId: z.string().trim().max(80).nullable().optional(),
});

export const fanVoteSchema = z.object({
  category: z.enum(FAN_POLL_CATEGORIES),
  targetParticipantId: z.string().trim().min(1).max(80),
});

export const soloSubmitSchema = z.object({
  placements: z.record(z.string().min(1).max(80), tierKeySchema),
  recordVote: z.boolean().optional().default(true),
});

export const privacyUpdateSchema = z.object({
  doNotSell: z.boolean(),
});

export const localSignInSchema = z.object({
  provider: z.enum(['google', 'discord']),
  displayName: z.string().trim().min(1, 'Display name required').max(32, 'Max 32 characters').optional(),
});

export const telemetrySchema = z.object({
  event: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9._-]+$/i),
  roomCode: z.string().trim().max(12).optional(),
  packId: z.string().trim().max(60).optional(),
  meta: z.record(z.string().max(40), z.union([z.string().max(160), z.number(), z.boolean(), z.null()])).optional(),
});

export const resolveImagesSchema = z.object({
  queries: z.array(z.string().trim().min(1).max(100)).min(1).max(40),
});

export const rematchSchema = z.object({
  title: z.string().trim().min(2).max(90).optional(),
  timerSeconds: z
    .number()
    .int()
    .refine((n) => (TIMER_PRESETS as readonly number[]).includes(n))
    .optional(),
  isPublic: z.boolean().optional(),
});

export function normalizeTierOrder(tiers: TierConfig[]): TierConfig[] {
  const byKey = new Map(tiers.map((t) => [t.key, t]));
  return TIER_KEYS.map((key) => byKey.get(key)!);
}
