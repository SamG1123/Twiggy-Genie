import crypto from "node:crypto";
import { db, tx } from "../db.js";
import { AppError } from "../errors.js";
import { getUser, type User } from "../auth.js";
import { checkDish, distanceKm, travelMinutes, DELIVERY_FEE, type DishRow } from "../rules.js";
import { getDishRow, getRestaurantRow } from "./catalog.js";

const MAX_QTY = 50;

type CartRow = DishRow & { quantity: number; added_by: number | null };

function cartRows(userId: number): CartRow[] {
  return db
    .prepare(`SELECT d.*, c.quantity, c.added_by FROM cart_items c JOIN dishes d ON d.id = c.dish_id
      WHERE c.user_id = ? ORDER BY c.added_at, d.id`)
    .all(userId) as CartRow[];
}

export function cartHash(userId: number) {
  const sig = cartRows(userId).map((r) => `${r.id}x${r.quantity}`).join(",");
  return crypto.createHash("sha256").update(sig).digest("hex");
}

export function getCart(user: User) {
  const rows = cartRows(user.id);
  if (!rows.length) {
    return { restaurant: null, items: [], item_count: 0, subtotal: 0, delivery_fee: 0, total: 0, eta_minutes: null, issues: [] as string[] };
  }

  const r = getRestaurantRow(rows[0].restaurant_id);
  const travel = travelMinutes(distanceKm(user, r));
  const issues: string[] = [];
  if (!r.is_open) issues.push(`${r.name} is closed right now`);

  const items = rows.map((d) => {
    // a friend's dish in a group order is checked against the friend's diet/allergens, not the host's
    const friend = d.added_by && d.added_by !== user.id ? getUser(d.added_by) : null;
    const v = checkDish(d, friend ?? user);
    if (!v.ok) issues.push(`${d.name}: ${v.reason}`);
    return {
      dish_id: d.id, name: d.name, price: d.price, quantity: d.quantity, line_total: d.price * d.quantity,
      spice_level: d.spice_level, veg_type: d.veg_type,
      added_by: friend ? (friend.name || friend.email.split("@")[0]) : null,
    };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const prep = Math.max(...rows.map((d) => d.prep_minutes));

  return {
    restaurant: { id: r.id, name: r.name, is_open: !!r.is_open },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee: DELIVERY_FEE,
    total: subtotal + DELIVERY_FEE,
    eta_minutes: prep + travel,
    issues,
  };
}

export function assertCanAdd(user: User, d: DishRow, deliveryCity = user.city) {
  const v = checkDish(d, user);
  if (!v.ok) {
    throw new AppError("dish_not_allowed", `Can't add ${d.name}: ${v.reason}`, 422, { dish_id: d.id });
  }
  const r = getRestaurantRow(d.restaurant_id);
  if (!r.is_open) throw new AppError("restaurant_closed", `${r.name} is closed and can't take orders`, 422);
  if (r.city.toLowerCase() !== deliveryCity.toLowerCase()) {
    throw new AppError("out_of_area", `${r.name} is in ${r.city}, the order goes to ${deliveryCity}`, 422);
  }
}

export function addToCart(user: User, dishId: string, quantity = 1, replaceCart = false) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
    throw new AppError("bad_quantity", `Quantity must be between 1 and ${MAX_QTY}`);
  }
  const d = getDishRow(dishId);
  assertCanAdd(user, d);

  tx(() => {
    if (replaceCart) {
      // "start a new cart" means a new cart, even if the new dish is from the same restaurant.
      // friends' dishes in a group order are theirs though, never wipe those
      db.prepare("DELETE FROM cart_items WHERE user_id = ? AND added_by IS NULL").run(user.id);
    }
    const other = db
      .prepare(`SELECT d.restaurant_id, c.added_by FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = ? AND d.restaurant_id != ? LIMIT 1`)
      .get(user.id, d.restaurant_id) as { restaurant_id: string; added_by: number | null } | undefined;
    if (other?.added_by != null) {
      const r = db.prepare("SELECT name FROM restaurants WHERE id = ?").get(other.restaurant_id) as { name: string };
      const theirs = getCart(user).items.filter((i) => i.added_by).map((i) => `${i.name} (added by ${i.added_by})`).join(", ");
      throw new AppError(
        "group_cart",
        `${d.name} isn't from ${r.name}. This is a group order and friends' dishes are in it (${theirs}), so only dishes from ${r.name} (${other.restaurant_id}) can be added. The cart can't be cleared or switched to another restaurant while friends' dishes are in it: don't offer that. Tell the user this and suggest dishes from ${r.name}'s menu.`,
        409,
        { restaurant_id: other.restaurant_id, restaurant_name: r.name, user_message: `Group order: only dishes from ${r.name}` },
      );
    }
    if (other) {
      throw new AppError("cart_conflict", `Your cart has items from ${other.restaurant_id}. Pass replace_cart=true to start a new cart.`, 409);
    }
    const existing = db.prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?").get(user.id, d.id) as
      | { quantity: number }
      | undefined;
    const qty = (existing?.quantity ?? 0) + quantity;
    if (qty > MAX_QTY) throw new AppError("bad_quantity", `Max ${MAX_QTY} of one dish`);
    db.prepare(`INSERT INTO cart_items (user_id, dish_id, quantity) VALUES (?, ?, ?)
      ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity`).run(user.id, d.id, qty);
  });
  return getCart(user);
}

export function setQuantity(user: User, dishId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY) {
    throw new AppError("bad_quantity", `Quantity must be between 0 and ${MAX_QTY}`);
  }
  const d = getDishRow(dishId);
  const inCart = db.prepare("SELECT added_by FROM cart_items WHERE user_id = ? AND dish_id = ?").get(user.id, d.id) as
    | { added_by: number | null }
    | undefined;
  if (!inCart) throw new AppError("not_in_cart", `${d.name} isn't in your cart`, 404);
  if (quantity === 0 && inCart.added_by && inCart.added_by !== user.id) {
    const who = getUser(inCart.added_by);
    throw new AppError("friends_dish", `${d.name} was added by ${who?.name ?? "a friend"} in the group order. Only they can remove it, from their link.`, 409);
  }

  if (quantity === 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, d.id);
  } else {
    const friend = inCart.added_by && inCart.added_by !== user.id ? getUser(inCart.added_by) : null;
    if (friend) assertCanAdd(friend, d, user.city);
    else assertCanAdd(user, d);
    db.prepare("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?").run(quantity, user.id, d.id);
  }
  return getCart(user);
}

export function clearCart(user: User) {
  // friends' dishes in a group order are theirs: clearing only removes the host's own
  db.prepare("DELETE FROM cart_items WHERE user_id = ? AND added_by IS NULL").run(user.id);
  const cart = getCart(user);
  const kept = cart.items.filter((i) => i.added_by);
  if (!kept.length) return cart;
  return {
    ...cart,
    note: `Removed your own dishes but kept what friends added to the group order (${kept.map((i) => `${i.quantity}x ${i.name} from ${i.added_by}`).join(", ")}). Only they can remove those, and new dishes have to come from ${cart.restaurant?.name}.`,
  };
}
