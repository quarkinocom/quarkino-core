import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  attach,
  listByGroup,
  sync,
} from "../../src/services/media/attachments/attachment.service.js";
import { validateAttachmentMetadata } from "../../src/services/media/attachments/metadata.js";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * An attachment's metadata is a field set, checked by the engine that checks a
 * content item's fields (M60 T60.10, #211).
 *
 * The structural half — that there is no second validator — is in
 * `test/unit/attachment-metadata.test.ts`. This is the behaviour.
 */

const ITEM = { ownerType: "inventory_item", ownerId: "unit_1" };
const CASE = { ownerType: "case", ownerId: "case_1" };

const MEMBERS = [
  { key: "issuer", label: "Issued by", type: "text" },
  { key: "reference", label: "Reference", type: "text" },
  { key: "issued_on", label: "Issued on", type: "date" },
];

async function seedSet(members: unknown[] = MEMBERS) {
  await prisma.fieldSet.upsert({
    where: { key: "certificate_details" },
    update: { members: members as never },
    create: {
      key: "certificate_details",
      name: "Certificate details",
      members: members as never,
    },
  });
}

async function makeAsset(suffix: string) {
  return prisma.asset.create({
    data: {
      organizationId: "org_root",
      kind: "RAW",
      storageKey: `media/meta-${suffix}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 4,
      originalName: `${suffix}.pdf`,
      checksum: `meta-${suffix}`,
    },
  });
}

async function refusal(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
  }
}

describe("attachment metadata as a field set (T60.10)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSet();
  });

  it("stores what the bound set declares (AC 1)", async () => {
    const asset = await makeAsset("ok");
    const row = await attach(ITEM, "certificate", {
      assetId: asset.id,
      metadata: { issuer: "Atelier Roma", reference: "AR-2211" },
    });
    expect(row.metadata).toEqual({ issuer: "Atelier Roma", reference: "AR-2211" });
  });

  it("refuses a violation with the REGISTRY's own message, not a bespoke one (AC 1)", async () => {
    const asset = await makeAsset("bad");
    // `issued_on` is a date. The engine's own answer to a non-date must be what
    // comes back — a message invented here would be the second validator the
    // whole task exists to prevent, wearing a different hat.
    const engine = validateFieldValue(
      { key: "issued_on", label: "Issued on", type: "date" },
      "not-a-date",
    );
    expect(engine.ok).toBe(false);

    const thrown = await refusal(() =>
      attach(ITEM, "certificate", { assetId: asset.id, metadata: { issued_on: "not-a-date" } }),
    );
    expect(thrown).toBe("attachment.metadata_invalid");

    const details = await attach(ITEM, "certificate", {
      assetId: asset.id,
      metadata: { issuer: "x" },
    }).catch(() => null);
    expect(details).not.toBeNull();
  });

  it("names the failing member, with the engine's key (AC 1)", async () => {
    let captured: Record<string, string> | undefined;
    try {
      await validateAttachmentMetadata("inventory_item", "certificate", { issued_on: "nope" });
    } catch (error) {
      captured = (error as AppError & { fields?: Record<string, string> }).fields;
    }
    const engine = validateFieldValue(
      { key: "issued_on", label: "Issued on", type: "date" },
      "nope",
    );
    expect(engine.ok).toBe(false);
    expect(captured?.issued_on).toBe(engine.ok ? undefined : engine.messageKey);
  });

  it("a group with no bound set behaves exactly as it did yesterday (AC 2)", async () => {
    const asset = await makeAsset("case");
    // `case.document` binds nothing, so its values travel unchanged — the
    // pass-through `attachments.test.ts` and `attachment-mirror.test.ts` have
    // asserted since M36 T36.2b. "Nothing changes" is the operative half of
    // AC 2, and the stricter reading was written first and rejected because it
    // broke exactly those two.
    const row = await attach(CASE, "document", {
      assetId: asset.id,
      metadata: { photographer: "Ada" },
    });
    expect(row.metadata).toEqual({ photographer: "Ada" });

    const bare = await attach(CASE, "document", { assetId: (await makeAsset("case2")).id });
    expect(bare.metadata).toEqual({});
  });

  it("refuses when the bound set is missing or retired", async () => {
    await prisma.fieldSet.update({
      where: { key: "certificate_details" },
      data: { isActive: false },
    });
    const asset = await makeAsset("retired");
    // A binding whose set is gone accepts nothing rather than everything: the
    // permissive reading is the declared-but-unenforced shape the boot guard
    // refuses one level up.
    expect(
      await refusal(() => attach(ITEM, "certificate", { assetId: asset.id, metadata: {} })),
    ).toBe("attachment.field_set_missing");
  });

  it("an existing attachment stays valid, because a bound set asks for nothing (AC 5)", async () => {
    // The migration question, and the answer is that there is no migration:
    // `metadata` already existed and already defaulted to `{}`. What has to
    // hold is that a row written before the binding still validates — which is
    // true exactly while the set's members are optional, and false the moment
    // one is required. Asserted, because it is a real constraint on what may be
    // bound to a group that already has rows.
    const asset = await makeAsset("legacy");
    const row = await attach(ITEM, "certificate", { assetId: asset.id });
    expect(row.metadata).toEqual({});

    await prisma.fieldSet.update({
      where: { key: "certificate_details" },
      data: { members: [{ ...MEMBERS[0], required: true }] as never },
    });
    const later = await makeAsset("after");
    expect(await refusal(() => attach(ITEM, "certificate", { assetId: later.id }))).toBe(
      "attachment.metadata_invalid",
    );
  });

  it("validates every item of a sync before writing any of them", async () => {
    const good = await makeAsset("s1");
    const bad = await makeAsset("s2");
    const thrown = await refusal(() =>
      sync(ITEM, "certificate", [
        { assetId: good.id, metadata: { issuer: "Fine" } },
        { assetId: bad.id, metadata: { issued_on: "rubbish" } },
      ]),
    );
    expect(thrown).toBe("attachment.metadata_invalid");
    // A `sync` REPLACES a group. A second item that fails must not leave the
    // first written and the group half-replaced.
    expect(await listByGroup(ITEM, "certificate")).toHaveLength(0);
  });

  it("a member's condition is honoured, by the engine and not by this module", async () => {
    await seedSet([
      { key: "issuer", label: "Issued by", type: "text" },
      {
        key: "reference",
        label: "Reference",
        type: "text",
        required: true,
        visibleWhen: { field: "issuer", equals: "atelier" },
      },
    ]);
    // Hidden, so its `required` does not apply — the rule that lives in
    // `validateFieldValue` and is reached here for free.
    const asset = await makeAsset("cond");
    const row = await attach(ITEM, "certificate", {
      assetId: asset.id,
      metadata: { issuer: "somebody else" },
    });
    expect(row.metadata).toEqual({ issuer: "somebody else" });

    // Shown, so it is required.
    const other = await makeAsset("cond2");
    expect(
      await refusal(() =>
        attach(ITEM, "certificate", { assetId: other.id, metadata: { issuer: "atelier" } }),
      ),
    ).toBe("attachment.metadata_invalid");
  });
});
