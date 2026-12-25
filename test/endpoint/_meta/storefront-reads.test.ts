import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { indexSource, reachedFunctions, routeRegistrations } from "./error-reach.js";
import { manifestGroups } from "./manifest-groups.js";
import { tableScope } from "../../../src/services/authz/scoped-tables.js";
import { consultsStorefront } from "../../../src/plugins/storefront.plugin.js";
import { delegateOf, REPO_ROOT, withoutComments } from "./org-scope-predicates.js";
import { composeFirstParty } from "../../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A public route that reaches an organisation's rows answers for the
 * storefront the request named (#1106).
 *
 * ## The gap
 *
 * Before #1106 a public request carried no organisation, so every public read
 * answered for the whole instance and every public write landed in the root
 * organisation. `x-storefront-key` now names a shop, and the reads it should
 * narrow take a trailing `storefront` argument that defaults to "the whole
 * instance". A default is the safe spelling for the callers that exist, and
 * the unsafe one for the next: a new public read that forgets the argument
 * compiles, passes every test written against it, and serves one shop's rows
 * on another shop's storefront.
 *
 * ## The rule
 *
 * Every route registered under a public prefix (the ones the storefront
 * plugin consults — {@link consultsStorefront}) is walked from its handler
 * through imports (`reachedFunctions`, the walker `operator-reach` runs on). A
 * route whose chain touches an organisation-scoped model (`tableScope()`) must
 * do one of two things:
 *
 * - **narrow** — its chain passes through one of {@link NARROWS}: the read
 *   scope a public controller hands its service, or the cart session, which
 *   picks the shop's basket; or
 * - **be declared** in {@link NOT_NARROWED}, with a control from a closed
 *   vocabulary and the reason it holds.
 *
 * Both directions are enforced: a declared route that now narrows, or no
 * longer reaches an organisation's rows, or no longer exists, fails too — an
 * excuse outliving its reason is how a registry starts to lie.
 *
 * ## What this cannot see — stated, because a missed path is a false CLEAR
 *
 * - **That the argument is USED.** A chain that calls `storefrontReadScope`
 *   and drops the answer passes. The two-organisation tests in
 *   `test/endpoint/storefront/` are what prove the narrowing, route by route.
 * - **Handlers written inline**, dynamic calls, barrels and depth > 12 — the
 *   walker's own bounds. The inline count is pinned as a ceiling below.
 */

type Control =
  /**
   * The row is found by something only its holder has — a token, a tracking
   * code with its email, an order number with its email — and the answer is
   * that one row. A storefront does not make it more or less the caller's.
   */
  | "addressed-by-secret"
  /**
   * The route answers about, or acts on, the ONE row its URL names by a key
   * unique across the instance, in that row's own organisation, and lists no
   * other. What a shop SHOWS is decided by its listings, which narrow; a link
   * to this row is followed from one of them.
   */
  | "one-named-row"
  /** The answer is the instance's, not a shop's — say why. */
  | "instance-wide"
  /** The route answers for a person, whose account spans every shop. */
  | "the-person";

interface Row {
  readonly control: Control;
  readonly reason: string;
}

/** The functions whose presence in a chain means the route answers per storefront. */
const NARROWS = [
  "src/services/organization/storefront-key.service.ts::storefrontReadScope",
  "src/services/organization/storefront-key.service.ts::storefrontOrganization",
  "src/services/cart/cart-session.ts::resolveCartForRequest",
  "src/services/cart/cart-session.ts::cartTokenOf",
  "src/services/cart/cart-session.ts::storefrontOrganizationOf",
] as const;

/**
 * Organisation-scoped models a public chain may touch without narrowing, for a
 * reason that holds on every route. Asserted still reached, so a row cannot
 * outlive the reads it excuses.
 */
const MODEL_EXEMPT: Record<string, string> = {
  OrganizationSetting:
    "the override table, read through `resolveSettingValue`. A public read resolves the " +
    "INSTANCE's settings; the one a storefront resolves for itself is its address " +
    "(`storefrontSettingsContext`, #1106 AC9). Which settings a shop may override is the " +
    "overlay's decision (`setting-overrides.ts`), and a public read has no business second-" +
    "guessing it route by route.",
};

/**
 * Public routes that reach an organisation's rows and do not narrow to the
 * storefront, each with the reason that is correct. Keyed `VERB <full url>`.
 */
const NOT_NARROWED: Record<string, Row> = {
  "GET /helpdesk/widgets/:key": {
    control: "one-named-row",
    reason:
      "a chat widget (#183 D3), named by its key, unique across the instance: the route answers " +
      "that widget and the teams and operators of its own organisation, and lists no other. A " +
      "widget is embedded by its organisation's site, not reached through a storefront's listing.",
  },
  "POST /helpdesk/widgets/:key/visitors": {
    control: "one-named-row",
    reason:
      "a visitor of the one widget the key names (#183 D3), in that widget's organisation; a " +
      "returning visitor is the one row its token names (a 32-byte token stored as its sha256). " +
      "A storefront does not make the visitor more or less the widget's.",
  },
  "GET /helpdesk/guest/tickets/current": {
    control: "addressed-by-secret",
    reason:
      "the guest's helpdesk link (#182 C6): a 48-byte token, stored as its sha256, that names " +
      "one conversation in its own organisation; the route reads that conversation and nothing " +
      "else, and answers one 401 for a token never issued, revoked or expired. A storefront " +
      "does not make the ticket more or less the guest's.",
  },
  "GET /helpdesk/guest/tickets/current/messages": {
    control: "addressed-by-secret",
    reason:
      "the guest's helpdesk link (#182 C6): a 48-byte token, stored as its sha256, that names " +
      "one conversation in its own organisation; the route reads that conversation and nothing " +
      "else, and answers one 401 for a token never issued, revoked or expired. A storefront " +
      "does not make the ticket more or less the guest's.",
  },
  "POST /helpdesk/guest/tickets/current/messages": {
    control: "addressed-by-secret",
    reason:
      "the guest's helpdesk link (#182 C6): a 48-byte token, stored as its sha256, that names " +
      "one conversation in its own organisation; the route reads that conversation and nothing " +
      "else, and answers one 401 for a token never issued, revoked or expired. A storefront " +
      "does not make the ticket more or less the guest's.",
  },
  "POST /helpdesk/guest/tickets/current/receipts": {
    control: "addressed-by-secret",
    reason:
      "the guest's helpdesk link (#182 C6): a 48-byte token, stored as its sha256, that names " +
      "one conversation in its own organisation; the route reads that conversation and nothing " +
      "else, and answers one 401 for a token never issued, revoked or expired. A storefront " +
      "does not make the ticket more or less the guest's.",
  },
  "GET /helpdesk/guest/attachments/:id/link": {
    control: "addressed-by-secret",
    reason:
      "the guest's helpdesk link (#182 C6): a 48-byte token, stored as its sha256, that names " +
      "one conversation in its own organisation; the route reads that conversation and nothing " +
      "else, and answers one 401 for a token never issued, revoked or expired. A storefront " +
      "does not make the ticket more or less the guest's.",
  },
  "GET /inventory/waitlist/unsubscribe/:token": {
    control: "addressed-by-secret",
    reason:
      "the link in a back-in-stock mail: the unsubscribe token of one waitlist row, 24 random " +
      "bytes issued with that row; it takes that one row off its list and answers the same for a " +
      "token never issued.",
  },
  "POST /inventory/waitlist/unsubscribe/:token": {
    control: "addressed-by-secret",
    reason:
      "the unsubscribe token of one waitlist row, 24 random bytes issued with that row; it takes " +
      "that one row off its list and answers the same for a token never issued (F-454).",
  },
  "POST /cases/track": {
    control: "addressed-by-secret",
    reason: "a tracking code AND the email it was filed with; the answer is that one case.",
  },
  "POST /checkout/pay-link": {
    control: "addressed-by-secret",
    reason: "the payment link's bearer token, which names one order in its own organisation.",
  },
  "GET /checkout/return/:providerKey": {
    control: "addressed-by-secret",
    reason:
      "the gateway's return, carrying the provider's reference for one payment; the order is " +
      "the one that payment was opened for.",
  },
  "GET /payments/return/:providerKey": {
    control: "addressed-by-secret",
    reason:
      "the same return for a payment of any kind (M81 T81.8): the provider's reference names " +
      "one payment, the gateway is asked whether it was paid, and what is settled is the record " +
      "that payment was opened for.",
  },
  "POST /payments/return/:providerKey": {
    control: "addressed-by-secret",
    reason:
      "the same return for a gateway that posts the payer back (#157): the provider's reference " +
      "names one payment, and the gateway, not the form, says whether it was paid.",
  },
  "POST /orders/lookup": {
    control: "addressed-by-secret",
    reason: "an order number AND the email it was placed with; the answer is that one order.",
  },
  "POST /orders/lookup/phone": {
    control: "addressed-by-secret",
    reason:
      "an order number AND the phone on its delivery address; the answer is that one order's " +
      "parcel status, without its address or money.",
  },
  "GET /content/:typeKey/:slug/preview": {
    control: "addressed-by-secret",
    reason: "a preview token minted for one draft by its own editors.",
  },
  "POST /ugc/:id/react": {
    control: "one-named-row",
    reason: "one post, by id, reacted to in its own organisation.",
  },
  "POST /ugc/:id/report": {
    control: "one-named-row",
    reason: "one post, by id, reported to its own organisation's moderators.",
  },

  "GET /media/private/:token": {
    control: "addressed-by-secret",
    reason:
      "a signed link to one private file, whose token names the asset; a person's own link " +
      "also reads the records using the file, to refuse one attached to somebody else's (#178).",
  },
  "GET /media/:assetId": {
    control: "one-named-row",
    reason: "one asset by its id, which a published page embeds; it lists nothing.",
  },
  "GET /media/:assetId/:variant": {
    control: "one-named-row",
    reason: "one rendition of one asset by its id, as above.",
  },
  "GET /seo/canonical": {
    control: "one-named-row",
    reason:
      "the canonical address of the one path or entry asked about; its ORIGIN is the " +
      "storefront's own (`storefrontSettingsContext`, AC9).",
  },
  "GET /seo/site": {
    control: "instance-wide",
    reason:
      "the site's JSON-LD reads the logo asset the instance's settings name. Its address is " +
      "the storefront's (AC9); its identity is the instance's until a shop has one of its own.",
  },
  "GET /config": {
    control: "instance-wide",
    reason: "the white-label bootstrap: the instance's brand, whose logo is an asset it names.",
  },
  "GET /settings": {
    control: "instance-wide",
    reason: "the public settings, whose asset-valued keys name the instance's own assets.",
  },
  "POST /newsletter/subscribe": {
    control: "instance-wide",
    reason:
      "the confirmation email's shell shows the instance's logo (#1275): the asset the " +
      "instance-wide `logo` setting names, read through `findInstanceAsset`, which answers only " +
      "for the root organisation (#1112). It lists nothing and names no shop's row.",
  },
  "GET /shipping/offers": {
    control: "the-person",
    reason:
      "shipping methods are the instance's; the one scoped read is the signed-in person's own " +
      "membership, for a member rate.",
  },
  "GET /profiles/:handle": {
    control: "the-person",
    reason: "a person's public profile, whose posts are theirs across every shop they wrote in.",
  },
};

const REPO = REPO_ROOT;

interface Mount {
  /** Where the plugin's function starts in its file; 0 for a default export. */
  readonly from: number;
  readonly prefix: string;
}

/**
 * Route file (repo-relative) → the plugins in it and the prefix each is
 * mounted at, from the module manifests (`manifestGroups`).
 *
 * Per PLUGIN, not per file: `order.routes.ts` exports the buyer's own orders
 * (`/me/orders`) and the guest lookup (`/orders`) side by side, and a file-wide
 * prefix put five account routes on the storefront.
 */
function mounts(): Map<string, Mount[]> {
  const out = new Map<string, Mount[]>();
  for (const group of manifestGroups(REPO)) {
    const text = readFileSync(join(REPO, group.file), "utf8");
    const from = group.plugin
      ? text.search(new RegExp(`export\\s+(?:async\\s+)?function\\s+${group.plugin}\\b`))
      : 0;
    if (from === -1) throw new Error(`plugin ${group.plugin} not found in ${group.file}`);
    out.set(group.file, [...(out.get(group.file) ?? []), { from, prefix: group.mountedAt }]);
  }
  return out;
}

/** The prefix a route is mounted at: the last plugin in its file that starts before it. */
function prefixOf(mounted: Mount[] | undefined, route: { at: number }): string | undefined {
  return mounted?.filter((mount) => mount.from <= route.at).sort((a, b) => b.from - a.from)[0]
    ?.prefix;
}

const DELEGATES = Object.entries(tableScope())
  .filter(([, scope]) => scope.scope === "organization")
  .map(([model]) => ({ model, touches: new RegExp(`\\.${delegateOf(model)}\\.\\w+\\(`) }));

interface Reach {
  /** The organisation-scoped models the chain touches, less {@link MODEL_EXEMPT}. */
  readonly models: string[];
  readonly narrows: boolean;
}

function measure() {
  const index = indexSource(REPO);
  const mounted = mounts();
  let inline = 0;
  const population = new Set<string>();
  const reaching = new Map<string, Reach>();
  const exemptReached = new Set<string>();
  for (const route of routeRegistrations(REPO)) {
    const prefix = prefixOf(mounted.get(route.file), route);
    if (prefix === undefined) continue;
    const url = `${prefix}${route.url}`.replace(/\/$/, "") || "/";
    if (!consultsStorefront(url)) continue;
    const key = `${route.verb} ${url}`;
    population.add(key);
    if (!route.handler) {
      inline += 1;
      continue;
    }
    const routeFile = join(REPO, route.file);
    const target = index.imports.get(routeFile)?.get(route.handler);
    const chain = target
      ? reachedFunctions(index, target.file, target.name)
      : reachedFunctions(index, routeFile, route.handler);
    const nodes = [...chain].map((node) => {
      const [file, fn] = node.split("::") as [string, string];
      return {
        key: `${relative(REPO, file)}::${fn}`,
        source: index.blocks.get(file)?.get(fn) ?? "",
      };
    });
    const models = new Set<string>();
    for (const node of nodes) {
      const code = withoutComments(node.source);
      for (const d of DELEGATES) if (d.touches.test(code)) models.add(d.model);
    }
    for (const model of Object.keys(MODEL_EXEMPT)) {
      if (models.delete(model)) exemptReached.add(model);
    }
    if (models.size === 0) continue;
    const narrows = nodes.some((node) => (NARROWS as readonly string[]).includes(node.key));
    reaching.set(key, { models: [...models].sort(), narrows });
  }
  return { population, inline, reaching, exemptReached };
}

describe("a public route that reaches an organisation's rows answers per storefront (#1106)", () => {
  const m = measure();
  const narrowing = [...m.reaching].filter(([, r]) => r.narrows).map(([key]) => key);

  it("measures a real population — a walk that found nothing would pass everything", () => {
    // `measurement-cross-check`: each floor is under something that would
    // otherwise fail by going quiet — the prefix parse, the route scan, the
    // walk, and the narrowing it is looking for.
    expect(m.population.size, "the public route scan found almost nothing").toBeGreaterThan(80);
    expect(m.reaching.size, "almost no public chain reaches an organisation").toBeGreaterThan(55);
    expect(narrowing.length, "almost no public chain narrows").toBeGreaterThan(30);
    // Named, because a floor alone passes while the ones that matter drop out.
    const named = [
      "GET /catalog/products",
      "GET /catalog/products/:slug",
      "GET /content/:typeKey",
      "GET /content/:typeKey/:slug",
      "GET /content/:typeKey/:slug/page",
      "GET /search",
      "POST /cart/lines",
      "POST /checkout",
    ];
    expect(named.filter((key) => !narrowing.includes(key))).toEqual([]);
  });

  it("keeps the account and back-office surfaces out of the population", () => {
    // The plugin does not consult the key there, so the census must not
    // either (AC5). `/me/orders` is the case: it shares a file with `/orders`.
    // One declared exception (F-445): running a kept search lists entries and
    // narrows to the shop it is run on (`ACCOUNT_READS_ON_A_STOREFRONT`).
    const leaked = [...m.population].filter(
      (key) =>
        /^\w+ \/(me|admin|auth|webhooks)(\/|$)/.test(key) &&
        key !== "GET /me/saved-searches/:id/run",
    );
    expect(leaked).toEqual([]);
    expect(m.population.has("POST /orders/lookup")).toBe(true);
  });

  it("does not let the inline-handler blind spot grow in silence", () => {
    // 9 when this was written. An inline arrow has no name to walk from.
    expect(m.inline).toBeLessThanOrEqual(9);
  });

  it("every public route that reaches an organisation's rows narrows, or says why not", () => {
    const undeclared = [...m.reaching]
      .filter(([key, reach]) => !reach.narrows && !(key in NOT_NARROWED))
      .map(([key, reach]) => `${key} → ${reach.models.join(", ")}`);
    expect(undeclared).toEqual([]);
  });

  it("an excuse does not outlive its route, its reach, or the narrowing it stood in for", () => {
    const stale = Object.keys(NOT_NARROWED).flatMap((key) => {
      if (!m.population.has(key)) return [`${key}: no such public route`];
      const reach = m.reaching.get(key);
      if (!reach) return [`${key}: reaches no organisation's rows any more`];
      if (reach.narrows) return [`${key}: narrows now — delete the row`];
      return [];
    });
    expect(stale).toEqual([]);
  });

  it("a model exemption is still needed", () => {
    expect([...m.exemptReached].sort()).toEqual(Object.keys(MODEL_EXEMPT).sort());
  });

  it("every row gives a reason, not a label", () => {
    const thin = Object.entries(NOT_NARROWED)
      .filter(([, row]) => row.reason.trim().length < 40)
      .map(([key]) => key);
    expect(thin).toEqual([]);
  });
});
