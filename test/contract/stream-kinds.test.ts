import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  defineStreamKind,
  isLiveKind,
  type LiveStreamKind,
  type StreamKind,
} from "../../src/services/realtime/define.js";
import { declaredKind } from "../../src/services/realtime/registry.js";
import { sampleProbeStream } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `streamKinds` slot's contract (M81 T81.2).
 *
 * A kind of stream is what a client's screen is written from, so it is held as
 * a domain event's payload is: a closed, bounded schema per event, an owner the
 * key names, and one definition per key. This file is the rules a definition is
 * held to where it is written and where it composes. What a publish and a read
 * do against the store is `test/integration/realtime-log.test.ts`.
 */

const FIRST_PARTY = [...MODULES.modules];
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const DATA = (properties: Record<string, unknown> = {}): StreamKind["events"][string] => ({
  type: "object",
  additionalProperties: false,
  properties,
});

const kindOf = (key: string, changes: Partial<StreamKind> = {}): StreamKind => ({
  key,
  since: "1.2.0",
  description: "A probe's stream.",
  audience: { type: "owner" },
  events: { delta: DATA({ text: { type: "string", maxLength: 100 } }), done: DATA() },
  terminal: ["done"],
  retention: { maxEvents: 100, ttlSeconds: 60 },
  slowConsumer: "disconnect",
  ...changes,
});

describe("what a definition is held to", () => {
  it("accepts the kind every refusal below changes one thing of", () => {
    expect(() => defineStreamKind(kindOf("probe_streams.answer"))).not.toThrow();
  });

  it("refuses a key that is not <unit>.<subject>", () => {
    expect(() => defineStreamKind(kindOf("answer"))).toThrow(/<unit>\.<subject>/);
    expect(() => defineStreamKind(kindOf("probe_streams.answer:1"))).toThrow(/<unit>\.<subject>/);
  });

  it("refuses a kind with no event, and an event name with a dot (the layer's own)", () => {
    expect(() => defineStreamKind(kindOf("probe_streams.answer", { events: {} }))).toThrow(
      /declares no event/,
    );
    expect(() =>
      defineStreamKind(kindOf("probe_streams.answer", { events: { "rt.reset": DATA() } })),
    ).toThrow(/a name is a word/);
  });

  it("refuses an event whose schema is open or unbounded", () => {
    const open = { type: "object", properties: {} };
    expect(() =>
      defineStreamKind(kindOf("probe_streams.answer", { events: { delta: open }, terminal: [] })),
    ).toThrow(/open to any property/);
    const unbounded = DATA({ text: { type: "string" } });
    expect(() =>
      defineStreamKind(
        kindOf("probe_streams.answer", { events: { delta: unbounded }, terminal: [] }),
      ),
    ).toThrow(/no maxLength/);
  });

  it("refuses a terminal or a coalesced event the kind does not declare", () => {
    expect(() =>
      defineStreamKind(kindOf("probe_streams.answer", { terminal: ["finished"] })),
    ).toThrow(/terminal event "finished"/);
    expect(() =>
      defineStreamKind(
        kindOf("probe_streams.answer", { coalesce: { event: "piece", merge: (a) => a } }),
      ),
    ).toThrow(/`coalesce` names one event it declares/);
    expect(() =>
      defineStreamKind(
        kindOf("probe_streams.answer", { coalesce: { event: "done", merge: (a) => a } }),
      ),
    ).toThrow(/terminal event is never joined/);
  });

  it.each([
    [{ maxEvents: 0, ttlSeconds: 60 }],
    [{ maxEvents: 10_001, ttlSeconds: 60 }],
    [{ maxEvents: 100, ttlSeconds: 9 }],
    [{ maxEvents: 100, ttlSeconds: 86_401 }],
    [{ maxEvents: 1.5, ttlSeconds: 60 }],
  ])("refuses a retention outside its limits: %o", (retention) => {
    expect(() => defineStreamKind(kindOf("probe_streams.answer", { retention }))).toThrow(
      /keeps between 1 and 10000 events/,
    );
  });

  it("accepts the limits themselves", () => {
    for (const retention of [
      { maxEvents: 1, ttlSeconds: 10 },
      { maxEvents: 10_000, ttlSeconds: 86_400 },
    ]) {
      expect(() => defineStreamKind(kindOf("probe_streams.answer", { retention }))).not.toThrow();
    }
  });

  it("refuses an audience it does not know, and one missing what it needs", () => {
    const audience = (value: unknown) =>
      kindOf("probe_streams.answer", { audience: value as StreamKind["audience"] });
    expect(() => defineStreamKind(audience({ type: "everyone" }))).toThrow(
      /its audience is one of/,
    );
    expect(() => defineStreamKind(audience({ type: "authorize" }))).toThrow(/answers per topic/);
    expect(() => defineStreamKind(audience({ type: "capability" }))).toThrow(
      /names the capability/,
    );
  });

  it("🔒 AC10 — refuses a public kind whose data declares a property no payload may carry", () => {
    const personal = DATA({ email: { type: "string", maxLength: 200 } });
    expect(() =>
      defineStreamKind(
        kindOf("probe_streams.answer", {
          audience: { type: "public" },
          events: { delta: personal },
          terminal: [],
        }),
      ),
    ).toThrow(/declares "email", and the kind is public/);
    // The same data on a stream one person reads is that person's own.
    expect(() =>
      defineStreamKind(
        kindOf("probe_streams.answer", { events: { delta: personal }, terminal: [] }),
      ),
    ).not.toThrow();
  });
});

