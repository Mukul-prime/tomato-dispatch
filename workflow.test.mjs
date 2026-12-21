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
