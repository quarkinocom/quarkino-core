import { describe, expect, it } from "vitest";
import { ValidationError } from "../../utils/app-error.js";
import { WALLET_AMOUNT_MAX, assertWalletAmountFits, fitsWalletAmount } from "./amount-ceiling.js";

/** M81 T81.10: the largest amount a wallet's columns hold, and the refusal past it. */
describe("the wallet's amount ceiling", () => {
  it("is what a signed 32-bit column holds", () => {
    expect(WALLET_AMOUNT_MAX).toBe(2 ** 31 - 1);
  });

  it("holds the last amount that fits and not the one after it", () => {
    expect(fitsWalletAmount(WALLET_AMOUNT_MAX)).toBe(true);
    expect(fitsWalletAmount(WALLET_AMOUNT_MAX + 1)).toBe(false);
    expect(() => assertWalletAmountFits(WALLET_AMOUNT_MAX)).not.toThrow();
  });

  it("refuses one more with 422 wallet.amount_too_large, on the field it was sent in", () => {
    let thrown: unknown;
    try {
      assertWalletAmountFits(WALLET_AMOUNT_MAX + 1, "creditMinor");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationError);
    const refusal = thrown as ValidationError;
    expect(refusal.statusCode).toBe(422);
    expect(refusal.messageKey).toBe("wallet.amount_too_large");
    expect(refusal.fields).toEqual({ creditMinor: "wallet.amount_too_large" });
  });
});
