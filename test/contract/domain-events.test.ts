import type { Job } from "bullmq";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { domainEventQueue } from "../../src/lib/queue/queues.js";
import { onDomainEventJobFailed } from "../../src/lib/queue/workers/domain-event.worker.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { buildModuleRegistry } from "../../src/modules/registry.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  defineDomainEvent,
  defineEventHandler,
  payloadProperties,
  type DomainEvent,
} from "../../src/services/events/define.js";
import {
  DELIVER_JOB,
  DELIVERY_ATTEMPTS,
  DELIVERY_BACKOFF_MS,
  DISPATCH_JOB,
  deliveryIdOf,
  dispatchPending,
  processDomainEventJob,
  type DeliveryJobData,
} from "../../src/services/events/dispatch.js";
import { emit } from "../../src/services/events/emit.js";
import { notify } from "../../src/services/notifications/notify.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { purgeJobs, runPurgeJob } from "../../src/services/retention/registry.js";
import { retentionOf } from "../../src/services/retention/policy.js";
import {
  SAMPLE_EVENT_EFFECTS,
  SAMPLE_EVENT_RUNS,
  sampleProbeHandler,
  sampleProbeRecorded,
} from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { prisma, resetDatabase } from "../helpers/db.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * Domain events (M76 T76.3): the outbox, its dispatcher, the deliveries, and
 * the two slots a unit fills, `domainEvents` and `eventHandlers`.
 *
 * The queue is the real one. A delivery is read back from it and run through
 * the worker's own processor, so what is asserted is what a worker would do
 * with the job the dispatcher wrote, never a double of either.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

/** The first-party modules and the sample, which states a fact and reacts to it. */
const WITH_SAMPLE = compose(sampleModule);

/** The sample known and off: its event exists, and is not emitted; its handler does not run. */
const SAMPLE_OFF = (() => {
  const registry = buildModuleRegistry(MODULES.kernel, [...MODULES.modules, sampleModule]);
  const selection = selectModules([...FIRST_PARTY], registry);
  return composeUnits(selection.units, selection.known);
})();

const here = <T>(fn: () => T, composition: Composition = WITH_SAMPLE): T =>
  runInComposition(composition, fn);

const outbox = () =>
  prisma.domainEventOutbox.findMany({ orderBy: [{ occurredAt: "asc" }, { id: "asc" }] });

/** Run a job the dispatcher enqueued through the worker's processor, as its `attempt`-th try. */
async function work(id: string, composition: Composition = WITH_SAMPLE, attempt = 1) {
  const job = await domainEventQueue.getJob(id);
  if (!job) throw new Error(`no job ${id} on the queue`);
  const tried = { ...job.asJSON(), id: job.id, name: job.name, data: job.data } as unknown as Job;
  Object.assign(tried, { attemptsMade: attempt - 1, opts: job.opts });
  await here(() => processDomainEventJob(tried), composition);
  return job;
}

beforeEach(async () => {
  await resetDatabase();
  await domainEventQueue.obliterate({ force: true });
  SAMPLE_EVENT_EFFECTS.clear();
  SAMPLE_EVENT_RUNS.length = 0;
  vi.mocked(notify).mockClear();
});

afterAll(async () => {
  await domainEventQueue.obliterate({ force: true });
});

describe("an event commits with its data, or not at all (AC1)", () => {
  it("delivers nothing of a transaction that rolled back", async () => {
    await expect(
      here(() =>
        prisma.$transaction(async (tx) => {
          await emit(tx, sampleProbeRecorded, { probeId: "rolled-back" });
          throw new Error("the emitter failed after stating the fact");
        }),
      ),
    ).rejects.toThrow("the emitter failed");

    expect(await outbox()).toEqual([]);
    expect(await here(() => dispatchPending())).toEqual({ claimed: 0, enqueued: 0 });
    expect(await domainEventQueue.getJobCounts()).toMatchObject({ waiting: 0, delayed: 0 });
    expect(SAMPLE_EVENT_RUNS).toEqual([]);
  });

  it("delivers a committed event to each handler once", async () => {
    await here(() =>
      prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "p-7" })),
    );
    const [row] = await outbox();
    expect(row).toMatchObject({ eventKey: "sample.probe.recorded", dispatchedAt: null });

    expect(await here(() => dispatchPending())).toEqual({ claimed: 1, enqueued: 1 });
    const id = deliveryIdOf(row!.id, sampleProbeHandler.key);
    await work(id);

    expect(SAMPLE_EVENT_RUNS).toEqual([id]);
    expect(SAMPLE_EVENT_EFFECTS.get(id)).toBe("p-7");
    expect((await outbox())[0]!.dispatchedAt).toBeInstanceOf(Date);
    // Stamped, so the next pass claims nothing and enqueues nothing more.
    expect(await here(() => dispatchPending())).toEqual({ claimed: 0, enqueued: 0 });
  });

  it("is not seen by the dispatcher before the emitter commits", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const wrote = new Promise<void>((resolve) => (written = resolve));
    const emitter = here(() =>
      prisma.$transaction(async (tx) => {
        await emit(tx, sampleProbeRecorded, { probeId: "in-flight" });
        written();
        await held;
      }),
    );
    await wrote;
    // The row is written and its transaction is open: nothing committed yet.
    expect(await here(() => dispatchPending())).toEqual({ claimed: 0, enqueued: 0 });
    release();
    await emitter;
    expect(await here(() => dispatchPending())).toEqual({ claimed: 1, enqueued: 1 });
  });
});

