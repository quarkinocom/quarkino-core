import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { issueTokenPair, rotateRefreshToken } =
  await import("../../src/services/auth/token.service.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");

describe("token.service", () => {
  let app: FastifyInstance;
  let userId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    const user = await prisma.user.create({ data: { email: "u@example.com" } });
    userId = user.id;
  });

  const rowFor = (rawRefresh: string) =>
    prisma.refreshToken.findUnique({ where: { tokenHash: hashOpaqueToken(rawRefresh) } });

  it("issues a verifiable access JWT and stores a hashed refresh token", async () => {
    const pair = await issueTokenPair(app, userId, {});

    const decoded = app.jwt.verify<{ userId: string }>(pair.accessToken);
    expect(decoded.userId).toBe(userId);

    const row = await rowFor(pair.refreshToken);
    expect(row?.userId).toBe(userId);
    expect(row?.revokedAt).toBeNull();
    // The raw token is never stored — only its hash.
    expect(row?.tokenHash).not.toBe(pair.refreshToken);
  });

  it("rotates a valid refresh token, revoking the old one and chaining it to the new", async () => {
    const first = await issueTokenPair(app, userId, {});
    const { userId: resolved, tokens } = await rotateRefreshToken(app, first.refreshToken, {});

    expect(resolved).toBe(userId);
    const oldRow = await rowFor(first.refreshToken);
    expect(oldRow?.revokedAt).not.toBeNull();
    expect(oldRow?.replacedByTokenId).toBe(tokens.refreshTokenId);
  });

  it("detects reuse of an already-rotated token and revokes the whole chain", async () => {
    const first = await issueTokenPair(app, userId, {});
    const { tokens: rotated } = await rotateRefreshToken(app, first.refreshToken, {});

    // Replaying the old (revoked) token, once its window is over, is a theft signal.
    await prisma.refreshToken.update({
      where: { tokenHash: hashOpaqueToken(first.refreshToken) },
      data: { revokedAt: new Date(Date.now() - 31_000) },
    });
    await expect(rotateRefreshToken(app, first.refreshToken, {})).rejects.toMatchObject({
      messageKey: "auth.refresh_reused",
    });

    // The freshly-issued token is revoked too, forcing a full re-login.
    const newRow = await prisma.refreshToken.findUnique({ where: { id: rotated.refreshTokenId } });
    expect(newRow?.revokedAt).not.toBeNull();
  });

  it("rejects an expired refresh token", async () => {
    const first = await issueTokenPair(app, userId, {});
    await prisma.refreshToken.update({
      where: { tokenHash: hashOpaqueToken(first.refreshToken) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expect(rotateRefreshToken(app, first.refreshToken, {})).rejects.toMatchObject({
      messageKey: "auth.refresh_expired",
    });
  });

  it("rejects an unknown refresh token", async () => {
    await expect(rotateRefreshToken(app, "not-a-real-token", {})).rejects.toMatchObject({
      messageKey: "auth.refresh_invalid",
    });
  });
});
