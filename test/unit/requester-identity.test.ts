import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PORTAL_CHANNEL,
  requesterNameForAll,
  shownRequester,
  type RequesterFacts,
} from "../../src/services/helpdesk/core/requester-identity.js";
import { PORTAL_CHANNEL as OPENER_PORTAL } from "../../src/services/helpdesk/requester/opener.js";

/**
 * Who vouches for the requester's name and email at the desk: the rule, by
 * the writer that put each value there. The endpoint's own scenarios are in
 * `test/endpoint/admin/helpdesk/conversation-get.test.ts` (S11–S16); these are
 * the writers that are hard to reach through a route in one test.
 */

const ROOT = join(import.meta.dirname, "..", "..");

const facts = (over: Partial<RequesterFacts>): RequesterFacts => ({
  channel: "widget",
  requesterUserId: null,
  requesterName: null,
  requesterEmail: null,
  siteName: null,
  siteVisitor: false,
  accountName: null,
  accountEmail: null,
  ...over,
});

describe("shownRequester — who vouches for the name and email the desk shows", () => {
  it("the portal channel it trusts is the one the requester's own tickets are opened on", () => {
    expect(PORTAL_CHANNEL).toBe(OPENER_PORTAL);
    const intake = readFileSync(
      join(ROOT, "src/services/helpdesk/ticket/intake.service.ts"),
      "utf8",
    );
    expect(intake).toContain(`const PORTAL_CHANNEL = "${PORTAL_CHANNEL}";`);
  });

  it("a signed-in form submission's name is the field typed before the account's: typed", () => {
    const shown = shownRequester(
      facts({
        channel: "form",
        requesterUserId: "u1",
        requesterName: "Sara",
        accountEmail: "u1@x.test",
      }),
    );
    // The email is the account's, the name may not be: the weaker of the two.
    expect(shown).toEqual({ name: "Sara", email: "u1@x.test", identity: "typed" });
  });

  it("a ticket an operator made for an account holds nothing typed: the account's", () => {
    expect(
      shownRequester(
        facts({
          channel: "agent",
          requesterUserId: "u1",
          accountName: "Sara K",
          accountEmail: "sara@x.test",
        }),
      ),
    ).toEqual({ name: "Sara K", email: "sara@x.test", identity: "account" });
  });

  it("a ticket an operator made for an address they typed: typed", () => {
    expect(
      shownRequester(
        facts({ channel: "agent", requesterName: "Sara", requesterEmail: "s@x.test" }),
      ),
    ).toMatchObject({ identity: "typed" });
  });

  it("a guest's portal ticket names no account, so the portal channel alone vouches for nothing", () => {
    expect(
      shownRequester(
        facts({ channel: "portal", requesterName: "Sara", requesterEmail: "s@x.test" }),
      ),
    ).toMatchObject({ identity: "typed" });
  });

  it("a site's name beside a typed address is typed", () => {
    expect(
      shownRequester(
        facts({ siteVisitor: true, siteName: "Sara Site", requesterEmail: "typed@x.test" }),
      ),
    ).toEqual({ name: "Sara Site", email: "typed@x.test", identity: "typed" });
  });

  it("nothing shown: whoever the requester is known by", () => {
    expect(shownRequester(facts({ requesterUserId: "u1" })).identity).toBe("account");
    expect(shownRequester(facts({ siteVisitor: true })).identity).toBe("site");
    expect(shownRequester(facts({})).identity).toBe("typed");
  });
});

describe("requesterNameForAll — a name where the reader is not known", () => {
  const named = (requesterName: string | null, externalId: string | null, name: string | null) =>
    requesterNameForAll({ requesterName, requesterVisitor: { externalId, name } });

  it("what the conversation holds, else the site's word for its own user", () => {
    expect(named("Sara", "u7", "Sara Site")).toBe("Sara");
    expect(named(null, "u7", "Sara Site")).toBe("Sara Site");
  });

  it("🔒 never a visitor's name that no site vouched for, nor anybody else's", () => {
    expect(named(null, null, "Typed Elsewhere")).toBeNull();
    expect(requesterNameForAll({ requesterName: null, requesterVisitor: null })).toBeNull();
  });
});
