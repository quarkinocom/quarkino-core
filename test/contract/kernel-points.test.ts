import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The extension points the kernel declares for a module to fill (M76 T76.2):
 * each read where the kernel used to import the module, held with the module
 * composed and without it.
 */

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");
const { assertDecoratorCallsInner } = await import("../../src/services/decoration/contract.js");
const { HTTP_NOT_FOUND, NOT_FOUND } = await import("../../src/modules/kernel/public/not-found.js");
const { redirectsAndBrokenLinks } = await import("../../src/services/seo/not-found.decorator.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { deleteOrganization } =
  await import("../../src/services/organization/organization-admin.service.js");
const { dischargeDueErasures } =
  await import("../../src/services/privacy/deferred-erasure.service.js");
const { makePendingErasure } = await import("../helpers/fiscal.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { softDeleteUserIfAllowed } = await import("../../src/repositories/user/user.repository.js");
const { defineSharedSchema, sharedSchemasOf } = await import("../../src/models/shared.schemas.js");
const { MARKETING_CONSENT } = await import("../../src/modules/kernel/public/marketing-consent.js");
const { hasMarketingConsent, mergeConsentOnRegistration, recordedConsentFor, unsubscribeUrlFor } =
  await import("../../src/services/notifications/consent.js");
const { customersExport } =
  await import("../../src/services/export/definitions/customers.export.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { FORM_STORE } = await import("../../src/modules/kernel/public/form-store.js");
const { findFormSubmission, findInstanceForm, findInstanceFormBySlug, findStoredInstanceForm } =
  await import("../../src/services/organization/instance-references.js");
const { ORDER_STORE } = await import("../../src/modules/kernel/public/order-store.js");
const { findBuyersOrder, findPaidBuyers } =
  await import("../../src/services/organization/order-references.js");
const { PRIVATE_FILE_DOORS } = await import("../../src/modules/kernel/public/private-files.js");
const { defineStrategy } = await import("../../src/services/strategies/define.js");
const { mintDoorLink, mintOwnPrivateLink, redeemPrivateLink } =
  await import("../../src/services/media/private-link.service.js");
type SharedSchema = import("../../src/models/shared.schemas.js").SharedSchema;

/** A module that declares nothing, so an app can be built without content. */
const bare = defineModule({
  id: "points_probe",
  label: "Points probe",
  description: "Declares nothing, so an app can be built without the content module.",
});

/**
 * The collector's first query, which it makes before its first await: so by
 * the time a 404 is answered, a collected path has asked for its row. Read as
 * an ordering fact rather than by waiting for the write (#663).
 */
const collectorLookups = () => vi.spyOn(prisma.notFoundPath, "findUnique");

describe("kernel.http.notFound (T76.2)", () => {
  let withContent: FastifyInstance;
  let withoutContent: FastifyInstance;

  beforeAll(async () => {
    withContent = await buildApp({ modules: ["content"] });
    withoutContent = await buildApp({ modules: [bare] });
    await Promise.all([withContent.ready(), withoutContent.ready()]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([withContent.close(), withoutContent.close()]);
  });
  beforeEach(async () => {
    await resetDatabase();
    await bustRedirects();
    vi.restoreAllMocks();
  });

  it("is the kernel's, and content's redirects wrap it", () => {
    const composed = composeUnits(selectModules(["content"]).units);
    expect(composed.slot("decoratables").owned).toContainEqual({
      owner: "kernel",
      entry: HTTP_NOT_FOUND,
    });
    expect(composed.slot("decorators").owned).toContainEqual({
      owner: "content",
      entry: redirectsAndBrokenLinks,
    });
  });

  it("content's decorator calls the kernel's answer it wraps (T76.6 AC3)", async () => {
    await assertDecoratorCallsInner(redirectsAndBrokenLinks, {
      args: [{ url: "/nowhere", method: "GET", referrer: null }],
      returns: NOT_FOUND,
    });
  });

  it("leaves an answer it wraps alone when that answer is already a redirect", async () => {
    await prisma.redirect.create({ data: { sourcePath: "/moved", target: "/by-content" } });
    const outer = { kind: "redirect" as const, target: "/by-another", statusCode: 307 };
    const answer = await redirectsAndBrokenLinks.decorate(() => Promise.resolve(outer))({
      url: "/moved",
      method: "GET",
      referrer: null,
    });
    expect(answer).toBe(outer);
  });

  it("serves a moved page and collects a broken link with content, as before", async () => {
    await prisma.redirect.create({
      data: { sourcePath: "/old-page", target: "/new-page", statusCode: 301 },
    });
    const moved = await withContent.inject({ method: "GET", url: "/old-page" });
    expect([moved.statusCode, moved.headers.location]).toEqual([301, "/new-page"]);

    const lookups = collectorLookups();
    const missing = await withContent.inject({ method: "GET", url: "/never-was" });
    expect(missing.statusCode).toBe(404);
    expect(lookups).toHaveBeenCalledWith(
      expect.objectContaining({ where: { path: "/never-was" } }),
    );
  });

  it("answers the kernel's envelope 404 without content: no redirect, nothing collected", async () => {
    await prisma.redirect.create({
      data: { sourcePath: "/old-page", target: "/new-page", statusCode: 301 },
    });
    const lookups = collectorLookups();
    const res = await withoutContent.inject({ method: "GET", url: "/old-page" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: "NOT_FOUND", key: "error.not_found", message: "Not found." },
    });
    expect(lookups).not.toHaveBeenCalled();
  });
});

describe("organizationDeleteSteps (T76.2)", () => {
  beforeEach(async () => resetDatabase());

  /** A suspended organisation holding one short link, ready to be deleted. */
  async function doomedWithALink() {
    const organization = await prisma.organization.create({
      data: {
        key: `doomed-${Math.random().toString(36).slice(2, 8)}`,
        name: "Doomed",
        status: "SUSPENDED",
      },
    });
    const key = `spring-${Math.random().toString(36).slice(2, 8)}`;
    await prisma.shortLink.create({
      data: { key, targetType: "URL", targetUrl: "/promo", organizationId: organization.id },
    });
    return { organization, key };
  }

  it("keeps a deleted organisation's short-link keys claimed with content known and off", async () => {
    // As an instance without content composes it: content is known, not enabled.
    const withoutContent = composeSelection(selectModules([bare]), undefined);
    expect(withoutContent.slot("organizationDeleteSteps").entries).toEqual([]);

    const { organization, key } = await doomedWithALink();
    await runInComposition(withoutContent, () => deleteOrganization(organization.id));

    expect(await prisma.shortLink.count({ where: { key } })).toBe(0);
    expect(await prisma.shortLinkKeyClaim.findUnique({ where: { key } })).toMatchObject({
      organizationId: null,
    });
  });
});

describe("erasureDischargeSteps (B8)", () => {
  beforeEach(async () => resetDatabase());

  /** A postponed erasure that has come due, of an invoice with one rendered page. */
  async function dueWithAPage() {
    const executableAt = new Date(Date.UTC(2037, 0, 1));
    const { documentId } = await makePendingErasure(executableAt);
    await prisma.legalDocumentRender.create({
      data: { documentId, locale: "en", calendar: "gregory", status: "PENDING" },
    });
    return { documentId, asOf: new Date(Date.UTC(2037, 0, 2)) };
  }

  it("takes a document's rendered pages away with commerce known and off", async () => {
    // As an instance without commerce composes it: commerce is known, not enabled.
    const withoutCommerce = composeSelection(selectModules([bare]), undefined);
    expect(withoutCommerce.slot("erasureDischargeSteps").entries).toEqual([]);

    const { documentId, asOf } = await dueWithAPage();
    const result = await runInComposition(withoutCommerce, () => dischargeDueErasures(asOf));

    expect(result).toMatchObject({ due: 1, discharged: 1 });
    expect(await prisma.legalDocumentRender.count({ where: { documentId } })).toBe(0);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(0);
  });

  it("leaves the request pending, and the document standing, when a step fails", async () => {
    const failing = defineModule({
      id: "discharge_failing",
      label: "Failing",
      description: "Contributes a discharge step that throws.",
      contributes: {
        erasureDischargeSteps: [
          {
            key: "discharge_failing.files",
            description: "Throws.",
            run: () => Promise.reject(new Error("the store is down")),
          },
        ],
      },
    });
    const { documentId, asOf } = await dueWithAPage();
    const result = await runInComposition(composeUnits(selectModules([failing]).units), () =>
      dischargeDueErasures(asOf),
    );

    expect(result).toMatchObject({ due: 1, discharged: 0 });
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(1);
    expect(await prisma.pendingErasure.count({ where: { dischargedAt: null } })).toBe(1);
  });
});

describe("exportSectionBuilders (#182)", () => {
  beforeEach(async () => resetDatabase());

  it("renders the helpdesk's section with the helpdesk known and off", async () => {
    // As an instance that does not name the opt-in helpdesk composes it.
    const withoutHelpdesk = composeSelection(selectModules([bare]), undefined);
    expect(withoutHelpdesk.slot("exportSectionBuilders").entries).toEqual([]);

    const person = await prisma.user.create({ data: { email: "copy@example.com" } });
    const org = await prisma.organization.create({ data: { key: "copy-org", name: "Copy" } });
    await prisma.helpdeskConversation.create({
      data: {
        organizationId: org.id,
        channel: "form",
        requesterUserId: person.id,
        requesterName: "Sara",
      },
    });
    const bundle = await runInComposition(withoutHelpdesk, () => buildExportBundle(person.id));
    expect(bundle.sections.support).toEqual([expect.objectContaining({ requesterName: "Sara" })]);
  });

  it("fails the export loudly when a builder throws, rather than drop its section", async () => {
    const failing = defineModule({
      id: "export_failing",
      label: "Failing",
      description: "Renders a section, and its store is down.",
      contributes: {
        exportSectionBuilders: [
          {
            section: "failingProbes",
            description: "Throws.",
            build: () => Promise.reject(new Error("the store is down")),
          },
        ],
      },
    });
    const person = await prisma.user.create({ data: { email: "failing@example.com" } });
    await expect(
      runInComposition(composeUnits(selectModules([failing]).units), () =>
        buildExportBundle(person.id),
      ),
    ).rejects.toThrow(/the store is down/);
  });

  it("refuses a section the kernel renders already, rather than overwrite it", async () => {
    const clashing = defineModule({
      id: "export_clashing",
      label: "Clashing",
      description: "Renders a section the kernel writes.",
      contributes: {
        exportSectionBuilders: [
          { section: "profile", description: "A second profile.", build: async () => ({}) },
        ],
      },
    });
    const person = await prisma.user.create({ data: { email: "clash@example.com" } });
    await expect(
      runInComposition(composeUnits(selectModules([clashing]).units), () =>
        buildExportBundle(person.id),
      ),
    ).rejects.toThrow(/Export section "profile" is rendered twice/);
  });
});

describe("accountErasureSteps (#182 C12)", () => {
  beforeEach(async () => resetDatabase());

  it("runs the helpdesk's step with the helpdesk known and off", async () => {
    // As an instance that does not name the opt-in helpdesk composes it.
    const withoutHelpdesk = composeSelection(selectModules([bare]), undefined);
    expect(withoutHelpdesk.slot("accountErasureSteps").entries).toEqual([]);

    const person = await prisma.user.create({ data: { email: "erased@example.com" } });
    const org = await prisma.organization.create({ data: { key: "erase-org", name: "Erase" } });
    const conversation = await prisma.helpdeskConversation.create({
      data: { organizationId: org.id, channel: "portal", requesterUserId: person.id },
    });
    await prisma.helpdeskTicket.create({
      data: { conversationId: conversation.id, organizationId: org.id, number: 1, subject: "Help" },
    });
    expect(await runInComposition(withoutHelpdesk, () => softDeleteUserIfAllowed(person.id))).toBe(
      "ok",
    );
    expect(
      await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: conversation.id } }),
    ).toMatchObject({ status: "CLOSED", subject: "" });
  });

  // Composed as an instance is, every module known, so the erasure's history
  // capture knows every module's vocabulary.
  /** A module whose step leaves `settled` for after the commit, and one whose step may throw. */
  function stepping(settled: string[], throws: "step" | "settle" | null) {
    return defineModule({
      id: "erasure_probe",
      label: "Probe",
      description: "Contributes an erasure step that settles, or throws.",
      contributes: {
        accountErasureSteps: [
          {
            key: "erasure_probe.settles",
            description: "Settles after the commit.",
            run: async (_tx, subject) => async () => {
              if (throws === "settle") throw new Error("the store is down");
              settled.push(subject.id);
            },
          },
          {
            key: "erasure_probe.throws",
            description: "Throws inside the erasure, or not.",
            run: () =>
              throws === "step" ? Promise.reject(new Error("refused")) : Promise.resolve(),
          },
        ],
      },
    });
  }

  it("settles after the commit, and a step that throws undoes the erasure and settles nothing", async () => {
    const settled: string[] = [];
    const kept = await prisma.user.create({ data: { email: "kept@example.com" } });
    await expect(
      runInComposition(
        composeSelection(selectModules([stepping(settled, "step")]), undefined),
        () => softDeleteUserIfAllowed(kept.id),
      ),
    ).rejects.toThrow(/refused/);
    expect(settled).toEqual([]);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: kept.id } })).toMatchObject({
      email: "kept@example.com",
      deletedAt: null,
    });

    const gone = await prisma.user.create({ data: { email: "gone@example.com" } });
    await runInComposition(
      composeSelection(selectModules([stepping(settled, null)]), undefined),
      () => softDeleteUserIfAllowed(gone.id),
    );
    expect(settled).toEqual([gone.id]);
  });

  it("keeps the erasure when a settle fails after the commit", async () => {
    const person = await prisma.user.create({ data: { email: "settle@example.com" } });
    expect(
      await runInComposition(
        composeSelection(selectModules([stepping([], "settle")]), undefined),
        () => softDeleteUserIfAllowed(person.id),
      ),
    ).toBe("ok");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.email).not.toBe("settle@example.com");
  });
});

