import { describe, expect, it } from "vitest";
import {
  runDoctor,
  STUCK_AFTER_MS,
  type DoctorDeps,
  type QueueFacts,
  type MessageOverrideFacts,
  type StreamFacts,
} from "../../src/cli/doctor.js";
import type { DatabaseFacts } from "../../src/cli/preflight/probes.js";
import type { MissingMediaReport } from "../../src/services/media/missing-files.service.js";
import { declaredSchedulers } from "../../src/data/installed-schedulers.js";
import { resolveModuleSelection } from "../../src/modules/selection.js";

/**
 * `quarkino doctor` (IDEA-P1.1), each finding from the facts that cause it.
 * The probes are stood in for, as preflight's tests stand in for them: what is
 * held here is the judgement, and `test/integration/doctor.test.ts` holds that
 * the real probes are the ones asked.
 */

const PASSWORD = "s3cret-in-the-url";
const env = {
  ...process.env,
  DATABASE_URL: `postgresql://app:${PASSWORD}@db.internal:5432/shop`,
  REDIS_URL: "redis://cache.internal:6379/0",
};

const installed: DatabaseFacts = {
  serverVersionNum: 170006,
  tables: 200,
  state: { pending: [], unknown: [], failed: [] },
  appliedOurs: 4,
  install: { version: "1.0.0", bootstrappedAt: new Date("2026-09-01T00:00:00Z") },
  upgrades: [{ toVersion: "1.1.0", finishedAt: new Date("2026-10-01T00:00:00Z") }],
};

const quiet = (name: string): QueueFacts => ({
  name,
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  oldestWaitingMs: null,
});

const declared = declaredSchedulers(resolveModuleSelection(undefined).units);

function deps(over: {
  database?: DatabaseFacts | Error;
  redis?: string | Error;
  queues?: QueueFacts[];
  schedulers?: { queue: string; key: string; module: string }[];
  stream?: StreamFacts;
  messages?: MessageOverrideFacts | Error;
  media?: MissingMediaReport | Error;
}): DoctorDeps {
  const answer = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  return {
    migrations: "unused",
    probes: {
      database: () => answer(over.database ?? installed),
      redisVersion: () => answer(over.redis ?? "7.4.1"),
    },
    queues: () => Promise.resolve(over.queues ?? [quiet("domain-events"), quiet("report-run")]),
    recordedSchedulers: () => Promise.resolve(over.schedulers ?? declared),
    stream: () => Promise.resolve(over.stream ?? { status: 200, firstEventMs: 40 }),
    messageOverrides: () => answer(over.messages ?? noOverrides),
    missingMedia: () => answer(over.media ?? { total: 3, examined: 3, missing: [] }),
  };
}

const noOverrides: MessageOverrideFacts = {
  summary: { overrides: 0, outdated: 0, orphaned: 0, invalid: 0 },
  first: { outdated: [], orphaned: [], invalid: [] },
};

const statuses = async (over: Parameters<typeof deps>[0] = {}) => {
  const report = await runDoctor({ env }, deps(over));
  return {
    report,
    by: Object.fromEntries(report.checks.map((check) => [check.check, check.status])),
    of: (name: string) => report.checks.find((check) => check.check === name)!,
  };
};

