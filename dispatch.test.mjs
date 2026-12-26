// Check rider selection after a timeout and order priority during a surge.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DB = ":memory:";
const { atomic, one, run, ping } = await import("./store.mjs");
const { dispatch } = await import("./dispatch.mjs");

test("a timed-out offer goes to the next closest online rider", (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  run(
    "INSERT INTO actors(id, role, lat, lng) VALUES (1, 'restaurant', 28, 77)",
  );
  for (const id of [2, 3, 4]) {
    run("INSERT INTO actors(id, role, capacity) VALUES (?, 'rider', 1)", id);
    ping(id, { lat: 28 + id / 1000, lng: 77 });
  }
  // The closest rider stopped sending pings exactly one minute ago.
  run("UPDATE actors SET seen = ? WHERE id = 2", now - 60_000);
  run(
    "INSERT INTO orders(id, restaurant_id, status) VALUES ('lunch', 1, 'READY')",
  );
  run("INSERT INTO queue VALUES ('lunch', ?)", now);

  atomic(dispatch);
  const first = one("SELECT * FROM offers");
  assert.equal(first.rider_id, 3);
  assert.equal(first.expires, now + 30_000);

  Date.now.mock.mockImplementation(() => first.expires);
  atomic(dispatch);
  const next = one("SELECT * FROM offers WHERE expires > ?", Date.now());
  assert.equal(next.rider_id, 4);
});

test("surge prioritizes older ready orders and balances tied riders", () => {
  run("INSERT INTO actors(id,role,lat,lng) VALUES(100,'restaurant',19,73)");
  for (const id of [101, 102]) {
    run("INSERT INTO actors(id,role,capacity) VALUES(?,'rider',2)", id);
    ping(id, { lat: 19, lng: 73 });
  }
  for (let i = 0; i < 51; i++) {
    run(
      "INSERT INTO orders(id,restaurant_id,status,updated) VALUES(?,100,'READY',?)",
      "rush" + i,
      500 - i,
    );
    run("INSERT INTO queue VALUES(?,?)", "rush" + i, i);
  }
  atomic(dispatch);
  assert.equal(
    one("SELECT count(*) n FROM offers WHERE order_id LIKE 'rush%'").n,
    4,
  );
  assert.equal(
    one(
      "SELECT count(distinct rider_id) n FROM offers WHERE order_id IN ('rush50','rush49')",
    ).n,
    2,
  );
  assert.equal(
    one("SELECT count(*) n FROM offers WHERE order_id='rush0'").n,
    0,
  );
});
