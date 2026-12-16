import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hasFieldType } from "../../src/services/fields/registry.js";
import { surfaceAccepts } from "../../src/services/fields/registry.js";
import { toRegistryKey } from "../../src/services/fields/legacy.js";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import { legacyVerdict } from "../helpers/field-parity-legacy.js";
import {
  knobsUsed,
  normalise,
  OMITTED,
  PARITY_RESOLUTION,
  PARITY_SURFACES,
  probeId,
  probesFor,
  registrySpec,
  SURFACE_ENUMS,
  SURFACE_KNOBS,
  type ParityProbe,
  type ParitySurface,
  type Verdict,
} from "../helpers/field-parity.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The parity suite (M35 T35.1e).
 *
 * Four validators became one engine. This is the only thing standing between
 * that sentence and a silent change to what a live endpoint accepts.
 *
 * It is built the way the milestone's own test note demands: the baseline in
 * `test/fixtures/field-parity-baseline.json` was captured from the FOUR OLD
 * VALIDATORS, before any of them delegated to the registry, by
 * `test/helpers/field-parity-legacy.ts`. A parity suite written after the port
 * only proves the port agrees with itself; a recorded baseline cannot be talked
 * round afterwards.
 *
 * Two readers answer to one table of decided changes, the way M34's
 * `personal-data.ts` has one map read by both the export and the erasure:
 *
 * 1. **The engine** must reproduce the baseline exactly, except at the ids
 *    listed in `DELIBERATE_CHANGES`, where it must produce the recorded new
 *    answer — not merely "something different".
 * 2. **The four surface entry points** must produce either the baseline (before
 *    the port) or the decided answer (after it), and nothing else. That holds
 *    on both sides of the migration, which is what lets one suite guard it.
 *
 * The corpus is generated from the four ENUMS, so a value added to any of them
 * and left unmapped fails here rather than defaulting during a migration —
 * T35.1e AC5, made mechanical.
 */

const BASELINE_PATH = fileURLToPath(
  new URL("../fixtures/field-parity-baseline.json", import.meta.url),
);
const BASELINE = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, Verdict>;

/** Why a difference is allowed. A code with no prose here is not a decision. */
const CHANGE_REASONS: Record<string, string> = {
  D4: "One definition of 'not provided'. The four validators each had their own: settings did not count an empty array (so `[]` reached `Number('')` and was stored as the number zero), and content refused an empty string for a boolean while forms read it as unticked. The engine asks the question once.",
  D5: "The checkbox wire encodings. A ticked HTML checkbox posts `on`; the form validator read that as `false` and recorded a yes as a no with no error. `on`/`off`/`1`/`0`/`yes`/`no` are now values, and anything unrecognised is refused rather than answered on the sender's behalf. Approved 2026-08-27.",
  D8: "A duplicate in a set is refused. Specs silently deduplicated and the other two stored the repeat. JSON Schema's `uniqueItems` is a constraint, not a rewrite. Approved 2026-08-27.",
  D9: "One RFC 3339 date rule, which is the one content already applied. The form validator's `Date.parse` accepted `3/4/2020`, which is the third of April or the fourth of March depending on who reads it. Approved 2026-08-27.",
  D13: "`required` on a boolean means the value must be TRUE. The form refused an unticked box; content and specs refused an ABSENT value but accepted an explicit `false` — and D5 records that those are the same wire, so 'must be present' cannot be asked of a checkbox. The form's reading is the consent gate and the stricter of the two, so nothing previously refused is now accepted. Found by this harness, not by the inventory.",
};

