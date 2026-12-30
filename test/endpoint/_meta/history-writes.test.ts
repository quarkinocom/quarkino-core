import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trackedModels } from "../../../src/services/history/registry.js";
import { composeFirstParty } from "../../helpers/composition.js";
import {
  outsideTheProject,
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
} from "../../helpers/project-entries.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A tracked model is not written behind the history's back (M37 T37.1b, AC2).
 *
 * The goal is that a new endpoint CANNOT forget to record a change. The obvious
 * mechanism — a Prisma client extension that captures automatically — was tried
 * and rejected on evidence: inside a `query` extension,
 * `Prisma.getExtensionContext(this)` yields the model delegate, with no
 * `changeRecord` and no `$transaction`, so the history row could only be
 * written outside the caller's transaction. A rolled-back change would then
 * leave a record claiming it happened, and a history containing changes that
 * did not occur is worse than one missing an entry: nothing in the data can
 * falsify it.
 *
 * So the capture takes the caller's client, and "cannot forget" is enforced
 * here instead — the `role-writes.test.ts` device. Every module that writes a
 * tracked model is either a CAPTURING writer, checked to actually capture, or
 * an EXEMPT one that says which untracked columns it touches and why. A module
 * in neither fails, by file and line.
 */

/** Modules that write a tracked model AND record the change. */
const CORE_CAPTURING: Readonly<Record<string, string>> = {
  "src/services/account/merge/absorb.ts":
    "a merge of two accounts (M81 T81.12): the absorbed account's row becoming a tombstone. The " +
    "re-pointing of `mergedIntoId` on accounts absorbed earlier is an untracked column.",
  "src/services/account/merge/kernel-steps.ts":
    "the same merge: an email or a phone passing from the absorbed account to its survivor, " +
    "captured on both. The survivor's `preferences` is the one write beside it.",
  "src/repositories/authz/admin-reach.repository.ts":
    "the back-office door an invitation opens (#181 B2): `User.role` to ADMIN, captured on the " +
    "acceptance's transaction with its values, as the demotion that closes it is.",
  "src/repositories/user/user.repository.ts":
    "the account: profile edits, status, email and admin-created customers.",
  "src/repositories/account/address.repository.ts":
    "the address book (F-280): create, edit, a default moving, promotion and delete, each " +
    "captured on the book's own transaction, values withheld.",
  "src/repositories/settings/setting.repository.ts":
    "instance configuration: create, update, delete, and a restore from the history (T37.1d, F-035).",
  "src/repositories/content/entry.repository.ts": "editorial saves and publish-state changes.",
  "src/repositories/i18n/message-override.repository.ts":
    "an operator's override of one catalogue message (#20 D14): set, replaced, removed, and a " +
    "restore from the history, each captured in its own transaction.",
  "src/repositories/content/entry-purge.repository.ts":
    "an entry leaving the trash for good (M71 T71.8): the delete is captured on the purge's " +
    "transaction client with the row as it was, so a recipe's removal leaves a record of each " +
    "page it took back.",
  "src/services/content/entry-pin.service.ts":
    "pin, unpin and reorder (M44 T44.4a) — each writes `pinnedAt`, `pinnedBy`, `pinnedOrder` and " +
    "`pinnedUntil` across a translation group and captures the before/after of every row it " +
    'moved, in ONE batch per act. The expiry sweep captures too: "why is this no longer first" ' +
    "is a question an editor asks, and it is only answerable if the lapse left a row.",
  "src/services/content/entry-restore.service.ts":
    "puts a soft-deleted entry back (#1103). The restore writes `deletedAt`, `status`, " +
    "`publishedAt`, both schedules, `slug` and `urlEncode` — and `captureChange` records the " +
    'before and after in the same transaction, which is what answers "who brought this back, ' +
    'and under what name" when the name is not the one it left with.',
  "src/services/content/entry-duplicate.service.ts":
    "creates an entry as a copy of another (M45 T45.1a). The create is captured on the same " +
    "transaction client; the later `update` only re-points references inside `data`, which is " +
    "not tracked.",
  "src/repositories/order/order.repository.ts": "order edits, as opposed to workflow transitions.",
  "src/repositories/cart/cart.repository.ts":
    "the sign-in's merge claiming a guest's unpaid order for the account (#277): `userId` and " +
    "`cartId`, captured before and after in the merge's own transaction.",
  "src/services/authz/role-admin.service.ts": "both halves of the grant path.",
  "src/services/authz/reference-data.ts":
    "the system roles' grants as reference data (M71 T71.3): a grant the sync adds or removes " +
    "is captured on the sync's transaction client, as the admin's grant path captures its own.",
  "src/data/bootstrap/bootstrap.ts":
    "the first owner and the install tier (M71 T71.6): the account it creates and the role " +
    "column it raises on one that existed are captured on the bootstrap's transaction client, " +
    "attributed to the system. The password hash is excluded by name.",
  "src/data/bootstrap/accounts.ts":
    "the system roles the bootstrap gives the first owner and the install tier, and a demo " +
    "recipe gives its account (M71 T71.6): every grant, and a lapsing one made permanent, is " +
    "captured on the caller's transaction client beside the write, attributed to the system.",
  "src/services/order/claim/claim.service.ts":
    "the decision on one returned item (#1040): inspection notes (`inspectedReason`, `damaged`, " +
    "`condition`) and the verdict (`outcome`, `acceptedQty`, `rejectedReason`), each captured on " +
    "the transaction client beside its write. It was unguarded until the corpus was derived from " +
    "the registry — the old pattern named six of the eight tracked models.",
  "src/services/membership/subscription.service.ts":
    "every lifecycle move of a membership (#1040): the create and the operator grant or revoke " +
    "capture beside the write, and the sweep's grace and expiry capture through " +
    "`recordSweepTransition` after the conditional update wins. `setAutoRenew` writes " +
    "`autoRenew` alone, which is not a tracked field.",
  "src/services/membership/repurchase.service.ts":
    "a second purchase of the same plan moves `endsAt`, `paidAt`, `graceEndsAt` and, on a " +
    "restart, `startsAt` (F-153) — all tracked — and captures the before and after of the row " +
    "it extended, on the transaction client beside the write.",
  "src/services/membership/renewal.service.ts":
    "a renewal moves `endsAt`, `paidAt`, `graceEndsAt` and, on a restart, `startsAt` (#1040) — " +
    "all tracked — and captures the before and after of the row it renewed.",
  "src/services/order/order-payment-settlement.service.ts":
    "an order settled for less than an edit had made it cost reads PARTIALLY_PAID again (#79): " +
    "`paymentStatus` is captured with what it said before, on the transaction client.",
  "src/services/order/order-balance.ts":
    "counts a payment towards the balance of an order edited after it was paid (#79): " +
    "`paymentStatus` and `paidCents` are captured with what they said before, in the " +
    "transaction that confirms the payment.",
  "src/services/order/order-recompose.ts":
    "computes a placed order's money again after a line is added or removed or a code released " +
    "(F-113, F-114): `subtotalCents`, `discountCents`, `totalCents`, `vatCents` and `couponCode` " +
    'move together. "What did this total used to be" is the question such an order is disputed ' +
    "over, so the capture is on the transaction client: an edit that rolls back leaves no record.",
};

