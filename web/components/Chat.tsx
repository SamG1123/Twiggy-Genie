"use client";

import { useEffect, useRef, useState } from "react";
import { api, rupees, streamSSE, type Cart, type Order, type Profile } from "@/lib/api";
import CartPanel from "./CartPanel";
import ToolTrace, { type ToolStep } from "./ToolTrace";
import { PreviewCard, OrderCard } from "./Cards";
import ProfileBox from "./ProfileBox";
import { useVoice } from "./useVoice";

type Msg = {
  id: string;
  role: "user" | "assistant" | "status";
  text: string;
  tools: ToolStep[];
  preview?: any;
  orderId?: number;
  error?: string;
  streaming?: boolean;
  // nothing has come back for a while
  slow?: boolean;
};

type Props = { token: string; me: Profile; onProfile: (p: Profile) => void; onLogout: () => void };

const uid = () => Math.random().toString(36).slice(2);

function suggestions() {
  const h = new Date().getHours();
  if (h < 11) return ["Something light for breakfast", "Masala dosa under ₹350", "Idli or upma, not spicy"];
  if (h < 16) return ["A filling lunch under ₹300", "Something that arrives in 30 min", "A rice dish, not spicy"];
  if (h < 19) return ["Evening snacks under ₹150", "Something spicy, quick", "A dessert under ₹150"];
  return ["Order something spicy under ₹300 that arrives in 30 minutes", "Dinner for two under ₹700", "Paneer something, mild"];
}

