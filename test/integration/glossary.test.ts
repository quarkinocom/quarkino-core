import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const glossary = await import("../../src/services/content/glossary.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { BadRequestError, ConflictError } = await import("../../src/utils/app-error.js");

import type { GlossaryHint } from "../../src/services/automation/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The glossary through the translation job (M61 T61.2, #452).
 *
 * AC 1 and AC 2 are asserted on the text that came BACK — the sister's stored
 * data — because the request is the easy half: a provider that ignores a
 * glossary hint, drops a token, moves it or duplicates it is the case this
 * task exists for. AC 5 is the interaction the breakdown flags: a glossary
 * change must stop the memory serving pre-glossary units, or the glossary
 * appears not to work.
 */
describe("the glossary in the translation job", () => {
  let sourceId: string;
  let authorId: string;
  let editorId: string;
  let typeId: string;

  const fake = {
    calls: [] as { keys: string[]; texts: string[]; hints: GlossaryHint[] | undefined }[],
    behaviour: "echo" as "echo" | "duplicate" | "drop-token" | "translate-term",
  };
  const hinted = {
    calls: [] as { hints: GlossaryHint[] | undefined }[],
    behaviour: "apply" as "apply" | "ignore",
  };

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fake.calls = [];
    fake.behaviour = "echo";
    hinted.calls = [];
    hinted.behaviour = "apply";

    registry.addTestTranslationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      translate: (input) => {
        fake.calls.push({
          keys: input.items.map((item) => item.key),
          texts: input.items.map((item) => item.text),
          hints: input.glossary ? [...input.glossary] : undefined,
        });
        return Promise.resolve({
          items: input.items.map((item) => {
            if (fake.behaviour === "duplicate") {
              // The vendor repeats the sentence — protected tokens and all.
              return { key: item.key, text: `fa:${item.text} و باز ${item.text}` };
            }
            if (fake.behaviour === "drop-token") {
              return { key: item.key, text: `fa:${item.text.replace(/⟦\d+⟧/gu, "")}` };
            }
            if (fake.behaviour === "translate-term") {
              // No protection reached this vendor, and it translated the brand.
              return { key: item.key, text: `fa:${item.text.replace(/Quarkino/g, "چیزی")}` };
            }
            return { key: item.key, text: `fa:${item.text}` };
          }),
          usage: { units: 10, unitKind: "characters" as const },
        });
      },
    });

    // A vendor with its OWN glossary feature (supportsGlossary): receives
    // hints, applies or ignores them by behaviour.
    registry.addTestTranslationProvider({
      key: "fake_hints",
      label: "Fake with glossary",
      credentialFields: [],
      supportsGlossary: true,
      translate: (input) => {
        hinted.calls.push({ hints: input.glossary ? [...input.glossary] : undefined });
        return Promise.resolve({
          items: input.items.map((item) => {
            let text = `fa:${item.text}`;
            if (hinted.behaviour === "apply") {
              for (const hint of input.glossary ?? []) {
                if (hint.target) text = text.split(hint.term).join(hint.target);
              }
            } else {
              // Ignores its own feature and translates the brand anyway.
              text = text.replace(/Quarkino/g, "چیزی");
            }
            return { key: item.key, text };
          }),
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
    sourceId = await makeEntry("coat-1", {
      headline: "A Quarkino coat",
      body: "Made by Quarkino.",
    });
  });

  afterEach(() => {
    registry.removeTestTranslationProvider("fake");
    registry.removeTestTranslationProvider("fake_hints");
  });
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

  const dnt = (term: string) => glossary.createGlossaryTerm({ term });

  it("a do-not-translate term survives INTO the stored sister, and never as a token (AC 1, AC 2)", async () => {
    await dnt("Quarkino");
    const outcome = await translate(sourceId);
    expect(outcome.status).toBe("COMPLETED");

    // What the provider SAW carried no brand — the protection is real.
    expect(fake.calls[0]!.texts.join(" ")).not.toContain("Quarkino");

    // What was STORED carries the brand and no token residue — the assertion
    // the AC insists on, made against the returned text.
    const data = (await sisterOf(sourceId)).data as Record<string, string>;
    expect(data.headline).toBe("fa:A Quarkino coat");
    expect(data.body).toBe("fa:Made by Quarkino.");
    expect(JSON.stringify(data)).not.toMatch(/⟦\d+⟧/u);
  });

  it("restores a term the provider duplicated, in every position (AC 2)", async () => {
    await dnt("Quarkino");
    fake.behaviour = "duplicate";
    await translate(sourceId);
    const data = (await sisterOf(sourceId)).data as Record<string, string>;
    // The sentence came back twice, so the term must appear twice — exact
    // restoration where the provider put the tokens, not where we sent them.
    expect(data.headline!.match(/Quarkino/g)).toHaveLength(2);
    expect(data.headline).not.toMatch(/⟦\d+⟧/u);
  });

  it("fails the field — and so the sister — when the provider mangles the protection (AC 3)", async () => {
    await dnt("Quarkino");
    fake.behaviour = "drop-token";
    const outcome = await translate(sourceId);

    expect(outcome.status).toBe("FAILED");
    // Recorded and surfaced, per field: an operator sees WHICH field lost the
    // brand, not a silently accepted translation.
    expect(outcome.results).toContainEqual({
      locale: "fa",
      path: "headline",
      ok: false,
      errorClass: "glossary_violation",
    });
    // And nothing was written — all of the sister or none of it.
    const sisters = await prisma.entry.findMany({
      where: { id: { not: sourceId }, contentTypeId: typeId },
    });
    expect(sisters).toEqual([]);
  });

  it("substitutes the FIXED target for the locale that has one (AC 4)", async () => {
    await glossary.createGlossaryTerm({ term: "Quarkino", targets: { fa: "کوارکینو" } });
    await translate(sourceId);
    const data = (await sisterOf(sourceId)).data as Record<string, string>;
    expect(data.headline).toBe("fa:A کوارکینو coat");
    expect(data.headline).not.toContain("Quarkino");
  });

  it("hands a hint-taking vendor the glossary, and STILL verifies its answer (AC 1)", async () => {
    await prisma.automationProvider.updateMany({
      where: { key: "fake" },
      data: { providerKey: "fake_hints" },
    });
    await glossary.createGlossaryTerm({ term: "Quarkino", targets: { fa: "کوارکینو" } });

    // Compliant vendor: hints arrive, text passes verification.
    const ok = await translate(sourceId);
    expect(ok.status).toBe("COMPLETED");
    expect(hinted.calls[0]!.hints).toEqual([{ term: "Quarkino", target: "کوارکینو" }]);
    expect(((await sisterOf(sourceId)).data as Record<string, string>).headline).toContain(
      "کوارکینو",
    );

    // A vendor that IGNORES its own glossary feature is caught on the way
    // back — the case the AC names.
    hinted.behaviour = "ignore";
    const second = await makeEntry("coat-2", { headline: "A Quarkino coat", body: "Plain." });
    const bad = await translate(second);
    expect(bad.status).toBe("FAILED");
    expect(
      bad.results.some((r) => r.path === "headline" && r.errorClass === "glossary_violation"),
    ).toBe(true);
  });

  it("🔴 a glossary change stops the memory serving pre-glossary units (AC 5)", async () => {
    // Teach the memory under revision 0.
    await translate(sourceId);
    const sister = await sisterOf(sourceId);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: sister.id } });
    await updateEntryForAdmin(
      sister.id,
      { data: { ...(row.data as Record<string, unknown>), headline: "کت کوارکینو" } },
      editorId,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );

    // Served while the glossary is unchanged.
    const second = await makeEntry("coat-2", { headline: "A Quarkino coat", body: "B2." });
    await translate(second);
    expect(fake.calls.at(-1)!.keys).toEqual(["body"]);

    // The glossary changes. The unit was approved under the old one.
    await glossary.createGlossaryTerm({ term: "Aria" });
    const third = await makeEntry("coat-3", { headline: "A Quarkino coat", body: "B3." });
    await translate(third);
    // The headline is bought again — the stale unit served nobody.
    expect(fake.calls.at(-1)!.keys).toEqual(["headline", "body"]);

    // A fresh approval under the NEW revision serves again.
    const thirdSister = await sisterOf(third);
    const thirdRow = await prisma.entry.findUniqueOrThrow({ where: { id: thirdSister.id } });
    await updateEntryForAdmin(
      thirdSister.id,
      { data: { ...(thirdRow.data as Record<string, unknown>), headline: "کت تازه" } },
      editorId,
      rootAccess({ organizationId: ROOT_ORGANIZATION_ID }),
      { humanEdit: true },
    );
    const fourth = await makeEntry("coat-4", { headline: "A Quarkino coat", body: "B4." });
    await translate(fourth);
    expect(fake.calls.at(-1)!.keys).toEqual(["body"]);
    expect(((await sisterOf(fourth)).data as Record<string, string>).headline).toBe("کت تازه");
  });

  it("scopes the glossary to its organisation (AC 6)", async () => {
    await dnt("Quarkino");
    const other = await prisma.organization.create({ data: { key: "acme-g", name: "Acme" } });
    expect((await glossary.compiledGlossaryFor(other.id)).entries).toEqual([]);
    expect((await glossary.compiledGlossaryFor(ROOT_ORGANIZATION_ID)).entries).toHaveLength(1);
  });

  it("advances the revision on every write — once per import, and on delete (AC 5's counter)", async () => {
    const rev = () => glossary.glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    // RELATIVE, because the counter is deliberately monotonic: the root
    // organisation row outlives the test reset, and only inequality against a
    // unit's stamp ever matters.
    const base = await rev();
    const created = await glossary.createGlossaryTerm({ term: "Quarkino" });
    expect(await rev()).toBe(base + 1);
    await glossary.updateGlossaryTerm(created.id, { targets: { fa: "کوارکینو" } });
    expect(await rev()).toBe(base + 2);
    // An import is ONE change somebody made, not one per row.
    const imported = await glossary.importGlossaryTerms({
      rows: [
        { term: "Quarkino", targets: { fa: "کوارکینوی نو" } },
        { term: "Aria" },
        { term: "Merino" },
      ],
    });
    expect(imported).toEqual({ created: 2, updated: 1 });
    expect(await rev()).toBe(base + 3);
    // A DELETE is a change too — max(updatedAt) could never see this one.
    await glossary.deleteGlossaryTerm(created.id);
    expect(await rev()).toBe(base + 4);
  });

  it("🔴 #985 — a write that changes NOTHING leaves the revision alone", async () => {
    // The revision is not a modification counter. It is what invalidates this
    // organisation's ENTIRE translation memory: `TranslationUnit.glossaryRevision`
    // is compared against it, and a unit approved under an older one is stale
    // and is not served. Advancing it discards every translation the tenant
    // has paid a human to approve.
    //
    // `PATCH {}` used to advance it — the update wrote nothing and the bump ran
    // anyway — so a caller retrying a partial form, or a panel saving a dialog
    // nobody touched, threw the memory away and got a 200.
    const rev = () => glossary.glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const created = await glossary.createGlossaryTerm({
      term: "Quarkino",
      targets: { fa: "کوارکینو" },
    });
    const base = await rev();

    // AC1 — an empty PATCH. A no-op, not a 400 (AC5): retrying a partial form
    // is the ordinary thing a client does.
    const empty = await glossary.updateGlossaryTerm(created.id, {});
    expect(empty.term).toBe("Quarkino");
    expect(await rev(), "an empty PATCH discarded the memory").toBe(base);

    // AC2 — a PATCH whose values EQUAL the stored ones. The same event with a
    // different spelling, so the same answer: what the revision means is "the
    // compiled glossary changed", and it did not.
    await glossary.updateGlossaryTerm(created.id, {
      term: "Quarkino",
      targets: { fa: "کوارکینو" },
    });
    expect(await rev(), "an identical PATCH discarded the memory").toBe(base);

    // Key ORDER is not a change either — the column is `jsonb` and Postgres
    // normalises it (by key length, then bytewise), so an order-sensitive
    // comparison reports a difference every time a caller types the locales in
    // an order the database does not keep.
    //
    // 🔴 The order below is chosen for the SABOTAGE, not for the feature. The
    // first version of this re-sent `{ en, fa }` — which is exactly what
    // Postgres stores `{ fa, en }` as — so a `JSON.stringify` comparison
    // matched and the scenario stayed green under a deliberately broken
    // predicate. `{ fa, en }` is the spelling that does NOT match storage, and
    // it is the only one that can tell the two implementations apart.
    await glossary.updateGlossaryTerm(created.id, {
      targets: { fa: "کوارکینو", en: "Quarkino" },
    });
    expect(await rev(), "adding a locale IS a change").toBe(base + 1);
    await glossary.updateGlossaryTerm(created.id, {
      targets: { fa: "کوارکینو", en: "Quarkino" },
    });
    expect(await rev(), "re-sending the same targets in the order the caller typed").toBe(base + 1);

    // AC3 — a real change still advances it, exactly once.
    await glossary.updateGlossaryTerm(created.id, { targets: { fa: "کوارکینوی نو" } });
    expect(await rev()).toBe(base + 2);
  });

  it("🔴 #985's sweep — re-importing an unchanged file leaves the revision alone", async () => {
    // The same shape, found by AC4's sweep rather than reported. Re-uploading a
    // file is what an operator does after a failed import or a browser
    // refresh, and the row count alone cannot tell a re-upload from a change —
    // which is why `targets` is now selected in the pre-read.
    const rev = () => glossary.glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const rows = [
      { term: "Quarkino", targets: { fa: "کوارکینو" } },
      { term: "Aria", targets: { fa: "آریا" } },
    ];
    await glossary.importGlossaryTerms({ rows });
    const base = await rev();

    expect(await glossary.importGlossaryTerms({ rows })).toEqual({ created: 0, updated: 0 });
    expect(await rev(), "a re-upload of the same file discarded the memory").toBe(base);

    // One differing row in the file is still one change.
    await glossary.importGlossaryTerms({
      rows: [rows[0]!, { term: "Aria", targets: { fa: "آریای نو" } }],
    });
    expect(await rev()).toBe(base + 1);
  });

  it("refuses a duplicate term and an oversized import by message key", async () => {
    await glossary.createGlossaryTerm({ term: "Quarkino" });
    await expect(glossary.createGlossaryTerm({ term: "Quarkino" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(
      glossary.importGlossaryTerms({
        rows: Array.from({ length: 501 }, (_, i) => ({ term: `t-${i}` })),
      }),
    ).rejects.toBeInstanceOf(BadRequestError);
  });
});
