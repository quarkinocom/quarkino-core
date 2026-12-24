import { declaredSchedulers } from "../data/installed-schedulers.js";
import { MIGRATIONS_DIR } from "../data/schema-state.js";
import { ENV_SECRET_KEYS, envSecretsProblem } from "../lib/secrets/env-provision.js";
import {
  MODULES_VARIABLE,
  moduleSelectionFor,
  resolveModuleSelection,
  type ModuleChoice,
  type ModuleSelection,
} from "../modules/selection.js";
import type { MissingMediaReport } from "../services/media/missing-files.service.js";
import { buildVersion } from "../version.js";
import { parse, UsageError, type Command } from "./command.js";
import { PROBES, type DatabaseFacts, type PreflightProbes } from "./preflight/probes.js";
import {
  envProblems,
  productionProblems,
  MIN_POSTGRES,
  MIN_REDIS_MAJOR,
  postgresVersion,
  reason,
  where,
} from "./preflight/run.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino doctor` (IDEA-P1.1): an installed instance, checked where it
 * stands. Preflight asks whether an install or an upgrade may begin; this asks
 * whether what is running is whole: the environment and its secrets, the
 * servers, the schema against this build, the queues and what is stuck in
 * them, the schedulers of modules that are off, and whether a stream reaches a
 * client through the public address as it is written.
 *
 * It reads and never writes. A `fail` is something that is wrong now and exits
 * 1; a `warn` is something to look at and exits 0, so a deploy that runs it
 * after an upgrade stops only for the first.
 */

export interface DoctorCheck {
  check: string;
  status: "ok" | "warn" | "fail" | "skipped";
  message: string;
  /** What to do about a `warn` or a `fail`. */
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  version: string;
  checks: DoctorCheck[];
}

/** What one queue holds, by state, and how long its oldest waiting job has waited. */
export interface QueueFacts {
  name: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  oldestWaitingMs: number | null;
}

/** What it reads besides the environment. Tests replace a part. */
export interface DoctorDeps {
  probes: PreflightProbes;
  migrations: string;
  /** Every queue of this build, read over one connection that is closed before it returns. */
  queues(redisUrl: string): Promise<QueueFacts[]>;
  /** The schedulers the worker recorded as installed. */
  recordedSchedulers(): Promise<{ queue: string; key: string; module: string }[]>;
  /** Read the real-time probe at a URL: its status, and when its one event arrived. */
  stream(url: string): Promise<StreamFacts>;
  /** The message overrides that need an operator, against this build's catalogues (#20 D14). */
  messageOverrides(): Promise<MessageOverrideFacts>;
  /** The media records whose files storage does not hold (#192). */
  missingMedia(): Promise<MissingMediaReport>;
}

/** What `messageOverrides` found: the counts, and the first `<locale>:<key>` of each state. */
export interface MessageOverrideFacts {
  summary: { overrides: number; outdated: number; orphaned: number; invalid: number };
  first: Record<"outdated" | "orphaned" | "invalid", string[]>;
}

/** What reading `GET /realtime/probe` found. */
export interface StreamFacts {
  /** The HTTP status, or null where nothing answered. */
  status: number | null;
  /** Milliseconds from the request to the probe's event; null where none arrived. */
  firstEventMs: number | null;
  /** Why nothing answered. */
  error?: string;
}

/**
 * A stream's first event is in the reader's hands within this, or something
 * on the way is holding it (M81 T81.4). The probe keeps its response open for
 * three seconds after the event, so a proxy that buffers delivers it at three.
 */
export const STREAM_FIRST_EVENT_MS = 2_000;
const STREAM_GIVE_UP_MS = 6_000;
const DEFAULT_PUBLIC_APP_URL = "http://localhost:4000";

/** A job waiting this long has no worker taking it. */
export const STUCK_AFTER_MS = 10 * 60 * 1000;

/** How many media records without a file are named; the rest are counted. */
const MISSING_MEDIA_NAMED = 5;

