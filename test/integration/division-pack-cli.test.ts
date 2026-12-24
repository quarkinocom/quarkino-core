import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { findDivisionPack } from "../../src/services/geo/packs/registry.js";
import { cli } from "../helpers/cli.js";
import { inFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { plantIran } from "../helpers/division-packs.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `quarkino division-pack list | install | uninstall [--dry-run]`: the
 * panel's Packs tab at the command line. It does the job in its own process,
 * with the API's refusals in the catalogue's words, and `--json` carries each
 * refusal's key.
 */

const REPO = join(import.meta.dirname, "../..");
const validate = new Ajv2020({ strict: true }).compile(
  JSON.parse(readFileSync(join(REPO, "src/cli/output.schema.json"), "utf8")) as object,
);
// The command composes for itself, so this file installs no composition of its
// own: the catalogue's words it expects are read in the first-party one.
const say = (key: string, locale = "en", params?: Record<string, string | number>) =>
  inFirstParty(() => Promise.resolve(resolveMessage(key, locale, { params })));

const ir = findDivisionPack("ir")!;
const tehran = findDivisionPack("ir-tehran-neighbourhoods")!;
const cities = ir.rows.filter((row) => row.level === "CITY").length;
/** The kernel's provinces the pack binds, which it gives their Persian names. */
const provinces = ir.rows.filter((row) => row.iso).length;
const placesOf = (key: string) => prisma.division.count({ where: { packKey: key } });

/** `quarkino division-pack …`, its document checked against the CLI's output schema. */
async function pack(...argv: string[]) {
  const run = await cli(["division-pack", ...argv, "--json"]);
  const document = run.json();
  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  return { ...run, document, result: document.result as Record<string, unknown> };
}

beforeEach(async () => {
  await resetDatabase();
  await plantIran();
});

describe("quarkino division-pack list", () => {
  it("prints each pack, its version and its install state", async () => {
    const before = await pack("list");
    expect(before.code).toBe(0);
    expect(before.stderr).toEqual([
      expect.stringMatching(new RegExp(`^ir +${ir.version} +not installed$`)),
      expect.stringMatching(
        new RegExp(`^ir-tehran-neighbourhoods +${tehran.version} +not installed$`),
      ),
      "2 division packs in this image.",
    ]);
    expect(
      (before.result.packs as { key: string; install: unknown }[]).map((row) => [
        row.key,
        row.install,
      ]),
    ).toEqual([
      ["ir", null],
      ["ir-tehran-neighbourhoods", null],
    ]);

    await pack("install", "ir");
    await prisma.divisionPackInstall.create({
      data: { key: "ir-tehran-neighbourhoods", status: "FAILED", error: "connection lost" },
    });
    const after = await pack("list");
    expect(after.stderr[0]).toMatch(/^ir +\S+ +installed$/);
    expect(after.stderr[1]).toMatch(/ failed: connection lost$/);
  });

  it("says an update is available for an installed pack the image carries at another version", async () => {
    await prisma.divisionPackInstall.create({
      data: { key: "ir", status: "INSTALLED", version: "2020.1.1" },
    });
    const run = await pack("list");
    expect(run.stderr[0]).toMatch(new RegExp(`installed 2020.1.1; ${ir.version} available$`));
  });

  it("answers in --locale, titles and states alike", async () => {
    const run = await pack("list", "--locale", "fa");
    expect(run.stderr[0]).toContain(await say("division_packs.cli.state.not_installed", "fa"));
    expect(run.stderr[0]).not.toContain("not installed");
    expect((run.result.packs as { title: string }[])[0]!.title).toBe(ir.title.fa);
  });
});

describe("quarkino division-pack install", () => {
  it("installs a pack here and now, and says what it wrote", async () => {
    const run = await pack("install", "ir");
    expect(run.code).toBe(0);
    expect(run.stderr).toEqual([
      `✓ ir ${ir.version} installed: ${cities} places created, ${provinces} updated, 0 kept as an operator left them, 0 no longer in the pack.`,
    ]);
    expect(run.result).toMatchObject({ key: "ir", action: "install", created: cities });
    expect(await placesOf("ir")).toBe(cities);
    expect(await prisma.divisionPackInstall.findUnique({ where: { key: "ir" } })).toMatchObject({
      status: "INSTALLED",
      version: ir.version,
    });
    // A second install writes nothing new.
    const again = await pack("install", "ir");
    expect(again.result).toMatchObject({ created: 0, updated: 0 });
  });

  it("--adopt takes over the places a spreadsheet import made; without it, they refuse the install", async () => {
    const city = ir.rows.find((row) => row.level === "CITY" && row.iso === undefined)!;
    const parentIso = ir.rows.find((row) => row.key === city.parent)!.iso!;
    const province = await prisma.division.findFirstOrThrow({
      where: { level: "PROVINCE", isoCode: parentIso },
    });
    const own = await prisma.division.create({
      data: {
        level: "CITY",
        name: city.names.en!,
        sourceKey: "custom:mine",
        parentId: province.id,
        path: `${province.path}${province.id}/`,
        depth: province.depth + 1,
      },
    });
    const refused = await pack("install", "ir");
    expect(refused.code).toBe(1);
    expect(refused.result.refused).toEqual({
      messageKey: "division_packs.conflicts",
      params: { count: "1" },
    });
    expect(await placesOf("ir")).toBe(0);

    const adopted = await pack("install", "ir", "--adopt");
    expect(adopted.code).toBe(0);
    expect(await prisma.division.findUniqueOrThrow({ where: { id: own.id } })).toMatchObject({
      sourceKey: city.key,
      packKey: null,
    });
  });

  it("refuses a pack that requires one not installed, in the API's words", async () => {
    const run = await pack("install", "ir-tehran-neighbourhoods");
    expect(run.code).toBe(1);
    const reason = await say("division_packs.requires", "en", { packs: "ir" });
    expect(run.stderr).toEqual([`✖ ir-tehran-neighbourhoods: ${reason}`]);
    expect(run.document.errors).toEqual([`✖ ir-tehran-neighbourhoods: ${reason}`]);
    expect(run.result).toEqual({
      key: "ir-tehran-neighbourhoods",
      refused: { messageKey: "division_packs.requires", params: { packs: "ir" } },
    });
    expect(await placesOf("ir-tehran-neighbourhoods")).toBe(0);
  });

  it("refuses a pack whose job is running", async () => {
    await prisma.divisionPackInstall.create({ data: { key: "ir", status: "INSTALLING" } });
    const run = await pack("install", "ir");
    expect(run.code).toBe(1);
    expect(run.result.refused).toEqual({ messageKey: "division_packs.busy", params: {} });
    expect(await placesOf("ir")).toBe(0);
  });

  it("refuses a pack the image does not carry", async () => {
    const run = await pack("install", "atlantis");
    expect(run.code).toBe(1);
    expect(run.result.refused).toEqual({ messageKey: "division_packs.not_found", params: {} });
  });
});

describe("quarkino division-pack uninstall", () => {
  it("--dry-run prints what it would delete and retire, and changes nothing", async () => {
    await pack("install", "ir");
    const run = await pack("uninstall", "ir", "--dry-run");
    expect(run.code).toBe(0);
    expect(run.result).toEqual({
      key: "ir",
      dryRun: true,
      deleted: cities,
      retired: 0,
      because: { address: 0, shippingZone: 0, promotion: 0, placeBelow: 0 },
      namesKept: 31,
    });
    expect(run.stderr[0]).toBe(
      `ir would be uninstalled: ${cities} places deleted and 0 retired (named by 0 addresses, 0 shipping zones and 0 promotions; 0 other places below them). The names this pack gave the country's 31 existing provinces would be kept. Nothing was changed.`,
    );
    expect(await placesOf("ir")).toBe(cities);
    expect(await prisma.divisionPackInstall.findUnique({ where: { key: "ir" } })).toMatchObject({
      status: "INSTALLED",
    });
  });

  it("uninstalls a pack here and now, and says what it deleted", async () => {
    await pack("install", "ir");
    const run = await pack("uninstall", "ir");
    expect(run.code).toBe(0);
    expect(run.stderr).toEqual([
      `✓ ir uninstalled: ${cities} places deleted, 0 retired because something still names them. The names this pack gave the country's 31 existing provinces are kept.`,
    ]);
    expect(await placesOf("ir")).toBe(0);
    expect(await prisma.divisionPackInstall.count()).toBe(0);
  });

  it("refuses a pack another installed pack requires, and one not installed, --dry-run too", async () => {
    await pack("install", "ir");
    await pack("install", "ir-tehran-neighbourhoods");
    for (const argv of [
      ["uninstall", "ir"],
      ["uninstall", "ir", "--dry-run"],
    ]) {
      const run = await pack(...argv);
      expect(run.code, argv.join(" ")).toBe(1);
      expect(run.result.refused).toEqual({
        messageKey: "division_packs.required_by",
        params: { packs: "ir-tehran-neighbourhoods" },
      });
    }
    expect(await placesOf("ir")).toBe(cities);

    await pack("uninstall", "ir-tehran-neighbourhoods");
    const again = await pack("uninstall", "ir-tehran-neighbourhoods");
    expect(again.code).toBe(1);
    expect(again.result.refused).toEqual({
      messageKey: "division_packs.not_installed",
      params: {},
    });
  });
});

describe("a command line it cannot read", () => {
  it.each([
    [[]],
    [["list", "ir"]],
    [["install"]],
    [["install", "ir", "--dry-run"]],
    [["uninstall", "ir", "ir-tehran-neighbourhoods"]],
    [["remove", "ir"]],
  ])("refuses %j with exit 3 and the catalogue's usage, opening nothing", async (argv) => {
    const run = await cli(["division-pack", ...argv]);
    expect(run.code).toBe(3);
    expect(run.stderr[0]).toBe(`quarkino division-pack: ${await say("division_packs.cli.usage")}`);
    expect(await prisma.divisionPackInstall.count()).toBe(0);
  });
});
