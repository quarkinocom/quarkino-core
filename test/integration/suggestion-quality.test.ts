import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const providers = await import("../../src/services/automation/providers/index.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { recordAnswerVerdict, suggestionQualityByAction } =
  await import("../../src/services/automation/suggestion-quality.service.js");

/**
 * The suggestion verdicts, end to end (M61 T61.4, #457).
 *
 * The ledger already knows what every assist call COST; this file holds the
 * other half to its rules: what became of the answer is recorded on the row
 * that paid for it (AC 1), on its own axis beside `outcome` (AC 2), defaulting
 * to unknown rather than inferred (AC 3), as a similarity FIGURE and never the
 * operator's text (AC 4/AC 6), reportable per action with cost per kept answer
 * (AC 5), last verdict winning (AC 7).
 */
describe("suggestion verdicts", () => {
  let app: FastifyInstance;
  let cookie: string;
  let entryId: string;
  // The fake's two answers — what `answerDigests` on the row will digest.
  const SUGGESTED = "A wool coat, lined.";
  const SUGGESTED_ALT = "A lined wool coat.";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await resetDatabase();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();

    providers.addTestGenerationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      generate: () =>
        Promise.resolve({
          suggestions: [SUGGESTED, SUGGESTED_ALT],
          usage: { units: 120, unitKind: "tokens" as const },
        }),
    });
    // The config layer validates keys against the translation registry.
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
    await config.createProviderForAdmin({
      key: "fake",
      name: "Fake",
      providerKey: "fake",
      purpose: "assist",
      enabled: true,
      // 120 tokens at 2 000 000 minor per million = 240 minor per call, so
      // the AC 5 figures below are money, not zeroes.
      settings: { pricePerMillionMinor: 2_000_000 },
    });

    const admin = await prisma.user.create({ data: { email: "ed@example.test", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    const fields = await Promise.all([
      createContentField({ key: "title", label: "Title", type: "TEXT" }),
      createContentField({ key: "description", label: "Description", type: "TEXTAREA" }),
    ]);
    for (const [index, field] of fields.entries()) {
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
        { contentTypeId: type.id, title: "Coat", slug: "coat", data: { title: "Coat" } },
        admin.id,
        rootAccess(),
      )
    ).id;
  });

  afterEach(() => {
    providers.removeTestGenerationProvider("fake");
    providers.removeTestTranslationProvider("fake");
  });

  /** One run through HTTP, returning the usageId the client is handed. */
  async function run(): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/admin/assist/actions/draft_description/run",
      headers: { cookie },
      payload: { entryId },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { suggestion: { usageId: string } }).suggestion.usageId;
  }

  const accept = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/admin/assist/actions/draft_description/accept",
      headers: { cookie },
      payload: { entryId, ...payload },
    });

  const discard = (usageId: string, asCookie = cookie) =>
    app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: asCookie },
      payload: { usageId },
    });

  const rowOf = (usageId: string) =>
    prisma.modelUsage.findUniqueOrThrow({ where: { id: usageId } });

  it("hands the run's ledger row id back, with the answers' digests on the row", async () => {
    const usageId = await run();
    const row = await rowOf(usageId);
    expect(row.purpose).toBe("assist");
    expect(row.actionKey).toBe("draft_description");
    // One digest per answer, none of them the answer itself (AC 6).
    expect(row.answerDigests).toHaveLength(2);
    for (const digest of row.answerDigests) {
      expect(digest).toMatch(/^[0-9a-f]{16}$/);
      expect(SUGGESTED).not.toContain(digest);
    }
  });

  /** AC 1 + AC 4 — the three verdicts land on the paying row, derived not claimed. */
  it("records accepted for an untouched answer, edited with a similarity for a changed one", async () => {
    const untouched = await run();
    expect(
      (await accept({ value: SUGGESTED, usageId: untouched, suggestion: SUGGESTED })).statusCode,
    ).toBe(200);
    expect(await rowOf(untouched)).toMatchObject({
      verdict: "accepted",
      verdictSimilarity: 100,
    });
    expect((await rowOf(untouched)).verdictAt).not.toBeNull();

    const edited = await run();
    expect(
      (
        await accept({
          value: "A wool coat, fully lined.",
          usageId: edited,
          suggestion: SUGGESTED,
        })
      ).statusCode,
    ).toBe(200);
    // "fully " inserted: distance 6 over 25 characters → 76 (AC 4). The FIGURE
    // is stored; neither text is (AC 6).
    expect(await rowOf(edited)).toMatchObject({ verdict: "edited", verdictSimilarity: 76 });
  });

  /** AC 1 + AC 2 — a discard is a verdict on the answer, not on the call. */
  it("records discarded while the call's own outcome stays OK", async () => {
    const usageId = await run();
    const res = await discard(usageId);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ verdict: "discarded" });
    const row = await rowOf(usageId);
    // The two axes coexist: the CALL succeeded, the ANSWER was rejected.
    // Folding the verdict into `outcome` would erase the spend record.
    expect(row.outcome).toBe("OK");
    expect(row.verdict).toBe("discarded");
    expect(row.verdictSimilarity).toBeNull();
  });

  /** AC 3 — unknown is the default, and stays so under a claimed original. */
  it("leaves an unacted suggestion unknown, and records nothing for a foreign original", async () => {
    const untouchedRun = await run();
    expect((await rowOf(untouchedRun)).verdict).toBeNull();

    // An accept claiming an "original" the machine never produced: the entry
    // write is the operator's act and still lands; the quality record refuses
    // to measure against an unverifiable text and stays unknown.
    const claimed = await run();
    const res = await accept({
      value: "My own words.",
      usageId: claimed,
      suggestion: "I never said this.",
    });
    expect(res.statusCode).toBe(200);
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect((entry.data as { description: string }).description).toBe("My own words.");
    expect((await rowOf(claimed)).verdict).toBeNull();

    // Either recorded answer is measurable — the alternative digests too.
    const alt = await run();
    await accept({ value: SUGGESTED_ALT, usageId: alt, suggestion: SUGGESTED_ALT });
    expect((await rowOf(alt)).verdict).toBe("accepted");
  });

  /** AC 7 — last verdict wins, in both directions. */
  it("lets a reconsidered verdict overwrite the earlier one", async () => {
    const usageId = await run();
    await discard(usageId);
    await accept({ value: SUGGESTED, usageId, suggestion: SUGGESTED });
    expect(await rowOf(usageId)).toMatchObject({ verdict: "accepted", verdictSimilarity: 100 });

    await discard(usageId);
    expect(await rowOf(usageId)).toMatchObject({ verdict: "discarded", verdictSimilarity: null });
  });

  /** The verdict is about THIS operator's act — another's row answers as absent. */
  it("refuses a verdict on another operator's row", async () => {
    const usageId = await run();
    await expect(
      recordAnswerVerdict({
        usageId,
        actorId: "someone-else",
        outcome: { kind: "discarded" },
      }),
    ).rejects.toMatchObject({ messageKey: "automation.usage_not_found" });
    expect((await rowOf(usageId)).verdict).toBeNull();
  });

  /** AC 5 — cost per kept answer, per action, counting the unknowns out loud. */
  it("reports calls, verdict counts, spend and cost per kept answer by action", async () => {
    const accepted = await run();
    await accept({ value: SUGGESTED, usageId: accepted, suggestion: SUGGESTED });
    const edited = await run();
    await accept({
      value: "A wool coat, fully lined.",
      usageId: edited,
      suggestion: SUGGESTED,
    });
    const discarded = await run();
    await discard(discarded);
    await run(); // nobody acts on this one — it must be COUNTED, as unknown

    expect(await suggestionQualityByAction()).toEqual([
      {
        actionKey: "draft_description",
        calls: 4,
        accepted: 1,
        edited: 1,
        discarded: 1,
        unknown: 1,
        // 4 × 240 minor; kept = accepted + edited = 2 → ceil(960 / 2).
        costs: [{ currencyCode: "EUR", costMinorTotal: 960, costMinorPerKept: 480 }],
        currencyCode: "EUR",
        costMinorTotal: 960,
        costMinorPerKept: 480,
        leftOutCurrencies: [],
        meanEditedSimilarity: 76,
      },
    ]);
  });
});
