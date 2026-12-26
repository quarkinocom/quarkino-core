import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * Every actor a move is made AS is declared, never defaulted (#987).
 *
 * ## The sentence this file exists for
 *
 * > `permitted()` returns `null` for `{ kind: "system" }` before it reads
 * > anything, so a system actor written where a person is present skips the
 * > workflow's `allowAdmin` and its `requiredCapability` entirely.
 *
 * That is #930 on `PATCH /admin/orders/{id}/status`, #987 on the offline
 * receipt desk, and — found by the census and reported by no issue — the
 * payment recorded at the desk and the bulk `orders:advance`, which took both
 * the id and the target state from the request and passed **no actor at all**,
 * so a default supplied one.
 *
 * The repair is per-site and therefore forgettable. What this registry adds is
 * that a **new** site cannot arrive without somebody writing down which of the
 * two it is, and why no person is present when it says `system`.
 *
 * ## 🔴 Why `operator` is in the population and not exempt from it
 *
 * `operator` is the kind #987 added: an automatic move a named person caused.
 * It skips `allowAdmin` by design, which is exactly the property that makes it
 * the next `system` if it spreads. It is safe only while the target state comes
 * from the WORKFLOW and not from the request — `resolvePaidTargetState` reads
 * it off the graph — and nothing in the type says so. This file is where that
 * is said, per site, in prose somebody has to write.
 *
 * ## Anchored on the FUNCTION, not on a line
 *
 * A line-number pin is the M62b failure: it goes stale on the next edit above
 * it and is then re-baselined without being re-argued. The key is
 * `<file>::<function>`, and a function that constructs two actors of the same
 * kind is one row only because the two share a reason.
 *
 * ## What it cannot see
 *
 * A textual scan, like its siblings here. An actor built in one module and
 * passed through two others is attributed to where the literal is written,
 * which is the site that has to justify it. An actor assembled from a variable
 * — `{ kind, ...rest }` — would be invisible; nothing does that today, and the
 * ESLint config has no rule that would stop it, so this is a known blind spot
 * rather than a claim.
 */

const FILES = execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/"));

/**
 * A `TransitionActor` literal being built, by kind.
 *
 * 🔴 Deliberately NOT `/g`. `RegExp.test` on a global regex advances
 * `lastIndex` and carries it into the next call, so the file-level pre-filter
 * and the per-block match alternate against a moving cursor — the first draft
 * of this rule reported three sites under names no function has and missed one
 * it had already matched. A shared global regex used with `.test` is a state
 * machine pretending to be a predicate.
 */
const SITE = /\bkind:\s*"(system|operator)"/;

/**
 * Every site that builds one, and the sentence that justifies it.
 *
 * `system` rows answer **why is no person present?** `operator` rows answer
 * **what stops the request choosing the destination?** — the question that
 * keeps the kind from becoming a general-purpose bypass.
 */
const DECLARED: Readonly<Record<string, string>> = {
  // --- system: nobody is there ---------------------------------------------
  "src/services/checkout/stripe-webhook.service.ts::onPaymentSucceeded":
    "system — a Stripe callback. The customer is not in the request; Stripe is, and the money " +
    "has already moved. There is nobody to ask for a capability.",
  "src/services/checkout/stripe-webhook.service.ts::onChargeRefunded":
    "system — the same callback for a refund Stripe has already made. Two literals in this " +
    "block and one reason: the first ENUMERATES what is reachable and the second makes the move.",
  "src/services/payments/payment-settlement.service.ts::actorOf":
    "system AND operator, by who brought the evidence — the one place a settlement's actor is " +
    "built since M81 T81.8, when every path came to end in one `settle`. A gateway's word " +
    "(webhook, return, relay) carries no operator and is the system: the one caller that " +
    "reaches `driveOrderToPaid` as the system, and the control in " +
    "`test/integration/settlement-actor.test.ts` asserts it still does. An approval or a " +
    "refusal at the desk carries the operator (#987): the person decided a RECEIPT; where an " +
    "order goes comes from `resolvePaidTargetState`, off the graph, in the shop's payable kind, " +
    "and no field of the request reaches it. Until T81.8 these were three functions " +
    "(`settlePaymentByProviderRef`, `confirmOfflinePayment`, `rejectOfflinePayment`), each " +
    "with a literal of its own.",
  "src/services/order/workflow/transition.service.ts::resolvePaidTargetState":
    "system — not a move. It asks `availableTransitions` what the graph offers, and asking as " +
    "the system is what makes the answer the WORKFLOW's rather than one actor's; the actor who " +
    "then makes the move is checked by `transitionOrder` in the ordinary way.",
  "src/services/order/workflow/auto-transition.service.ts::runDueAutoTransitions":
    "system — the scheduled worker that drives `autoAfterMinutes` edges. No request, no person.",
  "src/services/order/order-desk.service.ts::expireStaleDrafts":
    "system — the draft-expiry sweep. Same worker reasoning; the operator who abandoned the " +
    "draft by hand goes through `abandon_draft`, which is `allowAdmin` and capability-gated.",
  "src/services/order/order-payment-settlement.service.ts::settleOrderWithNothingToPay":
    "system — an order with nothing left to pay: covered in full by store credit, or free. A " +
    "customer or an operator IS present, and neither is the right kind: " +
    "is still the wrong kind: `settle_payment` is `allowCustomer: false`, and rightly, because " +
    "what settles the order is the money arriving and not the buyer's say-so. This is the " +
    "wallet's own tender clearing, which is the same event a gateway callback reports.",

  // --- operator: a named person caused an automatic move --------------------
  "src/services/payments/payment-settlement.service.ts::confirmInReach":
    "operator — not a transition actor. The literal is the EVIDENCE of a confirmation " +
    "(`ConfirmationEvidence.by`): who says the money arrived, as the payable kind is told it. " +
    "The actor that could move an order is built from it in `actorOf`, above, and this row is " +
    "here because the two shapes share a spelling and this rule reads spellings.",
  "src/services/order/order-payment-record.service.ts::recordOrderPayment":
    "operator — the third path the #987 census found. The person recorded the MONEY; whether " +
    "the order settles is decided by `paymentStatusFor` from the amounts, and the destination " +
    "again comes off the graph. Its reason string already said `operator-recorded-payment` " +
    "while the actor it passed said `system`.",
  "src/services/order/order-payment-return.service.ts::recordPaymentReturned":
    "operator — the other direction (#9: F-101). The person recorded that money went BACK; the " +
    "request names no state. The order moves only when none of its money is left, and to the " +
    "refunded state the graph offers from where it is.",
  "src/services/order/order-payment-return.service.ts::refundedStateFrom":
    "system — a question and not a move: which refunded state the graph offers from here, " +
    "whoever may take it. The move itself is asked and made as the `operator` above, so a " +
    "person without its capability is refused and told, and is not told there is no such state.",
};

function sitesIn(file: string): string[] {
  const source = readFileSync(file, "utf8");
  if (!SITE.test(source)) return [];
  const found = new Set<string>();
  for (const block of functionBlocks(source)) {
    // Comments explain these constructions at length in several of these
    // files, and a comment is not a construction.
    const code = withoutComments(block.source);
    if (SITE.test(code)) found.add(`${file}::${block.name}`);
  }
  return [...found];
}

describe("every transition actor is declared (#987)", () => {
  const sites = FILES.flatMap(sitesIn).sort();

  it("finds the sites it is meant to find", () => {
    // The M62b lesson: a pinned count must record its MEMBERS, and a registry
    // that silently found nothing would pass for ever. `types.ts` declares the
    // union and constructs nothing, so it must NOT appear.
    // Nine since M81 T81.8: the settlement's three constructions became one
    // (`actorOf`), and its evidence literal is the ninth.
    expect(sites.length).toBeGreaterThanOrEqual(9);
    expect(sites.some((s) => s.includes("payment-settlement.service"))).toBe(true);
    expect(sites.some((s) => s.includes("stripe-webhook.service"))).toBe(true);
    expect(sites.filter((s) => s.startsWith("src/services/order/workflow/types.ts"))).toEqual([]);
  });

  it("🔒 no site builds a system or operator actor without a declared reason", () => {
    const undeclared = sites.filter((site) => !DECLARED[site]);
    expect(
      undeclared,
      "a new `system` actor must say why no person is present, and a new `operator` must say " +
        "what stops the request choosing the destination. Add the site to DECLARED above — or, " +
        'if a person IS present and picks the state, use `{ kind: "admin" }` and let ' +
        "`permitted()` do its job.",
    ).toEqual([]);
  });

  it("🔒 and no declared site has gone away without its row going with it", () => {
    // The other direction, which is the half registries usually lack: a reason
    // left behind after the code it justified was deleted reads as evidence the
    // construction is still there and still argued for.
    const stale = Object.keys(DECLARED).filter((site) => !sites.includes(site));
    expect(stale, "these rows justify a construction that no longer exists").toEqual([]);
  });
});
