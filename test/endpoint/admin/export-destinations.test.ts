import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LightMyRequestResponse } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/**
 * The resolver the ROUTE reaches, not one handed in by a test.
 *
 * `assertDeliverableEndpoint(raw, lookup)` takes an injectable lookup and the
 * controller passes none, so through HTTP the real `node:dns/promises` runs.
 * Mocking the module is the only seam that exists from out here — and it is the
 * point of S7 below, not a convenience: every DNS scenario in the suite today
 * calls the service directly with its own resolver, which proves the RULE and
 * says nothing about whether the route ever reaches it.
 *
 * `node:dns/promises` has exactly one importer in `src/`
 * (`services/export/destinations/endpoint.ts`), so mocking it here cannot
 * disturb anything else the app does. `lib/http/safe-fetch.ts` imports the
 * callback `node:dns`, which is a different module and is untouched.
 */
const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => dns);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { decryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { credentialFingerprint } =
  await import("../../../src/services/export/destination.service.js");
const { createExportDestinationBodySchema, updateExportDestinationBodySchema } =
  await import("../../../src/models/export/export.schemas.js");

/**
 * Export delivery destinations over HTTP — T30.156.
 *
 * ## What this file adds, and what it deliberately leaves where it is
 *
 * `test/integration/export-destinations.test.ts` owns the RULES: the sealing,
 * the fingerprint's derivation, the repository's own reads, and the three DNS
 * outcomes with a resolver handed to the service. It is good and this file does
 * not restate it.
 *
 * What it cannot own is the ROUTE. Three of its strongest cases call
 * `createExportDestination(body, actor, lookup)` directly, which is the one
 * shape a request can never take — and the controller passes no resolver at
 * all. So "a name that resolves privately is refused" was proven of a function
 * and never of an endpoint. `S7` closes that.
 *
 * The second gap is narrower and sharper. Every egress case in that file is a
 * **create**. The route description says the refusals are absolute and that
 * there is no request shape which accepts one — and `PATCH` is a request shape.
 * Nothing asserted it until `S12`.
 *
 * ## Which layer guards the credential here, since it decides the assertion
 *
 * `exportDestinationSchema` declares nine properties and
 * `additionalProperties: false`, so on THIS surface the response schema is the
 * guard: a mapper that spread the row would have the credential stripped on the
 * way out, and a leak assertion over the body would stay green. The integration
 * file found that the expensive way and reads the repository directly as its
 * second layer.
 *
 * From out here the useful addition is a different one. A plaintext search
 * cannot fail against a secret-boxed column, and a search for the exact stored
 * blob misses a credential that was RE-SEALED on the way out — different
 * ciphertext, same secret. So `S2` asserts four independent things, of which
 * two are shape rather than value: the envelope `v\d+:` anywhere in the body,
 * and the absence of any credential-shaped KEY at any depth.
 */

/** A routable literal, so a case that is not about DNS never reaches it. */
const PUBLIC_ENDPOINT = "https://93.184.216.34";
const SECRET = "S3cr3t-Va1ue-Nobody-Should-See";
const KEY_ID = "AKIAEXAMPLE";
const BASE = "/admin/export-destinations";

/** Every key at every depth, so an absence claim is about the shape. */
function keysDeep(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found);
    return found;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      found.add(key);
      keysDeep(child, found);
    }
  }
  return found;
}

