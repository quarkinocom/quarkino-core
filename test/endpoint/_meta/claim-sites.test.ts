import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

/**
 * Every identity-only write to a decision-bearing model declares what serialises it (W3.3).
 *
 * ## The sentence this file exists for
 *
 * > A value is read, a decision is made from what was read, and the write that
 * > acts on the decision cannot refuse.
 *
 * That is all twelve defects of wave 3's family R. The repair is always the
 * same shape — make the write able to refuse — and `docs/concurrency-contract.md`
 * names the four ways. What this registry adds is that a **new** site cannot
 * arrive without somebody saying which of the four it is.
 *
 * ## Why the population is what it is, and not the obvious wider one
 *
 * There are **313** `update`/`delete` calls in `src/`, and **310** of them have
 * an identity-only `where`. That is not a finding; it is the normal idiom, and
 * a rule over it would be a rule nobody could satisfy.
 *
 * The population here is narrower in two ways, and both of them are arguable —
 * which is the point of writing them down:
 *
 *  1. the block **reads the same model** with `findUnique`/`findFirst` and
 *     **branches** on what it read, so the write's correctness plausibly
 *     depends on a value that was true a moment ago; and
 *  2. the model carries a **decision column** (`status`, `outcome`,
 *     `consumedAt`, …), so a lost update DOUBLES an action rather than
 *     overwriting a field.
 *
 * ## 🔴 This list is wrong in both directions, and knowing that is the method
 *
 * **It over-reports.** The verification row was picked *before* the list was
 * produced — `raiseSeriesFloor` — and it is a false positive: its identity
 * write is the *recovery branch* of a fully conditional raw `UPDATE`. Three
 * such shapes exist (a row lock taken earlier, a conditional write upstream, a
 * write whose outcome does not depend on the read), which is exactly why each
 * row has to carry a CLASS and a REASON rather than being flagged or not.
 *
 * **It under-reports.** `postStripeWebhook`/`handleStripeEvent` (#882) and
 * `verifyOtp`/`consumeOtpToken` (#1018) split the read and the write across two
 * modules and are invisible to a per-block scan. Of the twelve reported
 * defects, only **three** land here on their own. So `OFF_CENSUS` below carried
 * the rest by hand. It is EMPTY now, and why it emptied is worth more than what
 * it used to hold — the note above it says so.
 *
 * ## Anchored on the WRITE, never on the function
 *
 * Wave 1's lesson, in one sentence: *an exemption registry whose every
 * instrument inspects a NODE cannot see a delegation living in an EDGE.* A key
 * here is `file::function::model.op` — the write site — and a function with two
 * different writes to the same model is one row only because the two share a
 * claim. Change one of them and the row's reason has to be re-argued.
 */

/** Where a claim can come from. Every row picks one. */
type ClaimKind =
  /** Idiom A — a conditional write decides, here or immediately upstream. */
  | "conditional"
  /** Idiom B — a unique index decides; the loser catches the violation. */
  | "insert-first"
  /** Idiom C — a `FOR UPDATE` or advisory lock serialises the region. */
  | "row-lock"
  /** Idiom D — a conditional write already ran; this is its recovery branch. */
  | "recovery"
  /** No claim needed: the write's correctness does not depend on the read. */
  | "last-write-wins"
  /** A known defect. Must name an issue. */
  | "check-then-act";

interface Declaration {
  kind: ClaimKind;
  /** Why. Required for every kind — a bare exemption excuses the wrong thing. */
  why: string;
  /** Required when `kind` is `check-then-act`: the issue that owns the repair. */
  issue?: number;
}

/**
 * The census sites, each with the claim it relies on.
 *
 * Adding a row is a claim that gets checked: the tests below require the site
 * to exist, the reason to be non-empty, and a `check-then-act` to name an
 * issue. Removing a site from the code requires removing its row.
 */
