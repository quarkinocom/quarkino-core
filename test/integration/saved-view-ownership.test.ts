import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { eraseUserData } from "../../src/services/privacy/erasure.service.js";
import { visibleToAdmin } from "../../src/repositories/admin/saved-view.repository.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A shared saved view outlives the person who happened to create it (#689).
 *
 * `SavedViewScope` exists so a view can be PRIVATE, ROLE or ALL — deliberately
 * NOT one person's — and the foreign key said it was one person's and cascaded.
 * Two decisions that were each right alone, disagreeing about the same row: a
 * view an operator shared with the whole team disappeared the moment their
 * account went, with nothing warning and nothing failing.
 *
 * ## Why both halves are asserted
 *
 * A fix that spared every view would be as wrong as the cascade in the other
 * direction: a PRIVATE view IS one person's, may encode filters about them, and
 * must go with their data. So the test is a pair — the shared one survives, the
 * private one does not — and neither assertion alone distinguishes the fix from
 * doing nothing at all.
 */
describe("a shared saved view outlives its author (#689)", () => {
  beforeEach(resetDatabase);

  const uid = () => Math.random().toString(36).slice(2, 10);

  async function operatorWithViews() {
    const owner = await prisma.user.create({
      data: { email: `op-${uid()}@x.com`, role: "ADMIN" },
    });
    const make = (scope: "PRIVATE" | "ROLE" | "ALL") =>
      prisma.savedView.create({
        data: {
          ownerId: owner.id,
          resource: "orders",
          name: `${scope} ${uid()}`,
          query: { status: "PAID" },
          scope,
        },
      });
    return {
      owner,
      privateView: await make("PRIVATE"),
      roleView: await make("ROLE"),
      allView: await make("ALL"),
    };
  }

  it("🔴 erasure takes the PRIVATE view and leaves the shared ones", async () => {
    const { owner, privateView, roleView, allView } = await operatorWithViews();

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: owner.id, email: owner.email, verifiedEmail: owner.email }),
    );

    expect(
      await prisma.savedView.findUnique({ where: { id: privateView.id } }),
      "a private view survived its owner's erasure",
    ).toBeNull();

    // The two that were never theirs. They keep their query and their scope and
    // lose only the author, which is what a null owner means.
    for (const shared of [roleView, allView]) {
      const row = await prisma.savedView.findUniqueOrThrow({ where: { id: shared.id } });
      expect(row.ownerId, "a colleague's shared view went with somebody else's erasure").toBeNull();
      expect(row.query).toEqual({ status: "PAID" });
    }
  });

  it("the map says so, rather than the code happening to do it", async () => {
    // The narrowing is declared next to the disposition it narrows, with the
    // argument for it, so the behaviour above is a recorded decision rather
    // than a coincidence of the erasure's implementation.
    const entry = personalData().SavedView;
    expect(entry?.holds).toBe("personal");
    expect(entry?.holds === "personal" && entry.erase).toBe("delete");
    expect(entry?.holds === "personal" && entry.eraseOnly?.where).toEqual({ scope: "PRIVATE" });
    expect(
      (entry?.holds === "personal" && entry.eraseOnly?.because.length) || 0,
      "a narrowing without an argument is indistinguishable from an oversight",
    ).toBeGreaterThan(120);
  });

  it("an orphaned ROLE view stays visible instead of becoming unreachable", async () => {
    // A ROLE view's audience is DEFINED by its owner — "people who hold a role I
    // hold" — so it is the one scope that cannot survive its author unchanged.
    // Without this it would exist and match nobody: not deleted, not readable,
    // not cleanable, which is worse than the cascade it replaced.
    const { owner, roleView } = await operatorWithViews();
    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: owner.id, email: owner.email, verifiedEmail: owner.email }),
    );

    const stranger = await prisma.user.create({
      data: { email: `s-${uid()}@x.com`, role: "ADMIN" },
    });
    const visible = await prisma.savedView.findMany({
      where: { resource: "orders", OR: visibleToAdmin(stranger.id, []) },
      select: { id: true },
    });

    expect(visible.map((v) => v.id)).toContain(roleView.id);
  });

  it("a PRIVATE view is never visible to anybody else, orphaned or not", async () => {
    // The other side of the branch above: resolving an orphan upward must not
    // become a way for a private view to be read by somebody else. It cannot be
    // — erasure deletes those — and this asserts the visibility rule directly so
    // the claim does not rest on the erasure alone.
    const { owner, privateView } = await operatorWithViews();
    const stranger = await prisma.user.create({
      data: { email: `s-${uid()}@x.com`, role: "ADMIN" },
    });

    const beforeErasure = await prisma.savedView.findMany({
      where: { resource: "orders", OR: visibleToAdmin(stranger.id, []) },
      select: { id: true },
    });
    expect(beforeErasure.map((v) => v.id)).not.toContain(privateView.id);

    // And its owner does see it, or the assertion above would pass for a query
    // that returns nothing at all.
    const own = await prisma.savedView.findMany({
      where: { resource: "orders", OR: visibleToAdmin(owner.id, []) },
      select: { id: true },
    });
    expect(own.map((v) => v.id)).toContain(privateView.id);
  });
});
