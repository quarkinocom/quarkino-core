/** English catalog — checkout & payment (M27 T27.8 batch C). */
export const enCheckout: Readonly<Record<string, string>> = {
  "checkout.signin_required": "Please sign in to complete your order.",
  "checkout.terms_required": "You must accept the terms to place an order.",
  "checkout.email_required": "An email address is required to check out.",
  "checkout.account_email_required":
    "Your account has no email address and no confirmed phone. Enter an email for this order's receipt and updates.",
  "checkout.phone_required": "A phone number is required to check out.",
  "checkout.contact_required": "Enter an email address or a phone number to check out.",
  "checkout.email_required_for_download":
    "A download is sent by email. Enter an email address, or sign in to find it in your account.",
  "checkout.shipping_option_invalid": "Choose a valid shipping option.",
  "checkout.field_required": "This detail is required to check out.",
  "checkout.digital_requires_account":
    "Downloads are sold to account holders only. Please sign in or create an account.",
  "checkout.shipping_address_required": "A shipping address is required for home delivery.",
  "checkout.billing_country_required":
    "Tell us the country you are billed in: downloads and services are taxed where you are.",
  "checkout.shipping_service_required":
    "This carrier has more than one service. Please choose one of them.",
  "checkout.shipping_option_unavailable":
    "That shipping option isn't available for your destination.",
  "checkout.piece_unavailable": "A piece in your cart is no longer available.",
  // A second checkout of a basket whose earlier order is being paid (#275).
  "checkout.payment_in_flight":
    "Your earlier order from this cart is being paid. Finish or withdraw that payment first.",
  "checkout.in_progress": "This cart is being checked out right now. Please try again.",
  // Delivery windows, slots & per-method fields (T29.22).
  "checkout.delivery_window_missing":
    "This method needs a delivery window that hasn't been set up.",
  "checkout.delivery_form_missing":
    "This method asks for delivery details that haven't been set up. Please choose another method or contact us.",
  "checkout.delivery_slot_required": "Please choose a delivery date and time slot.",
  "checkout.delivery_slot_invalid": "That delivery slot isn't valid for this method.",
  "checkout.delivery_slot_not_that_day": "That delivery slot isn't offered on the day you chose.",
  "checkout.delivery_date_unavailable": "That delivery date isn't available — please pick another.",
  "checkout.delivery_slot_full": "That delivery slot has just filled up — please pick another.",
  "checkout.delivery_fields_invalid": "Some delivery details need your attention.",
  "checkout.order_not_payable": "This order can no longer be paid.",
  "checkout.price_changed":
    "The total changed while you were checking out — it is now {actual} instead of {expected}. Please review and confirm.",
};
