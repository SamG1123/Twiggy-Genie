export const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export type Profile = {
  id: number;
  email: string;
  name: string | null;
  address: string | null;
  city: string;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  budget: number;
};

export type CartItem = {
  dish_id: string; name: string; price: number; quantity: number; line_total: number; spice_level: number; veg_type: string;
  // group orders: the friend who added it (null = you)
  added_by?: string | null;
};

export type Group = {
  code: string;
  share_url: string;
  expires_at: string;
  is_host: boolean;
  host: { name: string; city: string };
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: (CartItem & { added_by: string; mine: boolean })[];
  subtotal: number;
  total: number;
  issues: string[];
};

export type MenuDish = { id: string; name: string; veg_type: string; spice_level: number; price: number; rating: number; allergens: string[] };
export type Cart = {
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  issues: string[];
};

export type Order = {
  order_id: number;
  status: string;
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; price: number; quantity: number }[];
  total: number;
  eta_minutes_remaining: number;
  can_cancel: boolean;
  placed_at?: string;
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.message || `Request failed (${res.status})`);
  return body as T;
}

// reads a text/event-stream response and calls onEvent for each `data:` json line
export async function streamSSE(path: string, token: string, init: RequestInit, onEvent: (e: any) => void, signal?: AbortSignal) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...init.headers },
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data:")) {
          try {
            onEvent(JSON.parse(line.slice(5)));
          } catch {
            /* ignore partial */
          }
        }
      }
    }
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
