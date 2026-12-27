"use client";

import { useEffect, useState } from "react";
import { api, rupees, type Cart, type Group } from "@/lib/api";

export default function CartPanel({ token, cart, onCart }: { token: string; cart: Cart | null; onCart: (c: Cart) => void }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [copied, setCopied] = useState(false);

  // while a group order is open, friends can add stuff any time, so keep the cart fresh
  useEffect(() => {
    if (!group) return;
    const t = setInterval(() => {
      api<Cart>("/api/cart", token).then(onCart).catch(() => {});
      api<Group>(`/api/groups/${group.code}`, token).catch((e) => {
        if (e.status === 410 || e.status === 404) setGroup(null);
      });
    }, 4000);
    return () => clearInterval(t);
  }, [group, token, onCart]);

  async function startGroup() {
    try {
      setGroup(await api<Group>("/api/groups", token, { method: "POST", body: "{}" }));
    } catch (e: any) {
      alert(e.message);
    }
  }

  async function copy() {
    if (!group) return;
    await navigator.clipboard.writeText(group.share_url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const groupBox = group ? (
    <div className="group-box">
      <div className="small">Friends can add their own dishes from this link (they log in, their diet + allergens get checked):</div>
      <div className="group-link">
        <input readOnly value={group.share_url} onFocus={(e) => e.target.select()} />
        <button className="ghost" onClick={copy}>{copied ? "copied" : "copy"}</button>
      </div>
    </div>
  ) : (
    <button className="link" onClick={startGroup}>order with friends (share a link)</button>
  );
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
        {groupBox}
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
              {i.added_by && <span className="added-by">{i.added_by}</span>}
              <div className="muted small">{rupees(i.price)} · spice {i.spice_level}/5</div>
            </div>
            <div className="qty">
              <button
                disabled={!!i.added_by && i.quantity <= 1}
                title={i.added_by && i.quantity <= 1 ? `Only ${i.added_by} can remove this` : undefined}
                onClick={() => setQty(i.dish_id, i.quantity - 1)}
              >
                −
              </button>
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
      {groupBox}
    </div>
  );
}
