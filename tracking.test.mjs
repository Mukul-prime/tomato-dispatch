// Cover interrupted streams, expired credentials and cancellation during retry delays.
import test from "node:test";
import assert from "node:assert/strict";
import { trackOrder } from "./public/tracking.mjs";

test("reconnects with auth and replaces a truncated event with the latest snapshot", async () => {
  const controller = new AbortController();
  const delays = [],
    updates = [],
    notices = [];
  let calls = 0;
  await trackOrder(
    "/track",
    "demo",
    controller.signal,
    (order) => {
      updates.push(order.status);
      if (order.status === "DELIVERED") controller.abort();
    },
    (text) => notices.push(text),
    {
      wait: async (ms) => delays.push(ms),
      async connect(url, options) {
        assert.equal(options.headers.Authorization, "Bearer demo");
        assert.equal(options.signal, controller.signal);
        switch (++calls) {
          case 1:
            throw new TypeError("offline");
          case 2:
            return new Response(null, { status: 503 });
          case 3:
            return new Response('data: {"status":"READY"}\n\ndata: {"sta');
          case 4:
            return new Response(
              ': alive\r\n\r\ndata: {"status":"DELIVERED"}\r\n\r\n',
            );
          default:
            assert.fail("unexpected reconnect");
        }
      },
    },
  );
  assert.deepEqual(updates, ["READY", "DELIVERED"]);
  assert.deepEqual(delays, [1000, 2000, 1000]);
  assert.equal(notices.at(-1), "");
});

test("expired credentials stop retries and prompt a session reset", async () => {
  let notice;
  await trackOrder(
    "/track",
    "expired",
    new AbortController().signal,
    assert.fail,
    (text) => {
      notice = text;
    },
    {
      connect: async () => new Response(null, { status: 401 }),
      wait: assert.fail,
    },
  );
  assert.match(notice, /Reset/);
});

test("aborting during backoff cancels the next connection", async () => {
  const controller = new AbortController();
  let attempts = 0;
  await trackOrder(
    "/track",
    "demo",
    controller.signal,
    assert.fail,
    () => queueMicrotask(() => controller.abort()),
    {
      connect: async () => {
        attempts++;
        return new Response("");
      },
    },
  );
  assert.equal(attempts, 1);
});
