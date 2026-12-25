import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { changedTables, tableDigests } = await import("../../helpers/table-fingerprint.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { hashSecret, SERVICE_KEY_PATTERN } = await import("../../../src/services/clients/keys.js");
const { aServiceClient } = await import("../../helpers/service-clients.js");
const { probeRead, probeWrite, serviceProbeModule } =
  await import("../../fixtures/modules/service-probe/module.js");

type Capability = import("../../helpers/actors.js").GrantableCapability;

/**
 * Service clients at the desk (M81 T81.13): `/admin/service-clients`.
 *
 * What a key reaches is `test/endpoint/service/service-clients.test.ts`. This
 * file is the operator's side: who may manage clients, what a client may be
 * given, and that a key's secret is in one response and nowhere else. Every
 * write is read back from the table, and every refusal is shown to have
 * written nothing.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [serviceProbeModule] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const BASE = "/admin/service-clients";

/** An operator with these capabilities and a fresh step-up, and the same without one. */
async function operator(capabilities: readonly Capability[] = ["service_clients:manage"]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

const call = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: unknown,
) =>
  app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });

const NEW = { key: "ledger-sync", name: "Ledger sync" };

interface Route {
  name: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  payload?: unknown;
}

/** Every table's digest: what a refusal must leave exactly as it was. */
const snapshot = () => tableDigests(prisma);

/** The six routes, each as a request an operator with everything would be served. */
async function sixRoutes(): Promise<{ reads: Route[]; writes: Route[] }> {
  const existing = await aServiceClient({ key: "existing" });
  const spare = await aServiceClient({ key: "spare" });
  return {
    reads: [
      { name: "list", method: "GET", url: BASE },
      { name: "read", method: "GET", url: `${BASE}/${existing.id}` },
    ],
    writes: [
      { name: "create", method: "POST", url: BASE, payload: NEW },
      {
        name: "change",
        method: "PATCH" as const,
        url: `${BASE}/${existing.id}`,
        payload: { name: "Renamed" },
      },
      { name: "issue", method: "POST", url: `${BASE}/${existing.id}/keys`, payload: {} },
      {
        name: "revoke",
        method: "DELETE" as const,
        url: `${BASE}/${spare.id}/keys/${spare.keyId}`,
      },
    ],
  };
}

