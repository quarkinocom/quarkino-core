import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asBareAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

/**
 * The discard endpoint's HTTP contract (M61 T61.4). The verdict mechanics live
 * in `test/integration/suggestion-quality.test.ts`; this file pins the gate,
 * the strict body (#530), and that another operator's ledger row answers as a
 * made-up id does.
 */
describe("POST /admin/assist/suggestions/discard", () => {
  /** A ledger row as an assist run writes it, without the provider machinery. */
  const usageRowFor = (
    actorId: string,
    actionKey: string | null = "draft_description",
    purpose = "assist",
  ) =>
    prisma.modelUsage.create({
      data: {
        purpose,
        actionKey,
        providerKey: "fake",
        actorId,
        actorKind: "ADMIN",
        units: 120,
        unitKind: "tokens",
        costMinor: 240,
        currencyCode: "EUR",
        outcome: "OK",
        answerDigests: ["0123456789abcdef"],
      },
    });

  it("records the discard on the caller's own row", async () => {
    const admin = await asAdmin(app);
    const row = await usageRowFor(admin.id);
    const res = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: admin.cookie },
      payload: { usageId: row.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ verdict: "discarded" });
    const updated = await prisma.modelUsage.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.verdict).toBe("discarded");
    expect(updated.outcome).toBe("OK");
  });

  it("answers another operator's row and a made-up id identically, with 404", async () => {
    const owner = await asAdmin(app);
    const caller = await asAdmin(app);
    const row = await usageRowFor(owner.id);
    const foreign = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: caller.cookie },
      payload: { usageId: row.id },
    });
    expect(foreign.statusCode).toBe(404);
    // The owner's row is untouched by the refused attempt.
    const untouched = await prisma.modelUsage.findUniqueOrThrow({ where: { id: row.id } });
    expect(untouched.verdict).toBeNull();

    const madeUp = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: caller.cookie },
      payload: { usageId: "cmnope00000000000000000000" },
    });
    expect(madeUp.statusCode).toBe(404);
    // Existing-but-foreign and never-existed are indistinguishable.
    expect(foreign.json().error.code).toBe(madeUp.json().error.code);
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    // Added by T30.84 (#564): the gate scenario below proves 403 for an
    // authenticated admin, which says nothing about an unauthenticated one.
    const none = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      payload: { usageId: "x" },
    });
    expect(none.statusCode).toBe(401);
    const garbage = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: "access_token=not-a-real-token" },
      payload: { usageId: "x" },
    });
    expect(garbage.statusCode).toBe(401);
  });

  it("refuses a loose body (#530) — before the gate, which needs the row the body names", async () => {
    // 🔴 This asserted a 403 for a bare admin with NO body until #1105: the
    // blanket `content.*.edit` hook was `onRequest` and ran before validation.
    // The gate is now the capability of the action that produced the row, so
    // there is nothing to gate on until the body has named one — the same
    // order run and accept have had since #1001. The schema is in the public
    // contract, so validating first tells nobody anything new.
    const bare = await asBareAdmin(app);
    const unnamed = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: bare.cookie },
      payload: {},
    });
    expect(unnamed.statusCode).toBe(400);

    const admin = await asAdmin(app);
    const missing = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    const extra = await app.inject({
      method: "POST",
      url: "/admin/assist/suggestions/discard",
      headers: { cookie: admin.cookie },
      payload: { usageId: "x", verdict: "accepted" },
    });
    // The verdict is DERIVED server-side; a body claiming one is refused.
    expect(extra.statusCode).toBe(400);
  });

  describe("🔒 the gate is the capability of the action that produced the answer (#1105)", () => {
    const discard = (cookie: string, usageId: string) =>
      app.inject({
        method: "POST",
        url: "/admin/assist/suggestions/discard",
        headers: { cookie },
        payload: { usageId },
      });

    it("AC 1 — a media operator discards the describe_image suggestion they ran", async () => {
      // Refused by the blanket `content.*.edit` hook before #1105, while the
      // same operator could run and accept the action (#1001).
      const media = await asAdminWithCapability(app, ["media:manage"]);
      for (const action of ["describe_image", "propose_alt_text"]) {
        const row = await usageRowFor(
          media.id,
          action,
          action === "describe_image" ? "vision" : "assist",
        );
        const res = await discard(media.cookie, row.id);
        expect(res.statusCode, `${action}: ${res.body}`).toBe(200);
        const updated = await prisma.modelUsage.findUniqueOrThrow({ where: { id: row.id } });
        expect(updated.verdict).toBe("discarded");
      }
    });

    it("AC 2 + AC 4 — the right the action declares, in both directions, refused as run refuses it", async () => {
      const media = await asAdminWithCapability(app, ["media:manage"]);
      const editor = await asAdminWithCapability(app, ["content:manage"]);
      const cases = [
        { who: media, action: "draft_description", allowed: false },
        { who: editor, action: "describe_image", allowed: false },
        { who: editor, action: "draft_description", allowed: true },
      ];
      for (const { who, action, allowed } of cases) {
        const row = await usageRowFor(who.id, action);
        const res = await discard(who.cookie, row.id);
        if (allowed) {
          expect(res.statusCode, `${action}`).toBe(200);
          continue;
        }
        expect(res.statusCode, `${action}`).toBe(403);
        // AC 4 — the same refusal the run door gives this operator for this
        // action, word for word, so the two cannot tell the panel different things.
        const run = await app.inject({
          method: "POST",
          url: `/admin/assist/actions/${action}/run`,
          headers: { cookie: who.cookie },
          payload: { entryId: "cmzzzzzzzzzzzzzzzzzzzzzzz" },
        });
        expect(run.statusCode).toBe(403);
        expect(res.json().error).toEqual(run.json().error);
        // And the refused discard wrote nothing.
        const untouched = await prisma.modelUsage.findUniqueOrThrow({ where: { id: row.id } });
        expect(untouched.verdict).toBeNull();
      }
    });

    it("AC 3 — a row that is not the caller's assist answer is the same 404, whatever else it is", async () => {
      // A made-up id, another operator's row, the caller's own TRANSLATION row
      // (no action, so no capability to ask) and the caller's own row for an
      // action that has left the registry — all one refusal, so the 403 above
      // can only ever describe the caller's own call.
      const editor = await asAdminWithCapability(app, ["content:manage"]);
      const other = await asAdmin(app);
      const refusals = [
        await discard(editor.cookie, "cmnope00000000000000000000"),
        await discard(editor.cookie, (await usageRowFor(other.id)).id),
        await discard(editor.cookie, (await usageRowFor(editor.id, null, "translation")).id),
        await discard(editor.cookie, (await usageRowFor(editor.id, "retired_action")).id),
      ];
      for (const res of refusals) {
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toEqual(refusals[0]!.json().error);
      }
    });

    it("AC 5 — no assist route carries a blanket permission hook", () => {
      // Structural, because the regression it guards is one line: a hook added
      // back "to be safe" in front of the per-action check is exactly how the
      // media actions became unreachable the first time (#1001).
      const source = readFileSync(
        join(import.meta.dirname, "../../../src/routes/admin/assist.routes.ts"),
        "utf8",
      );
      expect(source).not.toMatch(/requirePermission\s*\(/);
      expect(source).not.toMatch(/onRequest\s*:/);
    });
  });
});
