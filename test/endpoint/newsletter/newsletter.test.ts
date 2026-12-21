import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");

/**
 * Endpoint QA for the newsletter opt-in surface (M30 T30.28 / issue #597).
 *
 * Three unauthenticated endpoints where the token IS the credential, and where
 * every failure is a redirect rather than an error envelope — the caller is a
 * mail client following a link, so a scenario asserting a 404 would be
 * asserting a contract this surface deliberately does not have.
 */

let app: FastifyInstance;
const OBJECTED_AT = new Date("2026-03-01T10:00:00.000Z");
const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

const subscribe = (body: Record<string, unknown>, ip = randomIp(), cookie?: string) =>
  app.inject({
    method: "POST",
    url: "/newsletter/subscribe",
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: body,
  });

const confirm = (token: string) =>
  app.inject({ method: "GET", url: `/newsletter/confirm/${token}` });

const unsubscribe = (token: string) =>
  app.inject({ method: "GET", url: `/newsletter/unsubscribe/${token}` });

/** The `status` a redirect carries, which is the only observable outcome here. */
function outcomeOf(res: { statusCode: number; headers: Record<string, unknown> }): string {
  expect(res.statusCode, "every outcome on this surface is a redirect").toBe(302);
  return new URL(String(res.headers.location)).searchParams.get("status") ?? "";
}

