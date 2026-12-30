import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateOrderInput } from "../../src/repositories/order/order.repository.js";

import { composeFirstParty } from "../helpers/composition.js";

/** The next numbers the generator draws; empty, it draws its own. */
const drawn = vi.hoisted(() => [] as number[]);
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  const randomInt = (...args: number[]) =>
    // Only the order number's own range: every other draw is a real one.
    args[0] === 10_000_000 && drawn.length > 0
      ? drawn.shift()!
      : (real.randomInt as (...all: number[]) => number)(...args);
  return { ...real, default: { ...real, randomInt }, randomInt };
});

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { untilBlocked } = await import("../helpers/db-locks.js");
const { assignOrderNumber, createOrder } =
  await import("../../src/repositories/order/order.repository.js");
const { ORDER_NUMBER_FORMAT_KEY, ORDER_NUMBER_PREFIX_KEY } =
  await import("../../src/services/settings/site-identity.js");

await composeFirstParty();

/** How an order is numbered (#364): `order_number_format`. */
const input = (over: Partial<CreateOrderInput> = {}): CreateOrderInput => ({
  organizationId: "org_root",
  email: "guest@example.com",
  subtotalCents: 100,
  discountCents: 0,
  shippingCents: 0,
  totalCents: 100,
  netCents: 100,
  vatCents: 0,
  shippingVatInclusive: true,
  giftPackaging: false,
  deliveryType: "HOME_DELIVERY",
  lines: [{ title: "Lamp", unitPriceCents: 100 }],
  ...over,
});
const set = (key: string, value: string) =>
  prisma.setting.create({ data: { key, value, group: "commerce", label: key, type: "TEXT" } });
const numberOf = async (over: Partial<CreateOrderInput> = {}) =>
  (await createOrder(input(over))).orderNumber;

beforeEach(async () => {
  drawn.length = 0;
  await resetDatabase();
  await seedOrderWorkflowForTest();
});

describe("order numbers, as eight digits (the default)", () => {
  it("🔴 are random, with no prefix, no year and no leading zero", async () => {
    await set(ORDER_NUMBER_PREFIX_KEY, "SHOP");
    const numbers: string[] = [];
    for (let i = 0; i < 5; i += 1) numbers.push(await numberOf());
    for (const number of numbers) expect(number).toMatch(/^[1-9]\d{7}$/);
    // No neighbour is a step away: a running count would be.
    const steps = numbers.slice(1).map((n, i) => Math.abs(Number(n) - Number(numbers[i])));
    expect(Math.max(...steps)).toBeGreaterThan(1_000);
  });

  it("🔴 pass over a number an order has", async () => {
    await numberOf({ orderNumber: "11111111" });
    drawn.push(11_111_111, 22_222_222);
    expect(await numberOf()).toBe("22222222");
  });

  it("🔴 pass over one another order writes at the same moment", async () => {
    let placing: Promise<string> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.order.create({
          data: {
            ...{ orderNumber: "33333333", email: "x@example.test", subtotalCents: 1 },
            ...{ totalCents: 1, netCents: 1, vatCents: 0 },
          },
        });
        drawn.push(33_333_333, 44_444_444);
        // It sees the number free, writes it, and waits for this transaction.
        placing = numberOf();
        await untilBlocked(1);
      },
      { timeout: 20_000 },
    );
    expect(await placing).toBe("44444444");
  });

  it("🔴 a finalised draft passes over a taken one, and its caller's transaction lives on", async () => {
    await numberOf({ orderNumber: "55555555" });
    const draft = await createOrder(input({ orderNumber: "DRAFT-1" }));
    drawn.push(55_555_555, 66_666_666);
    await prisma.$transaction(async (tx) => {
      expect(await assignOrderNumber(draft.id, tx, { format: "digits" })).toBe("66666666");
      await tx.order.update({ where: { id: draft.id }, data: { deliveryRequest: "after it" } });
      // Asked again, it keeps the number it has.
      expect(await assignOrderNumber(draft.id, tx, { format: "digits" })).toBe("66666666");
    });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
      orderNumber: "66666666",
      deliveryRequest: "after it",
    });
  });

  it("a number that is given is taken as it is", async () => {
    expect(await numberOf({ orderNumber: "OLD/42" })).toBe("OLD/42");
  });
});

describe("order numbers in the `sequence` format", () => {
  it("🔴 count the rows of their own prefix, whatever eight-digit numbers are there", async () => {
    const before = await numberOf();
    await set(ORDER_NUMBER_FORMAT_KEY, "sequence");
    await set(ORDER_NUMBER_PREFIX_KEY, "SHOP");
    const year = new Date().getFullYear();
    expect(await numberOf()).toMatch(new RegExp(`^SHOP-${year}-000001-[A-Z2-9]{5}$`));
    expect(await numberOf()).toMatch(new RegExp(`^SHOP-${year}-000002-[A-Z2-9]{5}$`));
    // An order placed under the other form keeps its number.
    expect(await prisma.order.count({ where: { orderNumber: before } })).toBe(1);
  });
});
