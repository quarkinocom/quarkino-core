import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LightMyRequestResponse } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { SCHEDULED_EXPORTS_FEATURE } =
  await import("../../../src/services/export/schedule.service.js");

/**
 * Recurring exports over HTTP — T30.157.
 *
 * ## What this file adds, and what it leaves where it is
 *
 * `test/integration/export-schedules.test.ts` is 872 lines and owns everything
 * about the FIRING: the claim-by-insert, the kill switch, the reporting-timezone
 * arithmetic, the disable-rather-than-narrow rules, the preset that cannot reach
 * back into a schedule, and the retry behaviour when the far end is down. Six of
 * this bundle's eleven criteria are properties of a sweep, and a sweep is not
 * reachable from a request. They are credited in the scenario documents rather
 * than re-asserted here.
 *
 * That file also has an `the endpoints` block, and this one does not repeat it:
 * the list narrowing, the 404 for an exporter the caller may not run, the
 * absence of a re-point route, the runs read, the guest matrix and the audited
 * reason are all already asserted over HTTP.
 *
 * ## The gap this file exists for
 *
 * **AC 10's first half has never been tested.** It asks that a schedule naming a
 * destination in ANOTHER ORGANISATION be a 404 at creation. The suite's case for
 * it — `refuses a destination the creator cannot see` — builds an operator who
 * may run the exporter and holds nothing over destinations, which takes the
 * PERMISSION branch and asserts a 403. Its own comment says *"the id is real,
 * and it is still a 404"*, which is a description of the organisation branch
 * beside an assertion about the permission branch.
 *
 * The service is right and says so at `schedule.service.ts:239` —
 * *"`getExportDestination` answers 404 rather than 403 for another
 * organisation's id"*. Nothing asserted it. `S3` does, and asserts the two
 * refusals are DIFFERENT from each other, which is the part a single scenario
 * cannot express.
 *
 * The rest is the status-class matrix: validation per field, the 404 identity
 * across three reasons compared as bodies, the round trips on all three writes,
 * and the shape of the runs list.
 */

const BASE = "/admin/export-schedules";
const EXPORTER = "people.customers";

