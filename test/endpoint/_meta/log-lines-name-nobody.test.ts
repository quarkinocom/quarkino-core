import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trackedFiles } from "../../helpers/tracked-files.js";

/**
 * A log line names a record, never a person (#356): the log goes to places the
 * erasure of an account does not reach. Four lines wrote the email or the phone
 * they were about.
 */
const LOG_CALL = /\b(?:log|logger)\??\.(?:trace|debug|info|warn|error|fatal)\(/g;
/** A property whose name says it holds a person's address, given or shorthand. */
const NAMES_A_PERSON =
  /[{,]\s*(?:email|phone|to|recipient|destination|mobile|firstName|lastName|fullName)\s*(?:[:,]|\s\}|\})/;

/** The first argument on, with its strings emptied. */
function logCallsNaming(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(LOG_CALL)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < source.length) {
      if (source[end] === "(") depth += 1;
      if (source[end] === ")") depth -= 1;
      end += 1;
    }
    const call = source.slice(match.index, end).replace(/"[^"]*"/g, '""');
    if (NAMES_A_PERSON.test(call)) found.push(call.replace(/\s+/g, " "));
  }
  return found;
}

describe("a log line names nobody", () => {
  it("sees each form the lines had, and not a record's id", () => {
    expect(logCallsNaming('logger?.warn({ err, email: data.email }, "x")')).toHaveLength(1);
    expect(logCallsNaming('log?.info({ email, reason: "a" }, "x")')).toHaveLength(1);
    expect(logCallsNaming("logger.info({ jobId: job.id, to: job.data.to })")).toHaveLength(1);
    expect(logCallsNaming("logger.info({ userId, phone })")).toHaveLength(1);
    expect(logCallsNaming('logger.info({ userId, eventKey }, "sent to its email")')).toEqual([]);
  });

  it("no line of src does", () => {
    const files = trackedFiles(["src/**/*.ts"]).filter(
      (file) => !file.includes("/generated/") && !file.endsWith(".test.ts"),
    );
    expect(files.length).toBeGreaterThan(1000);
    const naming = files.flatMap((file) =>
      logCallsNaming(readFileSync(file, "utf8")).map((call) => `${file}: ${call}`),
    );
    expect(naming, "log the record's id, not the person's address").toEqual([]);
  });
});
