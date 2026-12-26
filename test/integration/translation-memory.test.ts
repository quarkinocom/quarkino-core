import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin, updateEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const job = await import("../../src/services/content/translate-job.service.js");
const registry = await import("../../src/services/automation/providers/registry.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { memorySavings, listMemoryUnits, lookupMemory } =
  await import("../../src/services/content/translation-memory.service.js");
const { countUsageSince } =
  await import("../../src/repositories/automation/automation.repository.js");
const { machineFieldsOf } = await import("../../src/services/content/machine-origin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The translation memory (M61 T61.1, #451).
 *
 * The claim under test is economic: the SECOND time the platform meets a
 * string a person has already corrected, it serves the correction instead of
 * buying a translation — and the ledger can prove it. So the assertions here
 * are about provider CALL COUNTS, ledger rows and who wrote which field,
 * never about the memory table's internals for their own sake.
 *
 * The provider is a fake ADAPTER (the `translate-job.test.ts` reasoning): the
 * subject is what the job asks FOR, and `fake.calls[n].keys` is exactly that.
 */
describe("the translation memory", () => {
  let sourceId: string;
  let authorId: string;
  let editorId: string;
  let typeId: string;

  const fake = {
    calls: [] as { targetLocale: string; keys: string[] }[],
    /** When true, every item comes back unanswered — the whole sister fails. */
    failAll: false,
  };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fake.calls = [];
    fake.failAll = false;

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        fake.calls.push({
          targetLocale: input.targetLocale,
          keys: input.items.map((item) => item.key),
        });
        return Promise.resolve({
          items: input.items.map((item) => ({
            key: item.key,
            text: fake.failAll ? null : `${input.targetLocale}:${item.text}`,
            ...(fake.failAll ? { errorClass: "provider_error" } : {}),
          })),
          usage: { units: 10, unitKind: "characters" as const },
        });
      },
    });

    await setFeature("content_automation", true, { id: "system" });
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "locales",
        label: "Active locales",
        type: "TEXT",
        value: JSON.stringify(["en", "fa"]),
      },
    });
    await bustLocaleConfig();
    await config.createProviderForAdmin({
      key: "fake",
      name: "Fake",
      providerKey: "fake",
      purpose: "translation",
      enabled: true,
      // Big enough that a six-character serve avoids a comfortably non-zero
      // amount in minor units — an avoided cost of 0 would pass a `>= 0`
      // assertion for the wrong reason.
      settings: { pricePerMillionMinor: 2_000_000 },
    });

    const author = await prisma.user.create({ data: { email: "au@example.test", role: "ADMIN" } });
    authorId = author.id;
    const editor = await prisma.user.create({ data: { email: "ed@example.test", role: "ADMIN" } });
    editorId = editor.id;

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    typeId = type.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });
    for (const [index, field] of [headline, body].entries()) {
      await attachField(type.id, {
        fieldId: field.id,
        sortOrder: index,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
    sourceId = await makeEntry("coat-1", { headline: "A coat", body: "Wool, lined." });
  });

  afterEach(() => registry.removeTestTranslationProvider("fake"));
  afterAll(async () => resetDatabase());

  async function makeEntry(slug: string, data: Record<string, string>): Promise<string> {
    const entry = await createEntryForAdmin(
      { contentTypeId: typeId, title: slug, slug, data },
      authorId,
      rootAccess(),
    );
    return entry.id;
  }

  const translate = async (entryId: string, force = false) => {
    const created = await job.createTranslationJob(
      entryId,
      { targetLocales: ["fa"], force },
      authorId,
      rootAccess(),
      rootAccess(),
    );
    return job.runTranslationJob(created.id);
  };

  const sisterOf = async (entryId: string) => {
    const source = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    return prisma.entry.findFirstOrThrow({
      where: { translationGroupId: source.translationGroupId, locale: "fa" },
    });
  };

  /** A person corrects one machine field — the only approval path in T61.1. */
  const humanEdit = async (entryId: string, patch: Record<string, string>) => {
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    await updateEntryForAdmin(
      entryId,
      { data: { ...(row.data as Record<string, unknown>), ...patch } },
      editorId,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );
  };

  const memoryRows = () => prisma.translationUnit.findMany({ orderBy: { createdAt: "asc" } });
  const hitRows = () =>
    prisma.modelUsage.findMany({
      where: { outcome: "MEMORY_HIT" },
      orderBy: { createdAt: "asc" },
    });

  it("learns from a human's correction and serves it instead of buying it again (AC 1, 3, 5)", async () => {
    await translate(sourceId);
    // The job's own write taught NOTHING — machine output must not approve
    // itself into memory, and the job writes with a named operator as actor,
    // so this is the fail-closed flag at work, not the actor check.
    expect(await memoryRows()).toEqual([]);

    const sister = await sisterOf(sourceId);
    await humanEdit(sister.id, { headline: "کت پشمی" });

    const units = await memoryRows();
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceLocale: "en",
      targetLocale: "fa",
      context: "piece:headline",
      sourceText: "A coat",
      targetText: "کت پشمی",
      approvedVia: "human_edit",
    });
    expect(units[0]!.sourceHash).toMatch(/^[0-9a-f]{32}$/);

    // The second entry shares the headline. Only the body is bought.
    const secondId = await makeEntry("coat-2", { headline: "A coat", body: "Cashmere." });
    const before = fake.calls.length;
    await translate(secondId);
    expect(fake.calls.length).toBe(before + 1);
    expect(fake.calls.at(-1)!.keys).toEqual(["body"]);

    // The sister carries the PERSON's words for the served field, the
    // machine's for the bought one — and both are machine-MARKED, because a
    // serve is an approved translation, not an approval of this sister.
    const second = await sisterOf(secondId);
    expect((second.data as Record<string, string>).headline).toBe("کت پشمی");
    expect((second.data as Record<string, string>).body).toBe("fa:Cashmere.");
    const marks = await machineFieldsOf(second.id);
    expect(marks.map((m) => ({ fieldPath: m.fieldPath, providerKey: m.providerKey }))).toEqual([
      { fieldPath: "body", providerKey: "fake" },
      { fieldPath: "headline", providerKey: "memory" },
    ]);

    // D61.2 — the serve is a ledger row: cost zero, avoided cost frozen.
    const hits = await hitRows();
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      providerKey: "memory",
      purpose: "translation",
      outcome: "MEMORY_HIT",
      costMinor: 0,
      units: "A coat".length,
    });
    // ceil(6 chars × 2,000,000 per million) = 12 minor units.
    expect(hits[0]!.avoidedCostMinor).toBe(12);
  });

  it("matches only within the field kind — the same words in another field are bought (AC 2)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });

    // The SAME string, but in `body`: a different kind of field, so no hit.
    const otherId = await makeEntry("coat-3", { headline: "Plain", body: "A coat" });
    await translate(otherId);
    expect(fake.calls.at(-1)!.keys).toEqual(["headline", "body"]);
    expect((await sisterOf(otherId)).data).toMatchObject({ body: "fa:A coat" });
    expect(await hitRows()).toEqual([]);
  });

  it("serves nothing across organisations — a tenant's approvals are its own (AC 7)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });

    // The lookup itself is what scopes a serve — the job hands it the entry's
    // organisation — so the boundary is asserted at the lookup: the identical
    // string, locale pair and context misses for another tenant.
    const org = await prisma.organization.create({ data: { key: "acme-m61", name: "Acme" } });
    const ask = {
      sourceLocale: "en",
      targetLocale: "fa",
      contentTypeKey: "piece",
      items: [{ path: "headline", text: "A coat" }],
    };
    const foreign = await lookupMemory({ ...ask, organizationId: org.id });
    expect(foreign.hits.size).toBe(0);
    expect(foreign.misses).toHaveLength(1);
    const own = await lookupMemory({ ...ask, organizationId: ROOT_ORGANIZATION_ID });
    expect(own.hits.get("headline")).toBe("کت پشمی");

    // And the operator list read is scoped the same way.
    expect((await listMemoryUnits({ organizationId: org.id })).units).toEqual([]);
    expect((await listMemoryUnits({ organizationId: ROOT_ORGANIZATION_ID })).units).toHaveLength(1);
  });

  it("misses when the source has moved on — the key is the string, not the field (AC 6)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });

    // The source's headline changes. The stored unit is for the OLD string.
    await updateEntryForAdmin(
      sourceId,
      {
        data: {
          ...((await prisma.entry.findUniqueOrThrow({ where: { id: sourceId } })).data as Record<
            string,
            unknown
          >),
          headline: "A warm coat",
        },
      },
      editorId,
      rootAccess(),
    );

    await translate(sourceId, true);
    // The changed headline is a miss and is bought again.
    expect(fake.calls.at(-1)!.keys).toContain("headline");
    expect((await sisterOf(sourceId)).data).toMatchObject({ headline: "fa:A warm coat" });
  });

  it("stores nothing when a machine overwrites a machine field — the assist-apply shape", async () => {
    await translate(sourceId);
    const sister = await sisterOf(sourceId);

    // A machine writer goes through the SAME path with a NAMED operator as
    // actor and no humanEdit flag — new machine text over a machine-marked
    // field, source unchanged, digest matching. Only the flag stands between
    // this write and a false approval, which is why the flag is the guard and
    // the actor check is merely the second gate.
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });
    await updateEntryForAdmin(
      sister.id,
      { data: { ...(row.data as Record<string, unknown>), headline: "خروجی ماشین دوم" } },
      editorId,
      rootAccess(),
    );
    expect(await memoryRows()).toEqual([]);
  });

  it("needs a NAMED person even when the flag is set — an anonymous actor approves nothing", async () => {
    await translate(sourceId);
    const sister = await sisterOf(sourceId);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });
    // A worker or script with nobody behind it: the flag alone must not be
    // enough — the same actor rule `assertHumanPublish` applies.
    await updateEntryForAdmin(
      sister.id,
      { data: { ...(row.data as Record<string, unknown>), headline: "متن بی‌نام" } },
      null,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );
    expect(await memoryRows()).toEqual([]);
  });

  it("writes no serve row when the sister fails — a serve that reached nobody saved nothing (D61.2)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });

    // The headline would be served, but the bought half fails — the sister is
    // all-or-none, so the hits go down with it and no saving is recorded.
    fake.failAll = true;
    const doomedId = await makeEntry("coat-doomed", { headline: "A coat", body: "Doomed." });
    const outcome = await translate(doomedId);
    expect(outcome.status).toBe("FAILED");
    expect(await hitRows()).toEqual([]);
  });

  it("refuses to pair a stale edit — a correction of an outdated translation teaches nothing (AC 6)", async () => {
    await translate(sourceId);
    const sister = await sisterOf(sourceId);

    // The SOURCE moves between the translation and the correction: the origin
    // row's digest no longer matches, so storing the pair would store a lie.
    await prisma.entry.update({
      where: { id: sourceId },
      data: { data: { headline: "A warm coat", body: "Wool, lined." } },
    });

    await humanEdit(sister.id, { headline: "کت پشمی" });
    expect(await memoryRows()).toEqual([]);
  });

  it("keeps serves out of the spend counters and in the savings read (AC 3, 4)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });
    const secondId = await makeEntry("coat-2", { headline: "A coat", body: "Cashmere." });
    await translate(secondId);
    expect(await hitRows()).toHaveLength(1);

    // Two provider calls happened; the serve is NOT a third. The rate limits
    // and the anomaly alert count vendor calls, and a limit that charged for
    // hits would punish exactly the calls that cost nothing.
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    expect(await countUsageSince(hourAgo)).toBe(2);

    const savings = await memorySavings(30, "org_root");
    expect(savings.serves).toBe(1);
    expect(savings.unitsServed).toBe("A coat".length);
    expect(savings.avoidedByCurrency).toHaveLength(1);
    expect(savings.avoidedByCurrency[0]!.avoidedCostMinor).toBe(12);
  });

  it("freezes each serve's avoided cost at its own day's price (AC 3)", async () => {
    await translate(sourceId);
    await humanEdit((await sisterOf(sourceId)).id, { headline: "کت پشمی" });

    await translate(await makeEntry("coat-2", { headline: "A coat", body: "B2." }));
    // The vendor's price changes. The first serve's figure must not.
    await prisma.automationProvider.updateMany({
      where: { key: "fake" },
      data: { settings: { pricePerMillionMinor: 9_000_000 } },
    });
    await translate(await makeEntry("coat-3", { headline: "A coat", body: "B3." }));

    const hits = await hitRows();
    // Sorted, not createdAt-ordered: two writes can share a millisecond and
    // `createdAt` carries no tiebreak (the #696 trap).
    expect(hits.map((h) => h.avoidedCostMinor).sort((a, b) => a - b)).toEqual([12, 54]);
    // And the savings read SUMS the frozen figures rather than repricing.
    expect((await memorySavings(30, "org_root")).avoidedByCurrency[0]!.avoidedCostMinor).toBe(66);
  });

  it("looks up through the unique key — the read the index serves (AC 8)", async () => {
    const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'translation_units'
    `;
    // Not the primary key — the compound key the lookup filters by.
    const unique = indexes.find(
      (row) => row.indexdef.includes("UNIQUE") && row.indexdef.includes("source_hash"),
    );
    expect(unique).toBeDefined();
    for (const column of [
      "organization_id",
      "source_locale",
      "target_locale",
      "context",
      "source_hash",
    ]) {
      expect(unique!.indexdef).toContain(column);
    }
    // And the lookup's own shape stays a point read on that key: the columns
    // it filters by are exactly the indexed five (glossary staleness narrows
    // AFTER the index has done its work).
  });
});
