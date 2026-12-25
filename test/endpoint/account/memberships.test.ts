import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { daysFromNow, injectors, makeCard, makeMembership } from "./_membership-fixtures.js";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop } = await import("../cart/_fixtures.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectValidationError, expectNoPii } = await import("../../helpers/contract.js");
const { attemptRenewal } = await import("../../../src/services/membership/renewal.service.js");
const { resolveMessage } = await import("../../../src/i18n/message-catalog.js");
const { runInComposition } = await import("../../../src/modules/composed.js");
const { firstPartyComposition } = await import("../../../src/modules/first-party-units.js");

/**
 * The customer's own membership: state, renewal and the stored card
 * (M30 T30.121, #772).
 *
 * ## ✅ Two of these four endpoints used to answer 500 on every success (#889)
 *
 * The services return wrapper objects — `{ subscription: … }` — and two of the
 * three routes declared `subscriptionResponseSchema`, which is the UNWRAPPED
 * subscription with seven required fields. fast-json-stringify threw, and the
 * request ended 500. The list worked because its schema has the wrapper the
 * service actually returns, which is why the wrapper is the half that was kept:
 * `subscriptionResponseEnvelopeSchema`.
 *
 * On the write endpoint the serialiser runs after the handler, so the change
 * was committed and the customer was told it failed. Those scenarios are
 * INVERTED rather than deleted, and each now asserts the property rather than
 * the status: the single read equals the list's element, and the write's body
 * carries the NEW value.
 *
 * 🔴 The sweep the repair owed, and its result. Every route in
 * `me-memberships.routes.ts` was checked against the shape its service returns:
 * the list, `next-charge` and the card list were already wrapped correctly, and
 * the two named above were the only mismatches. `DELETE /me/payment-cards/{id}`
 * declares an open `{ type: "object" }`, which cannot mismatch because it
 * constrains nothing — a different gap, not this one, and not widened here.
 *
 * ## Why a service that is already tested needs an endpoint test
 *
 * `test/integration/membership-account-control.test.ts` covers all seven of
 * #772's acceptance criteria — by calling the services as functions. Asserting
 * a return value never meets a response schema, which is exactly why a thorough
 * suite was blind to the layer where this feature is broken. These tests are not
 * a second opinion on the service; they are the first test of the wire.
 */

let app: FastifyInstance;
let http: ReturnType<typeof injectors>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  http = injectors(app);
});
afterAll(async () => app.close());
// A renewal is priced as checkout prices an order (F-158), and that needs the
// shop's currency and tax rules and the order workflow.
beforeEach(async () => {
  await resetDatabase();
  await seedShop();
  await seedOrderWorkflowForTest();
});

