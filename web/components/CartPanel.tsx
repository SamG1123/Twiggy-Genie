"use client";

import { api, rupees, type Cart } from "@/lib/api";

export default function CartPanel({ token, cart, onCart }: { token: string; cart: Cart | null; onCart: (c: Cart) => void }) {
  async function setQty(dishId: string, quantity: number) {
    try {
      onCart(await api<Cart>(`/api/cart/items/${dishId}`, token, { method: "PATCH", body: JSON.stringify({ quantity }) }));
    } catch (e: any) {
      alert(e.message);
    }
  }

  if (!cart || !cart.items.length) {
    return (
      <div className="panel">
        <h3>Cart</h3>
        <p className="muted small">Empty. Ask Genie for something and it'll show up here.</p>
      </div>
    );
  }

  return (
    <div className="panel">
      <h3>Cart</h3>
      <div className="muted small">{cart.restaurant?.name}</div>
      <div className="cart-items">
        {cart.items.map((i) => (
          <div className="cart-item" key={i.dish_id}>
            <div>
              <div className={`veg-mark ${i.veg_type}`} />
              <span>{i.name}</span>
              <div className="muted small">{rupees(i.price)} · spice {i.spice_level}/5</div>
            </div>
            <div className="qty">
              <button onClick={() => setQty(i.dish_id, i.quantity - 1)}>−</button>
              <span>{i.quantity}</span>
              <button onClick={() => setQty(i.dish_id, i.quantity + 1)}>+</button>
            </div>
          </div>
        ))}
      </div>
      <div className="line muted"><span>Items</span><span>{rupees(cart.subtotal)}</span></div>
      <div className="line muted"><span>Delivery</span><span>{rupees(cart.delivery_fee)}</span></div>
      <div className="line total"><span>Total</span><span>{rupees(cart.total)}</span></div>
      {cart.eta_minutes != null && <div className="muted small">ETA ~{cart.eta_minutes} min</div>}
      {cart.issues.map((x) => <div key={x} className="warn">{x}</div>)}
      <p className="muted small">Say "place the order" in chat to get a preview.</p>
    </div>
  );
}
