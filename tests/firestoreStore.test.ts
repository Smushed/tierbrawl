import assert from 'node:assert/strict';
import test from 'node:test';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { FirestoreStore, pruneRoomAuditUids } from '../backend/src/store/firestoreStore.js';
import { hashSeriesIdentity } from '../backend/src/store/types.js';
import { DEFAULT_TIER_CONFIGS, type RoomDocument } from '../shared/types.js';

/** Minimal in-memory Firestore fake supporting FieldValue.arrayUnion, FieldValue.increment, nested merge, and Timestamp. */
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

  const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    Boolean(v) &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    !(v instanceof Timestamp) &&
    Object.getPrototypeOf(v) === Object.prototype;

  const getIncrementOperand = (v: unknown): number | null => {
    if (!v || typeof v !== 'object') return null;
    const obj = v as { operand?: unknown; constructor?: { name?: string } };
    if (typeof obj.operand === 'number' && obj.constructor?.name === 'NumericIncrementTransform') {
      return obj.operand;
    }
    return null;
  };

  const applyMerge = (
    existing: Record<string, unknown> | undefined,
    incoming: Record<string, unknown>
  ): Record<string, unknown> => {
    const base: Record<string, unknown> = existing ? structuredClone(existing) : {};
    for (const [k, v] of Object.entries(incoming)) {
      const inc = getIncrementOperand(v);
      if (inc !== null) {
        const curNum = typeof base[k] === 'number' ? (base[k] as number) : 0;
        base[k] = curNum + inc;
      } else if (v && typeof v === 'object' && Array.isArray((v as { elements?: unknown[] }).elements)) {
        const cur = Array.isArray(base[k]) ? [...(base[k] as unknown[])] : [];
        for (const el of (v as { elements: unknown[] }).elements) {
          if (!cur.includes(el)) cur.push(el);
        }
        base[k] = cur;
      } else if (isPlainObject(v) && (isPlainObject(base[k]) || base[k] === undefined)) {
        base[k] = applyMerge(base[k] as Record<string, unknown> | undefined, v);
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
    batch() {
      const ops: Array<() => void> = [];
      return {
        set(
          ref: ReturnType<typeof makeDocRef>,
          data: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) {
          ops.push(() => {
            const col = getCol(ref.__col);
            col.set(ref.__id, opts?.merge ? applyMerge(col.get(ref.__id), data) : applyMerge(undefined, data));
          });
          return this;
        },
        async commit() {
          for (const op of ops) op();
        },
      };
    },
  };

  return { db: db as unknown as Firestore, collections, readLog };
}

function makeRoomDoc(overrides: Partial<RoomDocument> = {}): RoomDocument {
  const now = Date.now();
  return {
    code: 'ABC234',
    title: 'Test Board',
    description: '',
    category: 'Food & Drink',
    packId: 'fast-food-chains',
    isPublic: false,
    allowLateJoin: true,
    lobbyLocked: false,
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

test('FirestoreStore decouples pack_stats via FieldValue.increment, enforces TTL & expiresAt, singleflights cold reads, and gates public rooms to starter packs', async () => {
  const { db, collections, readLog } = createFakeFirestore();
  const store = new FirestoreStore('tierbrawl-test', db);

  // 1. Singleflight coalescing: 5 concurrent cold reads trigger ONLY 1 Firestore read
  readLog.length = 0;
  const misses = await Promise.all([
    store.getRoom('NOPE99'),
    store.getRoom('NOPE99'),
    store.getRoom('NOPE99'),
    store.getRoom('NOPE99'),
    store.getRoom('NOPE99'),
  ]);
  assert.ok(misses.every((m) => m === null));
  assert.equal(readLog.filter((r) => r === 'rooms/NOPE99').length, 1);

  // Negative caching hits 0 reads on follow-up
  const readsAfterMiss = readLog.length;
  assert.equal(await store.getRoom('NOPE99'), null);
  assert.equal(readLog.length, readsAfterMiss);

  assert.equal(await store.getPackCrowdStats('fast-food-chains'), null);
  const readsAfterPackMiss = readLog.length;
  assert.equal(await store.getPackCrowdStats('fast-food-chains'), null);
  assert.equal(readLog.length, readsAfterPackMiss);

  // 2. Guest room & guest_links persist Timestamp ttlAt in Firestore, stripped on read
  const room = makeRoomDoc();
  await store.createRoom(room);
  const rawStored = collections.get('rooms')?.get('ABC234');
  assert.ok(rawStored?.ttlAt instanceof Timestamp, 'Guest room must persist Firestore ttlAt Timestamp');
  const fetched = await store.getRoom('ABC234');
  assert.equal('ttlAt' in (fetched as unknown as Record<string, unknown>), false);

  await store.recordGuestRoomLink('guest-1', 'ABC234');
  const rawGuestLink = collections.get('guest_links')?.get('guest-1');
  assert.ok(rawGuestLink?.ttlAt instanceof Timestamp, 'guest_links must persist 30d ttlAt Timestamp');

  // 3. Expired room returns null from getRoom() even before Firestore async TTL deletes the doc
  const expiredRoom = makeRoomDoc({ code: 'EXP234', expiresAt: Date.now() - 5_000 });
  collections.get('rooms')?.set('EXP234', expiredRoom as unknown as Record<string, unknown>);
  assert.equal(await store.getRoom('EXP234'), null);

  // 4. Reveal mutateRoom NEVER reads pack_stats inside transaction (decoupled via FieldValue.increment)
  readLog.length = 0;
  await store.mutateRoom(
    'ABC234',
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
  assert.ok(
    !readLog.some((entry) => entry.startsWith('pack_stats/')),
    'Room transaction must NEVER acquire a read lock on pack_stats'
  );
  const stats = await store.getPackCrowdStats('fast-food-chains');
  assert.equal(stats?.roomsCompleted, 1);
  assert.equal(stats?.items['item-1']?.scoreSum, 5);
  assert.equal(stats?.items['item-1']?.voteCount, 1);

  // 5. Monotonic room cache rejects stale lower-version overwrites from out-of-order list queries
  const staleDoc = collections.get('rooms')?.get('ABC234');
  assert.ok(staleDoc);
  staleDoc.version = 1;
  staleDoc.memberUids = ['stale-viewer'];
  await store.listUserRooms('stale-viewer');
  const cachedRoom = await store.getRoom('ABC234');
  assert.equal(cachedRoom?.version, 2, 'Stale version 1 read must not overwrite cached version 2');

  // 6. listPublicRevealedRooms filters out custom rooms (packId === null)
  const pubCustom = makeRoomDoc({
    code: 'CST234',
    packId: null,
    isPublic: true,
    phase: 'revealed',
    revealedAt: Date.now(),
    expiresAt: null,
  });
  const pubPack = makeRoomDoc({
    code: 'PCK234',
    packId: 'fast-food-chains',
    isPublic: true,
    phase: 'revealed',
    revealedAt: Date.now(),
    expiresAt: null,
  });
  await store.createRoom(pubCustom);
  await store.createRoom(pubPack);
  const publicRooms = await store.listPublicRevealedRooms(10);
  assert.deepEqual(
    publicRooms.map((r) => r.code),
    ['PCK234']
  );
});

test('FirestoreStore duplicate guest-seat claim leaves zero orphaned seats, auditUids prunes evicted reactions, and deleteAndAnonymizeAccount randomizes voter hashes', async () => {
  const { db, collections } = createFakeFirestore();
  const store = new FirestoreStore('tierbrawl-test', db);

  const now = Date.now();
  const room = makeRoomDoc({
    code: 'DUP234',
    phase: 'revealed',
    ownerUid: 'host-1',
    ownerGuestId: null,
    expiresAt: null,
    memberUids: ['host-1', 'user-1'],
    auditUids: ['host-1', 'user-1', 'evicted-spectator'],
    participants: [
      {
        id: 'p-host',
        displayName: 'Host',
        uid: 'host-1',
        guestId: null,
        isHost: true,
        joinedAt: now,
        lockedIn: true,
        lockedAt: now,
        placements: { 'item-1': 'A' },
        updatedAt: now,
      },
      {
        id: 'p-uid',
        displayName: 'AccountSeat',
        uid: 'user-1',
        guestId: null,
        isHost: false,
        joinedAt: now,
        lockedIn: false,
        lockedAt: null,
        placements: {},
        updatedAt: now,
      },
      {
        id: 'p-guest',
        displayName: 'GuestSeat',
        uid: null,
        guestId: 'guest-dup',
        isHost: false,
        joinedAt: now,
        lockedIn: true,
        lockedAt: now,
        placements: { 'item-1': 'S' },
        updatedAt: now,
      },
    ],
    reactions: [
      {
        id: 'rx-1',
        kind: 'CRIMINAL',
        authorName: 'GuestSeat',
        authorKey: 'guest:guest-dup',
        createdAt: now,
      },
    ],
    fanVotes: [
      { voterKey: 'guest:guest-dup', category: 'best', targetParticipantId: 'p-host', createdAt: 1 },
      { voterKey: 'guest:guest-dup', category: 'unhinged', targetParticipantId: 'p-host', createdAt: 1 },
      { voterKey: 'uid:user-1', category: 'best', targetParticipantId: 'p-host', createdAt: 2 },
    ],
    predictions: {
      'p-guest': {
        participantId: 'p-guest',
        displayName: 'GuestSeat',
        haterParticipantId: 'p-host',
        polarizingItemId: 'item-1',
        submittedAt: now,
      },
    },
    seriesRound: 2,
    seriesStandings: [
      {
        displayName: 'GuestSeat',
        roundsPlayed: 1,
        awardsWon: 2,
        hotTakes: 1,
        psychics: 1,
        haterCount: 0,
      },
    ],
    seriesStandingKeys: [hashSeriesIdentity('guest', 'guest-dup')],
  });

  // pruneRoomAuditUids removes evicted-spectator (no active footprint in room)
  pruneRoomAuditUids(room);
  assert.equal(room.auditUids.includes('evicted-spectator'), false);

  await store.createRoom(room);
  await store.recordGuestRoomLink('guest-dup', 'DUP234');

  const claim = await store.claimGuestToAccount('guest-dup', 'user-1', 'PromotedUser');
  assert.deepEqual(claim, { roomsClaimed: 0, votesMigrated: 1, duplicateVotesDropped: 1 });

  const afterClaim = (await store.getRoom('DUP234'))!;
  // Duplicate guest seat was merged into p-uid and removed (ZERO orphaned uid:null, guestId:null seats!)
  assert.equal(afterClaim.participants.length, 2);
  assert.equal(
    afterClaim.participants.some((p) => p.uid === null && p.guestId === null),
    false,
    'Claim must never leave orphaned un-anonymizable seats'
  );
  const accountSeat = afterClaim.participants.find((p) => p.uid === 'user-1');
  assert.deepEqual(accountSeat?.placements, { 'item-1': 'S' });

  // Deleting user-1 scrubs all traces and writes randomized deleted:<16-hex> voter hash
  const del = await store.deleteAndAnonymizeAccount('user-1', null);
  assert.equal(del.roomsAnonymized, 1);

  const rawAfterDelete = collections.get('rooms')?.get('DUP234') as unknown as RoomDocument;
  assert.equal(rawAfterDelete.memberUids.includes('user-1'), false);
  assert.equal(rawAfterDelete.auditUids.includes('user-1'), false);
  assert.ok(rawAfterDelete.reactions.every((r) => r.authorKey === 'deleted' && r.authorName === 'Deleted User'));
  assert.ok(
    rawAfterDelete.fanVotes.every(
      (v) => !v.voterKey.includes('user-1') && /^deleted:[a-f0-9]{16}$/.test(v.voterKey)
    )
  );
  assert.equal(rawAfterDelete.predictions?.['p-uid']?.displayName, 'Deleted User');
  assert.equal(rawAfterDelete.seriesStandings?.[0]?.displayName, 'Deleted User');
  assert.match(rawAfterDelete.seriesStandingKeys?.[0] ?? '', /^deleted:[a-f0-9]{16}$/);
});

test('FirestoreStore 1-doc meta/pack_stats_summary reduces discovery to 1 read, handles backfill + atomic increments, and clears public cache on delist', async () => {
  const { db, collections, readLog } = createFakeFirestore();
  const packIds = ['fast-food-chains', 'pizza-toppings', 'all-time-movies'];

  // Seed legacy per-pack stats WITHOUT meta/pack_stats_summary to test first-time backfill
  collections.set(
    'pack_stats',
    new Map([
      [
        'fast-food-chains',
        { packId: 'fast-food-chains', roomsCompleted: 4, soloCompleted: 9, updatedAt: 100, items: {} },
      ],
    ])
  );

  const store1 = new FirestoreStore('tierbrawl-test', db);
  readLog.length = 0;
  const backfilled = await store1.getAllPackCrowdStats(packIds);
  assert.deepEqual(backfilled['fast-food-chains'], { roomsCompleted: 4, soloCompleted: 9 });
  assert.deepEqual(backfilled['pizza-toppings'], { roomsCompleted: 0, soloCompleted: 0 });
  assert.ok(
    collections.get('meta')?.has('pack_stats_summary'),
    'Bootstrap fallback must backfill meta/pack_stats_summary'
  );

  // Cold-start second store instance reads ONLY 1 single doc (meta/pack_stats_summary) even under concurrent calls!
  const store2 = new FirestoreStore('tierbrawl-test', db);
  readLog.length = 0;
  const [sA, sB, sC] = await Promise.all([
    store2.getAllPackCrowdStats(packIds),
    store2.getAllPackCrowdStats(packIds),
    store2.getAllPackCrowdStats(packIds),
  ]);
  assert.deepEqual(sA['fast-food-chains'], { roomsCompleted: 4, soloCompleted: 9 });
  assert.deepEqual(sB['fast-food-chains'], { roomsCompleted: 4, soloCompleted: 9 });
  assert.deepEqual(sC['fast-food-chains'], { roomsCompleted: 4, soloCompleted: 9 });
  assert.deepEqual(readLog, ['meta/pack_stats_summary']);

  // Atomic batch increment on solo submission updates both pack_stats/{packId} and meta/pack_stats_summary
  await store2.recordSoloPackSubmission('pizza-toppings', { 'pizza-toppings-garlic-7': 'S' });
  const store3 = new FirestoreStore('tierbrawl-test', db);
  readLog.length = 0;
  const afterSolo = await store3.getAllPackCrowdStats(packIds);
  assert.deepEqual(readLog, ['meta/pack_stats_summary']);
  assert.deepEqual(afterSolo['pizza-toppings'], { roomsCompleted: 0, soloCompleted: 1 });

  // Late-join incremental ballot (roomIncrement: 0) updates item votes without double-counting roomsCompleted
  const pubRoom = makeRoomDoc({
    code: 'DLST23',
    packId: 'pizza-toppings',
    isPublic: true,
    phase: 'revealed',
    revealedAt: Date.now(),
    expiresAt: null,
  });
  await store3.createRoom(pubRoom);
  await store3.mutateRoom('DLST23', (r) => {
    r.version += 1;
    return {
      room: r,
      result: undefined,
      crowdDelta: {
        packId: 'pizza-toppings',
        itemScores: [{ itemId: 'pizza-toppings-garlic-7', scoreSum: 4, voteCount: 1 }],
        roomIncrement: 0,
      },
    };
  });
  const pizzaDoc = await store3.getPackCrowdStats('pizza-toppings');
  assert.equal(pizzaDoc?.roomsCompleted, 0, 'Late-join roomIncrement: 0 must not bump roomsCompleted');
  assert.equal(pizzaDoc?.items['pizza-toppings-garlic-7']?.voteCount, 2);

  // Delisting a cached public room immediately invalidates publicRoomsCache
  const beforeDelist = await store3.listPublicRevealedRooms(10);
  assert.deepEqual(beforeDelist.map((r) => r.code), ['DLST23']);
  await store3.mutateRoom('DLST23', (r) => {
    r.delisted = true;
    r.isPublic = false;
    r.version += 1;
    return { room: r, result: undefined };
  });
  const afterDelist = await store3.listPublicRevealedRooms(10);
  assert.deepEqual(afterDelist, []);
});