describe("a handler that fails (AC2)", () => {
  const failing = defineEventHandler(sampleProbeRecorded, {
    key: "probe_events.alwaysFails",
    description: "Throws on every delivery.",
    handle: () => Promise.reject(new Error("the handler's own words\nand a stack nobody mails")),
  });
  const SEEN: string[] = [];
  const steady = defineEventHandler(sampleProbeRecorded, {
    key: "probe_events.steady",
    description: "Records the probe.",
    handle: (payload) => {
      SEEN.push(payload.probeId);
      return Promise.resolve();
    },
  });
  const probe = defineModule({
    id: "probe_events",
    label: "Probe events",
    description: "Two reactions to the sample's fact, one of which always fails.",
    dependsOn: ["sample"],
    contributes: { eventHandlers: [failing, steady] },
  });
  const composition = compose(sampleModule, probe);

  it("is retried with backoff, as its own job, and leaves the other handlers alone", async () => {
    SEEN.length = 0;
    await here(
      () => prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "p-2" })),
      composition,
    );
    expect(await here(() => dispatchPending(), composition)).toEqual({ claimed: 1, enqueued: 3 });
    const [row] = await outbox();

    const job = await domainEventQueue.getJob(deliveryIdOf(row!.id, failing.key));
    expect(job!.name).toBe(DELIVER_JOB);
    expect(job!.opts).toMatchObject({
      attempts: DELIVERY_ATTEMPTS,
      backoff: { type: "exponential", delay: DELIVERY_BACKOFF_MS },
      removeOnFail: false,
    });

    await expect(work(deliveryIdOf(row!.id, failing.key), composition)).rejects.toThrow(
      "the handler's own words",
    );
    await work(deliveryIdOf(row!.id, steady.key), composition);
    await work(deliveryIdOf(row!.id, sampleProbeHandler.key), composition);
    expect(SEEN).toEqual(["p-2"]);
    expect(SAMPLE_EVENT_EFFECTS.size).toBe(1);
  });

  const failed = (attemptsMade: number, name = DELIVER_JOB) =>
    ({
      id: "outbox-1/probe_events.alwaysFails",
      name,
      attemptsMade,
      opts: { attempts: DELIVERY_ATTEMPTS },
      data: {
        outboxId: "outbox-1",
        eventKey: "sample.probe.recorded",
        handlerKey: "probe_events.alwaysFails",
        payload: { probeId: "never-mailed" },
        occurredAt: new Date().toISOString(),
      } satisfies DeliveryJobData,
    }) as unknown as Job;
  const error = new Error("the handler's own words\nand a stack nobody mails");

  it("says nothing to ops while the queue will still retry it", async () => {
    await onDomainEventJobFailed(failed(DELIVERY_ATTEMPTS - 1), error);
    expect(notify).not.toHaveBeenCalled();
  });

  it("tells ops once it is dead, naming the event and the handler and never the payload", async () => {
    await onDomainEventJobFailed(failed(DELIVERY_ATTEMPTS), error);
    expect(notify).toHaveBeenCalledTimes(1);
    const [key, context] = vi.mocked(notify).mock.calls[0]!;
    expect(key).toBe("system.event_delivery_failed");
    expect(context).toMatchObject({
      eventKey: "sample.probe.recorded",
      handlerKey: "probe_events.alwaysFails",
      deliveryId: "outbox-1/probe_events.alwaysFails",
      attempts: String(DELIVERY_ATTEMPTS),
      error: "the handler's own words",
    });
    expect(JSON.stringify(context)).not.toContain("never-mailed");
  });

  it("does not report a failed dispatch as a dead delivery: its schedule runs it again", async () => {
    await onDomainEventJobFailed(failed(1, DISPATCH_JOB), error);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("the same delivery twice (AC3)", () => {
  it("leaves one effect when a worker dies after handling and before the ack", async () => {
    await here(() =>
      prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "p-3" })),
    );
    await here(() => dispatchPending());
    const [row] = await outbox();
    const id = deliveryIdOf(row!.id, sampleProbeHandler.key);

    // The handler ran, and the worker died before the queue heard of it: the
    // job is still there, and is run again, as the queue does with a stalled one.
    await work(id);
    await work(id, WITH_SAMPLE, 2);

    expect(SAMPLE_EVENT_RUNS).toEqual([id, id]);
    expect([...SAMPLE_EVENT_EFFECTS]).toEqual([[id, "p-3"]]);
  });

  it("collapses a second dispatch of the same row onto the job it already has", async () => {
    await here(() =>
      prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "p-4" })),
    );
    await here(() => dispatchPending());
    // The stamp is lost, as when the dispatcher's transaction rolls back after
    // its enqueue: the row is claimed again.
    await prisma.domainEventOutbox.updateMany({ data: { dispatchedAt: null } });
    await here(() => dispatchPending());
    const counts = await domainEventQueue.getJobCounts();
    expect((counts.waiting ?? 0) + (counts.delayed ?? 0) + (counts.active ?? 0)).toBe(1);
  });
});

