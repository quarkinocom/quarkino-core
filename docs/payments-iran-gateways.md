# Iranian payment gateways

The integration facts for every Iranian payment gateway the core considered, researched on
2026-12-22 for issue #157 (and #63 for Saman). ZarinPal has its own reference,
[`payments-zarinpal.md`](payments-zarinpal.md); its section here records only what the 2026-12-22
research added. Facts are as the sources gave them on that date; where sources disagree, both are
kept, and anything a source did not settle is marked as uncertain.

The shared kit lives in `src/services/payments/providers/iran/`:

- `money.ts`: rials and tomans. One toman is ten rials; each gateway declares its unit once, and an
  amount that does not convert exactly is refused before the gateway is called.
- `config.ts`: credentials from the payment method (the secret box), never the environment, and a
  callback address that defaults to the instance's own `/payments/return/{key}`.
- `transport.ts`: the one outbound call, with a 10 s timeout. A transport failure is an error, never
  an answer.
- `gateway.ts`: the start and return logic every gateway shares.
- `soap.ts`: the SOAP the bank gateways still speak (Mellat, Parsian): ordered, escaped envelopes,
  and a fault treated as a transport failure.
- `tehran-time.ts`: the bank's wall clock (Mellat, Sadad, Pasargad, Asan Pardakht).

Gateways that send the payer back with a query string use `GET /payments/return/{providerKey}`;
gateways that post the payer back use `POST /payments/return/{providerKey}`. Gateways whose payment
page needs a form POST are sent through `GET /payments/redirect/{providerKey}`, which builds that
form.

## Summary

"Intermediary" is a payment facilitator or other gateway between the merchant and a bank PSP. The
status is what the research could establish on 2026-12-22, not a licence check.

| Gateway       | Provider key    | Kind         | Status on 2026-12-22                          | API                        | Unit                 | Sandbox                               | Refund / reverse                                                            |
| ------------- | --------------- | ------------ | --------------------------------------------- | -------------------------- | -------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| ZarinPal      | `zarinpal`      | Intermediary | Live, with restrictions                       | REST/JSON v4               | Rial (`IRT` switch)  | Yes: sandbox host, any UUID           | Reverse within 30 min; refunds paused since 2025-08-09, state now uncertain |
| Zibal         | `zibal`         | Intermediary | Live (API answering); licence not confirmed   | REST/JSON v1               | Rial                 | Yes: `merchant: "zibal"`              | None in the IPG spec                                                        |
| Vandar        | `vandar`        | Intermediary | Live (API answering); licence not confirmed   | REST/JSON v4 (v3 answers)  | Rial                 | None public; on request from support  | Refund API (separate token), Saman and Behpardakht ports only               |
| PayPing       | `payping`       | Intermediary | Live (API answering); licence not confirmed   | REST/JSON v3               | Toman (conflict)     | Test token, uncertain                 | Reverse within 30 min, only if `isReversible` was set                       |
| Aqayepardakht | `aqayepardakht` | Intermediary | Live (API answering); licence unconfirmed     | REST/JSON v2               | Toman                | Yes: `pin: "sandbox"`                 | None found                                                                  |
| NextPay       | `nextpay`       | Intermediary | Probably live; unreachable from here          | "nx" REST, form-encoded    | Toman (`IRR` switch) | None                                  | Refund within 20 min of verify                                              |
| IDPay         | `idpay`         | Intermediary | Not shown to be operating; treated as defunct | REST/JSON v1.1             | Rial                 | `X-SANDBOX: 1` header                 | None documented                                                             |
| BitPay        | `bitpay_ir`     | Intermediary | Live                                          | Legacy form, plain-text    | Rial                 | Yes: `payment-test` paths, public key | None found                                                                  |
| Mellat        | `mellat`        | Bank PSP     | WSDL live                                     | SOAP 1.1                   | Rial                 | None                                  | Reverse (window unverified); refund operations in WSDL, unused              |
| Saman         | `saman`         | Bank PSP     | Live (probe)                                  | REST/JSON OnlinePG         | Rial                 | None                                  | Reverse within 50 min, full only                                            |
| Sadad         | `sadad`         | Bank PSP     | Live (probe)                                  | REST/JSON VPG              | Rial                 | None                                  | None found                                                                  |
| Parsian       | `parsian`       | Bank PSP     | WSDLs live                                    | SOAP (ASMX) 1.1 and 1.2    | Rial                 | None                                  | Reverse (window not found)                                                  |
| Pasargad      | `pasargad`      | Bank PSP     | Live (Dorsa answering)                        | REST/JSON Dorsa, JWT       | Rial                 | None (community simulator only)       | Reverse within window (default 25 min); refund API, single source           |
| Iran Kish     | `irankish`      | Bank PSP     | Live (endpoints exist, probe)                 | REST/JSON v3, RSA envelope | Rial                 | None                                  | Reverse before confirm (window not found)                                   |
| Asan Pardakht | `asanpardakht`  | Bank PSP     | Answering (probe)                             | REST/JSON v1               | Rial                 | None                                  | Reverse and Cancel, whole amount only                                       |

## Not implemented, or flagged, and why

**IDPay.** The evidence is that it is defunct:

- On 2026-12-22, `https://idpay.ir` and `https://api.idpay.ir/v1.1/payment` both failed TLS with
  "certificate has expired". A payment API with an expired certificate cannot be called safely.
