import { describe, expect, it, vi } from "vitest";
import type { FastifyReply } from "fastify";
import type { EnvConfig } from "../config/env.schema.js";
import { clearAuthCookies, setAuthCookies } from "./cookies.js";

interface SetCall {
  name: string;
  value: string;
  opts: Record<string, unknown>;
}
interface ClearCall {
  name: string;
  opts: Record<string, unknown>;
}

function makeReply() {
  const setCalls: SetCall[] = [];
  const clearCalls: ClearCall[] = [];
  const reply = {
    setCookie: vi.fn((name: string, value: string, opts: Record<string, unknown>) => {
      setCalls.push({ name, value, opts });
      return reply;
    }),
    clearCookie: vi.fn((name: string, opts: Record<string, unknown>) => {
      clearCalls.push({ name, opts });
      return reply;
    }),
  };
  return { reply: reply as unknown as FastifyReply, setCalls, clearCalls };
}

function config(overrides: Partial<EnvConfig>): EnvConfig {
  return {
    NODE_ENV: "test",
    COOKIE_DOMAIN: "localhost",
    COOKIE_SAMESITE: "lax",
    ...overrides,
  } as EnvConfig;
}

const tokens = {
  accessToken: "access-jwt",
  accessTokenMaxAgeSeconds: 900,
  refreshToken: "refresh-opaque",
  refreshTokenMaxAgeSeconds: 2_592_000,
};

describe("setAuthCookies", () => {
  it("sets access (Path=/) and refresh (Path=/auth) HttpOnly cookies with Lax by default", () => {
    const { reply, setCalls } = makeReply();
    setAuthCookies(reply, config({}), tokens);

    const access = setCalls.find((c) => c.name === "access_token")!;
    const refresh = setCalls.find((c) => c.name === "refresh_token")!;

    expect(access.value).toBe("access-jwt");
    expect(access.opts).toMatchObject({
      httpOnly: true,
      secure: false, // non-production + lax
      sameSite: "lax",
      domain: "localhost",
      path: "/",
      maxAge: 900,
    });
    expect(refresh.opts).toMatchObject({ path: "/auth", sameSite: "lax", maxAge: 2_592_000 });
  });

  it("marks cookies Secure in production", () => {
    const { reply, setCalls } = makeReply();
    setAuthCookies(reply, config({ NODE_ENV: "production" }), tokens);
    expect(setCalls.every((c) => c.opts.secure === true)).toBe(true);
  });

  it("forces Secure when SameSite=none (even outside production)", () => {
    const { reply, setCalls } = makeReply();
    setAuthCookies(reply, config({ COOKIE_SAMESITE: "none" }), tokens);
    for (const c of setCalls) {
      expect(c.opts.sameSite).toBe("none");
      expect(c.opts.secure).toBe(true);
    }
  });
});

describe("clearAuthCookies", () => {
  it("clears both cookies with matching path/domain/sameSite/secure", () => {
    const { reply, clearCalls } = makeReply();
    clearAuthCookies(reply, config({ COOKIE_SAMESITE: "none" }));

    const access = clearCalls.find((c) => c.name === "access_token")!;
    const refresh = clearCalls.find((c) => c.name === "refresh_token")!;
    expect(access.opts).toMatchObject({
      path: "/",
      domain: "localhost",
      sameSite: "none",
      secure: true,
    });
    expect(refresh.opts).toMatchObject({ path: "/auth", domain: "localhost", sameSite: "none" });
  });
});