/** The raw confirmation token the notification carried, as the recipient would read it. */
function tokenFromNotification(kind: "confirmUrl" | "unsubscribeUrl"): string {
  const call = mockNotify.notify.mock.calls.find((c) => c[0] === "newsletter.confirm");
  expect(call, "no confirmation notification was sent").toBeTruthy();
  const url = String((call![1] as Record<string, string>)[kind]);
  return url.slice(url.lastIndexOf("/") + 1);
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("POST /newsletter/subscribe — two branches, and the branch is visible in the answer", () => {
  it("S1 200 — an address nobody has gets a pending row and one confirmation link", async () => {
    const email = `new-${unique()}@example.com`;
    const res = await subscribe({ email });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ status: "pending" });

    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.consentStatus).toBe("PENDING");
    expect(row.confirmationToken, "the raw token never touches the database").toBeTruthy();
    expect(row.confirmationTokenExpiresAt, "and it expires").not.toBeNull();
    expect(row.confirmedAt).toBeNull();

    const sent = mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm");
    expect(sent, "one link, to one address").toHaveLength(1);
    expect(row.confirmationToken, "the row stores the HASH of what the email carried").toBe(
      hashOpaqueToken(tokenFromNotification("confirmUrl")),
    );
  });

  it("S2 200 — a DIFFERENT input: the address's OWNER, signed in, skips the double opt-in", async () => {
    // 🔴 The branch is chosen by WHO IS ASKING now, not by whether the address
    // has an account (#909). The same request without the cookie is S2b, and
    // its answer is different in every respect.
    const user = await asUser(app);
    const res = await subscribe({ email: user.email, source: "CHECKOUT" }, randomIp(), user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ status: "subscribed" });

    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    expect(row.consentStatus).toBe("SUBSCRIBED");
    expect(row.userId, "the row is linked to the account").toBe(user.id);
    expect(row.source).toBe("CHECKOUT");
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent,
      "the account's own consent flag follows",
    ).toBe(true);
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "a proven address is not asked to prove it again",
    ).toHaveLength(0);
  });

  it("S3 200 — the same new address twice is one row, refreshed", async () => {
    const email = `twice-${unique()}@example.com`;
    await subscribe({ email });
    const first = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    await subscribe({ email });

    expect(await prisma.newsletterSubscriber.count({ where: { email } })).toBe(1);
    const second = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(second.id, "the same row, not a replacement").toBe(first.id);
    expect(second.confirmationToken, "with a fresh token").not.toBe(first.confirmationToken);
  });

  it("S4 200 — the two branches are indistinguishable to a stranger (#908)", async () => {
    // Written for #908 and skipped, because the fact leaked: `subscribe`
    // answered "subscribed" for an address with an account and "pending" for
    // one without, so anyone could ask this endpoint whether any address is
    // registered here. #909's repair closes it as a side effect — the branch is
    // now chosen by who is asking, and a stranger is never the owner, so a
    // stranger always gets the same answer.
    const registered = await asUser(app);
    const stranger = `nobody-${unique()}@example.com`;

    const known = await subscribe({ email: registered.email });
    const unknown = await subscribe({ email: stranger });
    expect(known.json().status, "the answer must not say which one has an account").toBe(
      unknown.json().status,
    );
  });

  it("S5 200 — a stranger cannot restore a withdrawn consent (#909)", async () => {
    // The account branch used to be an unconditional upsert to SUBSCRIBED plus
    // `setMarketingConsent(true)`, with nothing asked of the caller — so anyone
    // who knew an address could put its owner back on the list after they opted
    // out, and the immediate branch sends no email, so they were never told.
    //
    // 🔴 ONE SEQUENTIAL REQUEST. This was filed under "races" and there is no
    // second thread anywhere in it.
    const user = await asUser(app);
    await subscribe({ email: user.email }, randomIp(), user.cookie);
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    await prisma.newsletterSubscriber.update({
      where: { id: row.id },
      data: { consentStatus: "UNSUBSCRIBED", unsubscribedAt: OBJECTED_AT },
    });
    await prisma.user.update({ where: { id: user.id }, data: { marketingConsent: false } });
    vi.clearAllMocks();

    // The stranger: no cookie, the victim's address.
    const res = await subscribe({ email: user.email });
    expect(res.json(), "and the answer tells them nothing").toEqual({ status: "pending" });

    const after = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    // 🔒 The objection stands, with its time (F-060). It used to be turned back
    // into PENDING with `unsubscribedAt` erased, so a stranger who typed the
    // address wiped the record of the owner's objection.
    expect(after.consentStatus, "the objection stands").toBe("UNSUBSCRIBED");
    expect(after.unsubscribedAt, "and so does its date").toEqual(OBJECTED_AT);
    expect(after.consentStatus).not.toBe("SUBSCRIBED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent).toBe(
      false,
    );
    // The owner is ASKED instead — which is the whole difference between
    // restoring somebody's consent and requesting it.
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "a stranger's attempt turns into a confirmation request to the address's owner",
    ).toHaveLength(1);
  });

  it("S5b 200 — and the OWNER, signed in, can restore their own consent", async () => {
    // The other direction, and the reason S5 is not just "the endpoint stopped
    // working". A withdrawal is the customer's to reverse.
    const user = await asUser(app);
    await subscribe({ email: user.email }, randomIp(), user.cookie);
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    await prisma.newsletterSubscriber.update({
      where: { id: row.id },
      data: { consentStatus: "UNSUBSCRIBED", unsubscribedAt: new Date() },
    });
    await prisma.user.update({ where: { id: user.id }, data: { marketingConsent: false } });
    vi.clearAllMocks();

    const res = await subscribe({ email: user.email }, randomIp(), user.cookie);
    expect(res.json()).toEqual({ status: "subscribed" });
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email: user.email } }))
        .consentStatus,
    ).toBe("SUBSCRIBED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent).toBe(
      true,
    );
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "a proven address is not asked to prove it again",
    ).toHaveLength(0);
  });

  it("S2b 200 — the SAME address, the same body, without the cookie: double opt-in", async () => {
    // 🔴 The contrast that makes S2 mean something. Identical request, one
    // header different, and every observable changes: the answer, the row's
    // consent status, whether the account's own flag moved, and whether an
    // email went out.
    const user = await asUser(app);
    const res = await subscribe({ email: user.email, source: "CHECKOUT" });

    expect(res.json()).toEqual({ status: "pending" });
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    expect(row.consentStatus).toBe("PENDING");
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent,
      "a stranger does not move the account's own consent flag",
    ).toBe(false);
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "the owner is asked, by email",
    ).toHaveLength(1);
  });

  it("S6 200 🔒 — the same situation WITHOUT an account: the objection stands until the link is followed (F-060)", async () => {
    const email = `optout-${unique()}@example.com`;
    await subscribe({ email });
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    await prisma.newsletterSubscriber.update({
      where: { id: row.id },
      data: { consentStatus: "UNSUBSCRIBED", unsubscribedAt: OBJECTED_AT },
    });
    vi.clearAllMocks();

    const res = await subscribe({ email });
    expect(res.json()).toEqual({ status: "pending" });
    const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(after.consentStatus, "a request anybody can make undoes no objection").toBe(
      "UNSUBSCRIBED",
    );
    expect(after.unsubscribedAt, "and erases no date").toEqual(OBJECTED_AT);
    expect(after.unsubscribeToken, "the old unsubscribe link keeps working").toBe(
      row.unsubscribeToken,
    );
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "the owner is asked, by email",
    ).toHaveLength(1);
    const confirmToken = tokenFromNotification("confirmUrl");
    const unsubscribeToken = tokenFromNotification("unsubscribeUrl");

    // The mail's own unsubscribe link answers, and moves nothing.
    expect(outcomeOf(await unsubscribe(unsubscribeToken))).toBe("unsubscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).unsubscribedAt,
    ).toEqual(OBJECTED_AT);

    // Only following the confirmation link puts the address back on the list.
    expect(outcomeOf(await confirm(confirmToken))).toBe("subscribed");
    const confirmed = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(confirmed.consentStatus).toBe("SUBSCRIBED");
    expect(confirmed.unsubscribedAt, "a fresh opt-in clears the old objection").toBeNull();
  });

  it("S7 400 — the body is closed and the address is a format, not a string", async () => {
    expectValidationError(await subscribe({ email: "not-an-address" }), "email");
    expectValidationError(
      await subscribe({ email: `x-${unique()}@example.com`, source: "NOWHERE" }),
      "source",
    );
    expectValidationError(
      await subscribe({ email: `x-${unique()}@example.com`, admin: true }),
      "admin",
    );
    expect(await prisma.newsletterSubscriber.count()).toBe(0);
  });

  it("S8 200 🔴 — an already-subscribed address is not mailed a second link", async () => {
    const email = `already-${unique()}@example.com`;
    await subscribe({ email });
    const token = tokenFromNotification("confirmUrl");
    await confirm(token);
    vi.clearAllMocks();

    const res = await subscribe({ email });
    // `pending`, not `subscribed`: a stranger asking about an address must not
    // be told whether it is on the list (#908, closed by #909's repair). The
    // cost is that an anonymous visitor re-subscribing an address that is
    // already subscribed is told to check their email and gets none — which is
    // the right side of the trade against answering a question nobody is
    // entitled to ask.
    expect(res.json()).toEqual({ status: "pending" });
    expect(
      mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm"),
      "otherwise this endpoint mails a victim a link on demand",
    ).toHaveLength(0);
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).consentStatus,
    ).toBe("SUBSCRIBED");
  });

  it("S9 429 — past the window the limiter answers in the standard envelope", async () => {
    const ip = "198.51.100.90";
    let limited = false;
    for (let n = 0; n < 6 && !limited; n += 1) {
      const res = await subscribe({ email: `burst-${n}-${unique()}@example.com` }, ip);
      if (res.statusCode === 429) {
        expectError(res, 429);
        limited = true;
      }
    }
    expect(limited, "five in ten minutes, and the sixth is refused").toBe(true);
  });

  it("S10 200 — the answer is one word and carries nothing else", async () => {
    const res = await subscribe({ email: `shape-${unique()}@example.com` });
    expect(Object.keys(res.json())).toEqual(["status"]);
    expect(res.body, "no token, no id, no row internals").not.toContain("Token");
  });
});

