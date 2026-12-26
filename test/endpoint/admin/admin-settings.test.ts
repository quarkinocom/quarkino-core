import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The settings registry an operator administers (M30 T30.58, #627).
 *
 * Six endpoints, and they are the panel's third screen: after signing in and
 * reading the dashboard, configuring the instance is what an operator does
 * next. What makes them worth their own file is that this is the only surface
 * in the system where **an admin decides what the anonymous public may read**.
 * `isPublic` is an ordinary writable column on an ordinary row, so the boundary
 * between "the instance's private configuration" and "the storefront's boot
 * payload" used to be one PATCH wide.
 *
 * The bundle's second acceptance criterion assumed a **public allowlist** — a
 * named set of keys the public read is permitted to serve. There was none: the
 * public read was `prisma.setting.findMany({ where: { isPublic: true } })` and
 * nothing else, so "however it was written" was not a hypothetical but the
 * mechanism, and S4 of the PATCH block measured an auto-provisioned instance
 * secret reaching an anonymous caller. #810 built the allowlist the criterion
 * assumed — `src/services/settings/public-settings.ts` — so the column is a
 * hint and the code is the authority. S4 now asserts the refusal at the write
 * AND the filter at the read, because those fail independently.
 *
 * Deliberately NOT re-tested here, because it already has a subject-matter file
 * and two tests of one rule disagree the day the rule changes:
 *
 * - the developer-gated groups (`instance`, `locales`) — the 404-not-403 read,
 *   the refused create/delete, the refused re-group:
 *   `test/integration/developer-settings-gate.test.ts`;
 * - the organisation overlay — falling back to the instance, narrowing, and
 *   clearing: `test/endpoint/admin/setting-overrides.test.ts`.
 *
 * This file references both and tests what neither does: the list's pagination
 * and locale contract, what the audit log actually records, what a delete does
 * to the reader behind the key, and the two ways an auto-provisioned secret can
 * be reached through a surface that does not know it is one.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asBareAdmin, asUser } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID: INSTANCE } =
  await import("../../../src/services/organization/constants.js");
const { expectError, expectFieldValidationError, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const { ensureDbSecret } = await import("../../../src/services/settings/ensure-secret.js");
const { getGatedDownloadPolicy } = await import("../../../src/services/settings/media-settings.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { PUBLIC_SETTING_KEYS } = await import("../../../src/services/settings/public-settings.js");
const { secretSettingKeys } = await import("../../../src/services/settings/secret-settings.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const call = (
  method: Method,
  url: string,
  cookie: string | undefined,
  opts: { payload?: unknown; headers?: Record<string, string> } = {},
) =>
  app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
    ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
  });

/** A settings row created straight in the database, so a read test seeds no writes. */
const seed = (key: string, over: Record<string, unknown> = {}) =>
  prisma.setting.create({
    data: { key, group: "general", label: key, type: "TEXT", value: "v", ...over } as never,
  });

