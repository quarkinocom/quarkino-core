import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createContentFieldDef } from "../../src/services/content/content-field-admin.service.js";
import { createField as createFormField } from "../../src/services/form/form-admin.service.js";
import { normalizeUgcConfig } from "../../src/models/content/content-relations.config.js";
import {
  assertPolicyUnreferenced,
  assertUploadPolicyExists,
  FALLBACK_POLICY_KEY,
  loadPolicyForConfig,
  policyKeyFrom,
} from "../../src/services/media/policy-resolution.js";
import { POLICY_KEY } from "../../src/services/media/policy-defaults.js";
import { validateFieldConfig } from "../../src/services/content/config-validation.js";
import { AppError } from "../../src/utils/app-error.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/** The instance acting: only it creates a field definition (#1449). */
const INSTANCE = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/**
 * A policy is chosen once, on the field (M36 T36.1b).
 *
 * The property under test is that all three upload contexts — a content field,
 * a form FILE field and a UGC attachment context — name their policy the same
 * way, in the same shape, and are refused the same way when the name is wrong.
 * Three mechanisms meaning one thing is what this milestone exists to end.
 *
 * ## This file proves the DEFINITION half only (#821)
 *
 * Every assertion below is about writing and reading a policy key: an unknown
 * one refused, the documented fallback, a referenced policy undeletable, the
 * same shape in all three contexts. None of them reads the key back at upload
 * time — which is exactly why this file was green and detailed for the whole
 * period in which a form FILE field's policy was ignored by the public upload
 * route. A configuration mechanism can be fully tested on the write side and
 * completely inert on the read side.
 *
 * The ENFORCEMENT half lives in `test/endpoint/admin/form-fields.test.ts`,
 * under `POST /admin/form-fields/ — a FILE field's upload policy, end to end`:
 * S3/S4 are the discriminating pair (the same bytes, 422 against 201), S6 pins
 * which fallback the form path uses, S7 pins that a policy deleted underneath a
 * field is a refusal rather than a widening, and S8 pins that the public
 * descriptor never learned the key. Neither half substitutes for the other:
 * AC2's `policyKeyFrom(null)` below says what the MODULE's fallback is, and S6
 * there says which fallback the form CONTEXT asks for — they are different
 * keys, deliberately.
 */

/** The status and message key a refusal carries. */
async function refusal(fn: () => Promise<unknown>): Promise<{ status: number; key?: string }> {
  try {
    await fn();
    return { status: 0 };
  } catch (error) {
    if (error instanceof AppError) return { status: error.statusCode, key: error.messageKey };
    throw error;
  }
}

