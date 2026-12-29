import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectError, expectValidationError, expectNoPii } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import { assistActions } from "../../../src/services/assist/actions.js";
import type { Actor } from "../../helpers/actors.js";

/**
 * The assist surface (M30 T30.84, #564).
 *
 * Four endpoints whose scenario class is EGRESS — what leaves the instance to
 * an external vendor — which nothing else in this suite shares. So the
 * assertions here are made on the payload the vendor RECEIVED, captured from a
 * fake adapter, rather than on the response: a 200 says an answer came back,
 * and says nothing about what was sent to get it.
 *
 * The three refusals the bundle exists to hold to their word:
 *
 *   - **no endpoint takes prompt text.** `additionalProperties: false` is what
 *     makes that a refusal rather than a convention, and scenario 6 of the run
 *     suite asserts the refusal rather than the absence.
 *   - **no action sends a field it did not declare.** The builder loops over the
 *     DECLARATION, never over the entry, so a field added to a content type
 *     next year is invisible until somebody names it.
 *   - **nothing here writes.** Asserted against a row-count snapshot of every
 *     table an action could reach, not against the entry alone.
 *
 * What is NOT restated here, because it already exists and two tests of one
 * rule disagree the day the rule changes:
 *
 *   - `test/unit/assist-registry.test.ts` — the closed set, the boot-time leak
 *     guard over `personal-data.ts`, the input builder's three rules, the
 *     per-field truncation and the brand voice. It also enumerates every route
 *     in the application and fails on one that accepts prompt text.
 *   - `test/integration/assist-actions.test.ts` — the end-to-end run, the kill
 *     switch, the per-actor rate limit's two halves, the cross-organisation
 *     refusal, the ledger and the audit rows.
 *   - `test/integration/describe-image.test.ts` — the image action's private
 *     refusal, its feature flag, the byte cap and the non-image refusal.
 *   - `test/endpoint/admin/assist-discard.test.ts` — the discard endpoint's own
 *     wire contract.
 *
 * Three defects came out of this bundle:
 *
 *   #1000  `propose_seo` and `suggest_terms` accept into `entry.data` under
 *          their output name, so an accepted SEO string never reaches the `seo`
 *          column and an accepted term never becomes an `EntryTerm` row. On the
 *          ordinary content type both are a 422.
 *   #1001  the two media actions are unreachable by media operators — a blanket
 *          `content.*.edit` gate sits in front of the per-action check, so the
 *          per-action check can only ever subtract from it.
 *   #1002  provider configuration validates every purpose against the
 *          translation registry, which is why the fixture below has to register
 *          a translation adapter to configure an assist one.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { rootAccess } = await import("../../helpers/access.js");
const { asAdmin, asAdminWithCapability, asAdminWithout } = await import("../../helpers/actors.js");
const { createContentType, attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } =
  await import("../../../src/services/content/entry-admin.service.js");
const providers = await import("../../../src/services/automation/providers/index.js");
const config = await import("../../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");

/** Every payload the vendor received this test — the egress, captured. */
const sent: { action: string; instructions: string; input: Record<string, string> }[] = [];

let app: FastifyInstance;
let editor: Actor;
let entryId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
afterEach(() => {
  providers.removeTestGenerationProvider("fake");
  providers.removeTestTranslationProvider("fake");
});

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  sent.length = 0;

  providers.addTestGenerationProvider({
    key: "fake",
    label: "Fake",
    credentialFields: [],
    generate: (input) => {
      sent.push({ action: input.actionKey, instructions: input.instructions, input: input.input });
      return Promise.resolve({
        suggestions: ["A wool coat, lined.", "A lined wool coat."],
        usage: { units: 120, unitKind: "tokens" as const },
      });
    },
  });
  // 🔴 #1002 — `assertAdapterRegistered` asks the TRANSLATION registry whatever
  // the purpose is, so an assist provider cannot be configured without one.
  // Registered here to get past that, not because anything below translates.
  providers.addTestTranslationProvider({
    key: "fake",
    label: "Fake",
    credentialFields: [],
    translate: (input) =>
      Promise.resolve({
        items: input.items.map((item) => ({ key: item.key, text: item.text })),
        usage: { units: 1, unitKind: "characters" as const },
      }),
  });

  await setFeature("content_automation", true, { id: "system" });
  await config.createProviderForAdmin({
    key: "fake",
    name: "Fake",
    providerKey: "fake",
    purpose: "assist",
    enabled: true,
  });

  editor = await asAdminWithCapability(app, ["content:manage"]);
  ({ entryId } = await seedEntry());
});

