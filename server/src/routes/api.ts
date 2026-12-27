import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { bearer, createSession, createUser, login, revokeToken, requireUser, updateProfile } from "../auth.js";
import { AppError } from "../errors.js";
import { db } from "../db.js";
import { evalTokenInput, loginInput, profileInput, searchQuery, signupInput } from "../schemas.js";
import { getMenu, searchRestaurants } from "../services/catalog.js";
import { addToCart, clearCart, getCart, setQuantity } from "../services/cart.js";
import { cancelOrder, getOrder, listOrders, placeOrder, previewOrder } from "../services/orders.js";
import { getWeather, lastWeatherError, WEATHER_CHIPS } from "../services/weather.js";
import { addGroupItem, closeGroup, getGroup, removeGroupItem, startGroup } from "../services/groups.js";

const router = Router();

// tiny wrapper so handlers can just return a value or throw
const h = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(fn(req));
  } catch (e) {
    next(e);
  }
};

const num = z.coerce.number();
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

// ---- auth ----

router.post("/auth/signup", h((req) => {
  const { email, password, ...profile } = signupInput.parse(req.body);
  const user = createUser(email, password, profile);
  return { token: createSession(user.id), user };
}));

router.post("/auth/login", h((req) => {
  const { email, password } = loginInput.parse(req.body);
  const user = login(email, password);
  return { token: createSession(user.id), user };
}));

router.post("/auth/logout", h((req) => {
  const t = bearer(req);
  if (t) revokeToken(t);
  return { ok: true };
}));

// creates a throwaway user with the given profile; token works for /mcp and /api
router.post("/eval/token", h((req) => {
  const p = evalTokenInput.parse(req.body ?? {});
  const email = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@eval.twiggy.local`;
  // short, readable, and not already taken (two "Guest 427"s in one group order would be confusing)
  let name = "";
  for (let i = 0; i < 20 && (!name || db.prepare("SELECT 1 FROM users WHERE name = ?").get(name)); i++) {
    name = `Guest ${Math.floor((i < 10 ? 100 : 1000) + Math.random() * (i < 10 ? 900 : 9000))}`;
  }
  const user = createUser(email, null, { ...p, name, budget: Math.round(p.budget) }, true);
  return { token: createSession(user.id), user_id: user.id };
}));

// ---- everything below needs a user ----
router.use(requireUser);

router.get("/me", h((req) => req.user));

// weather for the user's city + a couple of chips for the welcome screen (null if open-meteo is down)
router.get("/weather", (req, res, next) => {
  const u = req.user!;
  getWeather(u.city, u.lat, u.lng)
    .then((weather) => res.json({ weather, chips: weather ? WEATHER_CHIPS[weather.kind] : [], ...(weather ? {} : { reason: lastWeatherError ?? "off" }) }))
    .catch(next);
});
router.patch("/me", h((req) => {
  const before = req.user!;
  const after = updateProfile(before, profileInput.parse(req.body));
  // moved city: the old cart's restaurant can't deliver here any more, so drop your own dishes from it
  if (after.city !== before.city) clearCart(after);
  return after;
}));

router.get("/restaurants", h((req) => {
  const q = req.query;
  const params = searchQuery.parse({
    ...q,
    veg_only: q.veg_only ? bool.parse(q.veg_only) : undefined,
    include_closed: q.include_closed ? bool.parse(q.include_closed) : undefined,
    ...Object.fromEntries(
      ["max_price", "min_rating", "max_eta_minutes", "min_spice", "max_spice", "limit"]
        .filter((k) => q[k] != null)
        .map((k) => [k, num.parse(q[k])]),
    ),
  });
  return searchRestaurants(req.user!, params);
}));

// same optional filters as the get_menu MCP tool
const optNum = (v: unknown) => (v == null || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v));
router.get(
  "/restaurants/:id/menu",
  h((req) =>
    getMenu(req.user!, String(req.params.id), req.query.include_unsafe === "true", {
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      max_spice: optNum(req.query.max_spice),
      max_price: optNum(req.query.max_price),
    }),
  ),
);

router.get("/cart", h((req) => getCart(req.user!)));
router.post("/cart/items", h((req) => {
  const b = z.object({ dish_id: z.string(), quantity: z.number().int().default(1), replace_cart: z.boolean().default(false) }).parse(req.body);
  return addToCart(req.user!, b.dish_id, b.quantity, b.replace_cart);
}));
router.patch("/cart/items/:dishId", h((req) => {
  const b = z.object({ quantity: z.number().int() }).parse(req.body);
  return setQuantity(req.user!, String(req.params.dishId), b.quantity);
}));
router.delete("/cart/items/:dishId", h((req) => setQuantity(req.user!, String(req.params.dishId), 0)));
router.delete("/cart", h((req) => clearCart(req.user!)));

// ---- group orders: host starts one, friends add from the shared link (they need to be logged in) ----
router.post("/groups", h((req) => {
  const b = z.object({ restaurant_id: z.string().optional() }).parse(req.body ?? {});
  return startGroup(req.user!, b.restaurant_id);
}));
router.get("/groups/:code", h((req) => getGroup(String(req.params.code), req.user!)));
router.post("/groups/:code/items", h((req) => {
  const b = z.object({ dish_id: z.string(), quantity: z.number().int().default(1) }).parse(req.body);
  return addGroupItem(String(req.params.code), req.user!, b.dish_id, b.quantity);
}));
router.delete("/groups/:code/items/:dishId", h((req) => removeGroupItem(String(req.params.code), req.user!, String(req.params.dishId))));
router.delete("/groups/:code", h((req) => closeGroup(String(req.params.code), req.user!)));

router.post("/orders/preview", h((req) => previewOrder(req.user!)));
router.post("/orders", h((req) => {
  const b = z.object({ confirmation_id: z.string(), acknowledge_warnings: z.boolean().default(false) }).parse(req.body);
  return placeOrder(req.user!, b.confirmation_id, b.acknowledge_warnings);
}));
router.get("/orders", h((req) => listOrders(req.user!)));
router.get("/orders/:id", h((req) => getOrder(req.user!, num.parse(req.params.id))));
router.post("/orders/:id/cancel", h((req) => cancelOrder(req.user!, num.parse(req.params.id))));

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
  } else if (err instanceof z.ZodError) {
    res.status(400).json({ error: "bad_request", message: "Invalid input", details: err.issues });
  } else {
    console.error(err);
    res.status(500).json({ error: "internal", message: "Something went wrong" });
  }
}

export default router;
