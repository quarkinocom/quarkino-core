import { ConflictError } from "../../utils/app-error.js";
import type { AnyStreamKind } from "./define.js";
import { parseTopic } from "./keys.js";
import { declaredKind } from "./registry.js";

/**
 * A producer's handle on one topic (M81 T81.6).
 *
 * Text arrives from a provider in pieces far smaller, and far more often, than
 * anything a screen needs. A writer joins the pieces written within `flushMs`
 * into one event, by the `coalesce` its kind declared, so the log holds a
 * tenth of the events and a reader loses nothing. A write resolves when its
 * piece is in the log, which is the back-pressure: a producer that awaits its
 * writes cannot run ahead of the store.
 *
 * It is also where a producer learns it was asked to stop. Nothing interrupts
 * a job; `stopRequested` is a signal the job reads between pieces, and hands
 * to whatever it is waiting on.
 */

export interface StreamWriter {
  /** Queue a piece; resolves when it is in the log. Rejects once the topic is closed. */
  write(name: string, data: unknown): Promise<void>;
  /** Flush, then publish the terminal event. The writer is done after it. */
  end(name: string, data: unknown): Promise<void>;
  /** Stop watching, without ending the topic: for a producer that gives the topic to another. */
  dispose(): void;
  /**
   * Aborted when a reader asked for a stop (the reason is the reader's), or when
   * the kind's feature or the whole layer went off (the reason is
   * `SWITCHED_OFF`). Nobody asked in the second case: a producer whose work is
   * paid for, or kept in its own table, may go on without readers.
   */
  readonly stopRequested: AbortSignal;
}

export interface WriterOptions {
  /** How long pieces are joined for before they are published. 40 ms where it is not said. */
  readonly flushMs?: number;
  /** A joined piece this large is published at once. 4 kB where it is not said. */
  readonly maxBytes?: number;
}

const DEFAULTS = { flushMs: 40, maxBytes: 4 * 1024 };
/** How often a writer that is not writing asks whether it was told to stop. */
const STOP_POLL_MS = 500;

/** The reason `stopRequested` carries when the kind was switched off rather than stopped by a reader. */
export const SWITCHED_OFF = "switched off";

interface Pending {
  name: string;
  data: unknown;
  waiters: { resolve: () => void; reject: (error: unknown) => void }[];
}

/** What a writer does through the layer's API, handed to it: the API makes writers. */
export interface WriterDoors {
  publish(topic: string, event: { name: string; data: unknown }): Promise<unknown>;
  stopRequested(topic: string): Promise<string | null>;
  switchedOn(kind: AnyStreamKind): Promise<boolean>;
}

export function createWriter(
  topic: string,
  options: WriterOptions,
  doors: WriterDoors,
): StreamWriter {
  const flushMs = options.flushMs ?? DEFAULTS.flushMs;
  const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
  const parsed = parseTopic(topic);
  const kind = parsed ? declaredKind(parsed.kind)?.kind : undefined;
  const stop = new AbortController();

  let pending: Pending | null = null;
  let timer: NodeJS.Timeout | null = null;
  let ended = false;
  /** One publish at a time, in the order written. */
  let chain: Promise<void> = Promise.resolve();

  const checkStop = async (): Promise<void> => {
    if (stop.signal.aborted || ended) return;
    const reason = await doors.stopRequested(topic);
    if (reason !== null) stop.abort(reason);
    else if (kind && !(await doors.switchedOn(kind))) stop.abort(SWITCHED_OFF);
  };
  const poll = setInterval(() => void checkStop(), STOP_POLL_MS);
  poll.unref();

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = pending;
    pending = null;
    if (!batch) return chain;
    chain = chain.then(async () => {
      try {
        await doors.publish(topic, { name: batch.name, data: batch.data });
        for (const waiter of batch.waiters) waiter.resolve();
      } catch (error) {
        for (const waiter of batch.waiters) waiter.reject(error);
      }
      await checkStop();
    });
    return chain;
  };

  const closed = () => new ConflictError({ messageKey: "realtime.topic_closed" });

  return {
    stopRequested: stop.signal,
    write(name, data) {
      if (ended) return Promise.reject(closed());
      return new Promise<void>((resolve, reject) => {
        const joins = kind?.coalesce?.event === name;
        if (pending && (!joins || pending.name !== name)) void flush();
        if (pending && kind?.coalesce) {
          pending.data = kind.coalesce.merge(pending.data, data);
          pending.waiters.push({ resolve, reject });
        } else {
          pending = { name, data, waiters: [{ resolve, reject }] };
        }
        const large = Buffer.byteLength(JSON.stringify(pending.data), "utf8") >= maxBytes;
        if (!joins || large || flushMs <= 0) void flush();
        else timer ??= setTimeout(() => void flush(), flushMs);
      });
    },
    async end(name, data) {
      if (ended) throw closed();
      ended = true;
      clearInterval(poll);
      await flush();
      await chain;
      await doors.publish(topic, { name, data });
    },
    dispose() {
      ended = true;
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      void flush();
    },
  };
}