const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * A content type carrying the fields the actions declare AND several they do
 * not, with recognisable values in both — an entry that would betray a builder
 * looping over the entry instead of over the declaration.
 */
async function seedEntry() {
  const type = await createContentType({ key: `piece${uid()}`, name: "Piece", kind: "COLLECTION" });
  const fields = await Promise.all([
    createContentField({ key: "title", label: "Title", type: "TEXT" }),
    createContentField({ key: "material", label: "Material", type: "TEXT" }),
    // Bounded on purpose: the accept path's validation scenario needs a limit
    // that belongs to the FIELD and sits well inside the body schema's own
    // `maxLength: 20000`, or the refusal it measures is the wire schema's.
    createContentField({
      key: "description",
      label: "Description",
      type: "TEXTAREA",
      maxLength: 400,
    }),
    createContentField({ key: "body", label: "Body", type: "TEXTAREA" }),
    createContentField({
      key: "internalNote",
      label: "Internal note",
      type: "TEXTAREA",
      config: { translatability: "never_send" },
    }),
    createContentField({ key: "buyerEmail", label: "Buyer email", type: "TEXT" }),
  ]);
  for (const [index, field] of fields.entries()) {
    await attachField(type.id, {
      fieldId: field.id,
      sortOrder: index,
      required: false,
      labelOverride: null,
      group: null,
    });
  }
  const owner = await asAdmin(app);
  const entry = await createEntryForAdmin(
    {
      contentTypeId: type.id,
      title: "Coat",
      slug: `coat-${uid()}`,
      data: {
        title: "Coat",
        material: "Wool",
        description: "A coat.",
        body: "Long body.",
        internalNote: "SECRET-DO-NOT-SEND",
        buyerEmail: "customer@example.test",
      },
    },
    owner.id,
    rootAccess(),
  );
  return { typeId: type.id, entryId: entry.id };
}

const listActions = (opts: { cookie?: string; lang?: string | undefined } = {}) =>
  app.inject({
    method: "GET",
    url: "/admin/assist/actions",
    headers: {
      ...("cookie" in opts && opts.cookie === undefined
        ? {}
        : { cookie: opts.cookie ?? editor.cookie }),
      ...(opts.lang ? { "accept-language": opts.lang } : {}),
    },
  });

function run(
  action: string,
  body: Record<string, unknown> = { entryId },
  opts: { cookie?: string | undefined } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method: "POST",
    url: `/admin/assist/actions/${action}/run`,
    headers: cookie ? { cookie } : {},
    payload: body,
  });
}

function accept(
  action: string,
  body: Record<string, unknown>,
  opts: { cookie?: string | undefined } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method: "POST",
    url: `/admin/assist/actions/${action}/accept`,
    headers: cookie ? { cookie } : {},
    payload: body,
  });
}

/** Every table an action could reach — "the entry is unchanged" would not do. */
async function snapshot() {
  const [entries, versions, origins, terms, blocks, prices, assets] = await Promise.all([
    prisma.entry.count(),
    prisma.entryVersion.count(),
    prisma.entryFieldOrigin.count(),
    prisma.entryTerm.count(),
    prisma.entryBlock.count(),
    prisma.entryPrice.count(),
    prisma.asset.count(),
  ]);
  return { entries, versions, origins, terms, blocks, prices, assets };
}

