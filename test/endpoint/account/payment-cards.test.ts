import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { daysFromNow, injectors, makeCard, makeMembership } from "./_membership-fixtures.js";
import type { PaymentProvider } from "../../../src/services/payments/providers/types.js";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../../src/services/payments/providers/registry.js");

/**
 * The cards a customer has authorised, and taking one back (M30 T30.121, #772).
 *
 * ## ✅ The product can put a card here now — #891, wired in wave 5
 *
 * `authoriseMandate` had no caller anywhere in `src/` outside its own module,
 * so this whole surface could only ever answer empty and S1 asserted exactly
 * that. A membership purchase authorises a mandate through the real checkout
 * and settlement path now; `test/integration/membership-mandate-flow.test.ts`
 * drives it end to end, including the renewal that follows.
 *
 * Cards are still SEEDED here, and that is now a choice: these are the
 * endpoints' own scenarios — ordering, ownership, the token's absence, what the
 * revoke reaches — and building each one through a four-step purchase would
 * make every scenario in the file depend on the settlement path's health.
 *
 * ## The gateway seam is the assertion, not the row
 *
 * AC 7 asks that the provider-side token be REVOKED, not merely forgotten. A
 * test that checked only `status === "REVOKED"` would pass on an implementation
 * that never called the provider — which is exactly the failure the criterion
 * names. So the fake provider below records the token it is handed, and the
 * assertion is that it was handed the STORED one.
 */

const RECORDING = "fake-recording";
const CANNOT_REVOKE = "fake-no-revoke";

let app: FastifyInstance;
let http: ReturnType<typeof injectors>;
let revokedAtGateway: string[] = [];

let setupsOpened: string[] = [];

const base = {
  startPayment: () =>
    Promise.resolve({ kind: "none" as const, providerRef: "pi_x", status: "succeeded" }),
  refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_x" }),
  supportsMandates: true,
  authoriseMandate: (input: { providerRef: string }) =>
    Promise.resolve(
      // #891 — the gateway answers `null` for an authorisation that carries no
      // agreement to reuse. `seti_none` is this fake's way of saying so.
      input.providerRef === "seti_none"
        ? null
        : {
            providerToken: `tok_${input.providerRef}`,
            displayBrand: "visa",
            displayLast4: "4242",
            status: "succeeded" as const,
          },
    ),
  startMandateSetup: (input: { reference: string }) => {
    setupsOpened.push(input.reference);
    return Promise.resolve({
      providerRef: `seti_${input.reference}`,
      clientSecret: "cs_setup",
      status: "requires_payment_method",
    });
  },
  chargeMandate: () =>
    Promise.resolve({ kind: "succeeded" as const, providerRef: "ch_x", status: "succeeded" }),
};

/** A gateway that holds no mandates at all — for the 400 on the setup door. */
const NO_MANDATES = "fake-no-mandates";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  http = injectors(app);
  const recording: PaymentProvider = {
    ...base,
    key: RECORDING,
    label: "Recording gateway",
    revokeMandate: (token: string) => {
      revokedAtGateway.push(token);
      return Promise.resolve();
    },
  };
  // A gateway that holds mandates and cannot take them back — `revokeMandate`
  // is optional on the contract, and S12 is what happens then.
  const cannotRevoke: PaymentProvider = { ...base, key: CANNOT_REVOKE, label: "No revoke here" };
  const noMandates: PaymentProvider = {
    key: NO_MANDATES,
    label: "No mandates here",
    startPayment: base.startPayment,
    refund: base.refund,
    supportsMandates: false,
  };
  addTestPaymentProvider(recording);
  addTestPaymentProvider(cannotRevoke);
  addTestPaymentProvider(noMandates);
});

afterAll(async () => {
  removeTestPaymentProvider(RECORDING);
  removeTestPaymentProvider(CANNOT_REVOKE);
  removeTestPaymentProvider(NO_MANDATES);
  await app.close();
});

beforeEach(async () => {
  revokedAtGateway = [];
  setupsOpened = [];
  await resetDatabase();
});

/** Point the instance's default gateway at one of the fakes above. */
async function defaultProvider(key: string) {
  await prisma.setting.upsert({
    where: { key: "payments_default_provider" },
    update: { value: key },
    create: {
      key: "payments_default_provider",
      group: "payments",
      label: "Default payment provider",
      type: "TEXT",
      value: key,
    },
  });
}