describe("GET /newsletter/confirm/{token} — single-use, expiring, and every answer a redirect", () => {
  async function pending(email = `p-${unique()}@example.com`) {
    await subscribe({ email });
    return { email, token: tokenFromNotification("confirmUrl") };
  }

  it("S1 302 — a fresh link subscribes and says so on the storefront", async () => {
    const { email, token } = await pending();
    const res = await confirm(token);
    expect(outcomeOf(res)).toBe("subscribed");
    expect(String(res.headers.location)).toContain("/newsletter/confirmed");

    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.consentStatus).toBe("SUBSCRIBED");
    expect(row.confirmedAt).not.toBeNull();
  });

  it("S1b 302 🔒 — confirming reaches the account that holds the address (F-086)", async () => {
    // Unsubscribing has always cleared the account's consent; confirming used
    // to leave it false, so the two records said opposite things.
    const user = await asUser(app);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent).toBe(
      false,
    );
    const { token } = await pending(user.email);
    expect(outcomeOf(await confirm(token))).toBe("subscribed");

    const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(account.marketingConsent, "the account says what the newsletter says").toBe(true);
    expect(account.marketingConsentUpdatedAt).not.toBeNull();
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    expect(row.userId, "and the row is linked to it").toBe(user.id);
  });

  it("S1c 302 — confirming an address with no account touches no account", async () => {
    const other = await asUser(app);
    const { email, token } = await pending();
    expect(outcomeOf(await confirm(token))).toBe("subscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).userId,
    ).toBeNull();
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).marketingConsent,
    ).toBe(false);
  });

  it("S2 302 🔴 — the link is spent, not merely used", async () => {
    const { email, token } = await pending();
    await confirm(token);

    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.confirmationToken, "a kept token is a replayable link").toBeNull();
    expect(row.confirmationTokenExpiresAt).toBeNull();
  });

  it("S3 302 — a DIFFERENT input: the same link twice", async () => {
    const { email, token } = await pending();
    await confirm(token);
    const confirmedAt = (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } }))
      .confirmedAt;

    expect(outcomeOf(await confirm(token))).toBe("invalid");
    const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(after.consentStatus).toBe("SUBSCRIBED");
    expect(after.confirmedAt, "the second click changes nothing at all").toEqual(confirmedAt);
  });

  it("S4 302 — a token nobody issued", async () => {
    await pending();
    expect(outcomeOf(await confirm(`made-up-${unique()}`))).toBe("invalid");
    expect(
      await prisma.newsletterSubscriber.count({ where: { consentStatus: "SUBSCRIBED" } }),
    ).toBe(0);
  });

  it("S5 302 🔴 — a replayed confirm cannot undo an unsubscribe (AC3)", async () => {
    const { email, token } = await pending();
    expect(outcomeOf(await confirm(token))).toBe("subscribed");

    const unsubToken = tokenFromNotification("unsubscribeUrl");
    expect(outcomeOf(await unsubscribe(unsubToken))).toBe("unsubscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).consentStatus,
    ).toBe("UNSUBSCRIBED");

    expect(outcomeOf(await confirm(token)), "the old link must be inert").toBe("invalid");
    const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(after.consentStatus, "a replay must not resubscribe a withdrawn address").toBe(
      "UNSUBSCRIBED",
    );
    expect(after.unsubscribedAt).not.toBeNull();
  });

  it("S6 302 — an expired link is told apart from an invalid one", async () => {
    const { email, token } = await pending();
    await prisma.newsletterSubscriber.update({
      where: { email },
      data: { confirmationTokenExpiresAt: new Date(Date.now() - 60_000) },
    });

    expect(outcomeOf(await confirm(token)), "waiting too long is not the same as a fake link").toBe(
      "expired",
    );
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).consentStatus,
    ).toBe("PENDING");
  });

  it("S7 302 — a token of punctuation is a redirect, not a stack trace", async () => {
    expect(outcomeOf(await confirm("%20"))).toBe("invalid");
    expect(outcomeOf(await confirm("..%2F..%2Fetc%2Fpasswd"))).toBe("invalid");
  });
});

