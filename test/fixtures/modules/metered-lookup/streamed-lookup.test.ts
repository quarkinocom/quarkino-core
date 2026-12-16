import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Worker } from "bullmq";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

// The core's queues are doubles, as in every endpoint test. The module's own
// queue is real, and so is Redis: the answer travels through it.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

/**
 * A meeting point in front of the row's insert, which is the first thing a
 * start does after it has the person's lock. Closed, it is not there. Open,
 * nobody passes until `expected` callers have arrived, or the grace is over.
 * Two starts that both hold "the" lock meet here and both write; under a lock
 * that holds, the second never arrives, and the meeting not happening is the
 * proof.
 */
const meeting = vi.hoisted(() => ({
  open: false,
  expected: 2,
  graceMs: 400,
  arrived: 0,
  met: false,
  waiting: [] as Array<() => void>,
}));
vi.mock("./storage/repository.js", async (original) => {
  const real = await original<typeof import("./storage/repository.js")>();
  return {
    ...real,
    insertLookup: async (input: Parameters<typeof real.insertLookup>[0]) => {
      if (meeting.open) {
        meeting.arrived += 1;
        if (meeting.arrived >= meeting.expected) {
          meeting.met = true;
          for (const go of meeting.waiting.splice(0)) go();
        } else {
          await new Promise<void>((resolve) => {
            meeting.waiting.push(resolve);
            setTimeout(resolve, meeting.graceMs);
          });
        }
      }
      return real.insertLookup(input);
    },
  };
});

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { asUser } = await import("../../../helpers/actors.js");
const { setFeature } = await import("../../../helpers/features.js");
const { closeStreams, openSse } = await import("../../../helpers/realtime.js");
const { composeUnits } = await import("../../../../src/modules/composition.js");
const { installProcessComposition, runInComposition } =
  await import("../../../../src/modules/composed.js");
const { defineModule } = await import("../../../../src/modules/define.js");
const { selectModules } = await import("../../../../src/modules/selection.js");
const { deliver } = await import("../../../../src/services/events/dispatch.js");
const { realtimeApi, resetRealtimeLossesForTests } =
  await import("../../../../src/services/realtime/api.js");
const { realtimeRedis } = await import("../../../../src/services/realtime/log.js");
const { sweepExpiredHolds } = await import("../../../../src/services/wallet/hold-sweep.service.js");
const walletRepo = await import("../../../../src/repositories/wallet/wallet.repository.js");
const { startLookupWorker } = await import("./jobs.js");
const { STARTS_PER_MINUTE, startStreamedLookup } = await import("./lookup.service.js");
const { meteredLookupModule } = await import("./module.js");
const { defineLookupProvider } = await import("./providers.js");
const { closeLookupQueue, drainLookupQueue } = await import("./queue.js");
const { PRICE_KEY, PROVIDER_KEY } = await import("./settings.js");
const {
  STREAM_HOLD_MS,
  STREAM_LOCK_MS,
  answerTopic,
  answeringLock,
  lookupHoldExpired,
  produceLookupAnswer,
} = await import("./stream.js");
const { applyLookupMigration } = await import("./storage/repository.js");
const { expectError } = await import("../../../helpers/contract.js");

/**
 * An answer that arrives in pieces (docs/building-a-project.md, step 10b).
 *
 * The same module as `metered-lookup.test.ts`, composed with the wallet and
 * nothing else: no shop, no payment gateway. Each case is written to be read
 * in the order things happen: the request, the job, what the reader received,
 * and what the wallet and the row say afterwards.
 *
 * Most cases run the job by calling what the worker runs
 * (`produceLookupAnswer`), which is how a job is tested everywhere here. One
 * case starts the module's real worker, to show the answer crossing from one
 * process's side to the other's through Redis and nothing else.
 */

