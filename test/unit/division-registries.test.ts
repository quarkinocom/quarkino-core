import { describe, expect, it } from "vitest";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { retentionPolicy } from "../../src/services/retention/policy.js";
import { REFERENCE_DATA, scopingColumns } from "../../src/services/authz/scoped-tables.js";
import { trackedModels } from "../../src/services/history/registry.js";
import { translatableFields } from "../../src/services/i18n/translatable-registry.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models, and the translatable types are
// composed (M76 D76.4, T76.2): this file reads them with no app.
await composeFirstParty();

/**
 * What `Division` told the standing registries, and what it deliberately did
 * NOT (M54 T54.2 AC 6–9).
 *
 * The four registry tests already fail by name when a model is absent, so this
 * file does not re-prove that they have edges. It pins the ANSWERS, because two
 * of them are decisions a later reader would plausibly reverse:
 *
 *  - the tree is **instance** data, not organisation-scoped (AC 7);
 *  - a place holds **no** personal data, while an address's link to one does
 *    (AC 8) — and saying so is the point rather than leaving it obvious;
 *  - names are per-locale through `Translation`, so there are **no**
 *    `name_en` / `name_fa` columns (AC 6);
 *  - and it is deliberately absent from the change-history registry (AC 9).
 */

const SCHEMA = readSchemaSources();

/** The `model Division { … }` block, so an assertion cannot match another model's column. */
const DIVISION_BLOCK = /model Division \{[\s\S]*?\n\}/.exec(SCHEMA)?.[0] ?? "";

describe("Division's registry declarations (M54 T54.2)", () => {
  it("is a real block in the schema — the other assertions depend on finding it", () => {
    expect(DIVISION_BLOCK).toContain('@@map("divisions")');
  });

  // --- AC 7 ----------------------------------------------------------------

  it("AC7 — is instance data, not organisation-scoped: an organisation does not own Milan", () => {
    expect(scopingColumns()).not.toContain("Division");
    // And named in the list whose scoping would break the storefront QUIETLY —
    // a checkout would stop matching a shipping zone rather than fail.
    expect(REFERENCE_DATA).toContain("Division");
  });

  it("AC7 — so the leakage matrix correctly has no factory for it", () => {
    // Stated rather than assumed. The matrix derives its corpus from
    // `scopingColumns()`, and it fails on a STALE factory as well as a missing
    // one — so adding a `Division` factory "to be safe" would break it. The
    // guard that covers an instance-scoped model is a different rule with a
    // different corpus (#688).
    expect(scopingColumns().includes("Division")).toBe(false);
  });

  // --- AC 8 ----------------------------------------------------------------

  it("AC8 — a place is not personal data, and the entry says why", () => {
    const entry = personalData().Division;
    expect(entry).toBeDefined();
    expect(entry!.holds).toBe("none");
    // A `holds: none` with no argument is a model nobody looked at. This one
    // has to explain itself because the neighbouring `Address` is personal in
    // every column, and the difference between them is the whole decision.
    expect((entry as { because?: string }).because?.length ?? 0).toBeGreaterThan(30);
  });

  it("AC8 — the LINK to a place stays personal, on Address", () => {
    // The other half of the same decision. If this ever flips, a person's
    // export loses where they live.
    expect(personalData().Address!.holds).toBe("personal");
  });

  // --- AC 9 ----------------------------------------------------------------

  it("AC9 — retention answers, and the answer is retained with its reason", () => {
    const entry = retentionPolicy().Division;
    expect(entry).toBeDefined();
    expect(entry!.class).toBe("retained");
    // `retained` is the default and needs no defence in general — but this one
    // carries a note anyway, because "geography does not expire" is exactly the
    // kind of thing somebody adds a purge window to on a disk-space afternoon.
    expect((entry as { note?: string }).note?.length ?? 0).toBeGreaterThan(30);
  });

  it("AC9 — change history answers by deliberate ABSENCE, which is what opt-in means", () => {
    // `history/registry.ts` is opt-in — six models, and its own test refuses an
    // entry for a model the schema lacks but never demands one. The answer for
    // a place is that its edits are not audit-answerable: the operator action
    // that matters is recorded by the admin surface's own audit trail, and a
    // history table over a gazetteer is the largest table nobody reads.
    const tracked = Object.values(trackedModels()).map((m) => m.model);
    expect(tracked).not.toContain("Division");
  });

  // --- AC 6 ----------------------------------------------------------------

  it("AC6 — names are per-locale through Translation, registered as an entity type", () => {
    expect(translatableFields("division")).toEqual([{ field: "name", maxLength: 200 }]);
  });

  it("AC6 — and there are NO per-language name columns", () => {
    // Quark carried `title_en` / `title_fa`. Two languages hard-coded is how a
    // third becomes a migration plus every reader, and it is the shape M27
    // exists to have replaced.
    expect(DIVISION_BLOCK).not.toMatch(/name_en|name_fa|nameEn|nameFa|titleEn|titleFa/);
    // The base column is there, and it is one column.
    expect(DIVISION_BLOCK).toMatch(/^\s+name\s+String$/m);
  });
});
