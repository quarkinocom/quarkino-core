import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  readSourceWithoutComments,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";
import { assertNoCredentialShapedKeys } from "../../../src/lib/crypto/plaintext-config.js";
import { functionBlocks } from "./function-blocks.js";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

/**
 * A plaintext config blob is not a place to keep a secret (#906).
 *
 * ## Why a census rather than one fix
 *
 * The issue reports `ShippingCarrier`: `settings` is stored and returned
 * verbatim beside a `credentials` blob that is encrypted and masked. Fixing the
 * carrier would have left the defect in place wherever else the shape occurs —
 * and the shape is **structural**, not a carrier decision, so the population is
 * derivable.
 *
 * It is every model in `prisma/schema/` holding a plaintext `Json` config
 * field **beside** an encrypted-credential `Json` field. There are three:
 * `ShippingCarrier`, `PaymentMethod` and `AutomationProvider`. The issue names
 * one. The other two were found here and are fixed in the same commit.
 *
 * The derivation is what makes this durable: a fourth model with the same pair
 * of columns fails this rule by name on the day it is added, rather than being
 * a fourth copy of #906 waiting for somebody to notice.
 *
 * ## Both directions
 *
 * A model the schema declares with no row here fails, and a row naming a model
 * the schema no longer has fails too. A stale row is how a census keeps passing
 * after the thing it measured moved.
 *
 * ## The bound, stated before the rows are read as a result
 *
 * This rule proves the guard is **called** on every function that persists a
 * caller's blob. It does not prove the matcher is right — that is
 * `test/unit/plaintext-config.test.ts`, which owns the word list, the nesting
 * and the exemption set — and it cannot prove an operator did not hide a secret
 * in a field named `region`. Nothing on this side of the wire can.
 */

/** A `Json` column that holds encrypted secrets. */
const ENCRYPTED_HALF = /^(credentials?|secrets?)$/i;

/** A `Json` column that holds operator configuration in the clear. */
const PLAINTEXT_HALF = /^(settings|config|options)$/i;

/** The module every one of them must route its write through. */
const GUARD = "assertNoCredentialShapedKeys";

interface Row {
  /** The service module that owns the model's admin writes. */
  writtenIn: string;
}

/**
 * Where each model's plaintext blob is written. Derived population, declared
 * destination: the schema says WHICH models, and a person says WHERE, because
 * no derivation finds the service from the column.
 */
const WRITTEN_BY: Readonly<Record<string, Row>> = {
  ShippingCarrier: { writtenIn: "src/services/shipping/carrier.service.ts" },
  PaymentMethod: { writtenIn: "src/services/payments/payment-method.service.ts" },
  AutomationProvider: { writtenIn: "src/services/automation/provider-config.service.ts" },
};

/**
 * Models declaring both halves.
 *
 * 🔴 Comments are stripped first. A doc comment explaining that a column USED to
 * be called `credentials` is prose about history, and a matcher reading the raw
 * file cannot tell it from a declaration — the trap §W7.20 walked into on
 * `SpecKey`.
 */
function modelsWithBothHalves(): string[] {
  const schema = withoutComments(readSchemaSources());
  const found: string[] = [];
  for (const [, name, body] of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const columns = [...body!.matchAll(/^\s*(\w+)\s+Json\b/gm)].map((m) => m[1]!);
    const encrypted = columns.some((c) => ENCRYPTED_HALF.test(c));
    const plaintext = columns.some((c) => PLAINTEXT_HALF.test(c));
    if (encrypted && plaintext) found.push(name!);
  }
  return found.sort();
}

