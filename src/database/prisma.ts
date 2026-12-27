/**
 * Prisma Client singleton.
 *
 * Prisma ORM 7 dropped the built-in Rust query engine — the client now
 * talks to Postgres through an explicit driver adapter (@prisma/adapter-pg
 * wrapping the `pg` package) instead of managing the connection itself.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { trackConnection } from "../lib/open-connections.js";
import { currentVisitReads } from "../lib/request-context.js";
import { witnessRead } from "../services/security/support-visit-recording.js";

declare global {
  var __prisma: PrismaClient | undefined;
}

/** The client, closed by a command when it ends (`src/lib/open-connections.ts`). */
function opened(client: PrismaClient): PrismaClient {
  trackConnection(() => client.$disconnect());
  return client;
}

function createPrismaClient() {
  // `DATABASE_POOL_MAX` caps this process's share of Postgres' `max_connections`.
  // It matters wherever many processes point at one server — the sharded test
  // suite (M30 T30.1) is the case that forced it, but a multi-replica deployment
  // has the same arithmetic. Unset means the pg default.
  const poolMax = Number(process.env.DATABASE_POOL_MAX);
  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
    ...(Number.isInteger(poolMax) && poolMax > 0 ? { max: poolMax } : {}),
  });
  return new PrismaClient({ adapter });
}

/**
 * Remember which MODEL answered a read, while a support visit is running
 * (M64 T64.3).
 *
 * The Prisma layer is the only place in the system that knows this. Every
 * alternative is a list somebody maintains — a per-route declaration of the
 * tables each surface reads — and a list is exactly what T64.3 AC 9 refuses:
 * the declared set names a CLASSIFICATION, so a model declared personal next
 * year is covered without anybody editing anything.
 *
 * ## Cost
 *
 * One `AsyncLocalStorage.getStore()` per query, and a return on the first line
 * for every request that is not inside a support visit — which is all of them
 * but a handful. Nothing is written here: the buffer is in memory and flushed
 * after the response (AC 8).
 *
 * ## Why the extension is cast away afterwards
 *
 * `$extends` returns a client whose TYPE differs from `PrismaClient`, and this
 * one adds no methods and no fields — it wraps existing operations and changes
 * nothing observable. Casting back keeps 105 `Prisma.TransactionClient`
 * signatures and every repository exactly as they were, which is the point: an
 * observability feature that rewrote the type of the database client would be
 * paying for itself in a currency nobody agreed to.
 */
const READ_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
]);

function withReadWitness(client: PrismaClient): PrismaClient {
  const extended = client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const result = await query(args);
          if (!READ_OPERATIONS.has(operation)) return result;
          const buffer = currentVisitReads();
          if (buffer) witnessRead(buffer, model, result);
          return result;
        },
      },
    },
  });
  return extended as unknown as PrismaClient;
}

/**
 * A raw read of a model's rows, for the same record. `$queryRaw` names no
 * model, so the extension above cannot see it: a read turned from a model call
 * into one statement says here what it read, or a support visit stops
 * recording it without anybody deciding so.
 */
export function witnessRawRead(model: string, rows: readonly unknown[]): void {
  const buffer = currentVisitReads();
  if (buffer) witnessRead(buffer, model, rows);
}

// In dev, tsx watch reloads this module on every file change. Without this
// global cache, every reload would spin up a brand new connection pool and
// leak connections against the local Postgres instance.
export const prisma = globalThis.__prisma ?? opened(withReadWitness(createPrismaClient()));

if (process.env.NODE_ENV !== "production") {
  globalThis.__prisma = prisma;
}
