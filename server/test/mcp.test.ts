// End to end over real HTTP using the official MCP client.
process.env.DB_FILE = ":memory:";
process.env.SIM_SECONDS_PER_MINUTE = "0.01";
process.env.ORDER_HOLD_SECONDS = "0";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const { seedIfEmpty } = await import("../src/seed.js");
const { createApp } = await import("../src/app.js");
const { db } = await import("../src/db.js");

let server: Server;
let base: string;

before(async () => {
  seedIfEmpty();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

async function token(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { token: string }).token;
}

async function connect(tok: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as any;
    return { error: r.isError ? JSON.parse(r.content[0].text) : null, data: r.structuredContent as any };
  };
  return { client, call };
}

const one = <T>(sql: string, ...args: any[]) => db.prepare(sql).get(...args) as T;

test("mcp rejects missing or bad tokens", async () => {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 401);
  const res2 = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json" }, body: "{}" });
  assert.equal(res2.status, 401);
});

test("lists the required tools with schemas", async () => {
  const { client } = await connect(await token({ diet: "veg", city: "Bengaluru" }));
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
    assert.ok(names.includes(n), n);
  }
  assert.ok(tools.every((t) => t.inputSchema && t.outputSchema));
  await client.close();
});

test("diet and allergen guardrails", async () => {
  const { call, client } = await connect(await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" }));

  const menu = await call("get_menu", { restaurant_id: "R001" });
  assert.equal(menu.error, null);
  assert.ok(menu.data.dishes.every((d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut")));

  const peanut = one<{ id: string }>(
    `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens LIKE '%peanut%'`,
  );
  const r1 = await call("add_to_cart", { dish_id: peanut.id });
  assert.equal(r1.error?.error, "dish_not_allowed");

  const meat = one<{ id: string }>(
    `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND d.veg_type = 'nonveg'`,
  );
  const r2 = await call("add_to_cart", { dish_id: meat.id });
  assert.equal(r2.error?.error, "dish_not_allowed");

  const search = await call("search_restaurants", { max_price: 300 });
  for (const r of search.data.restaurants) {
    for (const d of r.top_matches) {
      assert.ok(d.price <= 300 && d.safe_for_user);
    }
  }
  await client.close();
});

test("search explains when everything was hidden for the profile", async () => {
  // every veg chinese dish in pune has soy in the dataset
  const { call, client } = await connect(await token({ diet: "veg", allergens: ["soy"], city: "Pune" }));
  const r = await call("search_restaurants", { cuisine: "Chinese" });
  assert.equal(r.data.count, 0);
  assert.ok(r.data.hidden_for_profile.count > 0);
  assert.ok(r.data.hidden_for_profile.reasons.some((x: string) => x.includes("soy")));
  await client.close();
});

test("closed restaurants can't take orders", async () => {
  const closed = one<{ id: string; city: string }>("SELECT id, city FROM restaurants WHERE is_open = 0");
  const dish = one<{ id: string }>("SELECT id FROM dishes WHERE restaurant_id = ?", closed.id);
  const { call, client } = await connect(await token({ diet: "nonveg", city: closed.city }));
  const r = await call("add_to_cart", { dish_id: dish.id });
  assert.equal(r.error?.error, "restaurant_closed");
  await client.close();
});

test("confirmation flow", async () => {
  const { call, client } = await connect(await token({ diet: "nonveg", city: "Bengaluru", budget: 5000 }));
  const dish = one<{ id: string; price: number }>(
    "SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id = 'R001' ORDER BY d.price LIMIT 1",
  );

  // nothing to place without a preview
  assert.equal((await call("place_order", { confirmation_id: "cnf_made_up" })).error?.error, "invalid_confirmation");

  await call("add_to_cart", { dish_id: dish.id });
  const p1 = await call("preview_order");
  assert.equal(p1.error, null);
  assert.match(p1.data.confirmation_id, /^cnf_/);

  // cart edit after preview invalidates it
  await call("update_cart_item", { dish_id: dish.id, quantity: 2 });
  assert.equal((await call("place_order", { confirmation_id: p1.data.confirmation_id })).error?.error, "cart_changed");

  const p2 = await call("preview_order");
  assert.equal(p2.data.total, dish.price * 2 + p2.data.delivery_fee);

  // expired
  db.prepare("UPDATE order_previews SET expires_at = 0 WHERE id = ?").run(p2.data.confirmation_id);
  assert.equal((await call("place_order", { confirmation_id: p2.data.confirmation_id })).error?.error, "confirmation_expired");

  const p3 = await call("preview_order");
  const placed = await call("place_order", { confirmation_id: p3.data.confirmation_id });
  assert.equal(placed.error, null);
  assert.equal(placed.data.status, "PLACED");

  // single use
  assert.equal((await call("place_order", { confirmation_id: p3.data.confirmation_id })).error?.error, "confirmation_used");

  // cart is emptied
  assert.equal((await call("view_cart")).data.items.length, 0);

  // simulator runs it to the end (sim minutes are 10ms here)
  await new Promise((r) => setTimeout(r, 1500));
  const tracked = await call("track_order", { order_id: placed.data.order_id });
  assert.equal(tracked.data.status, "DELIVERED");
  assert.deepEqual(tracked.data.timeline.map((e: any) => e.status), ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  assert.equal((await call("cancel_order", { order_id: placed.data.order_id })).error?.error, "cannot_cancel");
  await client.close();
});

test("high value and over budget orders need acknowledgement", async () => {
  const { call, client } = await connect(await token({ diet: "nonveg", city: "Bengaluru", budget: 500 }));
  const dish = one<{ id: string; price: number }>("SELECT id, price FROM dishes WHERE restaurant_id = 'R001' ORDER BY price DESC LIMIT 1");
  const qty = Math.ceil(2100 / dish.price);
  await call("add_to_cart", { dish_id: dish.id, quantity: qty });
  const p = await call("preview_order");
  assert.deepEqual(p.data.warnings.map((w: any) => w.code).sort(), ["high_value", "over_budget"]);
  assert.equal((await call("place_order", { confirmation_id: p.data.confirmation_id })).error?.error, "needs_acknowledgement");
  const placed = await call("place_order", { confirmation_id: p.data.confirmation_id, acknowledge_warnings: true });
  assert.equal(placed.error, null);
  await client.close();
});

test("users can't see each other's orders or confirmations", async () => {
  const a = await connect(await token({ diet: "nonveg", city: "Bengaluru", budget: 5000 }));
  const b = await connect(await token({ diet: "nonveg", city: "Bengaluru", budget: 5000 }));
  const dish = one<{ id: string }>("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 1");

  await a.call("add_to_cart", { dish_id: dish.id });
  const preview = await a.call("preview_order");
  await b.call("add_to_cart", { dish_id: dish.id });
  assert.equal((await b.call("place_order", { confirmation_id: preview.data.confirmation_id })).error?.error, "invalid_confirmation");

  const order = await a.call("place_order", { confirmation_id: preview.data.confirmation_id });
  assert.equal((await b.call("track_order", { order_id: order.data.order_id })).error?.error, "not_found");
  assert.equal((await b.call("cancel_order", { order_id: order.data.order_id })).error?.error, "not_found");

  // a can still cancel straight away
  const cancelled = await a.call("cancel_order", { order_id: order.data.order_id });
  assert.ok(cancelled.data?.status === "CANCELLED" || cancelled.error?.error === "cannot_cancel");
  await a.client.close();
  await b.client.close();
});

test("rest auth: signup, login, profile", async () => {
  const email = `u${Date.now()}@test.dev`;
  const su = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "hunter2hunter2", city: "Pune", diet: "jain", allergens: ["Gluten"], budget: 400, address: "FC Road" }),
  });
  assert.equal(su.status, 200);
  const dup = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "hunter2hunter2", city: "Pune" }),
  });
  assert.equal(dup.status, 409);

  const bad = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "wrong" }) });
  assert.equal(bad.status, 401);
  const li = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "hunter2hunter2" }) });
  const { token: t } = (await li.json()) as any;
  const me = (await (await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${t}` } })).json()) as any;
  assert.equal(me.diet, "jain");
  assert.deepEqual(me.allergens, ["gluten"]);
  assert.equal(me.password_hash, undefined);
});
