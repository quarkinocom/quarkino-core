import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../../../lib/crypto/secret-box.js";

const { createTransportMock, sendMailMock, verifyMock } = vi.hoisted(() => {
  // The parameters are declared because the assertions below read
  // `mock.calls[0][0]`. A `vi.fn(() => …)` with no parameters types its calls as
  // an EMPTY tuple, so index 0 does not exist and every capture has to be cast
  // through `undefined` — which is how these assertions came to read
  // `calls[0]![0] as {…}` and typecheck nowhere (#549).
  const sendMailMock = vi.fn(async (_message: Record<string, unknown>) => ({ messageId: "test" }));
  const verifyMock = vi.fn(async () => true);
  const createTransportMock = vi.fn((_options: Record<string, unknown>) => ({
    sendMail: sendMailMock,
    verify: verifyMock,
  }));
  return { createTransportMock, sendMailMock, verifyMock };
});

vi.mock("nodemailer", () => ({ createTransport: createTransportMock }));

const { smtpProvider } = await import("./smtp.provider.js");
const { resolveProvider } = await import("./registry.js");

const PLAINTEXT_PASS = "super-secret-smtp-pass";

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    host: "smtp.example.com",
    port: 587,
    user: "mailer@example.com",
    password: encryptSecret(PLAINTEXT_PASS),
    fromEmail: "orders@example.com",
    fromName: "Quarkino Demo",
    replyTo: "care@example.com",
    ...overrides,
  };
}

describe("SMTP provider + registry (M10 T10.3)", () => {
  beforeEach(() => {
    createTransportMock.mockClear();
    sendMailMock.mockClear();
    verifyMock.mockClear();
  });

  it("registry resolves EMAIL_SMTP and throws for an unregistered type", () => {
    expect(resolveProvider("EMAIL_SMTP")).toBe(smtpProvider);
    expect(() => resolveProvider("NOT_A_CHANNEL")).toThrow(/No notification provider/);
  });

  it("builds the transport from the DECRYPTED config and sends with its From/reply-to", async () => {
    await smtpProvider.send(makeConfig(), {
      shape: "email",
      to: "vip@example.com",
      subject: "Your order",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    // The transport auth password is the decrypted plaintext, not the stored blob.
    const transportOpts = createTransportMock.mock.calls[0]![0] as {
      auth: { user: string; pass: string };
      socketTimeout?: number;
      requireTLS?: boolean;
    };
    expect(transportOpts.auth.pass).toBe(PLAINTEXT_PASS);
    expect(transportOpts.auth.user).toBe("mailer@example.com");
    // 587 → STARTTLS enforced, and a bounded socket timeout is configured.
    expect(transportOpts.requireTLS).toBe(true);
    expect(transportOpts.socketTimeout).toBeGreaterThan(0);

    const mail = sendMailMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(mail.from).toBe("Quarkino Demo <orders@example.com>");
    expect(mail.replyTo).toBe("care@example.com");
    expect(mail.to).toBe("vip@example.com");
    expect(mail.subject).toBe("Your order");
    expect(mail.html).toBe("<p>Hi</p>");
    expect(mail.text).toBe("Hi");
  });

  it("uses implicit TLS for port 465", async () => {
    await smtpProvider.send(makeConfig({ port: 465 }), {
      shape: "email",
      to: "a@b.co",
      subject: "s",
      html: "<p>x</p>",
      text: "x",
    });
    const opts = createTransportMock.mock.calls[0]![0] as { secure: boolean; requireTLS?: boolean };
    expect(opts.secure).toBe(true);
    expect(opts.requireTLS).toBe(false);
  });

  it("verify() resolves when the connection is good and rejects when it fails", async () => {
    await expect(smtpProvider.verify(makeConfig())).resolves.toBeUndefined();
    expect(verifyMock).toHaveBeenCalledOnce();

    verifyMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(smtpProvider.verify(makeConfig())).rejects.toThrow(/ECONNREFUSED/);
  });

  it("rejects a malformed config WITHOUT leaking any secret in the error", async () => {
    // Missing host — the parse error must not echo the (blob or plaintext) pass.
    let caught: unknown;
    try {
      await smtpProvider.send(makeConfig({ host: "" }), {
        shape: "email",
        to: "a@b.co",
        subject: "s",
        html: "<p>x</p>",
        text: "x",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const msg = String((caught as Error).message);
    expect(msg).not.toContain(PLAINTEXT_PASS);
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  describe("a refusal names the setting (#1464)", () => {
    const message = {
      shape: "email" as const,
      to: "a@b.co",
      subject: "s",
      html: "<p>x</p>",
      text: "x",
    };
    const refusal = async (run: () => Promise<unknown>): Promise<Error> => {
      try {
        await run();
      } catch (err) {
        return err as Error;
      }
      throw new Error("nothing was refused");
    };

    it("🔴 an empty user names SMTP_USER, in the error's own English, before any connection", async () => {
      const err = await refusal(() => smtpProvider.send(makeConfig({ user: "" }), message));
      // `message` is what a worker's log carries; the catalogue's text is resolved
      // only by the HTTP handler, which is how this once read "Bad request.".
      expect(err.message).toContain("SMTP_USER");
      expect(err.message).not.toBe("Bad request.");
      expect(createTransportMock).not.toHaveBeenCalled();
    });

    it("🔴 an empty password names SMTP_PASS, though the stored box around it is not empty", async () => {
      const config = makeConfig({ password: encryptSecret("") });
      expect(config.password).not.toBe("");
      const sent = await refusal(() => smtpProvider.send(config, message));
      expect(sent.message).toContain("SMTP_PASS");
      expect((await refusal(() => smtpProvider.verify(config))).message).toContain("SMTP_PASS");
      expect(createTransportMock).not.toHaveBeenCalled();
    });

    it("🔴 a relay that will not upgrade to TLS is told to offer STARTTLS, on send and on verify", async () => {
      const refused = () =>
        Object.assign(new Error("Error upgrading connection with STARTTLS"), {
          code: "ETLS",
          command: "STARTTLS",
        });
      sendMailMock.mockRejectedValueOnce(refused());
      verifyMock.mockRejectedValueOnce(refused());
      const sent = await refusal(() => smtpProvider.send(makeConfig(), message));
      const verified = await refusal(() => smtpProvider.verify(makeConfig()));
      for (const err of [sent, verified]) {
        expect(err.message).toMatch(/must offer STARTTLS/);
        expect(err.message).not.toBe("Bad request.");
      }
    });

    it("any other transport failure is passed through untouched", async () => {
      const other = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      sendMailMock.mockRejectedValueOnce(other);
      expect(await refusal(() => smtpProvider.send(makeConfig(), message))).toBe(other);
    });
  });
});
