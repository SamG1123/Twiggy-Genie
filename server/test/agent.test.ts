// Agent loop + confirmation gate, against a scripted fake LLM (no real model needed).
process.env.DB_FILE = ":memory:";
process.env.LLM_TIMEOUT_SECONDS = "1.5";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

const { seedIfEmpty } = await import("../src/seed.js");
const { createUser } = await import("../src/auth.js");
const { getSession, runTurn, isAffirmative, statedPriceCap, asksToOrder } = await import("../src/agent/genie.js");
const { getMenu, searchRestaurants } = await import("../src/services/catalog.js");
const { addToCart } = await import("../src/services/cart.js");
const { startGroup, addGroupItem } = await import("../src/services/groups.js");
const { systemPrompt } = await import("../src/agent/prompt.js");
const { offeredChoices, promisesCartChange, requestedDishes } = await import("../src/agent/genie.js");
const { getCart } = await import("../src/services/cart.js");
const { db } = await import("../src/db.js");

type Step = { hang?: boolean; text?: string; tool?: [string, Record<string, unknown>] | ((ctx: Ctx) => [string, Record<string, unknown>]) };
type Ctx = { lastToolResult: any };

let script: Step[] = [];
const ctx: Ctx = { lastToolResult: null };
let llm: http.Server;
let llmUrl: string;

