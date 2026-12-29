import { createTransport, type Transporter } from "nodemailer";
import { decryptSecret } from "../../../lib/crypto/secret-box.js";
import { BadRequestError } from "../../../utils/app-error.js";
import {
  ChannelSendError,
  type ChannelConfigField,
  type ChannelFailureClass,
  type ChannelMessage,
  type NotificationChannelProvider,
} from "./types.js";

/**
 * EMAIL_SMTP provider — the one transport built for M10. It replaces the single
 * global env transport (src/lib/email/transport.ts): a nodemailer connection is
 * built PER admin-managed config, and the SMTP password lives encrypted in that
 * config (secret-box) and is decrypted only here, at the moment of send/verify.
 * The provider is the only component that touches an external service.
 *
 * M41 moved the config SCHEMA onto the contract (T41.1b): the secret marking
 * below is what drives secret-boxing and masking now, so this provider no
 * longer remembers to encrypt anything — it declares which field is a secret
 * and the admin service does the rest.
 */

/**
 * The stored shape of `NotificationChannel.config` for an EMAIL_SMTP channel.
 * `password` is a secret-box blob (never plaintext at rest); everything else is
 * non-secret and may be displayed. Mirrors the TLS posture of the legacy
 * transport: 465 = implicit TLS, otherwise STARTTLS is required (never plaintext).
 */
export interface SmtpChannelConfig {
  host: string;
  port: number;
  user: string;
  /**
   * Secret-box blob. Named `password` and not `pass` because the admin read
   * derives its masking flag from the FIELD NAME — `has<Field>` — and `hasPass`
   * is not a word for a password. The derivation is what stops the two
   * vocabularies drifting, so the fix was the name rather than an exception in
   * the generator.
   */
  password: string;
  fromEmail: string;
  fromName?: string;
  replyTo?: string;
}

// Bound every network step so a dead/slow SMTP host fails the job instead of
// hanging a worker slot forever.
const SMTP_TIMEOUT_MS = 15_000;

/**
 * What a refusal says, in English, for the log: a worker writes `err.message`
 * and the catalogue's text exists only where the HTTP handler resolves it. The
 * names are those of the environment variables the default channel is made
 * from, because an operator who never opened the panel has only those.
 */
const EMPTY_USER = {
  messageKey: "notification.smtp_user_empty",
  message:
    "The SMTP channel has an empty user: set SMTP_USER (or the channel's user). The relay must accept a login.",
};
const EMPTY_PASSWORD = {
  messageKey: "notification.smtp_password_empty",
  message:
    "The SMTP channel has an empty password: set SMTP_PASS (or the channel's password). The relay must accept a login.",
};
const NO_STARTTLS = {
  messageKey: "notification.smtp_starttls_required",
  message:
    "The SMTP relay must offer STARTTLS on its port, or speak TLS from the start on port 465. A relay without it cannot be used.",
};

/** Whether nodemailer is saying the relay would not upgrade the connection to TLS. */
function isStartTlsRefusal(err: unknown): boolean {
  const { code, command, message } = (err ?? {}) as Record<string, unknown>;
  return (
    (code === "ETLS" && command === "STARTTLS") ||
    (typeof message === "string" && /does not support required STARTTLS/i.test(message))
  );
}

/** Run a transport call, naming the one cause the relay's own words cannot be shown for. */
async function namingStartTls<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isStartTlsRefusal(err)) throw new BadRequestError(NO_STARTTLS);
    throw err;
  }
}

