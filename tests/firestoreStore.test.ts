import assert from 'node:assert/strict';
import test from 'node:test';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { FirestoreStore } from '../backend/src/store/firestoreStore.js';
import { DEFAULT_TIER_CONFIGS, type RoomDocument } from '../shared/types.js';

/** Minimal in-memory Firestore fake implementing the exact subset used by FirestoreStore. */
function createFakeFirestore() {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  const readLog: string[] = [];

  const getCol = (name: string) => {
    let col = collections.get(name);
    if (!col) {
      col = new Map();
      collections.set(name, col);
    }
    return col;
  };

  const applyMerge = (
    existing: Record<string, unknown> | undefined,
    incoming: Record<string, unknown>
  ): Record<string, unknown> => {
    const base: Record<string, unknown> = existing ? structuredClone(existing) : {};
    for (const [k, v] of Object.entries(incoming)) {
      if (v && typeof v === 'object' && Array.isArray((v as { elements?: unknown[] }).elements)) {
        const cur = Array.isArray(base[k]) ? [...(base[k] as unknown[])] : [];
        for (const el of (v as { elements: unknown[] }).elements) {
          if (!cur.includes(el)) cur.push(el);
        }
        base[k] = cur;
      } else {
        base[k] = v instanceof Timestamp ? v : structuredClone(v);
      }
    }
    return base;
  };

  const makeDocRef = (colName: string, id: string) => ({
    __col: colName,
    __id: id,
    async create(data: Record<string, unknown>) {
      const col = getCol(colName);
      if (col.has(id)) {
        const err = new Error('ALREADY_EXISTS') as Error & { code: number };
        err.code = 6;
        throw err;
      }
      col.set(id, applyMerge(undefined, data));
    },
    async get() {
      readLog.push(`${colName}/${id}`);
      const raw = getCol(colName).get(id);
      return {
        id,
        exists: raw !== undefined,
        data: () => (raw ? applyMerge(undefined, raw) : undefined),
      };
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      const col = getCol(colName);
      col.set(id, opts?.merge ? applyMerge(col.get(id), data) : applyMerge(undefined, data));
    },
    async delete() {
      getCol(colName).delete(id);
    },
  });

  const makeQuery = (
    colName: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    order?: { field: string; dir: 'asc' | 'desc' },
    lim?: number
  ) => ({
    where(field: string, op: string, value: unknown) {
      return makeQuery(colName, [...filters, { field, op, value }], order, lim);
    },
    orderBy(field: string, dir: 'asc' | 'desc' = 'asc') {
      return makeQuery(colName, filters, { field, dir }, lim);
    },
    limit(n: number) {
      return makeQuery(colName, filters, order, n);
    },
    async get() {
      readLog.push(`query:${colName}`);
      let entries = Array.from(getCol(colName).entries()).filter(([, doc]) =>
        filters.every(({ field, op, value }) => {
          const actual = doc[field];
          if (op === '==') return actual === value;
          if (op === 'array-contains') return Array.isArray(actual) && actual.includes(value);
          return false;
        })
      );
      if (order) {
        entries.sort(([, a], [, b]) => {
          const av = Number(a[order.field] ?? 0);
          const bv = Number(b[order.field] ?? 0);
          return order.dir === 'desc' ? bv - av : av - bv;
        });
      }
      if (lim !== undefined) entries = entries.slice(0, lim);
      const docs = entries.map(([id, raw]) => ({
        id,
        exists: true,
        data: () => applyMerge(undefined, raw),
      }));
      return { empty: docs.length === 0, docs };
    },
  });

  const db = {
    collection(colName: string) {
      return {
        doc: (id: string) => makeDocRef(colName, id),
        where: (field: string, op: string, value: unknown) =>
          makeQuery(colName, [{ field, op, value }]),
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      const tx = {
        get: (ref: ReturnType<typeof makeDocRef>) => ref.get(),
        set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>) => {
          writes.push(() => getCol(ref.__col).set(ref.__id, applyMerge(undefined, data)));
        },
        delete: (ref: ReturnType<typeof makeDocRef>) => {
          writes.push(() => getCol(ref.__col).delete(ref.__id));
        },
      };
      const result = await fn(tx);
      for (const apply of writes) apply();
      return result;
    },
  };

  return { db: db as unknown as Firestore, collections, readLog };
}

function makeRoomDoc(overrides: Partial<RoomDocument> = {}): RoomDocument {
  const now = Date.now();
  return {
    code: 'ABC123',
    title: 'Test Board',
    description: '',
    category: 'Food & Drink',
    packId: 'fast-food-chains',
    isPublic: false,
    ownerUid: null,
    ownerGuestId: 'guest-1',
    expiresAt: now + 86_400_000,
    hostDisplayName: 'GuestHost',
    memberUids: [],
    auditUids: [],
    autoRevealWhenAllLocked: false,
    autoRevealMinPlayers: 2,
    tiers: structuredClone(DEFAULT_TIER_CONFIGS),
    items: [{ id: 'item-1', name: 'In-N-Out' }],
    phase: 'ranking',
    timerSeconds: 0,
    timerStartedAt: null,
    timerEndsAt: null,
    createdAt: now,
    updatedAt: now,
    revealedAt: null,
    crowdStatsApplied: false,
    clonedFromCode: null,
    version: 1,
    participants: [
      {
        id: 'p-1',
        displayName: 'GuestHost',
        uid: null,
        guestId: 'guest-1',
        isHost: true,
        joinedAt: now,
        lockedIn: false,
        lockedAt: null,
        placements: { 'item-1': 'S' },
        updatedAt: now,
      },
    ],
    reactions: [],
    fanVotes: [],
    ...overrides,
  };
}

