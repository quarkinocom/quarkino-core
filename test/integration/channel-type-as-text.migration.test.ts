import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import {
  databaseName,
  deploy,
  drop,
  recreate,
  withClient,
  withDatabase,
} from "../../scripts/db-check/database.js";

/**
 * The upgrade M81 T81.15 ships, run as an instance runs it (AC6): the chain as
 * it stood before, rows written by that release, then the three migrations.
 *
 * A channel's provider type becomes text beside the enum column (the expand,
 * with a trigger that kept both true for one release), and the contract that
 * follows it drops the enum columns, the triggers, the index and the type. The
 * database here goes through the whole chain, so what is asserted is what an
 * instance upgrading from the release before the expand ends up with: every
 * row's text is what its enum was, nothing of the enum is left, and a channel
 * and a delivery still write and read their type, a module's included.
 */

const REPO = join(import.meta.dirname, "../..");
const MIGRATIONS = join(REPO, "prisma/migrations");
const base = process.env.DATABASE_URL!;
const database = withDatabase(base, `${databaseName(base)}_dbcheck_channeltype`);

const EXPAND = "20261012173756_channel_type_as_text";
const OURS = [
  EXPAND,
  "20261012173835_channel_type_checks_validated",
  "20261012173839_notification_channels_provider_type_index",
];
/**
 * The last migration of the release before. Named, because the chain before is
 * cut by position ("everything ahead of the expand"): a migration that lands
 * ahead of the three is taken for the old release's unless something says where
 * the old release ended.
 */
const LAST_BEFORE = "20261012163942_external_identities";
const SHIPPED = ["EMAIL_SMTP", "SMS_TWILIO", "WEB_PUSH", "INBOX", "SMS_IPPANEL", "PUSH_FCM"];

let root: string;
let before: string;
let after: string;

/** A copy of the repository's chain, holding the migrations `keep` accepts. */
function chain(name: string, keep: (migration: string) => boolean): string {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const entry of readdirSync(MIGRATIONS, { withFileTypes: true })) {
    if (entry.isDirectory() ? keep(entry.name) : entry.name === "migration_lock.toml") {
      cpSync(join(MIGRATIONS, entry.name), join(dir, entry.name), { recursive: true });
    }
  }
  return dir;
}

/** A chain's migrations in the order they are applied: by name. */
const migrationsOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

/**
 * Where a chain is cut, read from the two halves: the last migration the
 * release before applied, and the first three it did not. What follows the
 * three is other tasks', applied to the rows after them, and is not named: a
 * migration added later changes nothing here.
 */
function cut(kept: string[], whole: string[]) {
  const setAside = whole.filter((name) => !kept.includes(name));
  return { lastBefore: kept.at(-1), ours: setAside.slice(0, OURS.length) };
}
const CUT_AS_SHIPPED = { lastBefore: LAST_BEFORE, ours: OURS };

const rows = async <T extends pg.QueryResultRow>(client: pg.Client, sql: string) =>
  (await client.query<T>(sql)).rows;

beforeAll(async () => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/channel-type-"));
  before = chain("before", (migration) => migration < EXPAND);
  after = chain("after", () => true);
  await recreate(database);
  const built = await deploy(database, before);
  expect(built.ok, built.output).toBe(true);
  // What the release before leaves: a channel of each type the enum had, one
  // delivery through each, and one delivery whose channel is gone.
  await withClient(database, async (client) => {
    for (const [index, type] of SHIPPED.entries()) {
      await client.query(
        `INSERT INTO "notification_channels" ("id", "name", "type", "config", "updated_at")
         VALUES ($1, $2, $3::"channel_type", '{}', now())`,
        [`ch_${index}`, `Channel ${type}`, type],
      );
      await client.query(
        `INSERT INTO "notification_deliveries"
           ("id", "event_key", "channel_type", "channel_id", "audience", "recipient")
         VALUES ($1, 'auth.otp', $2::"channel_type", $3, 'USER', 'a@example.test')`,
        [`dl_${index}`, type, `ch_${index}`],
      );
    }
    await client.query(
      `INSERT INTO "notification_deliveries"
         ("id", "event_key", "channel_type", "audience", "recipient")
       VALUES ('dl_skipped', 'auth.otp', 'EMAIL_SMTP', 'USER', 'b@example.test')`,
    );
  });
  const upgraded = await deploy(database, after);
  expect(upgraded.ok, upgraded.output).toBe(true);
}, 240_000);