describe("a payload its event's schema refuses (AC4)", () => {
  it("fails the emitter's transaction, and nothing of it is kept", async () => {
    await expect(
      here(() =>
        prisma.$transaction(async (tx) => {
          await emit(tx, sampleProbeRecorded, { probeId: "valid-and-rolled-back" });
          await emit(tx, sampleProbeRecorded, { probeId: 7 } as never);
        }),
      ),
    ).rejects.toThrow(/payload of "sample\.probe\.recorded" is not what its schema describes/);
    expect(await outbox()).toEqual([]);
  });

  it("refuses a property the schema does not declare", async () => {
    await expect(
      here(() =>
        prisma.$transaction((tx) =>
          emit(tx, sampleProbeRecorded, { probeId: "p", note: "extra" } as never),
        ),
      ),
    ).rejects.toThrow(/not what its schema describes/);
  });
});

describe("a module that is off (AC5)", () => {
  it("emits none of its events, and says nothing", async () => {
    await here(
      () => prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "off" })),
      SAMPLE_OFF,
    );
    expect(await outbox()).toEqual([]);
  });

  it("runs none of its handlers, for a delivery enqueued while it ran", async () => {
    await here(() =>
      prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId: "p-5" })),
    );
    await here(() => dispatchPending());
    const [row] = await outbox();
    await work(deliveryIdOf(row!.id, sampleProbeHandler.key), SAMPLE_OFF);
    expect(SAMPLE_EVENT_RUNS).toEqual([]);
  });

  it("refuses an event no unit known here declares: that is the emitter's mistake", async () => {
    const stray = defineDomainEvent<{ id: string }>({
      key: "nowhere.thing.happened",
      since: "1.0.0",
      description: "Declared by nobody.",
      schema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: { type: "string", maxLength: 64 } },
      },
    });
    await expect(
      here(() => prisma.$transaction((tx) => emit(tx, stray, { id: "x" }))),
    ).rejects.toThrow(/declared by no unit this process knows/);
  });
});

const PAYLOAD = (properties: Record<string, unknown>): DomainEvent["schema"] => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const eventOf = (key: string, schema: DomainEvent["schema"] = PAYLOAD({})) => ({
  key,
  since: "1.0.0",
  description: "A probe.",
  schema,
});

describe("🔒 a payload carries ids and the minimum fields (AC6)", () => {
  /** What the privacy registry says identifies a person, less the keys that only point at one. */
  const personalColumns = () =>
    new Set(
      Object.values(here(() => personalData()))
        .flatMap((entry) =>
          entry.holds === "personal"
            ? [...(entry.columns ?? []), ...(entry.personalColumns ?? [])]
            : [],
        )
        .filter((column) => !/id$/i.test(column))
        .map((column) => column.toLowerCase()),
    );

  it("reads a population: the registry names personal columns, and events are composed", () => {
    expect(personalColumns().size).toBeGreaterThan(20);
    expect(WITH_SAMPLE.slot<DomainEvent>("domainEvents").entries.length).toBeGreaterThan(0);
  });

  it("no composed event declares a column the privacy registry calls personal", () => {
    const personal = personalColumns();
    const offenders = WITH_SAMPLE.slot<DomainEvent>("domainEvents").entries.flatMap((event) =>
      payloadProperties(event.schema)
        .filter((property) => personal.has(property.toLowerCase()))
        .map((property) => `${event.key}: ${property}`),
    );
    expect(offenders).toEqual([]);
  });

  it("refuses a credential or a person's field where the event is defined", () => {
    for (const property of ["email", "phone", "token", "firstName", "ipAddress"]) {
      expect(() =>
        defineDomainEvent(
          eventOf("probe_events.x.y", PAYLOAD({ [property]: { type: "string", maxLength: 9 } })),
        ),
      ).toThrow(`its payload declares "${property}"`);
    }
  });

  it("refuses one nested in the payload, too", () => {
    const nested = PAYLOAD({ buyer: PAYLOAD({ email: { type: "string", maxLength: 9 } }) });
    expect(() => defineDomainEvent(eventOf("probe_events.x.y", nested))).toThrow(
      'its payload declares "email"',
    );
  });
});

