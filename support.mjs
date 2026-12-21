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
  const delay =
    intent === "delay"
      ? "Current stage: " +
        reason.replaceAll("_", " ") +
        ". Exact cause unknown. "
      : "";
  const position = o.location
    ? "Last rider position " + o.location.lat + ", " + o.location.lng + ". "
    : "";
  return {
    answer:
      "Order " +
      o.status +
      ". " +
      delay +
      position +
      (o.eta_minutes ? "ETA " + o.eta_minutes + " min." : ""),
    delay_reason: reason,
    order: o,
  };
}
