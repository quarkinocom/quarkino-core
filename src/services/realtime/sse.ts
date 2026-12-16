import type { ServerResponse } from "node:http";
import type { Frame, Transport } from "./connection.js";

/**
 * Server-Sent Events, as a transport of the hub (M81 T81.3, D81.2).
 *
 * An event of a topic is `id`, `event` and one `data` line; the `id` is the
 * connection's cursor, which a browser sends back as `Last-Event-ID` by
 * itself. What the layer says about the connection is an event named `rt.*`
 * with no `id`, so it never moves the cursor. JSON has no raw line break, so
 * one `data:` line always holds a whole frame.
 */

/** How long a client waits before it reconnects, unless told otherwise. */
export const DEFAULT_RETRY_MS = 3_000;
/** How long a client of a stopping process has to take what it was sent. */
const FINAL_GRACE_MS = 1_000;

export function sseFrame(frame: Frame): string {
  if (frame.type === "event") {
    const data = JSON.stringify({ topic: frame.topic, offset: frame.offset, data: frame.data });
    return `id: ${frame.cursor}\nevent: ${frame.name}\ndata: ${data}\n\n`;
  }
  return `event: ${frame.name}\ndata: ${JSON.stringify(frame.data)}\n\n`;
}

export function createSseTransport(raw: ServerResponse): Transport {
  let open = true;
  const write = (text: string): boolean => {
    if (!open || raw.writableEnded || raw.destroyed) return true;
    return raw.write(text);
  };
  return {
    name: "sse",
    send: (frame) => write(sseFrame(frame)),
    heartbeat: () => write(": hb\n\n"),
    close(options) {
      if (!open) return;
      if (options?.retryMs !== undefined) write(`retry: ${Math.round(options.retryMs)}\n\n`);
      open = false;
      // The response said `Connection: close` when it began (`serve.ts`), so
      // ending it closes the socket once the client has what was written.
      raw.end();
      if (options?.final) {
        // A reader that takes nothing never lets the end be written, and the
        // server would wait on its socket for as long as it stayed (T81.1's
        // finding). A stopping process waits a second and no more.
        const socket = raw.socket;
        const timer = setTimeout(() => socket?.destroy(), FINAL_GRACE_MS);
        timer.unref();
        raw.once("close", () => clearTimeout(timer));
      }
    },
    onDrain(listener) {
      raw.on("drain", listener);
    },
    onClose(listener) {
      raw.once("close", () => {
        open = false;
        listener();
      });
    },
  };
}
