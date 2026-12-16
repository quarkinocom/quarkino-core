/**
 * English catalog — payment gateways (M62b T62.4, #2).
 *
 * Its own domain file rather than lines in `checkout.ts`, because these are
 * about the GATEWAY rather than about the customer's order: a configuration
 * the operator got wrong, a currency the provider cannot settle, a refund the
 * protocol does not have. The customer-facing checkout messages stay where
 * they are.
 *
 * 🔒 None of them quotes the gateway. A provider's own error text is where a
 * credential or another customer's identifier leaks back out of an
 * integration, so what a person is told is our classification and what the log
 * records is the code (M45).
 */
export const enPaymentGateway: Readonly<Record<string, string>> = {
  "payment_gateway.not_configured": "That payment gateway isn't set up on this instance yet.",
  "payment_gateway.currency_not_supported":
    "This payment gateway can't take payments in {currency}.",
  "payment_gateway.amount_out_of_range": "That amount is outside what this gateway accepts.",
  "payment_gateway.gateway_refused": "The payment gateway didn't accept that payment.",
  "payment_gateway.gateway_unavailable":
    "The payment gateway isn't available right now. Please try again shortly.",
  "payment_gateway.refund_not_supported":
    "{provider} can't send a refund back through the gateway — this refund has to be made by hand.",
};
