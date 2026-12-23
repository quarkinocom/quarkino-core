/**
 * The one in-memory Redis stand-in (#664).
 *
 * ## Why this exists
 *
 * A test double is a CLAIM about the real thing, and until something checks it,
 * an untested one. The suite had grown fifty-odd hand-rolled Redis doubles, each
 * an independent claim, and they had drifted: some modelled `scan`, most did
 * not. That is not a cosmetic inconsistency, because of how the cache layer is
 * written — every bust is wrapped in `catch {}` on the argument that a failed
 * invalidation is bounded by the TTL. So a double missing `scan` does not throw
 * a visible error. `redis.scan` is `undefined`, the call throws, the catch
 * swallows it, and the test that believed it was exercising a cache bust passes
 * without the bust ever running.
 *
 * That is exactly what happened: three cache-invalidation tests were green
 * against a fake Redis with no `scan`, and four caches bust by pattern scan
 * (`taxonomy-cache`, `sale-rules-cache`, `entitlement-cache`, `content-page-cache`).
 *
 * ## What it models
 *
 * The surface the code actually calls, no more — `test/endpoint/_meta/test-doubles.test.ts`
 * derives that set from the source and fails naming anything this is missing, so
 * the two cannot drift apart silently the way the hand-rolled ones did.
 *
 * `store` and `client` are kept as separate fields because that is the shape the
 * existing doubles have, and tests assert against `store` directly. `ttls` joined
 * them in M63 T63.3 — see its own comment for why recording an expiry is a
 * claim worth modelling and enforcing one is not.
 *
 * ## Using it from a `vi.mock` factory
 *
 * `vi.mock` factories are hoisted above imports, so a statically imported helper
 * is not available inside one. The dynamic form works:
 *
 * ```ts
 * const fakeRedis = await vi.hoisted(
 *   async () => (await import("../helpers/redis-double.js")).makeRedisDouble(),
 * );
 * vi.mock("../../src/lib/queue/connection.js", () => ({
 *   createRedisConnection: () => fakeRedis.client,
 * }));
 * ```
 */

/** A queued pipeline/multi command, replayed on `exec()`. */
type Queued = () => void;

export interface RedisDouble {
  /** String keys, as the caches store them. Asserted against directly by tests. */
  store: Map<string, string>;
  /** Set keys, used by the page cache's dependency index. */
  sets: Map<string, Set<string>>;
  /**
   * The lifetime each key was written with, in seconds (M63 T63.3 AC 9).
   *
   * RECORDED, not enforced: nothing here expires. The distinction matters and
   * the header above states the rule it follows — a double that pretended to
   * expire would be a new untested claim, and a test built on it would be
   * asserting the double rather than the code. What this models is the argument
   * the caller passed, which is exactly the thing a caller can get wrong.
   *
   * It exists because a scheduled block's due moment must not be served past,
   * and the mechanism for that is a shorter TTL — a claim nothing could check
   * while TTLs were dropped on the floor.
   */
  ttls: Map<string, number>;
  client: Record<string, unknown>;
}

/** `taxonomy:v1:*` → a RegExp, with every other metacharacter escaped. */
function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
}

