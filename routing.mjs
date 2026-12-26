// Group nearby deliveries and choose the closest drop first for the rider.
import { actor, all, km } from "./store.mjs";

// A pair shares a pickup. Compare both drop sequences from that stop.
export function riderRoute(rider) {
  const remaining = all(
    "SELECT * FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP') ORDER BY updated,id",
    rider.id,
  );
  const routes = [];
  while (remaining.length) {
    const first = remaining.shift();
    const pickup = actor(first.restaurant_id);
    const start = first.status === "READY" ? pickup : rider;
    const pair = remaining.findIndex(
      (o) =>
        o.restaurant_id === first.restaurant_id &&
        o.status === first.status &&
        km(first, o) <= 1.5,
    );
    const drops = [first];
    if (pair >= 0) drops.push(...remaining.splice(pair, 1));
    drops.sort((a, b) => km(start, a) - km(start, b));
    const order_ids = drops.map((o) => o.id);
    const stops = drops.map((o) => ({
      type: "drop",
      order_id: o.id,
      lat: o.lat,
      lng: o.lng,
    }));
    if (first.status === "READY")
      stops.unshift({
        type: "pickup",
        order_ids,
        lat: pickup.lat,
        lng: pickup.lng,
      });
    let distance = 0,
      prev = rider;
    for (const stop of stops) {
      distance += km(prev, stop);
      stop.eta_minutes = Math.ceil(distance * 3);
      prev = stop;
    }
    routes.push({ order_ids, stops, distance_km: Number(distance.toFixed(3)) });
  }
  return { routes };
}