describe("GET /newsletter/unsubscribe/{token} — deliberately not single-use", () => {
  async function subscribed(email = `s-${unique()}@example.com`) {
    await subscribe({ email });
    const token = tokenFromNotification("confirmUrl");
    const unsubToken = tokenFromNotification("unsubscribeUrl");
    await confirm(token);
    return { email, unsubToken };
  }

  it("S1 302 — one click opts out and says so on the storefront", async () => {
    const { email, unsubToken } = await subscribed();
    const res = await unsubscribe(unsubToken);
    expect(outcomeOf(res)).toBe("unsubscribed");
    expect(String(res.headers.location)).toContain("/newsletter/unsubscribed");

    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.consentStatus).toBe("UNSUBSCRIBED");
    expect(row.unsubscribedAt).not.toBeNull();
  });

  it("S2 302 🔴 — a DIFFERENT input: an address tied to an account clears the account's consent too", async () => {
    const user = await asUser(app);
    await subscribe({ email: user.email });
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({
      where: { email: user.email },
    });
    // The account branch issues an unsubscribe token without sending an email,
    // so it is read from the row the way the footer link would carry it.
    const raw = `raw-${unique()}`;
    await prisma.newsletterSubscriber.update({
      where: { id: row.id },
      data: { unsubscribeToken: hashOpaqueToken(raw) },
    });

    expect(outcomeOf(await unsubscribe(raw))).toBe("unsubscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email: user.email } }))
        .consentStatus,
    ).toBe("UNSUBSCRIBED");
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent,
      "a subscriber row and an account that disagree is the state nobody can explain",
    ).toBe(false);
  });

  it("S3 302 🔴 — the link keeps working, and the date of withdrawal does not move", async () => {
    const { email, unsubToken } = await subscribed();
    await unsubscribe(unsubToken);
    const first = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });

    expect(outcomeOf(await unsubscribe(unsubToken)), "an old footer link must still work").toBe(
      "unsubscribed",
    );
    const second = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(second.unsubscribeToken, "the token is kept on purpose, unlike the confirm one").toBe(
      first.unsubscribeToken,
    );
    expect(second.unsubscribedAt, "the date records when they FIRST withdrew").toEqual(
      first.unsubscribedAt,
    );
  });

  it("S4 302 — a token nobody issued changes nothing", async () => {
    const { email } = await subscribed();
    expect(outcomeOf(await unsubscribe(`made-up-${unique()}`))).toBe("invalid");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).consentStatus,
    ).toBe("SUBSCRIBED");
  });

  it("S5 302 🔴 — a PENDING subscriber may opt out of what they never confirmed", async () => {
    const email = `never-${unique()}@example.com`;
    await subscribe({ email });
    const unsubToken = tokenFromNotification("unsubscribeUrl");

    expect(outcomeOf(await unsubscribe(unsubToken))).toBe("unsubscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).consentStatus,
      "an opt-out is never refused for the state it finds",
    ).toBe("UNSUBSCRIBED");
  });

  it("S6 302 — punctuation is a redirect, not a stack trace", async () => {
    expect(outcomeOf(await unsubscribe("%20"))).toBe("invalid");
    expect(outcomeOf(await unsubscribe("..%2F..%2Fetc%2Fpasswd"))).toBe("invalid");
  });
});

