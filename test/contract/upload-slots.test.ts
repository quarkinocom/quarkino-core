import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { KERNEL_DOMAIN } from "../../src/modules/kernel/domain.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  ASSET_INTENT_KIND,
  KERNEL_ASSET_INTENTS,
  assetIntent,
  assetReferenceRefusal,
  declaredAssetIntents,
  defineAssetIntent,
  formFieldIntent,
  type AssetIntentDefinition,
  type DeclaredAssetIntentKey,
} from "../../src/services/media/asset-intent.js";
import {
  KERNEL_UPLOAD_POLICIES,
  declaredUploadPolicies,
  declaredUploadPolicy,
  defineUploadPolicy,
  type UploadPolicyDeclaration,
  type UploadPolicyDefinition,
} from "../../src/services/media/define.js";
import { acceptUpload } from "../../src/services/media/media.service.js";
import { POLICY_KEY, systemPolicies } from "../../src/services/media/policy-defaults.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { sampleAssetIntent, sampleUploadPolicy } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The `uploadPolicies` and `assetIntents` slots' contract (M81 T81.19).
 *
 * The rules a file is accepted under and what an upload is for were kernel
 * constants, so a module could not take a person's file for a record of its
 * own. A unit declares both; the kernel contributes its six policies and its
 * four intents. The probe below is a module made here that takes a PDF for a
 * record of its own, so what is asserted is what the media engine does with a
 * policy and an intent it has never seen: the row it is judged by, the type it
 * refuses, and the record it stays bound to.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const probe = (contributes: Contributions, id = "probe_files") =>
  defineModule({
    id,
    label: "Probe files",
    description: "Declares an upload policy and an intent, to be composed or refused.",
    dependsOn: [],
    contributes,
  });
