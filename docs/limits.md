# A count and a lock for a module (`limitsApi`, experimental since 2.0.0)

"Fifteen messages a minute for this person" and "one answer at a time for this person" are two
calls on the kernel (M81 T81.18). The contract is
[`src/modules/kernel/public/limits.ts`](../src/modules/kernel/public/limits.ts); the worked example
is `startStreamedLookup` in the reference module
([`lookup.service.ts`](../test/fixtures/modules/metered-lookup/lookup.service.ts),
[`stream.ts`](../test/fixtures/modules/metered-lookup/stream.ts)), and the tests that hold the core
to it are [`test/integration/limits-api.test.ts`](../test/integration/limits-api.test.ts).

Both are kept in the instance's Redis, so every API process and the worker see one count and one
lock. **Read "What a lock does not do" before you put one in front of anything that matters.**

```ts
import { LockBusyError, limitsApi, tooManyRequests } from "…/src/modules/kernel/public/limits.js";
```

| Call                                  | What it does                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| `hit(key, { limit, windowSeconds })`  | Counts one, and answers `{ allowed, remaining, retryAfterSeconds }`.                         |
| `tooManyRequests(result, messageKey)` | The 429 for a refused hit, under your key, with `Retry-After`. You throw it.                 |
| `withLock(key, { ttlMs }, work)`      | Runs `work` while holding `key`. Somebody holds it: `LockBusyError` at once, no waiting.     |
| `acquire(key, { ttlMs })`             | Takes `key` for work that outlives the caller. A handle, or `null` where somebody holds it.  |
| `resume(key, token)`                  | The handle of a lock taken elsewhere, from its token: what a job does with a request's lock. |
| `handle.extend(ttlMs)`                | Makes the lock last `ttlMs` from now. `false`: it is not yours any more.                     |
| `handle.release()`                    | Gives it up. Leaves alone a lock that is no longer yours. Never throws.                      |

## Keys

A key is `<your module's id>:<what>`: `lookups:starts:<user id>`, `lookups:answering:<user id>`.
Printable ASCII without spaces, at most 200 characters after the colon; anything else is refused
with an `Error` when you call. The module's id comes first for the reason a wallet idempotency key
begins with it: two modules cannot meet on one name by accident. What follows is yours, and it is
what the limit is _per_: put the person's id in it for a limit per person, an organisation's for
one per organisation, nothing for one across the instance.

The kernel stores a count under `limit:` and a lock under `lock:`, so a key of yours can never be
a key the core keeps in the same Redis.

## A count

```ts
const starts = await limitsApi.hit(`lookups:starts:${userId}`, { limit: 15, windowSeconds: 60 });
if (!starts.allowed) throw tooManyRequests(starts, "lookups.too_many");
```

The answer is 429 with your key, `Retry-After`, and the same number of seconds in
`error.details.retryAfterSeconds`. Declare `429: errorRef` on the route.

- **Count before you spend.** A limit consulted after the work has already let the work happen.
- **A refused hit is counted too.** Somebody hammering a refused door does not earn the next
  window sooner.
