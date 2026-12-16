import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { saleFieldKeys } from "../../../src/services/commerce/sale-rules/registry.js";
import { LEGACY_SETTING_KEYS } from "../../../src/services/commerce/sale-rules/legacy-settings.js";

/**
 * A sale-rule key a reader takes out is a key a writer can set (#1059).
 *
 * A settings key is a contract between a reader and a writer, and nothing in
 * this codebase checked that the writer exists. `resolveSaleRules` answers from
 * `type rule → legacy setting → panel default`, and every step of that chain is
 * keyed: a key on no panel and in no legacy map resolves to `undefined` at every
 * step, so the reader's own code default is the ONLY value any instance can
 * ever see. The reader looks configurable, the panel has nothing to set, and the
 * two never meet. Seven keys were in exactly that state, two of them bounding
 * money an operator may type onto an order.
 *
 * The rule: **every key a reader takes out of a resolved bundle is a registered
 * panel field, a legacy setting key, or an entry in {@link CODE_ONLY} with a
 * reason.**
 *
 * ## Both populations are derived, and one of them was the whole difficulty
 *
 * The DECLARED side is the registry itself — `saleFieldKeys()` plus
 * `LEGACY_SETTING_KEYS` — never a list in this file, so a panel that loses a
 * field is visible here the same day.
 *
 * 🔴 The READ side cannot be scanned for `values[…]`, and that is the finding
 * this rule exists on top of. There are two idioms:
 *
 * ```ts
 * const ttl = values[RESERVE_TTL_HOURS_KEY];                    // A — visible
 * const positive = (key: string, fallback: number) => { … values[key] … };
 * maxUnitCents: positive(FREE_LINE_MAX_UNIT_CENTS_KEY, DEFAULT) // B — invisible
 * ```
 *
 * Idiom B closes over the bundle inside a local helper, so the subscript names a
 * PARAMETER and the key never appears next to a bracket. **Four of the seven
 * unregistered keys use it.** A scan that reads subscripts finds three of seven
 * and reports a clean tree — the shape !280 recorded as _a registry cannot see
 * the idiom it recommends_, met head on rather than discovered later.
 *
 * So the read universe is built from the `*_KEY` CONSTANTS a reader passes: a
 * subscript when there is one, and otherwise the argument to a local helper that
 * is itself a subscript. `IDIOM_B_FLOOR` below pins the second population by
 * MEMBERS, so a change that quietly stops seeing it fails here rather than
 * passing with a smaller tree.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");
const SRC = join(REPO_ROOT, "src");

/** The resolver whose answer this rule is about. */
const RESOLVER = "resolveSaleRules(";

/**
 * Keys read from code and deliberately settable by nobody.
 *
 * Each needs a reason, and "nobody has panelled it yet" is NOT one — that is
 * {@link AWAITING_1059} below. An entry here is a decision that the value is not
 * an operator's to set.
 */
const CODE_ONLY: Readonly<Record<string, string>> = {};

/**
 * 🔴 The keys #1059 found — **now empty, and that is the answer**.
 *
 * All seven were read from a resolved bundle and supplied by nothing, so every
 * instance ran on the reader's code default for ever. Two bounded MONEY an
 * operator may type onto an order and one was a backdating window whose own
 * comment said _"an owner who wants it off sets the bound to ZERO"_ — an
 * instruction nobody could follow. W5.9 put three on the reservation panel and
 * four on a new `order_desk` panel; none was declared code-only, because §6.3's
 * own answer is that **half is the one answer that cannot be right** and every
 * one of these readers already took a `typeKey`.
 *
 * The list stays, empty, because the assertion below is an EQUALITY. An
 * exemption says _decided_; this said _found, and not yet answered_. Emptying it
 * is what makes the repair visible here, and the equality is why it had to be
 * emptied rather than left to rot: a repaired key that stayed listed would have
 * turned this red.
 */
const AWAITING_1059: readonly string[] = [];

/**
 * 🔴 The keys reached ONLY through idiom B, by name.
 *
 * The second floor, and the more important one. Every member here is invisible
 * to a `values[…]` scan; if this set shrinks, the rule has lost the half that
 * was hard to see, and the tree gets cleaner without anything being fixed.
 */
const IDIOM_B_FLOOR = [
  "checkout_auto_reserve",
  "checkout_guest_enabled",
  "order_free_line_max_total_cents",
  "order_free_line_max_unit_cents",
  "reserve_max_extension_hours",
  "reserve_max_lifetime_hours",
  "shipping_vat_inclusive",
] as const;

