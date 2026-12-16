import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/** The instance acting: only it creates a field definition (#1449). */
const INSTANCE = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/**
 * Shared, unique content fields across translations (#533).
 *
 * The defect: `reference` had a plain unique index on
 * `entries((data->>'reference'))`, scoped by neither locale nor translation
 * group. A product's own translation is the SAME product and therefore the same
 * code, so translating a product with a reference always collided — and the seed
 * died on it partway through, on every fresh instance.
 *
 * Nothing caught it because no test ever translated an entry that carried a
 * `reference`. These do.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createEntryForAdmin, updateEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const { createTranslation } =
  await import("../../src/services/content/entry-translation.service.js");
const { createContentFieldDef } =
  await import("../../src/services/content/content-field-admin.service.js");

describe("shared unique fields across translations (#533)", () => {
  let app: FastifyInstance;
  let typeId: string;
  let adminId: string;

  /**
   * The type, its shared field, and the join — the field through the WRITER.
   *
   * 🔴 This helper used to `prisma.contentFieldDefinition.create` a row with
   * `config: { shared: true, unique: true }`, and #877 cited it as the proof
   * that a shared field could not be made any other way: the admin writer
   * accepted both keys, answered 201 and stored `config: null`. A fixture that
   * reaches past the writer cannot notice that, and this one did not for a
   * year. Now the same row that the rest of the file depends on is the writer's
   * own output, so the day it stops carrying the flags every test here fails.
   */
  async function makeType(key: string) {
    const type = await prisma.contentType.create({
      data: { key, name: "Product", kind: "COLLECTION", isRoutable: true },
    });
    const field = await createContentFieldDef(
      {
        key: "reference",
        label: "Reference code",
        type: "TEXT",
        config: { shared: true, unique: true },
      },
      INSTANCE,
    );
    await prisma.contentTypeField.create({ data: { contentTypeId: type.id, fieldId: field.id } });
    return type.id;
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    const admin = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminId = admin.id;
    typeId = await makeType("product");
  });

  describe("the claim is unique within an organisation, not across the instance (T33.5a AC4)", () => {
    async function organization(key: string) {
      return prisma.organization.create({ data: { key, name: key } });
    }

    it("two organisations may each use SKU-1; a second product inside either is refused", async () => {
      const [a, b] = [await organization("alpha"), await organization("beta")];

      // The same code, in two companies. Under #533's global key the second of
      // these was a 409 that NAMED the field and the value — so the constraint
      // told organisation B that somebody else held `SKU-1`.
      const inA = await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag A", slug: "bag-a", data: { reference: "SKU-1" } },
        adminId,
        rootAccess({ organizationId: a.id }),
      );
      const inB = await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag B", slug: "bag-b", data: { reference: "SKU-1" } },
        adminId,
        rootAccess({ organizationId: b.id }),
      );
      expect((inA.data as { reference?: string }).reference).toBe("SKU-1");
      expect((inB.data as { reference?: string }).reference).toBe("SKU-1");
      expect(await prisma.entryFieldClaim.count()).toBe(2);

      // And inside either one the rule still holds: a SECOND product with that
      // code is refused. The constraint did not weaken, it stopped reaching
      // across the boundary.
      await expect(
        createEntryForAdmin(
          {
            contentTypeId: typeId,
            title: "Other A",
            slug: "other-a",
            data: { reference: "SKU-1" },
          },
          adminId,
          rootAccess({ organizationId: a.id }),
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
      await expect(
        createEntryForAdmin(
          {
            contentTypeId: typeId,
            title: "Other B",
            slug: "other-b",
            data: { reference: "SKU-1" },
          },
          adminId,
          rootAccess({ organizationId: b.id }),
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it("each claim records the organisation that took it", async () => {
      const acme = await organization("acme");
      await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag", slug: "bag", data: { reference: "SKU-9" } },
        adminId,
        rootAccess({ organizationId: acme.id }),
      );
      const claim = await prisma.entryFieldClaim.findFirstOrThrow();
      expect(claim.organizationId).toBe(acme.id);
    });

    it("releasing a code in one organisation leaves the other's standing", async () => {
      const [a, b] = [await organization("alpha"), await organization("beta")];
      const inA = await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag A", slug: "bag-a", data: { reference: "SKU-1" } },
        adminId,
        rootAccess({ organizationId: a.id }),
      );
      await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag B", slug: "bag-b", data: { reference: "SKU-1" } },
        adminId,
        rootAccess({ organizationId: b.id }),
      );

      // Clear the code in A. B's claim must survive — a release scoped only by
      // translation group would have taken both.
      await updateEntryForAdmin(
        inA.id,
        { data: { reference: "" } },
        adminId,
        rootAccess({ organizationId: a.id }),
      );

      const remaining = await prisma.entryFieldClaim.findMany();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.organizationId).toBe(b.id);
    });

    it("defaults to root, so a caller that names no organisation behaves as before", async () => {
      await createEntryForAdmin(
        { contentTypeId: typeId, title: "Bag", slug: "bag", data: { reference: "SKU-7" } },
        adminId,
        rootAccess(),
      );
      const claim = await prisma.entryFieldClaim.findFirstOrThrow();
      expect(claim.organizationId).toBe(ROOT_ORGANIZATION_ID);
    });
  });

  it("a product carrying a reference can be translated — the bug", async () => {
    const en = await createEntryForAdmin(
      { contentTypeId: typeId, title: "Bag", slug: "bag", data: { reference: "SKU-1" } },
      adminId,
      rootAccess(),
    );

    const fa = await createTranslation(
      en.id,
      { locale: "fa", slug: "bag-fa" },
      adminId,
      rootAccess(),
    );

    expect(fa.locale).toBe("fa");
    // The sister is the same product, so it wears the same code.
    expect((fa.data as { reference?: string }).reference).toBe("SKU-1");
    // …and one claim covers both, because the claim belongs to the group.
    expect(await prisma.entryFieldClaim.count()).toBe(1);
  });

  it("a blank-mode translation still inherits the shared field", async () => {
    const en = await createEntryForAdmin(
      { contentTypeId: typeId, title: "Bag", slug: "bag", data: { reference: "SKU-2" } },
      adminId,
      rootAccess(),
    );
    // `mode: "blank"` starts empty — except for fields that belong to the
    // product rather than to the language.
    const fa = await createTranslation(
      en.id,
      { locale: "fa", slug: "bag-fa", mode: "blank" },
      adminId,
      rootAccess(),
    );
    expect((fa.data as { reference?: string }).reference).toBe("SKU-2");
  });

  it("two DIFFERENT products still cannot share a code — the guarantee", async () => {
    await createEntryForAdmin(
      { contentTypeId: typeId, title: "A", slug: "a", data: { reference: "SKU-9" } },
      adminId,
      rootAccess(),
    );
    await expect(
      createEntryForAdmin(
        { contentTypeId: typeId, title: "B", slug: "b", data: { reference: "SKU-9" } },
        adminId,
        rootAccess(),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("editing the code on ANY sister changes it for the product", async () => {
    const en = await createEntryForAdmin(
      { contentTypeId: typeId, title: "Bag", slug: "bag", data: { reference: "SKU-3" } },
      adminId,
      rootAccess(),
    );
    const fa = await createTranslation(
      en.id,
      { locale: "fa", slug: "bag-fa" },
      adminId,
      rootAccess(),
    );

    // Edit the PERSIAN row: there is no such thing as the Persian code.
    await updateEntryForAdmin(fa.id, { data: { reference: "SKU-3-NEW" } }, adminId, rootAccess());

    const rows = await prisma.entry.findMany({
      where: { translationGroupId: en.translationGroupId },
      orderBy: { locale: "asc" },
    });
    expect(rows.map((r) => (r.data as { reference?: string }).reference)).toEqual([
      "SKU-3-NEW",
      "SKU-3-NEW",
    ]);

    // The old code is released and free for another product; the new one is held.
    const claims = await prisma.entryFieldClaim.findMany();
    expect(claims.map((c) => c.value)).toEqual(["SKU-3-NEW"]);
  });

  it("a released code becomes available to another product", async () => {
    const first = await createEntryForAdmin(
      { contentTypeId: typeId, title: "A", slug: "a", data: { reference: "SKU-4" } },
      adminId,
      rootAccess(),
    );
    await updateEntryForAdmin(
      first.id,
      { data: { reference: "SKU-4-MOVED" } },
      adminId,
      rootAccess(),
    );

    const second = await createEntryForAdmin(
      { contentTypeId: typeId, title: "B", slug: "b", data: { reference: "SKU-4" } },
      adminId,
      rootAccess(),
    );
    expect((second.data as { reference?: string }).reference).toBe("SKU-4");
  });

  it("a failed save does not free the code the product still wears", async () => {
    const a = await createEntryForAdmin(
      { contentTypeId: typeId, title: "A", slug: "a", data: { reference: "SKU-5" } },
      adminId,
      rootAccess(),
    );
    await createEntryForAdmin(
      { contentTypeId: typeId, title: "B", slug: "b", data: { reference: "SKU-6" } },
      adminId,
      rootAccess(),
    );

    // A wants B's code: refused, and A keeps its own.
    await expect(
      updateEntryForAdmin(a.id, { data: { reference: "SKU-6" } }, adminId, rootAccess()),
    ).rejects.toMatchObject({ statusCode: 409 });

    const still = await prisma.entry.findUniqueOrThrow({ where: { id: a.id } });
    expect((still.data as { reference?: string }).reference).toBe("SKU-5");
    expect(
      // Read by the T33.5a key: a claim is unique within an ORGANISATION now,
      // not across the instance. This line asserts on the table's shape, not on
      // the rule — the behaviour every other test in this file checks is
      // unchanged for a single-tenant install.
      await prisma.entryFieldClaim.findUnique({
        where: {
          organizationId_fieldKey_value: {
            organizationId: ROOT_ORGANIZATION_ID,
            fieldKey: "reference",
            value: "SKU-5",
          },
        },
      }),
    ).not.toBeNull();
  });

  it("a field that is not declared shared is untouched by any of this", async () => {
    const otherType = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    const field = await createContentFieldDef(
      {
        key: "subtitle",
        label: "Subtitle",
        type: "TEXT",
      },
      INSTANCE,
    );
    await prisma.contentTypeField.create({
      data: { contentTypeId: otherType.id, fieldId: field.id },
    });

    const en = await createEntryForAdmin(
      { contentTypeId: otherType.id, title: "Post", slug: "post", data: { subtitle: "Hello" } },
      adminId,
      rootAccess(),
    );
    const fa = await createTranslation(
      en.id,
      { locale: "fa", slug: "post-fa" },
      adminId,
      rootAccess(),
    );
    // A normal field is per-language: editing the sister leaves the source alone.
    await updateEntryForAdmin(fa.id, { data: { subtitle: "سلام" } }, adminId, rootAccess());

    const source = await prisma.entry.findUniqueOrThrow({ where: { id: en.id } });
    expect((source.data as { subtitle?: string }).subtitle).toBe("Hello");
    expect(await prisma.entryFieldClaim.count()).toBe(0);
  });
});