const auditActions = async (targetId?: string) =>
  (
    await prisma.auditLog.findMany({
      where: { targetType: "setting", ...(targetId ? { targetId } : {}) },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => row.action);

/**
 * An admin who may administer settings both at the instance and inside a
 * company, so the override endpoint has somewhere to act.
 *
 * The same shape `setting-overrides.test.ts` uses: `settings:manage` comes from
 * a minted role rather than a system one, because the membership needs a role
 * of its own and a system role would also drag in every other capability.
 */
async function operatorIn(organizationKey: string) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `r_${unique()}`,
      name: "Ops",
      level: 60,
      capabilities: { create: [{ capability: "settings:manage" }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  const organization = await prisma.organization.create({
    data: { key: organizationKey, name: organizationKey },
  });
  await prisma.membership.create({
    data: { userId: actor.id, organizationId: organization.id, roleId: role.id },
  });
  await invalidateUser(actor.id);
  return { actor, organization };
}

describe("GET /admin/settings/ — the registry an operator browses", () => {
  it("S1 200 — every row carries what the panel needs to render a field", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title", { label: "Site title", value: "Quarkino", isPublic: true });

    const res = await call("GET", "/admin/settings/", admin.cookie);

    expect(res.statusCode).toBe(200);
    const [row] = res.json().settings;
    // The DTO is a form field description, not a key/value pair: without `type`
    // and `config` the panel cannot choose an input, and without `overridable`
    // it cannot tell an operator why a company may not answer this one.
    expect(row).toMatchObject({
      key: "site_title",
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Quarkino",
      isPublic: true,
      overridable: true,
      overridden: false,
      instanceValue: "Quarkino",
    });
    expect(row).toHaveProperty("config");
    expect(row).toHaveProperty("sortOrder");
  });

  it("S2 200 — the page is sliced by the query, and `total` counts the whole visible set", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    for (const key of ["a_one", "b_two", "c_three"]) await seed(key);

    const first = await call("GET", "/admin/settings/?pageSize=2", admin.cookie);
    const second = await call("GET", "/admin/settings/?pageSize=2&page=2", admin.cookie);

    expect(first.json()).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.json().settings).toHaveLength(2);
    expect(second.json().settings).toHaveLength(1);
    // Both pages together are the whole set with nothing repeated — a slice
    // applied after a filter would drop or duplicate a row here.
    const keys = [...first.json().settings, ...second.json().settings].map(
      (s: { key: string }) => s.key,
    );
    expect([...new Set(keys)].sort()).toEqual(["a_one", "b_two", "c_three"]);
  });

  it("S3 200 — `group` narrows the page AND the total, not just the rows shown", async () => {
    // The gated-group exclusion happens in the QUERY for exactly this reason
    // (#531): a set trimmed after the slice yields short pages and a `total`
    // that counts rows the admin is not allowed to know exist. An ordinary
    // group filter is the same mechanism, and it is the one an operator sees.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title");
    await seed("primary_color", { group: "branding" });
    await seed("font_family", { group: "branding" });

    const branding = await call("GET", "/admin/settings/?group=branding", admin.cookie);

    expect(branding.json().total).toBe(2);
    expect(
      branding
        .json()
        .settings.map((s: { key: string }) => s.key)
        .sort(),
    ).toEqual(["font_family", "primary_color"]);
  });

  it("S4 200 — an unknown group is an empty page, not a 404", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title");

    const res = await call("GET", "/admin/settings/?group=no_such_group", admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ settings: [], total: 0 });
  });

  it("🌍 S5 200 — a label answers in the operator's negotiated locale", async () => {
    // The VALUE is never translated (D3) — only the display copy. That
    // asymmetry is the contract, so both halves are asserted in one response.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title", { label: "Site title", value: "Quarkino" });
    await prisma.translation.create({
      data: {
        entityType: "setting",
        entityId: "site_title",
        field: "label",
        locale: "fa",
        value: "عنوان سایت",
      },
    });

    const persian = await call("GET", "/admin/settings/", admin.cookie, {
      headers: { "accept-language": "fa" },
    });

    const [row] = persian.json().settings;
    expect(row.label).toBe("عنوان سایت");
    expect(row.value).toBe("Quarkino");
  });

  it("S6 403 — an admin without settings:manage, and a customer", async () => {
    const weak = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);

    expectError(await call("GET", "/admin/settings/", weak.cookie), 403, "FORBIDDEN");
    expectError(await call("GET", "/admin/settings/", customer.cookie), 403, "FORBIDDEN");
  });

  it("S7 401 — no cookie, and a garbage token", async () => {
    expect((await call("GET", "/admin/settings/", undefined)).statusCode).toBe(401);
    expect((await call("GET", "/admin/settings/", "access_token=nope")).statusCode).toBe(401);
  });
});

