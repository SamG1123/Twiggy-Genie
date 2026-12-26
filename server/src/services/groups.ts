// Group orders. The host shares a link, friends open it, log in and add dishes into the host's cart.
// Every dish is checked against the profile of whoever added it. Checkout is still the host's normal
// preview -> yes -> place, and a friend adding something after a preview changes the cart hash, so the
// old confirmation id stops working and the host has to look at the new total.
import crypto from "node:crypto";
import { db, tx } from "../db.js";
import { AppError } from "../errors.js";
import { getUser, type User } from "../auth.js";
import { assertCanAdd, getCart } from "./cart.js";
import { getDishRow, getRestaurantRow } from "./catalog.js";

const GROUP_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_QTY = 50;
export const WEB_URL = (process.env.WEB_URL || "https://twiggy-genie-sigma-seven.vercel.app").replace(/\/$/, "");

type GroupRow = { code: string; host_user_id: number; restaurant_id: string | null; created_at: string; expires_at: string; closed_at: string | null };

const displayName = (u: User) => u.name || u.email.split("@")[0];

function openGroup(code: string): GroupRow {
  const g = db.prepare("SELECT * FROM group_orders WHERE code = ?").get(code) as GroupRow | undefined;
  if (!g) throw new AppError("group_not_found", "That group link doesn't exist", 404);
  if (g.closed_at) throw new AppError("group_closed", "This group order is already closed", 410);
  if (Date.parse(g.expires_at) < Date.now()) throw new AppError("group_expired", "This group link has expired", 410);
  return g;
}

// the cart decides the restaurant once it has items, otherwise whatever the host picked when starting
function groupRestaurant(g: GroupRow, host: User) {
  return getCart(host).restaurant?.id ?? g.restaurant_id;
}

function view(g: GroupRow, viewer: User) {
  const host = getUser(g.host_user_id)!;
  const cart = getCart(host);
  const rid = groupRestaurant(g, host);
  const r = rid ? getRestaurantRow(rid) : null;
  const mine = new Set(
    (db.prepare("SELECT dish_id FROM cart_items WHERE user_id = ? AND added_by = ?").all(host.id, viewer.id) as { dish_id: string }[]).map((x) => x.dish_id),
  );
  return {
    code: g.code,
    share_url: `${WEB_URL}/g/${g.code}`,
    expires_at: g.expires_at,
    is_host: viewer.id === host.id,
    host: { name: displayName(host), city: host.city },
    restaurant: r ? { id: r.id, name: r.name, is_open: !!r.is_open } : null,
    // the host's address stays private, friends just see what's in the cart
    items: cart.items.map((i) => ({ ...i, added_by: i.added_by ?? displayName(host), mine: viewer.id === host.id ? !i.added_by : mine.has(i.dish_id) })),
    subtotal: cart.subtotal,
    total: cart.total,
    issues: cart.issues,
  };
}

export function startGroup(host: User, restaurantId?: string) {
  const existing = db
    .prepare("SELECT * FROM group_orders WHERE host_user_id = ? AND closed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
    .get(host.id, new Date().toISOString()) as GroupRow | undefined;
  const cartRestaurant = getCart(host).restaurant?.id;
  if (restaurantId) {
    const r = getRestaurantRow(restaurantId);
    if (cartRestaurant && cartRestaurant !== r.id) {
      throw new AppError("cart_conflict", `Your cart already has food from ${cartRestaurant}. Clear it first to start a group order from ${r.name}.`, 409);
    }
    if (r.city.toLowerCase() !== host.city.toLowerCase()) throw new AppError("out_of_area", `${r.name} is in ${r.city}, you're in ${host.city}`, 422);
  }
  if (existing) {
    if (restaurantId) db.prepare("UPDATE group_orders SET restaurant_id = ? WHERE code = ?").run(restaurantId, existing.code);
    return view({ ...existing, restaurant_id: restaurantId ?? existing.restaurant_id }, host);
  }
  const code = crypto.randomBytes(5).toString("hex");
  const now = new Date();
  db.prepare("INSERT INTO group_orders (code, host_user_id, restaurant_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(
    code, host.id, restaurantId ?? cartRestaurant ?? null, now.toISOString(), new Date(now.getTime() + GROUP_TTL_MS).toISOString(),
  );
  return view(openGroup(code), host);
}

export function getGroup(code: string, viewer: User) {
  return view(openGroup(code), viewer);
}

export function addGroupItem(code: string, friend: User, dishId: string, quantity = 1) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
    throw new AppError("bad_quantity", `Quantity must be between 1 and ${MAX_QTY}`);
  }
  const g = openGroup(code);
  const host = getUser(g.host_user_id)!;
  const d = getDishRow(dishId);
  // the friend's own diet + allergens, but it's delivered to the host's city
  assertCanAdd(friend, d, host.city);

  tx(() => {
    const rid = groupRestaurant(g, host);
    if (rid && rid !== d.restaurant_id) {
      throw new AppError("wrong_restaurant", `This group order is from ${getRestaurantRow(rid).name}, pick something from there`, 409);
    }
    const row = db.prepare("SELECT quantity, added_by FROM cart_items WHERE user_id = ? AND dish_id = ?").get(host.id, d.id) as
      | { quantity: number; added_by: number | null }
      | undefined;
    const qty = (row?.quantity ?? 0) + quantity;
    if (qty > MAX_QTY) throw new AppError("bad_quantity", `Max ${MAX_QTY} of one dish`);
    if (row) {
      // same dish someone else already added: just bump it, it stays credited to them
      db.prepare("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?").run(qty, host.id, d.id);
    } else {
      db.prepare("INSERT INTO cart_items (user_id, dish_id, quantity, added_by) VALUES (?, ?, ?, ?)").run(
        host.id, d.id, qty, friend.id === host.id ? null : friend.id,
      );
    }
  });
  return view(g, friend);
}

export function removeGroupItem(code: string, friend: User, dishId: string) {
  const g = openGroup(code);
  const res = db
    .prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ? AND (added_by = ? OR (? = user_id AND added_by IS NULL))")
    .run(g.host_user_id, dishId, friend.id, friend.id);
  if (!res.changes) throw new AppError("not_yours", "You can only remove dishes you added", 403);
  return view(g, friend);
}

export function closeGroup(code: string, host: User) {
  const g = openGroup(code);
  if (g.host_user_id !== host.id) throw new AppError("not_host", "Only the host can close the group", 403);
  db.prepare("UPDATE group_orders SET closed_at = ? WHERE code = ?").run(new Date().toISOString(), code);
  return { code, closed: true };
}