afterAll(async () => {
  await drop(database);
  rmSync(root, { recursive: true, force: true });
});

describe("the provider type as text (M81 T81.15)", () => {
  it("the chain before ends where the old release did and sets aside the three and what came after, so the rows above were the old release's", () => {
    expect(cut(migrationsOf(before), migrationsOf(after))).toEqual(CUT_AS_SHIPPED);
  });

  it("a migration added after the three changes nothing; one ahead of them, or among them, is seen", () => {
    const kept = ["20261012152643_wallet__deposit_created_index", LAST_BEFORE];
    const later = ["20261012202346_account_merged_into", "20991231000000_added_later"];
    const whole = (...added: string[]) => [...kept, ...OURS, ...later, ...added].sort();
    const keptOf = (chain: string[]) => chain.filter((name) => name < EXPAND);

    expect(cut(kept, whole())).toEqual(CUT_AS_SHIPPED);
    expect(cut(kept, whole("20991231000001_added_later_still"))).toEqual(CUT_AS_SHIPPED);

    // Ahead of the three: it falls in the chain before, which no longer ends
    // where the old release did.
    const ahead = whole("20261012170000_slipped_in_ahead");
    expect(cut(keptOf(ahead), ahead)).toEqual({
      ...CUT_AS_SHIPPED,
      lastBefore: "20261012170000_slipped_in_ahead",
    });
    // Among the three: the first three set aside are no longer ours.
    const among = whole("20261012173800_slipped_in_among");
    expect(cut(keptOf(among), among).ours).not.toEqual(OURS);
  });

  it("AC6: every row's text is what its enum was", async () => {
    const state = await withClient(database, async (client) => ({
      channels: await rows<{ id: string; type: string; text: string }>(
        client,
        `SELECT "id", "provider_type" AS type, "provider_type" AS text
           FROM "notification_channels" ORDER BY "id"`,
      ),
      deliveries: await rows<{ id: string; type: string; text: string }>(
        client,
        `SELECT "id", "provider_type" AS type, "provider_type" AS text
           FROM "notification_deliveries" ORDER BY "id"`,
      ),
    }));
    expect(state.channels).toEqual(
      SHIPPED.map((type, index) => ({ id: `ch_${index}`, type, text: type })),
    );
    expect(state.deliveries).toEqual([
      ...SHIPPED.map((type, index) => ({ id: `dl_${index}`, type, text: type })),
      { id: "dl_skipped", type: "EMAIL_SMTP", text: "EMAIL_SMTP" },
    ]);
  });

  it("AC6: both checks are validated, the index is valid, and the text column is the only type column left", async () => {
    const state = await withClient(database, async (client) => ({
      checks: await rows<{ name: string; validated: boolean }>(
        client,
        `SELECT conname AS name, convalidated AS validated FROM pg_constraint
          WHERE conname LIKE 'notification_%_provider_type_check' ORDER BY conname`,
      ),
      index: await rows<{ valid: boolean }>(
        client,
        `SELECT indisvalid AS valid FROM pg_index
          WHERE indexrelid = 'notification_channels_provider_type_idx'::regclass`,
      ),
      columns: await rows<{ tbl: string; col: string; type: string; notnull: boolean }>(
        client,
        `SELECT c.relname AS tbl, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type,
                a.attnotnull AS notnull
           FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          WHERE c.relname IN ('notification_channels', 'notification_deliveries')
            AND a.attname IN ('type', 'channel_type', 'provider_type')
            AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY c.relname, a.attname`,
      ),
    }));
    expect(state.checks).toEqual([
      { name: "notification_channels_provider_type_check", validated: true },
      { name: "notification_deliveries_provider_type_check", validated: true },
    ]);
    expect(state.index).toEqual([{ valid: true }]);
    expect(state.columns).toEqual([
      { tbl: "notification_channels", col: "provider_type", type: "text", notnull: true },
      { tbl: "notification_deliveries", col: "provider_type", type: "text", notnull: true },
    ]);
  });

  it("the contract drops the enum columns, both triggers and their functions, the old index and the type", async () => {
    const state = await withClient(database, async (client) => ({
      triggers: await rows<{ name: string }>(
        client,
        `SELECT tgname AS name FROM pg_trigger
          WHERE tgname IN ('notification_channels_type_sync', 'notification_deliveries_type_sync')`,
      ),
      functions: await rows<{ name: string }>(
        client,
        `SELECT proname AS name FROM pg_proc
          WHERE proname IN ('notification_channels_type_sync', 'notification_deliveries_type_sync')`,
      ),
      indexes: await rows<{ name: string }>(
        client,
        `SELECT indexname AS name FROM pg_indexes WHERE indexname = 'notification_channels_type_idx'`,
      ),
      types: await rows<{ name: string }>(
        client,
        `SELECT typname AS name FROM pg_type WHERE typname = 'channel_type'`,
      ),
      columns: await rows<{ tbl: string; col: string }>(
        client,
        `SELECT table_name AS tbl, column_name AS col FROM information_schema.columns
          WHERE (table_name = 'notification_channels' AND column_name = 'type')
             OR (table_name = 'notification_deliveries' AND column_name = 'channel_type')`,
      ),
    }));
    expect(state).toEqual({ triggers: [], functions: [], indexes: [], types: [], columns: [] });
  });

  it("a channel and a delivery still write and read their type, a module's type included", async () => {
    const state = await withClient(database, async (client) => {
      await client.query(
        `INSERT INTO "notification_channels" ("id", "name", "provider_type", "config", "updated_at")
         VALUES ('ch_new', 'A shipped type', 'WEB_PUSH', '{}', now()),
                ('ch_bot', 'A module''s type', 'CHAT_BOT_API', '{}', now())`,
      );
      await client.query(
        `INSERT INTO "notification_deliveries"
           ("id", "event_key", "provider_type", "audience", "recipient")
         VALUES ('dl_new', 'auth.otp', 'CHAT_BOT_API', 'USER', 'user-1')`,
      );
      // A traversal from the bot's channel on to an email channel.
      await client.query(
        `UPDATE "notification_deliveries" SET "provider_type" = 'EMAIL_SMTP' WHERE "id" = 'dl_new'`,
      );
      return {
        channels: await rows(
          client,
          `SELECT "id", "provider_type" FROM "notification_channels"
            WHERE "id" IN ('ch_new', 'ch_bot') ORDER BY "id"`,
        ),
        delivery: await rows(
          client,
          `SELECT "provider_type" FROM "notification_deliveries" WHERE "id" = 'dl_new'`,
        ),
      };
    });
    expect(state.channels).toEqual([
      { id: "ch_bot", provider_type: "CHAT_BOT_API" },
      { id: "ch_new", provider_type: "WEB_PUSH" },
    ]);
    expect(state.delivery).toEqual([{ provider_type: "EMAIL_SMTP" }]);
  });

  it("a row with no type at all is refused, whoever writes it", async () => {
    const refused = await withClient(database, (client) =>
      client
        .query(
          `INSERT INTO "notification_channels" ("id", "name", "config", "updated_at")
           VALUES ('ch_none', 'No type', '{}', now())`,
        )
        .then(
          () => "written",
          (error: { constraint?: string }) => error.constraint,
        ),
    );
    expect(refused).toBe("notification_channels_provider_type_check");
  });
});