describe("POST /admin/settings/ — defining a field", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    key: `k_${unique()}`,
    group: "general",
    label: "A field",
    type: "TEXT",
    ...over,
  });

  it("🔴 #1112 — an IMAGE setting names the instance's asset, never one organisation's", async () => {
    // An instance setting — the shop's logo — was checked with the unscoped
    // read, so it could be one company's file.
    const admin = await asAdmin(app, ["settings:manage"]);
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });

    const theirs = body({ type: "IMAGE", value: await anAssetIn(b.id) });
    const refused = await call("POST", "/admin/settings/", admin.cookie, { payload: theirs });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.details.fields).toHaveProperty("value");
    expect(await prisma.setting.count({ where: { key: theirs.key } })).toBe(0);

    const ours = body({ type: "IMAGE", value: await anAssetIn(INSTANCE) });
    expect(
      (await call("POST", "/admin/settings/", admin.cookie, { payload: ours })).statusCode,
    ).toBe(201);
  });

  it("🔴 #1112 — an organisation's OVERRIDE names its own asset or the instance's, never another's", async () => {
    // An override belongs to ONE organisation, so the rule runs the other way
    // round from the instance row: narrower may name wider, never sideways.
    await seed("hero_image", { type: "IMAGE", value: null });
    const { actor, organization } = await operatorIn(`acme_${unique()}`);
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });
    const override = (value: string) =>
      call("PATCH", "/admin/settings/hero_image", actor.cookie, {
        payload: { value },
        headers: { "x-organization": organization.key },
      });

    expect((await override(await anAssetIn(b.id))).statusCode).toBe(422);
    expect(await prisma.organizationSetting.count({ where: { key: "hero_image" } })).toBe(0);
    expect((await override(await anAssetIn(organization.id))).statusCode).toBe(200);
    expect((await override(await anAssetIn(INSTANCE))).statusCode).toBe(200);
  });

  it("S1 201 — the row is written and reads back through the registry (AC 1)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body({ type: "NUMBER", value: 42 });

    const res = await call("POST", "/admin/settings/", admin.cookie, { payload });

    expect(res.statusCode).toBe(201);
    await expectPersisted("setting", { key: payload.key }, { group: "general", value: 42 });
    const read = await call("GET", `/admin/settings/${payload.key}`, admin.cookie);
    expect(read.json().setting).toMatchObject({ key: payload.key, type: "NUMBER", value: 42 });
  });

  it("S2 422 — a value that does not match its type is refused, naming `value` (AC 1)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body({ type: "NUMBER", value: "not-a-number" });

    const res = await call("POST", "/admin/settings/", admin.cookie, { payload });

    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    // 422, not 400: the shape is fine and the DOMAIN rule is what refused, so
    // the field named is the registered type's, not AJV's.
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("value");
    expect(await prisma.setting.count({ where: { key: payload.key } })).toBe(0);
  });

  it("S3 400 — a key that is not a key is refused at the schema", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await call("POST", "/admin/settings/", admin.cookie, {
      payload: body({ key: "Not A Key!" }),
    });

    expectValidationError(res, "key");
    expect(await prisma.setting.count()).toBe(0);
  });

  it("S4 409 — a key that already exists", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body();
    await call("POST", "/admin/settings/", admin.cookie, { payload });

    const again = await call("POST", "/admin/settings/", admin.cookie, {
      payload: { ...payload, label: "A different label" },
    });

    expectError(again, 409, "CONFLICT");
    await expectPersisted("setting", { key: payload.key }, { label: "A field" });
  });

  it("S5 — a row CREATED public is refused unless the code declares the key (AC 2)", async () => {
    // 🔴 The write and the public read are one act with a boundary between them,
    // and the boundary was a boolean an admin supplied: creating
    // `support_phone` with `isPublic: true` put it in the anonymous payload on
    // the next request, with nothing between the form and the world.
    //
    // #810 makes declaring a public key a code change, and the cost of that is
    // worth stating plainly because it is a real restriction: an operator can
    // no longer invent a storefront field from the panel alone. It costs
    // nothing they could use — a key the storefront has never heard of does
    // nothing for it until the frontend is changed, and the frontend is code —
    // and it buys the property that the public payload is reviewable.
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body({
      key: "support_phone",
      group: "general",
      value: "+39 555",
      isPublic: true,
    });

    const res = await call("POST", "/admin/settings/", admin.cookie, { payload });

    expectFieldValidationError(res, "isPublic");
    expect(await prisma.setting.count({ where: { key: "support_phone" } })).toBe(0);
  });

  it("S5b — the same key is created happily when it is not published", async () => {
    // The restriction is on the public boundary, not on the registry: an
    // instance may still define whatever settings it needs, and read them
    // through the admin and resolution paths like any other.
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body({ key: "support_phone", group: "general", value: "+39 555" });

    expect((await call("POST", "/admin/settings/", admin.cookie, { payload })).statusCode).toBe(
      201,
    );
    await expectPersisted("setting", { key: "support_phone" }, { isPublic: false });

    const anonymous = await call("GET", "/settings/", undefined);
    expect(anonymous.json().settings.general?.support_phone).toBeUndefined();
  });

  it("🔴 S6 — the write is audited, and the audit records no value (AC 4)", async () => {
    // AC 4 asked for old and new values, redacted where the registry marks a
    // key secret. The ROW carries no such marking — `SettingType` has no SECRET
    // member and `Setting` has no `isSecret` column — and the log records the
    // ACT and its target only. #810 added a code-level registry
    // (`secret-settings.ts`), so a redaction is now expressible; recording
    // values still is not done, because "log everything except what a list says
    // to hide" is the shape that leaks the day the list is a key behind. Pinned
    // here: a later change that starts recording values has to come through
    // this test.
    const admin = await asAdmin(app, ["settings:manage"]);
    const payload = body({ value: "a-value-nobody-should-log" });

    await call("POST", "/admin/settings/", admin.cookie, { payload });

    const [row] = await prisma.auditLog.findMany({ where: { targetType: "setting" } });
    expect(row).toMatchObject({
      action: "setting.create",
      targetType: "setting",
      targetId: payload.key,
      actorId: admin.id,
      metadata: null,
    });
    expect(JSON.stringify(row)).not.toContain("a-value-nobody-should-log");
  });

  it("🔴 F-044 — a declared key is created only by whoever holds its group, and only in that group", async () => {
    // `i18n_active_locales` is the instance's languages, guarded by
    // `locales:manage`. While its row is absent, naming another group in the
    // body put it behind `settings:manage` alone.
    const languages = body({ key: "i18n_active_locales", value: JSON.stringify(["en"]) });

    const settingsOnly = await asAdmin(app, ["settings:manage"]);
    expectError(
      await call("POST", "/admin/settings/", settingsOnly.cookie, { payload: languages }),
      403,
      "FORBIDDEN",
    );
    expect(await prisma.setting.count({ where: { key: "i18n_active_locales" } })).toBe(0);

    const both = await asAdmin(app, ["settings:manage", "locales:manage"]);
    const misfiled = await call("POST", "/admin/settings/", both.cookie, { payload: languages });
    expect(expectError(misfiled, 422, "VALIDATION_FAILED").details?.fieldKeys).toEqual({
      group: "settings.key_belongs_to_its_group",
    });
    expect(await prisma.setting.count({ where: { key: "i18n_active_locales" } })).toBe(0);

    const filed = await call("POST", "/admin/settings/", both.cookie, {
      payload: { ...languages, group: "locales" },
    });
    expect(filed.statusCode, filed.body.slice(0, 240)).toBe(201);
    await expectPersisted("setting", { key: "i18n_active_locales" }, { group: "locales" });
  });

  it("S7 403/401 — an admin without settings:manage, and no session at all", async () => {
    const weak = await asAdminWithout(app, "settings:manage");

    expectError(
      await call("POST", "/admin/settings/", weak.cookie, { payload: body() }),
      403,
      "FORBIDDEN",
    );
    expect(
      (await call("POST", "/admin/settings/", undefined, { payload: body() })).statusCode,
    ).toBe(401);
    expect(await prisma.setting.count()).toBe(0);
  });
});

