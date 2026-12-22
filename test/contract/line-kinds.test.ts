import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleDefinition } from "../../src/modules/types.js";

/**
 * The kinds of an order line (M76 T76.5), held from a module outside `src/`:
 * what a kind contributes is delivered, taken back and granted by the order
 * effects that already deliver commerce's own.
 */

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { orderInclude } = await import("../../src/repositories/order/order.repository.js");
const { logger } = await import("../../src/lib/logger.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { LINE_KINDS, defineLineKind } =
  await import("../../src/modules/commerce/public/line-kinds.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { addLineToCart, buildCartView } = await import("../../src/services/cart/cart.service.js");
const { toOrderDTO } = await import("../../src/models/order/order.mappers.js");

type KindLine = import("../../src/modules/commerce/public/line-kinds.js").KindLine;
type KindOrder = import("../../src/modules/commerce/public/line-kinds.js").KindOrder;

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const SYSTEM = { kind: "system", reason: "test" } as const;
const PASS = "probe_pass";

/** What the probe kind's hooks were handed. */
const fulfilled: { lines: KindLine[]; order: KindOrder }[] = [];
const revoked: { lines: KindLine[]; tx: unknown }[] = [];
const failing = { fulfil: false, revoke: false };

/** A module outside the core with a kind of its own: a pass that grants a plan. */
const probeKinds = defineModule({
  id: "probe_kinds",
  label: "Probe kinds",
  description: "A pass: nothing to ship or hold, delivered by the module, granting a membership.",
  dependsOn: ["commerce"],
  contributes: {
    strategies: [
      defineLineKind({
        key: "probe_pass",
        label: "Pass",
        supply: "SERVICE",
        requiresShipping: false,
        holdsStock: false,
        needsAccount: true,
        deliversDownloads: false,
        grants: () => [PASS],
        fulfil: (lines, order) => {
          if (failing.fulfil) return Promise.reject(new Error("the pass printer is offline"));
          fulfilled.push({ lines: [...lines], order });
          return Promise.resolve();
        },
        revoke: (lines, _order, tx) => {
          if (failing.revoke) return Promise.reject(new Error("the pass cannot be voided"));
          revoked.push({ lines: [...lines], tx });
          return Promise.resolve();
        },
      }),
    ],
  },
});

const composition = composeUnits(
  selectModules([...FIRST_PARTY, probeKinds] as (string | ModuleDefinition)[]).units,
);
const composed = <T>(run: () => Promise<T>): Promise<T> => runInComposition(composition, run);
/** The same instance with the probe's module turned off. */
const withoutProbe = composeUnits(selectModules([...FIRST_PARTY]).units);
const moduleOff = <T>(run: () => Promise<T>): Promise<T> => runInComposition(withoutProbe, run);

let userId: string;
let seq = 0;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  userId = (await prisma.user.create({ data: { email: "buyer@example.com" } })).id;
  fulfilled.length = 0;
  revoked.length = 0;
  failing.fulfil = false;
  failing.revoke = false;
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** An order awaiting payment, with one line of each kind named. */
async function makeOrder(kinds: string[], organizationId = ROOT_ORGANIZATION_ID) {
  seq += 1;
  return prisma.order.create({
    data: {
      orderNumber: `DEMO-K-${seq}`,
      email: "buyer@example.com",
      userId,
      organizationId,
      stateKey: "pending_payment",
      currency: "EUR",
      subtotalCents: 1000 * kinds.length,
      totalCents: 1000 * kinds.length,
      netCents: 1000 * kinds.length,
      vatCents: 0,
      paymentIntentId: `pi_K-${seq}`,
      lines: {
        create: kinds.map((kind, index) => ({
          title: `${kind} ${index}`,
          unitPriceCents: 1000,
          kind,
        })),
      },
    },
    include: { lines: true },
  });
}

/** A plan keyed {@link PASS}, sold by `organizationId`. */
async function passPlan(organizationId: string) {
  const actor = { id: "admin_1", organizationId, orgScope: "own_org" as const };
  const categoryId = (await createPlanCategory(actor, { key: "passes", name: "Passes" })).category
    .id;
  return (
    await createPlan(actor, {
      key: PASS,
      name: "Pass",
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
      entitlements: [],
    })
  ).plan;
}

/** One registered effect, run inside a transaction as the workflow runs it. */
async function runEffect(key: string, orderId: string) {
  const effect = getOrderEffect(key)!;
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { lines: true },
  });
  const toState = { key: "refunded" };
  await prisma.$transaction(async (tx) => {
    await effect.run({
      order,
      tx,
      patch: {},
      afterCommit: [],
      input: {},
      actor: SYSTEM,
      toState,
    } as never);
  });
}

