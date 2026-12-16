import { beforeEach, describe, expect, it } from "vitest";
import { issueOtp, verifyOtp } from "../../src/services/auth/otp.service.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { OTP_MAX_VERIFY_ATTEMPTS, OTP_REQUEST_MAX_PER_WINDOW } from "../../src/config/constants.js";
import {
  InvalidOtpError,
  OtpLockedError,
  TooManyOtpRequestsError,
} from "../../src/utils/app-error.js";

const wrongCodeFor = (code: string) => (code === "000000" ? "111111" : "000000");

describe("otp.service", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("issueOtp", () => {
    it("creates a token and returns a 6-digit code with a ~10 minute expiry", async () => {
      const { code, expiresAt } = await issueOtp({ email: "a@b.com" });
      expect(code).toMatch(/^\d{6}$/);
      const ms = expiresAt.getTime() - Date.now();
      expect(ms).toBeGreaterThan(9 * 60 * 1000);
      expect(ms).toBeLessThanOrEqual(10 * 60 * 1000 + 2000);
      expect(await prisma.otpToken.count({ where: { email: "a@b.com" } })).toBe(1);
    });

    it("throttles after the per-email request limit in the window", async () => {
      for (let i = 0; i < OTP_REQUEST_MAX_PER_WINDOW; i++) {
        await issueOtp({ email: "spam@b.com" });
      }
      await expect(issueOtp({ email: "spam@b.com" })).rejects.toBeInstanceOf(
        TooManyOtpRequestsError,
      );
    });

    it("normalizes the email (case/whitespace)", async () => {
      await issueOtp({ email: "  MiXeD@B.com " });
      expect(await prisma.otpToken.count({ where: { email: "mixed@b.com" } })).toBe(1);
    });
  });

  describe("verifyOtp", () => {
    it("returns the matched token id on the correct code and leaves it unconsumed", async () => {
      const { code } = await issueOtp({ email: "ok@b.com" });
      const tokenId = await verifyOtp({ email: "ok@b.com", code });
      expect(typeof tokenId).toBe("string");
      const token = await prisma.otpToken.findUnique({ where: { id: tokenId } });
      expect(token?.consumedAt).toBeNull(); // consuming is the caller's job
    });

    it("rejects a wrong code and increments the attempt counter", async () => {
      const { code } = await issueOtp({ email: "wrong@b.com" });
      await expect(
        verifyOtp({ email: "wrong@b.com", code: wrongCodeFor(code) }),
      ).rejects.toBeInstanceOf(InvalidOtpError);
      const token = await prisma.otpToken.findFirst({ where: { email: "wrong@b.com" } });
      expect(token?.attempts).toBe(1);
    });

    it("locks the token after too many wrong attempts", async () => {
      const { code } = await issueOtp({ email: "lock@b.com" });
      const wrong = wrongCodeFor(code);
      for (let i = 0; i < OTP_MAX_VERIFY_ATTEMPTS; i++) {
        await expect(verifyOtp({ email: "lock@b.com", code: wrong })).rejects.toBeInstanceOf(
          InvalidOtpError,
        );
      }
      // Even the correct code is now refused — the token is locked.
      await expect(verifyOtp({ email: "lock@b.com", code })).rejects.toBeInstanceOf(OtpLockedError);
    });

    it("rejects when there is no active code for the email", async () => {
      await expect(verifyOtp({ email: "nobody@b.com", code: "123456" })).rejects.toBeInstanceOf(
        InvalidOtpError,
      );
    });

    it("rejects an expired code", async () => {
      const { code } = await issueOtp({ email: "exp@b.com" });
      await prisma.otpToken.updateMany({
        where: { email: "exp@b.com" },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await expect(verifyOtp({ email: "exp@b.com", code })).rejects.toBeInstanceOf(InvalidOtpError);
    });
  });
});
