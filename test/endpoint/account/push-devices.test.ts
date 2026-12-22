import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");

/**
 * The browsers a person may be pushed to (M30 T30.96, #656).
 *
 * A push subscription is three values — an endpoint URL and two keys — and
 * together they are not a description of a device. They are the **capability to
 * send it messages**, usable by anyone holding them, from anywhere. Everything
 * below follows from that:
 *
 * - the read never returns them, asserted over the whole serialised body;
 * - they are secret-boxed at rest, asserted against the stored row;
 * - a subscription already registered to another account is REFUSED rather than
 *   reassigned, because reassigning it would send the first person's
 *   notifications to the second.
 */

const ENDPOINT = "https://push.example.test/subscription/abc123";
const KEYS = { p256dh: "BFakeP256dhKeyValue", auth: "FakeAuthSecret" };

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  // Web push is off until an operator turns it on (M72 T72.9).
  await setFeature("web_push_notifications", true);
});

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const post = (path: string, cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: path,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

const register = (cookie: string, over: Record<string, unknown> = {}) =>
  post("/me/push-devices", cookie, { endpoint: ENDPOINT, keys: KEYS, ...over });

describe("POST /me/push-devices — registering a browser", () => {
  it("S1 201 — the row exists and the list shows it", async () => {
    const me = await asUser(app);

    const res = await register(me.cookie, { label: "Laptop" });
    expect(res.statusCode).toBe(201);
    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } });
    expect(stored).toMatchObject({ userId: me.id, label: "Laptop" });
    expect((await get("/me/push-devices", me.cookie)).json().devices).toHaveLength(1);
  });

  it("🔴 S2 — neither key is stored in plaintext", async () => {
    // They are stored the way a credential is, not the way an id is: together
    // with the endpoint they are the ability to push to this device.
    const me = await asUser(app);
    await register(me.cookie);

    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } });
    expect(stored?.p256dh).not.toBe(KEYS.p256dh);
    expect(stored?.auth).not.toBe(KEYS.auth);
    expect(stored?.p256dh).not.toContain(KEYS.p256dh);
    expect(stored?.auth).not.toContain(KEYS.auth);
  });

  it("S3 201 — the same endpoint again UPDATES, and does not accumulate", async () => {
    // A browser that re-subscribes after a service-worker update must not leave
    // a second row behind it.
    const me = await asUser(app);
    await register(me.cookie, { label: "Old name" });

    const again = await register(me.cookie, {
      label: "New name",
      keys: { p256dh: "BRotatedKey", auth: "RotatedAuth" },
    });
    expect(again.statusCode).toBe(201);
    expect(await prisma.pushSubscription.count({ where: { endpoint: ENDPOINT } })).toBe(1);
    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } });
    expect(stored?.label).toBe("New name");
  });

  it("🔴 F-557 — a repeat registration without a label keeps the label", async () => {
    const me = await asUser(app);
    await register(me.cookie, { label: "Laptop" });

    const again = await register(me.cookie, {
      keys: { p256dh: "BRotatedKey", auth: "RotatedAuth" },
    });

    expect(again.statusCode).toBe(201);
    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } });
    expect(stored?.label).toBe("Laptop");
  });

  it("🔴 S4 — a subscription owned by another account is refused, not reassigned", async () => {
    // Silently reassigning it would start delivering the first person's
    // notifications to the second, with nothing anywhere recording it.
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    await register(a.cookie, { label: "A's laptop" });

    const stolen = await register(b.cookie, { label: "B claims it" });
    expect(stolen.statusCode).toBe(403);

    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } });
    expect(stored?.userId).toBe(a.id);
    expect(stored?.label).toBe("A's laptop");
    expect((await get("/me/push-devices", b.cookie)).json().devices).toEqual([]);
  });

  it("S5 400 — a body with no keys, and an endpoint that is not a URI", async () => {
    const me = await asUser(app);

    const noKeys = await post("/me/push-devices", me.cookie, { endpoint: ENDPOINT });
    const notUri = await post("/me/push-devices", me.cookie, { endpoint: "not a url", keys: KEYS });

    expect(noKeys.statusCode).toBe(400);
    expect(notUri.statusCode).toBe(400);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("S6 400 — a label past 120 is refused at the schema, and the service's truncation never runs", async () => {
    // Written the other way round first, because the customer lens argued a
    // cosmetic field should not cost a person their notifications — and
    // `registerPushDevice` does carry `label: input.label?.slice(0, 120)`.
    // The body schema bounds `label` at the same 120, so AJV answers 400
    // before the service is reached: the slice is unreachable through the
    // only caller, and the contract is a refusal, not a truncation.
    const me = await asUser(app);

    const atBound = await register(me.cookie, { label: "x".repeat(120) });
    expect(atBound.statusCode).toBe(201);
    expect(
      (await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } }))?.label,
    ).toHaveLength(120);

    const overBound = await register(me.cookie, { label: "x".repeat(121) });
    expectValidationError(overBound, "label");
    // The refusal left the 120-character row from the first call untouched.
    expect(
      (await prisma.pushSubscription.findUnique({ where: { endpoint: ENDPOINT } }))?.label,
    ).toHaveLength(120);
  });

  it("🔴 S8 — the route carries its own 20/hour ceiling, not the deployment default", async () => {
    // AC 7. Asserted from the header rather than by sending 21 requests: the
    // limiter's state is not reset between tests, so tripping it here would
    // spend the budget every later scenario in this file depends on.
    //
    // `x-ratelimit-limit` is the per-ROUTE number, so this also proves the
    // bespoke `config.rateLimit` is what applies — a route inheriting the
    // deployment ceiling would report RATE_LIMIT_MAX, which the suite raises.
    const me = await asUser(app);
    const res = await register(me.cookie);

    expect(res.statusCode).toBe(201);
    expect(res.headers["x-ratelimit-limit"]).toBe("20");
  });

  it("S9 401 — no cookie or a garbage token, and no row is written", async () => {
    const anonymous = await post("/me/push-devices", undefined, {
      endpoint: ENDPOINT,
      keys: KEYS,
    });
    const garbage = await register("access_token=not-a-real-token");

    expect(anonymous.statusCode).toBe(401);
    expect(garbage.statusCode).toBe(401);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });
});