describe("quarkino doctor", () => {
  it("finds nothing wrong in an installed, current, quiet instance", async () => {
    const { report, by, of } = await statuses();
    expect(by).toEqual({
      environment: "ok",
      secrets: "ok",
      modules: "ok",
      postgres: "ok",
      schema: "ok",
      redis: "ok",
      worker: "ok",
      "failed jobs": "ok",
      schedulers: "ok",
      messages: "ok",
      "media files": "ok",
      "real-time stream": "ok",
    });
    expect(report.ok).toBe(true);
    expect(of("schema").message).toContain("last upgraded to 1.1.0");
    expect(of("postgres").message).toBe("db.internal:5432/shop, Postgres 17.6");
  });

  it("says which module a dependency enabled, when the selection did not name it (T80.2 AC3, T81.7 AC2)", async () => {
    const check = async (modules: string[]) =>
      (await runDoctor({ env, modules }, deps({}))).checks.find((c) => c.check === "modules")!;
    // What an instance wrote before the wallet was a module of its own, and
    // before payments were.
    const implied = await check(["content", "commerce"]);
    expect(implied.status).toBe("ok");
    expect(implied.message).toBe(
      "kernel, content, wallet (enabled by dependency), payments (enabled by dependency), commerce",
    );
    expect((await check(["content", "wallet", "commerce"])).message).toBe(
      "kernel, content, wallet, payments (enabled by dependency), commerce",
    );
    expect((await check(["content", "wallet", "payments", "commerce"])).message).toBe(
      "kernel, content, wallet, payments, commerce",
    );
  });

  it("fails on migrations this build has and the database does not, naming them and the command", async () => {
    const { report, of } = await statuses({
      database: {
        ...installed,
        state: { pending: ["20261006_a", "20261007_b"], unknown: [], failed: [] },
      },
    });
    expect(report.ok).toBe(false);
    expect(of("schema")).toMatchObject({
      status: "fail",
      message: "2 migrations of this build not applied: 20261006_a, 20261007_b",
      fix: "run `quarkino upgrade`",
    });
  });

  it("fails on a migration that never finished, and on a database that was never installed", async () => {
    const half = await statuses({
      database: { ...installed, state: { pending: [], unknown: [], failed: ["20261006_a"] } },
    });
    expect(half.of("schema").status).toBe("fail");
    expect(half.of("schema").message).toContain("started and never finished");

    for (const database of [
      { ...installed, state: null, install: null },
      { ...installed, install: null },
    ]) {
      const { report, by } = await statuses({ database });
      expect(report.ok).toBe(false);
      expect(by.schema).toBe("fail");
      // Nothing to compare its schedulers against.
      expect(by.schedulers).toBe("skipped");
    }
  });

  it("warns, and does not fail, on a database newer than the build: rollback mode runs", async () => {
    const { report, of } = await statuses({
      database: { ...installed, state: { pending: [], unknown: ["20270101_next"], failed: [] } },
    });
    expect(report.ok).toBe(true);
    expect(of("schema").status).toBe("warn");
    expect(of("schema").message).toContain("newer than this build");
  });

  it("warns on a queue whose oldest job has waited past the threshold, and not just under it", async () => {
    const waited = (ms: number) => [{ ...quiet("report-run"), waiting: 3, oldestWaitingMs: ms }];
    expect((await statuses({ queues: waited(STUCK_AFTER_MS - 1) })).by.worker).toBe("ok");
    const { report, of } = await statuses({ queues: waited(STUCK_AFTER_MS) });
    expect(report.ok).toBe(true);
    expect(of("worker")).toMatchObject({
      status: "warn",
      message: "report-run: 3 waiting, the oldest for 10 min",
    });
  });

  it("warns on failed jobs, by queue, and points at the event deliveries among them", async () => {
    const { of } = await statuses({
      queues: [{ ...quiet("domain-events"), failed: 2 }, quiet("report-run")],
    });
    expect(of("failed jobs")).toMatchObject({ status: "warn", message: "domain-events: 2" });
    expect(of("failed jobs").fix).toContain("quarkino events dead");
  });

  it("warns on media records whose files are missing, naming the first few (#192)", async () => {
    const missing = Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, name: `${i}.png` }));
    const { report, of } = await statuses({ media: { total: 900, examined: 200, missing } });
    // The worker waits on this command's exit code, so a lost image never fails it.
    expect(report.ok).toBe(true);
    expect(of("media files")).toMatchObject({
      status: "warn",
      message:
        "7 of the newest 200 of 900 looked up have no file in storage: " +
        "a0 (0.png), a1 (1.png), a2 (2.png), a3 (3.png), a4 (4.png), and 2 more",
    });
    expect(of("media files").fix).toContain("logo");
  });

  it("a store that does not answer is said as that, and is no failure (#192)", async () => {
    const { report, of } = await statuses({ media: new Error("connect ECONNREFUSED") });
    expect(report.ok).toBe(true);
    expect(of("media files")).toMatchObject({
      status: "warn",
      message: "storage could not be asked: connect ECONNREFUSED",
    });
  });

  it("warns on a scheduler still installed that no enabled module declares", async () => {
    const { report, of } = await statuses({
      schedulers: [...declared, { queue: "report-run", key: "gone-nightly", module: "analytics" }],
    });
    expect(report.ok).toBe(true);
    expect(of("schedulers")).toMatchObject({
      status: "warn",
      message:
        "report-run/gone-nightly (analytics) still installed, and no enabled module declares it",
    });
  });

  it("a server that does not answer fails its check, skips what needed it, and never prints the password", async () => {
    const { report, by } = await statuses({
      database: new Error(`password authentication failed for ${PASSWORD}`),
      redis: new Error("connect ECONNREFUSED"),
    });
    expect(by).toMatchObject({
      postgres: "fail",
      schema: "skipped",
      redis: "fail",
      worker: "skipped",
      "failed jobs": "skipped",
      schedulers: "skipped",
    });
    expect(report.ok).toBe(false);
    expect(JSON.stringify(report)).not.toContain(PASSWORD);
  });

  it("T81.4 — a stream's first event within two seconds is ok; later, or never, is a proxy that buffers", async () => {
    const prompt = await statuses({ stream: { status: 200, firstEventMs: 2000 } });
    expect(prompt.of("real-time stream")).toMatchObject({
      status: "ok",
      message: "the first event arrived after 2000 ms",
    });

    // What a buffering proxy does: the event arrives when the probe's three seconds are over.
    const held = await statuses({ stream: { status: 200, firstEventMs: 3012 } });
    expect(held.of("real-time stream")).toMatchObject({
      status: "warn",
      message:
        "the first event took 3012 ms: something between here and the API holds a streamed response back",
    });
    expect(held.of("real-time stream").fix).toContain("docs/realtime.md");
    const never = await statuses({ stream: { status: 200, firstEventMs: null } });
    expect(never.of("real-time stream").status).toBe("warn");
  });

  it("T81.4 — the stream check never fails the doctor: an API that is not up is a warning, a feature that is off is skipped", async () => {
    const down = await statuses({
      stream: { status: null, firstEventMs: null, error: "connect ECONNREFUSED" },
    });
    expect(down.of("real-time stream")).toMatchObject({ status: "warn" });
    expect(down.of("real-time stream").message).toContain("did not answer: connect ECONNREFUSED");
    // The worker's start waits on this exit code while the API installs.
    expect(down.report.ok).toBe(true);

    expect((await statuses({ stream: { status: 404, firstEventMs: null } })).by).toMatchObject({
      "real-time stream": "skipped",
    });
    expect((await statuses({ stream: { status: 429, firstEventMs: null } })).by).toMatchObject({
      "real-time stream": "skipped",
    });
    const other = await statuses({ stream: { status: 502, firstEventMs: null } });
    expect(other.of("real-time stream")).toMatchObject({ status: "warn" });
    expect(other.report.ok).toBe(true);
  });

  it("fails on a Postgres or a Redis older than the minimum", async () => {
    const { by } = await statuses({
      database: { ...installed, serverVersionNum: 160004 },
      redis: "6.2.14",
    });
    expect(by.postgres).toBe("fail");
    expect(by.redis).toBe("fail");
  });

  it("#20 D14 — overrides an upgrade left outdated, orphaned or invalid are a warning naming the first keys, never a failure", async () => {
    const clean = await statuses({
      messages: { ...noOverrides, summary: { ...noOverrides.summary, overrides: 4 } },
    });
    expect(clean.by.messages).toBe("ok");
    expect(clean.of("messages").message).toBe(
      "4 overrides, each written against the base it replaces",
    );

    const after = await statuses({
      messages: {
        summary: { overrides: 9, outdated: 2, orphaned: 1, invalid: 0 },
        first: {
          outdated: ["fa:cart.empty", "en:cart.empty"],
          orphaned: ["fa:gone.key"],
          invalid: [],
        },
      },
    });
    expect(after.by.messages).toBe("warn");
    expect(after.of("messages").message).toBe(
      "of 9 overrides: 2 outdated (fa:cart.empty, en:cart.empty); 1 orphaned (fa:gone.key)",
    );
    expect(after.of("messages").fix).toContain("Messages screen");
    expect(after.report.ok).toBe(true);

    // A table that is not there yet (a migration pending) is a warning too, and
    // a database that is not installed is not asked at all.
    const unread = await statuses({
      messages: new Error('relation "message_overrides" does not exist'),
    });
    expect(unread.by.messages).toBe("warn");
    const bare = await statuses({ database: { ...installed, install: null } });
    expect(bare.by.messages).toBe("skipped");
  });
});
