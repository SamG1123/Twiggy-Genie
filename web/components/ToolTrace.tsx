"use client";

import { useState } from "react";

export type ToolStep = { id: string; name: string; args: unknown; state: "running" | "ok" | "error"; result?: any };

function summary(s: ToolStep): string {
  const a = (s.args ?? {}) as Record<string, unknown>;
  const r = s.result ?? {};
  if (s.state === "error") return r.message ?? r.error ?? "failed";
  if (s.state === "running") return "...";
  switch (s.name) {
    case "search_restaurants":
      return `${r.count ?? 0} restaurants`;
    case "get_menu":
      return `${r.dishes?.length ?? 0} dishes${r.hidden_unsafe_count ? `, ${r.hidden_unsafe_count} hidden for you` : ""}`;
    case "add_to_cart":
    case "update_cart_item":
    case "view_cart":
    case "clear_cart":
      return `cart ₹${r.total ?? 0}, ${r.item_count ?? 0} items`;
    case "preview_order":
      return `₹${r.total}, ${r.eta_minutes} min`;
    case "place_order":
      return `order #${r.order_id}`;
    case "track_order":
    case "cancel_order":
      return r.status?.toLowerCase().replace(/_/g, " ") ?? "";
    default:
      return Object.keys(a).length ? JSON.stringify(a) : "done";
  }
}

function argText(args: unknown) {
  const entries = Object.entries((args ?? {}) as Record<string, unknown>);
  return entries.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ");
}

export default function ToolTrace({ steps }: { steps: ToolStep[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="trace">
      {steps.map((s) => (
        <div key={s.id} className={`step ${s.state}`}>
          <button className="step-head" onClick={() => setOpen(open === s.id ? null : s.id)}>
            <span className="dot" />
            <code>{s.name}</code>
            <span className="args">{argText(s.args)}</span>
            <span className="sum">{summary(s)}</span>
          </button>
          {open === s.id && (
            <pre className="step-body">{JSON.stringify({ args: s.args, result: s.result }, null, 2).slice(0, 4000)}</pre>
          )}
        </div>
      ))}
    </div>
  );
}
