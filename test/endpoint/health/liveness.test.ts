import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { withoutComments as stripComments } from "../../endpoint/_meta/org-scope-predicates.js";

/**
 * Endpoint QA — GET / and GET /health (M30 T30.8, tier 0).
 * Scenarios: docs/endpoints/scenarios/health/GET_root.md · GET_health.md
 *
 * Two endpoints with no input, no auth and no state, which makes most of the
 * scenario contract inapplicable and the remaining question sharp: a liveness
 * banner is the FIRST thing an operator, a scanner and an attacker all see, so
 * what it says about the instance is the whole of its risk. `/` in particular
 * exists because the bare 404 read like the service was down — it is a courtesy,
 * and a courtesy that names an internal is a disclosure.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");

// One app for both describes: they read the same process and neither writes, so
// a second boot would cost seconds and prove nothing.
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

describe("GET / — the liveness banner (T30.8)", () => {
  it("S1 200 — / answers a guest with a banner, not a 404", async () => {
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: expect.any(String), status: "ok" });
  });

  it("🔒 S4 — the banner leaks no version, stack, hostname or env value", async () => {
    // A liveness banner is the cheapest reconnaissance there is: unauthenticated,
    // always answered. A framework version in it turns a published CVE into a
    // targeted attempt.
    const res = await app.inject({ method: "GET", url: "/" });
    const body = res.body.toLowerCase();
    for (const forbidden of [
      "fastify",
      "node_modules",
      "postgres",
      "redis",
      "password",
      "secret",
    ]) {
      expect(body, `/ leaked "${forbidden}"`).not.toContain(forbidden);
    }
    expect(res.body).not.toMatch(/\d+\.\d+\.\d+/);
  });
});

describe("GET /health — the liveness check (T30.8)", () => {
  it("S2 200 — answers with a timestamp that is a real instant", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const { status, timestamp } = res.json() as { status: string; timestamp: string };
    expect(status).toBe("ok");
    // Parsed, not pattern-matched: a fixed string would satisfy a regex and tell
    // an uptime monitor nothing about whether the process is still running.
    expect(Number.isNaN(Date.parse(timestamp))).toBe(false);
    expect(Math.abs(Date.now() - Date.parse(timestamp))).toBeLessThan(60_000);
  });

  it("S3 — /health is cheap: it must not consult a dependency", async () => {
    // The distinction between liveness and readiness IS this. A liveness probe
    // that touches Postgres or Redis fails when they do, and an orchestrator
    // reading it RESTARTS the process — turning a dependency outage into a crash
    // loop of a service that was working.
    //
    // 🔴 Comments stripped first. The first version of this sliced from
    // `getHealth` to the next function and matched "Postgres + Redis" inside the
    // JSDoc that INTRODUCES the readiness probe — the guard reading its own
    // neighbour's explanation. The same trap as `spend-basis.test.ts`'s, met
    // twice in one bundle, which is the argument for stripping by default.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../../../src/controllers/health/health.controller.ts", import.meta.url),
      "utf8",
    );
    const code = stripComments(source);
    const start = code.indexOf("export async function getHealth");
    const next = code.indexOf("export async function", start + 1);
    expect(start, "getHealth was renamed — this guard now checks nothing").toBeGreaterThan(-1);
    expect(next, "getHealth is the last function — the slice is the whole file").toBeGreaterThan(
      start,
    );
    expect(code.slice(start, next)).not.toMatch(/prisma|redis|getReadiness/i);
  });

  it("🔒 S4 — leaks no version, stack, hostname or env value either", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    const body = res.body.toLowerCase();
    for (const forbidden of [
      "fastify",
      "node_modules",
      "postgres",
      "redis",
      "password",
      "secret",
    ]) {
      expect(body, `/health leaked "${forbidden}"`).not.toContain(forbidden);
    }
    expect(res.body).not.toMatch(/\d+\.\d+\.\d+/);
  });

  it("S5 — both are tokenless, and an unknown sibling still gets the error envelope", async () => {
    const guest = await app.inject({ method: "GET", url: "/health" });
    expect(guest.statusCode).toBe(200);

    // The `notfound` class, at the only place these two have one: a neighbouring
    // path that does not exist must come back as the standard envelope rather
    // than Fastify's own default (BUG-CONTRACT-01, closed — this keeps it shut).
    const missing = await app.inject({ method: "GET", url: "/health/nothing-here" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toHaveProperty("error");
  });
});
