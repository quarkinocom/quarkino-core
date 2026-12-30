import { describe, expect, it } from "vitest";
import { normalise } from "../services/auth/identifiers.js";
import { parseEmailList } from "../services/settings/notification-settings.js";
import { isEmailShaped } from "./email.js";

describe("isEmailShaped", () => {
  it("takes an address and refuses what is not one", () => {
    expect(["a@b.co", "first.last+tag@mail.example.com"].every(isEmailShaped)).toBe(true);
    expect(["", "a", "a@b", "a@@b.co", "a b@c.co", "@b.co"].some(isEmailShaped)).toBe(false);
    expect(isEmailShaped(`${"a".repeat(249)}@b.co`)).toBe(true);
    expect(isEmailShaped(`${"a".repeat(250)}@b.co`)).toBe(false);
  });

  it("🔴 two hundred thousand dots are answered at once, at both doors", () => {
    const hostile = `a@${".".repeat(200_000)}@`;
    const started = performance.now();
    expect(normalise("email", hostile)).toBeNull();
    expect(parseEmailList(hostile)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
