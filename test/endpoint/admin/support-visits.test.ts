import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../../src/app.js";
import { prisma, resetDatabase } from "../../helpers/db.js";
import {
  asAdmin,
  asAdminWithCapability,
  asAdminWithout,
  asGuest,
  asUser,
} from "../../helpers/actors.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { supportVisitListContract } from "../../../src/models/admin/support-visit.schemas.js";

/**
 * Support-visit review — endpoint QA (M30 T30.200, issue #798).
 *
 * The feature's own suite is `test/integration/support-visit-review.test.ts`,
 * and it drives the real impersonation route to produce real visits. It proves
 * the claims that are about the DATA: that two visits minutes apart do not
 * merge, that an act outside a visit cannot appear, that an empty visit says so
 * rather than claiming nothing happened, and that the audit grant is the door.
 * Those are referenced from the scenario documents, not rewritten.
 *
 * This file is about the two routes as endpoints: the envelope, the paging
 * bounds, the closed querystrings, the 404, and the one field on this surface
 * that no schema constrains.
 *
 * Visits are seeded as audit rows here rather than driven through the
 * impersonation route. That is deliberate and it is the cheaper half of the
 * pair: a visit IS its audit rows, the integration suite already proves the
 * route writes them correctly, and seeding lets a scenario build the shapes a
 * live visit cannot be made to produce on demand — a visit with no stop row, a
 * visit with forty acts, a visit whose counters are missing.
 */

const START = "impersonation.start";
const STOP = "impersonation.stop";