describe("POST /newsletter/subscribe — F-087, F-223: a second request leaves the first mail's link alive and sends its own mail", () => {
  const confirmCalls = () =>
    mockNotify.notify.mock.calls.filter((c) => c[0] === "newsletter.confirm");

  it("🔴 F-087: the unsubscribe link of the first confirmation mail still works after subscribing again", async () => {
    const email = `again-${unique()}@example.com`;
    await subscribe({ email });
    const firstLink = tokenFromNotification("unsubscribeUrl");
    mockNotify.notify.mockClear();
    await subscribe({ email });

    expect(
      outcomeOf(await unsubscribe(firstLink)),
      "the link of the earlier mail must still opt the address out",
    ).toBe("unsubscribed");
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.consentStatus).toBe("UNSUBSCRIBED");
  });

  it("🔴 F-087: the second mail's own unsubscribe link works too", async () => {
    const email = `again2-${unique()}@example.com`;
    await subscribe({ email });
    mockNotify.notify.mockClear();
    await subscribe({ email });
    const secondLink = tokenFromNotification("unsubscribeUrl");
    expect(outcomeOf(await unsubscribe(secondLink))).toBe("unsubscribed");
  });

  it("🔴 F-087: an account owner who subscribes again keeps the link of the earlier mail", async () => {
    const user = await asUser(app);
    await prisma.newsletterSubscriber.create({
      data: {
        email: user.email,
        consentStatus: "PENDING",
        unsubscribeToken: hashOpaqueToken("old-footer-link"),
      },
    });
    await subscribe({ email: user.email }, randomIp(), user.cookie);
    expect(outcomeOf(await unsubscribe("old-footer-link"))).toBe("unsubscribed");
  });

  it("🔴 F-087: a row made without a stored unsubscribe token takes one, and its mail's link works", async () => {
    const email = `legacy-${unique()}@example.com`;
    await prisma.newsletterSubscriber.create({
      data: { email, consentStatus: "PENDING", unsubscribeToken: null },
    });
    await subscribe({ email });
    const row = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(row.unsubscribeToken, "the empty slot is filled").not.toBeNull();
    expect(outcomeOf(await unsubscribe(tokenFromNotification("unsubscribeUrl")))).toBe(
      "unsubscribed",
    );
  });

  it("🔴 F-223: two requests in a row each send a confirmation mail, under different keys", async () => {
    const email = `mailed-${unique()}@example.com`;
    await subscribe({ email });
    await subscribe({ email });
    const calls = confirmCalls();
    expect(calls, "one mail per request").toHaveLength(2);
    const keys = calls.map((c) => (c[2] as { dedupeKey: string }).dedupeKey);
    expect(new Set(keys).size, `both mails shared the key ${keys[0]}`).toBe(2);
    expect(keys.join(" "), "the raw token is not part of a key").not.toContain(
      tokenFromNotification("confirmUrl"),
    );
  });
});
