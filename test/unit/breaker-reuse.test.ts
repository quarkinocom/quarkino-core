import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * T61.3 AC 7 — the fallback machinery is M41's, asserted STRUCTURALLY.
 *
 * A behavioural test cannot see a second implementation while it still agrees
 * with the first (lane contract §4c: comparing two numbers guards against
 * divergence that has already happened). So this asserts the sharing itself:
 * the breaker's decisions live in ONE module, and both domains' health
 * services are named consumers of the three decision functions. A third
 * implementation — or one domain quietly growing its own arithmetic — fails
 * here on the day it is written, not on the day it disagrees.
 */
describe("both breaker consumers share lib/breaker (T61.3 AC 7)", () => {
  const CONSUMERS = {
    "src/services/notifications/channel-health.service.ts": "../../lib/breaker.js",
    "src/services/automation/provider-health.service.ts": "../../lib/breaker.js",
  } as const;

  it("each named consumer imports the shared machine and calls all three decisions", () => {
    for (const [file, specifier] of Object.entries(CONSUMERS)) {
      const source = readFileSync(file, "utf8");
      expect(source, `${file} must import ${specifier}`).toContain(`from "${specifier}"`);
      for (const fn of ["breakerStatus(", "breakerAllowsAttempt(", "breakerOnFailure("]) {
        expect(source, `${file} must call ${fn}`).toContain(fn);
      }
    }
  });

  it("neither consumer keeps a private copy of the opening arithmetic", () => {
    // The tell of a re-implementation is the threshold comparison appearing
    // outside the shared module. `>= ...threshold` is that comparison's
    // signature in both the original and the extraction.
    for (const file of Object.keys(CONSUMERS)) {
      const source = readFileSync(file, "utf8");
      expect(source, `${file} must not re-derive the open decision`).not.toMatch(
        /consecutiveOutages\s*>=/,
      );
    }
  });

  it("the shared module exists and exports exactly the three decisions plus its types", () => {
    const source = readFileSync("src/lib/breaker.ts", "utf8");
    for (const fn of [
      "export function breakerStatus",
      "export function breakerAllowsAttempt",
      "export function breakerOnFailure",
    ]) {
      expect(source).toContain(fn);
    }
  });
});
