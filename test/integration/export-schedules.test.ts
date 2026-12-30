import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";
import type {
  DeliveryRequest,
  DestinationDriver,
  ResolvedDestination,
} from "../../src/services/export/destinations/types.js";

/**
 * Recurring exports, end to end (M57 T57.10, #370).
 *
 * ## Every case here is about the SECOND firing
 *
 * A schedule is authority that outlives the moment somebody exercised it. The
 * first delivery is the easy one — the operator is at the keyboard, their
 * grants are what they think they are, and the exporter's columns are what they
 * just looked at. The interesting failures all happen later and all of them are
 * quiet: the file keeps arriving for somebody who should no longer receive it,
 * or it arrives with three columns missing and nothing in it says so, or it
 * stops arriving and nothing says that either.
 *
 * So the cases below take a schedule that was legitimately created, change one
 * thing about the world, and fire it again.
 *
 * ## The driver is REPLACED, never flagged
 *
 * No test may reach a bucket, and the guarantee for that is not a `dryRun` flag
 * inside `s3.ts` — a flag is one wrong environment away from being off where it
 * should be on. The recorder below is a whole driver, swapped through the same
 * registry seam `addTestExporters` uses, and it keeps the BYTES it was handed
 * so a case can assert what was actually in the file rather than what the row
 * says was in it. That distinction is the entire point of the AC3 case.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifySpy = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: notifySpy }));

const objects = new Map<string, Buffer>();
const storage = {
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { loseAuditRowsOf } = await import("../helpers/lost-audit.js");
const { asOperatorIn } = await import("../helpers/actors.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createExportDestination } =
  await import("../../src/services/export/destination.service.js");
const { createSchedule, fireExportSchedule, scanDueExportSchedules, SCHEDULED_EXPORTS_FEATURE } =
  await import("../../src/services/export/schedule.service.js");
const { setDestinationDriverForTests, resetDestinationDriversForTests } =
  await import("../../src/services/export/destinations/registry.js");
const { addTestExporters, getExporter, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { claimExportRun } =
  await import("../../src/repositories/export/export-schedule.repository.js");
const { withRequestContext } = await import("../../src/lib/request-context.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { listSchedulesFor, deleteSchedule, changeSchedule } =
  await import("../../src/services/export/schedule.service.js");
const { requireOwnExportSchedule } = await import("../../src/services/export/schedule-access.js");
const { deleteExportDestination } =
  await import("../../src/services/export/destination.service.js");
const { markTransferRunning } =
  await import("../../src/repositories/transfer/transfer-job.repository.js");

let app: FastifyInstance;

/** What the recorder kept from the last delivery it was asked to make. */
interface Delivered {
  destination: ResolvedDestination;
  key: string;
  body: string;
  /** The BYTE count, which is what the run row records — the file has a BOM. */
  bytes: number;
}
const delivered: Delivered[] = [];
/** Set to make the next delivery fail, the way an unreachable bucket does. */
let deliveryFailure: string | null = null;

const recorder: DestinationDriver = {
  kind: "S3",
  async deliver(destination: ResolvedDestination, request: DeliveryRequest) {
    if (deliveryFailure) throw new Error(deliveryFailure);
    const body = await collectStream(request.body);
    delivered.push({
      destination,
      key: request.key,
      body: body.toString("utf8"),
      bytes: body.length,
    });
    return { objectKey: request.key, bytes: body.length };
  },
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  resetDestinationDriversForTests();
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  delivered.length = 0;
  deliveryFailure = null;
  notifySpy.mockClear();
  setDestinationDriverForTests(recorder);
  await enableScheduledExports();
});

afterEach(() => {
  vi.clearAllMocks();
});

async function enableScheduledExports(enabled = true) {
  await prisma.featureFlag.upsert({
    where: { key: SCHEDULED_EXPORTS_FEATURE },
    create: { key: SCHEDULED_EXPORTS_FEATURE, enabled },
    update: { enabled },
  });
  await bustFeatureStatesCache();
}

let roleSequence = 0;

/** An admin holding EXACTLY these capabilities, and the role behind them. */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_sched_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    roleId: role.id,
    id: user.id,
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
      roleIds: [role.id] as readonly string[],
    },
  };
}

/**
 * Take a capability away from an operator's role and re-resolve them.
 *
 * This is the whole mechanism the AC2 and AC3 cases turn on: the schedule keeps
 * its row exactly as written, and only the world around it changes.
 */
async function revoke(who: Awaited<ReturnType<typeof operator>>, capability: Capability) {
  await prisma.roleCapability.deleteMany({ where: { roleId: who.roleId, capability } });
  await invalidateUser(who.id);
}

