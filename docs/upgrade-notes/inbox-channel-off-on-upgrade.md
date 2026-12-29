---
kind: migration
action: none
---

`20270219090100_inbox_channel_off_on_upgrade` adds one row to `notification_channels`: "In-app inbox", switched off,
where the instance has no channel of the inbox. Nothing is sent that was not sent before. To deliver messages to
people's in-app inbox, and to send a broadcast there, switch the channel on under notification channels.