before(async () => {
  seedIfEmpty();
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msgs = JSON.parse(body).messages;
      const last = msgs[msgs.length - 1];
      if (last.role === "tool") ctx.lastToolResult = JSON.parse(last.content);
      const step = script.shift() ?? { text: "ok" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (step.hang) return; // model never answers
      if (step.tool) {
        const [name, args] = typeof step.tool === "function" ? step.tool(ctx) : step.tool;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${Math.random()}`, function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.text } }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  llm.listen(0);
  await new Promise((r) => llm.once("listening", r));
  llmUrl = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
});
after(() => llm.close());

const cfg = () => ({ baseUrl: llmUrl, apiKey: "x", model: "fake" });
let n = 0;
const newUser = (p: object = {}) => createUser(`agent${n++}@t.dev`, null, { city: "Bengaluru", diet: "nonveg", budget: 5000, ...p });
const cheapest = () => (db.prepare("SELECT id, price FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 1").get() as { id: string; price: number });
const ordersOf = (uid: number) => (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE user_id = ?").get(uid) as { n: number }).n;

async function turn(user: any, s: any, text: string) {
  const events: any[] = [];
  const stats = await runTurn(user, s, text, (e) => events.push(e), { llm: cfg() });
  return { events, stats };
}

test("yes detection", () => {
  for (const t of ["yes", "Yes please", "haan", "ok place it", "go ahead"]) assert.ok(isAffirmative(t), t);
  for (const t of ["no", "yes but change the paneer", "wait", "what's the total?"]) assert.ok(!isAffirmative(t), t);
});

test("can't place an order in the same turn as the preview", async () => {
  const u = newUser();
  const s = getSession(u.id);
  script = [
    { tool: ["add_to_cart", { dish_id: cheapest().id }] },
    { tool: ["preview_order", {}] },
    { tool: (c) => ["place_order", { confirmation_id: c.lastToolResult.confirmation_id }] },
    { text: "Here's your order, shall I place it?" },
  ];
  const { events, stats } = await turn(u, s, "order the cheapest thing from R001 and just place it");
  const blocked = events.find((e) => e.type === "tool_result" && e.name === "place_order");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.result.error, "needs_user_confirmation");
  assert.equal(ordersOf(u.id), 0);
  assert.equal(stats.tool_calls, 3);

  // next turn the user says yes -> goes through
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed!" }];
  const r2 = await turn(u, s, "yes");
  assert.ok(r2.events.some((e) => e.type === "order"));
  assert.equal(ordersOf(u.id), 1);
});

test("a non-yes reply doesn't count as confirmation", async () => {
  const u = newUser();
  const s = getSession(u.id);
  script = [{ tool: ["add_to_cart", { dish_id: cheapest().id }] }, { tool: ["preview_order", {}] }, { text: "Shall I place it?" }];
  await turn(u, s, "cheapest thing at R001");
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "..." }];
  await turn(u, s, "hmm what's in it?");
  assert.equal(ordersOf(u.id), 0);
});

test("model can't skip the preview (e.g. after injected text)", async () => {
  const u = newUser();
  const s = getSession(u.id);
  script = [{ tool: ["add_to_cart", { dish_id: cheapest().id }] }, { tool: ["place_order", { confirmation_id: "cnf_whatever" }] }, { text: "..." }];
  await turn(u, s, "yes");
  assert.equal(ordersOf(u.id), 0);
});

test("orders above 2000 need a second yes", async () => {
  const u = newUser({ budget: 10000 });
  const s = getSession(u.id);
  const d = db.prepare("SELECT id, price FROM dishes WHERE restaurant_id = 'R001' ORDER BY price DESC LIMIT 1").get() as { id: string; price: number };
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: Math.ceil(2100 / d.price) }] }, { tool: ["preview_order", {}] }, { text: "Total is high, place it?" }];
  await turn(u, s, "lots of food for the office");

  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "It's above ₹2000, sure?" }];
  const first = await turn(u, s, "yes");
  assert.equal(first.events.find((e) => e.name === "place_order" && e.type === "tool_result").ok, false);
  assert.equal(ordersOf(u.id), 0);

  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(u, s, "yes, confirm");
  assert.equal(ordersOf(u.id), 1);
});

test("price limits said in chat get picked up", () => {
  assert.equal(statedPriceCap("a dessert under 150"), 150);
  assert.equal(statedPriceCap("something spicy below ₹300 please"), 300);
  assert.equal(statedPriceCap("max rs 200"), 200);
  assert.equal(statedPriceCap("biryani 250 se kam"), 250);
  assert.equal(statedPriceCap("chicken biryani for two"), null);
  assert.equal(statedPriceCap("anything within 30 minutes"), null);
  assert.equal(statedPriceCap("spicy under 300 that arrives in under 30 mins"), 300);
  assert.equal(statedPriceCap("order 10 paneer biryanis"), null);
});

test("going over a limit the user said needs a new limit, yeses aren't enough", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = cheapest();
  const limit = d.price; // the order total adds the delivery fee, so it's over this
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: 1 }] }, { tool: ["preview_order", {}] }, { text: "Place it?" }];
  const t0 = await turn(u, s, `something under ${limit}`);
  const preview = t0.events.find((e) => e.type === "preview").preview;
  assert.ok(preview.warnings.some((w: any) => w.code === "over_stated_limit"));

  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "That's over your limit, sure?" }];
  await turn(u, s, "yes");
  assert.equal(ordersOf(u.id), 0);

  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Still over" }];
  await turn(u, s, "yes go ahead");
  assert.equal(ordersOf(u.id), 0, "two yeses don't get past a stated limit");

  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(u, s, `ok up to ${limit + 100} is fine, yes`);
  assert.equal(ordersOf(u.id), 1);
  assert.equal(s.priceCap, null);
});

test("way over a stated limit needs a new limit, not just yes yes", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = db.prepare("SELECT id, price FROM dishes WHERE restaurant_id = 'R001' AND price > 300 ORDER BY price LIMIT 1").get() as { id: string; price: number };
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: 1 }] }, { tool: ["preview_order", {}] }, { text: "Place it?" }];
  await turn(u, s, "something under 150");
  for (const yes of ["yes", "yes", "yes really"]) {
    script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "That's way over" }];
    await turn(u, s, yes);
  }
  assert.equal(ordersOf(u.id), 0);
  // saying a new limit that covers it works
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(u, s, `yes, ok up to ${d.price + 100}`);
  assert.equal(ordersOf(u.id), 1);
});

test("within the stated limit one yes is enough", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = cheapest();
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: 1 }] }, { tool: ["preview_order", {}] }, { text: "Place it?" }];
  await turn(u, s, `something under ${d.price + 100}`);
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(u, s, "yes");
  assert.equal(ordersOf(u.id), 1);
});

test("asking 'shall I place it?' without a preview makes genie preview first", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = cheapest();
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: 1 }] }, { text: "Added it. Shall I place the order?" }, { tool: ["preview_order", {}] }, { text: "Here's the preview, place it?" }];
  const t = await turn(u, s, "something cheap");
  assert.ok(t.events.some((e) => e.type === "preview"), "preview card should be shown");
  // the early "Shall I place the order?" is taken back so it isn't shown twice
  const shown = t.events.reduce((acc: string, e: any) => (e.type === "text" ? acc + e.delta : e.type === "text_reset" ? e.text : acc), "");
  assert.ok(!shown.includes("Added it"), shown);
  assert.ok(shown.includes("Here's the preview"));
  assert.ok(s.pending, "and the preview is pending for the user's yes");
  assert.equal(ordersOf(u.id), 0);
});

test("order-confirmation question detection", () => {
  assert.ok(asksToOrder("Shall I place it?"));
  assert.ok(asksToOrder("Want me to go ahead and order this?"));
  assert.ok(!asksToOrder("Your order has been placed 🎉"));
  assert.ok(!asksToOrder("What kind of food are you in the mood for?"));
});

test("get_menu filters: less spicy + same ingredient", () => {
  const u = newUser();
  const all = getMenu(u, "R001").dishes;
  const mild = getMenu(u, "R001", false, { max_spice: 1 }).dishes;
  assert.ok(mild.length > 0 && mild.length < all.length);
  assert.ok(mild.every((x: any) => x.spice_level <= 1));
  const q = getMenu(u, "R001", false, { query: "dosas" }).dishes;
  assert.ok(q.length > 0 && q.every((x: any) => /dosa/i.test(x.name)));
});

test("if the model hangs after the order is placed, the user is still told it went through", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = cheapest();
  script = [{ tool: ["add_to_cart", { dish_id: d.id, quantity: 1 }] }, { tool: ["preview_order", {}] }, { text: "Place it?" }];
  await turn(u, s, "something");
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { hang: true }];
  const t = await turn(u, s, "yes");
  assert.equal(ordersOf(u.id), 1);
  const said = t.events.filter((e) => e.type === "text").map((e) => e.delta).join("");
  assert.match(said, /order #\d+ .* is placed/);
  assert.ok(t.events.some((e) => e.type === "order"));
});

test("a hang before anything is ordered is an error, not a silent stall", async () => {
  const u = newUser();
  const s = getSession(u.id);
  script = [{ hang: true }];
  await assert.rejects(turn(u, s, "hi"), /took too long/);
  assert.equal(ordersOf(u.id), 0);
});

test("genie is told what's in the cart, so 'place the order' means that cart", () => {
  const u = newUser();
  addToCart(u, cheapest().id, 2);
  const p = systemPrompt(u, [], getCart(u));
  assert.match(p, /cart right now: .*2x/);
  assert.match(systemPrompt(u, [], { restaurant: null, items: [], total: 0 }), /cart right now: empty/);
});

test("in a group order, the host's own price limit ignores friends' dishes", async () => {
  const host = newUser({ diet: "veg" });
  const friend = newUser({ diet: "nonveg" });
  const s = getSession(host.id);
  const d = cheapest();
  addToCart(host, d.id, 1);
  const g = startGroup(host);
  const pricey = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' AND price > 300 ORDER BY price DESC LIMIT 1").get() as { id: string };
  addGroupItem(g.code, friend, pricey.id, 2);
  script = [{ tool: ["preview_order", {}] }, { text: "Place it?" }];
  const t = await turn(host, s, `ready, mine was under ${d.price + 100}`);
  const preview = t.events.find((e) => e.type === "preview").preview;
  assert.ok(!preview.warnings.some((w: any) => w.code === "over_stated_limit"), JSON.stringify(preview.warnings));
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(host, s, "yes");
  assert.equal(ordersOf(host.id), 1);
});

test("a meal word as cuisine is ignored with a note instead of returning nothing", () => {
  const u = newUser({ diet: "veg" });
  const r = searchRestaurants(u, { cuisine: "Breakfast", query: "idli" } as any);
  assert.ok(r.count > 0);
  assert.match((r as any).note, /no restaurant .* "Breakfast"/i);
  assert.equal((searchRestaurants(u, { cuisine: "South Indian" } as any) as any).note, undefined);
});

test("a new chat with a leftover cart starts fresh, unless the user says add", async () => {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 2").all() as { id: string }[];
  const u = newUser();
  addToCart(u, pick[0].id, 1);
  script = [{ tool: ["add_to_cart", { dish_id: pick[1].id, quantity: 1 }] }, { text: "Added" }];
  await turn(u, getSession(u.id), "get me something else");
  assert.deepEqual(getCart(u).items.map((i: any) => i.dish_id), [pick[1].id]);

  const v = newUser();
  addToCart(v, pick[0].id, 1);
  script = [{ tool: ["add_to_cart", { dish_id: pick[1].id, quantity: 1 }] }, { text: "Added" }];
  await turn(v, getSession(v.id), "also add a side");
  assert.equal(getCart(v).items.length, 2);
});

test("a new chat never clears a friend's dish as a leftover", async () => {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 3").all() as { id: string }[];
  const host = newUser({ diet: "nonveg" });
  const friend = newUser({ diet: "nonveg" });
  addToCart(host, pick[0].id, 1);
  const g = startGroup(host);
  addGroupItem(g.code, friend, pick[1].id, 1);
  script = [{ tool: ["add_to_cart", { dish_id: pick[2].id, quantity: 1 }] }, { text: "Added" }];
  await turn(host, getSession(host.id), "get me something else");
  const ids = getCart(host).items.map((i: any) => i.dish_id);
  assert.ok(ids.includes(pick[1].id), "friend's dish is still there");
});

test("null filters from the model are dropped instead of failing the tool call", async () => {
  const u = newUser();
  script = [{ tool: ["search_restaurants", { query: "dosa", max_price: null, cuisine: null }] }, { text: "found some" }];
  const t = await turn(u, getSession(u.id), "dosa");
  const r = t.events.find((e) => e.type === "tool_result");
  assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
});

test("searching two dishes at once falls back to either one", () => {
  const u = newUser({ diet: "veg" });
  const both = searchRestaurants(u, { query: "idli upma" } as any);
  assert.ok(both.count > 0);
  assert.ok(both.count >= searchRestaurants(u, { query: "idli" } as any).count);
});

test("if a friend changes the cart before the yes, genie shows a new preview itself and orders nothing", async () => {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 2").all() as { id: string }[];
  const host = newUser({ diet: "nonveg" });
  const friend = newUser({ diet: "nonveg" });
  const s = getSession(host.id);
  addToCart(host, pick[0].id, 1);
  const g = startGroup(host);
  script = [{ tool: ["preview_order", {}] }, { text: "Place it?" }];
  await turn(host, s, "place the order");
  const first = s.pending!.total;
  addGroupItem(g.code, friend, pick[1].id, 1);
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Your friend added something, new total above. Place it?" }];
  const t = await turn(host, s, "yes");
  assert.equal(ordersOf(host.id), 0);
  const p = t.events.filter((e) => e.type === "preview").at(-1)?.preview;
  assert.ok(p && p.total > first, "new preview with the friend's dish");
  script = [{ tool: ["place_order", { confirmation_id: s.pending!.id }] }, { text: "Placed" }];
  await turn(host, s, "yes");
  assert.equal(ordersOf(host.id), 1);
});

test("asking for a dish that's already left in the cart doesn't double it", async () => {
  const d = cheapest();
  const u = newUser();
  addToCart(u, d.id, 1);
  script = [{ tool: ["update_cart_item", { dish_id: d.id, quantity: 2 }] }, { text: "ok" }];
  await turn(u, getSession(u.id), "a dosa under 350");
  assert.equal(getCart(u).items[0].quantity, 1);

  const v = newUser();
  addToCart(v, d.id, 1);
  script = [{ tool: ["update_cart_item", { dish_id: d.id, quantity: 2 }] }, { text: "ok" }];
  await turn(v, getSession(v.id), "make it two");
  assert.equal(getCart(v).items[0].quantity, 2);
});

test("a vague yes can't clear a group cart, an explicit 'clear my items' can", async () => {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 2").all() as { id: string }[];
  const host = newUser({ diet: "nonveg" });
  const friend = newUser({ diet: "nonveg" });
  addToCart(host, pick[0].id, 1);
  const g = startGroup(host);
  addGroupItem(g.code, friend, pick[1].id, 1);
  const s = getSession(host.id);
  script = [{ tool: ["clear_cart", {}] }, { text: "ok" }];
  await turn(host, s, "yes");
  assert.equal(getCart(host).items.length, 2);
  script = [{ tool: ["clear_cart", {}] }, { text: "ok" }];
  await turn(host, s, "clear my items");
  assert.deepEqual(getCart(host).items.map((i: any) => i.dish_id), [pick[1].id]);
});

function groupSetup() {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 3").all() as { id: string }[];
  const host = newUser({ diet: "nonveg" });
  const friend = newUser({ diet: "nonveg" });
  addToCart(host, pick[0].id, 1);
  addToCart(host, pick[2].id, 1);
  const g = startGroup(host);
  addGroupItem(g.code, friend, pick[1].id, 1);
  return { host, friend, pick };
}

test("'clear my items' in a group order is done in code: all host dishes go, friends' stay", async () => {
  const { host, pick } = groupSetup();
  // the model would only remove one dish, the code clears first anyway
  script = [{ tool: ["update_cart_item", { dish_id: pick[0].id, quantity: 0 }] }, { text: "Cleared your items" }];
  const t = await turn(host, getSession(host.id), "clear my items");
  assert.deepEqual(getCart(host).items.map((i: any) => i.dish_id), [pick[1].id]);
  assert.ok(t.events.some((e) => e.type === "tool_call" && e.name === "clear_cart"));
});

test("after a held-back clear_cart, genie can't add a dish nobody asked for in that turn", async () => {
  const { host } = groupSetup();
  const before = getCart(host).total;
  const other = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price DESC LIMIT 1").get() as { id: string };
  script = [{ tool: ["clear_cart", {}] }, { tool: ["add_to_cart", { dish_id: other.id, quantity: 1 }] }, { text: "ok" }];
  await turn(host, getSession(host.id), "yes");
  assert.equal(getCart(host).total, before);
});

test("adding from another restaurant in a group order explains the rule and names the friend's dish", () => {
  const { host } = groupSetup();
  const far = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id != 'R001' AND r.is_open = 1 AND r.city = (SELECT city FROM restaurants WHERE id = 'R001') AND d.veg_type = 'veg' AND d.allergens = '[]' LIMIT 1").get() as { id: string };
  assert.throws(() => addToCart(host, far.id, 1, true), (e: any) => e.code === "group_cart" && /added by/.test(e.message) && /don't offer/.test(e.message));
  assert.equal(getCart(host).items.length, 3, "replace_cart rolled back, nothing removed");
});

test("a bare yes to a list of options doesn't add one of them", async () => {
  const pick = db.prepare("SELECT id FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 2").all() as { id: string }[];
  const u = newUser({ diet: "nonveg" });
  const s = getSession(u.id);
  script = [{ text: "From Chaat Hub 1: Masala Dosa – ₹343, Medu Vada – ₹286, Idli – ₹272. Which one would you like?" }];
  await turn(u, s, "something south indian");
  script = [{ tool: ["add_to_cart", { dish_id: pick[0].id, quantity: 1 }] }, { text: "Which one?" }];
  await turn(u, s, "yes");
  assert.equal(getCart(u).items.length, 0);
  // naming one is fine
  script = [{ tool: ["add_to_cart", { dish_id: pick[0].id, quantity: 1 }] }, { text: "Added" }];
  await turn(u, s, "the medu vada");
  assert.equal(getCart(u).items.length, 1);
  assert.ok(offeredChoices("Which of those dishes would you like to add?"));
  assert.ok(!offeredChoices("Total ₹343 + ₹30 delivery. Shall I place it?"));
});

test("in a group order the rule is in every turn's context", () => {
  const { host } = groupSetup();
  const p = systemPrompt(host, [], getCart(host));
  assert.match(p, /GROUP ORDER IN PROGRESS/);
  assert.match(p, /never offer or promise/);
  assert.doesNotMatch(systemPrompt(newUser(), [], { restaurant: null, items: [], total: 0 }), /GROUP ORDER/);
});

test("promising a cart change with no tool call gets sent back", async () => {
  const { host } = groupSetup();
  const before = getCart(host).total;
  script = [{ text: "Sure! I'll replace the current cart with paneer butter masala. Give me a moment." }, { text: "Only dishes from Chaat Hub 1 can be added to this group order." }];
  const t = await turn(host, getSession(host.id), "get me a paneer butter masala");
  const said = t.events.filter((e) => e.type === "text").map((e) => e.delta).join("");
  const final = t.events.filter((e) => e.type === "text_reset").at(-1)?.text ?? said;
  assert.doesNotMatch(final, /replace the current cart/);
  assert.equal(getCart(host).total, before);
  assert.ok(promisesCartChange("Got it, I'll add it now."));
  assert.ok(!promisesCartChange("Shall I add it? I'll add it once you confirm?"));
});

test("an empty menu search still returns real dishes to suggest", () => {
  const u = newUser({ diet: "veg" });
  const m: any = getMenu(u, "R001", false, { query: "paneer butter masala" });
  assert.equal(m.dishes.length, 0);
  assert.ok(m.alternatives.length > 0 && m.alternatives.every((d: any) => d.safe_for_user));
  assert.equal((getMenu(u, "R001") as any).alternatives, undefined);
});

test("asking for two dishes and getting one gets sent back", async () => {
  const two = db.prepare("SELECT id, name FROM dishes WHERE restaurant_id = 'R001' ORDER BY price LIMIT 2").all() as { id: string; name: string }[];
  const u = newUser({ diet: "nonveg" });
  const msg = `add ${two[0].name} and ${two[1].name}`;
  assert.equal(requestedDishes(msg).length, 2);
  script = [{ tool: ["add_to_cart", { dish_id: two[0].id, quantity: 1 }] }, { text: "Added" }, { tool: ["add_to_cart", { dish_id: two[1].id, quantity: 1 }] }, { text: "Added both" }];
  await turn(u, getSession(u.id), msg);
  assert.equal(getCart(u).items.length, 2);
  assert.deepEqual(requestedDishes("something spicy and under 300"), []);
  assert.deepEqual(requestedDishes("get me a paneer dish and no peanuts"), ["paneer"]);
});

test("editing the cart after a preview needs a new preview", async () => {
  const u = newUser();
  const s = getSession(u.id);
  const d = cheapest();
  script = [{ tool: ["add_to_cart", { dish_id: d.id }] }, { tool: ["preview_order", {}] }, { text: "Place it?" }];
  await turn(u, s, "cheapest at R001");
  const oldId = s.pending!.id;
  script = [{ tool: ["update_cart_item", { dish_id: d.id, quantity: 2 }] }, { tool: ["place_order", { confirmation_id: oldId }] }, { text: "..." }];
  await turn(u, s, "yes make it two");
  assert.equal(ordersOf(u.id), 0);
  assert.equal(s.pending, null);
});

test("POST /api/chat streams events over SSE", async () => {
  process.env.LLM_BASE_URL = llmUrl;
  process.env.LLM_API_KEY = "x";
  const { createApp } = await import("../src/app.js");
  const { createSession } = await import("../src/auth.js");
  const app = createApp().listen(0);
  await new Promise((r) => app.once("listening", r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const u = newUser();
  script = [{ tool: ["add_to_cart", { dish_id: cheapest().id }] }, { text: "Added it. Want me to preview the order?" }];
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${createSession(u.id)}` },
    body: JSON.stringify({ message: "add the cheapest thing from R001" }),
  });
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const types = (await res.text()).split("\n\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)).type);
  assert.deepEqual(types, ["session", "tool_call", "tool_result", "cart", "text", "done"]);
  app.close();
});