describe("GET /me/memberships — everything this account holds", () => {
  it("S1 200 — a purchased and a granted membership, newest first", async () => {
    const me = await asUser(app);
    const first = await makeMembership(me.id, {
      source: "PURCHASED",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const second = await makeMembership(me.id, {
      source: "GRANTED",
      card: false,
      createdAt: new Date("2026-04-01T00:00:00.000Z"),
    });

    const res = await http.get("/me/memberships", me.cookie);
    expect(res.statusCode).toBe(200);
    const rows = res.json().subscriptions as Record<string, unknown>[];
    expect(rows.map((r) => r["id"])).toEqual([second.subscription.id, first.subscription.id]);
    expect(rows[1]).toMatchObject({
      planKey: first.plan.key,
      planName: "Gold",
      status: "ACTIVE",
      source: "PURCHASED",
    });
    expect(rows[0]).toMatchObject({ source: "GRANTED" });
  });

  it("S2 🔴 a membership in grace says so, and says when grace ends (AC 3)", async () => {
    const me = await asUser(app);
    const graceEndsAt = daysFromNow(1);
    const { subscription } = await makeMembership(me.id, {
      endsAt: daysFromNow(-1),
      graceEndsAt,
    });

    const row = (await http.get("/me/memberships", me.cookie))
      .json()
      .subscriptions.find((s: { id: string }) => s.id === subscription.id);

    expect(
      row,
      "the membership vanished from the list — S2 asserts AC 3 against a row that must be present",
    ).toBeDefined();
    // The status is still ACTIVE — a membership in grace still confers access.
    // `inGrace` is the ONLY thing separating it from S3, which is the whole of
    // M48 T48.2b AC10.
    expect(row.status).toBe("ACTIVE");
    expect(row.inGrace).toBe(true);
    expect(row.graceEndsAt).toBe(graceEndsAt.toISOString());
  });

  it("S3 🔴 an active membership outside any grace window is distinguishable from S2", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { endsAt: daysFromNow(60) });

    const row = (await http.get("/me/memberships", me.cookie))
      .json()
      .subscriptions.find((s: { id: string }) => s.id === subscription.id);

    expect(row.status).toBe("ACTIVE");
    expect(
      row.inGrace,
      "S2 and S3 differ only in their dates; if both report the same `inGrace`, being in grace is indistinguishable from being active (AC 3)",
    ).toBe(false);
    expect(row.graceEndsAt).toBeNull();
  });

  it("S4 a cancelled membership is still listed, with its dates", async () => {
    const me = await asUser(app);
    const cancelledAt = new Date("2026-06-01T00:00:00.000Z");
    const { subscription } = await makeMembership(me.id, { status: "CANCELLED", cancelledAt });

    const row = (await http.get("/me/memberships", me.cookie))
      .json()
      .subscriptions.find((s: { id: string }) => s.id === subscription.id);

    expect(row, "the list is history, not only what is live").toBeDefined();
    expect(row.status).toBe("CANCELLED");
    expect(row.cancelledAt).toBe(cancelledAt.toISOString());
  });

  it("S5 🔴 one customer never sees another's memberships (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const hers = await makeMembership(alice.id);
    await makeMembership(bob.id);

    const res = await http.get("/me/memberships", bob.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().subscriptions).toHaveLength(1);
    expect(res.body).not.toContain(hers.subscription.id);
  });

  it("S6 200 — an account with no memberships", async () => {
    const me = await asUser(app);
    const res = await http.get("/me/memberships", me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ subscriptions: [] });
  });

  it("S7 🔴 no credential or internal identifier is in the body", async () => {
    const me = await asUser(app, { passwordHash: "argon2-not-a-real-hash" });
    const { card } = await makeMembership(me.id);

    const res = await http.get("/me/memberships", me.cookie);
    expectNoPii(res.json());
    // The mandate is the standing permission to charge this person. Neither its
    // id nor its token belongs on a membership projection, and the assertion is
    // over the whole serialised body because a leak arrives renamed or nested.
    expect(res.body).not.toContain(card!.providerToken);
    expect(res.body).not.toContain(card!.id);
  });

  it("S8 401 — no cookie, and a garbage token", async () => {
    const anonymous = await http.get("/me/memberships");
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.get("/me/memberships", "accessToken=garbage-not-a-token");
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);
  });

  it("S9 locale — fa is honoured, an unknown locale degrades rather than failing", async () => {
    const me = await asUser(app);
    const fa = await app.inject({
      method: "GET",
      url: "/me/memberships",
      headers: { cookie: me.cookie, "accept-language": "fa" },
    });
    expect(fa.statusCode).toBe(200);
    expect(fa.headers["content-language"]).toBe("fa");

    const unknown = await app.inject({
      method: "GET",
      url: "/me/memberships?locale=klingon",
      headers: { cookie: me.cookie },
    });
    expect(unknown.statusCode, "an unknown locale must degrade, never 500").toBe(200);
    expect(unknown.headers["content-language"]).toBe("en");
  });
});

