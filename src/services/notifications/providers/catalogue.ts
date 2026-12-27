import { CHANNEL_KIND_FEATURE, CHANNEL_KINDS, type ChannelKind } from "../channels/kinds.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { isFeatureEnabled } from "../../features/feature-state.js";
import { describeConfigField, type ChannelConfigFieldDescription } from "./describe.js";
import { registeredProviders } from "./registry.js";
import {
  CHAT_BUTTON_DATA_MAX_BYTES,
  CHAT_MAX_BUTTONS,
  SMS_BODY_BUDGET,
} from "../render/contracts.js";
import { SMS_PART_LIMITS } from "../sms-parts.js";

/**
 * What a kind holds a message to (#155), read from the constants the render
 * path enforces. `null` is "nothing cuts or refuses this": push, inbox and chat
 * have no length limit of their own beyond the template's field size, and the
 * messenger's own cap is not ours to state.
 */
export interface ChannelLimits {
  /** Characters (code points) a rendered body is cut to, ending in `…`; null: not cut. */
  bodyMaxChars: number | null;
  /** SMS only: what one part holds, in the encoding's own units. */
  smsParts: {
    gsm7: { single: number; each: number };
    ucs2: { single: number; each: number };
  } | null;
  /** Chat only: buttons one message may carry; a template with more is refused. */
  buttonsMax: number | null;
  /** Chat only: bytes (UTF-8) a button's `data` may hold. */
  buttonDataMaxBytes: number | null;
}

const NO_LIMITS: ChannelLimits = {
  bodyMaxChars: null,
  smsParts: null,
  buttonsMax: null,
  buttonDataMaxBytes: null,
};

export function channelLimits(kind: ChannelKind): ChannelLimits {
  switch (kind) {
    case "sms":
      return { ...NO_LIMITS, bodyMaxChars: SMS_BODY_BUDGET, smsParts: SMS_PART_LIMITS };
    case "chat":
      return {
        ...NO_LIMITS,
        buttonsMax: CHAT_MAX_BUTTONS,
        buttonDataMaxBytes: CHAT_BUTTON_DATA_MAX_BYTES,
      };
    default:
      return NO_LIMITS;
  }
}

export interface ProviderCatalogue {
  channels: {
    kind: ChannelKind;
    limits: ChannelLimits;
    /**
     * The feature that is off and stops this kind, or null: a channel of it is
     * refused (`notification.channel_kind_feature_off`) until it is on. Listed
     * all the same, with the reason, so an operator learns what to switch on.
     */
    featureOff: string | null;
    providers: {
      type: string;
      kind: ChannelKind;
      labelKey: string | null;
      localizedLabel: string;
      configFields: ChannelConfigFieldDescription[];
    }[];
  }[];
}

/**
 * Which providers each channel kind has on this instance, and what each takes
 * (#135). Read from the registry the sends use, so it lists exactly the
 * providers that can be configured, a module's included, and cannot drift from
 * what a channel write validates against. Kinds with no provider are left out.
 */
export async function providerCatalogue(locale: string): Promise<ProviderCatalogue> {
  const providers = registeredProviders();
  const kinds = CHANNEL_KINDS.filter((kind) => providers.some((p) => p.kind === kind));
  return {
    channels: await Promise.all(
      kinds.map(async (kind) => {
        const feature = CHANNEL_KIND_FEATURE[kind];
        return {
          kind,
          limits: channelLimits(kind),
          featureOff: feature && !(await isFeatureEnabled(feature)) ? feature : null,
          providers: providers
            .filter((provider) => provider.kind === kind)
            .map((provider) => ({
              type: provider.type,
              kind,
              labelKey: provider.labelKey ?? null,
              localizedLabel: provider.labelKey
                ? resolveMessage(provider.labelKey, locale, { fallback: provider.type })
                : provider.type,
              configFields: (provider.configFields ?? []).map(describeConfigField),
            })),
        };
      }),
    ),
  };
}
