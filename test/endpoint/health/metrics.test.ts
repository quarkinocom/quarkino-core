import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /metrics (B7).
 * Scenarios: docs/endpoints/scenarios/health/GET_metrics.md
 *
 * Off unless `METRICS_TOKEN` is set, and then behind a bearer token. What the
 * body holds is checked as the scraper reads it: the series, their labels, and
 * above all that no label is a raw URL.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  queueNamed: vi.fn(() => ({
    getJobCounts: async () => ({ waiting: 3, active: 1, failed: 2, delayed: 4 }),
  })),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");

const TOKEN = "t".repeat(32);

async function appWith(token: string | undefined): Promise<FastifyInstance> {
  if (token === undefined) delete process.env.METRICS_TOKEN;
  else process.env.METRICS_TOKEN = token;
  const app = await buildApp();
  await app.ready();
  return app;
}

describe("GET /metrics — off by default (B7)", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await appWith(undefined);
  });
  afterAll(async () => app.close());

  it("S1 404 — with no METRICS_TOKEN the route does not answer, with or without a bearer", async () => {
    expect((await app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(404);
    const withBearer = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(withBearer.statusCode).toBe(404);
  });
});

describe("GET /metrics — a token too short to guard it (B7)", () => {
  it("S6 — the app refuses to boot, and says what to set", async () => {
    process.env.METRICS_TOKEN = "short";
    try {
      await expect(buildApp().then((app) => app.ready())).rejects.toThrow(/METRICS_TOKEN/);
    } finally {
      delete process.env.METRICS_TOKEN;
    }
  });
});

describe("GET /metrics — with METRICS_TOKEN set (B7)", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await appWith(TOKEN);
  });
  afterAll(async () => {
    await app.close();
    delete process.env.METRICS_TOKEN;
  });

  const scrape = (authorization?: string) =>
    app.inject({
      method: "GET",
      url: "/metrics",
      ...(authorization === undefined ? {} : { headers: { authorization } }),
    });

  it("S2 401 — no token, a wrong token, a token of another length and a non-bearer scheme", async () => {
    for (const authorization of [
      undefined,
      "",
      "Bearer ",
      `Bearer ${TOKEN}x`,
      "Bearer short",
      `Basic ${TOKEN}`,
    ]) {
      const res = await scrape(authorization);
      expect.soft(res.statusCode, String(authorization)).toBe(401);
      expect.soft(res.body).not.toContain("http_request_duration_seconds");
    }
  });

  it("S3 200 — the Prometheus text format, uncacheable, with process defaults and the queue gauges", async () => {
    const res = await scrape(`Bearer ${TOKEN}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toContain("process_cpu_user_seconds_total");
    expect(res.body).toContain("nodejs_eventloop_lag_seconds");
    expect(res.body).toContain(
      'quarkino_queue_jobs{queue="notification-delivery",state="failed"} 2',
    );
    expect(res.body).toContain('quarkino_queue_jobs{queue="webhooks",state="waiting"} 3');
  });

  it("S4 — a request is timed under its route TEMPLATE, never its URL, and an unknown path is one series", async () => {
    await app.inject({ method: "GET", url: "/health" });
    await app.inject({ method: "GET", url: "/no-such-path-1" });
    await app.inject({ method: "GET", url: "/no-such-path-2" });
    const body = (await scrape(`Bearer ${TOKEN}`)).body;
    expect(body).toMatch(
      /http_request_duration_seconds_count\{route="\/health",method="GET",status_class="2xx"\} \d+/,
    );
    expect(body).toMatch(
      /http_request_duration_seconds_count\{route="unmatched",method="GET",status_class="4xx"\} \d+/,
    );
    expect(body).not.toContain("no-such-path");
    expect(body).not.toContain(TOKEN);
  });

  it("S5 — a parametrised route is labelled with its template", async () => {
    await app.inject({ method: "GET", url: "/catalog/products/some-slug-that-is-unknown" });
    const body = (await scrape(`Bearer ${TOKEN}`)).body;
    expect(body).not.toContain("some-slug-that-is-unknown");
    const routes = [...body.matchAll(/http_request_duration_seconds_count\{route="([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    expect(routes.some((route) => route.includes("{") || route.includes(":"))).toBe(true);
  });
});
