import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Every place that converts money at a stored rate is named here (#980).
 *
 * ## The sentence this file exists for
 *
 * > A conversion that cannot say which observation it used is a number with no
 * > age, and no maximum age exists to make the question unnecessary.
 *
 * #980 reported **two** currency-conversion implementations with different
 * contracts for the same question, one of them dead. The census found
 * **eight** call sites of `findLatestExchangeRate`, six of which no issue
 * names. That gap is the reason this is a registry rather than a fix: the
 * defect was never "these two disagree", it was "nobody was counting".
 *
 * ## What the rows record
 *
 * Keyed `<file>::<function>`, never on a line number — a pin that moves when
 * somebody adds an import is a pin that gets deleted rather than read. Each row
 * says what the site does with the rate and, in particular, **whether the
 * observation's date reaches anybody**. A new site with no row fails; a row
 * whose site is gone fails. Both directions, because a registry that only grows
 * is a list, not a rule.
 *
 * ## What this cannot see
 *
 * Whether a row's prose is still true. It pins the SET, not the behaviour — a
 * site that stops publishing `effectiveAt` keeps its row and passes here. The
 * scenarios that assert the publishing live with each surface
 * (`catalog.test.ts` for a price, `currency-registry.test.ts` for the
 * resolver). This file's job is that the eighth site cannot become a ninth
 * without somebody writing down which contract it implements.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const LOOKUP = /\bfindLatestExchangeRate\s*\(/;

/** The repository that DECLARES the lookup — not a consumer of it. */
const DECLARER = "src/repositories/currency/currency.repository.ts";

/**
 * Every site that reads a stored rate, and what it does with the observation.
 *
 * `shipping.service.ts::buildConverter` was the one that dropped it — the
 * same defect #980 reported for a catalogue price, in a surface no issue named
 * — and it returned `approximate: true` for BOTH the converted and the
 * could-not-convert branch, so the flag could not tell the two apart. #1087
 * repaired both; its row says how.
 */
const SITES: Record<string, string> = {
  "src/services/catalog/price.service.ts::buildPriceContext":
    "the catalogue display conversion. Loads `{ value, at }` into `PriceContext.rate`; " +
    "`convertOrKeep` puts `at` on `ResolvedPrice.rateUsedAt` and the DTOs publish it (#980).",
  "src/services/wallet/wallet-transfer.service.ts::transferBetweenWalletsForCustomer":
    "a wallet-to-wallet transfer. Publishes `rateUsedAt` on the response — the precedent the " +
    "price DTO was made to follow.",
  "src/services/currency/spend-conversion.ts::convertSpend":
    "the metered-spend ledger. Publishes `asOf: rate.effectiveAt`, and pushes a row onto " +
    '`unconvertible` with `reason: "no_rate"` rather than dropping it silently.',
  "src/services/reports/definitions/notification.reports.ts::convert":
    "the notification-spend report. Publishes `fxRate` and `fxAsOf` per row. 🔴 A NESTED " +
    "`async function` inside the row builder, which `functionBlocks` could not see until " +
    "#980 taught it the shape — so this site belonged to no block and was the eighth the " +
    "first version of this rule counted as seven.",
  "src/services/inventory/cost-entry.ts::resolveCostTriple":
    "an inventory cost at acquisition. Stores `costRateId` — a reference to the observation " +
    "ROW, which is stronger than a date — and REFUSES when no rate exists, because a coerced " +
    "cost produces a margin of 100%.",
  "src/services/commerce/ops-alerts.service.ts::sweepStaleRates":
    "🔴 the staleness monitor. #980 says there is no staleness threshold anywhere; that is " +
    "not quite right — there is no threshold that BLOCKS a conversion, deliberately, but this " +
    "site raises `commerce.exchange_rate.stale` with the age in days. Refusing to show a price " +
    "is worse than showing an old conversion of one, so the bound is an alert, not a gate.",
  "src/services/currency/rates/refresh.service.ts::findStaleRatePairs":
    "the refresher's own read: which pairs are past the cutoff, reported with `newestAt`.",
  "src/services/shipping/shipping-admin.service.ts::rateToDefaultExists":
    "🔴 the one site that reads a rate and converts NOTHING. #851 refuses a shipping rate in a " +
    "currency the shop cannot quote, and #914's sibling flag reports the ones already stored; " +
    "both ask only whether an observation EXISTS today, and neither multiplies by it. There is " +
    "no figure for an age to be attached to, which is why the row says so explicitly rather " +
    "than leaving a reader to infer a missing `effectiveAt` is the familiar defect. What it " +
    "shares with every row above is the staleness question: a rate observed years ago still " +
    "answers `true` here, and that is deliberate — the alternative is a live shop losing a " +
    "shipping option because nobody refreshed a pair.",
  "src/services/shipping/shipping.service.ts::buildConverter":
    "a shipping quote. Loads `{ value, at }` and returns a `Conversion` carrying `rateUsedAt`; " +
    "the engine keeps the OLDEST observation among a quote's converted inputs — a fee is as " +
    "current as its stalest part — and the offer DTO publishes it (#1087). 🔴 An amount with " +
    "no rate is `{ unconvertible: true, from }`, and the method becomes unavailable with " +
    "`shipping.rate_not_convertible`: it used to keep the figure and flag it `approximate`, " +
    "which put a fee on the wire in a currency nobody named.",
};

interface Site {
  key: string;
  file: string;
}

function census(): Site[] {
  const files = execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/") && f !== DECLARER);

  const found: Site[] = [];
  for (const file of files) {
    const source = readFileSync(`${REPO}/${file}`, "utf8");
    // Cheap prefilter — the import line alone must not qualify a file, so the
    // per-block match below is what actually decides.
    if (!LOOKUP.test(source)) continue;
    for (const block of functionBlocks(source)) {
      if (LOOKUP.test(block.source)) found.push({ key: `${file}::${block.name}`, file });
    }
  }
  return found;
}

describe("every stored-rate conversion is named, with what it does with the date (#980)", () => {
  const sites = census();

  it("finds the call sites at all — the matcher itself must not rot", () => {
    // Eight, and the number is the finding: the issue reported two.
    expect(sites.length).toBeGreaterThanOrEqual(8);
    expect(new Set(sites.map((s) => s.file)).size).toBeGreaterThanOrEqual(7);
  });

  it("no site converts money at a stored rate without a row saying what it does", () => {
    const missing = sites.filter((s) => !(s.key in SITES)).map((s) => s.key);
    expect(
      missing,
      missing.length === 0
        ? ""
        : "These read a stored exchange rate and are not in SITES. Add a row saying what the " +
            "site does with the observation — in particular whether its date reaches a reader, " +
            "because there is no maximum rate age and reporting it is the only mitigation " +
            "there is:\n  " +
            missing.join("\n  "),
    ).toEqual([]);
  });

  it("every row is still a real site — a stale one is a rule that grew a blind spot", () => {
    const keys = new Set(sites.map((s) => s.key));
    const stale = Object.keys(SITES).filter((key) => !keys.has(key));
    expect(
      stale,
      stale.length === 0
        ? ""
        : "These rows name no site any more (moved, renamed or gone). Remove or re-key " +
            `them:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every row carries a reason, not a tick", () => {
    const thin = Object.entries(SITES)
      .filter(([, reason]) => reason.trim().length < 40)
      .map(([key]) => key);
    expect(thin, "a row whose reason is a word is a row nobody will read").toEqual([]);
  });
});
