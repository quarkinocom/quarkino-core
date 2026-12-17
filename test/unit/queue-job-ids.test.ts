import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No custom BullMQ job id written in the source carries a `:`.
 *
 * BullMQ namespaces its own Redis keys with `:` and refuses a custom id that
 * contains one ("Custom Id cannot contain :"), unless the id splits into
 * exactly three parts, the shape of its old repeatable jobs. A refused `add`
 * throws, so the work it stands for never runs: three jobs (the link check, a
 * policy's regeneration, the virus scan) were dead this way for months,
 * because every test of them mocked the queue module and BullMQ's own
 * validation never ran.
 *
 * This guard reads the source rather than calling the producers, so it holds
 * however a test mocks the queues. It looks at every `jobId:` written with a
 * string or template literal and refuses a `:` in the literal part; what a
 * `${...}` interpolates is checked by the real-queue tests of each producer.
 */

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

/** `jobId: "..."`, `jobId: '...'` or `jobId: \`...\`` with the literal's text. */
const JOB_ID_LITERAL = /jobId:\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;

/** The literal part of a template: what a `${...}` interpolates is left out. */
function literalPart(text: string): string {
  return text.replace(/\$\{[^}]*\}/g, "");
}

describe("custom BullMQ job ids in the source", () => {
  it("carry no ':' in their literal part", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(JOB_ID_LITERAL)) {
        const text = match[1] ?? match[2] ?? match[3] ?? "";
        if (literalPart(text).includes(":")) {
          const line = source.slice(0, match.index).split("\n").length;
          offenders.push(`${relative(ROOT, file)}:${line} jobId ${JSON.stringify(text)}`);
        }
      }
    }
    expect(
      offenders,
      "BullMQ refuses a custom job id with ':' and the add throws: use '-' instead",
    ).toEqual([]);
  });
});
