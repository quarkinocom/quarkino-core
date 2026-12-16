import type { FastifyInstance } from "fastify";
import { runInComposition, type Composition } from "../../../src/modules/composed.js";
import { composeUnits } from "../../../src/modules/composition.js";
import { defineModule } from "../../../src/modules/define.js";
import { realtimeApi, streamTopic } from "../../../src/modules/kernel/public/realtime.js";
import { selectModules } from "../../../src/modules/selection.js";
import { defineStreamKind } from "../../../src/services/realtime/define.js";

/**
 * A module that declares one kind of stream per audience, for the transports'
 * tests (M81 T81.3). It is composed alone: the real-time layer is the kernel's,
 * and nothing here needs a shop.
 */

const DATA = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const TEXT = DATA({ text: { type: "string", maxLength: 8000 } });

/** Who the module lets into which answer: what an `authorize` audience asks. */
export const ANSWER_READERS = new Map<string, string>();

/** An answer in pieces: read by whoever the module lets in, joined when the reader is late. */
export const answerKind = defineStreamKind({
  key: "probe_rt.answer",
  since: "1.2.0",
  description: "An answer, in pieces.",
  audience: {
    type: "authorize",
    authorize: (subject, id) =>
      Promise.resolve(subject.userId !== null && ANSWER_READERS.get(id) === subject.userId),
  },
  events: { delta: TEXT, done: DATA() },
  terminal: ["done"],
  retention: { maxEvents: 5000, ttlSeconds: 120 },
  slowConsumer: "disconnect",
  coalesce: {
    event: "delta",
    merge: (earlier, later) => ({
      text: (earlier as { text: string }).text + (later as { text: string }).text,
    }),
  },
});

/** A person's own notes: the topic's id is the person's. */
export const noteKind = defineStreamKind({
  key: "probe_rt.note",
  since: "1.2.0",
  description: "A person's notes.",
  audience: { type: "owner" },
  events: { note: TEXT },
  terminal: [],
  retention: { maxEvents: 5000, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});

/** What anybody may read: a board of numbers, where only the latest matters. */
export const boardKind = defineStreamKind({
  key: "probe_rt.board",
  since: "1.2.0",
  description: "A public board.",
  audience: { type: "public" },
  events: {
    tick: DATA({ n: { type: "integer", minimum: 0 }, pad: { type: "string", maxLength: 8000 } }),
  },
  terminal: [],
  retention: { maxEvents: 5000, ttlSeconds: 120 },
  slowConsumer: "drop_oldest",
});

/** What operators holding a capability read. */
export const opsKind = defineStreamKind({
  key: "probe_rt.ops",
  since: "1.2.0",
  description: "What the back office is told.",
  audience: { type: "capability", capability: "users:manage" },
  events: { notice: TEXT },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});

function probeRoutes(fastify: FastifyInstance) {
  // A route that has just made a topic answers with its stream where the
  // client asked for one, and with JSON otherwise (AC13).
  fastify.post<{ Params: { id: string } }>(
    "/answers/:id",
    { onRequest: fastify.authenticateOptional, schema: { hide: true } },
    async (request, reply) => {
      const topic = realtimeApi.topic(answerKind, request.params.id);
      if (await streamTopic(request, reply, topic)) return reply;
      return { topic };
    },
  );
}

export const probeRealtimeModule = defineModule({
  id: "probe_rt",
  label: "Probe real-time",
  description: "Declares stream kinds for the transports' tests.",
  dependsOn: [],
  routes: [{ scope: "public", prefix: "/probe-rt", plugin: probeRoutes }],
  contributes: { streamKinds: [answerKind, noteKind, boardKind, opsKind] },
});

export const PROBE_MODULES = [probeRealtimeModule];
export const PROBE_COMPOSITION: Composition = composeUnits(selectModules(PROBE_MODULES).units);

/** Run where the probe's kinds are composed: a publish from a test is a module's. */
export const inProbe = <T>(work: () => T): T => runInComposition(PROBE_COMPOSITION, work);

let run = 0;
/** An id nobody else in this file, or in another worker on this Redis, uses. */
export const freshId = (): string => `t${process.pid}x${Date.now().toString(36)}x${(run += 1)}`;

export const publish = (topic: string, name: string, data: unknown) =>
  inProbe(() => realtimeApi.publish(topic, { name, data }, { strict: true }));