const DECLARED: Readonly<Record<string, Declaration>> = {
  // ---- idiom A: a conditional write decides -------------------------------
  "src/repositories/cart/reservation.repository.ts::markProductSold::inventoryItem.update": {
    kind: "conditional",
    why: "`moveUnitAvailability` is the claim — a guarded raw UPDATE that returns false and aborts the transaction. The item write only happens on a won claim.",
  },
  "src/repositories/cart/reservation.repository.ts::restockSoldProduct::inventoryItem.update": {
    kind: "conditional",
    why: "Same `moveUnitAvailability` claim, in the other direction (sold → in_stock).",
  },
  "src/repositories/cart/reservation.repository.ts::sellPieceToOrder::inventoryItem.update": {
    kind: "conditional",
    why: "After the claim: the order's own hold is consumed by a guarded `updateMany` on its id and status, and the unit by `moveUnitAvailability`; either losing returns false before this write (#8: F-090).",
  },
  "src/repositories/cart/reservation.repository.ts::sellPieceToOrder::reservation.update": {
    kind: "conditional",
    why: "Both writes are on the order's own hold after its guarded `updateMany` was won: one puts it back when the unit's claim is lost, the other records the piece sold (#8: F-090).",
  },
  "src/services/invoice/render.service.ts::runDocumentRender::legalDocumentRender.update": {
    kind: "conditional",
    why: "The model answer in this file: `updateMany({ where: { id, status: { in: ['PENDING','FAILED'] } } })` and `claimed.count === 0` returns. Everything after is post-claim.",
  },

  // ---- idiom B: a unique index decides ------------------------------------
  "src/repositories/order/order.repository.ts::assignOrderNumber::order.update": {
    kind: "insert-first",
    why: "The number is claimed by the unique index on `orders.order_number`; a loser catches P2002 and retries, and the retry's own read sees the number already assigned.",
  },
  "src/repositories/order/order.repository.ts::ensureInvoiceNumber::order.update": {
    kind: "insert-first",
    why: "Identical to `assignOrderNumber`, on `orders.invoice_number`, with the same five-attempt retry.",
  },

  // ---- idiom C: a lock serialises the region ------------------------------
  "src/repositories/wallet/wallet.repository.ts::appendEntryLocked::wallet.update": {
    kind: "row-lock",
    why: "Every caller holds `pg_advisory_xact_lock` on the wallet, and the balance is re-derived from the ledger INSIDE it — the drift check is what makes the lock load-bearing rather than decorative.",
  },
  "src/services/membership/renewal.service.ts::attemptRenewal::subscriptionChargeAttempt.update": {
    kind: "row-lock",
    why: "The attempt is answered by the one worker that claimed it under the subscription's `FOR UPDATE`; a PENDING one is taken over only inside the same lock, once it is stale.",
  },
  "src/services/membership/cycle.service.ts::openCycle::subscriptionCycle.update": {
    kind: "row-lock",
    why: "Called only from the renewal claim, inside the subscription's `FOR UPDATE`, which serialises every writer of its cycles.",
  },
  "src/services/membership/cycle.service.ts::issueCycleInvoice::subscriptionCycle.update": {
    kind: "row-lock",
    why: '`SELECT … FROM "subscription_cycles" … FOR UPDATE` is taken first, and the document is looked for under it; the unique `documentId` is the backstop.',
  },
  "src/services/membership/quota.service.ts::refillQuotaIn::subscription.update": {
    kind: "row-lock",
    why: "Called inside the renewal's transaction, which holds the subscription's `FOR UPDATE`; the figure is derived from the locked row and the ledger row is written beside it.",
  },
  "src/services/order/refund-claim.ts::claimOrderRefund::order.update": {
    kind: "row-lock",
    why: "The reference implementation of idiom C: the order is locked, the allocation is computed inside the lock, and the gateway is called outside the transaction — its docblock explains why.",
  },
  "src/services/order/order-payment-settlement.service.ts::restateIfItOwes::order.update": {
    kind: "row-lock",
    why: "The order is locked, and what is paid and owed is read under that lock (#79): an edit takes the same lock, so whichever comes second sees the other's figures.",
  },
  "src/services/order/order-payment-settlement.service.ts::squareUp::order.update": {
    kind: "row-lock",
    why: "The order is locked, and the status and what it owes are read under that lock (#79): a payment, an edit and a second drive take the same lock, so the one that comes second finds it paid, or finds the new total.",
  },
  "src/services/order/order-balance.ts::applyToBalance::order.update": {
    kind: "row-lock",
    why: "The order is locked in the transaction that confirms the payment, and what was received is raised above the locked figure (#79). The confirmation itself is a conditional write, so one payment is counted once.",
  },
  "src/services/order/refund-claim.ts::recordGatewayRefundNotice::order.update": {
    kind: "row-lock",
    why: "The order is locked before `refundedCents` is read, and the write raises it only by what the gateway's figure adds above the locked value, with an attempt for that amount written in the same transaction — the same lock `claimOrderRefund` takes, so a panel refund and a gateway notice are serialised (#9: F-103).",
  },
  "src/services/order/refund-resolution.service.ts::resolveRefundAttempt::orderRefundAttempt.update":
    {
      kind: "row-lock",
      why: "Runs inside the ORDER's `FOR UPDATE`, taken before the attempt is located — the attempt cannot move while its order is held.",
    },

  // ---- no claim needed ----------------------------------------------------
  "src/repositories/content/entry.repository.ts::updateEntry::entry.update": {
    kind: "last-write-wins",
    why: "A field edit. The `before` read exists for `captureChange` and the availability/path mirrors, all inside the same transaction; nothing about the write is conditional on it.",
  },
  "src/repositories/content/entry.repository.ts::writeEntryTracked::entry.update": {
    kind: "last-write-wins",
    why: "A publish-state write: the later of two wins, as before M76. The `before` read is for `captureChange` and for the event a publish states (T76.3), which says whether the row was live as this transaction found it; the write itself is conditional on neither.",
  },
  "src/repositories/ugc/ugc-post.repository.ts::writeStatusStated::ugcPost.update": {
    kind: "last-write-wins",
    why: "A moderation decision: the later of two wins, as before the review events. The `before` read only decides whether `engagement.review.moderated` is stated (a review whose status this transaction found different); the write is the same whichever it saw. Two moderators setting one status at once can each state it, a repeat a receiver reads as the same status, never a lost decision.",
  },
  "src/repositories/security/two-factor.repository.ts::removeAllSecondFactors::user.update": {
    kind: "last-write-wins",
    why: "Takes a second step away (F-277). The read counts what was there for the audit row and the notice; the write is the same whichever it saw, and a concurrent enrolment ends removed or enrolled, as the later call asked.",
  },
  "src/services/content/entry-duplicate.service.ts::duplicateEntry::entry.update": {
    kind: "last-write-wins",
    why: "Rewrites cross-references on the COPIES this call just created. No other writer has their ids yet.",
  },
  "src/services/automation/suggestion-quality.service.ts::recordAnswerVerdict::modelUsage.update": {
    kind: "last-write-wins",
    why: "A verdict is an observation about a suggestion, not a state machine — the most recent one recorded is the current one, and nothing gates on the previous value.",
  },
  "src/services/membership/subscription.service.ts::setAutoRenew::subscription.update": {
    kind: "last-write-wins",
    why: "A preference toggle. The `mandateId` precondition it checks is about the account's cards, not about the value being overwritten, and a concurrent double-toggle ends on the value the later caller asked for — which is what the caller asked for.",
  },
  "src/services/organization/organization-admin.service.ts::deleteOrganization::organization.delete":
    {
      kind: "last-write-wins",
      why: "The only precondition is `isRoot`, which no code path ever changes — a predicate that cannot become false between the read and the write is not a race.",
    },

  // ---- repaired: the sites this branch claimed (W3.17) ----------------------
  //
  // 🔴 Ten rows were DELETED here, and deleting them is what arms the registry
  // rather than what disarms it. A repair moves the precondition into the
  // `where`, and a `where` that can refuse is no longer identity-only — so the
  // census stops finding the site at all and its row goes stale. The deletion
  // is therefore not bookkeeping: it puts the site back under "no site is
  // undeclared", and a regression that restores the identity-only write makes
  // that clause red with the site's own name in the message.
  //
  // This is the exact opposite of what `OFF_CENSUS` found (see its note): there
  // a marker taken from the defect's vocabulary SURVIVED the defect's repair,
  // so no row could ever have failed. Here the census key is DESTROYED by the
  // repair, which is the property a marker needs and that one lacked.
  //
  // #1081 is the only one of the five with no row left at all — both of its
  // sites claim in the `where` now and neither is in the census. Its behaviour
  // is held by `test/integration/data-export-claim.test.ts`, as each of the
  // others is held by its own file.

  // ---- idiom A, post-claim: the five writes that stayed in the census -------
  //
  // These are second writes to the same model in the same block, keyed to the
  // row the claim above them already won. They are identity-only on PURPOSE:
  // re-stating the precondition would refuse the winner's own follow-up write,
  // because the claim has already moved the column it would test.
  "src/repositories/wallet/wallet.repository.ts::settleHoldInTx::walletHold.update": {
    kind: "conditional",
    why: "REPAIRED (#1077). `updateMany({ where: { id, status: 'ACTIVE' } })` is the claim and a loser reads the settled row back instead of settling it again. This write only stamps `settledEntryId` — the ledger entry the WINNER just created — and re-testing `status` here would fail against the SETTLED the claim itself wrote.",
    issue: 1077,
  },
  "src/services/order/workflow/transition.service.ts::transitionOrder::order.update": {
    kind: "conditional",
    why: "REPAIRED (#1079). The move is claimed by `updateMany({ where: { id, stateKey: fromState.key } })` BEFORE the effects run, and `moved.count === 0` throws `order.state_moved`. What is left here is the effects' own `patch`; the state is no longer in it.",
    issue: 1079,
  },
  "src/services/order/claim/claim-transition.service.ts::transitionClaim::claim.update": {
    kind: "conditional",
    why: "REPAIRED (#1079), the same shape on the claim workflow, with `claim.state_moved`. The ORDER matters as much as the condition: the claim is taken before the effects, so a loser never runs them.",
    issue: 1079,
  },
  "src/services/membership/mandate.service.ts::chargeMandate::paymentMandate.update": {
    kind: "conditional",
    why: "REPAIRED (#1080). The card is claimed ACTIVE before the gateway is called, and the decline path writes UNUSABLE through a second conditional write so it cannot overwrite a revocation that landed during the call. This row is the success path's `lastUsedAt` stamp, which records the charge and decides nothing.",
    issue: 1080,
  },
  "src/services/seo/link-check.service.ts::checkOneRun::linkCheckRun.update": {
    kind: "conditional",
    why: "REPAIRED (#1082). PENDING → RUNNING is claimed and a loser returns, so the whole crawl below it — including both terminal writes, COMPLETED and FAILED — is reached by one runner only.",
    issue: 1082,
  },

  // ---- idiom C: the administrator floor ------------------------------------
  "src/services/account/merge/absorb.ts::absorbAccounts::user.update": {
    kind: "row-lock",
    why: "M81 T81.12. Both accounts' rows are locked `FOR UPDATE`, lower id first, as the transaction's first statements; the reads this write branches on (closed, absorbed, administrator) are taken under those locks and stand until the commit. `test/integration/account-merge.test.ts` holds it with a rendezvous: a second merge of the pair does not arrive inside the first.",
  },
  "src/services/account/merge/absorb.ts::absorbAccounts::user.updateMany": {
    kind: "row-lock",
    why: "M81 T81.12, the same transaction and locks. It re-points the accounts absorbed earlier into the one being absorbed; an account can come to name `from` only by a merge INTO `from`, which waits on the lock this transaction holds on `from`'s row.",
  },
  "src/repositories/user/user.repository.ts::deactivateUserIfAllowed::user.update": {
    kind: "row-lock",
    why: "REPAIRED (#1078). `lockAdministratorFloor` — an instance-wide advisory lock — is this transaction's first statement, so the last-admin count is taken and acted on under it. Not a row lock: an administrator also stops being one through `role_assignments`, which locking the `users` rows would not cover, so what is locked is the question rather than the rows. The rule is enforced mechanically by `_meta/administrator-floor.test.ts`.",
    issue: 1078,
  },
  "src/repositories/user/user.repository.ts::demoteAdminIfAllowed::user.update": {
    kind: "row-lock",
    why: "REPAIRED (#1078), same lock. The guard itself is no longer written out here at all — all three doors call one `administratorFloorRefusal`, because three copies of one rule is three places to forget it.",
    issue: 1078,
  },
  "src/repositories/user/user.repository.ts::softDeleteUserIfAllowed::user.update": {
    kind: "row-lock",
    why: "REPAIRED (#1078), same lock. The third of the three doors — and the scenario that pins them is the cross-door one, two administrators removed through two different doors at the same moment.",
    issue: 1078,
  },

  "src/data/bootstrap/bootstrap.ts::ensureAccount::user.update": {
    kind: "row-lock",
    why: "M71 T71.6. `pg_advisory_xact_lock(hashtext('instance:bootstrap'))` is the bootstrap transaction's first statement and the record is re-read under it, so two bootstraps never both read an account and raise it. The write sets `role: ADMIN`, the same value whichever side of a race it lands on.",
  },

  "src/recipes/engine.ts::openApplication::recipeApplication.update": {
    kind: "row-lock",
    why: "M71 T71.8. Every apply and remove runs inside `exclusively`, whose transaction takes `pg_try_advisory_xact_lock(hashtext('recipes:run'))` first and holds it for the run: idiom C′, a lock on the name, because the first run has no row to lock. The application is read and written by one run at a time, instance-wide.",
  },
  "src/recipes/engine.ts::removeUnderLock::recipeApplication.update": {
    kind: "row-lock",
    why: "M71 T71.8, the same lock: `removeRecipe` runs this as `exclusively(removeUnderLock)`, so the ledger it walks and the application it updates are not moving under it.",
  },

  // ---- idiom D: the recovery branch of a write that already refused --------
  "src/services/organization/organization-admin.service.ts::updateOrganization::organization.update":
    {
      kind: "recovery",
      why: 'REPAIRED in W3.14. The read above it stays — `isRoot` and the old key are decisions the update cannot take without it — and the `key` uniqueness pre-check is gone: the index answers, and `isUniqueViolationOn(error, "key")` turns its refusal into the documented 409. Named rather than bare, because `organizations` carries a second unique index and a bare predicate would report a key collision for the wrong fact.',
      issue: 842,
    },
};

