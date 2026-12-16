import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OWNER_TYPES,
  fieldSetKeyFor,
  ownerTypeProblems,
} from "../../src/services/media/attachments/groups.js";
import { specsForMembers } from "../../src/services/media/attachments/metadata.js";
import { parseFieldSetMembers } from "../../src/services/fields/field-set.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { DEFAULT_REFERENCE_CONTEXT, type ReferenceTx } from "../../src/data/reference/define.js";
import { KERNEL } from "../../src/modules/kernel/module.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Attachment metadata is a field set, validated by the ONE engine
 * (M60 T60.10, #211).
 *
 * The behaviour lives in `test/integration/attachment-metadata.test.ts`. What is
 * here is the half a behavioural test cannot see: that there is no second
 * validator, that a binding cannot promise a shape nothing enforces, and that
 * the privacy map and the group registry cannot drift apart.
 */

const REPO_ROOT = join(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

describe("the binding is declared, not improvised", () => {
  it("accepts the shipped registry", () => {
    expect(ownerTypeProblems(OWNER_TYPES)).toEqual([]);
  });

  it("refuses a field set bound to a group the type does not declare", () => {
    const problems = ownerTypeProblems([
      { key: "case", groups: ["document"], fieldSets: { invoice: "x" }, reason: "probe" },
    ]);
    // Dead on arrival: nothing would ever resolve it, so the shape it promises
    // would never be enforced — declared and unreachable, which is the failure
    // mode this repository has paid for repeatedly.
    expect(problems).toEqual(['"case": binds a field set to "invoice", which it does not declare']);
  });

  it("refuses a field set on a DYNAMIC owner type", () => {
    const problems = ownerTypeProblems([
      { key: "entry", groups: [], dynamic: true, fieldSets: { hero: "x" }, reason: "probe" },
    ]);
    // An entry's shape is its content field's `fieldSetKey`. A second answer
    // here would be a second opinion about the same fact.
    //
    // TWO problems, and both are worth reporting rather than the first: a
    // dynamic type declares no groups, so the binding is also dead. The guard
    // that names every problem at once is `catalog.ts`'s shape, and this is why
    // it is worth the extra line — "fix that and re-run" twice is how a
    // declaration ends up half-corrected.
    expect(problems).toEqual([
      '"entry": is dynamic, so its metadata shape comes from the content field\'s own fieldSetKey rather than from here',
      '"entry": binds a field set to "hero", which it does not declare',
    ]);
  });

  it("refuses a personal-metadata claim about a group with no shape", () => {
    const problems = ownerTypeProblems([
      { key: "case", groups: ["document"], personalMetadata: ["document"], reason: "probe" },
    ]);
    expect(problems).toEqual([
      '"case.document": claims personal metadata but binds no field set — a claim about a shape that does not exist',
    ]);
  });

  it("resolves a static binding and never a dynamic one", () => {
    expect(fieldSetKeyFor("inventory_item", "certificate")).toBe("certificate_details");
    expect(fieldSetKeyFor("inventory_item", "nonexistent")).toBeUndefined();
    // `entry` is dynamic: its shape comes from the content model, and asking
    // here must not answer with a stale second copy.
    expect(fieldSetKeyFor("entry", "gallery")).toBeUndefined();
  });

  it("the shipped binding is reachable — the install creates the set it names", async () => {
    // The counterpart of the two guards above. They stop a binding naming a
    // group that does not exist; this stops one naming a field set that does
    // not, which no boot guard can see because the set is a row.
    // Since M71 T71.3 the install writes it through the kernel's reference
    // data, so the answer is that definition's rows, not a source file's text.
    const definition = KERNEL.contributes.referenceData?.find(
      (candidate) => candidate.key === "media.attachment-field-sets",
    );
    const rows = await definition!.rows(DEFAULT_REFERENCE_CONTEXT, {} as ReferenceTx);
    const created = new Set(rows.map((row) => row.key));
    const bound = OWNER_TYPES.flatMap((def) =>
      Object.values(def.fieldSets ?? {}).map((setKey) => `${def.key} → ${setKey}`),
    );
    expect(bound.length).toBeGreaterThan(0);
    expect(bound.filter((binding) => !created.has(binding.split(" → ")[1]!))).toEqual([]);
  });
});

describe("🔒 the privacy map and the group registry cannot drift apart (AC 4)", () => {
  it("no group claims personal metadata while Attachment says it holds none", () => {
    const claimed = OWNER_TYPES.flatMap((def) =>
      (def.personalMetadata ?? []).map((group) => `${def.key}.${group}`),
    );
    // `personal-data.ts` classifies `Attachment` as `holds: "none"`, and its
    // argument is entirely about `ownerId` — no declared owner type is a person.
    // Metadata is a SECOND way for this row to name one, and the map has no
    // shape for a table that is personal only when a sibling column says so.
    //
    // So the two are pinned. Binding a set that holds personal data fails here
    // until the classification is changed to match, which is the conversation
    // that should happen at that moment rather than silently.
    if (personalData().Attachment?.holds !== "personal") {
      expect(
        claimed,
        "these groups claim personal metadata while `personal-data.ts` says Attachment holds none",
      ).toEqual([]);
    }
  });

  it("Attachment's classification still rests on the argument it states", () => {
    // Non-vacuity for the pin above: if this entry ever stops being `none`, the
    // guard's `if` stops guarding and the test would pass silently.
    expect(personalData().Attachment?.holds).toBe("none");
  });
});

describe("🔴 one mechanism, asserted structurally (AC 3)", () => {
  const metadata = read("src/services/media/attachments/metadata.ts");

  it("hands every value to the shared engine", () => {
    expect(metadata).toContain("validateFieldValue");
    expect(metadata).toContain("resolveHiddenFields");
  });

  it("contains no validation of its own", () => {
    // The entire justification for this task is that an attachment's
    // "photographer" and a gallery item's are ONE mechanism. A small private
    // validator here would leave that unmet while every behavioural test
    // passed — which is why this is asserted structurally rather than by
    // feeding it values and liking the answers.
    //
    // The patterns are the shapes a hand-rolled checker takes: a type switch, a
    // length or format test, a regex over a value.
    const forbidden = [
      /switch\s*\(\s*\w*\.?type\s*\)/,
      /typeof\s+\w+\s*===\s*"(string|number|boolean)"/,
      /\.(minLength|maxLength|pattern)\b/,
      /new RegExp\(/,
    ];
    for (const pattern of forbidden) {
      expect(pattern.test(metadata), `metadata.ts looks like a second validator: ${pattern}`).toBe(
        false,
      );
    }
  });

  it("is the only place attachment metadata is validated", () => {
    // A second module doing this job is the same defect one file over. The
    // service must reach the engine THROUGH this module, not around it.
    const service = read("src/services/media/attachments/attachment.service.ts");
    expect(service).toContain("validateAttachmentMetadata");
    expect(service).not.toContain("validateFieldValue");
  });
});

describe("a set's members become engine specs, not a private shape", () => {
  it("converts a legacy enum member type to a registry key", () => {
    // A stored member may name `TEXT`; the engine knows `text`. Content already
    // converts its own, and a spec member that did not was one of the three
    // latent defects M58 T58.4 uncovered — the same mistake, one surface over.
    const specs = specsForMembers(
      parseFieldSetMembers([{ key: "issuer", label: "Issued by", type: "TEXT" }]),
    );
    expect(specs[0]?.type).toBe("text");
  });

  it("carries a member's condition through to the engine", () => {
    const specs = specsForMembers(
      parseFieldSetMembers([
        { key: "issuer", label: "Issued by", type: "text" },
        {
          key: "reference",
          label: "Reference",
          type: "text",
          visibleWhen: { field: "issuer", equals: "atelier" },
        },
      ]),
    );
    expect(specs[1]?.visibleWhen).toEqual({ field: "issuer", equals: "atelier" });
  });
});
