import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { recordPathMoves } = await import("../../src/services/seo/entry-redirect.service.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");
const resolver = await import("../../src/services/seo/redirect-resolver.js");
const { AppError } = await import("../../src/utils/app-error.js");

describe("redirects — F-414, F-415, F-416", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await bustRedirects();
    resolver.clearPendingRedirectHits();
  });

  const get = (path: string) => app.inject({ method: "GET", url: path });

  it("🔴 F-414: N requests give a hit count of N, the cached ones included", async () => {
    const row = await prisma.redirect.create({
      data: { sourcePath: "/popular-old", target: "/popular-new" },
    });
    for (let i = 0; i < 12; i += 1) expect((await get("/popular-old")).statusCode).toBe(301);
    await resolver.flushRedirectHits();
    const after = await prisma.redirect.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.hitCount, "only the requests that missed the cache were counted").toBe(12);
  });

  it("🔴 F-415: a page moving onto a hand-written rule's address is refused with a 409 and the rule stays", async () => {
    await prisma.redirect.create({
      data: { sourcePath: "/landing", target: "/elsewhere", provenance: "MANUAL" },
    });
    const refused = await prisma
      .$transaction((tx) => recordPathMoves(tx, [{ from: "/was-here", to: "/landing" }]))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(AppError);
    expect((refused as InstanceType<typeof AppError>).statusCode).toBe(409);
    expect((refused as InstanceType<typeof AppError>).messageKey).toBe(
      "redirect.path_taken_by_rule",
    );
    expect(await prisma.redirect.count({ where: { sourcePath: "/landing" } })).toBe(1);
    expect(await prisma.redirect.count({ where: { sourcePath: "/was-here" } })).toBe(0);
  });

  it("🔴 F-416: a disabled automatic rule at the old address is switched back on by the move", async () => {
    await prisma.redirect.create({
      data: {
        sourcePath: "/old-page",
        target: "/stale-target",
        provenance: "AUTOMATIC",
        enabled: false,
      },
    });
    await prisma.$transaction((tx) =>
      recordPathMoves(tx, [{ from: "/old-page", to: "/new-page" }]),
    );
    const res = await get("/old-page");
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/new-page");
  });

  it("F-416: a hand-written rule that was switched off stays off, and does not shadow", async () => {
    await prisma.redirect.create({
      data: { sourcePath: "/was-off", target: "/x", provenance: "MANUAL", enabled: false },
    });
    // The page moves ONTO the disabled hand-written rule's address: allowed.
    await prisma.$transaction((tx) => recordPathMoves(tx, [{ from: "/other", to: "/was-off" }]));
    expect(
      (await prisma.redirect.findFirstOrThrow({ where: { sourcePath: "/was-off" } })).enabled,
    ).toBe(false);
  });
});