/**
 * The defects the census CANNOT see, because the read and the write live in
 * different functions or different modules.
 *
 * Nine of the twelve reported issues lived here rather than in `DECLARED`, and
 * each row named a file that had to exist and a marker that had to still be
 * present in it — so a row could not quietly stop describing anything. A row
 * whose marker went missing was either a repair (delete the row) or a rename
 * (fix the row), and both are a decision rather than a silence.
 *
 * ## 🔴 It is empty, and the reason it emptied is worth more than what it held
 *
 * All nine are repaired, and each row was deleted as its repair landed — what
 * the registry's own failure message asks for. Deleting a row cost nothing
 * here, and that is the finding: **a marker taken from the defect's vocabulary
 * survives the defect's repair.** Two of them, measured rather than assumed:
 *
 *  - #808's marker was `deleteMany`. The defect WAS a delete-then-insert, and
 *    the repair keeps the `deleteMany` and takes a lock around it. The file
 *    contains the marker exactly once before the fix and exactly once after —
 *    the row could not have failed on any run, in either state.
 *  - #842's marker was `isUniqueViolation`, in the one service of four that
 *    already caught the violation: the positive control. W3.1 gave the other
 *    three the same catch, and the symbol is now in 44 service files.
 *
 * What actually holds these nine repairs in place is the behaviour written for
 * them — `vanished-row-arms.test.ts`, the raced dashboard-layout scenario,
 * `coupon-redemption-lifecycle.test.ts`, and the `REPAIRED` list in
 * `conditional-deletes.test.ts`, which pins FUNCTION NAMES that exist only
 * because of the repair.
 *
 * The map stays, typed and empty, because the next wave's off-census defects
 * belong in it. A row added here should name a marker the repair will DESTROY;
 * anything else is a row that cannot fail.
 */
