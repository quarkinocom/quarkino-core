import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  answerableStatuses,
  indexSource,
  readsMultipart,
  reachedFunctions,
  routeRegistrations,
  statusOfClasses,
  THROWN_STATUS,
  type RouteRegistration,
  type SourceIndex,
} from "./error-reach.js";
import { MULTIPART_REFUSAL_STATUSES } from "../../../src/plugins/errorHandler.plugin.js";

/**
 * A route declares no status its handler chain cannot answer (#1095).
 *
 * The inverse of `thrown-status-declarations.test.ts` (W7.6), which derives the
 * statuses a route can throw and does not declare. This is the other half: a
 * route that DECLARES a status nothing on its path produces. A client generated
 * from the document carries a branch it will never take, a reviewer reads the
 * map as evidence a refusal exists, and — the expensive case — a wrong row
 * excuses a missing right one. Three were found by hand in wave 7; the first
 * run of this found twenty-three more, every one of them the same shape: an
 * error map written once per route FILE and spread onto every route in it —
 * seventeen of them reads, so `GET /admin/tax/classes` advertised a 409 and a
 * 422 a list cannot produce.
 *
 * ## Why this one can be written when W7.8 declined to
 *
 * W7.8's objection was the direction of failure: a finding here DELETES a
 * declaration, so a false positive removes a branch a client needs, and
 * inverting W7.6's reach — an over-approximation of what is thrown — gives an
 * under-approximation of what is unanswerable. So this does not invert that
 * reach. It builds its own, over-approximating the other way
 * ({@link answerableStatuses}): `try` blocks kept, every `AppError` subclass in
 * `src` counted rather than W7.6's six, and a literal status in `reply.code()`
 * counted. The more it counts as answerable, the fewer findings it makes, and
 * the ones it makes are declarations with no producer ANYWHERE on the chain.
 *
 * The issue set five requirements for an attempt. How each is met:
 *
 * 1. **A finding names what it rests on.** Not "no path found": the classes
 *    that would produce the status, and how many functions the chain reached
 *    without constructing one. A reviewer checks that claim, not a verdict.
 * 2. **It reports; it does not delete.** The output is a list. Every
 *    declaration removed on its first run was removed by hand, route by route,
 *    after reading the service.
 * 3. **Both directions.** A new unanswerable declaration turns this red; a
 *    status the reach begins to answer turns the matching `ANSWERED_UNSEEN` row
 *    stale, and red; and W7.6, next door, turns red when a declaration is
 *    removed from a route that still produces it.
 * 4. **A floor.** The walk is proven on a synthetic index below, and the
 *    populations it judges are floored — a reach that stopped reading would
 *    report every declaration as answered by nothing, and one that stopped
 *    walking would report nothing.
 * 5. **The AJV half, stated.** This does NOT reason about request schemas. A
 *    producer the schema makes unreachable still counts as a producer, so such
 *    a declaration is never reported here — a false negative, the safe
 *    direction. Those stay rows in W7.6's `EXEMPT`, each naming the AJV keyword
 *    that refuses first, which is where `POST /:id/duplicate`'s 422 lives.
 *
 * ## Which statuses
 *
 * Exactly the ones W7.6 demands — `THROWN_STATUS`'s values: 409, 410, 422, 503
 * — so the two guards judge one set from both sides. Not 413 or 415: Fastify
 * answers both on ANY route with a body (the body limit and the content-type
 * check run before the handler), so no handler chain can make them
 * unanswerable. Not 400, 401, 403 or 404: the shared plumbing answers them on
 * essentially every route.
 *
 * ## What it inherits
 *
 * The walk's blind spots, from `error-reach.ts`: an inline handler is not
 * judged at all (W7.6 ratchets that count), and a producer behind a dynamic
 * call — a registry lookup, a method on a resolved object — is invisible. A
 * finding must be read for that; when a status really is answered that way,
 * `ANSWERED_UNSEEN` names the path.
 */
const REPO_ROOT = process.cwd();

/** The statuses judged — W7.6's, so the two guards are two sides of one set. */
const JUDGED = new Set(Object.values(THROWN_STATUS).map(Number));

/**
 * Declarations the reach cannot see answered, with the path that answers them.
 *
 * The bar is W7.6's: name the producer and say why the walk misses it — a
 * dynamic dispatch, a method on an object. "It might" is not a row. Empty on
 * the first run: every one of the twenty-three findings was a declaration with
 * no producer, and was removed. The rows below are the order transitions (M76
 * T76.5), whose producers are effects the workflow names in data.
 */