describe("GET /admin/settings/{key} — reading one field", () => {
  it("S1 200 — the same DTO the list serves, for one key", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title", { label: "Site title", value: "Quarkino" });

    const res = await call("GET", "/admin/settings/site_title", admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().setting).toMatchObject({
      key: "site_title",
      label: "Site title",
      value: "Quarkino",
      overridden: false,
    });
  });

  it("S2 404 — a key that is not in the registry", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    expectError(await call("GET", "/admin/settings/no_such_key", admin.cookie), 404, "NOT_FOUND");
  });

  it("🔴 S3 — an auto-provisioned secret says that it is one, and is not served (#349)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });

    const res = await call("GET", "/admin/settings/content_preview_secret", admin.cookie);

    const setting = res.json().setting;
    expect(setting).toMatchObject({ overridable: false, isPublic: false, isSecret: true });
    expect(setting).not.toHaveProperty("value");
    expect(res.body).not.toContain("v1:");
  });

  it("S4 403/401 — an admin without settings:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "settings:manage");
    await seed("site_title");

    expectError(await call("GET", "/admin/settings/site_title", weak.cookie), 403, "FORBIDDEN");
    expect((await call("GET", "/admin/settings/site_title", undefined)).statusCode).toBe(401);
  });
});

describe("PATCH /admin/settings/{key} — changing a field", () => {
  it("🔴 F-044 — a declared key cannot be moved out of its group", async () => {
    // Moved into `general`, the instance's languages would be anybody's with
    // `settings:manage` from the next write on.
    await seed("i18n_active_locales", { group: "locales", value: JSON.stringify(["en", "fa"]) });
    const both = await asAdmin(app, ["settings:manage", "locales:manage"]);

    const moved = await call("PATCH", "/admin/settings/i18n_active_locales", both.cookie, {
      payload: { group: "general" },
    });

    expect(expectError(moved, 422, "VALIDATION_FAILED").details?.fieldKeys).toEqual({
      group: "settings.key_belongs_to_its_group",
    });
    await expectPersisted("setting", { key: "i18n_active_locales" }, { group: "locales" });
  });

  it("S1 200 — the new value is persisted and reads back (AC 1)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("greeting", { value: "hello" });

    const res = await call("PATCH", "/admin/settings/greeting", admin.cookie, {
      payload: { value: "goodbye", label: "Greeting" },
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted("setting", { key: "greeting" }, { value: "goodbye", label: "Greeting" });
    expect((await call("GET", "/admin/settings/greeting", admin.cookie)).json().setting.value).toBe(
      "goodbye",
    );
  });

  it("S2 422 — the value is re-validated against the type the row will HAVE, not the one it had", async () => {
    // Both directions, because a handler that validated against the existing
    // type would pass the first and fail the second, and one that validated
    // against nothing would pass both.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("threshold", { type: "TEXT", value: "some words" });

    const refused = await call("PATCH", "/admin/settings/threshold", admin.cookie, {
      payload: { type: "NUMBER", value: "still some words" },
    });
    const accepted = await call("PATCH", "/admin/settings/threshold", admin.cookie, {
      payload: { type: "NUMBER", value: 7 },
    });

    expectError(refused, 422, "VALIDATION_FAILED");
    expect(accepted.statusCode).toBe(200);
    await expectPersisted("setting", { key: "threshold" }, { type: "NUMBER", value: 7 });
  });

  it("S2b 422 — and against the CONFIG the row will have, not the one it had (#819)", async () => {
    // The same rule as S2, one level down. `body.config ?? existing.config`
    // validated the value against the OLD options while writing `config: null`
    // a line later — so the write was checked against a config that would not
    // exist the moment it landed.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("tone", {
      type: "SELECT",
      value: "warm",
      config: { options: [{ value: "warm", label: "Warm" }] },
    });

    const refused = await call("PATCH", "/admin/settings/tone", admin.cookie, {
      payload: { config: null, value: "warm" },
    });
    expectError(refused, 422, "VALIDATION_FAILED");
    // Nothing was written: the old config and the old value both stand.
    const kept = await prisma.setting.findUniqueOrThrow({ where: { key: "tone" } });
    expect(kept.config).not.toBeNull();
    expect(kept.value).toBe("warm");

    // Clearing the options and the value together is coherent, and works.
    const accepted = await call("PATCH", "/admin/settings/tone", admin.cookie, {
      payload: { type: "TEXT", config: null, value: "warm" },
    });
    expect(accepted.statusCode, accepted.body.slice(0, 200)).toBe(200);
    await expectPersisted("setting", { key: "tone" }, { type: "TEXT", config: null });
  });

  it("S3 404 — a key that is not in the registry, and nothing is created", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await call("PATCH", "/admin/settings/no_such_key", admin.cookie, {
      payload: { value: "x" },
    });

    expectError(res, 404, "NOT_FOUND");
    expect(await prisma.setting.count()).toBe(0);
  });

  it("S4 — a secret cannot be published, at the write OR at the read (AC 2)", async () => {
    // AC 2: a setting not on the public allowlist must never appear in the
    // public reads, "however it was written".
    //
    // 🔴 There was no allowlist. The public read was `findMany({ where: {
    // isPublic: true } })` and `isPublic` is an ordinary property of
    // `updateSettingBodySchema`, so "however it was written" described the
    // mechanism rather than excluding it: one PATCH put an auto-provisioned
    // instance secret's stored envelope into both anonymous surfaces. Measured
    // against the sharpest row in the registry, and the scope was real but
    // bounded — secret-box held, so what escaped was a ciphertext rather than a
    // token. Fixed in #810 by making the CODE the authority and the column a
    // hint.
    //
    // Both halves are asserted because they fail independently. The refusal
    // makes the panel honest; the read filter is what holds if a row reaches
    // `isPublic: true` by any other door — an older instance, a migration, a
    // direct UPDATE.
    const admin = await asAdmin(app, ["settings:manage"]);
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });

    const patched = await call("PATCH", "/admin/settings/content_preview_secret", admin.cookie, {
      payload: { isPublic: true },
    });
    expectFieldValidationError(patched, "isPublic");
    await expectPersisted("setting", { key: "content_preview_secret" }, { isPublic: false });

    // …and with the column forced true behind the API's back, the read still
    // refuses. This is the assertion that would have caught the original defect
    // even if the PATCH body had never carried `isPublic` at all.
    await prisma.setting.update({
      where: { key: "content_preview_secret" },
      data: { isPublic: true },
    });

    const settings = await call("GET", "/settings/", undefined);
    const config = await call("GET", "/config/", undefined);

    expect(settings.json().settings.frontend?.content_preview_secret).toBeUndefined();
    expect(settings.body).not.toContain("content_preview_secret");
    expect(config.body).not.toContain("content_preview_secret");
  });

  it("S4b — a non-secret key that is simply not on the allowlist is refused too", async () => {
    // The registry is not only about secrets. `PUBLIC_SETTING_KEYS` is the
    // declared boot payload, and a key nobody decided to publish is private by
    // default — which is the property that makes the NEXT secret-shaped row
    // safe before anybody notices it is one.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("security_lockout_minutes", { label: "Lockout", value: "15", group: "security" });

    const res = await call("PATCH", "/admin/settings/security_lockout_minutes", admin.cookie, {
      payload: { isPublic: true },
    });

    expectFieldValidationError(res, "isPublic");
    await expectPersisted("setting", { key: "security_lockout_minutes" }, { isPublic: false });
  });

  it("S4c — a key ON the allowlist is still publishable, and reaches the public read", async () => {
    // The refusal has to be a boundary rather than a wall: the storefront's own
    // fields are edited in this panel and published from it every day.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("tagline", { label: "Tagline", value: "Handmade", isPublic: false });

    const res = await call("PATCH", "/admin/settings/tagline", admin.cookie, {
      payload: { isPublic: true },
    });

    expect(res.statusCode).toBe(200);
    const settings = await call("GET", "/settings/", undefined);
    expect(settings.json().settings.general.tagline).toBe("Handmade");
  });

  it("S5 — writing a value over an auto-provisioned secret stores it as a secret", async () => {
    // 🔴 The endpoint validated against `type: TEXT` and stored exactly what it
    // was given, while `ensureDbSecret` read the same column expecting a
    // secret-box envelope. An operator editing `content_preview_secret` in a
    // form that gave no sign it was unlike the site title above it therefore
    // wedged it — and there was no path back, because the generate-if-absent
    // branch is guarded on EMPTY and the value was not empty, it was wrong. The
    // shape of it: deleting the row healed the instance, editing it did not,
    // and the difference was which of two adjacent buttons was pressed (#811).
    //
    // Encrypting on the way in rather than refusing the write, because an
    // operator sometimes has to set this to a value the storefront already
    // holds, and a refusal only moves the same act into a psql session with
    // none of the encryption.
    const admin = await asAdmin(app, ["settings:manage"]);
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });

    const res = await call("PATCH", "/admin/settings/content_preview_secret", admin.cookie, {
      payload: { value: "hunter2" },
    });

    expect(res.statusCode).toBe(200);
    // The column holds an envelope, not what was typed…
    const row = await prisma.setting.findUnique({ where: { key: "content_preview_secret" } });
    expect(row?.value).not.toBe("hunter2");
    expect(row?.value).toMatch(/^v1:/);
    // …and the provisioner reads back exactly the value the operator chose.
    const after = await ensureDbSecret("content_preview_secret", {
      label: "Preview",
      group: "frontend",
    });
    expect(after.value).toBe("hunter2");
    expect(after.generated).toBe(false);
  });

  it("S5b — the same write on an ordinary row stores the plaintext, untouched", async () => {
    // The encryption is keyed on the REGISTRY, not on the group or the type.
    // `site_title` is TEXT in a group beside `content_preview_secret`'s, and
    // encrypting it would make the storefront render a base64 blob — so this is
    // the assertion that the branch is narrow.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("site_title", { label: "Site title", value: "Quarkino" });

    const res = await call("PATCH", "/admin/settings/site_title", admin.cookie, {
      payload: { value: "Acme" },
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted("setting", { key: "site_title" }, { value: "Acme" });
  });

  it("S5c 🔴 — the operator-typed CAPTCHA secret is encrypted on the way in (#1108)", async () => {
    // Inverted, not deleted. This pinned the opposite: #811's first pass keyed
    // the encryption on "is this a secret" and would have caught this key,
    // which `getAntiAutomationConfig` handed to the provider verbatim — an
    // envelope there turns every protected sign-in into a provider rejection.
    // The exclusion was the cure for a reader that could not decrypt; #1108
    // gave it one (`openOperatorSecret`), so the key issued by somebody ELSE —
    // the one a leaked backup cannot be fixed by regenerating — is no longer
    // the one stored in the clear. The round trip to the provider is
    // `test/integration/anti-automation.test.ts`.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("security_captcha_secret", { label: "CAPTCHA secret", group: "security" });

    const res = await call("PATCH", "/admin/settings/security_captcha_secret", admin.cookie, {
      payload: { value: "provider-key" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("provider-key");
    const row = await prisma.setting.findUniqueOrThrow({
      where: { key: "security_captcha_secret" },
    });
    expect(String(row.value)).toMatch(/^v1:/);
    expect(String(row.value)).not.toContain("provider-key");
  });

  it("🔴 #349 — a secret says that it is one and whether it is set; its envelope is not answered", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });
    await seed("security_captcha_secret", {
      label: "CAPTCHA secret",
      group: "security",
      value: "",
    });
    await seed("site_title", { label: "Site title", value: "Quarkino" });

    const list = await call("GET", "/admin/settings?pageSize=100", admin.cookie);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.body).not.toContain("v1:");
    const row = (key: string) =>
      (list.json().settings as { key: string }[]).find((setting) => setting.key === key)!;
    expect(row("content_preview_secret")).toMatchObject({
      isSecret: true,
      isSet: true,
      clearable: false,
    });
    expect(row("content_preview_secret")).not.toHaveProperty("value");
    expect(row("content_preview_secret")).not.toHaveProperty("instanceValue");
    expect(row("security_captcha_secret")).toMatchObject({ isSet: false, clearable: true });
    expect(row("site_title")).toMatchObject({ isSecret: false, value: "Quarkino" });

    // A form that saves what it read leaves the secret as it was.
    const before = await prisma.setting.findUniqueOrThrow({
      where: { key: "content_preview_secret" },
    });
    const res = await call("PATCH", "/admin/settings/content_preview_secret", admin.cookie, {
      payload: { sortOrder: 3 },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain("v1:");
    const after = await prisma.setting.findUniqueOrThrow({
      where: { key: "content_preview_secret" },
    });
    expect(after.value).toBe(before.value);
  });

  it("S6 — the instance's edit and a company's answer are different acts in the log (AC 4)", async () => {
    // A tenant answering a key differently is not the instance changing its
    // mind, and an audit that could not tell them apart would make the overlay
    // invisible to anybody reading the log afterwards.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("lead_notification_emails", { group: "notifications", value: "ops@example.test" });
    const { actor, organization } = await operatorIn(`acme_${unique()}`);

    await call("PATCH", "/admin/settings/lead_notification_emails", admin.cookie, {
      payload: { value: "instance@example.test" },
    });
    await call("PATCH", "/admin/settings/lead_notification_emails", actor.cookie, {
      payload: { value: "acme@example.test" },
      headers: { "x-organization": organization.key },
    });

    expect(await auditActions("lead_notification_emails")).toEqual([
      "setting.update",
      "setting.override",
    ]);
  });

  it("S7 403/401 — an admin without settings:manage, and no session, change nothing", async () => {
    const weak = await asAdminWithout(app, "settings:manage");
    await seed("greeting", { value: "hello" });

    expectError(
      await call("PATCH", "/admin/settings/greeting", weak.cookie, { payload: { value: "x" } }),
      403,
      "FORBIDDEN",
    );
    expect(
      (await call("PATCH", "/admin/settings/greeting", undefined, { payload: { value: "x" } }))
        .statusCode,
    ).toBe(401);
    await expectPersisted("setting", { key: "greeting" }, { value: "hello" });
  });
});

describe("DELETE /admin/settings/{key} — retiring a field", () => {
  it("S1 204 — the row is gone, and the read agrees", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("obsolete");

    const res = await call("DELETE", "/admin/settings/obsolete", admin.cookie);

    expect(res.statusCode).toBe(204);
    await expectGone("setting", { key: "obsolete" });
    expectError(await call("GET", "/admin/settings/obsolete", admin.cookie), 404, "NOT_FOUND");
  });

  it("🔴 S2 — deleting a configured key returns its reader to the shipped default (AC 3)", async () => {
    // The criterion's worry is that a delete leaves a reader with `undefined`
    // and a feature with no answer. It does not: every reader in
    // `src/services/settings/` clamps a missing value to a constant it owns, so
    // the failure mode of a deleted row is the shipped behaviour rather than a
    // crash.
    //
    // Asserted through the reader rather than the row, because "the row is
    // gone" is the thing that would still be true if the reader did break.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("gated_download_ttl_hours", { group: "media", type: "NUMBER", value: 3 });
    expect((await getGatedDownloadPolicy()).ttlMs).toBe(3 * 60 * 60 * 1000);

    expect(
      (await call("DELETE", "/admin/settings/gated_download_ttl_hours", admin.cookie)).statusCode,
    ).toBe(204);

    // 24 hours — `DEFAULT_GATED_DOWNLOAD_TTL_HOURS`, not undefined and not zero.
    expect((await getGatedDownloadPolicy()).ttlMs).toBe(24 * 60 * 60 * 1000);
  });

  it("S3 404 — an unknown key, and a second delete of the same key", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("obsolete");

    expectError(await call("DELETE", "/admin/settings/nope", admin.cookie), 404, "NOT_FOUND");
    await call("DELETE", "/admin/settings/obsolete", admin.cookie);
    expectError(await call("DELETE", "/admin/settings/obsolete", admin.cookie), 404, "NOT_FOUND");
  });

  it("🔴 S4 — deleting an auto-provisioned secret rotates it, silently", async () => {
    // The counterpart to the PATCH above, and the gentler half: because the row
    // is absent rather than corrupt, `ensureDbSecret` takes its
    // generate-if-absent branch and the instance heals itself. What it cannot
    // heal is everyone holding the OLD secret — a storefront configured with
    // the previous preview token starts being refused, with nothing in the
    // system saying why. A rotation nobody asked for still reads as a rotation.
    const admin = await asAdmin(app, ["settings:manage"]);
    const before = await ensureDbSecret("revalidate_webhook_secret", {
      label: "Revalidate",
      group: "frontend",
    });

    expect(
      (await call("DELETE", "/admin/settings/revalidate_webhook_secret", admin.cookie)).statusCode,
    ).toBe(204);
    await expectGone("setting", { key: "revalidate_webhook_secret" });

    const after = await ensureDbSecret("revalidate_webhook_secret", {
      label: "Revalidate",
      group: "frontend",
    });
    expect(after.generated).toBe(true);
    expect(after.value).not.toBe(before.value);
  });

  it("S5 — the delete is audited as its own act (AC 4)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("obsolete");

    await call("DELETE", "/admin/settings/obsolete", admin.cookie);

    expect(await auditActions("obsolete")).toEqual(["setting.delete"]);
  });

  it("S6 403/401 — an admin without settings:manage, and no session, and the row survives", async () => {
    const weak = await asAdminWithout(app, "settings:manage");
    await seed("obsolete");

    expectError(await call("DELETE", "/admin/settings/obsolete", weak.cookie), 403, "FORBIDDEN");
    expect((await call("DELETE", "/admin/settings/obsolete", undefined)).statusCode).toBe(401);
    await expectPersisted("setting", { key: "obsolete" }, { key: "obsolete" });
  });
});