describe("POST /me/push-devices — registering a phone's app", () => {
  const TOKEN = "fcm_registration-token:APA91bExampleExampleExample";

  it("S10 201 — a registration token is a device of the `fcm` transport, with no keys", async () => {
    const me = await asUser(app);

    const res = await post("/me/push-devices", me.cookie, { token: TOKEN, label: "Pixel" });
    expect(res.statusCode, res.body).toBe(201);
    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: TOKEN } });
    expect(stored).toMatchObject({
      userId: me.id,
      transport: "fcm",
      p256dh: null,
      auth: null,
      label: "Pixel",
    });
    const [device] = (await get("/me/push-devices", me.cookie)).json().devices;
    expect(device).toMatchObject({ id: res.json().id, transport: "fcm", label: "Pixel" });
    // The token is the ability to address that phone, and is not read back.
    expect((await get("/me/push-devices", me.cookie)).body).not.toContain(TOKEN);
  });

  it("S11 201 — the same token again UPDATES, and a browser beside it is its own device", async () => {
    const me = await asUser(app);
    await post("/me/push-devices", me.cookie, { token: TOKEN, label: "Pixel" });
    await post("/me/push-devices", me.cookie, { token: TOKEN, label: "Pixel 9" });
    await register(me.cookie, { label: "Laptop" });

    const rows = await prisma.pushSubscription.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((row) => [row.transport, row.label])).toEqual([
      ["fcm", "Pixel 9"],
      ["webpush", "Laptop"],
    ]);
  });

  it("🔴 S12 — a token registered to another account is refused, not reassigned", async () => {
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    await post("/me/push-devices", a.cookie, { token: TOKEN });

    const stolen = await post("/me/push-devices", b.cookie, { token: TOKEN });
    expect(stolen.statusCode).toBe(403);
    const stored = await prisma.pushSubscription.findUnique({ where: { endpoint: TOKEN } });
    expect(stored?.userId).toBe(a.id);
  });

  it("S13 400 — a token beside a browser's subscription, a short one, and one with a space", async () => {
    const me = await asUser(app);
    const both = await post("/me/push-devices", me.cookie, {
      token: TOKEN,
      endpoint: ENDPOINT,
      keys: KEYS,
    });
    const short = await post("/me/push-devices", me.cookie, { token: "abc" });
    const spaced = await post("/me/push-devices", me.cookie, { token: `${TOKEN} x` });
    const neither = await post("/me/push-devices", me.cookie, { label: "nothing" });

    for (const res of [both, short, spaced, neither]) expect(res.statusCode, res.body).toBe(400);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });
});

describe("GET /me/push-devices — the browsers I registered", () => {
  it("S1 200 — a label and the dates, for each device", async () => {
    const me = await asUser(app);
    await register(me.cookie, { label: "Laptop" });
    await register(me.cookie, {
      endpoint: "https://push.example.test/subscription/second",
      label: "Phone",
    });

    const res = await get("/me/push-devices", me.cookie);
    expect(res.statusCode).toBe(200);
    const devices = res.json().devices;
    expect(devices).toHaveLength(2);
    expect(devices[0]).toHaveProperty("createdAt");
    expect(devices.map((d: { label: string }) => d.label).sort()).toEqual(["Laptop", "Phone"]);
  });

  it("🔴 S2 — the endpoint and both keys are absent from the whole serialised body", async () => {
    // Over the entire body rather than key by key: a leak arriving as a nested
    // or renamed field would pass a key-by-key check, and the claim is that
    // these values do not appear at all.
    const me = await asUser(app);
    await register(me.cookie, { label: "Laptop" });

    const res = await get("/me/push-devices", me.cookie);
    expect(res.body).not.toContain(ENDPOINT);
    expect(res.body).not.toContain(KEYS.p256dh);
    expect(res.body).not.toContain(KEYS.auth);
    expect(res.body).toContain("Laptop");
  });

  it("S3 — a device never pushed to has lastSuccessAt null, not a missing field", async () => {
    const me = await asUser(app);
    await register(me.cookie);

    const [device] = (await get("/me/push-devices", me.cookie)).json().devices;
    expect(device).toHaveProperty("lastSuccessAt");
    expect(device.lastSuccessAt).toBeNull();
  });

  it("🔴 S4 — a second account sees none of the first's devices", async () => {
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    await register(a.cookie, { label: "A's laptop" });

    const res = await get("/me/push-devices", b.cookie);
    expect(res.json().devices).toEqual([]);
    expect(res.body).not.toContain("A's laptop");
  });

  it("S5 200 — an account with no devices is an empty list", async () => {
    const me = await asUser(app);
    expect((await get("/me/push-devices", me.cookie)).json()).toEqual({ devices: [] });
  });

  it("S6 401 — no cookie, and a garbage token", async () => {
    expect((await get("/me/push-devices")).statusCode).toBe(401);
    expect((await get("/me/push-devices", "access_token=not-a-real-token")).statusCode).toBe(401);
  });
});