describe("AC11 — who may manage service clients", () => {
  it("nobody signed in is 401 on all six, and a customer's session is 403", async () => {
    const { reads, writes } = await sixRoutes();
    const customer = await asUser(app);
    const before = await snapshot();

    for (const route of [...reads, ...writes]) {
      expectError(await call(route.method, route.url, undefined, route.payload), 401);
      expectError(await call(route.method, route.url, customer.cookie, route.payload), 403);
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("a session token that is not one is 401 on all six, and nothing is written", async () => {
    const { reads, writes } = await sixRoutes();
    const before = await snapshot();

    for (const route of [...reads, ...writes]) {
      const res = await call(route.method, route.url, "access_token=not-a-token", route.payload);
      expectError(res, 401);
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("an operator without `service_clients:manage` is 403 on all six, with a fresh step-up, and nothing is written", async () => {
    const { reads, writes } = await sixRoutes();
    const without = await asAdminWithout(app, "service_clients:manage");
    const stepUp = await mintStepUpToken(app, without.id);
    const cookie = `${without.cookie}; step_up=${stepUp.token}`;
    const before = await snapshot();

    for (const route of [...reads, ...writes]) {
      const res = await call(route.method, route.url, cookie, route.payload);
      expect(expectError(res, 403, "FORBIDDEN").key, route.name).toBe(
        "auth.you_do_not_have_permission_to",
      );
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("with the capability and no fresh step-up, every write is refused and nothing is written; the two reads are served", async () => {
    const { reads, writes } = await sixRoutes();
    const admin = await operator();
    const before = await snapshot();

    for (const route of writes) {
      const res = await call(route.method, route.url, admin.stale, route.payload);
      expectError(res, 403, "STEP_UP_REQUIRED");
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
    for (const route of reads) {
      expect((await call(route.method, route.url, admin.stale)).statusCode, route.name).toBe(200);
    }

    // The premise: the same operator, with the step-up, is served each write.
    for (const route of writes) {
      const res = await call(route.method, route.url, admin.fresh, route.payload);
      expect(res.statusCode, route.name).toBeLessThan(300);
    }
  });

  it("the developer and the super-admin hold the capability; an editor does not", async () => {
    for (const [roleKey, expected] of [
      ["developer", 200],
      ["super_admin", 200],
      ["editor", 403],
    ] as const) {
      const actor = await asAdminWithCapability(app, []);
      await giveSystemRole(actor.id, roleKey);
      expect((await call("GET", BASE, actor.cookie)).statusCode, roleKey).toBe(expected);
    }
  });
});

describe("POST /admin/service-clients/ — a client is made", () => {
  it("creates a client with no key, read back from the table, and audits it", async () => {
    const admin = await operator();

    const res = await call("POST", BASE, admin.fresh, {
      ...NEW,
      description: "Posts settled invoices",
      scopes: [probeRead.key],
      allowedIps: ["203.0.113.0/24"],
      ratePerMinute: 60,
    });

    expect(res.statusCode).toBe(201);
    const { serviceClient } = res.json<{ serviceClient: Record<string, unknown> }>();
    expect(serviceClient).toMatchObject({
      key: "ledger-sync",
      name: "Ledger sync",
      description: "Posts settled invoices",
      status: "ACTIVE",
      scopes: [probeRead.key],
      allowedIps: ["203.0.113.0/24"],
      ratePerMinute: 60,
      keys: [],
    });
    const row = await prisma.serviceClient.findUniqueOrThrow({
      where: { id: serviceClient.id as string },
      include: { keys: true },
    });
    expect(row).toMatchObject({
      key: "ledger-sync",
      scopes: [probeRead.key],
      allowedIps: ["203.0.113.0/24"],
      ratePerMinute: 60,
      createdById: admin.id,
      keys: [],
    });
    const audit = await prisma.auditLog.findMany({
      where: { action: AuditAction.ServiceClientCreated },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: admin.id,
      targetType: "service_client",
      targetId: row.id,
    });
  });

  it("a slug another client has is 409 `service_client.key_taken`, and no second row is written", async () => {
    const admin = await operator();
    await aServiceClient({ key: "ledger-sync" });

    const res = await call("POST", BASE, admin.fresh, NEW);

    expect(expectError(res, 409, "CONFLICT").key).toBe("service_client.key_taken");
    expect(await prisma.serviceClient.count()).toBe(1);
  });

  it("🔴 F-309: a scope already on the client whose module is off stays, and is not a reason to refuse the save", async () => {
    const admin = await operator();
    const stale = "retired_module:read";
    const existing = await aServiceClient({ scopes: [stale] });

    const res = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      scopes: [stale, probeRead.key],
      name: "Renamed from the form",
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(
      (await prisma.serviceClient.findUniqueOrThrow({ where: { id: existing.id } })).scopes,
    ).toEqual([stale, probeRead.key]);

    // A scope that is NOT on the client and is not declared is still refused.
    const added = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      scopes: [stale, probeRead.key, "another_ghost:read"],
    });
    expect(expectFieldValidationError(added, "scopes").key).toBe("service_client.scope_unknown");
  });

  it("AC10 — a scope no composed module declares cannot be given, at creation or by a change", async () => {
    const admin = await operator();
    const existing = await aServiceClient({ scopes: [probeRead.key] });

    const created = await call("POST", BASE, admin.fresh, {
      ...NEW,
      scopes: [probeRead.key, "commerce:refund"],
    });
    const changed = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      scopes: ["service_probe:ghost"],
    });

    expect(expectFieldValidationError(created, "scopes").key).toBe("service_client.scope_unknown");
    expect(expectFieldValidationError(changed, "scopes").key).toBe("service_client.scope_unknown");
    expect(await prisma.serviceClient.count({ where: { key: NEW.key } })).toBe(0);
    expect(
      (await prisma.serviceClient.findUniqueOrThrow({ where: { id: existing.id } })).scopes,
    ).toEqual([probeRead.key]);
    // The premise: the list says which scopes there are, and those are given.
    const list = await call("GET", BASE, admin.stale);
    expect(
      list.json<{ availableScopes: { key: string }[] }>().availableScopes.map((scope) => scope.key),
    ).toEqual(["kernel:public_read", probeRead.key, probeWrite.key]);
    const given = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      scopes: [probeRead.key, probeWrite.key],
    });
    expect(given.statusCode).toBe(200);
  });

  it("an address range that is not CIDR is 422 `service_client.address_invalid`, and nothing is written", async () => {
    const admin = await operator();

    const res = await call("POST", BASE, admin.fresh, { ...NEW, allowedIps: ["203.0.113.999/24"] });

    expect(expectFieldValidationError(res, "allowedIps").key).toBe(
      "service_client.address_invalid",
    );
    expect(await prisma.serviceClient.count()).toBe(0);
  });

  it("refuses a body the schema does not describe: an unknown field, a bad slug, a rate of zero, an empty change", async () => {
    const admin = await operator();
    const existing = await aServiceClient();

    expectValidationError(await call("POST", BASE, admin.fresh, { ...NEW, secret: "x" }));
    expectValidationError(await call("POST", BASE, admin.fresh, { ...NEW, key: "Not A Slug" }));
    expectValidationError(await call("POST", BASE, admin.fresh, { ...NEW, ratePerMinute: 0 }));
    expectValidationError(await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {}));
    // The slug is not changed: audit entries name the client by it.
    expectValidationError(
      await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, { key: "renamed" }),
    );
    expect(await prisma.serviceClient.count()).toBe(1);
  });
});

describe("PATCH /admin/service-clients/{id} — a client is changed", () => {
  it("changes a client, read back from the table, and audits what it is afterwards", async () => {
    const admin = await operator();
    const existing = await aServiceClient({ scopes: [probeRead.key], ratePerMinute: 10 });

    const res = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      name: "Renamed",
      scopes: [probeWrite.key],
      allowedIps: ["2001:db8::/32"],
      ratePerMinute: null,
      status: "DISABLED",
    });

    expect(res.statusCode).toBe(200);
    expect(
      await prisma.serviceClient.findUniqueOrThrow({ where: { id: existing.id } }),
    ).toMatchObject({
      key: existing.key,
      name: "Renamed",
      scopes: [probeWrite.key],
      allowedIps: ["2001:db8::/32"],
      ratePerMinute: null,
      status: "DISABLED",
    });
    const audit = await prisma.auditLog.findMany({
      where: { action: AuditAction.ServiceClientUpdated },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      key: existing.key,
      status: "DISABLED",
      scopes: [probeWrite.key],
      changed: ["allowedIps", "name", "ratePerMinute", "scopes", "status"],
    });
  });

  it("AC4, through the desk — a client an operator disables is refused on its next request", async () => {
    const admin = await operator();
    const client = await aServiceClient({ scopes: [probeRead.key] });
    const whoami = () =>
      app.inject({ method: "GET", url: "/service/probe/whoami", headers: client.headers });
    expect((await whoami()).statusCode).toBe(200);

    await call("PATCH", `${BASE}/${client.id}`, admin.fresh, { status: "DISABLED" });

    expect(expectError(await whoami(), 403, "FORBIDDEN").key).toBe("client.disabled");
  });
});