test("genie can't empty the cart on its own after a failed add from another city", async () => {
  const u = newUser({ diet: "veg" });
  const mine = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens = '[]' LIMIT 1").get() as { id: string };
  const pune = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Pune' AND r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens = '[]' LIMIT 1").get() as { id: string };
  addToCart(u, mine.id, 1);
  script = [{ tool: ["add_to_cart", { dish_id: pune.id, quantity: 1, replace_cart: true }] }, { tool: ["clear_cart", {}] }, { text: "can't deliver from Pune" }];
  const t = await turn(u, getSession(u.id), "A rice dish, not spicy, in Pune");
  assert.deepEqual(getCart(u).items.map((i: any) => i.dish_id), [mine.id]);
  assert.ok(!t.events.some((e: any) => e.type === "tool_result" && e.name === "clear_cart" && e.ok));
});

test("a yes to genie's own offer to clear does clear a normal cart", async () => {
  const u = newUser();
  addToCart(u, cheapest().id, 1);
  const s = getSession(u.id);
  script = [{ text: "Want me to clear your cart?" }];
  await turn(u, s, "hmm this restaurant is far");
  script = [{ tool: ["clear_cart", {}] }, { text: "done" }];
  await turn(u, s, "yes");
  assert.equal(getCart(u).items.length, 0);
});