describe("GET /me/memberships/{id} — one membership this account holds", () => {
  it("S1 🔴 reading one's own membership answers 200, and says the same thing the list says (#889)", async () => {
    // 🔴 INVERTED. This asserted 500 and explained why: the handler sends
    // `{ subscription: … }` at a schema describing the unwrapped subscription,
    // so fast-json-stringify found none of its seven required properties and
    // threw. Every call, every account, since the route was written.
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id);

    const res = await http.get(`/me/memberships/${subscription.id}`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription).toMatchObject({ id: subscription.id, status: "ACTIVE" });

    // 🔴 The property, not just the status: one membership read on its own is
    // the SAME object it is inside the list. A schema fixed to some other
    // shape would satisfy a 200 and leave the two surfaces disagreeing, which
    // is the defect one step along rather than its repair.
    const viaList = (await http.get("/me/memberships", me.cookie))
      .json()
      .subscriptions.find((s: { id: string }) => s.id === subscription.id);
    // The single read also carries the renewal history (F-159); the list does not.
    const { renewals, ...single } = res.json().subscription;
    expect(renewals).toEqual([]);
    expect(single).toEqual(viaList);
  });

  it("S2 🔴 a membership in grace says so here too (#889, AC 3)", async () => {
    // 🔴 INVERTED, and this is the half that was unreachable rather than merely
    // broken: M48 T48.2b AC10 requires that being in grace is never
    // indistinguishable from being fully active, and on this endpoint it was —
    // because the endpoint could not answer 200 at all.
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, {
      endsAt: daysFromNow(-1),
      graceEndsAt: daysFromNow(1),
    });

    const res = await http.get(`/me/memberships/${subscription.id}`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.inGrace).toBe(true);
    expect(res.json().subscription.graceEndsAt).toBeTruthy();
  });

  it("S2b 🔴 and an active membership outside grace is distinguishable from S2", async () => {
    // The control S2 needs. `inGrace: true` asserted alone passes against a
    // schema that hard-codes it, and against a computation that returns true
    // for everything.
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { endsAt: daysFromNow(30) });

    const res = await http.get(`/me/memberships/${subscription.id}`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.inGrace).toBe(false);
  });

  it("S3 🔴 another customer's membership is a 404 (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id);

    const res = await http.get(`/me/memberships/${subscription.id}`, bob.cookie);
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });

  it("S4 🔴 that 404 is byte-identical to one for an id that does not exist (AC 2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id);

    const wrongOwner = await http.get(`/me/memberships/${subscription.id}`, bob.cookie);
    const missing = await http.get("/me/memberships/no-such-membership", bob.cookie);

    expect(wrongOwner.statusCode).toBe(missing.statusCode);
    expect(
      wrongOwner.body,
      "a body that differs between 'not yours' and 'no such thing' is an enumeration oracle, whatever the status code says (AC 2)",
    ).toBe(missing.body);
  });

  it("S5 400 — an id longer than the parameter schema allows", async () => {
    const me = await asUser(app);
    const res = await http.get(`/me/memberships/${"z".repeat(70)}`, me.cookie);
    expectValidationError(res, "id");
  });

  it("S6 401 — no cookie, and a garbage token", async () => {
    const anonymous = await http.get("/me/memberships/anything");
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.get("/me/memberships/anything", "accessToken=garbage-not-a-token");
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);
  });

  it("S7 locale — the 404 message translates and the code does not", async () => {
    const me = await asUser(app);
    const fa = await app.inject({
      method: "GET",
      url: "/me/memberships/no-such-membership",
      headers: { cookie: me.cookie, "accept-language": "fa" },
    });
    const en = await http.get("/me/memberships/no-such-membership", me.cookie);

    expect(fa.statusCode).toBe(404);
    expect(fa.json().error.code).toBe("NOT_FOUND");
    expect(
      fa.json().error.message,
      "a message identical to the English one means the locale never reached the error handler",
    ).not.toBe(en.json().error.message);
  });
});