describe("support-visit review", () => {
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

  /** One visit, as the rows a real visit leaves behind. */
  async function seedVisit(options: {
    operatorId: string;
    subjectId: string;
    kind?: "write" | "readonly";
    startedAt?: Date;
    endedAt?: Date | null;
    actions?: number;
    metadata?: unknown;
    stat?: { recordsRead: number; personalRecordsRead: number; models?: string[] };
  }): Promise<string> {
    seq += 1;
    const visitId = `visit_${seq}_${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = options.startedAt ?? new Date(Date.UTC(2026, 0, seq, 12, 0, 0));

    await prisma.auditLog.create({
      data: {
        action: START,
        actorId: options.operatorId,
        targetType: "user",
        targetId: options.subjectId,
        metadata: { kind: options.kind ?? "write" },
        impersonationVisitId: visitId,
        createdAt: startedAt,
      },
    });

    for (let i = 0; i < (options.actions ?? 0); i += 1) {
      await prisma.auditLog.create({
        data: {
          action: "user.update",
          actorId: options.subjectId,
          impersonatorId: options.operatorId,
          targetType: "user",
          targetId: options.subjectId,
          metadata: options.metadata ?? { field: `change-${i}` },
          impersonationVisitId: visitId,
          createdAt: new Date(startedAt.getTime() + (i + 1) * 1000),
        },
      });
    }

    if (options.endedAt !== null && options.endedAt !== undefined) {
      await prisma.auditLog.create({
        data: {
          action: STOP,
          actorId: options.operatorId,
          targetType: "user",
          targetId: options.subjectId,
          impersonationVisitId: visitId,
          createdAt: options.endedAt,
        },
      });
    }

    if (options.stat) {
      await prisma.supportVisitStat.create({
        data: {
          visitId,
          recordsRead: options.stat.recordsRead,
          personalRecordsRead: options.stat.personalRecordsRead,
          models: options.stat.models ?? ["User"],
          requestCount: 4,
          firstAt: startedAt,
          lastAt: new Date(startedAt.getTime() + 60_000),
        },
      });
    }

    return visitId;
  }

  const list = (query = "", cookie?: string) =>
    app.inject({
      method: "GET",
      url: `/admin/support-visits${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  const detail = (visitId: string, query = "", cookie?: string) =>
    app.inject({
      method: "GET",
      url: `/admin/support-visits/${visitId}${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  /** Two people: the operator who went in, and whose account it was. */
  const pair = async () => ({
    operator: await asAdmin(app),
    subject: await asUser(app),
  });

  describe("GET /admin/support-visits/ — one row per visit", () => {
    it("S1 200 — newest first, each row carrying its own count and the recording note", async () => {
      const { operator, subject } = await pair();
      await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-01-01T09:00:00Z"),
        endedAt: new Date("2026-01-01T09:30:00Z"),
        actions: 2,
      });
      await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-03-01T09:00:00Z"),
        actions: 0,
      });

      const body = (await list("", operator.cookie)).json();
      expect(body.visits).toHaveLength(2);
      expect(body.visits[0].startedAt).toBe("2026-03-01T09:00:00.000Z");
      expect(body.visits[0].actionCount).toBe(0);
      expect(body.visits[1].actionCount).toBe(2);
      expect([body.total, body.page, body.pageSize]).toEqual([2, 1, 20]);
      // 🔴 On every ROW, not only on the detail. A reviewer scanning a list of
      // visits reads the counts here and may never open one, so the sentence
      // that says what a zero means has to travel with the zero.
      for (const visit of body.visits) {
        expect(visit.recording).toEqual({
          actions: true,
          reads: false,
          note: expect.stringContaining("not that nothing happened"),
        });
      }
    });

    it("S2 200 — no visits ever is an empty list with its meta, not a 404", async () => {
      const { cookie } = await asAdmin(app);
      expect((await list("", cookie)).json()).toEqual({
        visits: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("S3 200 — narrows by operator and by subject, independently", async () => {
      const first = await pair();
      const second = await pair();
      const mine = await seedVisit({ operatorId: first.operator.id, subjectId: first.subject.id });
      await seedVisit({ operatorId: second.operator.id, subjectId: second.subject.id });

      const byOperator = (
        await list(`?operatorId=${first.operator.id}`, first.operator.cookie)
      ).json();
      expect(byOperator.visits.map((v: { visitId: string }) => v.visitId)).toEqual([mine]);
      expect(byOperator.total).toBe(1);

      const bySubject = (
        await list(`?subjectId=${first.subject.id}`, first.operator.cookie)
      ).json();
      expect(bySubject.visits.map((v: { visitId: string }) => v.visitId)).toEqual([mine]);
    });

    it("S4 200 — it pages, and the total counts what the page does not show", async () => {
      const { operator, subject } = await pair();
      for (let i = 0; i < 3; i += 1) {
        await seedVisit({ operatorId: operator.id, subjectId: subject.id });
      }
      const page1 = (await list("?page=1&pageSize=2", operator.cookie)).json();
      const page2 = (await list("?page=2&pageSize=2", operator.cookie)).json();
      expect(page1.visits).toHaveLength(2);
      expect(page2.visits).toHaveLength(1);
      expect(page2.total).toBe(3);
    });

    it("S5 400 — the paging bounds, an unknown sort, and a key this list does not have", async () => {
      const { cookie } = await asAdmin(app);
      expectValidationError(await list("?page=0", cookie), "page");
      expectValidationError(await list("?pageSize=101", cookie), "pageSize");
      // The contract refuses an unrecognised sort NAMING what it accepts, which
      // is the difference between a client that can be fixed and one that
      // silently gets the default order.
      const badSort = await list("?sort=nonsense", cookie);
      expect(badSort.statusCode).toBe(400);
      expect(badSort.body).toContain("startedAt");
      expectError(await list("?outcome=BROKEN", cookie), 400, "REQUEST_VALIDATION");
    });

    it("S6 200 — a visit with no stop row reports live, not ended and not omitted", async () => {
      const { operator, subject } = await pair();
      await seedVisit({ operatorId: operator.id, subjectId: subject.id, endedAt: null });

      const [visit] = (await list("", operator.cookie)).json().visits;
      // Both "still running" and "ended by the token expiring" land here, and
      // the view says only what it knows: there is no stop record. Claiming the
      // session is alive would be a claim about a stateless token.
      expect(visit.live).toBe(true);
      expect(visit.endedAt).toBeNull();
    });

    it("S7 200 — a visit with no recorded reads carries a NULL volume, not a zero", async () => {
      const { operator, subject } = await pair();
      await seedVisit({ operatorId: operator.id, subjectId: subject.id });
      await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        stat: { recordsRead: 42, personalRecordsRead: 7, models: ["User", "Order", "User"] },
      });

      const visits = (await list("?sort=startedAt", operator.cookie)).json().visits;
      // 🔴 Null and zero are different facts here: a visit that read nothing and
      // a visit whose recording failed are the same shape, and the recording is
      // best-effort by design. A zero would assert the first.
      expect(visits[0].volume).toBeNull();
      expect(visits[1].volume).toMatchObject({
        recordsRead: 42,
        personalRecordsRead: 7,
        // Collapsed at read time: the models are appended per request so two
        // concurrent requests cannot lose each other's.
        distinctModels: 2,
      });
    });

    it("S8 403 — the audit grant is the door, and supervision is not a second one", async () => {
      // AC6. `supervision:read` is the right grant for "what did this operator
      // do across resources"; it is not a grant to read the audit table through
      // a differently-shaped window, and if it opened this it would be the
      // weaker of two doors into the same rows.
      const supervisor = await asAdminWithCapability(app, ["supervision:read"]);
      expectError(await list("", supervisor.cookie), 403, "FORBIDDEN");

      const withoutAudit = await asAdminWithout(app, "audit:read");
      expectError(await list("", withoutAudit.cookie), 403, "FORBIDDEN");
    });

    it("S9 401 and 403 — no session, a garbage token, and a customer's session", async () => {
      expectError(await list("", asGuest().cookie), 401, "UNAUTHORIZED");
      expectError(await list("", "access_token=not-a-token"), 401, "UNAUTHORIZED");
      const customer = await asUser(app);
      // Identified, and not an administrator — a different answer from "who are
      // you", and the two guards fail for different reasons.
      expectError(await list("", customer.cookie), 403, "FORBIDDEN");
    });

    it("S11 200 — the volume sort is answered by the counters, not by re-ordering a page", async () => {
      const { operator, subject } = await pair();
      const light = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-05-01T09:00:00Z"),
        stat: { recordsRead: 5, personalRecordsRead: 1 },
      });
      const heavy = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-01-01T09:00:00Z"),
        stat: { recordsRead: 400, personalRecordsRead: 120 },
      });

      // 🔴 The heavy visit is the OLDER one, so a sort that re-ordered the
      // default page in memory would still put the recent light visit first.
      // "Did this visit look like support or like browsing" is answered by a
      // number, and the number lives on another table.
      const byVolume = (await list("?sort=-recordsRead", operator.cookie)).json();
      expect(byVolume.visits.map((v: { visitId: string }) => v.visitId)).toEqual([heavy, light]);
      expect(byVolume.visits[0].volume.recordsRead).toBe(400);
    });

    it("🔴 S12 — every filter the contract declares survives every sort it declares (#951)", async () => {
      // 🔴 A MATRIX, not a pair. The defect was one branch dropping the whole
      // `where`, so a test pinning `operatorId` against `-recordsRead` would
      // have passed the day somebody fixed that one combination and left
      // `subjectId` or the date window behind. Every filter × every sort, with
      // the answer derived from the seeded set rather than written out.
      const mine = await pair();
      const theirs = await pair();

      // Deliberately the LIGHTER visit, and the OLDER one: every wrong answer
      // this matrix can produce — dropping the filter, re-ordering a page,
      // counting the wrong set — surfaces the other visit first.
      const wanted = await seedVisit({
        operatorId: mine.operator.id,
        subjectId: mine.subject.id,
        startedAt: new Date("2026-03-01T09:00:00Z"),
        stat: { recordsRead: 5, personalRecordsRead: 1 },
      });
      await seedVisit({
        operatorId: theirs.operator.id,
        subjectId: theirs.subject.id,
        startedAt: new Date("2026-06-01T09:00:00Z"),
        stat: { recordsRead: 400, personalRecordsRead: 120 },
      });

      const FILTERS = [
        { name: "operatorId", query: `operatorId=${mine.operator.id}` },
        { name: "subjectId", query: `subjectId=${mine.subject.id}` },
        { name: "date range", query: "createdFrom=2026-02-01&createdTo=2026-04-01" },
        {
          name: "date range, calendar-qualified",
          query: "createdFrom=2026-02-01&createdTo=2026-04-01&dateCalendar=gregory",
        },
      ] as const;
      // 🔴 Every sort the CONTRACT declares, read from the contract itself, so
      // an alias added later is covered without anybody editing this test. The
      // list that mattered here is the one nobody would have thought to update.
      const SORTS = supportVisitListContract.sortValues;
      expect(SORTS.length, "the contract declares no sorts to matrix over").toBeGreaterThanOrEqual(
        6,
      );
      // …and it really does include the two answered by the other table, or the
      // matrix would be exercising only the branch that was already correct.
      expect(SORTS).toContain("-recordsRead");
      expect(SORTS).toContain("-personalRecordsRead");

      for (const filter of FILTERS) {
        for (const sort of SORTS) {
          const res = await list(`?${filter.query}&sort=${sort}`, mine.operator.cookie);
          expect(res.statusCode, `${filter.name} + ${sort}`).toBe(200);
          const body = res.json() as { visits: { visitId: string }[]; total: number };
          expect(
            body.visits.map((visit) => visit.visitId),
            `${filter.name} + ${sort} returned somebody else's visits`,
          ).toEqual([wanted]);
          // And the total describes the same set the page came from — the half
          // that made the wrong answer look plausible.
          expect(body.total, `${filter.name} + ${sort} miscounted`).toBe(1);
        }
      }
    });

    it("🔴 S12b — a visit whose recording FAILED is in the volume sort, not hidden by it (#951)", async () => {
      // The second half of #951, and the one that made it medium rather than
      // low. The old branch read `SupportVisitStat` directly, so a visit with no
      // counter row was absent from the page AND from the total — and that is
      // exactly the set where read-recording failed, which this feature treats
      // as a real state and renders as `volume: null`. "Show me the heaviest
      // visits" is how somebody goes looking for a visit that looks wrong, and
      // it was the one query that could not see them.
      const { operator, subject } = await pair();
      const counted = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-01-01T09:00:00Z"),
        stat: { recordsRead: 400, personalRecordsRead: 120 },
      });
      const unrecorded = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-02-01T09:00:00Z"),
      });

      for (const sort of ["-recordsRead", "recordsRead"]) {
        const body = (await list(`?sort=${sort}`, operator.cookie)).json() as {
          visits: { visitId: string; volume: { recordsRead: number } | null }[];
          total: number;
        };
        expect(body.total, sort).toBe(2);
        // 🔴 Last in BOTH directions. An unknown volume is not an extreme of
        // volume, and letting the database's own null ordering decide would
        // put it first descending and last ascending — two answers to one
        // question.
        expect(
          body.visits.map((visit) => visit.visitId),
          sort,
        ).toEqual([counted, unrecorded]);
        expect(body.visits[1]!.volume, sort).toBeNull();
      }
    });

    it("S10 200 — the row is the closed visit shape and carries nobody but the two people", async () => {
      const { operator, subject } = await pair();
      await seedVisit({ operatorId: operator.id, subjectId: subject.id, actions: 1 });
      const third = await asUser(app);

      const res = await list("", operator.cookie);
      expect(Object.keys(res.json().visits[0]).sort()).toEqual(
        [
          "actionCount",
          "endedAt",
          "kind",
          "live",
          "operator",
          "recording",
          "startedAt",
          "subject",
          "visitId",
          "volume",
        ].sort(),
      );
      // Nobody else's name belongs in a review of a support session.
      expect(res.body).not.toContain(third.id);
      expect(res.body).not.toContain(third.email);
      expectNoPii(res.json());
    });
  });

  describe("GET /admin/support-visits/{visitId} — every act inside one visit", () => {
    it("S1 200 — the acts in order, with the visit's summary beside them", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 3,
        endedAt: new Date("2026-01-01T10:00:00Z"),
      });

      const body = (await detail(visitId, "", operator.cookie)).json();
      expect(body.visit.visitId).toBe(visitId);
      expect(body.visit.actionCount).toBe(3);
      expect(body.actions).toHaveLength(3);
      expect(body.actions.map((a: { at: string }) => a.at)).toEqual(
        [...body.actions.map((a: { at: string }) => a.at)].sort(),
      );
      // The boundary rows are not acts: a visit's start and stop bound it, and
      // counting them would make every visit look like it did two things.
      expect(body.actions.map((a: { action: string }) => a.action)).not.toContain(START);
      expect(body.actions.map((a: { action: string }) => a.action)).not.toContain(STOP);
      expect([body.total, body.page, body.pageSize]).toEqual([3, 1, 20]);
    });

    it("S2 200 — an empty visit reports zero AND says reads are not recorded", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({ operatorId: operator.id, subjectId: subject.id });

      const body = (await detail(visitId, "", operator.cookie)).json();
      // 🔴 The claim this endpoint must not let a client make. An operator can
      // enter an account, read every order and every document in it, and leave
      // a visit that looks exactly like this one.
      expect(body.actions).toEqual([]);
      expect(body.visit.actionCount).toBe(0);
      expect(body.visit.recording.reads).toBe(false);
      expect(body.visit.recording.note).toContain("not that nothing happened");
    });

    it("S3 200 — two visits minutes apart do not merge, and neither sees the other's acts", async () => {
      const { operator, subject } = await pair();
      const first = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-01-01T09:00:00Z"),
        endedAt: new Date("2026-01-01T09:02:00Z"),
        actions: 1,
        metadata: { which: "FIRST-VISIT-ACT" },
      });
      const second = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        startedAt: new Date("2026-01-01T09:05:00Z"),
        actions: 2,
        metadata: { which: "SECOND-VISIT-ACT" },
      });

      const one = await detail(first, "", operator.cookie);
      const two = await detail(second, "", operator.cookie);
      expect(one.json().actions).toHaveLength(1);
      expect(two.json().actions).toHaveLength(2);
      // 🔴 The boundary is the minted id, never a time window — five minutes is
      // inside any window somebody would pick, so this is the case that would
      // fail first if the grouping were ever inferred from time again.
      expect(one.body).not.toContain("SECOND-VISIT-ACT");
      expect(two.body).not.toContain("FIRST-VISIT-ACT");
    });

    it("S4 200 — the same operator's work OUTSIDE any visit is absent", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 1,
      });
      await prisma.auditLog.create({
        data: {
          action: "user.deactivate",
          actorId: operator.id,
          targetType: "user",
          targetId: subject.id,
          metadata: { which: "ORDINARY-ADMIN-WORK" },
        },
      });

      const res = await detail(visitId, "", operator.cookie);
      // Structural rather than filtered: a row taken outside a visit carries no
      // visit id, so it is not in the range the query reads at all.
      expect(res.json().actions).toHaveLength(1);
      expect(res.body).not.toContain("ORDINARY-ADMIN-WORK");
    });

    it("S5 200 — the act list pages with real meta rather than being truncated", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 25,
      });

      const page1 = (await detail(visitId, "?page=1&pageSize=10", operator.cookie)).json();
      const page3 = (await detail(visitId, "?page=3&pageSize=10", operator.cookie)).json();
      expect(page1.actions).toHaveLength(10);
      expect(page3.actions).toHaveLength(5);
      // "In practice it is small" is the argument a brands endpoint shipped
      // with, and it returned a hundred of a hundred and forty with a 200 and
      // no way to tell.
      expect(page1.total).toBe(25);
      expect(page1.visit.actionCount).toBe(25);
    });

    it("S6 400 — the paging bounds, and a querystring with nothing else in it", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({ operatorId: operator.id, subjectId: subject.id });
      expectValidationError(await detail(visitId, "?page=0", operator.cookie), "page");
      expectValidationError(await detail(visitId, "?pageSize=101", operator.cookie), "pageSize");
      // No sort and no filter here: the acts of one visit are in one order, and
      // a second vocabulary would be a way to ask a different question of an
      // audit record.
      expectError(await detail(visitId, "?sort=-at", operator.cookie), 400, "REQUEST_VALIDATION");
    });

    it("S7 404 — a visit nobody started, rather than an empty document", async () => {
      const { cookie } = await asAdmin(app);
      // An empty document would read as "this visit did nothing", which is the
      // one sentence this surface must never say by accident.
      expectError(await detail("visit_that_never_was", "", cookie), 404, "NOT_FOUND");
    });

    it("S8 404 — a visit whose rows exist but whose START does not", async () => {
      const { operator, subject } = await pair();
      // A stop row and an act with no start: either the mint never happened or
      // the rows were written by hand. A visit nobody started does not exist.
      await prisma.auditLog.create({
        data: {
          action: "user.update",
          actorId: subject.id,
          impersonatorId: operator.id,
          targetType: "user",
          targetId: subject.id,
          impersonationVisitId: "visit_without_a_start",
        },
      });
      expectError(await detail("visit_without_a_start", "", operator.cookie), 404, "NOT_FOUND");
    });

    it("S9 400 — a visit id longer than the column can hold", async () => {
      const { cookie } = await asAdmin(app);
      expectValidationError(await detail("v".repeat(65), "", cookie), "visitId");
    });

    it("S10 403 and 401 — the audit grant, then the session", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({ operatorId: operator.id, subjectId: subject.id });
      const supervisor = await asAdminWithCapability(app, ["supervision:read"]);
      expectError(await detail(visitId, "", supervisor.cookie), 403, "FORBIDDEN");
      expectError(await detail(visitId, "", asGuest().cookie), 401, "UNAUTHORIZED");
    });

    it("S11 200 — an act is the six declared fields and nothing from the row beside them", async () => {
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 1,
      });

      const res = await detail(visitId, "", operator.cookie);
      // The audit row also holds `impersonatorId`, `impersonationVisitId` and
      // `organizationId`. None of them is a fact about the ACT, and the visit
      // they belong to is the thing the caller already named.
      expect(Object.keys(res.json().actions[0]).sort()).toEqual(
        [
          "action",
          "actionLabel",
          "actionLabelKey",
          "at",
          "id",
          "metadata",
          "targetId",
          "targetType",
        ].sort(),
      );
      expect(res.body).not.toContain("impersonatorId");
      expect(res.body).not.toContain("organizationId");
    });

    it("S12 200 — an act's metadata survives the round trip (#949)", async () => {
      // `metadata` was declared as a union `type` array with no `properties`
      // and no `additionalProperties`, which gives fast-json-stringify nothing
      // to write for an OBJECT — so every act arrived as `metadata: {}` while
      // the column held the review's evidentiary content.
      //
      // 🔴 The shape is worth keeping in mind: a union `type` array passes
      // NOTHING, while a property declared `{}` and one declared
      // `additionalProperties: true` both pass everything. It is the inverse of
      // a leak and it looks more explicit than either.
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 1,
        metadata: { field: "email", from: "old@example.test", to: "new@example.test" },
      });

      const res = await detail(visitId, "", operator.cookie);
      expect(res.json().actions[0].metadata).toEqual({
        field: "email",
        from: "old@example.test",
        to: "new@example.test",
      });
    });

    it("S12b 200 — and so do the values a metadata bag is NOT an object (#949)", async () => {
      // The spelling was measured rather than chosen. `{ type: "object",
      // additionalProperties: true }` — the obvious repair, and the idiom one
      // module over — turns `null` into `{}`, an array into `{"0":…}` and a
      // string into a map of its characters. `{}` is the only declaration that
      // round-trips every JSON value the column may hold, and these rows are
      // the assertion of that rather than a claim in a comment.
      const { operator, subject } = await pair();
      const visitId = await seedVisit({
        operatorId: operator.id,
        subjectId: subject.id,
        actions: 1,
        metadata: [1, 2, 3],
      });
      expect((await detail(visitId, "", operator.cookie)).json().actions[0].metadata).toEqual([
        1, 2, 3,
      ]);
    });
  });
});