describe("export delivery destinations", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // Public by default, so a scenario that is not about resolution does not
    // have to say so. The cases that ARE about it set their own answer.
    dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  /** An admin holding EXACTLY these capabilities, in the organisation given. */
  async function operator(
    capabilities: Capability[],
    organizationId: string = ROOT_ORGANIZATION_ID,
  ) {
    const key = `t30156-${uid()}`;
    const role = await prisma.role.create({
      data: {
        key,
        name: key,
        level: 50,
        sortOrder: 500,
        capabilities: { create: capabilities.map((capability) => ({ capability })) },
      },
    });
    const user = await prisma.user.create({
      data: {
        email: `${key}@actors.test`,
        role: "ADMIN",
        emailVerifiedAt: new Date(),
        roleAssignments: { create: { roleId: role.id } },
        ...(organizationId === ROOT_ORGANIZATION_ID
          ? {}
          : {
              memberships: {
                create: { organizationId, status: "ACTIVE" as const, roleId: role.id },
              },
            }),
      },
    });
    await invalidateUser(user.id);
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  /** The capability that carries `export_destinations` — see the note in S16. */
  const MANAGER: Capability[] = ["settings:manage"];

  function payload(over: Record<string, unknown> = {}) {
    return {
      label: `Nightly archive ${uid()}`,
      endpoint: PUBLIC_ENDPOINT,
      bucket: "archive",
      accessKeyId: KEY_ID,
      secretAccessKey: SECRET,
      ...over,
    };
  }

  const post = (cookie: string, over: Record<string, unknown> = {}, headers = {}) =>
    app.inject({
      method: "POST",
      url: `${BASE}/`,
      headers: { cookie, ...headers },
      payload: payload(over),
    });

  const patch = (cookie: string, id: string, body: Record<string, unknown>, headers = {}) =>
    app.inject({
      method: "PATCH",
      url: `${BASE}/${id}`,
      headers: { cookie, ...headers },
      payload: body,
    });

  const getOne = (cookie: string, id: string, headers = {}) =>
    app.inject({ method: "GET", url: `${BASE}/${id}`, headers: { cookie, ...headers } });

  const list = (cookie: string, headers = {}) =>
    app.inject({ method: "GET", url: `${BASE}/`, headers: { cookie, ...headers } });

  const remove = (cookie: string, id: string, headers = {}) =>
    app.inject({ method: "DELETE", url: `${BASE}/${id}`, headers: { cookie, ...headers } });

  const json = <T>(res: LightMyRequestResponse): T => JSON.parse(res.body) as T;

  interface Destination {
    id: string;
    kind: string;
    label: string;
    endpoint: string;
    region: string;
    bucket: string;
    pathPrefix: string;
    credentialsFingerprint: string;
    createdAt: string;
    updatedAt: string;
  }

  /**
   * Everything a response must not carry about a credential, checked four ways.
   *
   * Two of the four are about VALUES and two about SHAPE, and the shape pair is
   * what survives a change the value pair would sleep through: a re-sealed
   * credential is different ciphertext, and a renamed field is a different
   * name. `v\d+:` rather than `v1:` for the same reason — pinning the current
   * version number would go inert the day it becomes `v2`, silently, in exactly
   * the way a plaintext search is already inert.
   */
  function expectNoCredential(res: LightMyRequestResponse, sealed: string, where: string) {
    expect(res.body, `${where}: the secret`).not.toContain(SECRET);
    expect(res.body, `${where}: the stored blob`).not.toContain(sealed);
    expect(res.body, `${where}: a secret-box envelope`).not.toMatch(/v\d+:[A-Za-z0-9_-]{10,}/);
    const keys = [...keysDeep(json(res))];
    const offending = keys.filter(
      (key) => /secret|sealed|credential/i.test(key) && key !== "credentialsFingerprint",
    );
    expect(offending, `${where}: credential-shaped keys`).toEqual([]);
  }

  async function sealedOf(id: string): Promise<string> {
    const row = await prisma.exportDestination.findUniqueOrThrow({ where: { id } });
    return row.credentialsSealed;
  }

  describe("POST /admin/export-destinations/ — sealing a credential, and refusing an egress", () => {
    it("S1 — stores the pair sealed, and answers with a fingerprint instead", async () => {
      const who = await operator(MANAGER);

      const minimal = await post(who.cookie);
      expect(minimal.statusCode).toBe(201);
      const first = json<{ destination: Destination }>(minimal).destination;
      // Two different inputs, not one golden case: the optional half takes a
      // different branch in the service's defaulting.
      const full = await post(who.cookie, {
        region: "eu-central-1",
        pathPrefix: "exports/nightly",
        accessKeyId: "AKIASECOND",
      });
      expect(full.statusCode).toBe(201);
      const second = json<{ destination: Destination }>(full).destination;

      expect({ region: first.region, pathPrefix: first.pathPrefix }).toEqual({
        region: "auto",
        pathPrefix: "",
      });
      expect({ region: second.region, pathPrefix: second.pathPrefix }).toEqual({
        region: "eu-central-1",
        pathPrefix: "exports/nightly",
      });

      // The round trip, in the only place the credential exists: the sealed
      // column, which must decrypt back to exactly what was sent.
      const row = await prisma.exportDestination.findUniqueOrThrow({ where: { id: first.id } });
      expect(JSON.parse(decryptSecret(row.credentialsSealed))).toEqual({
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
      });
      expect(row.endpoint).toBe(`${PUBLIC_ENDPOINT}/`);
      expect(row.organizationId).toBe(ROOT_ORGANIZATION_ID);
      expect(row.createdById).toBe(who.id);
    });

    it("S2 — 🔴 no response carries the credential, in value or in shape", async () => {
      const who = await operator(MANAGER);
      const created = await post(who.cookie);
      const id = json<{ destination: Destination }>(created).destination.id;
      const sealed = await sealedOf(id);

      // The blob really is ciphertext, so every assertion below is about a
      // secret rather than about an empty string.
      expect(sealed).not.toContain(SECRET);
      expect(sealed).toMatch(/^v\d+:/);

      const responses: [string, LightMyRequestResponse][] = [
        ["create", created],
        ["list", await list(who.cookie)],
        ["read", await getOne(who.cookie, id)],
        ["patch", await patch(who.cookie, id, { label: `Renamed ${uid()}` })],
      ];
      for (const [where, res] of responses) {
        expect(res.statusCode, where).toBeLessThan(300);
        expectNoCredential(res, sealed, where);
      }

      // And the fingerprint that IS returned is the one the service would
      // compute — so this is not "the response carries nothing useful".
      const read = json<{ destination: Destination }>(responses[2]![1]).destination;
      expect(read.credentialsFingerprint).toBe(
        credentialFingerprint({ accessKeyId: KEY_ID, secretAccessKey: SECRET }),
      );
    });

    it("S3 — the fingerprint follows the KEY ID and not the secret, end to end", async () => {
      const who = await operator(MANAGER);
      const sameId = await Promise.all([
        post(who.cookie, { accessKeyId: "AKIASHARED", secretAccessKey: "one" }),
        post(who.cookie, { accessKeyId: "AKIASHARED", secretAccessKey: "two" }),
      ]);
      const otherId = await post(who.cookie, {
        accessKeyId: "AKIAOTHER",
        secretAccessKey: "one",
      });

      const prints = sameId.map((r) => json<{ destination: Destination }>(r).destination);
      // Two destinations sharing a key id share a fingerprint even though their
      // secrets differ, which is AC 2 stated from the outside: it identifies
      // the key, and a digest of the password would be a small oracle.
      expect(prints[0]!.credentialsFingerprint).toBe(prints[1]!.credentialsFingerprint);
      expect(
        json<{ destination: Destination }>(otherId).destination.credentialsFingerprint,
      ).not.toBe(prints[0]!.credentialsFingerprint);
      expect(prints[0]!.credentialsFingerprint).not.toContain("one");
    });

    it("S4 — the body is validated field by field, and `details.fields` names it", async () => {
      const who = await operator(MANAGER);
      for (const [field, over] of [
        ["label", { label: "" }],
        ["bucket", { bucket: "" }],
        ["accessKeyId", { accessKeyId: "" }],
        ["secretAccessKey", { secretAccessKey: "" }],
        ["endpoint", { endpoint: "short" }],
        ["label", { label: "x".repeat(121) }],
      ] as const) {
        expectValidationError(await post(who.cookie, over), field);
      }
      expectValidationError(await post(who.cookie, { nonsense: 1 }), "nonsense");

      const missing = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers: { cookie: who.cookie },
        payload: { label: "Only a label" },
      });
      expectValidationError(missing);
      expect(await prisma.exportDestination.count()).toBe(0);
    });

    it("S5 — a duplicate label in one organisation is a 409; the same label elsewhere is fine", async () => {
      const who = await operator(MANAGER);
      const label = `Nightly ${uid()}`;
      expect((await post(who.cookie, { label })).statusCode).toBe(201);
      const again = await post(who.cookie, { label });
      expectError(again, 409, "CONFLICT");
      expect(json<{ error: { message: string } }>(again).error.message).toContain(label);

      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(MANAGER, other.id);
      const elsewhere = await post(theirs.cookie, { label }, { "x-organization": other.key });
      expect(elsewhere.statusCode).toBe(201);
      expect(await prisma.exportDestination.count({ where: { label } })).toBe(2);
    });

    it("S6 — 🔴 plaintext transport is refused, and NO property of either body switches it off", async () => {
      const who = await operator(MANAGER);
      const refused = await post(who.cookie, { endpoint: "http://93.184.216.34" });
      expectError(refused, 400, "BAD_REQUEST");
      // The rendered message, not the code: the envelope's code is the HTTP
      // class and the message is what says WHICH refusal this is.
      expect(json<{ error: { message: string } }>(refused).error.message).toContain("https");

      // AC 3 asks for the absence rather than the default, and over BOTH write
      // schemas — a waiver added to the PATCH body alone would satisfy a check
      // that only read the create body.
      const waiver = /insecure|allow.?http|skip.?tls|verify|plaintext/i;
      for (const [name, schema] of [
        ["create", createExportDestinationBodySchema],
        ["update", updateExportDestinationBodySchema],
      ] as const) {
        const keys = Object.keys(schema.properties);
        expect(
          keys.filter((key) => waiver.test(key)),
          `${name} body`,
        ).toEqual([]);
      }
      expect(await prisma.exportDestination.count()).toBe(0);
    });

    it.each([
      ["loopback", "https://127.0.0.1"],
      ["the cloud metadata address", "https://169.254.169.254"],
      ["a private range", "https://10.1.2.3"],
      ["the other private range", "https://192.168.0.9"],
      ["carrier-grade NAT", "https://100.64.0.1"],
      ["an IPv4-mapped IPv6 form", "https://[::ffff:10.0.0.1]"],
      ["IPv6 loopback", "https://[::1]"],
      ["a unique-local IPv6", "https://[fc00::1]"],
      ["a link-local IPv6", "https://[fe80::1]"],
      ["a bare container name", "https://minio"],
      ["a .local name", "https://storage.local"],
      ["an .internal name", "https://bucket.internal"],
      ["localhost", "https://localhost"],
    ])("S7 — refuses %s through the route", async (_label, endpoint) => {
      const who = await operator(MANAGER);
      const refused = await post(who.cookie, { endpoint });
      expectError(refused, 400, "BAD_REQUEST");
      expect(json<{ error: { message: string } }>(refused).error.message, endpoint).toContain(
        "private network",
      );
      // A literal needs no resolution — it IS the answer. If one of these ever
      // reaches DNS, the guard has been reordered.
      expect(dns.lookup, endpoint).not.toHaveBeenCalled();
      expect(await prisma.exportDestination.count()).toBe(0);
    });

    it("S8 — 🔴 the ROUTE reaches the resolver, and all three outcomes are its own", async () => {
      const who = await operator(MANAGER);

      // The suite's three DNS cases call the service with a resolver handed in.
      // That proves the rule and says nothing about whether the controller ever
      // gets there — it passes no resolver, so through HTTP the real one runs.
      dns.lookup.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);
      const privateName = await post(who.cookie, { endpoint: "https://archive.example.com" });
      expectError(privateName, 400, "BAD_REQUEST");
      expect(json<{ error: { message: string } }>(privateName).error.message).toContain(
        "private network",
      );
      expect(dns.lookup).toHaveBeenCalledWith("archive.example.com", { all: true });

      dns.lookup.mockRejectedValueOnce(new Error("ENOTFOUND"));
      const nowhere = await post(who.cookie, { endpoint: "https://nowhere.example.com" });
      expectError(nowhere, 400, "BAD_REQUEST");
      // A name that cannot be resolved cannot be delivered to either, and
      // saying so now beats a FAILED run at two in the morning.
      expect(json<{ error: { message: string } }>(nowhere).error.message).toMatch(/resolve/i);

      // An empty answer is not the same call as a throw, and the guard treats
      // it as private rather than as success.
      dns.lookup.mockResolvedValueOnce([]);
      const empty = await post(who.cookie, { endpoint: "https://empty.example.com" });
      expectError(empty, 400, "BAD_REQUEST");

      // The positive half. Without it every assertion above is equally
      // consistent with "a hostname endpoint is never accepted".
      dns.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
      const accepted = await post(who.cookie, { endpoint: "https://archive.example.com" });
      expect(accepted.statusCode).toBe(201);
      expect(json<{ destination: Destination }>(accepted).destination.endpoint).toBe(
        "https://archive.example.com/",
      );
      expect(await prisma.exportDestination.count()).toBe(1);
    });
  });

  describe("GET /admin/export-destinations/ — what this organisation delivers to", () => {
    it("S9 — the empty set, then two rows, and never a credential in either", async () => {
      const who = await operator(MANAGER);
      const empty = await list(who.cookie);
      expect(empty.statusCode).toBe(200);
      expect(json<{ destinations: Destination[] }>(empty).destinations).toEqual([]);

      const first = json<{ destination: Destination }>(await post(who.cookie)).destination;
      await post(who.cookie, { accessKeyId: "AKIASECOND" });
      const sealed = await sealedOf(first.id);

      const both = await list(who.cookie);
      const rows = json<{ destinations: Destination[] }>(both).destinations;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual([
          "bucket",
          "createdAt",
          "credentialsFingerprint",
          "endpoint",
          "id",
          "kind",
          "label",
          "pathPrefix",
          "region",
          "updatedAt",
        ]);
      }
      expectNoCredential(both, sealed, "list");
    });

    it("S10 — another organisation's destinations are not in this one's list", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(MANAGER, other.id);
      const mine = await operator(MANAGER);

      const label = `Theirs ${uid()}`;
      expect(
        (await post(theirs.cookie, { label }, { "x-organization": other.key })).statusCode,
      ).toBe(201);

      const rows = json<{ destinations: Destination[] }>(await list(mine.cookie)).destinations;
      expect(rows).toEqual([]);
      // Non-vacuity: the row exists, it is simply somebody else's.
      expect(await prisma.exportDestination.count({ where: { label } })).toBe(1);
    });
  });

  describe("GET /admin/export-destinations/{id} — one destination", () => {
    it("S11 — reads one back, and answers a foreign id exactly as a made-up one", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(MANAGER, other.id);
      const foreign = json<{ destination: Destination }>(
        await post(theirs.cookie, {}, { "x-organization": other.key }),
      ).destination;

      const mine = await operator(MANAGER);
      const own = json<{ destination: Destination }>(await post(mine.cookie)).destination;

      const found = await getOne(mine.cookie, own.id);
      expect(found.statusCode).toBe(200);
      expect(json<{ destination: Destination }>(found).destination.id).toBe(own.id);

      // 🔒 AC 7's second half. A 403 on the foreign id would confirm it exists,
      // which is the whole disclosure — so the two answers are compared as
      // bodies rather than as status codes.
      const crossOrg = await getOne(mine.cookie, foreign.id);
      const invented = await getOne(mine.cookie, `nope-${uid()}`);
      expectError(crossOrg, 404, "NOT_FOUND");
      expectError(invented, 404, "NOT_FOUND");
      expect(crossOrg.body).toBe(invented.body);
    });
  });

  describe("PATCH /admin/export-destinations/{id} — the edit that redirects a standing disclosure", () => {
    async function existing(cookie: string) {
      return json<{ destination: Destination }>(await post(cookie)).destination;
    }

    it("S12 — 🔴 every egress refusal applies to the EDIT, not only to the create", async () => {
      const who = await operator(MANAGER);
      const row = await existing(who.cookie);
      const before = await prisma.exportDestination.findUniqueOrThrow({ where: { id: row.id } });

      // The route says the refusals are absolute and that no request shape
      // accepts one. A PATCH is a request shape, and until this scenario every
      // egress case in the suite was a create.
      for (const [why, endpoint] of [
        ["plaintext", "http://93.184.216.34"],
        ["a private literal", "https://10.1.2.3"],
        ["the metadata address", "https://169.254.169.254"],
        ["an IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]"],
        ["a bare name", "https://minio"],
      ] as const) {
        const refused = await patch(who.cookie, row.id, { endpoint });
        expectError(refused, 400, "BAD_REQUEST");
        expect(refused.statusCode, why).toBe(400);
      }

      dns.lookup.mockResolvedValueOnce([{ address: "192.168.5.5", family: 4 }]);
      expectError(
        await patch(who.cookie, row.id, { endpoint: "https://archive.example.com" }),
        400,
        "BAD_REQUEST",
      );

      // Nothing moved. A refusal that still wrote the row would be the worst of
      // both: the operator is told no and the nightly file goes elsewhere.
      const after = await prisma.exportDestination.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.endpoint).toBe(before.endpoint);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    });

    it("S13 — a credential moves as a pair or the edit is refused, and a half writes nothing", async () => {
      const who = await operator(MANAGER);
      const row = await existing(who.cookie);
      const before = await prisma.exportDestination.findUniqueOrThrow({ where: { id: row.id } });

      for (const half of [{ accessKeyId: "AKIANEW" }, { secretAccessKey: "brand-new-secret" }]) {
        const refused = await patch(who.cookie, row.id, half);
        expectError(refused, 400, "BAD_REQUEST");
      }

      // A new key id sealed beside last year's secret fails at the first
      // unattended delivery, hours later, with an authentication error nobody
      // can attribute. So the read-back is the assertion, not the status.
      const afterHalf = await prisma.exportDestination.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(afterHalf.credentialsSealed).toBe(before.credentialsSealed);
      expect(afterHalf.credentialsFingerprint).toBe(before.credentialsFingerprint);

      const bothHalves = await patch(who.cookie, row.id, {
        accessKeyId: "AKIANEW",
        secretAccessKey: "brand-new-secret",
      });
      expect(bothHalves.statusCode).toBe(200);
      const afterPair = await prisma.exportDestination.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(JSON.parse(decryptSecret(afterPair.credentialsSealed))).toEqual({
        accessKeyId: "AKIANEW",
        secretAccessKey: "brand-new-secret",
      });
      expect(afterPair.credentialsFingerprint).toBe(
        credentialFingerprint({ accessKeyId: "AKIANEW", secretAccessKey: "brand-new-secret" }),
      );
      expectNoCredential(bothHalves, afterPair.credentialsSealed, "patch with a new pair");
    });

    it("S14 — 🔴 the audit entry names BOTH values, and the credential only as a fingerprint pair", async () => {
      const who = await operator(MANAGER);
      const row = await existing(who.cookie);
      const before = await prisma.exportDestination.findUniqueOrThrow({ where: { id: row.id } });

      const moved = await patch(who.cookie, row.id, {
        endpoint: "https://198.51.100.7",
        bucket: "somewhere-else",
        pathPrefix: "moved/",
        accessKeyId: "AKIAMOVED",
        secretAccessKey: "moved-secret",
      });
      expect(moved.statusCode).toBe(200);

      const [entry] = await prisma.auditLog.findMany({
        where: { action: "export_destination.update", targetId: row.id },
      });
      const changes = (
        entry!.metadata as { changes: { field: string; from: string; to: string }[] }
      ).changes;
      const byField = new Map(changes.map((change) => [change.field, change]));

      // "the bucket changed" is not an entry anybody can act on six months
      // later. Both values, per changed field.
      expect(byField.get("bucket")).toEqual({
        field: "bucket",
        from: before.bucket,
        to: "somewhere-else",
      });
      expect(byField.get("endpoint")).toEqual({
        field: "endpoint",
        from: before.endpoint,
        to: "https://198.51.100.7/",
      });
      expect(byField.get("pathPrefix")?.from).toBe(before.pathPrefix);
      expect(byField.get("pathPrefix")?.to).toBe("moved/");

      // The credential is in the log as a pair of FINGERPRINTS. An audit table
      // is the one most widely readable by anybody who may read any of it, so a
      // secret here would undo the sealing a layer up.
      const credential = byField.get("credentials")!;
      expect(credential.from).toBe(before.credentialsFingerprint);
      expect(credential.to).toBe(
        credentialFingerprint({ accessKeyId: "AKIAMOVED", secretAccessKey: "moved-secret" }),
      );
      const serialised = JSON.stringify(entry!.metadata);
      expect(serialised).not.toContain("moved-secret");
      expect(serialised).not.toContain(SECRET);
      expect(serialised).not.toMatch(/v\d+:[A-Za-z0-9_-]{10,}/);

      // An unchanged field is not a change. A log that recorded every field on
      // every edit would bury the one that mattered.
      const untouched = await patch(who.cookie, row.id, { bucket: "somewhere-else" });
      expect(untouched.statusCode).toBe(200);
      const entries = await prisma.auditLog.findMany({
        where: { action: "export_destination.update", targetId: row.id },
        orderBy: { createdAt: "asc" },
      });
      const second = (entries[1]!.metadata as { changes: { field: string }[] }).changes;
      expect(second).toEqual([]);
    });

    it("S15 — an unknown id, a foreign id and a duplicate label", async () => {
      const who = await operator(MANAGER);
      const row = await existing(who.cookie);
      const taken = `Taken ${uid()}`;
      await post(who.cookie, { label: taken, accessKeyId: "AKIAOTHER" });

      expectError(await patch(who.cookie, `nope-${uid()}`, { label: "x" }), 404, "NOT_FOUND");
      expectError(await patch(who.cookie, row.id, { label: taken }), 409, "CONFLICT");
      // `minProperties: 1` — an empty patch is a 400 rather than a silent 200
      // that touched nothing.
      expectValidationError(await patch(who.cookie, row.id, {}));

      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(MANAGER, other.id);
      const foreign = json<{ destination: Destination }>(
        await post(theirs.cookie, {}, { "x-organization": other.key }),
      ).destination;
      expectError(await patch(who.cookie, foreign.id, { label: "x" }), 404, "NOT_FOUND");
      // Untouched, which is what makes the 404 a refusal rather than a miss.
      expect(
        (await prisma.exportDestination.findUniqueOrThrow({ where: { id: foreign.id } })).label,
      ).toBe(foreign.label);
    });
  });

  describe("DELETE /admin/export-destinations/{id} — removal, and what still points here", () => {
    it("S16 — 🔴 refused while a schedule delivers here, with the number named and the row intact", async () => {
      const who = await operator(MANAGER);
      const row = json<{ destination: Destination }>(await post(who.cookie)).destination;

      for (const name of ["Nightly customers", "Weekly orders"]) {
        await prisma.exportSchedule.create({
          data: {
            organizationId: ROOT_ORGANIZATION_ID,
            name,
            exporterKey: "customers",
            cadence: "DAILY",
            createdById: who.id,
            destinationId: row.id,
            signature: `sig-${uid()}`,
            nextRunAt: new Date(Date.now() + 86_400_000),
          },
        });
      }

      const refused = await remove(who.cookie, row.id);
      expectError(refused, 400, "BAD_REQUEST");
      // The COUNT, not just a refusal: the foreign key would refuse it too, with
      // no schedule named and nothing an operator could act on.
      expect(json<{ error: { message: string } }>(refused).error.message).toContain("2");
      expect(await prisma.exportDestination.count({ where: { id: row.id } })).toBe(1);

      await prisma.exportSchedule.deleteMany({ where: { destinationId: row.id } });
      const removed = await remove(who.cookie, row.id);
      expect(removed.statusCode).toBe(204);
      expect(removed.body).toBe("");
      expect(await prisma.exportDestination.count({ where: { id: row.id } })).toBe(0);
    });

    it("S17 — a foreign id is not found, and is not deleted either", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const theirs = await operator(MANAGER, other.id);
      const foreign = json<{ destination: Destination }>(
        await post(theirs.cookie, {}, { "x-organization": other.key }),
      ).destination;
      const mine = await operator(MANAGER);

      expectError(await remove(mine.cookie, foreign.id), 404, "NOT_FOUND");
      expectError(await remove(mine.cookie, `nope-${uid()}`), 404, "NOT_FOUND");
      expect(await prisma.exportDestination.count({ where: { id: foreign.id } })).toBe(1);
    });
  });

  describe("the five together — the guard matrix", () => {
    /** Every route, as a request that would otherwise succeed. */
    async function everyRoute(cookie: string, id: string) {
      return [
        ["GET /", await list(cookie)],
        ["POST /", await post(cookie)],
        ["GET /{id}", await getOne(cookie, id)],
        ["PATCH /{id}", await patch(cookie, id, { label: `X ${uid()}` })],
        ["DELETE /{id}", await remove(cookie, id)],
      ] as const;
    }

    it("S18 — a guest is 401 on all five, whatever the body", async () => {
      const who = await operator(MANAGER);
      const row = json<{ destination: Destination }>(await post(who.cookie)).destination;

      for (const [where, res] of await everyRoute("", row.id)) {
        expectError(res, 401, "UNAUTHORIZED");
        expect(res.statusCode, where).toBe(401);
      }
      const garbage = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers: { cookie: "access_token=garbage-not-a-token" },
        payload: payload(),
      });
      expectError(garbage, 401, "UNAUTHORIZED");
      expect(await prisma.exportDestination.count()).toBe(1);
    });

    it("S19 — an operator without the grant is 403 on all five, and writes nothing", async () => {
      const manager = await operator(MANAGER);
      const row = json<{ destination: Destination }>(await post(manager.cookie)).destination;
      const outsider = await operator(["content:manage"]);

      for (const [where, res] of await everyRoute(outsider.cookie, row.id)) {
        expectError(res, 403, "FORBIDDEN");
        expect(res.statusCode, where).toBe(403);
      }
      const after = await prisma.exportDestination.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.label).toBe(row.label);
      expect(await prisma.exportDestination.count()).toBe(1);
    });

    it("S20 — 🔴 no actor distinguishes the five actions from one another, and that is the model's limit", async () => {
      // AC 7 asks for an operator without `export_destinations.edit`. There is
      // no such operator. `settings:manage` is the ONLY capability that expands
      // to this resource and it grants the whole CRUD set, so S19 proves the
      // capability is required and cannot prove the ACTION is — no role holds
      // `list` without `edit`.
      //
      // Written down rather than dressed up: a loop over the five actions with
      // a differently-grantless actor would read as thoroughness and assert
      // exactly what S19 already does. The finer claim needs a different
      // instrument — read the route's permission constant — and that belongs
      // with the permission catalogue, not here. See #956.
      const { LEGACY_ALIASES } = await import("../../../src/services/authz/legacy-aliases.js");
      const granting = Object.entries(
        LEGACY_ALIASES as unknown as Record<string, { resources?: readonly string[] }>,
      )
        .filter(([, value]) => value.resources?.includes("export_destinations"))
        .map(([key]) => key);
      expect(granting).toEqual(["settings:manage"]);
    });
  });
});
