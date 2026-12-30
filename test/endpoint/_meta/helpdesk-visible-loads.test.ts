import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { callGraph } from "./call-graph.js";
import { REPO_ROOT, withoutComments } from "./org-scope-predicates.js";

/**
 * Every handler under `/admin/helpdesk` reaches a conversation only through
 * `findVisibleConversation` (#182 C5a, D-011 §8.2).
 *
 * The operator's scope is one predicate (`visibility.ts`) in three forms, and
 * a conversation an operator may not see must answer exactly as one that does
 * not exist. That holds only while every read of a conversation goes through
 * the predicate, so the rule is structural rather than reviewed, in two
 * halves, each seen failing on its own:
 *
 * 1. **No other door.** Every function a handler reaches that touches the
 *    `helpdeskConversation` delegate or the `helpdesk_conversations` table is
 *    `findVisibleConversation` itself, or ANDs the predicate into its own query
 *    (`conversationWhere(` / `conversationSql(`): a list, a count.
 * 2. **The door is used.** Every handler of a route with an `:id` reaches
 *    `findVisibleConversation`. Without this half, a handler that read a
 *    conversation's messages by `conversationId`, and never loaded the
 *    conversation at all, would pass the first half: it touches no
 *    conversation.
 *
 * The writes (#182 C5b) add two things, each seen failing on its own too:
 *
 * 3. **A write on a resolved conversation.** A write locks or updates the row
 *    it was handed, by id: that is not a door, as long as the handler resolved
 *    the id through the predicate first. Those functions are named below
 *    ({@link RESOLVED_WRITERS}), each with its reason, and every handler that
 *    reaches one must reach `findVisibleConversation` too, unless it is a
 *    route that makes a conversation rather than names one
 *    ({@link MAKES_ONE}). A name here that the graph no longer holds fails.
 * 4. **Every route but the lists names one.** The second half used to look
 *    for `:id` in the path; `/tickets/:conversationId` and
 *    `/conversations/bulk` name conversations too. Now every handler reaches
 *    the door except the routes listed as naming none ({@link NAMES_NONE}).
 * 5. **Each write opens its own door.** Rules 3 and 4 ask only that a handler
 *    reach the door somewhere, and every desk write answers the conversation
 *    through the read afterwards, so a write that skipped the door and locked
 *    the id it was handed would still pass them. Every exported write of
 *    `desk-write.service.ts` that takes a conversation id (`id: string`) calls
 *    `writable` itself, the door that also applies the cross-organisation
 *    matrix (§8.3).
 *
 * The kernel's own routes reach the helpdesk too (#182 C13): the back office's
 * search box and the dashboard run what the helpdesk contributes to their
 * slots, and no `/admin/helpdesk` handler is involved. So:
 *
 * 6. **The kernel's doors.** Every kernel file that imports from the helpdesk's
 *    services ({@link KERNEL_SLOT_DIRS}, found, not listed) calls only helpdesk
 *    functions that build the operator's scope through `operatorScopeIn`, as a
 *    request of theirs would be scoped, and that reach the conversations'
 *    table only through the predicate (rule 1). It imports no repository.
 *
 * The graph is `call-graph.ts`'s: a free call resolved through the module's
 * imports, comments stripped, over the helpdesk's own layers. Its bound is
 * its own (a callback or a member call is no edge), which is why the route
 * population is cross-checked against the number of registrations.
 */

const LAYERS = ["routes", "controllers", "services", "repositories"].map(
  (l) => `src/${l}/helpdesk`,
);
const VISIBLE = "src/repositories/helpdesk/conversation.repository.ts::findVisibleConversation";
// The table, not the permission resource of the same name
// (`helpdesk_conversations.view`), which the audit of a cross-organisation read names,
// nor its write verbs (`.create`, `.edit`, `.process`), which the desk's writes ask (#182 C5b).
const TOUCHES =
  /\bhelpdeskConversation\s*\.|\bhelpdesk_conversations\b(?!\.(?:view|list|search|create|edit|process)\b)/;
