import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// prettier-ignore
// @ts-expect-error — plain .mjs tooling, imported for the functions worth pinning.
import { assertKnownLabels, canonicalLabels, labelsInScopeOf, nearestLabel, unknownProjectLabels } from "../../scripts/gitlab/labels.mjs";

/**
 * The label vocabulary, and the guard it did not have (#752).
 *
 * `taxonomy.json` is the canonical set and nothing enforced it: GitLab CREATES
 * a label silently when an unknown one is passed, and `sync-taxonomy.mjs`
 * never deletes, so a mistyped value is permanent. `type::debt` and
 * `area::tooling` were both minted this way while filing round-8 findings, and
 * every command reported success.
 *
 * A stray does not announce itself; it SPLITS A QUERY. A board filtered on
 * `type::chore` silently omits the `type::debt` issues, and that omission
 * looks exactly like "there are none".
 */

const known = canonicalLabels as () => string[];
const assert_ = assertKnownLabels as (labels: string[]) => string[];
const nearest = nearestLabel as (name: string) => string | undefined;
const inScope = labelsInScopeOf as (name: string) => string[];
const unknownOnProject = unknownProjectLabels as (names: string[]) => string[];

describe("the declared label vocabulary (#752)", () => {
  it("reads taxonomy.json — the scanner, before the verdicts", () => {
    // Everything below would pass over an empty vocabulary.
    expect(known().length).toBeGreaterThan(20);
    expect(known()).toContain("type::chore");
    expect(known()).toContain("status::in-progress");
  });

  it("accepts every label it declares", () => {
    expect(() => assert_(known())).not.toThrow();
    expect(assert_(["type::chore"])).toEqual(["type::chore"]);
  });

  it("refuses the two labels that were actually minted, by name", () => {
    expect(() => assert_(["type::debt"])).toThrow(/type::debt is not a label/);
    expect(() => assert_(["area::tooling"])).toThrow(/area::tooling is not a label/);
  });

  it("lists the scope's whole vocabulary, which is what a reader needs", () => {
    // The guess is optional; this is not. Whatever the suggestion, the message
    // has to contain the set the reader is choosing from.
    let message = "";
    try {
      assert_(["type::debt"]);
    } catch (error) {
      message = (error as Error).message;
    }
    for (const label of inScope("type::debt")) expect(message).toContain(label);
  });

  it("suggests nothing rather than something wrong", () => {
    // The first implementation ranked by edit distance over the whole
    // vocabulary and answered `type::idea` for `type::debt` and
    // `area::content` for `area::tooling`. Both wrong, and a confident wrong
    // answer is the one a hurried reader takes.
    expect(nearest("type::debt")).toBeUndefined();
    expect(nearest("area::tooling")).toBeUndefined();
  });

  it("does suggest, when it is a real typo", () => {
    expect(nearest("type::chorе")).toBe("type::chore"); // Cyrillic е
    expect(nearest("status::in-progres")).toBe("status::in-progress");
  });

  it("names a project label the taxonomy does not declare, and only that", () => {
    const declared = known();
    expect(unknownOnProject([...declared.slice(0, 3), "type::debt"])).toEqual(["type::debt"]);
    expect(unknownOnProject(declared)).toEqual([]);
  });
});

describe("the issue templates apply only labels the vocabulary has (#1457)", () => {
  // GitLab drops a quick action's unknown label without a word, so a template
  // naming one files its issues without it: the Extension request template
  // named three, and a project's request for a seam arrived with one label.
  const folder = join(import.meta.dirname, "../../.gitlab/issue_templates");
  const templates = readdirSync(folder).filter((file) => file.endsWith(".md"));

  it("reads every template, and finds the labels of the one a project uses", () => {
    expect(templates).toContain("Extension request.md");
    const text = readFileSync(join(folder, "Extension request.md"), "utf8");
    expect([...text.matchAll(/~"([^"]+)"/g)].length).toBeGreaterThanOrEqual(4);
  });

  it("names no label in a quick action that taxonomy.json does not declare", () => {
    const vocabulary = new Set(known());
    for (const file of templates) {
      const text = readFileSync(join(folder, file), "utf8");
      for (const [, label] of text.matchAll(/~"([^"]+)"/g)) {
        expect(vocabulary.has(label!), `${file} applies ${label}`).toBe(true);
      }
    }
  });
});
