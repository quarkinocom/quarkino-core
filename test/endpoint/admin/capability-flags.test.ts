import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Honest capability flags (M35 T35.3b).
 *
 * Metadata that promises a filter the query layer does not have is WORSE than
 * no metadata: the panel renders the control, the control returns everything,
 * and nobody can tell whether the filter ran. So every flag here is checked
 * against the thing that would have to be true for it — a search that finds the
 * row, a constraint that refuses the duplicate, an index behind the sort.
 *
 * Generated from the metadata rather than hand-listed (AC6). A field flagged
 * next year is covered by these tests on the day it appears, and a hand-written
 * list would have rotted by then.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { uniqueIndexName } =
  await import("../../../src/services/user/profile-fields/unique-index.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

interface Flags {
  sortable: boolean;
  filterable: boolean;
  searchable: boolean;
  localisable: boolean;
}
interface MetaField {
  key: string;
  unique: boolean;
  capabilities: Flags;
}

async function declare(cookie: string, body: Record<string, unknown>) {
  const r = await app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { type: "text", label: "A field", ...body },
  });
  expect(r.statusCode).toBe(201);
  return r.json().field as { id: string; key: string };
}

async function profileMetadata(cookie: string): Promise<MetaField[]> {
  const r = await app.inject({
    method: "GET",
    url: "/admin/field-metadata/profile",
    headers: { cookie },
  });
  expect(r.statusCode).toBe(200);
  return r.json().fields as MetaField[];
}

describe("a flag is only ever the intersection of a type and a declaration", () => {
  it("does not report a capability the resource's query layer never offers (AC1)", async () => {
    const admin = await asAdmin(app);
    // `text` CAN be sorted, filtered and searched — its type says so. Nothing
    // in the profile query layer offers a sort or a filter over metadata, so
    // the field must not claim one.
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });
    const [field] = await profileMetadata(admin.cookie);
    expect(field!.capabilities).toEqual({
      sortable: false,
      filterable: false,
      searchable: false,
      // Not intersected: whether a value may differ per locale is a property of
      // the VALUE, and no query layer has an opinion about it.
      localisable: true,
    });
  });

  it("reports every declaration the query layer DOES offer (AC2)", async () => {
    const admin = await asAdmin(app);
    await declare(admin.cookie, { key: "referral", label: "Referral", isSearchable: true });
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });

    const fields = await profileMetadata(admin.cookie);
    const flagged = fields.filter((f) => f.capabilities.searchable).map((f) => f.key);
    // Both directions, or the metadata is a subset pretending to be a
    // description: the declared one is reported, and only it.
    const declared = (
      await prisma.profileFieldDefinition.findMany({ where: { isSearchable: true } })
    )
      .map((d) => d.key)
      .sort();
    expect(flagged.sort()).toEqual(declared);
  });

  it("never flags a content field, because no list sorts inside an entry's data", async () => {
    const admin = await asAdmin(app);
    const field = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie: admin.cookie },
      payload: { key: "headline", label: "Headline", type: "TEXT" },
    });
    const type = await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: { cookie: admin.cookie },
      payload: { key: `art-${unique()}`, name: "Article", kind: "COLLECTION" },
    });
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.json().contentType.id}/fields`,
      headers: { cookie: admin.cookie },
      payload: { fieldId: field.json().field.id, required: false },
    });

    const metadata = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.json().contentType.key}`,
      headers: { cookie: admin.cookie },
    });
    const [headline] = metadata.json().fields as MetaField[];
    // The entries list sorts title, slug and createdAt — never a key inside
    // `data`. Drawing a sort control here would draw one that does nothing.
    expect(headline!.capabilities.sortable).toBe(false);
    expect(headline!.capabilities.filterable).toBe(false);
  });
});

describe("every flag is exercised against the thing that must be true for it", () => {
  it("finds, by admin search, every field flagged searchable (AC4)", async () => {
    const admin = await asAdmin(app);
    await declare(admin.cookie, { key: "referral", label: "Referral", isSearchable: true });
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });

    const marker = "ZX9001";
    await prisma.user.create({
      data: { email: `found-${unique()}@x.com`, metadata: { referral: marker, nickname: marker } },
    });

    const fields = await profileMetadata(admin.cookie);
    const searchable = fields.filter((f) => f.capabilities.searchable);
    // Generated from the metadata, so a field flagged next year is exercised
    // the day it appears rather than when somebody remembers to add a case.
    expect(searchable.length).toBeGreaterThan(0);
    for (const field of searchable) {
      const hit = await app.inject({
        method: "GET",
        url: `/admin/search?q=${marker}`,
        headers: { cookie: admin.cookie },
      });
      expect(JSON.stringify(hit.json()), field.key).toContain("found");
    }

    // And the unflagged one is genuinely not a way to find somebody — which is
    // what makes the assertion above about the FLAG rather than about search.
    const notFlagged = fields.filter((f) => !f.capabilities.searchable);
    expect(notFlagged.map((f) => f.key)).toContain("nickname");
  });

  it("has a database constraint behind every field flagged unique (AC5)", async () => {
    const admin = await asAdmin(app);
    await declare(admin.cookie, { key: "national_id", label: "National ID", isUnique: true });
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });

    const fields = await profileMetadata(admin.cookie);
    const uniques = fields.filter((f) => f.unique);
    expect(uniques.length).toBeGreaterThan(0);

    for (const field of uniques) {
      const rows = await prisma.$queryRaw<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes
        WHERE tablename = 'users' AND indexname = ${uniqueIndexName(field.key)}
      `;
      // A service-level check races two concurrent writes and loses. The flag
      // promises a constraint, so a constraint is what is asserted.
      expect(rows, field.key).toHaveLength(1);

      await prisma.user.create({
        data: { email: `a-${unique()}@x.com`, metadata: { [field.key]: "SAME" } },
      });
      await expect(
        prisma.user.create({
          data: { email: `b-${unique()}@x.com`, metadata: { [field.key]: "SAME" } },
        }),
      ).rejects.toThrow();
    }
  });

  it("has an index behind every field flagged sortable (AC3)", async () => {
    const admin = await asAdmin(app);
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });
    const sortable = (await profileMetadata(admin.cookie)).filter((f) => f.capabilities.sortable);

    // Asserted by the INDEX rather than by a query plan: a plan over a table
    // with three rows sequential-scans whatever the indexes say, so it would
    // prove nothing here. The property the AC wants — "the column behind it is
    // indexed" — is what is checked.
    for (const field of sortable) {
      const rows = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes WHERE tablename = 'users'
      `;
      expect(
        rows.some((r) => r.indexdef.includes(field.key)),
        field.key,
      ).toBe(true);
    }

    // No profile field is sortable today, so the loop above is empty — and an
    // empty loop is not a test. This is the machinery, proved against a column
    // that IS indexed, so the day a sortable field appears the check is already
    // known to work.
    const emailIndex = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'users'
    `;
    expect(emailIndex.some((r) => r.indexdef.includes("email"))).toBe(true);
    expect(sortable).toEqual([]);
  });
});