const OFF_CENSUS: Readonly<Record<number, { file: string; marker: string; why: string }>> = {};

/**
 * The issues closed against this registry — wave 3's twelve, and the six the
 * wave FILED and later branches repaired.
 *
 * The wave's plan asked, as its exit criterion, that the class `check-then-act`
 * be **empty**. It was not when wave 3 closed, and the deviation was deliberate
 * rather than unfinished: eighteen rows remained, and every one named
 * #1077–#1082 — six issues the wave FILED, not inherited. Emptying the class
 * inside a wave scoped to twelve would have meant repairing six more.
 *
 * 🔴 The class is empty NOW (W3.17), and it was emptied by repairing all six
 * rather than by reclassifying them, which is the only way of emptying it that
 * means anything. #1078 went first, on its own branch; #1077 and #1079–#1082
 * followed on `fix/check-then-act-remainder`, one commit each.
 *
 * What is asserted with this list is the property the criterion was reaching
 * for: **nothing recorded as fixed is still declared broken here.** A row
 * naming one of these numbers is a contradiction between the issue tracker and
 * the repository, and exactly one of the two is wrong.
 */
const CLOSED_BY_THIS_WAVE: readonly number[] = [
  829, 842, 863, 882, 884, 892, 908, 909, 1003, 1018, 1019, 1029, 1077, 1078, 1079, 1080, 1081,
  1082,
];

