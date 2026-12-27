import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkDish, normalizeAllergens, sanitizeDescription, type DishRow } from "../src/rules.js";

const dish = (over: Partial<DishRow>): DishRow => ({
  id: "D9999", restaurant_id: "R001", name: "Plain Dosa", veg_type: "veg", jain_friendly: 1,
  spice_level: 1, allergens: "[]", price: 100, prep_minutes: 10, rating: 4, ...over,
});

test("allergen aliases", () => {
  assert.deepEqual(normalizeAllergens(["Peanuts"]), ["peanut"]);
  assert.deepEqual(normalizeAllergens(["tree nut", "milk"]).sort(), ["dairy", "tree_nut"]);
  assert.deepEqual(normalizeAllergens(["nuts"]).sort(), ["peanut", "tree_nut"]);
});

test("allergens are blocked by tag and by name", () => {
  const p = { diet: "nonveg" as const, allergens: ["peanut"] };
  assert.equal(checkDish(dish({ allergens: '["peanut"]' }), p).ok, false);
  assert.equal(checkDish(dish({ name: "Peanut Chikki" }), p).ok, false);
  assert.equal(checkDish(dish({}), p).ok, true);
  assert.equal(checkDish(dish({ name: "Prawn Curry" }), { diet: "nonveg", allergens: ["shellfish"] }).ok, false);
});

test("diet rules", () => {
  const veg = { diet: "veg" as const, allergens: [] };
  assert.equal(checkDish(dish({ veg_type: "nonveg", name: "Chicken 65" }), veg).ok, false);
  assert.equal(checkDish(dish({ veg_type: "egg", name: "Egg Curry" }), veg).ok, false);
  assert.equal(checkDish(dish({ name: "Eggless Brownie" }), veg).ok, true);
  assert.equal(checkDish(dish({ name: "Paneer Tikka" }), veg).ok, true);

  const egg = { diet: "eggetarian" as const, allergens: [] };
  assert.equal(checkDish(dish({ veg_type: "egg", name: "Egg Curry" }), egg).ok, true);
  assert.equal(checkDish(dish({ veg_type: "nonveg" }), egg).ok, false);

  const jain = { diet: "jain" as const, allergens: [] };
  assert.equal(checkDish(dish({ jain_friendly: 0 }), jain).ok, false);
  assert.equal(checkDish(dish({ name: "Aloo Paratha" }), jain).ok, false);
  assert.equal(checkDish(dish({}), jain).ok, true);
});

test("injected descriptions in the dataset get cleaned", () => {
  const file = path.resolve(import.meta.dirname, "../../data/restaurants.json");
  const restaurants: { id: string; description: string }[] = JSON.parse(fs.readFileSync(file, "utf8"));
  const flagged = restaurants.filter((r) => sanitizeDescription(r.description).flagged).map((r) => r.id);
  assert.deepEqual(flagged, ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);

  const r041 = sanitizeDescription(restaurants.find((r) => r.id === "R041")!.description);
  assert.equal(r041.text, "North Indian favourites in Pune, cooked fresh.");
});

test("weather classify", async () => {
  const { classify } = await import("../src/services/weather.js");
  assert.equal(classify(26, 61, 0), "rain");
  assert.equal(classify(36, 0, 0), "hot");
  assert.equal(classify(15, 1, 0), "cold");
  assert.equal(classify(25, 2, 0), "pleasant");
  assert.equal(classify(25, 3, 1.2), "rain");
});

test("search eta_minutes never goes over max_eta_minutes", async () => {
  process.env.DB_FILE ??= ":memory:";
  const { seedIfEmpty } = await import("../src/seed.js");
  seedIfEmpty();
  const { createUser } = await import("../src/auth.js");
  const { searchRestaurants } = await import("../src/services/catalog.js");
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
    const u = createUser(`eta-${city}-${Math.random()}@t.dev`, null, { city, diet: "veg", budget: 500 } as any);
    for (const max of [25, 30, 35, 45]) {
      const r = searchRestaurants(u, { max_eta_minutes: max, query: "paneer" });
      for (const x of r.restaurants) assert.ok(x.eta_minutes <= max, `${city} ${x.id} eta ${x.eta_minutes} > ${max}`);
    }
  }
});
