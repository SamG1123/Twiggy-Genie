import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { db, tx } from "../db.js";
import { AppError, notFound } from "../errors.js";
import type { User } from "../auth.js";
import { HIGH_VALUE_LIMIT, PREVIEW_TTL_MS, distanceKm, travelMinutes } from "../rules.js";
import { cartHash, getCart } from "./cart.js";
import { getRestaurantRow } from "./catalog.js";

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

// emits "status" with { orderId, userId, status } - used for live tracking later
export const orderEvents = new EventEmitter();

type Warning = { code: "high_value" | "over_budget"; message: string };

export function previewOrder(user: User) {
  const cart = getCart(user);
  if (!cart.items.length || !cart.restaurant) throw new AppError("empty_cart", "Cart is empty");
  if (!cart.restaurant.is_open) throw new AppError("restaurant_closed", `${cart.restaurant.name} is closed and can't take orders`, 422);
  if (cart.issues.length) {
    throw new AppError("cart_has_issues", "Some items can't be ordered: " + cart.issues.join("; "), 422, { issues: cart.issues });
  }

  const warnings: Warning[] = [];
  if (cart.total > HIGH_VALUE_LIMIT) {
    warnings.push({ code: "high_value", message: `₹${cart.total} is over ₹${HIGH_VALUE_LIMIT}, so this needs one more confirmation.` });
  }
  if (cart.total > user.budget) {
    warnings.push({ code: "over_budget", message: `₹${cart.total} is over your usual budget of ₹${user.budget}.` });
  }

  const id = "cnf_" + crypto.randomBytes(12).toString("hex");
  const expiresAt = Date.now() + PREVIEW_TTL_MS;
  db.prepare("INSERT INTO order_previews (id, user_id, cart_hash, total, warnings, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    id, user.id, cartHash(user.id), cart.total, JSON.stringify(warnings), expiresAt,
  );

  return {
    confirmation_id: id,
    expires_at: new Date(expiresAt).toISOString(),
    restaurant: cart.restaurant,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    eta_minutes: cart.eta_minutes!,
    deliver_to: user.address ?? `${user.city} (default location)`,
    warnings,
    requires_acknowledgement: warnings.length > 0,
  };
}

type PreviewRow = { id: string; user_id: number; cart_hash: string; total: number; warnings: string; expires_at: number; used_at: number | null };