export interface DoctorInput {
  env: NodeJS.ProcessEnv;
  modules?: ModuleChoice | ModuleSelection;
}

export async function runDoctor(input: DoctorInput, deps: DoctorDeps): Promise<DoctorReport> {
  const { env } = input;
  const checks: DoctorCheck[] = [];
  const say = (status: DoctorCheck["status"]) => (check: string, message: string, fix?: string) =>
    checks.push({ check, status, message, ...(fix ? { fix } : {}) });
  const ok = say("ok");
  const warn = say("warn");
  const fail = say("fail");
  const skip = say("skipped");

  // 1. The environment and the secrets, as preflight reads them.
  const problems = [...envProblems(env), ...productionProblems(env)];
  if (problems.length === 0) ok("environment", "valid against src/config/env.schema.ts");
  else fail("environment", problems.join("; "), "set each one; `.env.example` describes them");
  const secrets = envSecretsProblem(env);
  if (secrets === null) ok("secrets", `${ENV_SECRET_KEYS.join(", ")} are set`);
  else fail("secrets", secrets.message, secrets.fix);

  // 2. The modules this instance runs.
  let selection: ModuleSelection | null = null;
  try {
    selection =
      input.modules !== undefined
        ? moduleSelectionFor(input.modules)
        : resolveModuleSelection(env[MODULES_VARIABLE]);
    const implied = new Set(selection.implied);
    ok(
      "modules",
      selection.units
        .map((unit) => (implied.has(unit.id) ? `${unit.id} (enabled by dependency)` : unit.id))
        .join(", "),
    );
  } catch (error) {
    fail("modules", (error as Error).message, `set ${MODULES_VARIABLE} to module ids, or unset it`);
  }

  // 3. Postgres, and the schema against this build.
  let facts: DatabaseFacts | null = null;
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) skip("postgres", "DATABASE_URL is not set (see environment)");
  else {
    try {
      facts = await deps.probes.database(databaseUrl, deps.migrations);
      const version = postgresVersion(facts.serverVersionNum);
      if (facts.serverVersionNum < MIN_POSTGRES) {
        fail(
          "postgres",
          `${where(databaseUrl)} runs Postgres ${version}; the minimum is 17`,
          "upgrade the server to Postgres 17 or newer",
        );
      } else ok("postgres", `${where(databaseUrl)}, Postgres ${version}`);
    } catch (error) {
      fail(
        "postgres",
        `${where(databaseUrl)} did not answer: ${reason(error, databaseUrl)}`,
        "check DATABASE_URL, and that the server is running and reachable from here",
      );
    }
  }
  if (!facts) skip("schema", "needs Postgres (see postgres)");
  else if (!facts.state || !facts.install) {
    fail(
      "schema",
      facts.state
        ? "migrated, and not installed: no install record"
        : "no migration history: this database is not an installed instance",
      "run `quarkino install`",
    );
  } else {
    const { failed, unknown, pending } = facts.state;
    if (failed.length > 0) {
      fail(
        "schema",
        `${failed.join(", ")} started and never finished`,
        "repair what it left, then mark it with `prisma migrate resolve` (docs/migrations.md)",
      );
    } else if (unknown.length > 0) {
      // Rollback mode (D-005 §6): an older build on a newer database runs, and says so.
      warn(
        "schema",
        `the database has applied ${unknown.join(", ")}, which this build does not have: it is newer than this build`,
        "deploy the release that applied them",
      );
    } else if (pending.length > 0) {
      fail(
        "schema",
        `${pending.length} migration${pending.length === 1 ? "" : "s"} of this build not applied: ${pending.join(", ")}`,
        "run `quarkino upgrade`",
      );
    } else {
      const last = facts.upgrades[0];
      ok(
        "schema",
        `up to date; installed as ${facts.install.version}` +
          (last ? `, last upgraded to ${last.toVersion} on ${last.finishedAt.toISOString()}` : ""),
      );
    }
  }

  // 4. Redis, the queues, and what is stuck in them.
  let queues: QueueFacts[] | null = null;
  const redisUrl = env.REDIS_URL;
  if (!redisUrl) fail("redis", "REDIS_URL is not set, and the worker requires it", "set REDIS_URL");
  else {
    try {
      const version = await deps.probes.redisVersion(redisUrl);
      const major = Number(/^(\d+)/.exec(version)?.[1] ?? 0);
      if (major < MIN_REDIS_MAJOR) {
        fail(
          "redis",
          `${where(redisUrl)} runs Redis ${version}; the minimum is 7`,
          "upgrade the server to Redis 7 or newer",
        );
      } else {
        ok("redis", `${where(redisUrl)}, Redis ${version}`);
        queues = await deps.queues(redisUrl);
      }
    } catch (error) {
      fail(
        "redis",
        `${where(redisUrl)} did not answer: ${reason(error, redisUrl)}`,
        "check REDIS_URL, and that the server is running and reachable from here",
      );
    }
  }
  if (!queues) {
    skip("worker", "needs Redis (see redis)");
    skip("failed jobs", "needs Redis (see redis)");
  } else {
    const stuck = queues.filter((queue) => (queue.oldestWaitingMs ?? 0) >= STUCK_AFTER_MS);
    if (stuck.length === 0) {
      const waiting = queues.reduce((sum, queue) => sum + queue.waiting, 0);
      ok(
        "worker",
        `${queues.length} queues, ${waiting} job${waiting === 1 ? "" : "s"} waiting, none for long`,
      );
    } else {
      warn(
        "worker",
        stuck
          .map(
            (queue) =>
              `${queue.name}: ${queue.waiting} waiting, the oldest for ${Math.round(queue.oldestWaitingMs! / 60_000)} min`,
          )
          .join("; "),
        "nothing is taking these jobs: check that the worker is running, and with these modules",
      );
    }
    const failed = queues.filter((queue) => queue.failed > 0);
    if (failed.length === 0) ok("failed jobs", "none");
    else {
      warn(
        "failed jobs",
        failed.map((queue) => `${queue.name}: ${queue.failed}`).join("; "),
        "read the worker's log for each; `quarkino events dead` lists the domain event deliveries among them",
      );
    }
  }

  // 5. Schedulers a module installed and no enabled module declares now.
  if (!facts?.state || !facts.install || !selection) {
    skip("schedulers", "needs an installed instance and its modules (see schema, modules)");
  } else {
    const declared = new Set(
      declaredSchedulers(selection.units).map((entry) => `${entry.queue}/${entry.key}`),
    );
    const orphans = (await deps.recordedSchedulers()).filter(
      (entry) => !declared.has(`${entry.queue}/${entry.key}`),
    );
    if (orphans.length === 0)
      ok("schedulers", "every installed scheduler is declared by an enabled module");
    else {
      warn(
        "schedulers",
        orphans.map((entry) => `${entry.queue}/${entry.key} (${entry.module})`).join(", ") +
          " still installed, and no enabled module declares " +
          (orphans.length === 1 ? "it" : "them"),
        "start the worker, or run `quarkino upgrade`: either removes them",
      );
    }
  }

  // 6. The operator's message overrides, against this build's catalogues
  // (#20 D14, ADR D-012 C). An upgrade can change a base an override was
  // written against, or remove its key. Never a `fail`: the base answers
  // wherever an override does not, so nothing is broken; somebody should look.
  if (!facts?.state || !facts.install) {
    skip("messages", "needs an installed instance (see schema)");
  } else {
    try {
      const { summary, first } = await deps.messageOverrides();
      const parts = (["outdated", "orphaned", "invalid"] as const)
        .filter((state) => summary[state] > 0)
        .map((state) => `${summary[state]} ${state} (${first[state].join(", ")})`);
      if (parts.length === 0) {
        ok(
          "messages",
          summary.overrides === 0
            ? "no overrides"
            : `${summary.overrides} override${summary.overrides === 1 ? "" : "s"}, each written against the base it replaces`,
        );
      } else {
        warn(
          "messages",
          `of ${summary.overrides} override${summary.overrides === 1 ? "" : "s"}: ${parts.join("; ")}`,
          "an outdated one still answers, against a base that changed; an orphaned or invalid " +
            "one answers nowhere. Review each on the panel's Messages screen, then edit or remove it",
        );
      }
    } catch (error) {
      warn("messages", `could not be read: ${(error as Error).message}`, "run `quarkino upgrade`");
    }
  }

  // 7. The library's records against storage (#192). Never a `fail`: the
  // instance runs, and each such address answers 404.
  if (!facts?.state || !facts.install) {
    skip("media files", "needs an installed instance (see schema)");
  } else {
    try {
      const { total, examined, missing } = await deps.missingMedia();
      const scope = examined < total ? `the newest ${examined} of ${total}` : `${total}`;
      if (missing.length === 0) {
        ok("media files", total === 0 ? "no media" : `${scope} looked up, every file is there`);
      } else {
        const named = missing.slice(0, MISSING_MEDIA_NAMED).map((m) => `${m.id} (${m.name})`);
        const more = missing.length - named.length;
        warn(
          "media files",
          `${missing.length} of ${scope} looked up have no file in storage: ` +
            named.join(", ") +
            (more > 0 ? `, and ${more} more` : ""),
          "restore the files if they were lost. Otherwise choose another image wherever one is " +
            "used (the logo and the favicon are settings), then delete it in the media library",
        );
      }
    } catch (error) {
      warn(
        "media files",
        `storage could not be asked: ${(error as Error).message}`,
        "check the storage settings, and that the store is reachable from here",
      );
    }
  }

  // 8. A stream, read through the address clients use (M81 T81.4). Never a
  // `fail`: the worker waits on this command's exit code while the API is still
  // starting, and an API that is not up yet is not an instance that is broken.
  const base = (env.PUBLIC_APP_URL || DEFAULT_PUBLIC_APP_URL).replace(/\/+$/, "");
  const probeUrl = `${base}/realtime/probe`;
  const stream = await deps.stream(probeUrl);
  if (stream.status === null) {
    warn(
      "real-time stream",
      `${probeUrl} did not answer: ${stream.error ?? "no response"}`,
      "check PUBLIC_APP_URL, and that the API is running and reachable from here",
    );
  } else if (stream.status === 404) {
    skip("real-time stream", "the feature `realtime` is off (404 from the probe)");
  } else if (stream.status === 429) {
    skip("real-time stream", "the probe is limited to ten a minute per address; ask again later");
  } else if (stream.status !== 200) {
    warn(
      "real-time stream",
      `${probeUrl} answered ${stream.status}`,
      "PUBLIC_APP_URL must be the address of this API, as a client reaches it",
    );
  } else if (stream.firstEventMs !== null && stream.firstEventMs <= STREAM_FIRST_EVENT_MS) {
    ok("real-time stream", `the first event arrived after ${stream.firstEventMs} ms`);
  } else {
    warn(
      "real-time stream",
      stream.firstEventMs === null
        ? "the response started and no event arrived"
        : `the first event took ${stream.firstEventMs} ms: something between here and the API holds a streamed response back`,
      'switch response buffering off for /realtime/ on the proxy (docs/realtime.md, "Running it")',
    );
  }

  return {
    ok: checks.every((check) => check.status !== "fail"),
    version: buildVersion(env),
    checks,
  };
}

