import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * What `wallet__ledger_contract_expand` writes into the rows 1.0 left (M80
 * T80.3 AC12). The test database is built from the migrations, so its columns
 * are already there and empty tables were all the fill ever saw; here the rows
 * of a released instance are put back as that release wrote them, and the
 * migration's own fill statements are run over them.
 */

const MIGRATION = "prisma/migrations/20261010191200_wallet__ledger_contract_expand/migration.sql";

const LAST_ENTRY = "prisma/migrations/20261010194306_wallet__ledger_last_entry/migration.sql";
const ENTRY_CODE = "prisma/migrations/20261010202224_wallet__ledger_entry_code/migration.sql";

/** The statements after the last `ALTER TABLE`: the fill, in the file's order. */
function fillStatements(migration = MIGRATION): string[] {
  const sql = readFileSync(migration, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const statements = sql
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  const lastAlter = statements.map((s) => s.startsWith("ALTER TABLE")).lastIndexOf(true);
  return statements.slice(lastAlter + 1);
}

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, second));

describe("the fill of wallet__ledger_contract_expand", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  it("is the file's updates and nothing that changes a table's shape", () => {
    const statements = fillStatements();
    expect(statements.filter((s) => s.startsWith("UPDATE"))).toHaveLength(4);
    expect(statements.every((s) => s.startsWith("UPDATE") || s.startsWith("ANALYZE"))).toBe(true);
  });

  it("gives every entry its kind, its reference and the balance it left (AC12)", async () => {
    const user = await prisma.user.create({ data: { email: "ledger@example.test" } });
    const wallet = (code: string) =>
      prisma.wallet.create({
        data: { ownerUserId: user.id, code, title: code, currencyCode: "EUR" },
      });
    const first = await wallet("first");
    const second = await wallet("second");

    // As 1.0 wrote them: the enum, the id of what the entry is about, no more.
    const rows = [
      {
        id: "e1",
        walletId: first.id,
        direction: "CREDIT",
        amountMinor: 1_000,
        kind: "DEPOSIT",
        createdAt: at(1),
        depositId: "dep-1",
      },
      {
        id: "e2",
        walletId: first.id,
        direction: "DEBIT",
        amountMinor: 300,
        kind: "ORDER_PAYMENT",
        createdAt: at(2),
        orderId: "ord-1",
      },
      // Two entries of one instant: the id decides which came first.
      {
        id: "e4",
        walletId: first.id,
        direction: "DEBIT",
        amountMinor: 50,
        kind: "TRANSFER",
        createdAt: at(3),
        transferId: "tr-1",
      },
      {
        id: "e3",
        walletId: first.id,
        direction: "CREDIT",
        amountMinor: 20,
        kind: "CASHBACK",
        createdAt: at(3),
        orderId: "ord-1",
      },
      {
        id: "e5",
        walletId: second.id,
        direction: "CREDIT",
        amountMinor: 50,
        kind: "TRANSFER",
        createdAt: at(3),
        transferId: "tr-1",
      },
      {
        id: "e6",
        walletId: second.id,
        direction: "CREDIT",
        amountMinor: 7,
        kind: "ADMIN_ADJUST",
        createdAt: at(4),
      },
    ] as const;
    for (const row of rows) await prisma.walletLedgerEntry.create({ data: { ...row } });
    await prisma.walletHold.create({
      data: { id: "h1", walletId: first.id, amountMinor: 10, orderId: "ord-2" },
    });
    await prisma.walletHold.create({ data: { id: "h2", walletId: first.id, amountMinor: 5 } });

    for (const statement of fillStatements()) await prisma.$executeRawUnsafe(statement);

    const filled = await prisma.walletLedgerEntry.findMany({ orderBy: { id: "asc" } });
    expect(
      filled.map((e) => [e.id, e.kindKey, e.referenceType, e.referenceId, e.balanceAfterMinor]),
    ).toEqual([
      ["e1", "DEPOSIT", "wallet_deposit", "dep-1", 1_000],
      ["e2", "ORDER_PAYMENT", "order", "ord-1", 700],
      ["e3", "CASHBACK", "order", "ord-1", 720],
      ["e4", "TRANSFER", "wallet_transfer", "tr-1", 670],
      ["e5", "TRANSFER", "wallet_transfer", "tr-1", 50],
      ["e6", "ADMIN_ADJUST", null, null, 57],
    ]);
    // And the entry that left each wallet's balance: its last, by the same order.
    for (const statement of fillStatements(LAST_ENTRY)) await prisma.$executeRawUnsafe(statement);
    const pointers = await prisma.wallet.findMany({ orderBy: { code: "asc" } });
    expect(pointers.map((w) => [w.code, w.lastEntryId])).toEqual([
      ["first", "e4"],
      ["second", "e6"],
    ]);

    // And a number each, in the order they were written, the next entry's after them.
    await prisma.walletLedgerEntry.updateMany({ data: { code: null } });
    const numbering = readFileSync(ENTRY_CODE, "utf8");
    const from = numbering.indexOf("UPDATE ");
    const to = numbering.indexOf("ALTER TABLE", from);
    for (const statement of numbering.slice(from, to).split(";")) {
      const sql = statement
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim();
      if (sql !== "") await prisma.$queryRawUnsafe(sql);
    }
    const numbered = await prisma.walletLedgerEntry.findMany({ orderBy: { code: "asc" } });
    expect(numbered.map((e) => [e.code, e.id])).toEqual([
      [1, "e1"],
      [2, "e2"],
      [3, "e3"],
      [4, "e4"],
      [5, "e5"],
      [6, "e6"],
    ]);
    const next = await prisma.walletLedgerEntry.create({
      data: { walletId: first.id, direction: "CREDIT", amountMinor: 1, kindKey: "ADMIN_ADJUST" },
    });
    expect(next.code).toBe(7);

    const holds = await prisma.walletHold.findMany({ orderBy: { id: "asc" } });
    expect(holds.map((h) => [h.id, h.referenceType, h.referenceId])).toEqual([
      ["h1", "order", "ord-2"],
      ["h2", null, null],
    ]);
  });

  it("leaves a row the new release wrote as it wrote it", async () => {
    const user = await prisma.user.create({ data: { email: "ledger@example.test" } });
    const wallet = await prisma.wallet.create({
      data: { ownerUserId: user.id, code: "main", title: "Main", currencyCode: "EUR" },
    });
    await prisma.walletLedgerEntry.create({
      data: {
        id: "n1",
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: 40,
        kindKey: "PROBE_GRANT",
        referenceType: "probe_grant",
        referenceId: "g-1",
        orderId: "ord-9",
        balanceAfterMinor: 40,
      },
    });
    for (const statement of fillStatements()) await prisma.$executeRawUnsafe(statement);
    expect(await prisma.walletLedgerEntry.findUniqueOrThrow({ where: { id: "n1" } })).toMatchObject(
      {
        kind: null,
        kindKey: "PROBE_GRANT",
        referenceType: "probe_grant",
        referenceId: "g-1",
        balanceAfterMinor: 40,
      },
    );
  });
});
