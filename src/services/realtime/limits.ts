import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { LimitReachedError, ServiceUnavailableError } from "../../utils/app-error.js";
import type { StreamSubject } from "./define.js";
import type { RealtimeHub } from "./hub.js";
import {
  DEFAULT_PRINCIPAL_CONNECTIONS,
  declaredPrincipalType,
  principalCeiling,
  principalHolder,
} from "./principals.js";
import { RealtimeStoreError, withStore } from "./log.js";
import type { RealtimeSettings } from "./settings.js";
import { noteRealtime } from "./stats.js";

/**
 * How many live connections there may be (M81 T81.4).
 *
 * A connection is a resource a person holds for free, so it is counted twice
 * before it starts, and refused as an HTTP answer while there still is one to
 * give:
 *
 * - **Per process**, in memory: what this process holds, and what it has let
 *   in and not yet opened. Over it is 503: the process is full, and another
 *   one, or this one a moment later, is not.
 * - **Per person**, in Redis: a person's connections are on whichever process
 *   the balancer chose, so no process can count them alone. Over it is 429.
 *
 * ## The count of a person
 *
 * A sorted set `rt:conns:<user id>`: a member per connection, scored by when
 * its process last said it was alive. Taking a place is one script, so two
 * processes that each see four cannot both let a fifth and a sixth in: the
 * script removes what nobody refreshed for three heartbeats, counts, and adds
 * the newcomer only under the ceiling. Redis runs a script alone, which is the
 * whole of the guarantee, and why this is not `limitsApi`'s lock (a lock keeps
 * two things from starting; it does not make a count right, `docs/limits.md`).
 *
 * A process that died closes nothing. Its members stop being refreshed and are
 * dropped by the next arrival's script, so a crash locks a person out for three
 * heartbeats at most and never for good. The price is the mirror image: a
 * process paused for longer than that is counted as gone while its connections
 * are still open, and the person may briefly hold more than the ceiling. A
 * ceiling on a free resource may be soft by one pause; it may not be a lock-out.
 *
 * The score is this process's clock, not the store's: the three-heartbeat
 * window is tens of seconds, and API processes whose clocks disagree by that
 * much have other problems first.
 *
 * Nobody signed in has no place to be counted in: the per-process ceiling and
 * the route's own limit on opening (per address) are what hold a guest.
 *
 * A principal (D-011 K3) is counted as a person is, under a holder no user id
 * can take (`p:<type>:<id>`), against its type's own ceiling
 * (`maxConnections`) rather than the instance's per-person setting.
 */

/** A place somebody was let in for, to be opened or given back. */
export interface Seat {
  /** The connection's id: the member of the person's set. */
  readonly id: string;
  /** Whose count it is in: a user id, a principal's `p:<type>:<id>`, or null for nobody. */
  readonly holder: string | null;
}

/** Who a place is counted for, and how many such places they may hold. */
export interface SeatHolder {
  readonly key: string | null;
  /** The ceiling for this holder; absent, the instance's per-person setting. */
  readonly max?: number;
}

/** Heartbeats after which a member nobody refreshed no longer counts. */
export const STALE_AFTER_HEARTBEATS = 3;
/** How long a place let in may wait to be opened: a handshake, not a visit. */
const UNOPENED_SEAT_MS = 10_000;
/** A full process is asked again within this many seconds, spread so the askers do not arrive together. */
const FULL_RETRY_SECONDS = { min: 1, max: 5 };

const connectionsKey = (holder: string): string => `rt:conns:${holder}`;

/** KEYS[1] the person's set. ARGV: stale-before, ceiling, now, member, the set's own lifetime. */
const TAKE_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

interface Held {
  readonly seat: Seat;
  /** Cleared when the connection opens: a place nobody opened is given back. */
  unopened: NodeJS.Timeout | null;
}

let clock: () => number = Date.now;

/** Test seam: the clock a member is scored by (`null` puts the real one back). */
export function setRealtimeLimitsClockForTests(next: (() => number) | null): void {
  clock = next ?? Date.now;
}

export class ConnectionSeats {
  private readonly held = new Map<string, Held>();
  private lastRefreshAt = 0;
  /** How often the members are refreshed: the heartbeat of the latest arrival. */
  private heartbeatMs = 15_000;
  /** Test seam: false stops the refreshing, as a process that died does. */
  refreshing = true;

  /** Places let in and not opened yet: they count against the process. */
  get unopened(): number {
    let count = 0;
    for (const entry of this.held.values()) if (entry.unopened) count += 1;
    return count;
  }

