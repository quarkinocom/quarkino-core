import { describe, expect, it } from "vitest";
import {
  addressInCidr,
  hashAddress,
  isValidCidr,
  normaliseAddress,
  parseCidr,
} from "../../src/services/security/ip-address.js";
import {
  assertSensitiveActionsSoundForTests,
  blockMinutesFor,
  CROSS_ACTION_THRESHOLD,
  FAILURE_DECAY_MINUTES,
  isSensitiveAction,
  SENSITIVE_ACTIONS,
  sensitiveActionPolicy,
  type SensitiveActionPolicy,
} from "../../src/services/security/sensitive-actions.js";

/**
 * The policies, and the address arithmetic under them (M47 T47.3a).
 *
 * The range boundaries get their own block because that is where an off-by-one
 * lives, and an off-by-one here is a block that misses the first or last
 * address of every range it is ever given — which nobody notices, because the
 * block appears to be working.
 */

const policy = (over: Partial<SensitiveActionPolicy> = {}): SensitiveActionPolicy => ({
  key: "test.action",
  label: "Test",
  labelKey: "ip_block.sensitive_action.test.action",
  threshold: 5,
  windowMinutes: 60,
  escalation: { minutes: [15, 60] },
  failClosedOnStoreOutage: false,
  ...over,
});

describe("the sensitive-action registry (M47 T47.3a)", () => {
  // ---------------------------------------------------------------------------
  // AC1 — an action cannot be sensitive without a policy, and a malformed one
  // stops the process starting rather than reaching a request.
  // ---------------------------------------------------------------------------

  it("declares every action the milestone named, each with a full policy (AC1)", () => {
    for (const key of [
      "auth.sign_in",
      "auth.otp_request",
      "auth.otp_verify",
      "auth.password_reset",
      "commerce.payment_attempt",
      "media.public_upload",
      "engagement.form_submission",
    ]) {
      const found = sensitiveActionPolicy(key);
      expect(found, `${key} must be declared`).toBeDefined();
      expect(found!.threshold).toBeGreaterThan(0);
      expect(found!.windowMinutes).toBeGreaterThan(0);
      expect(found!.escalation.minutes.length).toBeGreaterThan(0);
    }
    expect(isSensitiveAction("not.an.action")).toBe(false);
  });

  it("refuses a policy with no threshold, window or escalation (AC1)", () => {
    // Each of these would be an action that LOOKS guarded on the page listing
    // it and is guarded by nothing.
    expect(() => assertSensitiveActionsSoundForTests([policy({ threshold: 0 })])).toThrow(
      /positive whole threshold/,
    );
    expect(() => assertSensitiveActionsSoundForTests([policy({ windowMinutes: 0 })])).toThrow(
      /positive whole windowMinutes/,
    );
    expect(() =>
      assertSensitiveActionsSoundForTests([policy({ escalation: { minutes: [] } })]),
    ).toThrow(/at least one escalation step/);
    expect(() => assertSensitiveActionsSoundForTests([policy({ label: "  " })])).toThrow(/label/);
    expect(() => assertSensitiveActionsSoundForTests([policy({ key: "NotDotted" })])).toThrow(
      /dotted snake_case/,
    );
    expect(() => assertSensitiveActionsSoundForTests([policy({ key: "*" })])).toThrow(/reserved/);
  });

  it("refuses a duplicate action, which would silently merge two policies (AC1)", () => {
    expect(() => assertSensitiveActionsSoundForTests([policy(), policy()])).toThrow(/Duplicate/);
  });

  it("refuses an escalation that goes DOWN, which would reward persistence", () => {
    expect(() =>
      assertSensitiveActionsSoundForTests([policy({ escalation: { minutes: [60, 15] } })]),
    ).toThrow(/decreases/);
  });

  it("refuses a window longer than the decay period", () => {
    // Its oldest failures would be discarded before the window closed, so the
    // threshold could never be reached and the policy would be decorative.
    expect(() =>
      assertSensitiveActionsSoundForTests([policy({ windowMinutes: FAILURE_DECAY_MINUTES + 1 })]),
    ).toThrow(/longer than the decay period/);
  });

  it("keeps every real policy sound, which is what boot asserts", () => {
    expect(() => assertSensitiveActionsSoundForTests(SENSITIVE_ACTIONS)).not.toThrow();
  });

  // ---------------------------------------------------------------------------
  // AC3 — the duration escalates.
  // ---------------------------------------------------------------------------

  it("escalates the block duration per the documented schedule (AC3)", () => {
    const signIn = sensitiveActionPolicy("auth.sign_in")!;
    const steps = signIn.escalation.minutes;
    expect(blockMinutesFor(signIn, 1)).toBe(steps[0]);
    expect(blockMinutesFor(signIn, 2)).toBe(steps[1]);
    expect(blockMinutesFor(signIn, steps.length)).toBe(steps[steps.length - 1]);
    // Beyond the schedule the last step REPEATS rather than growing without
    // bound: an automatic control should not be able to impose a month on an
    // address it may have identified wrongly.
    expect(blockMinutesFor(signIn, steps.length + 50)).toBe(steps[steps.length - 1]);
    // And a nonsense offence number does not produce a nonsense duration.
    expect(blockMinutesFor(signIn, 0)).toBe(steps[0]);
    expect(blockMinutesFor(signIn, -3)).toBe(steps[0]);
  });

  it("keeps authentication-adjacent actions fail-CLOSED (D47.2)", () => {
    // The one exception to the bounded-local-counter fallback: a local counter
    // on a credential endpoint is a limit an attacker multiplies by the
    // instance count, and that multiplication is the whole attack.
    for (const key of [
      "auth.sign_in",
      "auth.otp_request",
      "auth.otp_verify",
      "auth.password_reset",
    ]) {
      expect(sensitiveActionPolicy(key)!.failClosedOnStoreOutage, key).toBe(true);
    }
    // And payment is NOT, deliberately: a Redis outage must not stop people
    // paying, and checkout is not a credential endpoint.
    expect(sensitiveActionPolicy("commerce.payment_attempt")!.failClosedOnStoreOutage).toBe(false);
  });

  it("sets the cross-action threshold in the only band that works", () => {
    const thresholds = SENSITIVE_ACTIONS.map((p) => p.threshold);
    // Above the largest single threshold, or it would fire before any
    // individual one and make them decorative…
    expect(CROSS_ACTION_THRESHOLD).toBeGreaterThan(Math.max(...thresholds));
    // …and below their sum, or an attacker staying just under every one of them
    // would still never trip it, which is the gap the aggregate exists to close.
    expect(CROSS_ACTION_THRESHOLD).toBeLessThan(thresholds.reduce((a, b) => a + b, 0));
  });
});

