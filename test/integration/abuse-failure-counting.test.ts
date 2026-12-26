import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-260: every declared sensitive action has failures that are counted.
 *
 * Until this, only the sign-in record and the reaction controller counted, so
 * six of the eight thresholds an operator was shown could never trip. A route
 * now names the statuses that are failures of its actions
 * (`abuseFailureStatuses`), and one response hook counts them; a declined
 * redirect-gateway payment is counted where it comes back.
 */

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const gatewayReturn = vi.hoisted(() => ({
  status: "failed" as "failed" | "confirmed" | "pending",
}));
vi.mock("../../src/services/payments/payment-return.service.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/services/payments/payment-return.service.js")>();
  return {
    ...original,
    completeGatewayReturn: vi.fn(async () => ({
      status: gatewayReturn.status,
      transaction: null,
    })),
  };
});

const { buildApp } = await import("../../src/app.js");
const { setFeature } = await import("../helpers/features.js");
const { asAdmin } = await import("../helpers/actors.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const gate = await import("../../src/plugins/abuse-gate.js");
const { SENSITIVE_ACTIONS, sensitiveActionPolicy } =
  await import("../../src/services/security/sensitive-actions.js");

const ATTACKER = "203.0.113.91";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await gate.blockSnapshot();
  vi.clearAllMocks();
  gatewayReturn.status = "failed";
});

/** The failures counted for one action, across every window. */
async function counted(action: string): Promise<number> {
  const rows = await prisma.abuseCounter.findMany({ where: { action } });
  return rows.reduce((sum, row) => sum + row.count, 0);
}

/** The counter is written after the answer has gone, so wait for it. */
async function expectCounted(action: string, n: number) {
  await vi.waitFor(async () => expect(await counted(action)).toBe(n));
}

const otpRequest = (identifier: string, remoteAddress = ATTACKER) =>
  app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier },
    remoteAddress,
  });

describe("🔴 F-260: refusals of a sensitive route are counted against its action", () => {
  it("a code asked for an identifier that is not one counts; a sent code does not", async () => {
    const refused = await otpRequest("not an identifier");
    expect([400, 422]).toContain(refused.statusCode);
    await expectCounted("auth.otp_request", 1);

    const sent = await otpRequest("someone@example.com");
    expect(sent.statusCode).toBe(200);
    // Give the hook its turn, then check nothing more was counted.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await counted("auth.otp_request")).toBe(1);
  });

  it("an admin reset with a token that is not one counts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/password-reset/complete",
      payload: { token: "x".repeat(43), newPassword: "a-fresh-strong-passphrase" },
      remoteAddress: ATTACKER,
    });
    expect(res.statusCode).toBe(400);
    await expectCounted("auth.password_reset", 1);
  });

  it("a form submission refused for its body counts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/forms/no-such-form/submissions",
      payload: { answers: "not an object" },
      remoteAddress: ATTACKER,
    });
    expect(res.statusCode).toBe(400);
    await expectCounted("engagement.form_submission", 1);
  });

  it("a declined gateway payment counts where it comes back; a paid one does not", async () => {
    await setFeature("payments", true);
    const declined = await app.inject({
      method: "GET",
      url: "/payments/return/fixture_redirect?ref=1",
      remoteAddress: ATTACKER,
    });
    expect(declined.statusCode, declined.body).toBe(303);
    await expectCounted("commerce.payment_attempt", 1);

    // Nor does a gateway that did not answer (#338): that is nobody's failure.
    for (const [ref, status] of [
      ["2", "confirmed"],
      ["3", "pending"],
    ] as const) {
      gatewayReturn.status = status;
      await app.inject({
        method: "GET",
        url: `/payments/return/fixture_redirect?ref=${ref}`,
        remoteAddress: ATTACKER,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await counted("commerce.payment_attempt")).toBe(1);
  });

  it("the threshold trips a block", async () => {
    const policy = sensitiveActionPolicy("auth.otp_request")!;
    // One at a time: the count is written after each answer, and the test is
    // about the threshold, not about requests racing the counter.
    for (let i = 0; i < policy.threshold - 1; i += 1) {
      await otpRequest(`bad ${i}`);
      await expectCounted("auth.otp_request", i + 1);
    }
    await otpRequest("the last one");
    await vi.waitFor(async () =>
      expect(await prisma.ipBlock.count({ where: { action: "auth.otp_request" } })).toBe(1),
    );
    // The failures that earned the block are spent with it (F-265).
    expect(await counted("auth.otp_request")).toBe(0);
  });

  it("a refusal by the gate itself is the block working, not a new failure", async () => {
    const admin = await asAdmin(app);
    const blocked = "198.51.100.44";
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: blocked,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();

    const refused = await otpRequest("not an identifier", blocked);
    expect(refused.statusCode).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await counted("auth.otp_request")).toBe(0);
  });

  it("a route that counts failures of no action fails the boot", () => {
    expect(() => gate.assertAbuseActionsDeclared("/x", { abuseFailureStatuses: [400] })).toThrow(
      /counts failures of no sensitive action/,
    );
  });
});

/**
 * Where each declared action's failures are counted. A new action with no row
 * here fails, and so does a row whose file no longer counts it: the thresholds
 * an operator is shown are thresholds something can reach.
 */
const COUNTED_IN: Record<string, { file: string; marker: RegExp }> = {
  "auth.sign_in": {
    file: "src/services/security/login-attempt.service.ts",
    marker: /abuseAction = "auth\.sign_in"/,
  },
  "auth.otp_request": {
    file: "src/routes/auth/auth.routes.ts",
    marker: /abuseActions: \["auth\.otp_request"\],[\s\S]{0,300}abuseFailureStatuses/,
  },
  "auth.otp_verify": {
    file: "src/services/auth/auth.service.ts",
    marker: /"auth\.otp_verify"/,
  },
  "auth.password_reset": {
    file: "src/routes/admin/auth.routes.ts",
    marker: /abuseActions: \["auth\.password_reset"\],[\s\S]{0,300}abuseFailureStatuses/,
  },
  "commerce.payment_attempt": {
    file: "src/controllers/payments/my-payments.controller.ts",
    marker: /noteAbuseFailure\([^)]*"commerce\.payment_attempt"/,
  },
  "media.public_upload": {
    file: "src/routes/form/forms.routes.ts",
    marker: /abuseActions: \["media\.public_upload"\],\s*abuseFailureStatuses/,
  },
  "engagement.form_submission": {
    file: "src/routes/form/forms.routes.ts",
    marker: /abuseActions: \["engagement\.form_submission"\],\s*abuseFailureStatuses/,
  },
  "engagement.reaction": {
    file: "src/controllers/content/content-public.controller.ts",
    marker: /recordAbuseFailure\(\{[^}]*action: "engagement\.reaction"/,
  },
};

describe("🔴 F-260: no declared threshold is one nothing can reach", () => {
  it("every sensitive action names where its failures are counted, and that file does", () => {
    const declared = SENSITIVE_ACTIONS.map((a) => a.key).sort();
    expect(Object.keys(COUNTED_IN).sort()).toEqual(declared);
    for (const [action, { file, marker }] of Object.entries(COUNTED_IN)) {
      expect(readFileSync(file, "utf8"), `${action} is no longer counted in ${file}`).toMatch(
        marker,
      );
    }
  });
});