  /**
   * Take a place for one connection. `open` is what the process already holds.
   * Rejects with the answer the client is given; resolves with a seat that
   * must be opened (`hub.open`) or given back (`release`).
   */
  async take(
    who: string | null | SeatHolder,
    settings: Pick<RealtimeSettings, "maxPerUser" | "maxPerProcess" | "heartbeatMs">,
    open: number,
    reply?: FastifyReply,
  ): Promise<Seat> {
    const holder = who !== null && typeof who === "object" ? who.key : who;
    const max =
      who !== null && typeof who === "object" && who.max !== undefined
        ? who.max
        : settings.maxPerUser;
    if (open + this.unopened >= settings.maxPerProcess) {
      const { min, max } = FULL_RETRY_SECONDS;
      void reply?.header("retry-after", String(min + Math.floor(Math.random() * (max - min + 1))));
      noteRealtime("refusedPerProcess");
      throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
    }
    const seat: Seat = Object.freeze({ id: randomUUID(), holder });
    this.heartbeatMs = settings.heartbeatMs;
    if (holder !== null) {
      const now = clock();
      const window = settings.heartbeatMs * STALE_AFTER_HEARTBEATS;
      let taken: unknown;
      try {
        taken = await withStore((redis) =>
          redis.eval(
            TAKE_SCRIPT,
            1,
            connectionsKey(holder),
            String(now - window),
            String(max),
            String(now),
            seat.id,
            // Gone by itself once nobody could still be counted in it.
            String(window * 2),
          ),
        );
      } catch (error) {
        if (!(error instanceof RealtimeStoreError)) throw error;
        // Not counted is not let in: the stream needs the same store anyway.
        throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
      }
      if (taken !== 1) {
        noteRealtime("refusedPerPerson");
        // The soonest the count can fall by itself is a heartbeat away.
        throw new LimitReachedError(settings.heartbeatMs / 1_000, {
          messageKey: "realtime.too_many_connections",
          params: { max },
        });
      }
    }
    const entry: Held = { seat, unopened: null };
    entry.unopened = setTimeout(() => this.release(seat), UNOPENED_SEAT_MS);
    entry.unopened.unref();
    this.held.set(seat.id, entry);
    return seat;
  }

  /** The connection is open: its place is held until it closes. */
  opened(seat: Seat): void {
    const entry = this.held.get(seat.id);
    if (!entry?.unopened) return;
    clearTimeout(entry.unopened);
    entry.unopened = null;
  }

  /** Give a place back. Best effort in the store: what is not removed lapses. */
  release(seat: Seat): void {
    const entry = this.held.get(seat.id);
    if (!entry) return;
    if (entry.unopened) clearTimeout(entry.unopened);
    this.held.delete(seat.id);
    const { holder } = seat;
    if (holder !== null) {
      void withStore((redis) => redis.zrem(connectionsKey(holder), seat.id)).catch(() => {});
    }
  }

  /**
   * Give every place back and wait for the store to have heard: a process that
   * stops cleanly must not leave the people it served counted for three more
   * heartbeats, while their clients are already reconnecting elsewhere.
   */
  async releaseAll(): Promise<void> {
    const seats = [...this.held.values()].map((entry) => entry.seat);
    for (const entry of this.held.values()) if (entry.unopened) clearTimeout(entry.unopened);
    this.held.clear();
    const counted = seats.filter((seat) => seat.holder !== null);
    if (counted.length === 0) return;
    await withStore((redis) => {
      const pipeline = redis.pipeline();
      for (const seat of counted) pipeline.zrem(connectionsKey(seat.holder!), seat.id);
      return pipeline.exec();
    }).catch(() => {});
  }

  /** Called by the hub's timer: say every held place is alive, once a heartbeat. */
  tick(): void {
    const now = clock();
    if (!this.refreshing || now - this.lastRefreshAt < this.heartbeatMs) return;
    this.lastRefreshAt = now;
    const counted = [...this.held.values()].filter((entry) => entry.seat.holder !== null);
    if (counted.length === 0) return;
    const lifetime = this.heartbeatMs * STALE_AFTER_HEARTBEATS * 2;
    void withStore((redis) => {
      const pipeline = redis.pipeline();
      for (const { seat } of counted) {
        const key = connectionsKey(seat.holder!);
        pipeline.zadd(key, now, seat.id);
        pipeline.pexpire(key, lifetime);
      }
      return pipeline.exec();
    }).catch(() => {
      // The store did not answer: said again at the next heartbeat.
    });
  }
}

/**
 * Who a subject's connection is counted for: a person by their id, a
 * principal under its own holder and its type's ceiling, nobody by nothing.
 * 🔒 Read from the admitted subject only: a session cookie that rode along with
 * a principal's ticket is not who the connection is.
 */
export function holderOf(subject: StreamSubject): string | null | SeatHolder {
  if (subject.principal !== null) {
    const type = declaredPrincipalType(subject.principal.type);
    return {
      key: principalHolder(subject.principal),
      max: type ? principalCeiling(type) : DEFAULT_PRINCIPAL_CONNECTIONS,
    };
  }
  return subject.userId;
}

const seats = new WeakMap<FastifyRequest, Seat>();

/**
 * Let a request in for one connection, or answer why not (429, 503), while the
 * answer can still be an HTTP one: before a response is hijacked, before a
 * socket is upgraded.
 */
export async function admitConnection(
  request: FastifyRequest,
  reply: FastifyReply,
  hub: RealtimeHub,
  who: string | null | SeatHolder,
  settings: Pick<RealtimeSettings, "maxPerUser" | "maxPerProcess" | "heartbeatMs">,
): Promise<Seat> {
  const seat = await hub.seats.take(who, settings, hub.stats().connections, reply);
  seats.set(request, seat);
  return seat;
}

/** The place a request was let in for, by a hook that ran before its handler. */
export function seatOf(request: FastifyRequest): Seat | undefined {
  return seats.get(request);
}
