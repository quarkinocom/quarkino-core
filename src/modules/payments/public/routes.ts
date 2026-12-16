/**
 * The routes and handlers of payments that another module registers (M81
 * T81.7). Apart from `index.ts`, so that importing a function of payments
 * brings no route with it: a module's light half imports that file and never
 * this one.
 */

// The methods a payer may choose among, as `GET /checkout/payment-methods` answers.
export { getCheckoutPaymentMethods } from "../../../controllers/payments/payment-method.controller.js";