/** What the probe providers below do next, set by each case. */
const script = { failAfter: Infinity, pauseAfter: Infinity, resume: () => {} };
let resumed: Promise<void> = Promise.resolve();
const pause = () => {
  resumed = new Promise<void>((resolve) => (script.resume = resolve));
};

/** A provider from "another module" that a case can break, or hold in the middle. */
const scripted = defineLookupProvider({
  key: "probe_scripted",
  label: "Scripted probe",
  find: (query) => Promise.resolve(query),
  async *stream(query, signal) {
    let pieces = 0;
    for (const word of query.split(" ")) {
      if (pieces === script.failAfter) throw new Error("connect ETIMEDOUT");
      if (pieces === script.pauseAfter) {
        // Held here until the case lets go, or the job is told to stop.
        await Promise.race([
          resumed,
          new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve())),
        ]);
      }
      if (signal.aborted) return;
      pieces += 1;
      yield `${word} `;
    }
  },
});
const probe = defineModule({
  id: "probe_lookup_stream",
  label: "Probe lookup stream",
  description: "Adds a provider a test can script to the reference module's slot.",
  dependsOn: ["metered_lookup"],
  contributes: { strategies: [scripted] },
});

// AC11: the wallet and the module. No `commerce`, no `payments`.
const MODULES = ["wallet", meteredLookupModule, probe] as const;
const COMPOSITION = composeUnits(selectModules([...MODULES]).units);
const here = <T>(work: () => T): T => runInComposition(COMPOSITION, work);

const NINE_WORDS = "one two three four five six seven eight nine";

let app: FastifyInstance;
const wallets: string[] = [];

beforeAll(async () => {
  await applyLookupMigration();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => {
  await closeStreams();
  await closeLookupQueue();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await prisma.$executeRawUnsafe('DELETE FROM "metered_lookup_lookups"');
  await drainLookupQueue();
  vi.clearAllMocks();
  wallets.length = 0;
  Object.assign(script, { failAfter: Infinity, pauseAfter: Infinity, resume: () => {} });
  Object.assign(meeting, { open: false, arrived: 0, met: false, waiting: [] });
  resumed = Promise.resolve();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await setFeature("wallet", true);
  await setFeature("realtime", true);
  // The layer reads its switch through a two-second cache. A case that turned
  // it off would otherwise reach into the next one, which started its stream
  // switched off and saw it stopped (the pipeline of !326).
  resetRealtimeLossesForTests();
  await setting(PROVIDER_KEY, "TEXT", "pieces");
  // 500 is the most an answer can cost: 25 pieces at 20 each.
  await setting(PRICE_KEY, "NUMBER", 500);
});
afterEach(async () => {
  await closeStreams();
  // 💰 Whatever the case did, the counter and the ledger agree.
  for (const walletId of wallets) {
    expect((await walletRepo.getWalletSummary(walletId))?.drifted, walletId).toBe(false);
  }
});

const setting = (key: string, type: "NUMBER" | "TEXT", value: number | string) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "metered_lookup", label: key, type, value },
  });

type Person = Awaited<ReturnType<typeof asUser>>;

async function personWith(balanceMinor: number): Promise<{ person: Person; walletId: string }> {
  const person = await asUser(app);
  const list = await app.inject({
    method: "GET",
    url: "/me/wallets",
    headers: { cookie: person.cookie },
  });
  const walletId = (list.json() as { wallets: { id: string }[] }).wallets[0]!.id;
  await walletRepo.appendEntry({
    walletId,
    direction: "CREDIT",
    amountMinor: balanceMinor,
    kind: "ADMIN_ADJUST",
    reason: "test credit",
  });
  wallets.push(walletId);
  return { person, walletId };
}

interface Started {
  lookup: { id: string; status: string; stream: { topic: string } | null };
  stream: { topic: string; cursor: string };
}

async function start(cookie: string, query = NINE_WORDS): Promise<Started> {
  const res = await app.inject({
    method: "POST",
    url: "/me/lookups/streamed",
    headers: { cookie },
    payload: { query },
  });
  expect(res.statusCode, res.body).toBe(202);
  return res.json();
}