// --- POST /me/payment-cards/setup + POST /me/payment-cards (#891) -----------

describe("POST /me/payment-cards/setup — opening a customer-present card setup", () => {
  it("S1 200 — hands back what the browser needs, and nothing else", async () => {
    await defaultProvider(RECORDING);
    const me = await asUser(app);

    const res = await http.post("/me/payment-cards/setup", me.cookie, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().setup).toEqual({
      providerKey: RECORDING,
      providerRef: `seti_${me.id}`,
      clientSecret: "cs_setup",
    });
    // The setup is opened for THIS account and the gateway is told so.
    expect(setupsOpened).toEqual([me.id]);
  });

  it("S2 400 🔴 — a gateway that cannot hold a stored card refuses here, not at the first renewal", async () => {
    await defaultProvider(NO_MANDATES);
    const me = await asUser(app);

    const res = await http.post("/me/payment-cards/setup", me.cookie, {});
    expectError(res, 400);
    // The refusal NAMES the gateway. An unknown key and a known key that cannot
    // hold a mandate are different failures, and the message is where the
    // difference reaches the person who has to choose another way to pay.
    expect(res.json().error.message).toContain(NO_MANDATES);
  });

  it("S3 400 — the body is closed: a customer does not choose the gateway", async () => {
    await defaultProvider(RECORDING);
    const me = await asUser(app);
    const res = await http.post("/me/payment-cards/setup", me.cookie, { providerKey: "other" });
    expectValidationError(res, "providerKey");
  });

  it("S4 401 — no cookie", async () => {
    expectError(await http.post("/me/payment-cards/setup", undefined, {}), 401);
  });
});

describe("POST /me/payment-cards — finishing the setup", () => {
  it("S1 🔴 200 — stores the card, and revokes the one it replaces AT THE GATEWAY", async () => {
    await defaultProvider(RECORDING);
    const me = await asUser(app);
    const old = await makeCard(me.id, { providerKey: RECORDING });

    const res = await http.post("/me/payment-cards", me.cookie, {
      providerRef: "seti_new",
      replaces: old.id,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().mandate).toMatchObject({ status: "ACTIVE", displayLast4: "4242" });
    expect(res.body, "the token is the whole authorisation to charge").not.toContain(
      "providerToken",
    );

    // Asserted at the GATEWAY seam with the STORED token. "the row says
    // REVOKED" would pass against an implementation that never called the
    // provider, which is exactly the failure T48.4a AC 7 names.
    expect(revokedAtGateway).toEqual([old.providerToken]);
    expect((await prisma.paymentMandate.findUniqueOrThrow({ where: { id: old.id } })).status).toBe(
      "REVOKED",
    );
  });

  it("S2 🔴 400 — a setup the gateway says stored nothing, with nothing written", async () => {
    // On the settlement path this same `null` is the ordinary answer and is
    // skipped. Here the customer has just typed a card number and the browser
    // said it worked, so it is a refusal.
    await defaultProvider(RECORDING);
    const me = await asUser(app);

    const res = await http.post("/me/payment-cards", me.cookie, { providerRef: "seti_none" });
    expectError(res, 400);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("S3 🔴 200 — `replaces` naming somebody ELSE's card stores the new one and spares theirs", async () => {
    // `revokeMandate` takes an id and would otherwise revoke anybody's card for
    // anybody who knew one. The ownership read stands in front of it.
    await defaultProvider(RECORDING);
    const me = await asUser(app);
    const them = await asUser(app);
    const theirs = await makeCard(them.id, { providerKey: RECORDING });

    const res = await http.post("/me/payment-cards", me.cookie, {
      providerRef: "seti_mine",
      replaces: theirs.id,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(revokedAtGateway, "somebody else's card was revoked").toEqual([]);
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: theirs.id } })).status,
    ).toBe("ACTIVE");
  });

  it("S4 400 — no providerRef", async () => {
    await defaultProvider(RECORDING);
    const me = await asUser(app);
    expectValidationError(await http.post("/me/payment-cards", me.cookie, {}), "providerRef");
  });

  it("S5 401 — no cookie", async () => {
    expectError(await http.post("/me/payment-cards", undefined, { providerRef: "x" }), 401);
  });
});

