// A small ceiling so an ordinary limit can be reached in four requests rather
// than a hundred. Set before the app is imported, like the two suites that
// raise it for the opposite reason.
process.env.RATE_LIMIT_MAX = "3";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

/**
 * A blocked address and a merely-fast one get the SAME answer (#683).
 *
 * The abuse gate was designed so that a blocked address cannot tell it is
 * blocked: knowing which one you face tells you what to do about it. *Rate
 * limited* means wait and retry; *blocked* means change address. That property
 * was asserted in a comment in `abuse-gate.ts`, believed, and checked by
 * nothing — and it was false from the day the gate shipped. The abuse gate
 * answered `RATE_LIMITED` while every ordinary limit answered `BAD_REQUEST`,
 * because `@fastify/rate-limit` throws a 429 and the error handler's catch-all
 * `statusCode < 500` branch relabels it.
 *
 * One field, one request, and the attacker knows.
 *
 * The test that survived alongside the defect asserted only that the abuse
 * gate returns `RATE_LIMITED` — true, and no evidence at all about the
 * property, because it never looked at the other response. **The comparison is
 * the control.** Anything less passes against the bug.
 *
 * ## What indistinguishability means here, exactly
 *
 * It has a floor that no change to a response can reach: a blocked address is
 * refused on **every** request regardless of rate, so waiting out the window
 * and trying again reveals the difference. That is a timing oracle and it is
 * inherent to blocking at all.
 *
 * What is closed here is the class that is **instant and free** — read one
 * field of one response and know immediately. Those are worth closing because
 * they cost the attacker nothing. The timing one costs them a window.
 *
 * So the claim this file supports is precisely: *a blocked address cannot tell
 * from a single response.* Not more.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const gate = await import("../../src/plugins/abuse-gate.js");

/** Two addresses, so neither case can be contaminated by the other's counter. */
const BLOCKED = "203.0.113.7";
const HASTY = "203.0.113.8";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  gate.resetBlockSnapshotForTests();
  vi.clearAllMocks();
});

/**
 * Everything about a response an attacker can read, with the parts that differ
 * between any two responses removed.
 *
 * `date` is a clock and `content-length` follows the body, which is compared
 * directly — leaving them in would make every comparison fail for reasons that
 * are not the property under test.
 */
const VOLATILE = new Set(["date", "content-length", "connection", "keep-alive"]);

function shape(res: LightMyRequestResponse) {
  const headers: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (VOLATILE.has(name.toLowerCase())) continue;
    headers[name.toLowerCase()] = value;
  }
  return { status: res.statusCode, body: res.json() as unknown, headers };
}

/** Exceed the ordinary limit from an address nobody has blocked. */
async function ordinaryLimit(): Promise<LightMyRequestResponse> {
  let last: LightMyRequestResponse | undefined;
  for (let i = 0; i < 8; i += 1) {
    last = await app.inject({ method: "GET", url: "/health", remoteAddress: HASTY });
    if (last.statusCode === 429) return last;
  }
  throw new Error(`the ordinary limit never triggered — last status ${last?.statusCode}`);
}

/**
 * Get refused by the abuse gate, from an address that is blocked.
 *
 * Created through the admin endpoint rather than by inserting a row: the
 * address is stored as an HMAC keyed with the instance secret, so a row
 * written by hand would never match the incoming request and this helper would
 * silently return a 200 — a fixture that proves nothing while looking correct.
 */
