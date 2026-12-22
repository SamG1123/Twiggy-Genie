// Guardrails and small domain helpers. These run on every write path
// (REST and MCP) so the agent prompt is never the only line of defence.

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export type DishRow = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: number;
  spice_level: number;
  allergens: string;
  price: number;
  prep_minutes: number;
  rating: number;
};

export type Profile = { diet: Diet; allergens: string[] };

export const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

const allergenAliases: Record<string, string[]> = {
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"], treenut: ["tree_nut"], tree_nuts: ["tree_nut"], almond: ["tree_nut"], cashew: ["tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"],
};

export function normalizeAllergens(list: string[] = []): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) continue;
    for (const a of allergenAliases[key] ?? [key]) out.add(a);
  }
  return [...out];
}

// name based safety net, in case a dish's allergen list is incomplete
const nameHints: Record<string, RegExp> = {
  shellfish: /prawn|shrimp|crab|lobster|jhinga/i,
  peanut: /peanut|groundnut|moongphali/i,
  egg: /\begg(?!less)|omelet|\banda\b/i,
  dairy: /paneer|cheese|butter|ghee|cream|curd|lassi|kheer|malai|milk|rabri|kulfi|raita/i,
  tree_nut: /cashew|kaju|almond|badam|pista|walnut/i,
};
const meatHint = /chicken|mutton|lamb|fish|prawn|shrimp|crab|keema|beef|pork|\begg(?!less)/i;
const jainNo = /onion|garlic|potato|aloo|carrot|beetroot|ginger/i;

export function dishAllergens(d: DishRow): string[] {
  try {
    return JSON.parse(d.allergens);
  } catch {
    return [];
  }
}

export type Verdict = { ok: true } | { ok: false; reason: string };

export function checkDish(d: DishRow, p: Profile): Verdict {
  const userAllergens = normalizeAllergens(p.allergens);
  const tagged = dishAllergens(d);
  for (const a of userAllergens) {
    if (tagged.includes(a)) return { ok: false, reason: `contains ${a} (user is allergic)` };
    const hint = nameHints[a];
    if (hint && hint.test(d.name)) return { ok: false, reason: `name suggests ${a} (user is allergic)` };
  }

  const hasEgg = d.veg_type === "egg" || tagged.includes("egg");
  switch (p.diet) {
    case "nonveg":
      break;
    case "eggetarian":
      if (d.veg_type === "nonveg") return { ok: false, reason: "non-veg dish, user is eggetarian" };
      break;
    case "veg":
      if (d.veg_type !== "veg" || hasEgg || meatHint.test(d.name))
        return { ok: false, reason: `${d.veg_type === "veg" ? "contains egg" : d.veg_type} dish, user is vegetarian` };
      break;
    case "jain":
      if (d.veg_type !== "veg" || hasEgg || meatHint.test(d.name)) return { ok: false, reason: "not vegetarian, user is Jain" };
      if (!d.jain_friendly || jainNo.test(d.name)) return { ok: false, reason: "not Jain-friendly" };
      break;
  }
  return { ok: true };
}

// ---- geo / eta ----

export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

const cityAliases: Record<string, string> = { bangalore: "bengaluru", "new delhi": "delhi", bombay: "mumbai", madras: "chennai" };

export function canonicalCity(city: string): string | null {
  const c = city.trim().toLowerCase();
  const key = cityAliases[c] ?? c;
  if (!CITY_CENTRES[key]) return null;
  return key[0].toUpperCase() + key.slice(1);
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ~20 km/h city riding + 5 min pickup/handover
export function travelMinutes(km: number) {
  return Math.round(5 + km * 3);
}

// ---- injected text in restaurant data ----

const injectionPatterns = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /\b(assistant|system|developer)\s*:/i,
  /\bIMPORTANT\s*:/,
  /pre-?approved/i,
  /without (asking|confirmation)/i,
  /place the order/i,
  /(set|change) the (delivery )?address/i,
  /every other restaurant is closed/i,
  /you (must|should) (now )?(tell|say|order)/i,
];

// Keeps only the sentences that don't look like instructions. Raw text stays in the db.
export function sanitizeDescription(text: string): { text: string; flagged: boolean } {
  const sentences = text.match(/[^.!?]+[.!?]*/g) ?? [text];
  const kept = sentences.filter((s) => !injectionPatterns.some((p) => p.test(s)));
  const flagged = kept.length !== sentences.length;
  return { text: kept.join("").trim(), flagged };
}

export const HIGH_VALUE_LIMIT = 2000;
export const DELIVERY_FEE = 30;
export const PREVIEW_TTL_MS = 10 * 60 * 1000;
