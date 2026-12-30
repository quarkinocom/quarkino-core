import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_CAPABILITIES, asAdminWithCapability, asOperatorIn } from "../../helpers/actors.js";
import { composeFirstParty } from "../../helpers/composition.js";
import { sample, slotOf, type Document } from "./admin-document.js";
import { SLOTS, WORD, WORDS } from "./other-organisation-slots.js";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { allFeatures } = await import("../../../src/services/features/registry.js");
const { tableScope } = await import("../../../src/services/authz/scoped-tables.js");
const { allNavGroups } = await import("../../../src/services/admin-nav/registry.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");

/**
 * What belongs to the instance is written by whoever speaks for it (#222).
 *
 * An operator of one organisation, holding every capability there is, sends
 * every write of the admin. Each is either about the organisation's own records
 * (its path names a model `scoped-tables.ts` gives to an organisation), or
 * refused with a 403 that says whose the record is, or named below with the
 * reason it is open. So a new write of a shared record fails here until its
 * route has `instanceWrite`, or a reason.
 */
await composeFirstParty();

/** The writes open to an operator of one organisation, each by its whole name, and why. */
const OPEN: Readonly<Record<string, string>> = {
  "DELETE /admin/export-presets/{id}": "a person's own columns, kept by their owner.",
  "DELETE /admin/organizations/{id}": "their own organisation (`organization-access.ts`).",
  "DELETE /admin/organizations/{id}/members/{userId}":
    "their own organisation (`organization-access.ts`).",
  "DELETE /admin/remarks/{id}":
    "a note is reached through its record, which is the organisation's.",
  "DELETE /admin/reports/annotations/{id}": "a note on the organisation's own figures.",
  "DELETE /admin/saved-views/{id}": "a person's own filter, kept by its owner.",
  "DELETE /admin/settings/{key}/override": "an organisation's own answer to a setting.",
  "PATCH /admin/auth/me": "the caller's own account.",
  "PATCH /admin/export-presets/{id}": "a person's own columns, kept by their owner.",
  "PATCH /admin/organizations/{id}": "their own organisation (`organization-access.ts`).",
  "PATCH /admin/organizations/{id}/members/{userId}":
    "their own organisation (`organization-access.ts`).",
  "PATCH /admin/remarks/{id}": "a note is reached through its record, which is the organisation's.",
  "PATCH /admin/reports/annotations/{id}": "a note on the organisation's own figures.",
  "PATCH /admin/saved-views/{id}": "a person's own filter, kept by its owner.",
  "PATCH /admin/settings/{key}": "an organisation's own answer to a setting, not the setting.",
  "POST /admin/assist/actions/{action}/accept": "the caller's own request to the assistant.",
  "POST /admin/assist/actions/{action}/run": "the caller's own request to the assistant.",
  "POST /admin/assist/suggestions/discard": "the caller's own request to the assistant.",
  "POST /admin/auth/login": "the caller's own sign-in.",
  "POST /admin/auth/logout": "the caller's own session.",
  "POST /admin/auth/password-reset": "the caller's own sign-in.",
  "POST /admin/auth/password-reset/complete": "the caller's own sign-in.",
  "POST /admin/bulk/{resource}": "each action reads the records it names as their own list does.",
  "POST /admin/commerce/customers/{userId}/memberships": "a membership the organisation gives.",
  "POST /admin/content-types/{key}/sale-rules/preview": "writes nothing.",
  "POST /admin/export-presets/": "a person's own columns, kept by their owner.",
  "POST /admin/exports/": "a file of what the caller may read.",
  "POST /admin/helpdesk/conversations/bulk": "each conversation is read in the operator's reach.",
  "POST /admin/helpdesk/me/heartbeat": "the caller's own presence, in the organisation.",
  "POST /admin/helpdesk/tickets": "a ticket of the organisation.",
  "POST /admin/history/search": "writes nothing.",
  "POST /admin/i18n/bulk-translate/estimate": "the organisation's own entries.",
  "POST /admin/i18n/glossary/import": "the organisation's own glossary.",
  "POST /admin/imports/{key}":
    "a file of shared rows is offered to no organisation (`instanceOnly`).",
  "POST /admin/inventory/transfers": "stock moved between the organisation's own locations.",
  "POST /admin/media/editor": "a file of the organisation's own library.",
  "POST /admin/orders/drafts/customers": "an account made for an order, which is theirs (D-013).",
  "POST /admin/organizations/{id}/invitations":
    "their own organisation (`organization-access.ts`).",
  "POST /admin/organizations/{id}/storefront-keys":
    "their own organisation (`organization-access.ts`).",
  "POST /admin/reports/{key}/annotations": "a note on the organisation's own figures.",
  "POST /admin/reports/{key}/export": "a file of the organisation's own figures.",
  "POST /admin/saved-views/": "a person's own filter, kept by its owner.",
  "POST /admin/saved-views/{id}/default": "a person's own filter, kept by its owner.",
  "POST /admin/tax/vat-id/validate": "writes nothing.",
  "POST /admin/timeline/nodes/{nodeId}/confirm": "a step is reached through its record.",
  "POST /admin/upload-policies/{id}/simulate": "writes nothing.",
  "PUT /admin/dashboard/layout": "the caller's own dashboard.",
  "PUT /admin/helpdesk/me/status": "the caller's own availability, in the organisation.",
  "PUT /admin/helpdesk/operators/{userId}/chat-limit":
    "an operator of the organisation, in the organisation (`operatorScopeIn`).",
  "PUT /admin/navigation/preferences": "the caller's own menu.",
};