const DELIBERATE_CHANGES: Record<string, { d: string; after: Verdict }> = {
  "content/BOOLEAN/empty-string": { d: "D4", after: { accepted: true, value: false } },
  "content/BOOLEAN/blank-string": { d: "D4", after: { accepted: true, value: false } },
  "content/BOOLEAN/empty-array": { d: "D4", after: { accepted: true, value: false } },
  "content/BOOLEAN/number-zero": { d: "D5", after: { accepted: true, value: false } },
  "content/BOOLEAN/checkbox-on": { d: "D5", after: { accepted: true, value: true } },
  "content/BOOLEAN/checkbox-off": { d: "D5", after: { accepted: true, value: false } },
  "content/BOOLEAN/one": { d: "D5", after: { accepted: true, value: true } },
  "content/BOOLEAN/zero": { d: "D5", after: { accepted: true, value: false } },
  "content/BOOLEAN/yes": { d: "D5", after: { accepted: true, value: true } },
  "content/BOOLEAN/required-false": { d: "D13", after: { accepted: false, value: null } },
  "content/MULTISELECT/duplicate": { d: "D8", after: { accepted: false, value: null } },
  "form/MULTISELECT/duplicate": { d: "D8", after: { accepted: false, value: null } },
  "form/CHECKBOX/numeric-string": { d: "D5", after: { accepted: false, value: null } },
  "form/CHECKBOX/object": { d: "D5", after: { accepted: false, value: null } },
  "form/CHECKBOX/checkbox-on": { d: "D5", after: { accepted: true, value: true } },
  "form/CHECKBOX/one": { d: "D5", after: { accepted: true, value: true } },
  "form/CHECKBOX/yes": { d: "D5", after: { accepted: true, value: true } },
  "form/CHECKBOX/gibberish": { d: "D5", after: { accepted: false, value: null } },
  "form/DATE/numeric-string": { d: "D9", after: { accepted: false, value: null } },
  "form/DATE/number-zero": { d: "D9", after: { accepted: false, value: null } },
  "form/DATE/slashes": { d: "D9", after: { accepted: false, value: null } },
  "form/DATE/words": { d: "D9", after: { accepted: false, value: null } },
  "spec/BOOLEAN/required-false": { d: "D13", after: { accepted: false, value: null } },
  "spec/MULTISELECT/duplicate": { d: "D8", after: { accepted: false, value: null } },
  "setting/TEXT/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/TEXTAREA/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/NUMBER/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/BOOLEAN/empty-string": { d: "D4", after: { accepted: true, value: null } },
  "setting/BOOLEAN/blank-string": { d: "D4", after: { accepted: true, value: null } },
  "setting/BOOLEAN/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/BOOLEAN/number-zero": { d: "D5", after: { accepted: true, value: false } },
  "setting/BOOLEAN/checkbox-on": { d: "D5", after: { accepted: true, value: true } },
  "setting/BOOLEAN/checkbox-off": { d: "D5", after: { accepted: true, value: false } },
  "setting/BOOLEAN/one": { d: "D5", after: { accepted: true, value: true } },
  "setting/BOOLEAN/zero": { d: "D5", after: { accepted: true, value: false } },
  "setting/BOOLEAN/yes": { d: "D5", after: { accepted: true, value: true } },
  "setting/URL/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/EMAIL/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/PHONE/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/IMAGE/empty-array": { d: "D4", after: { accepted: true, value: null } },
  "setting/SELECT/empty-array": { d: "D4", after: { accepted: true, value: null } },
};

/**
 * Enum values added AFTER the baseline was captured.
 *
 * The record says what the four validators did. A value none of them ever saw
 * has no "before" to compare against, and inventing one would be writing the
 * baseline forwards — the exact thing it exists to prevent. Each entry states
 * why the value is new, and the engine's behaviour for it is asserted by that
 * feature's own tests rather than pretended to be a preserved one.
 */
const ADDED_AFTER_BASELINE: Readonly<Record<string, string>> = {
  "spec/GROUP":
    "M35 T35.2b — a spec row that carries more than one typed value. No spec " +
    "validator ever accepted a GROUP, so there is nothing it used to do; " +
    "`spec-group.test.ts` asserts what it does now.",
};

function addedAfterBaseline(surface: string, enumValue: string): boolean {
  return `${surface}/${enumValue}` in ADDED_AFTER_BASELINE;
}

interface Case {
  id: string;
  surface: ParitySurface;
  enumValue: string;
  probe: ParityProbe;
}

/** Every comparison the corpus generates, derived from the enums. */
function allCases(): Case[] {
  const cases: Case[] = [];
  for (const surface of PARITY_SURFACES) {
    const knobs = new Set(SURFACE_KNOBS[surface]);
    for (const enumValue of SURFACE_ENUMS[surface]) {
      for (const probe of probesFor(toRegistryKey(enumValue, surface))) {
        // A probe needing a knob this surface never had is not a difference,
        // it is a capability the merge adds (D2, D3).
        if (knobsUsed(probe).some((knob) => !knobs.has(knob))) continue;
        if (addedAfterBaseline(surface, enumValue)) continue;
        cases.push({ id: probeId(surface, enumValue, probe), surface, enumValue, probe });
      }
    }
  }
  return cases;
}

const CASES = allCases();

function engineVerdict(c: Case): Verdict {
  const outcome = validateFieldValue(registrySpec(c.surface, c.enumValue, c.probe), c.probe.raw, {
    resolution: PARITY_RESOLUTION,
  });
  if (!outcome.ok) return { accepted: false, value: null };
  if ("omit" in outcome) return { accepted: true, value: OMITTED };
  return { accepted: true, value: normalise(outcome.value) };
}

/** The recorded old verdict. A missing id means the corpus grew past the record. */
function baselineFor(id: string): Verdict {
  const verdict = BASELINE[id];
  if (!verdict) throw new Error(`No baseline for "${id}" — capture it before trusting the port.`);
  return verdict;
}

/** What the engine must say now: the baseline, unless a change was decided. */
function expected(id: string): Verdict {
  return DELIBERATE_CHANGES[id]?.after ?? baselineFor(id);
}

function same(a: Verdict, b: Verdict): boolean {
  return a.accepted === b.accepted && JSON.stringify(a.value) === JSON.stringify(b.value);
}

