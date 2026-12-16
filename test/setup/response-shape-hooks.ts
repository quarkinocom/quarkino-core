import { afterEach, expect } from "vitest";
import { takeResponseShapeViolations } from "../../src/plugins/responseShapeProbe.plugin.js";

/**
 * Fails the test that provoked a 2xx the route's own schema cannot serialise
 * (#1042 AC3).
 *
 * The probe itself is `src/plugins/responseShapeProbe.plugin.ts`, active only
 * under `RESPONSE_SHAPE_PROBE=1`. This file is the half that makes a violation
 * loud: `afterEach`, so the failure lands on the test whose request produced it
 * and the route is named in the message, rather than in a summary at the end of
 * a run that nobody attributes.
 *
 * A third `setupFiles` entry rather than lines in `attribution-hooks.ts`: that
 * one only observes, and this one fails builds. They are read by different
 * people for different reasons.
 *
 * 🔴 It drains. A violation recorded and not drained would fail the NEXT test
 * as well, and a cascade of failures pointing at innocent tests is how a guard
 * earns a `skip`.
 */
afterEach(() => {
  const violations = takeResponseShapeViolations();
  expect(
    violations.map(
      (v) =>
        `  ${v.route} → ${v.status}: sent {${v.sent.join(", ")}}, schema requires ${v.missing.join(", ")}`,
    ),
    "A 2xx whose payload does not satisfy its own declared response schema. " +
      "fast-json-stringify raises on a missing required property and Fastify turns that into a " +
      "500 — after the handler has returned, so any write is already committed. That is #1042: " +
      "four endpoints answered 500 on success and two had already written.",
  ).toEqual([]);
});