describe("GET /admin/service-clients/{id} — a client is read, and what the routes that name one refuse", () => {
  it("a client that does not exist is 404 on the four routes that name one", async () => {
    const admin = await operator();
    const nowhere = `${BASE}/no-such-client`;

    for (const res of [
      await call("GET", nowhere, admin.fresh),
      await call("PATCH", nowhere, admin.fresh, { name: "x" }),
      await call("POST", `${nowhere}/keys`, admin.fresh, {}),
    ]) {
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("service_client.not_found");
    }
    expect(
      expectError(await call("DELETE", `${nowhere}/keys/no-such-key`, admin.fresh), 404).key,
    ).toBe("service_client.key_not_found");
  });

  it("refuses an id longer than an id is on the four routes that name one, and a key's body the schema does not describe; nothing is written", async () => {
    const admin = await operator();
    const client = await aServiceClient();
    const long = "x".repeat(65);
    const before = await snapshot();

    expectValidationError(await call("GET", `${BASE}/${long}`, admin.fresh), "id");
    expectValidationError(await call("PATCH", `${BASE}/${long}`, admin.fresh, { name: "x" }), "id");
    expectValidationError(await call("POST", `${BASE}/${long}/keys`, admin.fresh, {}), "id");
    expectValidationError(
      await call("DELETE", `${BASE}/${client.id}/keys/${long}`, admin.fresh),
      "keyId",
    );
    const keys = `${BASE}/${client.id}/keys`;
    expectValidationError(await call("POST", keys, admin.fresh, { secret: "x" }));
    expectValidationError(
      await call("POST", keys, admin.fresh, { label: "x".repeat(121) }),
      "label",
    );
    expectValidationError(
      await call("POST", keys, admin.fresh, { expiresAt: "tomorrow" }),
      "expiresAt",
    );
    expect(changedTables(before, await snapshot())).toEqual([]);
  });
});

