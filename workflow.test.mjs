// Check how routing, support and offer acceptance behave at workflow boundaries.
import test from "node:test";
import assert from "node:assert/strict";
import { delayMetrics, ask } from "./support.mjs";
process.env.DB = ":memory:";
process.env.PORT = "0";
process.env.ENABLE_EVAL = "true";
const { server } = await import("./server.mjs");
const { run, actor, atomic } = await import("./store.mjs");
const { riderRoute } = await import("./routing.mjs");
const { dispatch } = await import("./dispatch.mjs");
test.after(() => server.close());

test("group nearby drops and put the closest first", () => {
  run(
    "insert into actors(id,role,lat,lng) values(500,'restaurant',28,77),(501,'rider',28,77)",
  );
  for (const [id, lat] of [
    ["far", 28.01],
    ["close", 28.001],
    ["other", 28.1],
  ]) {
    run(
      "insert into orders(id,status,restaurant_id,rider_id,lat,lng) values(?,'READY',500,501,?,77)",
      id,
      lat,
    );
  }
  const { routes } = riderRoute(actor(501));
  assert.equal(routes.length, 2);
  assert.deepEqual(routes.find((r) => r.stops.length === 3).order_ids, [
    "close",
    "far",
  ]);
});
test("support uses scoped tools and checks the stage threshold", () => {
  const order = { status: "READY", updated: Date.now() - 300000 };
  const result = ask("why is my order late?", {
    getOrder: () => order,
    classify: () => "awaiting_rider",
  });
  assert.match(result.answer, /looking for a rider/);
  assert.equal(result.over_threshold, true);
  assert.equal(
    delayMetrics(order, order.updated + 299999).over_threshold,
    false,
  );
  assert.throws(
    () =>
      ask("where is my order?", {
        getOrder() {
          throw Error("Forbidden");
        },
      }),
    /Forbidden/,
  );
});
test("expired rider cannot claim the replacement offer", async () => {
  const url = "http://127.0.0.1:" + server.address().port + "/api/";
  const post = (path, body, token) =>
    fetch(url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    });
  const { riders, restaurants } = await (
    await post("eval/actors", {
      riders: 2,
      restaurants: 1,
      customers: 0,
      near: { lat: 28, lng: 77 },
    })
  ).json();
  const [old, next] = riders;
  run(
    "insert into orders(id,restaurant_id,status,paid,lat,lng) values('late',?,'READY',1,28,77)",
    restaurants[0].id,
  );
  run("insert into queue values('late',0)");
  run(
    "insert into offers values('expired','late',?,?)",
    old.id,
    Date.now() - 1,
  );
  atomic(dispatch);
  const claim = (a, id) =>
    post("riders/" + a.id + "/offers/" + id + "/accept", {}, a.token);
  const { offers } = await (
    await fetch(url + "riders/" + next.id + "/offers", {
      headers: { Authorization: "Bearer " + next.token },
    })
  ).json();
  assert.equal((await claim(old, "expired")).status, 409);
  assert.equal((await claim(next, offers[0].offer_id)).status, 200);
});

test("batching respects the 1.5 km boundary, pickup and delivery stage", () => {
  run(
    "INSERT INTO actors(id, role, lat, lng) VALUES (800, 'restaurant', 0, 0), (801, 'restaurant', 0, 0), (802, 'rider', 0, 0)",
  );
  run(
    "INSERT INTO orders(id, restaurant_id, rider_id, status, lat, lng) VALUES ('a',800,802,'READY',0,0), ('b',800,802,'READY',0,0)",
  );
  const routes = () => riderRoute(actor(802)).routes;
  for (const [meters, count] of [
    [1499, 1],
    [1501, 2],
  ]) {
    run(
      "UPDATE orders SET lat=? WHERE id='b'",
      (meters * 180) / (6371000 * Math.PI),
    );
    assert.equal(routes().length, count);
  }
  run("UPDATE orders SET lat=0, restaurant_id=801 WHERE id='b'");
  assert.equal(routes().length, 2);
  run("UPDATE orders SET restaurant_id=800, status='PICKED_UP' WHERE id='b'");
  assert.equal(routes().length, 2);
  run("UPDATE orders SET status='PICKED_UP' WHERE id='a'");
  assert.deepEqual(
    routes()[0].stops.map((stop) => stop.type),
    ["drop", "drop"],
  );
});

test("acceptance rechecks the last slot when two different offers race", async () => {
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  const response = await fetch(base + "eval/actors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      riders: 1,
      restaurants: 1,
      customers: 0,
      rider_capacity: 1,
      near: { lat: 19, lng: 72 },
    }),
  });
  const {
    riders: [driver],
    restaurants: [kitchen],
  } = await response.json();
  // Simulate overlapping reservations so the accept handler must guard capacity itself.
  const ids = ["slot-a", "slot-b"];
  for (const id of ids) {
    run(
      "INSERT INTO orders(id, restaurant_id, status, paid, lat, lng) VALUES (?,?,'READY',1,19,72)",
      id,
      kitchen.id,
    );
    run(
      "INSERT INTO offers VALUES(?,?,?,?)",
      id,
      id,
      driver.id,
      Date.now() + 30000,
    );
  }
  const results = await Promise.all(
    ids.map((id) =>
      fetch(base + "riders/" + driver.id + "/offers/" + id + "/accept", {
        method: "POST",
        headers: { Authorization: "Bearer " + driver.token },
      }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    riderRoute(driver).routes.flatMap((route) => route.order_ids).length,
    1,
  );
});