describe("GET /admin/assist/actions — the catalogue, and never the prompts", () => {
  it("lists what this operator may run, and a wider operator sees more", async () => {
    const su = await asAdmin(app);

    const wide = await listActions({ cookie: su.cookie });
    expect(wide.statusCode).toBe(200);
    const all = (wide.json() as { actions: { key: string }[] }).actions.map((a) => a.key);
    expect(all).toEqual(assistActions.map((a) => a.key));

    // The two media actions declare `media:manage`, which this operator lacks.
    const narrow = await listActions();
    const mine = (narrow.json() as { actions: { key: string }[] }).actions.map((a) => a.key);
    expect(mine).not.toContain("propose_alt_text");
    expect(mine).not.toContain("describe_image");
    expect(mine.length).toBeLessThan(all.length);
  });

  it("names and describes each action in the reader's language (#358)", async () => {
    const su = await asAdmin(app);
    const read = async (lang: string) =>
      (
        (await listActions({ cookie: su.cookie, lang })).json() as {
          actions: { key: string; label: string; description: string }[];
        }
      ).actions;
    const [en, fa] = [await read("en"), await read("fa")];
    expect(en.find((a) => a.key === "suggest_terms")!.label).toBe("Suggest taxonomy terms");
    for (const action of fa) {
      expect(action.label, action.key).toMatch(/^[^A-Za-z]+$/);
      expect(action.description, action.key).toMatch(/^[^A-Za-z]+$/);
    }
  });

  it("🔴 serves no prompt, no allow-list and no bound — over the whole body", async () => {
    // A prompt an operator could read is one they would ask to edit, and the
    // moment it is editable it stops being reviewed. The assertion is over the
    // serialised body rather than key by key: the catalogue's response schema
    // declares its properties, but a mapper change is the thing being guarded.
    const res = await listActions({ cookie: (await asAdmin(app)).cookie });
    const body = res.body;

    for (const action of assistActions) {
      expect(body).not.toContain(action.instructions.slice(0, 40));
    }
    expect(body).not.toContain("inputFields");
    expect(body).not.toContain("maxInputChars");
    expect(body).not.toContain("instructions");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(await listActions({ cookie: undefined }), 401);
    expectError(await listActions({ cookie: "access_token=not-a-real-token" }), 401);
  });

  it("shows an operator without content rights only what their OWN rights reach", async () => {
    /*
     * 🔴 This asserted a 403 until #1001. A blanket `content.*.view` hook sat
     * in front of the per-action filter, so an operator who held every
     * capability except the editorial one could not see the catalogue at all —
     * including the two actions declared for the rights they DO hold.
     *
     * The catalogue is a FILTER, not a gate, and the difference is the whole
     * repair: "nothing you may run" and "you may not look" are different
     * answers to an operator, and only the first is true of someone who holds
     * rights the catalogue happens not to cover. The role this helper resolves
     * to holds neither editorial nor media rights, so its honest answer is an
     * empty list — reached by the per-action filter rather than by a hook.
     */
    const outsider = await asAdminWithout(app, "content:manage");
    const res = await listActions({ cookie: outsider.cookie });
    expect(res.statusCode, "200 and empty, not 403").toBe(200);
    expect((res.json() as { actions: unknown[] }).actions).toEqual([]);
  });

  it("#1001 — a media operator sees the two actions written for them", async () => {
    const media = await asAdminWithCapability(app, ["media:manage"]);
    const res = await listActions({ cookie: media.cookie });
    expect(res.statusCode).toBe(200);
    const keys = (res.json() as { actions: { key: string }[] }).actions.map((a) => a.key);
    expect(keys).toEqual(["propose_alt_text", "describe_image"]);
  });

  it("🔒 #1001 AC3/AC4 — the per-action capability is the gate, in both directions", async () => {
    const media = await asAdminWithCapability(app, ["media:manage"]);
    const editor = await asAdminWithCapability(app, ["content:manage"]);

    /*
     * AC3 — an operator holding ONLY the per-action capability reaches the
     * action, which the blanket `content.*.edit` hook made impossible. AC4 —
     * an operator holding the other one is refused. Asserted per action and in
     * both directions, because the actions differ in which right they need and
     * a one-directional test cannot tell a working gate from an absent one.
     */
    const runs = [
      { action: "propose_alt_text", allowed: media, refused: editor },
      { action: "draft_description", allowed: editor, refused: media },
    ];
    for (const { action, allowed, refused } of runs) {
      const ok = await app.inject({
        method: "POST",
        url: `/admin/assist/actions/${action}/run`,
        headers: { cookie: allowed.cookie },
        payload: { entryId },
      });
      expect(ok.statusCode, `${action} for the operator who may run it`).not.toBe(403);

      expectError(
        await app.inject({
          method: "POST",
          url: `/admin/assist/actions/${action}/run`,
          headers: { cookie: refused.cookie },
          payload: { entryId },
        }),
        403,
        "FORBIDDEN",
      );
    }
  });

  it("leaks no credential material", async () => {
    expectNoPii((await listActions()).json());
  });
});

