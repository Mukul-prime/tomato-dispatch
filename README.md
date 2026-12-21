# Tomato delivery API

Node 24.19+, Express 5, Zod, JWT and SQLite with R-tree. One process runs HTTP, SSE and a timer-driven durable queue consumer.

## PowerShell quick start

```powershell
npm ci
$env:ENABLE_EVAL="true"
$env:WEBHOOK_SECRET="whsec_aiopen_r2_test"
$env:JWT_SECRET=node -p "require('crypto').randomBytes(48).toString('hex')"
npm start
```

Visit http://localhost:3000/docs or /openapi.json. Without JWT_SECRET a random signing key lasts one process. Missing WEBHOOK_SECRET disables payment acceptance.

## Evaluation flow

1. POST /api/eval/actors with `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":28.61,"lng":77.21},"rider_capacity":2}`. Riders start online. Send Authorization: Bearer TOKEN for subsequent actor calls. Tokens last 24 hours.
2. Customer POST /api/orders with Idempotency-Key and `{"restaurant_id":3,"total":450,"delivery_location":{"lat":28.62,"lng":77.23}}`. Use the returned restaurant ID. Delivery defaults to customer coordinates. The mock trusts the supplied total. Repeat the same raw body and key for the same order.
3. POST /api/payments/webhook with `{"id":"evt1","type":"payment.succeeded","data":{"order_id":"UUID","amount":450}}`. X-Signature is t=SECONDS,v1=HEX where HEX is HMAC-SHA256 over seconds, a dot and the exact JSON bytes. Five minute tolerance. Duplicate payment returns 409. Payment unlocks restaurant acceptance.
4. Restaurant POST /api/orders/UUID/status with `{"status":"ACCEPTED"}` then READY. Customer or restaurant may send CANCELLED before READY.
5. Rider POST /api/riders/ID/location every five seconds with lat and lng. Poll GET /api/riders/ID/offers and POST /api/riders/ID/offers/OFFER_ID/accept with {}. Assigned rider sends PICKED_UP then DELIVERED through status.
6. GET /api/orders/UUID or stream with `curl.exe -N -H "Authorization: Bearer TOKEN" http://localhost:3000/api/orders/UUID/track`. SSE sends JSON snapshots on change sampled once per second. ETA assumes 20 km/h straight-line travel via pickup plus stage allowance. Offline locations are last known.
7. Customer POST /api/support/ask with `{"order_id":"UUID","question":"why is it late?"}`. Local nearest-example intent classifier invokes scoped order and classification functions. Templates report observed stages, never infer traffic or other unobserved causes. No hosted LLM. Support limit is 60 requests per IP per fixed minute. Admin GET /api/ops/delays lists up to 500 oldest updated active orders. For local admin use `node -p "require('jsonwebtoken').sign({role:'admin',id:0},process.env.JWT_SECRET,{expiresIn:'1h'})"` in the configured shell.

## Dispatch walkthrough

READY and queue insertion commit together. Every 150 ms the worker claims up to 50 due rows under BEGIN IMMEDIATE. R-tree bounding box then Haversine distance selects the closest online rider within 5 km. Pings overwrite one point and timestamp per rider. Queries exclude points aged 60 seconds or more. Active jobs and unexpired offers both consume slots. Expiry makes the queue row due again and skips the previous rider for 30 seconds. Late acceptance returns 409 even before reassignment. Acceptance rechecks capacity and expiry under the write lock, conditionally updates a READY order with null rider and removes offers and queue entry atomically. Delivery frees capacity. Two independent deliveries may share a rider. No route optimization.

## Tests and deployment

Run npm test for a short integration run, npm run simulate for 200 orders or node simulate.mjs 300. These launch an isolated in-memory HTTP server with 100 riders, five-second movement, 24 concurrent client requests, duplicate accepts, payment replay, authorization, tracking and capacity assertions. This is a functional test, not a production disk benchmark.

Build with docker build -t tomato . and deploy one container with a writable persistent volume mounted at /data (uid 1000), PORT from host, and the three environment variables above. Keep JWT_SECRET stable. Enable HTTPS and disable proxy buffering for SSE. Use the published test secret and actor endpoint only on an isolated evaluation deployment. For real traffic disable eval, rotate secrets and integrate trusted pricing and identity provisioning. SQLite serializes writes and SSE polls per connection. Benchmark on target hardware before scaling. Multiple replicas require a shared transactional store and event distribution.