describe("the outbox is pruned by the retention sweep (AC7)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const job = () => here(() => purgeJobs().find((entry) => entry.model === "DomainEventOutbox"));

  it("declares a policy and a job measured from the dispatch", () => {
    expect(here(() => retentionOf("DomainEventOutbox"))).toMatchObject({ class: "purgeable" });
    expect(job()).toMatchObject({ key: "domain_event_outbox", column: "dispatchedAt" });
  });

  it("removes a row dispatched past the window, and never one still waiting", async () => {
    const old = new Date(Date.now() - 60 * DAY);
    await prisma.domainEventOutbox.createMany({
      data: [
        {
          id: "dispatched-long-ago",
          eventKey: "a.b.c",
          payload: {},
          occurredAt: old,
          dispatchedAt: old,
        },
        {
          id: "dispatched-today",
          eventKey: "a.b.c",
          payload: {},
          occurredAt: old,
          dispatchedAt: new Date(),
        },
        { id: "waiting-since-long-ago", eventKey: "a.b.c", payload: {}, occurredAt: old },
      ],
    });
    const result = await here(() => runPurgeJob(job()!));
    expect(result.deleted).toBe(1);
    expect((await outbox()).map((row) => row.id).sort()).toEqual([
      "dispatched-today",
      "waiting-since-long-ago",
    ]);
  });
});

describe("what the composition refuses", () => {
  const probe = (contributes: Contributions, dependsOn: readonly string[] = []) =>
    defineModule({
      id: "probe_events",
      label: "Probe events",
      description: "Contributes an event or a handler, to be refused.",
      dependsOn: [...dependsOn],
      contributes,
    });
  const refusal = (...modules: ModuleDefinition[]): string | null => {
    try {
      compose(...modules);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  };
  const handlerOf = (event: DomainEvent, key = "probe_events.react") =>
    defineEventHandler(event, { key, description: "Reacts.", handle: () => Promise.resolve() });
  const own = defineDomainEvent(eventOf("probe_events.thing.happened"));

  it("composes a unit's own event and its handler, so each refusal below is its one change", () => {
    expect(refusal(probe({ domainEvents: [own], eventHandlers: [handlerOf(own)] }))).toBeNull();
  });

  it("refuses an event keyed for another unit", () => {
    expect(
      refusal(probe({ domainEvents: [defineDomainEvent(eventOf("commerce.order.touched"))] })),
    ).toMatch(/whose key names "commerce"/);
  });

  it("refuses an event defined twice, naming both units", () => {
    const message = refusal(sampleModule, probe({ domainEvents: [sampleProbeRecorded] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_events/);
  });

  it("refuses a handler of an event nobody declares", () => {
    expect(
      refusal(probe({ eventHandlers: [handlerOf(defineDomainEvent(eventOf("nowhere.a.b")))] })),
    ).toMatch(/an event no unit known here declares/);
  });

  it("refuses a handler of an event its unit does not depend on, and composes it along", () => {
    const contributes = { eventHandlers: [handlerOf(sampleProbeRecorded)] };
    expect(refusal(sampleModule, probe(contributes))).toMatch(
      /which "sample" declares and "probe_events" does not depend on/,
    );
    expect(refusal(sampleModule, probe(contributes, ["sample"]))).toBeNull();
  });

  it("refuses a handler keyed for another unit", () => {
    expect(
      refusal(probe({ domainEvents: [own], eventHandlers: [handlerOf(own, "commerce.react")] })),
    ).toMatch(/is keyed for "commerce"/);
  });

  it("refuses a payload that is a bag: an open object, an unbounded string", () => {
    expect(() =>
      defineDomainEvent(eventOf("probe_events.x.y", { type: "object", properties: {} })),
    ).toThrow(/its payload's schema/);
    expect(() =>
      defineDomainEvent(eventOf("probe_events.x.y", PAYLOAD({ note: { type: "string" } }))),
    ).toThrow(/its payload's schema/);
  });

  it("refuses a key that is not <unit>.<subject>.<fact>, and a `since` that is not a version", () => {
    expect(() => defineDomainEvent(eventOf("orderPlaced"))).toThrow(/<unit>\.<subject>\.<fact>/);
    expect(() => defineDomainEvent({ ...eventOf("probe_events.x.y"), since: "soon" })).toThrow(
      /`since` must be the version/,
    );
  });
});
