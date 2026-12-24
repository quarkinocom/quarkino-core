import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { join } from "node:path";
import { asAdmin, asAdminWithout, asOperatorIn } from "../../helpers/actors.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * `PUT` and `DELETE /admin/i18n/messages/{locale}/{key}` (#20 D14, ADR D-012
 * C): an operator's replacement for one sentence of the catalogues, and its
 * removal, and the history restore that puts a removed text back.
 *
 * The keys overridden here are this surface's own (`message_override.*`), so
 * an override can be watched answering through the same app: a PUT of a blank
 * message is refused with `message_override.blank`, resolved in the request's
 * language, so overriding that key changes the next refusal's text.
 */

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { loadMessageOverrides } =
  await import("../../../src/services/i18n/message-override-runtime.js");
const { readMessageOverrideStamp } =
  await import("../../../src/lib/cache/message-override-stamp.js");
const { digestOf } = await import("../../../src/services/i18n/message-override-rules.js");
const { baseMessage } = await import("../../../src/i18n/message-catalog.js");

const BLANK = "message_override.blank";
const TOO_LONG = "message_override.too_long";
const url = (locale: string, key: string) => `/admin/i18n/messages/${locale}/${key}`;

let app: FastifyInstance;
beforeAll(async () => {
  // The fixture directory brings German, known and not enabled.
  app = await buildApp({ localesDir: join(import.meta.dirname, "../../fixtures/locales") });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  // The truncation is invisible to the snapshot; reload it, as a process would.
  await loadMessageOverrides();
});

const put = (
  cookie: string | undefined,
  locale: string,
  key: string,
  payload: unknown,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method: "PUT",
    url: url(locale, key),
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    payload: payload as object,
  });

const remove = (cookie: string | undefined, locale: string, key: string) =>
  app.inject({ method: "DELETE", url: url(locale, key), headers: cookie ? { cookie } : {} });

