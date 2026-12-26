// Verify that invalid events leave payment state unchanged and retries pay only once.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";

const secret = randomUUID();
Object.assign(process.env, {
  DB: ":memory:",
  PORT: "0",
  WEBHOOK_SECRET: secret,
});
const { server } = await import("./server.mjs");
const { run, order, one } = await import("./store.mjs");
test.after(() => server.close());

function unpaidOrder() {
  const id = randomUUID();
  run("INSERT INTO orders(id,status,total,paid) VALUES(?,'PLACED',349,0)", id);
  return id;
}

function event(orderId, amount = 349, id = randomUUID()) {
  return { id, type: "payment.succeeded", data: { order_id: orderId, amount } };
}

async function send(payment, { offset = 0, key = secret, suffix = "" } = {}) {
  // Preserve whitespace to exercise verification against the original bytes.
  const body = JSON.stringify(payment, null, 2);
  const time = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", key)
    .update(time + "." + body)
    .digest("hex");
  const url =
    "http://127.0.0.1:" + server.address().port + "/api/payments/webhook";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature": "t=" + time + ",v1=" + signature,
    },
    body: body + suffix,
  });
  const result = await response.json();
  if (!response.ok) assert.equal(result.error.code, response.status);
  return response.status;
}

test("reject wrong key, altered bytes and timestamps outside five minutes", async () => {
  const id = unpaidOrder();
  const payment = event(id);
  for (const options of [
    { key: randomUUID() },
    { suffix: " " },
    { offset: -301 },
    { offset: 360 },
  ]) {
    assert.equal(await send(payment, options), 401);
    assert.equal(order(id).paid, 0);
    assert.equal(
      one("SELECT id FROM payments WHERE id=?", payment.id),
      undefined,
    );
  }
  assert.equal(await send(payment), 200);
  assert.equal(order(id).paid, 1);
  assert.equal(order(id).status, "PLACED");
});

test("signed amount mismatch leaves the order unpaid and event ID unused", async () => {
  const id = unpaidOrder();
  const payment = event(id, 348);
  assert.equal(await send(payment), 409);
  assert.equal(order(id).paid, 0);
  assert.equal(await send(event(id, 349, payment.id)), 200);
});

test("concurrent retries pay once and the event ID cannot pay a second order", async () => {
  const first = unpaidOrder();
  const second = unpaidOrder();
  const payment = event(first);
  const results = await Promise.all([send(payment), send(payment)]);
  assert.deepEqual(results.sort(), [200, 409]);
  assert.equal(await send(payment), 409);
  assert.equal(await send(event(first)), 409);
  assert.equal(await send(event(second, 349, payment.id)), 409);
  assert.equal(order(first).paid, 1);
  assert.equal(order(second).paid, 0);
});
