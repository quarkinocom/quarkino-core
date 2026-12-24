import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { CollectionItem } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { OrgScope } from "../../services/authz/scope.js";
import { resolvePage } from "../../utils/pagination.js";
import type { ListDateContext, ListQueryInput } from "../../utils/list-query.js";
import { collectionListContract } from "../../models/content/collection.schemas.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { emit } from "../../services/events/emit.js";
import {
  COLLECTION_CHANGED,
  type CollectionChangedPayload,
} from "../../modules/content/public/events.js";

/**
 * Reading and writing curated collections (M52 T52.3).
 *
 * Every read here takes the caller's organisation reach and applies
 * `whereForOrg` rather than building its own predicate: a collection is
 * organisation-scoped, and a narrowing written twice is a narrowing that can
 * disagree with itself.
 */

/**
 * A collection carries the NUMBER of its members, never the members.
 *
 * Loading the items to count them would be the unbounded read the count exists
 * to avoid — a rail may hold a thousand things. Whatever actually needs the
 * rows reads them through their own paginated function.
 */
const withCount = {
  _count: { select: { items: true } },
} satisfies Prisma.CollectionInclude;

export type CollectionWithCount = Prisma.CollectionGetPayload<{ include: typeof withCount }>;

export interface CollectionScope {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * One collection, narrowed to the caller's organisation.
 *
 * `null` rather than a row belonging to somebody else — the caller then gets a
 * 404, which is the existing convention and the reason another tenant's key
 * cannot be probed for existence.
 */
export function findCollectionById(
  id: string,
  scope: CollectionScope,
): Promise<CollectionWithCount | null> {
  return prisma.collection.findFirst({
    where: { id, ...whereForOrg(scope.orgScope, scope.organizationId) },
    include: withCount,
  });
}

/** One collection by its stable handle, within the caller's organisation. */
export function findCollectionByKey(
  key: string,
  scope: CollectionScope,
): Promise<CollectionWithCount | null> {
  return prisma.collection.findFirst({
    where: { key, ...whereForOrg(scope.orgScope, scope.organizationId) },
    include: withCount,
  });
}

export async function listCollections(
  query: ListQueryInput,
  scope: CollectionScope,
  /** Built by the service when the request names a calendar — a repository reads no settings. */
  dateContext?: ListDateContext,
): Promise<{ items: CollectionWithCount[]; total: number }> {
  const page = resolvePage(query);
  const resolved = collectionListContract.resolve(query, dateContext);
  const where: Prisma.CollectionWhereInput = {
    ...whereForOrg(scope.orgScope, scope.organizationId),
    ...resolved.where,
  };
  // The count is over the SAME `where` as the page, so a total can never
  // describe rows the page could not have returned.
  const [items, total] = await Promise.all([
    prisma.collection.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: page.skip,
      take: page.pageSize,
      include: withCount,
    }),
    prisma.collection.count({ where }),
  ]);
  return { items, total };
}

export interface CollectionScalarInput {
  key: string;
  title: string;
  purpose?: string | null;
}

/**
 * `content.collection.changed`, in the transaction of the change: a rail a
 * storefront renders is rebuilt exactly when what it shows moved.
 */
function stateChanged(
  tx: Prisma.TransactionClient,
  collection: { id: string; key: string; organizationId: string },
  change: CollectionChangedPayload["change"],
): Promise<void> {
  return emit(tx, COLLECTION_CHANGED, {
    collectionId: collection.id,
    key: collection.key,
    organizationId: collection.organizationId,
    change,
  });
}

/** The same, for a write that knows the collection by id only. */
async function stateItemsChanged(tx: Prisma.TransactionClient, collectionId: string) {
  const collection = await tx.collection.findUnique({
    where: { id: collectionId },
    select: { id: true, key: true, organizationId: true },
  });
  if (collection) await stateChanged(tx, collection, "items");
}

export function createCollection(
  data: CollectionScalarInput & { organizationId: string },
): Promise<CollectionWithCount> {
  return prisma.$transaction(async (tx) => {
    const made = await tx.collection.create({ data, include: withCount });
    await stateChanged(tx, made, "created");
    return made;
  });
}

export function updateCollectionScalars(
  id: string,
  data: Partial<Omit<CollectionScalarInput, "key">>,
): Promise<CollectionWithCount> {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.collection.update({ where: { id }, data, include: withCount });
    await stateChanged(tx, changed, "updated");
    return changed;
  });
}