test('FirestoreStore writes/strips ttlAt, enforces negative & monotonic caching, and gates pack_stats reads on mayReveal', async () => {
  const { db, collections, readLog } = createFakeFirestore();
  const store = new FirestoreStore('tierbrawl-test', db);

  // 1. Missing room & pack stats are negatively cached (second read hits 0 Firestore reads)
  assert.equal(await store.getRoom('NOPE99'), null);
  const readsAfterMiss = readLog.length;
  assert.equal(await store.getRoom('NOPE99'), null);
  assert.equal(readLog.length, readsAfterMiss, 'Missing room should be negatively cached');

  assert.equal(await store.getPackCrowdStats('fast-food-chains'), null);
  const readsAfterPackMiss = readLog.length;
  assert.equal(await store.getPackCrowdStats('fast-food-chains'), null);
  assert.equal(readLog.length, readsAfterPackMiss, 'Missing pack_stats should be negatively cached');

  // 2. Guest room writes Timestamp ttlAt in Firestore, stripped cleanly when returned
  const room = makeRoomDoc();
  await store.createRoom(room);
  const rawStored = collections.get('rooms')?.get('ABC123');
  assert.ok(rawStored?.ttlAt instanceof Timestamp, 'Guest room must persist Firestore ttlAt Timestamp');
  const fetched = await store.getRoom('ABC123');
  assert.equal('ttlAt' in (fetched as unknown as Record<string, unknown>), false);

  // 3. Non-reveal mutateRoom (mayReveal omitted/false) must NOT read pack_stats in transaction
  readLog.length = 0;
  await store.mutateRoom('ABC123', (r) => {
    r.version += 1;
    return { room: r, result: undefined };
  });
  assert.ok(
    !readLog.some((entry) => entry.startsWith('pack_stats/')),
    'Non-reveal mutation must skip pack_stats transaction read'
  );

  // 4. Reveal mutateRoom (mayReveal: true) reads & atomically updates pack_stats
  readLog.length = 0;
  await store.mutateRoom(
    'ABC123',
    (r) => {
      r.phase = 'revealed';
      r.crowdStatsApplied = true;
      r.version += 1;
      return {
        room: r,
        result: undefined,
        crowdDelta: {
          packId: 'fast-food-chains',
          itemScores: [{ itemId: 'item-1', scoreSum: 5, voteCount: 1 }],
        },
      };
    },
    { mayReveal: true }
  );
  assert.ok(readLog.includes('pack_stats/fast-food-chains'));
  const stats = await store.getPackCrowdStats('fast-food-chains');
  assert.equal(stats?.roomsCompleted, 1);
  assert.equal(stats?.items['item-1']?.scoreSum, 5);

  // 5. Monotonic room cache rejects stale lower-version overwrites from out-of-order list queries
  const staleDoc = collections.get('rooms')?.get('ABC123');
  assert.ok(staleDoc);
  staleDoc.version = 1;
  staleDoc.memberUids = ['stale-viewer'];
  await store.listUserRooms('stale-viewer');
  const cachedRoom = await store.getRoom('ABC123');
  assert.equal(cachedRoom?.version, 3, 'Stale version 1 read must not overwrite cached version 3');
});

test('FirestoreStore claimGuestToAccount promotes ownership (clearing ttlAt) and deleteAndAnonymizeAccount scrubs all traces', async () => {
  const { db, collections } = createFakeFirestore();
  const store = new FirestoreStore('tierbrawl-test', db);

  const room = makeRoomDoc({
    phase: 'revealed',
    reactions: [
      {
        id: 'rx-1',
        kind: 'CRIMINAL',
        authorName: 'GuestHost',
        authorKey: 'guest:guest-1',
        createdAt: Date.now(),
      },
    ],
    fanVotes: [
      { voterKey: 'guest:guest-1', category: 'best', targetParticipantId: 'p-1', createdAt: 1 },
      { voterKey: 'guest:guest-1', category: 'unhinged', targetParticipantId: 'p-1', createdAt: 1 },
      { voterKey: 'uid:user-1', category: 'best', targetParticipantId: 'p-1', createdAt: 2 },
    ],
  });
  await store.createRoom(room);
  await store.recordGuestRoomLink('guest-1', 'ABC123');

  const claim = await store.claimGuestToAccount('guest-1', 'user-1', 'PromotedUser');
  assert.deepEqual(claim, { roomsClaimed: 1, votesMigrated: 1, duplicateVotesDropped: 1 });

  // Promoted permanent room must drop ttlAt from Firestore doc
  const rawAfterClaim = collections.get('rooms')?.get('ABC123');
  assert.equal('ttlAt' in (rawAfterClaim ?? {}), false, 'Claimed room must clear TTL');
  assert.equal(rawAfterClaim?.ownerUid, 'user-1');
  assert.equal(rawAfterClaim?.ownerGuestId, null);

  // Deleting user-1 scrubs ownership, memberUids, auditUids, reactions, and migrated fanVotes
  const del = await store.deleteAndAnonymizeAccount('user-1', null);
  assert.equal(del.roomsAnonymized, 1);

  const rawAfterDelete = collections.get('rooms')?.get('ABC123') as unknown as RoomDocument;
  assert.equal(rawAfterDelete.ownerUid, 'deleted');
  assert.deepEqual(rawAfterDelete.memberUids, []);
  assert.deepEqual(rawAfterDelete.auditUids, []);
  assert.ok(rawAfterDelete.reactions.every((r) => r.authorKey === 'deleted' && r.authorName === 'Deleted User'));
  assert.ok(rawAfterDelete.fanVotes.every((v) => !v.voterKey.includes('user-1')));
});
