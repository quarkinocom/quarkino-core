import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { relationsFixture } = await import("../fixtures/relations.js");

// T14.6 — the M14 anchor: write the relations fixture's graph, then exercise the
// whole surface (inheritance + reverse + breadcrumb + page composition) over HTTP.

describe("content relations — full flow (T14.6)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const get = (url: string) => app.inject({ method: "GET", url });

  it("serves the seeded Offering←Course inheritance, Author reverse, and breadcrumb", async () => {
    await relationsFixture();

    // inheritance: overview inherited from the Course, cost overridden by the Offering
    const entry = (await get("/content/demo_offering/demo-web-design-online")).json();
    expect(entry.fields).toMatchObject({
      demo_overview: "Web design — shared overview",
      demo_cost: "€1,200",
    });

    // reverse: the Author's two articles
    const reverse = (await get("/content/demo_author/demo-jane/reverse/articles")).json();
    expect(reverse.total).toBe(2);
    expect(reverse.entries.map((e: { slug: string }) => e.slug).sort()).toEqual([
      "demo-getting-started-guide",
      "demo-style-guide",
    ]);

    // breadcrumb: default climbs the Campus hub; via climbs the Course pillar
    const def = (await get("/content/demo_offering/demo-web-design-online/breadcrumb")).json();
    expect(def.trail.map((n: { slug: string }) => n.slug)).toEqual([
      "demo-online",
      "demo-web-design-online",
    ]);
    const via = (
      await get(
        "/content/demo_offering/demo-web-design-online/breadcrumb?via=demo_course:demo-web-design",
      )
    ).json();
    expect(via.trail.map((n: { slug: string }) => n.slug)).toEqual([
      "demo-web-design",
      "demo-web-design-online",
    ]);

    // composed page: everything in one request
    const page = (await get("/content/demo_offering/demo-web-design-online/page")).json();
    expect(page.entry.fields.demo_overview).toBe("Web design — shared overview");
    expect(page.breadcrumbs.map((n: { slug: string }) => n.slug)).toEqual([
      "demo-online",
      "demo-web-design-online",
    ]);
  });
});
