import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { makeRedisDouble } from "../../helpers/redis-double.js";

/**
 * A test double is an untested claim (#664).
 *
 * `conventions.test.ts` already makes this assertion about ONE double: it diffs
 * `test/helpers/queue-mocks.ts` against the real queue module and fails naming
 * what is missing. That check caught two lanes in a single round, and it is the
 * reason the queue double cannot drift while the Redis double could.
 *
 * This generalises it to the Redis double, which is where the drift actually
 * cost something. The fake Redis had no `scan`, so three cache-invalidation
 * tests passed while the bust they tested could not run at all — every bust is
 * wrapped in `catch {}` on the argument that a stale cache is bounded by its
 * TTL, so a missing method is indistinguishable from a successful invalidation.
 * Nothing threw, nothing logged, and the tests were green.
 *
 * Two checks, both derived rather than written down:
 *
 *  1. the shared double covers every method the SOURCE calls on a Redis client;
 *  2. no test file stands up a Redis double that omits a method used inside a
 *     swallowing bust path.
 *
 * Both fail NAMING what is missing, because a failure that says only "invalid
 * double" costs the next reader the hour this check exists to save.
 */

const REPO = join(import.meta.dirname, "../../..");
const TEST_ROOT = join(REPO, "test");

/**
 * The modules that hold a Redis connection. Scanning all of `src` would drown
 * in `Object.keys()` and `Map.get()`; these are the files that actually call
 * `createRedisConnection`, plus the cache layer they serve.
 */
const REDIS_CONSUMERS = [
  join(REPO, "src/lib/cache"),
  join(REPO, "src/plugins/rateLimit.plugin.ts"),
  join(REPO, "src/services/health/readiness.ts"),
];

/**
 * Methods reached inside a `catch {}` bust path. Their absence is SILENT, which
 * is what makes them the ones worth enforcing on every double rather than only
 * on the shared one. `scan` is the method the incident was about.
 */
const SWALLOWED_PATH_METHODS = ["get", "set", "del", "scan"] as const;

/**
 * Doubles that deliberately model something OTHER than the cache client, with
 * the reason. An omission has to be a decision somebody wrote down — an absence
 * is what this check exists to stop being invisible.
 */
