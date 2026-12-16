# Real-world verification: what has only been tested against fakes

> Carried over from the previous tracker: issue 1471, opened 2026-12-01. Labels: area::testing, priority::medium, type::epic.

Needs real accounts, so most wait for credentials.

Estimates are rough, in developer-days, measured at `1c3c2f443` (v2.0.0-rc.5). **[v]** was checked in the code; **[u]** is unverified: check it before starting.

- [ ] E1 ZarinPal with a real merchant [u] (1)
- [ ] E2 Live Bale and Telegram bots [v] (1-2)
- [ ] E3 FCM [u] (0.5)
- [ ] E4 Bazaar receipts [u] (0.5-1)
- [ ] E5 Stripe and Twilio live [u] (0.5-1)
- [ ] E6 A real SMTP relay, SPF and DKIM [u] (0.5)
- [ ] E7 Realtime behind Traefik [u] (0.5)
- [ ] E8 An AI vendor adapter and a quality check; `echo` is registered everywhere [v] (2-4)
- [ ] E9 Load and capacity [u] (2-4)
- [ ] E10 Malware scanner on stage [u] (0.5)
