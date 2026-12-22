import { aqayepardakhtPaymentProvider } from "../aqayepardakht.provider.js";
import { asanpardakhtPaymentProvider } from "../asanpardakht.provider.js";
import { bitpayIrPaymentProvider } from "../bitpay-ir.provider.js";
import { irankishPaymentProvider } from "../irankish.provider.js";
import { mellatPaymentProvider } from "../mellat.provider.js";
import { nextpayPaymentProvider } from "../nextpay.provider.js";
import { parsianPaymentProvider } from "../parsian.provider.js";
import { pasargadPaymentProvider } from "../pasargad.provider.js";
import { paypingPaymentProvider } from "../payping.provider.js";
import { sadadPaymentProvider } from "../sadad.provider.js";
import { samanPaymentProvider } from "../saman.provider.js";
import { vandarPaymentProvider } from "../vandar.provider.js";
import { zibalPaymentProvider } from "../zibal.provider.js";
import type { PaymentProvider } from "../types.js";

/**
 * The Iranian gateways the core ships beside ZarinPal (#157), in one list the
 * registry and the payments module both read. Each is declared in every
 * instance and connected only where a payment method holds its credentials.
 */
export const IRANIAN_GATEWAYS: readonly PaymentProvider[] = [
  samanPaymentProvider,
  zibalPaymentProvider,
  paypingPaymentProvider,
  vandarPaymentProvider,
  aqayepardakhtPaymentProvider,
  bitpayIrPaymentProvider,
  nextpayPaymentProvider,
  mellatPaymentProvider,
  sadadPaymentProvider,
  parsianPaymentProvider,
  pasargadPaymentProvider,
  irankishPaymentProvider,
  asanpardakhtPaymentProvider,
];