export function placeOrder(user: User, confirmationId: string, acknowledgeWarnings = false) {
  return tx(() => {
    const p = db.prepare("SELECT * FROM order_previews WHERE id = ? AND user_id = ?").get(confirmationId, user.id) as PreviewRow | undefined;
    if (!p) throw new AppError("invalid_confirmation", "Unknown confirmation id. Call preview_order first.", 403);
    if (p.used_at) throw new AppError("confirmation_used", "This confirmation id was already used.", 409);
    if (p.expires_at < Date.now()) throw new AppError("confirmation_expired", "Confirmation expired. Call preview_order again.", 410, { user_message: "Preview expired, making a new one" });
    if (p.cart_hash !== cartHash(user.id)) {
      throw new AppError("cart_changed", "Cart changed since the preview. Call preview_order again and re-confirm with the user.", 409, { user_message: "Cart changed since the preview" });
    }
    const warnings: Warning[] = JSON.parse(p.warnings);
    if (warnings.length && !acknowledgeWarnings) {
      throw new AppError("needs_acknowledgement", "This order has warnings the user must explicitly accept: " + warnings.map((w) => w.message).join(" "), 412, { warnings });
    }

    // re-check everything; the world may have changed since the preview
    const cart = getCart(user);
    if (!cart.restaurant || !cart.items.length) throw new AppError("empty_cart", "Cart is empty");
    if (!cart.restaurant.is_open) throw new AppError("restaurant_closed", `${cart.restaurant.name} is closed and can't take orders`, 422);
    if (cart.issues.length) throw new AppError("cart_has_issues", cart.issues.join("; "), 422);

    const r = getRestaurantRow(cart.restaurant.id);
    const travel = travelMinutes(distanceKm(user, r));
    const now = Date.now();
    const res = db
      .prepare(`INSERT INTO orders (user_id, restaurant_id, status, subtotal, delivery_fee, total, address, prep_minutes, travel_minutes, placed_at, status_changed_at)
        VALUES (?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(user.id, r.id, cart.subtotal, cart.delivery_fee, cart.total, user.address ?? user.city, cart.eta_minutes! - travel, travel, now, now);
    const orderId = Number(res.lastInsertRowid);

    const insItem = db.prepare("INSERT INTO order_items (order_id, dish_id, name, price, quantity) VALUES (?, ?, ?, ?, ?)");
    for (const i of cart.items) insItem.run(orderId, i.dish_id, i.name, i.price, i.quantity);
    db.prepare("INSERT INTO order_events (order_id, status, at) VALUES (?, 'PLACED', ?)").run(orderId, now);
    db.prepare("UPDATE order_previews SET used_at = ? WHERE id = ?").run(now, p.id);
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.prepare("UPDATE group_orders SET closed_at = ? WHERE host_user_id = ? AND closed_at IS NULL").run(new Date(now).toISOString(), user.id);

    return getOrder(user, orderId);
  });
}

type OrderRow = {
  id: number; user_id: number; restaurant_id: string; status: OrderStatus; subtotal: number; delivery_fee: number; total: number;
  address: string; prep_minutes: number; travel_minutes: number; placed_at: number; status_changed_at: number;
};

// ---- simulator ----
// 1 "minute" of order time = SIM_SECONDS_PER_MINUTE real seconds (default 2, so a 30 min order takes ~1 min)
const simMs = () => Number(process.env.SIM_SECONDS_PER_MINUTE || 2) * 1000;
// orders sit in PLACED for this many real seconds first, so there's an actual window to hit cancel
// (with the fast clock it used to be ~4s). the restaurant "hasn't accepted yet" during it.
const holdMs = () => Number(process.env.ORDER_HOLD_SECONDS ?? 20) * 1000;
// cancelling works while PLACED or ACCEPTED: the hold, then 2 simulated minutes until PREPARING
export const cancelWindowSeconds = () => Math.round((holdMs() + 2 * simMs()) / 1000);
const simMinutes = (o: OrderRow, now: number) => Math.max(0, now - o.placed_at - holdMs()) / simMs();

function targetStatus(o: OrderRow, now: number): OrderStatus {
  const mins = simMinutes(o, now);
  if (mins >= 2 + o.prep_minutes + o.travel_minutes) return "DELIVERED";
  if (mins >= 2 + o.prep_minutes) return "OUT_FOR_DELIVERY";
  if (mins >= 2) return "PREPARING";
  if (mins >= 1) return "ACCEPTED";
  return "PLACED";
}

function advance(o: OrderRow, now = Date.now()) {
  if (o.status === "CANCELLED" || o.status === "DELIVERED") return;
  const from = STATUSES.indexOf(o.status);
  const to = STATUSES.indexOf(targetStatus(o, now) as (typeof STATUSES)[number]);
  if (to <= from) return;
  tx(() => {
    for (let i = from + 1; i <= to; i++) {
      db.prepare("INSERT INTO order_events (order_id, status, at) VALUES (?, ?, ?)").run(o.id, STATUSES[i], now);
    }
    db.prepare("UPDATE orders SET status = ?, status_changed_at = ? WHERE id = ?").run(STATUSES[to], now, o.id);
  });
  orderEvents.emit("status", { orderId: o.id, userId: o.user_id, status: STATUSES[to] });
}

export function tickSimulator() {
  const active = db.prepare("SELECT * FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED')").all() as OrderRow[];
  for (const o of active) advance(o);
}

export function startSimulator() {
  const t = setInterval(tickSimulator, 1000);
  t.unref();
  return t;
}

// ---- reads / cancel ----

function orderRow(user: User, orderId: number) {
  const o = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, user.id) as OrderRow | undefined;
  if (!o) throw notFound(`Order ${orderId}`);
  return o;
}

export function getOrder(user: User, orderId: number) {
  let o = orderRow(user, orderId);
  advance(o);
  o = orderRow(user, orderId);
  const r = getRestaurantRow(o.restaurant_id);
  const items = db.prepare("SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = ?").all(o.id) as {
    dish_id: string; name: string; price: number; quantity: number;
  }[];
  const events = (db.prepare("SELECT status, at FROM order_events WHERE order_id = ? ORDER BY id").all(o.id) as { status: string; at: number }[]).map(
    (e) => ({ status: e.status, at: new Date(e.at).toISOString() }),
  );

  const totalMins = 2 + o.prep_minutes + o.travel_minutes;
  const elapsed = simMinutes(o, Date.now());
  const done = o.status === "DELIVERED" || o.status === "CANCELLED";

  return {
    order_id: o.id,
    status: o.status,
    restaurant: { id: r.id, name: r.name },
    items,
    subtotal: o.subtotal,
    delivery_fee: o.delivery_fee,
    total: o.total,
    deliver_to: o.address,
    placed_at: new Date(o.placed_at).toISOString(),
    eta_minutes_remaining: done ? 0 : Math.max(1, Math.ceil(totalMins - elapsed)),
    can_cancel: o.status === "PLACED" || o.status === "ACCEPTED",
    timeline: events,
  };
}

export function listOrders(user: User, limit = 20) {
  const ids = db.prepare("SELECT id FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT ?").all(user.id, limit) as { id: number }[];
  return ids.map(({ id }) => getOrder(user, id));
}

export function cancelOrder(user: User, orderId: number) {
  const o = orderRow(user, orderId);
  advance(o);
  const fresh = orderRow(user, orderId);
  if (fresh.status !== "PLACED" && fresh.status !== "ACCEPTED") {
    throw new AppError("cannot_cancel", `Order is ${fresh.status}; it can only be cancelled before the kitchen starts preparing.`, 409);
  }
  const now = Date.now();
  tx(() => {
    db.prepare("UPDATE orders SET status = 'CANCELLED', status_changed_at = ? WHERE id = ?").run(now, o.id);
    db.prepare("INSERT INTO order_events (order_id, status, at) VALUES (?, 'CANCELLED', ?)").run(o.id, now);
  });
  orderEvents.emit("status", { orderId: o.id, userId: user.id, status: "CANCELLED" });
  return getOrder(user, orderId);
}
