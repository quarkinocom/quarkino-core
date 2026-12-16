import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { runInComposition, type Composition } from "../modules/composed.js";
import { RealtimeHub, shutdownRetryMs } from "../services/realtime/hub.js";

declare module "fastify" {
  interface FastifyInstance {
    /** The hub of this application's live connections (M81 T81.3). */
    realtimeHub: RealtimeHub;
  }
}

/**
 * One hub per application (M81 T81.3, D81.1).
 *
 * Made here, at boot and outside any request, and it connects to nothing until
 * its first client: an instance nobody streams from holds no subscriber. Being
 * made outside a request matters. The hub's timer and its subscriber live for
 * the life of the process, and one created inside a request would carry that
 * request's context (its actor, its composition) into everything it ever did.
 */
export default fp(function realtimePlugin(
  fastify: FastifyInstance,
  options: { composition: Composition },
) {
  const hub = new RealtimeHub((work) => runInComposition(options.composition, work));
  fastify.decorate("realtimeHub", hub);
  // Before the server waits for its connections: an open stream would hold
  // `close()` for as long as its client stayed (D-008, T81.1's finding). Every
  // connection is told the process is stopping and when to come back, each a
  // different moment between one and five seconds, then ended (T81.4).
  //
  // This hook must be added BEFORE `@fastify/websocket` is registered
  // (`app.ts`): that plugin's own `preClose` closes every socket with no word,
  // and hooks run in the order they were added.
  fastify.addHook("preClose", async () => {
    await hub.stop({ name: "rt.shutdown", retryMs: shutdownRetryMs });
  });
});