describe("GET /me/payment-cards — the cards this account has authorised", () => {
  it("S1 200 — a membership bought with no card leaves none here (#891)", async () => {
    // This asserted that the list can only EVER be empty, because nothing in
    // `src/` called `authoriseMandate` at all. It is the ordinary negative case
    // now: a purchase the customer did not ask us to keep the card from.
    //
    // The positive case — buy, store, list — is
    // `test/integration/membership-mandate-flow.test.ts`, which drives the real
    // checkout and settlement path. It is not repeated here: this file is the
    // ENDPOINT's scenarios, and a second copy of a cross-service story is two
    // tests of one rule that disagree the day the rule changes.
    const me = await asUser(app);
    await makeMembership(me.id, { card: false });

    const res = await http.get("/me/payment-cards", me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mandates: [] });
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("S2 200 — two seeded cards, newest first", async () => {
    const me = await asUser(app);
    const older = await makeCard(me.id, {
      brand: "mastercard",
      last4: "1111",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const newer = await makeCard(me.id, { createdAt: new Date("2026-04-01T00:00:00.000Z") });

    const res = await http.get("/me/payment-cards", me.cookie);
    expect(res.statusCode).toBe(200);
    const rows = res.json().mandates as Record<string, unknown>[];
    expect(rows.map((r) => r["id"])).toEqual([newer.id, older.id]);
    expect(rows[1]).toMatchObject({
      providerKey: "fake",
      displayBrand: "mastercard",
      displayLast4: "1111",
      status: "ACTIVE",
      lastUsedAt: null,
    });
  });

  it("S3 🔴 the provider token is absent from the whole serialised body (AC 6)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id);

    const res = await http.get("/me/payment-cards", me.cookie);
    // The token is the entire standing authorisation to charge this person. A
    // response carrying it would be a credential in a payload, and the leak
    // that gets shipped arrives renamed or nested — so the VALUE is asserted
    // over the whole body, where a rename cannot hide it.
    expect(res.body).not.toContain(card.providerToken);

    // 🔴 The card-data VOCABULARY is asserted over the KEY NAMES and not over
    // the body. It used to be a substring search, and `pan`, `cvv` and `cvc`
    // are three characters each against a payload full of 25-character cuids:
    // this failed on 2026-09-18 because an id contained `cvc`, which is a
    // one-in-a-few-hundred event that had been waiting since the file was
    // written. A needle shorter than the noise it searches is a flake with a
    // security-shaped failure message, which is the worst kind to have to
    // triage. Keys are where a card field would actually arrive.
    const keys = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
          keys.add(key.toLowerCase());
          walk(value);
        }
      }
    };
    walk(res.json());
    expect(keys.size, "the walk found no keys at all").toBeGreaterThan(3);
    for (const forbidden of [
      "providertoken",
      "pan",
      "cvv",
      "cvc",
      "expiry",
      "exp_month",
      "cardnumber",
    ]) {
      expect([...keys], `a card-data field named ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("S4 🔴 one customer never sees another's cards (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const hers = await makeCard(alice.id);
    await makeCard(bob.id);

    const res = await http.get("/me/payment-cards", bob.cookie);
    expect(res.json().mandates).toHaveLength(1);
    expect(res.body).not.toContain(hers.id);
    expect(res.body).not.toContain(hers.providerToken);
  });

  it("S5 200 — an account with no cards", async () => {
    const me = await asUser(app);
    expect((await http.get("/me/payment-cards", me.cookie)).json()).toEqual({ mandates: [] });
  });

  it("S6 a revoked card is still listed, and its status says so", async () => {
    const me = await asUser(app);
    await makeCard(me.id, { status: "REVOKED" });
    await makeCard(me.id);

    const rows = (await http.get("/me/payment-cards", me.cookie)).json().mandates as {
      status: string;
    }[];
    // The list is not a list of usable cards. `lastUsedAt` on a revoked one is
    // the answer to "what was I being charged on in March", and a change that
    // hid them to tidy the list would take that with it.
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.status).sort()).toEqual(["ACTIVE", "REVOKED"]);
  });

  it("S7 🔴 a gateway that described nothing produces nulls, not a placeholder (AC 6)", async () => {
    const me = await asUser(app);
    await makeCard(me.id, { brand: null, last4: null });

    const [row] = (await http.get("/me/payment-cards", me.cookie)).json().mandates as {
      displayBrand: string | null;
      displayLast4: string | null;
    }[];
    expect(
      { brand: row!.displayBrand, last4: row!.displayLast4 },
      "an invented placeholder is worse than a null: a customer would try to match it against their wallet",
    ).toEqual({ brand: null, last4: null });
  });

  it("S8 401 — no cookie, and a garbage token", async () => {
    const anonymous = await http.get("/me/payment-cards");
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.get("/me/payment-cards", "accessToken=garbage-not-a-token");
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);
  });
});

describe("DELETE /me/payment-cards/{id} — stop us charging this card", () => {
  it("S1 🔴 the gateway is told, with the stored token (AC 7)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });

    const res = await http.del(`/me/payment-cards/${card.id}`, me.cookie);
    expect(res.statusCode).toBe(200);
    expect(
      revokedAtGateway,
      "AC 7 is about the GATEWAY, not the row: a local status change with no provider call would leave a live authorisation we believe we cannot use",
    ).toEqual([card.providerToken]);
  });

  it("S2 round-trip — the row is revoked and still visible", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });

    await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: card.id } });
    expect(row.status).toBe("REVOKED");
    expect(row.revokedAt).not.toBeNull();
    expect(row.providerToken, "the token is kept for support, not served").toBe(card.providerToken);

    const listed = (await http.get("/me/payment-cards", me.cookie)).json().mandates as {
      id: string;
      status: string;
    }[];
    expect(listed).toEqual([expect.objectContaining({ id: card.id, status: "REVOKED" })]);
  });

  it("S3 🔴 a membership renewing on it stops renewing, and is not cancelled", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });
    const { subscription } = await makeMembership(me.id, {
      autoRenew: true,
      card,
      endsAt: daysFromNow(60),
    });
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });

    await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.autoRenew).toBe(false);
    expect(after.mandateId).toBeNull();
    // Revoking a card is not a cancellation — the same four-field promise the
    // auto-renew endpoint makes, reached from the other side.
    expect(after.endsAt).toEqual(before.endsAt);
    expect(after.status).toBe("ACTIVE");
    expect(after.cancelledAt).toBeNull();
  });

  it("S4 🔴 a membership whose renewal was already OFF forgets the card too (#890)", async () => {
    // The detach filtered on `autoRenew: true`, so this pointer survived — and
    // `setAutoRenew` guarded only on the id being non-null, so the customer
    // could switch renewal back on against a card the gateway had released. S4b
    // asserts that second half; this is the pointer itself.
    //
    // 🔴 The membership is deliberately created with renewal OFF, which is the
    // whole case: S3 above covers the ON path and has always passed. A fixture
    // that turned renewal on here would have tested S3 twice.
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });
    const { subscription } = await makeMembership(me.id, { card });
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(before.autoRenew, "the fixture must start with renewal OFF").toBe(false);
    expect(before.mandateId, "and holding the card").toBe(card.id);

    await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.mandateId, "a revoked card is not a card any membership should still name").toBe(
      null,
    );
    // Still not a cancellation, on this branch as on the other.
    expect(after.status).toBe("ACTIVE");
    expect(after.endsAt).toEqual(before.endsAt);
  });

  it("S4b 🔴 and renewal cannot be switched back on against it (#890)", async () => {
    // The three-way disagreement the issue measured, asserted as one story: the
    // toggle used to accept this, `next-charge` answered all-null — which its
    // own description defines as "nothing will be charged" — and the renewal
    // sweep's filter matched the row and failed on it every run.
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });
    const { subscription } = await makeMembership(me.id, { card });

    await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    const res = await app.inject({
      method: "POST",
      url: `/me/memberships/${subscription.id}/auto-renew`,
      headers: { cookie: me.cookie },
      payload: { autoRenew: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.messageKey ?? res.json().error.code).toBeTruthy();

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.autoRenew, "the write must not have committed").toBe(false);

    // And the sweep's own filter — `renewal.service.ts` `dueForRenewal` — no
    // longer matches it. Asserted with the filter itself rather than by calling
    // the sweep, because a sweep that skipped the row for some OTHER reason
    // would pass a behavioural assertion and leave the disagreement in place.
    const due = await prisma.subscription.count({
      where: { autoRenew: true, status: "ACTIVE", mandateId: { not: null } },
    });
    expect(due, "the renewal sweep would still pick this row up").toBe(0);
  });

  it("S5 — the revoke answers with the card it revoked, in its new state (#895)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING, brand: "visa", last4: "4242" });

    const res = await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    // Over the WHOLE body, because the defect was an omission: a schema with no
    // `properties` serialises none, so the handler's payload arrived as `{}`
    // and a customer could not tell WHICH card had gone.
    expect(res.json()).toEqual({
      mandate: {
        id: card.id,
        providerKey: RECORDING,
        displayBrand: "visa",
        displayLast4: "4242",
        status: "REVOKED",
        lastUsedAt: null,
        createdAt: expect.any(String),
      },
    });
    // 🔒 …and the shape is shared with the list, so the one thing that must
    // never travel cannot start travelling here alone.
    expect(res.body, "the provider token is a live authorisation").not.toContain(
      card.providerToken,
    );
  });

  it("S6 — deleting the same card twice calls the gateway ONCE (#892)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });

    const first = await http.del(`/me/payment-cards/${card.id}`, me.cookie);
    const second = await http.del(`/me/payment-cards/${card.id}`, me.cookie);

    // Both succeed. A second DELETE of a card that is already gone is a
    // success, not a 404 — the customer asked for a state that already holds.
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(
      revokedAtGateway,
      "the status travels with the write now, so only the caller that moved the mandate out of " +
        "ACTIVE reaches the gateway",
    ).toEqual([card.providerToken]);

    // And `revokedAt` keeps the moment the customer actually chose.
    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: card.id } });
    expect(row.status).toBe("REVOKED");
  });

  it("S6b — eight simultaneous deletes call the gateway once (#892)", async () => {
    // 🔴 The sequential pair above is the reported shape and it is not the
    // strongest one: a check-then-act would pass it on a slow enough machine.
    // This is what the claim is for.
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => http.del(`/me/payment-cards/${card.id}`, me.cookie)),
    );

    expect(answers.map((res) => res.statusCode)).toEqual(Array(8).fill(200));
    expect(revokedAtGateway, "one caller, one gateway call").toEqual([card.providerToken]);
  });

  it("S7 — a card the gateway killed STAYS killed (#892)", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, {
      providerKey: RECORDING,
      status: "UNUSABLE",
      unusableReason: "card reported stolen",
    });

    const res = await http.del(`/me/payment-cards/${card.id}`, me.cookie);
    expect(res.statusCode, "a card that is already gone is a success").toBe(200);

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: card.id } });
    expect(
      row.status,
      "UNUSABLE is 'the gateway said never again — nobody chose it' and REVOKED is 'the customer " +
        "took it back'. The schema calls them deliberately distinct, and a delete must not " +
        "rewrite one into the other: `unusableReason` is the only surviving trace and the list " +
        "endpoint does not serve it, so a stolen card and a tidied one would be the same row to " +
        "everyone looking at the API.",
    ).toBe("UNUSABLE");
    expect(row.unusableReason).toBe("card reported stolen");
    expect(revokedAtGateway, "and a dead token is not offered back to the gateway").toEqual([]);
  });

  it("S8 🔴 another customer's card is a 404, and is not revoked (AC 1)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const hers = await makeCard(alice.id, { providerKey: RECORDING });

    const res = await http.del(`/me/payment-cards/${hers.id}`, bob.cookie);
    expect(res.statusCode).toBe(404);

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: hers.id } });
    expect(row.status, "the refusal must also not have done the work").toBe("ACTIVE");
    expect(revokedAtGateway, "and must not have reached the gateway").toEqual([]);
  });

  it("S9 🔴 that 404 is byte-identical to one for an id that does not exist (AC 2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const hers = await makeCard(alice.id);

    const wrongOwner = await http.del(`/me/payment-cards/${hers.id}`, bob.cookie);
    const missing = await http.del("/me/payment-cards/no-such-card", bob.cookie);
    expect(wrongOwner.statusCode).toBe(missing.statusCode);
    expect(wrongOwner.body).toBe(missing.body);
  });

  it("S10 400 — an id longer than the parameter schema allows", async () => {
    const me = await asUser(app);
    const res = await http.del(`/me/payment-cards/${"z".repeat(70)}`, me.cookie);
    expectValidationError(res, "id");
  });

  it("S11 401 — no cookie and a garbage token, and the card is untouched", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: RECORDING });

    const anonymous = await http.del(`/me/payment-cards/${card.id}`);
    expect(anonymous.statusCode).toBe(401);
    const garbage = await http.del(
      `/me/payment-cards/${card.id}`,
      "accessToken=garbage-not-a-token",
    );
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: card.id } });
    expect(row.status).toBe("ACTIVE");
    expect(revokedAtGateway).toEqual([]);
  });

  it("S12 a gateway that cannot revoke still clears the local record", async () => {
    const me = await asUser(app);
    const card = await makeCard(me.id, { providerKey: CANNOT_REVOKE });

    const res = await http.del(`/me/payment-cards/${card.id}`, me.cookie);
    expect(res.statusCode).toBe(200);

    const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: card.id } });
    // The honest fallback: the row is cleared and the shortfall is logged,
    // rather than a silent pretence that the gateway was told. The
    // authorisation may still be live there, and that is a fact somebody has to
    // be able to find.
    expect(row.status).toBe("REVOKED");
    expect(revokedAtGateway).toEqual([]);
  });
  it("S13 🔴 the path parameter is validated by the MANDATE schema, not the subscription one (#896)", async () => {
    // 🔴 The two schemas are identical today, which is the whole point: this
    // route was correct BY COINCIDENCE, and a coincidence nothing writes down
    // survives exactly until somebody tightens `subscriptionIdParamsSchema`
    // for the four routes in this file that really do take a subscription id.
    // That edit would change this route's validation silently, in a review
    // that is looking at subscriptions.
    //
    // So this asserts both halves: they are structurally EQUAL (nothing about
    // the contract moved — `spec:diff` sees the same schema under a new name)
    // and they are DISTINCT OBJECTS (a tightening of one cannot reach the
    // other). Asserting only the first would pass with the defect present;
    // asserting only the second would pass if somebody quietly widened one.
    const { mandateIdParamsSchema, subscriptionIdParamsSchema } =
      await import("../../../src/models/membership/plan.schemas.js");

    expect(mandateIdParamsSchema).toEqual(subscriptionIdParamsSchema);
    expect(mandateIdParamsSchema).not.toBe(subscriptionIdParamsSchema);

    // 🔴 And the ROUTE's binding, read from the source.
    //
    // The first version of this scenario asserted only the two schema objects,
    // and was green with the route pointed back at the subscription one — the
    // sabotage fired nothing. Of course it did: the two schemas are identical,
    // so NO request can tell which one a route declares. The property is
    // structural, which is exactly why the issue says a review cannot catch it,
    // and it has to be checked structurally or not at all.
    const routes = readFileSync(
      join(process.cwd(), "src/routes/account/me-memberships.routes.ts"),
      "utf8",
    );
    const cardDelete = routes.slice(routes.indexOf('"/payment-cards/:id"'));
    expect(
      cardDelete.slice(0, cardDelete.indexOf("response:")),
      "the card delete must declare the MANDATE schema — see this scenario's comment",
    ).toContain("params: mandateIdParamsSchema");
    expect(
      routes.match(/params: mandateIdParamsSchema/g),
      "nothing else may borrow it, or the two names stop meaning two things",
    ).toHaveLength(1);

    // And the behaviour the bound describes, driven rather than described.
    const me = await asUser(app);
    const tooLong = await http.del(`/me/payment-cards/${"z".repeat(70)}`, me.cookie);
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.code).toBe("REQUEST_VALIDATION");

    const withinBound = await http.del(`/me/payment-cards/${"z".repeat(64)}`, me.cookie);
    expect(
      withinBound.statusCode,
      "an id of exactly the bound passes validation and fails on lookup — 404, not 400",
    ).toBe(404);
  });
});