const DECLARED_PARTIAL_DOUBLES: Readonly<Record<string, string>> = {
  "test/integration/health-ready.test.ts":
    "models the readiness PROBE, not the cache: the service under test calls " +
    "`ping` and nothing else, and the point of the double is to control what " +
    "`ping` returns. No cache path runs in these tests.",
  "test/endpoint/health/readiness-bounded.test.ts":
    "not a double at all — the opposite. It builds a REAL ioredis client with " +
    "the exact options `createRedisConnection()` uses and points it at a closed " +
    "port, because #760 was that a mocked `ping` REJECTS while a real dead one " +
    "hangs forever. Substituting `makeRedisDouble()` would restore the very " +
    "mock that hid the bug. It is scanned only because it names " +
    "`createRedisConnection` in prose, which the rule reads as a claim.",
  "test/integration/helpdesk-notify.test.ts":
    "not a double: the real `createRedisConnection` under a real BullMQ queue, because " +
    '"one email job per conversation" is BullMQ refusing a second job of one id, which only ' +
    "a real queue can say (#182 C10). No cache path is stood in for.",
  "test/integration/helpdesk-unheard.test.ts":
    "not a double: the real `createRedisConnection`, to write and clear the presence and " +
    "requester-online keys the notices are decided by (#340). No cache path is stood in for.",
  "test/integration/queue-job-ids-real-queue.test.ts":
    "not a double: the real `createRedisConnection` under a real BullMQ worker that fails a scan, " +
    "because a kept failed job refusing a second one of its id is BullMQ's to say. The file " +
    "mocks nothing.",
  "test/helpers/recipient-counts.ts":
    "not a double: the real `createRedisConnection`, to clear and read the helpdesk " +
    "recipient counters (#183 D3 review). Those counters last a day and Redis outlives a run, " +
    "so a test emailing a fixed address must start from none; nothing is stood in for.",
  "test/integration/helpdesk-chat-notify.test.ts":
    "not a double: the real `createRedisConnection` under a real BullMQ queue, because " +
    '"a burst of messages is one notice" is BullMQ refusing a second job of one id, and the ' +
    "presence keys and notice windows it writes are the real Redis keys (#183 D8). No cache " +
    "path is stood in for.",
  "test/integration/realtime-inbox.test.ts":
    "not a double: the real `createRedisConnection`, wrapped to COUNT its calls. M81 " +
    "T81.5's AC8 is that five hundred sockets cost the process two connections, and the " +
    "number the hub reports of itself is not a measurement of that. Every command still " +
    "reaches the real Redis.",
  "test/unit/queue-lazy.test.ts":
    "the double IS the fixture. It reproduces, deliberately and verbatim, the " +
    "cache-shaped stand-in that BullMQ mistook for connection options in " +
    "BUG-TESTING-01, and the test asserts BullMQ now refuses it by name. " +
    "Replacing it with `makeRedisDouble()` would delete the case: a stand-in " +
    "that works is not the thing being tested.",
  "test/integration/broadcast-pacing.test.ts":
    "not a double: the one test that paces a broadcast through a REAL BullMQ worker " +
    "(M81 T81.17 AC6), because a delay and a priority are BullMQ's to honour and a mocked " +
    "queue would only be told them. It opens the real connection through " +
    "`createRedisConnection()`, exactly as the worker's own file does. Nothing here stands " +
    "in for Redis.",
  "test/integration/channel-rate-reservation.test.ts":
    "not a double: more delivery jobs than a channel's rate, released at once to a REAL BullMQ " +
    "worker at the delivery worker's concurrency (#1451), because the race is between ten " +
    "jobs and a real Redis script. It opens the real connection through " +
    "`createRedisConnection()`, as broadcast-pacing does. Nothing here stands in for Redis.",
  "test/integration/channel-rate.test.ts":
    "not a double: the channel's reservation script against the REAL Redis (#1451), read back " +
    "with a real connection from `createRedisConnection()`. Its unreachable stores are real " +
    "ioredis clients pointed at a closed port, as readiness-bounded builds one. Nothing here " +
    "stands in for Redis.",
  "test/integration/notification-delivery.waiting.test.ts":
    "not a double: it reads a channel's reservation log back from the REAL Redis through " +
    "`createRedisConnection()` (#1451), to show a channel moved past for its attempt cap took " +
    "no slot. Nothing here stands in for Redis.",
  "test/fixtures/modules/metered-lookup/queue.ts":
    "the reference module's handle on its own queue (M81 T81.6): it passes BullMQ a real " +
    "connection through `createRedisConnection()`, exactly as a core queue does. Nothing " +
    "here stands in for Redis.",
  "test/fixtures/modules/metered-lookup/jobs.ts":
    "not a double: the reference module's worker and schedule (M80 T80.14), which " +
    "`docs/building-a-project.md` points at. They open the REAL connection through " +
    "`createRedisConnection()`, exactly as a core worker does. Nothing here stands in for " +
    "Redis; it is scanned only because it names the helper.",
  "test/fixtures/modules/sample/module.ts":
    "not a double: the module from outside the core (M70 T70.8), and the template " +
    "`docs/modules.md` points at. Its worker and its schedule open the REAL " +
    "connection through `createRedisConnection()`, exactly as a core worker does, " +
    "and `test/contract/modules.test.ts` asserts the job is really consumed. " +
    "Nothing here stands in for Redis; it is scanned only because it names the helper.",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

function filesUnder(target: string): string[] {
  return statSync(target).isDirectory() ? walk(target) : [target];
}

/** Every method name the source calls on a variable named like a Redis client. */
function requiredRedisSurface(): string[] {
  const found = new Set<string>();
  for (const target of REDIS_CONSUMERS) {
    for (const file of filesUnder(target)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\bredis\.\s*([a-zA-Z]+)\s*\(/g)) found.add(match[1]!);
      // `const pipeline = redis.pipeline()` — the queued commands are part of
      // the surface too, and they are called on the chain, not on the client.
      for (const match of text.matchAll(/\bpipeline\.\s*([a-zA-Z]+)\s*\(/g)) found.add(match[1]!);
    }
  }
  return [...found].sort();
}

describe("test doubles cover what the code calls (#664)", () => {
  it("the shared Redis double implements every method the source calls", () => {
    const required = requiredRedisSurface();
    const { client } = makeRedisDouble();
    // The pipeline chain is a second object with its own surface; a method may
    // legitimately live on either.
    const chain = (client.pipeline as () => Record<string, unknown>)();
    const implemented = new Set([...Object.keys(client), ...Object.keys(chain)]);
    const missing = required.filter((method) => !implemented.has(method));

    expect(
      missing,
      `test/helpers/redis-double.ts is missing ${missing.join(", ")} — the cache layer ` +
        `calls these, and every bust is wrapped in \`catch {}\`, so a missing method is ` +
        `swallowed and the test passes without the code under test having run`,
    ).toEqual([]);
  });

  it("no Redis double omits a method used inside a swallowing bust path", () => {
    const offenders: string[] = [];
    const handRolled: string[] = [];
    let filesScanned = 0;

    for (const file of walk(TEST_ROOT)) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("createRedisConnection")) continue;
      filesScanned += 1;

      // A declared "there is no Redis here" double. The cache layer is required
      // to tolerate a null connection, so this claims nothing and omits nothing.
      if (/createRedisConnection:\s*\(\)\s*=>\s*null/.test(text)) continue;
      // Built by the shared helper, which the check above covers in full.
      if (text.includes("makeRedisDouble")) continue;
      // A written-down decision, with its reason, rather than an absence.
      if (DECLARED_PARTIAL_DOUBLES[relative(REPO, file)]) continue;

      handRolled.push(relative(REPO, file));
      const missing = SWALLOWED_PATH_METHODS.filter(
        (method) => !new RegExp(`\\b${method}\\s*:`).test(text),
      );
      if (missing.length > 0) {
        offenders.push(`${relative(REPO, file)} is missing ${missing.join(", ")}`);
      }
    }

    expect(
      offenders,
      `these hand-rolled Redis doubles omit a method the cache layer calls while ` +
        `busting, and a bust that throws is swallowed — the test would pass without ` +
        `the invalidation running:\n${offenders.join("\n")}\n` +
        `Use makeRedisDouble() from test/helpers/redis-double.ts.`,
    ).toEqual([]);

    // A green assertion over an empty list is how a derived check fails, so the
    // scan's REACH is pinned — every file that stands up a Redis connection at
    // all, by any means. If the walk breaks, a rename moves the helper, or the
    // literal this greps for changes, this is what says so.
    //
    // It used to pin the number of hand-rolled doubles instead (`> 20`), and the
    // reasoning was sound while the answer was "dozens": finding none should
    // read as the scan breaking rather than as the debt being paid. But #668's
    // whole purpose is to drive that number to zero, so the guard forbade its
    // own goal and fired the moment the consolidation landed. A corpus assertion
    // pins the instrument's reach, never the quantity of what it finds — that is
    // the difference between one that survives the fix and one that blocks it.
    expect(
      filesScanned,
      "the Redis-double scan matched no file at all — it is measuring nothing",
    ).toBeGreaterThan(20);

    // And a ratchet, which is a different thing from a floor: the hand-rolled
    // doubles were consolidated onto `makeRedisDouble()` (#668) and the ones
    // left are named. A new file standing up its own Redis by hand is a new
    // independent claim about Redis that nothing checks, which is the defect
    // #664 closed and this line stops reopening.
    expect(
      handRolled,
      "a test is standing up its own Redis double instead of using " +
        "`makeRedisDouble()` from test/helpers/redis-double.ts. Use the shared one — a " +
        "hand-rolled double is a claim about Redis that only the shared double's own test checks.",
    ).toEqual([]);
  });

  it("every declared exception still names a file that still stands up a double", () => {
    // An allow-list nobody prunes turns into a permanent exemption for files
    // that have moved on. Each entry has to still be a real, still-mocking file.
    const stale = Object.keys(DECLARED_PARTIAL_DOUBLES).filter((entry) => {
      try {
        return !readFileSync(join(REPO, entry), "utf8").includes("createRedisConnection");
      } catch {
        return true;
      }
    });
    expect(
      stale,
      `DECLARED_PARTIAL_DOUBLES lists ${stale.join(", ")}, which no longer exists or no ` +
        `longer mocks createRedisConnection — drop the entry rather than leaving a ` +
        `standing exemption`,
    ).toEqual([]);
  });

  it("the derived surface is non-vacuous and includes the method that caused #664", () => {
    const required = requiredRedisSurface();
    expect(required.length, "no Redis methods were derived from the source").toBeGreaterThan(5);
    // If `scan` ever stops being derived, the check above silently stops
    // enforcing the exact method whose absence started this.
    expect(required, "`scan` is no longer derived from the source").toContain("scan");
  });
});
