"use client";

import { rupees, type Order } from "@/lib/api";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

export function PreviewCard({ preview, active, onYes, onNo }: { preview: any; active: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="card preview">
      <div className="card-title">
        Order preview · {preview.restaurant.name}
      </div>
      {preview.items.map((i: any) => (
        <div className="line" key={i.dish_id}>
          <span>{i.quantity} × {i.name}</span>
          <span>{rupees(i.line_total)}</span>
        </div>
      ))}
      <div className="line muted"><span>Delivery</span><span>{rupees(preview.delivery_fee)}</span></div>
      <div className="line total"><span>Total</span><span>{rupees(preview.total)}</span></div>
      <div className="muted small">Arrives in ~{preview.eta_minutes} min · to {preview.deliver_to}</div>
      {preview.warnings?.map((w: any) => (
        <div key={w.code} className="warn">{w.message}</div>
      ))}
      {active && (
        <div className="card-actions">
          <button className="primary" onClick={onYes}>Yes, place it</button>
          <button className="ghost" onClick={onNo}>Change something</button>
        </div>
      )}
    </div>
  );
}

export function OrderCard({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const idx = STEPS.indexOf(order.status);
  const cancelled = order.status === "CANCELLED";
  return (
    <div className={`card order ${cancelled ? "cancelled" : ""}`}>
      <div className="card-title">
        Order #{order.order_id} · {order.restaurant.name}
      </div>
      {cancelled ? (
        <div className="muted">Cancelled</div>
      ) : (
        <>
          <div className="progress">
            {STEPS.map((s, i) => (
              <div key={s} className={`seg ${i <= idx ? "done" : ""}`} title={s} />
            ))}
          </div>
          <div className="line">
            <span>{order.status.replace(/_/g, " ").toLowerCase()}</span>
            <span className="muted">{order.status === "DELIVERED" ? "enjoy!" : `~${order.eta_minutes_remaining} min`}</span>
          </div>
        </>
      )}
      <div className="line total">
        <span>{order.status === "CANCELLED" ? "Cancelled, not charged" : "Total (pay on delivery)"}</span>
        <span>{rupees(order.total)}</span>
      </div>
      {order.can_cancel && (
        <div className="card-actions">
          <button className="ghost" onClick={onCancel}>Cancel order</button>
        </div>
      )}
    </div>
  );
}