export default function Chat({ token, me, onProfile, onLogout }: Props) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [chatId, setChatId] = useState<string | undefined>();
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Record<number, Order>>({});
  const bottom = useRef<HTMLDivElement>(null);
  const voice = useVoice((t) => send(t));
  const [weather, setWeather] = useState<{ city: string; temp_c: number; label: string; kind: string } | null>(null);
  const [weatherChips, setWeatherChips] = useState<string[]>([]);

  useEffect(() => {
    api<{ weather: typeof weather; chips: string[] }>("/api/weather", token)
      .then((r) => { setWeather(r.weather); setWeatherChips(r.chips); })
      .catch(() => {});
  }, [token, me.city]);

  useEffect(() => {
    api<Cart>("/api/cart", token).then(setCart).catch(() => {});
  }, [token, me.city]);

  // city changed in the profile: the server emptied the cart, say so in this chat (not on the welcome screen)
  const lastCity = useRef(me.city);
  useEffect(() => {
    if (lastCity.current === me.city) return;
    lastCity.current = me.city;
    setMsgs((m) => (m.length ? [...m, { id: uid(), role: "status", text: `Cart cleared: you switched to ${me.city}`, tools: [] }] : m));
  }, [me.city]);

  // live order status pushed from the server
  useEffect(() => {
    const ctrl = new AbortController();
    const connect = () =>
      streamSSE("/api/orders/live", token, { method: "GET" }, (e) => {
        if (e.type !== "order_status") return;
        const o: Order = e.order;
        setOrders((prev) => ({ ...prev, [o.order_id]: o }));
        // an order from an earlier chat still updates its card, but doesn't post into (and take over) a new chat
        setMsgs((m) =>
          m.some((x) => x.orderId === o.order_id)
            ? [...m, { id: uid(), role: "status", text: `Order #${o.order_id} from ${o.restaurant.name}: ${pretty(o.status)}`, tools: [] }]
            : m,
        );
      }, ctrl.signal).catch(() => {
        if (!ctrl.signal.aborted) setTimeout(connect, 3000);
      });
    connect();
    return () => ctrl.abort();
  }, [token]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs]);

  const patchLast = (fn: (m: Msg) => Msg) =>
    setMsgs((all) => {
      const copy = [...all];
      for (let i = copy.length - 1; i >= 0; i--) {
        if (copy[i].role === "assistant") {
          copy[i] = fn(copy[i]);
          break;
        }
      }
      return copy;
    });

  async function send(text: string) {
    text = text.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setMsgs((m) => [...m, { id: uid(), role: "user", text, tools: [] }, { id: uid(), role: "assistant", text: "", tools: [], streaming: true }]);
    let finalText = "";
    let sawOrder = false;
    let sawPreview = false;
    let failed = false;
    let lastEvent = Date.now();
    // newest order id before this message, so the "did it go through?" check below can only ever pick up
    // an order this message made (not one from a chat a minute ago, and no client clock involved)
    const latestBefore = api<Order[]>("/api/orders", token)
      .then((os) => os.reduce((max, o) => Math.max(max, o.order_id), 0))
      .catch(() => null);
    const watch = setInterval(() => {
      if (Date.now() - lastEvent > 15_000) patchLast((m) => (m.slow ? m : { ...m, slow: true }));
    }, 3000);

    try {
      await streamSSE("/api/chat", token, { method: "POST", body: JSON.stringify({ chat_id: chatId, message: text }) }, (e) => {
        lastEvent = Date.now();
        patchLast((m) => (m.slow ? { ...m, slow: false } : m));
        switch (e.type) {
          case "session":
            setChatId(e.chat_id);
            break;
          case "text":
            finalText += e.delta;
            patchLast((m) => ({ ...m, text: m.text + e.delta }));
            break;
          case "text_reset":
            // server dropped a half-written "shall I place it?" that it's redoing with a real preview
            finalText = e.text;
            patchLast((m) => ({ ...m, text: e.text }));
            break;
          case "tool_call":
            patchLast((m) => ({ ...m, tools: [...m.tools, { id: e.id, name: e.name, args: e.args, state: "running" }] }));
            break;
          case "tool_result":
            patchLast((m) => ({ ...m, tools: m.tools.map((t) => (t.id === e.id ? { ...t, state: e.ok ? "ok" : "error", result: e.result } : t)) }));
            break;
          case "cart":
            setCart(e.cart);
            break;
          case "preview":
            sawPreview = true;
            patchLast((m) => ({ ...m, preview: e.preview }));
            break;
          case "order":
            sawOrder = true;
            setOrders((prev) => ({ ...prev, [e.order.order_id]: e.order }));
            patchLast((m) => ({ ...m, orderId: e.order.order_id, preview: undefined }));
            break;
          case "error":
            failed = true;
            patchLast((m) => ({ ...m, error: e.message }));
            break;
        }
      });
    } catch (e: any) {
      failed = true;
      const msg = String(e?.message ?? "");
      patchLast((m) => ({
        ...m,
        error: !msg || /failed to fetch|network|load failed|aborted/i.test(msg) ? "That didn't go through (connection dropped). Please try again." : msg,
      }));
    } finally {
      clearInterval(watch);
      // the stream can also just end with nothing useful in it
      if (!finalText && !sawPreview && !sawOrder) failed = true;
      // only when the reply broke off: check whether this message placed an order anyway, so nobody orders twice
      if (failed && !sawOrder) {
        try {
          const before = await latestBefore;
          const recent = before == null ? [] : await api<Order[]>("/api/orders", token);
          const o = recent.find((x) => x.order_id > before!);
          if (o) {
            setOrders((prev) => ({ ...prev, [o.order_id]: o }));
            patchLast((m) => ({
              ...m,
              orderId: o.order_id,
              preview: undefined,
              error: undefined,
              text: m.text || `Your order #${o.order_id} from ${o.restaurant.name} went through.`,
            }));
          }
        } catch {
          /* best effort */
        }
      }
      // whatever happened, show the cart as it really is now
      api<Cart>("/api/cart", token).then(setCart).catch(() => {});
      patchLast((m) => ({ ...m, streaming: false, slow: false }));
      setBusy(false);
      if (finalText) voice.speak(finalText);
    }
  }

  async function cancelOrder(id: number) {
    try {
      const o = await api<Order>(`/api/orders/${id}/cancel`, token, { method: "POST" });
      setOrders((prev) => ({ ...prev, [id]: o }));
      // re-read it in a moment in case a status update from just before the cancel landed after it
      setTimeout(() => api<Order>(`/api/orders/${id}`, token).then((x) => setOrders((prev) => ({ ...prev, [id]: x }))).catch(() => {}), 1500);
    } catch (e: any) {
      alert(e.message);
    }
  }

  function newChat() {
    if (chatId) api(`/api/chat/${chatId}`, token, { method: "DELETE" }).catch(() => {});
    setChatId(undefined);
    setMsgs([]);
  }

  // the preview card is only actionable on the latest assistant message
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo">twiggy</span> <span className="muted">genie</span>
        </div>
        <div className="header-actions">
          <button className="ghost" onClick={newChat}>New chat</button>
          <button className="ghost" onClick={onLogout}>Log out</button>
        </div>
      </header>

      <main>
        <section className="chat">
          <div className="messages">
            {msgs.length === 0 && (
              <div className="empty">
                <h2>Hi{me.name ? ` ${me.name.split(" ")[0]}` : ""}, what are you in the mood for?</h2>
                <p className="muted">
                  I'll stick to your {me.diet} diet{me.allergens.length ? ` and avoid ${me.allergens.join(", ").replace(/_/g, " ")}` : ""}, and I'll always show you the cart before ordering.
                </p>
                {weather && <p className="muted weather">{weather.temp_c}°C and {weather.label} in {weather.city} right now</p>}
                <div className="suggestions">
                  {[...weatherChips, ...suggestions()].slice(0, 4).map((s) => (
                    <button key={s} className="chip" onClick={() => send(s)}>{s}</button>
                  ))}
                </div>
              </div>
            )}

            {msgs.map((m) =>
              m.role === "status" ? (
                <div key={m.id} className="status-line">{m.text}</div>
              ) : (
                <div key={m.id} className={`msg ${m.role}`}>
                  {m.tools.length > 0 && <ToolTrace steps={m.tools} />}
                  {m.text && <div className="bubble">{renderText(m.text)}</div>}
                  {m.streaming && !m.text && <div className="bubble typing"><span /><span /><span /></div>}
                  {m.streaming && m.slow && <div className="muted small">still working on it...</div>}
                  {m.preview && (
                    <PreviewCard
                      preview={m.preview}
                      active={m.id === lastAssistant?.id && !busy}
                      onYes={() => send("Yes, place it")}
                      onNo={() => send("Not yet, I want to change something")}
                    />
                  )}
                  {m.orderId && orders[m.orderId] && <OrderCard order={orders[m.orderId]} onCancel={() => cancelOrder(m.orderId!)} />}
                  {m.error && <div className="error">{m.error}</div>}
                </div>
              ),
            )}
            <div ref={bottom} />
          </div>

          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            {voice.supported && (
              <button type="button" className={`icon ${voice.listening ? "rec" : ""}`} onClick={voice.toggleListen} title="Speak">
                mic
              </button>
            )}
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={voice.listening ? "Listening..." : "e.g. spicy veg biryani under ₹300"} disabled={busy} />
            <button className="primary" disabled={busy || !input.trim()}>Send</button>
            {voice.canSpeak && (
              <label className="speak-toggle" title="Read replies aloud">
                <input type="checkbox" checked={voice.speakOn} onChange={(e) => voice.setSpeakOn(e.target.checked)} /> voice
              </label>
            )}
          </form>
        </section>

        <aside>
          <CartPanel token={token} cart={cart} onCart={setCart} />
          <ProfileBox token={token} me={me} onProfile={onProfile} />
        </aside>
      </main>
    </div>
  );
}

export const pretty = (s: string) => s.replace(/_/g, " ").toLowerCase();

// tiny markdown: **bold**, line breaks and "- " bullets
function renderText(text: string) {
  return text.split("\n").map((line, i) => {
    const bullet = /^\s*[-*•]\s+/.test(line);
    const parts = line.replace(/^\s*[-*•]\s+/, "").split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g);
    const content = parts.map((p, j) =>
      p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <strong key={j}>{p.slice(2, -2)}</strong>
      : p.length > 2 && p.startsWith("*") && p.endsWith("*") ? <em key={j}>{p.slice(1, -1)}</em>
      : <span key={j}>{p}</span>);
    return bullet ? <div key={i} className="li">• {content}</div> : <div key={i}>{content.length ? content : "\u00a0"}</div>;
  });
}

export { rupees };
