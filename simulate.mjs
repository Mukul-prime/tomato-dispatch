// Exercise the delivery lifecycle with competing attempts to accept the same offer.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
const n = Number(process.argv[2] || 200);
const start = Date.now();
const remote = process.env.LOAD_URL;
const secret = remote ? process.env.WEBHOOK_SECRET : "test";
assert(secret, "Set WEBHOOK_SECRET for a dedicated evaluation instance");
if (!remote)
  Object.assign(process.env, {
    PORT: "0",
    DB: ":memory:",
    ENABLE_EVAL: "true",
    WEBHOOK_SECRET: "test",
  });
const server = remote ? null : (await import("./server.mjs")).server;
const root = (remote || "http://127.0.0.1:" + server.address().port) + "/api/";
const durations = [];
let pairs = 0;
let peak = 0;
const pending = [];
let active = 0;
async function api(...args) {
  if (active >= (remote ? 48 : 24)) await new Promise((resolve) => pending.push(resolve));
  else active++;
  try {
    return await request(...args);
  } finally {
    if (pending.length) pending.shift()();
    else active--;
  }
}
async function request(path, user, b, headers = {}, expected = 200) {
  const begin = performance.now();
  const res = await fetch(root + path, {
    method: b ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + user?.token,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(b),
  });
  const data = await res.json();
  durations.push(performance.now() - begin);
  if (expected === 0) return res.status;
  assert.equal(
    res.status,
    expected,
    path + " " + JSON.stringify(data).slice(0, 120),
  );
  return data;
}
const near = { lat: Number(process.env.LOAD_LAT || 28.61), lng: 77.21 };
const {
  riders,
  restaurants: [r],
  customers: [c],
} = await api("eval/actors", null, {
  riders: 100,
  restaurants: 1,
  customers: 1,
  near,
  rider_capacity: 2,
});
const move = () =>
  Promise.all(
    riders.map((a) =>
      api("riders/" + a.id + "/location", a, {
        ...near,
        lat: near.lat + Math.random() * 0.01,
      }),
    ),
  );
await move();
let moving = Promise.resolve();
const timer = setInterval(() => {
  moving = moving.then(move);
}, 5000);
const jobs = Array.from({ length: n }, (_, i) => i);
const status = (id, user, status, expected) =>
  api("orders/" + id + "/status", user, { status }, {}, expected);
async function create(i) {
  const args = [
    "orders",
    c,
    {
      restaurant_id: r.id,
      total: 100,
      delivery_location: { ...near, lng: 77.25 },
    },
    { "Idempotency-Key": String(i) },
  ];
  const { id } = await api(...args);
  if (!i) {
    assert.equal((await api(...args)).id, id);
    await status(id, r, "ACCEPTED", 409);
    await api("orders/" + id, riders[0], undefined, {}, 403);
  }
  const b = {
    id,
    type: "payment.succeeded",
    data: { order_id: id, amount: 100 },
  };
  const t = Math.floor(Date.now() / 1000);
  const h = {
    "X-Signature":
      "t=" +
      t +
      ",v1=" +
      createHmac("sha256", secret)
        .update(t + "." + JSON.stringify(b))
        .digest("hex"),
  };
  if (!i) await api("payments/webhook", null, b, {}, 401);
  await api("payments/webhook", null, b, h);
  if (!i) await api("payments/webhook", null, b, h, 409);
  await status(id, r, "ACCEPTED");
  await status(id, r, "READY");
}
const producing = (async () => {
  for (let i = 0; i < n; i += 60)
    await Promise.all(jobs.slice(i, i + 60).map(create));
})();
const assigned = new Set(),
  loads = new Map();
const deadline = Date.now() + 120000;
while (assigned.size < n) {
  assert(Date.now() < deadline, "Dispatch stalled at " + assigned.size);
  await wait(300);
  await Promise.all(
    riders.map(async (a) => {
      const path = "riders/" + a.id + "/offers";
      const { offers } = await api(path, a);
      await Promise.all(
        offers.map(async (f) => {
          const accept = () =>
            api(path + "/" + f.offer_id + "/accept", a, {}, {}, 0);
          assert.deepEqual(
            (await Promise.all([accept(), accept()])).sort(),
            [200, 409],
          );
          const id = f.order_id;
          assert(!assigned.has(id));
          assigned.add(id);
          loads.set(a.id, (loads.get(a.id) || 0) + 1);
          assert(loads.get(a.id) <= 2);
          peak = Math.max(peak, loads.get(a.id));
          if (loads.get(a.id) === 2) {
            const plan = await api("riders/" + a.id + "/route", a);
            if (plan.routes.some((route) => route.order_ids.length === 2))
              pairs++;
          }
          if (assigned.size === 1) {
            const stream = await fetch(root + "orders/" + id + "/track", {
              headers: { Authorization: "Bearer " + c.token },
              signal: AbortSignal.timeout(25000),
            });
            const reader = stream.body.getReader();
            const event = async () =>
              JSON.parse(
                new TextDecoder().decode((await reader.read()).value).slice(6),
              );
            assert.equal((await event()).rider_id, a.id);
            await api("riders/" + a.id + "/location", a, near);
            assert((await event()).location.online);
            await reader.cancel();
          }
          await status(id, a, "PICKED_UP");
          await status(id, a, "DELIVERED");
          loads.set(a.id, loads.get(a.id) - 1);
        }),
      );
    }),
  );
}
await producing;
clearInterval(timer);
await moving;
server?.close();
durations.sort((a, b) => a - b);
console.log({
  elapsedMs: Date.now() - start,
  requests: durations.length,
  p95Ms: Math.round(durations[Math.floor(durations.length * 0.95)]),
  peak,
  pairs,
});
console.log("Delivered", assigned.size, "orders with duplicate accept races");