/** Deleting a collection takes its items — never the members they point at. */
export function deleteCollection(id: string): Promise<unknown> {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.collection.delete({ where: { id } });
    await stateChanged(tx, deleted, "deleted");
    return deleted;
  });
}

/**
 * Is this key already taken in this organisation?
 *
 * Asked ahead of the insert so a duplicate is a specific, translated refusal
 * rather than a 500 from the unique index. The index is still the authority —
 * two concurrent creates can both pass this check, and the insert is what
 * refuses the second (the service catches it).
 */
export async function collectionKeyTaken(key: string, organizationId: string): Promise<boolean> {
  const existing = await prisma.collection.findFirst({
    // `own_org` unconditionally, and not the caller's reach: the unique index is
    // `(organization_id, key)`, so the question is always "is it taken in THIS
    // organisation". An `all_orgs` operator asking with their own reach would
    // drop the predicate and read a collision off another tenant's rail.
    where: { key, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return existing !== null;
}

// ---------------------------------------------------------------------------
// Membership (M52 T52.4)
// ---------------------------------------------------------------------------

/** Which typed column a member goes in. The three the check constraint permits. */
export type MemberRef = { entryId: string } | { termId: string } | { userId: string };

export function listCollectionItems(
  collectionId: string,
  page: { skip: number; pageSize: number },
): Promise<{ items: CollectionItem[]; total: number }> {
  const where = { collectionId };
  return Promise.all([
    prisma.collectionItem.findMany({
      where,
      // `position` is unique within a collection, so it is a total order on its
      // own and needs no tiebreaker — the one ordered set in this schema that
      // can say so, because the others are plain `Int @default(0)`.
      orderBy: { position: "asc" },
      skip: page.skip,
      take: page.pageSize,
    }),
    prisma.collectionItem.count({ where }),
  ]).then(([items, total]) => ({ items, total }));
}

export function findCollectionItem(
  collectionId: string,
  itemId: string,
): Promise<CollectionItem | null> {
  // Both ids, so an item of ANOTHER collection is absent rather than found and
  // then rejected — the narrowing is the query, never a check after it.
  return prisma.collectionItem.findFirst({ where: { id: itemId, collectionId } });
}

/**
 * Is this member already in this collection? Asked per typed column; an entry
 * counts as held when any of its sisters is.
 */
export async function collectionHoldsMember(
  collectionId: string,
  member: MemberRef,
  /** The collection's own organisation: its entries are read inside it. */
  organizationId: string,
): Promise<boolean> {
  // An entry is one PIECE in several languages (F-434): its sisters share a
  // translation group, and a rail holding the English one already holds the
  // piece. Without this the Persian sister could be added too, and the rail
  // showed the piece twice in the reader's language, each member resolving to
  // the same sister.
  if ("entryId" in member) {
    const entry = await prisma.entry.findFirst({
      where: { id: member.entryId, ...whereForOrg("own_org", organizationId) },
      select: { translationGroupId: true },
    });
    if (entry) {
      const sister = await prisma.collectionItem.findFirst({
        where: { collectionId, entry: { translationGroupId: entry.translationGroupId } },
        select: { id: true },
      });
      return sister !== null;
    }
  }
  const existing = await prisma.collectionItem.findFirst({
    where: { collectionId, ...member },
    select: { id: true },
  });
  return existing !== null;
}

/**
 * Append a member, at `MAX(position) + 1`.
 *
 * ONE insert (#553 AC 7): a rail of a thousand things must not be rewritten
 * because somebody added a thousand-and-first. Reading the maximum is not a
 * rewrite — no existing row is touched, and none of their `updatedAt` moves.
 *
 * Two editors appending at once both read the same maximum and one loses the
 * unique index on `(collection_id, position)`. That is the constraint doing its
 * job rather than a bug, and the answer is to take the next position and try
 * again: the loser's member is still one the editor asked for. Bounded, because
 * a retry loop with no bound is an outage waiting for contention.
 */
export async function appendCollectionItem(
  collectionId: string,
  member: MemberRef,
): Promise<CollectionItem> {
  for (let attempt = 0; ; attempt += 1) {
    const highest = await prisma.collectionItem.aggregate({
      where: { collectionId },
      _max: { position: true },
    });
    try {
      return await prisma.$transaction(async (tx) => {
        const item = await tx.collectionItem.create({
          data: { collectionId, position: (highest._max.position ?? -1) + 1, ...member },
        });
        await stateItemsChanged(tx, collectionId);
        return item;
      });
    } catch (error) {
      // Only the POSITION collision is retryable. A duplicate MEMBER is the
      // editor's mistake and must reach them as one (#553 AC 9), so it is
      // rethrown for the service to translate.
      if (attempt < 3 && isPositionCollision(error)) continue;
      throw error;
    }
  }
}

/** A unique violation naming the position index, as opposed to a member index. */
export function isPositionCollision(error: unknown): boolean {
  // Named by the COLUMN, never by the code alone: a collision we cannot
  // identify must NOT be treated as the retryable one, and this table has a
  // member index beside the position one. Which shape the driver reports the
  // index in is `uniqueViolationNames`' problem now.
  return isUniqueViolationOn(error, "position");
}

/**
 * Remove one member and close the gap it left, in one transaction.
 *
 * A gap is not untidiness. A public read renders the stored order, so a hole at
 * position 4 tells an anonymous caller that something used to be there — which
 * is the same question T52.6's filter exists to refuse, arriving through the
 * back door.
 *
 * ## Why closing it takes TWO statements, and what was actually measured
 *
 * PostgreSQL checks a unique constraint ROW BY ROW during an UPDATE rather than
 * at statement end, so a bulk renumber can fail depending on the order rows
 * happen to be visited. Measured on this table rather than assumed:
 *
 *   · `SET position = position + 1` over a collection → **fails**,
 *     `duplicate key value violates unique constraint`.
 *   · A two-row swap in one CASE expression → **fails**, same violation.
 *   · `SET position = position - 1 WHERE position > p` → **succeeds**, and not
 *     by luck: `EXPLAIN` shows an Index Scan using
 *     `collection_items_collection_id_position_key`, so the very index that
 *     enforces the constraint also visits the rows in ascending position order,
 *     and every row moves into a slot its predecessor has already vacated.
 *
 * So the one-statement decrement is safe **as long as the planner keeps
 * choosing that index**, which nothing declares and no test can pin — a
 * sequential scan over a large collection, or different statistics, chooses the
 * visit order instead. The two-pass needs no such assumption: lift every row
 * above the gap clear of the live range, then bring them all down. Two bulk
 * statements whatever the size of the collection, and no intermediate value
 * collides with anything.
 *
 * ⚠️ Be honest about what the tests here prove: replacing this with the
 * one-statement decrement does **not** fail the suite, for the reason above.
 * What IS proven is that the two-pass is necessary in general —
 * `collection-reorder.test.ts` attempts the naive swap through raw SQL and
 * watches the constraint refuse it (T52.5 AC 6).
 *
 * The textbook alternative is a DEFERRABLE constraint, which D52.2 declined for
 * this stack: Prisma cannot declare one (prisma#8806), and
 * `SET CONSTRAINTS … DEFERRED` has an open report of not taking effect inside
 * an interactive transaction (prisma#13115) — a deferral that silently does
 * nothing is worse than no deferral.
 */
export async function removeCollectionItem(item: CollectionItem): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // The collection's row, FIRST (F-435): a reorder claims the same row for its
    // whole transaction, so a removal beside one waits for it instead of
    // closing a gap at a place the member no longer occupies. Locking the item
    // alone would not do: a reorder holds its rows in an order of its own, and
    // two writers taking them in different orders is how a deadlock starts.
    await tx.$queryRaw`SELECT "id" FROM "collections" WHERE "id" = ${item.collectionId} FOR UPDATE`;
    // The position NOW, under the lock, and not the one the caller read before
    // the transaction began. A member somebody else already removed is gone.
    const current = await tx.collectionItem.findFirst({
      where: { id: item.id, collectionId: item.collectionId },
      select: { position: true },
    });
    if (!current) return;
    await tx.collectionItem.delete({ where: { id: item.id } });
    const offset = await liftOffset(tx, item.collectionId);
    await tx.$executeRaw`
      UPDATE "collection_items" SET "position" = "position" + ${offset}
      WHERE "collection_id" = ${item.collectionId} AND "position" > ${current.position}`;
    await tx.$executeRaw`
      UPDATE "collection_items" SET "position" = "position" - ${offset} - 1
      WHERE "collection_id" = ${item.collectionId} AND "position" > ${offset}`;
    await stateItemsChanged(tx, item.collectionId);
  });
}

