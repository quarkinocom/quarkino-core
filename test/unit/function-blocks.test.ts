import { describe, expect, it } from "vitest";
import { functionBlocks } from "../endpoint/_meta/function-blocks.js";

/**
 * `functionBlocks`, the splitter two dozen registries under
 * `test/endpoint/_meta/` share: each asks "which function does this read or
 * write sit in". A shape it misreads is a hole in all of them at once, so its
 * own cases are here.
 */

const names = (source: string) => functionBlocks(source).map((block) => block.name);
const blockOf = (source: string, name: string) =>
  functionBlocks(source).find((block) => block.name === name)?.source ?? "";

describe("a function-typed parameter is not a block (#1312)", () => {
  const source = [
    "export async function updatePreferences(",
    "  userId: string,",
    "  translate: (key: string) => string,",
    "): Promise<void> {",
    "  await updateUserPreferences(userId, translate);",
    "}",
    "",
  ].join("\n");

  it("leaves the body, the write included, with the function", () => {
    expect(names(source)).toEqual(["updatePreferences"]);
    expect(blockOf(source, "updatePreferences")).toContain("updateUserPreferences(");
  });

  it("reads the same of an arrow assigned to a const, and of an async parameter type", () => {
    const arrow = [
      "export const run = async (",
      "  id: string,",
      "  write: (row: Row) => Promise<void>,",
      ") => {",
      "  await write(await prisma.thing.findUnique({ where: { id } }));",
      "};",
      "",
    ].join("\n");
    expect(names(arrow)).toEqual(["run"]);
  });

  it("still finds a callback property, named for the definition it belongs to", () => {
    const widget = [
      "export const widget = defineDashboardWidget({",
      '  key: "k",',
      "  resolve: async (ctx) => prisma.order.count({ where: ctx.where }),",
      "});",
      "",
    ].join("\n");
    expect(names(widget)).toEqual(["widget", "widget.resolve"]);
    expect(blockOf(widget, "widget.resolve")).toContain("prisma.order.count");
  });

  it("finds a callback property inside an object passed as an argument, after a parameter of the same shape", () => {
    const mixed = [
      "export function build(",
      "  getType: (id: string) => string,",
      ") {",
      "  return defineThing({",
      "    find: (id) => prisma.thing.findUnique({ where: { id } }),",
      "  });",
      "}",
      "",
    ].join("\n");
    expect(names(mixed)).toEqual(["build", "find"]);
  });

  it("is not misled by a bracket in a string, a template or a comment above the line", () => {
    const noisy = [
      "export const widget = defineDashboardWidget({",
      '  label: "an open ( paren",',
      "  hint: `and ${one} more (`,",
      "  // and (one in a comment",
      "  /* and ( another */",
      "  resolve: (ctx) => prisma.order.count(),",
      "});",
      "",
    ].join("\n");
    expect(names(noisy)).toEqual(["widget", "widget.resolve"]);
  });
});

describe("a template literal ends where it ends (#1422)", () => {
  // The #1312 rule asks which bracket a line sits directly inside, and a
  // template that was never closed answers "a template" for the rest of the
  // file. It was never closed in three ways: its closing backtick was read as
  // an opening one, an apostrophe in its text opened a string that ran over
  // the closing backtick, and a `//` in its text was read as a comment.
  // `migrateFieldValuesInEntries` met the first: its body went under the name
  // of its parameter `migrate`, and the cache registry never saw it write.
  const after = (template: string) =>
    [
      "function reasonOf(holder: Holder | null, chargeId: string): string {",
      `  return ${template};`,
      "}",
      "",
      "async function confirmInReach(",
      "  id: string,",
      "  reachFor: (permission: string) => OrgReach,",
      "): Promise<void> {",
      "  await settle(id, reachFor);",
      "}",
      "",
    ].join("\n");

  it.each([
    ["a plain template", "`one charge (${chargeId})`"],
    ["an apostrophe in its text", "`The gateway's charge ${chargeId} was used`"],
    ["a comment's opening in its text", "`see https://example.test/${chargeId}`"],
    ["a template inside its expression", '`charge ${holder ? ` (${holder.code}).` : "."} used`'],
    ["a quote in its text", '`the "charge" ${chargeId}`'],
  ])("after %s, a function-typed parameter is still a parameter", (_what, template) => {
    const source = after(template);
    expect(names(source)).toEqual(["reasonOf", "confirmInReach"]);
    expect(blockOf(source, "confirmInReach")).toContain("settle(id, reachFor)");
  });
});

describe("a method shorthand member is a block of its own (#1320)", () => {
  const scanner = [
    "export const scanner = defineReminderScanner({",
    '  key: "k",',
    "  sweep: (now) => sweepAll(now),",
    "  async stillDue(id) {",
    "    return prisma.reservation.findUnique({ where: { id } });",
    "  },",
    "});",
    "",
  ].join("\n");

  it("names it for the definition it belongs to, and gives its read to it and not to the arrow above", () => {
    expect(names(scanner)).toEqual(["scanner", "scanner.sweep", "scanner.stillDue"]);
    expect(blockOf(scanner, "scanner.stillDue")).toContain("prisma.reservation.findUnique");
    expect(blockOf(scanner, "scanner.sweep")).not.toContain("prisma.reservation");
  });

  it("reads a member with a return type, modifiers, or its parameters on several lines", () => {
    const table = [
      "export const table = defineReferenceData({",
      "  async read(tx): Promise<Row[]> {",
      "    return tx.currency.findMany();",
      "  },",
      "  create(",
      "    tx,",
      "    row,",
      "  ) {",
      "    return tx.currency.create({ data: row });",
      "  },",
      "});",
      "",
    ].join("\n");
    expect(names(table)).toEqual(["table", "table.read", "table.create"]);
  });

  it("names a member of a plain object literal for that object, not for the const above it", () => {
    const store = [
      'const ROOT = whereForOrg("own_org", ROOT_ORGANIZATION_ID);',
      "",
      "const placeholderStore: ReferenceStore = {",
      "  async read(tx, keys) {",
      "    return tx.asset.findMany({ where: { ...ROOT, key: { in: keys } } });",
      "  },",
      "};",
      "",
    ].join("\n");
    expect(names(store)).toEqual(["ROOT", "placeholderStore", "placeholderStore.read"]);
  });

  it("takes no statement for one: if, for, while, switch and catch stay in their function", () => {
    const body = [
      "export async function sweep(now: Date) {",
      "  if (now) {",
      "    for (const row of rows(now)) {",
      "      while (pending(row)) {",
      "        switch (kind(row)) {",
      "          default:",
      "        }",
      "      }",
      "    }",
      "  }",
      "  try {",
      "    await prisma.thing.deleteMany();",
      "  } catch (error) {",
      "    log(error);",
      "  }",
      "}",
      "",
    ].join("\n");
    expect(names(body)).toEqual(["sweep"]);
  });

  it("takes no call for one, though it ends its line with a brace", () => {
    const calls = [
      "export async function run() {",
      "  await prisma.$transaction(async (tx) => {",
      "    await tx.thing.create({",
      "      data: {},",
      "    });",
      "  });",
      "  rows.forEach((row) => {",
      "    touch(row);",
      "  });",
      "}",
      "",
    ].join("\n");
    expect(names(calls)).toEqual(["run"]);
  });
});
