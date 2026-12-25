import { describe, expect, it } from "vitest";
import pino from "pino";
import {
  LOG_REDACT_CENSOR,
  LOG_REDACT_PATHS,
  redactUrl,
  requestLogSerializer,
} from "./log-redact.js";

describe("log redaction", () => {
  it("censors secret-bearing headers and never leaks their values", () => {
    let output = "";
    const logger = pino(
      { redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR } },
      {
        write(chunk: string) {
          output += chunk;
        },
      },
    );

    logger.info(
      {
        req: {
          headers: {
            cookie: "access_token=SUPERSECRET_SESSION",
            authorization: "Bearer SUPERSECRET_TOKEN",
            "x-helpdesk-guest": "SUPERSECRET_GUEST_LINK",
            "x-helpdesk-visitor": "SUPERSECRET_VISITOR_TOKEN",
          },
        },
        res: { headers: { "set-cookie": "refresh_token=SUPERSECRET_REFRESH" } },
      },
      "request completed",
    );

    const log = JSON.parse(output) as {
      req: { headers: Record<string, string> };
      res: { headers: Record<string, string> };
    };
    expect(log.req.headers.cookie).toBe("[redacted]");
    expect(log.req.headers.authorization).toBe("[redacted]");
    expect(log.req.headers["x-helpdesk-guest"]).toBe("[redacted]");
    expect(log.req.headers["x-helpdesk-visitor"]).toBe("[redacted]");
    expect(log.res.headers["set-cookie"]).toBe("[redacted]");

    expect(output).not.toContain("SUPERSECRET");
  });
});

describe("a credential in a URL (M81 T81.5)", () => {
  it("censors a ticket wherever it stands in the query, and leaves the rest as it was", () => {
    expect(redactUrl("/realtime/ws?ticket=SECRET")).toBe("/realtime/ws?ticket=[redacted]");
    expect(redactUrl("/realtime/sse?topics=a:1,b:2&ticket=SECRET&cursor=abc")).toBe(
      "/realtime/sse?topics=a:1,b:2&ticket=[redacted]&cursor=abc",
    );
    expect(redactUrl("/realtime/sse?TICKET=SECRET#frag")).toBe(
      "/realtime/sse?TICKET=[redacted]#frag",
    );
    // Not a parameter of that name: a path, and a longer name.
    expect(redactUrl("/tickets/ticket=1?myticket=open&page=2")).toBe(
      "/tickets/ticket=1?myticket=open&page=2",
    );
    expect(redactUrl("/health")).toBe("/health");
  });

  it("censors a one-use document token in the query (#158)", () => {
    // A case document is opened by `GET /admin/cases/{id}/documents/{docId}?token=`:
    // the token is the credential, and the request logger writes every URL.
    expect(redactUrl("/admin/cases/c1/documents/d1?token=SECRET")).toBe(
      "/admin/cases/c1/documents/d1?token=[redacted]",
    );
    expect(redactUrl("/x?page=2&token=SECRET&sort=a")).toBe("/x?page=2&token=[redacted]&sort=a");
    expect(redactUrl("/x?mytoken=open")).toBe("/x?mytoken=open");
  });

  it("is what the request logger writes: Fastify's fields, with the URL censored", () => {
    let output = "";
    const logger = pino(
      { serializers: { req: requestLogSerializer } },
      { write: (chunk: string) => void (output += chunk) },
    );
    logger.info(
      {
        req: {
          method: "GET",
          url: "/realtime/ws?ticket=SUPERSECRET_TICKET",
          headers: { "accept-version": "1.x" },
          host: "api.example.test",
          ip: "203.0.113.9",
          socket: { remotePort: 4242 },
        },
      },
      "incoming request",
    );
    expect((JSON.parse(output) as { req: unknown }).req).toEqual({
      method: "GET",
      url: "/realtime/ws?ticket=[redacted]",
      version: "1.x",
      host: "api.example.test",
      remoteAddress: "203.0.113.9",
      remotePort: 4242,
    });
    expect(output).not.toContain("SUPERSECRET");
  });
});