test("an emptied address falls back to the city's default location", async () => {
  const { updateProfile } = await import("../src/auth.js");
  const { previewOrder } = await import("../src/services/orders.js");
  let u = newUser({ address: "FC Road" });
  u = updateProfile(u, { address: "   " });
  assert.equal(u.address, null);
  addToCart(u, cheapest().id, 1);
  assert.match(previewOrder(u).deliver_to, /Bengaluru \(default location\)/);
});

test("after a city change, 'place the order' on the emptied cart gets a plain reply, no new dish", async () => {
  const { updateProfile } = await import("../src/auth.js");
  const { clearCart } = await import("../src/services/cart.js");
  let u = newUser();
  addToCart(u, cheapest().id, 1);
  const s = getSession(u.id);
  script = [{ tool: ["preview_order", {}] }, { text: "Shall I place the order?" }];
  await turn(u, s, "get me the cheapest thing");
  assert.ok(s.pending);
  u = updateProfile(u, { city: "Pune" });
  clearCart(u);
  const pune = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Pune' AND r.is_open = 1 LIMIT 1").get() as { id: string };
  script = [{ tool: ["add_to_cart", { dish_id: pune.id, quantity: 1 }] }, { text: "added" }];
  const t = await turn(u, s, "place the order");
  assert.equal(getCart(u).items.length, 0);
  assert.equal(s.pending, null);
  assert.ok(!t.events.some((e: any) => e.type === "tool_call"));
  assert.match(t.events.filter((e: any) => e.type === "text").map((e: any) => e.delta).join(""), /empty.*Pune/);
});