/** A routable literal, so no case here needs DNS — see `export-destinations.test.ts`. */
const PUBLIC_ENDPOINT = "https://93.184.216.34";

async function destination(
  who: Awaited<ReturnType<typeof operator>>,
  over: Record<string, unknown> = {},
) {
  return createExportDestination(
    {
      label: "Nightly archive",
      endpoint: PUBLIC_ENDPOINT,
      bucket: "archive",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "S3cr3t-Va1ue-Nobody-Should-See",
      ...over,
    } as never,
    { id: who.id, organizationId: ROOT_ORGANIZATION_ID, grants: [...who.actor.grants] },
  );
}

/** One customer with a name and an email, so a personal column has content. */
async function customer(email: string) {
  return prisma.user.create({
    data: { email, firstName: "Giulia", lastName: "Bruno", emailVerifiedAt: new Date() },
  });
}

interface ScheduleOver {
  columns?: string[] | null;
  reason?: string | null;
  cadence?: "DAILY" | "WEEKLY" | "MONTHLY";
  sendAtMinute?: number;
  name?: string;
  destinationId?: string;
}

async function schedule(
  who: Awaited<ReturnType<typeof operator>>,
  destinationId: string,
  over: ScheduleOver = {},
) {
  return createSchedule(
    {
      name: over.name ?? "Nightly customers",
      exporterKey: "people.customers",
      filters: {},
      presetId: null,
      columns: over.columns === undefined ? ["email", "firstName"] : over.columns,
      format: "csv",
      cadence: over.cadence ?? "DAILY",
      sendAtMinute: over.sendAtMinute ?? 120,
      dayOfWeek: null,
      dayOfMonth: null,
      destinationId: over.destinationId ?? destinationId,
      reason:
        over.reason === undefined ? "the nightly archive the finance team reconciles" : over.reason,
    },
    who.actor,
  );
}

/**
 * Claim and fire one occurrence, as the sweep and the worker do between them.
 *
 * `occurrence` shifts the DUE instant by whole days so a case can fire the same
 * schedule several times: `fireExportSchedule` does not advance `nextRunAt` —
 * the sweep does — and the claim key is the due instant, so firing twice
 * against the same one is correctly refused.
 */
async function fire(scheduleId: string, occurrence = 0, at = new Date()) {
  const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
  const dueAt = new Date(row.nextRunAt.getTime() + occurrence * 86_400_000);
  const run = await claimExportRun(scheduleId, dueAt);
  if (!run) throw new Error("the firing was already claimed");
  return { run, result: await fireExportSchedule(run.id, at, storage) };
}

const eventsSent = () => notifySpy.mock.calls.map((call) => call[0] as string);