describe("recurring exports", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.featureFlag.upsert({
      where: { key: SCHEDULED_EXPORTS_FEATURE },
      create: { key: SCHEDULED_EXPORTS_FEATURE, enabled: true },
      update: { enabled: true },
    });
    // The flag states are cached in Redis, which `resetDatabase` does not
    // touch — a stale entry here answers for a row that no longer exists.
    await bustFeatureStatesCache();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  /** An admin holding EXACTLY these capabilities, in the organisation given. */
  async function operator(
    capabilities: Capability[],
    organizationId: string = ROOT_ORGANIZATION_ID,
  ) {
    const key = `t30157-${uid()}`;
    const role = await prisma.role.create({
      data: {
        key,
        name: key,
        level: 50,
        sortOrder: 500,
        capabilities: {
          create: capabilities.map((granted) => {
            const [capability, scope] = granted.split("@") as [string, string?];
            return { capability, ...(scope ? { scope } : {}) };
          }),
        },
      },
    });
    const user = await prisma.user.create({
      data: {
        email: `${key}@actors.test`,
        role: "ADMIN",
        emailVerifiedAt: new Date(),
        roleAssignments: { create: { roleId: role.id } },
        ...(organizationId === ROOT_ORGANIZATION_ID
          ? {}
          : {
              memberships: {
                create: { organizationId, status: "ACTIVE" as const, roleId: role.id },
              },
            }),
      },
    });
    await invalidateUser(user.id);
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  /** Everything the customers exporter and its destinations need. */
  const OWNER: Capability[] = ["users:manage", "personal_data:export", "settings:manage"];
  /** The same in another organisation, where the customers' file needs the reach over all (#222). */
  const OWNER_ELSEWHERE = OWNER.map((one) =>
    one === "users:manage" ? ("users:manage@all_orgs" as Capability) : one,
  );

  async function destinationRow(organizationId = ROOT_ORGANIZATION_ID, createdById?: string) {
    const owner = createdById ?? (await operator(OWNER, organizationId)).id;
    return prisma.exportDestination.create({
      data: {
        organizationId,
        kind: "S3",
        label: `Archive ${uid()}`,
        endpoint: "https://93.184.216.34/",
        region: "auto",
        bucket: "archive",
        pathPrefix: "",
        credentialsSealed: "v1:not-read-by-any-scenario-here",
        credentialsFingerprint: "fingerprint",
        createdById: owner,
      },
    });
  }

  function body(over: Record<string, unknown> = {}) {
    return {
      name: `Nightly customers ${uid()}`,
      exporterKey: EXPORTER,
      columns: ["email"],
      cadence: "DAILY",
      reason: "the finance reconciliation",
      ...over,
    };
  }

  const post = (cookie: string, destinationId: string, over: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: `${BASE}/`,
      headers: { cookie },
      payload: { ...body(over), destinationId },
    });

  const getOne = (cookie: string, id: string, query = "") =>
    app.inject({ method: "GET", url: `${BASE}/${id}${query}`, headers: { cookie } });

  const listAll = (cookie: string, query = "") =>
    app.inject({ method: "GET", url: `${BASE}/${query}`, headers: { cookie } });

  const patch = (cookie: string, id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `${BASE}/${id}`, headers: { cookie }, payload });

  const remove = (cookie: string, id: string) =>
    app.inject({ method: "DELETE", url: `${BASE}/${id}`, headers: { cookie } });

  const runs = (cookie: string, id: string) =>
    app.inject({ method: "GET", url: `${BASE}/${id}/runs`, headers: { cookie } });

  const json = <T>(res: LightMyRequestResponse): T => JSON.parse(res.body) as T;

  interface Schedule {
    id: string;
    name: string;
    exporterKey: string;
    columnKeys: string[] | null;
    includesPersonal: boolean;
    reason: string | null;
    isEnabled: boolean;
    disabledAt: string | null;
    disabledReason: string | null;
    nextRunAt: string;
    destination: { id: string; label: string; kind: string };
  }

  async function makeSchedule(cookie: string, destinationId: string, over = {}) {
    const res = await post(cookie, destinationId, over);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    return json<{ schedule: Schedule }>(res).schedule;
  }

  describe("POST /admin/export-schedules/ — a standing instruction, resolved once", () => {
    it("S1 — stores the RESOLVED columns and no preset reference", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();

      const created = await makeSchedule(who.cookie, target.id);
      expect(created.columnKeys).toEqual(["email"]);
      expect(created.includesPersonal).toBe(true);
      expect(created.destination.id).toBe(target.id);

      // The row, not the response: `presetId` is not a column on this model at
      // all, which is what makes "editing a preset cannot change what a nightly
      // file carries" structural rather than a rule somebody remembers.
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.columnKeys).toEqual(["email"]);
      expect(row.includesPersonal).toBe(true);
      expect(row.reason).toBe("the finance reconciliation");
      expect(Object.keys(row)).not.toContain("presetId");
      expect(row.isEnabled).toBe(true);
      expect(row.nextRunAt.getTime()).toBeGreaterThan(Date.now());

      // A second, impersonal one: two different inputs rather than one golden
      // case, and the branch that decides `includesPersonal` is the difference.
      const impersonal = await makeSchedule(who.cookie, target.id, {
        columns: ["status", "locale"],
        reason: null,
      });
      expect(impersonal.includesPersonal).toBe(false);
      expect(impersonal.reason).toBeNull();
    });

    it("S2 — the body is validated field by field, and `details.fields` names it", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();

      for (const [field, over] of [
        ["name", { name: "" }],
        ["name", { name: "x".repeat(121) }],
        ["cadence", { cadence: "HOURLY" }],
        ["sendAtMinute", { sendAtMinute: 1440 }],
        ["sendAtMinute", { sendAtMinute: -1 }],
        ["dayOfWeek", { dayOfWeek: 7 }],
        // Capped at 28 deliberately: a schedule set for the 31st silently
        // skips February, which is a standing instruction that goes quiet.
        ["dayOfMonth", { dayOfMonth: 31 }],
        ["dayOfMonth", { dayOfMonth: 0 }],
        ["format", { format: "pdf" }],
        ["exporterKey", { exporterKey: "" }],
      ] as const) {
        expectValidationError(await post(who.cookie, target.id, over), field);
      }
      expectValidationError(await post(who.cookie, target.id, { nonsense: 1 }), "nonsense");

      const missing = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers: { cookie: who.cookie },
        payload: { name: "Only a name" },
      });
      expectValidationError(missing);
      expect(await prisma.exportSchedule.count()).toBe(0);
    });

    it("🔴 F-564: a WEEKLY body without dayOfWeek, or a MONTHLY one without dayOfMonth, is a 422 naming the field, never a 500", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow(ROOT_ORGANIZATION_ID, who.id);
      for (const [field, over] of [
        ["dayOfWeek", { cadence: "WEEKLY" }],
        ["dayOfWeek", { cadence: "WEEKLY", dayOfWeek: null }],
        ["dayOfMonth", { cadence: "MONTHLY" }],
        ["dayOfMonth", { cadence: "MONTHLY", dayOfMonth: null }],
      ] as const) {
        expectValidationError(await post(who.cookie, target.id, over), field);
      }
      expect(await prisma.exportSchedule.count()).toBe(0);

      // The control: with the day given, the same bodies are created.
      expect(
        (await post(who.cookie, target.id, { cadence: "WEEKLY", dayOfWeek: 1 })).statusCode,
      ).toBe(201);
      expect(
        (await post(who.cookie, target.id, { cadence: "MONTHLY", dayOfMonth: 3 })).statusCode,
      ).toBe(201);
    });

    it("S3 — 🔴 a destination in ANOTHER ORGANISATION is a 404, and a destination the caller may not see is a 403", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const foreign = await destinationRow(other.id);
      const mine = await destinationRow();

      // Both callers hold the destination permission. The difference is WHERE
      // the destination lives, and it is the difference AC 10 asks about.
      const who = await operator(OWNER);
      const crossOrg = await post(who.cookie, foreign.id);
      expectError(crossOrg, 404, "NOT_FOUND");

      // The other refusal, which the suite already has and which this scenario
      // exists to distinguish from it: an operator who may run the exporter and
      // holds nothing over destinations is refused for a different reason, with
      // a different code. Asserting them together is the only way to say that
      // the surface does not collapse the two.
      const noDestinationGrant = await operator(["users:manage", "personal_data:export"]);
      const forbidden = await post(noDestinationGrant.cookie, mine.id);
      expectError(forbidden, 403, "FORBIDDEN");

      expect(crossOrg.statusCode).not.toBe(forbidden.statusCode);
      expect(await prisma.exportSchedule.count()).toBe(0);
      // Non-vacuity: the foreign destination exists and is reachable by its
      // owner, so the 404 is a narrowing rather than a missing fixture.
      const theirs = await operator(OWNER_ELSEWHERE, other.id);
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/admin/export-destinations/${foreign.id}`,
            headers: { cookie: theirs.cookie, "x-organization": other.key },
          })
        ).statusCode,
      ).toBe(200);
    });

    it("S4 — a personal column set with no stated reason is refused before anything is written", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();

      const refused = await post(who.cookie, target.id, { reason: null });
      expectError(refused, 400, "BAD_REQUEST");
      expect(await prisma.exportSchedule.count()).toBe(0);

      // The control, without which the refusal is equally consistent with "a
      // reason is always required": an impersonal set needs none.
      const accepted = await post(who.cookie, target.id, {
        columns: ["status", "locale"],
        reason: null,
      });
      expect(accepted.statusCode).toBe(201);
    });

    it("S4b — 🔴 an impersonal column set with a reason is refused at save, not at every firing (F-247)", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();

      // The firing passes the stored reason to the same gate a manual export
      // uses, which refuses a reason nobody needs. Saved, the schedule failed at
      // every firing; refused here, the operator is told once, now.
      const refused = await post(who.cookie, target.id, {
        columns: ["status", "locale"],
        reason: "for the archive",
      });
      const envelope = expectError(refused, 400, "BAD_REQUEST");
      expect(envelope.key).toBe("transfer.reason_not_required");
      expect(await prisma.exportSchedule.count()).toBe(0);

      // Blank is no reason, as the manual export reads it.
      const blank = await post(who.cookie, target.id, {
        columns: ["status", "locale"],
        reason: "   ",
      });
      expect(blank.statusCode).toBe(201);
      const row = await prisma.exportSchedule.findFirstOrThrow();
      expect(row.reason, "a blank reason is stored as none").toBeNull();
    });

    it("S5 — the same file to the same bucket is a 409 naming the first", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const first = await makeSchedule(who.cookie, target.id);

      // A different NAME, everything else identical. Two identical nightly
      // files read as a bug in the sender whatever they are called.
      const again = await post(who.cookie, target.id, { name: "Same thing again" });
      expectError(again, 409, "CONFLICT");
      // The id, not "already exists": an operator with no id is hunting through
      // a list for something they cannot describe.
      expect(json<{ error: { message: string } }>(again).error.message).toContain(first.name);
      expect(await prisma.exportSchedule.count()).toBe(1);

      // The same signature in another organisation is accepted.
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(OWNER_ELSEWHERE, other.id);
      const theirTarget = await destinationRow(other.id);
      const elsewhere = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers: { cookie: theirs.cookie, "x-organization": other.key },
        payload: { ...body({ name: first.name }), destinationId: theirTarget.id },
      });
      expect(elsewhere.statusCode, elsewhere.body).toBe(201);
      expect(await prisma.exportSchedule.count()).toBe(2);
    });

    it("S6 — the kill switch refuses a creation and says which switch it was", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      await prisma.featureFlag.update({
        where: { key: SCHEDULED_EXPORTS_FEATURE },
        data: { enabled: false },
      });
      await bustFeatureStatesCache();

      const refused = await post(who.cookie, target.id);
      expectError(refused, 400, "BAD_REQUEST");
      expect(await prisma.exportSchedule.count()).toBe(0);

      // The control: the same request succeeds with the switch on, so the
      // refusal is the switch rather than the fixture.
      await prisma.featureFlag.update({
        where: { key: SCHEDULED_EXPORTS_FEATURE },
        data: { enabled: true },
      });
      await bustFeatureStatesCache();
      expect((await post(who.cookie, target.id)).statusCode).toBe(201);
    });
  });

  describe("GET /admin/export-schedules/{id} — one standing instruction", () => {
    it("S7 — 🔴 three reasons to be absent, one answer", async () => {
      const owner = await operator(OWNER);
      const target = await destinationRow();
      const mine = await makeSchedule(owner.cookie, target.id);

      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(OWNER_ELSEWHERE, other.id);
      const theirTarget = await destinationRow(other.id);
      const foreign = json<{ schedule: Schedule }>(
        await app.inject({
          method: "POST",
          url: `${BASE}/`,
          headers: { cookie: theirs.cookie, "x-organization": other.key },
          payload: { ...body(), destinationId: theirTarget.id },
        }),
      ).schedule;

      const stranger = await operator(["orders:manage"]);

      // An id that does not exist, a schedule in another organisation, and a
      // schedule whose exporter this caller may not run. The suite asserts the
      // third is a 404; the property is that all three are the SAME 404, so a
      // message naming which of the three it was is caught here.
      const invented = await getOne(owner.cookie, `nope-${uid()}`);
      const crossOrg = await getOne(owner.cookie, foreign.id);
      const noExporter = await getOne(stranger.cookie, mine.id);
      for (const res of [invented, crossOrg, noExporter]) expectError(res, 404, "NOT_FOUND");
      expect(crossOrg.body).toBe(invented.body);
      expect(noExporter.body).toBe(invented.body);

      // Non-vacuity: the owner reads their own, and the foreign one is real.
      expect((await getOne(owner.cookie, mine.id)).statusCode).toBe(200);
      expect(await prisma.exportSchedule.count({ where: { id: foreign.id } })).toBe(1);
    });

    it("S8 — the read carries why a schedule stopped, and no credential", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      const live = json<{ schedule: Schedule }>(await getOne(who.cookie, created.id)).schedule;
      expect({ isEnabled: live.isEnabled, disabledAt: live.disabledAt }).toEqual({
        isEnabled: true,
        disabledAt: null,
      });

      // A standing instruction that simply goes quiet is the failure these two
      // columns exist to prevent, so the surface has to carry both.
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: {
          isEnabled: false,
          disabledAt: new Date(),
          disabledReason: "the creator lost users.export",
        },
      });
      const stopped = json<{ schedule: Schedule }>(await getOne(who.cookie, created.id)).schedule;
      expect(stopped.isEnabled).toBe(false);
      expect(stopped.disabledAt).toBeTruthy();
      expect(stopped.disabledReason).toBe("the creator lost users.export");

      // The destination is a label and a kind, never its credential or its
      // endpoint: a schedule read is not a way round the destination surface.
      expect(Object.keys(stopped.destination).sort()).toEqual(["id", "kind", "label"]);
      expect((await getOne(who.cookie, created.id)).body).not.toMatch(/v\d+:[A-Za-z0-9_-]{10,}/);
    });
  });

  describe("PATCH /admin/export-schedules/{id} — off, and back on", () => {
    it("S9 — switching off and on round-trips, and coming back recomputes the next firing", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      // A long-past firing, so "recomputed from now" is distinguishable from
      // "left alone" — the failure it prevents is a schedule that was off for a
      // week firing seven times when it returns.
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: { nextRunAt: new Date("2020-01-01T00:00:00Z") },
      });

      const off = await patch(who.cookie, created.id, { isEnabled: false });
      expect(off.statusCode).toBe(200);
      expect(json<{ schedule: Schedule }>(off).schedule.isEnabled).toBe(false);
      const offRow = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(offRow.isEnabled).toBe(false);

      const on = await patch(who.cookie, created.id, { isEnabled: true });
      expect(on.statusCode).toBe(200);
      const onRow = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(onRow.isEnabled).toBe(true);
      expect(onRow.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    });

    it("S10 — what a schedule sends is refused by the body, and so is an empty change", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const elsewhere = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      // Changing what a standing disclosure sends is a NEW standing disclosure.
      // Each of these is refused by the body schema, which is what makes the
      // absence structural rather than an omission somebody adds back.
      for (const payload of [
        { columns: ["email", "phone"] },
        { exporterKey: "orders.orders" },
        { cadence: "MONTHLY" },
        { destinationId: elsewhere.id, columns: ["email"] },
      ]) {
        expectValidationError(await patch(who.cookie, created.id, payload));
      }
      expectValidationError(await patch(who.cookie, created.id, {}));

      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.destinationId).toBe(target.id);
      expect(after.exporterKey).toBe(EXPORTER);
      expect(after.cadence).toBe("DAILY");
    });

    it("🔴 S10b #349 — a schedule is pointed at another destination, and keeps the rest", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const elsewhere = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      const moved = await patch(who.cookie, created.id, { destinationId: elsewhere.id });
      expect(moved.statusCode, moved.body).toBe(200);
      const { schedule } = json<{ schedule: Schedule }>(moved);
      expect(schedule.destination.id).toBe(elsewhere.id);
      expect(schedule).toMatchObject({
        isEnabled: true,
        nextRunAt: created.nextRunAt,
        columnKeys: ["email"],
      });
      expect(
        await prisma.auditLog.findMany({
          where: { action: "export_schedule.retarget", targetId: created.id },
          select: { metadata: true },
        }),
      ).toEqual([{ metadata: { destinationId: elsewhere.id } }]);

      // The old place is free: the same file may be sent there again. And two
      // schedules must not come to send one file to one place by a move either.
      const twin = await makeSchedule(who.cookie, target.id);
      const clash = await patch(who.cookie, twin.id, { destinationId: elsewhere.id });
      const twinError = expectError(clash, 409, "CONFLICT");
      expect(twinError.key).toBe("transfer.schedule.duplicate");
      const { id, name } = await prisma.exportSchedule.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(clash.json().error.details).toEqual({ schedule: { id, name } });
      expect(clash.json().error.message).toContain(`"${name}"`);
      // Both at once: off, and its destination moved back.
      await remove(who.cookie, twin.id);
      const both = await patch(who.cookie, created.id, {
        isEnabled: false,
        destinationId: target.id,
      });
      expect(json<{ schedule: Schedule }>(both).schedule).toMatchObject({
        isEnabled: false,
        destination: { id: target.id },
      });
    });

    it("🔒 S10c #349 — it asks what creating one asks: the personal columns, and a destination in reach", async () => {
      const owner = await operator(OWNER);
      const target = await destinationRow();
      const elsewhere = await destinationRow();
      const created = await makeSchedule(owner.cookie, target.id);
      const at = async () =>
        (await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } }))
          .destinationId;

      // May export people, and not their personal columns.
      const plain = await operator(["users:manage", "settings:manage"]);
      const refused = await patch(plain.cookie, created.id, { destinationId: elsewhere.id });
      const asNew = await post(plain.cookie, elsewhere.id, { name: "a new one" });
      expect(refused.statusCode, refused.body).toBe(asNew.statusCode);
      expect(refused.statusCode).toBe(403);

      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const foreign = await destinationRow(other.id);
      const hidden = await patch(owner.cookie, created.id, { destinationId: foreign.id });
      expectError(hidden, 404, "NOT_FOUND");
      expect(await at()).toBe(target.id);
    });

    it("🔴 S9b #349 — why it stopped is a key with its params, and the text is the reader's", async () => {
      const who = await operator(OWNER);
      const created = await makeSchedule(who.cookie, (await destinationRow()).id);
      const read = async (language: string) =>
        json<{ schedule: Record<string, unknown> }>(
          await app.inject({
            method: "GET",
            url: `${BASE}/${created.id}`,
            headers: { cookie: who.cookie, "accept-language": language },
          }),
        ).schedule;

      await patch(who.cookie, created.id, { isEnabled: false });
      expect(await read("en")).toMatchObject({
        disabledReason: "An operator switched it off.",
        disabledReasonKey: "transfer.schedule.reason.switched_off",
        disabledReasonParams: {},
      });
      // As a row written before the keys holds it.
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: { disabledReason: "its creator no longer holds users.export" },
      });
      const fa = await read("fa");
      expect(fa).toMatchObject({
        disabledReasonKey: "transfer.schedule.reason.creator_lost_right",
        disabledReasonParams: { permission: "users.export" },
      });
      expect(fa.disabledReason).toMatch(/مجوز users\.export/);

      await prisma.exportScheduleRun.create({
        data: {
          scheduleId: created.id,
          dueAt: new Date(),
          status: "FAILED",
          reason: "connect ECONNREFUSED",
        },
      });
      expect(json<{ runs: unknown[] }>(await runs(who.cookie, created.id)).runs[0]).toMatchObject({
        reason: "connect ECONNREFUSED",
        reasonKey: "transfer.schedule.reason.other",
        reasonParams: { detail: "connect ECONNREFUSED" },
      });
    });
  });

  describe("DELETE /admin/export-schedules/{id} — stopping one for good", () => {
    it("S11 — takes the firing history with it, and a second delete is a 404", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);
      await prisma.exportScheduleRun.create({
        data: {
          scheduleId: created.id,
          dueAt: new Date(),
          status: "DELIVERED",
          objectKey: "exports/nightly/2026-09-13.csv",
          bytes: 4096,
        },
      });

      const removed = await remove(who.cookie, created.id);
      expect(removed.statusCode).toBe(204);
      expect(removed.body).toBe("");
      expect(await prisma.exportSchedule.count({ where: { id: created.id } })).toBe(0);
      // The runs go with it. A history pointing at a schedule nobody can read
      // is a row that outlives the only thing that explained it.
      expect(await prisma.exportScheduleRun.count({ where: { scheduleId: created.id } })).toBe(0);

      expectError(await remove(who.cookie, created.id), 404, "NOT_FOUND");
    });
  });

  describe("GET /admin/export-schedules/{id}/runs — what it has actually delivered", () => {
    it("S12 — newest first, the declared shape, and never a credential or a URL", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      const older = await prisma.exportScheduleRun.create({
        data: {
          scheduleId: created.id,
          dueAt: new Date("2026-09-01T02:00:00Z"),
          status: "DELIVERED",
          objectKey: "exports/nightly/2026-09-01.csv",
          bytes: 100,
        },
      });
      const newer = await prisma.exportScheduleRun.create({
        data: {
          scheduleId: created.id,
          dueAt: new Date("2026-09-02T02:00:00Z"),
          status: "FAILED",
          reason: "the far end refused the connection",
        },
      });

      const res = await runs(who.cookie, created.id);
      expect(res.statusCode).toBe(200);
      const rows = json<{ runs: { id: string; status: string; objectKey: string | null }[] }>(
        res,
      ).runs;
      expect(rows.map((row) => row.id)).toEqual([newer.id, older.id]);
      expect(Object.keys(rows[0]!).sort()).toEqual([
        "bytes",
        "dueAt",
        "finishedAt",
        "id",
        "objectKey",
        "reason",
        "reasonKey",
        "reasonParams",
        "startedAt",
        "status",
        "transferJobId",
      ]);
      // This endpoint answers "did it go", not "give me the file": an object key
      // an operator can look up at the far end, and no signed URL to fetch it
      // with. A URL here would be a second way to read an export, outside the
      // quota and outside the audit.
      expect(res.body).not.toMatch(/https?:\/\//);
      expect(res.body).not.toMatch(/v\d+:[A-Za-z0-9_-]{10,}/);
      // A FAILED run names a reason and does NOT disable the schedule — a
      // network failure is not a permission failure.
      expect(rows[0]!.status).toBe("FAILED");
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.isEnabled).toBe(true);
    });

    it("S13 — the runs of a schedule this caller may not read are a 404, not an empty list", async () => {
      const owner = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(owner.cookie, target.id);
      await prisma.exportScheduleRun.create({
        data: { scheduleId: created.id, dueAt: new Date(), status: "DELIVERED" },
      });

      const stranger = await operator(["orders:manage"]);
      const refused = await runs(stranger.cookie, created.id);
      // An empty list would answer 200 and confirm the schedule exists, which
      // is what the 404 on the read next door exists to refuse.
      expectError(refused, 404, "NOT_FOUND");
      expect(refused.body).toBe((await runs(stranger.cookie, `nope-${uid()}`)).body);
    });
  });

  describe("GET /admin/export-schedules/ — the standing instructions this caller may see", () => {
    it("S16 — narrows to the caller's own exporters, and answers 200 with nothing rather than 403", async () => {
      const owner = await operator(OWNER);
      const target = await destinationRow();
      const mine = await makeSchedule(owner.cookie, target.id);

      // The route declares no permission: a schedule's gate is its EXPORTER's,
      // and a route-level guard could only name one of them. So an
      // administrator with no relevant grant is not refused — there is nothing
      // here that is theirs to be refused.
      const stranger = await operator(["orders:manage"]);
      const theirs = await listAll(stranger.cookie);
      expect(theirs.statusCode).toBe(200);
      expect(json<{ schedules: Schedule[] }>(theirs).schedules).toEqual([]);

      // Non-vacuity, and the shape in one place: the owner sees exactly one,
      // and its key set is the declared contract rather than a few fields.
      const ours = json<{ schedules: Schedule[] }>(await listAll(owner.cookie)).schedules;
      expect(ours.map((row) => row.id)).toEqual([mine.id]);
      expect(Object.keys(ours[0]!).sort()).toEqual([
        "cadence",
        "columnKeys",
        "createdAt",
        "dayOfMonth",
        "dayOfWeek",
        "destination",
        "disabledAt",
        "disabledReason",
        "disabledReasonKey",
        "disabledReasonParams",
        "exporterKey",
        "filters",
        "format",
        "id",
        "includesPersonal",
        "isEnabled",
        "lastRunAt",
        "name",
        "nextRunAt",
        "reason",
        "sendAtMinute",
        "updatedAt",
      ]);
    });

    it("S17 — another organisation's schedules are absent, and its own owner still sees them", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(OWNER_ELSEWHERE, other.id);
      const theirTarget = await destinationRow(other.id);
      const foreign = json<{ schedule: Schedule }>(
        await app.inject({
          method: "POST",
          url: `${BASE}/`,
          headers: { cookie: theirs.cookie, "x-organization": other.key },
          payload: { ...body(), destinationId: theirTarget.id },
        }),
      ).schedule;

      const mine = await operator(OWNER);
      expect(json<{ schedules: Schedule[] }>(await listAll(mine.cookie)).schedules).toEqual([]);
      // Present, and readable by its owner — so the empty list is a narrowing.
      expect(await prisma.exportSchedule.count({ where: { id: foreign.id } })).toBe(1);

      // And deleting it from here is a 404 that does not delete it.
      expectError(await remove(mine.cookie, foreign.id), 404, "NOT_FOUND");
      expect(await prisma.exportSchedule.count({ where: { id: foreign.id } })).toBe(1);
    });
  });

  describe("the six together — the guard matrix", () => {
    it("S14 — a guest is 401 on all six, whatever the body", async () => {
      const owner = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(owner.cookie, target.id);

      const routes: [string, string, object | undefined][] = [
        ["GET", `${BASE}/`, undefined],
        ["POST", `${BASE}/`, { ...body(), destinationId: target.id }],
        ["GET", `${BASE}/${created.id}`, undefined],
        ["PATCH", `${BASE}/${created.id}`, { isEnabled: false }],
        ["DELETE", `${BASE}/${created.id}`, undefined],
        ["GET", `${BASE}/${created.id}/runs`, undefined],
      ];
      for (const [method, url, payload] of routes) {
        const res = await app.inject({
          method: method as "GET",
          url,
          ...(payload ? { payload } : {}),
        });
        expectError(res, 401, "UNAUTHORIZED");
      }
      // Nothing moved: a 401 that had already written is the failure a status
      // code cannot describe.
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(true);
      expect(await prisma.exportSchedule.count()).toBe(1);
    });

    it("S15 — no route here validates a query string, and that is not the locale rule", async () => {
      const who = await operator(OWNER);
      const target = await destinationRow();
      const created = await makeSchedule(who.cookie, target.id);

      // `validation.plugin.ts` injects an optional `locale` into every
      // querystring schema that does NOT declare one, so `?locale=` is accepted
      // API-wide and is never evidence of a missing guard. These six routes are
      // a third case: they declare NO querystring schema at all, so nothing
      // validates the query and an unknown key is accepted for a reason that
      // has nothing to do with the locale rule.
      //
      // Written down because the two facts are easy to conflate, and a scenario
      // author who expects `?bogus=1` to be a 400 would file a defect here.
      for (const query of ["?locale=fa", "?bogus=1", "?page=2"]) {
        expect((await listAll(who.cookie, query)).statusCode, query).toBe(200);
        expect((await getOne(who.cookie, created.id, query)).statusCode, query).toBe(200);
      }
      // And the body IS closed, so this is a statement about the query string
      // rather than about the surface being unvalidated.
      expectValidationError(await post(who.cookie, target.id, { nonsense: 1 }), "nonsense");
    });
  });
});