describe("GET /admin/service-clients/ — the list", () => {
  type Listed = { serviceClients: { key: string }[]; total: number; page: number };
  const keysOf = (res: { json<T>(): T }) =>
    res.json<Listed>().serviceClients.map((client) => client.key);

  it("the list is paginated and names no key of any client", async () => {
    const admin = await operator();
    await aServiceClient({ key: "b-client" });
    const first = await aServiceClient({ key: "a-client" });

    const res = await call("GET", `${BASE}?pageSize=1`, admin.stale);

    expect(res.statusCode).toBe(200);
    const body = res.json<{ serviceClients: Record<string, unknown>[]; total: number }>();
    expect(body.total).toBe(2);
    expect(body.serviceClients).toHaveLength(1);
    expect(body.serviceClients[0]).toMatchObject({ key: "a-client", liveKeys: 1 });
    expect(res.body).not.toContain(first.prefix);
  });

  it("each scope is named and described in the reader's language, with its keys (#221)", async () => {
    const admin = await operator();
    const res = await app.inject({
      method: "GET",
      url: BASE,
      headers: { cookie: admin.stale, "accept-language": "fa" },
    });
    expect(res.statusCode).toBe(200);
    const scopes = res.json<{ availableScopes: Record<string, unknown>[] }>().availableScopes;
    expect(scopes.find((scope) => scope.key === "kernel:public_read")).toEqual({
      key: "kernel:public_read",
      label: "خواندن عمومی، به حساب همین سرویس",
      labelKey: "kernel_client_scope.public_read.label",
      description: expect.stringMatching(/^درخواست‌های GET و HEAD/),
      descriptionKey: "kernel_client_scope.public_read.description",
    });
    // A module's scope its catalogue names nothing for keeps its own words.
    expect(scopes.find((scope) => scope.key === probeRead.key)).toMatchObject({
      label: probeRead.label,
      labelKey: null,
    });
  });

  it("the list of no clients is empty and still says which scopes can be given; a page past the end is empty with the same total", async () => {
    const admin = await operator();

    const none = await call("GET", BASE, admin.stale);

    expect(none.statusCode).toBe(200);
    expect(none.json()).toMatchObject({ serviceClients: [], total: 0, page: 1 });
    expect(
      none.json<{ availableScopes: { key: string }[] }>().availableScopes.map((scope) => scope.key),
    ).toEqual(["kernel:public_read", probeRead.key, probeWrite.key]);

    await aServiceClient({ key: "only" });
    const past = await call("GET", `${BASE}?page=2&pageSize=1`, admin.stale);
    expect(past.statusCode).toBe(200);
    expect(past.json()).toMatchObject({ serviceClients: [], total: 1, page: 2 });
  });

  it("the list is by slug unless asked otherwise, by age when asked, and bounded by a date", async () => {
    const admin = await operator();
    const newer = await aServiceClient({ key: "a-newer" });
    const older = await aServiceClient({ key: "b-older" });
    await prisma.serviceClient.update({
      where: { id: newer.id },
      data: { createdAt: new Date("2026-06-01T00:00:00Z") },
    });
    await prisma.serviceClient.update({
      where: { id: older.id },
      data: { createdAt: new Date("2026-01-01T00:00:00Z") },
    });

    expect(keysOf(await call("GET", BASE, admin.stale))).toEqual(["a-newer", "b-older"]);
    expect(keysOf(await call("GET", `${BASE}?sort=createdAt`, admin.stale))).toEqual([
      "b-older",
      "a-newer",
    ]);
    expect(keysOf(await call("GET", `${BASE}?sort=-key`, admin.stale))).toEqual([
      "b-older",
      "a-newer",
    ]);
    const since = await call("GET", `${BASE}?createdFrom=2026-03-01`, admin.stale);
    expect(since.json<Listed>().total).toBe(1);
    expect(keysOf(since)).toEqual(["a-newer"]);
    const until = await call("GET", `${BASE}?createdTo=2026-03-01`, admin.stale);
    expect(keysOf(until)).toEqual(["b-older"]);
  });

  it("refuses a list query the schema does not describe: an unknown parameter, a page size of zero and of one past the most, a sort by a column", async () => {
    const admin = await operator();

    expectValidationError(await call("GET", `${BASE}?secretHash=x`, admin.stale));
    expectValidationError(await call("GET", `${BASE}?pageSize=0`, admin.stale), "pageSize");
    expectValidationError(await call("GET", `${BASE}?pageSize=101`, admin.stale), "pageSize");
    expectValidationError(await call("GET", `${BASE}?sort=secretHash`, admin.stale), "sort");
  });

  it("an operator of everything is served the list", async () => {
    const admin = await asAdmin(app);
    expect((await call("GET", BASE, admin.cookie)).statusCode).toBe(200);
  });
});