function parseSmtpConfig(config: unknown): SmtpChannelConfig {
  if (typeof config !== "object" || config === null) {
    throw new BadRequestError({ messageKey: "notification.smtp_channel_config_must_be_an" });
  }
  const c = config as Record<string, unknown>;
  const host = typeof c.host === "string" ? c.host.trim() : "";
  const user = typeof c.user === "string" ? c.user : "";
  const password = typeof c.password === "string" ? c.password : "";
  const fromEmail = typeof c.fromEmail === "string" ? c.fromEmail.trim() : "";
  const port = typeof c.port === "number" ? c.port : Number(c.port);

  // The two a relay's login is made of are named, each: "incomplete" told an
  // operator that something was missing and the worker's log, which sees the
  // English `message` and never the catalogue's, said only "Bad request." (#1464).
  if (!user) throw new BadRequestError(EMPTY_USER);
  if (!password) throw new BadRequestError(EMPTY_PASSWORD);
  if (!host || !fromEmail || !Number.isFinite(port)) {
    // Deliberately does NOT echo any value — no secret leaks into the message.
    throw new BadRequestError({
      messageKey: "notification.smtp_config_incomplete",
      message: "The SMTP channel config is missing its host, port or fromEmail.",
    });
  }

  return {
    host,
    port,
    user,
    password,
    fromEmail,
    fromName: typeof c.fromName === "string" ? c.fromName : undefined,
    replyTo: typeof c.replyTo === "string" && c.replyTo.trim() ? c.replyTo.trim() : undefined,
  };
}

/**
 * The password in the clear. An EMPTY one is a box with an empty ciphertext
 * (`v1:<iv>:<tag>:`), which the secret box refuses to open as malformed, so it
 * is recognised here and said by name: this is the one place an empty `SMTP_PASS`
 * can be told from a damaged secret (#1464).
 */
function plainPassword(stored: string): string {
  const parts = stored.split(":");
  if (parts.length === 4 && parts[3] === "") throw new BadRequestError(EMPTY_PASSWORD);
  const pass = decryptSecret(stored);
  if (!pass) throw new BadRequestError(EMPTY_PASSWORD);
  return pass;
}

function buildTransport(cfg: SmtpChannelConfig): Transporter {
  const implicitTls = cfg.port === 465;
  const pass = plainPassword(cfg.password);
  return createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: implicitTls,
    requireTLS: !implicitTls,
    tls: { minVersion: "TLSv1.2" },
    auth: { user: cfg.user, pass },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });
}

/**
 * RFC 2047 "encoded-word" for a display name that is not plain ASCII
 * (M51 T51.6a, #350 AC4).
 *
 * A `From` header is ASCII by protocol. A Persian shop name put in it raw is
 * either mangled or dropped by whichever relay is strictest, and the failure
 * shows up as a sender name of `????` in one client and nothing in another —
 * which nobody reports as a bug because it looks like the recipient's mail app.
 *
 * Encoding here rather than leaving it to the transport is deliberate: it makes
 * the property ours and testable to the byte, and `smtp.provider.test.ts`
 * asserts the exact encoded header for a Persian name rather than the string it
 * renders back to.
 *
 * Base64 rather than quoted-printable because a non-Latin script encodes to
 * almost entirely escaped bytes under Q, which is both longer and unreadable.
 */
