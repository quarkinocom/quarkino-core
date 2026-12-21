import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { daysFromNow, injectors, makeCard, makeMembership } from "./_membership-fixtures.js";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectValidationError } = await import("../../helpers/contract.js");

let app: FastifyInstance;
let http: ReturnType<typeof injectors>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  http = injectors(app);
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

/**
 * The card a membership renews on can be chosen again (F-154).
 *
 * Replacing a card revoked the old one and detached every membership that used
 * it, and nothing could put a card back on a membership: the only writer was
 * the purchase that created it. Renewal could never be switched on again.
 */
describe("POST /me/memberships/{id}/card — F-154: choosing the card a membership renews on", () => {
  it("S1 🔴 200 — an ACTIVE card of their own is attached, and renewal can then be switched on", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false, endsAt: daysFromNow(30) });
    const card = await makeCard(me.id);

    // Before: nothing to charge, so renewal cannot be armed.
    const before = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: true,
    });
    expect(before.statusCode).toBe(409);

    const res = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: card.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.id).toBe(subscription.id);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.mandateId).toBe(card.id);
    // Attaching a card is not consent to charge it: that is a separate step.
    expect(row.autoRenew).toBe(false);

    const armed = await http.post(`/me/memberships/${subscription.id}/auto-renew`, me.cookie, {
      autoRenew: true,
    });
    expect(armed.statusCode).toBe(200);
    expect(armed.json().subscription.autoRenew).toBe(true);
  });

  it("S2 🔴 the new card chosen first, the old one removed after: renewal stays on", async () => {
    const me = await asUser(app);
    const oldCard = await makeCard(me.id);
    const { subscription } = await makeMembership(me.id, {
      card: oldCard,
      autoRenew: true,
      endsAt: daysFromNow(30),
    });
    const newCard = await makeCard(me.id);

    const moved = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: newCard.id,
    });
    expect(moved.statusCode).toBe(200);
    const removed = await http.del(`/me/payment-cards/${oldCard.id}`, me.cookie);
    expect(removed.statusCode).toBe(200);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.mandateId, "the membership renews on the card chosen first").toBe(newCard.id);
    expect(row.autoRenew, "removing the replaced card must not switch renewal off").toBe(true);
  });

  it("S3 409 — a card that can no longer be charged", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false });
    const dead = await makeCard(me.id, { status: "REVOKED" });
    const res = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: dead.id,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.messageKey ?? res.json().error.code).toBeDefined();
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.mandateId).toBeNull();
  });

  it("S4 409 — a membership that is not ACTIVE takes no card", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false, status: "EXPIRED" });
    const card = await makeCard(me.id);
    const res = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: card.id,
    });
    expect(res.statusCode).toBe(409);
  });

  it("S5 🔴 another customer's card is a 404, byte-identical to a card that does not exist", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false });
    const theirs = await makeCard(other.id);

    const stolen = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: theirs.id,
    });
    const missing = await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
      mandateId: "no-such-card",
    });
    expect(stolen.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(stolen.json().error).toEqual(missing.json().error);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.mandateId).toBeNull();
  });

  it("S6 🔴 another customer's membership is a 404, byte-identical to one that does not exist", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const theirs = await makeMembership(other.id, { card: false });
    const card = await makeCard(me.id);

    const a = await http.post(`/me/memberships/${theirs.subscription.id}/card`, me.cookie, {
      mandateId: card.id,
    });
    const b = await http.post(`/me/memberships/no-such-membership/card`, me.cookie, {
      mandateId: card.id,
    });
    expect(a.statusCode).toBe(404);
    expect(a.json().error).toEqual(b.json().error);
    const row = await prisma.subscription.findUniqueOrThrow({
      where: { id: theirs.subscription.id },
    });
    expect(row.mandateId).toBeNull();
  });

  it("S7 400 — the card missing, and an unknown field", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false });
    expectValidationError(
      await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {}),
      "mandateId",
    );
    expectValidationError(
      await http.post(`/me/memberships/${subscription.id}/card`, me.cookie, {
        mandateId: "x",
        autoRenew: true,
      }),
      "autoRenew",
    );
  });

  it("S8 401 — no cookie, and nothing changes", async () => {
    const me = await asUser(app);
    const { subscription } = await makeMembership(me.id, { card: false });
    const card = await makeCard(me.id);
    const res = await http.post(`/me/memberships/${subscription.id}/card`, undefined, {
      mandateId: card.id,
    });
    expect(res.statusCode).toBe(401);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.mandateId).toBeNull();
  });
});
