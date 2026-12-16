import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The document says 400; the endpoint answers 400 (#876).
 *
 * W7.5 added a `400` declaration to 271 operations and a fail-closed guard that
 * refuses the 272nd omission. Both are statements ABOUT THE DOCUMENT, and a
 * sweep that writes `400: errorRef` everywhere satisfies every one of them
 * while being wrong — declaring a status an endpoint cannot produce is the same
 * defect in the other direction, and the whole point of the task was that the
 * document must describe the code.
 *
 * So: ten operations, chosen across surfaces and across the three ways a
 * request can be refused, each sent something the validator must reject.
 *
 * 🔴 **A sample, and it says so.** A complete behavioural sweep is not
 * available here: the auth guard runs in `onRequest`, ahead of validation
 * (#78), so an unauthenticated probe of an admin route answers 401 and proves
 * nothing about its 400. Every row below therefore carries the credential its
 * surface needs. What the sample is FOR is the class of mistake a bulk edit
 * makes — a status declared on a route whose validator cannot fire — and that
 * mistake is not endpoint-specific, so ten across the surfaces is the evidence
 * the guard cannot give.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectValidationError } = await import("../../helpers/contract.js");
const { MAX_PATH_PARAM_LENGTH } = await import("../../../src/models/common.schemas.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  cookie: string | undefined,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload ? { payload } : {}),
  });

describe("a declared 400 is a 400 the endpoint can really answer (#876)", () => {
  it("refuses an unknown query parameter on an admin list", async () => {
    const admin = await asAdmin(app, ["forms:manage"]);
    expectValidationError(await send("GET", "/admin/form-fields/?zzUnknown=1", admin.cookie));
  });

  it("refuses a page size over the maximum rather than clamping it", async () => {
    // The contract's own rule: over the maximum is a 400, never a quiet clamp.
    const admin = await asAdmin(app, ["users:manage"]);
    expectValidationError(await send("GET", "/admin/users/?pageSize=9999", admin.cookie));
  });

  it("refuses a sort alias the contract does not publish", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    expectValidationError(await send("GET", "/admin/users/?sort=password", admin.cookie));
  });

  it("refuses a path parameter longer than its bound", async () => {
    // The third refusal kind, and the one the rule's predicate is narrowest
    // about: a bare `{ type: "string" }` segment cannot fail, a bounded one can.
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await send("GET", `/admin/currencies/${"E".repeat(64)}`, admin.cookie);
    expectValidationError(res);
  });

  it("refuses an over-long download token in the path", async () => {
    // 128 is the declared bound and 400 characters violates it. 🔴 Until #876
    // this answered 414 with Fastify's OWN body — the router's `maxParamLength`
    // defaulted to 100, so it refused before the validator ran, on a route
    // whose schema said 128 was fine. The ceiling is now `MAX_PATH_PARAM_LENGTH`
    // and the declared bound is the one that fires.
    const admin = await asAdmin(app, ["settings:manage"]);
    expectValidationError(
      await send("GET", `/admin/exports/download/${"t".repeat(400)}`, admin.cookie),
    );
  });

  it("answers a path segment over the ROUTER's ceiling in the contract envelope", async () => {
    // The refusal no route declares, and the only one in the API that used to
    // be unparseable: it is raised before routing, so `setErrorHandler` never
    // saw it. 414 is the right status and is kept — a transport-level answer
    // like 413 and 429 — but the body is the envelope now.
    //
    // 🔴 This asserted `BAD_REQUEST` when W7.5 wrote it, which was the envelope
    // repaired and the code left behind: the name of a 400, on a 414. W7.7
    // (#1038) made the code name its own status, from one table shared with the
    // handler, so the framework path and the handler path cannot answer the same
    // status two ways.
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await send(
      "GET",
      `/admin/exports/download/${"t".repeat(MAX_PATH_PARAM_LENGTH + 10)}`,
      admin.cookie,
    );
    expect(res.statusCode, res.body.slice(0, 120)).toBe(414);
    const body = res.json() as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("URI_TOO_LONG");
    expect(typeof body.error?.message).toBe("string");
    expect(Object.keys(body)).toEqual(["error"]);
  });

  it("refuses an admin write whose body is the wrong shape", async () => {
    const admin = await asAdmin(app, ["forms:manage"]);
    expectValidationError(
      await send("POST", "/admin/form-fields/", admin.cookie, { label: "No key" }),
    );
  });

  it("refuses an undeclared property in an admin write", async () => {
    const admin = await asAdmin(app, ["forms:manage"]);
    expectValidationError(
      await send("POST", "/admin/form-fields/", admin.cookie, {
        key: "k_probe",
        label: "Probe",
        type: "TEXT",
        zzUnknown: true,
      }),
    );
  });

  it("refuses a bad query on a signed-in customer's own list", async () => {
    const user = await asUser(app);
    expectValidationError(await send("GET", "/me/addresses/?zzUnknown=1", user.cookie));
  });

  it("refuses a bad query on a PUBLIC catalogue read", async () => {
    // No credential at all: the public surfaces are where a client generated
    // from this document is most likely to be somebody else's.
    expectValidationError(await send("GET", "/catalog/products?zzUnknown=1", undefined));
  });

  it("refuses a public write whose body field has the wrong type", async () => {
    expectValidationError(await send("POST", "/cart/gift", undefined, { gift: "yes-please" }));
  });
});
