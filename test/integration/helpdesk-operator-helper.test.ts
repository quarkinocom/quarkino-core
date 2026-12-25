import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { DESK, DESK_MODULES, conversation, operator, organization } =
  await import("../helpers/helpdesk-desk.js");
const { ROOT_ORGANIZATION_KEY } = await import("../../src/services/organization/constants.js");

/**
 * The helpdesk's tests build an organisation's operator with `operator()`, and
 * every refusal they assert is only as good as that actor. An operator an
 * organisation invites holds its grants through the membership's role there
 * and nowhere else (`invitation.service.ts`); yet every account is enrolled in
 * `org_root` by a trigger, so an actor that also held its grants globally held
 * them in `org_root` too, and a refusal aimed there passed for the wrong
 * reason. This pins the helper: an operator of B reaches B only, unless the
 * test asks for `allOrgs`.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const list = (headers: Record<string, string>) =>
  app.inject({ method: "GET", url: DESK, headers });
const one = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${DESK}/${id}`, headers });

describe("operator() — the helpdesk tests' organisation operator", () => {
  it("🔒 an operator of B reads B's desk, and is refused it acting in org_root or in another organisation C", async () => {
    const b = await organization();
    const c = await organization();
    const inC = await conversation(c.id);
    const actor = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    const { cookie } = actor.headers;

    // In B, through B's role: admitted.
    expect((await list(actor.headers)).statusCode).toBe(200);
    // At the root, named or by default (the trigger's enrolment, no role): refused.
    expect((await list({ cookie, "x-organization": ROOT_ORGANIZATION_KEY })).statusCode).toBe(403);
    expect((await list({ cookie })).statusCode).toBe(403);
    expect((await one(inC.id, { cookie })).statusCode).toBe(403);
    // In C, where they are no member: refused.
    expect((await list({ cookie, "x-organization": c.key })).statusCode).toBe(403);
  });

  it("✅ `allOrgs: true` holds the grants globally as well: admitted at the root, and `oversee@all_orgs` there reads C's conversation", async () => {
    const b = await organization();
    const c = await organization();
    const inC = await conversation(c.id);
    const actor = await operator(
      app,
      b,
      ["helpdesk:work", "helpdesk:oversee@all_orgs"],
      [],
      { allOrgs: true },
    );
    const { cookie } = actor.headers;

    expect((await list({ cookie, "x-organization": ROOT_ORGANIZATION_KEY })).statusCode).toBe(200);
    expect((await list({ cookie })).statusCode).toBe(200);
    expect((await one(inC.id, { cookie })).statusCode).toBe(200);
  });
});