describe("recurring exports (M57 T57.10, #370)", () => {
  describe("what a firing actually does", () => {
    it("builds a real transfer job through the same service a manual export uses (AC8)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("first@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);

      const { run, result } = await fire(created.id);

      expect(result.status).toBe("DELIVERED");
      const stored = await prisma.exportScheduleRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(stored.transferJobId).not.toBeNull();
      const job = await prisma.transferJob.findUniqueOrThrow({
        where: { id: stored.transferJobId! },
      });
      // The SAME table a manual export writes, in the same direction, with the
      // resolved column list on it — there is no second export path.
      expect(job.direction).toBe("EXPORT");
      expect(job.definitionKey).toBe("people.customers");
      expect(job.columnKeys).toEqual(["email", "firstName"]);
      // AC4: the stated purpose reaches the job, not only the schedule row.
      expect(job.reason).toBe("the nightly archive the finance team reconciles");
    });

    it("🔴 builds the file itself, so a worker taking the queued job cannot win it (F-248)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("raced@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      // The worker, live: it claims a queued job the moment it is queued and is
      // still building when the firing reaches its own run. A rendezvous, not a
      // delay: the claim is taken inside the `add` itself.
      const add = (queues.transferRunQueue as { add: ReturnType<typeof vi.fn> }).add;
      add.mockClear();
      add.mockImplementation(async (_name: string, data: { jobId: string }) => {
        await markTransferRunning(data.jobId, new Date());
      });

      try {
        const { result } = await fire(created.id);
        expect(result, "the firing's own run built the file").toMatchObject({
          status: "DELIVERED",
        });
        expect(add, "and nothing else was asked to build it").not.toHaveBeenCalled();
      } finally {
        add.mockReset();
      }
    });

    it("hands the driver the file, under a key naming the schedule and the day (AC8)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("second@people.test");
      const target = await destination(who, { pathPrefix: "exports/nightly" });
      const created = await schedule(who, target.id, { name: "Nightly customers" });

      const { run, result } = await fire(created.id);

      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.key).toMatch(/^exports\/nightly\/\d{4}-\d{2}-\d{2}-nightly-customers-/);
      expect(delivered[0]!.key).toContain(run.id);
      expect(delivered[0]!.body).toContain("second@people.test");
      const stored = await prisma.exportScheduleRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(stored.status).toBe("DELIVERED");
      expect(stored.objectKey).toBe(result.objectKey);
      expect(stored.bytes).toBe(delivered[0]!.bytes);
    });

    it("🔴 delivers no list of people when it cannot be recorded, and stays on (#356)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("unrecorded@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      loseAuditRowsOf("transfer.downloaded");
      try {
        const { result } = await fire(created.id);
        expect(result.status).toBe("FAILED");
      } finally {
        vi.restoreAllMocks();
      }
      expect(delivered).toHaveLength(0);
      const kept = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(kept.isEnabled).toBe(true);
    });

    it("leaves the local file to the ordinary retention sweep (AC10)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("third@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);

      const { run } = await fire(created.id);
      const stored = await prisma.exportScheduleRun.findUniqueOrThrow({ where: { id: run.id } });
      const job = await prisma.transferJob.findUniqueOrThrow({
        where: { id: stored.transferJobId! },
      });

      // Still there, and still carrying an expiry: a delivered copy is not a
      // reason to purge early, and an undelivered one is not a reason to keep
      // it for ever. Both halves of AC10 are this one assertion.
      expect(job.objectKey).not.toBeNull();
      expect(objects.has(job.objectKey!)).toBe(true);
      expect(job.expiresAt).not.toBeNull();
    });
  });

  describe("authority that outlives its holder", () => {
    it("disables rather than delivering when the creator loses the exporter (AC2)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("fourth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);

      await revoke(who, "users:manage");
      const { result } = await fire(created.id);

      // The DISABLING is asserted first, deliberately. Removing this re-check
      // does not leak anything — `requestExport` gates the export again one
      // layer in, so the firing merely fails — and a case that led with the
      // run's status would report that failure as though the guard had worked.
      // What is actually lost is the LOUDNESS: the schedule stays enabled and
      // fails silently every night for ever, which is the exact failure these
      // two columns exist to prevent.
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(false);
      expect(after.disabledReason).toContain("users.export");
      expect(after.disabledAt).not.toBeNull();
      expect(eventsSent()).toContain("export_schedule.disabled");
      expect(result.status).toBe("SKIPPED");
      expect(delivered).toHaveLength(0);
    });

    it("disables rather than NARROWING when the creator loses the personal columns (AC3)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("fifth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id, { columns: ["email", "status"] });
      expect(created.includesPersonal).toBe(true);

      await revoke(who, "personal_data:export");
      const { result } = await fire(created.id);

      // ⚠️ The load-bearing assertion is the FILE, not the flag. The tempting
      // implementation of this rule silently drops the personal columns and
      // delivers the rest, and every row-level assertion about the schedule
      // would still pass while a nightly file quietly lost its email column.
      // ⚠️ COMPLETENESS FIRST, and the direction matters. `not.toContain` would
      // be satisfied by exactly the file this rule exists to prevent — a
      // narrowed one, delivered, with the email column quietly gone. So the
      // assertion is the other way round: anything that WAS delivered has to be
      // the whole file. Under the narrowing implementation this fails naming
      // the missing personal value, which is the failure AC3 is about.
      for (const sent of delivered) expect(sent.body).toContain("fifth@people.test");
      // And in fact nothing was delivered at all.
      expect(delivered).toHaveLength(0);
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(false);
      expect(after.disabledReason).toContain("personal");
      expect(eventsSent()).toContain("export_schedule.disabled");
      expect(result.status).toBe("SKIPPED");
    });

    it("🔴 disables when the creator is no longer in the organisation, whatever they hold at the root (#222)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
      const target = await destination(who);
      const created = await schedule(who, target.id);
      // Made while they worked for the shop, which they no longer do.
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: { organizationId: shop.id },
      });

      const colleague = await asOperatorIn(app, shop, ["users:manage", "personal_data:export"]);
      const { email } = await prisma.user.findUniqueOrThrow({ where: { id: colleague.id } });

      const { result } = await fire(created.id);
      expect(result.status).toBe("SKIPPED");
      expect(delivered).toHaveLength(0);
      // Told: somebody of that organisation, who can set it up again.
      expect(notifySpy.mock.calls.find(([key]) => key === "export_schedule.disabled")?.[2]).toEqual(
        { organization: { id: shop.id, isRoot: false }, admin: [email] },
      );
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(false);
      expect(after.disabledReason).toContain("no longer holds");
    });

    it("🔴 pauses, rather than failing every night, when the creator loses the list the rows come from", async () => {
      // An exporter whose list is behind another capability than the export.
      const base = getExporter("people.customers")!;
      const split: typeof base = {
        ...base,
        key: "people.test_split",
        scope: { ...base.scope, listPermission: "orders.list" },
      };
      addTestExporters([split]);
      try {
        const who = await operator([
          "users:manage",
          "personal_data:export",
          "settings:manage",
          "orders:manage",
        ]);
        const target = await destination(who);
        const created = await schedule(who, target.id);
        await prisma.exportSchedule.update({
          where: { id: created.id },
          data: { exporterKey: split.key },
        });
        await revoke(who, "orders:manage");

        const { result } = await fire(created.id);
        expect(result.status).toBe("SKIPPED");
        expect(delivered).toHaveLength(0);
        const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
        expect(after.isEnabled).toBe(false);
        expect(after.disabledReason).toContain("orders.list");
      } finally {
        removeTestExporters([split.key]);
      }
    });

    it("keeps delivering when the creator's authority is unchanged (AC2, AC3 control)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("sixth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id, { columns: ["email", "status"] });

      // An unrelated capability going away must not disable anything — without
      // this the two cases above would pass against an implementation that
      // disabled on ANY change.
      await revoke(who, "media:manage" as Capability);
      const { result } = await fire(created.id);

      expect(result.status).toBe("DELIVERED");
      expect(delivered[0]!.body).toContain("sixth@people.test");
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(true);
    });

    it("delivers what it resolved, even after the preset it came from changes (AC1 of the bundle)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("seventh@people.test");
      const target = await destination(who);
      const preset = await prisma.exportColumnPreset.create({
        data: {
          ownerId: who.id,
          exporterKey: "people.customers",
          name: "Finance",
          columnKeys: ["email", "firstName"],
        },
      });
      const created = await createSchedule(
        {
          name: "From a preset",
          exporterKey: "people.customers",
          filters: {},
          presetId: preset.id,
          columns: null,
          format: "csv",
          cadence: "DAILY",
          sendAtMinute: 120,
          dayOfWeek: null,
          dayOfMonth: null,
          destinationId: target.id,
          reason: "reconciliation",
        },
        who.actor,
      );
      expect(created.columnKeys).toEqual(["email", "firstName"]);

      // The preset is edited to something else entirely, and then deleted.
      await prisma.exportColumnPreset.update({
        where: { id: preset.id },
        data: { columnKeys: ["status"] },
      });
      await prisma.exportColumnPreset.delete({ where: { id: preset.id } });

      const { result } = await fire(created.id);
      expect(result.status).toBe("DELIVERED");
      // What it delivers is what it resolved, once, under its creator.
      expect(delivered[0]!.body).toContain("Email");
      expect(delivered[0]!.body).toContain("seventh@people.test");
    });
  });

  describe("creating one", () => {
    it("refuses a personal column set with no stated reason (AC4)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);

      await expect(schedule(who, target.id, { reason: null })).rejects.toThrow();
      expect(await prisma.exportSchedule.count()).toBe(0);
    });

    it("accepts an impersonal column set with no reason (AC4 control)", async () => {
      const who = await operator(["users:manage", "settings:manage"]);
      const target = await destination(who);

      const created = await schedule(who, target.id, {
        columns: ["status", "locale"],
        reason: null,
      });
      expect(created.includesPersonal).toBe(false);
    });

    it("🔴 a schedule saved before F-247 with a needless reason still delivers", async () => {
      const who = await operator(["users:manage", "settings:manage"]);
      await customer("needless@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id, {
        columns: ["status", "locale"],
        reason: null,
      });
      // Written as the old save wrote it: a reason on an impersonal schedule.
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: { reason: "the nightly archive" },
      });

      const { result } = await fire(created.id);

      expect(result).toMatchObject({ status: "DELIVERED" });
    });

    it("refuses the same schedule twice, naming the first (AC7)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const first = await schedule(who, target.id);

      // A different NAME, everything else identical: two identical nightly
      // files read as a bug in the sender whatever they are called.
      await expect(schedule(who, target.id, { name: "Same thing again" })).rejects.toMatchObject({
        statusCode: 409,
      });
      try {
        await schedule(who, target.id, { name: "Same thing again" });
      } catch (error) {
        expect(JSON.stringify(error)).toContain(first.id);
      }
      expect(await prisma.exportSchedule.count()).toBe(1);
    });

    it("accepts a schedule that differs only in its destination (AC7 control)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const other = await destination(who, { label: "Second archive", bucket: "other" });
      await schedule(who, target.id);

      const second = await schedule(who, other.id, { name: "Nightly customers (second)" });
      expect(second.destinationId).toBe(other.id);
      expect(await prisma.exportSchedule.count()).toBe(2);
    });

    it("refuses a destination the creator cannot see (AC6)", async () => {
      const owner = await operator(["users:manage", "settings:manage"]);
      const target = await destination(owner);
      // A second operator who may run the export but holds nothing over
      // destinations: the id is real, and it is still a 404.
      const stranger = await operator(["users:manage"]);

      await expect(schedule(stranger, target.id)).rejects.toMatchObject({ statusCode: 403 });
      expect(await prisma.exportSchedule.count()).toBe(0);
    });

    it("refuses an exporter the creator may not run (AC6) — with the catalogue's 404", async () => {
      const who = await operator(["settings:manage"]);
      const target = await destination(who);

      // 🔴 404 rather than 403 (#1004's rule). The exporter catalogue is
      // filtered by grants, so confirming the key here would hand back what the
      // list withheld. Note the contrast with the test above: a destination the
      // caller cannot see is a 403 about a row they may not touch, which is a
      // different question from which exporters exist.
      await expect(schedule(who, target.id)).rejects.toMatchObject({
        statusCode: 404,
        messageKey: "transfer.unknown_definition",
      });
      expect(await prisma.exportSchedule.count()).toBe(0);
    });
  });

  describe("firing twice", () => {
    it("claims a firing by insert, so a repeated sweep delivers once (AC12)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("eighth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const enqueued: string[] = [];
      const due = (await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } }))
        .nextRunAt;
      const push = (id: string) => {
        enqueued.push(id);
        return Promise.resolve();
      };

      // The SAME instant twice, which is what a worker that restarts mid-tick
      // produces. The second sweep must find nothing to claim.
      const first = await scanDueExportSchedules(due, push);
      const second = await scanDueExportSchedules(due, push);

      expect(first.claimed).toBe(1);
      expect(second.claimed).toBe(0);
      expect(enqueued).toHaveLength(1);
      expect(await prisma.exportScheduleRun.count({ where: { scheduleId: created.id } })).toBe(1);
    });

    it("refuses a second claim on the same instant even when the first is uncommitted (AC12)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });

      // The staged-transaction recipe: a holder inserts the claim and does NOT
      // commit, the second claim blocks on the unique index, the holder
      // commits, and the blocked insert then fails. The catch is what turns
      // that into "somebody else has it" rather than a crashed sweep.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holderId = "";
      const holder = prisma.$transaction(async (tx) => {
        const claim = await tx.exportScheduleRun.create({
          data: { scheduleId: created.id, dueAt: row.nextRunAt },
        });
        holderId = claim.id;
        await held;
      });
      // Give the holder its insert before the racer starts.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const racer = claimExportRun(created.id, row.nextRunAt);
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      await holder;

      await expect(racer).resolves.toBeNull();
      const runs = await prisma.exportScheduleRun.findMany({ where: { scheduleId: created.id } });
      expect(runs).toHaveLength(1);
      expect(runs[0]!.id).toBe(holderId);
    });

    it("advances the next firing so a long delivery is not re-claimed (AC12)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const before = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });

      await scanDueExportSchedules(before.nextRunAt, () => Promise.resolve());

      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.nextRunAt.getTime()).toBeGreaterThan(before.nextRunAt.getTime());
    });
  });

  describe("an enqueue that fails after the claim", () => {
    it("🔴 F-565: puts the firing back, so the next sweep tries again", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const due = (await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } }))
        .nextRunAt;

      const broken = await scanDueExportSchedules(due, () =>
        Promise.reject(new Error("redis down")),
      );

      expect(broken.enqueued).toBe(0);
      // Nothing is left PENDING for ever, and the schedule is due at the same
      // instant as before the failed sweep.
      expect(
        await prisma.exportScheduleRun.count({ where: { scheduleId: created.id } }),
        "a claimed run with no job behind it",
      ).toBe(0);
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.nextRunAt.getTime()).toBe(due.getTime());

      const enqueued: string[] = [];
      const retry = await scanDueExportSchedules(due, (id) => {
        enqueued.push(id);
        return Promise.resolve();
      });
      expect(retry.enqueued).toBe(1);
      expect(enqueued).toHaveLength(1);
    });

    it("a failing enqueue for one schedule does not stop the sweep for the next", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      await schedule(who, target.id, { name: "A", sendAtMinute: 100 });
      await schedule(who, target.id, { name: "B", sendAtMinute: 200 });
      const due = new Date(Date.now() + 3 * 86_400_000);
      let calls = 0;

      const report = await scanDueExportSchedules(due, () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error("redis down")) : Promise.resolve();
      });

      expect(calls).toBe(2);
      expect(report.enqueued).toBe(1);
      expect(await prisma.exportScheduleRun.count()).toBe(1);
    });
  });

  describe("one scope rule for the list and the open (F-566)", () => {
    it("🔴 F-566: a schedule of another organisation that the list shows opens, and one the list hides does not", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const other = await prisma.organization.create({
        data: { key: `f566-${process.pid}`, name: "Other" },
      });
      await prisma.exportSchedule.update({
        where: { id: created.id },
        data: { organizationId: other.id },
      });
      const everywhere = {
        ...who.actor,
        grants: [...who.actor.grants, "export_destinations.list:all_orgs"],
      };

      // The control: the list of the cross-organisation caller shows it, and the
      // list of the ordinary caller does not.
      expect((await listSchedulesFor(everywhere)).map((row) => row.id)).toEqual([created.id]);
      expect(await listSchedulesFor(who.actor)).toEqual([]);

      await expect(requireOwnExportSchedule(created.id, everywhere)).resolves.toMatchObject({
        id: created.id,
      });
      await expect(requireOwnExportSchedule(created.id, who.actor)).rejects.toMatchObject({
        statusCode: 404,
      });
      // A list grant is a reading reach: it does not delete another organisation's schedule.
      await expect(deleteSchedule(created.id, everywhere)).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(await prisma.exportSchedule.count({ where: { id: created.id } })).toBe(1);
    });
  });

  describe("when the far end is down", () => {
    it("fails the run, keeps the schedule enabled and retries (AC9)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("ninth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      deliveryFailure = "connect ETIMEDOUT 93.184.216.34:443";

      const { run, result } = await fire(created.id);

      expect(result.status).toBe("FAILED");
      const stored = await prisma.exportScheduleRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(stored.status).toBe("FAILED");
      expect(stored.reason).toContain("ETIMEDOUT");
      // A network failure is not a permission failure: one bad night must not
      // switch off an archive nobody looks at for a month.
      const after = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.isEnabled).toBe(true);
      expect(after.disabledReason).toBeNull();
      expect(eventsSent()).not.toContain("export_schedule.failing");
    });

    it("raises a notification after three consecutive failures, not before (AC9)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("tenth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      deliveryFailure = "connect ETIMEDOUT 93.184.216.34:443";

      await fire(created.id, 0);
      await fire(created.id, 1);
      expect(eventsSent()).not.toContain("export_schedule.failing");
      await fire(created.id, 2);

      expect(eventsSent()).toContain("export_schedule.failing");
      expect(await prisma.exportScheduleRun.count({ where: { status: "FAILED" } })).toBe(3);
    });

    it("forgets the failure streak once a delivery succeeds (AC9)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("eleventh@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);

      deliveryFailure = "connect ETIMEDOUT 93.184.216.34:443";
      await fire(created.id, 0);
      await fire(created.id, 1);
      deliveryFailure = null;
      await fire(created.id, 2);
      deliveryFailure = "connect ETIMEDOUT 93.184.216.34:443";
      await fire(created.id, 3);

      // Three failures in the table but not three in a ROW — a streak counted
      // over all time would page somebody about a schedule that is working.
      expect(await prisma.exportScheduleRun.count({ where: { status: "FAILED" } })).toBe(3);
      expect(eventsSent()).not.toContain("export_schedule.failing");
    });
  });

  describe("the kill switch", () => {
    it("stops every firing and says why (AC11)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("twelfth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      await enableScheduledExports(false);

      const report = await scanDueExportSchedules(new Date(Date.now() + 86_400_000 * 2), () =>
        Promise.resolve(),
      );

      expect(report.claimed).toBe(0);
      // Not silence: a switch whose effect is indistinguishable from "nothing
      // was due" is one nobody can tell is on.
      expect(report.skipped).toContain(SCHEDULED_EXPORTS_FEATURE);
      expect(await prisma.exportScheduleRun.count()).toBe(0);
      expect(delivered).toHaveLength(0);
      expect(
        await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } }),
      ).toMatchObject({ isEnabled: true });
    });

    it("stops a firing already claimed before the switch went off (AC11)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("thirteenth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      const run = await claimExportRun(created.id, row.nextRunAt);
      await enableScheduledExports(false);

      const result = await fireExportSchedule(run!.id, new Date(), storage);

      expect(result.status).toBe("SKIPPED");
      expect(delivered).toHaveLength(0);
    });

    it("refuses to create one while the switch is off (AC11)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      await enableScheduledExports(false);

      await expect(schedule(who, target.id)).rejects.toMatchObject({ statusCode: 400 });
    });
  });

  describe("when it fires", () => {
    it("counts the time from midnight in the REPORTING timezone (AC13)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      await prisma.setting.create({
        data: {
          key: "reports_timezone",
          group: "reports",
          label: "Reporting timezone",
          type: "TEXT",
          value: "Asia/Tehran",
        },
      });

      const created = await schedule(who, target.id, { sendAtMinute: 120 });

      // 02:00 in Tehran, whatever that is in UTC — asserted by asking the zone
      // rather than by hard-coding an offset, so the case survives the clocks
      // changing.
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Tehran",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(created.nextRunAt);
      expect(parts).toBe("02:00");
    });

    it("switching one back on recomputes its next firing from now (AC11)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const { changeSchedule } = await import("../../src/services/export/schedule.service.js");

      await changeSchedule(created.id, { isEnabled: false }, who.actor);
      const off = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(off.disabledReason).not.toBeNull();

      const back = await changeSchedule(created.id, { isEnabled: true }, who.actor);
      expect(back.isEnabled).toBe(true);
      expect(back.disabledReason).toBeNull();
      expect(back.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe("the endpoints", () => {
    it("lists only the schedules whose exporter this caller may run", async () => {
      const owner = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(owner);
      await schedule(owner, target.id);
      const stranger = await operator(["orders:manage"]);

      const mine = await app.inject({
        method: "GET",
        url: "/admin/export-schedules",
        headers: { cookie: owner.cookie },
      });
      const theirs = await app.inject({
        method: "GET",
        url: "/admin/export-schedules",
        headers: { cookie: stranger.cookie },
      });

      expect(mine.statusCode).toBe(200);
      expect(mine.json().schedules).toHaveLength(1);
      expect(theirs.statusCode).toBe(200);
      expect(theirs.json().schedules).toEqual([]);
    });

    it("answers 404 for a schedule whose exporter this caller may not run", async () => {
      const owner = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(owner);
      const created = await schedule(owner, target.id);
      const stranger = await operator(["orders:manage"]);

      const response = await app.inject({
        method: "GET",
        url: `/admin/export-schedules/${created.id}`,
        headers: { cookie: stranger.cookie },
      });

      // 404 rather than 403: the surface does not confirm what the catalogue
      // withheld.
      expect(response.statusCode).toBe(404);
    });

    it("returns the firing history with no credential in it", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("fourteenth@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);
      await fire(created.id);

      const response = await app.inject({
        method: "GET",
        url: `/admin/export-schedules/${created.id}/runs`,
        headers: { cookie: who.cookie },
      });

      expect(response.statusCode).toBe(200);
      const runs = response.json().runs as Record<string, unknown>[];
      expect(runs).toHaveLength(1);
      expect(runs[0]!.status).toBe("DELIVERED");
      expect(runs[0]!.objectKey).toBeTruthy();
      expect(response.body).not.toContain("S3cr3t-Va1ue-Nobody-Should-See");
      expect(response.body).not.toContain("AKIAEXAMPLE");
    });

    it("is 401 to a guest on every route", async () => {
      const routes: [string, string][] = [
        ["GET", "/admin/export-schedules"],
        ["POST", "/admin/export-schedules"],
        ["GET", "/admin/export-schedules/anything"],
        ["PATCH", "/admin/export-schedules/anything"],
        ["DELETE", "/admin/export-schedules/anything"],
        ["GET", "/admin/export-schedules/anything/runs"],
      ];
      for (const [method, url] of routes) {
        const response = await app.inject({ method: method as "GET", url, payload: {} });
        expect(`${method} ${url} → ${response.statusCode}`).toBe(`${method} ${url} → 401`);
      }
    });

    it("🔴 #349: delivers to the destination it was pointed at last, and to no other", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const other = await destination(who, { label: "Elsewhere", bucket: "elsewhere" });
      const created = await schedule(who, target.id);

      const response = await app.inject({
        method: "PATCH",
        url: `/admin/export-schedules/${created.id}`,
        headers: { cookie: who.cookie },
        payload: { destinationId: other.id },
      });
      expect(response.statusCode, response.body).toBe(200);
      await fire(created.id);
      expect(delivered.map((one) => one.destination.bucket)).toEqual(["elsewhere"]);
    });

    it("audits the creation with the stated reason (AC4)", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);

      const response = await app.inject({
        method: "POST",
        url: "/admin/export-schedules",
        headers: { cookie: who.cookie },
        payload: {
          name: "Audited nightly",
          exporterKey: "people.customers",
          columns: ["email"],
          cadence: "DAILY",
          destinationId: target.id,
          reason: "the finance reconciliation",
        },
      });

      expect(response.statusCode).toBe(201);
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: "export_schedule.create" },
      });
      expect(entry.targetId).toBe(response.json().schedule.id);
      expect(JSON.stringify(entry.metadata)).toContain("the finance reconciliation");
    });
  });

  describe("an exporter this instance does not run (M72 T72.2 AC4)", () => {
    // The customer export is commerce's: an instance running content alone
    // does not have it, and a schedule written while it did outlives that.
    const contentOnly = composeUnits(selectModules(["content"]).units);
    const withoutCommerce = <T>(fn: () => Promise<T>) =>
      withRequestContext({ installedComposition: contentOnly }, fn);

    it("skips each firing with the reason, leaves the schedule enabled, and resumes with its module", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      await customer("resumed@people.test");
      const target = await destination(who);
      const created = await schedule(who, target.id);

      for (const occurrence of [0, 1]) {
        const { run, result } = await withoutCommerce(() => fire(created.id, occurrence));
        expect(result.status).toBe("SKIPPED");
        const stored = await prisma.exportScheduleRun.findUniqueOrThrow({ where: { id: run.id } });
        expect(stored.status).toBe("SKIPPED");
        expect(stored.reason).toBe(
          'the exporter "people.customers" is not installed on this instance: its module is ' +
            "not enabled, or the exporter was removed",
        );
      }
      expect(delivered).toEqual([]);
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.isEnabled).toBe(true);
      expect(row.disabledReason).toBeNull();
      expect(eventsSent()).not.toContain("export_schedule.disabled");

      const { result } = await fire(created.id, 2);
      expect(result.status).toBe("DELIVERED");
    });

    it("leaves the schedule out of the list rather than failing it", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);

      const listed = await withoutCommerce(() => listSchedulesFor(who.actor));
      expect(listed.map((row) => row.id)).not.toContain(created.id);
      expect((await listSchedulesFor(who.actor)).map((row) => row.id)).toContain(created.id);
    });

    it("🔴 #349: its creator, and whoever may delete its destination, still read, pause and delete it", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const keeper = await operator(["settings:manage"]);
      const stranger = await operator(["users:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);

      await withoutCommerce(async () => {
        for (const { actor } of [who, keeper]) {
          expect((await requireOwnExportSchedule(created.id, actor)).id).toBe(created.id);
        }
        await expect(requireOwnExportSchedule(created.id, stranger.actor)).rejects.toMatchObject({
          statusCode: 404,
        });
        expect(
          (await changeSchedule(created.id, { isEnabled: false }, keeper.actor)).isEnabled,
        ).toBe(false);
        // On again asks for the exporter, which is not here.
        await expect(
          changeSchedule(created.id, { isEnabled: true }, who.actor),
        ).rejects.toMatchObject({
          statusCode: 404,
          messageKey: "transfer.unknown_definition",
        });
        await deleteSchedule(created.id, keeper.actor);
        await deleteExportDestination(target.id, {
          ...keeper.actor,
          grants: [...keeper.actor.grants],
        });
      });
      expect(await prisma.exportDestination.count()).toBe(0);
    });
  });

  describe("a destination that schedules hold (#349)", () => {
    it("🔴 names the ones the operator may open, and only counts the others", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const keeper = await operator(["settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      const refusal = (actor: typeof who.actor) =>
        deleteExportDestination(target.id, { ...actor, grants: [...actor.grants] }).then(
          () => null,
          (error: { messageKey: string; details: unknown }) => error,
        );

      expect(await refusal(who.actor)).toMatchObject({
        messageKey: "transfer.destination.in_use",
        details: {
          total: 1,
          hidden: 0,
          schedules: [
            {
              id: created.id,
              name: created.name,
              exporterKey: "people.customers",
              installed: true,
            },
          ],
        },
      });
      const blind = await refusal(keeper.actor);
      expect(blind!.details).toEqual({ total: 1, hidden: 1, schedules: [] });
      expect(await prisma.exportDestination.count()).toBe(1);
    });
  });

  describe("switching a schedule on (#349)", () => {
    it("🔴 is refused while its creator no longer holds what it needs, and it stays off", async () => {
      const who = await operator(["users:manage", "personal_data:export", "settings:manage"]);
      const colleague = await operator(["users:manage", "settings:manage"]);
      const target = await destination(who);
      const created = await schedule(who, target.id);
      await changeSchedule(created.id, { isEnabled: false }, colleague.actor);
      expect(
        (await changeSchedule(created.id, { isEnabled: true }, colleague.actor)).isEnabled,
      ).toBe(true);
      await changeSchedule(created.id, { isEnabled: false }, colleague.actor);

      await revoke(who, "personal_data:export");
      await expect(
        changeSchedule(created.id, { isEnabled: true }, colleague.actor),
      ).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "transfer.schedule.creator_lacks_right",
      });
      const row = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.isEnabled).toBe(false);
    });
  });
});
