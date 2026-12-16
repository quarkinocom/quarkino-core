import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { currentActor, currentImpersonatorId, withRequestContext } =
  await import("../../src/lib/request-context.js");
import type { RequestActor } from "../../src/lib/request-context.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * An injected request's actor does not outlive the request (#669).
 *
 * `beginRequestContext()` uses `storage.enterWith({})`, and that is right for
 * production: a Fastify hook RETURNS rather than wrapping the remainder of the
 * request, so `run()` cannot be used, and each real request has its own async
 * root so nothing leaks between them.
 *
 * `app.inject` has no such root. The injected request runs inside the async
 * scope of the test body that awaited it, so `enterWith` mutates the TEST's
 * context — and everything the test does afterwards is answered with whoever
 * the injection authenticated as. `timeline.test.ts`'s system-sentinel case is
 * what surfaced it: it passed alone and failed inside the full suite,
 * attributing a timeline node to the previous request's admin.
 *
 * The class is wider than that one file. Any test that injects and then calls a
 * service reading the request context is exposed, and the symptom is
 * order-dependence — the most expensive kind of red, because the file it points
 * at is not the file that caused it.
 */
describe("the request context does not outlive an injected request (#669)", () => {
  let app: FastifyInstance;
  /** What the context held while the request was still being answered. */
  let duringRequest: RequestActor | undefined;

  beforeAll(async () => {
    app = await buildApp();
    // `onSend` runs while the request is still open — before `onResponse`,
    // which is where the context is closed. Registering it here rather than
    // asserting a side effect keeps the premise independent of what any
    // particular endpoint happens to record.
    app.addHook("onSend", (_request, _reply, payload, done) => {
      duringRequest = currentActor();
      done(null, payload);
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    duringRequest = undefined;
  });

  it("sets the actor DURING the request, so the assertion below is not vacuous", async () => {
    const admin = await asAdmin(app, ["content:manage"]);

    await app.inject({
      method: "GET",
      url: "/admin/entries",
      headers: { cookie: admin.cookie },
    });

    // The premise, asserted first. A test that injected as an admin and never
    // established an actor at all would pass the leak assertion for the wrong
    // reason, and a vacuous pass is indistinguishable from a real one from the
    // outside.
    expect(duringRequest?.id).toBe(admin.id);
    expect(duringRequest?.kind).toBe("ADMIN");
  });

  it("🔒 leaves no actor visible to the test body afterwards", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);

    await app.inject({ method: "GET", url: "/admin/entries", headers: { cookie } });

    expect(
      currentActor(),
      "the injected request's actor is still visible here. Anything this test calls next — a " +
        "service writing a timeline node, a change record, an audit row — will name that admin " +
        "instead of the system (#669).",
    ).toBeUndefined();
  });

  it("🔒 leaves no impersonator visible either", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);

    await app.inject({ method: "GET", url: "/admin/entries", headers: { cookie } });

    expect(currentImpersonatorId()).toBeUndefined();
  });

  it("does not let one injection's actor answer the next one's context", async () => {
    const first = await asAdmin(app, ["content:manage"]);
    await app.inject({ method: "GET", url: "/admin/entries", headers: { cookie: first.cookie } });

    // An unauthenticated request establishes no actor. Under the leak it would
    // be answered with the previous request's admin — which is the shape that
    // makes a whole file order-dependent.
    await app.inject({ method: "GET", url: "/content/types" });
    expect(duringRequest).toBeUndefined();
  });

  it("still lets a test open its own context deliberately", async () => {
    // `withRequestContext` is the declared test seam and uses `run()`, which
    // scopes properly. Closing the injected context must not disturb it.
    const { cookie } = await asAdmin(app, ["content:manage"]);
    await app.inject({ method: "GET", url: "/admin/entries", headers: { cookie } });

    const seen = await withRequestContext({ actor: { id: "adm_probe", kind: "ADMIN" } }, () =>
      Promise.resolve(currentActor()),
    );
    expect(seen?.id).toBe("adm_probe");
    expect(currentActor()).toBeUndefined();
  });
});

/**
 * The guard against reintroduction (#669 AC5).
 *
 * A fix with no guard is a fix that gets reintroduced, and this one is
 * invisible in a diff: `enterWith` looks like `run` and the difference only
 * shows up as an order-dependent failure in a file nobody edited.
 */
describe("enterWith is confined to the one place that closes what it opens", () => {
  const REPO_ROOT = join(import.meta.dirname, "../..");

  function sourceFiles(dir = join(REPO_ROOT, "src"), out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "generated") sourceFiles(p, out);
      } else if (entry.name.endsWith(".ts")) {
        out.push(relative(REPO_ROOT, p));
      }
    }
    return out;
  }

  it("finds only the declared occurrence", () => {
    const files = sourceFiles();
    expect(files.length, "the scan found no source files").toBeGreaterThan(300);

    // Comments are stripped only from a file that names it at all: stripping
    // every source file ran past the 15 s default where a gate shared the
    // machine, and all but a handful cannot match either way.
    const users = files.filter((f) => {
      const source = readFileSync(join(REPO_ROOT, f), "utf8");
      return source.includes(".enterWith(") && /\.enterWith\(/.test(stripComments(source));
    });

    expect(
      users,
      "`enterWith` mutates the CURRENT async scope rather than wrapping a callback, so a second " +
        "one is a second place a context can outlive whatever opened it. If a new one is " +
        "genuinely needed, it owes a matching close and an entry here saying so.",
    ).toEqual(["src/lib/request-context.ts"]);
    // A scan of the tree cannot hang, so the budget only has to cover the
    // slowest machine (`registry-pins.test.ts` set the precedent).
  }, 60_000);

  it("registers both halves as hooks, so the context is closed as well as opened", () => {
    // The open without the close is the defect. Asserting only that
    // `endRequestContext` EXISTS would pass on a version nobody calls.
    const app = readFileSync(join(REPO_ROOT, "src/app.ts"), "utf8");
    expect(app).toMatch(/addHook\(\s*"onRequest"[\s\S]{0,200}?beginRequestContext\(\)/);
    expect(app).toMatch(/addHook\(\s*"onResponse"[\s\S]{0,300}?endRequestContext\(\)/);
  });
});
