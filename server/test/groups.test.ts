// Group orders: friends add to the host's cart from a link, each dish checked against whoever added it.
process.env.DB_FILE = ":memory:";

import { test, before } from "node:test";
import assert from "node:assert/strict";

const { seedIfEmpty } = await import("../src/seed.js");
const { createUser } = await import("../src/auth.js");
const { getCart, addToCart, setQuantity, clearCart } = await import("../src/services/cart.js");
const { previewOrder, placeOrder } = await import("../src/services/orders.js");
const { startGroup, getGroup, addGroupItem, removeGroupItem, closeGroup } = await import("../src/services/groups.js");

// R001 (Bengaluru): D0002 non-veg no allergens, D0010 veg with peanut, D0001 veg no allergens
before(() => seedIfEmpty());

let n = 0;
const user = (p: object) => createUser(`grp${n++}@t.dev`, null, { city: "Bengaluru", budget: 5000, ...p });

function setup() {
  const host = user({ name: "Asha", diet: "veg", allergens: [] });
  const friend = user({ name: "Ravi", diet: "nonveg", allergens: ["peanut"] });
  addToCart(host, "D0001", 1);
  const g = startGroup(host);
  return { host, friend, g };
}

test("a non-veg friend can add chicken to a veg host's group cart, and it can be ordered", () => {
  const { host, friend, g } = setup();
  assert.match(g.share_url, /\/g\//);
  const v = addGroupItem(g.code, friend, "D0002", 1);
  assert.equal(v.items.length, 2);
  assert.equal(v.items.find((i) => i.dish_id === "D0002")!.added_by, "Ravi");

  const cart = getCart(host);
  assert.deepEqual(cart.issues, []);
  const p = previewOrder(host);
  const o = placeOrder(host, p.confirmation_id, true);
  assert.equal(o.items.length, 2);
  // group closes once the order goes through
  assert.throws(() => addGroupItem(g.code, friend, "D0001"), /closed/);
});

test("a friend can't add something they're allergic to, even if the host could eat it", () => {
  const { friend, g } = setup();
  assert.throws(() => addGroupItem(g.code, friend, "D0010"), /peanut/i);
});

test("replace_cart starts a fresh cart even from the same restaurant", () => {
  const u = user({ diet: "veg", allergens: [] });
  addToCart(u, "D0001", 2);
  const c = addToCart(u, "D0010", 1, true);
  assert.deepEqual(c.items.map((i) => [i.dish_id, i.quantity]), [["D0010", 1]]);
});

test("replace_cart in a group order keeps the friends' dishes", () => {
  const host = user({ diet: "nonveg", allergens: [] });
  const friend = user({ diet: "nonveg", allergens: [] });
  addToCart(host, "D0001", 1);
  const g = startGroup(host);
  addGroupItem(g.code, friend, "D0002", 1);
  const c = addToCart(host, "D0010", 1, true);
  assert.deepEqual(c.items.map((i) => i.dish_id).sort(), ["D0002", "D0010"]);
  assert.ok(c.items.find((i) => i.dish_id === "D0002")!.added_by);
});

test("the host can't clear or remove a friend's dish", () => {
  const host = user({ diet: "nonveg", allergens: [] });
  const friend = user({ diet: "nonveg", allergens: [] });
  addToCart(host, "D0001", 1);
  const g = startGroup(host);
  addGroupItem(g.code, friend, "D0002", 1);
  const c: any = clearCart(host);
  assert.deepEqual(c.items.map((i: any) => i.dish_id), ["D0002"]);
  assert.match(c.note, /kept what friends added/);
  assert.throws(() => setQuantity(host, "D0002", 0), /Only they can remove it/);
  assert.equal(setQuantity(host, "D0002", 2).items[0].quantity, 2);
});

test("the host's own rules still apply to the host", () => {
  const { host } = setup();
  assert.throws(() => addToCart(host, "D0002"), /veg/i);
});

test("everything comes from the group's restaurant", () => {
  const { friend, g } = setup();
  assert.throws(() => addGroupItem(g.code, friend, "D0606"), (e: any) => e.code === "wrong_restaurant");
  assert.throws(() => addGroupItem(g.code, friend, "D0026"), (e: any) => e.code === "out_of_area"); // Mumbai
});

test("a friend adding after the preview kills the old confirmation id", () => {
  const { host, friend, g } = setup();
  const p = previewOrder(host);
  addGroupItem(g.code, friend, "D0002", 1);
  assert.throws(() => placeOrder(host, p.confirmation_id, true), (e: any) => e.code === "cart_changed");
  const p2 = previewOrder(host);
  assert.ok(placeOrder(host, p2.confirmation_id, true).order_id);
});

test("friends can only remove their own dishes; the host can change a friend's quantity", () => {
  const { host, friend, g } = setup();
  addGroupItem(g.code, friend, "D0002", 1);
  assert.throws(() => removeGroupItem(g.code, friend, "D0001"), /only remove/);
  // host bumping the friend's chicken is checked against the friend, so it's allowed
  assert.equal(setQuantity(host, "D0002", 2).items.find((i) => i.dish_id === "D0002")!.quantity, 2);
  removeGroupItem(g.code, friend, "D0002");
  assert.equal(getGroup(g.code, friend).items.length, 1);
});

test("only the host can close the group, and links can't be guessed into", () => {
  const { host, friend, g } = setup();
  assert.throws(() => closeGroup(g.code, friend), /host/);
  closeGroup(g.code, host);
  assert.throws(() => getGroup(g.code, friend), /closed/);
  assert.throws(() => getGroup("nope", friend), /doesn't exist/);
});
