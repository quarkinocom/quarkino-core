import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { setFeature } = await import("../../../helpers/features.js");
const { BANS, DESK_MODULES, auditOf, operator } = await import("../../../helpers/helpdesk-desk.js");
const { enHelpdesk } = await import("../../../../src/modules/helpdesk/messages/en/helpdesk.js");
const { organization, prefix64, visitorOf, widget } =
  await import("../../../helpers/helpdesk-widget.js");
const { resetWidgetCachesForTests } =
  await import("../../../../src/services/helpdesk/chat/widget-page.service.js");

/**
 * Ban a widget visitor (#183 D9): one of the acting organisation's visitors,
 * and what else `covers` names, copied as the visitor's keyed digest and
 * never as an address; audited without one; another organisation's visitor
 * is the 404 of a missing one.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

async function world() {
  const org = await organization();
  const w = await widget(org.id);
  const mod = await operator(app, org, ["helpdesk:moderate"]);
  const ip = prefix64()(1);
  const v = await visitorOf(app, w, ip);
  return { org, w, mod, ip, v };
}

const create = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "POST", url: BANS, headers, payload: payload as object });

describe("POST /admin/helpdesk/bans — ban a widget visitor", () => {
  it("🔒 S1 201 · round-trip — a bucket ban: the visitor's digest copied, no address anywhere, audited", async () => {
    const { org, mod, ip, v } = await world();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const res = await create(mod.headers, {
      visitorId: v.visitorId,
      covers: "bucket",
      reason: "  Abuse in chat  ",
      expiresAt,
    });
    expect(res.statusCode).toBe(201);
    const { ban } = res.json();
    expect(ban).toMatchObject({
      visitor: { id: v.visitorId, userId: null, externalId: null },
      covers: "bucket",
      reason: "Abuse in chat",
      expiresAt,
      active: true,
    });
    expect(res.body).not.toMatch(/[0-9a-f]{64}/);

    const row = await prisma.helpdeskBan.findUniqueOrThrow({ where: { id: ban.id } });
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(row).toMatchObject({
      organizationId: org.id,
      covers: "bucket",
      addressHash: null,
      bucketHash: visitor.bucketHash,
    });
    expect(JSON.stringify(row)).not.toContain(ip.split("::")[0]);

    const [entry] = await auditOf("helpdesk.visitor.banned");
    expect(entry).toMatchObject({
      actorId: mod.id,
      targetType: "helpdesk_visitor",
      targetId: v.visitorId,
      organizationId: org.id,
      metadata: { banId: ban.id, covers: "bucket", expiresAt, hasReason: true },
    });
    expect(JSON.stringify(entry)).not.toContain(visitor.bucketHash!);
    expect(JSON.stringify(entry)).not.toContain("Abuse");
  });

  it("S2 201 · happy — the visitor alone by default, until lifted; an address ban copies the full digest", async () => {
    const { mod, v } = await world();
    const alone = (await create(mod.headers, { visitorId: v.visitorId })).json().ban;
    expect(alone).toMatchObject({ covers: "visitor", expiresAt: null, reason: null, active: true });
    const stored = await prisma.helpdeskBan.findUniqueOrThrow({ where: { id: alone.id } });
    expect(stored).toMatchObject({ addressHash: null, bucketHash: null });

    const address = (
      await create(mod.headers, {
        visitorId: v.visitorId,
        covers: "address",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
    ).json().ban;
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: v.visitorId } });
    expect(await prisma.helpdeskBan.findUniqueOrThrow({ where: { id: address.id } })).toMatchObject(
      { addressHash: visitor.ipHash, bucketHash: null },
    );
  });

  it("🔒 S3 404 · notfound — another organisation's visitor and a missing one; nothing is written", async () => {
    const { mod } = await world();
    const theirs = await visitorOf(app, await widget((await organization()).id));
    for (const visitorId of [theirs.visitorId, "cm_missing"]) {
      const res = await create(mod.headers, { visitorId });
      const which =
        visitorId === theirs.visitorId ? "another organisation's visitor" : "a missing visitor";
      expect(
        res.statusCode,
        `banning ${which} must be the 404 of a missing one, never reach the visitor across organisations: ${res.statusCode} ${res.body}`,
      ).toBe(404);
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.visitor_not_found");
    }
    expect(
      await prisma.helpdeskBan.count(),
      "a ban was written for a visitor outside the acting organisation",
    ).toBe(0);
  });

  it("S4 422 · validation — an expiry not ahead, and an address the visitor has no digest of", async () => {
    const { org, mod, v } = await world();
    const past = expectError(
      await create(mod.headers, {
        visitorId: v.visitorId,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
      422,
      "VALIDATION_FAILED",
    );
    expect(past.key).toBe("helpdesk.ban_invalid");
    expect(past.details?.fields).toMatchObject({ expiresAt: expect.any(String) });

    // A visitor whose digests were never written (started before buckets were).
    const bare = await prisma.helpdeskVisitor.create({
      data: { organizationId: org.id, tokenHash: `t-${Date.now()}` },
    });
    for (const covers of ["address", "bucket"]) {
      const res = expectError(
        await create(mod.headers, {
          visitorId: bare.id,
          covers,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        422,
        "VALIDATION_FAILED",
      );
      expect(res.details?.fields).toEqual({ covers: enHelpdesk["helpdesk.ban_address_unknown"] });
    }
    expect(await prisma.helpdeskBan.count()).toBe(0);
  });

  it("🔒 S8 422 · validation — an address or a /64 ban needs an end at most 30 days ahead; a visitor's may be open-ended", async () => {
    const { mod, v } = await world();
    const DAY = 24 * 60 * 60 * 1000;
    const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
    for (const covers of ["address", "bucket"]) {
      for (const [what, expiresAt] of [
        ["no end", undefined],
        ["an end past 30 days", ahead(30 * DAY + 60_000)],
      ] as const) {
        const res = await create(mod.headers, {
          visitorId: v.visitorId,
          covers,
          ...(expiresAt ? { expiresAt } : {}),
        });
        expect(
          res.statusCode,
          `a ${covers} ban with ${what} must be refused: a shared address (a carrier's NAT) would stay banned for everybody behind it: ${res.body}`,
        ).toBe(422);
        const err = expectError(res, 422, "VALIDATION_FAILED");
        expect(err.key).toBe("helpdesk.ban_invalid");
        expect(err.details?.fields).toEqual({
          expiresAt: enHelpdesk["helpdesk.ban_address_needs_end"],
        });
      }
    }
    expect(await prisma.helpdeskBan.count(), "a refused ban was written").toBe(0);

    const month = await create(mod.headers, {
      visitorId: v.visitorId,
      covers: "address",
      expiresAt: ahead(30 * DAY - 60_000),
    });
    expect(month.statusCode, `an address ban for 30 days is allowed: ${month.body}`).toBe(201);
    const open = await create(mod.headers, { visitorId: v.visitorId, covers: "visitor" });
    expect(open.statusCode, `a visitor's own ban may be open-ended: ${open.body}`).toBe(201);
    expect(open.json().ban.expiresAt).toBeNull();
  });

  it("S5 400 · validation — an unknown cover, an unknown field, no visitor", async () => {
    const { mod, v } = await world();
    for (const payload of [
      { visitorId: v.visitorId, covers: "planet" },
      { visitorId: v.visitorId, ip: "203.0.113.1" },
      {},
    ]) {
      expectError(await create(mod.headers, payload), 400);
    }
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(await create({}, { visitorId: "x" }), 401, "UNAUTHORIZED");
  });

  it("S7 403 · forbidden — an operator who configures the chat but does not moderate", async () => {
    const { org, v } = await world();
    const admin = await operator(app, org, ["helpdesk:configure", "helpdesk:work"]);
    expectError(await create(admin.headers, { visitorId: v.visitorId }), 403, "FORBIDDEN");
  });
});
