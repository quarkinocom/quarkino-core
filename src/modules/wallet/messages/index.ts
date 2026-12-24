import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { enWallet } from "./en/wallet.js";
import { enWalletEventLabels } from "./en/event-labels.js";
import { faWalletEventLabels } from "./fa/event-labels.js";
import { enWalletCapabilityLabels } from "./en/capability-labels.js";
import { faWalletCapabilityLabels } from "./fa/capability-labels.js";
import { enWalletFeatureLabels } from "./en/feature-labels.js";
import { faWalletFeatureLabels } from "./fa/feature-labels.js";
import { enWalletSettingLabels } from "./en/setting-labels.js";
import { faWalletSettingLabels } from "./fa/setting-labels.js";
import { enWalletNav } from "./en/nav.js";
import { enWalletWidgets } from "./en/widgets.js";
import { faWallet } from "./fa/wallet.js";
import { faWalletNav } from "./fa/nav.js";
import { faWalletWidgets } from "./fa/widgets.js";

/**
 * The wallet module's message catalogues (M72 T72.6, M80 T80.2), contributed
 * through its manifest and loaded only where it is enabled. The `wallet`
 * and `wallet_nav` namespaces are this module's: no other unit's catalogue may use it.
 */
export const WALLET_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "wallet",
    locale: "en",
    messages: {
      ...enWallet,
      ...enWalletNav,
      ...enWalletWidgets,
      ...enWalletSettingLabels,
      ...enWalletFeatureLabels,
      ...enWalletCapabilityLabels,
      ...enWalletEventLabels,
    },
  }),
  defineCatalogue({
    unit: "wallet",
    locale: "fa",
    messages: {
      ...faWallet,
      ...faWalletNav,
      ...faWalletWidgets,
      ...faWalletSettingLabels,
      ...faWalletFeatureLabels,
      ...faWalletCapabilityLabels,
      ...faWalletEventLabels,
    },
  }),
]);
