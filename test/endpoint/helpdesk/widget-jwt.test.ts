import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { createSigner } from "fast-jwt";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { rotateWidgetJwtSecret } =
  await import("../../../src/services/helpdesk/chat/widget-secret.js");
const { SITE_TOKEN_MAX_LIFETIME_SECONDS } =
  await import("../../../src/services/helpdesk/chat/site-token.js");
const { BANS, operator } = await import("../../helpers/helpdesk-desk.js");
const { base, organization, prefix64, refusalOf, visitorOf, widget, widgetCall } =
  await import("../../helpers/helpdesk-widget.js");

/**
 * The `jwt` identity mode at the widget's routes (#183 D9): a site's backend
 * signs a token for its own user with the widget's secret, and the widget
 * presents it in `X-Helpdesk-Visitor`. HS256 only, an expiry no more than ten
 * minutes ahead, an audience naming the widget, the current secret only; every
 * refusal is the 401 an unknown visitor token gets. One site user is one
 * visitor per widget, on every browser, and never an account of this instance.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  resetWidgetCachesForTests();
});

const UNKNOWN_TOKEN = "A".repeat(43);
const now = () => Math.floor(Date.now() / 1000);

/** A `jwt` widget with a signing secret, made by the real rotation. */
async function jwtWidget(organizationId?: string) {
  const org = organizationId ?? (await organization()).id;
  const w = await widget(org, { identityMode: "jwt" });
  const secret = (await rotateWidgetJwtSecret(org, w.id))!;
  return { org, w, secret };
}

type Claims = Record<string, unknown>;

/**
 * A token as a site's backend signs it: HS256, the secret's string as the key.
 * Signed by hand (RFC 7515) so the claims are exactly the ones given: a
 * library signer would add or drop `iat` of its own accord.
 */
function sign(claims: Claims, key: string, algorithm: "HS256" | "HS512" = "HS256") {
  const input = `${b64({ alg: algorithm, typ: "JWT" })}.${b64(claims)}`;
  const mac = createHmac(algorithm === "HS256" ? "sha256" : "sha512", key)
    .update(input)
    .digest("base64url");
  return `${input}.${mac}`;
}

/** Claims a site would honestly sign for its user at widget `w`. */
const honest = (w: { key: string }, over: Claims = {}): Claims => ({
  sub: "site-user-42",
  name: "Sara",
  email: "sara@site.example",
  aud: w.key,
  iat: now(),
  exp: now() + 300,
  ...over,
});

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The answer an unknown visitor token gets: what every refusal must look like. */
async function unknownAnswer(w: { key: string }) {
  return refusalOf(
    await widgetCall(app, "GET", `${base(w)}/conversations`, { token: UNKNOWN_TOKEN }),
  );
}

async function arrive(w: { key: string }, token: string, ip = prefix64()(1)) {
  return widgetCall(app, "POST", `${base(w)}/visitors`, { token, ip }, {});
}

