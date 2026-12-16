import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { enWallet } from "./en/wallet.js";
import { enWalletNav } from "./en/nav.js";
import { faWallet } from "./fa/wallet.js";
import { faWalletNav } from "./fa/nav.js";

/**
 * The wallet module's message catalogues (M72 T72.6, M80 T80.2), contributed
 * through its manifest and loaded only where it is enabled. The `wallet`
 * and `wallet_nav` namespaces are this module's: no other unit's catalogue may use it.
 */
export const WALLET_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({ unit: "wallet", locale: "en", messages: { ...enWallet, ...enWalletNav } }),
  defineCatalogue({ unit: "wallet", locale: "fa", messages: { ...faWallet, ...faWalletNav } }),
]);
