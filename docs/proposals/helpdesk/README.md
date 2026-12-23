# Helpdesk: the design

The design of the `helpdesk` module (tickets and live chat), as it was reviewed before any code was
written. The decision record is [`D-011`](../../decisions/D-011-helpdesk.md); it says what was
decided. These files say how, and why.

Read them in this order. Where two disagree, the earlier one in this list holds.

| File                                                                                               | What it is                                                                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [`roadmap-final.md`](roadmap-final.md)                                                             | The plan: the phases P0 to P8, the issue layout, the four questions that were open (now answered) |
| [`architecture.md`](architecture.md)                                                               | The final architecture: data model, realtime, protocol, notifications, access, API, jobs          |
| [`review.md`](review.md)                                                                           | The review of the first proposal: the reason behind each change                                   |
| [`shared-foundations.md`](shared-foundations.md)                                                   | Background: departments, access, realtime, translation, routing (the first proposal)              |
| [`ticketing-product.md`](ticketing-product.md), [`ticketing-technical.md`](ticketing-technical.md) | Background: the ticket desk, product and technical                                                |
| [`livechat-product.md`](livechat-product.md), [`livechat-technical.md`](livechat-technical.md)     | Background: live chat, product and technical                                                      |
| [`research-notes.md`](research-notes.md)                                                           | The research on other products, with the sources                                                  |
| [`roadmap.md`](roadmap.md)                                                                         | The first plan, replaced by `roadmap-final.md`                                                    |

Markers in these files: `[V]` and `[code]` were read in the code at the time of writing, on a branch
before the move to GitHub; `[E]` and `[ext]` are an external source; `[I]` and `[inference]` are a
proposal. Code moves: before building on a `[V]` claim, read the code again.

The background files are kept as they were written. They still say "D3 (a): one conversation row"
and the like; `review.md` §1 changed that, and `architecture.md` is the result.