/** How an order transition answers 503, which the walk cannot follow into. */
const THROUGH_ORDER_EFFECTS =
  "`transitionOrder` runs the transition's effects through the order effect registry " +
  "(`getOrderEffect(key).run`), a lookup the walk cannot follow. The stock effects " +
  "(`effect.mark_pieces_sold`, `effect.release_reservations`, `effect.restock_pieces`, " +
  "`effect.return_stock`), `effect.create_shipment`, `effect.revoke_downloads` and " +
  "`effect.activate_subscription` ask each line's kind through `requireLineKind`, which " +
  "answers 503 for a kind whose module is off (M76 T76.5 AC3).";
const AND_THE_REFUND =
  " And `pre.refund_payment` answers 503 for a payment provider this build does not have (#1098).";

/** How settling a payment answers 422, since payments import no order (M81 T81.7). */
const THROUGH_SETTLE_ORDER =
  "settling a payment for an order tells the `order` payable kind, which the walk cannot " +
  "follow: a kind is found by key at run time (M81 T81.8). Commerce's " +
  "(`services/order/order-payable-kind.ts`) drives the order through " +
  "`transitionOrder`, and a transition a guard refuses answers 422, as it did while the " +
  "settlement called the workflow directly.";

/** And how it answers 409, on the two paths where nothing else on the walk does. */
const THROUGH_THE_ORDER_KIND_409 =
  "a gateway's confirmation of an order's payment tells the `order` payable kind, which the " +
  "walk cannot follow: a kind is found by key at run time (M81 T81.8). Commerce's " +
  "(`services/order/order-payable-kind.ts`) drives the order through `transitionOrder`, which " +
  "answers 409 for an order that moved under it. Until T81.8 the walk reached a `ConflictError` " +
  "on these paths through the settlement's own code; the answer is the same one, a call further.";

const ANSWERED_UNSEEN: Readonly<Record<string, string>> = {
  "src/routes/admin/user-merge.routes.ts POST /users/:id/absorb 409":
    "a merge is blocked by a merge STEP (M81 T81.12), which `absorbAccounts` runs from the " +
    "`accountMergeSteps` slot: a list found at run time, which the walk cannot follow. The " +
    "wallet's (`services/wallet/account-merge.step.ts`) and commerce's " +
    "(`modules/commerce/account-merge.ts`) throw `mergeBlocked`, a `ConflictError`, for a hold " +
    "on a balance, a frozen wallet and two active memberships of one category.",
  "src/routes/wallet/wallet.routes.ts POST /:id/deposits 503":
    "a top-up of a free amount is started by whoever decorates `wallet.topUp.payment` (M80 " +
    "T80.5), which the walk cannot follow: a decorator is found by key at run time. The " +
    "payments module's (`services/payments/wallet-top-up.decorator.ts`) starts a payment with " +
    "the default provider, and a provider that is not configured answers 503.",
  "src/routes/admin/payment-transactions.routes.ts POST /transactions/:id/confirm 422":
    THROUGH_SETTLE_ORDER,
  "src/routes/checkout/checkout.routes.ts GET /return/:providerKey 422": THROUGH_SETTLE_ORDER,
  "src/routes/webhooks/payment.routes.ts POST /payment/:providerKey 422": THROUGH_SETTLE_ORDER,
  "src/routes/checkout/checkout.routes.ts GET /return/:providerKey 409": THROUGH_THE_ORDER_KIND_409,
  "src/routes/webhooks/payment.routes.ts POST /payment/:providerKey 409":
    THROUGH_THE_ORDER_KIND_409,
  "src/routes/admin/orders.routes.ts PATCH /:id/status 503": THROUGH_ORDER_EFFECTS,
  "src/routes/admin/orders.routes.ts POST /:id/refund 503": THROUGH_ORDER_EFFECTS + AND_THE_REFUND,
  "src/routes/admin/orders.routes.ts POST /:id/payments 503": THROUGH_ORDER_EFFECTS,
  "src/routes/admin/orders.routes.ts POST /drafts/:id/abandon 503": THROUGH_ORDER_EFFECTS,
  "src/routes/order/order.routes.ts POST /:id/cancel 503": THROUGH_ORDER_EFFECTS + AND_THE_REFUND,
};

const keyOf = (route: RouteRegistration, code: number) =>
  `${route.file} ${route.verb} ${route.url} ${code}`;

function judge(index: SourceIndex, classes: ReadonlyMap<string, number>) {
  const judged: { route: RouteRegistration; answers: Set<number>; reached: number }[] = [];
  for (const route of routeRegistrations(REPO_ROOT)) {
    if (!route.handler) continue;
    const target = index.imports.get(join(REPO_ROOT, route.file))?.get(route.handler);
    if (!target) continue;
    const answers = answerableStatuses(index, classes, target.file, target.name);
    if (readsMultipart(index, target.file, target.name)) {
      for (const status of MULTIPART_REFUSAL_STATUSES) answers.add(status);
    }
    const reached = reachedFunctions(index, target.file, target.name).size;
    judged.push({ route, answers, reached });
  }
  return judged;
}

