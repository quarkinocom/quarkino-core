import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * T30.71 — the seven profile-field endpoints (#640), endpoint by endpoint.
 *
 * ## What was already here, across three files
 *
 *  - `profile-fields.test.ts` (462 lines) — the type allow-list (AC 1), the
 *    unique flag as a real partial index with the database refusing the second
 *    answer and the flag refused when answers already collide (AC 2), the key
 *    that could not name an index (AC 3), the delete refused while anybody
 *    answers (AC 4), and the read/write split (AC 5).
 *  - `profile-field-metadata.test.ts` — `GET /me/profile-fields` narrowing to
 *    the person's effective set with per-person obligation, the same document
 *    shape the panel reads, the localised copy, and the signed-out refusal.
 *  - `capability-flags.test.ts` — a database constraint behind every field
 *    flagged unique, an index behind every one flagged sortable.
 *
 * Nothing above is repeated. What was missing is the endpoint SHAPE — no
 * describe title is `METHOD /path`, so `conventions.test.ts` mapped none of the
 * seven `INVENTORY.md` rows — and the contract classes around it.
 *
 * ## 🔴 The first NON-degenerate actor matrix in this lane
 *
 * Every earlier bundle here collapsed: `/admin/roles`, `/admin/organizations`
 * and the membership surface each resolve every one of their permissions to a
 * single capability, so no actor distinguishes them (#956). This surface does
 * not.
 *
 * | permission | capabilities that grant it |
 * | ---------- | -------------------------- |
 * | `profile_fields.list`, `.view` | `users:manage`, `settings:manage` |
 * | `profile_fields.create`, `.edit`, `.destroy` | `settings:manage` **only** |
 *
 * `users:manage` names `profile_fields` under `readOnlyResources`, one of the
 * handful of deliberate narrowings in `legacy-aliases.ts`, with the reason
 * written beside it: an operator editing a customer has to know which questions
 * the instance asks, and deciding what it asks is instance configuration.
 *
 * So AC 5 is the one acceptance criterion on this lane's whole surface that a
 * real actor can actually witness, and every write endpoint below asserts it
 * with `users:manage` rather than with an admin holding nothing.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asBareAdmin, asUser } =
  await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;
const UNKNOWN = "pf_does_not_exist";
let seq = 0;
const unique = () => `${(seq += 1)}_${Math.floor(Math.random() * 1e6)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

/** May declare what the instance asks. */
const configurator = () => asAdmin(app, ["settings:manage"]);
/**
 * May administer people, and may READ the questions without deciding them.
 *
 * 🔴 `asAdminWithCapability`, NOT `asAdmin`. `asAdmin` resolves a capability
 * list to the least-privileged SYSTEM role that grants it, and that role holds
 * whatever else it happens to hold — here it also carries `settings:manage`, so
 * every AC 5 refusal below came back 201 and read as a defect. `asAdminWithCapability`
 * mints a role holding exactly what is named, which is the only actor that can
 * witness the narrowing.
 */
const userAdmin = () => asAdminWithCapability(app, ["users:manage"]);

async function declare(cookie: string, body: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: `k_${unique()}`, type: "text", label: "A field", ...body },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { field: { id: string; key: string } }).field;
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /me/profile-fields — what this person is asked", () => {
  it("S1 200 — a deactivated field leaves the question set and the answer survives", async () => {
    // 🔴 The reader's side of AC 4. `profile-fields.test.ts` proves the row
    // keeps its answers when a definition is deactivated; this proves the
    // person stops being asked. Both halves in one sequence, because "absent
    // afterwards" would be true of a field that was never offered.
    const admin = await configurator();
    const field = await declare(admin.cookie!, { label: "Shoe size" });
    const person = await asUser(app);
    await prisma.user.update({
      where: { id: person.id },
      data: { metadata: { [field.key]: "44" } },
    });

    const asked = async () => {
      const res = await app.inject({
        method: "GET",
        url: "/me/profile-fields",
        headers: { cookie: person.cookie },
      });
      expect(res.statusCode).toBe(200);
      return JSON.stringify(res.json());
    };
    expect(await asked()).toContain(field.key);

    const off = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${field.id}/deactivate`,
      headers: { cookie: admin.cookie! },
    });
    expect(off.statusCode).toBe(200);

    expect(await asked()).not.toContain(field.key);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect((row.metadata as Record<string, unknown>)[field.key]).toBe("44");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/profile-fields/ — the declared questions", () => {
  it("S1 200 — the page envelope, and inactive rows only when asked for", async () => {
    const admin = await configurator();
    const kept = await declare(admin.cookie!);
    const retired = await declare(admin.cookie!);
    await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${retired.id}/deactivate`,
      headers: { cookie: admin.cookie! },
    });

    const list = async (query: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/profile-fields?${query}`,
        headers: { cookie: admin.cookie! },
      });
      expect(res.statusCode).toBe(200);
      return JSON.stringify(res.json());
    };
    const active = await list("page=1&pageSize=50");
    expect(active).toContain(kept.key);
    expect(active).not.toContain(retired.key);
    // The other side, or "excluded" would be true of a list that returned
    // nothing at all.
    expect(await list("page=1&pageSize=50&includeInactive=true")).toContain(retired.key);
  });

  it("🔴 S1b 200 — each row says when it was made and how many people answered it (#222)", async () => {
    const admin = await configurator();
    const asked = await declare(admin.cookie!);
    const other = await declare(admin.cookie!);
    // Two answers; a cleared one (stored as null) and a deleted account's are not counted.
    for (const [value, deletedAt] of [
      ["44", null],
      ["45", null],
      [null, null],
      ["46", new Date()],
    ] as const) {
      const person = await asUser(app);
      await prisma.user.update({
        where: { id: person.id },
        data: { metadata: { [asked.key]: value }, deletedAt },
      });
    }
    const get = async (url: string) =>
      (await app.inject({ method: "GET", url, headers: { cookie: admin.cookie! } })).json();
    const rows = (await get("/admin/profile-fields?pageSize=100")).fields as {
      id: string;
      createdAt: string;
      answerCount: number;
    }[];
    const rowOf = (id: string) => rows.find((row) => row.id === id);
    const stored = await prisma.profileFieldDefinition.findUniqueOrThrow({
      where: { id: asked.id },
    });
    const told = { createdAt: stored.createdAt.toISOString(), answerCount: 2 };
    expect(rowOf(asked.id)).toMatchObject(told);
    expect(rowOf(other.id)).toMatchObject({ answerCount: 0 });
    expect((await get(`/admin/profile-fields/${asked.id}`)).field).toMatchObject(told);
  });

  it("S2 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
    const admin = await configurator();
    const res = await app.inject({
      method: "GET",
      url: "/admin/profile-fields?page=1&pageSize=100000",
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 200 — a user administrator may READ the questions (AC5)", async () => {
    const admin = await userAdmin();
    const res = await app.inject({
      method: "GET",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(200);
  });

  it("S4 403 — an admin with no capabilities of their own", async () => {
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/profile-fields",
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S5 401 — no cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/profile-fields" });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/profile-fields/ — declaring one", () => {
  it("S1 201 — the round-trip", async () => {
    const admin = await configurator();
    const key = `k_${unique()}`;
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: { key, type: "text", label: "National ID", helpText: "As printed" },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json() as { id: string };
    await expectPersisted(
      "profileFieldDefinition",
      { id: created.id },
      { key, type: "text", label: "National ID", helpText: "As printed", isActive: true },
    );
  });

  it("S2 409 — a key another definition already holds", async () => {
    const admin = await configurator();
    const first = await declare(admin.cookie!);
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: { key: first.key, type: "text", label: "Duplicate" },
    });
    expect(res.statusCode).toBe(409);
    expect(await prisma.profileFieldDefinition.count({ where: { key: first.key } })).toBe(1);
  });

  it("S3 400 — a key that could not name an index, and nothing is written", async () => {
    const admin = await configurator();
    const before = await prisma.profileFieldDefinition.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: { key: 'bad"; DROP TABLE users; --', type: "text", label: "Nope" },
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.profileFieldDefinition.count()).toBe(before);
  });

  it("S4 403 — 🔴 a user administrator may NOT add a question (AC5)", async () => {
    // The scenario AC 5 is really about, and the only one on this lane's whole
    // surface where the refusal is attributable to the permission its title
    // names rather than to an actor holding nothing.
    const admin = await userAdmin();
    const before = await prisma.profileFieldDefinition.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: { key: `k_${unique()}`, type: "text", label: "Required question" },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.profileFieldDefinition.count()).toBe(before);
  });

  it("S5 401 — no cookie, and nothing is written", async () => {
    const before = await prisma.profileFieldDefinition.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      payload: { key: `k_${unique()}`, type: "text", label: "A field" },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.profileFieldDefinition.count()).toBe(before);
  });

  it("S6 422 — a presentation key is refused, and every offender is named (#1015)", async () => {
    // 🔴 This answered 201, stored the keys, and served them back through
    // `GET /admin/field-metadata/profile` to every panel — an admin holding
    // `settings:manage`, nothing exotic. The document is stripped on the way
    // out as well (`test/unit/field-metadata.test.ts`), and the two are not
    // alternatives: the strip covers the rows already stored and every surface,
    // this covers the one person who can still do something about it. A silent
    // drop — 201, then the key gone on read-back with no explanation — is the
    // worst of the three available answers.
    const admin = await configurator();
    const before = await prisma.profileFieldDefinition.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: {
        key: `k_${unique()}`,
        type: "text",
        label: "National ID",
        config: { width: "half", icon: "star", cssClass: "danger", minLength: 3 },
      },
    });
    expect(res.statusCode).toBe(422);
    const fields = res.json().error.details.fields as Record<string, string>;
    // All three in one answer, each addressed where the panel's input is. An
    // author who pasted a style object should not submit three times to be told
    // about three keys.
    expect(Object.keys(fields).sort()).toEqual(["config.cssClass", "config.icon", "config.width"]);
    expect(await prisma.profileFieldDefinition.count()).toBe(before);

    // The control: the settings the type really takes are untouched.
    const ok = await declare(admin.cookie!, { config: { minLength: 3 } });
    await expectPersisted("profileFieldDefinition", { id: ok.id }, { config: { minLength: 3 } });
  });

  it("S7 422 — a presentation key nested inside the config is refused too (#1015)", async () => {
    // "At any depth" is what the contract says. The profile surface takes no
    // GROUP, so the deepest reachable place here is an option — and an option
    // wearing an `icon` is exactly how presentation gets into a vocabulary.
    const admin = await configurator();
    const res = await app.inject({
      method: "POST",
      url: "/admin/profile-fields",
      headers: { cookie: admin.cookie! },
      payload: {
        key: `k_${unique()}`,
        type: "select",
        label: "Grade",
        config: { options: [{ value: "a", label: "A", icon: "star" }] },
      },
    });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["config.options[0].icon"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/profile-fields/{id} — one definition", () => {
  it("S1 200 — the definition as declared", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!, { label: "Passport" });
    const res = await app.inject({
      method: "GET",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { field: { label: string } }).field.label).toBe("Passport");
  });

  it("S2 404 — an id that is not a definition", async () => {
    const admin = await configurator();
    const res = await app.inject({
      method: "GET",
      url: `/admin/profile-fields/${UNKNOWN}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S3 401 — no cookie", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!);
    const res = await app.inject({ method: "GET", url: `/admin/profile-fields/${field.id}` });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/profile-fields/{id} — changing one", () => {
  it("S1 200 — the round-trip, and an absent field is left alone", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!, { label: "Old", helpText: "Keep me" });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
      payload: { label: "New" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "profileFieldDefinition",
      { id: field.id },
      { label: "New", helpText: "Keep me", key: field.key },
    );
  });

  it("S2 — 🔴 `key` is not updatable, and the stored key is unchanged", async () => {
    // 🔴 AC 4's first clause, and nothing tested it. The key is the address of
    // every answer already given: it names a JSON path inside each person's
    // metadata bag AND a partial unique index. Renaming it would orphan every
    // value silently, because an orphan in a shared JSONB bag is invisible —
    // nothing lists it and nothing validates it.
    //
    // The assertion is the ROW, not the status. Whether the schema rejects the
    // property outright or Fastify strips it, the contract that matters is that
    // the key on disk did not move.
    const admin = await configurator();
    const field = await declare(admin.cookie!, { label: "Stable" });
    const person = await asUser(app);
    await prisma.user.update({
      where: { id: person.id },
      data: { metadata: { [field.key]: "answered" } },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
      payload: { key: `renamed_${unique()}`, label: "Stable" },
    });
    expect([200, 400]).toContain(res.statusCode);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { key: field.key });
    // And the answer is still addressable by the key it was stored under.
    const row = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect((row.metadata as Record<string, unknown>)[field.key]).toBe("answered");
  });

  it("S3 404 — an id that is not a definition", async () => {
    const admin = await configurator();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${UNKNOWN}`,
      headers: { cookie: admin.cookie! },
      payload: { label: "Nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S4 403 — 🔴 a user administrator may NOT change a question (AC5)", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!, { label: "Untouched" });
    const admin = await userAdmin();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
      payload: { label: "Changed" },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { label: "Untouched" });
  });

  it("S5 401 — no cookie, and the definition is unchanged", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!, { label: "Untouched" });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${field.id}`,
      payload: { label: "Changed" },
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { label: "Untouched" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/profile-fields/{id}/deactivate — retiring one", () => {
  it("S1 200 — the round-trip, and it is reversible through PATCH", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!);
    const res = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${field.id}/deactivate`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { isActive: false });

    // Retiring a question is not destroying it, so there has to be a way back.
    const back = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
      payload: { isActive: true },
    });
    expect(back.statusCode).toBe(200);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { isActive: true });
  });

  it("S2 404 — an id that is not a definition", async () => {
    const admin = await configurator();
    const res = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${UNKNOWN}/deactivate`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S3 403 — 🔴 a user administrator may NOT retire a question (AC5)", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!);
    const admin = await userAdmin();
    const res = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${field.id}/deactivate`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { isActive: true });
  });

  it("S4 401 — no cookie, and the definition is still active", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!);
    const res = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${field.id}/deactivate`,
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { isActive: true });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/profile-fields/{id} — removing one", () => {
  it("S1 200 — a definition nobody ever answered", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect([200, 204]).toContain(res.statusCode);
    expect(await prisma.profileFieldDefinition.count({ where: { id: field.id } })).toBe(0);
  });

  it("S2 400 — refused while anybody answers it, and it names how many", async () => {
    const admin = await configurator();
    const field = await declare(admin.cookie!, { label: "Shoe size" });
    const person = await asUser(app);
    await prisma.user.update({
      where: { id: person.id },
      data: { metadata: { [field.key]: "44" } },
    });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(400);
    // The count is the actionable half: "refused" without it leaves an operator
    // with no idea whether one person answered or four thousand.
    expect(res.body).toContain("1");
    await expectPersisted("profileFieldDefinition", { id: field.id }, { key: field.key });
  });

  it("S3 404 — an id that is not a definition", async () => {
    const admin = await configurator();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${UNKNOWN}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S4 403 — 🔴 a user administrator may NOT remove a question (AC5)", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!);
    const admin = await userAdmin();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${field.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { key: field.key });
  });

  it("S5 401 — no cookie, and the definition survives", async () => {
    const configure = await configurator();
    const field = await declare(configure.cookie!);
    const res = await app.inject({ method: "DELETE", url: `/admin/profile-fields/${field.id}` });
    expect(res.statusCode).toBe(401);
    await expectPersisted("profileFieldDefinition", { id: field.id }, { key: field.key });
  });
});