/** A sale-rule key, as the registry spells one. */
const KEY_SHAPE = /^[a-z][a-z0-9_]*$/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [full]
      : [];
  });
}

/** `export const SOMETHING_KEY = "some_key"` across the tree, name → value. */
function keyConstants(files: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/const ([A-Z][A-Z0-9_]*_KEY)\s*=\s*"([^"]+)"/g)) {
      if (!out.has(m[1]!)) out.set(m[1]!, m[2]!);
    }
  }
  return out;
}

interface Read {
  key: string;
  /** `A` — a subscript or a property. `B` — an argument to a closing helper. */
  idiom: "A" | "B";
  where: string;
}

/**
 * Every variable in a block that holds a RESOLVED BUNDLE's values.
 *
 * Not the bundle itself: `ResolvedSaleRules` carries `enabled` and `source`
 * beside `values`, and reading `rules.enabled` is not reading a rule key. The
 * first version of this scan did not make that distinction and reported
 * `enabled` as an unregistered key — a false positive that would have been
 * "fixed" by adding it to a panel.
 */
function bundleNames(block: string): string[] {
  const names = new Set<string>();
  if (/const \{\s*values\s*\}/.test(block)) names.add("values");
  if (/const \[\s*\{\s*values\s*\}/.test(block)) names.add("values");
  for (const m of block.matchAll(/const \{\s*values\s*:\s*(\w+)\s*\}/g)) names.add(m[1]!);
  for (const m of block.matchAll(/const (\w+)\s*=\s*[^;]*\.values\s*;/g)) names.add(m[1]!);
  return [...names];
}

function readsIn(block: string, where: string, constants: Map<string, string>): Read[] {
  const found: Read[] = [];
  const add = (key: string | undefined, idiom: "A" | "B") => {
    if (key && KEY_SHAPE.test(key)) found.push({ key, idiom, where });
  };

  // `(await resolveSaleRules(k)).values.some_key` — no variable at all.
  for (const m of block.matchAll(/resolveSaleRules\([^;]*?\)\)\.values\.([a-z][A-Za-z0-9_]*)/g)) {
    add(m[1], "A");
  }

  const bundles = bundleNames(block);
  for (const bundle of bundles) {
    const b = bundle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // A property read, never a CALL: a rule value is data. `values.get(k)` is a
    // Map in the same file, and excluding calls is what tells them apart.
    for (const m of block.matchAll(
      new RegExp(`${b}\\.([a-z][A-Za-z0-9_]*)(?![A-Za-z0-9_(])`, "g"),
    )) {
      add(m[1], "A");
    }
    for (const m of block.matchAll(new RegExp(`${b}\\[\\s*"([^"]+)"\\s*\\]`, "g"))) add(m[1], "A");
    for (const m of block.matchAll(new RegExp(`${b}\\[\\s*([A-Z][A-Z0-9_]*_KEY)\\s*\\]`, "g"))) {
      add(constants.get(m[1]!), "A");
    }
  }

  // 🔴 Idiom B. A local helper whose own body subscripts a bundle with its first
  // parameter; every `*_KEY` constant handed to it is a read of that key.
  for (const helper of block.matchAll(/const (\w+)\s*=\s*\(\s*(\w+)[^)]*\)\s*(?::[^=]*?)?=>/g)) {
    const [, name, param] = helper;
    const body = block.slice(
      helper.index + helper[0].length,
      helper.index + helper[0].length + 500,
    );
    const closesOver = bundles.some((bundle) =>
      new RegExp(`${bundle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\[\\s*${param}\\s*\\]`).test(
        body,
      ),
    );
    if (!closesOver) continue;
    const escaped = name!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const call of block.matchAll(
      new RegExp(`\\b${escaped}\\(\\s*([A-Z][A-Z0-9_]*_KEY)`, "g"),
    )) {
      add(constants.get(call[1]!), "B");
    }
  }
  return found;
}

/**
 * The resolver's OWN module is excluded: it builds the bundle rather than
 * reading rules out of one, and its `values[key]` writes are the chain being
 * described, not a reader taking a key.
 */
const files = walk(SRC).filter((file) => !file.includes(`${"sale"}-rules`));
const constants = keyConstants(walk(SRC));

const reads: Read[] = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  if (!source.includes(RESOLVER)) continue;
  const rel = relative(REPO_ROOT, file);
  for (const block of functionBlocks(source)) {
    if (!block.source.includes(RESOLVER)) continue;
    reads.push(...readsIn(block.source, `${rel} → ${block.name}`, constants));
  }
}