describe("POST /admin/service-clients/{id}/keys — AC7: a key is answered once", () => {
  /** Every string anywhere in a value. */
  function stringsIn(value: unknown, into: string[] = []): string[] {
    if (typeof value === "string") into.push(value);
    else if (Array.isArray(value)) for (const item of value) stringsIn(item, into);
    else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        into.push(key);
        stringsIn(item, into);
      }
    }
    return into;
  }

  it("the response that issues a key is the only place its secret appears: the table holds a hash, the audit entry the prefix", async () => {
    const admin = await operator();
    const client = (
      await call("POST", BASE, admin.fresh, { ...NEW, scopes: [probeRead.key] })
    ).json<{ serviceClient: { id: string } }>().serviceClient;

    const res = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, { label: "primary" });

    expect(res.statusCode).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const issued = res.json<{ key: string; serviceClientKey: Record<string, string | null> }>();
    expect(issued.key).toMatch(SERVICE_KEY_PATTERN);
    const [, prefix, secret] = SERVICE_KEY_PATTERN.exec(issued.key)!;
    expect(issued.serviceClientKey).toMatchObject({ prefix, label: "primary", state: "LIVE" });
    // The view of the key beside it has no property a secret or a hash could be in.
    expect(Object.keys(issued.serviceClientKey).sort()).toEqual([
      "createdAt",
      "expiresAt",
      "id",
      "label",
      "lastUsedAt",
      "prefix",
      "revokedAt",
      "state",
    ]);

    // The table: the prefix, and the SHA-256 of the secret. Not the secret.
    const row = await prisma.serviceClientKey.findUniqueOrThrow({ where: { prefix: prefix! } });
    expect(row.secretHash).toBe(hashSecret(secret!));
    expect(stringsIn(row).some((value) => value.includes(secret!))).toBe(false);

    // The audit entry: the prefix, and neither the secret nor its hash.
    const audit = await prisma.auditLog.findMany({
      where: { action: AuditAction.ServiceClientKeyIssued },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: admin.id, targetId: client.id });
    expect(audit[0]!.metadata).toMatchObject({ keyPrefix: prefix, keyId: row.id });
    const recorded = stringsIn(await prisma.auditLog.findMany());
    expect(recorded.some((value) => value.includes(secret!))).toBe(false);
    expect(recorded.some((value) => value.includes(row.secretHash))).toBe(false);
    expect(recorded).not.toContain("secretHash");

    // Every later read of the client and of the list: the prefix, and no
    // field named for a secret or a hash, by name and by value.
    for (const url of [`${BASE}/${client.id}`, BASE]) {
      const read = await call("GET", url, admin.stale);
      const seen = stringsIn(read.json());
      expect(seen.some((value) => value.includes(secret!))).toBe(false);
      expect(seen.some((value) => value.includes(row.secretHash))).toBe(false);
      expect(seen.filter((value) => /secret|hash/i.test(value))).toEqual([]);
    }
    expect((await call("GET", `${BASE}/${client.id}`, admin.stale)).body).toContain(prefix);

    // And the key is the client's: it is served where its scope reaches.
    const served = await app.inject({
      method: "GET",
      url: "/service/probe/whoami",
      headers: { authorization: `Bearer ${issued.key}` },
    });
    expect(served.statusCode).toBe(200);
    expect(served.json()).toMatchObject({ client: { id: client.id, key: "ledger-sync" } });
  });

  it("a second key is issued beside the first and a third is 409 `service_client.key_limit`: a key is rotated with an overlap", async () => {
    const admin = await operator();
    const client = await aServiceClient({ scopes: [probeRead.key] });
    const whoami = (key: string) =>
      app.inject({
        method: "GET",
        url: "/service/probe/whoami",
        headers: { authorization: `Bearer ${key}` },
      });

    const second = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {});
    expect(second.statusCode).toBe(201);
    const next = second.json<{ key: string; serviceClientKey: { id: string } }>();
    // The overlap: both are served.
    expect((await whoami(client.secretKey)).statusCode).toBe(200);
    expect((await whoami(next.key)).statusCode).toBe(200);

    const third = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {});
    expect(expectError(third, 409, "CONFLICT").key).toBe("service_client.key_limit");
    expect(await prisma.serviceClientKey.count({ where: { clientId: client.id } })).toBe(2);

    // Revoke the first: it is refused, the second is served, and a third may be issued.
    const revoked = await call("DELETE", `${BASE}/${client.id}/keys/${client.keyId}`, admin.fresh);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ serviceClientKey: { state: "REVOKED" } });
    expect(
      (await prisma.serviceClientKey.findUniqueOrThrow({ where: { id: client.keyId } })).revokedAt,
    ).not.toBeNull();
    expect(expectError(await whoami(client.secretKey), 401).key).toBe("client.key_invalid");
    expect((await whoami(next.key)).statusCode).toBe(200);
    expect((await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {})).statusCode).toBe(201);
  });

  it("two operators issuing at once leave two live keys, not three", async () => {
    const admin = await operator();
    const client = await aServiceClient();

    const answers = await Promise.all(
      [1, 2, 3].map(() => call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {})),
    );

    expect(answers.map((res) => res.statusCode).sort()).toEqual([201, 409, 409]);
    expect(await prisma.serviceClientKey.count({ where: { clientId: client.id } })).toBe(2);
  });

  it("an expired key does not count against the two, and an expiry in the past is refused", async () => {
    const admin = await operator();
    const client = await aServiceClient({ expiresAt: new Date(Date.now() - 1_000) });

    const past = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(expectFieldValidationError(past, "expiresAt").key).toBe("service_client.expiry_in_past");
    expect(await prisma.serviceClientKey.count({ where: { clientId: client.id } })).toBe(1);

    const until = new Date(Date.now() + 3_600_000).toISOString();
    const one = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, { expiresAt: until });
    const two = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {});
    expect([one.statusCode, two.statusCode]).toEqual([201, 201]);
    expect(one.json()).toMatchObject({ serviceClientKey: { expiresAt: until, state: "LIVE" } });
    const read = await call("GET", `${BASE}/${client.id}`, admin.stale);
    expect(
      read
        .json<{ serviceClient: { keys: { state: string }[] } }>()
        .serviceClient.keys.map((key) => key.state)
        .sort(),
    ).toEqual(["EXPIRED", "LIVE", "LIVE"]);
  });

  it("a key asked for with no body at all is 400, and none is issued: the least a request sends is `{}`", async () => {
    const admin = await operator();
    const client = await aServiceClient({ revokedAt: new Date() });

    const res = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh);

    // The schema's `type: "object"` refuses an absent body before the
    // controller's `request.body ?? {}` is reached.
    expectError(res, 400, "REQUEST_VALIDATION");
    expect(await prisma.serviceClientKey.count({ where: { clientId: client.id } })).toBe(1);
    // The premise: the same request with an empty object is served.
    const served = await call("POST", `${BASE}/${client.id}/keys`, admin.fresh, {});
    expect(served.statusCode).toBe(201);
    const issued = served.json<{ serviceClientKey: { id: string } }>().serviceClientKey;
    expect(issued).toMatchObject({ label: null, expiresAt: null, state: "LIVE" });
    expect(
      await prisma.serviceClientKey.findUniqueOrThrow({ where: { id: issued.id } }),
    ).toMatchObject({ clientId: client.id, label: null, expiresAt: null, revokedAt: null });
  });
});

