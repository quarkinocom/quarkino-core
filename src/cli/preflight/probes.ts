import { Redis } from "ioredis";
import pg from "pg";
import { schemaState, type RawQuery, type SchemaState } from "../../data/schema-state.js";

/**
 * What preflight reads from Postgres and Redis (M74 T74.7), each over a
 * connection of its own to the URL it was given, bounded in time, and closed
 * before it returns. Postgres is read in a `READ ONLY` transaction, so a
 * probe that tried to write would be refused by the server.
 *
 * Tests stand in for a probe to give a version the server does not run.
 */

export const PROBE_TIMEOUT_MS = 5_000;

export interface DatabaseFacts {
  /** `server_version_num`: 170006 is 17.6. */
  serverVersionNum: number;
  /** Tables in the connection's schema, `_prisma_migrations` included. */
  tables: number;
  /** The migrations against this build's; null when the database has no migration history. */
  state: SchemaState | null;
  /** How many of the migrations it applied this build ships. */
  appliedOurs: number;
  /** The install record, when there is one. */
  install: { version: string; bootstrappedAt: Date } | null;
  /** Completed upgrades, newest first (M74 T74.8); none before the history exists. */
  upgrades: { toVersion: string; finishedAt: Date }[];
}

export interface PreflightProbes {
  database(url: string, migrations: string): Promise<DatabaseFacts>;
  /** `redis_version`, from `INFO server`. */
  redisVersion(url: string): Promise<string>;
}

/** A tagged-template read over a `pg` client, as `schemaState` asks for one. */
function rawQuery(client: pg.Client): RawQuery {
  return {
    $queryRaw: async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.reduce((sql, part, index) => `${sql}$${index}${part}`);
      return (await client.query(text, values)).rows as T;
    },
  };
}

async function readDatabase(url: string, migrations: string): Promise<DatabaseFacts> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: PROBE_TIMEOUT_MS,
    query_timeout: PROBE_TIMEOUT_MS,
    application_name: "quarkino preflight",
  });
  // An error after connect (the server going away) is the query's to report.
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const one = async <T>(text: string) => (await client.query(text)).rows[0] as T;
    const { version } = await one<{ version: string }>(
      "SELECT current_setting('server_version_num') AS version",
    );
    const { tables } = await one<{ tables: number }>(
      `SELECT count(*)::int AS tables FROM pg_catalog.pg_tables
        WHERE schemaname = current_schema()`,
    );
    const present = async (table: string) =>
      (await one<{ found: boolean }>(`SELECT to_regclass('${table}') IS NOT NULL AS found`)).found;
    const state = (await present("_prisma_migrations"))
      ? await schemaState(rawQuery(client), migrations)
      : null;
    const { applied } = state
      ? await one<{ applied: number }>(
          `SELECT count(*)::int AS applied FROM _prisma_migrations
            WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
        )
      : { applied: 0 };
    const install = (await present("instance_bootstrap"))
      ? ((
          await client.query<{ version: string; bootstrappedAt: Date }>(
            `SELECT version, bootstrapped_at AS "bootstrappedAt" FROM instance_bootstrap LIMIT 1`,
          )
        ).rows[0] ?? null)
      : null;
    const upgrades = (await present("instance_upgrades"))
      ? (
          await client.query<{ toVersion: string; finishedAt: Date }>(
            `SELECT to_version AS "toVersion", finished_at AS "finishedAt" FROM instance_upgrades
              WHERE status = 'COMPLETED' ORDER BY finished_at DESC`,
          )
        ).rows
      : [];
    return {
      upgrades,
      serverVersionNum: Number(version),
      tables,
      state,
      appliedOurs: state ? applied - state.unknown.length : 0,
      install,
    };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

async function readRedisVersion(url: string): Promise<string> {
  const redis = new Redis(url, {
    lazyConnect: true,
    connectTimeout: PROBE_TIMEOUT_MS,
    commandTimeout: PROBE_TIMEOUT_MS,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
  // What refused the connection: `connect()` rejects with only "Connection is closed."
  let refusal: Error | undefined;
  redis.on("error", (error: Error) => {
    refusal ??= error;
  });
  try {
    await redis.connect().catch((error: unknown) => {
      throw refusal ?? error;
    });
    const info = await redis.info("server");
    const version = /^redis_version:(\S+)/m.exec(info)?.[1];
    if (!version) throw new Error("INFO server named no redis_version");
    return version;
  } finally {
    redis.disconnect();
  }
}

export const PROBES: PreflightProbes = { database: readDatabase, redisVersion: readRedisVersion };