describe("the port", () => {
  it("is catalogued under the id a module names", () => {
    expect(LINE_KINDS.id).toBe("commerce.order.lineKind");
  });
});

describe("fulfil: a kind delivers its own paid lines", () => {
  it("is handed its lines alone, and the order's buyer and organisation, once the order is paid", async () => {
    const order = await makeOrder(["PROBE_PASS", "SERVICE", "PROBE_PASS"]);
    const moved = await composed(() => transitionOrder(order.id, "paid", SYSTEM));
    expect(moved.postEffectFailures).toEqual([]);
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]!.lines.map((line) => line.title)).toEqual(["PROBE_PASS 0", "PROBE_PASS 2"]);
    expect(fulfilled[0]!.order).toEqual({
      id: order.id,
      userId,
      organizationId: ROOT_ORGANIZATION_ID,
    });
  });

  it("leaves the payment standing when a kind fails to deliver, and reports the effect", async () => {
    failing.fulfil = true;
    const error = vi.spyOn(logger, "error");
    const order = await makeOrder(["PROBE_PASS"]);
    const moved = await composed(() => transitionOrder(order.id, "paid", SYSTEM));
    expect(moved.postEffectFailures).toEqual(["post.grant_downloads"]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "paid",
    );
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: order.id }),
      expect.stringContaining("failed to fulfil"),
    );
  });

  it("asks no kind where the order carries none with a hook", async () => {
    const order = await makeOrder(["SERVICE"]);
    await composed(() => transitionOrder(order.id, "paid", SYSTEM));
    expect(fulfilled).toEqual([]);
  });
});

describe("revoke: a kind takes back what it delivered, inside the reversing move", () => {
  it("is handed its lines and the move's transaction", async () => {
    const order = await makeOrder(["PROBE_PASS", "SERVICE"]);
    await composed(() => runEffect("effect.revoke_downloads", order.id));
    expect(revoked).toHaveLength(1);
    expect(revoked[0]!.lines.map((line) => line.title)).toEqual(["PROBE_PASS 0"]);
    expect(revoked[0]!.tx).toBeDefined();
  });

  it("refuses the move when the kind cannot take it back", async () => {
    failing.revoke = true;
    const order = await makeOrder(["PROBE_PASS"]);
    await expect(composed(() => runEffect("effect.revoke_downloads", order.id))).rejects.toThrow(
      /cannot be voided/,
    );
  });
});

