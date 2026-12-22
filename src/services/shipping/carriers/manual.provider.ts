import type {
  CarrierQuote,
  CarrierShipmentRequest,
  CarrierShipmentResult,
  CarrierTrackingEvent,
  ResolvedCarrier,
  ShippingProvider,
} from "./types.js";

/**
 * The `manual` provider (M29 T29.23) — the ONLY built-in. It is not a stub: it
 * is the honest description of a shop that dispatches by hand and types the
 * tracking code in. Making it the first provider (rather than a special case)
 * is what proves the seam carries the manual flow with no branching elsewhere.
 *
 *  - `quote` returns nothing: manual delivery has no live rates (the method
 *    prices itself with the ordinary T29.21 rate rules / zone rows).
 *  - `createShipment` records the shipment from the admin-entered tracking code.
 *  - `track` returns nothing live: a manual shipment's checkpoints are the
 *    `TrackingEvent` rows an admin enters, read from the DB by the read layer.
 *  - `cancel` is a no-op — there is no external booking to undo.
 */
export const manualProvider: ShippingProvider = {
  key: "manual",
  labelKey: "shipping.provider.manual",
  // Dispatched by hand: there is no account to hold credentials for.
  credentialFields: [],
  // No declared settings: what an operator keeps on a hand-dispatched carrier is
  // free-form (#906), so `configFields` is left out and nothing is checked (#145).

  quote(_carrier: ResolvedCarrier, _request): Promise<CarrierQuote[]> {
    return Promise.resolve([]);
  },

  createShipment(
    _carrier: ResolvedCarrier,
    request: CarrierShipmentRequest,
  ): Promise<CarrierShipmentResult> {
    return Promise.resolve({
      trackingCode: request.trackingCode,
      trackingUrl: null,
      labelUrl: null,
      costMinor: null,
      currencyCode: null,
      // A tracking code means it left the building; otherwise it is only booked.
      status: request.trackingCode ? "in_transit" : "pending",
    });
  },

  track(_carrier: ResolvedCarrier, _trackingCode: string): Promise<CarrierTrackingEvent[]> {
    return Promise.resolve([]);
  },

  cancel(_carrier: ResolvedCarrier, _trackingCode: string): Promise<void> {
    return Promise.resolve();
  },
};
