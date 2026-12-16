import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anAssetIn } from "../helpers/assets.js";
import { prisma } from "../helpers/db.js";

/**
 * 🔒 The composite key the data contract offers (M73 T73.4 AC3, D-004 rule 7).
 *
 * A module's tenant-scoped row points at a kernel row with
 * `(organization_id, <parent>_id)`, so the DATABASE refuses a row joining one
 * organisation to another's record, whatever the service forgets. The table is
 * an extension's, created by raw DDL in this worker's database and dropped
 * after: it is never in `prisma/schema`, so the schema's model count is
 * unaffected.
 */

const TABLE = "contract_probe_attachments";
const uid = () => Math.random().toString(36).slice(2, 10);
const insert = `INSERT INTO "${TABLE}" ("id", "organization_id", "asset_id") VALUES ($1, $2, $3)`;

let client: Client;
beforeAll(async () => {
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(
    `CREATE TABLE "${TABLE}" (
       "id" TEXT PRIMARY KEY,
       "organization_id" TEXT NOT NULL,
       "asset_id" TEXT NOT NULL,
       CONSTRAINT "${TABLE}_asset_fkey" FOREIGN KEY ("organization_id", "asset_id")
         REFERENCES "assets" ("organization_id", "id")
     )`,
  );
});
afterAll(async () => {
  await client.query(`DROP TABLE IF EXISTS "${TABLE}"`);
  await client.end();
});

describe("🔒 a composite key to a kernel table (T73.4 AC3)", () => {
  it("accepts a row in the asset's own organisation", async () => {
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const asset = await anAssetIn(alpha.id);
    await client.query(insert, [`same-${uid()}`, alpha.id, asset]);
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM "${TABLE}" WHERE "asset_id" = $1`,
      [asset],
    );
    expect(rows[0].n).toBe(1);
  });

  it("refuses a row pairing organisation B with organisation A's asset (SQLSTATE 23503)", async () => {
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    const asset = await anAssetIn(alpha.id);
    await expect(client.query(insert, [`cross-${uid()}`, beta.id, asset])).rejects.toMatchObject({
      code: "23503",
      constraint: `${TABLE}_asset_fkey`,
    });
  });

  it("could not be declared without the unique constraint the migration adds", async () => {
    // The negative control: without `UNIQUE (organization_id, id)` Postgres has
    // no key to point at, so the composite key is not even expressible. The
    // same statement against a table lacking it is refused at DDL time.
    const { rows } = await client.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'assets' AND indexname = 'assets_organization_id_id_key'`,
    );
    expect(rows.map((row: { indexdef: string }) => row.indexdef)).toEqual([
      "CREATE UNIQUE INDEX assets_organization_id_id_key ON public.assets USING btree (organization_id, id)",
    ]);
    await expect(
      client.query(
        `CREATE TABLE "contract_probe_no_key" ("organization_id" TEXT, "membership_id" TEXT,
           FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships" ("organization_id", "id"))`,
      ),
    ).rejects.toMatchObject({ code: "42830" });
  });
});
