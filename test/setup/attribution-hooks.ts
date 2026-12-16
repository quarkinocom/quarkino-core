import { afterAll, beforeAll, expect } from "vitest";
import { currentWorkerSlot } from "./workers.js";
import { databaseNameOf, record } from "./attribution.js";

/**
 * Registers the per-file attribution lines (#761 AC 3).
 *
 * A `setupFiles` entry runs inside the worker once per test FILE, so the hooks
 * it registers are that file's own — which is exactly the granularity needed.
 * `expect.getState().testPath` is how the file names itself; without it the log
 * would say a worker ran "something".
 *
 * Deliberately a second setup file rather than more lines in
 * `per-worker-env.ts`: that one rewrites `DATABASE_URL` and `REDIS_URL` before
 * the app's module graph loads and must stay easy to read. This one only
 * observes, and reads the values that file wrote.
 */
const slot = currentWorkerSlot();

function shape(event: "start" | "end") {
  return {
    event,
    slot,
    pid: process.pid,
    database: databaseNameOf(process.env.DATABASE_URL),
    redis: databaseNameOf(process.env.REDIS_URL),
    file: expect.getState().testPath ?? "(unknown)",
  };
}

beforeAll(() => record(shape("start")));
afterAll(() => record(shape("end")));
