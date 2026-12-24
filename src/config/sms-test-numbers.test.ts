import { afterEach, describe, expect, it } from "vitest";
import {
  assertSmsTestNumbersAllowed,
  parseSmsTestNumbers,
  smsTestCodeFor,
} from "./sms-test-numbers.js";

describe("SMS_TEST_NUMBERS", () => {
  const before = { list: process.env.SMS_TEST_NUMBERS, env: process.env.NODE_ENV };
  afterEach(() => {
    process.env.SMS_TEST_NUMBERS = before.list;
    process.env.NODE_ENV = before.env;
    if (before.list === undefined) delete process.env.SMS_TEST_NUMBERS;
  });

  it("reads number=code pairs, exact E.164, and nothing when unset", () => {
    expect(parseSmsTestNumbers(undefined).size).toBe(0);
    expect(parseSmsTestNumbers(" ").size).toBe(0);
    const list = parseSmsTestNumbers("+15550100001=123456, +15550100002=0042");
    expect([...list]).toEqual([
      ["+15550100001", "123456"],
      ["+15550100002", "0042"],
    ]);
  });

  it.each([
    "15550100001=123456",
    "+15550100001",
    "+15550100001=12",
    "+1555=123456",
    "+15550100001=12a456",
  ])("refuses %s, naming the pair but not its code", (raw) => {
    expect(() => parseSmsTestNumbers(raw)).toThrow(/SMS_TEST_NUMBERS/);
    try {
      parseSmsTestNumbers(raw);
    } catch (err) {
      expect(String(err)).not.toMatch(/123456/);
    }
  });

  it("🔴 refuses to start a production process that carries the list", () => {
    expect(() =>
      assertSmsTestNumbersAllowed({
        NODE_ENV: "production",
        SMS_TEST_NUMBERS: "+15550100001=123456",
      }),
    ).toThrow(/production/);
    expect(() => assertSmsTestNumbersAllowed({ NODE_ENV: "production" })).not.toThrow();
    expect(() =>
      assertSmsTestNumbersAllowed({
        NODE_ENV: "development",
        SMS_TEST_NUMBERS: "+15550100001=123456",
      }),
    ).not.toThrow();
  });

  it("gives a code only for a listed number, and never in production", () => {
    process.env.SMS_TEST_NUMBERS = "+15550100001=123456";
    expect(smsTestCodeFor("+15550100001")).toBe("123456");
    expect(smsTestCodeFor("+15550100002")).toBeNull();
    expect(smsTestCodeFor("+1555010000")).toBeNull();
    process.env.NODE_ENV = "production";
    expect(smsTestCodeFor("+15550100001")).toBeNull();
  });
});
