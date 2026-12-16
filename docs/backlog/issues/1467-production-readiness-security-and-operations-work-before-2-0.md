# Production readiness: security and operations work before 2.0 in production

> Carried over from the previous tracker: issue 1467, opened 2026-12-01. Labels: area::ops, area::security, priority::high, type::epic.

Security and operations gaps found in the 2026-12-01 audit.

Estimates are rough, in developer-days, measured at `1c3c2f443` (v2.0.0-rc.5). **[v]** was checked in the code; **[u]** is unverified: check it before starting.

- [x] B1 Payment-method changes write no audit row (own issue) [v] (0.5-1)
- [x] B2 Money columns are 32-bit (2,147,483,647); refuse clearly above the ceiling. The wallet checks it; no such check was found for orders, behaviour not tested [u] (1-2)
- [x] B3 Security and API-surface review of 2.0: realtime, webhooks, service clients, bots [u] (3-4)
- [x] B4 Scheduled off-site backup and a restore drill [v] (2-3)
- [x] B5 Smaller image (#1447) and a non-root user [v] (2-3)
- [x] B6 Worker health check [u] (0.5-1)
- [x] B7 Metrics and error reporting [v] (2-4)
- [x] B8 Schedule the deferred personal-data erasures; a script today [v] (1-2)
