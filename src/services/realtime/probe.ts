import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * A stream that says one thing and waits (M81 T81.4): what `quarkino doctor`
 * reads through the instance's public address to learn whether a proxy on the
 * way holds a streamed response back.
 *
 * A proxy that buffers delivers a response when it ends, or when a buffer
 * fills. So the probe writes one event at once and keeps the response open for
 * three seconds more: a reader that has the event within two knows it was
 * passed on as it was written, and one that has it only when the response ends
 * knows it was not.
 *
 * It is not a connection of the hub, on purpose. Nothing may be read here, so
 * there is nobody to authorise and nothing to count a person by; a doctor has
 * no session to present; and a topic anybody could open as nobody would be a
 * place to hold connections for free. This holds a socket for three seconds
 * and no longer, behind the route's own limit on opening.
 */

/** How long the response stays open after its one event. */
export const PROBE_HOLD_MS = 3_000;

export function serveProbe(request: FastifyRequest, reply: FastifyReply): void {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    // The same three a real stream sends: the probe is of how a proxy treats those.
    "cache-control": "no-cache, no-transform",
    "x-accel-buffering": "no",
    connection: "close",
  });
  raw.write(`event: rt.probe\ndata: ${JSON.stringify({ holdMs: PROBE_HOLD_MS })}\n\n`);

  let untrack: () => void = () => undefined;
  const end = () => {
    clearTimeout(timer);
    untrack();
    if (!raw.writableEnded) raw.end();
  };
  const timer = setTimeout(end, PROBE_HOLD_MS);
  timer.unref();
  // Ended with the hub's connections when the process stops: nothing open
  // waits out its three seconds while a deploy does.
  untrack = request.server.realtimeHub.onStop(end);
  raw.once("close", end);
}