describe("a site's signed token, honestly made", () => {
  it("🔒 S1 starts the site user's visitor once, with what the site says, and opens their chats", async () => {
    const { org, w, secret } = await jwtWidget();
    const token = sign(honest(w), secret);
    const first = await arrive(w, token);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ visitorId: expect.any(String) });
    const row = await prisma.helpdeskVisitor.findUniqueOrThrow({
      where: { id: first.json().visitorId },
    });
    expect(row).toMatchObject({
      organizationId: org,
      widgetId: w.id,
      externalId: "site-user-42",
      name: "Sara",
      email: "sara@site.example",
      userId: null,
    });

    const opened = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token },
      {
        body: "Where is my order?",
        clientMessageId: randomUUID(),
      },
    );
    expect(opened.statusCode).toBe(201);
  });

  it("🔒 S2 the same site user on two browsers is one visitor and sees one history", async () => {
    const { w, secret } = await jwtWidget();
    const laptop = sign(honest(w), secret);
    const phone = sign(honest(w, { iat: now() - 5, exp: now() + 200 }), secret);
    const a = await arrive(w, laptop, prefix64()(1));
    const b = await arrive(w, phone, prefix64()(1));
    expect(b.json().visitorId).toBe(a.json().visitorId);

    const opened = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: laptop },
      {
        body: "Started on the laptop",
        clientMessageId: randomUUID(),
      },
    );
    const id = opened.json().conversation.id;
    const onPhone = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: phone });
    expect(onPhone.statusCode).toBe(200);
    expect(onPhone.json().items.map((c: { id: string }) => c.id)).toEqual([id]);
    const thread = await widgetCall(app, "GET", `${base(w)}/conversations/${id}/messages`, {
      token: phone,
    });
    expect(thread.statusCode).toBe(200);
    expect(await prisma.helpdeskVisitor.count({ where: { widgetId: w.id } })).toBe(1);
  });

  it("🔒 S3 never an instance account: the same id and address open none of the account's chats", async () => {
    const { org, w, secret } = await jwtWidget();
    const person = await asUser(app);
    const account = await prisma.helpdeskConversation.create({
      data: {
        organizationId: org,
        channel: "chat",
        requesterUserId: person.id,
        requesterEmail: person.email,
      },
    });
    const token = sign(honest(w, { sub: person.id, email: person.email }), secret);
    const arrived = await arrive(w, token);
    expect(arrived.statusCode).toBe(200);
    const visitor = await prisma.helpdeskVisitor.findUniqueOrThrow({
      where: { id: arrived.json().visitorId },
    });
    expect(visitor.userId, "a site's token must never link an account").toBeNull();

    const listed = await widgetCall(app, "GET", `${base(w)}/conversations`, { token });
    expect(listed.json()).toMatchObject({ items: [], total: 0 });
    const read = await widgetCall(app, "GET", `${base(w)}/conversations/${account.id}`, { token });
    expect(read.statusCode, "an account's conversation must not open to a site's token").toBe(404);
    // Even with the account's own session beside it: a `jwt` widget links nobody.
    const withSession = await widgetCall(app, "GET", `${base(w)}/conversations`, {
      token,
      origin: null,
      cookie: person.cookie,
    });
    expect(withSession.json()).toMatchObject({ items: [], total: 0 });
  });

  it("S4 two `jwt` widgets of one organisation keep their site users apart", async () => {
    const { org, w: a, secret: sa } = await jwtWidget();
    const { w: b, secret: sb } = await jwtWidget(org);
    const va = (await arrive(a, sign(honest(a), sa))).json().visitorId;
    const vb = (await arrive(b, sign(honest(b), sb))).json().visitorId;
    expect(
      vb,
      "widget B's site user opened widget A's visitor of the same id: a site user must be keyed by (widget, sub), or one site's users read another's chats",
    ).not.toBe(va);
  });

  it("S5 a visitor token still opens an anonymous visitor at a `jwt` widget", async () => {
    const { w } = await jwtWidget();
    const v = await visitorOf(app, w);
    const res = await widgetCall(app, "GET", `${base(w)}/conversations`, { token: v.token });
    expect(res.statusCode).toBe(200);
  });
});

