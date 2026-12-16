---
kind: module
action: none
---

A new module, `chat_bots` (M81 T81.16): a messenger's bot (Telegram, Bale) as a notification
channel, a webhook that receives its updates, an identity provider per messenger, and the
messenger's in-chat invoice as a payment provider. **It is opt-in, and an instance that upgrades
does not get it**: nothing is asked of an instance that has no bot.

**Opt-in is new.** Until now `QUARKINO_MODULES` unset meant every module the core has. It now means
every module that is not opt-in, and `chat_bots` is the first opt-in one. An instance whose
`QUARKINO_MODULES` is unset, or names the modules it ran, composes exactly what it composed: no
webhook route, no queue, no worker, no `CHAT_BOT_API` channel type, no `telegram` or `bale`
identity provider, no `chat_bot_invoice` payment provider, no `chat_bots` feature. Its table and
its enum type are created by the migration either way, as every module's are, and stay empty.

**To have it**, name it with what it depends on, restart the API and the worker, and run
`quarkino upgrade`:

```sh
QUARKINO_MODULES=content,wallet,payments,commerce,engagement,chat_bots
```

`chat_bots` depends on `payments`, which depends on `wallet`; the selection refuses a list that
names it without them and says what to write. Then, in the back office: switch on the features
`chat_notifications` (a bot is a chat channel) and `chat_bots` (the webhook and the two identity
providers), add a channel of type `CHAT_BOT_API`, and register its webhook with
`quarkino chat:webhook:set <channelId>`. [`docs/chat-bots.md`](../chat-bots.md) is the guide, and
says what was not tried against a live bot.

**The webhook's secret is not typed.** `webhookSecret` and `webhookUrl` of a `CHAT_BOT_API` channel
are written by `chat:webhook:set` and by nothing else: a create or an edit of the channel that
would change either is `422` with `validation.system_owned` on the field (the M81 review's A2).
Changing the channel's `dialect` drops both, and the command is run again.

**For a provider author.** A channel provider's config field may say `systemOwned: true`: the
channel API refuses a request that would change it, and the provider writes it through
`writeSystemChannelConfig`. Additive.

**For a module author.** Two things in the module contract, both additive:

- a manifest may say `optIn: true`;
- a manifest may contribute `quarkino` commands (`commands: [{ name, usage, load }]`), run inside
  the instance's composition where the module is composed. `chat:webhook:set` is the first.

And one in the kernel's public entries: `identityApi.setReachable(ref, reachable)`, which stamps an
outside identity's `unreachableAt`.
