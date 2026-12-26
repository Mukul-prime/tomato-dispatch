// Cover duplicate submissions, participant access and the cutoff for cancellation.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  DB: ":memory:",
  PORT: "0",
  ENABLE_EVAL: "true",
  WEBHOOK_SECRET: randomUUID(),
});
const { server } = await import("./server.mjs");
const { one } = await import("./store.mjs");
test.after(() => server.close());

async function api(path, user, body, expected = 200, headers = {}) {
  const response = await fetch(
    "http://127.0.0.1:" + server.address().port + "/api/" + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(user && { Authorization: "Bearer " + user.token }),
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(response.status, expected, path);
  const result = await response.json();
  if (!response.ok) assert.equal(result.error.code, expected);
  return result;
}

const {
  customers: [owner, stranger],
  restaurants: [kitchen, otherKitchen],
  riders: [rider],
} = await api("eval/actors", null, {
  customers: 2,
  restaurants: 2,
  riders: 1,
  near: { lat: 28, lng: 77 },
});

function place(key = randomUUID(), user = owner, total = 349, expected = 200) {
  return api("orders", user, { restaurant_id: kitchen.id, total }, expected, {
    "Idempotency-Key": key,
  });
}

function transition(id, user, status, expected) {
  return api("orders/" + id + "/status", user, { status }, expected);
}

async function acceptedOrder() {
  const { id } = await place();
  const { event, signature } = await api("demo/payment", owner, {
    order_id: id,
  });
  await api("payments/webhook", null, event, 200, { "X-Signature": signature });
  await transition(id, kitchen, "ACCEPTED");
  return id;
}

test("parallel retries create one order per customer and reject changed totals", async () => {
  const key = randomUUID();
  const results = await Promise.all(
    Array.from({ length: 12 }, () => place(key)),
  );
  const { id } = results[0];
  assert.ok(id);
  assert.ok(results.every((order) => order.id === id));
  await place(key, owner, 350, 409);
  assert.notEqual((await place(key, stranger)).id, id);
  assert.equal(one("SELECT count(*) AS n FROM orders WHERE ikey=?", key).n, 2);
});

test("only participants can read an order and roles limit actions", async () => {
  const { id } = await place();
  const path = "orders/" + id;
  for (const user of [stranger, otherKitchen, rider]) {
    await api(path, user, undefined, 403);
    await transition(id, user, "CANCELLED", 403);
  }
  await api(path + "/track", stranger, undefined, 403);
  await api(
    "support/ask",
    stranger,
    { order_id: id, question: "Where is my order?" },
    403,
  );
  await transition(id, owner, "ACCEPTED", 403);
  assert.equal((await api(path, kitchen)).status, "PLACED");
});

test("cancellation is terminal before dispatch and blocked once ready", async () => {
  const key = randomUUID();
  const { id } = await place(key);
  await transition(id, owner, "CANCELLED");
  assert.equal((await place(key)).status, "CANCELLED");
  await transition(id, kitchen, "ACCEPTED", 409);

  const cancelled = await acceptedOrder();
  await transition(cancelled, kitchen, "CANCELLED");
  await transition(cancelled, kitchen, "READY", 409);
  assert.equal(
    one("SELECT * FROM queue WHERE order_id=?", cancelled),
    undefined,
  );

  const ready = await acceptedOrder();
  await transition(ready, kitchen, "READY");
  for (const user of [owner, kitchen]) {
    await transition(ready, user, "CANCELLED", 409);
  }
  assert.equal((await api("orders/" + ready, owner)).status, "READY");
});
