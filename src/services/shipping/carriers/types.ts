import type { ChannelConfigField } from "../../notifications/providers/types.js";

/**
 * The carrier provider seam (M29 T29.23) — the ONE place a third-party shipping
 * integration would plug in, in the notification-provider registry's handwriting.
 * **No real provider is implemented on purpose**; `manual` is the only built-in.
 *
 * A provider owns four verbs and nothing else. It receives an already-resolved
 * context (its decrypted credentials + non-secret settings) and returns plain
 * data — it never touches the database, the order, or the request, so a new
 * provider is a new file, contributed by a module's manifest (M72 T72.4).
 */

/** A carrier resolved for use: decrypted credentials + settings, ready to drive. */
export interface ResolvedCarrier {
  id: string;
  key: string;
  name: string;
  providerKey: string;
  /** Decrypted credential values, keyed by field. Never logged, never returned. */
  credentials: Record<string, string>;
  /** Non-secret provider settings. */
  settings: Record<string, unknown>;
}

/** What a rate quote needs — the destination and the parcel, resolved upstream. */
export interface CarrierQuoteRequest {
  destination: { countryCode: string; regionCode: string | null; postcode: string | null };
  totalWeightGrams: number;
  /**
   * The parcel's size and whether it must not be dropped (M67 T67.5 AC 8).
   *
   * A carrier API that gets no dimensions returns a quote for a **different
   * parcel** — carriers bill on dimensional weight, so the number that comes
   * back is for the box the request described rather than the one being sent,
   * and the shop discovers the difference on the invoice. Fragility travels the
   * same way: a provider that offers a handling service cannot offer it to a
   * request that never mentioned one.
   *
   * Summed volume, in cubic centimetres, on the same declared simplification
   * `volumetric_weight` uses — see `totalVolumeCm3` for why it errs upward.
   */
  totalVolumeCm3: number;
  fragile: boolean;
  subtotalMinor: number;
  currencyCode: string;
}

/** One priced service a carrier offers for the request. */
export interface CarrierQuote {
  serviceKey: string;
  serviceName: string;
  amountMinor: number;
  currencyCode: string;
  estimatedDays: number | null;
}

/** What creating a shipment asks for — the address and the lines being sent. */
export interface CarrierShipmentRequest {
  serviceKey: string | null;
  /** Admin-entered tracking code, for the manual provider. */
  trackingCode: string | null;
  to: {
    name: string | null;
    address1: string | null;
    city: string | null;
    postcode: string | null;
    countryCode: string | null;
  };
  parcels: { weightGrams: number }[];
}

/** What a provider returns after booking a shipment. */
export interface CarrierShipmentResult {
  trackingCode: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  costMinor: number | null;
  currencyCode: string | null;
  /** Provider-native status string. */
  status: string;
}

/** A tracking checkpoint returned by `track()`. */
export interface CarrierTrackingEvent {
  status: string;
  description: string | null;
  location: string | null;
  occurredAt: Date;
  raw?: unknown;
}

/**
 * The seam. Every carrier integration implements this behind one shape; the
 * registry resolves a `providerKey` to its provider. A verb a provider cannot
 * perform returns an empty/neutral result rather than throwing (the manual
 * provider quotes nothing and tracks nothing live).
 */
/** One credential a provider needs, as the carrier form asks for it. */
export interface ShippingCredentialField {
  key: string;
  /** Message-catalogue key for the label. */
  labelKey: string;
  required: boolean;
}

/**
 * One non-secret setting of a carrier provider, declared the way a notification
 * provider declares a config field (#135, #145): the panel draws a form from it
 * rather than offering typed key/value rows, and a save is checked against it.
 * Credentials stay in `credentialFields`; nothing declared here is a secret.
 */
export type ShippingSettingField = Pick<
  ChannelConfigField,
  | "name"
  | "labelKey"
  | "type"
  | "required"
  | "pattern"
  | "patternMessageKey"
  | "min"
  | "max"
  | "options"
  | "default"
  | "multiline"
  | "currencyKey"
>;

export interface ShippingProvider {
  readonly key: string;
  /**
   * Message-catalogue key for the provider's name. Without one the admin API
   * answers the convention, `shipping.provider.<key>`.
   */
  readonly labelKey?: string;
  /**
   * The credentials a carrier of this provider is given. An empty list says it
   * needs none (`manual`); leaving it out says nothing, and the admin API
   * answers `null`.
   */
  readonly credentialFields?: readonly ShippingCredentialField[];
  /**
   * The settings a carrier of this provider takes (`ShippingCarrier.settings`).
   * An empty list says it takes none (`manual`); leaving it out says nothing,
   * and the admin API answers `null`, with the settings an open object. Once
   * declared, a save is checked against it: a key it does not name is refused.
   */
  readonly configFields?: readonly ShippingSettingField[];
  quote(carrier: ResolvedCarrier, request: CarrierQuoteRequest): Promise<CarrierQuote[]>;
  createShipment(
    carrier: ResolvedCarrier,
    request: CarrierShipmentRequest,
  ): Promise<CarrierShipmentResult>;
  track(carrier: ResolvedCarrier, trackingCode: string): Promise<CarrierTrackingEvent[]>;
  cancel(carrier: ResolvedCarrier, trackingCode: string): Promise<void>;
}
