import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M29 T29.18(c) — the sale-rules-changed ops alert and the generic
 * order.state_changed notification. Proves the alert is opt-in (silent by
 * default), fires once per changed PANEL deduped `type:panel:minute`, and leaks
 * no values (key names only); and that the generic order.state_changed template
 * receives the new state's name so an admin-seeded state notifies with no deploy.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { notifySaleRulesChanged } =
  await import("../../src/services/commerce/sale-rules/sale-rules-notify.js");
// Importing effects.js registers the workflow effects (incl. post.notify).
await import("../../src/services/order/workflow/effects.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");
const { writeEntityTranslation } = await import("../../src/services/i18n/translation-store.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const AT = new Date("2026-08-19T12:34:56.000Z");

async function enable(key: string): Promise<void> {
  await prisma.setting.create({
    data: { key, group: "notifications", label: key, type: "BOOLEAN", value: true },
  });
}

describe("sale-rules-changed alert (T29.18c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const changes = [
    { key: "tax_behavior", panel: "tax", from: "NONE", to: "INCLUSIVE" },
    { key: "tax_rounding", panel: "tax", from: "per_order", to: "per_line" },
    { key: "currency_main", panel: "currencies", from: "EUR", to: "USD" },
  ];

  it("fires one alert per changed panel, deduped per minute, keys only", async () => {
    await enable("commerce_sale_rules_changed_alert");

    await notifySaleRulesChanged({ typeKey: "products", actor: "boss@x.com", changes, at: AT });

    expect(notifyMock.notify).toHaveBeenCalledTimes(2); // tax + currencies
    const events = notifyMock.notify.mock.calls.map((c) => c[1]); // ctx per call
    const tax = events.find((c) => c.panel === "tax");
    expect(tax).toMatchObject({ type: "products", actor: "boss@x.com" });
    expect(tax.changedKeys).toBe("tax_behavior, tax_rounding");
    // No from/to VALUE leaks into the payload (AC11).
    expect(JSON.stringify(tax)).not.toMatch(/INCLUSIVE|per_line|USD/);

    const opts = notifyMock.notify.mock.calls.map((c) => c[2]);
    expect(
      opts.some((o) => o.dedupeKey === "sale-rules-changed:products:tax:2026-08-19T12:34"),
    ).toBe(true);
  });

  it("is silent when the alert is off (opt-in, default)", async () => {
    await notifySaleRulesChanged({ typeKey: "products", actor: "boss@x.com", changes, at: AT });
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("does nothing when there are no changes", async () => {
    await enable("commerce_sale_rules_changed_alert");
    await notifySaleRulesChanged({ typeKey: "products", actor: "boss@x.com", changes: [], at: AT });
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });
});

describe("generic order.state_changed via post.notify (T29.18c)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes the new state name/key to the notification", async () => {
    const effect = getOrderEffect("post.notify:order.state_changed");
    expect(effect?.key).toBe("post.notify");

    const ctx = {
      order: {
        id: "o1",
        orderNumber: "ORD-1",
        email: "buyer@x.com",
        phone: null,
        currency: "EUR",
        totalCents: 12000,
        paymentStatus: "PAID",
        shippingCourier: null,
        trackingCode: null,
        estimatedDeliveryAt: null,
      },
      transition: { key: "custom_move" },
      toState: {
        id: "st-awaiting",
        name: "Awaiting Pickup",
        nameKey: null,
        key: "awaiting_pickup",
      },
      input: {},
    };

    await effect!.run(ctx as never, "order.state_changed");

    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, vars, opts] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("order.state_changed");
    expect(vars).toMatchObject({
      orderNumber: "ORD-1",
      stateName: "Awaiting Pickup",
      stateKey: "awaiting_pickup",
    });
    // A guest order is an ANONYMOUS recipient (M41 T41.4a) — the address still
    // read from the order, never from a request.
    expect(opts).toMatchObject({
      anonymous: [{ address: "buyer@x.com", originType: "order" }],
      dedupeKey: "order.state_changed-o1",
    });
  });
});

describe("🔴 the state name reaches the customer in the order's language (#1101)", () => {
  /*
   * `orderState.name` was registered as translatable and read by nothing: an
   * operator translated a state, was answered 200, and the email still said
   * the base column. The email IS the reader — the one place a customer sees a
   * state an operator added — and it is rendered in the order's language.
   */
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const orderIn = (locale: string | null) => ({
    id: `o-${locale}`,
    orderNumber: "ORD-2",
    email: "buyer@x.com",
    phone: null,
    currency: "EUR",
    totalCents: 12000,
    paymentStatus: "PAID",
    shippingCourier: null,
    trackingCode: null,
    estimatedDeliveryAt: null,
    locale,
  });

  const stateNameSent = async (
    toState: { id: string; name: string; nameKey: string | null; key: string },
    locale: string | null,
  ): Promise<string> => {
    notifyMock.notify.mockClear();
    const effect = getOrderEffect("post.notify:order.state_changed");
    await effect!.run(
      { order: orderIn(locale), transition: { key: "move" }, toState, input: {} } as never,
      "order.state_changed",
    );
    return (notifyMock.notify.mock.calls[0]![1] as { stateName: string }).stateName;
  };

  it("a custom state an operator translated is named in the order's language, and only there", async () => {
    const custom = { id: "st-pickup", name: "Awaiting Pickup", nameKey: null, key: "pickup" };
    await writeEntityTranslation({
      entityType: "orderState",
      entityId: custom.id,
      field: "name",
      locale: "fa",
      value: "در انتظار تحویل",
    });

    expect(await stateNameSent(custom, "fa")).toBe("در انتظار تحویل");
    // A language nobody translated it into falls back to the base column.
    expect(await stateNameSent(custom, "en")).toBe("Awaiting Pickup");
  });

  it("a built-in state is named from the catalogue — what the customer's tracker already shows", async () => {
    const paid = { id: "st-paid", name: "Paid", nameKey: "order_state.paid", key: "paid" };
    expect(await stateNameSent(paid, "fa")).toBe("پرداخت‌شده");
    expect(await stateNameSent(paid, "en")).toBe("Paid");

    // …and an operator's own translation for the exact locale wins over it.
    await writeEntityTranslation({
      entityType: "orderState",
      entityId: paid.id,
      field: "name",
      locale: "fa",
      value: "تسویه شد",
    });
    expect(await stateNameSent(paid, "fa")).toBe("تسویه شد");
  });

  it("an order that recorded no language is named in the default locale", async () => {
    const custom = { id: "st-held", name: "On hold", nameKey: null, key: "held" };
    expect(await stateNameSent(custom, null)).toBe("On hold");
  });
});
