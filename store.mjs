import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
export const db = new DatabaseSync(process.env.DB || "tomato.db");
db.exec(`
pragma busy_timeout=5000;
pragma journal_mode=WAL;
create table if not exists actors(id integer primary key,role text,capacity integer,lat real,lng real,seen integer);
create virtual table if not exists geo using rtree(id,s,n,w,e);
create table if not exists orders(id text primary key,customer_id integer,restaurant_id integer,total real,status text,paid integer,rider_id integer,lat real,lng real,created integer,updated integer,ikey text,hash text,unique(customer_id,ikey));
create index if not exists loads on orders(rider_id,status);
create table if not exists payments(id text primary key);
create table if not exists queue(order_id text primary key,due integer);
create index if not exists due on queue(due);
create table if not exists offers(offer_id text primary key,order_id text,rider_id integer,expires integer);
create index if not exists pending on offers(rider_id,expires);
create index if not exists history on offers(order_id,expires);
`);
export const one = (sql, ...args) => db.prepare(sql).get(...args);
export const all = (sql, ...args) => db.prepare(sql).all(...args);
export const run = (sql, ...args) => db.prepare(sql).run(...args);
export function atomic(fn) {
  db.exec("begin immediate");
  try {
    const result = fn();
    db.exec("commit");
    return result;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}
export function ping(id, { lat, lng }) {
  run(
    "update actors set lat=?,lng=?,seen=? where id=?",
    lat,
    lng,
    Date.now(),
    id,
  );
  run("insert or replace into geo values(?,?,?,?,?)", id, lat, lat, lng, lng);
}
export const actor = (id) => one("select * from actors where id=?", id);
export const order = (id) => one("select * from orders where id=?", id);
export function km(a, b) {
  const r = Math.PI / 180;
  return (
    12742 *
    Math.asin(
      Math.min(
        1,
        Math.sqrt(
          Math.sin(((a.lat - b.lat) * r) / 2) ** 2 +
            Math.cos(a.lat * r) *
              Math.cos(b.lat * r) *
              Math.sin(((a.lng - b.lng) * r) / 2) ** 2,
        ),
      ),
    )
  );
}
export const load = (id) =>
  one(
    "select count(*) n from orders where rider_id=? and status in ('READY','PICKED_UP')",
    id,
  ).n;
export function dispatch() {
  const now = Date.now();
  for (const { order_id: id } of all(
    "select * from queue where due<=? order by due limit 50",
    now,
  )) {
    const o = order(id),
      p = actor(o.restaurant_id);
    const dx = 5 / (110 * Math.cos((p.lat * Math.PI) / 180));
    const candidates = all(
      `select a.* from geo g join actors a on a.id=g.id
   where n>=? and s<=? and e>=? and w<=? and seen>?
   and not exists(select 1 from offers where order_id=? and rider_id=a.id and expires>?)
   and capacity>(select count(*) from orders where rider_id=a.id and status in ('READY','PICKED_UP'))+
   (select count(*) from offers where rider_id=a.id and expires>?)`,
      p.lat - 0.046,
      p.lat + 0.046,
      p.lng - dx,
      p.lng + dx,
      now - 60000,
      id,
      now - 30000,
      now,
    );
    let best,
      d = 5;
    for (const a of candidates) {
      const dist = km(a, p);
      if (dist <= d) {
        best = a;
        d = dist;
      }
    }
    const due = now + (best ? 30000 : 1000);
    if (best)
      run("insert into offers values(?,?,?,?)", randomUUID(), id, best.id, due);
    run("update queue set due=? where order_id=?", due, id);
  }
}
export function snapshot(o) {
  const { ikey, hash, ...data } = o;
  const a = o.rider_id && actor(o.rider_id),
    p = actor(o.restaurant_id);
  const moving = o.status === "PICKED_UP";
  const distance = moving ? km(a, o) : km(p, o) + (a ? km(a, p) : 0);
  const prep = { PLACED: 15, ACCEPTED: 10, READY: a ? 2 : 5, PICKED_UP: 0 }[
    o.status
  ];
  return {
    ...data,
    paid: !!o.paid,
    location: a && {
      lat: a.lat,
      lng: a.lng,
      seen: a.seen,
      online: a.seen > Date.now() - 60000,
    },
    eta_minutes:
      prep === undefined ? 0 : Math.max(1, Math.ceil(distance * 3 + prep)),
  };
}
