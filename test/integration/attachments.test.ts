import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  attach,
  detach,
  detachAll,
  listAll,
  listByGroup,
  sync,
  usagesOf,
} from "../../src/services/media/attachments/attachment.service.js";
import {
  assertDeclaredGroup,
  ownerTypeProblems,
  OWNER_TYPES,
} from "../../src/services/media/attachments/groups.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * One queryable place for a record's media (M36 T36.2a/T36.2b).
 *
 * The precedent this replaces has a bare `group` string with no constraint, and
 * #49 records what that cost in one sentence: the free-form names "made the
 * data unqueryable". So the group registry is the feature, and the negative
 * test for it is the first one here.
 */

const OWNER = { ownerType: "ugc_post", ownerId: "post_1" };

async function makeAsset(suffix: string) {
  return prisma.asset.create({
    data: {
      organizationId: "org_root",
      kind: "RAW",
      storageKey: `media/att-${suffix}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 4,
      originalName: `${suffix}.pdf`,
      checksum: `att-${suffix}`,
    },
  });
}

async function refusal(fn: () => Promise<unknown> | unknown): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
  }
}

describe("attachments (T36.2a)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("AC1 — the group names are a closed set per owner type", () => {
    it("refuses an undeclared group, which is the whole difference from the precedent", async () => {
      const asset = await makeAsset("undeclared");
      expect(await refusal(() => attach(OWNER, "attachments", { assetId: asset.id }))).toBe(
        "attachment.group_undeclared",
      );
      // …and nothing was written, so the table cannot acquire a name nobody
      // declared by way of a failed call.
      expect(await prisma.attachment.count()).toBe(0);
    });

    it("refuses an owner type nobody declared", async () => {
      const asset = await makeAsset("no-owner");
      expect(
        await refusal(() =>
          attach({ ownerType: "invoice", ownerId: "x" }, "scan", { assetId: asset.id }),
        ),
      ).toBe("attachment.owner_type_unknown");
    });

    it("accepts a declared one", async () => {
      const asset = await makeAsset("declared");
      const row = await attach(OWNER, "attachment", { assetId: asset.id });
      expect(row.group).toBe("attachment");
      expect(row.sortOrder).toBe(0);
    });

    it("will not let a caller widen a STATIC owner type's set by passing one in", () => {
      // A `permitted` list is how a dynamic owner type supplies its content
      // model's keys. Honouring it for a static type would be the free-form
      // column again, wearing a parameter.
      expect(() => assertDeclaredGroup("ugc_post", "anything", ["anything"])).toThrow();
    });
  });

  describe("AC5 — the registry fails at boot on a bad declaration", () => {
    it("names a duplicate group rather than silently keeping one", () => {
      const problems = ownerTypeProblems([
        { key: "thing", groups: ["cover", "cover"], reason: "test" },
      ]);
      expect(problems.join(" ")).toContain('duplicate group "cover"');
    });

    it("names a duplicate owner type", () => {
      const problems = ownerTypeProblems([
        { key: "thing", groups: ["cover"], reason: "test" },
        { key: "thing", groups: ["other"], reason: "test" },
      ]);
      expect(problems.join(" ")).toContain("duplicate owner type");
    });

    it("refuses a declaration with no groups that is not dynamic", () => {
      expect(ownerTypeProblems([{ key: "thing", groups: [], reason: "test" }]).join(" ")).toContain(
        "declares no groups",
      );
    });

    it("passes the declarations that actually ship", () => {
      expect(ownerTypeProblems(OWNER_TYPES)).toEqual([]);
    });
  });

  describe("AC2 — the order is stable across insert and removal", () => {
    it("keeps the author's order, and closes the gap when one is removed", async () => {
      const assets = await Promise.all([makeAsset("o1"), makeAsset("o2"), makeAsset("o3")]);
      await sync(
        OWNER,
        "attachment",
        assets.map((a) => ({ assetId: a.id })),
      );
      expect((await listByGroup(OWNER, "attachment")).map((r) => r.assetId)).toEqual(
        assets.map((a) => a.id),
      );

      // Removing the middle one and re-syncing renumbers from zero — a gallery
      // with a hole at position 1 is not what the JSON it mirrors says.
      await sync(OWNER, "attachment", [{ assetId: assets[0]!.id }, { assetId: assets[2]!.id }]);
      const after = await listByGroup(OWNER, "attachment");
      expect(after.map((r) => [r.assetId, r.sortOrder])).toEqual([
        [assets[0]!.id, 0],
        [assets[2]!.id, 1],
      ]);
    });

    it("appends after what is already there", async () => {
      const [a, b] = await Promise.all([makeAsset("a1"), makeAsset("a2")]);
      await attach(OWNER, "attachment", { assetId: a!.id });
      const second = await attach(OWNER, "attachment", { assetId: b!.id });
      expect(second.sortOrder).toBe(1);
    });
  });

  describe("AC3 — a record's media is a single indexed lookup", () => {
    it("uses the index rather than scanning the table, asserted by the query plan", async () => {
      // Postgres will happily seq-scan a tiny table whatever indexes exist, so
      // the planner is asked with sequential scans disabled: the question is
      // whether an index CAN answer this query, not what it prefers today.
      //
      // Both statements share ONE transaction, and that is what makes the SET
      // hold. `SET LOCAL` is scoped to the surrounding transaction, and a lone
      // `$executeRawUnsafe` is its own implicit one — so issued separately it
      // is discarded before the EXPLAIN ever runs, and this test then asserts
      // whatever the planner happened to prefer on a table whose size varies
      // with what else the suite left behind. It passed that way for months and
      // failed on 2026-09-06 in a full run while passing alone, which is the
      // only shape this defect has. Probed the same day: `SHOW enable_seqscan`
      // answers `on` in a following call and `off` inside the transaction.
      const plan = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        return tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
          `EXPLAIN SELECT * FROM "attachments"
             WHERE "owner_type" = 'entry' AND "owner_id" = 'e1' AND "group" = 'cover'
             ORDER BY "sort_order"`,
        );
      });
      const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toContain("attachments_owner_type_owner_id_group_sort_order_idx");
      // …and the order comes out of the index, so there is no sort step.
      expect(text).not.toContain("Sort");
    });
  });

  describe("AC4 — one asset plays one role once for one owner", () => {
    it("refuses the duplicate rather than storing two orders for one fact", async () => {
      const asset = await makeAsset("dupe");
      await attach(OWNER, "attachment", { assetId: asset.id });
      expect(await refusal(() => attach(OWNER, "attachment", { assetId: asset.id }))).toBe(
        "attachment.duplicate",
      );
    });

    it("de-duplicates a sync rather than refusing it — the mirror follows its source", async () => {
      const asset = await makeAsset("dupe-sync");
      await sync(OWNER, "attachment", [{ assetId: asset.id }, { assetId: asset.id }]);
      expect(await listByGroup(OWNER, "attachment")).toHaveLength(1);
    });
  });

  describe("sync is atomic (T36.2b AC2)", () => {
    it("leaves the previous group intact when the replacement cannot be written", async () => {
      const good = await makeAsset("atomic-good");
      await sync(OWNER, "attachment", [{ assetId: good.id }]);

      // An asset id that does not exist violates the foreign key, so the insert
      // half of the transaction fails after the delete half has run.
      const failed = await refusal(() =>
        sync(OWNER, "attachment", [{ assetId: "asset_does_not_exist" }]),
      );
      expect(failed).toBeDefined();

      // The previous group survived: the delete rolled back with the insert.
      expect((await listByGroup(OWNER, "attachment")).map((r) => r.assetId)).toEqual([good.id]);
    });
  });

  describe("detach and usages", () => {
    it("removes one, and detachAll removes the record's whole set", async () => {
      const [a, b] = await Promise.all([makeAsset("d1"), makeAsset("d2")]);
      await sync(OWNER, "attachment", [{ assetId: a!.id }, { assetId: b!.id }]);

      await detach(OWNER, "attachment", a!.id);
      expect(await listByGroup(OWNER, "attachment")).toHaveLength(1);

      await detachAll(OWNER);
      expect(await listAll(OWNER)).toHaveLength(0);
    });

    it("names every owner an asset is attached to", async () => {
      const asset = await makeAsset("used");
      await attach(OWNER, "attachment", { assetId: asset.id });
      await attach({ ownerType: "term", ownerId: "term_1" }, "image", { assetId: asset.id });

      const usages = await usagesOf(asset.id);
      expect(usages).toHaveLength(2);
      expect(usages.map((u) => `${u.ownerType}.${u.group}`).sort()).toEqual([
        "term.image",
        "ugc_post.attachment",
      ]);
    });

    it("goes when the asset does — an attachment is a link, not a document", async () => {
      const asset = await makeAsset("cascade");
      await attach(OWNER, "attachment", { assetId: asset.id });
      await prisma.asset.delete({ where: { id: asset.id } });
      expect(await prisma.attachment.count({ where: { assetId: asset.id } })).toBe(0);
    });
  });

  describe("metadata travels with the attachment", () => {
    it("keeps what the item field-set hung off the reference (M35 T35.2b)", async () => {
      const asset = await makeAsset("meta");
      await sync(OWNER, "attachment", [
        { assetId: asset.id, metadata: { caption: "The atrium", photographer: "Ada" } },
      ]);
      const [row] = await listByGroup(OWNER, "attachment");
      expect(row!.metadata).toEqual({ caption: "The atrium", photographer: "Ada" });
    });
  });
});