describe("DELETE /me/push-devices/{id} — stopping the push", () => {
  it("S1 204 — the row is gone and the list no longer shows it", async () => {
    const me = await asUser(app);
    const id = (await register(me.cookie)).json().id;

    const res = await del(`/me/push-devices/${id}`, me.cookie);
    expect(res.statusCode).toBe(204);
    expect(await prisma.pushSubscription.findUnique({ where: { id } })).toBeNull();
    expect((await get("/me/push-devices", me.cookie)).json().devices).toEqual([]);
  });

  it("S2 404 — deleting the same id again is refused, not a second 204", async () => {
    const me = await asUser(app);
    const id = (await register(me.cookie)).json().id;

    await del(`/me/push-devices/${id}`, me.cookie);
    expect((await del(`/me/push-devices/${id}`, me.cookie)).statusCode).toBe(404);
  });

  it("🔴 S3 — another account's device 404s AND survives", async () => {
    // The status code alone cannot tell a refusal from a delete-then-complain:
    // the ownership check has to run BEFORE the delete, and the victim's row is
    // the only thing that proves it did.
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    const hers = (await register(a.cookie)).json().id;

    const res = await del(`/me/push-devices/${hers}`, b.cookie);
    expect(res.statusCode).toBe(404);
    expect(await prisma.pushSubscription.findUnique({ where: { id: hers } })).not.toBeNull();
  });

  it("S4 404 — an id that never existed gives the same answer as S3", async () => {
    const me = await asUser(app);
    expect((await del("/me/push-devices/never-existed", me.cookie)).statusCode).toBe(404);
  });

  it("S5 — a sibling device of the caller's is untouched", async () => {
    const me = await asUser(app);
    const doomed = (await register(me.cookie)).json().id;
    const sibling = (
      await register(me.cookie, { endpoint: "https://push.example.test/subscription/second" })
    ).json().id;

    expect((await del(`/me/push-devices/${doomed}`, me.cookie)).statusCode).toBe(204);
    expect(await prisma.pushSubscription.findUnique({ where: { id: sibling } })).not.toBeNull();
  });

  it("S6 401 — no cookie or a garbage token, and the device survives", async () => {
    const me = await asUser(app);
    const id = (await register(me.cookie)).json().id;

    expect((await del(`/me/push-devices/${id}`)).statusCode).toBe(401);
    expect((await del(`/me/push-devices/${id}`, "access_token=not-a-real-token")).statusCode).toBe(
      401,
    );
    expect(await prisma.pushSubscription.findUnique({ where: { id } })).not.toBeNull();
  });
});

describe("with web push switched off (M72 T72.9)", () => {
  it("S1 404 — a new registration is refused as if the feature were not installed", async () => {
    const me = await asUser(app);
    await setFeature("web_push_notifications", false);
    expectError(await register(me.cookie), 404, "NOT_FOUND");
    expect(await prisma.pushSubscription.count()).toBe(0);
    // Authentication still answers first: the switch tells an anonymous caller nothing.
    const anonymous = await post("/me/push-devices", undefined, { endpoint: ENDPOINT, keys: KEYS });
    expect(anonymous.statusCode).toBe(401);
  });

  it("S2 — a browser registered while it was on stays listed, and removable", async () => {
    const me = await asUser(app);
    const id = (await register(me.cookie, { label: "Laptop" })).json().id;
    await setFeature("web_push_notifications", false);

    // It is data held about the person; the switch stops the pushing, not their say over it.
    const list = await get("/me/push-devices", me.cookie);
    expect(list.statusCode).toBe(200);
    expect(list.json().devices.map((device: { id: string }) => device.id)).toEqual([id]);
    expect((await del(`/me/push-devices/${id}`, me.cookie)).statusCode).toBe(204);
    expect(await prisma.pushSubscription.findUnique({ where: { id } })).toBeNull();
  });
});
