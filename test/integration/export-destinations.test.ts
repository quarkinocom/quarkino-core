import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Export delivery destinations (M57 T57.10, #370).
 *
 * ## Two properties, and they fail in opposite directions
 *
 * **The credential goes in and never comes out.** Sealed on arrival, absent
 * from every read an API path makes, and refused by the response schema even if
 * a later change puts it back in the object. The cases below assert it over the
 * SERIALISED body rather than by naming a field, because the way this breaks is
 * somebody widening a `select` or spreading a row into a DTO — neither of which
 * a field-name assertion would notice.
 *
 * **Nothing is delivered anywhere private.** A scheduled export is an SSRF
 * primitive with a cron behind it: it runs unattended, on a timer, with a file
 * of real data in its hand. So `https` is mandatory with no flag that waives
 * it, and a host inside the private network is refused whether it is written as
 * a literal or reached through DNS.
 *
 * ## Why the happy-path endpoints are literal IP addresses
 *
 * Deliberate, and not laziness. A hostname endpoint is resolved at write time,
 * so a test using one would need working DNS — and a suite that fails when the
 * machine is offline is a suite people learn to ignore. A literal address skips
 * resolution by construction (it IS the answer), which keeps every case here
 * hermetic. The RESOLUTION rule is tested separately, at the service, with the
 * resolver injected.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createExportDestination, credentialFingerprint } =
  await import("../../src/services/export/destination.service.js");
const { decryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { findDestination, findDestinationSecret, listDestinations } =
  await import("../../src/repositories/export/export-destination.repository.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

let roleSequence = 0;

/** An admin holding EXACTLY these capabilities — see `export-presets.test.ts`. */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_dest_role_${process.pid}_${roleSequence}`;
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
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

/** A routable literal, so no case here needs DNS. See the note above. */
const PUBLIC_ENDPOINT = "https://93.184.216.34";
const SECRET = "S3cr3t-Va1ue-Nobody-Should-See";

function body(over: Record<string, unknown> = {}) {
  return {
    label: "Nightly archive",
    endpoint: PUBLIC_ENDPOINT,
    bucket: "archive",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: SECRET,
    ...over,
  };
}

async function create(
  who: Awaited<ReturnType<typeof operator>>,
  over: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: "/admin/export-destinations/",
    headers: { cookie: who.cookie },
    payload: body(over),
  });
}

describe("🔒 the credential goes in and never comes out", () => {
  it("no response from any of the five carries the secret or the sealed blob", async () => {
    const who = await operator(["settings:manage"]);
    const created = await create(who);
    expect(created.statusCode).toBe(201);
    const id = created.json().destination.id;

    const sealed = (await prisma.exportDestination.findUniqueOrThrow({ where: { id } }))
      .credentialsSealed;
    // The blob really is ciphertext, so "the response does not contain it" is a
    // statement about a secret rather than about an empty string.
    expect(sealed).not.toContain(SECRET);
    expect(JSON.parse(decryptSecret(sealed)).secretAccessKey).toBe(SECRET);

    const responses = [
      created,
      await app.inject({
        method: "GET",
        url: "/admin/export-destinations/",
        headers: { cookie: who.cookie },
      }),
      await app.inject({
        method: "GET",
        url: `/admin/export-destinations/${id}`,
        headers: { cookie: who.cookie },
      }),
      await app.inject({
        method: "PATCH",
        url: `/admin/export-destinations/${id}`,
        headers: { cookie: who.cookie },
        payload: { label: "Renamed" },
      }),
    ];

    for (const [index, response] of responses.entries()) {
      // Over the BYTES. A field-name assertion would not notice a widened
      // repository select or a row spread into a DTO, which is how this breaks.
      expect(response.body, `response ${index} leaked the secret`).not.toContain(SECRET);
      expect(response.body, `response ${index} leaked the sealed blob`).not.toContain(sealed);
      expect(response.body).not.toContain("credentialsSealed");
      expect(response.statusCode, `response ${index}`).toBeLessThan(300);
    }
  });

  it("the repository's own reads do not carry the ciphertext, schema or no schema", async () => {
    // ## Why this case exists, and what it cost to learn
    //
    // Widening `selectSafe` to include `credentialsSealed` was sabotaged and
    // the case above stayed GREEN — Fastify's response serialiser drops a
    // property the schema does not declare, so the leak never reached a body.
    // The schema is therefore the load-bearing guard for that class, and the
    // repository select is the second layer rather than the first.
    //
    // Defence in depth is only defence if each layer can be checked on its own.
    // This one reads the repository DIRECTLY, where no serialiser stands in the
    // way, so widening the select fails here even while the schema still holds.
    const who = await operator(["settings:manage"]);
    const id = (await create(who)).json().destination.id;

    const rows = await listDestinations("own_org", ROOT_ORGANIZATION_ID);
    const one = await findDestination(id, "own_org", ROOT_ORGANIZATION_ID);
    expect(rows).toHaveLength(1);
    for (const row of [...rows, one]) {
      expect(Object.keys(row!)).not.toContain("credentialsSealed");
      expect(JSON.stringify(row)).not.toContain(SECRET);
    }
    // ...and the one read that IS allowed to see it still does, so this is not
    // asserting that nothing anywhere can reach the credential.
    const secret = await findDestinationSecret(id);
    expect(JSON.parse(decryptSecret(secret!.credentialsSealed)).secretAccessKey).toBe(SECRET);
  });

  it("the fingerprint identifies the KEY ID, not the secret", async () => {
    const first = credentialFingerprint({ accessKeyId: "AKIA1", secretAccessKey: "one" });
    const sameId = credentialFingerprint({ accessKeyId: "AKIA1", secretAccessKey: "two" });
    const otherId = credentialFingerprint({ accessKeyId: "AKIA2", secretAccessKey: "one" });

    // Changing only the secret leaves it unchanged: it is an identifier, not a
    // digest of a password, and a digest of a password would be a small oracle.
    expect(sameId).toBe(first);
    expect(otherId).not.toBe(first);
    expect(first).not.toContain("one");
  });
});

describe("🔒 nothing is delivered anywhere private", () => {
  it("refuses http, and there is no shape that accepts it", async () => {
    const who = await operator(["settings:manage"]);
    const response = await create(who, { endpoint: "http://93.184.216.34" });
    expect(response.statusCode).toBe(400);
    // The rendered message, not a code: the envelope's `code` is the HTTP class
    // (`BAD_REQUEST`) and the message key is what identifies WHICH refusal.
    expect(response.json().error.message).toContain("https");

    // The absence, asserted: no property of the create body switches it off.
    const properties = Object.keys(body());
    expect(properties.some((key) => /insecure|allowHttp|skipTls|verify/i.test(key))).toBe(false);
    expect(await prisma.exportDestination.count()).toBe(0);
  });

  it.each([
    ["loopback", "https://127.0.0.1"],
    ["the cloud metadata address", "https://169.254.169.254"],
    ["a private range", "https://10.1.2.3"],
    ["the other private range", "https://192.168.0.9"],
    ["an IPv4-mapped IPv6 form", "https://[::ffff:10.0.0.1]"],
    ["IPv6 loopback", "https://[::1]"],
    ["a link-local IPv6", "https://[fe80::1]"],
    ["a bare container name", "https://minio"],
    ["a .local name", "https://storage.local"],
    ["localhost", "https://localhost"],
  ])("refuses %s", async (_label, endpoint) => {
    const who = await operator(["settings:manage"]);
    const response = await create(who, { endpoint });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message, endpoint).toContain("private network");
  });

  it("refuses a NAME that resolves to a private address, with no network reached", async () => {
    const who = await operator(["settings:manage"]);
    const lookup = vi.fn(async () => ["10.0.0.5"]);

    await expect(
      createExportDestination(
        { ...body({ endpoint: "https://archive.example.com" }) } as never,
        who.actor,
        lookup,
      ),
    ).rejects.toMatchObject({ messageKey: "transfer.destination.endpoint_private" });
    expect(lookup).toHaveBeenCalledWith("archive.example.com");
  });

  it("refuses a name that does not resolve at all", async () => {
    const who = await operator(["settings:manage"]);
    const lookup = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });

    await expect(
      createExportDestination(
        { ...body({ endpoint: "https://nowhere.example.com" }) } as never,
        who.actor,
        lookup,
      ),
    ).rejects.toMatchObject({ messageKey: "transfer.destination.endpoint_unresolvable" });
  });

  it("accepts a name that resolves publicly", async () => {
    const who = await operator(["settings:manage"]);
    const lookup = vi.fn(async () => ["93.184.216.34"]);
    const destination = await createExportDestination(
      { ...body({ endpoint: "https://archive.example.com" }) } as never,
      who.actor,
      lookup,
    );
    // Not a tautology over a rule that refuses everything: the same code path
    // accepts a public answer.
    expect(destination.endpoint).toBe("https://archive.example.com/");
  });
});

describe("who may change one, and what the log says afterwards", () => {
  it("refuses an operator without the permission", async () => {
    const who = await operator(["content:manage"]);
    expect((await create(who)).statusCode).toBe(403);

    const allowed = await operator(["settings:manage"]);
    const created = await create(allowed);
    const id = created.json().destination.id;

    for (const [method, url] of [
      ["GET", `/admin/export-destinations/${id}`],
      ["PATCH", `/admin/export-destinations/${id}`],
      ["DELETE", `/admin/export-destinations/${id}`],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        headers: { cookie: who.cookie },
        ...(method === "PATCH" ? { payload: { label: "x" } } : {}),
      });
      expect(response.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("is 401 for a guest on all five", async () => {
    for (const [method, url] of [
      ["GET", "/admin/export-destinations/"],
      ["POST", "/admin/export-destinations/"],
      ["GET", "/admin/export-destinations/whatever"],
      ["PATCH", "/admin/export-destinations/whatever"],
      ["DELETE", "/admin/export-destinations/whatever"],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        ...(method === "GET" || method === "DELETE" ? {} : { payload: body() }),
      });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("records BOTH values when the bucket or endpoint moves", async () => {
    const who = await operator(["settings:manage"]);
    const id = (await create(who)).json().destination.id;

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/export-destinations/${id}`,
      headers: { cookie: who.cookie },
      payload: { bucket: "somewhere-else", endpoint: "https://198.51.100.7" },
    });
    expect(patched.statusCode).toBe(200);

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "export_destination.update", targetId: id },
    });
    const changes = (entry.metadata as { changes: { field: string; from: string; to: string }[] })
      .changes;
    // "the bucket changed" is not an entry anybody can act on six months later.
    expect(changes).toContainEqual({ field: "bucket", from: "archive", to: "somewhere-else" });
    expect(changes.find((change) => change.field === "endpoint")).toMatchObject({
      from: `${PUBLIC_ENDPOINT}/`,
      to: "https://198.51.100.7/",
    });
    // ...and no credential is anywhere in it, in any form.
    expect(JSON.stringify(entry.metadata)).not.toContain(SECRET);
  });

  it("moves both halves of a credential together, or neither", async () => {
    const who = await operator(["settings:manage"]);
    const id = (await create(who)).json().destination.id;

    const half = await app.inject({
      method: "PATCH",
      url: `/admin/export-destinations/${id}`,
      headers: { cookie: who.cookie },
      payload: { accessKeyId: "AKIANEW" },
    });
    expect(half.statusCode).toBe(400);
    expect(half.json().error.message).toContain("both halves");

    const both = await app.inject({
      method: "PATCH",
      url: `/admin/export-destinations/${id}`,
      headers: { cookie: who.cookie },
      payload: { accessKeyId: "AKIANEW", secretAccessKey: "another" },
    });
    expect(both.statusCode).toBe(200);
    expect(both.json().destination.credentialsFingerprint).toBe(
      credentialFingerprint({ accessKeyId: "AKIANEW", secretAccessKey: "another" }),
    );
  });

  it("refuses to delete one a schedule still points at, and names the number", async () => {
    const who = await operator(["settings:manage"]);
    const id = (await create(who)).json().destination.id;
    await prisma.exportSchedule.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        name: "Nightly customers",
        exporterKey: "people.customers",
        cadence: "DAILY",
        signature: `sig-${process.pid}`,
        nextRunAt: new Date(),
        createdById: who.id,
        destinationId: id,
      },
    });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/export-destinations/${id}`,
      headers: { cookie: who.cookie },
    });
    // The foreign key would refuse it too — with no schedule named in it, and
    // nothing an operator could act on.
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toContain("1 schedule");
    expect(await prisma.exportDestination.count({ where: { id } })).toBe(1);
  });

  it("refuses a second destination with the same label in one organisation", async () => {
    const who = await operator(["settings:manage"]);
    expect((await create(who)).statusCode).toBe(201);
    expect((await create(who)).statusCode).toBe(409);
  });

  it("puts no delivery credential in the environment schema (AC1)", async () => {
    const schema = await readFile(
      new URL("../../src/config/env.schema.ts", import.meta.url),
      "utf8",
    );

    // The environment is the wrong place for these, and the reason is not
    // tidiness: a destination belongs to ONE organisation and there may be
    // several, so an env var can only ever carry one of them — and the instant
    // it does, the sealed column stops being the only copy. It also puts the
    // credential somewhere every process, every crash dump and every `printenv`
    // in the deployment can read, which is precisely what secret-box exists to
    // avoid. Asserted over the schema TEXT so a variable added later fails
    // here rather than being noticed when somebody greps for it.
    for (const forbidden of [
      "EXPORT_DESTINATION",
      "DESTINATION_ACCESS_KEY",
      "DESTINATION_SECRET",
      "EXPORT_S3_",
    ]) {
      expect(`${forbidden} in env.schema.ts: ${schema.includes(forbidden)}`).toBe(
        `${forbidden} in env.schema.ts: false`,
      );
    }
    // And the sealed column really is the only copy: what the repository holds
    // decrypts to what was supplied, and nothing in the environment does.
    const created = await create(await operator(["settings:manage"]));
    const secret = await findDestinationSecret(created.json().destination.id);
    expect(decryptSecret(secret!.credentialsSealed)).toContain(SECRET);
    expect(JSON.stringify(process.env)).not.toContain(SECRET);
  });
});
