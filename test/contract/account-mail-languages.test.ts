import { describe, expect, it } from "vitest";
import { accountEvents } from "../../src/services/notifications/events/account.events.js";
import { authEvents } from "../../src/services/notifications/events/auth.events.js";
import { AMBIENT_TEMPLATE_VARIABLES } from "../../src/services/notifications/events/define.js";
import { kindOfType } from "../../src/services/notifications/channels/kinds.js";
import { faTemplates } from "../../src/services/notifications/reference-data.js";
import { collectPlaceholders } from "../../src/services/notifications/render/interpolate.js";

/**
 * A message about somebody's own account is in every language the core ships
 * (#214): an operator who works in Persian was told in English that their
 * sign-in address was moving.
 */
const events = [...accountEvents, ...authEvents];
const persian = faTemplates("Shop");

describe("the account and sign-in messages", () => {
  it("🔴 each has Persian copy for each kind and audience it is sent to", () => {
    const missing = events.flatMap((event) =>
      event.channels
        .map((channel) => kindOfType(channel) ?? channel)
        .flatMap((kind) => [
          ...(event.audience.user ? [{ kind, audience: "USER" }] : []),
          ...(event.audience.admin ? [{ kind, audience: "ADMIN" }] : []),
        ])
        .filter(
          ({ kind, audience }) =>
            !persian.some(
              (copy) =>
                copy.eventKey === event.key &&
                copy.audience === audience &&
                (copy.channelKind ?? "email") === kind,
            ),
        )
        .map(({ kind, audience }) => `${event.key} (${kind}, ${audience})`),
    );
    expect(missing).toEqual([]);
  });

  it("the Persian copy uses only what its event declares", () => {
    for (const copy of persian) {
      const event = events.find((candidate) => candidate.key === copy.eventKey);
      if (!event) continue;
      const known = new Set<string>([...event.variables, ...AMBIENT_TEMPLATE_VARIABLES]);
      const used = [...collectPlaceholders(copy.subject), ...collectPlaceholders(copy.body)];
      expect(
        used.filter((name) => !known.has(name)),
        copy.eventKey,
      ).toEqual([]);
    }
  });

  it("🔴 none opens with a bare first name, which an account may not have", () => {
    for (const copy of [
      ...persian.map((c) => ({ key: c.eventKey, body: c.body })),
      ...events.flatMap((e) =>
        [e.defaults, ...Object.values(e.defaultsByKind ?? {})].map((c) => ({
          key: e.key,
          body: c.body,
        })),
      ),
    ]) {
      expect(collectPlaceholders(copy.body), copy.key).not.toContain("firstName");
    }
  });
});