const refusal = (...modules: ModuleDefinition[]): string | null => {
  try {
    compose(...modules);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

const policyOf = (
  key: string,
  changes: Partial<UploadPolicyDeclaration> = {},
): UploadPolicyDeclaration => ({
  key,
  name: "Probe certificate",
  description: "A PDF attached to one of the probe's records.",
  maxFiles: 2,
  minBytes: 1,
  maxBytes: 64 * 1024,
  allowedMimeTypes: ["application/pdf"],
  allowedKinds: ["RAW"],
  isPrivate: true,
  ...changes,
});
const intentOf = (key: string): AssetIntentDefinition => ({
  key: key as DeclaredAssetIntentKey,
  description: "A file for one of the probe's records: the record's id.",
});

const CERTIFICATE = defineUploadPolicy(policyOf("probe_files_certificate"));
const FOR_RECORD = defineAssetIntent({
  key: "probe_files_record",
  description: "A certificate for one of the probe's records: the record's id.",
});
const probeModule = probe({ uploadPolicies: [CERTIFICATE], assetIntents: [FOR_RECORD] });

describe("what a definition is held to", () => {
  it("accepts a policy, fills the limits it left out, and returns it frozen", () => {
    expect(CERTIFICATE).toMatchObject({
      key: "probe_files_certificate",
      minFiles: 0,
      maxFiles: 2,
      minBytes: 1,
      kindMaxBytes: {},
      allowedExtensions: [],
      renditionSet: {},
      isPrivate: true,
    });
    expect(Object.isFrozen(CERTIFICATE)).toBe(true);
    expect(Object.isFrozen(FOR_RECORD)).toBe(true);
  });

  it("refuses a policy that does not say whether it is private", () => {
    expect(() =>
      defineUploadPolicy(policyOf("probe_x", { isPrivate: undefined as never })),
    ).toThrow(/`isPrivate` is said, never defaulted/);
  });

  it("refuses a policy that allows no type or no kind: a policy is an allow-list", () => {
    expect(() => defineUploadPolicy(policyOf("probe_x", { allowedMimeTypes: [] }))).toThrow(
      /`allowedMimeTypes` names at least one/,
    );
    expect(() => defineUploadPolicy(policyOf("probe_x", { allowedKinds: [] }))).toThrow(
      /`allowedKinds` names at least one/,
    );
  });

  it("refuses what an operator could not save either: a key, a kind, a type, a size range", () => {
    for (const changes of [
      { key: "Probe-X" },
      { allowedKinds: ["PAPER"] },
      { allowedMimeTypes: ["application/pdf; charset=utf-8"] },
      { minBytes: 10, maxBytes: 5 },
    ]) {
      expect(
        () => defineUploadPolicy(policyOf("probe_x", changes)),
        JSON.stringify(changes),
      ).toThrow(/an operator could not save this policy either/);
    }
  });

  it("refuses an intent whose key could not be the first part of a stored intent", () => {
    for (const key of ["", "x", "Probe_record", "probe:record", "probe.record", "9lives"]) {
      expect(() => defineAssetIntent({ key, description: "x" }), key).toThrow(
        /its key is lower-case letters, digits and underscores/,
      );
    }
    expect(() => defineAssetIntent({ key: "probe_record", description: " " })).toThrow(
      /what the upload is for/,
    );
  });
});

describe("the kernel's six and four, through the slots", () => {
  it("no existing key changes: the policy keys and the intent kinds are the ones they were", () => {
    expect(POLICY_KEY).toEqual({
      Default: "default",
      FormFile: "form_file",
      UgcAttachment: "ugc_attachment",
      ImportFile: "import_file",
      ClaimEvidence: "claim_evidence",
      PaymentReceipt: "payment_receipt",
    });
    expect(ASSET_INTENT_KIND).toEqual({
      FormField: "form_field",
      UgcAttachment: "ugc_attachment",
      ClaimEvidence: "claim_evidence",
      PaymentReceipt: "payment_receipt",
    });
    expect(KERNEL_UPLOAD_POLICIES.map((policy) => policy.key).sort()).toEqual(
      Object.values(POLICY_KEY).sort(),
    );
    expect(KERNEL_ASSET_INTENTS.map((intent) => intent.key)).toEqual(
      Object.values(ASSET_INTENT_KIND),
    );
  });

  it("the kernel contributes exactly what `systemPolicies()` declares, limit for limit", () => {
    expect(KERNEL_DOMAIN.uploadPolicies).toBe(KERNEL_UPLOAD_POLICIES);
    expect(KERNEL_DOMAIN.assetIntents).toBe(KERNEL_ASSET_INTENTS);
    expect(KERNEL_UPLOAD_POLICIES).toEqual(systemPolicies());
    const composed = compose();
    expect(
      composed
        .slot<UploadPolicyDefinition>("uploadPolicies")
        .owned.map((owned) => [owned.owner, owned.entry.key]),
    ).toEqual(systemPolicies().map((policy) => ["kernel", policy.key]));
    expect(
      composed
        .slot<AssetIntentDefinition>("assetIntents")
        .owned.map((owned) => [owned.owner, owned.entry.key]),
    ).toEqual(Object.values(ASSET_INTENT_KIND).map((key) => ["kernel", key]));
  });

  it("with nothing composed the registries answer with the kernel's, as a script reads them", () => {
    expect(declaredUploadPolicies()).toEqual([...KERNEL_UPLOAD_POLICIES]);
    expect(declaredAssetIntents()).toEqual([...KERNEL_ASSET_INTENTS]);
    // The four helpers the kernel's surfaces call keep building what they built.
    expect(formFieldIntent("form_1", "cv")).toBe("form_field:form_1:cv");
    expect(() => assetIntent(FOR_RECORD.key, "r1")).toThrow(
      /no unit composed here declares the kind "probe_files_record"/,
    );
  });
});

describe("what composes", () => {
  it("composes a unit's policy and intent after the kernel's", () => {
    runInComposition(compose(probeModule), () => {
      expect(declaredUploadPolicy(CERTIFICATE.key)).toBe(CERTIFICATE);
      expect(declaredUploadPolicies().at(-1)).toBe(CERTIFICATE);
      expect(declaredAssetIntents().at(-1)).toBe(FOR_RECORD);
      expect(assetIntent(FOR_RECORD.key, "r1")).toBe("probe_files_record:r1");
    });
    runInComposition(compose(sampleModule), () => {
      expect(declaredUploadPolicy(sampleUploadPolicy.key)).toBe(sampleUploadPolicy);
      expect(assetIntent(sampleAssetIntent.key, "p1")).toBe("sample_probe:p1");
    });
    runInComposition(compose(), () => {
      expect(declaredUploadPolicy(sampleUploadPolicy.key)).toBeUndefined();
      expect(() => assetIntent(sampleAssetIntent.key, "p1")).toThrow(/no unit composed here/);
    });
  });

  it("AC4: a policy or an intent two units declare is refused, naming both", () => {
    for (const [slot, entry] of [
      ["uploadPolicies", defineUploadPolicy(policyOf("one_shared"))],
      ["assetIntents", intentOf("one_shared")],
    ] as const) {
      const first = probe({ [slot]: [entry] }, "one");
      const second = probe({ [slot]: [entry] }, "two");
      expect(refusal(first), slot).toBeNull();
      const message = refusal(first, second);
      expect(message, slot).toContain(`"one_shared" is contributed to ${slot} twice`);
      expect(message, slot).toMatch(/by "one" and by "two"/);
    }
  });

  it("AC4: a module declaring one of the kernel's keys is refused the same way", () => {
    expect(refusal(probe({ uploadPolicies: [defineUploadPolicy(policyOf("form_file"))] }))).toMatch(
      /"form_file" is contributed to uploadPolicies twice: by "kernel" and by "probe_files"/,
    );
    expect(refusal(probe({ assetIntents: [intentOf("payment_receipt")] }))).toMatch(
      /"payment_receipt" is contributed to assetIntents twice: by "kernel" and by "probe_files"/,
    );
  });

  it("refuses a module's key that does not begin with its unit's id", () => {
    expect(
      refusal(probe({ uploadPolicies: [defineUploadPolicy(policyOf("certificate"))] })),
    ).toMatch(/"probe_files" declares the upload policy "certificate", which is not keyed for it/);
    expect(refusal(probe({ assetIntents: [intentOf("commerce_record")] }))).toMatch(
      /"probe_files" declares the asset intent "commerce_record", which is not keyed for it/,
    );
    expect(refusal(probe({ assetIntents: [intentOf("probe_files_")] }))).toMatch(
      /not keyed for it/,
    );
  });

  it("refuses an entry that was never held to the definition's rules, naming the unit", () => {
    const loose = { ...CERTIFICATE, key: "probe_files_loose", allowedMimeTypes: [] };
    const message = refusal(probe({ uploadPolicies: [loose] }));
    expect(message).toMatch(/"probe_files" contributes "probe_files_loose"/);
    expect(message).toMatch(/`allowedMimeTypes` names at least one/);
  });
});

/** In-memory storage, so the assertions are about rows and refusals rather than a bucket. */
function memoryStorage(): MediaStorage {
  const objects = new Map<string, Buffer>();
  return {
    put: ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      const storageKey = key ?? `media/${objects.size}-${body.length}.bin`;
      objects.set(storageKey, body);
      return Promise.resolve(storageKey);
    },
    get: (key: string) =>
      Promise.resolve({ body: objects.get(key)!, contentType: "application/pdf" }),
    delete: (key: string) => {
      objects.delete(key);
      return Promise.resolve();
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
}

const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(64, 0x20),
  Buffer.from("%%EOF"),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 0x00),
]);

