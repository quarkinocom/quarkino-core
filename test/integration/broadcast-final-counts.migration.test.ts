import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  databaseName,
  deploy,
  drop,
  recreate,
  withClient,
  withDatabase,
} from "../../scripts/db-check/database.js";

/**
 * The upgrade that keeps a broadcast's counts on its row (the M81 review's
 * Q8), run as an instance runs it: the chain before it, broadcasts as that
 * release left them, then the rest of the chain.
 *
 * A broadcast that had ended with none of its deliveries waiting is given the
 * counts of its deliveries; one still waiting, one being sent and a draft are
 * given none, and the code keeps theirs when they end.
 */

const REPO = join(import.meta.dirname, "../..");
const MIGRATIONS = join(REPO, "prisma/migrations");
const base = process.env.DATABASE_URL!;
const database = withDatabase(base, `${databaseName(base)}_dbcheck_broadcastcounts`);

const OURS = "20261014062040_broadcasts_final_counts";

let root: string;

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

/** Each broadcast the release before could have left, and its deliveries' statuses. */
const LEFT = {
  bc_sent: { status: "SENT", deliveries: ["SENT", "SENT", "FAILED", "SKIPPED"] },
  bc_cancelled: { status: "CANCELLED", deliveries: ["SENT", "SKIPPED", "SKIPPED"] },
  bc_failed_waiting: { status: "FAILED", deliveries: ["SENT", "QUEUED"] },
  bc_failed_empty: { status: "FAILED", deliveries: [] },
  bc_sending: { status: "SENDING", deliveries: ["SENT", "QUEUED"] },
  bc_draft: { status: "DRAFT", deliveries: [] },
} as const;

beforeAll(async () => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/broadcast-counts-"));
  const before = chain("before", (migration) => migration < OURS);
  const after = chain("after", () => true);
  await recreate(database);
  const built = await deploy(database, before);
  expect(built.ok, built.output).toBe(true);
  await withClient(database, async (client) => {
    for (const [id, { status, deliveries }] of Object.entries(LEFT)) {
      await client.query(
        `INSERT INTO "broadcasts"
           ("id", "title", "channel_id", "channel_kind", "audience_key", "content",
            "message_class", "status", "created_by_id", "updated_at")
         VALUES ($1, $1, 'ch_1', 'email', 'all_users', '{}', 'service', $2, 'op_1', now())`,
        [id, status],
      );
      for (const [index, delivery] of deliveries.entries()) {
        await client.query(
          `INSERT INTO "notification_deliveries"
             ("id", "event_key", "provider_type", "audience", "recipient", "status", "broadcast_id")
           VALUES ($1, 'broadcasts.service', 'EMAIL_SMTP', 'USER', $2, $3, $4)`,
          [`${id}_${index}`, `${id}-${index}@example.test`, delivery, id],
        );
      }
    }
  });
  const upgraded = await deploy(database, after);
  expect(upgraded.ok, upgraded.output).toBe(true);
}, 240_000);

afterAll(async () => {
  await drop(database);
  rmSync(root, { recursive: true, force: true });
});

describe("a broadcast's counts kept on its row, filled by the upgrade (review Q8)", () => {
  it("an ended broadcast with nothing waiting is given its deliveries' counts; one still waiting, one being sent and a draft are given none", async () => {
    const kept = await withClient(
      database,
      async (client) =>
        (
          await client.query<{
            id: string;
            total: number | null;
            sent: number | null;
            failed: number | null;
            skipped: number | null;
          }>(
            `SELECT "id", "final_total" AS total, "final_sent" AS sent,
                  "final_failed" AS failed, "final_skipped" AS skipped
             FROM "broadcasts" ORDER BY "id"`,
          )
        ).rows,
    );
    const none = { total: null, sent: null, failed: null, skipped: null };
    expect(kept).toEqual([
      { id: "bc_cancelled", total: 3, sent: 1, failed: 0, skipped: 2 },
      { id: "bc_draft", ...none },
      { id: "bc_failed_empty", total: 0, sent: 0, failed: 0, skipped: 0 },
      { id: "bc_failed_waiting", ...none },
      { id: "bc_sending", ...none },
      { id: "bc_sent", total: 4, sent: 2, failed: 1, skipped: 1 },
    ]);
  });

  it("no delivery and no other column of a broadcast was changed", async () => {
    const state = await withClient(database, async (client) => ({
      deliveries: Number(
        (await client.query<{ n: string }>(`SELECT count(*) AS n FROM "notification_deliveries"`))
          .rows[0]!.n,
      ),
      statuses: (
        await client.query<{ id: string; status: string }>(
          `SELECT "id", "status" FROM "broadcasts" ORDER BY "id"`,
        )
      ).rows,
    }));
    expect(state.deliveries).toBe(
      Object.values(LEFT).reduce((sum, left) => sum + left.deliveries.length, 0),
    );
    expect(state.statuses).toEqual(
      Object.entries(LEFT)
        .map(([id, left]) => ({ id, status: left.status }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  });
});