describe("address hashing and ranges (M47 T47.3a)", () => {
  const SECRET = "instance-secret";

  it("hashes with the instance key, so the digest is useless elsewhere (AC5)", () => {
    const hash = hashAddress("203.0.113.9", SECRET);
    expect(hash).toHaveLength(64);
    // A bare SHA of an IPv4 address is reversed by enumerating the space in
    // seconds. Keyed, it is not.
    expect(hashAddress("203.0.113.9", "another-secret")).not.toBe(hash);
    expect(hashAddress("203.0.113.9", SECRET)).toBe(hash);
    expect(hashAddress("203.0.113.10", SECRET)).not.toBe(hash);
  });

  it("hashes the IPv4-mapped form to the same value as the plain one", () => {
    // A dual-stack listener reports `::ffff:203.0.113.4` for an IPv4 client.
    // Without normalising, the same client blocked over IPv4 walks straight
    // past the block over the mapped form.
    expect(hashAddress("::ffff:203.0.113.4", SECRET)).toBe(hashAddress("203.0.113.4", SECRET));
    expect(normaliseAddress("::FFFF:203.0.113.4")).toBe("203.0.113.4");
  });

  // ---------------------------------------------------------------------------
  // AC6 — ranges match correctly, INCLUDING at their boundaries.
  // ---------------------------------------------------------------------------

  it("matches an IPv4 range at both boundaries and outside it (AC6)", () => {
    expect(addressInCidr("203.0.113.0", "203.0.113.0/24")).toBe(true); // first
    expect(addressInCidr("203.0.113.255", "203.0.113.0/24")).toBe(true); // last
    expect(addressInCidr("203.0.113.128", "203.0.113.0/24")).toBe(true); // middle
    expect(addressInCidr("203.0.112.255", "203.0.113.0/24")).toBe(false); // one below
    expect(addressInCidr("203.0.114.0", "203.0.113.0/24")).toBe(false); // one above
  });

  it("handles /32 and /0 without special-casing them", () => {
    expect(addressInCidr("203.0.113.9", "203.0.113.9/32")).toBe(true);
    expect(addressInCidr("203.0.113.10", "203.0.113.9/32")).toBe(false);
    // /0 is everything, which is a decision an operator can make and the
    // arithmetic must not fall over on.
    expect(addressInCidr("8.8.8.8", "0.0.0.0/0")).toBe(true);
  });

  it("normalises a range given by a host address inside it", () => {
    // An operator types the address they saw in a log. They mean the range.
    expect(addressInCidr("203.0.113.1", "203.0.113.9/24")).toBe(true);
    expect(parseCidr("203.0.113.9/24")!.network).toBe(parseCidr("203.0.113.0/24")!.network);
  });

  it("matches an IPv6 range, shorthand included (AC6)", () => {
    expect(addressInCidr("2001:db8::1", "2001:db8::/32")).toBe(true);
    expect(addressInCidr("2001:db8:ffff:ffff:ffff:ffff:ffff:ffff", "2001:db8::/32")).toBe(true);
    expect(addressInCidr("2001:db9::1", "2001:db8::/32")).toBe(false);
  });

  it("never matches an address against a range of the other family", () => {
    // Comparing them as integers would produce confident nonsense.
    expect(addressInCidr("203.0.113.9", "2001:db8::/32")).toBe(false);
    expect(addressInCidr("2001:db8::1", "203.0.113.0/24")).toBe(false);
  });

  it("refuses a malformed range rather than matching nothing quietly", () => {
    // A malformed CIDR that silently matched nothing would be a block an
    // operator believes is in place — worse than a refusal, because nobody goes
    // looking for it.
    for (const bad of [
      "203.0.113.0",
      "203.0.113.0/",
      "203.0.113.0/33",
      "203.0.113.0/-1",
      "999.0.113.0/24",
      "not-an-address/24",
      "2001:db8::/129",
      "",
    ]) {
      expect(isValidCidr(bad), bad).toBe(false);
      expect(addressInCidr("203.0.113.9", bad), bad).toBe(false);
    }
  });
});
