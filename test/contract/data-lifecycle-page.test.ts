import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { validateRecipeText } from "../../src/recipes/validate.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";
import { stockReasons } from "../../src/services/inventory/reference-data.js";
import { COMMAND_NAMES } from "../../src/cli/run.js";
import { cli } from "../helpers/cli.js";
import { inFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { LEFT_BEHIND, BOOKKEEPING, FACTS_STATED } from "../helpers/recipe-parity.js";
import { changedTables, fingerprint, tableDigests } from "../helpers/table-fingerprint.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `docs/data-lifecycle.md`, followed once (M71 T71.12 AC2).
 *
 * `test/fixtures/recipes/events.recipe.json` was written from that page alone:
 * two fields, a content type and a menu. It goes through the command the page
 * tells an operator to run, plan, apply and remove, as a file. If the page
 * stops being enough, this is where a recipe written from it stops applying.
 *
 * The page's own examples are read from the page, so they cannot drift from
 * the code they show.
 */

const PAGE = join(import.meta.dirname, "../../docs/data-lifecycle.md");
const PACKAGE = join(import.meta.dirname, "../../package.json");
const EVENTS = join(import.meta.dirname, "../fixtures/recipes/events.recipe.json");

/** What a first-party instance validates a recipe against (M76 D76.9), handed in: nothing here is composed. */
const FIRST_PARTY = () => recipeVocabulary(firstPartyComposition());

/** The fenced block of `language` under the heading `heading`. */
async function blockUnder(heading: string, language: string): Promise<string> {
  const page = await readFile(PAGE, "utf8");
  const section = page.slice(page.indexOf(`\n${heading}\n`));
  const match = new RegExp("```" + language + "\\n([\\s\\S]*?)\\n```").exec(section);
  if (!match) throw new Error(`no ${language} block under "${heading}"`);
  return match[1]!;
}

/** Run the operator's command, keeping what it prints. */
async function recipe(...argv: string[]): Promise<{ code: number; out: string[] }> {
  const { code, lines } = await cli(["recipe", ...argv]);
  return { code, out: lines };
}

describe("the page's examples (M71 T71.12 AC2)", () => {
  it("shows a recipe the schema accepts, with one content type and one menu", async () => {
    const checked = validateRecipeText(await blockUnder("### An example", "json"), FIRST_PARTY());
    expect(checked.ok, JSON.stringify(checked.ok ? [] : checked.problems)).toBe(true);
    if (!checked.ok) return;
    const kinds = checked.recipe.steps.map((step) => step.kind);
    expect(kinds.filter((kind) => kind === "contentType")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "menu")).toHaveLength(1);
  });

  it("shows a reference-data definition as the code declares it", async () => {
    const shown = await blockUnder("## Adding reference data", "ts");
    const list = (name: string) =>
      JSON.parse(new RegExp(`${name}: (\\[[^\\]]*\\])`).exec(shown)![1]!) as string[];
    expect(shown).toContain(`key: "${stockReasons.key}"`);
    expect(shown).toContain(`owner: "${stockReasons.owner}"`);
    expect(list("converge")).toEqual(stockReasons.converge);
    expect(list("default")).toEqual(stockReasons.default);
  });

  it("names only commands the package has", async () => {
    const page = await readFile(PAGE, "utf8");
    const named = [...page.matchAll(/npm run ([a-z:-]+)/g)].map((match) => match[1]!);
    expect(named.length).toBeGreaterThan(0);
    const { scripts } = JSON.parse(await readFile(PACKAGE, "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(named.filter((script) => !(script in scripts))).toEqual([]);
  });

  it("names only commands the CLI has (M74 T74.6)", async () => {
    const page = await readFile(PAGE, "utf8");
    const named = [...page.matchAll(/`quarkino ([a-z:-]+)/g)].map((match) => match[1]!);
    expect(named).toEqual(expect.arrayContaining(["install", "data:sync", "recipe", "version"]));
    expect(named.filter((command) => !COMMAND_NAMES.includes(command))).toEqual([]);
  });
});

describe("a recipe written from the page (M71 T71.12 AC2)", () => {
  beforeAll(async () => {
    await resetDatabase();
    // Installed in a composition, as `quarkino install` installs an instance;
    // the recipe command under test composes its own.
    const installed = await inFirstParty(() =>
      bootstrapInstance(
        prisma,
        { owner: { email: "owner@install.example.test" } },
        { modules: "all" },
      ),
    );
    if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
    expect(installed.sync.ok, JSON.stringify(installed.sync.failed)).toBe(true);
  }, 120_000);

  it("validates", async () => {
    const checked = validateRecipeText(await readFile(EVENTS, "utf8"), FIRST_PARTY());
    expect(checked.ok, JSON.stringify(checked.ok ? [] : checked.problems)).toBe(true);
  });

  it("plans from its file without writing, then applies, then is taken back", async () => {
    const before = await fingerprint(prisma);
    const digests = await tableDigests(prisma, { ignore: BOOKKEEPING });

    const plan = await recipe("plan", EVENTS, "--input", "menuName=What is on");
    expect(plan.code, plan.out.join("\n")).toBe(0);
    expect(await fingerprint(prisma)).toBe(before);

    const applied = await recipe("apply", EVENTS, "--input", "menuName=What is on");
    expect(applied.code, applied.out.join("\n")).toBe(0);

    const type = await prisma.contentType.findUniqueOrThrow({
      where: { key: "event" },
      include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
    });
    expect([type.kind, type.isRoutable]).toEqual(["COLLECTION", true]);
    expect(type.fields.map((row) => [row.field.key, row.field.type, row.required])).toEqual([
      ["event_starts_on", "DATE", true],
      ["event_venue", "TEXT", false],
    ]);

    const menu = await prisma.menu.findUniqueOrThrow({
      where: { slug: "events" },
      include: { items: { orderBy: { sortOrder: "asc" } } },
    });
    expect([menu.name, menu.location]).toEqual(["What is on", "header"]);
    const top = menu.items.filter((item) => item.parentId === null);
    expect(top.map((item) => [item.label, item.linkType, item.href])).toEqual([
      ["What is on", "INTERNAL", "/events"],
      ["Tickets", "EXTERNAL", "https://tickets.example.com"],
    ]);
    expect(
      menu.items.filter((item) => item.parentId === top[0]!.id).map((item) => item.label),
    ).toEqual(["Past events"]);

    const removed = await recipe("remove", "events");
    expect(removed.code, removed.out.join("\n")).toBe(0);
    expect(removed.out.at(-1)).toBe("✓ events removed.");
    // What a removal keeps by design (`LEFT_BEHIND`), and of that only what this
    // recipe wrote: its application record and its audit entries. A content
    // type and a menu keep no change history. The menu's making and its removal
    // were each told to webhooks (`content.menu.changed`), and a told fact is
    // not untold (`FACTS_STATED`): a storefront must hear the menu went away.
    const changed = changedTables(digests, await tableDigests(prisma, { ignore: BOOKKEEPING }));
    const kept = { ...LEFT_BEHIND, ...FACTS_STATED };
    expect(changed.filter((table) => !(table in kept))).toEqual([]);
    expect(changed).toEqual(["audit_logs", "domain_event_outbox", "recipe_applications"]);
  });
});