describe("DELETE /admin/settings/{key}/override — dropping a company's answer", () => {
  /**
   * The round-trip this endpoint exists for — override, clear, follow the
   * instance again — is `setting-overrides.test.ts`'s subject and is not
   * repeated here. What follows is the refusal surface it does not cover.
   */

  it("🔴 S1 403 — at the instance there is nothing to clear, and it says so", async () => {
    // Not a 404. A 404 would read as "no such setting" and send an operator
    // looking for a key that is right there; the mistake is that they are not
    // acting inside a company, and only the 403 can say that.
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("lead_notification_emails", { group: "notifications" });

    const res = await call(
      "DELETE",
      "/admin/settings/lead_notification_emails/override",
      admin.cookie,
    );

    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(String(envelope.message)).toMatch(/instance/i);
  });

  it("S2 404 — inside a company, a key with no override of its own", async () => {
    const { actor, organization } = await operatorIn(`acme_${unique()}`);
    await seed("lead_notification_emails", { group: "notifications", value: "ops@example.test" });

    const res = await call(
      "DELETE",
      "/admin/settings/lead_notification_emails/override",
      actor.cookie,
      { headers: { "x-organization": organization.key } },
    );

    expectError(res, 404, "NOT_FOUND");
  });

  it("S3 404 — inside a company, a key that is not in the registry at all", async () => {
    const { actor, organization } = await operatorIn(`acme_${unique()}`);

    const res = await call("DELETE", "/admin/settings/no_such_key/override", actor.cookie, {
      headers: { "x-organization": organization.key },
    });

    expectError(res, 404, "NOT_FOUND");
  });

  it("S4 200 — clearing is audited as its own act, distinct from an edit (AC 4)", async () => {
    const { actor, organization } = await operatorIn(`acme_${unique()}`);
    await seed("lead_notification_emails", { group: "notifications", value: "ops@example.test" });
    await call("PATCH", "/admin/settings/lead_notification_emails", actor.cookie, {
      payload: { value: "acme@example.test" },
      headers: { "x-organization": organization.key },
    });

    const res = await call(
      "DELETE",
      "/admin/settings/lead_notification_emails/override",
      actor.cookie,
      { headers: { "x-organization": organization.key } },
    );

    expect(res.statusCode).toBe(200);
    expect(await prisma.organizationSetting.count()).toBe(0);
    expect(await auditActions("lead_notification_emails")).toEqual([
      "setting.override",
      "setting.override_clear",
    ]);
  });

  it("S5 403/401 — an admin without settings:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "settings:manage");

    expectError(
      await call("DELETE", "/admin/settings/site_title/override", weak.cookie),
      403,
      "FORBIDDEN",
    );
    expect(
      (await call("DELETE", "/admin/settings/site_title/override", undefined)).statusCode,
    ).toBe(401);
  });
});