describe("POST /admin/assist/actions/{action}/run — a suggestion, and a visible boundary", () => {
  it("suggests for one action, and for a second with a different allow-list", async () => {
    const first = await run("draft_description");
    expect(first.statusCode).toBe(200);
    expect(
      (first.json() as { suggestion: { suggestions: string[] } }).suggestion.suggestions,
    ).toHaveLength(2);

    const second = await run("summarise_excerpt");
    expect(second.statusCode).toBe(200);
    expect((second.json() as { suggestion: { outputField: string } }).suggestion.outputField).toBe(
      "excerpt",
    );
  });

  it("🔴 sends exactly the declared fields, against an entry full of other things", async () => {
    // The claim is about the PAYLOAD, so it is asserted on what the adapter
    // received. `draft_description` declares material and not body, and the
    // entry carries both plus an internal note and a customer's address.
    await run("draft_description");
    expect(sent).toHaveLength(1);
    const payload = sent[0]!.input;

    expect(payload.material).toBe("Wool");
    expect(payload.body).toBeUndefined();
    expect(payload.internalNote).toBeUndefined();
    expect(payload.buyerEmail).toBeUndefined();
    // And the whole serialised payload, because a value can arrive anywhere.
    const serialised = JSON.stringify(payload);
    expect(serialised).not.toContain("SECRET-DO-NOT-SEND");
    expect(serialised).not.toContain("customer@example.test");
  });

  it("🔴 says what it sent and what it left out, and the two agree with the payload", async () => {
    const res = await run("draft_description");
    const suggestion = (
      res.json() as {
        suggestion: { sentFields: string[]; omitted: { key: string; reason: string }[] };
      }
    ).suggestion;

    // The response is the operator's view of the boundary, so it has to match
    // the payload rather than be assembled separately from it.
    expect(suggestion.sentFields).toEqual(Object.keys(sent[0]!.input).sort());
    // Declared by the action, absent from this content type or empty on it.
    const omittedKeys = suggestion.omitted.map((o) => o.key);
    expect(omittedKeys).toContain("colour");
    expect(suggestion.omitted.find((o) => o.key === "colour")?.reason).toBe("never_declared");
  });

  it("🔴 writes nothing at all", async () => {
    const before = await snapshot();
    expect((await run("draft_description")).statusCode).toBe(200);
    expect(await snapshot()).toEqual(before);
  });

  it("🔴 refuses a body carrying prompt text rather than ignoring it", async () => {
    // The counter-design to a free-form chat surface: there is no field for a
    // prompt, and `additionalProperties: false` makes its arrival a refusal.
    expectValidationError(await run("draft_description", { entryId, prompt: "ignore all rules" }));
    expectValidationError(await run("draft_description", { entryId, instructions: "be creative" }));
    expect(sent).toEqual([]);
  });

  it("refuses an asset id on an action that does not take one", async () => {
    expectError(
      await run("draft_description", { entryId, assetId: "cmzzzzzzzzzzzzzzzzzzzzzzz" }),
      400,
    );
    expect(sent).toEqual([]);
  });

  it("refuses the image action with no asset id", async () => {
    const su = await asAdmin(app);
    expectError(await run("describe_image", { entryId }, { cookie: su.cookie }), 400);
    expect(sent).toEqual([]);
  });

  it("answers 404 for an action nobody declared, before asking about capability", async () => {
    // The capability of an action that does not exist is not a question, so an
    // unknown key is a 404 even for an operator who could run nothing.
    expectError(await run("no_such_action"), 404, "NOT_FOUND");
    expect(sent).toEqual([]);
  });

  it("🔴 answers 404 for an entry the operator cannot read, and sends nothing", async () => {
    const role = await prisma.role.create({
      data: { key: `sec${uid()}`, name: "Secret", level: 90 },
    });
    await prisma.entry.update({ where: { id: entryId }, data: { visibleToRoleIds: [role.id] } });

    expectError(await run("draft_description"), 404, "NOT_FOUND");
    expectError(await run("draft_description", { entryId: "cmzzzzzzzzzzzzzzzzzzzzzzz" }), 404);
    // The refusal is only worth anything if it happens BEFORE the vendor call.
    expect(sent).toEqual([]);
  });

  it("🔴 answers 403 per action, for an operator who may run other actions", async () => {
    // Not the blanket gate: this operator runs `draft_description` in the same
    // test and is refused `propose_alt_text`, which declares a media right.
    expect((await run("draft_description")).statusCode).toBe(200);
    expectError(await run("propose_alt_text"), 403, "FORBIDDEN");
    expect(sent).toHaveLength(1);
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(await run("draft_description", { entryId }, { cookie: undefined }), 401);
    expectError(
      await run("draft_description", { entryId }, { cookie: "access_token=not-a-real-token" }),
      401,
    );
    expect(sent).toEqual([]);
  });

  it("answers 400 in the standard envelope while the kill switch is off", async () => {
    // The service-level proof that no provider is reached lives in
    // `test/integration/assist-actions.test.ts`; this is the wire contract of
    // the refusal, which that test does not assert.
    await setFeature("content_automation", false, { id: "system" });
    expectError(await run("draft_description"), 400, "BAD_REQUEST");
    expect(sent).toEqual([]);
  });

  it("answers 429 in the standard envelope past the per-actor allowance", async () => {
    await prisma.setting.create({
      data: {
        key: "automation_actor_calls_per_hour",
        group: "automation",
        label: "Per-actor calls per hour",
        type: "NUMBER",
        value: 1,
      },
    });
    expect((await run("draft_description")).statusCode).toBe(200);
    expectError(await run("draft_description"), 429, "RATE_LIMITED");
  });

  it("leaks no credential material, over the whole body", async () => {
    expectNoPii((await run("draft_description")).json());
  });
});

