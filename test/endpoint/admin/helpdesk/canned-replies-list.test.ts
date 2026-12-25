import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { CANNED, cannedReply } = await import("../../../helpers/helpdesk-canned.js");

/**
 * The canned replies an operator sees (#182 C11, `shared-foundations.md` §11):
 * their own, the organisation's shared ones, their teams'; never another
 * operator's own, never another organisation's.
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

const list = (headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `${CANNED}${query}`, headers });
const shortcuts = (res: { json: () => { cannedReplies: { shortcut: string }[] } }) =>
  res
    .json()
    .cannedReplies.map((r) => r.shortcut)
    .sort();

async function world() {
  const a = await organization();
  const mine = await team(a.id);
  const other = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [mine]);
  const colleague = await operator(app, a, ["helpdesk:work"], [mine]);
  await cannedReply(a.id, { ownerUserId: agent.id, shortcut: "own" });
  await cannedReply(a.id, { ownerUserId: colleague.id, shortcut: "theirs" });
  await cannedReply(a.id, { shortcut: "org" });
  await cannedReply(a.id, { departmentId: mine.id, shortcut: "team" });
  await cannedReply(a.id, { departmentId: other.id, shortcut: "other-team" });
  const b = await organization();
  await cannedReply(b.id, { shortcut: "elsewhere" });
  return { a, b, mine, other, agent };
}

describe("GET /admin/helpdesk/canned-replies — the replies the caller sees", () => {
  it("S1 200 · happy — an agent sees their own, the organisation's and their team's, editable only their own", async () => {
    const { agent } = await world();
    const res = await list(agent.headers);
    expect(res.statusCode).toBe(200);
    expect(shortcuts(res)).toEqual(["org", "own", "team"]);
    expect(res.json()).toMatchObject({ total: 3, page: 1 });
    const byShortcut = Object.fromEntries(
      res.json().cannedReplies.map((r: { shortcut: string }) => [r.shortcut, r]),
    );
    expect(byShortcut.own).toMatchObject({ shared: false, editable: true, departmentId: null });
    expect(byShortcut.org).toMatchObject({ shared: true, editable: false });
    expect(byShortcut.own.body).toEqual({ en: "Hello {{requester.name}}" });
  });

  it("S2 200 · happy — a configurer sees every shared reply and their own, editable the shared ones", async () => {
    const { a } = await world();
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const res = await list(configurer.headers);
    expect(shortcuts(res)).toEqual(["org", "other-team", "team"]);
    expect(res.json().cannedReplies.every((r: { editable: boolean }) => r.editable === true)).toBe(
      true,
    );
  });

  it("S3 200 · filters — q finds the shortcut or title, kind and departmentId narrow and never widen", async () => {
    const { agent, other } = await world();
    expect(shortcuts(await list(agent.headers, "?q=OWN"))).toEqual(["own"]);
    expect(shortcuts(await list(agent.headers, "?kind=personal"))).toEqual(["own"]);
    expect(shortcuts(await list(agent.headers, "?kind=shared"))).toEqual(["org", "team"]);
    // Another team's id is an empty page, not that team's replies.
    expect(shortcuts(await list(agent.headers, `?departmentId=${other.id}`))).toEqual([]);
  });

  it("S4 200 · leakage — another organisation's replies are never listed, whatever the filter", async () => {
    const { b, agent } = await world();
    expect(shortcuts(await list(agent.headers, "?q=elsewhere"))).toEqual([]);
    const theirs = await operator(app, b, ["helpdesk:configure"]);
    expect(shortcuts(await list(theirs.headers))).toEqual(["elsewhere"]);
  });

  it("S5 400 · validation — an unknown kind, a sort that is not an alias, an unknown field", async () => {
    const { agent } = await world();
    expectValidationError(await list(agent.headers, "?kind=everyone"), "kind");
    expect((await list(agent.headers, "?sort=body")).statusCode).toBe(400);
    expect((await list(agent.headers, "?nope=1")).statusCode).toBe(400);
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: CANNED }), 401, "UNAUTHORIZED");
  });

  it("S7 403 · forbidden — an operator with no helpdesk grant", async () => {
    const a = await organization();
    const other = await operator(app, a, ["departments:manage"]);
    expectError(await list(other.headers), 403, "FORBIDDEN");
  });
});