/**
 * Modules that write a tracked model and deliberately record nothing.
 *
 * Each names the columns it touches. The claim is checkable by eye and is a
 * decision on the record — the same device `scoped-tables.ts` uses for a table
 * that is global: "no" without a reason is indistinguishable from an oversight.
 */
const CORE_EXEMPT: Readonly<Record<string, string>> = {
  "src/repositories/notifications/notification-preference.repository.ts":
    "`User.trackingOptOut` alone, saved in the same transaction as the person's notification " +
    "switches (F-554), so a refused list leaves it unchanged. A preference flag of the person's " +
    "own, not a tracked column; what they chose is the preference rows' and the audit log's.",
  "src/services/content/translation-review.service.ts":
    "`Entry.updatedAt` alone, as the claim of the version an approval was read at (F-335): no tracked column changes, and the approval itself is the audit row `translation_review.approved`.",
  "src/repositories/user/customer-password.repository.ts":
    "`User.passwordHash`, `passwordChangedAt` and `passwordChangeRequired`, when a customer " +
    "sets, replaces or removes their own password (M81 T81.14). A credential, which the " +
    "history excludes by name: a record of it would be a second place its hash is kept. " +
    "What happened is the audit log's (`account.password.set`, `.change`, `.remove`).",
  "src/modules/commerce/account-merge.ts":
    "`Subscription.userId`, when two accounts are merged (M81 T81.12): whose the membership is, " +
    "re-pointed at the surviving account. Not a tracked column, and nothing a person or an " +
    "operator changed about the membership; the merge's own audit entry counts what moved.",
  "src/repositories/content/content-field.repository.ts":
    "the value migration a lossless widening runs (#1088/#1089): it rewrites one FIELD'S " +
    'representation across every entry of a type — `TEXT` to `TEXTAREA`, `"x"` to `["x"]` — ' +
    "and writes `data`, which is tracked. Deliberately not captured, and the reason is the one " +
    "the history exists for: a version per entry here would stamp thousands of entries with a " +
    "change their author did not make, on a day they did not edit, burying the edits somebody " +
    "does need to be asked about. The change that IS worth recording is the declaration — one " +
    "row, on the field definition, written in the same transaction — and `content-type-admin." +
    "service.ts` captures that. A migration whose output the new type's validator refuses is " +
    "the failure this table guards against, and it is guarded by the table, not by the log.",

  "src/services/import/definitions/entries.import.ts":
    "writes `title`, `status`, `publishedAt`, `sortOrder` and `data` on an entry (M57 T57.4) — " +
    "all tracked, so the exemption is NOT that nothing tracked changed. It is the same " +
    "claim `customers.import.ts` makes above and for the same reason: `apply.ts:288` " +
    "captures for every non-skip row of every importer, so a definition cannot opt out " +
    "and cannot get it wrong. ASSERTED rather than declared — " +
    "`test/integration/import-entries.test.ts` → ‘the engine records the change, not the " +
    "definition’ checks the record exists and carries the run’s batch id.",
  "src/services/import/definitions/customers.import.ts":
    "writes `firstName`, `lastName`, `phone`, `locale` and `status` on a customer account " +
    "(M57 T57.1) — five columns the User registry tracks, so the exemption is NOT that " +
    "nothing tracked changed. It is that the capture happens one layer up, on purpose: " +
    "`apply.ts:288` calls `captureImportChange` for every non-skip row of every importer, " +
    "which is `ledger.ts`’s stated design — an importer calling `captureChange` " +
    "itself works until the one that forgets, and an import with no history is " +
    "indistinguishable from an import that changed nothing. A definition cannot opt out and " +
    "cannot get it wrong. That is a claim about behaviour rather than about this file, so it " +
    "is ASSERTED: `test/integration/import-customers.test.ts` → ‘the change " +
    "history, written by the ENGINE rather than by the definition’ checks the record " +
    "exists, names the operator rather than the worker, and carries the run’s batch id.",
  "src/services/content/entry-hierarchy.service.ts":
    "writes `parentId`, `path` and `depth` when an entry is placed in its type's tree or lifted " +
    "to its grandparent (M44 T44.5). None of the three is TRACKED: `path` and `depth` are " +
    "derived from `parentId` and recording them would be the same fact three times, and " +
    "`parentId` itself is deliberately not in the Entry registry — the question an operator asks " +
    'is "who moved this and when", which the AUDIT log answers with the count of nodes that ' +
    "moved with it (T44.5c AC8), and a field-level diff of a path made of ids answers nothing a " +
    "human can read.",
  "src/repositories/security/two-factor.repository.ts":
    "writes `twoFactorSecret`, `twoFactorPendingSecret`, `twoFactorEnabledAt` and " +
    "`twoFactorLastStep`. The first two are EXCLUDED by name — recording them would be a second " +
    "copy of the seed that mints valid codes — and the other two are not tracked. The security " +
    "activity feed is where a 2FA change is answerable, and it already records it.",
  "src/services/order/order-desk.service.ts":
    "writes an order's MONEY (`subtotalCents`, `discountCents`, `shippingCents`, `totalCents`, " +
    "`netCents`, `vatCents`, `taxBreakdown`, `taxSnapshot`), its shipping snapshot " +
    "(`shippingMethodId`, `shippingMethodTitle`, `shippingCourier`, `deliveryType`, " +
    "`deliverySlotId`, `deliveryDate`), `shipTo` and `couponCode` — every one of them DERIVED. " +
    "The desk recomputes the whole draft after every mutation (M39 T39.1c), so capturing here " +
    "would record a field-level diff of arithmetic several times per operator action, and the " +
    "one thing a reader wants to know — what the operator actually DID — would be buried under " +
    "it. The INTENT is what belongs in history, and it is captured where the intent is expressed: " +
    "T39.1h for the provenance fields and T39.3c for every discretionary money movement, each " +
    "with the before and after totals. A draft is also not yet an order — until it is finalised " +
    "there is no settled record for a diff to be a diff of. The handover (M50 T50.7) lives in " +
    "this file and is the exception that does not need one: it writes through `updateOrder`, " +
    "which captures, because a chain-of-custody fact amended without trace is not a chain of " +
    "custody.",
  "src/services/cart/reservation-admin.service.ts":
    "writes a DRAFT order's `expiresAt` when an operator extends one of its holds (#8: F-091): " +
    "a draft's hold ends when the draft expires, so the draft's end follows the extension. " +
    "`expiresAt` is not in the Order history registry's tracked fields, a draft is not yet an " +
    "order (see `order-desk.service.ts` above), and the extension itself is recorded on the " +
    "hold — its `extensionCount` — and in the endpoint's audit row with the operator's reason.",
  "src/services/order/order-close.service.ts":
    "writes `closedAt` and `closedByAdminId` on an order, and nulls them again on a reopen (M50 " +
    "T50.5a). Neither column is in the Order history registry’s tracked field list, so a " +
    "generic capture would record an empty diff — but the honest reason is " +
    "that this captures something better. A close writes an " +
    "AUDIT row naming the operator, and a reopen writes an audit row AND an `order_reopens` row " +
    "carrying the actor, the reason and the closure it reversed. Routing it through the generic " +
    "capture as well would record the same fact in three shapes, which is what D37.4 refuses for " +
    "the workflow next door. The sweep’s automatic closes go through this same function and " +
    "write their own audit row with a null actor, so neither path is unrecorded.",
  "src/services/order/order-payment-record.service.ts":
    "writes `paidCents` and `paymentStatus`. `paidCents` is DERIVED — recomputed from the " +
    "confirmed transactions rather than decided by anybody — so a field-level diff of it would " +
    "record arithmetic, not a decision. The decision is the PaymentTransaction row, which is " +
    "itself the record, and the audit row on the endpoint names the operator, the amount, the " +
    "method and the date the money arrived.",
  "src/services/order/order-payment-return.service.ts":
    "writes `refundedCents`, `paidCents` and `paymentStatus`, as recording a payment does: all " +
    "three follow from the money given back. The decision is the OUT PaymentTransaction with its " +
    "reason, and the audit row on the endpoint names the operator, the amount and the method.",
  "src/services/order/refund-claim.ts":
    "writes `refundedCents` and nothing else, in both directions — the claim increments it and a " +
    "refused gateway call decrements it back (#573). It is NOT a tracked Order field, and " +
    "deliberately so: it is a running total that moves because money moved, not because somebody " +
    "edited it. What a reader wants to know about a refund — that one happened, when, and on " +
    "whose instruction — is already recorded by the `OrderEvent` and `OrderTransition` the " +
    "workflow writes for the refund transition, which is the same reason `transition.service.ts` " +
    "is exempt below. Capturing here would record the same fact in two shapes, which D37.4 " +
    "refuses.",
  "src/services/order/workflow/transition.service.ts":
    "moves an order through the workflow. `OrderEvent` and `OrderTransition` already record " +
    "every transition with its actor, and D37.4 is explicit that the workflow is adapted rather " +
    "than migrated: capturing here would record the same fact in two shapes.",
  "src/services/content/shared-fields.ts":
    "propagates a shared field's value into `entries.data`, which is deliberately not tracked — " +
    "it is the whole entry as JSON and `EntryVersion` already snapshots it.",
  "src/services/content/entry-translation.service.ts":
    "rewrites `translationGroupId`, the sisterhood token. It is not tracked: it addresses a set " +
    "of rows rather than describing one, so a change to it is a fact about the group.",
  "src/services/authz/grant-sweep.service.ts":
    "removes grants whose end date has already passed. They confer nothing by the time it runs — " +
    "the read paths stopped honouring them at expiry — and it writes an audit entry saying so. " +
    "It acts as the system on a schedule, with no actor and no request.",
  "src/repositories/commerce/customer-tax-profile.repository.ts":
    "writes `orders.taxSnapshot`, which is not tracked: it is a frozen copy of the tax rules " +
    "that applied, written once at checkout rather than edited by anybody.",
  "src/services/order/workflow/effects.ts":
    "writes `mandateId` on the memberships an order bought, when the customer agreed to keep a " +
    "card (#1040). Not a tracked Subscription field: it points at a `PaymentMandate`, whose own " +
    "row records the consent, and `autoRenew` — the second consent, which would be — is " +
    "deliberately left off here and set by `subscription.service.ts`.",
  "src/services/membership/quota.service.ts":
    "writes `quotaRemaining`, the cached allowance balance (#1040). Not tracked, and not " +
    "needed: every movement is a `QuotaMovement` row written in the same transaction, with its " +
    "amount, actor and idempotency key, and the cache is recomputed FROM that ledger — a " +
    "field-level diff of it would be a second, worse copy of the ledger.",
  "src/services/membership/mandate.service.ts":
    "detaches a withdrawn mandate from the memberships it paid for, writing `autoRenew` and " +
    "`mandateId` (#1040). Neither is tracked: the withdrawal is recorded on the mandate itself, " +
    "and what it changes about the membership — whether it renews — takes effect at the next " +
    "renewal, which records its own row.",
  "src/repositories/order/order-workflow.repository.ts":
    "upserts the workflow-graph setting during seeding. It is instance configuration written by " +
    "the installer, not by an operator, and `setting.repository.ts` covers the operator path.",
};

