import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { assertSurfaceAllows } from "../../src/services/fields/guard.js";
import { typesForSurface, getFieldType } from "../../src/services/fields/registry.js";
import { FIELD_SURFACES } from "../../src/services/fields/types.js";
import type { FieldTypeDefinition } from "../../src/services/fields/types.js";

/**
 * A field type can be retired without breaking what already uses it
 * (M58 T58.1, #194).
 *
 * The mechanism M35's own four-enum retirement wanted and did not have. The
 * enums had to go, every instance had definitions naming them, and there was no
 * way to say "stop choosing this" that did not also mean "the existing ones stop
 * working". Deprecation is that sentence: refused at DEFINITION WRITE time and
 * nowhere else, so an instance with a thousand rows of the retired type keeps
 * serving all of them.
 *
 * ## Why the registry is injected here
 *
 * Nothing in the shipped registry is deprecated, and that is correct — T58.1
 * delivers the mechanism, and choosing which type to retire is product policy,
 * not a side effect of building the switch. A mechanism whose only evidence is
 * that it compiles is not evidence, so `assertSurfaceAllows` takes a lookup
 * seam, the same device `buildRegistryForTests` already is.
 *
 * The seam does NOT weaken AC 5: the structural test below reads the source of
 * every surface and asserts that none of them implements a deprecation check of
 * its own, which is a claim about the shipped code and not about the fixture.
 */
const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** A real definition, retired. Everything else about it is untouched. */
function retired(key: string, deprecated: FieldTypeDefinition["deprecated"]) {
  const real = getFieldType(key);
  if (!real) throw new Error(`the registry has no "${key}" to base a fixture on`);
  return { ...real, deprecated } satisfies FieldTypeDefinition;
}

/** A lookup that answers with the retired fixture for `key` and the real registry otherwise. */
const registryWith = (key: string, deprecated: FieldTypeDefinition["deprecated"]) => {
  const fixture = retired(key, deprecated);
  return (lookedUp: string) => (lookedUp === key ? fixture : getFieldType(lookedUp));
};

const REASON = "it stores its options in a shape the panel can no longer render.";

describe("a retired field type (T58.1)", () => {
  it("🔴 AC 2 — a NEW definition naming it is refused on every surface, naming the replacement", () => {
    // Every surface, from the declaration rather than from a list here: a
    // sixth surface added later must not be able to arrive without this.
    const lookup = registryWith("text", { reason: REASON, replacedBy: "textarea" });

    for (const surface of FIELD_SURFACES) {
      // `text` is on all five today; skip any surface that does not take it, so
      // this asserts deprecation rather than the allow-list.
      if (!typesForSurface(surface, { includeDeprecated: true }).some((t) => t.key === "text")) {
        continue;
      }
      let thrown: unknown;
      try {
        assertSurfaceAllows(surface, "text", "type", lookup);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `${surface} accepted a retired type`).toBeDefined();
      const details = JSON.stringify(thrown);
      expect(details, `${surface}'s refusal must name the replacement`).toContain("textarea");
      expect(details).toContain("type_deprecated");
    }
  });

  it("AC 4 — a retirement with no successor is accepted, and says so instead", () => {
    // Sometimes there is no replacement, and naming a near-miss to fill the
    // field is worse than saying so: it sends an author to a type that does not
    // do what they need.
    const lookup = registryWith("text", { reason: REASON });

    expect(() => assertSurfaceAllows("content", "text", "type", lookup)).toThrow();
    let thrown: unknown;
    try {
      assertSurfaceAllows("content", "text", "type", lookup);
    } catch (error) {
      thrown = error;
    }
    const details = JSON.stringify(thrown);
    // The other message key — not the "use X instead" one with an empty slot.
    expect(details).toContain("field.type_deprecated");
    expect(details).not.toContain("type_deprecated_use");
    expect(details, "the reason has to travel with the refusal").toContain("panel can no longer");
  });

  it("AC 1 — a type that is NOT retired is unaffected, and so is validation", () => {
    // The failure this whole task has to avoid: a deprecation that also stops
    // the type validating turns a soft retirement into a data outage.
    const lookup = registryWith("text", { reason: REASON });

    expect(() => assertSurfaceAllows("content", "textarea", "type", lookup)).not.toThrow();
    // …and the retired type itself still validates. Reads, writes and rendering
    // are untouched by design: the gate is at definition-write time only.
    const definition = retired("text", { reason: REASON });
    expect(typeof definition.validate).toBe("function");
    const result = definition.validate(
      { key: "k", type: "text", required: false, config: {} } as never,
      "still works",
      {} as never,
    );
    expect(result.ok, "a retired type must keep validating existing values").toBe(true);
  });

  it("🔴 AC 6 — typesForSurface hides retired types by default and can be asked for them", () => {
    // The default is the load-bearing half: this function's caller is a panel
    // building the menu an author picks from, and offering a type the write
    // path is about to refuse produces an error the author cannot act on.
    for (const surface of FIELD_SURFACES) {
      const offered = typesForSurface(surface);
      const all = typesForSurface(surface, { includeDeprecated: true });
      expect(
        offered.every((type) => !type.deprecated),
        `${surface} offers a retired type`,
      ).toBe(true);
      expect(all.length).toBeGreaterThanOrEqual(offered.length);
    }
  });

  it("nothing is retired yet, and that is deliberate", () => {
    // T58.1 delivers the mechanism. Choosing what to retire is product policy,
    // and a task that quietly retired something to give itself a fixture would
    // be making that decision in a commit message. When the first real
    // deprecation lands this assertion is the one that has to be edited, which
    // is the right place for somebody to stop and think.
    const retiredTypes = FIELD_SURFACES.flatMap((surface) =>
      typesForSurface(surface, { includeDeprecated: true }).filter((type) => type.deprecated),
    );
    expect(retiredTypes.map((type) => type.key)).toEqual([]);
  });

  it("🔴 AC 5 — the refusal lives in ONE place, and no surface has its own", () => {
    // The claim the seam above could otherwise weaken, made against the shipped
    // source rather than against the fixture. A surface that grew its own check
    // would pass every behavioural test here and drift the day the shared one
    // changed.
    const offenders = sourceFiles(SRC)
      .map((path) => ({
        name: relative(SRC, path).split(sep).join("/"),
        text: readFileSync(path, "utf8"),
      }))
      .filter(({ name }) => name !== "services/fields/guard.ts")
      // Reading `deprecated` is fine and expected — `registry.ts` FILTERS on it,
      // which is AC 6's job. What may not happen twice is REFUSING on it, so the
      // rule is the pairing with a `ValidationError`: that is the shape of a
      // second gate, and it is what would drift when the shared one changed.
      .filter(({ text }) => /\.deprecated\b/.test(text) && /ValidationError/.test(text))
      .map(({ name }) => name);

    expect(
      offenders,
      "these read a type's `deprecated` and refuse on their own. The check belongs in " +
        "`assertSurfaceAllows`, which every surface already reaches when a definition is " +
        "written — a second one is a place to forget:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("the structural check can fail — it is not a scan over an empty corpus", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(400);
    // The guard itself matches the pattern the rule looks for, which is why it
    // is the one exemption. Without this, a typo in the regex would produce an
    // empty offender list indistinguishable from a clean result.
    const guard = files.find((path) => path.endsWith(join("services", "fields", "guard.ts")));
    expect(guard).toBeDefined();
    const text = readFileSync(guard!, "utf8");
    expect(/\.deprecated\b/.test(text) && /ValidationError/.test(text)).toBe(true);
  });
});
