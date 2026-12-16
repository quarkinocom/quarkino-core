import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { maskInText, maskRecipient } = await import("../../../src/utils/mask-address.js");

/**
 * The delivery log (#1470 D2): `GET /admin/notifications/deliveries/` and
 * `GET /admin/notifications/deliveries/{id}`.
 *
 * The log is the instance's outbox, so what matters is who may read it (the
 * instance's own operators, not one acting in another organisation), what is
 * kept out of it (the message, and the address but for a mask), and that it can
 * be narrowed to the one delivery a support question is about.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const BASE = "/admin/notifications/deliveries";

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const operator = async (): Promise<Headers> => ({ cookie: (await asAdmin(app)).cookie });

let seq = 0;
async function delivery(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "EMAIL_SMTP",
      channelKind: "email",
      audience: "USER",
      recipient: `maria.rossi${seq}@example.com`,
      status: "SENT",
      sentAt: new Date(),
      ...overrides,
    } as never,
  });
}
const ids = (res: { json: () => { deliveries: { id: string }[] } }) =>
  res.json().deliveries.map((d) => d.id);

describe("GET /admin/notifications/deliveries/ — the log", () => {
  it("S1 lists newest first with the address masked, and carries no message", async () => {
    const H = await operator();
    const older = await delivery({ createdAt: new Date(Date.now() - 60_000) });
    const newer = await delivery({
      recipient: "+989121234567",
      channelKind: "sms",
      channelType: "SMS_IPPANEL",
    });

    const res = await get(H, `${BASE}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(ids(res)).toEqual([newer.id, older.id]);
    const [first, second] = res.json().deliveries;
    expect(first.recipient).toBe("+9891***67");
    expect(second.recipient).toBe("m***@example.com");
    expect(res.json()).toMatchObject({ total: 2, page: 1 });
    const text = res.body;
    for (const forbidden of ["maria.rossi", "989121234567", "rendered", "subject", "body"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(Object.keys(first)).not.toContain("error");
  });

  it("S2 filters by event, channel kind, status, account and test flag, each with the filtered total", async () => {
    const H = await operator();
    const user = await prisma.user.create({ data: { email: "someone@example.test" } });
    const a = await delivery({ eventKey: "order.shipped", userId: user.id });
    const b = await delivery({ channelKind: "sms", status: "FAILED", failureClass: "terminal" });
    const c = await delivery({ isTest: true, status: "SKIPPED" });
    await delivery();

    expect(ids(await get(H, `${BASE}/?eventKey=order.shipped`))).toEqual([a.id]);
    expect(ids(await get(H, `${BASE}/?channelKind=sms`))).toEqual([b.id]);
    const failed = await get(H, `${BASE}/?status=FAILED`);
    expect(ids(failed)).toEqual([b.id]);
    expect(failed.json().total).toBe(1);
    expect(ids(await get(H, `${BASE}/?userId=${user.id}`))).toEqual([a.id]);
    expect(ids(await get(H, `${BASE}/?isTest=true`))).toEqual([c.id]);
    expect((await get(H, `${BASE}/?isTest=false`)).json().total).toBe(3);
    expect(
      ids(await get(H, `${BASE}/?status=SENT&channelKind=email&eventKey=order.shipped`)),
    ).toEqual([a.id]);
  });

  it("S3 bounds by date, pages, sorts by the declared contract and answers an empty set with a 200", async () => {
    const H = await operator();
    expect((await get(H, `${BASE}/`)).json()).toMatchObject({ deliveries: [], total: 0 });
    await delivery();
    await delivery();
    await delivery();
    const today = new Date().toISOString().slice(0, 10);
    expect((await get(H, `${BASE}/?createdFrom=${today}`)).json().total).toBe(3);
    expect((await get(H, `${BASE}/?createdFrom=2099-01-01`)).json().total).toBe(0);
    const page2 = await get(H, `${BASE}/?page=2&pageSize=2`);
    expect(page2.json().deliveries).toHaveLength(1);
    expect(page2.json().total).toBe(3);
    expectValidationError(await get(H, `${BASE}/?sort=recipient`), "sort");
    expectValidationError(await get(H, `${BASE}/?status=LOST`), "status");
    expectValidationError(await get(H, `${BASE}/?recipient=a@b.c`));
    expectValidationError(await get(H, `${BASE}/?pageSize=500`), "pageSize");
  });

  it("S4 🔴 refuses an operator acting in another organisation, however many deliveries exist", async () => {
    await delivery();
    const org = await prisma.organization.create({ data: { key: "org-x", name: "X" } });
    const outsider = await asOperatorIn(app, org, ["notifications:manage"]);
    const res = await get(outsider.headers, `${BASE}/`);
    const envelope = expectError(res, 403);
    expect(envelope.key).toBe("notification.delivery_instance_only");
    expect(res.body).not.toContain("example.com");
  });

  it("S5 is closed to the anonymous, to a bad token and to an operator without notifications", async () => {
    expectError(await get({}, `${BASE}/`), 401);
    expectError(await get(GARBAGE, `${BASE}/`), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/`), 403);
  });
});

describe("GET /admin/notifications/deliveries/{id} — one delivery and its tries", () => {
  it("S6 answers the tries in order, with every address in a failure masked", async () => {
    const H = await operator();
    const row = await delivery({
      recipient: "maria.rossi@example.com",
      status: "FAILED",
      attempts: 2,
      failureClass: "terminal",
      error: "550 5.1.1 <maria.rossi@example.com> user unknown; tried +989121234567",
    });
    await prisma.notificationAttempt.createMany({
      data: [
        {
          deliveryId: row.id,
          routePosition: 0,
          attemptNumber: 2,
          channelType: "EMAIL_SMTP",
          outcome: "FAILED",
          failureClass: "terminal",
          error: "mailbox maria.rossi@example.com is full",
        },
        {
          deliveryId: row.id,
          routePosition: 0,
          attemptNumber: 1,
          channelType: "EMAIL_SMTP",
          outcome: "FAILED",
          failureClass: "retry",
          error: "timeout",
        },
      ],
    });

    const res = await get(H, `${BASE}/${row.id}`);
    expect(res.statusCode).toBe(200);
    const { delivery: body } = res.json();
    expect(body).toMatchObject({
      id: row.id,
      status: "FAILED",
      recipient: "m***@example.com",
      error: "550 5.1.1 <m***@example.com> user unknown; tried +9891***67",
    });
    expect(body.attemptLog.map((a: { attemptNumber: number }) => a.attemptNumber)).toEqual([1, 2]);
    expect(body.attemptLog[1].error).toBe("mailbox m***@example.com is full");
    expect(res.body).not.toContain("maria.rossi");
    expect(res.body).not.toContain("989121234567");
  });

  it("S7 a delivery with no tries answers an empty log, and an id that names nothing is a 404", async () => {
    const H = await operator();
    const row = await delivery({ status: "QUEUED", sentAt: null });
    const res = await get(H, `${BASE}/${row.id}`);
    expect(res.json().delivery).toMatchObject({ status: "QUEUED", attemptLog: [], error: null });
    expectError(await get(H, `${BASE}/${MISSING}`), 404);
  });

  it("S8 🔴 refuses an operator acting in another organisation, for a delivery that exists and one that does not", async () => {
    const row = await delivery();
    const org = await prisma.organization.create({ data: { key: "org-y", name: "Y" } });
    const outsider = await asOperatorIn(app, org, ["notifications:manage"]);
    expectError(await get(outsider.headers, `${BASE}/${row.id}`), 403);
    expectError(await get(outsider.headers, `${BASE}/${MISSING}`), 403);
  });

  it("S9 is closed to the anonymous, to a bad token and to an operator without notifications", async () => {
    const row = await delivery();
    expectError(await get({}, `${BASE}/${row.id}`), 401);
    expectError(await get(GARBAGE, `${BASE}/${row.id}`), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/${row.id}`), 403);
  });
});

describe("the mask", () => {
  it("S10 keeps what tells two rows apart and nothing that reaches a person", () => {
    expect(maskRecipient("maria.rossi@example.com")).toBe("m***@example.com");
    expect(maskRecipient("+989121234567")).toBe("+9891***67");
    expect(maskRecipient("09121234567")).toBe("0912***67");
    expect(maskRecipient("account:cmabc123")).toBe("account:cmabc123");
    expect(maskRecipient("@maria_rossi")).toBe("@m***");
    expect(maskRecipient("fcm-token-abcdef")).toBe("fc***");
    expect(maskRecipient("a@")).toBe("***");
    expect(maskInText("no chat with @maria_rossi", "")).toBe("no chat with @m***");
    expect(maskInText("refused m.rossi@example.com", "")).toBe("refused m***@example.com");
    expect(maskInText(null, "x")).toBeNull();
    expect(maskInText("refused 1234", "")).toBe("refused 1234");
  });
});