describe("upload policy selection (T36.1b)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("AC1 — a field naming an unknown policy is refused, and the key is named", () => {
    it("refuses a content IMAGE field naming a policy that does not exist", async () => {
      const result = await refusal(() =>
        createContentFieldDef(
          {
            key: "hero",
            label: "Hero",
            type: "IMAGE",
            config: { uploadPolicyKey: "no_such_policy" },
          },
          INSTANCE,
        ),
      );
      expect(result).toEqual({ status: 422, key: "upload_policy.unknown_key" });
    });

    it("refuses a form FILE field naming a policy that does not exist", async () => {
      const result = await refusal(() =>
        createFormField(
          {
            key: "passport",
            label: "Passport",
            type: "FILE",
            config: { uploadPolicyKey: "no_such_policy" },
          },
          INSTANCE,
        ),
      );
      expect(result).toEqual({ status: 422, key: "upload_policy.unknown_key" });
    });

    it("accepts a field naming a policy that does exist", async () => {
      const field = await createContentFieldDef(
        {
          key: "hero",
          label: "Hero",
          type: "IMAGE",
          config: { uploadPolicyKey: POLICY_KEY.FormFile },
        },
        INSTANCE,
      );
      expect(field.config).toMatchObject({ uploadPolicyKey: POLICY_KEY.FormFile });
    });

    it("refuses a key that is not a machine key before it ever reaches the database", () => {
      // Structural, and therefore pure: the shape is wrong whatever the
      // database holds, so it is caught by the validator rather than a query.
      expect(() => validateFieldConfig("IMAGE", { uploadPolicyKey: "Not A Key" })).toThrow();
    });
  });

  describe("AC2 — no policy named means the documented default", () => {
    it("falls back to `default` for an absent, empty or whitespace key", () => {
      expect(policyKeyFrom(null)).toBe(FALLBACK_POLICY_KEY);
      expect(policyKeyFrom({})).toBe(FALLBACK_POLICY_KEY);
      expect(policyKeyFrom({ uploadPolicyKey: "  " })).toBe(FALLBACK_POLICY_KEY);
      expect(FALLBACK_POLICY_KEY).toBe(POLICY_KEY.Default);
    });

    it("takes the fallback from the caller where a context's default is not `default` (#821)", () => {
      // The form upload path's "no policy named" has always been `form_file`,
      // not `default` — so the fallback is an argument. What must NOT vary is
      // the reading: a key that IS named still wins over whatever the caller
      // would have fallen back to, or "one mechanism" would have become "one
      // mechanism the caller can override".
      expect(policyKeyFrom(null, POLICY_KEY.FormFile)).toBe(POLICY_KEY.FormFile);
      expect(policyKeyFrom({}, POLICY_KEY.FormFile)).toBe(POLICY_KEY.FormFile);
      expect(policyKeyFrom({ uploadPolicyKey: "  " }, POLICY_KEY.FormFile)).toBe(
        POLICY_KEY.FormFile,
      );
      expect(policyKeyFrom({ uploadPolicyKey: "pdf_only" }, POLICY_KEY.FormFile)).toBe("pdf_only");
      expect(POLICY_KEY.FormFile).not.toBe(FALLBACK_POLICY_KEY);
    });

    it("loads the seeded `default` policy for an unconfigured field", async () => {
      const policy = await loadPolicyForConfig(null);
      expect(policy.key).toBe(POLICY_KEY.Default);
      // The fallback is what an unconfigured field already did: every context
      // read the same two global settings before this existed.
      expect(policy.allowedKinds).toContain("IMAGE");
      expect(policy.allowedKinds).toContain("RAW");
    });

    it("prefers a named policy over the fallback", async () => {
      const policy = await loadPolicyForConfig({ uploadPolicyKey: POLICY_KEY.UgcAttachment });
      expect(policy.key).toBe(POLICY_KEY.UgcAttachment);
      expect(policy.isPrivate).toBe(true);
    });
  });

  describe("AC3 — a referenced policy cannot be deleted", () => {
    it("refuses with a 409 naming every referencing field", async () => {
      const policy = await prisma.uploadPolicy.create({
        data: { key: "passports", name: "Passports", maxBytes: 1024 },
      });
      await createContentFieldDef(
        {
          key: "scan",
          label: "Scan",
          type: "IMAGE",
          config: { uploadPolicyKey: policy.key },
        },
        INSTANCE,
      );
      await createFormField(
        {
          key: "upload",
          label: "Upload",
          type: "FILE",
          config: { uploadPolicyKey: policy.key },
        },
        INSTANCE,
      );

      const result = await refusal(() => assertPolicyUnreferenced(policy.key));
      expect(result).toEqual({ status: 409, key: "upload_policy.in_use_by_fields" });
    });

    it("finds a UGC attachment context too, not only field definitions", async () => {
      const policy = await prisma.uploadPolicy.create({
        data: { key: "reviews", name: "Reviews", maxBytes: 1024 },
      });
      await prisma.contentType.create({
        data: {
          key: "article",
          name: "Article",
          kind: "COLLECTION",
          config: { ugc: { enabled: true, uploadPolicyKey: policy.key } },
        },
      });

      const result = await refusal(() => assertPolicyUnreferenced(policy.key));
      expect(result.status).toBe(409);
    });

    it("permits deleting a policy nothing names", async () => {
      const policy = await prisma.uploadPolicy.create({
        data: { key: "unused", name: "Unused", maxBytes: 1024 },
      });
      await expect(assertPolicyUnreferenced(policy.key)).resolves.toBeUndefined();
    });
  });

  describe("AC4 — a changed policy applies to subsequent uploads only", () => {
    it("leaves an already-accepted asset pointing at the policy it passed", async () => {
      const policy = await prisma.uploadPolicy.findUniqueOrThrow({
        where: { key: POLICY_KEY.Default },
      });
      const asset = await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: "media/ac4b.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "ac4b.pdf",
          checksum: "ac4b",
          uploadPolicyId: policy.id,
        },
      });

      // Tighten the policy well below the asset that is already stored.
      await prisma.uploadPolicy.update({ where: { id: policy.id }, data: { maxBytes: 1 } });

      const after = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(after.uploadPolicyId).toBe(policy.id);
      expect(after.sizeBytes).toBe(4);
    });
  });

  describe("AC5 — all three contexts name a policy the same way", () => {
    it("uses the identical `uploadPolicyKey` shape on each", async () => {
      const contentConfig = validateFieldConfig("ALBUM", { uploadPolicyKey: "default" });
      const formField = await createFormField(
        {
          key: "cv",
          label: "CV",
          type: "FILE",
          config: { uploadPolicyKey: "default" },
        },
        INSTANCE,
      );
      const ugc = normalizeUgcConfig({ enabled: true, uploadPolicyKey: "default" });

      expect(contentConfig).toMatchObject({ uploadPolicyKey: "default" });
      expect(formField.config).toMatchObject({ uploadPolicyKey: "default" });
      expect(ugc).toMatchObject({ uploadPolicyKey: "default" });

      // And the same reader answers all three, which is the point.
      for (const config of [contentConfig, formField.config, ugc]) {
        expect(policyKeyFrom(config)).toBe("default");
      }
    });

    it("refuses a non-machine key in the UGC context, as the other two do", () => {
      expect(() => normalizeUgcConfig({ enabled: true, uploadPolicyKey: "Not A Key" })).toThrow();
    });

    it("refuses a config on a form field type that takes none", async () => {
      const result = await refusal(() =>
        createFormField(
          {
            key: "note",
            label: "Note",
            type: "TEXT",
            config: { uploadPolicyKey: "default" },
          },
          INSTANCE,
        ),
      );
      // #833: a refusal the schema could not have made is the service half — 422, and it
      // names `config`, the property the unsupported settings were read from.
      expect(result).toEqual({ status: 422, key: "upload_policy.config_not_supported" });
    });
  });

  describe("the existence check itself", () => {
    it("passes over an absent key rather than inventing one", async () => {
      await expect(assertUploadPolicyExists(undefined)).resolves.toBeUndefined();
      await expect(assertUploadPolicyExists(null)).resolves.toBeUndefined();
      await expect(assertUploadPolicyExists("")).resolves.toBeUndefined();
    });
  });
});
