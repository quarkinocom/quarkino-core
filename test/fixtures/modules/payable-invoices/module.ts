import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "../../../../src/database/prisma.js";
import { defineModule } from "../../../../src/modules/define.js";
import { definePayableKind } from "../../../../src/modules/payments/public/index.js";
import { FIXTURE_PAYMENT_PROVIDERS } from "../../payments/providers.js";

/**
 * A module that is not a shop and has something to be paid for (M81 T81.8):
 * an invoice a person owes, declared payable.
 *
 * It is the whole of what a project's module writes to take a payment: a
 * payable kind for its record, contributed in `strategies`, and a dependency
 * on `payments`. It imports the payments module's public folder and nothing
 * else of a module's, and is composed as `["wallet", "payments", module]`,
 * with no `commerce`. Its storage is one table, written in SQL because a
 * fixture's model is not in the schema.
 */

export interface InvoiceRow {
  id: string;
  userId: string;
  amountMinor: number;
  currencyCode: string;
  status: "OPEN" | "PAID";
  expiresAt: Date | null;
  paidCount: number;
  closedCount: number;
  paidTransactionId: string | null;
  paidBy: string | null;
  paidLate: boolean | null;
  closeReason: string | null;
}

const COLUMNS = `"id", "user_id" AS "userId", "amount_minor" AS "amountMinor",
  "currency_code" AS "currencyCode", "status", "expires_at" AS "expiresAt",
  "paid_count" AS "paidCount", "closed_count" AS "closedCount",
  "paid_transaction_id" AS "paidTransactionId", "paid_by" AS "paidBy",
  "paid_late" AS "paidLate", "close_reason" AS "closeReason"`;

/** Create the table where it is missing: what `prisma migrate deploy` does in a project. */
export async function applyInvoiceMigration(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const sql = readFileSync(join(here, "storage.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  for (const statement of sql.split(";")) {
    if (statement.trim()) await prisma.$executeRawUnsafe(statement);
  }
}

export async function clearInvoices(): Promise<void> {
  await prisma.$executeRawUnsafe('DELETE FROM "fixture_invoices"');
}

export async function createInvoice(input: {
  userId: string;
  amountMinor: number;
  currencyCode?: string;
  expiresAt?: Date | null;
}): Promise<InvoiceRow> {
  const id = `inv_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  await prisma.$executeRaw`
    INSERT INTO "fixture_invoices" ("id", "user_id", "amount_minor", "currency_code", "expires_at")
    VALUES (${id}, ${input.userId}, ${input.amountMinor}, ${input.currencyCode ?? "EUR"},
            ${input.expiresAt ?? null})`;
  return (await findInvoice(id))!;
}

export async function findInvoice(id: string): Promise<InvoiceRow | null> {
  const rows = await prisma.$queryRawUnsafe<InvoiceRow[]>(
    `SELECT ${COLUMNS} FROM "fixture_invoices" WHERE "id" = $1`,
    id,
  );
  return rows[0] ?? null;
}

/** `PaymentTransaction.relatedType` of a payment for an invoice. */
export const INVOICE_KIND = "fixture_invoice";

/**
 * A fault a test arms: the kind writes its row and THEN throws, so a test can
 * see that the write went with the settlement's transaction. Null: no fault.
 */
export const invoiceFaults: { onConfirmed: Error | null; onClosed: Error | null } = {
  onConfirmed: null,
  onClosed: null,
};

export const invoicePayableKind = definePayableKind({
  key: INVOICE_KIND,
  label: "Invoice",

  // What is owed NOW, from the record: nothing once it is paid.
  async describe(id) {
    const invoice = await findInvoice(id);
    if (!invoice || invoice.status !== "OPEN") return null;
    return {
      amountMinor: invoice.amountMinor,
      currencyCode: invoice.currencyCode,
      userId: invoice.userId,
      organizationId: null,
      description: "Invoice",
      expiresAt: invoice.expiresAt,
    };
  },

  /** The fixture's invoices are the instance's. */
  organizationOf: () => Promise.resolve(null),

  async mayPay(id, actor) {
    const invoice = await findInvoice(id);
    return invoice !== null && actor.userId !== null && invoice.userId === actor.userId;
  },

  // In the settle's transaction: the module's own row and nothing else. The
  // count is not what makes it idempotent (the settlement calls it once per
  // attempt); it is how a test sees how often it was CALLED, so every call
  // counts, the one it refuses included.
  //
  // An invoice already paid by another payment takes no second one, and SAYS
  // so (review P2): the row is held while it is read, so two payments of one
  // invoice confirmed together are answered one after the other.
  async onConfirmed(tx, id, payment) {
    const [before] = await tx.$queryRaw<{ status: string }[]>`
      SELECT "status" FROM "fixture_invoices" WHERE "id" = ${id} FOR UPDATE`;
    if (before?.status === "PAID") {
      await tx.$executeRaw`
        UPDATE "fixture_invoices" SET "paid_count" = "paid_count" + 1 WHERE "id" = ${id}`;
      return { applied: false, reason: "The invoice was already paid by another payment." };
    }
    await tx.$executeRaw`
      UPDATE "fixture_invoices"
         SET "status" = 'PAID', "paid_count" = "paid_count" + 1,
             "paid_transaction_id" = ${payment.transactionId},
             "paid_by" = ${payment.confirmedBy.kind}, "paid_late" = ${payment.late}
       WHERE "id" = ${id}`;
    if (invoiceFaults.onConfirmed) throw invoiceFaults.onConfirmed;
  },

  // The invoice stays owed: a refused receipt is a reason to pay again.
  async onClosed(tx, id, outcome) {
    await tx.$executeRaw`
      UPDATE "fixture_invoices"
         SET "closed_count" = "closed_count" + 1,
             "close_reason" = ${outcome.reason ?? outcome.status}
       WHERE "id" = ${id}`;
    if (invoiceFaults.onClosed) throw invoiceFaults.onClosed;
  },

  returnUrl: (id, status) => Promise.resolve(`/invoices/${id}?result=${status}`),
});

export const payableInvoicesModule = defineModule({
  id: "payable_invoices",
  label: "Payable invoices",
  description: "An invoice a person owes, paid for through the payments module.",
  // It takes a payment and sells nothing through a basket: the shop is not here.
  dependsOn: ["payments"],
  contributes: {
    strategies: [invoicePayableKind],
    // The three fixture gateways, contributed as a module contributes one.
    paymentProviders: [...FIXTURE_PAYMENT_PROVIDERS],
  },
});