describe("GET /me/memberships/{id}/next-charge — what is due, and on which card", () => {
  it("S1 200 — the date, the amount and the card, when renewal is on", async () => {
    const me = await asUser(app);
    const endsAt = daysFromNow(30);
    const { subscription } = await makeMembership(me.id, {
      autoRenew: true,
      endsAt,
      priceCents: 4900,
    });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().nextCharge).toEqual({
      chargeAt: endsAt.toISOString(),
      amountMinor: 4900,
      currencyCode: "EUR",
      card: { brand: "visa", last4: "4242" },
    });
  });

  it("S2 200 — all null when renewal is off, rather than a fabricated date", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { priceCents: 4900 });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().nextCharge).toEqual({
      chargeAt: null,
      amountMinor: null,
      currencyCode: null,
      card: null,
    });
  });

  it("S3 🔴 a revoked card answers 'nothing due' and the renewal run AGREES (#890)", async () => {
    // Three surfaces used to hold three beliefs about this one row: the toggle
    // accepted it, `next-charge` answered all-null — which this endpoint's own
    // description defines as "nothing will be charged" — and the renewal run
    // claimed it and then threw `membership.mandate_not_chargeable`.
    //
    // 🔴 The mandate's status is written DIRECTLY here rather than through
    // `revokeMandate`, deliberately: the revoke path detaches the pointer now,
    // so going through it would leave nothing for the renewal run to disagree
    // about and this scenario would assert its own fixture. What is under test
    // is the run's answer to a row that still names a card it cannot charge.
    const me = await asUser(app);
    const card = await makeCard(me.id);
    const { subscription } = await makeMembership(me.id, {
      autoRenew: true,
      card,
      priceCents: 4900,
      endsAt: new Date(Date.now() - 60_000),
    });
    await prisma.paymentMandate.update({
      where: { id: card.id },
      data: { status: "REVOKED", revokedAt: new Date() },
    });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(res.json().nextCharge.chargeAt).toBeNull();

    // And the renewal run says the same. Asserted on the RUN rather than on a
    // copy of its `where`, because the filter is an implementation detail and
    // the claim is about what the two surfaces tell the customer.
    const result = await attemptRenewal(subscription.id);
    expect(result.claimed, "the renewal run disagrees with the customer's screen").toBe(false);
    expect(
      await prisma.subscriptionChargeAttempt.count({ where: { subscriptionId: subscription.id } }),
      "and it must not have produced a failed attempt either — this is a skip, not dunning",
    ).toBe(0);
  });

  it("S4 🔴 no card number, expiry, security code or provider token is in the body (AC 6)", async () => {
    const me = await asUser(app);
    const { subscription, card } = await makeMembership(me.id, {
      autoRenew: true,
      priceCents: 4900,
    });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(res.body).not.toContain(card!.providerToken);
    for (const forbidden of ["pan", "cvv", "cvc", "expiry", "expMonth", "exp_month", "number"]) {
      expect(res.body.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
    expectNoPii(res.json());
  });

  it("S5 🔴 the brand and last four are the provider's own strings, verbatim (AC 6)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { brand: "cartes bancaires", last4: "0007" });
    const { subscription } = await makeMembership(me.id, { autoRenew: true, card });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    // Nothing normalises, title-cases or reformats them. A gateway that
    // describes a card in its own words is echoed in those words.
    expect(res.json().nextCharge.card).toEqual({ brand: "cartes bancaires", last4: "0007" });

    const blank = await makeCard(me.id, { brand: null, last4: null });
    const other = await makeMembership(me.id, { autoRenew: true, card: blank });
    const res2 = await http.get(`/me/memberships/${other.subscription.id}/next-charge`, me.cookie);
    expect(
      res2.json().nextCharge.card,
      "a gateway that told us nothing must produce nulls, never an invented placeholder a customer would try to match against their wallet",
    ).toEqual({ brand: null, last4: null });
  });

  it("S6 🔴 another customer's membership is a 404 (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id, { autoRenew: true });

    const res = await http.get(`/me/memberships/${subscription.id}/next-charge`, bob.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("S7 🔴 that 404 is byte-identical to one for an id that does not exist (AC 2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id);

    const wrongOwner = await http.get(`/me/memberships/${subscription.id}/next-charge`, bob.cookie);
    const missing = await http.get("/me/memberships/no-such-membership/next-charge", bob.cookie);
    expect(wrongOwner.statusCode).toBe(missing.statusCode);
    expect(wrongOwner.body).toBe(missing.body);
  });

  it("S8 400 — an id longer than the parameter schema allows", async () => {
    const me = await asUser(app);
    const res = await http.get(`/me/memberships/${"z".repeat(70)}/next-charge`, me.cookie);
    expectValidationError(res, "id");
  });

  it("S9 the price is read now, not snapshotted at activation", async () => {
    const me = await asUser(app);
    const { subscription, plan } = await makeMembership(me.id, {
      autoRenew: true,
      priceCents: 4900,
    });
    const before = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(before.json().nextCharge.amountMinor).toBe(4900);

    await prisma.entry.update({
      where: { id: plan.productEntryId! },
      data: { data: { price_cents: 5900, currency: "EUR" } },
    });

    const after = await http.get(`/me/memberships/${subscription.id}/next-charge`, me.cookie);
    expect(
      after.json().nextCharge.amountMinor,
      "a figure shown here that differed from the one the renewal takes would be worse than showing none (T48.4b AC8)",
    ).toBe(5900);
  });

  it("S10 401 — no cookie, and a garbage token", async () => {
    const anonymous = await http.get("/me/memberships/anything/next-charge");
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.get(
      "/me/memberships/anything/next-charge",
      "accessToken=garbage-not-a-token",
    );
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);
  });
});

