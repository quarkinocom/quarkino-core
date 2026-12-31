import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every settings reader resolves through the overlay (M62b T62.1, #674).
 *
 * ## The defect this guards, which is not the one it looks like
 *
 * #674 reads as "the per-organisation override does not work". The narrower and
 * worse truth was that it worked and almost nothing called it: `resolveSettingValue`
 * had one consumer, and the other eleven readers in this directory called
 * `findSetting` straight through. So `setting-overrides.ts` was a claim rather
 * than a mechanism — a key was instance-only either because the classification
 * said so or because a reader had never heard of the classification, and from
 * the outside the two were indistinguishable.
 *
 * That is why the corpus below is DERIVED. A hand-written list of readers is
 * the same class of artefact as a reader that forgot the overlay: both are a
 * fact about the code recorded somewhere the code cannot contradict, and both
 * go stale the first time somebody adds a file. The list is read off the
 * filesystem, so a thirteenth reader is examined without anybody remembering to
 * add it.
 *
 * ## What the exemptions are
 *
 * `EXEMPT` is a ratchet in the shape `permission-reachability.test.ts` uses: an
 * entry naming a file that no longer reads directly FAILS, so an exemption
 * cannot outlive the reason for it, and every entry carries a written reason
 * because a denial without one is indistinguishable from an oversight.
 *
 * The exemptions are keyed by PATH, not by setting key (#731). A key-shaped
 * exemption forgives the key wherever it is read, so any file could claim it; a
 * path names the one file it forgives and says why. All six read a row's
 * METADATA — its type, group, visibility, or the key list itself — which is
 * instance-level by definition and has no per-organisation value to resolve.
 *
 * ## What it covers, and what it still does not
 *
 * The corpus was `src/services/settings/` — D62.1's scope — and is now all of
 * `src/`, walked recursively (#731). The defect was never confined to the
 * directory: thirty modules outside it read the registry directly, seven of
 * them through `prisma.setting`, and every one of them was silently reading the
 * instance's value for an organisation that had configured its own.
 *
 * It still cannot see a reader that resolves correctly and then ignores the
 * answer. This rule is about which door the value came through, not what was
 * done with it.
 */

/** The resolver itself. It reads the registry because it IS the overlay. */
const RESOLVER = "setting-resolution.ts";

/**
 * Files allowed to read the registry directly, each with the reason.
 *
 * 🔒 An entry is a DECISION. Neither of these is a reader of VALUES — one
 * administers the rows and one provisions them — and both would be WRONG on
 * the overlay, which is why they are exempt rather than pending.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  "services/i18n/locale-admin.service.ts":
    "the language surface (D-012 D) WRITES the instance rows of the `locales` group and the " +
    "brand default through `writeSettingValues`; it reads no value from the repository, and its " +
    "reads go through `getLocaleConfig`, which resolves them.",
  // --- outside `src/services/settings/`, added when the corpus widened (#731) --
  //
  // Widening the corpus from one directory to all of `src/` found seven modules
  // the issue's own list could not: they reach `prisma.setting` DIRECTLY, past
  // the repository as well as past the overlay, so a list built from repository
  // imports was blind to them. Three read VALUES and were migrated; the four
  // below do not read a value at all.
  "recipes/handlers/kernel.ts":
    "a recipe's `setting` step (M71 T71.8) writes the INSTANCE row, never an organisation's " +
    "overlay, and reads that row for two things only: that the key exists, and the value it held " +
    "before, which removing the recipe restores. The overlay is not what it changes. Its record " +
    "spec (M76 D76.9) compares the instance row with the hash recorded when the recipe set it, " +
    "and restores the instance row. An organisation's override is its own, and untouched.",
  "services/settings/setting-names.ts":
    "the search box's names of the settings: each row's key, group and label, which are the " +
    "instance's, and never its value (`findSettingLabels` does not select one).",
  "repositories/settings/setting.repository.ts":
    "the registry itself. It is what the resolver resolves THROUGH, so requiring it to resolve " +
    "would be requiring it to call itself.",
  "repositories/settings/organization-setting.repository.ts":
    "the override rows. Same answer as the registry beside it: this is the storage the overlay is " +
    "built out of, and the overlay is the only thing that reads it.",
  "repositories/order/order-workflow.repository.ts":
    "the workflow's stored VERSION NUMBER, kept in the settings table because it is instance " +
    "state that must survive a restart rather than a preference anybody sets. It reads its own " +
    "write back and it upserts — `ensure-secret.ts`'s reasoning, and an override standing in for " +
    "it would make one tenant's edit renumber the instance's workflow.",
  "services/history/visibility.ts":
    "an EXISTENCE check, for the history's read and its search alike (F-037). It asks which of a " +
    "set of ids are settings keys and selects `key` and nothing else. There is no value to " +
    "resolve, and an overlay could only change which tenant's copy of a key it found — while the " +
    "question is whether the key exists at all.",
  "services/i18n/kernel.translatables.ts":
    "the kernel's TRANSLATION sources (the registry's table until M76 T76.2, #1318). It hands the " +
    "i18n engine a loader for the `setting` type's rows so a label can be translated, and what it " +
    "needs is rows and their ids. A resolved value has no id and cannot be translated; the " +
    "overlay's question — which tenant's value applies — is about the value, and this is about " +
    "the record.",
  "services/content/visit.service.ts":
    "a WRITER, not a reader. It stores the visit-aggregation cursor and the bot-filtering start " +
    "date in the settings table because they are instance state that must survive a restart, and " +
    "it never reads a value to decide behaviour. `ensure-secret.ts`'s reasoning exactly: " +
    "resolving would let a tenant's override stand in for the instance's own bookkeeping.",
  "services/fields/metadata.service.ts":
    "the admin listing surface. It pages `Setting` ROWS to describe the settings panel — group, " +
    "type, config, whether a key is overridable at all — and a resolved value cannot answer any " +
    "of that. `settings.service.ts`'s exemption, one directory out, and it applies the same " +
    "classification through `isOverridable` when it marks a row read-only for a tenant.",
  "services/settings/settings.service.ts":
    "the admin CRUD surface. It needs the ROW — group, type, config, isPublic — to gate access, " +
    "validate a write and build the DTO, none of which is a resolved value. It applies the same " +
    "classification anyway, through `isOverridable` in `overridesFor`.",
  "services/settings/ensure-secret.ts":
    "secret provisioning, not reading. It decides whether to WRITE, and only the instance's own " +
    "row answers that: resolving would let a tenant's override stand in for the instance value, " +
    "so an instance with an override stored under the key would believe itself provisioned.",
};

/** Anything that reaches the registry without going through the overlay. */
const DIRECT_ACCESS = [
  /repositories\/settings\/setting\.repository\.js/,
  /prisma\.setting\b/,
  /prisma\.organizationSetting\b/,
];

/**
 * A module that declares settings keys is a settings reader, whatever it imports.
 *
 * 🔴 Applied only inside `src/services/settings/`, and that is a narrowing #731
 * had to make rather than a leftover. The premise — "a file naming a settings
 * key is a file that reads one" — holds in a directory whose whole subject is
 * settings. Across `src/` it does not: `PRODUCT_TYPE_KEY`, `ITEM_KEY` and
 * `PIECE_UNIT_KEY` are not settings at all, and `term.ts` declares
 * `LAPSE_THRESHOLD_SETTING_KEY` for somebody ELSE to resolve, which is the
 * right way round.
 *
 * `DIRECT_ACCESS` is the rule that widens, because it tests what a module DOES
 * rather than what it names.
 */
const DECLARES_KEYS = /export const [A-Z0-9_]+_KEY\s*(?::[^=]+)?=\s*["'`]/;
const SETTINGS_DIR_PREFIX = "services/settings/";

/**
 * A settings reader: the settings folder, or a `*-settings.ts` file wherever it
 * lives. The folder alone stopped being the rule's reach when M76 T76.2 moved
 * the readers a module owns into that module's folder
 * (`services/commerce/commerce-settings.ts`): a scope by folder would have let
 * the moved file leave the rule with the rule still green.
 */
const isSettingsReader = (name: string) =>
  name.startsWith(SETTINGS_DIR_PREFIX) || name.endsWith("-settings.ts");

/** It resolves if it pulls a resolver out of `setting-resolution.js`. */
const RESOLVES = /resolveSettingValues?\s*[,}]/;

interface Module {
  name: string;
  text: string;
  readsDirectly: boolean;
  declaresKeys: boolean;
  resolves: boolean;
}

/** Every `.ts` under `src/`, path-relative, so a new directory is covered too. */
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

const SRC = join(process.cwd(), "src");

const modules: Module[] = sourceFiles(SRC)
  .map((path) => relative(SRC, path).split(sep).join("/"))
  .sort()
  .map((name) => {
    const text = readFileSync(join(SRC, name), "utf8");
    return {
      name,
      text,
      readsDirectly: DIRECT_ACCESS.some((pattern) => pattern.test(text)),
      declaresKeys: DECLARES_KEYS.test(text),
      resolves: RESOLVES.test(text) && text.includes("setting-resolution.js"),
    };
  });

const readers = modules.filter((m) => m.name !== `services/settings/${RESOLVER}`);

describe("the derived corpus is real", () => {
  it("finds the readers on disk rather than being told about them", () => {
    // A directory that stopped matching would make every rule below vacuously
    // true, which is the failure mode a derived corpus trades for a typed one.
    // The corpus is all of `src/` since #731, not one directory — so it is
    // large, and the two named files are the check that it still reaches the
    // place the rule started.
    expect(readers.length).toBeGreaterThanOrEqual(400);
    expect(readers.map((m) => m.name)).toContain("services/commerce/commerce-settings.ts");
    // And the key rule below still reaches the reader T76.2 moved out of the
    // settings folder, which a scope by folder would have dropped silently.
    expect(readers.filter((m) => isSettingsReader(m.name)).map((m) => m.name)).toContain(
      "services/commerce/commerce-settings.ts",
    );
    expect(readers.map((m) => m.name)).toContain("services/settings/site-identity.ts");
    // And past it, which is the whole of #731.
    expect(readers.map((m) => m.name)).toContain("services/seo/site-jsonld.service.ts");
  });

  it("the direct-access patterns still match what they forbid", () => {
    // The resolver is the positive control: it reads the registry by design, so
    // a pattern edited into uselessness fails HERE rather than passing silently
    // over twelve files that no longer read it either way.
    const resolver = modules.find((m) => m.name === `${SETTINGS_DIR_PREFIX}${RESOLVER}`);
    expect(resolver, "the resolver must be in the corpus").toBeDefined();
    expect(
      DIRECT_ACCESS.some((pattern) => pattern.test(resolver!.text)),
      "setting-resolution.ts reads the registry — if this is false the patterns are broken",
    ).toBe(true);
    for (const sample of [
      'import { findSetting } from "../../repositories/settings/setting.repository.js";',
      "await prisma.setting.findUnique({ where: { key } })",
      "prisma.organizationSetting.findMany({})",
    ]) {
      expect(
        DIRECT_ACCESS.some((p) => p.test(sample)),
        sample,
      ).toBe(true);
    }
  });

  it("the resolves pattern still matches what it requires", () => {
    for (const sample of [
      'import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";',
      "import {\n  resolveSettingValues,\n} from './setting-resolution.js';",
    ]) {
      expect(RESOLVES.test(sample) && sample.includes("setting-resolution.js"), sample).toBe(true);
    }
    expect(RESOLVES.test("const resolveSettingValueLater = 1"), "must not match a lookalike").toBe(
      false,
    );
  });
});

describe("🔒 no reader is instance-only by accident (AC 2)", () => {
  it("nothing in src/ reads the registry except the resolver and the exempt", () => {
    const offenders = readers
      .filter((m) => m.readsDirectly && EXEMPT[m.name] === undefined)
      .map((m) => `src/${m.name}`);
    expect(
      offenders,
      "these bypass the per-organisation overlay, so `setting-overrides.ts` does not decide " +
        "whether their keys are instance-only — the reader does, by accident. Move them onto " +
        "`resolveSettingValue`/`resolveSettingValues`, or add them to EXEMPT with the reason:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every module that declares settings keys resolves through the overlay", () => {
    // The rule above catches a reader that imports the repository. This one
    // catches a reader that reaches the rows some other way and still has keys
    // of its own — the same defect wearing a different import.
    const silent = readers
      .filter((m) => isSettingsReader(m.name))
      .filter((m) => m.declaresKeys && !m.resolves && EXEMPT[m.name] === undefined)
      .map((m) => `src/${m.name}`);
    expect(
      silent,
      "these declare setting keys and never call the resolver:\n  " + silent.join("\n  "),
    ).toEqual([]);
  });
});

describe("🔒 the exemptions are a ratchet", () => {
  it("no exemption survives the reader that stopped needing it", () => {
    const stale = Object.keys(EXEMPT).filter(
      (name) => !readers.some((m) => m.name === name && m.readsDirectly),
    );
    expect(
      stale,
      "exempted and not reading the registry any more — delete the exemption:\n  " +
        stale.join("\n  "),
    ).toEqual([]);
  });

  it("every exemption names a file that exists", () => {
    const ghosts = Object.keys(EXEMPT).filter((name) => !modules.some((m) => m.name === name));
    expect(ghosts, "exempted and absent — a stale key silences nothing").toEqual([]);
  });

  it("every exemption gives a reason, not a shrug", () => {
    for (const [name, reason] of Object.entries(EXEMPT)) {
      expect(reason.length, `${name} needs a written reason`).toBeGreaterThan(80);
    }
  });
});