/**
 * A project's decisions, from its own file (#1380): in a fork the two lists
 * above are core files, so a project's module that writes a tracked model is
 * listed in `test/projects/guard-entries.ts` and held to the same rules. A
 * project decides about its own files only (the test below). The core has no
 * such file, and these are the two lists above.
 */
const PROJECT = await projectGuardEntries();
const CAPTURING: Readonly<Record<string, string>> = {
  ...CORE_CAPTURING,
  ...PROJECT.historyCapturing,
};
const EXEMPT: Readonly<Record<string, string>> = { ...CORE_EXEMPT, ...PROJECT.historyExempt };

/**
 * The Prisma delegates of every tracked model, derived from the registry (#1040).
 *
 * 🔴 This was a hand-written alternation naming six models while the registry
 * tracked eight, so a write to `ClaimItem` or `Subscription` with no capture at
 * all was not a stray, not an exemption, and not looked at. A second, shorter
 * list of a registry's own members is the shape M52 and M60 wrote down; derived,
 * a newly tracked model is guarded on the commit that tracks it.
 */
const TRACKED_DELEGATES = Object.values(trackedModels()).map(
  ({ model }) => model[0]!.toLowerCase() + model.slice(1),
);

const WRITE_CALL = new RegExp(
  `\\b(?:prisma|tx)\\.(${TRACKED_DELEGATES.join("|")})\\.` +
    "(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\\b",
  "g",
);