- **This is not the request rate limit.** Every route already has one, derived from its path and
  its auth, counted per address. A count of your own is for a rule of the product ("fifteen
  messages a minute"), counted per whatever your key names.

### It is a fixed window, and what that costs

The window opens at the first hit and ends `windowSeconds` later. It is one `INCR` and one key,
and its known weakness is the edge: a caller who spends a whole allowance at the end of one window
and another at the start of the next has done **twice the limit in a moment**. A sliding window
closes that for the price of a second counter and an estimate (Cloudflare measured theirs at
0.003% of requests wrongly judged, over 400 million:
[_How we built rate limiting capable of scaling to millions of domains_](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/));
a log of timestamps closes it exactly, for one entry per hit. Neither is offered: this is for
keeping a person from doing a hundred of something a minute, not for metering. **Choose a limit
that is safe at twice its number**, and where an exact quota is the product (so many a month, paid
for), keep it in your own table.

### When Redis is unreachable

By default each process counts on its own, against the limit divided by `EXPECTED_INSTANCES`:
less exact, still bounded, and the operator's view says the counters are degraded. Pass
`failClosed: true` to refuse instead; do that for a count that protects something an attacker
would multiply by the number of processes (a code somebody could guess), and nowhere else, because
it turns a Redis outage into yours.

## A lock

For work inside one request:

```ts
try {
  return await limitsApi.withLock(`lookups:rebuild:${userId}`, { ttlMs: 30_000 }, () => rebuild());
} catch (error) {
  if (error instanceof LockBusyError) throw new ConflictError({ messageKey: "lookups.rebuilding" });
  throw error;
}
```

A `LockBusyError` you do not catch is answered 409 `limits.busy`. Nobody waits for a lock: the
second caller is refused at once, and whether to try again is the client's decision.

For work a job does after the request is over, the request takes the lock and the job takes it
over. Keep the token where the job will find it (your own row, or the job's data):

```ts
// the request
const lock = await limitsApi.acquire(`lookups:answering:${userId}`, { ttlMs: 90_000 });
if (!lock) throw new ConflictError({ messageKey: "lookups.already_answering" });
await insertLookup({ …, lockToken: lock.token }); // release it yourself if what follows fails

// the job, each time it starts
const lock = limitsApi.resume(`lookups:answering:${userId}`, lookup.lockToken);
await lock.extend(90_000); // false: it ran out while the job waited
// … the work …
await lock.release();
```

**`ttlMs` is not optional and has no default.** A lock always has a lifetime, from 1 ms to a day:
a holder that died frees it by not being there. Choose the longest the work may honestly take plus
a margin, and `extend` from the job rather than choosing an hour.

When Redis is unreachable a lock is **refused**: `acquire` and `withLock` throw 503
`limits.unavailable`, because a lock that could not be taken is not held. `extend` answers `false`
and `release` does nothing; the lifetime ends the lock.

### How it is made

The single-instance lock of the Redis documentation
([_Distributed locks with Redis_](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/),
"Correct implementation with a single instance"). `SET key token NX PX ttl` takes it, with a
random token of 20 bytes. Release and extend are scripts that compare the token first, so a holder
whose lifetime ran out cannot delete or extend the lock of whoever took it next; a plain `DEL`
would.

### What a lock does not do

It keeps two things from **starting**. It does not make something happen **once**.

- **The lifetime is a guess about how long the work takes.** A holder that is slower than its
  lifetime (a provider that stalled, a process that was paused, a job that waited in a long queue)
  goes on working after the lock is somebody else's. Nothing stops it and nothing tells it;
  `extend` answering `false` is the only notice, and only to a holder that asks.
- **It is one Redis.** A lock taken a moment before the store restarted without its last second,
  or failed over to a replica that had not received it, is gone and can be taken again while its
  first holder still works. Redis ends a lifetime by the wall clock, so a clock that jumps can end
  one early.
- **It issues no fencing token.** Martin Kleppmann's criticism of locking with Redis
  ([_How to do distributed locking_](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html))
  is that a lock is safe for _correctness_ only where the resource it protects refuses a holder
  that is out of date, by a number that grows with each grant. The Redis documentation's own
  disclaimer now says the same ("you should implement fencing tokens"); the counterpoint it links
  is antirez's ([_Is Redlock safe?_](http://antirez.com/news/101)). Whoever is right about
  Redlock, nothing here issues such a number, and a random token cannot be compared for age.

So this is what Kleppmann calls a lock for _efficiency_, which is the kind a single Redis is good
for: it saves doing a thing twice, and when it fails the cost is the thing done twice. Redlock
(five stores and a majority) is deliberately not offered: it adds no fencing, and it is more
machinery than an efficiency lock is worth.

**Never hang money, or anything that must happen once, on a lock.**

| What must hold                         | What makes it hold                                                        |
| -------------------------------------- | ------------------------------------------------------------------------- |
| A charge happens once                  | The wallet's `idempotencyKey` (`walletApi.charge`, `hold`, `withCharge`). |
| A record is written once               | A unique index on your table, and the caught violation.                   |
| A state changes once                   | A conditional update: `UPDATE … WHERE id = … AND status = 'PENDING'`.     |
| A person does not start two by mistake | A lock. This one.                                                         |

The reference module shows the division. Its lock keeps a person to one streamed answer at a time.
If the lock runs out while the job waits and a second answer starts, both are produced, and each
is paid for exactly once, because each has a hold of its own taken by an idempotency key. The lock
failing costs the person a second answer they asked for; it cannot cost them a second charge for
one.

## Stability

`limitsApi` is `experimental`: a release may change it with an upgrade note, until a second
product has been built on it. It has no row in the extension-point catalogue, because the catalogue
has no row kind for an API object (`walletApi`, `paymentsApi`, `realtimeApi` and `identityApi`
have none for the same reason).
