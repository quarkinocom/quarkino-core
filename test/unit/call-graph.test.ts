import { describe, expect, it } from "vitest";
import { callGraph, reachersOf, type GraphModule } from "../endpoint/_meta/call-graph.js";

/**
 * The call graph the cache-invalidation scan walks (#1309).
 *
 * The scan reads it on the whole of src, where a wrong edge shows only as a
 * reach set a little too large: letting method calls back into the graph left
 * the scan green on the tree. So the predicate is pinned here, on modules small
 * enough to name every edge. Each case asserts both sides, the edge that must
 * exist beside the one that must not, because a graph that resolved nothing
 * would pass every "no edge" assertion on its own.
 */

const graphOf = (modules: Record<string, string>) =>
  callGraph(Object.entries(modules).map(([rel, source]): GraphModule => ({ rel, source })));

const reaches = (modules: Record<string, string>, target: string) =>
  reachersOf(graphOf(modules), target);

describe("the cache scan's call graph is keyed on functions, not names (#1309)", () => {
  it("a method call is no edge, and a free call to the same name is one", () => {
    // `.find(` on an array reached every function named `find` (#1309).
    const modules = {
      "src/recipe.ts": [
        'import { bust } from "./cache.js";',
        "export function find(): void {",
        "  bust();",
        "}",
      ].join("\n"),
      "src/cache.ts": "export function bust(): void {}",
      "src/write.ts": [
        'import { find } from "./recipe.js";',
        "export function method(rows: number[]): void {",
        "  rows.find((row) => row > 0);",
        "  rows?.find((row) => row > 0);",
        "}",
        "export function free(): void {",
        "  find();",
        "}",
      ].join("\n"),
    };
    const reach = reaches(modules, "src/cache.ts::bust");
    expect(reach).toContain("src/write.ts::free");
    expect(reach).not.toContain("src/write.ts::method");
  });

  it("a free call resolves to the function its module imports, not to a namesake", () => {
    // `notify` in the upgrade once joined every real `notify(` caller (#1308).
    const modules = {
      "src/cache.ts": "export function bust(): void {}",
      "src/upgrade.ts": [
        'import { bust } from "./cache.js";',
        "export function notify(): void {",
        "  bust();",
        "}",
      ].join("\n"),
      "src/notifications.ts": "export function notify(): void {}",
      "src/order.ts": [
        'import { notify } from "./notifications.js";',
        "export function place(): void {",
        "  notify();",
        "}",
      ].join("\n"),
      "src/ops.ts": [
        'import { notify as tell } from "./upgrade.js";',
        "export function run(): void {",
        "  tell();",
        "}",
      ].join("\n"),
    };
    const reach = reaches(modules, "src/cache.ts::bust");
    expect(reach).toContain("src/ops.ts::run");
    expect(reach).not.toContain("src/order.ts::place");
  });

  it("a call to a name the module neither declares nor imports is no edge", () => {
    const modules = {
      "src/cache.ts": "export function bust(): void {}",
      "src/step.ts": [
        'import { bust } from "./cache.js";',
        "export function run(): void {",
        "  bust();",
        "}",
      ].join("\n"),
      "src/caller.ts": [
        "export async function withCallback(run: () => void): Promise<void> {",
        "  run();",
        "}",
      ].join("\n"),
      "src/direct.ts": [
        'import { run } from "./step.js";',
        "export function direct(): void {",
        "  run();",
        "}",
      ].join("\n"),
    };
    const reach = reaches(modules, "src/cache.ts::bust");
    expect(reach).toContain("src/direct.ts::direct");
    expect(reach).not.toContain("src/caller.ts::withCallback");
  });

  it("follows `export { } from` and `export * from`, as the barrels do", () => {
    const modules = {
      "src/cache.ts": "export function bust(): void {}",
      "src/providers/registry.ts": [
        'import { bust } from "../cache.js";',
        "export function dropProvider(): void {",
        "  bust();",
        "}",
      ].join("\n"),
      "src/providers/index.ts": 'export * from "./registry.js";',
      "src/fields/index.ts":
        'export { dropProvider as dropField } from "../providers/registry.js";',
      "src/a.ts": [
        'import { dropProvider } from "./providers/index.js";',
        "export function viaStar(): void {",
        "  dropProvider();",
        "}",
      ].join("\n"),
      "src/b.ts": [
        'import { dropField } from "./fields/index.js";',
        "export function viaNamed(): void {",
        "  dropField();",
        "}",
      ].join("\n"),
    };
    const reach = reaches(modules, "src/cache.ts::bust");
    expect(reach).toContain("src/a.ts::viaStar");
    expect(reach).toContain("src/b.ts::viaNamed");
  });

  it("reads a default binding beside named ones, and binds nothing from `import type`", () => {
    const modules = {
      "src/cache.ts": "export function bust(): void {}\nexport function other(): void {}",
      "src/a.ts": [
        'import thing, { bust } from "./cache.js";',
        "export function withDefault(): void {",
        "  bust();",
        "}",
      ].join("\n"),
      "src/b.ts": [
        'import type { bust } from "./cache.js";',
        "export function typeOnly(): void {",
        "  bust();",
        "}",
      ].join("\n"),
    };
    const reach = reaches(modules, "src/cache.ts::bust");
    expect(reach).toContain("src/a.ts::withDefault");
    expect(reach).not.toContain("src/b.ts::typeOnly");
  });

  it("a callback property is not a binding, and two of one name are two nodes", () => {
    const modules = {
      "src/cache.ts": "export function bust(): void {}",
      "src/actions.ts": [
        'import { bust } from "./cache.js";',
        'import { defineAction } from "./define.js";',
        "defineAction({",
        "  run: async () => {",
        "    bust();",
        "  },",
        "});",
        "defineAction({",
        "  run: async () => {",
        "    return;",
        "  },",
        "});",
        "export function dispatch(run: () => void): void {",
        "  run();",
        "}",
      ].join("\n"),
      "src/define.ts":
        "export function defineAction(action: unknown): unknown {\n  return action;\n}",
    };
    const graph = graphOf(modules);
    const runs = graph.sites.filter((site) => site.name === "run").map((site) => site.node);
    expect(runs).toEqual(["src/actions.ts::run", "src/actions.ts::run#2"]);
    const reach = reachersOf(graph, "src/cache.ts::bust");
    expect(reach).toContain("src/actions.ts::run");
    expect(reach).not.toContain("src/actions.ts::run#2");
    expect(reach).not.toContain("src/actions.ts::dispatch");
  });
});
