---
kind: module
action: required
---

A download, a membership or any service line is taxed where the customer is, and checkout now
collects the evidence that says where that is. Until this release it collected none, so every such
sale with nothing to ship was taxed at the shop's own establishment, whatever the customer's country.

**What a storefront must do.** `POST /checkout` takes `billingCountry`, the two-letter country the
customer is billed in. A basket that ships nothing and sends neither `billingCountry` nor an
`address` is refused with 422 naming `billingCountry`, when the shop has said where it sells from
(`tax_origin_country`) and nothing in front of the site reported a country. Ask the customer for the
country on the checkout form of an all-digital basket and send it.

**What an operator should do.** If a CDN or proxy in front of the instance sets a header to the
visitor's country, name it in the tax settings (**Request header carrying the visitor's country**,
`tax_ip_country_header`; Cloudflare's is `CF-IPCountry`). It is the second item of evidence the
default rule (`require_two_matching`) asks for. Name it only if the edge overwrites it on every
request: a header nothing overwrites is whatever the client typed. Left empty, nothing is read.

**What changes on an order.** The tax of a download or a service is resolved in the customer's
country, at that country's rate, and the order's tax snapshot records each item of evidence, whether
two agreed, and whether they contradicted each other. An order placed before this release keeps the
figures it was placed with.

**A shop under the cross-border threshold** (in the EU, €10 000 a year of cross-border sales to
consumers, Directive 2006/112/EC Art. 59c) that has switched on **We are under the cross-border
threshold** keeps taxing at its own establishment. The evidence is recorded all the same.

**Not collected:** the country of the payment instrument. A gateway reports it after the order's
tax is fixed, so it cannot decide the rate; the billing country, the delivery country of a mixed
basket and the edge's country are the items weighed.