/** Run the job, as the worker does. */
const produce = (lookupId: string, attempt = 1, lastAttempt = true) =>
  here(() => produceLookupAnswer({ lookupId, attempt, lastAttempt }));

const row = async (id: string) =>
  (
    await app.inject({
      method: "GET",
      url: `/me/lookups/${id}`,
      headers: { cookie: (await ownerCookie(id))! },
    })
  ).json().lookup as {
    status: string;
    answer: string | null;
    costMinor: number | null;
    stream: { topic: string } | null;
  };

const cookies = new Map<string, string>();
const ownerCookie = (id: string) => Promise.resolve(cookies.get(id));

const money = async (walletId: string) => {
  const summary = await walletRepo.getWalletSummary(walletId);
  return {
    settled: summary?.settledMinor,
    held: summary?.heldMinor,
    available: summary?.availableMinor,
  };
};

const debits = (walletId: string) =>
  prisma.walletLedgerEntry.findMany({ where: { walletId, direction: "DEBIT" } });

/** Read a stream to its end, and give back the text of its deltas and its other events. */
async function readToEnd(stream: Awaited<ReturnType<typeof openSse>>) {
  await stream.ended(8_000);
  const events = stream.messages.filter(
    (message) => message.event !== "retry" && message.event !== "comment",
  );
  return {
    text: events
      .filter((message) => message.event === "delta")
      .map((message) => (message.data as { data: { text: string } }).data.text)
      .join(""),
    names: events.filter((message) => message.event !== "delta").map((message) => message.event),
    last: (name: string) =>
      (events.find((message) => message.event === name)?.data as { data: unknown } | undefined)
        ?.data,
  };
}

