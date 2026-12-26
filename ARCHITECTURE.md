# Tomato dispatch architecture
<!-- Update this overview when changes move responsibilities between modules. -->

A single Node.js process serves the demo, HTTP API and tracking stream. The dispatch loop runs every 150 ms independently of the request that marks food ready.

```mermaid
flowchart LR
  C[Customer] --> API[Express and JWT]
  R[Restaurant] --> API
  D[Rider] --> API
  P[Mock provider] --> H[Raw body HMAC verification]
  API --> DB[(SQLite WAL)]
  H --> DB
  API --> G[R-tree location index]
  API --> Q[SQLite queue]
  Q --> W[Dispatch worker]
  G --> W
  W --> O[Offers]
  O --> API
  DB --> S[Authenticated SSE]
  S --> C
  API --> A[Support tools]
  A --> DB
```

The queue, index and offers live in the same database file. Each write handler is synchronous inside a BEGIN IMMEDIATE transaction. There is no network call inside that transaction.

## Data model

| Table | Key and purpose | Relationships |
|---|---|---|
| actors | Integer id, role, capacity, coordinates and last seen time | A restaurant is the pickup point. A rider owns a location. |
| geo | R-tree keyed by rider id | One current bounding point per rider |
| orders | UUID, status, total, paid flag, destination, timestamps and request hash | Customer, restaurant and optional rider reference actors. Customer plus idempotency key is unique. |
| payments | Provider event id, primary key | Deduplicates events. Payment state lives on the order. No financial ledger. |
| queue | Order id, primary key, indexed due time | One scheduled dispatch per ready unassigned order |
| offers | Offer UUID, order id, rider id and expiry | Indexes support rider polling and per-order cooldown. |

The application checks role and ownership relationships. SQLite does not enforce foreign keys here. Payment unlocks restaurant acceptance. Customer or restaurant cancellation is allowed at PLACED and ACCEPTED. A rider can pick up an assigned READY order and then deliver it.

## Race and recovery cases

- Concurrent creation with the same customer key returns the existing order if the raw payload matches. A changed body gets 409.
- READY and enqueue commit together. An interrupted transaction rolls back. A surviving database file lets the next worker resume due jobs.
- The worker checks a 5 km box, then Haversine distance. It ignores riders silent for 60 seconds. Active orders and unexpired offers consume capacity. Over 50 due jobs triggers oldest-ready priority within the batch and spare-slot tie breaking.
- The accept handler rechecks ownership, expiry, freshness and capacity under the writer lock. Its conditional update requires READY and a null rider. Clearing the queue and offers in that transaction prevents a second claim. At 30 seconds even an unprocessed timeout returns 409.
- Paired routes are calculated on demand for two accepted orders at the same stage and restaurant with drops at most 1.5 km apart. Customer ETA uses the direct route.

## Trade-offs

SQLite and R-tree keep local setup small and allow atomic reservations. One writer limits throughput. SSE samples state once per second per connection, so intermediate pings can coalesce. At larger scale, move dispatch state to PostgreSQL/PostGIS with transactional reservations, then publish committed updates to stream gateways. Measure write contention, queue age and subscriber counts first.

Render's free instance has ephemeral storage. An idle start can be slow and replacing the instance can erase the database. Durable deployment requires persistent storage. The mock provider, trusted client totals and test actor factory belong only on an isolated demonstration service.