const PREDICATE = /\b(conversationWhere|conversationSql)\s*\(/;

/**
 * Functions that touch the conversations' table on an id the caller has
 * already resolved (rule 3). Each locks or writes the row it is handed, or
 * finds an operator's own earlier request by its key; none answers a reader.
 */
const RESOLVED_WRITERS: Readonly<Record<string, string>> = {
  "src/repositories/helpdesk/message.repository.ts::withLockedConversation":
    "C3's append: locks the conversation it appends to",
  "src/repositories/helpdesk/message.repository.ts::lockConversation":
    "C3's append in the caller's transaction: the same lock",
  "src/repositories/helpdesk/message.repository.ts::advanceConversation":
    "C3's append: the counters of the conversation it appended to",
  "src/repositories/helpdesk/ticket.repository.ts::conversationIsInOrganization":
    "C4's openTicket: refuses a ticket on a conversation of another organisation",
  "src/repositories/helpdesk/desk-write.repository.ts::lockDeskConversation":
    "every desk write: the row lock it decides under",
  "src/repositories/helpdesk/desk-write.repository.ts::moveAssignment":
    "the assignment service's conditional write",
  "src/repositories/helpdesk/desk-write.repository.ts::writeTags":
    "the tags, conditional on the version the caller read",
  "src/repositories/helpdesk/desk-write.repository.ts::editTags": "the bulk's tags",
  "src/repositories/helpdesk/desk-write.repository.ts::writeSpam": "the spam mark",
  "src/repositories/helpdesk/ticket.repository.ts::closeConversation":
    "C4's applyTicketEvent: a ticket that moves to CLOSED closes the conversation it belongs to",
  "src/repositories/helpdesk/desk-write.repository.ts::redactMessageBody":
    "the preview of the conversation the redacted message is in",
  "src/repositories/helpdesk/desk-write.repository.ts::insertOnBehalfConversation":
    "makes a conversation; reads none",
  "src/repositories/helpdesk/desk-write.repository.ts::findOnBehalfConversation":
    "the caller's own earlier request, by its key in the acting organisation, for its retry",
  "src/repositories/helpdesk/realtime.repository.ts::findConversationSnapshot":
    "the realtime publisher (#182 C9), after the write committed: the state of the conversation " +
    "it changed, said only on that conversation's own topics, whose audiences admit a reader " +
    "through the same predicate; it answers no request",
  "src/repositories/helpdesk/canned-reply.repository.ts::findFillContext":
    "#182 C11: the name and number a canned reply's placeholders are filled from, on the conversation the desk write resolved through `writable` first, in its own organisation",
  "src/repositories/helpdesk/requester.repository.ts::findGuestConversationForLink":
    "#182 C11: the guest link the operator's re-send mints, on the conversation the handler resolved through `findVisibleConversation` first",
  "src/repositories/helpdesk/routing.repository.ts::countOpenOwned":
    "C8's load count, reached by D6's transfer through `candidatesFor`: how many open conversations each candidate owns, a number that decides who may take the chat and is never answered to the caller",
  "src/repositories/helpdesk/chat-lifecycle.repository.ts::lockChatConversation":
    "D6's chat writes (end, transfer, convert, reopen): the row lock they decide under, on the id the handler resolved",
  "src/repositories/helpdesk/notify.repository.ts::findNoticeConversation":
    "C10's notices: the conversation the handler resolved and wrote, read after the commit; nothing of it is answered, and each operator told is held to `canSee` on their own scope",
};

/** Routes that make a conversation rather than name one (rule 3), with why that is not a door. */
const MAKES_ONE: Readonly<Record<string, string>> = {
  "POST /tickets":
    "opens a conversation in the acting organisation; a retry finds only one the caller made",
};

/** Routes that name no conversation (rule 4): they AND the predicate into their own query. */
const NAMES_NONE = new Set([
  "GET /conversations",
  "GET /conversations/counts",
  "POST /tickets",
  // #182 C8: the caller's own desk state, and a team's settings: no conversation in them.
  "GET /me",
  "POST /me/heartbeat",
  "PUT /me/status",
  "GET /departments/:id/settings",
  "PUT /departments/:id/settings",
  // #182 C11: the organisation's canned replies: no conversation in them.
  "GET /canned-replies",
  "POST /canned-replies",
  "PATCH /canned-replies/:id",
  "DELETE /canned-replies/:id",
  // #183 D2: a chat widget's configuration; the id is the widget's, and no conversation is read.
  "GET /widgets",
  "POST /widgets",
  "GET /widgets/:id",
  "PATCH /widgets/:id",
  "DELETE /widgets/:id",
  "POST /widgets/:id/rotate-secret",
  // #183 D9: a visitor's bans; the id is the ban's, and no conversation is read.
  "GET /bans",
  "POST /bans",
  "DELETE /bans/:id",
  // #183: an operator's own chat limit; the id is the operator's, and no conversation is read.
  "PUT /operators/:userId/chat-limit",
  // #362: the organisation's active teams, by name; no conversation is read.
  "GET /departments",
]);

/** Where the kernel keeps what modules contribute to the slots that read their rows (rule 6). */
const KERNEL_SLOT_DIRS = ["src/services/admin-search", "src/services/dashboard/widgets"];
/** How an operator's scope is built outside a helpdesk route: from the account and the organisation. */
const SCOPE_DOOR = "src/services/helpdesk/core/operator-scope.ts::operatorScopeIn";

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(rel);
  }
  return out;
}