/**
 * A number larger than any live position in this collection.
 *
 * Derived inside the transaction, never a constant: a hard-coded offset is a
 * bug waiting for a collection big enough to reach it, and the failure would be
 * a unique violation in the middle of a reorder nobody could reproduce.
 */
export async function liftOffset(
  tx: Prisma.TransactionClient,
  collectionId: string,
): Promise<number> {
  const highest = await tx.collectionItem.aggregate({
    where: { collectionId },
    _max: { position: true },
  });
  return (highest._max.position ?? -1) + 1;
}

// ---------------------------------------------------------------------------
// Reorder (M52 T52.5)
// ---------------------------------------------------------------------------

/**
 * The reorder lost its race.
 *
 * The whole rearrangement is one transaction on purpose, so losing rolls all of
 * it back rather than leaving half applied — a half-applied order is a
 * corrupted one, and it is corrupted silently.
 */
export class CollectionVersionConflict extends Error {
  constructor() {
    super("the collection changed since it was read");
    this.name = "CollectionVersionConflict";
  }
}

/** The declared arrangement is not a total permutation of what is stored. */
export class CollectionArrangementInvalid extends Error {
  constructor(readonly reason: "missing" | "unknown" | "duplicate") {
    super(`the arrangement must name every member of this collection exactly once (${reason})`);
    this.name = "CollectionArrangementInvalid";
  }
}

