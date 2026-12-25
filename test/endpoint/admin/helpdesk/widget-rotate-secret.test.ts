import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, auditOf, operator, organization, widgetIn } =
  await import("../../../helpers/helpdesk-desk.js");
const { asCookieUser } = await import("../../../helpers/step-up.js");
const { decryptSecret, isSecretEnvelope } =
  await import("../../../../src/lib/crypto/secret-box.js");

/**
 * A chat widget's signing secret, made anew (#183 D2): answered once and
 * sealed, the previous one gone at once, behind a fresh step-up, and in no
 * other answer and no audit row. No log line carries it: it is only ever a
 * response body, which the request logger never writes.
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

const url = (id: string) => `${WIDGETS}/${id}/rotate-secret`;

async function world() {
  const a = await organization();
  const admin = await operator(app, a, ["helpdesk:configure"]);
  const headers = { ...(await asCookieUser(app, admin.cookie)), "x-organization": a.key };
  const w = await widgetIn(a.id);
  return { a, admin, headers, w };
}

const rotate = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: url(id), headers });

describe("POST /admin/helpdesk/widgets/{id}/rotate-secret — make a widget's signing secret", () => {
  it("🔒 S1 200 · round-trip — answered once, sealed on the row, never answered again, audited without it", async () => {
    const { a, admin, headers, w } = await world();
    const res = await rotate(w.id, headers);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { secret, widget } = res.json();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(widget).toMatchObject({ id: w.id, hasJwtSecret: true });

    const row = await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: w.id } });
    expect(row.jwtSecret).not.toContain(secret);
    expect(isSecretEnvelope(row.jwtSecret!)).toBe(true);
    expect(decryptSecret(row.jwtSecret!)).toBe(secret);

    const read = await app.inject({
      method: "GET",
      url: `${WIDGETS}/${w.id}`,
      headers: admin.headers,
    });
    const listed = await app.inject({ method: "GET", url: WIDGETS, headers: admin.headers });
    for (const body of [read.body, listed.body]) {
      expect(body).not.toContain(secret);
      expect(body).not.toContain(row.jwtSecret!);
    }
    const [entry] = await auditOf("helpdesk.widget.secret_rotated");
    expect(entry).toMatchObject({ actorId: admin.id, targetId: w.id, organizationId: a.id });
    expect(JSON.stringify(entry)).not.toContain(secret);
    expect(JSON.stringify(entry)).not.toContain(row.jwtSecret!);
  });

  it("S2 200 · happy — rotated again: a different secret, and the previous one verifies nothing", async () => {
    const { headers, w } = await world();
    const first = (await rotate(w.id, headers)).json().secret;
    const second = (await rotate(w.id, headers)).json().secret;
    expect(second).not.toBe(first);
    const row = await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: w.id } });
    expect(decryptSecret(row.jwtSecret!)).toBe(second);
    const [, again] = await auditOf("helpdesk.widget.secret_rotated");
    expect(again!.metadata).toMatchObject({ hadSecret: true });
  });

  it("S3 409 · conflict — a revoked widget makes no secret", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const headers = { ...(await asCookieUser(app, admin.cookie)), "x-organization": a.key };
    const w = await widgetIn(a.id, { revokedAt: new Date(), isActive: false });
    expect(expectError(await rotate(w.id, headers), 409, "CONFLICT").key).toBe(
      "helpdesk.widget_revoked",
    );
    expect(
      (await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: w.id } })).jwtSecret,
    ).toBeNull();
  });

  it("🔒 S4 404 · notfound — another organisation's widget and a missing one; theirs keeps none", async () => {
    const { headers } = await world();
    const theirs = await widgetIn((await organization()).id);
    for (const id of [theirs.id, "cm_missing"]) {
      expect(expectError(await rotate(id, headers), 404, "NOT_FOUND").key).toBe(
        "helpdesk.widget_not_found",
      );
    }
    const row = await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(row.jwtSecret).toBeNull();
  });

  it("🔒 S5 403 · forbidden — without a fresh step-up nothing is made", async () => {
    const { admin, w } = await world();
    expectError(await rotate(w.id, admin.headers), 403, "STEP_UP_REQUIRED");
    expect(
      (await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: w.id } })).jwtSecret,
    ).toBeNull();
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "POST", url: url("x") }), 401, "UNAUTHORIZED");
  });

  it("S7 403 · forbidden — an agent who works the desk, stepped up", async () => {
    const a = await organization();
    const w = await widgetIn(a.id);
    const agent = await operator(app, a, ["helpdesk:work"]);
    const headers = { ...(await asCookieUser(app, agent.cookie)), "x-organization": a.key };
    expectError(await rotate(w.id, headers), 403, "FORBIDDEN");
  });
});