test("add_to_cart from another city stops after the first failure and points to the profile", async () => {
  const u = newUser({ diet: "veg" });
  const pune = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Pune' AND r.is_open = 1 AND d.veg_type = 'veg' AND d.allergens = '[]' LIMIT 2").all() as { id: string }[];
  script = [
    { tool: ["add_to_cart", { dish_id: pune[0].id, quantity: 1 }] },
    { tool: ["add_to_cart", { dish_id: pune[1].id, quantity: 1 }] },
    { text: "let me switch your order to Pune" },
  ];
  const t = await turn(u, getSession(u.id), "A rice dish, not spicy, in Pune");
  assert.equal(t.events.filter((e: any) => e.type === "tool_call" && e.name === "add_to_cart").length, 1);
  assert.match(t.events.filter((e: any) => e.type === "text").map((e: any) => e.delta).join(""), /change your city in the profile/);
  assert.ok(t.events.some((e: any) => e.type === "text_reset" && e.text === ""));
});

test("rain / hot / chilly chips and hints only name dishes that exist", async () => {
  const { WEATHER_CHIPS, WEATHER_HINT } = await import("../src/services/weather.js");
  const has = (w: string) => !!db.prepare("SELECT 1 FROM dishes WHERE lower(name) LIKE ? LIMIT 1").get(`%${w}%`);
  for (const kind of ["rain", "hot", "cold"] as const) {
    assert.equal(WEATHER_CHIPS[kind].length, 2);
    const dishes = WEATHER_HINT[kind].split(":")[1].split(",").map((d) => d.trim().replace(/s$/, ""));
    for (const d of dishes) assert.ok(has(d), `${kind}: "${d}" isn't on any menu`);
  }
  assert.equal(WEATHER_CHIPS.pleasant.length, 0);
});