describe("field parity — the four enums are wholly mapped", () => {
  it("every enum value resolves to a registered type", () => {
    const unmapped: string[] = [];
    for (const surface of PARITY_SURFACES) {
      for (const enumValue of SURFACE_ENUMS[surface]) {
        if (!hasFieldType(toRegistryKey(enumValue, surface)))
          unmapped.push(`${surface}/${enumValue}`);
      }
    }
    expect(
      unmapped,
      "an enum value with no registry type would default during a migration",
    ).toEqual([]);
  });

  it("every enum value is allowed on the surface it came from", () => {
    const refused: string[] = [];
    for (const surface of PARITY_SURFACES) {
      for (const enumValue of SURFACE_ENUMS[surface]) {
        if (!surfaceAccepts(surface, toRegistryKey(enumValue, surface))) {
          refused.push(`${surface}/${enumValue}`);
        }
      }
    }
    expect(refused, "unification is not a licence to narrow either").toEqual([]);
  });

  it("gives every post-baseline enum value a reason, and every reason a value", () => {
    const surfaced = new Set<string>();
    for (const surface of PARITY_SURFACES) {
      for (const enumValue of SURFACE_ENUMS[surface]) surfaced.add(`${surface}/${enumValue}`);
    }
    const stale = Object.keys(ADDED_AFTER_BASELINE).filter((id) => !surfaced.has(id));
    // An exemption for a value no enum carries any more is an exemption that
    // has outlived its reason.
    expect(stale).toEqual([]);
  });

  it("every enum value has probes", () => {
    const bare: string[] = [];
    for (const surface of PARITY_SURFACES) {
      for (const enumValue of SURFACE_ENUMS[surface]) {
        if (probesFor(toRegistryKey(enumValue, surface)).length === 0)
          bare.push(`${surface}/${enumValue}`);
      }
    }
    expect(bare, "a type nobody probes is a type nobody ported").toEqual([]);
  });

  it("the committed baseline covers exactly the corpus", () => {
    const generated = CASES.map((c) => c.id).sort();
    const recorded = Object.keys(BASELINE).sort();
    // Add an enum value and this is where it lands: the baseline was captured
    // from code that no longer exists, so a missing id cannot be filled in.
    expect(recorded).toEqual(generated);
  });
});

describe("field parity — the engine against the recorded baseline", () => {
  it("reproduces every baseline verdict that was not deliberately changed", () => {
    const drifted: string[] = [];
    for (const c of CASES) {
      if (DELIBERATE_CHANGES[c.id]) continue;
      const now = engineVerdict(c);
      if (!same(now, baselineFor(c.id))) {
        drifted.push(
          `${c.id}: was ${JSON.stringify(baselineFor(c.id))}, now ${JSON.stringify(now)}`,
        );
      }
    }
    expect(drifted).toEqual([]);
  });

  it("produces the recorded new answer at every decided change", () => {
    const wrong: string[] = [];
    for (const id of Object.keys(DELIBERATE_CHANGES)) {
      const c = CASES.find((x) => x.id === id);
      if (!c) {
        wrong.push(`${id}: no such probe — a stale entry`);
        continue;
      }
      const now = engineVerdict(c);
      if (!same(now, expected(id))) {
        wrong.push(`${id}: decided ${JSON.stringify(expected(id))}, got ${JSON.stringify(now)}`);
      }
    }
    // "Different from before" is not the assertion. The table says what the new
    // answer IS, so a second unplanned change on the same probe still fails.
    expect(wrong).toEqual([]);
  });

  it("records no change that changes nothing", () => {
    const inert = Object.keys(DELIBERATE_CHANGES).filter((id) =>
      same(DELIBERATE_CHANGES[id]!.after, baselineFor(id)),
    );
    expect(inert, "an exemption for behaviour that never differed hides the next one").toEqual([]);
  });

  it("gives every change a documented reason, and uses every reason", () => {
    const undocumented = Object.entries(DELIBERATE_CHANGES)
      .filter(([, v]) => !CHANGE_REASONS[v.d])
      .map(([id, v]) => `${id} → ${v.d}`);
    expect(undocumented).toEqual([]);

    const used = new Set(Object.values(DELIBERATE_CHANGES).map((v) => v.d));
    const unused = Object.keys(CHANGE_REASONS).filter((code) => !used.has(code));
    expect(unused, "a reason nothing appeals to is a decision that was reverted").toEqual([]);
  });
});

describe("field parity — the surface entry points", () => {
  it("say either what they always said, or what was decided instead", async () => {
    const rogue: string[] = [];
    for (const c of CASES) {
      const now = await legacyVerdict(c.surface, c.enumValue, c.probe);
      const decided = DELIBERATE_CHANGES[c.id];
      const allowed = [baselineFor(c.id), ...(decided ? [decided.after] : [])];
      if (!allowed.some((v) => same(now, v))) {
        rogue.push(`${c.id}: got ${JSON.stringify(now)}, allowed ${JSON.stringify(allowed)}`);
      }
    }
    // Holds on both sides of the port: before it these ARE the old validators,
    // after it they are adapters over the engine. Either way nothing a caller
    // sees may move except where it was decided to.
    expect(rogue).toEqual([]);
  });
});