const DECLARED = new Set<string>([...saleFieldKeys(), ...Object.keys(LEGACY_SETTING_KEYS)]);
const READ = new Set(reads.map((r) => r.key));
const sitesOf = (key: string) => [
  ...new Set(reads.filter((r) => r.key === key).map((r) => r.where)),
];

describe("a sale-rule key a reader takes out is a key a writer can set (#1059)", () => {
  it("the declared universe comes from the registry, not from this file", () => {
    // AC1. `saleFieldKeys()` is the panels' own field map and `LEGACY_SETTING_KEYS`
    // the fallback chain's; both are imported. A panel that drops a field changes
    // this number without anybody editing the test, which is the point.
    // Measured 2026-09-17: 53 panel fields across 15 panels, plus 6 legacy keys,
    // 3 of which a panel also owns — 56 distinct. The wave's own plan said 71
    // across 17, which was wrong; the numbers here are floors rather than pins
    // so a panel landing does not fail an unrelated build, and the MEMBERS are
    // in the message.
    expect(saleFieldKeys().length).toBeGreaterThanOrEqual(53);
    expect(Object.keys(LEGACY_SETTING_KEYS).length).toBeGreaterThanOrEqual(6);
    expect(
      DECLARED.size,
      `declared keys: ${[...DECLARED].sort().join(", ")}`,
    ).toBeGreaterThanOrEqual(56);
  });

  it("🔴 the read universe is not empty, and it contains the seven by name", () => {
    // AC3. A scan that found nothing would satisfy every other assertion here.
    // Measured 2026-09-17: 64 read sites across 18 readers, 44 distinct keys.
    expect(reads.length).toBeGreaterThanOrEqual(60);
    expect(READ.size).toBeGreaterThanOrEqual(44);
    for (const key of AWAITING_1059) {
      expect
        .soft(READ.has(key), `the scan lost sight of ${key} — the rule has gone blind`)
        .toBe(true);
    }
  });

  it("🔴 the idiom the scan nearly missed is pinned by its MEMBERS", () => {
    // AC2, and the assertion the whole rule stands on. Four of the seven are
    // reachable ONLY through a closing helper; a scan that reads subscripts sees
    // three of seven and reports a clean tree.
    const viaB = new Set(reads.filter((r) => r.idiom === "B").map((r) => r.key));
    for (const key of IDIOM_B_FLOOR) {
      expect
        .soft(
          viaB.has(key),
          `${key} is read through a helper that closes over the bundle, and the scan stopped seeing it`,
        )
        .toBe(true);
    }
  });

  it("🔴 every key read is a key somebody can set, or is one this wave has named", () => {
    // AC5 + AC6, in both directions and from one assertion. DECLARED comes from
    // the registry, so: a reader added for an unregistered key fails (it is not
    // in AWAITING_1059); a key removed from its panel while a reader still takes
    // it fails (same reason); and a key REPAIRED fails too, because it is still
    // listed. The last of those is what stops the list outliving its reason.
    const offenders = [...READ].filter((key) => !DECLARED.has(key) && !(key in CODE_ONLY)).sort();
    expect(
      offenders,
      `every key here is read from a resolved bundle and supplied by no panel, no legacy mapping and no CODE_ONLY entry, so every instance is stuck on the reader's own default:\n${offenders.map((key) => `  ${key} — read at ${sitesOf(key).join(", ")}`).join("\n")}`,
    ).toEqual([...AWAITING_1059].sort());
  });

  it("a registered key that is read is NOT reported", () => {
    // AC4, the positive control. Without it the rule above is satisfied by a
    // scan that finds nothing at all.
    for (const key of ["reserve_enabled", "wallet_cashback_percent", "shipping_active"]) {
      expect.soft(READ.has(key), `${key} should be in the read population`).toBe(true);
      expect.soft(DECLARED.has(key)).toBe(true);
    }
  });

  it("every CODE_ONLY entry is actually read, and carries a reason", () => {
    // An exemption for a key nobody reads is a line that outlived its reason.
    for (const [key, reason] of Object.entries(CODE_ONLY)) {
      expect.soft(READ.has(key), `${key} is exempted and read by nobody`).toBe(true);
      expect
        .soft(DECLARED.has(key), `${key} is exempted AND registered — drop the exemption`)
        .toBe(false);
      expect.soft(reason.length, `${key}'s exemption has no reason`).toBeGreaterThan(30);
    }
  });
});
