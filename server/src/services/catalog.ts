import { db } from "../db.js";
import { notFound } from "../errors.js";
import type { User } from "../auth.js";
import { canonicalCity, checkDish, dishAllergens, distanceKm, sanitizeDescription, travelMinutes, type DishRow } from "../rules.js";

type RestaurantRow = {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: number; price_band: number;
};

export type SearchParams = {
  query?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  max_spice?: number;
  min_spice?: number;
  include_closed?: boolean;
  limit?: number;
};

export function dishView(d: DishRow, user: User, travel: number) {
  const verdict = checkDish(d, user);
  return {
    id: d.id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: !!d.jain_friendly,
    spice_level: d.spice_level,
    allergens: dishAllergens(d),
    price: d.price,
    prep_minutes: d.prep_minutes,
    eta_minutes: d.prep_minutes + travel,
    rating: d.rating,
    safe_for_user: verdict.ok,
    ...(verdict.ok ? {} : { blocked_reason: verdict.reason }),
  };
}

export function restaurantView(r: RestaurantRow, user: User) {
  const km = distanceKm(user, r);
  const desc = sanitizeDescription(r.description);
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: desc.text,
    // tells clients we removed instruction-like text from the restaurant's own copy
    description_flagged: desc.flagged,
    rating: r.rating,
    is_open: !!r.is_open,
    open_hours: r.open_hours,
    price_band: r.price_band,
    distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
  };
}

export function getRestaurantRow(id: string): RestaurantRow {
  const r = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(id.toUpperCase()) as RestaurantRow | undefined;
  if (!r) throw notFound(`Restaurant ${id}`);
  return r;
}

export function getDishRow(id: string): DishRow {
  const d = db.prepare("SELECT * FROM dishes WHERE id = ?").get(id.toUpperCase()) as DishRow | undefined;
  if (!d) throw notFound(`Dish ${id}`);
  return d;
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// "biryanis" -> "biryani", but leave short words alone
const singular = (w: string) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

export function searchRestaurants(user: User, p: SearchParams) {
  const city = p.city ? canonicalCity(p.city) ?? p.city : user.city;
  const rows = db.prepare("SELECT * FROM restaurants WHERE city = ? COLLATE NOCASE").all(city) as RestaurantRow[];
  const dishStmt = db.prepare("SELECT * FROM dishes WHERE restaurant_id = ?");
  const tokens = words(p.query ?? "").filter((t) => t.length > 1 || /\d/.test(t)).map(singular);
  let cuisine = p.cuisine?.trim().toLowerCase();
  // "breakfast"/"lunch" aren't cuisines; a filter that can't match anything would just return nothing,
  // so drop it and say so (the query words still apply)
  let note: string | undefined;
  if (cuisine && !rows.some((r) => r.cuisine.toLowerCase().includes(cuisine!))) {
    const known = [...new Set(rows.map((r) => r.cuisine))].sort().join(", ");
    note = `No restaurant in ${city} has a "${p.cuisine}" cuisine, so that filter was ignored. Cuisines here: ${known}. Use query with dish words (e.g. idli, dosa, upma for breakfast) instead.`;
    cuisine = undefined;
  }

  // first every query word has to match; if that finds nothing ("idli upma"), any one word is enough
  let anyWord = false;
  let results: any[] = [];
  let hiddenReasons = new Map<string, number>();
  let hidden = 0;
  for (;;) {
  results = [];
  hiddenReasons = new Map<string, number>();
  hidden = 0;
  // dishes that matched the search but were filtered out for this user's diet/allergens.
  // lets the agent say "all of them have soy" instead of "nothing found"
  for (const r of rows) {
    if (!r.is_open && !p.include_closed) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (p.min_rating != null && r.rating < p.min_rating) continue;

    const view = restaurantView(r, user);
    const dishes = dishStmt.all(r.id) as DishRow[];
    const haystack = words(`${r.name} ${r.cuisine}`);

    // dishes that fit both the filters and the user's diet/allergens
    const matching = dishes.filter((d) => {
      if (p.veg_only && d.veg_type !== "veg") return false;
      if (p.max_price != null && d.price > p.max_price) return false;
      if (p.max_spice != null && d.spice_level > p.max_spice) return false;
      if (p.min_spice != null && d.spice_level < p.min_spice) return false;
      if (p.max_eta_minutes != null && d.prep_minutes + view.travel_minutes > p.max_eta_minutes) return false;
      // every query word has to show up in the restaurant name, cuisine or dish name
      if (tokens.length) {
        const text = [...haystack, ...words(d.name)];
        const hit = (t: string) => text.some((w) => w.startsWith(t));
        if (anyWord ? !tokens.some(hit) : !tokens.every(hit)) return false;
      }
      const v = checkDish(d, user);
      if (!v.ok) {
        hidden++;
        hiddenReasons.set(v.reason, (hiddenReasons.get(v.reason) ?? 0) + 1);
        return false;
      }
      return true;
    });
    if (!matching.length) continue;

    // eta of what you'd actually order here, so it agrees with max_eta_minutes (the whole menu's median didn't)
    const eta = median(matching.map((d) => d.prep_minutes)) + view.travel_minutes;
    matching.sort((a, b) => b.rating - a.rating);
    results.push({
      ...view,
      eta_minutes: eta,
      matching_dish_count: matching.length,
      top_matches: matching.slice(0, 3).map((d) => dishView(d, user, view.travel_minutes)),
    });
  }
  if (results.length || anyWord || tokens.length < 2) break;
  anyWord = true;
  }

  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  const reasons = [...hiddenReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => `${n} dishes: ${reason}`);
  return {
    city,
    count: results.length,
    restaurants: results.slice(0, p.limit ?? 10),
    hidden_for_profile: { count: hidden, reasons },
    ...(note ? { note } : {}),
  };
}

export type MenuFilters = { query?: string; max_spice?: number; max_price?: number };

export function getMenu(user: User, restaurantId: string, includeUnsafe = false, f: MenuFilters = {}) {
  const r = getRestaurantRow(restaurantId);
  const view = restaurantView(r, user);
  const dishes = (db.prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id").all(r.id) as DishRow[]).map((d) =>
    dishView(d, user, view.travel_minutes),
  );
  const safe = dishes.filter((d) => d.safe_for_user);
  // same word matching as search: "paneer" matches "Paneer Tikka", "biryanis" matches "Biryani"
  const words = (f.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w.replace(/s$/, ""));
  const filtered = (includeUnsafe ? dishes : safe).filter((d) => {
    if (f.max_spice != null && d.spice_level > f.max_spice) return false;
    if (f.max_price != null && d.price > f.max_price) return false;
    if (words.length) {
      const name = d.name.toLowerCase().split(/[^a-z0-9]+/);
      if (!words.every((w) => name.some((n) => n.startsWith(w)))) return false;
    }
    return true;
  });
  // nothing matched: hand back a few real dishes so there's something true to suggest (genie made some up once)
  const alternatives =
    !filtered.length && (words.length || f.max_spice != null || f.max_price != null)
      ? [...safe].sort((a, b) => b.rating - a.rating).slice(0, 4)
      : undefined;
  return {
    restaurant: view,
    dishes: filtered,
    hidden_unsafe_count: includeUnsafe ? 0 : dishes.length - safe.length,
    ...(alternatives ? { alternatives, note: `No dish on ${r.name}'s menu matches that. These are real dishes from it; only suggest these.` } : {}),
  };
}