/**
 * Claim the collection's version, or lose the race (D52.3).
 *
 * `updated_at` IS the version — one conditional statement, no second column,
 * and atomic against a concurrent writer because Postgres serialises the row
 * lock. Copied from `entry-layout.repository.ts`'s `claimVersion` rather than
 * reasoned about again: two editors dragging at the same time is the ordinary
 * case, and interleaving their rearrangements produces an order neither of them
 * arranged and neither can explain.
 */
async function claimVersion(
  tx: Prisma.TransactionClient,
  collectionId: string,
  expectedVersion: Date,
): Promise<void> {
  const claimed = await tx.$executeRaw`
    UPDATE "collections" SET "updated_at" = NOW()
    WHERE "id" = ${collectionId} AND "updated_at" = ${expectedVersion}`;
  if (claimed !== 1) throw new CollectionVersionConflict();
}

/**
 * Apply a whole arrangement in one transaction (#553 AC 4, D52.2, D52.4).
 *
 * ## Total, or refused
 *
 * The declared order must name every stored member exactly once. An arrangement
 * that silently dropped whatever it omitted is the failure this prevents, and
 * it is what makes a full-replacement endpoint safe to offer at all.
 *
 * ## Two passes, and why not the textbook answer
 *
 * PostgreSQL checks a unique constraint ROW BY ROW during an UPDATE, so writing
 * the final positions directly fails for any arrangement whose intermediate
 * states collide — measured on this table: a two-row swap in one statement is
 * refused with `duplicate key value violates unique constraint`. The standard
 * answer is `DEFERRABLE INITIALLY IMMEDIATE` plus `SET CONSTRAINTS … DEFERRED`,
 * and D52.2 declined it for THIS stack, not in general:
 *
 *   · Prisma cannot declare a deferrable constraint in the schema at all
 *     (prisma#8806), so the schema would stop describing the database — in a
 *     repository whose whole discipline is that it does.
 *   · `SET CONSTRAINTS … DEFERRED` is reported not to take effect inside
 *     Prisma's interactive transactions (prisma#13115, open since 2022). That
 *     is the same failure class as #709: a precondition that silently does
 *     nothing, which is worse than no precondition because it reads as one.
 *
 * So: lift every row clear of the live range, then write the final positions.
 * TWO bulk statements whatever the size of the collection — not two per row —
 * and every intermediate value is above anything live, so nothing collides.
 *
 * ⚠️ If you are about to "improve" this into a deferrable constraint: read
 * prisma#13115 first. The improvement compiles, passes review, and stops the
 * constraint being enforced.
 */
