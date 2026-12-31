import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { shippedSettings } from "../helpers/shipped-settings.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import {
  DEFAULT_DOCUMENT_MAX_BYTES,
  DEFAULT_DOCUMENT_MIME,
} from "../../src/services/settings/media-settings.js";
import {
  DEFAULT_KIND_MAX_BYTES,
  DEFAULT_RENDITION_SET,
  POLICY_KEY,
  systemPolicies,
} from "../../src/services/media/policy-defaults.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * The seeded policies (M36 T36.1a).
 *
 * The migration that created them derived the `default` policy from the limits
 * an existing instance held, so an upgrade kept a raised limit (AC7). That was
 * a transformation of settings a fresh install never has, and its cases went
 * with it at the squash (M73 T73.6, D73.6). The seed's own derivation, from
 * the code defaults, is AC1 below.
 */

describe("seeded upload policies (T36.1a)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("AC1: the seeded `default` policy carries the document limits, not literals", async () => {
    const policy = await prisma.uploadPolicy.findUnique({ where: { key: POLICY_KEY.Default } });
    expect(policy).not.toBeNull();
    // Asserted against the exported constants the setting itself defaulted to,
    // never a number typed here — the point of the AC is that the seed is
    // derived from what the instance had.
    expect(policy!.maxBytes).toBe(DEFAULT_DOCUMENT_MAX_BYTES);
    expect(policy!.allowedMimeTypes).toEqual(expect.arrayContaining([...DEFAULT_DOCUMENT_MIME]));
  });

  it("AC1: the three system policies match the declaration the seed also uses", async () => {
    const rows = await prisma.uploadPolicy.findMany({ orderBy: { key: "asc" } });
    const declared = systemPolicies().sort((a, b) => a.key.localeCompare(b.key));
    expect(rows.map((r) => r.key)).toEqual(declared.map((d) => d.key));
    for (const [index, row] of rows.entries()) {
      const spec = declared[index]!;
      expect(
        {
          maxBytes: row.maxBytes,
          allowedMimeTypes: row.allowedMimeTypes,
          allowedKinds: row.allowedKinds,
          isPrivate: row.isPrivate,
          kindMaxBytes: row.kindMaxBytes,
          renditionSet: row.renditionSet,
        },
        `the migrated "${spec.key}" policy disagrees with the seed declaration`,
      ).toEqual({
        maxBytes: spec.maxBytes,
        allowedMimeTypes: spec.allowedMimeTypes,
        allowedKinds: spec.allowedKinds,
        isPrivate: spec.isPrivate,
        kindMaxBytes: spec.kindMaxBytes,
        renditionSet: spec.renditionSet,
      });
      expect(row.isSystem).toBe(true);
    }
  });

  it("reproduces today's three different byte ceilings on one endpoint", () => {
    // The upgrade guarantee in one assertion: an image, a video and a document
    // uploaded to the media library are capped at three different numbers, and
    // a policy that could only express one of them could not replace it.
    expect(DEFAULT_KIND_MAX_BYTES.IMAGE).toBe(15 * 1024 * 1024);
    expect(DEFAULT_KIND_MAX_BYTES.VIDEO).toBe(200 * 1024 * 1024);
    expect(systemPolicies()[0]!.maxBytes).toBe(DEFAULT_DOCUMENT_MAX_BYTES);
  });

  it("localises a policy's copy through the shared store, not a column of its own", async () => {
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { key: POLICY_KEY.Default },
    });
    // A translatable type like every other small model's copy (M28): the kernel's
    // `uploadPolicy`, contributed to `translatables` since M76 T76.2.
    // A `titles` column here would be a fifth i18n mechanism inside a milestone
    // whose argument is that four of anything is three too many.
    expect(Object.keys(policy)).not.toContain("titles");
  });

  it("T36.4a AC3: the default rendition set is the pipeline's current variant set", () => {
    expect(Object.keys(DEFAULT_RENDITION_SET).sort()).toEqual([
      "card",
      "full",
      "large",
      "medium",
      "small",
      "thumb",
      "webp",
    ]);
    // A private picture is seen by an operator alone, in a list and a preview.
    const form = systemPolicies().find((policy) => policy.key === POLICY_KEY.FormFile)!;
    expect(Object.keys(form.renditionSet).sort()).toEqual(["card", "full", "thumb", "webp"]);
  });

  describe("AC8 — the settings the policy replaces are gone", () => {
    it("leaves neither key behind, and the seed no longer registers them", async () => {
      const rows = await prisma.setting.findMany({
        where: { key: { in: ["media_document_max_bytes", "media_document_allowed_mime"] } },
      });
      expect(rows).toHaveLength(0);

      // Every setting an install writes, from the reference data (M71 T71.11;
      // the seed's source until then).
      const shipped = (await shippedSettings()).map((setting) => setting.key);
      expect(shipped.length).toBeGreaterThan(50);
      expect(shipped).not.toContain("media_document_max_bytes");
      expect(shipped).not.toContain("media_document_allowed_mime");
    });
  });

  describe("AC2 — sizes are integer bytes, not float megabytes", () => {
    it("declares no floating-point size field on the model", () => {
      const schema = readSchemaSources();
      const model = schema.slice(
        schema.indexOf("model UploadPolicy {"),
        schema.indexOf("\n}", schema.indexOf("model UploadPolicy {")),
      );
      expect(model).toContain("minBytes Int");
      expect(model).toContain("maxBytes Int");
      expect(model, "a hard security limit expressed as a float is not assertable").not.toMatch(
        /\bFloat\b|\bDecimal\b/,
      );
    });
  });

  describe("AC5 — the key is unique", () => {
    it("refuses a second policy claiming a key that exists", async () => {
      await expect(
        prisma.uploadPolicy.create({
          data: { key: POLICY_KEY.Default, name: "Impostor", maxBytes: 10 },
        }),
      ).rejects.toMatchObject({ code: "P2002" });
    });
  });

  describe("AC4 — existing assets keep working", () => {
    it("records a policy on the backfilled rows and survives a policy going away", async () => {
      const policy = await prisma.uploadPolicy.findUniqueOrThrow({
        where: { key: POLICY_KEY.Default },
      });
      const asset = await prisma.asset.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          kind: "RAW",
          storageKey: "media/ac4.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "ac4.pdf",
          checksum: "ac4",
          uploadPolicyId: policy.id,
        },
      });

      // `SetNull`, not `Cascade`: an asset outliving the rule it was accepted
      // under is a gap in the record, not a reason to delete somebody's file.
      const temporary = await prisma.uploadPolicy.create({
        data: { key: "temporary", name: "Temporary", maxBytes: 10 },
      });
      await prisma.asset.update({
        where: { id: asset.id },
        data: { uploadPolicyId: temporary.id },
      });
      await prisma.uploadPolicy.delete({ where: { id: temporary.id } });

      const after = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(after.uploadPolicyId).toBeNull();
      expect(after.storageKey).toBe("media/ac4.pdf");
    });
  });
});