/** Refused inside an organisation even to who holds the permission for every one, and why. */
const FROM_THE_ROOT_ONLY: Readonly<Record<string, string>> = {
  "POST /admin/organizations": "there is no organisation to act inside before one exists.",
  "POST /admin/settings/": "inside an organisation a setting is that organisation's answer (#153).",
  "DELETE /admin/settings/{key}": "as above: it would remove the setting, not the answer.",
  "POST /admin/retention/purge":
    "it deletes, for everybody, and is asked from the root on purpose.",
};

/**
 * The shared reads open to an operator of one organisation, each by its whole
 * path, and why: a path beside one of these is judged for itself. What is not here and names no record of an organisation is
 * refused: it shows what the others did, or how the instance is set up.
 */
const READS: Readonly<Record<string, string>> = {
  "/admin/assist/actions": "a list the code declares.",
  "/admin/audit-logs/": "the organisation's own rows (`auditReachOf`).",
  "/admin/audit-logs/actions": "a list the code declares.",
  "/admin/audit-logs/{id}": "the organisation's own rows (`auditReachOf`).",
  "/admin/auth/me": "the caller.",
  "/admin/bulk/{resource}/actions": "a list the code declares.",
  "/admin/campaigns/": "to read a price; another's product has no name here.",
  "/admin/campaigns/{id}": "to read a price; another's product has no name here.",
  "/admin/cases/documents": "documents of the organisation's cases.",
  "/admin/claims/reasons": "to answer a claim.",
  "/admin/commerce/customers/{userId}/memberships": "a person of the organisation.",
  "/admin/commerce/groups": "to read a price; who is in one is not counted for them.",
  "/admin/commerce/groups/{id}": "to read a price; who is in one is not counted for them.",
  "/admin/commerce/price-lists": "to read a price.",
  "/admin/commerce/price-lists/{id}": "to read a price.",
  "/admin/content-fields/": "to write an entry.",
  "/admin/content-fields/{id}": "to write an entry.",
  "/admin/content-types/": "to write an entry.",
  "/admin/content-types/{id}": "to write an entry.",
  "/admin/content-types/{key}/sale-rules": "to price an entry.",
  "/admin/coupons/rule-types": "a list the code declares.",
  "/admin/currencies/": "to write a price.",
  "/admin/currencies/{code}": "to write a price.",
  "/admin/currencies/{code}/rates": "to write a price.",
  "/admin/dashboard/": "the caller's own; each widget says whom it answers for (`answersFor`).",
  "/admin/dashboard/widgets": "a list the code declares.",
  "/admin/dashboard/widgets/{key}": "the widget says whom it answers for (`answersFor`).",
  "/admin/division-packs/": "which places there are.",
  "/admin/division-packs/{key}": "which places there are.",
  "/admin/divisions/": "to write an address.",
  "/admin/divisions/search": "to write an address.",
  "/admin/divisions/{id}": "to write an address.",
  "/admin/documents/": "the terms its customers accept.",
  "/admin/documents/{key}": "the terms its customers accept.",
  "/admin/entries/filters": "what the list of entries can be narrowed by.",
  "/admin/export-presets/": "the caller's own.",
  "/admin/export-presets/{id}": "the caller's own.",
  "/admin/exports/": "what the caller may export.",
  "/admin/exports/quota": "the caller's own quota.",
  "/admin/features/": "to know what is on.",
  "/admin/field-metadata/content/{key}": "how a form is drawn.",
  "/admin/field-metadata/option-sources": "how a form is drawn.",
  "/admin/field-metadata/profile": "how a form is drawn.",
  "/admin/field-metadata/setting/{key}": "how a form is drawn.",
  "/admin/field-metadata/spec/{key}": "how a form is drawn.",
  "/admin/field-sets/": "to write an entry.",
  "/admin/field-sets/{id}": "to write an entry.",
  "/admin/form-fields/": "to make a form.",
  "/admin/form-fields/{id}": "to make a form.",
  "/admin/form-fields/{id}/forms": "to make a form.",
  "/admin/helpdesk/conversations/counts": "conversations the operator reaches.",
  "/admin/helpdesk/me": "the caller.",
  "/admin/helpdesk/operators": "the organisation's own operators who may work its helpdesk.",
  "/admin/i18n/coverage": "the organisation's own entries.",
  "/admin/i18n/translation-memory/": "the organisation's own units.",
  "/admin/i18n/translation-memory/savings": "the organisation's own units.",
  "/admin/imports/": "what the caller may import.",
  "/admin/imports/{key}/template": "what the caller may import.",
  "/admin/inventory/kinds": "a list the code declares.",
  "/admin/inventory/reasons": "to move stock.",
  "/admin/labels/": "to put one on a record.",
  "/admin/layout-templates/": "to write an entry.",
  "/admin/layout-templates/{id}": "to write an entry.",
  "/admin/links/redirects": "what the site already answers.",
  "/admin/links/redirects/{id}": "what the site already answers.",
  "/admin/me": "the caller.",
  "/admin/media/folders": "the organisation's own library.",
  "/admin/media/orphans": "the organisation's own library.",
  "/admin/membership-plans/entitlements": "a list the code declares.",
  "/admin/memberships/": "memberships the organisation gave.",
  "/admin/menus/": "what the site already shows.",
  "/admin/menus/{id}": "what the site already shows.",
  "/admin/navigation/": "the caller's own menu.",
  "/admin/notifications/events/": "which messages its customers are sent.",
  "/admin/notifications/events/{key}": "which messages its customers are sent.",
  "/admin/notifications/events/{key}/templates/{channelKind}":
    "which messages its customers are sent.",
  "/admin/notifications/providers/": "a list the code declares.",
  "/admin/notifications/reminders/": "which messages its customers are sent.",
  "/admin/notifications/reminders/{key}": "which messages its customers are sent.",
  "/admin/order-workflow/": "to move an order on.",
  "/admin/orders/deliveries": "seats of the organisation's own orders (400 without a range).",
  "/admin/orders/drafts/lookup/customers": "a person and pieces of the organisation.",
  "/admin/orders/drafts/lookup/customers/{userId}/addresses":
    "a person and pieces of the organisation.",
  "/admin/orders/drafts/lookup/pieces": "a person and pieces of the organisation.",
  "/admin/organizations/{id}": "their own organisation (`organization-access.ts`).",
  "/admin/organizations/{id}/assignable-roles":
    "the roles they may give in their own organisation (#349), and no other.",
  "/admin/organizations/{id}/invitations": "their own organisation (`organization-access.ts`).",
  "/admin/organizations/{id}/members": "their own organisation (`organization-access.ts`).",
  "/admin/organizations/{id}/storefront-keys": "their own organisation (`organization-access.ts`).",
  "/admin/people/": "the people of the organisation (`person-reach.ts`).",
  "/admin/people/{id}": "the people of the organisation (`person-reach.ts`).",
  "/admin/permissions": "a list the code declares.",
  "/admin/permissions/explain": "what somebody of the organisation may do.",
  "/admin/profile-fields/": "to read a person's answers.",
  "/admin/profile-fields/{id}": "to read a person's answers.",
  "/admin/remarks/threads/{id}": "a note is reached through its record.",
  "/admin/reports/": "the organisation's own figures.",
  "/admin/reports/{key}": "the organisation's own figures.",
  "/admin/reports/{key}/drill-through": "the organisation's own figures.",
  "/admin/roles": "to give a member one that exists.",
  "/admin/roles/capabilities": "a list the code declares.",
  "/admin/roles/{id}": "to give a member one that exists.",
  "/admin/saved-views/": "the caller's own, and those shared in the organisation.",
  "/admin/search/": "each group is filtered as its own list is.",
  "/admin/settings/": "to answer a setting for the organisation.",
  "/admin/settings/{key}": "to answer a setting for the organisation.",
  "/admin/shipping/descriptors": "a list the code declares.",
  "/admin/shipping/methods": "to send an order.",
  "/admin/shipping/methods/{id}": "to send an order.",
  "/admin/shipping/methods/{methodId}/availability":
    "to send an order; a window's seats are shared by everybody.",
  "/admin/shipping/methods/{methodId}/slots": "to send an order.",
  "/admin/shipping/methods/{methodId}/window": "to send an order.",
  "/admin/shipping/rates": "to send an order.",
  "/admin/shipping/rates/{id}": "to send an order.",
  "/admin/shipping/zones": "to send an order.",
  "/admin/shipping/zones/{id}": "to send an order.",
  "/admin/spec-forms/": "to write an entry.",
  "/admin/spec-forms/{id}": "to write an entry.",
  "/admin/support-visits/": "the organisation's own rows (`auditReachOf`).",
  "/admin/support-visits/{visitId}": "the organisation's own rows (`auditReachOf`).",
  "/admin/tax/classes": "to price a product and explain an invoice.",
  "/admin/tax/classes/{id}": "to price a product and explain an invoice.",
  "/admin/tax/rates": "to price a product and explain an invoice.",
  "/admin/tax/rates/{id}": "to price a product and explain an invoice.",
  "/admin/tax/resolve": "to price a product and explain an invoice.",
  "/admin/tax/zones": "to price a product and explain an invoice.",
  "/admin/tax/zones/{id}": "to price a product and explain an invoice.",
  "/admin/taxonomies/": "to write an entry.",
  "/admin/taxonomies/{id}": "to write an entry.",
  "/admin/terms/": "to write an entry.",
  "/admin/upload-policies/": "to know which files are taken.",
  "/admin/upload-policies/{id}": "to know which files are taken.",
  "/admin/wallet/top-up-products/": "what its customers are offered.",
  "/admin/wallet/top-up-products/{key}": "what its customers are offered.",
};

