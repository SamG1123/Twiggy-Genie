import fs from "node:fs";
import path from "node:path";
import { db, tx } from "./db.js";

const dataDir = process.env.DATA_DIR || path.resolve(import.meta.dirname, "../../data");

type RawRestaurant = {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
};
type RawDish = {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
};

export function seedIfEmpty() {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM restaurants").get() as { n: number };
  if (n > 0) return;

  const restaurants: RawRestaurant[] = JSON.parse(fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8"));
  const dishes: RawDish[] = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"));

  const insR = db.prepare(`INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insD = db.prepare(`INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  tx(() => {
    for (const r of restaurants) {
      insR.run(r.id, r.name, r.city, r.cuisine, r.description ?? "", r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band);
    }
    for (const d of dishes) {
      insD.run(d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level,
        JSON.stringify((d.allergens ?? []).map((a) => a.toLowerCase())), d.price, d.prep_minutes, d.rating);
    }
  });
  console.log(`seeded ${restaurants.length} restaurants, ${dishes.length} dishes`);
}