describe("a person's file for a module's record", () => {
  const MODULES = [...FIRST_PARTY, probeModule];
  const composition = compose(probeModule);
  const sync = (modules: readonly (string | ModuleDefinition)[] = MODULES) =>
    syncReferenceData(prisma, { modules: [...modules], only: ["media.upload-policies"] });
  const person = () =>
    prisma.user.create({
      data: { email: `p-${Math.random().toString(36).slice(2, 10)}@example.test` },
    });
  const upload = (
    userId: string,
    recordId: string,
    file: { body: Buffer; contentType: string; originalName: string },
  ) =>
    runInComposition(composition, () =>
      acceptUpload(
        {
          ...file,
          organizationId: ROOT_ORGANIZATION_ID,
          createdById: userId,
          policyKey: CERTIFICATE.key,
          uploadIntent: assetIntent(FOR_RECORD.key, recordId),
        },
        memoryStorage(),
      ),
    );
  const certificate = {
    body: PDF,
    contentType: "application/pdf",
    originalName: "certificate.pdf",
  };

  // The reset drops every policy that is not one of the kernel's six, the
  // probe's included: no case starts with the row the one before it synced.
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await resetDatabase();
  });

  it("the sync writes the module's policy as a system policy, with the limits it declared", async () => {
    await sync();
    const row = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: CERTIFICATE.key } });
    expect(row).toMatchObject({
      name: "Probe certificate",
      isSystem: true,
      isPrivate: true,
      minFiles: 0,
      maxFiles: 2,
      minBytes: 1,
      maxBytes: 64 * 1024,
      allowedMimeTypes: ["application/pdf"],
      allowedKinds: ["RAW"],
    });
    // The kernel's six are written by the same sync, as they always were.
    expect(await prisma.uploadPolicy.count({ where: { isSystem: true } })).toBe(7);
  });

  it("writes no row for a module that is not composed, and an upload under its key is refused", async () => {
    await sync([...FIRST_PARTY]);
    expect(await prisma.uploadPolicy.findUnique({ where: { key: CERTIFICATE.key } })).toBeNull();
    const user = await person();
    await expect(upload(user.id, "record-1", certificate)).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "upload_policy.unknown_key",
    });
    expect(await prisma.asset.count()).toBe(0);
  });

  it("a limit an operator tightened is not loosened by the next sync", async () => {
    await sync();
    await prisma.uploadPolicy.update({ where: { key: CERTIFICATE.key }, data: { maxBytes: 10 } });
    await sync();
    const row = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: CERTIFICATE.key } });
    expect(row.maxBytes).toBe(10);
    const user = await person();
    await expect(upload(user.id, "record-1", certificate)).rejects.toMatchObject({
      statusCode: 422,
    });
  });

  it("AC3: a person uploads a file for the module's record, under the module's policy", async () => {
    await sync();
    const user = await person();
    const asset = await upload(user.id, "record-1", certificate);
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: CERTIFICATE.key } });
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(row).toMatchObject({
      uploadPolicyId: policy.id,
      uploadIntent: "probe_files_record:record-1",
      createdById: user.id,
      mimeType: "application/pdf",
      kind: "RAW",
      isPrivate: true,
    });
    // And it may be attached to the record it was uploaded for, by its uploader.
    const expected = runInComposition(composition, () => assetIntent(FOR_RECORD.key, "record-1"));
    expect(assetReferenceRefusal(row, expected, user.id)).toBeNull();
  });

  it("AC3: a file of a type the policy refuses is 422, and nothing is stored", async () => {
    await sync();
    const user = await person();
    await expect(
      upload(user.id, "record-1", {
        body: PNG,
        contentType: "image/png",
        originalName: "photo.png",
      }),
    ).rejects.toMatchObject({ statusCode: 422, messageKey: "upload.type_not_allowed" });
    expect(await prisma.asset.count()).toBe(0);
  });

  it("AC3: an asset uploaded for one record cannot be attached to another", async () => {
    await sync();
    const user = await person();
    const asset = await upload(user.id, "record-1", certificate);
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    const forOther = runInComposition(composition, () => assetIntent(FOR_RECORD.key, "record-2"));
    expect(assetReferenceRefusal(row, forOther, user.id)).toBe("intent");
    // Nor to a kernel surface that takes files, nor by somebody else to its own record.
    expect(assetReferenceRefusal(row, formFieldIntent("record-1", "cv"), user.id)).toBe("intent");
    const own = runInComposition(composition, () => assetIntent(FOR_RECORD.key, "record-1"));
    expect(assetReferenceRefusal(row, own, (await person()).id)).toBe("actor");
  });
});