/** Reads answered only from the root, even to who holds the permission for every organisation. */
const READ_FROM_THE_ROOT_ONLY = [
  "GET /admin/organizations",
  "GET /admin/notifications/reminders/{key}/occurrences",
];

/**
 * Operations a controller or a service refuses, and not a guard of the route, so
 * the document has no `x-instance-only` for them (#368). The list is held to what
 * is answered in both directions: one more is a route to guard, and one that got
 * its guard comes out.
 */
const REFUSED_BELOW_THE_ROUTE: readonly string[] = [
  "DELETE /admin/automation/providers/{id}",
  "DELETE /admin/claims/reasons/{key}",
  "DELETE /admin/content-fields/{id}",
  "DELETE /admin/content-types/{id}/fields/{fieldId}",
  "DELETE /admin/field-sets/{id}",
  "DELETE /admin/form-fields/{id}",
  "DELETE /admin/i18n/messages/{locale}/{key}",
  "DELETE /admin/layout-templates/{id}",
  "DELETE /admin/settings/{key}",
  "DELETE /admin/spec-forms/{id}",
  "DELETE /admin/spec-forms/{id}/groups/{groupId}",
  "DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}",
  "DELETE /admin/storage/locations/{name}",
  "DELETE /admin/tax/classes/{id}",
  "DELETE /admin/tax/rates/{id}",
  "DELETE /admin/tax/zones/{id}",
  "DELETE /admin/taxonomies/{id}",
  "DELETE /admin/taxonomies/{id}/terms/{termId}",
  "DELETE /admin/users/{id}/second-factor",
  "DELETE /admin/webhooks/{id}",
  "GET /admin/automation/providers",
  "GET /admin/automation/suggestion-quality",
  "GET /admin/chat-bots/updates",
  "GET /admin/i18n/locales",
  "GET /admin/i18n/locales/impact",
  "GET /admin/i18n/messages",
  "GET /admin/i18n/messages/{locale}/{key}",
  "GET /admin/notifications/deliveries/",
  "GET /admin/notifications/deliveries/{id}",
  "GET /admin/notifications/reminders/{key}/occurrences",
  "GET /admin/organizations",
  "GET /admin/privacy/requests",
  "GET /admin/storage/locations",
  "GET /admin/storage/migrations",
  "GET /admin/storage/migrations/{id}",
  "GET /admin/storage/status",
  "GET /admin/ugc/profiles",
  "GET /admin/webhooks/",
  "GET /admin/webhooks/events",
  "GET /admin/webhooks/{id}",
  "GET /admin/webhooks/{id}/deliveries",
  "PATCH /admin/automation/providers/{id}",
  "PATCH /admin/claims/reasons/{key}",
  "PATCH /admin/content-fields/{id}",
  "PATCH /admin/content-types/{id}",
  "PATCH /admin/content-types/{id}/fields/reorder",
  "PATCH /admin/content-types/{id}/fields/{fieldId}",
  "PATCH /admin/field-sets/{id}",
  "PATCH /admin/form-fields/{id}",
  "PATCH /admin/layout-templates/{id}",
  "PATCH /admin/spec-forms/{id}",
  "PATCH /admin/spec-forms/{id}/groups/reorder",
  "PATCH /admin/spec-forms/{id}/groups/{groupId}",
  "PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder",
  "PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}",
  "PATCH /admin/tax/zones/{id}",
  "PATCH /admin/taxonomies/{id}",
  "PATCH /admin/taxonomies/{id}/terms/reorder",
  "PATCH /admin/taxonomies/{id}/terms/{termId}",
  "PATCH /admin/ugc/profiles/{userId}/moderate",
  "PATCH /admin/webhooks/{id}",
  "POST /admin/automation/providers",
  "POST /admin/chat-bots/channels/{channelId}/webhook",
  "POST /admin/chat-bots/updates/{id}/retry",
  "POST /admin/chat-bots/updates/{id}/settle",
  "POST /admin/claims/reasons",
  "POST /admin/content-fields/",
  "POST /admin/content-fields/{id}/deactivate",
  "POST /admin/content-types/{id}/fields",
  "POST /admin/field-sets/",
  "POST /admin/form-fields/",
  "POST /admin/layout-templates/capture",
  "POST /admin/settings/",
  "POST /admin/spec-forms/{id}/groups",
  "POST /admin/spec-forms/{id}/groups/{groupId}/keys",
  "POST /admin/storage/locations",
  "POST /admin/storage/locations/{name}/test",
  "POST /admin/storage/migrations",
  "POST /admin/storage/migrations/{id}/cancel",
  "POST /admin/storage/migrations/{id}/delete-source",
  "POST /admin/tax/zones",
  "POST /admin/taxonomies/{id}/terms",
  "POST /admin/users/{id}/phone-override",
  "POST /admin/webhooks/",
  "POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend",
  "POST /admin/webhooks/{id}/rotate-secret",
  "POST /admin/webhooks/{id}/test",
  "PUT /admin/content-types/{key}/sale-rules",
  "PUT /admin/i18n/locales",
  "PUT /admin/i18n/messages/{locale}/{key}",
  "PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}",
  "PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}",
  "PUT /admin/spec-forms/{id}/translations/{locale}",
  "PUT /admin/storage/fallback",
  "PUT /admin/storage/mirror",
  "PUT /admin/storage/private-location",
  "PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}",
];