const MODULES = LAYERS.flatMap(filesUnder).map((rel) => ({
  rel,
  source: withoutComments(readFileSync(join(REPO_ROOT, rel), "utf8")),
}));

interface Route {
  file: string;
  method: string;
  path: string;
  /** `src/…/x.controller.ts::handler`. */
  handler: string;
}

/** `../../x/y.js` from `src/routes/helpdesk/a.ts` → `src/x/y.ts`. */
function resolve(fromRel: string, specifier: string): string {
  const dir = fromRel.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") dir.pop();
    else if (part !== ".") dir.push(part);
  }
  return dir.join("/").replace(/\.js$/, ".ts");
}

/** Every registration of every admin helpdesk route file, and the handler it names. */
function adminRoutes(modules: readonly { rel: string; source: string }[]) {
  const routes: Route[] = [];
  let registrations = 0;
  for (const { rel, source } of modules) {
    if (!/^src\/routes\/helpdesk\/admin-[^/]+\.routes\.ts$/.test(rel)) continue;
    const imported = new Map<string, string>();
    for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
      for (const name of m[1]!.split(",").map((s) => s.trim().replace(/^type\s+/, ""))) {
        if (name) imported.set(name, resolve(rel, m[2]!));
      }
    }
    registrations += [...source.matchAll(/\bfastify\.(get|post|put|patch|delete)\s*[<(]/g)].length;
    const call =
      /\bfastify\.(get|post|put|patch|delete)\s*(?:<[^(]*?>)?\(\s*"([^"]+)"[\s\S]*?,\s*(\w+),?\s*\);/g;
    for (const m of source.matchAll(call)) {
      const from = imported.get(m[3]!);
      routes.push({
        file: rel,
        method: m[1]!.toUpperCase(),
        path: m[2]!,
        handler: from ? `${from}::${m[3]!}` : `${rel}::${m[3]!}`,
      });
    }
  }
  return { routes, registrations };
}