describe("grants: 🔒 a kind confers only a plan of the order's own organisation (AC5)", () => {
  it("grants nothing where only another organisation sells the plan it names", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    await passPlan(other.id);
    const warn = vi.spyOn(logger, "warn");

    const order = await makeOrder(["PROBE_PASS"]);
    await composed(() => transitionOrder(order.id, "paid", SYSTEM));

    expect(await prisma.subscription.count()).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      { orderId: order.id, organizationId: ROOT_ORGANIZATION_ID, keys: [PASS] },
      expect.stringContaining("no active plan"),
    );
  });

  it("grants the order's own organisation's plan, once, and never the other's", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const theirs = await passPlan(other.id);
    const ours = await passPlan(ROOT_ORGANIZATION_ID);

    const order = await makeOrder(["PROBE_PASS", "PROBE_PASS"]);
    await composed(() => transitionOrder(order.id, "paid", SYSTEM));
    // A redelivered payment is the ordinary case: the grant is not repeated.
    await composed(() => runEffect("effect.activate_subscription", order.id));

    const subscriptions = await prisma.subscription.findMany({ where: { orderId: order.id } });
    expect(subscriptions.map((row) => [row.planId, row.userId])).toEqual([[ours.id, userId]]);
    expect(subscriptions.some((row) => row.planId === theirs.id)).toBe(false);
  });

  it("grants the plan the other organisation's order names, in that organisation", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const theirs = await passPlan(other.id);
    await passPlan(ROOT_ORGANIZATION_ID);

    const order = await makeOrder(["PROBE_PASS"], other.id);
    await composed(() => transitionOrder(order.id, "paid", SYSTEM));

    const subscriptions = await prisma.subscription.findMany({ where: { orderId: order.id } });
    expect(subscriptions.map((row) => row.planId)).toEqual([theirs.id]);
  });
});

describe("a kind whose module is off (AC3)", () => {
  const OFF = { statusCode: 503, messageKey: "order.line_kind_unavailable" };

  async function passProduct() {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    seq += 1;
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Pass ${seq}`,
        slug: `pass-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 1000, product_kind: "probe_pass" },
      },
    });
  }
  const emptyCart = () =>
    prisma.cart.create({
      data: { token: `t-kind-${++seq}` },
      include: { lines: true, coupons: true },
    });

  it("is refused a place in a cart, naming the kind, and is carted where the module is on", async () => {
    const product = await passProduct();
    await expect(
      moduleOff(async () => addLineToCart(await emptyCart(), product.id)),
    ).rejects.toMatchObject({ ...OFF, messageParams: { kind: "PROBE_PASS" } });
    const carted = await composed(async () => addLineToCart(await emptyCart(), product.id));
    expect(carted.lines.map((line) => line.productEntryId)).toEqual([product.id]);
  });

  it("leaves a cart that already holds it as removed, never as a parcel", async () => {
    const product = await passProduct();
    const cart = await composed(async () => addLineToCart(await emptyCart(), product.id));
    const view = await moduleOff(() => buildCartView(cart));
    expect(view.lines).toEqual([]);
    expect(view.removed).toEqual([{ productEntryId: product.id, reason: "removed" }]);
    expect(view.requiresShipping).toBe(false);
  });

  it("keeps the order's line as it was sold, saying the kind is unavailable", async () => {
    const order = await makeOrder(["PROBE_PASS", "SERVICE"]);
    const read = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: orderInclude,
    });
    const off = await moduleOff(() => Promise.resolve(toOrderDTO(read)));
    const on = await composed(() => Promise.resolve(toOrderDTO(read)));
    const kinds = (dto: typeof off) =>
      dto.lines.map((line) => [line.kind, line.kindAvailable]).sort();
    expect(kinds(off)).toEqual([
      ["PROBE_PASS", false],
      ["SERVICE", true],
    ]);
    expect(kinds(on)).toEqual([
      ["PROBE_PASS", true],
      ["SERVICE", true],
    ]);
  });

  it("refuses a move that needs the kind with a 503, and the order stays where it was", async () => {
    const order = await makeOrder(["PROBE_PASS"]);
    await expect(moduleOff(() => transitionOrder(order.id, "paid", SYSTEM))).rejects.toMatchObject(
      OFF,
    );
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "pending_payment",
    );
    expect(fulfilled).toEqual([]);
    // With the module back, the same move goes through.
    await composed(() => transitionOrder(order.id, "paid", SYSTEM));
    expect(fulfilled).toHaveLength(1);
  });
});