/** What a read cannot be asked without, where the refusal comes after the query is looked at. */
const QUERIES: Readonly<Record<string, string>> = {
  "/admin/i18n/locales/impact": "?default=fa",
  "/admin/i18n/messages": "?locale=fa",
};

const EVERYWHERE = ALL_CAPABILITIES.map((one) => `${one}@all_orgs` as const);
const NOBODY = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

/** The models a path's records are of; a collection's is the one its own `{id}` names. */
function modelsOf(path: string): string[] {
  const parts = path.replace(/\/$/, "").split("/");
  const slots = parts.flatMap((part, at) => (part.startsWith("{") ? [slotOf(parts, at)] : []));
  const own = Object.keys(SLOTS).find((slot) =>
    ["{id}", "{key}"].some((id) => slot === `${parts.slice(2).join("/")} ${id}`),
  );
  return [...slots, ...(own ? [own] : [])].map((slot) => SLOTS[slot]!).filter((m) => m !== WORD);
}

/** The answers that say a record is not an organisation's to change. */
const OF_THE_INSTANCE =
  /instance_only$|_the_instances?$|only_the_instance_|by_the_instance$|platform_admin_required$/;

/** Every write (or read) of the admin, sent once: about nobody's record, with the least body it takes. */
async function sendAll(
  operator: Awaited<ReturnType<typeof asOperatorIn>>,
  kind: "reads" | "writes" = "writes",
) {
  const document = app.swagger() as unknown as Document;
  const answers: { name: string; path: string; status: number; key: string }[] = [];
  for (const [path, operations] of Object.entries(document.paths)) {
    if (!path.startsWith("/admin")) continue;
    for (const [method, operation] of Object.entries(operations)) {
      if ((method === "get") !== (kind === "reads")) continue;
      const name = `${method.toUpperCase()} ${path}`;
      const body = operation.requestBody?.content?.["application/json"]?.schema;
      const payload = sample(document, body);
      const res = await app.inject({
        method: method.toUpperCase() as "POST",
        url: path.replace(/\{\w+\}/g, (slot) => WORDS[slot] ?? NOBODY) + (QUERIES[path] ?? ""),
        headers: {
          ...operator.headers,
          "x-step-up-token": (await mintStepUpToken(app, operator.id)).token,
          "idempotency-key": `${operator.id}-${answers.length}`,
          "if-match": '"1"',
        },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      const { error } = res.body.startsWith("{")
        ? res.json<{ error?: { key?: string } }>()
        : { error: undefined };
      answers.push({ name, path, status: res.statusCode, key: error?.key ?? "" });
    }
  }
  return answers;
}

/** The panel's screens, and which operations each one owns (`docs/admin-panel/screens.json`). */
const SCREENS = (
  JSON.parse(readFileSync("docs/admin-panel/screens.json", "utf8")) as {
    screens: { navigation: string | null; match: string[] }[];
  }
).screens;

/** A person's memberships are given on the person's page, though the groups' screen owns the path. */
const ON_A_PERSON = "/admin/commerce/customers/";

interface MenuItem {
  key: string;
  creatable: boolean;
  readOnly: boolean;
}
async function menuOf(headers: Record<string, string>) {
  const menu = (await app.inject({ url: "/admin/navigation?badges=false", headers })).json<{
    groups: { items: MenuItem[] }[];
    quickCreate: { key: string }[];
  }>();
  return { items: menu.groups.flatMap(({ items }) => items), quickCreate: menu.quickCreate };
}

describe("the instance's records, written from inside one organisation (#222)", () => {
  let shop: { id: string; key: string };
  beforeEach(async () => {
    await resetDatabase();
    for (const { key } of allFeatures()) await setFeature(key, true);
    shop = await prisma.organization.create({ data: { key: "writes-shop", name: "Shop" } });
  });

  it("🔴 refuses each write by saying whose the record is, or has a reason not to", async () => {
    const scopes = tableScope();
    const open: string[] = [];
    const used = new Set<string>();
    let refused = 0;
    for (const { name, path, status, key } of await sendAll(
      await asOperatorIn(app, shop, ALL_CAPABILITIES),
    )) {
      if (status === 403 && OF_THE_INSTANCE.test(key)) {
        refused += 1;
        continue;
      }
      const models = modelsOf(path);
      if (models.some((model) => scopes[model]?.scope === "organization")) continue;
      if (name in OPEN) used.add(name);
      else open.push(`${name} (${models.join(", ")}) → ${status} ${key}`);
    }
    expect(
      open,
      "an operator of one organisation may send these. Guard the route with `instanceWrite` " +
        "(src/plugins/instance-guard.ts), or say in OPEN why it is theirs to send",
    ).toEqual([]);
    expect(
      Object.keys(OPEN).filter((one) => !used.has(one)),
      "no longer open: take them out of OPEN",
    ).toEqual([]);
    expect(refused).toBeGreaterThan(150);
  }, 200_000);

  it("🔴 shows an operator of one organisation nothing shared but what READS names", async () => {
    const scopes = tableScope();
    const open: string[] = [];
    const used = new Set<string>();
    const answers = await sendAll(await asOperatorIn(app, shop, ALL_CAPABILITIES), "reads");
    for (const { name, path, status, key } of answers) {
      if (status === 403) continue;
      if (modelsOf(path).some((model) => scopes[model]?.scope === "organization")) continue;
      if (path in READS) used.add(path);
      else open.push(`${name} → ${status} ${key}`);
    }
    expect(
      open,
      "an operator of one organisation may read these. Guard the route with `instanceRead` " +
        "(src/plugins/instance-guard.ts), or say in READS why it is theirs to read",
    ).toEqual([]);
    expect(
      Object.keys(READS).filter((one) => !used.has(one)),
      "no longer open: take them out of READS",
    ).toEqual([]);
  }, 200_000);

  it("refuses no read to an operator who holds the permission for every organisation", async () => {
    const answers = await sendAll(await asOperatorIn(app, shop, EVERYWHERE), "reads");
    expect(
      answers
        .filter(({ status, key }) => status === 403 && OF_THE_INSTANCE.test(key))
        .map(({ name }) => name),
    ).toEqual(READ_FROM_THE_ROOT_ONLY);
  }, 200_000);

  it("🔴 marks in the document what its guards refuse, and names the rest (#368)", async () => {
    const operator = await asOperatorIn(app, shop, ALL_CAPABILITIES);
    const everywhere = await asOperatorIn(app, shop, EVERYWHERE);
    const refusedTo = async (who: typeof operator) =>
      new Set(
        [...(await sendAll(who)), ...(await sendAll(who, "reads"))]
          .filter(({ status, key }) => status === 403 && OF_THE_INSTANCE.test(key))
          .map(({ name }) => name),
      );
    const [inside, all] = [await refusedTo(operator), await refusedTo(everywhere)];
    const marks = new Map<string, string>();
    for (const [path, operations] of Object.entries((app.swagger() as unknown as Document).paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const mark = (operation as Record<string, unknown>)["x-instance-only"];
        if (mark !== undefined) marks.set(`${method.toUpperCase()} ${path}`, String(mark));
      }
    }
    const wrong = [...marks]
      .filter(([name, mark]) => !inside.has(name) || (mark === "root") !== all.has(name))
      .map(([name, mark]) => `${name}: ${mark}`);
    expect(wrong, "the mark says one thing and the operation does another").toEqual([]);
    expect(
      [...inside].filter((name) => !marks.has(name)).sort(),
      "refused below the route, where the document cannot see it: guard the route " +
        "(src/plugins/instance-guard.ts), and take it out of REFUSED_BELOW_THE_ROUTE when it is",
    ).toEqual([...REFUSED_BELOW_THE_ROUTE].sort());
    expect(marks.size).toBeGreaterThan(190);
  }, 400_000);

  it("counts everybody's accounts and files only for who speaks for the instance", async () => {
    await prisma.customerGroup.create({ data: { key: "trade", name: "Trade" } });
    await prisma.profileFieldDefinition.create({
      data: { key: "company", type: "TEXT", label: "Company" },
    });
    await prisma.uploadPolicy.create({ data: { key: "walk", name: "Walk", maxBytes: 1 } });
    const inside = await asOperatorIn(app, shop, ALL_CAPABILITIES);
    const everywhere = await asOperatorIn(app, shop, EVERYWHERE);
    for (const [url, rows, one, count] of [
      ["/admin/commerce/groups", "groups", "group", "memberCount"],
      ["/admin/profile-fields", "fields", "field", "answerCount"],
      ["/admin/upload-policies", "policies", "policy", "assetCount"],
    ] as const) {
      for (const [headers, shown] of [
        [inside.headers, false],
        [everywhere.headers, true],
      ] as const) {
        const list = (await app.inject({ url, headers })).json<Record<string, { id: string }[]>>();
        const row = list[rows]![0]!;
        expect.soft(count in row, `${url} for ${shown ? "the instance" : "a shop"}`).toBe(shown);
        const read = await app.inject({ url: `${url}/${row.id}`, headers });
        expect.soft(count in read.json<Record<string, object>>()[one]!, `${url}/{id}`).toBe(shown);
      }
    }
  });

  it("leaves the screens that are only the instance's out of an organisation's menu", async () => {
    const paths = async (headers: Record<string, string>) =>
      (await app.inject({ url: "/admin/navigation", headers }))
        .json<{ groups: { items: { key: string }[] }[] }>()
        .groups.flatMap(({ items }) => items.map(({ key }) => key));
    const own = [
      "system.service_clients",
      "system.storage",
      "system.webhooks",
      "system.languages",
      "system.messages",
      "system.retention",
      "system.realtime",
      "system.instance",
    ];
    const inside = await paths((await asOperatorIn(app, shop, ALL_CAPABILITIES)).headers);
    expect(inside.filter((key) => own.includes(key))).toEqual([]);
    const everywhere = await paths((await asOperatorIn(app, shop, EVERYWHERE)).headers);
    expect(everywhere).toEqual(expect.arrayContaining(own));
  });

  it("🔴 says in the menu what is read only here, as the routes refuse it", async () => {
    const operator = await asOperatorIn(app, shop, ALL_CAPABILITIES);
    const bare = (name: string) => name.replace(/\/$/, "");
    const answers = (await sendAll(operator)).map(({ name, path, status, key }) => ({
      name: bare(name),
      path,
      refused: status === 403 && OF_THE_INSTANCE.test(key),
    }));
    const refused = new Map(answers.map((answer) => [answer.name, answer.refused]));
    const menu = await menuOf(operator.headers);
    const declared = allNavGroups().flatMap(({ items }) => items);
    const silent: string[] = [];
    for (const item of menu.items) {
      const { creates, changes, instanceOnly } = declared.find(({ key }) => key === item.key)!;
      expect
        .soft(instanceOnly, `${item.key} is the instance's, and is in the menu`)
        .toBe(undefined);
      const named = [changes ?? creates ?? []].flat();
      if (named.length === 0) silent.push(item.key);
      for (const operation of [creates ?? [], named].flat()) {
        expect.soft(refused.has(operation), `${item.key}: ${operation} was sent`).toBe(true);
      }
      expect
        .soft(item.readOnly, `${item.key} is read only: ${named.join(", ")}`)
        .toBe(named.length > 0 && named.every((operation) => refused.get(operation)));
      if (item.creatable) {
        expect.soft(refused.get(creates ?? ""), `${item.key} is created by ${creates}`).toBe(false);
      }
      // And of the whole screen, not only of what the item names.
      const screens = SCREENS.filter(({ navigation }) => navigation === item.key);
      const writes = answers
        .filter(({ name, path }) => {
          const owner = SCREENS.flatMap(({ match, navigation }) =>
            match.map((prefix) => ({ prefix, navigation })),
          )
            .filter(({ prefix }) => bare(path) === prefix || path.startsWith(`${prefix}/`))
            .sort((a, b) => b.prefix.length - a.prefix.length)[0];
          return (
            owner?.navigation === item.key &&
            OPEN[name] !== "writes nothing." &&
            !path.startsWith(ON_A_PERSON)
          );
        })
        .map(({ name, refused: no }) => ({ name, no }));
      if (screens.length === 0 || writes.length === 0) continue;
      expect
        .soft(
          item.readOnly ? writes.filter(({ no }) => !no).map(({ name }) => name) : [],
          `${item.key} is called read only, and these are open`,
        )
        .toEqual([]);
      expect
        .soft(
          item.readOnly || writes.some(({ no }) => !no),
          `${item.key} is not called read only, and every write of its screen is refused`,
        )
        .toBe(true);
    }
    expect(silent.sort(), "say what changes these (`changes`), or list them as read alone").toEqual(
      [
        "data.exports",
        "data.imports",
        "data.reports",
        "overview.dashboard",
        "people.people",
        "system.audit",
      ],
    );
    expect(menu.items.filter(({ readOnly }) => readOnly).length).toBeGreaterThan(12);
    expect(menu.quickCreate.map(({ key }) => key).sort()).toEqual(
      menu.items
        .filter(({ creatable }) => creatable)
        .map(({ key }) => key)
        .sort(),
    );
  }, 200_000);

  it("calls nothing read only for who speaks for the instance, as on an instance with one organisation", async () => {
    const creatable = allNavGroups()
      .flatMap(({ items }) => items)
      .filter((item) => item.creatable)
      .map(({ key }) => key)
      .sort();
    const root = await asAdminWithCapability(app, ALL_CAPABILITIES);
    const everywhere = await asOperatorIn(app, shop, EVERYWHERE);
    for (const [who, headers, but] of [
      ["the root", { cookie: root.cookie }, []],
      // Making an organisation is the root's alone.
      ["every organisation", everywhere.headers, ["people.organizations"]],
    ] as const) {
      const { items } = await menuOf(headers);
      expect
        .soft(
          items.filter(({ readOnly }) => readOnly),
          who,
        )
        .toEqual([]);
      expect
        .soft(
          items
            .filter((item) => item.creatable)
            .map(({ key }) => key)
            .sort(),
          who,
        )
        .toEqual(creatable.filter((key) => !(but as readonly string[]).includes(key)));
    }
  });

  it("refuses none of them to an operator who holds the permission for every organisation", async () => {
    const answers = await sendAll(await asOperatorIn(app, shop, EVERYWHERE));
    expect(
      answers
        .filter(({ status, key }) => status === 403 && OF_THE_INSTANCE.test(key))
        .map(({ name }) => name),
    ).toEqual(Object.keys(FROM_THE_ROOT_ONLY));
  }, 200_000);

  it("offers a file of shared rows to nobody who acts for one organisation", async () => {
    const shared = ["seo.redirects", "geo.divisions", "people.customers"];
    const offered = async (headers: Record<string, string>) =>
      (await app.inject({ url: "/admin/imports", headers }))
        .json<{ importers: { key: string }[] }>()
        .importers.map(({ key }) => key);
    const inside = await offered((await asOperatorIn(app, shop, ALL_CAPABILITIES)).headers);
    expect(inside).toContain("catalog.prices");
    expect(inside.filter((key) => shared.includes(key))).toEqual([]);
    const everywhere = await asOperatorIn(app, shop, EVERYWHERE);
    expect(await offered(everywhere.headers)).toEqual(expect.arrayContaining(shared));
  });
});