/**
 * The issues whose repair left a row in `DECLARED` — the site survived and the
 * row now names the idiom holding it.
 *
 * This replaces `FILED_BY_THIS_WAVE`, which listed the issues that still OWNED
 * a `check-then-act` row and, with the class empty, could only be `[]`. The
 * thing worth keeping was never the list of broken ones; it was that the list
 * could not be silently emptied. So the assertion is inverted and points at the
 * repairs instead: each of these must still have at least one row, and none of
 * those rows may be `check-then-act`.
 *
 * **#1081 is not here, and its absence is the rule.** Both of its sites left
 * the census when they were repaired, so it owns no row and never will. An
 * entry for it would be an assertion that can only ever be deleted. The issues
 * in that position are re-armed by `no site is undeclared`: put the
 * identity-only write back and the site returns to the census with nothing
 * declaring it.
 */
const REPAIRED_IN_PLACE: readonly number[] = [842, 1077, 1078, 1079, 1080, 1082];

const IDENTITY = /^(id|.*Id|key|slug|code|email|token.*Hash)$/;
const DECISION_COLUMN =
  /^\s*(status|state|stateKey|outcome|consumedAt|usedAt|processedAt|settledAt|revokedAt|claimedAt|decidedAt|redeemedAt|appliedAt)\b/;

