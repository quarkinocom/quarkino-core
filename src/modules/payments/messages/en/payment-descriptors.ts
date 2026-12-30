/**
 * English catalog — the payment providers and the fields of their
 * configuration, as the admin panel's payment-method form draws them (#157).
 */
export const enPaymentDescriptors: Readonly<Record<string, string>> = {
  "payment.provider.stripe": "Stripe",
  "payment.provider.offline": "Offline payment",
  "payment.provider.zarinpal": "ZarinPal",
  "payment.provider.zibal": "Zibal",
  "payment.provider.vandar": "Vandar",
  "payment.provider.payping": "PayPing",
  "payment.provider.aqayepardakht": "Aqayepardakht",
  "payment.provider.nextpay": "NextPay",
  "payment.provider.bitpay_ir": "BitPay (bitpay.ir)",
  "payment.provider.mellat": "Behpardakht Mellat",
  "payment.provider.saman": "Saman Electronic Payment (SEP)",
  "payment.provider.sadad": "Sadad (Bank Melli)",
  "payment.provider.parsian": "Parsian E-Commerce (PEC)",
  "payment.provider.pasargad": "Pasargad Electronic Payment (PEP)",
  "payment.provider.irankish": "Iran Kish (IKC)",
  "payment.provider.asanpardakht": "Asan Pardakht (AP)",
  "payment.setting.callback_url": "Return address (leave empty for this instance's own)",
  "payment.setting.sandbox": "Use the gateway's test environment",
  "payment.setting.service_url": "Service address (the one issued with your terminal)",
  "payment.credential.merchant_id": "Merchant ID",
  "payment.credential.merchant": "Merchant code",
  "payment.credential.api_key": "API key",
  "payment.credential.token": "Access token",
  "payment.credential.pin": "PIN",
  "payment.credential.terminal_id": "Terminal ID",
  "payment.credential.terminal_number": "Terminal number",
  "payment.credential.terminal_key": "Terminal key",
  "payment.credential.username": "Username",
  "payment.credential.password": "Password",
  "payment.credential.acceptor_id": "Acceptor ID",
  "payment.credential.rsa_public_key": "The gateway's RSA public key (PEM)",
  "payment.credential.merchant_configuration_id": "Merchant configuration ID",
  "payment.recheck.window_ended":
    "The bank did not confirm this payment in time, so it was closed. If money left your account, the bank returns it.",
  "payment.recheck.unresolved":
    "The bank could not be reached to confirm this payment, so it was closed and an operator is checking it.",
  "payment.failure.declined":
    "The bank did not accept this payment. You can try again or choose another way to pay.",
  "payment.failure.abandoned":
    "The payment was cancelled before it was completed.",
  "payment.failure.expired":
    "The payment was not completed in time. If money left your account, the bank returns it.",
  "payment.failure.no_answer":
    "The bank could not be reached to confirm this payment, and the shop is checking it.",
  "payment.failure.under_review":
    "This payment needs a check by the shop. Please do not pay again before you hear from them.",
  "payment.failure.refused_by_shop":
    "The shop did not accept the payment receipt.",
  "payment.failure.not_started":
    "The payment page could not be opened, and nothing was charged. Please try again.",
  "payment.failure.withdrawn":
    "This payment was closed because the order or the amount to pay changed.",
};