describe("POST /me/lookups/streamed — an answer that arrives in pieces", () => {
  it("AC1 — the reader has the pieces, then done with the cost, then rt.closed; the row has the whole answer", async () => {
    const { person } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    expect(started.lookup).toMatchObject({
      status: "PENDING",
      stream: { topic: started.stream.topic },
    });
    expect(started.stream).toEqual({ topic: answerTopic(started.lookup.id, 1), cursor: ":0" });

    const stream = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });
    await produce(started.lookup.id);
    const read = await readToEnd(stream);

    const stored = await row(started.lookup.id);
    expect(stored).toMatchObject({ status: "DONE", costMinor: 180, stream: null });
    expect(stored.answer).toBe(`${NINE_WORDS} `);
    expect(read.text).toBe(stored.answer);
    expect(read.names).toEqual(["rt.subscribed", "done", "rt.closed"]);
    expect(read.last("done")).toEqual({ costMinor: 180, currencyCode: "EUR" });
  });

  it("AC1 — asked with Accept: text/event-stream, the route's answer is the stream itself", async () => {
    const { person } = await personWith(1000);
    const stream = await openSse(app, {
      path: "/me/lookups/streamed",
      method: "POST",
      headers: { cookie: person.cookie, "content-type": "application/json" },
      body: JSON.stringify({ query: "alpha beta" }),
    });
    expect(stream.status).toBe(200);
    const made = await prisma.$queryRawUnsafe<{ id: string }[]>(
      'SELECT "id" FROM "metered_lookup_lookups"',
    );
    await produce(made[0]!.id);
    const read = await readToEnd(stream);
    expect(read.text).toBe("alpha beta ");
    expect(read.names).toEqual(["rt.subscribed", "done", "rt.closed"]);
  });

  it("AC2 — the module's worker produces it, and a reader on the API receives it through Redis alone", async () => {
    const { person } = await personWith(1000);
    // What the worker process does at its start: the composition is the
    // process's, since a job has no request to carry one.
    installProcessComposition(COMPOSITION);
    let worker: Worker | undefined;
    try {
      worker = startLookupWorker();
      await worker.waitUntilReady();
      const started = await start(person.cookie);
      cookies.set(started.lookup.id, person.cookie);
      const stream = await openSse(app, {
        topics: [started.stream.topic],
        headers: { cookie: person.cookie },
      });
      const read = await readToEnd(stream);
      expect(read.text).toBe(`${NINE_WORDS} `);
      expect(read.names).toEqual(["rt.subscribed", "done", "rt.closed"]);
      expect(await row(started.lookup.id)).toMatchObject({ status: "DONE", costMinor: 180 });
    } finally {
      await worker?.close();
    }
  }, 20_000);

  it("💰 AC3 — a hold of 500 and an answer that cost 180: one debit of 180, the hold settled, 320 free again", async () => {
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    // While the answer is being produced the whole price is set aside.
    expect(await money(walletId)).toEqual({ settled: 1000, held: 500, available: 500 });

    await produce(started.lookup.id);

    expect(await money(walletId)).toEqual({ settled: 820, held: 0, available: 820 });
    const taken = await debits(walletId);
    expect(taken.map((entry) => entry.amountMinor)).toEqual([180]);
    const holds = await prisma.walletHold.findMany({ where: { walletId } });
    expect(holds.map((hold) => hold.status)).toEqual(["SETTLED"]);

    // Run again for the same lookup, as a redelivered job is: nothing moves.
    await produce(started.lookup.id);
    expect(await money(walletId)).toEqual({ settled: 820, held: 0, available: 820 });
  });

  it("💰 a person who cannot cover the most it can cost is refused, and no job is left behind", async () => {
    const { person, walletId } = await personWith(499);
    const res = await app.inject({
      method: "POST",
      url: "/me/lookups/streamed",
      headers: { cookie: person.cookie },
      payload: { query: NINE_WORDS },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("wallet.insufficient_funds");
    expect(await money(walletId)).toEqual({ settled: 499, held: 0, available: 499 });
    const rows = await prisma.$queryRawUnsafe<{ status: string }[]>(
      'SELECT "status" FROM "metered_lookup_lookups"',
    );
    expect(rows).toEqual([{ status: "FAILED" }]);
  });

  it("💰 AC4 — a provider that fails after three pieces: the hold is released, nothing is debited, and the topic ends with failed", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.failAfter = 3;
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const stream = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });

    await produce(started.lookup.id);
    const read = await readToEnd(stream);

    expect(read.text).toBe("one two three ");
    expect(read.names).toEqual(["rt.subscribed", "failed", "rt.closed"]);
    expect(read.last("failed")).toEqual({ errorKey: "metered_lookup.provider_failed" });
    expect(await money(walletId)).toEqual({ settled: 1000, held: 0, available: 1000 });
    expect(await debits(walletId)).toEqual([]);
    expect(await row(started.lookup.id)).toMatchObject({ status: "FAILED", costMinor: null });
  });

  it("a run that fails before the last attempt is retried from the start, on a topic of its own", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.failAfter = 3;
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const first = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });

    // The queue will run it again: the error is the job's, the row stays open
    // and the money stays set aside.
    await expect(produce(started.lookup.id, 1, false)).rejects.toThrow("ETIMEDOUT");
    expect((await row(started.lookup.id)).status).toBe("PENDING");
    expect(await money(walletId)).toMatchObject({ held: 500 });

    script.failAfter = Infinity;
    await produce(started.lookup.id, 2, true);

    // The reader of the first run is told it is over, and where the answer is now.
    const old = await readToEnd(first);
    expect(old.text).toBe("one two three ");
    expect(old.last("failed")).toEqual({ errorKey: "metered_lookup.retrying" });
    const again = await openSse(app, {
      topics: [answerTopic(started.lookup.id, 2)],
      headers: { cookie: person.cookie },
    });
    // The whole answer, not its second half.
    expect((await readToEnd(again)).text).toBe(`${NINE_WORDS} `);
    expect(await row(started.lookup.id)).toMatchObject({
      status: "DONE",
      answer: `${NINE_WORDS} `,
      costMinor: 180,
    });
    expect((await debits(walletId)).map((entry) => entry.amountMinor)).toEqual([180]);
  });

  it("💰 AC5 — a stop after three pieces: the job ends, the debit is the cost of three, and the topic ends with stopped", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.pauseAfter = 3;
    pause();
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const stream = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });
    const running = produce(started.lookup.id);
    await expect
      .poll(() => stream.messages.map((message) => JSON.stringify(message.data)).join(""))
      .toContain("three ");

    const stopped = await app.inject({
      method: "POST",
      url: `/me/lookups/${started.lookup.id}/stop`,
      headers: { cookie: person.cookie },
    });
    expect(stopped.statusCode).toBe(202);
    await running;
    const read = await readToEnd(stream);

    expect(read.text).toBe("one two three ");
    expect(read.names).toEqual(["rt.subscribed", "stopped", "rt.closed"]);
    expect(read.last("stopped")).toEqual({ costMinor: 60, currencyCode: "EUR" });
    expect((await debits(walletId)).map((entry) => entry.amountMinor)).toEqual([60]);
    expect(await money(walletId)).toEqual({ settled: 940, held: 0, available: 940 });
    expect(await row(started.lookup.id)).toMatchObject({
      status: "STOPPED",
      answer: "one two three ",
      costMinor: 60,
    });

    // Asked again, there is nothing left to stop.
    const again = await app.inject({
      method: "POST",
      url: `/me/lookups/${started.lookup.id}/stop`,
      headers: { cookie: person.cookie },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.key).toBe("metered_lookup.not_running");
  }, 15_000);

  it("AC6 — a reader cut off in the middle and back with its cursor ends with exactly the stored answer", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.pauseAfter = 4;
    pause();
    const { person } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const first = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });
    const running = produce(started.lookup.id);
    const textOf = (stream: typeof first) =>
      stream.messages
        .filter((message) => message.event === "delta")
        .map((message) => (message.data as { data: { text: string } }).data.text)
        .join("");
    await expect.poll(() => textOf(first)).toContain("four ");
    const had = textOf(first);
    const lastId = first.lastId()!;
    await first.close();

    // The answer goes on while nobody is connected.
    script.resume();
    await running;

    const back = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
      lastEventId: lastId,
    });
    const rest = await readToEnd(back);
    expect(had + rest.text).toBe((await row(started.lookup.id)).answer);
    expect(had + rest.text).toBe(`${NINE_WORDS} `);
  }, 15_000);

  it("AC7 — a reader whose topic has expired is told rt.reset, and the row has the whole answer", async () => {
    const { person } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const first = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });
    await produce(started.lookup.id);
    await first.ended(8_000);
    const lastId = first.lastId()!;

    // An hour later, as far as Redis is concerned.
    const topic = started.stream.topic;
    await realtimeRedis()!.del(`rt:log:${topic}`, `rt:meta:${topic}`);

    const late = await openSse(app, {
      topics: [topic],
      headers: { cookie: person.cookie },
      lastEventId: lastId,
    });
    await late.nextEvent();
    expect(await late.nextEvent()).toMatchObject({ event: "rt.reset", data: { topic } });
    // What a client does then: it reads the row, which no longer offers a stream.
    expect(await row(started.lookup.id)).toMatchObject({
      status: "DONE",
      answer: `${NINE_WORDS} `,
      stream: null,
    });
  });

  it("💰 AC8 — a job that died and was not retried: the sweep gives the hold back, and the module marks the row failed", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.failAfter = 2;
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    const stream = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: person.cookie },
    });
    // A run that threw, with a retry that never came: the worker was killed.
    await expect(produce(started.lookup.id, 1, false)).rejects.toThrow();
    expect(await money(walletId)).toMatchObject({ held: 500 });
    expect((await row(started.lookup.id)).status).toBe("PENDING");

    // Before its time the sweep leaves the hold alone.
    expect(await sweepExpiredHolds()).toMatchObject({ released: 0 });
    const report = await sweepExpiredHolds(new Date(Date.now() + STREAM_HOLD_MS + 60_000));
    expect(report).toMatchObject({ released: 1 });
    expect(await money(walletId)).toEqual({ settled: 1000, held: 0, available: 1000 });

    // The wallet stated the fact in its outbox; the module's handler reacts to it.
    const fact = await prisma.domainEventOutbox.findFirstOrThrow({
      where: { eventKey: "wallet.hold.expired" },
    });
    await here(() =>
      deliver(
        {
          outboxId: fact.id,
          eventKey: fact.eventKey,
          handlerKey: lookupHoldExpired.key,
          payload: fact.payload as Record<string, unknown>,
          occurredAt: fact.occurredAt.toISOString(),
        },
        1,
      ),
    );

    expect(await row(started.lookup.id)).toMatchObject({ status: "FAILED", costMinor: null });
    expect(await debits(walletId)).toEqual([]);
    const read = await readToEnd(stream);
    expect(read.last("failed")).toEqual({ errorKey: "metered_lookup.hold_expired" });
    // Delivered twice, as an outbox delivers: the second changes nothing.
    await here(() =>
      deliver(
        {
          outboxId: fact.id,
          eventKey: fact.eventKey,
          handlerKey: lookupHoldExpired.key,
          payload: fact.payload as Record<string, unknown>,
          occurredAt: fact.occurredAt.toISOString(),
        },
        2,
      ),
    );
    expect((await row(started.lookup.id)).status).toBe("FAILED");
  });

  it("🔒 AC9 — another person is denied the topic, cannot read the row, and cannot stop it", async () => {
    const { person } = await personWith(1000);
    const another = await asUser(app);
    const started = await start(person.cookie);
    await here(() =>
      realtimeApi.publish(started.stream.topic, { name: "delta", data: { text: "theirs" } }),
    );

    const refused = await openSse(app, {
      topics: [started.stream.topic],
      headers: { cookie: another.cookie },
    });
    expect(refused.status).toBe(403);
    expect(await refused.body()).not.toContain("theirs");

    for (const [method, url] of [
      ["GET", `/me/lookups/${started.lookup.id}`],
      ["POST", `/me/lookups/${started.lookup.id}/stop`],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie: another.cookie } });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.key).toBe("metered_lookup.not_found");
    }
    expect(
      (await app.inject({ method: "POST", url: "/me/lookups/streamed", payload: { query: "x" } }))
        .statusCode,
    ).toBe(401);
  });

  it("a provider that answers only at once cannot serve a streamed lookup, and nothing is written or held", async () => {
    await setting(PROVIDER_KEY, "TEXT", "echo");
    const { person, walletId } = await personWith(1000);
    const res = await app.inject({
      method: "POST",
      url: "/me/lookups/streamed",
      headers: { cookie: person.cookie },
      payload: { query: NINE_WORDS },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.key).toBe("metered_lookup.provider_cannot_stream");
    expect(await money(walletId)).toEqual({ settled: 1000, held: 0, available: 1000 });
    expect(await prisma.$queryRawUnsafe('SELECT 1 FROM "metered_lookup_lookups"')).toEqual([]);
  });

  it("with the real-time layer off the lookup is still answered and paid for, and the row is how it is read", async () => {
    await setFeature("realtime", false);
    // Seen at once, not after the switch's cache runs out: the job is switched
    // off from its first piece, every time, rather than on a slow machine only.
    resetRealtimeLossesForTests();
    const { person, walletId } = await personWith(1000);
    const started = await start(person.cookie);
    cookies.set(started.lookup.id, person.cookie);
    await produce(started.lookup.id);
    expect(await row(started.lookup.id)).toMatchObject({
      status: "DONE",
      answer: `${NINE_WORDS} `,
      costMinor: 180,
    });
    expect(await money(walletId)).toEqual({ settled: 820, held: 0, available: 820 });
  });
});

