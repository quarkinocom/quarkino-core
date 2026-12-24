import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * F-167 — a payment's tracking code is numbered by a database sequence.
 *
 * It was the count of the year's codes plus one: attempts started together took
 * the same number, and past five lost races the payment could not be started.
 * Here twenty are started together.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPaymentTransaction } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");

describe("payment tracking codes — F-167", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("🔴 F-167: twenty attempts started together all get a code of their own", async () => {
    const made = await Promise.all(
      Array.from({ length: 20 }, () =>
        createPaymentTransaction({
          organizationId: null,
          providerKey: "offline",
          amountMinor: 1000,
          currencyCode: "EUR",
        }),
      ),
    );

    const codes = made.map((row) => row.trackingCode);
    expect(
      new Set(codes).size,
      "two attempts started together took the same tracking code, or one of them was lost",
    ).toBe(20);
    for (const code of codes) expect(code).toMatch(/^PAY-\d{4}-\d{6}$/);
  });

  it("keeps the code a customer quotes: PAY-<year>-<six digits>", async () => {
    const row = await createPaymentTransaction({
      organizationId: null,
      providerKey: "offline",
      amountMinor: 1000,
      currencyCode: "EUR",
    });
    expect(row.trackingCode).toBe(`PAY-${new Date().getFullYear()}-${row.trackingCode!.slice(-6)}`);
  });

  it("the migration starts the sequence above every code already issued, whatever its year", async () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "prisma/migrations/20261222092000_payment_tracking_code_seq/migration.sql",
      ),
      "utf8",
    );
    const seed = sql.slice(sql.indexOf("SELECT setval("));
    for (const [i, code] of ["PAY-2025-000900", "PAY-2026-000123", "legacy-code"].entries()) {
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "offline",
          amountMinor: 1,
          currencyCode: "EUR",
          trackingCode: code,
          idempotencyKey: `seed-${i}`,
        },
      });
    }

    await prisma.$executeRawUnsafe(seed.replace(/;\s*$/, ""));

    const next = await createPaymentTransaction({
      organizationId: null,
      providerKey: "offline",
      amountMinor: 1000,
      currencyCode: "EUR",
    });
    expect(next.trackingCode).toMatch(/^PAY-\d{4}-000901$/);
  });
});
