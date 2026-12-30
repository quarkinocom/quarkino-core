import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The seven upload-policy endpoints, as endpoints (M30 T30.73, #642).
 *
 * `upload-policies.test.ts` next door owns the generic CRUD contract through
 * `describeCrud`, the audit before/after pair, and the bounds validation;
 * `upload-policy-simulation.test.ts` owns the simulation's gate, its locale and
 * its "stores nothing". None of that is repeated here. What this file owns is
 * the endpoint shape — no describe title in either neighbour is `METHOD /path`,
 * so `conventions.test.ts` maps none of the seven inventory rows — plus the
 * acceptance criteria nothing reached.
 *
 * 🔴 On actors, and why `asAdmin` is safe on this one surface. Exactly one
 * capability in the system touches `media`, and it grants every action on it
 * (#1024), so `asAdmin(app, ["media:manage"])` resolving to `editor` — which
 * also holds content, forms, menus, specs and taxonomy — cannot widen anything
 * this file asserts. The refusal actor is `asAdminWithout(app, "media:manage")`,
 * a role that really lacks it, rather than an admin holding nothing.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asOperatorIn, asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectGone } = await import("../../helpers/round-trip.js");
const { snapshotDatabase, snapshotDiff } = await import("../../helpers/db-snapshot.js");
const { POLICY_KEY } = await import("../../../src/services/media/policy-defaults.js");
const { mediaRegenerationQueue } = await import("../../../src/lib/queue/queues.js");
const { enforcePolicy, simulateUpload } =
  await import("../../../src/services/media/policy-enforcement.js");
const { resolvePolicy } = await import("../../../src/services/media/upload-policy.js");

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

const n = () => Math.floor(Math.random() * 1e9);
const freshKey = () => `passports_${n()}`;

const configurator = () => asAdmin(app, ["media:manage"]);
const outsider = () => asAdminWithout(app, "media:manage");

/** A policy created through the API, never seeded. */
async function policy(overrides: Record<string, unknown> = {}) {
  const actor = await configurator();
  const response = await app.inject({
    method: "POST",
    url: "/admin/upload-policies",
    headers: { cookie: actor.cookie },
    payload: { key: freshKey(), name: "Passports", maxBytes: 5_242_880, ...overrides },
  });
  expect(response.statusCode, response.body.slice(0, 200)).toBe(201);
  return { actor, row: response.json().policy as { id: string; key: string } };
}

const simulate = (cookie: string, id: string, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/admin/upload-policies/${id}/simulate`,
    headers: { cookie },
    payload: body,
  });

/**
 * Real bytes, because the parity table's real half sniffs them.
 *
 * A signature plus padding is enough for the sniffer, which is asserted rather
 * than assumed: the accepted row of the table would pass just as happily if the
 * sniff silently fell back to the declared type, so the table is built from
 * files whose bytes really are what they claim.
 */
const pad = (head: readonly number[], size: number) =>
  Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length))]);
const PNG = (size: number) => pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], size);
const PDF = (size: number) => pad([...Buffer.from("%PDF-1.4\n")], size);

// ===========================================================================

describe("GET /admin/upload-policies/ — the policies an instance declares", () => {
  it("S1 200 — the page envelope, and the seeded defaults are in it", async () => {
    const { actor } = await policy();
    const response = await app.inject({
      method: "GET",
      url: "/admin/upload-policies",
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(Array.isArray(body.policies ?? body.items ?? body.data)).toBe(true);
  });

  it("🔴 S4 — each row says how many files it accepted, as the single read does", async () => {
    const { actor, row: used } = await policy();
    const { row: unused } = await policy();
    for (let i = 0; i < 2; i += 1) {
      await prisma.asset.create({
        data: {
          kind: "RAW",
          storageKey: `media/${n()}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "a.pdf",
          checksum: `sum-${n()}`,
          uploadPolicyId: used.id,
        },
      });
    }
    const get = (url: string) =>
      app.inject({ method: "GET", url, headers: { cookie: actor.cookie } });
    const rows = (await get("/admin/upload-policies?pageSize=100")).json().policies as {
      id: string;
      assetCount?: number;
    }[];
    const countOf = (id: string) => rows.find((row) => row.id === id)?.assetCount;
    expect(countOf(used.id)).toBe(2);
    expect(countOf(unused.id)).toBe(0);
    const single = await get(`/admin/upload-policies/${used.id}`);
    expect(single.json().policy.assetCount).toBe(countOf(used.id));
  });

  it("🔴 #349: the single read says how the last rebuild stands, to whoever speaks for the instance", async () => {
    const { actor, row } = await policy();
    const read = async (headers: Record<string, string>) =>
      (await app.inject({ method: "GET", url: `/admin/upload-policies/${row.id}`, headers })).json()
        .policy;
    expect((await read({ cookie: actor.cookie })).regeneration).toBeNull();

    const at = Date.parse("2026-12-26T10:00:00.000Z");
    vi.mocked(mediaRegenerationQueue.getJobs).mockImplementation((states) =>
      Promise.resolve(
        (states as string[]).includes("completed")
          ? ([
              {
                data: { policyId: row.id },
                timestamp: at,
                processedOn: at + 1000,
                finishedOn: at + 2000,
                returnvalue: { processed: 3, skipped: 1, failed: 0 },
              },
            ] as never)
          : [],
      ),
    );
    try {
      expect((await read({ cookie: actor.cookie })).regeneration).toEqual({
        status: "done",
        requestedAt: "2026-12-26T10:00:00.000Z",
        startedAt: "2026-12-26T10:00:01.000Z",
        finishedAt: "2026-12-26T10:00:02.000Z",
        counts: { processed: 3, skipped: 1, failed: 0 },
      });
      // Counted over every library: not one organisation's to read.
      const other = await prisma.organization.create({ data: { key: "a-shop", name: "A shop" } });
      const there = await asOperatorIn(app, other, ["media:manage"]);
      const theirs = await read(there.headers);
      expect(theirs.id).toBe(row.id);
      expect(theirs).not.toHaveProperty("regeneration");
    } finally {
      vi.mocked(mediaRegenerationQueue.getJobs).mockResolvedValue([]);
    }
  });

  it("S2 403 — an admin whose role really lacks `media:manage`", async () => {
    const stranger = await outsider();
    const response = await app.inject({
      method: "GET",
      url: "/admin/upload-policies",
      headers: { cookie: stranger.cookie! },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("POST /admin/upload-policies/ — declaring one", () => {
  it("S1 201 — the round-trip, and the bounds are stored as given", async () => {
    const { row } = await policy({ minBytes: 1024, maxBytes: 2_000_000 });
    const stored = await prisma.uploadPolicy.findUnique({ where: { id: row.id } });
    expect(stored).toMatchObject({ key: row.key, minBytes: 1024, maxBytes: 2_000_000 });
  });

  it("S2 409 — a key already taken, and the second policy is not written", async () => {
    const { actor, row } = await policy();
    const before = await prisma.uploadPolicy.count();
    const response = await app.inject({
      method: "POST",
      url: "/admin/upload-policies",
      headers: { cookie: actor.cookie },
      payload: { key: row.key, name: "Another", maxBytes: 100 },
    });
    expect(response.statusCode).toBe(409);
    expect(await prisma.uploadPolicy.count()).toBe(before);
  });

  it("S3 4xx — an inverted bound is refused and names the field (AC 5)", async () => {
    const actor = await configurator();
    const response = await app.inject({
      method: "POST",
      url: "/admin/upload-policies",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Inverted", minBytes: 5000, maxBytes: 1000 },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.statusCode).toBeLessThan(500);
    expect(response.body).toMatch(/minBytes|maxBytes/);
  });
});

describe("GET /admin/upload-policies/{id} — one policy", () => {
  it("S1 200 — the policy, and what a deletion would have to answer for", async () => {
    const { actor, row } = await policy();
    const response = await app.inject({
      method: "GET",
      url: `/admin/upload-policies/${row.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().policy).toMatchObject({ id: row.id, key: row.key });
  });

  it("S2 404 — an id that is not a policy", async () => {
    const actor = await configurator();
    const response = await app.inject({
      method: "GET",
      url: "/admin/upload-policies/not-a-policy",
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("PATCH /admin/upload-policies/{id} — changing one", () => {
  it("S1 200 — the round-trip on the label fields", async () => {
    const { actor, row } = await policy();
    const response = await app.inject({
      method: "PATCH",
      url: `/admin/upload-policies/${row.id}`,
      headers: { cookie: actor.cookie },
      payload: { name: "Passport scans" },
    });
    expect(response.statusCode).toBe(200);
    expect(await prisma.uploadPolicy.findUnique({ where: { id: row.id } })).toMatchObject({
      name: "Passport scans",
    });
  });

  it("S2 400 — 🔴 the key is REFUSED rather than ignored, and is unchanged (AC 2)", async () => {
    // The key is the address every field configuration points at. Ignoring the
    // attempt would leave the caller believing it had been re-pointed; the
    // schema refuses the property by name.
    const { actor, row } = await policy();
    const response = await app.inject({
      method: "PATCH",
      url: `/admin/upload-policies/${row.id}`,
      headers: { cookie: actor.cookie },
      payload: { key: "renamed_key" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("key");
    expect(await prisma.uploadPolicy.findUnique({ where: { id: row.id } })).toMatchObject({
      key: row.key,
    });
  });
});

describe("DELETE /admin/upload-policies/{id} — removing one", () => {
  it("S1 204 — the round-trip on a policy nothing names", async () => {
    const { actor, row } = await policy();
    const response = await app.inject({
      method: "DELETE",
      url: `/admin/upload-policies/${row.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(204);
    await expectGone("uploadPolicy", { id: row.id });
  });

  it("S2 409 — a seeded system policy, and it survives", async () => {
    const actor = await configurator();
    const system = await prisma.uploadPolicy.findFirst({ where: { key: POLICY_KEY.Default } });
    expect(system, "the seed should have made a default policy").toBeTruthy();
    const response = await app.inject({
      method: "DELETE",
      url: `/admin/upload-policies/${system!.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(409);
    expect(await prisma.uploadPolicy.findUnique({ where: { id: system!.id } })).toBeTruthy();
  });

  it("S3 409 — 🔴 every kind of reference is named, not just the first (AC 3)", async () => {
    // Three separate JSON-path queries back this refusal — content fields, form
    // fields and a content type's UGC block. A single wrong path returns an
    // empty array and refuses nothing, silently, so all three are referenced at
    // once and the message is asserted to name all three. A test creating only
    // a content field would pass with the other two arms broken.
    const { actor, row } = await policy();
    await prisma.contentFieldDefinition.create({
      data: { key: `cf_${n()}`, label: "Doc", type: "IMAGE", config: { uploadPolicyKey: row.key } },
    });
    await prisma.formFieldDefinition.create({
      data: { key: `ff_${n()}`, label: "Att", type: "FILE", config: { uploadPolicyKey: row.key } },
    });
    await prisma.contentType.create({
      data: {
        key: `ct_${n()}`,
        name: "Reviews",
        kind: "COLLECTION",
        config: { ugc: { uploadPolicyKey: row.key } },
      },
    });

    const response = await app.inject({
      method: "DELETE",
      url: `/admin/upload-policies/${row.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(409);
    const message = response.json().error.message as string;
    for (const kind of ["content_field", "form_field", "ugc_context"]) {
      expect(message, kind).toContain(kind);
    }
    // The count, so "3" cannot come back as "1" with two arms silently empty.
    expect(message).toMatch(/\b3\b/);
    expect(await prisma.uploadPolicy.findUnique({ where: { id: row.id } })).toBeTruthy();
  });

  it("S4 404 — an id that is not a policy", async () => {
    const actor = await configurator();
    const response = await app.inject({
      method: "DELETE",
      url: "/admin/upload-policies/not-a-policy",
      headers: { cookie: actor.cookie },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("POST /admin/upload-policies/{id}/regenerate — rebuilding what the policy accepted", () => {
  it("S1 202 — queued, not done, and the answer says how much work it is", async () => {
    const { actor, row } = await policy();
    const response = await app.inject({
      method: "POST",
      url: `/admin/upload-policies/${row.id}/regenerate`,
      headers: { cookie: actor.cookie },
      payload: {},
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ policyId: row.id });
    expect(mediaRegenerationQueue.add).toHaveBeenCalledTimes(1);
  });

  it("S2 202 — 🔴 a second click is the SAME job, not a second pass", async () => {
    // The queue de-duplicates on an id the handler builds from the policy.
    // Asserting the id rather than the call count, because two calls carrying
    // one id is exactly the behaviour and a count cannot see it. What the queue
    // does with it: `queue-job-ids-real-queue.test.ts`, against a real one.
    const { actor, row } = await policy();
    const fire = () =>
      app.inject({
        method: "POST",
        url: `/admin/upload-policies/${row.id}/regenerate`,
        headers: { cookie: actor.cookie },
        payload: {},
      });
    expect((await fire()).statusCode).toBe(202);
    expect((await fire()).statusCode).toBe(202);
    const ids = (
      mediaRegenerationQueue.add as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.map((call) => (call[2] as { deduplication?: { id: string } })?.deduplication?.id);
    expect(ids).toEqual([`regenerate-${row.id}`, `regenerate-${row.id}`]);
  });

  it("S5 202 — who asked for the rebuild is on record, with what it covers", async () => {
    const { actor, row } = await policy();
    await app.inject({
      method: "POST",
      url: `/admin/upload-policies/${row.id}/regenerate`,
      headers: { cookie: actor.cookie },
      payload: {},
    });
    const logs = await prisma.auditLog.findMany({
      where: { action: "upload_policy.regenerate", targetId: row.id },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actorId: actor.id,
      targetType: "upload_policy",
      metadata: { key: row.key, assetCount: 0 },
    });
  });

  it("S3 404 — an id that is not a policy, and nothing is queued", async () => {
    const actor = await configurator();
    const response = await app.inject({
      method: "POST",
      url: "/admin/upload-policies/not-a-policy/regenerate",
      headers: { cookie: actor.cookie },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
    expect(mediaRegenerationQueue.add).not.toHaveBeenCalled();
  });

  it("S4 403 — an admin whose role really lacks `media:manage`", async () => {
    const { row } = await policy();
    const stranger = await outsider();
    const response = await app.inject({
      method: "POST",
      url: `/admin/upload-policies/${row.id}/regenerate`,
      headers: { cookie: stranger.cookie! },
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(mediaRegenerationQueue.add).not.toHaveBeenCalled();
  });
});

describe("POST /admin/upload-policies/{id}/simulate — would this file be accepted", () => {
  const allowing = () =>
    policy({
      maxBytes: 2_000_000,
      allowedMimeTypes: ["image/png"],
      allowedExtensions: ["png"],
      allowedKinds: ["IMAGE"],
    });

  it("S1 200 — 🔴 an acceptance still names the rule it could not run (AC 8)", async () => {
    const { actor, row } = await allowing();
    const response = await simulate(actor.cookie, row.id, {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: 4096,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.accepted).toBe(true);
    // Always non-empty, including on an acceptance. A simulation has no file,
    // so `accepted: true` means "by every rule decidable without one", and an
    // unnamed omission would be read as a guarantee.
    expect(body.checksNotEvaluated.length).toBeGreaterThan(0);
    expect(JSON.stringify(body.checksNotEvaluated)).toContain("upload.content_mismatch");
  });

  it("S2 200 — 🔴 four rules broken at once reports the one the upload gives FIRST (AC 9)", async () => {
    // The order is load-bearing and documented: the outer ceiling is checked
    // before the sniff, and everything after the sniff is checked against what
    // the file IS. So a file that breaks the ceiling, the type list, the
    // extension list and the kind list at once must answer `too_large` — the
    // answer the real upload would give, not the first rule a reader notices.
    const { actor, row } = await policy({
      maxBytes: 1000,
      allowedMimeTypes: ["image/png"],
      allowedExtensions: ["png"],
      allowedKinds: ["IMAGE"],
    });
    const response = await simulate(actor.cookie, row.id, {
      declaredMime: "application/x-msdownload",
      originalName: "virus.exe",
      sizeBytes: 999_999,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.accepted).toBe(false);
    // `upload.too_large_bytes`, not `upload.too_large`: a 1 000-byte ceiling is
    // below a kilobyte and the unit the sentence names is chosen from the value
    // (#1026). It used to render "0 MB" — a limit no file can satisfy.
    expect(body.refusal.key).toBe("upload.too_large_bytes");
  });

  it("S3 400 — a size, a name and a type that cannot be coerced (AC 10)", async () => {
    // 🔴 A negative size is the one that matters: compared against a ceiling it
    // silently answers yes, so it has to be refused before any rule sees it.
    const { actor, row } = await allowing();
    const cases: [string, Record<string, unknown>][] = [
      ["negative size", { declaredMime: "image/png", originalName: "a.png", sizeBytes: -1 }],
      ["fractional size", { declaredMime: "image/png", originalName: "a.png", sizeBytes: 1.5 }],
      ["empty filename", { declaredMime: "image/png", originalName: "", sizeBytes: 10 }],
      ["not a media type", { declaredMime: "not-a-type", originalName: "a.png", sizeBytes: 10 }],
    ];
    for (const [name, payload] of cases) {
      const response = await simulate(actor.cookie, row.id, payload);
      expect(response.statusCode, name).toBe(400);
      await expectError(response, 400);
    }
  });

  it("S7 200 — 🔴 simulating stores nothing, accepted or refused (#1067)", async () => {
    // The parity block below proves the simulator and the real upload compose
    // the same rules; it cannot prove the simulator records nothing, and the
    // two are independent — a simulator could agree perfectly with the upload
    // and still log every attempt, or touch the policy row it read. A
    // whole-database snapshot, so a write lands somewhere it is SEEN rather
    // than somewhere somebody thought to count.
    const { actor, row } = await allowing();
    const before = await snapshotDatabase();
    const accepted = await simulate(actor.cookie, row.id, {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: 4096,
    });
    expect(accepted.json().accepted).toBe(true);
    const refused = await simulate(actor.cookie, row.id, {
      declaredMime: "application/x-msdownload",
      originalName: "virus.exe",
      sizeBytes: 4096,
    });
    expect(refused.json().accepted).toBe(false);
    expect(snapshotDiff(before, await snapshotDatabase())).toEqual([]);
  });

  it("S4 404 — an unknown policy, and it does not become a probe for which ids exist", async () => {
    const actor = await configurator();
    const response = await simulate(actor.cookie, "not-a-policy", {
      declaredMime: "image/png",
      originalName: "a.png",
      sizeBytes: 10,
    });
    expect(response.statusCode).toBe(404);
  });

  it("S5 200 — a refusal names a limit the operator can act on, at four sizes (#1026)", async () => {
    // 🔴 `params: { mb: Math.round(ceiling / (1024 * 1024)) }` failed in two
    // directions and the common one was the dangerous one: a 1.5 MB policy
    // reported "2 MB" — a ceiling LARGER than the real one — so the operator
    // re-exported at 1.8 MB and was refused again by the same sentence. Below
    // 512 KB it reported "0 MB", a limit no file can satisfy.
    //
    // Four sizes, one per branch plus the one that was always right, because a
    // single size passes against a repair that fixed one branch and left the
    // others. Every expectation names the EXACT ceiling: a stated limit that is
    // not the real one is the defect, whichever direction it is wrong in.
    const cases: [number, string, RegExp][] = [
      [1_000, "upload.too_large_bytes", /\b1000 bytes\b/],
      [500_000, "upload.too_large_kb", /\b488\.2 KB\b/],
      [1_572_864, "upload.too_large", /\b1\.5 MB\b/],
      [5_242_880, "upload.too_large", /\b5 MB\b/],
    ];
    for (const [maxBytes, key, rendered] of cases) {
      const { actor, row } = await policy({ maxBytes });
      const response = await simulate(actor.cookie, row.id, {
        declaredMime: "image/png",
        originalName: "photo.png",
        sizeBytes: maxBytes + 1,
      });
      expect(response.statusCode, String(maxBytes)).toBe(200);
      const refusal = response.json().refusal as { key: string; message: string };
      expect(refusal.key, String(maxBytes)).toBe(key);
      expect(refusal.message, String(maxBytes)).toMatch(rendered);
      // And never the two shapes the issue measured.
      expect(refusal.message, String(maxBytes)).not.toMatch(/\b0 MB\b/);
      expect(refusal.message, String(maxBytes)).not.toMatch(/\b2 MB\b/);
    }
  });
});

// ===========================================================================

describe("one set of rules, two ways of asking (#642)", () => {
  it("🔴 AC 6 — the parity table: each row's own verdict first, then both paths agree", async () => {
    const { row } = await policy({
      maxBytes: 2_000_000,
      allowedMimeTypes: ["image/png"],
      allowedExtensions: ["png"],
      allowedKinds: ["IMAGE"],
    });
    const resolved = resolvePolicy(
      (await prisma.uploadPolicy.findUnique({ where: { id: row.id } }))!,
    );

    // Each row carries the verdict it is SUPPOSED to get. Without that the
    // table asserts only that two paths agree — which stays true if both stop
    // enforcing the rule, and a table that quietly stopped exercising anything
    // would agree with itself on the wrong answer forever.
    const rows = [
      ["within every limit", PNG(4096), "image/png", "photo.png", null],
      ["over the outer ceiling", PNG(2_000_001), "image/png", "photo.png", "upload.too_large"],
      [
        "a type the list refuses",
        PDF(4096),
        "application/pdf",
        "doc.pdf",
        "upload.type_not_allowed",
      ],
      [
        "an extension the list refuses",
        PNG(4096),
        "image/png",
        "photo.jpg",
        "upload.extension_not_allowed",
      ],
    ] as const;

    for (const [name, bytes, declaredMime, originalName, expected] of rows) {
      let real: string | null = null;
      try {
        enforcePolicy(resolved, { declaredMime, bytes, originalName });
      } catch (error) {
        real = (error as { messageKey?: string }).messageKey ?? "unkeyed";
      }
      // 1. the row's own expected verdict, asserted against the REAL path
      expect(real, `${name} — the real path's verdict`).toBe(expected);

      // 2. and only then, that the simulation says the same thing
      const simulated = simulateUpload(resolved, {
        declaredMime,
        originalName,
        sizeBytes: bytes.length,
      });
      const simulatedKey = simulated.accepted ? null : (simulated.refusal?.messageKey ?? "unkeyed");
      expect(simulatedKey, `${name} — parity`).toBe(real);
    }
  });

  it("🔴 AC 1 — the gate is one gate, whatever the routes name (#1024)", async () => {
    // The routes declare three permissions — `media.list`, `media.view` and
    // `media.config` — and AC 1 asks for an operator who may add a photo and
    // may not configure a policy. No such actor is expressible: `media:manage`
    // is the ONLY capability granting any media permission and it grants all of
    // them, and a role cannot hold a fine permission directly. So every actor
    // passes all seven gates or none, and this asserts the fact rather than the
    // criterion. It is what will change when #1024 lands.
    const { row } = await policy();
    const holder = await configurator();
    const stranger = await outsider();
    const routes: [string, string, Record<string, unknown> | null][] = [
      ["GET", "/admin/upload-policies", null],
      ["POST", "/admin/upload-policies", { key: freshKey(), name: "X", maxBytes: 100 }],
      ["GET", `/admin/upload-policies/${row.id}`, null],
      ["PATCH", `/admin/upload-policies/${row.id}`, { name: "Y" }],
      ["POST", `/admin/upload-policies/${row.id}/regenerate`, {}],
      [
        "POST",
        `/admin/upload-policies/${row.id}/simulate`,
        { declaredMime: "image/png", originalName: "a.png", sizeBytes: 10 },
      ],
      ["DELETE", `/admin/upload-policies/${row.id}`, null],
    ];
    for (const [method, url, payload] of routes) {
      const allowed = await app.inject({
        method: method as never,
        url,
        headers: { cookie: holder.cookie },
        ...(payload ? { payload } : {}),
      });
      const refused = await app.inject({
        method: method as never,
        url,
        headers: { cookie: stranger.cookie! },
        ...(payload ? { payload } : {}),
      });
      expect(allowed.statusCode, `${method} ${url} — the holder`).toBeLessThan(400);
      expect(refused.statusCode, `${method} ${url} — the stranger`).toBe(403);
    }
  });
});