export function encodeDisplayName(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) {
    // Plain ASCII: quote it only if it carries a character that would end the
    // display name early.
    return /["\\,:;<>@[\]]/.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}"` : name;
  }
  return `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?=`;
}

function fromHeader(cfg: SmtpChannelConfig): string {
  return cfg.fromName ? `${encodeDisplayName(cfg.fromName)} <${cfg.fromEmail}>` : cfg.fromEmail;
}

/** The declared config schema — the admin form and the secret-boxing read this. */
const SMTP_CONFIG_FIELDS: readonly ChannelConfigField[] = [
  // 🔒 `host` and `user` are what the password is a password FOR (#918). Change
  // either and the stored secret must be supplied again — otherwise an operator
  // who cannot read the password can still make the instance offer it to a
  // relay they chose. `port` is not scoped: the same credential on the same
  // host over 465 instead of 587 is the same credential going to the same
  // place.
  {
    name: "host",
    labelKey: "notification.config.smtp_host",
    type: "string",
    required: true,
    scopesSecret: true,
  },
  {
    name: "port",
    labelKey: "notification.config.smtp_port",
    type: "number",
    required: true,
    min: 1,
    max: 65535,
    // Submission with STARTTLS. A form's starting value: the port is required.
    default: 587,
  },
  {
    name: "user",
    labelKey: "notification.config.smtp_user",
    type: "string",
    required: true,
    scopesSecret: true,
  },
  {
    name: "password",
    labelKey: "notification.config.smtp_password",
    type: "string",
    required: true,
    secret: true,
  },
  // The three identity fields (M51 T51.6a, #350). A shop that writes in two
  // languages may sign its mail in both; none of them is a credential, so none
  // of them goes through the secret box.
  {
    name: "fromEmail",
    labelKey: "notification.config.smtp_from_email",
    type: "string",
    required: true,
    identity: true,
  },
  {
    name: "fromName",
    labelKey: "notification.config.smtp_from_name",
    type: "string",
    required: false,
    identity: true,
  },
  {
    name: "replyTo",
    labelKey: "notification.config.smtp_reply_to",
    type: "string",
    required: false,
    identity: true,
  },
];

/**
 * Nodemailer surfaces the SMTP reply code on `responseCode`. 5xx is the server
 * saying no about THIS message — a rejected mailbox, a refused size — and
 * offering that to a second relay only means a second rejection. 4xx and a dead
 * socket are the server, not the message, so the next channel is worth trying.
 */
function classifySmtpFailure(err: unknown): ChannelFailureClass {
  const code = (err as { responseCode?: unknown } | null)?.responseCode;
  if (typeof code === "number") {
    if (code >= 500 && code < 600) return "terminal";
    if (code >= 400 && code < 500) return "retry_here";
  }
  const syscall = (err as { code?: unknown } | null)?.code;
  if (
    syscall === "ECONNREFUSED" ||
    syscall === "ETIMEDOUT" ||
    syscall === "ENOTFOUND" ||
    syscall === "ESOCKET" ||
    syscall === "EDNS"
  ) {
    return "retry_elsewhere";
  }
  return "retry_here";
}

export const smtpProvider: NotificationChannelProvider = {
  type: "EMAIL_SMTP",
  labelKey: "notification.provider.email_smtp",
  kind: "email",
  renderContract: "email",
  configFields: SMTP_CONFIG_FIELDS,
  // An instance's own SMTP is not metered, so the cap is about a stuck relay
  // rather than about a bill. Generous on rate, modest on attempts.
  limits: { maxAttempts: 3, ratePerWindow: 600, windowSeconds: 60 },
  // SMTP's answer is the 250 at handover, and that is the end of what this
  // transport knows. A bounce arrives as an email to the return path, hours
  // later, in a format nobody has agreed on; treating that as a receipt would
  // be inventing a channel the protocol does not have. An ESP with a webhook
  // would be a DIFFERENT provider type, and it would declare "webhook".
  receipts: "none",

  async send(config: unknown, message: ChannelMessage): Promise<void> {
    if (message.shape !== "email") {
      throw new ChannelSendError(
        "terminal",
        `EMAIL_SMTP was handed a "${message.shape}" message; it renders the email contract`,
      );
    }
    const cfg = parseSmtpConfig(config);
    const transporter = buildTransport(cfg);
    await namingStartTls(() =>
      transporter.sendMail({
        from: fromHeader(cfg),
        ...(cfg.replyTo ? { replyTo: cfg.replyTo } : {}),
        to: message.to,
        subject: message.subject,
        ...(message.html ? { html: message.html } : {}),
        text: message.text,
      }),
    );
  },

  async verify(config: unknown): Promise<void> {
    const cfg = parseSmtpConfig(config);
    const transporter = buildTransport(cfg);
    await namingStartTls(() => transporter.verify());
  },

  classify: classifySmtpFailure,
};
