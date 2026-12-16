import { describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { defineChatUpdateHandler } from "../../src/modules/chat_bots/public/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ChatUpdateHandler } from "../../src/services/chat-bots/define.js";
import { chatUpdateHandlerFor } from "../../src/services/chat-bots/updates.js";
import {
  chatGreeterModule,
  greetOnBale,
  greetOnTelegram,
} from "../fixtures/modules/chat-greeter/module.js";

/**
 * The slot `chatUpdateHandlers` of the `chat_bots` module, held to its
 * contract (M81 T81.16, D81.8): what a module from outside the core
 * contributes to answer a bot's conversation, and what the composition
 * refuses. Filled from outside by the fixture module `chat_greeter`.
 */
const BASE = ["wallet", "payments", "chat_bots"] as const;
const compose = (...modules: Parameters<typeof defineModule>[0][]) =>
  composeUnits(selectModules([...BASE, ...modules.map((module) => defineModule(module))]).units);

const handler = (key: string, identityProvider: string): ChatUpdateHandler =>
  defineChatUpdateHandler({ key, identityProvider, handle: () => Promise.resolve() });

const moduleWith = (id: string, handlers: readonly unknown[], dependsOn = ["chat_bots"]) => ({
  id,
  label: id,
  description: `The fixture ${id}.`,
  dependsOn,
  contributes: { chatUpdateHandlers: handlers as readonly ChatUpdateHandler[] },
});

describe("chatUpdateHandlers", () => {
  it("a module from outside the core contributes a handler for each messenger, and each answers its own provider's chats", () => {
    const composition = composeUnits(selectModules([...BASE, chatGreeterModule]).units);
    runInComposition(composition, () => {
      expect(chatUpdateHandlerFor("telegram")).toBe(greetOnTelegram);
      expect(chatUpdateHandlerFor("bale")).toBe(greetOnBale);
      expect(chatUpdateHandlerFor("fixture_messenger")).toBeUndefined();
    });
  });

  it("where no module declares one, the module composes and there is no handler", () => {
    runInComposition(composeUnits(selectModules([...BASE]).units), () => {
      expect(chatUpdateHandlerFor("bale")).toBeUndefined();
    });
  });

  it("AC9: two modules declaring a handler for one identity provider do not compose, and the refusal names both", () => {
    expect(() =>
      compose(
        moduleWith("first_voice", [handler("first_voice.answers", "bale")]),
        moduleWith("second_voice", [handler("second_voice.answers", "bale")]),
      ),
    ).toThrow(
      /chatUpdateHandlers, as composed, is refused: "first_voice\.answers" and "second_voice\.answers" both handle the chats of the identity provider "bale"/,
    );
  });

  it("AC9: nor do two handlers of one module for one provider", () => {
    expect(() =>
      compose(
        moduleWith("two_voices", [
          handler("two_voices.a", "telegram"),
          handler("two_voices.b", "telegram"),
        ]),
      ),
    ).toThrow(/both handle the chats of the identity provider "telegram"/);
  });

  it("two modules, each for another messenger, compose", () => {
    const composition = compose(
      moduleWith("first_voice", [handler("first_voice.answers", "bale")]),
      moduleWith("second_voice", [handler("second_voice.answers", "telegram")]),
    );
    runInComposition(composition, () => {
      expect(chatUpdateHandlerFor("bale")?.key).toBe("first_voice.answers");
      expect(chatUpdateHandlerFor("telegram")?.key).toBe("second_voice.answers");
    });
  });

  it("one key has one owner", () => {
    expect(() =>
      compose(
        moduleWith("first_voice", [handler("shared.answers", "bale")]),
        moduleWith("second_voice", [handler("shared.answers", "telegram")]),
      ),
    ).toThrow(/"shared\.answers" is contributed to chatUpdateHandlers twice/);
  });

  it.each([
    [
      "a key that is not <unit>.<name>",
      { key: "Answers", identityProvider: "bale", handle: () => Promise.resolve() },
    ],
    [
      "no identity provider",
      { key: "bad.answers", identityProvider: "", handle: () => Promise.resolve() },
    ],
    ["no handle", { key: "bad.answers", identityProvider: "bale" }],
  ])(
    "an entry built by hand with %s is refused where it is composed, naming the unit",
    (_what, entry) => {
      expect(() => compose(moduleWith("bad_voice", [entry]))).toThrow(
        /"bad_voice" contributes .* to chatUpdateHandlers, which its registry refuses/,
      );
      expect(() => defineChatUpdateHandler(entry as ChatUpdateHandler)).toThrow();
    },
  );

  it("the slot is the module's: where chat_bots is not composed, a handler has nowhere to go", () => {
    expect(() =>
      composeUnits(
        selectModules([
          "wallet",
          "payments",
          defineModule(moduleWith("orphan_voice", [handler("orphan_voice.answers", "bale")], [])),
        ]).units,
      ),
    ).toThrow(/chatUpdateHandlers/);
  });
});