describe("POST /me/memberships/{id}/auto-renew — turning automatic renewal on and off", () => {
  it("S1 🔴 turning it off answers 200, carrying the NEW value (#889)", async () => {
    // 🔴 INVERTED. This asserted 500 and said why: the serialiser runs after
    // the handler, so the write landed and the customer was told it failed.
    // The obvious next move is to press it again, which produced a second 500.
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { autoRenew: true });

    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: false,
    });
    expect(res.statusCode).toBe(200);
    // The NEW value, not the old one: a response serialised from the row as it
    // was read would be a 200 that still tells the customer the wrong thing.
    expect(res.json().subscription.autoRenew).toBe(false);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(
      row.autoRenew,
      "the response and the row must agree — the whole defect was that they did not",
    ).toBe(false);
  });

  it("S2 🔴 turning it off is not a cancellation (AC 4)", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, {
      autoRenew: true,
      endsAt: daysFromNow(60),
      graceEndsAt: daysFromNow(67),
    });
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });

    await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: false,
    });

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    // The membership runs to the end date already paid for. These four are the
    // set that must not move; a "tidying" change that trimmed endsAt to now, or
    // stamped cancelledAt, would be the failure AC 4 names.
    expect(after.endsAt).toEqual(before.endsAt);
    expect(after.graceEndsAt).toEqual(before.graceEndsAt);
    expect(after.status).toBe("ACTIVE");
    expect(after.cancelledAt).toBeNull();
    expect(after.autoRenew).toBe(false);
  });

  it("S3 🔴 off and on again before the end date costs no period and needs no re-entry (AC 5)", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, {
      autoRenew: true,
      endsAt: daysFromNow(60),
    });
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });

    await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: false,
    });
    const off = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(
      off.mandateId,
      "the card must survive the off, or turning renewal back on needs it entered again — and the gap between the two presses is the lost period (AC 5)",
    ).toBe(before.mandateId);

    await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: true,
    });
    const on = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(on.autoRenew).toBe(true);
    expect(on.mandateId).toBe(before.mandateId);
    expect(on.endsAt).toEqual(before.endsAt);
    expect(on.paidAt).toEqual(before.paidAt);
    // Nothing was charged by either press — the charge belongs to the renewal
    // run, and a toggle that took money would be the duplicate AC 5 forbids.
    expect(await prisma.subscription.count({ where: { userId: me.id } })).toBe(1);
  });

  it("S4 409 — turning it on with no card to charge", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false });

    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: true,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  it("S5 🔴 turning it on against a revoked card is REFUSED, like S4 (#890)", async () => {
    // S4 is the same 409 with no card at all. That the two answer identically
    // is the point rather than an accident: from the customer's side "we have
    // no usable card for this" is one fact, and telling them which of the two
    // it is gives them nothing to do differently.
    //
    // 🔴 The status is written directly and the pointer left in place, which is
    // what isolates THIS repair. Going through `DELETE /me/payment-cards/{id}`
    // would null the pointer, and the scenario would then pass on the strength
    // of the other repair — see `payment-cards.test.ts` S4b, which is that path.
    const me = await asUser(app);
    const card = await makeCard(me.id);
    const { subscription } = await makeMembership(me.id, { card });
    await prisma.paymentMandate.update({
      where: { id: card.id },
      data: { status: "REVOKED", revokedAt: new Date() },
    });

    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: true,
    });
    expect(res.statusCode).toBe(409);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.autoRenew, "the write must not have committed").toBe(false);
  });

  it("S6 400 — a non-boolean flag, naming the field", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id);
    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: "yes",
    });
    expectValidationError(res, "autoRenew");
    // The type is named in the reader's words, as the catalogue spells it (#221), not as the
    // schema does (`boolean`).
    const typeWord = runInComposition(firstPartyComposition(), () =>
      resolveMessage("validation.type_name.boolean", "en"),
    );
    expect(res.json().error.details.fields.autoRenew).toContain(typeWord);
  });

  it("S7 400 — the flag missing entirely", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id);
    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {});
    expectValidationError(res, "autoRenew");
  });

  it("S8 400 — an unknown field, because the body is closed", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id);
    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: false,
      admin: true,
    });
    expectValidationError(res, "admin");
  });

  it("S9 🔴 another customer's membership is a 404, and their row is untouched (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id, { autoRenew: true });

    const res = await http.post(`/me/memberships/${subscription.id}/auto-renew`, bob.cookie, {
      autoRenew: false,
    });
    expect(res.statusCode).toBe(404);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.autoRenew, "the refusal must also not have done the work").toBe(true);
  });

  it("S10 🔴 that 404 is byte-identical to one for an id that does not exist (AC 2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { subscription } = await makeMembership(alice.id);

    const wrongOwner = await http.post(
      `/me/memberships/${subscription.id}/auto-renew`,
      bob.cookie,
      { autoRenew: false },
    );
    const missing = await http.post("/me/memberships/no-such-membership/auto-renew", bob.cookie, {
      autoRenew: false,
    });
    expect(wrongOwner.statusCode).toBe(missing.statusCode);
    expect(wrongOwner.body).toBe(missing.body);
  });

  it("S12 🔴 409 — an ended membership cannot be set to renew, and can still be set off (F-526)", async () => {
    const me = await asUser(app);
    for (const status of ["EXPIRED", "CANCELLED", "SUSPENDED", "PENDING"] as const) {
      const { subscription } = await makeMembership(me.id, {
        status,
        ...(status === "CANCELLED" ? { cancelledAt: new Date() } : {}),
      });
      const on = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
        autoRenew: true,
      });
      expect(on.statusCode, `${status}: renewal must not be armed`).toBe(409);
      const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
      expect(row.autoRenew).toBe(false);
    }
    // Switching it OFF stays possible on a membership that is still marked to renew.
    const { subscription } = await makeMembership(me.id, { status: "ACTIVE", autoRenew: true });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    const off = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: false,
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().subscription.autoRenew).toBe(false);
  });

  it("S11 401 — no cookie and a garbage token, and nothing changes", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { autoRenew: true });

    const anonymous = await http.post(`/me/memberships/${subscription.id}/auto-renew`, undefined, {
      autoRenew: false,
    });
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.post(
      `/me/memberships/${subscription.id}/auto-renew`,
      "accessToken=garbage-not-a-token",
      { autoRenew: false },
    );
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.autoRenew).toBe(true);
  });
});
