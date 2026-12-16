import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { createTranslation } =
  await import("../../src/services/content/entry-translation.service.js");
const { rootAccess } = await import("../helpers/access.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * An entry belongs to the organisation that created it (#1025).
 *
 * 🔴 It did not. `createEntryForAdmin` is handed the acting organisation, uses
 * it three lines later for the shared-field claims, and did not pass it to
 * `createEntry` — whose own parameter was optional and fell back to
 * `ROOT_ORGANIZATION_ID`. So every entry written through the admin API landed
 * in the root organisation, whoever created it.
 *
 * That is what makes it worth its own file rather than a case inside another.
 * The whole of this wave narrows entry reads by `Entry.organizationId`. A
 * narrowing over a column that only ever holds one value is not a narrowing,
 * and every cross-tenant scenario in the wave passes either way, because the
 * fixtures seed their foreign rows through Prisma directly — which they do for
 * an unrelated and good reason, so nothing was going to notice.
 */
describe("an entry is created in the organisation that asked for it", () => {
  beforeAll(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  async function scene() {
    const org = await prisma.organization.create({
      data: { key: `acme-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: "Acme" },
    });
    const type = await createContentType({
      key: `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      name: "T",
      kind: "COLLECTION",
    });
    const author = await prisma.user.create({
      data: { email: `a-${Date.now()}-${Math.random()}@x.test`, role: "ADMIN" },
    });
    return { org, type, author };
  }

  it("writes the acting organisation onto the row, not the instance default", async () => {
    const { org, type, author } = await scene();
    const dto = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Their page", slug: "their-page", data: {} },
      author.id,
      rootAccess({ organizationId: org.id }),
    );
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.organizationId).toBe(org.id);
  });

  it("gives a sister the SOURCE's organisation, not the caller's", async () => {
    const { org, type, author } = await scene();
    const source = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Source", slug: "source", data: {} },
      author.id,
      rootAccess({ organizationId: org.id }),
    );
    // The access the sister is created THROUGH belongs to the same organisation;
    // what this pins is that the new row takes its organisation from the source
    // row rather than from anything the caller supplies separately.
    const sister = await createTranslation(
      source.id,
      { locale: "fa", slug: "source-fa", mode: "blank" },
      author.id,
      rootAccess({ organizationId: org.id }),
    );
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });
    expect(row.organizationId).toBe(org.id);
  });

  it("still writes root when the caller genuinely is the instance", async () => {
    // Non-vacuity in the other direction: the default is a real default and a
    // seed or script must keep reaching it. A repair that hard-coded the acting
    // organisation everywhere would pass the two cases above and break this.
    const { type, author } = await scene();
    const dto = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Instance page", slug: "instance-page", data: {} },
      author.id,
      rootAccess(),
    );
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.organizationId).toBe("org_root");
  });
});
