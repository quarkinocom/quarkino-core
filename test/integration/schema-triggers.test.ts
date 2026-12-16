import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The database triggers exist, and do what they are for (#12 AC 4). #12 named
 * four; #1129 added the fifth.
 *
 * ## Why this is a test and not a note in a merge request
 *
 * #12 asks for the four to be confirmed after a `prisma migrate reset` and a
 * re-seed, with the result recorded — and it says exactly why: *"a reset that
 * loses a trigger is a defect a schema diff will not show."* That is true, and
 * it is true of every migration run, not only of the one somebody ran by hand
 * on a Tuesday. A trigger is created by a raw `CREATE TRIGGER` inside one
 * migration; nothing in `schema.prisma` mentions it, so `prisma migrate diff`
 * reports a database that lost one as identical to a database that has it.
 *
 * The suite's own harness makes that continuous for free: `test/setup` creates
 * an EMPTY database and migrates it from nothing on every run, which is the
 * state the manual check was trying to reach. So the confirmation this issue
 * wants happens on every gate, against a database built the way it asks for,
 * rather than once.
 *
 * What is left for the owner is the half a test genuinely cannot do: the same
 * reset against the DEV database, which holds their data and is gated behind
 * `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`.
 *
 * ## Existence is asserted, and so is BEHAVIOUR
 *
 * Both, deliberately. A trigger can survive as a row in `pg_trigger` while its
 * function is replaced by a later migration with one that does nothing — the
 * catalogue would still list it. So each one is also made to fire, and the
 * disabled state is checked too: `tgenabled = 'O'` is a live trigger, and
 * `'D'` is one somebody switched off, which is invisible to every existence
 * check ever written.
 */
const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

interface TriggerRow {
  tgname: string;
  tgenabled: string;
  table_name: string;
}

async function triggers(): Promise<Map<string, TriggerRow>> {
  const rows = await prisma.$queryRaw<TriggerRow[]>`
    SELECT t.tgname, t.tgenabled::text AS tgenabled, c.relname AS table_name
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname = 'public'
  `;
  return new Map(rows.map((row) => [row.tgname, row]));
}

describe("the triggers a schema diff cannot see (#12 AC 4)", () => {
  it("🔴 all of them exist on their own tables and none is disabled", async () => {
    const found = await triggers();

    for (const [name, table] of [
      ["users_enrol_in_root_organization", "users"],
      ["entries_search_vector_trg", "entries"],
      ["terms_search_vector_trg", "terms"],
      ["organizations_forbid_root_delete", "organizations"],
      // #1129: a video's poster is an image of its organisation, with its
      // privacy. Its behaviour is asserted in media-poster.test.ts (S8).
      ["assets_poster_matches_video", "assets"],
    ] as const) {
      const row = found.get(name);
      expect(
        row,
        `${name} is gone. It is created by a raw CREATE TRIGGER in a migration and is invisible ` +
          "to `prisma migrate diff`, so nothing else would have said so.",
      ).toBeDefined();
      expect(row?.table_name, `${name} is on the wrong table`).toBe(table);
      // 'O' is enabled for origin-and-local. 'D' is disabled — a trigger that
      // is present, listed, and does nothing.
      expect(row?.tgenabled, `${name} exists but is DISABLED`).toBe("O");
    }
  });

  it("a new user is enrolled in the root organisation by the database, not by code", async () => {
    // The membership row no application code writes. It is the reason
    // `resetDatabase` asks the DATABASE which tables hold rows rather than
    // tracking what the ORM was told to write.
    const user = await prisma.user.create({
      data: { email: `trigger-${Date.now()}@example.test`, role: "CUSTOMER" },
    });

    const membership = await prisma.membership.findFirst({
      where: { userId: user.id, organizationId: ROOT_ORGANIZATION_ID },
    });
    expect(
      membership,
      "the enrolment trigger did not fire for a newly created user",
    ).not.toBeNull();
  });

  it("the root organisation cannot be deleted", async () => {
    // A guard in the database because it must hold for every writer, including
    // a migration, a console session and a script nobody reviewed.
    await expect(
      prisma.organization.delete({ where: { id: ROOT_ORGANIZATION_ID } }),
    ).rejects.toThrow();
    expect(
      await prisma.organization.findUnique({ where: { id: ROOT_ORGANIZATION_ID } }),
    ).not.toBeNull();
  });

  it("an entry's and a term's search vectors are filled by the database on write", async () => {
    const type = await prisma.contentType.create({
      data: { key: `trg_${Date.now()}`, name: "Trigger type", kind: "COLLECTION" },
    });
    const slug = `trigger-${Date.now()}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug,
        urlEncode: `${slug}-en`,
        title: "Ravenously searchable",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    const [entryRow] = await prisma.$queryRaw<{ filled: boolean }[]>`
      SELECT search_vector IS NOT NULL AS filled FROM entries WHERE id = ${entry.id}
    `;
    expect(entryRow?.filled, "entries_search_vector_trg did not fill search_vector").toBe(true);

    const taxonomy = await prisma.taxonomy.create({
      data: { key: `trgtax_${Date.now()}`, name: "Trigger taxonomy" },
    });
    const term = await prisma.term.create({
      data: {
        taxonomyId: taxonomy.id,
        slug: `trg-${Date.now()}`,
        name: "Findable",
        path: "/",
        depth: 0,
      },
    });
    const [termRow] = await prisma.$queryRaw<{ filled: boolean }[]>`
      SELECT search_vector IS NOT NULL AS filled FROM terms WHERE id = ${term.id}
    `;
    expect(termRow?.filled, "terms_search_vector_trg did not fill search_vector").toBe(true);
  });
});