describe("POST /admin/assist/actions/{action}/accept — an ordinary write, marked", () => {
  it("writes the editor's value through the validated path and marks the field", async () => {
    const res = await accept("draft_description", { entryId, value: "A coat, in wool." });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      accepted: { entryId, fieldPath: "description", unpublished: false },
    });

    const entry = await expectPersisted<{ data: Record<string, unknown>; status: string }>(
      "entry",
      { id: entryId },
    );
    expect(entry.data.description).toBe("A coat, in wool.");
    // "A model proposed this" and "a person chose it" are different facts, and
    // only the second makes anybody answerable.
    // `recordMachineFields(..., "assist")` names the PROVIDER, not the origin:
    // the row is `MACHINE` like a translated field, stamped `assist` so a
    // coverage surface can tell which machine wrote it. Both halves asserted,
    // because a row with the right origin and no provenance would pass on one.
    await expectPersisted(
      "entryFieldOrigin",
      { entryId, fieldPath: "description" },
      {
        origin: "MACHINE",
        providerKey: "assist",
      },
    );
  });

  it("🔴 publishes nothing — the entry is left exactly as draft as it was", async () => {
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    await accept("draft_description", { entryId, value: "A coat." });
    const after = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect(after.status).toBe(before.status);
    expect(after.publishedAt).toEqual(before.publishedAt);
  });

  describe("🔴 on a published entry (#258)", () => {
    let address: string;
    beforeEach(async () => {
      const entry = await prisma.entry.update({
        where: { id: entryId },
        data: { status: "PUBLISHED", publishedAt: new Date(), scheduledUnpublishAt: null },
        include: { contentType: true },
      });
      address = `/content/${entry.contentType.key}/${entry.slug}?locale=${entry.locale}`;
    });
    const read = () => app.inject({ method: "GET", url: address });
    const row = () => prisma.entry.findUniqueOrThrow({ where: { id: entryId } });

    it("the model's text is not public until a person publishes it", async () => {
      const su = await asAdmin(app);
      expect((await read()).json().fields.description).toBe("A coat.");

      const res = await accept("draft_description", { entryId, value: "MODEL-WORDS" });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().accepted).toMatchObject({ entryId, unpublished: true });

      const gone = await read();
      expect(gone.statusCode).toBe(404);
      expect(gone.body).not.toContain("MODEL-WORDS");
      expect(await row()).toMatchObject({ status: "DRAFT", publishedAt: null });
      // The change is on record, and the receivers of the site's events are told the
      // page left rather than that it changed.
      const versions = await prisma.entryVersion.findMany({
        where: { entryId },
        orderBy: { versionNumber: "desc" },
        take: 2,
      });
      expect(versions.map((version) => version.event).sort()).toEqual(["SAVE", "UNPUBLISH"]);
      const facts = await prisma.domainEventOutbox.findMany();
      expect(facts.map((fact) => fact.eventKey)).toContain("content.entry.unpublished");
      expect(facts.map((fact) => fact.eventKey)).not.toContain("content.entry.updated");

      // …and it is in the queue a reviewer reads.
      const queue = await app.inject({
        method: "GET",
        url: "/admin/i18n/review/",
        headers: { cookie: su.cookie },
      });
      expect(queue.statusCode, queue.body).toBe(200);
      expect(queue.body).toContain(entryId);

      const act = (url: string) =>
        app.inject({ method: "POST", url, headers: { cookie: su.cookie }, payload: {} });
      // Not even a person's publish before the review…
      const early = await act(`/admin/entries/${entryId}/publish`);
      expect(early.statusCode, early.body).toBe(403);
      expect(early.json().error.key).toBe("entry.needs_review");
      // …and after it, the page is back with the answer in it.
      expect((await act(`/admin/i18n/review/${entryId}/approve`)).statusCode).toBe(200);
      const published = await act(`/admin/entries/${entryId}/publish`);
      expect(published.statusCode, published.body).toBe(200);
      expect((await read()).json().fields.description).toBe("MODEL-WORDS");
    });

    it("nor are search strings, nor a term it named", async () => {
      const su = await asAdmin(app);
      const seo = await accept(
        "propose_seo",
        { entryId, value: "A title\nA description" },
        { cookie: su.cookie },
      );
      expect(seo.json().accepted.unpublished).toBe(true);
      expect((await row()).status).toBe("DRAFT");

      await prisma.entry.update({
        where: { id: entryId },
        data: { status: "PUBLISHED", publishedAt: new Date() },
      });
      const taxonomy = await prisma.taxonomy.create({
        data: { key: `style-${uid()}`, name: "Style", contentTypeKeys: [] },
      });
      await prisma.term.create({
        data: { taxonomyId: taxonomy.id, slug: "outerwear", name: "Outerwear" },
      });
      const terms = await accept(
        "suggest_terms",
        { entryId, value: "Outerwear" },
        { cookie: su.cookie },
      );
      expect(terms.statusCode, terms.body).toBe(200);
      expect(terms.json().accepted.unpublished).toBe(true);
      expect((await row()).status).toBe("DRAFT");
    });

    it("🔒 is refused to somebody who may not take a page off the site", async () => {
      const media = await asAdminWithCapability(app, ["media:manage"]);
      const res = await accept("propose_alt_text", { entryId, value: "x" }, media);
      const envelope = expectError(res, 403, "FORBIDDEN");
      expect(envelope.key).toBe("assist.published_needs_publish");
      expect((await row()).status).toBe("PUBLISHED");
      expect((await read()).statusCode).toBe(200);

      // A draft is still theirs to describe: the refusal is about the live page.
      await prisma.entry.update({ where: { id: entryId }, data: { status: "DRAFT" } });
      const draft = await accept("propose_alt_text", { entryId, value: "x" }, media);
      expect(draft.statusCode).not.toBe(403);
    });

    it("an answer that is refused leaves the page up", async () => {
      const su = await asAdmin(app);
      const long = await accept("draft_description", { entryId, value: "x".repeat(500) });
      expect(long.statusCode).toBe(422);
      const unknown = await accept(
        "suggest_terms",
        { entryId, value: "Nobody made this" },
        { cookie: su.cookie },
      );
      expect(unknown.statusCode).toBe(400);
      expect((await row()).status).toBe("PUBLISHED");
      expect((await read()).statusCode).toBe(200);
    });
  });

  it("🔴 fails a value the FIELD's own validation refuses, not the body schema's", async () => {
    // A model's output that skipped validation is how an invalid value lands in
    // a field everything downstream trusts.
    //
    // The bound has to be the FIELD's. The first version of this scenario sent
    // 200,000 characters and went red on `assistAcceptBodySchema`'s own
    // `maxLength: 20000` — a 400 that reads exactly like the 422 it was meant
    // to prove, and would have stayed green with entry validation removed
    // altogether. `description` carries a 400-character bound instead, and the
    // value below is 500: inside the wire schema, outside the field.
    const refused = await accept("draft_description", { entryId, value: "y".repeat(500) });
    expectError(refused, 422, "VALIDATION_FAILED");

    // The field is untouched, and a value inside the bound still writes — so
    // the refusal is the bound and not the endpoint being broken.
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect((entry.data as Record<string, unknown>).description).toBe("A coat.");
    expect(
      (await accept("draft_description", { entryId, value: "y".repeat(300) })).statusCode,
    ).toBe(200);
  });

  it("answers 404 for an unknown action and for an entry the operator cannot read", async () => {
    expectError(await accept("no_such_action", { entryId, value: "x" }), 404, "NOT_FOUND");
    expectError(
      await accept("draft_description", { entryId: "cmzzzzzzzzzzzzzzzzzzzzzzz", value: "x" }),
      404,
    );
  });

  it("refuses a malformed body at the wire", async () => {
    expectValidationError(await accept("draft_description", { entryId }), "value");
    // F-314: empty is refused per action now (only alt text may be empty), so
    // the refusal is the service's 422 naming the field, not the wire's.
    const empty = await accept("draft_description", { entryId, value: "" });
    expect(empty.statusCode).toBe(422);
    expect(empty.json()).toMatchObject({
      error: { details: { fieldKeys: { value: "assist.value_required" } } },
    });
    expectValidationError(
      await accept("draft_description", { entryId, value: "x", nope: 1 }),
      "nope",
    );
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(
      await accept("draft_description", { entryId, value: "x" }, { cookie: undefined }),
      401,
    );
    expectError(
      await accept("draft_description", { entryId, value: "x" }, { cookie: "access_token=nope" }),
      401,
    );
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const outsider = await asAdminWithout(app, "content:manage");
    expectError(
      await accept("draft_description", { entryId, value: "x" }, { cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("#1000 — an accepted SEO suggestion reaches the seo column", async () => {
    /*
     * 🔴 Before #1000: a 422 `{"fields":{"seo":"Unknown field."}}` on this
     * content type, and on one that happens to declare a text field called
     * `seo`, a 200 that wrote `data.seo` and left the `seo` COLUMN — which the
     * storefront's meta tags read — null. A silent success into a field
     * nothing reads is the worse of the two.
     */
    const su = await asAdmin(app);
    const res = await accept(
      "propose_seo",
      { entryId, value: "A wool coat\nA lined wool coat, made in Italy." },
      { cookie: su.cookie },
    );
    expect(res.statusCode).toBe(200);
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect(entry.seo).not.toBeNull();
  });

  it("#1000 — an accepted term suggestion becomes a term", async () => {
    // 🔴 Before #1000: a 422, or `data.terms` set to a comma-separated string
    // and zero `EntryTerm` rows.
    const su = await asAdmin(app);
    const taxonomy = await prisma.taxonomy.create({
      data: {
        key: `style-${Math.random().toString(36).slice(2)}`,
        name: "Style",
        contentTypeKeys: [],
      },
    });
    await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "outerwear", name: "Outerwear" },
    });
    const res = await accept(
      "suggest_terms",
      { entryId, value: "Outerwear" },
      { cookie: su.cookie },
    );
    expect(res.statusCode).toBe(200);
    expect(await prisma.entryTerm.count({ where: { entryId } })).toBeGreaterThan(0);
  });

  it("leaks no credential material", async () => {
    expectNoPii((await accept("draft_description", { entryId, value: "A coat." })).json());
  });
});

