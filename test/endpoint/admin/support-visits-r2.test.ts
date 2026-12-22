import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../../src/app.js";
import { prisma, resetDatabase } from "../../helpers/db.js";
import { asAdmin, asUser } from "../../helpers/actors.js";

/**
 * F-294, F-587 — what a support visit says about its end and about what was recorded.
 *   GET /admin/support-visits/       → docs/endpoints/scenarios/admin-support-visits/GET_admin_support-visits.md
 *   GET /admin/support-visits/{visitId} → …/GET_admin_support-visits_visitId.md
 */
describe("GET /admin/support-visits/{visitId} — F-294, F-587: a visit's end and its recording", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  let seq = 0;
  async function visit(options: {
    expiresAt?: Date;
    withStat?: boolean;
    closed?: boolean;
  }): Promise<{ visitId: string; operator: Awaited<ReturnType<typeof asAdmin>> }> {
    seq += 1;
    const operator = await asAdmin(app);
    const subject = await asUser(app);
    const visitId = `visit_r2_${seq}_${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date(Date.now() - 3 * 3_600_000);
    await prisma.auditLog.create({
      data: {
        action: "impersonation.start",
        actorId: operator.id,
        targetType: "user",
        targetId: subject.id,
        metadata: {
          kind: "write",
          ...(options.expiresAt ? { expiresAt: options.expiresAt.toISOString() } : {}),
        },
        impersonationVisitId: visitId,
        createdAt: startedAt,
      },
    });
    if (options.closed) {
      await prisma.auditLog.create({
        data: {
          action: "impersonation.stop",
          actorId: operator.id,
          targetType: "user",
          targetId: subject.id,
          impersonationVisitId: visitId,
          createdAt: new Date(startedAt.getTime() + 600_000),
        },
      });
    }
    if (options.withStat) {
      await prisma.supportVisitStat.create({
        data: {
          visitId,
          recordsRead: 5,
          personalRecordsRead: 2,
          models: ["User"],
          requestCount: 3,
          firstAt: startedAt,
          lastAt: new Date(startedAt.getTime() + 60_000),
        },
      });
    }
    return { visitId, operator };
  }

  const detail = (visitId: string, cookie: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: "GET",
      url: `/admin/support-visits/${visitId}`,
      headers: { cookie, ...headers },
    });

  it("🔴 F-294: a visit with no stop row and a past expiry is not live, and ended at its expiry", async () => {
    const expiresAt = new Date(Date.now() - 3_600_000);
    const { visitId, operator } = await visit({ expiresAt });
    const res = await detail(visitId, operator.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().visit.live).toBe(false);
    expect(res.json().visit.endedAt).toBe(expiresAt.toISOString());
  });

  it("F-294: a visit whose expiry is still ahead is live; one that was stopped keeps its stop", async () => {
    const running = await visit({ expiresAt: new Date(Date.now() + 3_600_000) });
    const live = (await detail(running.visitId, running.operator.cookie)).json().visit;
    expect([live.live, live.endedAt]).toEqual([true, null]);

    const stopped = await visit({ expiresAt: new Date(Date.now() - 3_600_000), closed: true });
    const ended = (await detail(stopped.visitId, stopped.operator.cookie)).json().visit;
    expect(ended.live).toBe(false);
    expect(ended.endedAt).not.toBe(new Date(Date.now() - 3_600_000).toISOString());
  });

  it("🔴 F-587: where reads are counted the answer says so, and what is kept (counts, not content)", async () => {
    const { visitId, operator } = await visit({ withStat: true });
    const rec = (await detail(visitId, operator.cookie)).json().visit.recording;
    expect(rec.reads).toBe(true);
    expect(rec.note).toMatch(/count/i);
    expect(rec.note).toContain("not that nothing happened");
  });

  it("F-587: where nothing was counted, reads is false", async () => {
    const { visitId, operator } = await visit({});
    const rec = (await detail(visitId, operator.cookie)).json().visit.recording;
    expect(rec.reads).toBe(false);
    expect(rec.note).toContain("not that nothing happened");
  });

  it("🔴 F-587: the note is in the language of the request", async () => {
    const { visitId, operator } = await visit({ withStat: true });
    const en = (await detail(visitId, operator.cookie, { "accept-language": "en" })).json().visit
      .recording.note;
    const fa = (await detail(visitId, operator.cookie, { "accept-language": "fa" })).json().visit
      .recording.note;
    expect(fa).not.toBe(en);
    expect(fa).toMatch(/[\u0600-\u06FF]/);
  });
});
