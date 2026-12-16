---
kind: env
action: required
---

A production instance no longer starts with `CORS_ORIGIN=*`. The wildcard makes the API answer any
website with credentials, and sign-in rides in a cookie, so a site a signed-in person visits could
call the API as them. It used to be a warning in the log.

Before upgrading, set `CORS_ORIGIN` to the storefront's and the panel's origins, comma-separated
(`https://shop.example,https://admin.example`). `quarkino preflight upgrade` and `quarkino doctor`
name the wildcard, so run either first. Outside production nothing changes.

In every environment that names its origins, a write (`POST`, `PUT`, `PATCH`, `DELETE`) that
carries a cookie and an `Origin` header outside `CORS_ORIGIN` now answers 403. A storefront or a
panel served from an origin that is not in the list must be added to it. Requests without an
`Origin` (webhooks, server-to-server calls) are not affected.