describe("POST /me/lookups/streamed — one answer at a time, and so many starts a minute (M81 T81.18)", () => {
  const post = (cookie: string, query = NINE_WORDS) =>
    app.inject({
      method: "POST",
      url: "/me/lookups/streamed",
      headers: { cookie },
      payload: { query },
    });
  const userIdOf = async (lookupId: string) =>
    (
      await prisma.$queryRawUnsafe<{ user_id: string }[]>(
        `SELECT "user_id" FROM "metered_lookup_lookups" WHERE "id" = '${lookupId}'`,
      )
    )[0]!.user_id;
  const rowsOf = (userId: string) =>
    prisma.$queryRawUnsafe<{ id: string; status: string; lock_token: string | null }[]>(
      `SELECT "id", "status", "lock_token" FROM "metered_lookup_lookups" WHERE "user_id" = '${userId}'`,
    );
  /** The person's lock, as the store has it: under the kernel's prefix. */
  const lockOf = (userId: string) => realtimeRedis()!.get(`lock:${answeringLock(userId)}`);

  it("T81.18 AC6 — a second streamed lookup by one person while the first runs is 409 with the module's key, and one by another person is served", async () => {
    const { person, walletId } = await personWith(2000);
    const { person: another } = await personWith(1000);
    const first = await start(person.cookie);
    const userId = await userIdOf(first.lookup.id);

    const second = await post(person.cookie);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.key).toBe("metered_lookup.already_answering");
    // Refused before anything was written: one row, one price set aside, though
    // the balance would cover a second.
    expect(await rowsOf(userId)).toHaveLength(1);
    expect(await money(walletId)).toEqual({ settled: 2000, held: 500, available: 1500 });

    // Somebody else is not kept waiting by it.
    expect((await post(another.cookie)).statusCode).toBe(202);

    // The lock is the first lookup's, by the token on its row, with a lifetime.
    const [stored] = await rowsOf(userId);
    expect(stored!.lock_token).toEqual(expect.any(String));
    expect(await lockOf(userId)).toBe(stored!.lock_token);
    const left = await realtimeRedis()!.pttl(`lock:${answeringLock(userId)}`);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(STREAM_LOCK_MS);

    // The job ends the answer and gives the lock up: the person may start another.
    await produce(first.lookup.id);
    expect(await lockOf(userId)).toBeNull();
    const third = await post(person.cookie);
    expect(third.statusCode).toBe(202);
    expect((await rowsOf(userId)).map((made) => made.status).sort()).toEqual(["DONE", "PENDING"]);
  });

  it("two starts by one person that reach the lock together leave one running: one row, one hold, and the meeting behind the lock never happens", async () => {
    const { person, walletId } = await personWith(2000);
    const userId = person.id;
    meeting.open = true;

    const outcomes = await Promise.allSettled([
      here(() => startStreamedLookup(userId, NINE_WORDS)),
      here(() => startStreamedLookup(userId, NINE_WORDS)),
    ]);
    meeting.open = false;

    // The instrument ran, and was passed by one caller alone.
    expect(meeting.arrived).toBe(1);
    expect(meeting.met).toBe(false);

    const refused = outcomes.filter((outcome) => outcome.status === "rejected");
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      messageKey: "metered_lookup.already_answering",
    });
    // 💰 The invariant, over the rows: one answer being produced, one price set aside.
    expect((await rowsOf(userId)).map((made) => made.status)).toEqual(["PENDING"]);
    expect(await money(walletId)).toEqual({ settled: 2000, held: 500, available: 1500 });
    const holds = await prisma.walletHold.findMany({ where: { walletId } });
    expect(holds.map((hold) => hold.status)).toEqual(["ACTIVE"]);
  });

  it("a start that is refused for the money gives the lock back, and the next start is served", async () => {
    const { person, walletId } = await personWith(499);
    expect((await post(person.cookie)).statusCode).toBe(409);
    const userId = person.id;
    expect(await lockOf(userId)).toBeNull();

    await walletRepo.appendEntry({
      walletId,
      direction: "CREDIT",
      amountMinor: 501,
      kind: "ADMIN_ADJUST",
      reason: "test credit",
    });
    expect((await post(person.cookie)).statusCode).toBe(202);
  });

  it("an answer that failed, and one whose hold was given back by the sweep, free the person for the next", async () => {
    await setting(PROVIDER_KEY, "TEXT", "probe_scripted");
    script.failAfter = 1;
    const { person } = await personWith(2000);
    const failed = await start(person.cookie);
    const userId = await userIdOf(failed.lookup.id);
    await produce(failed.lookup.id);
    expect(await lockOf(userId)).toBeNull();

    // A run that threw with a retry that never came keeps the lock, as it keeps the hold.
    const died = await start(person.cookie);
    await expect(produce(died.lookup.id, 1, false)).rejects.toThrow();
    expect(await lockOf(userId)).toEqual(expect.any(String));
    expect((await post(person.cookie)).statusCode).toBe(409);

    await sweepExpiredHolds(new Date(Date.now() + STREAM_HOLD_MS + 60_000));
    const fact = await prisma.domainEventOutbox.findFirstOrThrow({
      where: { eventKey: "wallet.hold.expired" },
    });
    await here(() =>
      deliver(
        {
          outboxId: fact.id,
          eventKey: fact.eventKey,
          handlerKey: lookupHoldExpired.key,
          payload: fact.payload as Record<string, unknown>,
          occurredAt: fact.occurredAt.toISOString(),
        },
        1,
      ),
    );
    expect(await lockOf(userId)).toBeNull();
    script.failAfter = Infinity;
    expect((await post(person.cookie)).statusCode).toBe(202);
  });

  it("a lock that ran out while its job waited is not taken from whoever holds it now, and the answer is still produced", async () => {
    const { person } = await personWith(2000);
    const first = await start(person.cookie);
    const userId = await userIdOf(first.lookup.id);
    // The lifetime ran out in a long queue, as far as the store is concerned.
    await realtimeRedis()!.del(`lock:${answeringLock(userId)}`);
    const second = await start(person.cookie);
    const secondToken = (await rowsOf(userId)).find(
      (made) => made.id === second.lookup.id,
    )!.lock_token;

    await produce(first.lookup.id);

    // The first job ended and released by ITS token: the second's lock stands.
    expect(await lockOf(userId)).toBe(secondToken);
    expect((await rowsOf(userId)).find((made) => made.id === first.lookup.id)!.status).toBe("DONE");
    expect((await post(person.cookie)).statusCode).toBe(409);
  });

  it("the start past the limit of a minute is 429 with the module's key and Retry-After, and writes nothing", async () => {
    const { person, walletId } = await personWith(1000);
    const userId = person.id;
    // The minute's allowance is spent, as far as the store is concerned.
    await realtimeRedis()!.set(
      `limit:metered_lookup:starts:${userId}`,
      String(STARTS_PER_MINUTE),
      "EX",
      40,
    );

    const refused = await post(person.cookie);
    // The core's `tooManyRequests` throws it under the module's key, which the
    // module declares beside its module.ts and so publishes (#1419).
    expect(expectError(refused, 429, "RATE_LIMITED").key).toBe("metered_lookup.too_many");
    const wait = Number(refused.headers["retry-after"]);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(40);
    expect(refused.json().error.details).toMatchObject({ retryAfterSeconds: wait });
    expect(await rowsOf(userId)).toEqual([]);
    expect(await lockOf(userId)).toBeNull();
    expect(await money(walletId)).toEqual({ settled: 1000, held: 0, available: 1000 });

    // Another person's minute is their own.
    const { person: another } = await personWith(1000);
    expect((await post(another.cookie)).statusCode).toBe(202);
  });
});
