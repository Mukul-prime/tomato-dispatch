// Match ready orders to available riders and replace offers that time out.
import { randomUUID } from "node:crypto";
import { actor, all, km, run, OFFLINE_MS } from "./store.mjs";

const RADIUS_KM = 5;
const OFFER_MS = 30_000;
const RETRY_MS = 1_000;

function nearestRider(orderId, pickup, now, surge) {
  // The index filters a box. Check the actual distance before making an offer.
  const latitudeSpan = RADIUS_KM / 110;
  const longitudeSpan = latitudeSpan / Math.cos((pickup.lat * Math.PI) / 180);

  // A pending offer reserves a slot until the rider accepts or it expires.
  const candidates = all(
    `SELECT a.*, a.capacity - (
         SELECT count(*) FROM orders
         WHERE rider_id = a.id AND status IN ('READY', 'PICKED_UP')
       ) - (
         SELECT count(*) FROM offers WHERE rider_id = a.id AND expires > ?
       ) AS slots
     FROM geo g JOIN actors a ON a.id = g.id
     WHERE g.n >= ? AND g.s <= ? AND g.e >= ? AND g.w <= ?
       AND a.seen > ?
       AND NOT EXISTS (
         SELECT 1 FROM offers
         WHERE order_id = ? AND rider_id = a.id AND expires > ?
       )
       AND slots > 0`,
    now,
    pickup.lat - latitudeSpan,
    pickup.lat + latitudeSpan,
    pickup.lng - longitudeSpan,
    pickup.lng + longitudeSpan,
    now - OFFLINE_MS,
    orderId,
    now - OFFER_MS, // Give the next rider a turn after a timeout.
  );

  let nearest = null;
  let shortest = RADIUS_KM;
  for (const rider of candidates) {
    const distance = km(rider, pickup);
    if (distance > shortest) continue;
    // During bursts spread tied pickups across riders with spare capacity.
    if (
      surge &&
      nearest &&
      distance === shortest &&
      rider.slots <= nearest.slots
    )
      continue;
    nearest = rider;
    shortest = distance;
  }
  return nearest;
}

// The worker runs this batch in one write transaction.
export function dispatch() {
  const now = Date.now();
  const jobs = all(
    `SELECT q.order_id, o.updated, o.restaurant_id FROM queue q
     JOIN orders o ON o.id=q.order_id
     WHERE q.due <= ? ORDER BY q.due LIMIT 100`,
    now,
  );

  const surge = jobs.length > 50;
  if (surge) jobs.sort((a, b) => a.updated - b.updated);
  for (const { order_id: orderId, restaurant_id } of jobs) {
    const pickup = actor(restaurant_id);
    const rider = nearestRider(orderId, pickup, now, surge);
    const due = now + (rider ? OFFER_MS : surge ? RETRY_MS / 2 : RETRY_MS);

    if (rider) {
      run(
        "INSERT INTO offers (offer_id, order_id, rider_id, expires) VALUES (?, ?, ?, ?)",
        randomUUID(),
        orderId,
        rider.id,
        due,
      );
    }
    run("UPDATE queue SET due = ? WHERE order_id = ?", due, orderId);
  }
}
