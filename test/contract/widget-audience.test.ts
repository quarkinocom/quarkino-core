import { describe, expect, it } from "vitest";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { allWidgets, widgetsForAdmin } from "../../src/services/dashboard/widgets/registry.js";
import { composeFirstParty } from "../helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A tile shows no more than the page behind it would show the same person, so
 * every widget of the core says whose rows it shows (`WidgetAudience`).
 *
 * The second case holds the word to the code: a resolver that says it narrows
 * and never reads the organisation, or says it does not and does, is the
 * declaration that would be believed and wrong.
 */
describe("whose rows a dashboard widget shows", () => {
  it("🔴 every widget says it", () => {
    const silent = allWidgets()
      .filter((def) => !def.answersFor)
      .map((def) => def.key);
    expect(
      silent,
      "say in `answersFor` whose rows these show: the acting organisation's, the audit log's, " +
        "the instance's (and the page's permission), the same for everyone (and which page), or " +
        `the operator's own:\n  ${silent.join("\n  ")}`,
    ).toEqual([]);
  });

  it("🔴 the resolver reads what the declaration says it narrows by", () => {
    const narrowsBy: Record<string, RegExp | null> = {
      organization: /\.organizationId\b/,
      audit: /\breach\b/,
      instance: null,
      shared: null,
      self: /\badmin\.id\b/,
    };
    const wrong = allWidgets().flatMap((def) => {
      const source = def.resolve.toString();
      const expected = narrowsBy[def.answersFor!.kind];
      const narrows = /\.organizationId\b|\breach\b|\badmin\.id\b/.test(source);
      const holds = expected ? expected.test(source) : !narrows;
      return holds ? [] : [`${def.key} says "${def.answersFor!.kind}"`];
    });
    expect(wrong).toEqual([]);
  });

  it("🔴 one about the instance exists only for whoever speaks for it", () => {
    const keysFor = (organizationId: string, grants: string[]) =>
      widgetsForAdmin({ capabilities: CAPABILITIES, grants, organizationId }, {}).map(
        (def) => def.key,
      );
    const instance = allWidgets().filter((def) => def.answersFor?.kind === "instance");
    expect(instance.length).toBeGreaterThan(5);
    const inOne = keysFor("org_other", []);
    const atRoot = keysFor(ROOT_ORGANIZATION_ID, []);
    for (const def of instance) {
      expect(inOne, def.key).not.toContain(def.key);
      expect(atRoot, def.key).toContain(def.key);
      const { permission } = def.answersFor as { permission: string };
      expect(keysFor("org_other", [`${permission}:all_orgs`]), def.key).toContain(def.key);
    }
    expect(inOne).toHaveLength(allWidgets().length - instance.length);
  });
});