describe("🔒 every refusal is the one 401 an unknown visitor token gets", () => {
  const refused = async (
    w: { key: string },
    token: string,
    why: string,
    known?: { token: string },
  ) => {
    const expected = await unknownAnswer(w);
    const start = await arrive(w, token);
    expect(refusalOf(start), `${why}: POST visitors must be the one 401: ${start.body}`).toEqual(
      expected,
    );
    const call = await widgetCall(app, "GET", `${base(w)}/conversations`, { token });
    expect(refusalOf(call), `${why}: a call must be the one 401: ${call.body}`).toEqual(expected);
    if (known) {
      // The honest token of the same user still works: the refusal was the token's.
      const ok = await widgetCall(app, "GET", `${base(w)}/conversations`, known);
      expect(ok.statusCode).toBe(200);
    }
  };

  it("`alg: none`", async () => {
    const { w, secret } = await jwtWidget();
    const known = sign(honest(w), secret);
    await arrive(w, known);
    const none = `${b64({ alg: "none", typ: "JWT" })}.${b64(honest(w))}.`;
    await refused(w, none, "alg none", { token: known });
  });

  it("HS512, even with the right secret", async () => {
    const { w, secret } = await jwtWidget();
    await arrive(w, sign(honest(w), secret));
    await refused(w, sign(honest(w), secret, "HS512"), "HS512");
  });

  it("RS256, with a key pair, and with the secret posing as a public key", async () => {
    const { w, secret } = await jwtWidget();
    await arrive(w, sign(honest(w), secret));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rs = createSigner({
      key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      algorithm: "RS256",
      noTimestamp: true,
    })(honest(w));
    await refused(w, rs, "RS256");
    // An HS256 signature under a header that claims RS256.
    const good = sign(honest(w), secret).split(".");
    await refused(w, `${b64({ alg: "RS256", typ: "JWT" })}.${good[1]}.${good[2]}`, "alg confusion");
  });

  it("no `exp`", async () => {
    const { w, secret } = await jwtWidget();
    const { exp: _exp, ...claims } = honest(w);
    await refused(w, sign(claims, secret), "no exp");
  });

  it("expired", async () => {
    const { w, secret } = await jwtWidget();
    const known = sign(honest(w), secret);
    await arrive(w, known);
    await refused(w, sign(honest(w, { iat: now() - 600, exp: now() - 120 }), secret), "expired", {
      token: known,
    });
  });

  it("an `exp` too far ahead, and an `iat` too far before it", async () => {
    const { w, secret } = await jwtWidget();
    await arrive(w, sign(honest(w), secret));
    const far = now() + SITE_TOKEN_MAX_LIFETIME_SECONDS + 3600;
    await refused(w, sign(honest(w, { iat: undefined, exp: far }), secret), "far-future exp");
    await refused(
      w,
      sign(honest(w, { iat: now() - 3600, exp: now() + 60 }), secret),
      "a lifetime longer than ten minutes",
    );
  });

  it("an `iat` or an `nbf` in the future", async () => {
    const { w, secret } = await jwtWidget();
    await arrive(w, sign(honest(w), secret));
    await refused(w, sign(honest(w, { iat: now() + 300, exp: now() + 400 }), secret), "future iat");
    await refused(w, sign(honest(w, { nbf: now() + 300 }), secret), "future nbf");
  });

  it("a wrong, a missing or a listed `aud`", async () => {
    const { w, secret } = await jwtWidget();
    await arrive(w, sign(honest(w), secret));
    await refused(w, sign(honest(w, { aud: "hw_another" }), secret), "wrong aud");
    const { aud: _aud, ...claims } = honest(w);
    await refused(w, sign(claims, secret), "no aud");
    await refused(w, sign(honest(w, { aud: [w.key, "hw_another"] }), secret), "aud as a list");
  });

  it("no `sub`, or an empty one", async () => {
    const { w, secret } = await jwtWidget();
    const { sub: _sub, ...claims } = honest(w);
    await refused(w, sign(claims, secret), "no sub");
    await refused(w, sign(honest(w, { sub: "  " }), secret), "blank sub");
  });

  it("the previous secret, after a rotation", async () => {
    const { org, w, secret: old } = await jwtWidget();
    const before = sign(honest(w), old);
    expect((await arrive(w, before)).statusCode).toBe(200);
    const fresh = (await rotateWidgetJwtSecret(org, w.id))!;
    await refused(w, before, "the old secret", { token: sign(honest(w), fresh) });
    await refused(w, sign(honest(w), old), "a new token under the old secret");
  });

  it("a tampered payload", async () => {
    const { w, secret } = await jwtWidget();
    const known = sign(honest(w), secret);
    await arrive(w, known);
    const [head, , sig] = known.split(".");
    await refused(w, `${head}.${b64(honest(w, { sub: "site-user-1" }))}.${sig}`, "tampered", {
      token: known,
    });
  });

  it("widget A's token at widget B, even under B's own secret copied from A", async () => {
    const { org, w: a, secret } = await jwtWidget();
    const { w: b } = await jwtWidget(org);
    const forA = sign(honest(a), secret);
    expect((await arrive(a, forA)).statusCode).toBe(200);
    await refused(b, forA, "A's token at B");
    // B given A's very secret: the audience alone refuses it.
    const sealed = (await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: a.id } }))
      .jwtSecret;
    await prisma.helpdeskWidget.update({ where: { id: b.id }, data: { jwtSecret: sealed } });
    await refused(b, forA, "A's token at B with A's secret");
  });

  it("a widget that is not in `jwt` mode, and one with no secret yet", async () => {
    const { w, secret } = await jwtWidget();
    await prisma.helpdeskWidget.update({
      where: { id: w.id },
      data: { identityMode: "anonymous" },
    });
    resetWidgetCachesForTests();
    await refused(w, sign(honest(w), secret), "not a jwt widget");

    const bare = await widget((await organization()).id, { identityMode: "jwt" });
    await refused(bare, sign(honest(bare), "x".repeat(43)), "no secret");
  });

  it("a site user banned by the organisation, on arrival and on every call", async () => {
    const { org, w, secret } = await jwtWidget();
    const token = sign(honest(w), secret);
    const visitorId = (await arrive(w, token)).json().visitorId;
    const mod = await operator(
      app,
      { id: org, key: (await prisma.organization.findUniqueOrThrow({ where: { id: org } })).key },
      ["helpdesk:moderate"],
    );
    const made = await app.inject({
      method: "POST",
      url: BANS,
      headers: mod.headers,
      payload: { visitorId },
    });
    expect(made.statusCode).toBe(201);
    // From another browser and address too: the ban is the site user's.
    await refused(w, sign(honest(w, { exp: now() + 120 }), secret), "a banned site user");
  });
});
