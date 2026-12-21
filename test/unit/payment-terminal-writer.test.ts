import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One writer of a payment's terminal status (M81 T81.8, D81.6).
 *
 * `settle` in `payment-settlement.service.ts` is where a payment becomes
 * CONFIRMED, FAILED or CANCELLED: it compares the amount, writes the status
 * and tells the payable kind in one database transaction. A second writer
 * would be a way to a paid row that compared nothing and told nobody, which is
 * what a wallet top-up approved by an operator was before this task (the
 * status moved and the wallet was never credited).
 *
 * So this reads `src/` and holds three populations by their MEMBERS:
 *
 * 1. who calls the repository's terminal write;
 * 2. who writes a `PaymentTransaction` row at all outside its repository;
 * 3. who writes the table in SQL.
 *
 * It reads source text, so it sees a call spelled as a call. A write reached
 * through a computed member (`prisma[model].update`) is invisible to it; none
 * exists, and the repository layer's own lint keeps Prisma out of services.
 */

const ROOT = process.cwd();
const SRC = join(ROOT, "src");
const REPOSITORY = "src/repositories/payments/payment-transaction.repository.ts";
const SETTLEMENT = "src/services/payments/payment-settlement.service.ts";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: relative(ROOT, path),
  text: readFileSync(path, "utf8"),
}));
const filesMatching = (pattern: RegExp) =>
  FILES.filter(({ text }) => pattern.test(text))
    .map(({ path }) => path)
    .sort();

const TERMINAL_WRITE = /\bsettlePaymentTransaction(InTx)?\s*\(/;
const ROW_WRITE =
  /\bpaymentTransaction\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/;
const SQL_WRITE = /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+"?payment_transactions"?/i;

describe("a payment's terminal status has one writer", () => {
  it("the scan reads the tree: it finds the repository's own writes", () => {
    // A scan that matched nothing would hold every assertion below.
    expect(FILES.length).toBeGreaterThan(500);
    expect(filesMatching(ROW_WRITE)).toContain(REPOSITORY);
    expect(filesMatching(TERMINAL_WRITE)).toContain(REPOSITORY);
  });

  it("only the settlement calls the repository's terminal write", () => {
    expect(filesMatching(TERMINAL_WRITE)).toEqual([REPOSITORY, SETTLEMENT].sort());
  });

  it("the repository writes a terminal status in one function, and conditionally", () => {
    const repository = FILES.find(({ path }) => path === REPOSITORY)!.text;
    const terminal = repository.slice(
      repository.indexOf("export async function settlePaymentTransactionInTx"),
      repository.indexOf("export async function settlePaymentTransaction("),
    );
    // The write that moves the status is the conditional one: a row already
    // terminal is not moved, which is what makes a second confirmation a no-op.
    expect(terminal).toMatch(/updateMany\(\{\s*where: \{ id, status: \{ in: \[/);
    // And nothing else in the file names a terminal status in a write's data.
    const elsewhere = repository.replace(terminal, "");
    expect(elsewhere).not.toMatch(/data:\s*\{[^}]*status:\s*"(CONFIRMED|FAILED|CANCELLED)"/);
    expect(elsewhere).not.toMatch(/data:\s*\{[^}]*\bstatus\b(?!:\s*"(PENDING|CLAIMED)")[^}]*\}/);
  });

  it("nothing outside the repository writes a row, but the two sites recorded here", () => {
    expect(filesMatching(ROW_WRITE).filter((path) => path !== REPOSITORY)).toEqual([
      // The one exception, and decided as one (M81 T81.8): an operator
      // recording by hand money that already arrived for an order (cash, a
      // transfer seen on the statement). It is its own authority. The row is
      // BORN confirmed inside the order's own transaction, no attempt was ever
      // open, there is no gateway's word to compare with an amount, and the
      // right to do it is a capability of its own (`order_payments:manage`).
      // The comment at the write says the same; a third name here is a defect.
      "src/services/order/order-payment-record.service.ts",
      // The other direction of the same act (#9: F-101): the money a person
      // took, given back by a person. An OUT row, born confirmed under the
      // order's lock, by the same capability.
      "src/services/order/order-payment-return.service.ts",
    ]);
  });

  it("nothing writes the table in SQL", () => {
    expect(filesMatching(SQL_WRITE)).toEqual([]);
  });
});
