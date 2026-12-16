import { describe, expect, it } from "vitest";
import { deliveryJobIdFor } from "./notify.js";

/**
 * Regression cover for a bug that reached the client's staging environment:
 * `notify()` passed the delivery dedupe key straight to BullMQ as the job id.
 * That key is a colon-joined tuple and BullMQ rejects any custom id containing
 * `:` — the separator in its own Redis key namespace — so every enqueue threw
 * `Custom Id cannot contain :` and no notification was ever delivered.
 *
 * Two blind spots hid it here too. The queue module is mocked in 193 test
 * files, so BullMQ's own `validateOptions` never ran; and with the notification
 * registries unseeded — the state of a local database — `notify()` resolves no
 * routes and is a clean no-op, so the failing line was unreachable in
 * development.
 *
 * These tests therefore pin the invariant itself rather than the call, so they
 * hold regardless of how the queue is mocked. `notify-real-queue.test.ts` is
 * the companion that puts BullMQ's real validation back in the loop.
 */
describe("deliveryJobIdFor", () => {
  // The exact six-part shape `dedupeKeyFor` produces, locale included (M27 T27.11).
  const dedupeKey = "auth.otp_code:USER:EMAIL_SMTP:vip@example.com:en:0f4c1a2b";

  it("never emits BullMQ's reserved separator", () => {
    expect(deliveryJobIdFor(dedupeKey)).not.toContain(":");
  });

  it("is stable, so a replayed producer collapses onto one job", () => {
    expect(deliveryJobIdFor(dedupeKey)).toBe(deliveryJobIdFor(dedupeKey));
  });

  it("separates distinct dedupe keys", () => {
    const other = "auth.otp_code:USER:EMAIL_SMTP:someone-else@example.com:en:0f4c1a2b";
    expect(deliveryJobIdFor(dedupeKey)).not.toBe(deliveryJobIdFor(other));
  });

  it("separates two locales of one event to one recipient", () => {
    const fa = "auth.otp_code:USER:EMAIL_SMTP:vip@example.com:fa:0f4c1a2b";
    expect(deliveryJobIdFor(dedupeKey)).not.toBe(deliveryJobIdFor(fa));
  });

  it("produces a fixed-length hex digest whatever the key contains", () => {
    const awkward = `evt:AUDIENCE:CHANNEL:name+tag@example.com:en:${"x".repeat(500)}`;
    expect(deliveryJobIdFor(awkward)).toMatch(/^[0-9a-f]{64}$/);
  });
});
