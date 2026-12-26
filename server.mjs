// Expose the order workflow over HTTP and serve the browser demo from the same origin.
import { fileURLToPath } from "node:url";
import { dispatch } from "./dispatch.mjs";
import { riderRoute } from "./routing.mjs";
import { ask, delayMetrics } from "./support.mjs";
import express from "express";
import jwt from "jsonwebtoken";
import swagger from "swagger-ui-express";
import { z } from "zod";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  one,
  all,
  run,
  atomic,
  actor,
  order,
  ping,
  load,
  snapshot,
  OFFLINE_MS,
} from "./store.mjs";
const app = express(),
  env = process.env;
const secret = env.JWT_SECRET || randomUUID(),
  webhook = env.WEBHOOK_SECRET;
const spec = {
  openapi: "3.1.0",
  info: { title: "Tomato", version: "1" },
  components: { securitySchemes: { jwt: { type: "http", scheme: "bearer" } } },
  paths: {},
};
const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const id = z.coerce.number().int().positive(),
  count = z.number().int().min(0).max(500);
function check(ok, status = 409, message = "Conflict") {
  if (!ok) throw Object.assign(new Error(message), { status });
}
const limits = new Map();
setInterval(() => limits.clear(), 60000).unref();
app.use("/api/support", (req, res, next) => {
  const n = (limits.get(req.ip) || 0) + 1;
  limits.set(req.ip, n);
  check(n <= 60, 429, "Support request limit reached");
  next();
});
app.use(
  express.json({
    limit: "64kb",
    verify(req, res, b) {
      req.raw = b;
    },
  }),
);
function route(method, path, roles, schema, fn, header) {
  const url = "/api/" + path;
  const parameters = [...url.matchAll(/:(\w+)/g)].map((m) => ({
    name: m[1],
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  if (header)
    parameters.push({
      name: header,
      in: "header",
      required: true,
      schema: { type: "string" },
    });
  spec.paths[url.replace(/:(\w+)/g, "{$1}")] = {
    [method]: {
      summary: roles || "Public hook",
      parameters,
      security: roles ? [{ jwt: [] }] : [],
      requestBody: schema
        ? {
            required: true,
            content: {
              "application/json": {
                schema: z.toJSONSchema(schema, { io: "input" }),
              },
            },
          }
        : undefined,
      responses: {
        200: { description: "Success" },
        default: { description: "Error {error: {code, message}}" },
      },
    },
  };
  app[method](url, (req, res) => {
    let user = {};
    if (roles) {
      try {
        user = jwt.verify(
          req.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1],
          secret,
          { algorithms: ["HS256"] },
        );
      } catch {
        check(false, 401, "Invalid token");
      }
      check(
        user.role === "admin" || roles.split(" ").includes(user.role),
        403,
        "Forbidden",
      );
      if (req.params.riderId)
        check(
          user.role === "admin" || user.id === Number(req.params.riderId),
          403,
          "Wrong rider",
        );
    }
    const body = schema?.parse(req.body);
    const call = () => fn(body, user, req.params, req, res);
    const result = method === "post" ? atomic(call) : call();
    if (result !== undefined) res.json(result);
  });
}
route(
  "post",
  "eval/actors",
  "",
  z.object({
    riders: count,
    customers: count,
    restaurants: count,
    near: point,
    rider_capacity: id.max(10).default(2),
  }),
  (b) => {
    check(env.ENABLE_EVAL === "true", 404, "Disabled");
    const result = {};
    for (const role of ["rider", "restaurant", "customer"]) {
      result[role + "s"] = Array.from({ length: b[role + "s"] }, () => {
        const capacity = role === "rider" ? b.rider_capacity : undefined;
        const { lastInsertRowid: id } = run(
          "insert into actors(role,capacity,lat,lng) values(?,?,?,?)",
          role,
          capacity ?? null,
          b.near.lat,
          b.near.lng,
        );
        if (capacity) ping(id, b.near);
        return {
          id,
          capacity,
          token: jwt.sign({ id, role }, secret, { expiresIn: "24h" }),
        };
      });
    }
    return result;
  },
);
route(
  "post",
  "orders",
  "customer",
  z.object({
    restaurant_id: id,
    total: z.number().positive(),
    delivery_location: point.optional(),
  }),
  (b, u, p, r) => {
    const key = z
      .string()
      .trim()
      .min(1)
      .max(200)
      .parse(r.get("Idempotency-Key"));
    const hash = createHash("sha256").update(r.raw).digest("hex");
    const old = one(
      "select * from orders where customer_id=? and ikey=?",
      u.id,
      key,
    );
    if (old) {
      check(old.hash === hash, 409, "Key reused with different payload");
      return snapshot(old);
    }
    check(
      actor(b.restaurant_id)?.role === "restaurant",
      404,
      "Unknown restaurant",
    );
    const dest = b.delivery_location || actor(u.id),
      oid = randomUUID(),
      now = Date.now();
    run(
      "insert into orders values(?,?,?,?,'PLACED',0,null,?,?,?,?,?,?)",
      oid,
      u.id,
      b.restaurant_id,
      b.total,
      dest.lat,
      dest.lng,
      now,
      now,
      key,
      hash,
    );
    return snapshot(order(oid));
  },
  "Idempotency-Key",
);
function read(oid, u) {
  const o = order(oid);
  check(o, 404, "Order not found");
  check(u.role === "admin" || o[u.role + "_id"] === u.id, 403, "Forbidden");
  return o;
}
const everyone = "customer restaurant rider";
route("get", "orders/:id", everyone, null, (_, u, p) =>
  snapshot(read(p.id, u)),
);
route(
  "post",
  "orders/:id/status",
  everyone,
  z.object({
    status: z.enum([
      "ACCEPTED",
      "READY",
      "PICKED_UP",
      "DELIVERED",
      "CANCELLED",
    ]),
  }),
  ({ status: s }, u, p) => {
    const o = read(p.id, u);
    const roles = {
      ACCEPTED: "restaurant",
      READY: "restaurant",
      PICKED_UP: "rider",
      DELIVERED: "rider",
      CANCELLED: "customer restaurant",
    };
    check(
      u.role === "admin" || roles[s].split(" ").includes(u.role),
      403,
      "Forbidden",
    );
    check(
      s === "CANCELLED"
        ? ["PLACED", "ACCEPTED"].includes(o.status)
        : {
            PLACED: "ACCEPTED",
            ACCEPTED: "READY",
            READY: "PICKED_UP",
            PICKED_UP: "DELIVERED",
          }[o.status] === s,
      409,
      "Illegal transition",
    );
    check(s === "CANCELLED" || o.paid, 409, "Payment required");
    check(s !== "PICKED_UP" || o.rider_id, 409, "No rider");
    run("update orders set status=?,updated=? where id=?", s, Date.now(), o.id);
    if (s === "READY") run("insert into queue values(?,?)", o.id, Date.now());
    return snapshot(order(o.id));
  },
);
route(
  "post",
  "payments/webhook",
  "",
  z.object({
    id: z.string().min(1),
    type: z.literal("payment.succeeded"),
    data: z.object({ order_id: z.string(), amount: z.number().positive() }),
  }),
  ({ id, data }, u, p, r) => {
    const [, t, sig] =
      /^t=(\d+),v1=([\da-f]{64})$/i.exec(r.get("X-Signature")) || [];
    check(
      webhook &&
        t &&
        Math.abs(Date.now() / 1000 - t) <= 300 &&
        timingSafeEqual(
          Buffer.from(sig, "hex"),
          createHmac("sha256", webhook)
            .update(t + ".")
            .update(r.raw)
            .digest(),
        ),
      401,
      "Invalid signature",
    );
    const o = order(data.order_id);
    check(
      o &&
        o.status === "PLACED" &&
        !o.paid &&
        o.total === data.amount &&
        !one("select id from payments where id=?", id),
      409,
      "Duplicate or invalid payment",
    );
    run("insert into payments values(?)", id);
    run("update orders set paid=1,updated=? where id=?", Date.now(), o.id);
    return { ok: true };
  },
  "X-Signature",
);
const rider = "riders/:riderId/";
route("get", rider + "route", "rider", null, (_, user, params) => {
  const driver = actor(params.riderId);
  check(driver?.role === "rider", 404, "Unknown rider");
  return riderRoute(driver);
});
route("post", rider + "location", "rider", point, (b, u, p) => {
  check(actor(p.riderId)?.role === "rider", 404, "Unknown rider");
  ping(Number(p.riderId), b);
  return { ok: true };
});
route("get", rider + "offers", "rider", null, (_, u, p) => ({
  offers: all(
    "select offer_id,order_id,expires from offers where rider_id=? and expires>?",
    p.riderId,
    Date.now(),
  ),
}));
route("post", rider + "offers/:offerId/accept", "rider", null, (_, u, p) => {
  const a = actor(p.riderId),
    f = one(
      "select * from offers where offer_id=? and rider_id=?",
      p.offerId,
      p.riderId,
    );
  const now = Date.now();
  check(
    f &&
      f.expires > now &&
      a.seen > now - OFFLINE_MS &&
      load(a.id) < a.capacity,
    409,
    "Expired or unavailable",
  );
  check(
    run(
      "update orders set rider_id=?,updated=? where id=? and rider_id is null and status='READY'",
      a.id,
      now,
      f.order_id,
    ).changes,
  );
  run("delete from queue where order_id=?", f.order_id);
  run("delete from offers where order_id=?", f.order_id);
  return snapshot(order(f.order_id));
});
route("get", "orders/:id/track", "customer", null, (_, u, p, r, res) => {
  read(p.id, u);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  let last = "",
    ticks = 0;
  function send() {
    const data = JSON.stringify(snapshot(order(p.id)));
    if (data !== last) {
      res.write("data: " + data + "\n\n");
      last = data;
    } else if (++ticks % 15 === 0) res.write(": alive\n\n");
  }
  send();
  const timer = setInterval(() => {
    if (Date.now() >= u.exp * 1000) res.end();
    else if (!res.writableNeedDrain) send();
  }, 1000);
  res.on("close", () => clearInterval(timer));
});
function classify(o) {
  if (["DELIVERED", "CANCELLED"].includes(o.status)) return "closed";
  if (!o.paid) return "awaiting_payment";
  if (o.location && !o.location.online) return "rider_offline";
  return {
    PLACED: "awaiting_restaurant",
    ACCEPTED: "food_preparation",
    READY: o.rider_id ? "awaiting_pickup" : "awaiting_rider",
    PICKED_UP: "in_transit",
  }[o.status];
}
route(
  "post",
  "support/ask",
  "customer",
  z.object({
    order_id: z.string(),
    question: z.string().trim().min(1).max(500),
  }),
  (b, u) => {
    return ask(b.question, {
      getOrder: () => snapshot(read(b.order_id, u)),
      classify,
    });
  },
);
route("get", "ops/delays", "admin", null, () => ({
  orders: all(
    "select * from orders where status not in ('DELIVERED','CANCELLED') order by updated limit 500",
  ).map((o) => ({
    order_id: o.id,
    stage: classify(snapshot(o)),
    ...delayMetrics(snapshot(o)),
    seconds_in_stage: Math.floor((Date.now() - o.updated) / 1000),
  })),
}));
app.use(express.static(fileURLToPath(new URL("./public/", import.meta.url))));
route(
  "post",
  "demo/payment",
  "customer",
  z.object({ order_id: z.string() }),
  ({ order_id }, user) => {
    check(
      env.ENABLE_EVAL === "true" && webhook,
      404,
      "Enable evaluation and configure the webhook secret",
    );
    const purchase = read(order_id, user);
    const event = {
      id: randomUUID(),
      type: "payment.succeeded",
      data: { order_id, amount: purchase.total },
    };
    const time = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", webhook)
      .update(time + "." + JSON.stringify(event))
      .digest("hex");
    return { event, signature: "t=" + time + ",v1=" + signature };
  },
);
// Render probes this route, so check SQLite without reading or changing order data.
app.get("/health", (_, res) => res.json({ ok: !!one("select 1") }));
app.get("/openapi.json", (r, s) => s.json(spec));
app.use("/docs", swagger.serve, swagger.setup(spec));
app.use(() => check(false, 404, "Unknown route"));
app.use((e, r, s, next) => {
  const code = e instanceof z.ZodError ? 400 : e.status || 500;
  if (code === 500) console.error(e);
  s.status(code).json({
    error: {
      code,
      message:
        code === 500 ? "Internal error" : e.issues?.[0]?.message || e.message,
    },
  });
});
setInterval(() => {
  try {
    if (one("select 1 from queue where due<=?", Date.now())) atomic(dispatch);
  } catch (e) {
    console.error(e);
  }
}, 150).unref();
export const server = app.listen(Number(env.PORT || 3000));