/** Read the probe as a client that is not a browser does: `fetch`, and the body as it comes. */
export async function readStream(url: string): Promise<StreamFacts> {
  const abort = new AbortController();
  const giveUp = setTimeout(() => abort.abort(), STREAM_GIVE_UP_MS);
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      headers: { accept: "text/event-stream" },
      signal: abort.signal,
    });
    if (response.status !== 200 || !response.body) {
      return { status: response.status, firstEventMs: null };
    }
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (value) text += decoder.decode(value, { stream: true });
      if (text.includes("event: rt.probe")) {
        return { status: 200, firstEventMs: Date.now() - startedAt };
      }
      if (done) return { status: 200, firstEventMs: null };
    }
  } catch (error) {
    // A response that began and then went quiet is an answer; nothing at all is not.
    const began = Date.now() - startedAt >= STREAM_GIVE_UP_MS;
    return began
      ? { status: 200, firstEventMs: null }
      : { status: null, firstEventMs: null, error: (error as Error).message };
  } finally {
    clearTimeout(giveUp);
    abort.abort();
  }
}

/** Every queue's counts, over one connection of its own, closed before it returns. */
export async function readQueues(redisUrl: string): Promise<QueueFacts[]> {
  const [{ Queue }, { Redis }, { QueueName }] = await Promise.all([
    import("bullmq"),
    import("ioredis"),
    import("../lib/queue/queue-names.js"),
  ]);
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  try {
    const facts: QueueFacts[] = [];
    for (const name of Object.values(QueueName).sort()) {
      const queue = new Queue(name, { connection });
      const counts = await queue.getJobCounts("waiting", "active", "delayed", "failed");
      const [oldest] = await queue.getWaiting(0, 0);
      facts.push({
        name,
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        oldestWaitingMs: oldest ? Math.max(0, Date.now() - oldest.timestamp) : null,
      });
      await queue.close();
    }
    return facts;
  } finally {
    await connection.quit().catch(() => {});
  }
}

