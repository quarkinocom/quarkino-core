import { defineFeature } from "../../../../src/services/features/define.js";
import { defineModule } from "../../../../src/modules/define.js";
import { defineIdentityProvider } from "../../../../src/modules/kernel/public/identities.js";
import {
  defineChannelProvider,
  type ChatChannelMessage,
} from "../../../../src/modules/kernel/public/notification-channels.js";
import { defineNotificationEvent } from "../../../../src/services/notifications/events/define.js";

/**
 * A module that knows people through other systems (M81 T81.11): what a
 * messenger's bot module is to the kernel, without a messenger. It declares
 * three providers, one for each thing a declaration can say:
 *
 * - `fixture_messenger` can be a person's first way in;
 * - `fixture_partner` cannot: it only ever links to an account that exists;
 * - `fixture_gated` is switched by a feature of its own.
 */
export const MESSENGER = defineIdentityProvider({
  key: "fixture_messenger",
  label: "Fixture messenger",
  labelKey: "fixture_messenger.provider.messenger",
  createsAccounts: true,
});

export const PARTNER = defineIdentityProvider({
  key: "fixture_partner",
  label: "Fixture partner",
  labelKey: "fixture_messenger.provider.partner",
  createsAccounts: false,
});

export const GATED_FEATURE = "fixture_messenger_gated";
export const GATED = defineIdentityProvider({
  key: "fixture_gated",
  label: "Fixture gated",
  labelKey: "fixture_messenger.provider.gated",
  createsAccounts: true,
  feature: GATED_FEATURE,
});

/**
 * A provider of the `chat` kind (M81 T81.15): what a messenger's bot module
 * contributes, without a messenger. A channel of it names, in its
 * configuration, the identity provider whose subject it addresses, so two
 * channels can speak to two systems. What it is asked to send is kept in
 * `FIXTURE_CHAT_SENT`, addressed as the provider was handed it.
 */
export const FIXTURE_CHAT_TYPE = "FIXTURE_CHAT";
export const FIXTURE_CHAT_SENT: { config: unknown; message: ChatChannelMessage }[] = [];

export const FIXTURE_CHAT = defineChannelProvider({
  type: FIXTURE_CHAT_TYPE,
  kind: "chat",
  renderContract: "chat",
  configFields: [
    {
      name: "identityProvider",
      labelKey: "fixture_messenger.channel.identity_provider",
      type: "string",
      required: true,
    },
  ],
  limits: { maxAttempts: 2, ratePerWindow: 1000, windowSeconds: 60 },
  receipts: "none",
  addressedIdentity: (config) =>
    String((config as { identityProvider?: unknown } | null)?.identityProvider ?? ""),
  send: (config, message) => {
    if (message.shape === "chat") FIXTURE_CHAT_SENT.push({ config, message });
    return Promise.resolve();
  },
  verify: () => Promise.resolve(),
});

/** What the fixture tells a person, by chat. */
export const FIXTURE_PINGED = "fixture_messenger.pinged";
export const fixturePinged = defineNotificationEvent({
  key: FIXTURE_PINGED,
  label: "Fixture pinged",
  description: "The fixture messenger telling a person something in a chat.",
  audience: { user: true },
  group: "community",
  transactional: true,
  channels: ["chat"],
  variables: ["what", "link"],
  defaults: { subject: "Pinged", body: "*Pinged* about {{what}}." },
});

export const fixtureMessengerModule = defineModule({
  id: "fixture_messenger",
  label: "Fixture messenger",
  description:
    "Declares identity providers for the outside-identity tests, and a chat provider that addresses them.",
  dependsOn: [],
  features: [
    defineFeature({
      key: GATED_FEATURE,
      label: "Fixture gated provider",
      description: "Switches the fixture's gated identity provider.",
      group: "platform",
      defaultEnabled: false,
    }),
  ],
  contributes: {
    identityProviders: [MESSENGER, PARTNER, GATED],
    notificationChannelProviders: [FIXTURE_CHAT],
    notificationEvents: [fixturePinged],
  },
});
