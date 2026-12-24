import { describe, expect, it } from "vitest";
import type { ModuleDefinition } from "../../src/modules/types.js";

const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { extensionPointCatalogue } = await import("../../src/modules/extension-points.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { PAYABLE_KINDS, WALLET_DEPOSIT_KIND, definePayableKind } =
  await import("../../src/modules/payments/public/payables.js");
const { payableKind, payableKinds } =
  await import("../../src/services/payments/payable-registry.js");
const { INVOICE_KIND, payableInvoicesModule } =
  await import("../fixtures/modules/payable-invoices/module.js");

type PayableKind = import("../../src/modules/payments/public/payables.js").PayableKind;

/**
 * `payments.payable.kind` (M81 T81.8, D81.5): what a payment can be for.
 *
 * Held here: the slot is the payments module's and is catalogued; a kind is
 * refused where it is defined if it could not be settled against; the two
 * first-party kinds are declared by the modules that own their records, so an
 * instance without a shop has no `order` kind; and a module outside `src/`
 * adds a kind by declaring it and nothing else. What a kind is TOLD, and when,
 * is held through the API in `test/endpoint/payments/`.
 */

const compose = (...modules: (string | ModuleDefinition)[]) =>
  composeUnits(selectModules(modules).units);
const keysIn = (composition: ReturnType<typeof compose>) =>
  runInComposition(composition, () => payableKinds().map((kind) => kind.key));

const probe = (overrides: Partial<Record<keyof PayableKind, unknown>> = {}) =>
  ({
    key: "probe_record",
    label: "A probe's record",
    describe: () => Promise.resolve(null),
    mayPay: () => Promise.resolve(false),
    organizationOf: () => Promise.resolve(null),
    onConfirmed: () => Promise.resolve(),
    onClosed: () => Promise.resolve(),
    ...overrides,
  }) as unknown as PayableKind;

describe("payments.payable.kind — the slot", () => {
  it("is declared by payments, experimental, since 2.0.0, and names this file", () => {
    expect(
      extensionPointCatalogue(
        composeSelection(selectModules(["wallet", "payments"]), undefined),
      ).find((row) => row.id === PAYABLE_KINDS.id),
    ).toMatchObject({
      kind: "strategy",
      owner: "payments",
      stability: "experimental",
      since: "2.0.0",
      contractTest: "test/contract/payable-kinds.test.ts",
    });
  });

  it("its default is the kind payments declare themselves", () => {
    expect(PAYABLE_KINDS.defaultKey).toBe(WALLET_DEPOSIT_KIND);
  });
});

describe("payments.payable.kind — a kind is held to its shape where it is defined", () => {
  it.each(["", "Order", "wallet-deposit", "9lives", "order.line"])(
    "refuses the key %j: a key is lower snake_case, since it is stored on every attempt",
    (key) => {
      expect(() => definePayableKind(probe({ key }))).toThrow(/lower snake_case/);
    },
  );

  it.each(["describe", "mayPay", "organizationOf", "onConfirmed", "onClosed"] as const)(
    "refuses a kind without %s: a payment of it could not be started or settled",
    (member) => {
      expect(() => definePayableKind(probe({ [member]: undefined }))).toThrow(
        /does not implement payments\.payable\.kind/,
      );
    },
  );

  it.each(["returnUrl", "onStarted", "afterConfirmed", "afterClosed"] as const)(
    "refuses a kind whose optional %s is not a function",
    (member) => {
      expect(() => definePayableKind(probe({ [member]: "soon" }))).toThrow(
        /does not implement payments\.payable\.kind/,
      );
    },
  );

  it("refuses a desk that names no permission, or cannot say what it reaches", () => {
    const inReach = () => Promise.resolve(true);
    expect(() => definePayableKind(probe({ review: { inReach } }))).toThrow(/does not implement/);
    expect(() => definePayableKind(probe({ review: { permission: "probe.settle" } }))).toThrow(
      /does not implement/,
    );
    expect(() =>
      definePayableKind(probe({ review: { permission: "probe.settle", inReach } })),
    ).not.toThrow();
  });

  it("accepts the smallest kind, and hands back a frozen copy keyed as declared", () => {
    const declared = definePayableKind(probe());
    expect(declared).toMatchObject({ slot: PAYABLE_KINDS.id, key: "probe_record" });
    expect(Object.isFrozen(declared.implementation)).toBe(true);
  });
});

describe("payments.payable.kind — who declares which kind", () => {
  it("wallet_deposit is the payments module's, and is there without a shop", () => {
    expect(keysIn(compose("wallet", "payments"))).toEqual(["wallet_deposit"]);
  });

  it("order is the shop's: an instance without commerce has no such kind", () => {
    const withShop = compose("content", "commerce");
    expect(keysIn(withShop)).toEqual(["order", "wallet_deposit"]);
    runInComposition(withShop, () => {
      expect(payableKind("order")).toMatchObject({
        key: "order",
        review: { permission: "orders.create", listPermission: "orders.list" },
      });
    });
    runInComposition(compose("wallet", "payments"), () => {
      expect(payableKind("order")).toBeUndefined();
    });
  });

  it("a module outside src/ adds a kind by declaring it", () => {
    const composition = compose("wallet", "payments", payableInvoicesModule);
    expect(keysIn(composition)).toEqual([INVOICE_KIND, "wallet_deposit"]);
    runInComposition(composition, () => {
      // No desk of its own: `payments:review` settles it.
      expect(payableKind(INVOICE_KIND)?.review).toBeUndefined();
    });
  });

  it("refuses a kind from a module composed without payments", () => {
    const orphan = defineModule({
      id: "probe_payable",
      label: "Probe",
      description: "A kind with nobody to settle it.",
      contributes: { strategies: [definePayableKind(probe())] },
    });
    expect(() => compose(orphan)).toThrow(
      /implements "payments\.payable\.kind", which no unit composed here declares/,
    );
  });

  it("refuses two modules declaring one key", () => {
    const again = defineModule({
      id: "probe_twice",
      label: "Probe",
      description: "A second wallet_deposit.",
      dependsOn: ["payments"],
      contributes: { strategies: [definePayableKind(probe({ key: WALLET_DEPOSIT_KIND }))] },
    });
    expect(() => compose("wallet", "payments", again)).toThrow(/wallet_deposit/);
  });

  it("with nothing composed, the owner still answers for its own kind and for no other", () => {
    expect(payableKind(WALLET_DEPOSIT_KIND)?.key).toBe(WALLET_DEPOSIT_KIND);
    expect(payableKind("order")).toBeUndefined();
    expect(payableKind(null)).toBeUndefined();
  });
});
