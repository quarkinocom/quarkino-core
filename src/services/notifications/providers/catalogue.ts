import { CHANNEL_KINDS, type ChannelKind } from "../channels/kinds.js";
import { describeConfigField, type ChannelConfigFieldDescription } from "./describe.js";
import { registeredProviders } from "./registry.js";

export interface ProviderCatalogue {
  channels: {
    kind: ChannelKind;
    providers: { type: string; kind: ChannelKind; configFields: ChannelConfigFieldDescription[] }[];
  }[];
}

/**
 * Which providers each channel kind has on this instance, and what each takes
 * (#135). Read from the registry the sends use, so it lists exactly the
 * providers that can be configured, a module's included, and cannot drift from
 * what a channel write validates against. Kinds with no provider are left out.
 */
export function providerCatalogue(): ProviderCatalogue {
  const providers = registeredProviders();
  return {
    channels: CHANNEL_KINDS.map((kind) => ({
      kind,
      providers: providers
        .filter((provider) => provider.kind === kind)
        .map((provider) => ({
          type: provider.type,
          kind,
          configFields: (provider.configFields ?? []).map(describeConfigField),
        })),
    })).filter((entry) => entry.providers.length > 0),
  };
}
