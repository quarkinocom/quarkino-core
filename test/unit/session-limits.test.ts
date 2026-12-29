import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { envSchema } from "../../src/config/env.schema.js";
import {
  limitsAccepted,
  limitThatEnded,
  MAX_LIMIT_SECONDS,
  NO_SESSION_LIMITS,
  raisedLimits,
  SESSION_LIMIT_SETTINGS,
  sessionLimitsOf,
} from "../../src/database/session-limits.js";

/** #292: the limits themselves. What they do to a request is `database-session-limits.test.ts`. */
describe("the limits of a process, from its environment", () => {
  it("are 30, 10 and 60 seconds in the API, and the worker's statements have none", () => {
    expect(sessionLimitsOf("api", {})).toEqual({
      statementSeconds: 30,
      lockSeconds: 10,
      idleInTransactionSeconds: 60,
    });
    expect(sessionLimitsOf("worker", { DATABASE_STATEMENT_TIMEOUT_SECONDS: "5" })).toEqual({
      statementSeconds: 0,
      lockSeconds: 10,
      idleInTransactionSeconds: 60,
    });
  });

  it("0 turns one off, and an empty value is the default", () => {
    const limits = sessionLimitsOf("api", {
      DATABASE_STATEMENT_TIMEOUT_SECONDS: "0",
      DATABASE_LOCK_TIMEOUT_SECONDS: " ",
    });
    expect(limits).toMatchObject({ statementSeconds: 0, lockSeconds: 10 });
  });

  it.each(["-1", "1.5", "30s", String(MAX_LIMIT_SECONDS + 1)])(
    "%s stops the boot, by name",
    (value) => {
      expect(() => sessionLimitsOf("api", { DATABASE_LOCK_TIMEOUT_SECONDS: value })).toThrow(
        /DATABASE_LOCK_TIMEOUT_SECONDS/,
      );
    },
  );

  it("the environment's schema names the same settings, defaults and bounds", () => {
    const properties = envSchema.properties as Record<string, unknown>;
    for (const [name, value] of Object.entries(SESSION_LIMIT_SETTINGS)) {
      expect(properties[name], name).toMatchObject({
        type: "integer",
        default: value,
        minimum: 0,
        maximum: MAX_LIMIT_SECONDS,
      });
    }
  });

  it.each([
    ["src/server.ts", 'await limitDatabaseSessions(sessionLimitsOf("api"));', "await buildApp("],
    [
      "src/worker.ts",
      'await limitDatabaseSessions(sessionLimitsOf("worker"));',
      "await startWorker(",
    ],
  ])("%s sets them before anything can query", (file, limits, start) => {
    const source = readFileSync(file, "utf8");
    expect(source).toContain(limits);
    expect(source.indexOf(limits)).toBeLessThan(source.indexOf(start));
  });
});

describe("limits a pooler refuses", () => {
  const api = sessionLimitsOf("api", {});
  const refusing = (message: string) => () => Promise.reject(new Error(message));

  it("🔴 leave the process without any, and say so, where every query would have failed", async () => {
    const said: string[] = [];
    const probe = refusing("unsupported startup parameter: statement_timeout");
    expect(await limitsAccepted(api, probe, (message) => said.push(message))).toEqual(
      NO_SESSION_LIMITS,
    );
    expect(said).toEqual([expect.stringContaining("production-checklist.md")]);
  });

  it("stay when the database takes them, when it cannot be reached, and are not asked about when off", async () => {
    const warn = (message: string) => expect.unreachable(message);
    let asked: unknown;
    await limitsAccepted(api, (parameters) => ((asked = parameters), Promise.resolve()), warn);
    expect(asked).toEqual({
      statement_timeout: 30_000,
      lock_timeout: 10_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    expect(await limitsAccepted(api, refusing("connect ECONNREFUSED"), warn)).toEqual(api);
    const never = () => expect.unreachable("no limit, no question");
    expect(await limitsAccepted(NO_SESSION_LIMITS, never, warn)).toEqual(NO_SESSION_LIMITS);
  });
});

describe("what a transaction with a budget of its own needs raised", () => {
  const api = sessionLimitsOf("api", {});

  it("nothing, when it asked for no time or for less than the limits", () => {
    expect(raisedLimits(api, undefined)).toBeNull();
    expect(raisedLimits(api, 10_000)).toBeNull();
    expect(raisedLimits(NO_SESSION_LIMITS, 600_000)).toBeNull();
  });

  it("only what is below its budget, and never a limit that is off", () => {
    expect(raisedLimits(api, 20_000)).toEqual({ statementMs: 30_000, lockMs: 20_000 });
    expect(raisedLimits(api, 120_000)).toEqual({ statementMs: 120_000, lockMs: 120_000 });
    expect(raisedLimits({ ...api, statementSeconds: 0 }, 120_000)).toEqual({
      statementMs: 0,
      lockMs: 120_000,
    });
  });
});

describe("which limit ended a statement", () => {
  const driver = (originalCode: string) => ({
    code: "P2039",
    meta: { driverAdapterError: { cause: { originalCode } } },
  });

  it("is read from the driver's code, and is null for every other error", () => {
    expect(limitThatEnded(driver("57014"))).toBe("statement");
    expect(limitThatEnded(driver("55P03"))).toBe("lock");
    expect(limitThatEnded(driver("23505"))).toBeNull();
    expect(limitThatEnded(new Error("57014"))).toBeNull();
    expect(limitThatEnded(null)).toBeNull();
  });
});