describe("answerableStatuses — what counts as a producer", () => {
  // A hand-built index, so each rule is exercised on the shape it exists for.
  const file = "/fixture/service.ts";
  const index: SourceIndex = {
    imports: new Map([[file, new Map()]]),
    blocks: new Map([
      [
        file,
        new Map([
          ["handler", "function handler() { step(); guarded(); probe(); }"],
          ["step", "function step() { throw new ConflictError({}); }"],
          // Swallowed or not, a throw inside `try` is a producer to THIS walk.
          ["guarded", "function guarded() { try { throw new GoneError({}); } catch {} }"],
          ["probe", "function probe(reply) { return reply.code(ok ? 200 : 503).send(); }"],
          ["inherited", "function inherited() { throw new StrictConflict({}); }"],
          ["silent", "function silent() { return list(); }"],
        ]),
      ],
    ]),
  };
  const classes = new Map([
    ["ConflictError", 409],
    ["GoneError", 410],
    ["StrictConflict", 409],
  ]);

  it("counts a constructed class, a throw inside `try`, and a literal status", () => {
    expect([...answerableStatuses(index, classes, file, "handler")].sort()).toEqual([
      200, 409, 410, 503,
    ]);
  });

  it("answers nothing for a chain that produces nothing", () => {
    expect([...answerableStatuses(index, classes, file, "silent")]).toEqual([]);
  });

  it("reads a subclass declared outside app-error.ts by what it extends", () => {
    const real = statusOfClasses(REPO_ROOT);
    // The live case: declared in the membership service, not in app-error.ts.
    expect(real.get("MandateUnsupportedError")).toBe(real.get("BadRequestError"));
    expect(real.get("ValidationError")).toBe(422);
    expect(answerableStatuses(index, classes, file, "inherited").has(409)).toBe(true);
  });
});

describe("a route declares no status its handler chain cannot answer (#1095)", () => {
  const index = indexSource(REPO_ROOT);
  const classes = statusOfClasses(REPO_ROOT);
  const judged = judge(index, classes);

  const declarations = judged.flatMap(({ route, answers, reached }) =>
    [...route.declared]
      .map(Number)
      .filter((code) => JUDGED.has(code))
      .map((code) => ({ route, code, answered: answers.has(code), reached })),
  );

  it("judges a real population — a walk that stopped would pass everything below", () => {
    // Measured 2026-09-21 after the first run's repairs: 689 routes judged,
    // 363 declarations of a judged status — 386 before, less the 23 removed —
    // every one answered, from 19 error classes. The floors sit about ten per
    // cent under.
    expect(judged.length, "route resolution has collapsed").toBeGreaterThan(620);
    expect(declarations.length, "the declared population has collapsed").toBeGreaterThan(325);
    expect(
      declarations.filter((d) => d.answered).length,
      "the reach answers nothing — check `answerableStatuses`",
    ).toBeGreaterThan(325);
    expect(classes.size, "the class map has collapsed").toBeGreaterThan(15);
  });

  it("finds a producer for every declared 409, 410, 422 and 503", () => {
    const producers = (code: number) =>
      [...classes].filter(([, status]) => status === code).map(([name]) => name);
    const findings = declarations
      .filter((d) => !d.answered && !(keyOf(d.route, d.code) in ANSWERED_UNSEEN))
      .map(
        (d) =>
          `  ${keyOf(d.route, d.code)} — ${d.route.handler} reaches ${d.reached} function(s) and ` +
          `constructs none of ${producers(d.code).join(", ")}, writes no literal ${d.code}, ` +
          "and reads no multipart body",
      )
      .sort();
    expect(
      findings,
      "These routes declare a status nothing on their path produces. Read the service first — " +
        "the walk cannot see a dynamic call — then either remove the declaration or name the " +
        `path that answers it in ANSWERED_UNSEEN:\n${findings.join("\n")}`,
    ).toEqual([]);
  });

  it("every ANSWERED_UNSEEN row still excuses a declaration the reach cannot see", () => {
    const unseen = new Set(
      declarations.filter((d) => !d.answered).map((d) => keyOf(d.route, d.code)),
    );
    const stale = Object.keys(ANSWERED_UNSEEN).filter((key) => !unseen.has(key));
    expect(stale, `rows that excuse nothing:\n  ${stale.join("\n  ")}`).toEqual([]);
  });
});