describe("sharedSchemas (T76.2)", () => {
  it("owns each component by its unit: the kernel's own, and each module's", () => {
    const composed = composeUnits(selectModules("all").units);
    const owners = Object.fromEntries(
      composed
        .slot<SharedSchema>("sharedSchemas")
        .owned.map(({ owner, entry }) => [entry.$id, owner]),
    );
    expect(owners).toMatchObject({
      ErrorResponse: "kernel",
      Actor: "kernel",
      Asset: "kernel",
      fieldComputation: "kernel",
      Entry: "content",
      PublicEntry: "content",
      MenuItemNode: "content",
      TermNode: "content",
      Order: "commerce",
      Price: "commerce",
      Cart: "commerce",
    });
  });

  it("is every known unit's, enabled or not, in $id order", () => {
    // Commerce known and off: its components are listed all the same, as the
    // spec has always listed every module's.
    const withoutCommerce = composeSelection(selectModules(["content"]), undefined);
    const composedIds = withoutCommerce
      .slot<SharedSchema>("sharedSchemas")
      .entries.map((schema) => schema.$id);
    expect(composedIds).not.toContain("Order");

    const ids = sharedSchemasOf(withoutCommerce).map((schema) => schema.$id);
    expect(ids).toEqual(expect.arrayContaining(["Order", "Cart", "Entry", "ErrorResponse"]));
    expect(ids).toEqual([...ids].sort());
  });

  it("refuses a component no route could name, and one two units name", () => {
    expect(() => defineSharedSchema({ $id: "Order#" })).toThrow(/needs an \$id of letters/);
    expect(() => defineSharedSchema({ $id: "An order" })).toThrow(/needs an \$id of letters/);
    expect(() => defineSharedSchema({} as SharedSchema)).toThrow(/"undefined" needs an \$id/);

    const twin = defineModule({
      id: "points_twin",
      label: "Points twin",
      description: "Names a component commerce already names.",
      contributes: { sharedSchemas: [{ $id: "Order", type: "object" } as SharedSchema] },
    });
    expect(() =>
      composeUnits(selectModules(["content", "commerce", "engagement", twin]).units),
    ).toThrow(/"Order" is contributed to sharedSchemas twice: by "commerce" and by "points_twin"/);
  });

  it("lists in an app without a module every shared schema, and the named shapes of its own operations, in the published order", async () => {
    const app = await buildApp({ modules: [bare] });
    try {
      await app.ready();
      const live = app.swagger() as { components: { schemas: Record<string, unknown> } };
      const published = JSON.parse(readFileSync("docs/endpoints/openapi.json", "utf8")) as {
        components: { schemas: Record<string, unknown> };
      };
      const listed = Object.keys(live.components.schemas);
      expect(listed).toEqual(
        Object.keys(published.components.schemas).filter((name) => listed.includes(name)),
      );
      // A route may name a shared schema whatever is composed (`Price#`), so
      // each is there; a `namedSchema` is there with an operation that has it.
      expect(listed).toEqual(
        expect.arrayContaining(
          sharedSchemasOf(composeSelection(selectModules("all"), undefined)).map(({ $id }) => $id),
        ),
      );
      expect(listed).toContain("AdminProfile");
      expect(listed).not.toContain("Coupon");
      // And the validator resolves a module's component as the spec names it.
      const validate = app.validatorCompiler!({
        schema: { $ref: "Price#" },
        method: "POST",
        url: "/points",
        httpPart: "body",
      });
      expect([validate(null), validate("a price")]).toEqual([true, false]);
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe("kernel.notifications.consent (T76.2)", () => {
  beforeEach(async () => resetDatabase());

  const ADDRESS = "consenting@example.test";
  const withEngagement = composeSelection(selectModules("all"), undefined);
  const withoutEngagement = composeSelection(selectModules(["content", "commerce"]), undefined);

  /** A subscriber who confirmed, and the account the address later became. */
  async function subscribedAccount() {
    await prisma.newsletterSubscriber.create({
      data: { email: ADDRESS, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });
    return prisma.user.create({ data: { email: ADDRESS, role: "CUSTOMER" } });
  }

  it("is the kernel's, with its own answer, and engagement keeps the record", () => {
    const composed = composeUnits(selectModules("all").units);
    expect(composed.slot("strategySlots").owned).toContainEqual({
      owner: "kernel",
      entry: MARKETING_CONSENT,
    });
    const owners = composed
      .slot<{ slot: string; key: string }>("strategies")
      .owned.filter(({ entry }) => entry.slot === MARKETING_CONSENT.id)
      .map(({ owner, entry }) => `${entry.key}:${owner}`);
    expect(owners.sort()).toEqual(["none:kernel", "record:engagement"]);
  });

  it("answers from the newsletter's subscribers with engagement on", async () => {
    const account = await subscribedAccount();
    await runInComposition(withEngagement, async () => {
      expect(await hasMarketingConsent(` ${ADDRESS.toUpperCase()} `)).toBe(true);
      expect(await unsubscribeUrlFor(ADDRESS, "https://api.example.test")).toMatch(
        /^https:\/\/api\.example\.test\/newsletter\/unsubscribe\/[\w-]+\.[\w-]+$/,
      );
      await mergeConsentOnRegistration(ADDRESS, account.id);
    });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).marketingConsent,
    ).toBe(true);
  });

  it("fails closed with engagement off: nobody has consented, no link, the account untouched", async () => {
    const account = await subscribedAccount();
    await runInComposition(withoutEngagement, async () => {
      expect(await hasMarketingConsent(ADDRESS)).toBe(false);
      expect(await unsubscribeUrlFor(ADDRESS, "https://api.example.test")).toBeUndefined();
      await mergeConsentOnRegistration(ADDRESS, account.id);
    });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).marketingConsent,
    ).toBe(false);
  });

  /** One account linked to its subscriber, one known only by address, one never asked. */
  async function threeAccounts() {
    const [linked, byAddress, unasked] = await Promise.all(
      ["linked", "by-address", "unasked"].map((name) =>
        prisma.user.create({ data: { email: `${name}@example.test`, role: "CUSTOMER" } }),
      ),
    );
    await prisma.newsletterSubscriber.create({
      // Subscribed under an address the account no longer has.
      data: {
        email: "old-address@example.test",
        userId: linked!.id,
        consentStatus: "SUBSCRIBED",
        source: "CHECKOUT",
      },
    });
    await prisma.newsletterSubscriber.create({
      data: { email: byAddress!.email!, consentStatus: "UNSUBSCRIBED", source: "FOOTER" },
    });
    return { linked: linked!, byAddress: byAddress!, unasked: unasked! };
  }
  const subjects = (accounts: Record<string, { id: string; email: string | null }>) =>
    Object.values(accounts).map(({ id, email }) => ({ userId: id, email: email! }));

  it("says what the record holds for a list of accounts, by link and by address (#1310)", async () => {
    const accounts = await threeAccounts();
    const recorded = await runInComposition(withEngagement, () =>
      recordedConsentFor(subjects(accounts)),
    );
    expect(Object.fromEntries(recorded)).toEqual({
      [accounts.linked.id]: { status: "SUBSCRIBED", source: "CHECKOUT" },
      [accounts.byAddress.id]: { status: "UNSUBSCRIBED", source: "FOOTER" },
    });
    // With no record kept, nobody has been asked.
    const none = await runInComposition(withoutEngagement, () =>
      recordedConsentFor(subjects(accounts)),
    );
    expect(none.size).toBe(0);
  });

  it("gives commerce's customer export its consent columns, and `none` with engagement off (#1310)", async () => {
    const accounts = await threeAccounts();
    const page = () =>
      customersExport.page(
        {
          filters: {},
          scope: {
            scope: "all",
            orgScope: "all",
            where: {},
            organizationId: ROOT_ORGANIZATION_ID,
            actorId: accounts.unasked.id,
          },
          columns: customersExport.columns,
          batchSize: 50,
          now: new Date(),
        } as never,
        null,
      );
    const consents = (rows: readonly Record<string, unknown>[]) =>
      Object.fromEntries(rows.map((row) => [row.email, [row.consentStatus, row.consentSource]]));

    const on = await runInComposition(withEngagement, page);
    expect(consents(on.rows)).toEqual({
      "linked@example.test": ["SUBSCRIBED", "CHECKOUT"],
      "by-address@example.test": ["UNSUBSCRIBED", "FOOTER"],
      "unasked@example.test": ["none", ""],
    });

    const off = await runInComposition(withoutEngagement, page);
    expect(consents(off.rows)).toEqual({
      "linked@example.test": ["none", ""],
      "by-address@example.test": ["none", ""],
      "unasked@example.test": ["none", ""],
    });
  });
});

describe("kernel.references.forms (T76.2)", () => {
  beforeEach(async () => resetDatabase());

  const withEngagement = composeSelection(selectModules("all"), undefined);
  const withoutEngagement = composeSelection(selectModules(["content", "commerce"]), undefined);

  const instanceForm = () =>
    prisma.form.create({
      data: { slug: "delivery-details", title: "Delivery details", status: "PUBLISHED" },
    });

  it("is the kernel's, with its own answer, and engagement keeps the forms", () => {
    const composed = composeUnits(selectModules("all").units);
    expect(composed.slot("strategySlots").owned).toContainEqual({
      owner: "kernel",
      entry: FORM_STORE,
    });
    const owners = composed
      .slot<{ slot: string; key: string }>("strategies")
      .owned.filter(({ entry }) => entry.slot === FORM_STORE.id)
      .map(({ owner, entry }) => `${entry.key}:${owner}`);
    expect(owners.sort()).toEqual(["none:kernel", "store:engagement"]);
  });

  it("resolves the instance's own form with engagement on, by id and by slug", async () => {
    const form = await instanceForm();
    await runInComposition(withEngagement, async () => {
      expect((await findInstanceForm(form.id))?.id).toBe(form.id);
      expect((await findStoredInstanceForm(form.id))?.id).toBe(form.id);
      expect((await findInstanceFormBySlug(form.slug, "public"))?.id).toBe(form.id);
      expect(await findStoredInstanceForm("form-that-never-existed")).toBeNull();
    });
  });

  it("reads a submission in the form's organisation only, and none with engagement off (#182 C7)", async () => {
    const form = await instanceForm();
    const other = await prisma.organization.create({ data: { key: "other-org", name: "Other" } });
    const submission = await prisma.formSubmission.create({
      data: {
        formId: form.id,
        organizationId: form.organizationId,
        contactName: "Guest Person",
        contactEmail: "guest@example.test",
        locale: "fa",
        valuesJson: [
          { key: "topic", label: "Topic", type: "TEXT", value: "Late parcel" },
          { key: "count", type: "NUMBER", value: 2 },
        ],
      },
    });
    await runInComposition(withEngagement, async () => {
      expect(await findFormSubmission(submission.id, form.organizationId)).toEqual({
        id: submission.id,
        formId: form.id,
        organizationId: form.organizationId,
        formTitle: "Delivery details",
        userId: null,
        contactName: "Guest Person",
        contactEmail: "guest@example.test",
        contactPhone: null,
        locale: "fa",
        answers: [
          { label: "Topic", value: "Late parcel" },
          { label: "count", value: 2 },
        ],
      });
      expect(await findFormSubmission(submission.id, other.id)).toBeNull();
    });
    await runInComposition(withoutEngagement, async () => {
      expect(await findFormSubmission(submission.id, form.organizationId)).toBeNull();
    });
  });

  it("with engagement off: a named form is unknown, a stored one is the instance's 503", async () => {
    const form = await instanceForm();
    await runInComposition(withoutEngagement, async () => {
      expect(await findInstanceForm(form.id)).toBeNull();
      expect(await findInstanceFormBySlug(form.slug, "public")).toBeNull();
      await expect(findStoredInstanceForm(form.id)).rejects.toMatchObject({
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
        messageKey: "organization.form_store_unavailable",
      });
    });
  });
});

describe("kernel.references.orders (#182 C6)", () => {
  beforeEach(async () => resetDatabase());

  const withCommerce = composeSelection(selectModules("all"), undefined);
  const withoutCommerce = composeSelection(selectModules(["content"]), undefined);

  async function orderOf(userId: string | null, organizationId: string) {
    return prisma.order.create({
      data: {
        organizationId,
        orderNumber: `KP-${Math.random().toString(36).slice(2, 10)}`,
        userId,
        email: "buyer@example.test",
        stateKey: "processing",
        currency: "EUR",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
  }

  it("is the kernel's, with its own answer, and commerce keeps the orders", () => {
    const composed = composeUnits(selectModules("all").units);
    expect(composed.slot("strategySlots").owned).toContainEqual({
      owner: "kernel",
      entry: ORDER_STORE,
    });
    const owners = composed
      .slot<{ slot: string; key: string }>("strategies")
      .owned.filter(({ entry }) => entry.slot === ORDER_STORE.id)
      .map(({ owner, entry }) => `${entry.key}:${owner}`);
    expect(owners.sort()).toEqual(["none:kernel", "store:commerce"]);
  });

  it("answers the buyer's own order with its organisation, and null for anybody else's", async () => {
    const seller = await prisma.organization.create({ data: { key: "kp-seller", name: "Seller" } });
    const [buyer, stranger] = await Promise.all([
      prisma.user.create({ data: { email: "kp-buyer@example.test" } }),
      prisma.user.create({ data: { email: "kp-stranger@example.test" } }),
    ]);
    const order = await orderOf(buyer.id, seller.id);
    await runInComposition(withCommerce, async () => {
      expect(await findBuyersOrder(order.id, buyer.id)).toEqual({
        id: order.id,
        organizationId: seller.id,
        orderNumber: order.orderNumber,
      });
      expect(await findBuyersOrder(order.id, stranger.id)).toBeNull();
      expect(await findBuyersOrder("order-that-never-existed", buyer.id)).toBeNull();
    });
  });

  it("with commerce off: no order resolves", async () => {
    const buyer = await prisma.user.create({ data: { email: "kp-off@example.test" } });
    const order = await orderOf(buyer.id, ROOT_ORGANIZATION_ID);
    await runInComposition(withoutCommerce, async () => {
      expect(await findBuyersOrder(order.id, buyer.id)).toBeNull();
    });
  });

  it("answers which of the people asked about paid for a product, and only them; with commerce off, none", async () => {
    const type = await prisma.contentType.create({
      data: { key: "kp-product-type", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "P", slug: "kp-product", locale: "en", data: {} },
    });
    const [paid, unpaid, unasked] = await Promise.all(
      ["kp-paid", "kp-unpaid", "kp-unasked"].map((name) =>
        prisma.user.create({ data: { email: `${name}@example.test` } }),
      ),
    );
    for (const [user, paymentStatus] of [
      [paid!, "PAID"],
      [unpaid!, "PENDING"],
      [unasked!, "PAID"],
    ] as const) {
      const order = await orderOf(user.id, ROOT_ORGANIZATION_ID);
      await prisma.order.update({
        where: { id: order.id },
        data: {
          paymentStatus,
          lines: { create: { productEntryId: product.id, title: "P", unitPriceCents: 1 } },
        },
      });
    }
    const seller = await prisma.organization.create({ data: { key: "kp-other", name: "Other" } });
    await runInComposition(withCommerce, async () => {
      expect([...(await findPaidBuyers(product, [paid!.id, unpaid!.id]))]).toEqual([paid!.id]);
      expect([...(await findPaidBuyers(product, []))]).toEqual([]);
      // Another seller's product of the same group is not what these orders bought from.
      expect([
        ...(await findPaidBuyers({ ...product, organizationId: seller.id }, [paid!.id])),
      ]).toEqual([]);
    });
    await runInComposition(withoutCommerce, async () => {
      expect([...(await findPaidBuyers(product, [paid!.id]))]).toEqual([]);
    });
  });
});

describe("kernel.media.privateFileDoors (#182 C6)", () => {
  beforeEach(async () => resetDatabase());

  /** A door that says yes to one reader, and a switch to withdraw it. */
  const answer = { allowed: "user:allowed" as string | null };
  const probeDoor = defineStrategy(PRIVATE_FILE_DOORS, {
    key: "probe_door_files",
    label: "Probe door",
    implementation: { mayRead: (reader: string) => Promise.resolve(reader === answer.allowed) },
  });
  const doorProbe = defineModule({
    id: "door_probe",
    label: "Door probe",
    description: "Opens the files of its own upload policy to one reader.",
    contributes: { strategies: [probeDoor] },
  });
  const withDoor = composeSelection(selectModules(["content", doorProbe]), undefined);

  async function aDoorFile(policyKey = "probe_door_files") {
    const base = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: "default" } });
    const {
      id: _id,
      createdAt: _c,
      updatedAt: _u,
      ...fields
    } = base as typeof base & {
      createdAt?: Date;
      updatedAt?: Date;
    };
    const policy = await prisma.uploadPolicy.upsert({
      where: { key: policyKey },
      update: {},
      create: { ...(fields as object), key: policyKey, isPrivate: true } as never,
    });
    const asset = await prisma.asset.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        kind: "RAW",
        storageKey: `media/door-${Math.random().toString(36).slice(2)}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "door.pdf",
        checksum: Math.random().toString(36).slice(2).padEnd(64, "0"),
        isPrivate: true,
        scanStatus: "CLEAN",
        uploadPolicyId: policy.id,
      },
    });
    return asset.id;
  }

  it("is the kernel's, with its own answer, and the helpdesk keys its door by its policy", () => {
    const composed = composeUnits(selectModules("all").units);
    expect(composed.slot("strategySlots").owned).toContainEqual({
      owner: "kernel",
      entry: PRIVATE_FILE_DOORS,
    });
    const owners = composed
      .slot<{ slot: string; key: string }>("strategies")
      .owned.filter(({ entry }) => entry.slot === PRIVATE_FILE_DOORS.id)
      .map(({ owner, entry }) => `${entry.key}:${owner}`);
    expect(owners.sort()).toEqual(["helpdesk_attachment:helpdesk", "none:kernel"]);
  });

  it("mints only for the reader the door says yes to, and re-asks it on every open", async () => {
    answer.allowed = "user:allowed";
    const file = await aDoorFile();
    await runInComposition(withDoor, async () => {
      await expect(mintDoorLink("probe_door_files", "user:stranger", file)).rejects.toMatchObject({
        statusCode: 404,
      });
      // Another policy's door is not this one: the key must match the file's policy.
      await expect(mintDoorLink("helpdesk_attachment", "user:allowed", file)).rejects.toMatchObject(
        { statusCode: 404 },
      );
      const link = await mintDoorLink("probe_door_files", "user:allowed", file);
      const token = link.url.split("/").at(-1)!;
      expect((await redeemPrivateLink(token)).throughDoor).toBe(true);
      answer.allowed = null;
      await expect(redeemPrivateLink(token)).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  it("a file behind a module's door is never the uploader's own-file link", async () => {
    const file = await aDoorFile();
    const uploader = await prisma.user.create({ data: { email: "door-uploader@example.test" } });
    await prisma.asset.update({ where: { id: file }, data: { createdById: uploader.id } });
    await runInComposition(withDoor, async () => {
      await expect(mintOwnPrivateLink(uploader.id, file)).rejects.toMatchObject({
        statusCode: 404,
      });
    });
  });

  it("with no module's door: a policy nobody opens mints nothing", async () => {
    answer.allowed = "user:allowed";
    const file = await aDoorFile("probe_closed_files");
    await runInComposition(withDoor, async () => {
      await expect(mintDoorLink("probe_closed_files", "user:allowed", file)).rejects.toMatchObject({
        statusCode: 404,
      });
    });
  });
});