export function makeRedisDouble(): RedisDouble {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const ttls = new Map<string, number>();

  const matching = (pattern: string): string[] => {
    const re = globToRegExp(pattern);
    return [...store.keys(), ...sets.keys()].filter((key) => re.test(key));
  };

  const del = (...keys: string[]): Promise<number> => {
    let removed = 0;
    for (const key of keys.flat()) {
      if (store.delete(key)) removed += 1;
      if (sets.delete(key)) removed += 1;
    }
    return Promise.resolve(removed);
  };

  /**
   * `set(key, value)`, with an expiry in seconds (`"EX", n`) or milliseconds
   * (`"PX", n`, kept here in seconds), and `"NX"`: only where the key is not
   * there, answering `null` where it is (the payment re-check's pace, #174).
   * Nothing expires on its own: a test that needs the time to have passed
   * deletes the key.
   */
  const set = (key: string, value: string, ...args: unknown[]): Promise<string | null> => {
    const flags = args.map((arg) => (typeof arg === "string" ? arg.toUpperCase() : arg));
    if (flags.includes("NX") && (store.has(key) || sets.has(key))) return Promise.resolve(null);
    store.set(key, value);
    const mode = flags[0];
    if (mode === "EX" && typeof args[1] === "number") ttls.set(key, args[1]);
    if (mode === "PX" && typeof args[1] === "number") ttls.set(key, Math.ceil(args[1] / 1000));
    return Promise.resolve("OK");
  };

  /**
   * `INCR` — the counter primitive `degradable-counter.ts` is built on.
   *
   * Added by M67 T67.6, and its absence is worth recording: the double
   * supported `expire` and not `incr`, so any code using the abuse counters saw
   * a store that THREW on every hit. For a fail-closed counter that reads as
   * "the store is down", so every request was refused — and a test written
   * against it would have been a test of the double's gap rather than of the
   * limiter, passing for exactly the wrong reason.
   *
   * A missing key starts at 1, as Redis does. Values are stored as strings
   * because everything else in this double does, and because that is what
   * `get` must return.
   */
  const incr = (key: string): Promise<number> => {
    const next = Number(store.get(key) ?? 0) + 1;
    store.set(key, String(next));
    return Promise.resolve(next);
  };

  const expire = (key: string, seconds: number): Promise<number> => {
    if (!store.has(key) && !sets.has(key)) return Promise.resolve(0);
    ttls.set(key, seconds);
    return Promise.resolve(1);
  };

  const sadd = (key: string, ...members: string[]): Promise<number> => {
    const existing = sets.get(key) ?? new Set<string>();
    const before = existing.size;
    for (const member of members.flat()) existing.add(member);
    sets.set(key, existing);
    return Promise.resolve(existing.size - before);
  };

  /**
   * `pipeline()` and `multi()` queue and replay. The real client returns
   * `[error, result]` pairs from `exec()`; nothing in this codebase reads them,
   * so the shape is honoured and the values are not invented.
   */
  const pipeline = () => {
    const queued: Queued[] = [];
    const chain = {
      set: (key: string, value: string, ...args: unknown[]) => {
        queued.push(() => void set(key, value, ...args));
        return chain;
      },
      sadd: (key: string, ...members: string[]) => {
        queued.push(() => void sadd(key, ...members));
        return chain;
      },
      del: (...keys: string[]) => {
        queued.push(() => void del(...keys));
        return chain;
      },
      // Recorded in `ttls`, never enforced — see the field's own comment.
      expire: (key: string, seconds: number) => {
        queued.push(() => void expire(key, seconds));
        return chain;
      },
      exec: () => {
        for (const run of queued) run();
        const count = queued.length;
        queued.length = 0;
        return Promise.resolve(Array.from({ length: count }, () => [null, "OK"]));
      },
    };
    return chain;
  };

  const client = {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    set,
    del,
    mget: (...keys: string[]) => Promise.resolve(keys.flat().map((k) => store.get(k) ?? null)),
    keys: (pattern: string) => Promise.resolve(matching(pattern)),
    /**
     * One-shot: every match is returned with a `"0"` cursor. The callers loop
     * until the cursor comes back `"0"`, so a single pass terminates correctly.
     */
    scan: (_cursor: string, _match: string, pattern: string) =>
      Promise.resolve<[string, string[]]>(["0", matching(pattern)]),
    smembers: (key: string) => Promise.resolve([...(sets.get(key) ?? [])]),
    scard: (key: string) => Promise.resolve(sets.get(key)?.size ?? 0),
    sadd,
    ttl: (key: string) => Promise.resolve(ttls.get(key) ?? (store.has(key) ? -1 : -2)),
    expire,
    incr,
    pipeline,
    multi: pipeline,
    quit: () => Promise.resolve("OK"),
    on: () => {},
  };

  return { store, sets, ttls, client };
}