const MARK = { ok: "✓", warn: "⚠", fail: "✖", skipped: "–" } as const;

export const doctorCommand: Command = async (args, context) => {
  const { positionals } = parse(args, {});
  if (positionals.length > 0) throw new UsageError(`unexpected ${positionals[0]}`);
  const report = await runDoctor(
    { env: context.env, ...(context.modules !== undefined ? { modules: context.modules } : {}) },
    {
      probes: PROBES,
      migrations: context.migrations ?? MIGRATIONS_DIR,
      queues: readQueues,
      stream: readStream,
      messageOverrides: async () => {
        // In the instance's composition, so a key is judged against the
        // catalogues this instance's processes compose (M76 D76.4).
        const [{ instanceComposition }, { runInComposition }, { overridesNeedingAttention }] =
          await Promise.all([
            import("./instance-composition.js"),
            import("../modules/composed.js"),
            import("../services/i18n/message-admin.service.js"),
          ]);
        return runInComposition(instanceComposition(context.env).composition, () =>
          overridesNeedingAttention(),
        );
      },
      missingMedia: async () =>
        (await import("../services/media/missing-files.service.js")).findMissingMediaFiles(),
      recordedSchedulers: async () =>
        (await context.client()).installedScheduler.findMany({
          select: { queue: true, key: true, module: true },
        }),
    },
  );
  const { reporter } = context;
  reporter.say(`Doctor, for ${report.version}:`);
  const width = Math.max(...report.checks.map((check) => check.check.length));
  for (const check of report.checks) {
    const line = `  ${MARK[check.status]} ${check.check.padEnd(width)}  ${check.message}`;
    const fix = `  ${" ".repeat(width + 2)}  → ${check.fix}`;
    if (check.status === "fail") {
      reporter.error(line);
      reporter.error(fix);
    } else if (check.status === "warn") {
      reporter.warn(line);
      reporter.warn(fix);
    } else reporter.say(line);
  }
  const count = (status: DoctorCheck["status"]) =>
    report.checks.filter((check) => check.status === status).length;
  if (report.ok) {
    reporter.say(
      count("warn") === 0 ? "✓ Nothing wrong." : `✓ Nothing wrong; ${count("warn")} to look at.`,
    );
  } else reporter.error(`✖ ${count("fail")} wrong.`);
  return { exitCode: report.ok ? EXIT.ok : EXIT.failed, result: report };
};
