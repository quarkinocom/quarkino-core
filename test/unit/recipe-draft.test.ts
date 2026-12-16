import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnswer, DRAFT_INSTRUCTIONS } from "../../src/recipes/draft.js";

/**
 * The parts of a drafted recipe (#1270) that need no database: reading the
 * model's answer, and the two rules the flow stands on, held to the source.
 * `test/integration/recipe-draft.test.ts` runs the flow.
 */

const ROOT = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the model's answer", () => {
  it("is one JSON object, or a problem; a single code fence around it is taken off", () => {
    expect(parseAnswer('{"id":"x"}')).toEqual({ ok: true, value: { id: "x" } });
    expect(parseAnswer('```json\n{"id":"x"}\n```')).toEqual({ ok: true, value: { id: "x" } });
    expect(parseAnswer('  ```\n{"id":"x"}\n```  ')).toEqual({ ok: true, value: { id: "x" } });
    expect(parseAnswer("")).toEqual({ ok: false, problem: "the answer was empty" });
    expect(parseAnswer("Sure! Here it is: {}")).toEqual({
      ok: false,
      problem: "the answer is not JSON",
    });
    expect(parseAnswer("[1,2]")).toEqual({
      ok: false,
      problem: "the answer is JSON, and not one object",
    });
    expect(parseAnswer("null")).toEqual({
      ok: false,
      problem: "the answer is JSON, and not one object",
    });
    // Two documents, or prose around a fence, is not guessed at.
    expect(parseAnswer('```json\n{"a":1}\n```\nand also\n```json\n{"b":2}\n```').ok).toBe(false);
  });
});

describe("the draft applies nothing (D76.9)", () => {
  it("reads the engine's types and none of its code: it cannot call apply", () => {
    const source = read("src/recipes/draft.ts");
    const fromEngine = source.match(/^import[^;]*from "\.\/engine\.js";$/gm) ?? [];
    expect(fromEngine).toEqual(['import type { RecipePlan } from "./engine.js";']);
    expect(source).not.toMatch(/applyRecipe/);
  });

  it("has no apply in the command's draft path, and no --apply flag", () => {
    const source = read("src/cli/recipe.ts");
    const draft = source.slice(
      source.indexOf("export async function runDraft"),
      source.indexOf("export const recipeCommand"),
    );
    expect(draft.length).toBeGreaterThan(500);
    expect(draft).not.toMatch(/applyRecipe/);
    expect(source).not.toMatch(/"apply":\s*\{|apply: \{ type/);
  });

  it("tells the model what it may name, and to answer with the document alone", () => {
    expect(DRAFT_INSTRUCTIONS).toMatch(/Answer with that JSON document and nothing else/);
    expect(DRAFT_INSTRUCTIONS).toMatch(/context\.existing/);
    expect(DRAFT_INSTRUCTIONS).toMatch(/Never set `demo`/);
  });
});

describe("the names content's kinds introduce and refer to", () => {
  it("are a field, a type and the fields it holds, and an entry's type and the fields it fills", async () => {
    const { contentTypeKind, entryKind, fieldDefinitionKind } =
      await import("../../src/services/content/recipe-kinds.js");
    const bare = (names: readonly { space: string; key: string }[]) =>
      names.map(({ space, key }) => ({ space, key }));
    expect(bare(fieldDefinitionKind.names!.provides({ key: "tagline" }))).toEqual([
      { space: "field", key: "tagline" },
    ]);
    const type = { key: "landing", fields: [{ field: "tagline" }, { field: "{{inputs.extra}}" }] };
    expect(bare(contentTypeKind.names!.provides(type))).toEqual([
      { space: "contentType", key: "landing" },
      { space: "contentType.field:landing", key: "tagline" },
    ]);
    expect(bare(contentTypeKind.names!.refers(type))).toEqual([{ space: "field", key: "tagline" }]);
    const refers = entryKind.names!.refers({
      type: "landing",
      data: { tagline: "Hi" },
      blocks: [{ type: "hero", data: { heading: "Big" } }],
    });
    expect(refers.map((name) => name.label)).toEqual([
      'the content type "landing"',
      'the field "tagline" of the content type "landing"',
      'the content type "hero"',
      'the field "heading" of the content type "hero"',
    ]);
    expect(
      bare(
        entryKind.names!.refers({
          type: "landing",
          data: { tagline: "Hi" },
          blocks: [{ type: "hero", data: { heading: "Big" } }],
        }),
      ),
    ).toEqual([
      { space: "contentType", key: "landing" },
      { space: "contentType.field:landing", key: "tagline" },
      { space: "contentType", key: "hero" },
      { space: "contentType.field:hero", key: "heading" },
    ]);
    // A type that is an input names nothing until it is filled in.
    expect(entryKind.names!.refers({ type: "{{inputs.kind}}", data: { a: 1 } })).toEqual([]);
  });

  it("are refused, when a kind declares them, without all three parts", async () => {
    const { defineStepKind } = await import("../../src/recipes/define.js");
    const { contentTypeKind } = await import("../../src/services/content/recipe-kinds.js");
    expect(() =>
      defineStepKind({
        ...contentTypeKind,
        names: { spaces: {}, existing: () => Promise.resolve([]), provides: () => [] } as never,
      }),
    ).toThrow(/need spaces, existing, provides and refers/);
  });
});