const CAPTURE_CALL = /\bcaptureChanges?\s*\(/;

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter((file) => file.endsWith(".ts") && !file.startsWith("src/generated/"));
}

describe("every writer of a tracked model is accounted for (M37 T37.1b)", () => {
  it("looks at every tracked model — the corpus is the registry's, not a copy of it (#1040)", () => {
    // Positive control per model: a write to each tracked delegate is seen.
    // Without it, a derivation that produced an empty or mangled alternation
    // would make the sweep below pass on nothing.
    const unseen = TRACKED_DELEGATES.filter(
      (delegate) => !`await tx.${delegate}.update({`.match(WRITE_CALL),
    );
    expect(unseen, "tracked models the write pattern does not match").toEqual([]);
    expect(TRACKED_DELEGATES).toEqual(expect.arrayContaining(["claimItem", "subscription"]));
  });

  it("has no module writing a tracked model without a decision on the record", () => {
    const strays: string[] = [];
    for (const file of sourceFiles()) {
      if (file in CAPTURING || file in EXEMPT) continue;
      for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
        const found = line.match(WRITE_CALL);
        if (found) strays.push(`  ${file}:${index + 1}  ${found.join(", ")}`);
      }
    }
    expect(
      strays,
      "These write a history-tracked model and neither capture nor declare why they do not. " +
        "Add the capture, or add the file to EXEMPT in this test with the columns it touches — " +
        "a change nobody recorded is a change nobody can be asked about. A project's file goes " +
        `in ${PROJECT_ENTRIES_FILE} instead (historyCapturing or historyExempt).\n` +
        strays.join("\n"),
    ).toEqual([]);
  });

  it("every capturing writer really captures — the rule is not vacuous", () => {
    for (const [file, why] of Object.entries(CAPTURING)) {
      const source = readFileSync(file, "utf8");
      expect
        .soft(source.match(WRITE_CALL)?.length ?? 0, `${file} (${why}) no longer writes`)
        .toBeGreaterThan(0);
      expect
        .soft(CAPTURE_CALL.test(source), `${file} is listed as capturing but does not capture`)
        .toBe(true);
    }
  });

  it("a project's entries name the project's files alone (#1380)", () => {
    expect(
      [...outsideTheProject(PROJECT.historyCapturing), ...outsideTheProject(PROJECT.historyExempt)],
      `${PROJECT_ENTRIES_FILE} decides for a core file. A project lists its own writers; a ` +
        "core file's decision is the core's.",
    ).toEqual([]);
  });

  it("every exemption is still a writer, and still says why", () => {
    for (const [file, why] of Object.entries(EXEMPT)) {
      const source = readFileSync(file, "utf8");
      // A stale exemption is an escape hatch nobody is watching; if the file
      // stopped writing, the entry should go.
      expect
        .soft(
          source.match(WRITE_CALL)?.length ?? 0,
          `${file} no longer writes — remove the exemption`,
        )
        .toBeGreaterThan(0);
      expect.soft(why.length, `${file}: an exemption needs a reason`).toBeGreaterThan(80);
    }
  });
});
