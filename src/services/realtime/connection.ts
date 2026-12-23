import { isLiveKind, type AnyStreamKind } from "./define.js";
import type { Cursor } from "./keys.js";
import { noteRealtime } from "./stats.js";

/**
 * One client's connection, as the hub sees it (M81 T81.3): what it subscribed
 * to, what is waiting to be written to it, and the transport that writes.
 *
 * A transport is an adapter. Server-Sent Events and WebSocket frame the same
 * things differently and know nothing else; the queue, the joining of pieces
 * and the rule for a reader that cannot keep up are here, once.
 */

/** Something the layer itself says: `rt.subscribed`, `rt.denied`, `rt.reset`, … */
export interface LayerFrame {
  readonly type: "rt";
  readonly name: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** An event of a topic, with the connection's cursor once the reader has it. */
export interface EventFrame {
  readonly type: "event";
  readonly topic: string;
  readonly name: string;
  readonly offset: number;
  readonly data: unknown;
  /** The connection's cursor after this event: an SSE `id`, a WebSocket frame's `cursor`. */
  readonly cursor: string;
}

export type Frame = LayerFrame | EventFrame;

export interface Transport {
  /** Which of the two this is: what an operator counts connections by (T81.4). */
  readonly name: "sse" | "ws";
  /** Write a frame. False when the socket's buffer is full: wait for `onDrain`. */
  send(frame: Frame): boolean;
  /** A line that carries nothing, to keep a proxy from closing an idle connection. */
  heartbeat(): boolean;
  /**
   * End the response. `retryMs` tells a client how long to wait before it
   * comes back. `final`: the process is stopping, so the socket is destroyed
   * shortly whether or not the client took what it was sent (T81.4).
   */
  close(options?: { retryMs?: number; final?: boolean }): void;
  /** Called when the socket can take more. */
  onDrain(listener: () => void): void;
  /** Called once when the client went away, or the socket failed. */
  onClose(listener: () => void): void;
}

export interface QueueLimits {
  readonly maxEvents: number;
  readonly maxBytes: number;
}

interface Queued {
  frame: Frame;
  bytes: number;
  kind: AnyStreamKind | null;
}

/** What a frame weighs in the queue: its data as JSON, and the frame around it. */
const weigh = (frame: Frame): number =>
  Buffer.byteLength(JSON.stringify(frame.data ?? null), "utf8") +
  (frame.type === "event" ? frame.cursor.length + frame.topic.length : 0) +
  64;

export type Overflow = "disconnect" | "dropped";

export class ConnectionQueue {
  private readonly queue: Queued[] = [];
  private bytes = 0;
  private writable = true;
  /** The most the queue has held, for the test that it is bounded. */
  peakBytes = 0;
  /** Events dropped by `drop_oldest` or on arrival (a live kind's), and joined by `coalesce`. */
  dropped = 0;
  joined = 0;
  private emptied: (() => void) | null = null;

  constructor(
    private readonly transport: Transport,
    private readonly limits: QueueLimits,
    private readonly onOverflow: (kind: AnyStreamKind) => void,
    private readonly onWritten: () => void,
  ) {
    transport.onDrain(() => {
      this.writable = true;
      this.flush();
    });
  }

  get queuedBytes(): number {
    return this.bytes;
  }

  get queuedEvents(): number {
    return this.queue.length;
  }

  /** Write now when the socket takes it and nothing is waiting; queue otherwise. */
  push(frame: Frame, kind: AnyStreamKind | null): void {
    if (this.writable && this.queue.length === 0) {
      this.write(frame);
      return;
    }
    if (kind && frame.type === "event" && isLiveKind(kind)) {
      // Said once, to whoever can take it now: a reader whose queue waits
      // loses it, and keeps its connection and the logged events behind it.
      this.dropped += 1;
      noteRealtime("droppedSlowReader");
      return;
    }
    if (kind && frame.type === "event" && this.join(frame, kind)) return;
    const queued = { frame, bytes: weigh(frame), kind };
    this.queue.push(queued);
    this.bytes += queued.bytes;
    this.peakBytes = Math.max(this.peakBytes, this.bytes);
    if (kind && this.over()) this.overflow(frame as EventFrame, kind);
  }

  private over(): boolean {
    return this.queue.length > this.limits.maxEvents || this.bytes > this.limits.maxBytes;
  }

  /** Text arriving in pieces: the piece before, still waiting, takes this one in. */
  private join(frame: EventFrame, kind: AnyStreamKind): boolean {
    const last = this.queue.at(-1);
    if (
      !kind.coalesce ||
      frame.name !== kind.coalesce.event ||
      !last ||
      last.frame.type !== "event" ||
      last.frame.topic !== frame.topic ||
      last.frame.name !== frame.name
    ) {
      return false;
    }
    const merged: EventFrame = {
      ...frame,
      data: kind.coalesce.merge(last.frame.data, frame.data),
    };
    const bytes = weigh(merged);
    // A joined piece too large for one event is two events again.
    if (bytes > this.limits.maxBytes / 2) return false;
    this.bytes += bytes - last.bytes;
    last.frame = merged;
    last.bytes = bytes;
    this.joined += 1;
    this.peakBytes = Math.max(this.peakBytes, this.bytes);
    if (this.over()) this.overflow(merged, kind);
    return true;
  }

  private overflow(frame: EventFrame, kind: AnyStreamKind): void {
    if (kind.slowConsumer === "disconnect") {
      this.onOverflow(kind);
      return;
    }
    // Only the latest matters: the topic's oldest waiting events make room.
    for (let index = 0; index < this.queue.length - 1 && this.over();) {
      const queued = this.queue[index]!;
      if (queued.frame.type === "event" && queued.frame.topic === frame.topic) {
        this.queue.splice(index, 1);
        this.bytes -= queued.bytes;
        this.dropped += 1;
        noteRealtime("droppedSlowReader");
      } else {
        index += 1;
      }
    }
    // Still over: other topics' events fill it, and theirs is the rule that applies.
    if (this.over()) this.onOverflow(kind);
  }

  private write(frame: Frame): void {
    this.writable = this.transport.send(frame);
    this.onWritten();
  }

  private flush(): void {
    while (this.writable && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.bytes -= next.bytes;
      this.write(next.frame);
    }
    if (this.queue.length === 0 && this.emptied) {
      const run = this.emptied;
      this.emptied = null;
      run();
    }
  }

  /** Run once nothing is waiting: at once, or when the last waiting frame was written. */
  whenEmpty(run: () => void): void {
    if (this.queue.length === 0) run();
    else this.emptied = run;
  }

  /** Forget what is waiting: the connection is going away. */
  clear(): void {
    this.queue.length = 0;
    this.bytes = 0;
  }
}

export interface Subscription {
  readonly topic: string;
  readonly kind: AnyStreamKind;
  /** The last event handed to the connection's queue. */
  cursor: Cursor;
  running: boolean;
  again: boolean;
  attached: boolean;
}
