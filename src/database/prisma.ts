/**
 * Prisma Client singleton.
 *
 * Prisma ORM 7 dropped the built-in Rust query engine — the client now
 * talks to Postgres through an explicit driver adapter (@prisma/adapter-pg
 * wrapping the `pg` package) instead of managing the connection itself.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";
import { logger } from "../lib/logger.js";
import { trackConnection } from "../lib/open-connections.js";
import { currentVisitReads } from "../lib/request-context.js";
import { witnessRead } from "../services/security/support-visit-recording.js";
import {
  limitsAccepted,
  NO_SESSION_LIMITS,
  raisedLimits,
  startupParametersOf,
  type SessionLimits,
} from "./session-limits.js";

declare global {
  var __prisma: PrismaClient | undefined;
}

/** The client, closed by a command when it ends (`src/lib/open-connections.ts`). */
function opened(client: PrismaClient): PrismaClient {
  trackConnection(() => client.$disconnect());
  return client;
}

/**
 * What each connection is opened with. `DATABASE_POOL_MAX` caps this process's
 * share of Postgres' `max_connections`. It matters wherever many processes point
 * at one server — the sharded test suite (M30 T30.1) is the case that forced it,
 * but a multi-replica deployment has the same arithmetic. Unset means the pg
 * default.
 *
 * The adapter keeps this object and reads it when the pool is made, at the
 * first query, which is what lets `limitDatabaseSessions` add to it.
 */
const poolMax = Number(process.env.DATABASE_POOL_MAX);
const connection: ConstructorParameters<typeof PrismaPg>[0] & object = {
  connectionString: process.env.DATABASE_URL,
  ...(Number.isInteger(poolMax) && poolMax > 0 ? { max: poolMax } : {}),
};

let sessionLimits: SessionLimits = NO_SESSION_LIMITS;

/**
 * Give every connection of this process its limits (`session-limits.ts`, #292).
 * Called by `server.ts` and `worker.ts` before their first query, and by nothing
 * else. A limit of 0 is not sent at all, which is what a transaction pooler
 * needs: PgBouncer refuses a connection that names one.
 */
export async function limitDatabaseSessions(asked: SessionLimits): Promise<void> {
  const limits = await limitsAccepted(
    asked,
    async (parameters) => {
      const client = new pg.Client({
        connectionString: process.env.DATABASE_URL,
        connectionTimeoutMillis: 10_000,
        ...parameters,
      });
      try {
        await client.connect();
      } finally {
        await client.end().catch(() => undefined);
      }
    },
    (message) => logger.warn(message),
  );
  sessionLimits = limits;
  Object.assign(connection, startupParametersOf(limits));
}

function createPrismaClient() {
  return new PrismaClient({ adapter: new PrismaPg(connection) });
}

type InteractiveTransaction = (
  work: (tx: Prisma.TransactionClient) => Promise<unknown>,
  options?: {
    maxWait?: number;
    timeout?: number;
    isolationLevel?: Prisma.TransactionIsolationLevel;
  },
) => Promise<unknown>;

/**
 * A transaction whose caller gave it longer than the session's limits gets that
 * long from PostgreSQL too (`raisedLimits`). Done here, for every caller, since
 * a budget two layers disagree on is one nobody reads. `SET LOCAL` in effect:
 * it ends with the transaction, on a pooler as well.
 */
function withRaisedLimits(client: PrismaClient): PrismaClient {
  const begin = client.$transaction.bind(client) as unknown as InteractiveTransaction;
  const transaction: InteractiveTransaction = (work, options) => {
    const raised =
      typeof work === "function" ? raisedLimits(sessionLimits, options?.timeout) : null;
    if (!raised) return begin(work, options);
    return begin(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('statement_timeout', ${String(raised.statementMs)}, true),
               set_config('lock_timeout', ${String(raised.lockMs)}, true)`;
      return work(tx);
    }, options);
  };
  return Object.defineProperty(client, "$transaction", {
    value: transaction,
    configurable: true,
    writable: true,
  });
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
export const prisma =
  globalThis.__prisma ?? opened(withRaisedLimits(withReadWitness(createPrismaClient())));

if (process.env.NODE_ENV !== "production") {
  globalThis.__prisma = prisma;
}
