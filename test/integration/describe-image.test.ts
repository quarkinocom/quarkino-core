import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/** In-memory object store, so no test byte goes near S3. */
const objectStore = vi.hoisted(() => ({
  objects: new Map<string, Buffer>(),
  reads: [] as string[],
}));
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/storage/s3-storage.js")>();
  const { Readable } = await import("node:stream");
  // The one fake, handed back by both accessors — see the note below.
  const fake = {
    getObject: (key: string) => {
      objectStore.reads.push(key);
      const bytes = objectStore.objects.get(key);
      if (!bytes) return Promise.reject(new Error(`no object under ${key}`));
      return Promise.resolve({ body: Readable.from(bytes), contentLength: bytes.length });
    },
  };
  // Both accessors hand back the SAME fake (M60 T60.9). Since targets landed,
  // an asset's own bytes are reached through `storageForTarget(row)`, and
  // `storageForTarget(null)` calls the module's own `getMediaStorage` binding
  // — which a module mock does not intercept, because the call never leaves
  // the module. Overriding only `getMediaStorage` therefore stubs nothing on
  // an asset path, silently: the request would reach the real driver.
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin, publishEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const assist = await import("../../src/services/assist/assist.service.js");
const providers = await import("../../src/services/automation/providers/index.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { machineFieldsOf } = await import("../../src/services/content/machine-origin.service.js");
const { approveTranslation } =
  await import("../../src/services/content/translation-review.service.js");
const { ProviderError } = await import("../../src/services/automation/providers/types.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Alt text from the image itself (M61 T61.8, #455).
 *
 * The property this file exists to hold: a **private** asset — its own flag or
 * its upload policy's — is NEVER sent to a provider (🔴 AC 2), and every image
 * that IS sent is on the ledger by asset id, provider and price (🔒 AC 3), so
 * "which of our images has this vendor seen" is one query.
 */
describe("describe_image", () => {
  let actorId: string;
  let entryId: string;
  const access = rootAccess({ organizationId: ROOT_ORGANIZATION_ID });
  const fake = {
    calls: [] as { mimeType: string; locale: string; bytes: number }[],
    altText: "A wool coat on a rail",
    fail: false,
  };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    objectStore.objects.clear();
    objectStore.reads.length = 0;
    fake.calls = [];
    fake.altText = "A wool coat on a rail";
    fake.fail = false;

    providers.addTestVisionProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      describeImage: (input) => {
        fake.calls.push({
          mimeType: input.mimeType,
          locale: input.locale,
          bytes: Buffer.from(input.imageBase64, "base64").length,
        });
        if (fake.fail) return Promise.reject(new ProviderError("provider_error", "broke"));
        return Promise.resolve({
          altText: fake.altText,
          usage: { units: 1, unitKind: "images" as const },
        });
      },
    });
    providers.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) =>
        Promise.resolve({
          items: input.items.map((item) => ({ key: item.key, text: item.text })),
          usage: { units: 1, unitKind: "characters" as const },
        }),
    });

    await setFeature("content_automation", true, { id: "system" });
    await setFeature("image_description", true, { id: "system" });
    await config.createProviderForAdmin({
      key: "fake",
      name: "Fake",
      providerKey: "fake",
      purpose: "vision",
      enabled: true,
      // 5 minor units per image: 1 × 5_000_000 / 1_000_000, ceiled.
      settings: { pricePerMillionMinor: 5_000_000 },
    });

    const actor = await prisma.user.create({ data: { email: "ed@example.test", role: "ADMIN" } });
    actorId = actor.id;

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const alt = await createContentField({ key: "alt", label: "Alt text", type: "TEXT" });
    for (const [index, field] of [headline, alt].entries()) {
      await attachField(type.id, {
        fieldId: field.id,
        sortOrder: index,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
    entryId = (
      await createEntryForAdmin(
        { contentTypeId: type.id, title: "Coat", slug: "coat", data: { headline: "A wool coat" } },
        actorId,
        rootAccess(),
      )
    ).id;
  });

  afterEach(() => {
    providers.removeTestVisionProvider("fake");
    providers.removeTestTranslationProvider("fake");
    assetSeq = 0;
  });
  afterAll(async () => resetDatabase());

  let assetSeq = 0;
  async function makeAsset(
    over: { isPrivate?: boolean; uploadPolicyId?: string; sizeBytes?: number } = {},
  ): Promise<string> {
    assetSeq += 1;
    const bytes = Buffer.from(`fake-webp-bytes-${assetSeq}`);
    const storageKey = `media/test-${assetSeq}.webp`;
    objectStore.objects.set(storageKey, bytes);
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey,
        mimeType: "image/webp",
        sizeBytes: over.sizeBytes ?? bytes.length,
        originalName: `coat-${assetSeq}.webp`,
        checksum: `sum-${assetSeq}`,
        isPrivate: over.isPrivate ?? false,
        ...(over.uploadPolicyId ? { uploadPolicyId: over.uploadPolicyId } : {}),
      },
    });
    return asset.id;
  }

  const run = (assetId: string | undefined, action = "describe_image") =>
    assist.runAssistAction(action, entryId, actorId, access, assetId);

  /** AC 1 + 🔒 AC 3 + AC 4 — a suggestion in the entry's locale, and the send on the ledger. */
  it("suggests from the image, writes nothing, and puts the send on the ledger", async () => {
    const assetId = await makeAsset();
    const before = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data;

    const suggestion = await run(assetId);
    expect(suggestion.suggestions).toEqual(["A wool coat on a rail"]);
    expect(suggestion.outputField).toBe("alt");
    expect(suggestion.assetId).toBe(assetId);
    expect(suggestion.sentFields).toEqual([]); // no entry text rode along
    expect(fake.calls).toEqual([{ mimeType: "image/webp", locale: "en", bytes: 17 }]);

    // Stored as a SUGGESTION (AC 1): nothing on the entry moved.
    const after = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect(after.data).toEqual(before);
    expect(await machineFieldsOf(entryId)).toEqual([]);

    // 🔒 AC 3 — "which of our images has this vendor seen" is one query, and
    // AC 4 — per image, per provider, in a unit of its own.
    const rows = await prisma.modelUsage.findMany({
      where: { targetType: "asset", targetId: assetId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      purpose: "vision",
      providerKey: "fake",
      outcome: "OK",
      units: 1,
      unitKind: "images",
      costMinor: 5,
    });
    expect(suggestion.usageId).toBe(rows[0]!.id);
  });

  /** 🔴 AC 2 — private, by its own flag or its policy's, never reaches a provider. */
  it("refuses to send a private asset, in both privacy shapes", async () => {
    const ownFlag = await makeAsset({ isPrivate: true });
    await expect(run(ownFlag), `asset ${ownFlag} must be refused`).rejects.toMatchObject({
      messageKey: "assist.private_asset",
    });

    const policy = await prisma.uploadPolicy.create({
      data: { key: "case-docs", name: "Case documents", maxBytes: 10_000_000, isPrivate: true },
    });
    const viaPolicy = await makeAsset({ uploadPolicyId: policy.id });
    await expect(run(viaPolicy), `asset ${viaPolicy} must be refused`).rejects.toMatchObject({
      messageKey: "assist.private_asset",
    });

    // The property itself: nothing left, nothing was read, nothing was billed.
    expect(fake.calls, `a private asset left the instance`).toHaveLength(0);
    expect(objectStore.reads).toEqual([]);
    expect(await prisma.modelUsage.count({ where: { purpose: "vision" } })).toBe(0);
  });

  /** 🔒 AC 3's failed half — a send the vendor errored on is still a send. */
  it("keeps a FAILED send on the disclosure ledger — the vendor saw the image", async () => {
    fake.fail = true;
    const assetId = await makeAsset();
    await expect(run(assetId)).rejects.toBeInstanceOf(ProviderError);
    const failed = await prisma.modelUsage.findMany({
      where: { targetType: "asset", targetId: assetId },
    });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ purpose: "vision", outcome: "FAILED" });
  });

  /** AC 6 — its own flag, off by default; off refuses before any byte moves. */
  it("refuses when image_description is off, even with automation on", async () => {
    await setFeature("image_description", false, { id: "system" });
    const assetId = await makeAsset();
    await expect(run(assetId)).rejects.toMatchObject({
      messageKey: "assist.image_description_disabled",
    });
    expect(fake.calls).toHaveLength(0);
    expect(objectStore.reads).toEqual([]);
  });

  it("holds the action/asset pairing strict in both directions", async () => {
    await expect(run(undefined)).rejects.toMatchObject({ messageKey: "assist.asset_required" });
    const assetId = await makeAsset();
    await expect(run(assetId, "draft_description")).rejects.toMatchObject({
      messageKey: "assist.asset_not_applicable",
    });
    // A non-image asset and an oversized one are refused before any read.
    const doc = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: "media/doc-1.pdf",
        mimeType: "application/pdf",
        sizeBytes: 100,
        originalName: "doc.pdf",
        checksum: "sum-doc",
      },
    });
    await expect(run(doc.id)).rejects.toMatchObject({ messageKey: "assist.asset_not_image" });
    const huge = await makeAsset({ sizeBytes: 11 * 1024 * 1024 });
    await expect(run(huge)).rejects.toMatchObject({ messageKey: "assist.asset_too_large" });
    expect(objectStore.reads).toEqual([]);
  });

  it("answers a foreign tenant's asset and a made-up id identically", async () => {
    const other = await prisma.organization.create({ data: { key: "acme-di", name: "Acme" } });
    const foreignAsset = await prisma.asset.create({
      data: {
        organizationId: other.id,
        kind: "IMAGE",
        storageKey: "media/foreign-1.webp",
        mimeType: "image/webp",
        sizeBytes: 10,
        originalName: "f.webp",
        checksum: "sum-f",
      },
    });
    await expect(run(foreignAsset.id)).rejects.toMatchObject({
      messageKey: "media.asset_not_found",
    });
    await expect(run("cmnope0000000000000000000")).rejects.toMatchObject({
      messageKey: "media.asset_not_found",
    });
    expect(fake.calls).toHaveLength(0);
  });

  /** AC 8 — decorative: an empty answer is an answer, and it was still paid for. */
  it("passes an empty alt suggestion through as a first-class outcome", async () => {
    fake.altText = "";
    const assetId = await makeAsset();
    const suggestion = await run(assetId);
    expect(suggestion.suggestions).toEqual([""]);
    expect(await prisma.modelUsage.count({ where: { targetId: assetId, outcome: "OK" } })).toBe(1);
  });

  /** AC 5 + AC 7 — an accepted description is machine-marked and review-gated. */
  it("routes an accepted description through T61.7's review before it publishes", async () => {
    const assetId = await makeAsset();
    const suggestion = await run(assetId);
    await assist.acceptSuggestion(
      "describe_image",
      entryId,
      suggestion.suggestions[0]!,
      actorId,
      access,
      null, // a draft: the right to publish is asked for on a published entry alone (#258)
      { usageId: suggestion.usageId ?? undefined, suggestion: suggestion.suggestions[0] },
    );

    // AC 7 — the record says a machine wrote it, so an audit can tell.
    const marks = await machineFieldsOf(entryId);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ fieldPath: "alt", origin: "MACHINE" });

    // AC 5 — T61.7's rule applies: unreviewed, it does not publish.
    await expect(publishEntryForAdmin(entryId, rootAccess(), actorId)).rejects.toMatchObject({
      messageKey: "entry.needs_review",
    });
    // An assist mark's "source" is the entry itself — approving releases it
    // but teaches the memory nothing: there is no translation pair here.
    const { learned } = await approveTranslation(entryId, actorId, access);
    expect(learned).toBe(0);
    await publishEntryForAdmin(entryId, rootAccess(), actorId);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).status).toBe(
      "PUBLISHED",
    );
  });
});