- On 2025-02-20 shetabit/multipay removed its IDPay driver (PR #303), citing "unknown and suspicious
  activity of idpay".
- On 2026-04-07 the official WooCommerce plugin `woo-idpay-gateway` was closed on wordpress.org for a
  "Security Issue"; its last update was 2023-12-05.
- A user report of 2025-10-03 (11 Mehr 1404) speaks of almost three years without settlement to
  users and blocked user panels.
- The revocation of its payment-facilitator licence by the Central Bank is reported only secondhand
  (way2pay.ir citing Rahpardakht; a karzar.net petition). No primary, dated source could be read.
- Against this: the marketing homepage still answered with no closure notice up to 2026-08-10, and
  rade.ir (updated 2025-09-13) still lists it.

**NextPay.** It could not be confirmed live. On 2026-12-22 `https://nextpay.org` and its docs failed
at the TLS handshake from here, likely geo-blocking of non-Iranian addresses, but unverified. The
last homepage snapshot (2026-10-16) was a normal site claiming licence no. 98/ص/1971; the rade.ir
listing (2025-10-20) notes no suspension; multipay still ships the driver; no closure news was found.
The docs used are an archive from 2025-01-08. It is built (`nextpay`) from those docs, with the
undocumented codes left pending rather than guessed at; whether to offer it is the maintainer's
decision, once someone in Iran has confirmed the service and its API.

## Deployment facts

These apply to every gateway below.

- **Register the server IPs with the gateway.** ZarinPal's blog (dated 1405-06-11) reports a
  Shaparak rule that from 15 Shahrivar 1405 (about 2026-09-06) a transaction-creation request is
  accepted only from the merchant's registered server IPs. It is the only source found for the rule;
  being Shaparak's, it presumably binds every PSP and facilitator. Several gateways already enforce
  an IP list of their own (codes listed per gateway). Source:
  https://www.zarinpal.com/blog/ثبت-ip-در-درگاه-پرداخت-زرینپال/
- **The callback and Referer domain must match the domain registered with the gateway.** The callback
  defaults to the API's own `/payments/return/{providerKey}`, so the domain to register is the API's
  domain. Several gateways also check the Referer of the payer's redirect: do not serve the page
  that sends the payer to the gateway with `Referrer-Policy: no-referrer`.
- **No bank offers a sandbox.** The bank PSPs (Mellat, Saman, Sadad, Parsian, Pasargad, Iran Kish,
  Asan Pardakht) have none; the simulators that exist are third-party. Real testing needs a
  production terminal, small amounts and a reversal afterwards.

## ZarinPal

**Status.** Live, with restrictions. On 2026-12-22 the sandbox `request.json` returned `code:100`;
live answered `-9` for an empty body. From 18 Mordad 1404 (2025-08-09) refunds on Shaparak-exclusive
gateways were paused, the buyer-name inquiry was disabled and charging the fee to the buyer was
removed; no notice of refunds returning was found, so their state today is uncertain. A separate
refund API with a Bearer token exists, but its details could not be read. No deprecation of v4.

**Flow.** The protocol is in [`payments-zarinpal.md`](payments-zarinpal.md): `request.json` → GET
`https://payment.zarinpal.com/pg/StartPay/{authority}` → GET callback with `Authority` and `Status`
(`OK` or `NOK`, capitalised names) → `verify.json` with `merchant_id`, `amount`, `authority`. Sandbox:
host `sandbox.zarinpal.com`, any UUID as `merchant_id`, authorities start with `S`.

- **Reverse:** `POST .../pg/v4/payment/reverse.json` with `merchant_id`, `authority`; at most
  30 minutes after payment, whole amount only, and the server IP must be set on the gateway (`-62`).
- **Auto-verify:** with panel auto-verify or `metadata.auto_verify: true` ZarinPal verifies itself;
  otherwise verify within an "allowed window" whose length is not stated.
- **Unit:** rial by default; `currency: "IRT"` makes `amount` toman. The verify unit after `IRT` is
  undocumented: send `IRR`. The unofficial npm `zarinpal-checkout-v4` assumes `IRT`; official is
  `IRR`. Min 10,000 rial; max 100,000,000 toman (`-41`).

**Codes.** `100` success; `101` already verified; `-51` not paid; `-50` amount mismatch on verify;
`-10` merchant id or IP incorrect (likely code for the Shaparak IP rule, an inference); `-14` callback
domain mismatch; `-18` Referer mismatch (multipay labels `-18` the callback mismatch; official is as
here); `-54` invalid authority; `-60` to `-63` reverse failures.

Sources:

- https://www.zarinpal.com/docs/paymentGateway/errorList.html
- https://www.zarinpal.com/docs/paymentGateway/moreFeatures/reverse.html
- https://www.zarinpal.com/blog/?p=7935 (1404 restrictions)
- https://www.zarinpal.com/blog/ثبت-ip-در-درگاه-پرداخت-زرینپال/ (IP registration, 1405-06-11)

## Zibal

**Status.** Live: on 2026-12-22 `POST https://gateway.zibal.ir/v1/request` with `merchant: "zibal"`
returned `result: 100`. Listed active on rade.ir; no suspension news and no deprecation of `/v1`.
`docs.zibal.ir` timed out, so the facts come from the OpenAPI spec behind help.zibal.ir.

**Flow.** One host, `https://gateway.zibal.ir`; sandbox is `merchant: "zibal"`. The credential is
`merchant`, in the JSON body. Unit: rial, no switch; min 1,000 (`105`), cap 4,000,000,000 rial or
lower per gateway (`113`).

1. `POST /v1/request`: `merchant`, `amount`, `callbackUrl` (on the registered site), optional
   `orderId`, `mobile`, ... Returns `trackId`, an int64: keep it as a string.
2. GET `https://gateway.zibal.ir/start/{trackId}`. The `Referer` is mandatory and must match the
   registered website; redirect from a page on that domain.
3. GET callback: `success` (`1`/`0`), `trackId`, `orderId`, `status`. A cancel is `success=0&status=3`.
4. `POST /v1/verify` with `merchant`, `trackId`. **The amount is not sent**: compare the returned
   `amount` (rial) yourself. `POST /v1/inquiry` (same body) re-queries.
5. No settle step. No reverse or refund endpoint in the IPG spec; statuses 15, 16 and 18 imply one
   exists elsewhere, not found.

**Codes.** `100` verified; `201` already verified (treat as success only after an inquiry confirms
the amount); `202` not paid or failed; `102`/`103`/`104` merchant not found / inactive / invalid;
`115` IP not registered; `106` invalid `callbackUrl` (registered site); `203` invalid `trackId`.

**Uncertain.** The auto-return window for the normal method (20 minutes is given only for the lazy
method). multipay's `/start/{trackId}/direct` path is not in the official spec.

Sources:

- https://help.zibal.ir/IPG/API/ (spec `https://api.zibal.ir/static/helpdocs/ipg.json`)
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Zibal/Zibal.php
- https://www.rade.ir/ipg/703609-زیبال/

## Vandar

**Status.** Live: on 2026-12-22 `POST https://ipg.vandar.io/api/v4/send` answered HTTP 422 with an
invalid-key error; `/api/v3/send` answered the same, so v3 still answers. Listed on rade.ir as an
active facilitator (Ayandeh Bank); no suspension news. v4 is current; multipay is stale on v3.

**Flow.** The credential is `api_key`, in the JSON body; rate limit POST 30 per 3 s. Unit: rial.

1. `POST https://ipg.vandar.io/api/v4/send`: `api_key`, `amount` (>= 1000), `callback_url` (on the
   Shaparak terminal domain, under 255 characters), optional `factorNumber` (camelCase, unlike the
   others), `port` (`SAMAN` or `BEHPARDAKHT`), ... Success `{"status":1,"token":"..."}`.
2. GET `https://ipg.vandar.io/v4/{token}`, single use. The Referer must be non-empty and match the
   Shaparak terminal domain.
3. GET callback: `token`, `payment_status` (`OK` or `FAILED`). Only `OK` proceeds.
4. `POST /api/v4/verify` with `api_key`, `token`. **The amount is not sent but returned**, and may
   include a payer-side fee (`realAmount` is what was credited). Use `transId` as the reference. It
   "responds only once per transaction". `POST /api/v4/transaction` (same body) gives `code` `2`
   already verified, `3` expired (20 minutes from redirect to verify), `4` failed.
5. Refund: `POST https://api.vandar.io/v3/business/{business}/transaction/{transaction_id}/refund`,
   Bearer token (5-day access, 10-day refresh); `amount` optional, min 10,000 rial, partial allowed;
   Saman and Behpardakht ports only.

**Codes.** Persian strings, not numbers: invalid `api_key`, "IP پذیرنده معتبر نیست" (merchant IP
invalid), invalid `callback_url`, invalid `token`. Limits: HTTP 422 with `code`
`IPG_TRANSACTION_AMOUNT_LIMIT_EXCEEDED` and two daily siblings: a refusal of this payment, not of the setup. No amount check: compare yourself.

**Uncertain.** The v4 "already verified" signal (the old docs list `status:2`, and `status:3` for
expiry). `token` is "string" in the old docs and "numeric" in the new. The old refund page also
says "only toman"; the new docs say rial. No public sandbox; support can add you to one.

Sources:

- https://docs.vandar.io/ipg_service/ipg (and `/send`, `/verify`, `/transaction`, `/redirect`)
- https://docs.vandar.io/ipg_service/refund/store
- https://vandarpay.github.io/docs/ipg/

## PayPing

**Status.** Live: on 2026-12-22 `POST https://api.payping.ir/v3/pay` without a token returned 401.
Listed on rade.ir as an active facilitator; no suspension news. v3 is current; `/v2/pay` is gone.

**Flow.** One host, `https://api.payping.ir`, `Authorization: Bearer {token}` (a personal access
token). Unit: toman per the spec's global note, and multipay agrees; but the `/v3/report` schema
labels `amount` rial, most likely a doc error: verify with a test payment.

1. `POST /v3/pay`: `amount`, `returnUrl`, `clientRefId` (all required), optional `isReversible`
   (must be `true` to reverse later), `IsBlocked` (capital I in the spec), ... Returns `paymentCode`.
2. GET `https://api.payping.ir/v3/pay/start/{paymentCode}`, or the `url` returned.
3. Form **POST** callback to `returnUrl`: `status` (`1` paid, `0` not paid or cancelled), `errorCode`,
   and `data`, a JSON string with `clientRefId`, `paymentCode`, `amount`, and on success
   `paymentRefId`, `cardNumber`. Parse keys case-insensitively (the spec shows both casings).
4. `POST /v3/pay/verify` with `paymentRefId`, `paymentCode`, `amount`, **within 10 minutes** of
   payment or the payer is refunded. 202 or 502 means still processing: retry verify.
5. `POST /v3/pay/reverse` with `paymentRefId`, `paymentCode`: up to 30 minutes after payment and
   verify, only if `isReversible` was set.

**Codes** (`metaData.code`; log `paypingTraceId`). Already verified: HTTP 409 with `110`, and the
table also has `123`; handle both. `121` not paid; `127` cancelled or expired; `137` wrong amount
(likely the mismatch, an inference); `103` token not approved; `105` invalid `returnUrl`; `166` IP
not allowed; `122` not found; `134`/`135` not reversible / window expired.

**Uncertain.** How to get a test token (`104`/`112` mention a test customer). Min and max (rade.ir
cites 50,000,000 toman). No callback-domain or Referer rule was found.

Sources:

- https://docs.payping.ir (spec https://statics.payping.ir/openapi.json)
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Payping/Payping.php
- https://www.rade.ir/online-payment-service/payping

## Aqayepardakht

**Status.** Live: on 2026-12-22 `POST https://panel.aqayepardakht.ir/api/v2/create` with
`pin:"sandbox"` returned `{"status":"success","transid":"LZZZ3"}`. Docs updated Shahrivar 1405. Its
licence and the PSP behind it could not be found. v1 is deprecated and disabled.

**Flow.** The credential is `pin`, in the JSON body (`sandbox` for test). Unit: toman, 1,000 to
400,000,000 (`-5`; multipay's message for it is stale).

1. `POST https://panel.aqayepardakht.ir/api/v2/create`: `pin`, `amount`, `callback` (on the approved
   domain), optional `callback_method` (`POST` default, or `GET`, which the docs recommend), ... The
   official PHP sample has the key `'callback_method '` with a trailing space; do not copy it.
2. GET `https://panel.aqayepardakht.ir/startpay/{transid}` (sandbox `/startpay/sandbox/{transid}`).
   The Referer must match the Shaparak terminal domain.
3. Callback, POST form by default or GET: `transid`, `cardnumber` (all lower case), `tracking_number`,
   `invoice_id`, `bank`, `status` (`1` success, `0` failure or cancel).
4. `POST /api/v2/verify` with `pin`, `amount`, `transid`. **The amount is sent**; the gateway compares
   it. Verify returns no reference or card: keep `tracking_number` and `cardnumber` from the callback.
5. No settle, reverse or refund endpoint.

**Codes** (`code` is a string). `1` success; `2` already verified; `0` not paid; `-10` amount
mismatch; `-6` wrong pin; `-8` transaction not found; `-11` gateway pending or inactive; `-14`
gateway in use on another site; `-15` callback not on the approved domain; `-16` invalid referrer.

**Uncertain.** What verify expects as `pin` in sandbox (multipay sends the real pin). No IP rule or IP
error code is documented.

Sources:

- https://aqayepardakht.ir/api
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Aqayepardakht/Aqayepardakht.php
- https://www.rade.ir/ipg/705297-آقای-پرداخت/

## NextPay

**Status.** Not confirmed live (see "Not implemented, or flagged, and why"). The facts come from the docs
archived 2025-01-08 and the official samples archived 2023.

**Flow.** Base `https://nextpay.org/nx/gateway/`, `application/x-www-form-urlencoded`, JSON answers.
The credential is `api_key` (UUID), a body field. No sandbox. Unit: toman by default, `currency=IRR`
switches to rial.

1. `POST /token`: `api_key`, `order_id`, `amount`, `callback_uri`, optional `currency`,
   `auto_verify`, ... **Success is `code == -1`** (token issued); store `trans_id`.
2. GET `https://nextpay.org/nx/gateway/payment/{trans_id}`.
3. GET callback with `trans_id`, `order_id`, `amount`, whatever the outcome. **No status parameter**:
   a cancel shows up only at verify. Never trust the callback `amount`.
4. `POST /verify`: `api_key`, `trans_id`, `amount` (same unit as the token), optional `currency`.
   **The amount is sent.** Success is `code == 0`; the reference is `Shaparak_Ref_Id` (note the
   capitals). Verify within 10 minutes or the payer is refunded.
5. Refund: the same `/verify` URL with `refund_request=yes_money_back`, within 20 minutes after
   verification. Success `-90`; `-91`/`-92` failure, `-93` insufficient balance.

**Codes.** `0` paid and verified; `-2` rejected; `-4` cancelled; `-24` amount not correct (likely
the mismatch, not stated as such); `-33` invalid `api_key`; `-34`/`-37` invalid or unknown
`trans_id`; `-30` below minimum. No IP code exists.

**Uncertain.** No documented "already verified" code (`-25` or `-49` are candidates; rely on stored
state). Minimum not documented; maximum is 100,000,000 toman per customer per day (homepage) or
50,000,000 toman per transaction (rade.ir). No IP or callback-domain rule documented.

Sources:

- http://web.archive.org/web/20250108102115/https://nextpay.org/nx/docs
- http://web.archive.org/web/20261016214125/https://nextpay.org/
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Nextpay/Nextpay.php

## IDPay

**Status.** Do not integrate; see "Not implemented, or flagged, and why". The API below is v1.1, kept for the
record.

**Flow.** Base `https://api.idpay.ir/v1.1/`, JSON, header `X-API-KEY` (a 36-character UUID). Sandbox:
the same URLs with `X-SANDBOX: 1`, which also relaxes the IP and callback-domain checks.

1. `POST /payment`: `order_id`, `amount` (rial, 1,000 to 500,000,000), `callback`, optional `name`,
   `phone`, `mail`, `desc`. Success is HTTP 201 with `id` and `link`.
2. GET the `link` (`https://idpay.ir/p/ws/{id}`).
3. Callback, POST form or GET per a dashboard setting: `status`, `track_id`, `id`, `order_id` (POST
   adds `amount`, `card_no`, `hashed_card_no`, `date`). Only `status` `10` proceeds; `7` is cancelled.
4. `POST /payment/verify` with `id`, `order_id`. **No amount sent**: compare the returned `amount`.
   Numbers may come back as strings. Verify within 10 minutes or the payer is refunded.
5. No refund or reverse API documented.

**Codes.** `100` verified; `101` already verified; `53` verify not possible; `12` key not found; `13`
request IP not in the list; `38` callback domain differs from the registered domain; `52` not found.

Sources:

- http://web.archive.org/web/20260219014036/https://idpay.ir/web-service/v1.1/
- https://github.com/shetabit/multipay/pull/303
- https://wordpress.org/plugins/woo-idpay-gateway/
- https://nospam.ir/website/idpay.ir

## BitPay

BitPay.ir, the Iranian rial facilitator, not bitpay.com.

**Status.** Live: the site answered on 2026-12-22 and states a Central Bank / Shaparak facilitator
licence. The official PDF guide could not be read; the facts come from BitPay's own sample code
(2023-12 to 2024-03) and multipay.

**Flow.** Form-urlencoded bodies; live `https://bitpay.ir/payment/...`, test
`https://bitpay.ir/payment-test/...` with the public test key from the official samples. The
credential is `api`, a body field. Unit: rial, min 1,000; max not documented.

1. `POST /payment/gateway-send`: `api`, `amount`, `redirect`, optional `factorId`, ... The answer is
   a **bare text integer**: `> 0` is `id_get`, negative is an error.
2. GET `https://bitpay.ir/payment/gateway-{id_get}-get`.
3. Callback (the samples read GET): `trans_id`, `id_get`, and possibly `factorId`. A failed payment
   presumably comes back without a positive `trans_id`.
4. `POST /payment/gateway-result-second`: `api`, `trans_id`, `id_get`, `json=1` (always send it).
   **No amount sent**: compare the returned `amount` and `factorId`. `trans_id` is the reference.
5. No settle, reverse or refund endpoint.

**Codes.** Verify `status`: `1` success; `11` already verified; `-1` invalid `api`; `-2` invalid
`trans_id`; `-4` no such transaction or not successful. Create: `-1` invalid key, `-2` bad amount,
`-4` no gateway or pending approval. No IP or amount-mismatch code.

**Uncertain.** The callback method and cancel shape; whether `redirect` must match the registered
domain.

Sources:

- https://github.com/bitpaydotir (Node, PHP, Python, Laravel samples; Postman collection)
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Bitpay/Bitpay.php
- https://bitpay.ir/

## Mellat

**Status.** Behpardakht Mellat, SOAP 1.1 document/literal; the WSDL was live on 2026-12-22. No
evidence of a REST API was found (absence of evidence; a REST document from the bank would win).

**Flow.** All calls POST to `https://bpm.shaparak.ir/pgwchannel/services/pgw`, `SOAPAction: ""`,
namespace `http://interfaces.core.sw.bps.com/` with unprefixed children, in WSDL order. Credentials
`terminalId`, `userName`, `userPassword` go in every call; no signing. Unit: rial.

1. `bpPayRequest`: credentials, `orderId` (numeric, unique per terminal), `amount`, `localDate`
   (`yyyyMMdd`), `localTime` (`HHmmss`), `additionalData`, `callBackUrl`, `payerId` (`"0"`).
   `return` is `"0,<RefId>"` or a bare code.
2. Form **POST** to `https://bpm.shaparak.ir/pgwchannel/startpay.mellat` with `RefId` (optional
   `MobileNo`). Three drivers POST; one uses GET.
3. Form POST callback: `RefId`, `ResCode` (`0` paid, `17` cancelled), `SaleOrderId`,
   `SaleReferenceId`, `FinalAmount` (single source; compare it when present). Check `SaleOrderId`
   and `RefId` against the record.
4. `bpVerifyRequest`: credentials, `orderId`, `saleOrderId`, `saleReferenceId`. **No amount sent or
   returned**. `bpInquiryRequest` (same fields) after a timeout.
5. `bpSettleRequest` (same fields) moves the money; `bpReversalRequest` (same fields) undoes a
   payment whose verify or settle failed.

**Codes.** `0` success; `43` already verified (then settle); `45` already settled; `48` already
reversed; `17` cancelled; `21` invalid merchant; `24` invalid credentials; `25` invalid amount; `41`
duplicate order id; `421` server IP not whitelisted; `62` callback off the domain (single source).

**Uncertain.** The `localDate`/`localTime` clock (drivers disagree; use Asia/Tehran, zero-padded);
the verify, settle and reverse windows; what happens to an unsettled verified payment; the refund
operations (`bpRefundRequest`, V2) are in the WSDL but no driver uses them; min and max amount. Keep
`orderId` and `saleReferenceId` as strings.

Sources:

- https://bpm.shaparak.ir/pgwchannel/services/pgw?wsdl
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Behpardakht/Behpardakht.php
- https://github.com/Sina-Soltani/Parbad/blob/master/src/Parbad/src/Gateway/Mellat/Internal/MellatHelper.cs

## Saman

**Status.** SEP. Live: on 2026-12-22 the token, verify and reverse paths answered JSON. The API is
REST/JSON "OnlinePG" (official Merchant Document v3.1, 1401/03/07); the SOAP API is legacy.

**Flow.** Host `https://sep.shaparak.ir`. The only credential is `TerminalId`; authentication is the
server-IP whitelist. Unit: rial, min 1,000; max per merchant.

1. `POST /onlinepg/onlinepg` (JSON): `action: "token"`, `TerminalId`, `Amount`, `ResNum` (unique, at
   most 50 characters), `RedirectUrl` (the document's list says `RedirectURL`; its example, the
   drivers and the probe use `RedirectUrl`). Names are case-sensitive. Success
   `{"status":1,"token":"..."}`; failure `status: -1` with `errorCode` as a string.
2. GET `/OnlinePG/SendToken?token=<token>`, or a form POST to `/OnlinePG/OnlinePG` (or to an
   `X-IPG-Url` response header, single source) with `Token` and `GetMethod`.
3. Form POST callback by default (GET with `GetMethod=true`): `State`, `Status`, `RefNum`, `ResNum`,
   `Rrn`, `Amount`, `AffectiveAmount`, `Token`, ... Parse case-insensitively (`Rrn`/`RRN`). Success
   `State=OK`, `Status=2`; cancel `CanceledByUser`, `1`; an empty `RefNum` means failed.
4. `POST /verifyTxnRandomSessionkey/ipg/VerifyTransaction` with `{"RefNum","TerminalNumber"}` (note
   `TerminalNumber`). **The amount is returned**: compare `AffectiveAmount` (or `OrginalAmount`,
   SEP's spelling). Within 30 minutes, or SEP reverses (`-6`). SEP re-verifies a `RefNum` as often as
   asked: refuse a reused `RefNum` yourself.
5. No settle step. `.../ipg/ReverseTransaction`, same body, up to 50 minutes after the transaction,
   verified only, full amount only.

**Codes.** Verify: `0` OK; `2` already verified; `-2` not found; `-6` over 30 minutes; `-105`
terminal not found; `-106` IP not allowed. Token and callback: `8` `MerchantIpAddressIsInvalid`;
`12` terminal not found. Amount mismatch has no code: compare, and reverse on a mismatch.

**Uncertain.** Whether SEP rejects a duplicate `ResNum`; a refund API besides reversal (none found);
`-107`/`-108` mean different things in different drivers; the Referer check is single-source (send
at least `strict-origin-when-cross-origin`); shetabit forces `DEFAULT@SECLEVEL=1`, but default TLS
worked on 2026-12-22.

Sources:

- https://github.com/mohsenxad/sep-payment-gateway/blob/HEAD/documents/SEP_OnlinePG_Merchant%20Document_Minimal_Current%20%203.1.pdf
- https://github.com/shetabit/multipay/blob/master/src/Drivers/SEP/SEP.php
- https://github.com/Sina-Soltani/Parbad/blob/master/src/Parbad/src/Gateway/Saman/Internal/SamanHelper.cs

## Sadad

**Status.** Bank Melli. Live: on 2026-12-22 the token and verify endpoints answered JSON. REST/JSON
"VPG"; the SOAP API is legacy. No official document could be read; six drivers and probes.

**Flow.** Host `https://sadad.shaparak.ir`. Credentials `MerchantId`, `TerminalId` and the terminal
key (base64, for the secret box). Unit: rial.

1. `POST /VPG/api/v0/Request/PaymentRequest`: `MerchantId`, `TerminalId`, `Amount`, `OrderId`
   (numeric, unique per terminal), `LocalDateTime`, `ReturnUrl`, `SignData`. Success `ResCode "0"`
   with `Token`; `ResCode` is a string, so coerce it.
2. GET `/VPG/Purchase?Token=<token>`.
3. Form POST callback: `token` (casing varies), `ResCode` (`0` paid), `OrderId`. Parse
   case-insensitively; check `OrderId` and `token` against the order.
4. `POST /VPG/api/v0/Advice/Verify` with `Token`, `SignData` (3DES of the token). **The amount is
   returned** (a string): compare `Amount` and `OrderId`. Keep `RetrivalRefNo` (sic), `SystemTraceNo`.
5. No settle step. No reverse or refund endpoint was found. A payment never verified is reversed by
   the bank (`1105`); after a verify, a refund is manual, through the bank. Unverified until a
   merchant document says otherwise.

**Signing.** `SignData` is TripleDES (`des-ede3`, ECB, PKCS7) under the base64-decoded key, base64
output. Token input `"{TerminalId};{OrderId};{Amount}"`; verify input the token alone.

**Codes.** `0` success; `-1` generic failure; `1011` duplicate `OrderId`; `1025` invalid `SignData`;
`1018` clock out of sync; `1103` invalid token; `1003`/`1029` IP not declared; `1030` domain not
declared; `1023` invalid return URL; `1105` reversed, deadline passed; `1017`/`61` over the limit.

**Uncertain.** The path (shetabit omits `/VPG`; both answered, use `/VPG`); `LocalDateTime` format
(drivers disagree; Asia/Tehran `MM/DD/YYYY h:mm:ss a` recommended); the cancel code; the
already-verified code (none known: be idempotent on the token); the verify window; the minimum; the
Referer check (single source; do not send `no-referrer`).

Sources:

- https://github.com/shetabit/multipay/blob/master/src/Drivers/Sadad/Sadad.php
- https://github.com/Sina-Soltani/Parbad/blob/master/src/Parbad/src/Gateway/Melli/Internal/MelliHelper.cs
- https://github.com/ali-zahedi/az-iranian-bank-gateways/blob/master/azbankgateways/banks/bmi.py

## Parsian

**Status.** PEC. SOAP (ASMX) with 1.1 and 1.2 bindings; all three WSDLs answered on 2026-12-22. No
evidence of a REST API. SOAPActions use `https://pec.Shaparak.ir/...` with a capital S; the Reverse
URL says `Reverse` while its namespace says `Reversal`.

**Flow.** POST to `https://pec.shaparak.ir/NewIPGServices/{Sale/SaleService,
Confirm/ConfirmService, Reverse/ReversalService}.asmx`, elements in XSD order. The only credential is
`LoginAccount`, the merchant PIN; no signing. Unit: rial.

1. `SalePaymentRequest`: `LoginAccount`, `Amount`, `OrderId` (unique), `CallBackUrl`, optional
   `AdditionalData`, `Originator`. Success `Status == 0` and `Token > 0`. `Token` and `OrderId` are
   64-bit: carry them as strings.
2. GET `https://pec.shaparak.ir/NewIPG/?Token=<Token>`.
3. Form POST callback (accept GET too, case-insensitively): `Token`, `status` (lower-case s),
   `OrderId`, `RRN`, `Amount`, ... Success `status == 0`. Plain confirm confirms whatever token it
   receives: bind `Token` to the order.
4. `ConfirmPayment` (`LoginAccount`, `Token`): success `Status == 0` and `RRN > 0`; no amount in or
   out. `ConfirmPaymentWithAmount` (adds `OrderId`, `Amount`) lets the bank check the amount, but its
   mismatch behaviour is unknown.
5. No settle step. `ReversalRequest` (`LoginAccount`, `Token`), success `Status == 0`.

**Codes.** `0` success; `-1533` (and `2`) already confirmed; `-138` cancelled; `-101` invalid
credentials; `-112` duplicate order; `-131` invalid token, `-130` expired; `-132`/`-111` below
minimum / above maximum; `-1549` reverse window passed; `-1551` already reversed.

**Uncertain.** The confirm window and the fate of an unconfirmed payment; the reverse window; min and
max; the IP rule (widely reported, not in a primary source; no "IP not allowed" code, `-128` is an IP
format error); any callback-domain rule. No refund API.

Sources:

- https://pec.shaparak.ir/NewIPGServices/Sale/SaleService.asmx?wsdl (and Confirm, Reverse)
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Parsian/Parsian.php
- https://github.com/Sina-Soltani/Parbad/blob/HEAD/src/Parbad/src/Gateway/Parsian/Internal/ParsianHelper.cs

## Pasargad

**Status.** PEP. The current API is "Dorsa", REST/JSON with JWT auth; on 2026-12-22
`/dorsa1/token/getToken` answered `13000` for empty credentials. The base URL is per terminal
(`dorsa1`, `dorsa2`, `dorsa3`, `nvcservice`). The old RSA-signed `/Api/v1/Payment/...` API still
answers; use it only for terminals provisioned on it.

**Flow.** All POST, JSON. Unit: rial.

1. `POST {base}/token/getToken` with `username`, `password` returns a JWT (10 minutes by default);
   re-authenticate on 401 or `13001`/`13002`/`13004`/`13008`.
2. `POST {base}/api/payment/purchase`: `invoice` (unique per request), `invoiceDate` ("any format"),
   `amount` (a number), `callbackApi` (domain registered), `serviceCode` (`"8"`; multipay sends `8`),
   `serviceType` (`"PURCHASE"`), `terminalNumber`. Store `data.urlId` with `invoice`.
3. GET redirect to `data.url`. The Referer is checked (`13402`).
4. GET callback: `invoiceId`, `status` (`success`, `failed`, `unknown`, `cancel`, `expire`),
   `referenceNumber`, `trackId`. Check `invoiceId`; never fulfil on `status` alone.
5. `POST /api/payment/verify-payment` with `invoice`, `urlId`, within "at most 10 minutes" or the
   terminal's time, default 25. **The amount is returned**: compare it. Then `confirm-transactions`
   (final) or `reverse-transactions` (before confirm). Settlement follows automatically.

**Codes.** `0` success; `13029` already confirmed (`13428` already verified with `checkVerify`);
`13045` cardholder cancelled; `13071` amount differs; `13422` IP not allowed; `13028` callback domain
not registered; `13003` duplicate invoice; `13075`/`13076` verify / reverse window expired.

**Uncertain.** The Dorsa sources are packages and a GitHub org not established as PEP's own; the
windows, `13422`, `13428`, `checkVerify`, the refund API and the Referer rule come from the pep-ipg
docs only. The official PDF was not read. Whether reverse needs a prior verify (the docs contradict
themselves). `13078` is "wrong amount" in multipay, "Enter card PIN" in `errors.json`.

Sources:

- https://github.com/shetabit/multipay/blob/master/src/Drivers/Pasargad/Pasargad.php
- https://github.com/pep-ipg/Dorsa-IPG-pasargad
- https://www.npmjs.com/package/pep-dorsa
- https://pep.co.ir/wp-content/uploads/2024/01/Parsa-IPG-2.pdf (not read)

## Iran Kish

**Status.** IKC, REST/JSON v3. On 2026-12-22 GET on the v3 operations answered 405 and a bogus path
404, so the paths exist. The v1 SOAP API is legacy. The official guide was not read; five
implementations and probes.

**Flow.** Host `https://ikc.shaparak.ir`. Credentials `terminalId` and `password` (both hex),
`acceptorId`, IKC's RSA public key (PEM). Unit: rial, 12 digits at most.

1. `POST /api/v3/tokenization/make`: `request` (`acceptorId`, `amount`, `requestId` unique,
   `requestTimestamp` in Unix seconds, `revertUri`, `terminalId`, `transactionType: "Purchase"`,
   `paymentId`, `billInfo`) and a sibling `authenticationEnvelope` at the root. Success
   `responseCode === "00"` and `status === true`; the token is `result.token`.
2. Form **POST** to `https://ikc.shaparak.ir/iuiv3/IPG/Index/` with `tokenIdentity`.
3. Browser POST callback (accept the query too, case-insensitively): `token`, `responseCode`,
   `retrievalReferenceNumber`, `systemTraceAuditNumber`, `amount`, ... `17` and `5` mean abandoned.
4. `POST /api/v3/confirmation/purchase` with `terminalId`, `retrievalReferenceNumber`,
   `systemTraceAuditNumber`, `tokenIdentity`. Success: outer and `result.responseCode` both `"00"`.
   **The amount is returned** (`result.amount`, a string): compare it. Confirm settles.
5. `POST /api/v3/confirmation/reversePurchase`, same body, before confirm.

**Signing.** Hex `terminalId + password + leftPad(amountRial, 12, '0') + "00"`, hex-decoded,
AES-128-CBC (PKCS#7) under a random key and IV; `data` = RSA PKCS#1 v1.5 of the AES key followed by
SHA-256 of the ciphertext (a plain hash, not an HMAC), `iv` in hex. The ciphertext is never sent.

**Codes.** `"00"` success; `result.duplicateVerify: true` already confirmed (single source); `17`/`5`
cancelled; `914` IP invalid; `922` bad envelope; `920`/`921` invalid or expired token; `906` expired
timestamp; `907` invalid `revertUri`; `928` invalid amount; `2` already reversed.

**Uncertain.** `paymentId` usage (sources conflict; `null` is the safe default); `requestId` length
(about 20); confirm and reverse windows; min and max. No refund API found.

Sources:

- https://github.com/shetabit/multipay/blob/master/src/Drivers/Irankish/Irankish.php
- https://github.com/aliforever/go-irankish-api
- https://github.com/Sina-Soltani/Parbad/tree/HEAD/src/Parbad.Gateway/IranKish/src

## Asan Pardakht

**Status.** AP, REST/JSON v1 at `https://ipgrest.asanpardakht.ir/v1/`; on 2026-12-22 `GET /v1/Time`
without credentials answered 507 (observed, not interpreted). The official guide was not read
(Parbad cites "guide v1.6"). Results are HTTP status codes whose meaning depends on the operation.

**Flow.** Headers `usr`, `pwd` on every call; `merchantConfigurationId` in bodies. Unit: rial.

1. `POST /v1/Token`: `serviceTypeId` (`1`), `merchantConfigurationId`, `localInvoiceId` (numeric,
   unique), `amountInRials`, `localDate` (`"yyyyMMdd HHmmss"`), `callbackURL` (upper case URL; put
   `localInvoiceId` in its query yourself), `paymentId` (`"0"`). HTTP 200, body the `RefId`.
2. Form **POST** to `https://asan.shaparak.ir/` with `RefId` and optional `mobileap`.
3. Callback: method and parameters undocumented. Accept GET and POST, ignore the body, find the
   payment by the `localInvoiceId` in the URL.
4. `GET /v1/TranResult?merchantConfigurationId=&localInvoiceId=`: **compare `amount`** and `refID`.
   Then `POST /v1/Verify` with `merchantConfigurationId`, `payGateTranId` (lower-case d, against
   `payGateTranID` in TranResult).
5. `POST /v1/Settlement`, same body; unsettled, AP has Shaparak settle 12 hours after the
   transaction (guide v1.6, per Parbad). `POST /v1/Reverse` (whole amount), or `/v1/Cancel` when
   Reverse answers 472.

**Codes.** `200` success; TranResult `472` not found or cancelled; Verify `472`/`473`/`475` already
verified; Settlement `474`/`476` already settled; Token `473` bad username or password, `474` invalid
machine IP (the body shows your IP), `489` duplicate invoice id; `5xx` outcome unknown, re-query.
Amount mismatch has no code.

**Uncertain.** The per-operation meanings (Parbad flags them unverified); Reverse versus Cancel and
their windows; the verify window; min and max; `RefId` versus `RefID` (use `RefId`).

Sources:

- https://github.com/Sina-Soltani/Parbad/tree/HEAD/src/Parbad/src/Gateway/AsanPardakht
- https://github.com/mrdaghestani/AsanPardakht.IPG
- https://github.com/shetabit/multipay/blob/master/src/Drivers/Asanpardakht/Asanpardakht.php
