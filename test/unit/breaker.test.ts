import { describe, expect, it } from "vitest";
import { breakerAllowsAttempt, breakerOnFailure, breakerStatus } from "../../src/lib/breaker.js";

/**
 * The shared circuit-breaker state machine (M41 T41.2c, extracted for M61
 * T61.3). Pure decisions — the two domains that persist them are covered by
 * their own integration tests; this file pins the arithmetic both rely on.
 */
describe("the shared breaker state machine", () => {
  const now = new Date("2026-09-04T12:00:00Z");
  const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);

  it("names the three states honestly: closed, open, probing", () => {
    expect(breakerStatus(null, now)).toBe("closed");
    expect(breakerStatus(later(60), now)).toBe("open");
    // Past the cooldown nobody has yet PROVED the provider is back — that is
    // "probing", not "closed"; only a success clears the cooldown mark.
    expect(breakerStatus(later(-1), now)).toBe("probing");
  });

  it("allows attempts except while open — the past-cooldown call IS the probe", () => {
    expect(breakerAllowsAttempt(null, now)).toBe(true);
    expect(breakerAllowsAttempt(later(60), now)).toBe(false);
    expect(breakerAllowsAttempt(later(-1), now)).toBe(true);
    expect(breakerAllowsAttempt(now, now)).toBe(true);
  });

  it("counts only outage-classified failures toward opening", () => {
    const afterOutage = breakerOnFailure({
      current: { consecutiveOutages: 2, cooldownUntil: null },
      isOutage: true,
      threshold: 5,
      cooldownSeconds: 300,
      now,
    });
    expect(afterOutage.consecutiveOutages).toBe(3);
    expect(afterOutage.opened).toBe(false);

    // A non-outage failure RESETS the streak — a batch of bad requests must
    // not take a healthy provider out of rotation.
    const afterRefusal = breakerOnFailure({
      current: { consecutiveOutages: 4, cooldownUntil: null },
      isOutage: false,
      threshold: 5,
      cooldownSeconds: 300,
      now,
    });
    expect(afterRefusal.consecutiveOutages).toBe(0);
    expect(afterRefusal.opened).toBe(false);
  });

  it("opens exactly on the threshold, with the cooldown stamped from now", () => {
    const decision = breakerOnFailure({
      current: { consecutiveOutages: 4, cooldownUntil: null },
      isOutage: true,
      threshold: 5,
      cooldownSeconds: 300,
      now,
    });
    expect(decision.consecutiveOutages).toBe(5);
    expect(decision.opened).toBe(true);
    expect(decision.openedAt).toEqual(now);
    expect(decision.cooldownUntil).toEqual(later(300));
  });

  it("reports the TRANSITION only — an already-open breaker does not re-open", () => {
    // The alert hangs off `opened`, so a failure while already open must not
    // read as a second opening (one alert per outage, not one per call).
    const decision = breakerOnFailure({
      current: { consecutiveOutages: 6, cooldownUntil: later(200) },
      isOutage: true,
      threshold: 5,
      cooldownSeconds: 300,
      now,
    });
    expect(decision.consecutiveOutages).toBe(7);
    expect(decision.opened).toBe(false);
  });

  it("re-opens on a failed probe: past the cooldown the breaker is no longer 'open'", () => {
    // The probe failing is a fresh outage past the threshold with the old
    // cooldown lapsed — so it opens again, with a fresh cooldown.
    const decision = breakerOnFailure({
      current: { consecutiveOutages: 6, cooldownUntil: later(-10) },
      isOutage: true,
      threshold: 5,
      cooldownSeconds: 300,
      now,
    });
    expect(decision.opened).toBe(true);
    expect(decision.cooldownUntil).toEqual(later(300));
  });

  it("starts from nothing: a first-ever failure on a subject with no row", () => {
    const decision = breakerOnFailure({
      current: null,
      isOutage: true,
      threshold: 1,
      cooldownSeconds: 60,
      now,
    });
    expect(decision.consecutiveOutages).toBe(1);
    // Threshold 1 means the very first outage opens it.
    expect(decision.opened).toBe(true);
  });
});
