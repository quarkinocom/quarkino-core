import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setFeature, makeProduct, openGuestCart, addLine, readCart } =
  await import("./_fixtures.js");

/**
 * Gift packaging and the gift note (M30 T30.12, #581).
 *
 * ## One endpoint, two columns, and only one of them is optional
 *
 * `POST /cart/gift` always writes `giftPackaging`; it writes `note` only when
 * the body carries the key. `undefined` and `null` therefore mean different
 * things — "leave the note alone" and "clear the note" — and S5/S6 are the two
 * halves of that. A client that omits `note` on a packaging toggle must not
 * silently erase what the customer typed, which is what a naive
 * `note: body.note ?? null` would do.
 *
 * ## The note is free text a stranger will read
 *
 * It is bounded at 500 characters by the schema, and it is the one place in the
 * cart where a customer's own words are stored. S7 puts Persian and an emoji
 * through it: a note that survives the round trip mangled is a gift card
 * printed wrong, and byte-length truncation is the usual cause.
 *
 * ## Gift packaging is money
 *
 * Turning it on can add a charge, so the toggle is asserted against the MONEY
 * block and not only against the boolean — a flag that flips without reaching
 * the total is a shop giving packaging away.
 */
describe("POST /cart/gift — gift packaging and the gift note", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const gift = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/cart/gift", headers: { cookie }, payload });

  it("S1 — turning packaging on persists it and the read agrees", async () => {
    const cookie = await openGuestCart(app);
    const res = await gift(cookie, { giftPackaging: true });

    expect(res.statusCode).toBe(200);
    const { cart } = body(res);
    expect(cart.giftPackaging).toBe(true);
    await expectPersisted("cart", { id: cart.id }, { giftPackaging: true });
    // The next read says the same thing — not just the response that wrote it.
    expect(body(await readCart(app, cookie)).cart.giftPackaging).toBe(true);
  });

  it("S2 — a second, different input: packaging plus a note, in one call", async () => {
    const cookie = await openGuestCart(app);
    const res = await gift(cookie, { giftPackaging: true, note: "Please wrap in red." });

    expect(res.statusCode).toBe(200);
    expect(body(res).cart).toMatchObject({ giftPackaging: true, note: "Please wrap in red." });
    await expectPersisted(
      "cart",
      { id: body(res).cart.id },
      { giftPackaging: true, note: "Please wrap in red." },
    );
  });

  it("S3 — turning it back off is persisted too, not just ignored", async () => {
    const cookie = await openGuestCart(app);
    await gift(cookie, { giftPackaging: true });
    const res = await gift(cookie, { giftPackaging: false });

    expect(body(res).cart.giftPackaging).toBe(false);
    await expectPersisted("cart", { id: body(res).cart.id }, { giftPackaging: false });
  });

  it("🔴 S4 — packaging reaches the money block, not only the flag", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("gifted", 100_000);
    await addLine(app, cookie, product.id);

    const off = body(await readCart(app, cookie)).cart.money;
    await gift(cookie, { giftPackaging: true });
    const on = body(await readCart(app, cookie)).cart.money;

    // The shop may charge nothing for packaging — that is a configuration, not
    // a defect. What must be true is that the money block KNOWS about the
    // toggle, so a priced packaging option cannot be given away silently.
    expect(on.giftPackaging, "the money block does not report gift packaging").toBeDefined();
    expect(on.totalMinor).toBe(off.subtotalMinor + (on.chargesMinor ?? 0));
  });

  it("🔴 S5 — omitting `note` leaves an existing note alone", async () => {
    const cookie = await openGuestCart(app);
    await gift(cookie, { giftPackaging: true, note: "For my mother." });

    // A packaging toggle that does not mention the note must not erase it.
    const res = await gift(cookie, { giftPackaging: false });
    expect(body(res).cart.note).toBe("For my mother.");
    await expectPersisted("cart", { id: body(res).cart.id }, { note: "For my mother." });
  });

  it("🔴 S6 — an explicit null clears the note, which `undefined` must not", async () => {
    const cookie = await openGuestCart(app);
    await gift(cookie, { giftPackaging: true, note: "Delete me." });

    const res = await gift(cookie, { giftPackaging: true, note: null });
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.note).toBeNull();
    await expectPersisted("cart", { id: body(res).cart.id }, { note: null });
  });

  it("S7 — a Persian note with an emoji survives the round trip unmangled", async () => {
    const cookie = await openGuestCart(app);
    const note = "هدیه برای مادرم 🎁";
    const res = await gift(cookie, { giftPackaging: true, note });

    expect(res.statusCode).toBe(200);
    expect(body(res).cart.note).toBe(note);
    // Read back off the row, not out of the response that wrote it — a
    // byte-truncating column would show here and nowhere else.
    await expectPersisted("cart", { id: body(res).cart.id }, { note });
    expect(body(await readCart(app, cookie)).cart.note).toBe(note);
  });

  it("S8 — the note is bounded at 500 characters, and 500 itself is allowed", async () => {
    const cookie = await openGuestCart(app);
    expect((await gift(cookie, { giftPackaging: true, note: "x".repeat(500) })).statusCode).toBe(
      200,
    );

    const over = await gift(cookie, { giftPackaging: true, note: "x".repeat(501) });
    expectValidationError(over, "note");
    // The refusal wrote nothing: the 500-character note is still there.
    await expectPersisted("cart", {}, { note: "x".repeat(500) });
  });

  it("S9 — an empty body is a 400; a note alone leaves the packaging as it was", async () => {
    const cookie = await openGuestCart(app);
    // `giftPackaging` is no longer required: a key may name the option instead,
    // and a note may be set on its own. Sending nothing at all is still refused.
    expectError(await gift(cookie, {}), 400, "REQUEST_VALIDATION");
    await expectPersisted("cart", {}, { note: null, giftPackaging: false });

    const noteOnly = await gift(cookie, { note: "no flag" });
    expect(noteOnly.statusCode).toBe(200);
    await expectPersisted("cart", {}, { note: "no flag", giftPackaging: false });
  });

  it("S10 — a non-boolean flag and an undeclared property are both refused", async () => {
    const cookie = await openGuestCart(app);
    expectValidationError(await gift(cookie, { giftPackaging: "yes please" }));
    expectValidationError(await gift(cookie, { giftPackaging: true, ribbon: "gold" }));
    await expectPersisted("cart", {}, { giftPackaging: false });
  });

  it("🔴 S11 — one basket's gift note cannot be set through another's cookie", async () => {
    const mine = await openGuestCart(app);
    const theirs = await openGuestCart(app);
    await gift(theirs, { giftPackaging: true, note: "theirs" });

    await gift(mine, { giftPackaging: true, note: "mine" });

    expect(body(await readCart(app, mine)).cart.note).toBe("mine");
    expect(body(await readCart(app, theirs)).cart.note).toBe("theirs");
    expect(await prisma.cart.count()).toBe(2);
  });

  it("🔴 S12 — with the cart feature off, the gift toggle denies the endpoint exists", async () => {
    const cookie = await openGuestCart(app);
    await setFeature("cart", false);
    expectError(await gift(cookie, { giftPackaging: true }), 404);
    await expectPersisted("cart", {}, { giftPackaging: false });
  });
});
