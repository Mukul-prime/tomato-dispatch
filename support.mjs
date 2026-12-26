// Use the tools supplied by the caller to keep answers within the current user scope.
// Nearest-example intent classification using cosine similarity over word sets.
const words = (s) => new Set(s.toLowerCase().match(/[a-z]+/g) || []);
const examples = {
  delay: [
    "why is it late",
    "why is my order late",
    "reason for delay",
    "why delayed",
    "taking too long",
    "it is overdue",
    "der kyu",
    "late kyun",
  ],
  track: [
    "where is my order",
    "track delivery",
    "where is my rider",
    "when will food arrive",
    "eta",
    "order kaha hai",
  ],
};
export function delayMetrics(order, now = Date.now()) {
  const limits = { PLACED: 5, ACCEPTED: 20, READY: 5, PICKED_UP: 30 };
  const minutes = Math.max(0, Math.floor((now - order.updated) / 60000));
  const threshold = limits[order.status] ?? null;
  return {
    stage_minutes: minutes,
    threshold_minutes: threshold,
    over_threshold: threshold !== null && minutes >= threshold,
  };
}

const explanations = {
  awaiting_payment: "Payment hasn't been confirmed yet.",
  awaiting_restaurant: "The restaurant hasn't accepted the order yet.",
  food_preparation:
    "The restaurant has accepted the order but hasn't marked it ready.",
  awaiting_rider: "The food is ready and dispatch is looking for a rider.",
  awaiting_pickup: "A rider is assigned. Pickup hasn't been confirmed.",
  rider_offline: "The rider hasn't sent a location in the last minute.",
  in_transit: "The rider has picked up your order.",
  closed: "This order is closed.",
};

export function ask(question, tools) {
  const q = words(question);
  let intent = "track",
    best = 0;
  for (const [name, phrases] of Object.entries(examples)) {
    for (const phrase of phrases) {
      const w = words(phrase);
      const score =
        [...w].filter((x) => q.has(x)).length / Math.sqrt(w.size * q.size);
      if (score > best) {
        best = score;
        intent = name;
      }
    }
  }
  const o = tools.getOrder();
  const reason = tools.classify(o);
  const metrics = delayMetrics(o);
  const delay =
    intent === "delay" && reason !== "closed"
      ? "This stage has lasted " +
        metrics.stage_minutes +
        " min. " +
        (metrics.over_threshold
          ? "It has reached the review threshold. "
          : "") +
        "No further cause is confirmed. "
      : "";
  const position = o.location
    ? "Last rider position " + o.location.lat + ", " + o.location.lng + ". "
    : "";
  return {
    answer:
      "Order " +
      o.status +
      ". " +
      explanations[reason] +
      " " +
      delay +
      position +
      (o.eta_minutes ? "ETA " + o.eta_minutes + " min." : ""),
    delay_reason: reason,
    ...metrics,
    order: o,
  };
}