describe("🔒 publishable — the panel is told which isPublic toggles can work (#1107)", () => {
  /*
   * Since #810 the registry answers two questions about every key, and the DTO
   * reported one: `overridable`. The other — may this key be served to
   * anonymous callers at all — the panel found out by flipping the toggle and
   * being refused afterwards, on roughly 166 of ~200 rows. `publishable` is the
   * answer, sent up front, exactly as `overridable` is.
   */
  type Row = { key: string; publishable: boolean; isPublic: boolean };

  const everyRow = async (cookie: string): Promise<Row[]> => {
    const rows: Row[] = [];
    for (let page = 1; ; page += 1) {
      const res = await call("GET", `/admin/settings/?page=${page}&pageSize=100`, cookie);
      expect(res.statusCode, res.body).toBe(200);
      rows.push(...(res.json().settings as Row[]));
      if (rows.length >= res.json().total) return rows;
    }
  };

  it("AC 1–3 — every row carries it, true exactly for the allow-list's keys that are not secrets", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const secrets = secretSettingKeys();
    // The oracle is written from the two DECLARATIONS, not from the function
    // the mapper calls, so a mapper that asked the wrong question fails here.
    const expected = new Map<string, boolean>();
    for (const key of PUBLIC_SETTING_KEYS) expected.set(key, !secrets.includes(key));
    for (const key of secrets) expected.set(key, false);
    expected.set("security_lockout_minutes", false); // on neither list
    for (const key of expected.keys()) await seed(key);

    const rows = await everyRow(admin.cookie);
    const got = new Map(rows.map((row) => [row.key, row.publishable]));
    // 🔒 A boolean on every row: whether the key MAY be public, nothing about its value.
    expect(rows.every((row) => typeof row.publishable === "boolean")).toBe(true);
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(expected));

    // AC 2 — a SECRET, specifically, not only an unlisted key.
    expect(got.get("content_preview_secret")).toBe(false);
    // AC 3 — and an ordinary storefront field.
    expect(got.get("tagline")).toBe(true);
  });

  it("AC 4 — on the single read", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("tagline");
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });
    const open = await call("GET", "/admin/settings/tagline", admin.cookie);
    const closed = await call("GET", "/admin/settings/content_preview_secret", admin.cookie);
    expect(open.json().setting.publishable).toBe(true);
    expect(closed.json().setting.publishable).toBe(false);
  });

  it("AC 4 — on the create response (201)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await call("POST", "/admin/settings/", admin.cookie, {
      payload: { key: "tagline", group: "general", label: "Tagline", type: "TEXT" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().setting.publishable).toBe(true);

    const unlisted = await call("POST", "/admin/settings/", admin.cookie, {
      payload: { key: `k_${unique()}`, group: "general", label: "Unlisted", type: "TEXT" },
    });
    expect(unlisted.statusCode, unlisted.body).toBe(201);
    expect(unlisted.json().setting.publishable).toBe(false);
  });

  it("AC 4 — on the update response (200)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await seed("tagline");
    await seed("security_lockout_minutes", { value: "15", group: "security" });
    const open = await call("PATCH", "/admin/settings/tagline", admin.cookie, {
      payload: { value: "Handmade" },
    });
    const closed = await call("PATCH", "/admin/settings/security_lockout_minutes", admin.cookie, {
      payload: { value: "20" },
    });
    expect(open.statusCode, open.body).toBe(200);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(open.json().setting.publishable).toBe(true);
    expect(closed.json().setting.publishable).toBe(false);
  });

  it("AC 5 — it is an affordance, not the enforcement: a false row is still refused", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });
    const read = await call("GET", "/admin/settings/content_preview_secret", admin.cookie);
    expect(read.json().setting.publishable).toBe(false);

    const res = await call("PATCH", "/admin/settings/content_preview_secret", admin.cookie, {
      payload: { isPublic: true },
    });
    expectFieldValidationError(res, "isPublic");
    await expectPersisted("setting", { key: "content_preview_secret" }, { isPublic: false });
  });
});