async function blocked(): Promise<LightMyRequestResponse> {
  const admin = await asAdmin(app);
  const created = await app.inject({
    method: "POST",
    url: "/admin/security/ip-blocks",
    headers: { cookie: admin.cookie },
    payload: {
      address: BLOCKED,
      reason: "credential stuffing from a datacentre range",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
  });
  if (created.statusCode >= 300) {
    throw new Error(`could not create the block: ${created.statusCode} ${created.body}`);
  }
  gate.resetBlockSnapshotForTests();
  const res = await app.inject({ method: "GET", url: "/health", remoteAddress: BLOCKED });
  if (res.statusCode !== 429) {
    throw new Error(`the block did not take effect — status ${res.statusCode}`);
  }
  return res;
}

describe("a blocked address and a fast one are told apart by nothing (#683)", () => {
  it("🔒 AC2 — the two responses are identical, field by field", async () => {
    const limited = shape(await ordinaryLimit());
    const refused = shape(await blocked());

    // ONE comparison over the whole response. A sabotage that changes any
    // single field fails here naming that field, which is the requirement —
    // asserting "both are 429" is what let the defect live.
    expect(refused).toEqual(limited);
    // Stated separately so the comparison above cannot pass by both being
    // something unexpected.
    expect(limited.status).toBe(429);
    expect((limited.body as { error: { code: string } }).error.code).toBe("RATE_LIMITED");
  });

  it("🔒 AC1/AC3 — carries Retry-After and NOT the x-ratelimit family", async () => {
    // `retry-after` stays on both: it is the actionable signal and every HTTP
    // client understands it. The `x-ratelimit-*` family is dropped from the 429
    // specifically, because `x-ratelimit-limit` is a per-ROUTE number and the
    // abuse gate runs before routing — so it could never match on a route with
    // a bespoke limit, and the number itself would be the oracle one field over.
    // Pacing information stays where it is actually useful: the SUCCESSFUL
    // responses, which tell a client how much room is left BEFORE it runs out.
    for (const res of [await ordinaryLimit(), await blocked()]) {
      expect(res.headers["retry-after"]).toBeDefined();
      expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
      expect(res.headers["x-ratelimit-remaining"]).toBeUndefined();
      expect(res.headers["x-ratelimit-reset"]).toBeUndefined();
    }
  });

  it("a successful response still carries the pacing headers", async () => {
    // The other half of the trade, asserted so nobody "tidies" the headers off
    // both paths: a well-behaved client must still be able to pace itself.
    const ok = await app.inject({ method: "GET", url: "/health", remoteAddress: "203.0.113.9" });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["x-ratelimit-limit"]).toBeDefined();
    expect(ok.headers["x-ratelimit-remaining"]).toBeDefined();
  });

  it("AC4 — a 4xx that is genuinely a bad request is not relabelled a 429", async () => {
    // The change must not relabel every 4xx. Only the 429 was leaving the
    // catch-all wearing the wrong name; everything else that lands there must
    // still be answered on its own terms.
    //
    // Two cases, both raised by Fastify itself, so they carry a `statusCode`
    // and no code of their own and reach exactly the branch the 429 used to.
    // Neither is a guess: a 404 was tried first and does NOT test this — the
    // app raises those as a `NotFoundError` with its own code — and a
    // `text/plain` body is parsed and then fails schema validation, which is
    // the branch above. Both were run before being asserted.
    //
    // 🔴 This asserted `BAD_REQUEST` for BOTH until W7.7 (#1038). That was the
    // catch-all's defect, pinned by the test written to protect it: a code is
    // the name of a status, and `BAD_REQUEST` on a 415 is a response that
    // contradicts itself — a client switching on `error.code` and one switching
    // on the status read it two ways. The code each one carries now names the
    // status it arrived on, from one table shared with the framework path. The
    // property this scenario exists for is untouched, and is the `expected`
    // field below: neither is a 429, and neither wears the limiter's code.
    const cases: {
      name: string;
      headers: Record<string, string>;
      payload: string;
      status: number;
      code: string;
    }[] = [
      {
        name: "an unsupported media type",
        headers: { "content-type": "application/xml" },
        payload: "<a/>",
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
      },
      {
        name: "a malformed JSON body",
        headers: { "content-type": "application/json" },
        payload: "{",
        status: 400,
        code: "BAD_REQUEST",
      },
    ];
    for (const [i, probe] of cases.entries()) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        // A fresh address per case: the limiter runs at `onRequest`, before any
        // body parsing, so a shared address would eventually answer 429 and this
        // test would assert the very thing it is meant to exclude.
        remoteAddress: `198.51.100.${i + 1}`,
        headers: probe.headers,
        payload: probe.payload,
      });
      expect(res.statusCode, probe.name).toBe(probe.status);
      const code = (res.json() as { error: { code: string } }).error.code;
      expect(code, probe.name).toBe(probe.code);
      // The scenario's actual subject, stated rather than implied by the two
      // lines above: a bad request is not dressed as a rate limit.
      expect(res.statusCode, probe.name).not.toBe(429);
      expect(code, probe.name).not.toBe("RATE_LIMITED");
    }
  });

  it("AC5 — the hand-thrown RateLimitedError produces the same body as the plugin", async () => {
    // Two code paths for one condition is how the shapes drift apart again.
    const { RateLimitedError } = await import("../../src/utils/app-error.js");
    const thrown = new RateLimitedError({ message: "unused" });
    expect(thrown.statusCode).toBe(429);
    const limited = shape(await ordinaryLimit());
    expect(thrown.code).toBe((limited.body as { error: { code: string } }).error.code);
  });
});
