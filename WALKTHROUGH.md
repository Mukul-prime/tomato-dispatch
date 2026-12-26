# Tomato walkthrough
<!-- Review the demo steps when changing authentication or the order lifecycle. -->

## Five-minute demo

1. Start `npm run demo`, open http://localhost:3100 and keep /docs in a second tab. Use a fresh demo session if the server signing key changed.
2. Place one pizza order. Show PLACED and ask support where the order is. The pending payment is visible. Simulate payment and let the restaurant accept the order.
3. Mark the order ready. The HTTP handler commits a queue entry. Leave the first offer unanswered to demonstrate expiry. With one demo rider, expect a cooldown before another offer. Use the two-rider test below for immediate reassignment.
4. Accept the offer and pick up the order. Watch the marker move for 15 seconds. GPS is simulated every five seconds. The UI gets location and ETA from the authenticated SSE stream. Ask why it is late. Support shows the recorded stage and elapsed time. It cannot confirm traffic or a kitchen problem.
5. Complete delivery. Run `npm test` for the timeout, route, support and API cases. Run `npm run benchmark` for a separate client and disk-backed server.

## Questions to expect

**Ek order do riders ko kaise nahi milta?**

SQLite mein BEGIN IMMEDIATE se ek waqt mein ek writer hi transaction kar sakta hai. Accept ke waqt rider, expiry, online status aur capacity dobara check hote hain. UPDATE tabhi chalta hai jab order READY hai aur rider_id abhi null hai. Usi transaction mein queue aur offers clear hote hain. Doosri request ko 409 milta hai.

**30 seconds baad kya hota hai?**

Accept handler expiry khud check karta hai. Worker late bhi ho to expired offer accept nahi hoga. Agle 30 seconds tak purana rider us order ke liye skip hota hai. Koi aur rider online nahi hai to order queue mein rehta hai.

**Location writes kaise scale hongi?**

100 riders at five-second intervals average 20 writes per second. A ping replaces one actor location and one R-tree entry. An indexed bounding box narrows the candidates before Haversine distance checks. At 60 seconds without a ping, a rider drops out of new searches. Existing assignments require operational follow-up. SQLite has one writer and SSE reads per subscriber every second. Measure lock time and stream counts before moving to a shared spatial database and pub/sub.

**How do batches work?**

GET /api/riders/{id}/route returns active routes for the authenticated rider. Two orders with the same restaurant and stage and drops within 1.5 km share a route. READY orders share one pickup. The closer drop comes first. After pickup the comparison starts at the rider. A single order remains deliverable on its own. Route planning happens after individual acceptance. Customer ETAs still use the direct path.

**What happens during a surge?**

More than 50 due jobs in a worker tick halves the no-rider retry interval from one second to 500 ms. The worker caps each transaction at 100 jobs. Within the due batch, orders that have waited longest since READY get first access to available slots. Distance stays primary. On a tie, the rider with more unreserved slots wins. There is no dynamic pricing.

**How is support grounded?**

A local nearest-example classifier chooses the tracking or delay response. getOrder enforces ownership before classify reads the snapshot. Stage review thresholds are 5, 20, 5 and 30 minutes for PLACED, ACCEPTED, READY and PICKED_UP. The clock resets on payment, assignment and state changes. These are operational heuristics. They do not establish a missed customer promise.

## Local measurement

On 21 December 2026 a loopback run delivered 300 orders with 100 riders in 8.157 seconds. It recorded 2,934 JSON requests, p95 of 82 ms and peak observed rider load 2. One route observation contained a pair. The client limits concurrency to 24, sends two accepts per offer, asserts one 200 and one 409, and completes deliveries immediately. The latency sample excludes client queuing and SSE. This burst does not measure production traffic or a sustained day.

## Deployment verification

Use a dedicated evaluation service with one Node 24 container, persistent storage writable by uid 1000 at /data, health check /health and proxy buffering off. Configure JWT_SECRET privately, ENABLE_EVAL=true and WEBHOOK_SECRET set to the challenge test value. Never use real payments or customer information on this instance.

Check /health, /docs/ and the demo over HTTPS. On an idle test service with no other active riders, run the following from PowerShell. It creates 300 real test records on the selected evaluation service.

```powershell
$env:LOAD_URL="https://YOUR-EVALUATION-HOST"
$env:WEBHOOK_SECRET="<test value from challenge brief>"
node simulate.mjs 300
Remove-Item Env:LOAD_URL
```

Record the actual host, commit and output separately. Restart the service and confirm the last order remains accessible using its original customer token. Keep JWT_SECRET stable across deployments.

## Public evaluation run

On 21 December 2026 the Render service at https://tomato-dispatch.onrender.com (server bc60d95) delivered 300 orders with 100 moving riders in 33.098 seconds. Peak observed load was 2, 37 route responses contained paired drops, and p95 for 3,846 JSON requests was 585 ms. Each offer race returned one success and one conflict. This measures a single burst with immediate simulated deliveries.

The first attempt waited for all orders before polling and saw two conflicts on one offer. The revised remote client polls while producing orders and uses up to 48 requests in flight. The rerun used LOAD_LAT=28.45 to separate it from the previous run. The server and expiry rules were unchanged.