describe("PUT /admin/i18n/messages/{locale}/{key} — override one sentence", () => {
  it("S1 200 — the override is stored, answered, audited, recorded, and every reader of the language sees it", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    const before = await readMessageOverrideStamp();
    const res = await put(operator.cookie, "fa", BLANK, { message: "  متن را بنویسید.  " });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toMatchObject({
      key: BLANK,
      unit: "kernel",
      locale: "fa",
      effective: "متن را بنویسید.",
      state: "overridden",
      placeholders: [],
      override: { message: "متن را بنویسید.", updatedById: operator.id },
    });
    expect(res.json().override.updatedBy).toMatchObject({ id: operator.id, deleted: false });

    await expectPersisted(
      "messageOverride",
      { locale: "fa", key: BLANK },
      {
        message: "متن را بنویسید.",
        baseDigest: digestOf(baseMessage("fa", BLANK)!),
        organizationId: null,
        createdById: operator.id,
      },
    );
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "message_override.set" },
    });
    expect(audit).toMatchObject({ targetType: "message_override", targetId: `fa:${BLANK}` });
    expect(audit.metadata).toMatchObject({ before: null, after: "متن را بنویسید." });
    await expectRowCount(
      "changeRecord",
      { targetType: "message_override", targetId: `fa:${BLANK}` },
      1,
    );
    // The other processes are told: the stamp moved.
    expect(await readMessageOverrideStamp()).not.toBe(before);

    // And this process answers with it at once: the next refusal of a blank
    // message, in Persian, is the operator's sentence; in English it is not.
    const fa = await put(
      operator.cookie,
      "fa",
      BLANK,
      { message: "   " },
      { "accept-language": "fa" },
    );
    expect(expectError(fa, 422, "VALIDATION_FAILED").message).toBe("متن را بنویسید.");
    const en = await put(
      operator.cookie,
      "fa",
      BLANK,
      { message: "   " },
      { "accept-language": "en" },
    );
    expect(expectError(en, 422, "VALIDATION_FAILED").message).toBe(baseMessage("en", BLANK));
  });

  it("S2 200 — the same text again changes nothing: no audit row, no history, the stamp stays", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await put(operator.cookie, "en", BLANK, { message: "Write something." });
    const stamp = await readMessageOverrideStamp();
    const again = await put(operator.cookie, "en", BLANK, { message: "Write something. " });
    expect(again.statusCode).toBe(200);
    expect(again.json().state).toBe("overridden");
    await expectRowCount("auditLog", { action: "message_override.set" }, 1);
    await expectRowCount("changeRecord", { targetType: "message_override" }, 1);
    expect(await readMessageOverrideStamp()).toBe(stamp);
  });

  it("S3 200 — a replacement keeps one row, and the audit says what it was and what it is", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await put(operator.cookie, "en", TOO_LONG, { message: "At most {max} letters." });
    const res = await put(operator.cookie, "en", TOO_LONG, {
      message: "No more than {max}, please.",
    });
    expect(res.json()).toMatchObject({
      effective: "No more than {max}, please.",
      state: "overridden",
    });
    await expectRowCount("messageOverride", {}, 1);
    const last = await prisma.auditLog.findFirstOrThrow({
      where: { action: "message_override.set" },
      orderBy: { createdAt: "desc" },
    });
    expect(last.metadata).toMatchObject({
      before: "At most {max} letters.",
      after: "No more than {max}, please.",
    });
  });

  it("🔴 S4 422 — a placeholder missing, added or renamed loses the sentence its data; nothing is stored", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    for (const message of ["Too long.", "At most {max} of {count}.", "At most {limit}."]) {
      const envelope = expectError(
        await put(operator.cookie, "fa", TOO_LONG, { message }),
        422,
        "VALIDATION_FAILED",
      );
      expect(envelope.key).toBe("message_override.placeholders");
      expect(envelope.details?.fieldKeys).toEqual({ message: "message_override.placeholders" });
    }
    // The order may differ: Persian word order is not English word order.
    const reordered = await put(operator.cookie, "fa", "message_override.placeholders", {
      message: "{given} دارد، ولی {expected} لازم است.",
    });
    expect(reordered.statusCode, reordered.body.slice(0, 200)).toBe(200);
    await expectRowCount("messageOverride", { key: TOO_LONG }, 0);
  });

  it("🔴 S5 422 — markup the base does not carry is refused", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    for (const message of ["<b>Write</b> something.", "Write > nothing."]) {
      const envelope = expectError(
        await put(operator.cookie, "en", BLANK, { message }),
        422,
        "VALIDATION_FAILED",
      );
      expect(envelope.key).toBe("message_override.markup");
    }
    // A base that has them may keep them: the markup message itself names < and >.
    const own = await put(operator.cookie, "en", "message_override.markup", {
      message: "No < or > in a message.",
    });
    expect(own.statusCode).toBe(200);
    await expectRowCount("messageOverride", { key: BLANK }, 0);
  });

  it("S6 422 — a key not in the en baseline, or a language this build does not know; a known language that is off is allowed", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    expect(
      expectError(
        await put(operator.cookie, "fa", "nothing.here", { message: "x" }),
        422,
        "VALIDATION_FAILED",
      ).key,
    ).toBe("message_override.unknown_key");
    expect(
      expectError(
        await put(operator.cookie, "xx", BLANK, { message: "x" }),
        422,
        "VALIDATION_FAILED",
      ).key,
    ).toBe("message_override.unknown_locale");
    // German is known (the directory) and not enabled: a translation can be
    // prepared before the language is switched on.
    const german = await put(operator.cookie, "de", BLANK, { message: "Bitte etwas schreiben." });
    expect(german.statusCode, german.body.slice(0, 200)).toBe(200);
    expect(german.json()).toMatchObject({ base: null, state: "overridden" });
    await expectRowCount("messageOverride", {}, 1);
  });

  it("S7 422 / 400 — blank after trimming, longer than 1,000 characters, or not a string", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    expect(
      expectError(
        await put(operator.cookie, "en", BLANK, { message: "   " }),
        422,
        "VALIDATION_FAILED",
      ).key,
    ).toBe("message_override.blank");
    const long = expectError(
      await put(operator.cookie, "en", BLANK, { message: "a".repeat(1001) }),
      422,
      "VALIDATION_FAILED",
    );
    expect(long.key).toBe("message_override.too_long");
    expect(
      (await put(operator.cookie, "en", BLANK, { message: ` ${"a".repeat(1000)} ` })).statusCode,
    ).toBe(200);
    expectValidationError(await put(operator.cookie, "en", BLANK, {}), "message");
    expectError(
      await put(operator.cookie, "en", BLANK, { message: "x", extra: 1 }),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S8 422 — the 5,001st override is refused; replacing one of the 5,000 is not", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await prisma.messageOverride.createMany({
      data: Array.from({ length: 5000 }, (_, index) => ({
        locale: "fa",
        key: `filler.key_${index}`,
        message: "x",
        baseDigest: "-",
      })),
    });
    const envelope = expectError(
      await put(operator.cookie, "fa", BLANK, { message: "x" }),
      422,
      "VALIDATION_FAILED",
    );
    expect(envelope.key).toBe("message_override.limit");
    await prisma.messageOverride.update({
      where: {
        id: (await prisma.messageOverride.findFirstOrThrow({ where: { key: "filler.key_0" } })).id,
      },
      data: { key: BLANK },
    });
    expect((await put(operator.cookie, "fa", BLANK, { message: "y" })).statusCode).toBe(200);
    await expectRowCount("messageOverride", {}, 5000);
  });

  it("🔒 S9 401 / 403 — no session, no messages:manage, or acting inside a company", async () => {
    expect((await put(undefined, "fa", BLANK, { message: "x" })).statusCode).toBe(401);
    const editor = await asAdminWithout(app, "messages:manage");
    expectError(await put(editor.cookie, "fa", BLANK, { message: "x" }), 403, "FORBIDDEN");
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const tenant = await asOperatorIn(app, company, ["messages:manage"]);
    const res = await put(tenant.cookie, "fa", BLANK, { message: "x" }, tenant.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("message_override.instance_only");
    await expectRowCount("messageOverride", {}, 0);
  });
  it("🔴 S10 200 — two first writes of one key race, and the one that loses at the index replaces the winner", async () => {
    // A rendezvous, not a delay: another writer's insert is held uncommitted,
    // so the PUT finds no row, inserts, and waits on the unique index. Once
    // Postgres shows that wait, the other writer commits and the PUT's insert
    // fails. Without the retry it answers 500.
    const operator = await asAdmin(app, ["messages:manage"]);
    const base = baseMessage("fa", BLANK)!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const held = new Promise<void>((resolve) => (inserted = resolve));
    const other = prisma.$transaction(
      async (tx) => {
        await tx.messageOverride.create({
          data: { locale: "fa", key: BLANK, message: "اول", baseDigest: digestOf(base) },
        });
        inserted();
        await gate;
      },
      { timeout: 20_000 },
    );
    await held;
    const response = put(operator.cookie, "fa", BLANK, { message: "دوم" });
    let waiting = 0;
    for (let tries = 0; tries < 100 && waiting === 0; tries++) {
      const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_locks WHERE NOT granted AND locktype = 'transactionid'`;
      waiting = Number(row!.n);
      if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(waiting, "the PUT never reached the index").toBeGreaterThan(0);
    release();
    await other;
    const res = await response;
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().override.message).toBe("دوم");
    await expectRowCount("messageOverride", {}, 1);
    await expectPersisted("messageOverride", { locale: "fa", key: BLANK }, { message: "دوم" });
  });
});

describe("DELETE /admin/i18n/messages/{locale}/{key} — bring the base back", () => {
  it("S1 200 — the override goes, the base answers, the removal is audited; a second removal is 404", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await put(operator.cookie, "fa", BLANK, { message: "متن را بنویسید." });
    const res = await remove(operator.cookie, "fa", BLANK);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({
      state: "base",
      override: null,
      effective: baseMessage("fa", BLANK),
    });
    await expectRowCount("messageOverride", {}, 0);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "message_override.removed" },
    });
    expect(audit.metadata).toMatchObject({ before: "متن را بنویسید.", after: null });
    const fa = await put(
      operator.cookie,
      "fa",
      BLANK,
      { message: "  " },
      { "accept-language": "fa" },
    );
    expect(expectError(fa, 422, "VALIDATION_FAILED").message).toBe(baseMessage("fa", BLANK));

    expect(expectError(await remove(operator.cookie, "fa", BLANK), 404, "NOT_FOUND").key).toBe(
      "message_override.not_found",
    );
  });

  it("S2 — an orphaned override, whose key left the catalogue, can still be removed", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await prisma.messageOverride.create({
      data: { locale: "fa", key: "gone.key", message: "x", baseDigest: "-" },
    });
    expect((await remove(operator.cookie, "fa", "gone.key")).statusCode).toBe(200);
    await expectRowCount("messageOverride", {}, 0);
  });

  it("🔒 S3 403 — a company's operator cannot remove one", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await put(operator.cookie, "fa", BLANK, { message: "x" });
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const tenant = await asOperatorIn(app, company, ["messages:manage"]);
    const res = await app.inject({
      method: "DELETE",
      url: url("fa", BLANK),
      headers: tenant.headers,
    });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("message_override.instance_only");
    await expectRowCount("messageOverride", {}, 1);
  });
});

describe("POST /admin/history/message_override/{locale:key}/restore — put a text back", () => {
  const restore = (cookie: string, targetId: string, changeRecordId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/history/message_override/${encodeURIComponent(targetId)}/restore`,
      headers: { cookie },
      payload: { changeRecordId },
    });

  it("a removal is undone, and a replacement rolled back, each as a new RESTORE change", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    const target = `fa:${BLANK}`;
    await put(operator.cookie, "fa", BLANK, { message: "نخست." });
    await put(operator.cookie, "fa", BLANK, { message: "دوم." });
    const replaced = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "message_override", targetId: target, operation: "UPDATE" },
    });
    const back = await restore(operator.cookie, target, replaced.id);
    expect(back.statusCode, back.body.slice(0, 300)).toBe(200);
    await expectPersisted("messageOverride", { key: BLANK }, { message: "نخست." });

    await remove(operator.cookie, "fa", BLANK);
    const removal = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "message_override", targetId: target, operation: "DELETE" },
    });
    expect((await restore(operator.cookie, target, removal.id)).statusCode).toBe(200);
    await expectPersisted("messageOverride", { key: BLANK }, { message: "نخست." });
    await expectRowCount("changeRecord", { targetId: target, operation: "RESTORE" }, 2);
    // And the process answers with the restored text at once.
    const fa = await put(
      operator.cookie,
      "fa",
      BLANK,
      { message: " " },
      { "accept-language": "fa" },
    );
    expect(expectError(fa, 422, "VALIDATION_FAILED").message).toBe("نخست.");
  });

  it("🔴 a recorded text the rules refuse now is not put back", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    const target = `fa:${TOO_LONG}`;
    await put(operator.cookie, "fa", TOO_LONG, { message: "حداکثر {max}." });
    await remove(operator.cookie, "fa", TOO_LONG);
    // Rewrite what the history holds, as a base change would leave it:
    // a text whose placeholders no longer match.
    const removal = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "message_override", targetId: target, operation: "DELETE" },
      include: { fields: true },
    });
    await prisma.changeField.updateMany({
      where: { changeRecordId: removal.id, field: "message" },
      data: { oldValue: "حداکثر {limit}." },
    });
    const res = await restore(operator.cookie, target, removal.id);
    expect(expectError(res, 409, "CONFLICT").key).toBe("history.value_no_longer_valid");
    await expectRowCount("messageOverride", {}, 0);
  });
});