export async function reorderCollectionItems(
  collectionId: string,
  orderedItemIds: readonly string[],
  expectedVersion: Date,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await claimVersion(tx, collectionId, expectedVersion);

    const stored = await tx.collectionItem.findMany({
      where: { collectionId },
      select: { id: true },
    });
    assertTotalPermutation(
      stored.map((row) => row.id),
      orderedItemIds,
    );
    if (orderedItemIds.length === 0) return;

    const offset = await liftOffset(tx, collectionId);
    // Pass 1 — everything clear of the live range, in one statement.
    await tx.$executeRaw`
      UPDATE "collection_items" SET "position" = "position" + ${offset}
      WHERE "collection_id" = ${collectionId}`;
    // Pass 2 — the final positions, also in one statement. A VALUES join rather
    // than a loop: N updates would make the cost of a reorder scale with the
    // collection, which is the failing design #553 AC 4 names.
    const rows = orderedItemIds.map((id, index) => Prisma.sql`(${id}, ${index}::int)`);
    await tx.$executeRaw`
      UPDATE "collection_items" AS ci SET "position" = v."pos"
      FROM (VALUES ${Prisma.join(rows)}) AS v("id", "pos")
      WHERE ci."id" = v."id" AND ci."collection_id" = ${collectionId}`;
    await stateItemsChanged(tx, collectionId);
  });
}

/**
 * Both sets must match exactly — see {@link reorderCollectionItems} for why
 * partial is worse than refused.
 *
 * The three failures are distinguished because they are three different
 * editorial mistakes: an item left out, an item named twice, and an item that
 * belongs to another collection.
 */
export function assertTotalPermutation(
  stored: readonly string[],
  declared: readonly string[],
): void {
  const have = new Set(stored);
  const want = new Set(declared);
  if (want.size !== declared.length) throw new CollectionArrangementInvalid("duplicate");
  for (const id of declared) {
    if (!have.has(id)) throw new CollectionArrangementInvalid("unknown");
  }
  if (have.size !== want.size) throw new CollectionArrangementInvalid("missing");
}

// ---------------------------------------------------------------------------
// Locale: the re-anchor on delete (M52 T52.7)
// ---------------------------------------------------------------------------

/**
 * Move every collection anchor off this entry and onto a surviving sister.
 *
 * ## The cost D52.1 accepted, paid here
 *
 * A `CollectionItem` points at ONE entry and the read resolves it to the sister
 * for the reader's locale. That gives the rail a real foreign key — the
 * alternative was a `translationGroupId` with none — and it costs exactly this:
 * deleting the anchor would take the member out of EVERY locale's rail, not
 * just its own. Nothing fails without this function. An editor deletes one
 * locale's draft, the item vanishes from every storefront, and the two events
 * do not look related.
 *
 * ## Which sister, and why it barely matters
 *
 * The lowest `(locale, id)` among the live siblings. Deterministic rather than
 * meaningful: the anchor's identity stops mattering the moment the read
 * resolves per locale, so what this has to guarantee is that the row points at
 * a LIVE entry, not that it points at the best one. Picking the instance
 * default locale would need a settings read to answer a question nothing asks.
 *
 * ## When it deliberately does nothing
 *
 * - **No live sister.** The row stays, pointing at the deleted anchor, and
 *   reads as hidden. A soft delete is reversible; removing the curation would
 *   not be, and `onDelete: Cascade` still handles a real DELETE (T52.2 AC 5).
 * - **The sister is ALREADY a member of that collection.** Re-anchoring would
 *   collide with `@@unique([collectionId, entryId])` — the rail would be trying
 *   to hold the same piece twice. The duplicate row is left behind as the
 *   hidden one, which is the same outcome as the rail simply having one copy.
 *
 * One statement, whatever the number of collections involved.
 */
export function reanchorCollectionItems(entryId: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "collection_items" ci
       SET "entry_id" = s."id"
      FROM "entries" old
      JOIN LATERAL (
        SELECT r."id"
          FROM "entries" r
         WHERE r."translation_group_id" = old."translation_group_id"
           AND r."deleted_at" IS NULL
           AND r."id" <> old."id"
         ORDER BY r."locale" ASC, r."id" ASC
         LIMIT 1
      ) s ON true
     WHERE ci."entry_id" = ${entryId}
       AND old."id" = ${entryId}
       AND NOT EXISTS (
         SELECT 1 FROM "collection_items" d
          WHERE d."collection_id" = ci."collection_id" AND d."entry_id" = s."id"
       )`;
}
