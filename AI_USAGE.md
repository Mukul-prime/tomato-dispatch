# AI usage log
<!-- Record how AI suggestions were checked alongside the changes they informed. -->

## 21 December 2026

The project owner supplied the challenge brief, chose a responsive browser demo, authorized publication and requested testing. OpenAI Codex generated and edited substantial parts of the implementation, tests, documentation and deployment configuration.

| Task | Assistance and review evidence |
|---|---|
| API and dispatch | Codex wrote Express routes, JWT checks, payment verification, SQLite transactions, R-tree search and queue handling. Automated tests exercise competing accepts, expiry and capacity. |
| Support | Codex implemented a local word-set similarity classifier, scoped order lookup, stage rules and response templates. No external generative model receives customer data at runtime. |
| Demo | Codex created the responsive interface, schematic map and simulated rider pings. Browser runs exercised mock checkout through delivery. |
| Testing | Codex wrote and ran the simulator. The first remote run polled too late. The revised client polls during order creation. A subsequent network timeout required a rerun. |
| Release | Codex configured GitHub Actions and Render, checked deployment and prepared the README, architecture notes and walkthrough. |

The latest successful public burst against server revision 798dd2e completed 300 orders with 100 riders in 29.275 seconds. It measured 3,752 JSON requests, 534 ms p95 and a peak observed load of two. The 46 paired route observations count responses, not unique journeys. This was a synthetic test with immediate deliveries.

Automated checks do not establish that a contributor has personally reviewed every line. The submitter must independently review the code, competition rules and declaration.


## 22–26 December 2026

Codex added payment signature and replay tests on 22 December, order authorization and concurrent creation tests on 23 December, and browser tracking reconnection with regression tests on 24 December. On 26 December it checked expiry handling and added tests for nearby drop boundaries and competing offers for the last capacity slot. These changes use the same local support classifier described above.
