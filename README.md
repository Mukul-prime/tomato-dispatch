# Tomato delivery API
<!-- Keep the live demo links in sync with the endpoints in the availability workflow. -->

[Live demo](https://tomato-dispatch.onrender.com/) · [Swagger](https://tomato-dispatch.onrender.com/docs/) · [Health](https://tomato-dispatch.onrender.com/health)

Node 24.19+, Express 5, Zod, JWT and SQLite with R-tree. One process runs HTTP, SSE and a timer-driven durable queue consumer.

See the [walkthrough, batching rules and benchmark](WALKTHROUGH.md). Run npm run demo for the responsive UI or npm run benchmark for a 300-order disk test.

## PowerShell quick start

```powershell
npm ci
$env:ENABLE_EVAL="true"
$env:WEBHOOK_SECRET=node -p "require('crypto').randomBytes(48).toString('hex')"
$env:JWT_SECRET=node -p "require('crypto').randomBytes(48).toString('hex')"
npm start
```

Visit http://localhost:3000/docs or /openapi.json. Without JWT_SECRET a random signing key lasts one process. Missing WEBHOOK_SECRET disables payment acceptance.

For local file configuration copy [.env.example](.env.example) to .env, fill the two secrets with independent random values and run `node --env-file=.env server.mjs`. For external evaluation set WEBHOOK_SECRET on the host to the exact test value in the challenge brief. The demo generates a local key if unset.

## Test logins

The [live demo](https://tomato-dispatch.onrender.com/) creates temporary accounts automatically. No password or existing browser session is required. In Swagger call the actor endpoint below, select **Authorize** and paste only the token from customers[0], restaurants[0] or riders[0]. Switch tokens for each role. Admin access requires the server signing key and is excluded from public test accounts.

## Implementation status

| Feature | Status and boundary |
|---|---|
| Roles, order transitions, payment | Implemented with JWT and signed mock events. No real payment processing. |
| Dispatch and location | Worker, R-tree lookup, timeouts, capacity checks and surge priority implemented. |
| Tracking and UI | SSE snapshots, estimated travel time and simulated GPS on an illustrated route. |
| Support and operations | Local classifier calls getOrder and classify. Support has an IP rate limit. |
| Batching | Rider route endpoint combines compatible accepted orders. |
| Deployment | Single free Render instance. Storage is temporary and cold starts are possible. |

## AI usage log

OpenAI Codex assisted with implementation, tests, deployment and documentation. See the [detailed AI usage log](AI_USAGE.md), [architecture diagram and data model](ARCHITECTURE.md) and [walkthrough](WALKTHROUGH.md).

## Evaluation flow

1. POST /api/eval/actors with `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":28.61,"lng":77.21},"rider_capacity":2}`. Riders start online. Send Authorization: Bearer TOKEN for subsequent actor calls. Tokens last 24 hours.
2. Customer POST /api/orders with Idempotency-Key and `{"restaurant_id":3,"total":450,"delivery_location":{"lat":28.62,"lng":77.23}}`. Use the returned restaurant ID. Delivery defaults to customer coordinates. The mock trusts the supplied total. Repeat the same raw body and key for the same order.
3. POST /api/payments/webhook with `{"id":"evt1","type":"payment.succeeded","data":{"order_id":"UUID","amount":450}}`. X-Signature is t=SECONDS,v1=HEX where HEX is HMAC-SHA256 over seconds, a dot and the exact JSON bytes. Five minute tolerance. Duplicate payment returns 409. Payment unlocks restaurant acceptance.
4. Restaurant POST /api/orders/UUID/status with `{"status":"ACCEPTED"}` then READY. Customer or restaurant may send CANCELLED before READY.
5. Rider POST /api/riders/ID/location every five seconds with lat and lng. Poll GET /api/riders/ID/offers and POST /api/riders/ID/offers/OFFER_ID/accept with {}. Assigned rider sends PICKED_UP then DELIVERED through status.
6. GET /api/orders/UUID or stream with `curl.exe -N -H "Authorization: Bearer TOKEN" http://localhost:3000/api/orders/UUID/track`. SSE sends JSON snapshots on change sampled once per second. ETA assumes 20 km/h straight-line travel via pickup plus stage allowance. Offline locations are last known.
7. Customer POST /api/support/ask with `{"order_id":"UUID","question":"why is it late?"}`. Local nearest-example intent classifier invokes scoped order and classification functions. Templates report observed stages, never infer traffic or other unobserved causes. No hosted LLM. Support limit is 60 requests per IP per fixed minute. Admin GET /api/ops/delays lists up to 500 oldest updated active orders. For local admin use `node -p "require('jsonwebtoken').sign({role:'admin',id:0},process.env.JWT_SECRET,{expiresIn:'1h'})"` in the configured shell.

## What happens when food is ready?

The restaurant request writes READY and a queue entry in the same transaction. If the process stops after that commit, the worker can still pick up the order on restart.

Every 150 ms, [the worker](dispatch.mjs) checks up to 100 due orders. It looks around the restaurant, filters out stale pings and full riders, then measures the distance to each candidate within 5 km. [The location store](store.mjs) keeps one point per rider. Each ping replaces that point.

### What if two orders need the same rider?

Suppose a rider has one slot left. The first offer reserves that slot for 30 seconds. The next dispatch sees the reservation and skips the rider. SQLite serializes writers with BEGIN IMMEDIATE. The accept handler also checks capacity and only updates an unassigned READY order.

### What if acceptance arrives at second 30?

The API returns 409. It checks the expiry itself, even if the worker hasn't issued the next offer yet. The previous rider sits out the next 30 seconds. If nobody is available, the worker retries every second, or every 500 ms when more than 50 jobs are due.

### What does the ETA include?

Before pickup, the trip runs from rider to restaurant to customer. After pickup, only the last leg counts. The estimate uses straight-line distance at 20 km/h plus preparation or pickup time. It doesn't account for traffic or a second delivery.

## Tests and deployment

Run npm test for the offline and timeout test followed by a short integration run, npm run simulate for 200 orders or node simulate.mjs 300. These launch an isolated in-memory HTTP server with 100 riders, five-second movement, 24 concurrent client requests, duplicate accepts, payment replay, authorization, tracking and capacity assertions. This is a functional test, not a production disk benchmark.

Build with docker build -t tomato . and deploy one container with a writable persistent volume mounted at /data (uid 1000), PORT from host, and the three environment variables above. Keep JWT_SECRET stable. Enable HTTPS and disable proxy buffering for SSE. Use the published test secret and actor endpoint only on an isolated evaluation deployment. For real traffic disable eval, rotate secrets and integrate trusted pricing and identity provisioning. SQLite serializes writes and SSE polls per connection. Benchmark on target hardware before scaling. Multiple replicas require a shared transactional store and event distribution.

## Browser demo

Run `npm run demo` and open http://localhost:3100. This starts an evaluation server with a separate demo.db and the test webhook secret. Keep it on a trusted development machine. The browser stores demo tokens locally. Reset the session after a server restart if the signing key changed.

Use the primary button for each role in sequence. The map is schematic. Simulated rider coordinates advance over a minute after pickup. Status and ETA come from the tracking stream. Run one demo at a time on a fresh database because dispatch considers every online rider. Multiple sessions can receive each other's offers. The payment helper is restricted to evaluation mode and signs a mock payment for the customer's own order.


## Temporary evaluation hosting

[Deploy the Render blueprint](https://dashboard.render.com/blueprint/new?repo=https://github.com/Mukul-prime/tomato-dispatch). This free configuration uses temporary local storage and can lose orders on restart or redeploy. Use a persistent volume for a durable deployment. Keep the evaluation service isolated from production. Verify /health and /docs/ before running the [external load test](WALKTHROUGH.md).
The [availability workflow](.github/workflows/availability.yml) checks health, Swagger and key API paths daily through 31 January 2027 IST. Review failures in GitHub Actions. The check cannot guarantee continuous uptime.