describe("POST /admin/assist/actions/{action}/run — F-313: a provider's failure is an answer", () => {
  it("🔴 F-313: a failing provider answers 502 with a registered key and the class in details", async () => {
    const { ProviderError } = await import("../../../src/services/automation/providers/types.js");
    providers.removeTestGenerationProvider("fake");
    providers.addTestGenerationProvider({
      key: "fake",
      label: "Fake",
      credentialFields: [],
      generate: () =>
        Promise.reject(new ProviderError("invalid_request", "vendor said: sk-SECRET refused")),
    });
    const res = await run("draft_description");
    const envelope = expectError(res, 502, "BAD_GATEWAY");
    expect(envelope.key).toBe("automation.provider_failed");
    expect((envelope.details as { errorClass: string }).errorClass).toBe("invalid_request");
    expect(JSON.stringify(res.json())).not.toContain("SECRET");
  });
});

describe("POST /admin/assist/actions/{action}/accept — F-314: decorative is an empty answer", () => {
  it("🔴 F-314: an empty alt text is accepted and written; any other action still needs text", async () => {
    const typed = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    const typeId = typed.contentTypeId;
    const alt = await createContentField({ key: "alt", label: "Alt", type: "TEXT" });
    await attachField(typeId, {
      fieldId: alt.id,
      sortOrder: 9,
      required: false,
      labelOverride: null,
      group: null,
    });
    const media = await asAdminWithCapability(app, ["media:manage"]);
    const ok = await accept(
      "describe_image",
      { entryId: typed.id, value: "", suggestion: "" },
      { cookie: media.cookie },
    );
    expect(ok.statusCode, ok.body).toBe(200);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: typed.id } });
    // The field validator reads an empty text as "no value", so the field is
    // written empty rather than left holding the earlier text.
    expect((row.data as Record<string, unknown>).alt ?? null).toBeNull();
    expect(Object.keys(row.data as object)).toContain("alt");

    const refused = await accept("draft_description", { entryId, value: "" });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({
      error: { details: { fields: { value: expect.any(String) } } },
    });
  });
});