describe("DELETE /admin/service-clients/{id}/keys/{keyId} — AC7: a key that is revoked is named by its prefix", () => {
  it("revoking is audited once with the prefix; asked again it answers the same and records nothing; another client's key is 404", async () => {
    const admin = await operator();
    const client = await aServiceClient();
    const other = await aServiceClient();
    const url = `${BASE}/${client.id}/keys/${client.keyId}`;

    const first = await call("DELETE", url, admin.fresh);
    const revokedAt = (
      await prisma.serviceClientKey.findUniqueOrThrow({ where: { id: client.keyId } })
    ).revokedAt;
    const again = await call("DELETE", url, admin.fresh);

    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(
      (await prisma.serviceClientKey.findUniqueOrThrow({ where: { id: client.keyId } })).revokedAt,
    ).toEqual(revokedAt);
    const audit = await prisma.auditLog.findMany({
      where: { action: AuditAction.ServiceClientKeyRevoked },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ keyPrefix: client.prefix });

    // A key reached through a client it is not of.
    const crossed = await call("DELETE", `${BASE}/${client.id}/keys/${other.keyId}`, admin.fresh);
    expect(expectError(crossed, 404, "NOT_FOUND").key).toBe("service_client.key_not_found");
    expect(
      (await prisma.serviceClientKey.findUniqueOrThrow({ where: { id: other.keyId } })).revokedAt,
    ).toBeNull();
  });
});