describe("a live kind (#181 B4): what it keeps nothing of, it declares nothing of", () => {
  const liveOf = (changes: Record<string, unknown> = {}): LiveStreamKind =>
    ({
      key: "probe_streams.typing",
      since: "1.2.0",
      description: "Who is typing, now.",
      audience: { type: "owner" },
      events: { typing: DATA({ on: { type: "boolean" } }) },
      delivery: "live",
      ...changes,
    }) as LiveStreamKind;

  it("accepts a live kind with no terminal, retention or slowConsumer, and one with an empty terminal and drop_oldest", () => {
    expect(isLiveKind(defineStreamKind(liveOf()))).toBe(true);
    expect(() =>
      defineStreamKind(liveOf({ terminal: [], slowConsumer: "drop_oldest" })),
    ).not.toThrow();
    // Absent is logged, as every kind declared before was.
    expect(isLiveKind(defineStreamKind(kindOf("probe_streams.answer")))).toBe(false);
    expect(() =>
      defineStreamKind(kindOf("probe_streams.answer", { delivery: "logged" })),
    ).not.toThrow();
  });

  it("refuses a delivery it does not know", () => {
    expect(() => defineStreamKind(liveOf({ delivery: "broadcast" }))).toThrow(
      /`delivery` is "logged" \(the default\) or "live"/,
    );
  });

  it("refuses a terminal event: there is no log to close", () => {
    expect(() => defineStreamKind(liveOf({ terminal: ["typing"] }))).toThrow(
      /a live kind declares no `terminal` event/,
    );
  });

  it("refuses a coalesce: a live event that cannot be written is dropped, never queued", () => {
    expect(() =>
      defineStreamKind(
        liveOf({ coalesce: { event: "typing", merge: (_a: unknown, b: unknown) => b } }),
      ),
    ).toThrow(/a live kind declares no `coalesce`/);
  });

  it("ignores a retention, and refuses a slow reader's disconnect", () => {
    // Nothing is kept, so a bound is no promise: accepted, and never used.
    expect(() =>
      defineStreamKind(liveOf({ retention: { maxEvents: 10, ttlSeconds: 60 } })),
    ).not.toThrow();
    expect(() => defineStreamKind(liveOf({ slowConsumer: "disconnect" }))).toThrow(
      /loses live events, never its connection/,
    );
  });

  it("is held to every other rule a logged kind is: a public live kind carries nobody's record", () => {
    expect(() =>
      defineStreamKind(
        liveOf({
          audience: { type: "public" },
          events: { typing: DATA({ email: { type: "string", maxLength: 200 } }) },
        }),
      ),
    ).toThrow(/declares "email", and the kind is public/);
  });
});

describe("what the composition refuses", () => {
  const probe = (contributes: Contributions) =>
    defineModule({
      id: "probe_streams",
      label: "Probe streams",
      description: "Contributes a stream kind, to be refused.",
      dependsOn: [],
      contributes,
    });
  const refusal = (...modules: ModuleDefinition[]): string | null => {
    try {
      compose(...modules);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  };

  it("composes a unit's own kind, and the registry answers with it", () => {
    const own = defineStreamKind(kindOf("probe_streams.answer"));
    const composition = compose(probe({ streamKinds: [own] }));
    expect(runInComposition(composition, () => declaredKind(own.key)?.kind)).toBe(own);
    expect(
      runInComposition(composition, () => [...declaredKind(own.key)!.validators.keys()]),
    ).toEqual(["delta", "done"]);
  });

  it("answers nothing for a kind no composed unit declares", () => {
    expect(runInComposition(compose(), () => declaredKind(sampleProbeStream.key))).toBeUndefined();
  });

  it("refuses a kind keyed for another unit", () => {
    expect(refusal(probe({ streamKinds: [defineStreamKind(kindOf("commerce.order"))] }))).toMatch(
      /whose key names "commerce"/,
    );
  });

  it("refuses one key declared by two units, naming both", () => {
    const message = refusal(sampleModule, probe({ streamKinds: [sampleProbeStream] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_streams/);
  });

  it("refuses an entry that was never held to the definition's rules", () => {
    const raw = kindOf("probe_streams.answer", { terminal: ["nothing"] });
    expect(refusal(probe({ streamKinds: [raw] }))).toMatch(/terminal event "nothing"/);
  });
});