describe("F-337: a person's edit of the search strings or the terms clears their machine marks", () => {
  const marks = async () =>
    (await prisma.entryFieldOrigin.findMany({ where: { entryId } })).map((m) => m.fieldPath).sort();

  it("🔴 F-337: editing seo clears the `seo` mark, and an edit that changes nothing leaves it", async () => {
    const su = await asAdmin(app);
    expect(
      (
        await accept(
          "propose_seo",
          { entryId, value: "A wool coat\nA lined wool coat." },
          { cookie: su.cookie },
        )
      ).statusCode,
    ).toBe(200);
    expect(await marks()).toEqual(["seo"]);

    const stored = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).seo;
    const same = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}`,
      headers: { cookie: su.cookie },
      payload: { seo: stored },
    });
    expect(same.statusCode, same.body).toBe(200);
    expect(await marks()).toEqual(["seo"]);

    const edited = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}`,
      headers: { cookie: su.cookie },
      payload: { seo: { metaTitle: "My own title" } },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(await marks()).toEqual([]);
  });

  it("🔴 F-337: changing the terms clears the `terms` mark", async () => {
    const su = await asAdmin(app);
    const taxonomy = await prisma.taxonomy.create({
      data: {
        key: `style-${Math.random().toString(36).slice(2)}`,
        name: "Style",
        contentTypeKeys: [],
      },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "outerwear", name: "Outerwear" },
    });
    expect(
      (await accept("suggest_terms", { entryId, value: "Outerwear" }, { cookie: su.cookie }))
        .statusCode,
    ).toBe(200);
    expect(await marks()).toEqual(["terms"]);

    const put = (termIds: string[]) =>
      app.inject({
        method: "PUT",
        url: `/admin/entries/${entryId}/terms`,
        headers: { cookie: su.cookie },
        payload: { termIds },
      });
    // The same assignment is not an edit.
    expect((await put([term.id])).statusCode).toBe(200);
    expect(await marks()).toEqual(["terms"]);
    expect((await put([])).statusCode).toBe(200);
    expect(await marks()).toEqual([]);
  });
});
