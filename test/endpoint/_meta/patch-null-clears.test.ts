import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * Every PATCH that resolves a new value against the stored one says whether an
 * explicit `null` can reach it (#819).
 *
 * ## The sentence this file exists for
 *
 * > `??` falls back on `null` as well as on `undefined`, so an explicit `null` —
 * > the caller asking to clear — is read as "the caller said nothing"
 *
 * The issue was reported against one field config. The cost there was worse than
 * a lost write: a FILE form field carrying an upload policy could never be
 * retyped, because the cleared config resolved back to the stale one and the
 * non-FILE guard refused it. There was no payload that succeeded.
 *
 * ## Why a registry rather than five repairs
 *
 * `?? existing.` is a **correct** spelling almost everywhere it appears. On an
 * enum, a boolean or a required string the request cannot carry a `null` at all,
 * so `??` and "undefined means unchanged" agree on every input. The defect is
 * the intersection of that spelling with a property the request CAN null — and
 * that intersection is invisible at the call site, which is why five services
 * had it and only one was reported.
 *
 * So the rule is: every surviving fallback on a stored row says, in this file,
 * why a `null` cannot reach it. The repaired sites are not listed here at all —
 * they use `patchedValue` and there is nothing left to excuse.
 *
 * ## 🔴 The matcher was narrower than the defect, twice (#831, W7.26)
 *
 * `campaign-admin.service.ts` had exactly the reported shape and this file did
 * not see it, because the sweep read `?? existing.<column>` and that service
 * writes `?? existing?.<column>` — an optional chain, since the stored row is a
 * parameter the create path does not supply. Seven fallbacks in one function,
 * none of them ever put to the question, one of them the bug in #831. Two
 * widenings followed and both were measured:
 *
 * - **the binding.** `existing`, `row`, `current` and `stored` are the four
 *   names this codebase gives a stored row, with or without the `?.`. That
 *   added 21 sites, and a second real defect with them —
 *   `customer-tax.service.ts` let `{ taxExempt: true, exemptionReference: null }`
 *   past the guard on the certificate the same request was clearing.
 * - **the pre-filter.** It tested for the binding literally while the pattern
 *   allowed a parenthesis after the operator; `?? (row.message ? …)` matched
 *   the pattern and never reached it. It is `??` alone now, and that found one
 *   more site on its own.
 *
 * And the instrument under both: `withoutComments` was two `replace` passes
 * whose block pass ran first, so a slash-star inside a line comment opened a
 * comment nobody opened. `updateRedirect` — 65 lines — was invisible to this
 * sweep and to every other rule sharing that helper. It is a scanner now, with
 * `test/unit/without-comments.test.ts` holding the cases, including a positive
 * control that the old strip loses exactly that code.
 *
 * ## What is pinned, and in which directions
 *
 * 1. Every `?? <stored row>.<column>` in `src/` is classified, with prose.
 * 2. A row naming a site that no longer exists fails, so the file cannot become
 *    a list of things that used to be true.
 * 3. The sweep is proved non-empty, because a matcher that stopped matching
 *    would make both directions vacuous.
 *
 * ## What this cannot see
 *
 * A third spelling of the same mistake — `value || stored`, or a ternary on
 * truthiness — is a different matcher and is not claimed here. `??` is what the
 * codebase actually writes; when another spelling turns up, it belongs in this
 * file next to these.
 *
 * 🔴 And a **fifth name** for the stored row is the shape that let #831 through
 * the last time this file was widened. The names are enumerated rather than
 * generalised to "any identifier" deliberately — `a ?? b.c` is a correct and
 * ordinary spelling for things that have nothing to do with a PATCH, and a
 * matcher that flagged all of them would be answered with a wall of "not a
 * patch merge" rows, which is how a registry stops being read. The cost of that
 * choice is this paragraph: when a service calls its stored row something else,
 * this file is silent, and the way that is noticed is by a reader remembering
 * it — so it is written where a reader adding a name will be standing.
 */

/** `<file>::<function>::<binding>.<column>` → why an explicit null cannot reach it. */
const SAFE: Record<string, string> = {
  "src/services/account/address.service.ts::editAddress::existing.countryCode":
    "The STORED country, read to check a new `divisionId` against it when the patch names no " +
    "country. The update schema types `countryCode` as a string with a pattern, so an explicit " +
    "null is refused by validation and `body.countryCode` is read first.",
  "src/services/shipping/carrier.service.ts::updateCarrierAdmin::existing.providerKey":
    "The STORED carrier's provider, read to check `settings` when the patch names no provider " +
    "(#145). The body schema types `providerKey` as a string, so an explicit null is refused by " +
    "validation and `input.providerKey` is read first.",
  "src/services/account/notification-preferences.service.ts::updateNotificationPreferences::row.enabled":
    "Not the request's value (F-062): the STORED row's, the fallback for a group the patch " +
    "left out. The body schema types `enabled` as a boolean, so an explicit null is refused " +
    "by validation, and `patch.enabled` is read first.",
  "src/services/wallet/wallet-top-up.service.ts::updateTopUpProduct::current.enabled":
    "Not the write (M80 T80.5): the value the product WILL have, computed to check that a " +
    "product left on sale can still be sold. The body schema types `enabled` as a " +
    "boolean, so null is refused by validation before the service, and the column is NOT NULL.",
  // M81 T81.9: `providerKey` left this list. It can be null now (a product
  // taken out of its store), and is read with `patchedValue`.
  "src/services/wallet/wallet-top-up.service.ts::updateTopUpProduct::current.soldByPayment":
    "Not the write (M81 T81.9): whether the product WILL be sold by payment, computed for the " +
    "same check. The body schema types `soldByPayment` as a boolean, so null is refused by " +
    "validation before the service, and the column is NOT NULL.",
  "src/services/wallet/wallet-top-up.service.ts::updateTopUpProduct::current.priceMinor":
    "Not the write (M81 T81.9): the price the product WILL have, computed to hold it to its " +
    "currency's floor. The body schema types `priceMinor` as an integer of 1 or more, so null " +
    "is refused by validation before the service, and the column is NOT NULL.",
  "src/services/wallet/wallet-top-up.service.ts::updateTopUpProduct::current.priceCurrencyCode":
    "Not the write (M81 T81.9): the currency that price WILL be in, computed for the same " +
    "floor. The body schema types `priceCurrencyCode` as a three-letter string, so null is " +
    "refused by validation before the service, and the column is NOT NULL.",

  "src/services/auth/token.service.ts::rotateRefreshToken::existing.deviceId":
    "Not a PATCH (M80 T80.11). A refresh rotates a session, and the new row names the device the " +
    "old one named unless the request names one again with `X-Device-Id`. The left operand is a " +
    "HEADER that was matched against a pattern, so it is a string or absent and can never be an " +
    "explicit null; there is no way to ask for a session's device to be cleared, and none is " +
    "wanted.",

  "src/services/reference/reference.service.ts::getProvinces::row.id":
    "Not a PATCH — a read of the subdivisions list. `row.isoCode` is the ISO code of a place; one an " +
    "operator added without a code answers with its id instead, so a client always has something to " +
    "key on. Both operands come from the database and there is no request body to send a null in.",

  "src/services/export/definitions/submissions.export.ts::formFieldColumns::row.key":
    "Not a PATCH and not a column write — it is a HEADER label for an export column (#849). " +
    "`row.label` is the label an answer was stored with in `values_json`; it falls back to the " +
    "field key when a submission recorded no label, which the oldest rows in some instances do. " +
    "There is no request here, so no client can send an explicit null: both operands come from " +
    "the database, and `null` means `absent` rather than `cleared` because a header cannot be " +
    "empty — an unnamed column is a file a reader cannot match against their form.",

  "src/services/notifications/template-admin.service.ts::saveTemplateForAdmin::existing.patternArgs":
    'An array with no null in `saveTemplateBodySchema` — `patternArgs` is `{ type: "array" }`, ' +
    "so `patternArgs: null` is a 400 before the service sees it. The CLEARING value for a list is " +
    "`[]`, which is not null and reaches the write as itself. Its sibling `patternRef` does accept " +
    "null and therefore uses `patchedValue` (#934).",
  "src/services/notifications/reminders/reminder-admin.service.ts::updateReminderForAdmin::row.isEnabled":
    "A boolean with no null in `updateReminderBodySchema`, on a column that is not nullable: " +
    "`isEnabled: null` is a 400 before the service sees it (#1333, the route's S6). The `??` " +
    "computes what the reminder WILL be, for the rule that one that is on has an offset; the " +
    "write itself sends the field only when the body named it.",
  "src/services/notifications/reminders/reminder-admin.service.ts::updateReminderForAdmin::row.offsetsMinutes":
    "An array of integers with no null in `updateReminderBodySchema`: `offsetsMinutes: null` is " +
    "a 400 before the service sees it (#1333, S6). The clearing value is `[]`, which is not " +
    "null, reaches the rule as itself, and is refused there for a reminder that is on.",
  "src/services/automation/provider-config.service.ts::updateProviderForAdmin::existing.purpose":
    "An enum over a closed set (`translation` | `assist` | `vision`) and NOT NULLABLE on the " +
    "column: `AutomationProvider.purpose` is a required string, so there is no clearing it — the " +
    "only question is which of the three it is. Appeared in #1002, where the update path started " +
    "judging the EFFECTIVE (providerKey, purpose) pair so a purpose change could not land on an " +
    "adapter that cannot serve it. No route reaches this function yet; when one is wired, its " +
    "body schema declares the enum and `purpose: null` is a 400 before the service sees it.",
  "src/services/user/profile-fields/definitions.service.ts::patchProfileFieldDef::existing.type":
    "An enum. The schema lists the members and does not include null, so `type: null` is a 400 " +
    "before the service sees it.",
  "src/services/user/profile-fields/definitions.service.ts::patchProfileFieldDef::existing.isUnique":
    "A boolean column with no null in its schema — there is no clearing a flag.",
  "src/services/user/profile-fields/definitions.service.ts::patchProfileFieldDef::existing.label":
    "A required string: a definition with no label is not a state the model has.",
  "src/services/automation/provider-config.service.ts::updateProviderForAdmin::existing.providerKey":
    "The adapter key, a required string checked against the registry one line above. A provider " +
    "with no adapter cannot be stored.",
  "src/services/payments/payment-method.service.ts::updatePaymentMethodAdmin::existing.providerKey":
    "The provider's key, a required string on the column and in `updatePaymentMethodBodySchema` " +
    "(no null): a method with no provider cannot be stored. Read only to judge the effective " +
    "(provider, isOffline) pair (F-528).",
  "src/services/payments/payment-method.service.ts::updatePaymentMethodAdmin::existing.isOffline":
    "A boolean column with no null in its schema; there is no clearing a flag. Read only to " +
    "judge the effective (provider, isOffline) pair (F-528).",
  "src/services/automation/provider-config.service.ts::updateProviderForAdmin::existing.enabled":
    "A boolean column with no null in its schema, and the flag that gates the credential " +
    "completeness check two lines below.",
  "src/services/form/form-admin.service.ts::editField::existing.type":
    "An enum, as above. The CONFIG on this same write is the one that could be nulled, and it is " +
    "`patchedValue` now.",
  "src/services/settings/settings.service.ts::updateSettingForAdmin::existing.type":
    "An enum listed in the schema without null. The CONFIG on this same write was the nullable " +
    "one, and it is `patchedValue` now.",
  "src/services/content/content-field-admin.service.ts::editContentFieldDef::existing.type":
    "An enum listed in the schema without null, and a change of it is refused outright over stored " +
    "values (#827) before anything is resolved.",
  "src/services/commerce/tax/tax-admin.service.ts::updateTaxRateForAdmin::existing.validFrom":
    "A NON-nullable DateTime. `validFrom: null` parses to null and there is no legal way to store " +
    "that, so falling back on the stored date is the only answer the column allows — unlike " +
    "`validTo` beside it, which IS nullable and is written with an explicit `undefined` check.",
  "src/services/commerce/tax/tax-admin.service.ts::updateTaxRateForAdmin::existing.isActive":
    "A boolean column with no null in its schema; it decides whether the overlap check runs, not " +
    "what is stored.",

  // --- campaigns (#831) -----------------------------------------------------
  // The three NULLABLE properties this function reads — `currencyCode`,
  // `startsAt` and `endsAt` — are `patchedValue` now and are not listed here.
  // These four are the rest of the same `validate`, and they were invisible
  // until the binding half of the matcher learned about `existing?.`.
  "src/services/commerce/campaign-admin.service.ts::validate::existing.discountKind":
    "An enum (`PERCENT`/`FIXED`/`PRICE_OVERRIDE`) listed in `campaignProps` without null, so a " +
    "`discountKind: null` is a 400 before the service runs. It decides which branch of the " +
    "ceiling check applies, not what is stored.",
  "src/services/commerce/campaign-admin.service.ts::validate::existing.value":
    '`{ type: "integer", minimum: 0 }` — a sale with no amount is not a state the column has, ' +
    "and the `?? 0` below it is the create path's default rather than a clear.",
  "src/services/commerce/campaign-admin.service.ts::validate::existing.scope":
    "An enum listed without null, defaulting to `ALL`. Clearing the scope of a campaign is not a " +
    "request the model can express.",
  "src/services/commerce/campaign-admin.service.ts::validate::existing.targets":
    "An array property with no null in its schema — an empty list is how a caller says 'none', " +
    "and it is a different request from omitting the key, which this fallback honours.",

  // --- not a PATCH merge ----------------------------------------------------
  // The matcher keys on the NAME the stored row conventionally has, so it also
  // finds `??` between two columns of one row. Each is listed rather than
  // excluded by a cleverer pattern: an exclusion that guesses is how a real
  // merge gets skipped for looking like one of these.
  "src/services/commerce/ops-alerts.service.ts::sweepStockDrift::row.productUnitId":
    "Both sides are columns of the SAME row — a human code falling back on the id when a unit " +
    "has none. No request is being merged into anything.",
  "src/services/import/failure-report.ts::loadFailureReport::stored.length":
    "A count read from the job falling back on the length of the rows actually stored. `stored` " +
    "is an array here, not a row, and nothing is being patched.",
  "src/services/membership/entitlement.service.ts::isUsable::row.plan":
    "`row.quotaRemaining ?? row.plan.quotaAmount` — a read deciding whether an entitlement is " +
    "spent, falling back from the subscription to its plan. There is no request in scope.",
  "src/services/reports/tax-report.service.ts::toReportOrder::row.paidAt":
    "`row.effectiveAt ?? row.paidAt` — which date a report line belongs to, both of them columns " +
    "of the order being reported on.",
  "src/services/security/activity-feed.service.ts::listSecurityActivity::row.actorId":
    "`row.impersonatorId ?? row.actorId` — who to attribute a feed line to when it was performed " +
    "under impersonation. A read, over rows that already exist.",
  "src/services/timeline/timeline.service.ts::adapterRows::row.message":
    "`row.metadata ?? (row.message ? { message: row.message } : null)` — an order event's " +
    "payload, falling back from its structured metadata to its free-text message. Both are " +
    "columns of the row being adapted, and the fallback is what the timeline renders, not what " +
    "is stored. 🔴 It is here because the pre-filter learned to be `??` alone: the earlier one " +
    "tested for `?? row` literally, and this one is spelled `?? (row` — the pattern allowed the " +
    "parenthesis and the filter in front of it did not.",
  "src/services/seo/sitemap/contributors.ts::urls::row.publishedAt":
    "`row.updatedAt ?? row.publishedAt` — the `lastModified` a sitemap entry advertises, falling " +
    "back when a row has never been edited since publication.",

  // --- a request, but null cannot reach the fallback -------------------------
  "src/services/media/upload-policy.ts::normalizeUploadPolicy::existing.minFiles":
    'The four size bounds are `{ type: "integer" }` in both schemas that carry them, and the ' +
    "loop above refuses a non-integer through `assertInteger` before `out` is read — so a null " +
    "is a 422 naming the field and never reaches this line.",
  "src/services/media/upload-policy.ts::normalizeUploadPolicy::existing.maxFiles":
    "As `minFiles`: an integer in the schema, and refused by `assertInteger` before this line " +
    "runs. The pair is read together so an inverted range is caught from either side.",
  "src/services/media/upload-policy.ts::normalizeUploadPolicy::existing.minBytes":
    "As `minFiles`: an integer in the schema, refused by `assertInteger` above, and read here " +
    "only to judge the range the request would leave behind.",
  "src/services/media/upload-policy.ts::normalizeUploadPolicy::existing.maxBytes":
    "As `minFiles`, with one difference worth keeping: the `undefined` this one can still hold " +
    "is the CREATE path having no bound at all, which the line below refuses outright rather " +
    "than defaulting.",
  "src/services/media/upload-policy.ts::normalizeUploadPolicy::existing.isPrivate":
    '`{ type: "boolean" }` in both schemas — there is no clearing a flag. It is read against ' +
    "the stored `storageTarget` so a patch arriving as either half of the private-on-public " +
    "pair is caught.",
  "src/services/membership/plan.service.ts::updatePlan::current.volumeType":
    "An enum (`TIME`/`QUOTA`/`BOTH`) listed without null. It decides which of the plan's volume " +
    "fields are required, so it is read from the merged plan on purpose.",
  "src/services/notifications/template-admin.service.ts::previewTemplateForAdmin::row.subject":
    'A PREVIEW rather than a write, and `subject` is `{ type: "string" }` in the preview body ' +
    "— a template with no subject is not a thing to render.",
  "src/services/notifications/template-admin.service.ts::previewTemplateForAdmin::row.body":
    "As `subject` beside it: a non-nullable string on a preview that stores nothing. The " +
    "candidate is an unsaved draft, and the stored row is what an unspecified half renders as.",
  "src/services/seo/redirect.service.ts::updateRedirect::row.matchKind":
    "An enum (`exact`/`pattern`) listed without null. 🔴 Worth its own line for a second reason: " +
    "this site was invisible until W7.26 repaired `withoutComments`, because a comment two lines " +
    "above it contains a slash-star and the old two-pass strip read the next 65 lines as a " +
    "comment.",
};

/**
 * 🔴 The BINDING is part of the matcher, and it started as one spelling of one
 * name (#831).
 *
 * `?? existing.<column>` missed `?? existing?.<column>` — an optional chain,
 * because the stored row is a parameter that may be absent on the create path —
 * and that is the whole of why wave 6 repaired five services and left
 * `campaign-admin.service.ts` with all seven of its fallbacks unexamined, one
 * of which was the reported bug. It also missed the three other names this
 * codebase gives the stored row.
 *
 * The names are enumerated rather than generalised to "any identifier":
 * `a ?? b.c` is a correct and common spelling for things that have nothing to
 * do with a PATCH, and a matcher that flagged all of them would be answered
 * with a wall of "not a patch merge" rows — which is how a registry stops being
 * read. A fifth name for the same thing is the shape this cannot see, and it is
 * said again in the header.
 */
const PATTERN = /\?\?\s*\(?\s*(?:parseConfig\()?(existing|row|current|stored)\??\.(\w+)/g;

/** Source files to sweep, from git so a new one cannot be missed. */
function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"));
}

interface Site {
  key: string;
  file: string;
}

function sweep(): Site[] {
  const sites: Site[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(file, "utf8");
    // 🔴 The pre-filter is `??` and nothing narrower, because a cheap filter
    // that can hide a site is not a cheap filter. Its predecessor tested for
    // `?? existing.` literally while the pattern below allows a parenthesis
    // and any whitespace between the two — and `timeline.service.ts` writes
    // `?? (row.message ? …)`, which the pattern matched and the filter in front
    // of it refused to hand over. Measured: loosening it added a site.
    if (!source.includes("??")) continue;
    for (const fn of functionBlocks(source)) {
      // Comments are stripped by the shared scanner rather than line by line:
      // `content-field-admin.service.ts` carries two comments that QUOTE the
      // offending spelling to warn against it, and a sweep that counted prose
      // would demand a classification for a line that is already the warning.
      for (const match of withoutComments(fn.source).matchAll(PATTERN)) {
        sites.push({ key: `${file}::${fn.name}::${match[1]}.${match[2]}`, file });
      }
    }
  }
  return sites;
}

describe("a PATCH that falls back on the stored value says whether null can reach it", () => {
  it("finds the sites at all", () => {
    // The guard on the guard. A matcher that stopped matching — a rename, a
    // reformat, a `git ls-files` glob that matches nothing — would make every
    // assertion below vacuously true.
    const sites = sweep();
    expect(sites.length, "the stored-row fallback sweep found nothing at all").toBeGreaterThan(10);
    expect(new Set(sites.map((s) => s.file)).size).toBeGreaterThan(4);
    // Deliberately loose. Every repair REMOVES a site — `patchedValue` leaves
    // nothing for this sweep to find — so a bound set at today's 32 would make
    // the next correct fix look like a broken matcher, and the cheapest way out
    // of that would be to leave the `??` alone.
    expect(
      new Set(sites.map((site) => site.key.split("::")[2]!.split(".")[0]!)).size,
      "every binding name in the pattern should still be represented somewhere",
    ).toBeGreaterThan(2);
  });

  it("classifies every one of them", () => {
    const unclassified = sweep()
      .map((site) => site.key)
      .filter((key) => !(key in SAFE));
    expect(
      [...new Set(unclassified)],
      "a PATCH resolves a column with `??` and nothing says whether the request can send null " +
        "for it — if it can, an explicit null is being read as 'unchanged'. Repair it with " +
        "`patchedValue`, or add a row saying why null cannot reach it.",
    ).toEqual([]);
  });

  it("keeps no stale row", () => {
    const found = new Set(sweep().map((site) => site.key));
    for (const [key, reason] of Object.entries(SAFE)) {
      expect.soft(found.has(key), `${key} is not in the code any more — drop its row`).toBe(true);
      expect.soft(reason.length, `${key} needs a reason, not a placeholder`).toBeGreaterThan(40);
    }
  });
});