describe("the surface says what it is", () => {
  it("the document has the `serviceKey` scheme, and every service operation is tagged, secured by it alone and names its scope", () => {
    const spec = app.swagger() as unknown as {
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };

    expect(spec.components.securitySchemes.serviceKey).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    const service = Object.entries(spec.paths).filter(([path]) => path.startsWith("/service/"));
    expect(service.map(([path]) => path).sort()).toEqual([
      "/service/probe/whoami",
      "/service/probe/writes",
    ]);
    expect(spec.paths["/service/probe/whoami"]!.get).toMatchObject({
      tags: ["service", "service-probe"],
      security: [{ serviceKey: [] }],
      "x-client-scope": probeRead.key,
      "x-rate-limit-tier": "service",
    });
    expect(spec.paths["/service/probe/writes"]!.post).toMatchObject({
      security: [{ serviceKey: [] }],
      "x-client-scope": probeWrite.key,
    });
    // And the tag selects exactly them: a partner's client is cut from these alone.
    const tagged = Object.entries(spec.paths).flatMap(([path, operations]) =>
      Object.values(operations)
        .filter((operation) => (operation.tags as string[] | undefined)?.includes("service"))
        .map(() => path),
    );
    expect(tagged.sort()).toEqual(["/service/probe/whoami", "/service/probe/writes"]);
  });
});
