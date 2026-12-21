const $ = (id) => document.getElementById(id);
const pickup = { lat: 28.631, lng: 77.216 };
const drop = { lat: 28.6129, lng: 77.2295 };
const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
let quantity = 1,
  busy = false,
  offer,
  stream,
  timer;
let session = JSON.parse(localStorage.tomato || "{}");
const save = () => (localStorage.tomato = JSON.stringify(session));
const path = () => "riders/" + session.rider.id + "/";
async function api(url, user, body, headers = {}) {
  const res = await fetch("/api/" + url, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + user?.token,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error?.message || "Request failed");
  return data;
}
function report(err) {
  $("error").textContent = err.message;
}
function display(order = session.order) {
  session.order = order;
  const status = order?.status;
  const done = ["DELIVERED", "CANCELLED"].includes(status);
  if (order) quantity = order.total / 349;
  $("qty").textContent = quantity;
  $("minus").disabled = busy || !!order || quantity === 1;
  $("plus").disabled = busy || !!order || quantity === 10;
  $("price").textContent = $("total").textContent = "₹" + quantity * 349;
  $("ref").textContent = order
    ? "#" + order.id.slice(0, 8).toUpperCase()
    : "New order";
  $("state").textContent = status?.replace("_", " ") || "Draft";
  $("eta").textContent = done
    ? "Closed"
    : order
      ? "ETA · " + order.eta_minutes + " min"
      : "Preview";
  $("cancel").hidden = !["PLACED", "ACCEPTED"].includes(status);
  $("cancel").disabled = busy;
  $("help").disabled = !order;
  const waiting = status === "READY" && !order.rider_id && !offer;
  const [role, label] =
    {
      PLACED: order?.paid
        ? ["Restaurant", "Accept order"]
        : ["Customer", "Pay with mock provider"],
      ACCEPTED: ["Restaurant", "Mark food ready"],
      READY: order?.rider_id
        ? ["Rider", "Pick up order"]
        : ["Rider", waiting ? "Finding a rider…" : "Accept offer"],
      PICKED_UP: ["Rider", "Complete delivery"],
    }[status] ||
    (done
      ? ["Session complete", "New order"]
      : ["Customer · Mock checkout", "Place order →"]);
  $("role").textContent = role;
  $("action").textContent = busy ? "Working…" : label;
  $("action").disabled = busy || waiting;
  Array.from($("steps").children).forEach((step, i) =>
    step.classList.toggle("done", i <= stages.indexOf(status)),
  );
  $("bike").setAttribute("visibility", order?.location ? "visible" : "hidden");
  if (order?.location) {
    const progress =
      (order.location.lat - pickup.lat) / (drop.lat - pickup.lat);
    const route = $("route");
    const pt = route.getPointAtLength(route.getTotalLength() * progress);
    $("bike").setAttribute("transform", "translate(" + pt.x + " " + pt.y + ")");
    $("note").textContent = done
      ? "Delivery complete"
      : "Simulated GPS · " +
        order.location.lat.toFixed(4) +
        ", " +
        order.location.lng.toFixed(4);
  }
  if (done) {
    clearInterval(timer);
    stream?.abort();
  }
  save();
}
async function tick() {
  const { order, rider } = session;
  const progress =
    order.status === "PICKED_UP"
      ? Math.min(1, (Date.now() - order.updated) / 60000)
      : 0;
  await api(path() + "location", rider, {
    lat: pickup.lat + (drop.lat - pickup.lat) * progress,
    lng: pickup.lng + (drop.lng - pickup.lng) * progress,
  });
  if (order.status === "READY" && !order.rider_id) {
    const result = await api(path() + "offers", rider);
    offer = result.offers.find((f) => f.order_id === order.id);
    display();
  }
}
async function watch() {
  clearInterval(timer);
  stream?.abort();
  stream = new AbortController();
  const { signal } = stream;
  const { order, customer } = session;
  if (["DELIVERED", "CANCELLED"].includes(order.status)) return;
  let ticks = 0;
  timer = setInterval(() => {
    if (
      ++ticks % 5 === 0 ||
      (session.order.status === "READY" && !session.order.rider_id)
    )
      tick().catch(report);
  }, 1000);
  try {
    const response = await fetch("/api/orders/" + order.id + "/track", {
      headers: { Authorization: "Bearer " + customer.token },
      signal,
    });
    if (!response.ok)
      throw Error("Session unavailable. Reset the demo to reconnect.");
    let buffer = "";
    for await (const chunk of response.body.pipeThrough(
      new TextDecoderStream(),
    )) {
      buffer += chunk;
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const event of events)
        if (event.startsWith("data: ")) {
          const next = JSON.parse(event.slice(6));
          if (!busy && next.updated >= session.order.updated) display(next);
        }
    }
  } catch (err) {
    if (!signal.aborted) report(err);
  }
}
async function advance(cancel) {
  if (busy) return;
  busy = true;
  $("error").textContent = "";
  display();
  try {
    if (!session.customer) {
      const actors = await api("eval/actors", null, {
        customers: 1,
        restaurants: 1,
        riders: 1,
        rider_capacity: 2,
        near: pickup,
      });
      session = {
        customer: actors.customers[0],
        restaurant: actors.restaurants[0],
        rider: actors.riders[0],
      };
      save();
    }
    const { customer, restaurant, rider, order } = session;
    if (!order) {
      session.key ||= crypto.randomUUID();
      save();
      display(
        await api(
          "orders",
          customer,
          {
            restaurant_id: restaurant.id,
            total: quantity * 349,
            delivery_location: drop,
          },
          { "Idempotency-Key": session.key },
        ),
      );
      watch();
      return;
    }
    const url = "orders/" + order.id;
    if (cancel)
      display(await api(url + "/status", customer, { status: "CANCELLED" }));
    else if (!order.paid) {
      const { event, signature } = await api("demo/payment", customer, {
        order_id: order.id,
      });
      await api("payments/webhook", null, event, { "X-Signature": signature });
      display(await api(url, customer));
    } else if (order.status === "READY" && !order.rider_id) {
      display(
        await api(path() + "offers/" + offer.offer_id + "/accept", rider, {}),
      );
    } else if (["DELIVERED", "CANCELLED"].includes(order.status)) {
      delete session.order;
      delete session.key;
      save();
      location.reload();
    } else {
      const status = stages[stages.indexOf(order.status) + 1];
      if (status === "READY") await tick();
      if (status === "DELIVERED") await api(path() + "location", rider, drop);
      display(
        await api(
          url + "/status",
          ["READY", "ACCEPTED"].includes(status) ? restaurant : rider,
          { status },
        ),
      );
    }
  } catch (err) {
    report(err);
  } finally {
    busy = false;
    display();
  }
}
$("plus").onclick = () => {
  quantity++;
  display();
};
$("minus").onclick = () => {
  quantity--;
  display();
};
$("action").onclick = () => advance(false);
$("cancel").onclick = () => advance(true);
$("help").onclick = () => {
  $("support").hidden = !$("support").hidden;
};
for (const id of ["where", "why"])
  $(id).onclick = async () => {
    try {
      const data = await api("support/ask", session.customer, {
        question: $(id).textContent,
        order_id: session.order.id,
      });
      $("answer").textContent = data.answer;
    } catch (err) {
      report(err);
    }
  };
$("reset").onclick = () => {
  localStorage.removeItem("tomato");
  location.reload();
};
display();
if (session.order) watch();
