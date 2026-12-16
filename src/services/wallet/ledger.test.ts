import { describe, expect, it } from "vitest";
import {
  activeHeldAmount,
  availableBalance,
  canSpend,
  settledBalance,
  signedAmount,
  type HoldLike,
  type LedgerEntryLike,
} from "./ledger.js";

/** M29 T29.17 — the pure ledger arithmetic. No money is created or lost here. */
describe("wallet ledger arithmetic", () => {
  it("settles credits minus debits, exactly", () => {
    const entries: LedgerEntryLike[] = [
      { direction: "CREDIT", amountMinor: 10000 },
      { direction: "DEBIT", amountMinor: 3000 },
      { direction: "CREDIT", amountMinor: 500 },
    ];
    expect(settledBalance(entries)).toBe(7500);
  });

  it("counts only ACTIVE holds against available", () => {
    const holds: HoldLike[] = [
      { status: "ACTIVE", amountMinor: 2000 },
      { status: "RELEASED", amountMinor: 5000 },
      { status: "SETTLED", amountMinor: 1000 },
      { status: "ACTIVE", amountMinor: 500 },
    ];
    expect(activeHeldAmount(holds)).toBe(2500);
  });

  it("available = settled − active holds", () => {
    const entries: LedgerEntryLike[] = [{ direction: "CREDIT", amountMinor: 10000 }];
    const holds: HoldLike[] = [{ status: "ACTIVE", amountMinor: 4000 }];
    expect(availableBalance(entries, holds)).toBe(6000);
  });

  it("permits a spend only within the available balance", () => {
    expect(canSpend(10000, 4000, 6000)).toBe(true);
    expect(canSpend(10000, 4000, 6001)).toBe(false);
    expect(canSpend(10000, 0, 0)).toBe(false); // zero is never a spend
    expect(canSpend(10000, 0, -5)).toBe(false);
  });

  it("signs an amount by its direction", () => {
    expect(signedAmount("CREDIT", 100)).toBe(100);
    expect(signedAmount("DEBIT", 100)).toBe(-100);
  });

  it("conserves across a random op sequence — a balance never appears from nowhere", () => {
    // Property: the settled balance always equals credits−debits, and never goes
    // below zero when every debit was guarded by canSpend at the time.
    let seed = 1234567;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let run = 0; run < 200; run += 1) {
      const entries: LedgerEntryLike[] = [];
      const holds: HoldLike[] = [];
      for (let step = 0; step < 40; step += 1) {
        const settled = settledBalance(entries);
        const held = activeHeldAmount(holds);
        const op = rand(4);
        if (op === 0) {
          entries.push({ direction: "CREDIT", amountMinor: 1 + rand(5000) });
        } else if (op === 1) {
          const amount = 1 + rand(3000);
          if (canSpend(settled, held, amount))
            entries.push({ direction: "DEBIT", amountMinor: amount });
        } else if (op === 2) {
          const amount = 1 + rand(3000);
          if (settled - held >= amount) holds.push({ status: "ACTIVE", amountMinor: amount });
        } else {
          const active = holds.find((h) => h.status === "ACTIVE");
          if (active) active.status = "RELEASED";
        }
        // Invariants after every step.
        expect(settledBalance(entries)).toBe(
          entries.reduce((s, e) => s + signedAmount(e.direction, e.amountMinor), 0),
        );
        expect(availableBalance(entries, holds)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