/** Every node `from` reaches, itself included. */
function reachedFrom(callees: ReadonlyMap<string, ReadonlySet<string>>, from: string): Set<string> {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length > 0) {
    for (const next of callees.get(queue.pop()!) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

const GRAPH = callGraph(MODULES);
const SOURCE = new Map(GRAPH.sites.map((s) => [s.node, s.source]));
const { routes: ROUTES, registrations: REGISTRATIONS } = adminRoutes(MODULES);

describe("every /admin/helpdesk handler reaches a conversation through findVisibleConversation", () => {
  it("finds every registration, and the handler of each — the rule is worthless on an empty scan", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(6);
    expect(ROUTES.length, "a registration whose handler the scan could not read").toBe(
      REGISTRATIONS,
    );
    const unread = ROUTES.filter((route) => !SOURCE.has(route.handler)).map(
      (route) => `${route.method} ${route.path}: ${route.handler}`,
    );
    expect(unread, "a handler the graph does not hold").toEqual([]);
    expect(SOURCE.has(VISIBLE)).toBe(true);
  });

  it("no handler reaches the conversations' table except through the predicate", () => {
    const offenders = new Set<string>();
    for (const route of ROUTES) {
      for (const node of reachedFrom(GRAPH.callees, route.handler)) {
        const source = SOURCE.get(node) ?? "";
        if (node === VISIBLE || !TOUCHES.test(source) || PREDICATE.test(source)) continue;
        if (node in RESOLVED_WRITERS) continue;
        offenders.add(`${route.method} /admin/helpdesk${route.path} → ${node}`);
      }
    }
    expect(
      [...offenders].sort(),
      "a conversation read with no visibility predicate: load it with `findVisibleConversation`, " +
        "or AND `conversationWhere(scope)` / `conversationSql(scope)` into the query",
    ).toEqual([]);
  });

  it("every handler of a route that names a conversation reaches findVisibleConversation", () => {
    const missing = ROUTES.filter((route) => !NAMES_NONE.has(`${route.method} ${route.path}`))
      .filter((route) => !reachedFrom(GRAPH.callees, route.handler).has(VISIBLE))
      .map((route) => `${route.method} /admin/helpdesk${route.path} → ${route.handler}`);
    expect(
      missing,
      "a handler that takes a conversation id and never resolves it through " +
        "`findVisibleConversation` answers for a conversation the caller may not see",
    ).toEqual([]);
  });

  it("every handler that writes a resolved conversation resolved it first", () => {
    const missing: string[] = [];
    for (const route of ROUTES) {
      const key = `${route.method} ${route.path}`;
      const reached = reachedFrom(GRAPH.callees, route.handler);
      const writers = [...reached].filter((node) => node in RESOLVED_WRITERS);
      if (writers.length === 0 || reached.has(VISIBLE) || key in MAKES_ONE) continue;
      missing.push(`${route.method} /admin/helpdesk${route.path} → ${writers.join(", ")}`);
    }
    expect(
      missing,
      "a handler that locks or writes a conversation by id without resolving the id through " +
        "`findVisibleConversation` writes one the caller may not see",
    ).toEqual([]);
  });

  it("every desk write that takes a conversation id opens it through `writable` itself", () => {
    const service = "src/services/helpdesk/core/desk-write.service.ts";
    const door = `${service}::writable`;
    const writes = GRAPH.sites.filter(
      (site) =>
        site.rel === service &&
        new RegExp(`export\\s+(?:async\\s+)?function\\s+${site.name}\\s*\\(`).test(
          MODULES.find((m) => m.rel === service)!.source,
        ) &&
        /^[^{]*\bid: string\b/.test(site.source),
    );
    expect(writes.length, "the scan found the desk's writes").toBeGreaterThanOrEqual(10);
    const skipped = writes
      .filter((site) => !GRAPH.callees.get(site.node)?.has(door))
      .map((site) => site.node);
    expect(
      skipped,
      "a desk write that takes a conversation id and does not open it through `writable` " +
        "decides on a conversation the caller may not see, and skips the cross-organisation rule",
    ).toEqual([]);
  });

  it("🔴 rule 6: what the helpdesk contributes to the kernel's search and dashboard scopes the operator and reads through the predicate", () => {
    const slotFiles = KERNEL_SLOT_DIRS.flatMap(filesUnder)
      .map((rel) => ({ rel, source: withoutComments(readFileSync(join(REPO_ROOT, rel), "utf8")) }))
      .filter(({ source }) => /from\s*"[^"]*\/helpdesk\//.test(source));
    expect(
      slotFiles.map((f) => f.rel).sort(),
      "the scan found the helpdesk's search provider and tiles",
    ).toEqual([
      "src/services/admin-search/helpdesk.search.ts",
      "src/services/dashboard/widgets/helpdesk.widgets.ts",
    ]);

    const problems: string[] = [];
    let roots = 0;
    for (const { rel, source } of slotFiles) {
      for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
        const from = resolve(rel, m[2]!);
        if (from.startsWith("src/repositories/")) {
          problems.push(`${rel} imports a repository (${from}): go through a helpdesk service`);
        }
        if (!from.startsWith("src/services/helpdesk/")) continue;
        for (const name of m[1]!.split(",").map((n) => n.trim().replace(/^type\s+/, ""))) {
          if (!name || !new RegExp(`\\b${name}\\s*\\(`).test(source)) continue;
          const root = `${from}::${name}`;
          roots += 1;
          if (!SOURCE.has(root)) {
            problems.push(`${rel} → ${root}: a function the graph does not hold`);
            continue;
          }
          const reached = reachedFrom(GRAPH.callees, root);
          if (!reached.has(SCOPE_DOOR)) {
            problems.push(
              `${rel} → ${root}: never builds the operator's scope through \`operatorScopeIn\``,
            );
          }
          for (const node of reached) {
            const body = SOURCE.get(node) ?? "";
            if (node === VISIBLE || !TOUCHES.test(body) || PREDICATE.test(body)) continue;
            if (node in RESOLVED_WRITERS) continue;
            problems.push(`${rel} → ${root} → ${node}: a conversation read with no predicate`);
          }
        }
      }
    }
    expect(roots, "the scan found the functions the contributions call").toBeGreaterThanOrEqual(2);
    expect(
      problems,
      "a kernel slot (search, dashboard) reaching the helpdesk's conversations outside the " +
        "operator's scope answers for conversations the operator may not open",
    ).toEqual([]);
  });

  it("names only functions and routes that exist — a stale entry would excuse nothing, silently", () => {
    expect(Object.keys(RESOLVED_WRITERS).filter((node) => !SOURCE.has(node))).toEqual([]);
    const keys = new Set(ROUTES.map((route) => `${route.method} ${route.path}`));
    expect([...Object.keys(MAKES_ONE), ...NAMES_NONE].filter((key) => !keys.has(key))).toEqual([]);
  });
});