/** Prisma models carrying a decision column — where a lost update doubles an action. */
function decisionBearingModels(): Set<string> {
  const schema = readSchemaSources();
  const models = new Set<string>();
  for (const match of schema.matchAll(/^model\s+(\w+)\s*\{/gm)) {
    let depth = 0;
    const index = schema.indexOf("{", match.index);
    let end = index;
    for (; end < schema.length; end += 1) {
      if (schema[end] === "{") depth += 1;
      else if (schema[end] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const body = schema.slice(index, end);
    if (body.split("\n").some((line) => DECISION_COLUMN.test(line))) {
      const name = match[1]!;
      models.add(name[0]!.toLowerCase() + name.slice(1));
    }
  }
  return models;
}

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.includes(".test.") && !f.startsWith("src/generated/"));
}

/** Every check-then-act-shaped write to a decision-bearing model, keyed as above. */
function census(): string[] {
  const stateful = decisionBearingModels();
  const keys = new Set<string>();
  for (const file of sourceFiles()) {
    for (const block of functionBlocks(readFileSync(file, "utf8"))) {
      const reads = [...block.source.matchAll(/\.(\w+)\.(findUnique|findFirst)\(/g)].map(
        (m) => m[1]!,
      );
      if (reads.length === 0 || !/\bif\s*\(/.test(block.source)) continue;
      // 🔴 `updateMany`/`deleteMany` are in the pattern, and they were not at
      // first. That omission made the registry blind to its OWN recommendation:
      // every repair W3.17 landed writes through `updateMany` with the
      // precondition in the `where`, so a regression that drops the condition
      // and keeps the `updateMany` was invisible here. Measured by reverting
      // `holdItem` that way — the whole file stayed green.
      //
      // Adding them costs nothing to declare: there are ZERO blocks in `src/`
      // with a read-and-branch and a `Many` write whose `where` is identity-only.
      // That is the point rather than a happy accident — a widening that adds
      // rows is a new population and belongs in an issue, and a widening that
      // adds none is a blind spot closing.
      for (const write of block.source.matchAll(
        /\.(\w+)\.(updateMany|deleteMany|update|delete)\(\s*\{\s*where:\s*\{([^}]*)\}/g,
      )) {
        const model = write[1]!;
        if (!reads.includes(model) || !stateful.has(model)) continue;
        const columns = write[3]!
          .split(",")
          .map((k) => k.split(":")[0]!.trim())
          .filter(Boolean);
        if (columns.length === 0 || !columns.every((c) => IDENTITY.test(c))) continue;
        keys.add(`${file}::${block.name}::${model}.${write[2]}`);
      }
    }
  }
  return [...keys].sort();
}

describe("every identity-only write to a decision-bearing model is declared (W3.3)", () => {
  const found = census();

  it("no site is undeclared", () => {
    const missing = found.filter((key) => !(key in DECLARED));
    expect(
      missing,
      "A write to a model with a decision column, with a `where` that cannot refuse, and a read " +
        "it branches on. Pick the idiom it relies on from docs/concurrency-contract.md and declare " +
        "it — `last-write-wins` is a legitimate answer and needs the reason that makes it one:\n\n" +
        `${missing.map((m) => `  ${m}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("no declaration describes a site that no longer exists", () => {
    // 🔴 The other direction, and the one registries forget. A repair that
    // deletes a site must delete its row, or the file slowly becomes a list of
    // claims about code that is gone — each of them true when written.
    const stale = Object.keys(DECLARED).filter((key) => !found.includes(key));
    expect(
      stale,
      `These rows describe writes the census no longer finds. Either the site was repaired (delete ` +
        `the row) or it was renamed or moved (fix the key):\n\n${stale.map((s) => `  ${s}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("every declaration gives a reason", () => {
    const bare = Object.entries(DECLARED)
      .filter(([, d]) => d.why.trim().length < 20)
      .map(([key]) => key);
    expect(
      bare,
      `A declaration without a reason excuses the wrong thing:\n${bare.join("\n")}`,
    ).toEqual([]);
  });

  it("every `check-then-act` names an issue that owns the repair", () => {
    const unowned = Object.entries(DECLARED)
      .filter(([, d]) => d.kind === "check-then-act" && !d.issue)
      .map(([key]) => key);
    expect(
      unowned,
      "A known defect with no issue is a defect that stops being read the moment this branch " +
        `merges:\n${unowned.join("\n")}`,
    ).toEqual([]);
  });

  it("the defects the census cannot see are still where they were left", () => {
    // The nine reported issues that split the read and the write across two
    // modules. Without this, the registry would look complete while missing
    // three quarters of the wave it was written for.
    //
    // 🔴 `OFF_CENSUS` is empty as of W3.16, so this loop runs zero times and
    // asserts nothing. An enumeration over a set that is empty by construction
    // is the failure mode this whole file is about, and the answer is not to
    // delete the loop — the next wave's off-census defects go in the same map.
    // It is the clause two tests down: the emptiness is asserted there, as a
    // claim about which issues are closed, where it can actually fail.
    for (const [issue, entry] of Object.entries(OFF_CENSUS)) {
      const source = readFileSync(entry.file, "utf8");
      expect
        .soft(
          source,
          `#${issue}: ${entry.file} no longer contains \`${entry.marker}\`. If this was repaired, ` +
            `remove the row; if it moved, point the row at where it went. Reason on file: ${entry.why}`,
        )
        .toContain(entry.marker);
    }
  });

  it("nothing this wave closed is still declared broken (W3.16)", () => {
    // The wave's exit criterion, in the form that can be met. See
    // `CLOSED_BY_THIS_WAVE` for why it is not the literal one the plan wrote.
    //
    // Both halves of the registry, because a contradiction is a contradiction
    // wherever it is written: a `check-then-act` row naming a closed issue, or
    // an `OFF_CENSUS` row keyed on one.
    //
    // 🔴 W3.17: the `check-then-act` class is EMPTY, so this filters an empty
    // list today — and it still fails the moment a row goes back, which was
    // MEASURED rather than assumed: flipping the `checkOneRun` row to
    // `check-then-act` turns it red. That is why the pair that used to hold it
    // could go. Their job was to stop an empty class reading as a clean bill of
    // health while the wave still had eighteen broken rows; with the class
    // emptied by repairs instead of by reclassification, the floor on its size
    // would only fail on the next honest repair.
    const contradictions = [
      ...Object.entries(DECLARED)
        .filter(
          ([, d]) =>
            d.kind === "check-then-act" &&
            d.issue !== undefined &&
            CLOSED_BY_THIS_WAVE.includes(d.issue),
        )
        .map(([key, d]) => `#${d.issue}  DECLARED    ${key}`),
      ...Object.keys(OFF_CENSUS)
        .map(Number)
        .filter((issue) => CLOSED_BY_THIS_WAVE.includes(issue))
        .map((issue) => `#${issue}  OFF_CENSUS  ${OFF_CENSUS[issue]!.file}`),
    ].sort();

    expect(
      contradictions,
      "The issue is closed and this file still calls the site broken. One of the two is wrong, " +
        "and neither is cheap to leave: a closed issue nobody reopens, or a registry row nobody " +
        `believes.\n\n${contradictions.map((c) => `  ${c}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("…and every repair that left a row behind still carries a claim (W3.17)", () => {
    // 🔴 The successor to the floor-and-owners pair, and it asserts the one
    // thing the clause above cannot. W3.16 catches a row that goes BACK to
    // `check-then-act` — measured. Nothing catches a row that goes AWAY: delete
    // it and the registry simply has one fewer claim, which is indistinguishable
    // from a repair.
    //
    // So this names the issues whose repair is VISIBLE as a row and requires
    // the row to still be there. It is not symmetrical with the stale-row check
    // and must not be: that one asks whether a KEY still matches the code, this
    // one asks whether an ISSUE still has anything standing behind it.
    //
    // #1081 is deliberately absent. Both of its sites left the census when they
    // were repaired, so it owns no row and never will — an entry for it would be
    // an assertion that can only ever be deleted, which is the vacuity this
    // clause exists to avoid. What re-arms #1081 is `no site is undeclared`.
    const orphaned = REPAIRED_IN_PLACE.filter(
      (issue) => !Object.values(DECLARED).some((d) => d.issue === issue),
    ).map((issue) => `#${issue}`);
    expect(
      orphaned,
      "These issues are recorded as repaired IN PLACE — the site survived the repair and its row " +
        "should say which idiom now holds it. No row names them, so either the repair was reverted, " +
        "the site moved, or a later repair took the site out of the census altogether. Only the " +
        "last of those is a reason to edit this list, and it is a reason to MOVE the issue out of " +
        `REPAIRED_IN_PLACE with a note, not to delete the row quietly:\n\n  ${orphaned.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("the census still finds something — the rules are not green by an empty list", () => {
    // 🔴 Non-vacuity, and with the `check-then-act` class empty this is now the
    // load-bearing one. Every test above passes if `census()` returns nothing,
    // which is the one way to satisfy them that hides the whole problem. A
    // floor rather than a number, so an honest repair does not fail it.
    //
    // 🔴 LOWERED from 30 to 24 in W3.17, deliberately and once. Ten repairs
    // took their sites out of the census — that is the census working, and a
    // floor that fails on a repair trains people to edit the floor. So the
    // rule for touching this number: lower it only alongside repairs you can
    // name, by less than they removed (30 → 27 measured, floor set to 24), and
    // never as the fix for a red run you have not explained. A drop this clause
    // cannot account for is a broken splitter, not a clean codebase.
    expect(
      found.length,
      "The census found (almost) nothing. Before lowering this floor, check that " +
        "`functionBlocks` still splits these files — a splitter that returns an empty list for a " +
        "module reports zero offenders with total confidence.",
    ).toBeGreaterThanOrEqual(24);
  });
});