describe("a plaintext config blob is not a place to keep a secret (#906)", () => {
  it("every model holding both halves has a row, and every row a model", () => {
    const declared = modelsWithBothHalves();
    // Non-vacuity first: a derivation that finds nothing passes every rule
    // below it while proving none of them.
    expect(declared.length, "the schema derivation found no models at all").toBeGreaterThan(0);
    expect(
      declared,
      "a model stores a plaintext config blob beside encrypted credentials and is not listed in " +
        "WRITTEN_BY. Its admin write needs the #906 guard, and this row.",
    ).toEqual(Object.keys(WRITTEN_BY).sort());
  });

  it("every write that persists a caller's blob calls the guard", () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const [model, row] of Object.entries(WRITTEN_BY)) {
      const source = readSourceWithoutComments(row.writtenIn);
      for (const fn of functionBlocks(source)) {
        // A function that takes the caller's blob and hands it to Prisma. Both
        // halves matter: `input.settings` alone matches a read that echoes it
        // back, and `Prisma.InputJsonValue` alone matches the credentials merge.
        const persists =
          /\binput\.(settings|config|options)\b/.test(fn.source) &&
          fn.source.includes("Prisma.InputJsonValue");
        if (!persists) continue;
        checked += 1;
        if (!fn.source.includes(GUARD)) offenders.push(`${model} · ${row.writtenIn}::${fn.name}`);
      }
    }
    expect(checked, "no write function matched the persists-a-blob shape").toBeGreaterThan(0);
    expect(
      offenders,
      `a write persists the caller's config blob without calling ${GUARD} (#906):\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("no code READS a credential-shaped key out of a plaintext blob", () => {
    // The standing form of W8.2's census. The guard refuses a credential name
    // on the way IN; this asks whether anything already expects one on the way
    // out — a provider doing `settings.apiKey` would be a config the guard now
    // makes unwritable, which is a break to find here rather than in support.
    //
    // Scoped to the three owning services: `settings.` elsewhere is a module
    // path or an i18n key, and a matcher that cannot tell those apart reports
    // `settings.setting_not_found` as a config read.
    const OWNERS = /^src\/services\/(shipping|payments|automation)\//;
    const keys = new Map<string, Set<string>>();
    for (const file of sourceFiles()) {
      const rel = file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file;
      if (!OWNERS.test(rel)) continue;
      const source = readSourceWithoutComments(rel);
      const record = (key: string) =>
        (keys.get(key) ?? keys.set(key, new Set()).get(key)!).add(rel);
      // `settings.key` and `settings["key"]`, but not `settings.foo(` (a method
      // on a module named settings) and not `./settings.js` (an import).
      for (const m of source.matchAll(
        /(?:^|[^\w."'/])settings\s*(?:\.(\w+)\b(?!\s*\()|\[\s*"([^"]+)"\s*\])/g,
      )) {
        record(m[1] ?? m[2]!);
      }
      // `stringSetting(context.settings, "endpoint")` and its siblings.
      for (const m of source.matchAll(
        /\b(?:string|number|boolean)Setting\s*\([^,]+,\s*"([^"]+)"/g,
      )) {
        record(m[1]!);
      }
    }
    expect(keys.size, "the settings-key sweep found nothing to check").toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const [key, files] of keys) {
      try {
        assertNoCredentialShapedKeys({ [key]: "x" });
      } catch {
        offenders.push(`${key} — read in ${[...files].join(", ")}`);
      }
    }
    expect(
      offenders,
      "code reads a key out of a plaintext config blob that the #906 guard now refuses on the " +
        "way in. Either the value is a credential and belongs in the encrypted half, or it is " +
        "not and needs an exemption row with its reason:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("the guard has exactly one implementation", () => {
    // The word list is a judgement call, and a second copy of it is a second
    // chance to get it wrong — the reason #939 made the URL check a call rather
    // than a predicate. Anything that defines its own must fail here.
    const declaring = Object.values(WRITTEN_BY).filter((row) =>
      new RegExp(`function\\s+${GUARD}\\b`).test(readSourceWithoutComments(row.writtenIn)),
    );
    expect(declaring, `${GUARD} is defined in a service; it belongs in one module`).toEqual([]);
  });
});
