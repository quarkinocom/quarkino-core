import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "../../../../../src/database/prisma.js";
import { Prisma } from "../../../../../src/generated/prisma/client.js";
import type { CursorPosition } from "../../../../../src/utils/cursor.js";
import { lookupsChanged } from "../reports.js";

/**
 * The only file that touches `metered_lookup_lookups`.
 *
 * A project's repository is written against the typed client
 * (`prisma.meteredLookup.findMany(...)`), because its model is in the schema.
 * This one uses SQL for the reason `schema.prisma` gives. Everything above it
 * (the service, the routes, the tests) is what a project's would be.
 */

export type LookupStatus = "PENDING" | "DONE" | "FAILED" | "STOPPED";

export interface LookupRow {
  id: string;
  userId: string;
  query: string;
  providerKey: string;
  status: LookupStatus;
  priceMinor: number;
  currencyCode: string;
  answer: string | null;
  streamed: boolean;
  attempt: number;
  holdId: string | null;
  costMinor: number | null;
  lockToken: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

const COLUMNS = Prisma.sql`
  "id", "user_id" AS "userId", "query", "provider_key" AS "providerKey", "status",
  "price_minor" AS "priceMinor", "currency_code" AS "currencyCode", "answer",
  "streamed", "attempt", "hold_id" AS "holdId", "cost_minor" AS "costMinor",
  "lock_token" AS "lockToken",
  "created_at" AS "createdAt", "completed_at" AS "completedAt"`;

/** Create the table where it is missing: what `prisma migrate deploy` does in a project. */
export async function applyLookupMigration(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  // In order, as `prisma migrate deploy` applies a project's migrations.
  const sql = ["migration.sql", "migration-streamed.sql"]
    .map((file) => readFileSync(join(here, file), "utf8"))
    .join("\n");
  const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}

export async function insertLookup(input: {
  userId: string;
  query: string;
  providerKey: string;
  priceMinor: number;
  currencyCode: string;
  streamed?: boolean;
  /** The token of the lock taken for it, where one was. */
  lockToken?: string;
}): Promise<LookupRow> {
  const rows = await prisma.$queryRaw<LookupRow[]>`
    INSERT INTO "metered_lookup_lookups"
      ("id", "user_id", "query", "provider_key", "price_minor", "currency_code", "streamed",
       "lock_token")
    VALUES (${randomUUID()}, ${input.userId}, ${input.query}, ${input.providerKey},
            ${input.priceMinor}, ${input.currencyCode}, ${input.streamed ?? false},
            ${input.lockToken ?? null})
    RETURNING ${COLUMNS}`;
  // The module's report dataset names this function (`reports.ts`): every
  // write of the table retires the cached answers that read it.
  await lookupsChanged();
  return rows[0]!;
}

/** Close a lookup that is still open. One that was closed already is left as it is. */
/**
 * End a lookup, once. The `WHERE` is the guard: a row that is no longer PENDING
 * was ended by somebody else (the job, the stop, the hold's expiry), and the
 * second to arrive changes nothing and is told so by the null.
 */
export async function completeLookup(
  id: string,
  outcome:
    | { status: "DONE" | "STOPPED"; answer: string; costMinor?: number }
    | { status: "FAILED"; answer?: string },
): Promise<LookupRow | null> {
  const answer = outcome.answer ?? null;
  const cost = outcome.status === "FAILED" ? null : (outcome.costMinor ?? null);
  const rows = await prisma.$queryRaw<LookupRow[]>`
    UPDATE "metered_lookup_lookups"
       SET "status" = ${outcome.status}, "answer" = ${answer}, "cost_minor" = ${cost},
           "completed_at" = NOW()
     WHERE "id" = ${id} AND "status" = 'PENDING'
    RETURNING ${COLUMNS}`;
  if (rows[0]) await lookupsChanged();
  return rows[0] ?? null;
}

/**
 * One page of lookups, newest first, strictly after a position.
 *
 * The order is `(created_at, id)` and the `WHERE` compares the same pair, so a
 * row written while a client pages is never skipped and never repeated. `take`
 * is one more than the page: the extra row says whether another page follows.
 */
export async function findLookup(id: string): Promise<LookupRow | null> {
  const rows = await prisma.$queryRaw<LookupRow[]>`
    SELECT ${COLUMNS} FROM "metered_lookup_lookups" WHERE "id" = ${id}`;
  return rows[0] ?? null;
}

/** The hold a streamed lookup is paid from, written once it is placed. */
export async function attachLookupHold(id: string, holdId: string): Promise<void> {
  await prisma.$executeRaw`UPDATE "metered_lookup_lookups" SET "hold_id" = ${holdId} WHERE "id" = ${id}`;
}

/** A retried job produces under the next attempt, and only while the lookup is still open. */
export async function beginLookupAttempt(id: string, attempt: number): Promise<LookupRow | null> {
  const rows = await prisma.$queryRaw<LookupRow[]>`
    UPDATE "metered_lookup_lookups" SET "attempt" = ${attempt}
     WHERE "id" = ${id} AND "status" = 'PENDING'
    RETURNING ${COLUMNS}`;
  return rows[0] ?? null;
}

export async function listLookups(input: {
  userId?: string;
  after: CursorPosition | null;
  take: number;
}): Promise<LookupRow[]> {
  const owner = input.userId ? Prisma.sql`"user_id" = ${input.userId}` : Prisma.sql`TRUE`;
  const beyond = input.after
    ? Prisma.sql`("created_at", "id") < (${new Date(String(input.after.key))}, ${input.after.id})`
    : Prisma.sql`TRUE`;
  return prisma.$queryRaw<LookupRow[]>`
    SELECT ${COLUMNS} FROM "metered_lookup_lookups"
     WHERE ${owner} AND ${beyond}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT ${input.take}`;
}

/** Delete what is older than a moment; answers how many rows went. */
export async function purgeLookupsBefore(cutoff: Date): Promise<number> {
  const gone =
    await prisma.$executeRaw`DELETE FROM "metered_lookup_lookups" WHERE "created_at" < ${cutoff}`;
  if (gone > 0) await lookupsChanged();
  return gone;
}
