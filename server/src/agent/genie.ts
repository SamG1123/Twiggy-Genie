import crypto from "node:crypto";
import { getWeather } from "../services/weather.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { User } from "../auth.js";
import { buildMcpServer } from "../mcp.js";
import { listOrders } from "../services/orders.js";
import { getCart } from "../services/cart.js";
import { chatStream, costUsd, llmConfig, type ChatMessage, type LlmConfig, type ToolDef, type Usage } from "./llm.js";
import { systemPrompt } from "./prompt.js";

export type GenieEvent =
  | { type: "text"; delta: string }
  // replace everything said so far this turn with `text` (drops a half-written "shall I place it?" that's
  // about to be redone with a proper preview, so the user doesn't read it twice)
  | { type: "text_reset"; text: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; result: unknown }
  | { type: "cart"; cart: unknown }
  | { type: "preview"; preview: any }
  | { type: "order"; order: any }
  | { type: "error"; message: string }
  | { type: "done"; stats: TurnStats };

export type TurnStats = {
  tool_calls: number;
  tools_used: string[];
  latency_ms: number;
  // part of latency_ms spent waiting out provider rate limits (429s)
  rate_limit_wait_ms: number;
  llm_calls: number;
  usage: Usage;
  cost_usd: number;
};

// capTotal: what the user's own price limit is checked against (in a group order, friends' dishes don't count)
type PendingPreview = { id: string; total: number; capTotal: number; warnings: { code: string; message: string }[]; turn: number };

export type Session = {
  id: string;
  userId: number;
  messages: ChatMessage[];
  turn: number;
  pending: PendingPreview | null;
  yesSincePreview: number;
  // price limit the user said in chat ("under 150"), lasts until the order is placed or they say a new one
  priceCap: number | null;
  // dishes that were already in the cart when this chat started (left over from an earlier chat)
  leftover: Set<string> | null;
  // city when the last turn ran, to notice a city change in the profile mid-chat
  city?: string;
};

const MAX_STEPS = 8;
// one model call shouldn't take longer than this; after that we stop waiting and tell the user where things stand
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_SECONDS ?? 40) * 1000;
// how far over a limit the user said in chat a double yes can still take them (25%)
const OVER_LIMIT_SLACK = 1.25;
const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart"]);

const sessions = new Map<string, Session>();

export function getSession(userId: number, id?: string): Session {
  const sid = id || crypto.randomUUID();
  const key = `${userId}:${sid}`;
  let s = sessions.get(key);
  if (!s) {
    s = { id: sid, userId, messages: [], turn: 0, pending: null, yesSincePreview: 0, priceCap: null, leftover: null };
    sessions.set(key, s);
  }
  return s;
}

export function resetSession(userId: number, id: string) {
  sessions.delete(`${userId}:${id}`);
}

const YES = /^\s*(yes|yess+|yep|yeah|ya|yup|y|sure|ok|okay|confirm(ed)?|go ahead|place( it| the order)?|order it|do it|haan?|han|ji|theek hai|thik hai|kar do|chalo)\b/i;
const NO = /\b(no|nah|nahi|wait|stop|cancel|change|don'?t|instead)\b/i;

// just "yes"/"ok", no dish named
const bareYes = (t: string) => isAffirmative(t) && t.trim().split(/\s+/).length <= 3;
// genie's last message listed a few options to pick from ("Mysore Masala Dosa – ₹343 ... Medu Vada – ₹286")
export function offeredChoices(t: string) {
  // ...or asked them to pick ("Which of those would you like?")
  if (/\bwhich\b[^?.!]*\?/i.test(t)) return true;
  return (t.match(/₹\s?\d/g) ?? []).length >= 2 && !/total|subtotal/i.test(t);
}

// "Sure! I'll replace the current cart... give me a moment" with no tool call behind it
export function promisesCartChange(t: string) {
  if (t.includes("?")) return false;
  return /\b(i'?ll|i will|let me|going to|i'?m going to|i am going to)\s+(now\s+)?(replace|clear|switch|swap|add|remove|update|start)\b|\bgive me a (moment|sec)|\bone moment\b|\bjust a (moment|sec)/i.test(t.replace(/’/g, "'"));
}

// "add a masala dosa and an idli sambar" -> ["masala dosa", "idli sambar"]
export function requestedDishes(t: string) {
  const lead = /^\s*(please\s+)?(also\s+)?(add|get me|get|i want|i'?d like|order|give me)\s+/;
  if (!lead.test(t.toLowerCase())) return [];
  const body = t.toLowerCase().replace(lead, "");
  const parts = body.split(/\s*(?:,|\band\b|&|\bplus\b|\baur\b)\s*/);
  if (parts.length < 2) return [];
  return parts
    .map((p) =>
      p
        .replace(/^(also\s+)?(a|an|one|the|some|\d+|two|three|x\d)\s+/, "")
        .replace(/\s*(please|too|as well)\s*$/, "")
        .replace(/\b(dish|dishes|item|items|plate|plates|portion|order|food)\b/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(
      (p) =>
        p.length >= 3 &&
        !/^(no|not|without|with|less|extra|for|in|from|to|make|something|anything)\b/.test(p) &&
        !/\b(under|below|less|more|spicy|mild|veg|vegetarian|jain|cheap|fast|quick|minutes?|mins?|rating|delivery|allerg\w*|budget|₹|rs)\b|\d{2,}/.test(p),
    );
}

export function isAffirmative(text: string) {
  return YES.test(text) && !NO.test(text);
}

// "under 150", "below ₹300", "max rs 200", "up to 500", "150 se kam", "300 ke andar"
const CAP_BEFORE = /\b(?:under|below|less than|within|max(?:imum)?|up ?to|not more than|budget(?: of| is)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?!\s*(?:min|mins|minutes|hrs?|hours?|km))/i;
const CAP_AFTER = /(?:₹|rs\.?\s*)?(\d{2,5})\s*(?:se kam|ke andar|tak|or less|max)\b/i;

// "shall I place it?", "want me to order this?", "confirm the order?"...
const ASKS_TO_ORDER = /\b(place (it|this|that|the order|your order)|shall i (order|place|go ahead)|should i (order|place|go ahead)|want me to (order|place|go ahead)|confirm (the |your |this )?order|go ahead and (order|place)|kar ?doon|order kar ?d[ou])\b/i;

export function asksToOrder(text: string) {
  return ASKS_TO_ORDER.test(text) && !/\b(order is placed|order placed|has been placed)\b/i.test(text);
}

// the user's own share of a preview: everything if it's just them, only their dishes + delivery in a group order
function ownTotal(p: { total: number; delivery_fee: number; items: { line_total: number; added_by?: string | null }[] }) {
  if (!p.items.some((i) => i.added_by)) return p.total;
  return p.items.filter((i) => !i.added_by).reduce((sum, i) => sum + i.line_total, 0) + p.delivery_fee;
}

// "also add", "and a coke", "with it", "plus", "aur", "bhi"...
// "clear my items", "empty the cart", "remove all my dishes", "start over": handled in code (fix for group orders,
// where the model kept removing one dish or refusing)
const CLEAR_MINE = /\b(clear|empty|remove|delete|drop|hatao)\s+(all\s+(of\s+)?)?(my|the)\s+(items|dishes|stuff|food|things|cart)\b|\b(clear|empty)\s+(the\s+|my\s+)?cart\b|\bremove everything\b|\bstart over\b/i;
const CLEARING = /\b(clear|empty|remove|delete|start over|start again|scrap|hatao|khali)\b/i;

// genie's last reply before the user's latest message
function lastAssistantText(messages: any[]) {
  let seenUser = false;
  for (let k = messages.length - 1; k >= 0; k--) {
    const m = messages[k];
    if (m.role === "user") { if (seenUser) return ""; seenUser = true; continue; }
    if (seenUser && m.role === "assistant" && typeof m.content === "string" && m.content) return m.content;
  }
  return "";
}
// "two dosas", "x3", "do plate"... anything that says how many
const HOW_MANY = /\b(two|three|four|five|six|seven|eight|nine|ten|dozen|double|couple|do|teen|char|paanch|[2-9]|1[0-9])\b(?!\s*(rs|₹|min|minutes|km))|\bx\s?\d/i;
const ADDING = /\b(add|also|and|with|plus|too|more|another|extra|aur|bhi)\b/i;

export function statedPriceCap(text: string): number | null {
  const m = text.match(CAP_BEFORE) ?? text.match(CAP_AFTER);
  return m ? Number(m[1]) : null;
}

// keys the model doesn't need. descriptions are dropped entirely: restaurant copy is
// third party text and the model never needs it to order, so it can't be injected through it
const DROP_KEYS = new Set(["description", "description_flagged", "open_hours", "price_band", "distance_km", "safe_for_user", "timeline"]);

function compact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(compact);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !DROP_KEYS.has(k)).map(([k, x]) => [k, compact(x)]));
  }
  return v;
}

// keep the last few user turns so the context doesn't grow forever
function trimHistory(msgs: ChatMessage[], keepTurns = 8) {
  let seen = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user" && ++seen === keepTurns) return msgs.slice(i);
  }
  return msgs;
}

// The confirmation rule lives here, not in the prompt. Returns an error string to send back to the model, or null.
function gatePlaceOrder(s: Session, userText: string, args: any): string | null {
  const p = s.pending;
  if (!p) return "No order preview has been shown to the user. Call preview_order, show it, and wait for their yes.";
  if (s.turn <= p.turn) return "You just made the preview. Show it to the user and wait for them to say yes in their next message.";
  if (args.confirmation_id !== p.id) return `confirmation_id doesn't match the preview the user saw (${p.id}).`;
  if (!isAffirmative(userText)) return "The user's latest message is not a clear yes. Ask them to confirm the order.";
  if (p.warnings.some((w) => w.code === "high_value") && s.yesSincePreview < 2) {
    return `The total is ₹${p.total}, above ₹2000. Ask the user to confirm this amount one more time before ordering.`;
  }
  // same idea for a limit they said themselves: "you pick" or a yes to the preview isn't agreeing to go over it.
  // a little over can be confirmed twice; way over needs them to actually say a new limit ("ok up to 650")
  if (s.priceCap && p.capTotal > s.priceCap) {
    if (p.capTotal > s.priceCap * OVER_LIMIT_SLACK) {
      return `The total for the user's own food is ₹${p.capTotal}, far over the ₹${s.priceCap} the user asked for. A yes isn't enough for that: find something within their limit, or ask them to give a new limit in rupees.`;
    }
    if (s.yesSincePreview < 2) {
      return `The total is ₹${p.total} but the user asked for under ₹${s.priceCap}. Tell them plainly it's over their limit and ask if they really want to go over it, or offer to look again.`;
    }
  }
  return null;
}

async function connectTools(user: User) {
  const server = buildMcpServer(user);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "genie", version: "0.1.0" });
  await client.connect(clientT);
  const { tools } = await client.listTools();
  const defs: ToolDef[] = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  return { client, defs, close: () => Promise.all([client.close(), server.close()]) };
}

export async function runTurn(
  user: User,
  s: Session,
  text: string,
  emit: (e: GenieEvent) => void,
  opts: { llm?: LlmConfig; signal?: AbortSignal } = {},
): Promise<TurnStats> {
  const started = Date.now();
  const cfg = opts.llm ?? llmConfig();
  const usage: Usage = { prompt_tokens: 0, completion_tokens: 0 };
  const used: string[] = [];
  let waited = 0;
  let llmCalls = 0;

  s.turn++;
  if (s.turn === 1) {
    const left = getCart(user).items.map((i: { dish_id: string }) => i.dish_id);
    s.leftover = left.length ? new Set(left) : null;
  }
  // city changed in the profile since the last turn: that emptied the cart, so old previews mean nothing now
  const movedFrom = s.city && s.city !== user.city ? s.city : null;
  s.city = user.city;
  const hadPreview = !!s.pending;
  if (movedFrom) {
    s.pending = null;
    s.yesSincePreview = 0;
    s.leftover = null;
    s.priceCap = null;
  }
  if (s.pending) s.yesSincePreview = isAffirmative(text) ? s.yesSincePreview + 1 : 0;
  const cap = statedPriceCap(text);
  if (cap) s.priceCap = cap;
  s.messages.push({
    role: "user",
    content: movedFrom ? `[The user changed their city from ${movedFrom} to ${user.city}. That emptied the cart, and any earlier preview no longer applies.]\n${text}` : text,
  });
  // "place the order" / "yes" with nothing in the cart: say so in code. the model used to repeat the old
  // preview, or search and add a dish nobody asked for
  const emptyOrderAsk = (hadPreview || !!movedFrom) && !getCart(user).items.length && (asksToOrder(text) || bareYes(text));

  const { client, defs, close } = await connectTools(user);
  const weather = await getWeather(user.city, user.lat, user.lng);
  let system = systemPrompt(user, listOrders(user, 5), getCart(user), weather);

  let finished = false;
  let emptyRetried = false;
  let previewNudged = false;
  let promiseNudged = false;
  let missingNudged = false;
  let shown = ""; // text the user has seen this turn
  let placed: { order_id: number; total: number; restaurant: { name: string } } | null = null;
  // set when the code held back a clear_cart; then genie can't add dishes nobody asked for in the same turn
  let heldClear = false;
  // a bare yes to "which of these would you like?" doesn't pick one: don't let the model pick for them
  const lastSaid = [...s.messages].reverse().find((m: any) => m.role === "assistant" && typeof m.content === "string" && m.content)?.content ?? "";
  const yesToAChoice = !s.pending && bareYes(text) && offeredChoices(String(lastSaid));
  // set when add_to_cart hit a restaurant in another city: no more cart calls, tell them to change city
  let outOfArea: string | null = null;
  try {
    if (emptyOrderAsk) {
      const msg = movedFrom
        ? `Your cart is empty: switching to ${user.city} cleared it. What would you like from ${user.city}?`
        : "Your cart is empty, so there's nothing to order yet. What would you like?";
      emit({ type: "text", delta: msg });
      s.messages.push({ role: "assistant", content: msg });
      finished = true;
    }
    if (!finished && CLEAR_MINE.test(text) && getCart(user).items.some((i: any) => !i.added_by)) {
      const id = "clear_" + s.turn;
      emit({ type: "tool_call", id, name: "clear_cart", args: {} });
      const res = (await client.callTool({ name: "clear_cart", arguments: {} })) as any;
      const result = res.isError ? safeJson(res.content?.[0]?.text) : res.structuredContent;
      emit({ type: "tool_result", id, name: "clear_cart", ok: !res.isError, result });
      if (!res.isError) {
        s.pending = null;
        s.leftover = null;
        emit({ type: "cart", cart: result });
      }
      s.messages.push({
        role: "system",
        content: `The user asked to clear their items, so clear_cart was already run for them. Result: ${JSON.stringify(compact(result))}. Tell them in a sentence what was removed and, if friends' dishes were kept, name them. Don't call clear_cart, add_to_cart or update_cart_item now.`,
      });
      system = systemPrompt(user, listOrders(user, 5), getCart(user), weather);
    }
    for (let step = 0; step < MAX_STEPS && !finished; step++) {
      if (outOfArea) {
        // whatever it said before the failed add (usually a list of dishes it can't order) goes away
        emit({ type: "text_reset", text: "" });
        emit({ type: "text", delta: outOfArea });
        shown = outOfArea;
        s.messages.push({ role: "assistant", content: outOfArea });
        finished = true;
        break;
      }
      const history = trimHistory(s.messages);
      const mark = shown.length;
      const onText = (d: string) => {
        shown += d;
        emit({ type: "text", delta: d });
      };
      const dropStepText = () => {
        if (shown.length === mark) return;
        shown = shown.slice(0, mark);
        emit({ type: "text_reset", text: shown });
      };
      const callModel = () =>
        chatStream(cfg, [{ role: "system", content: system }, ...history], defs, onText,
          opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(LLM_TIMEOUT_MS)]) : AbortSignal.timeout(LLM_TIMEOUT_MS));
      let out;
      try {
        try {
          out = await callModel();
        } catch (e: any) {
          // groq sometimes rejects a malformed tool call; one retry usually fixes it
          if (step === 0 || !String(e.message).includes("tool") || opts.signal?.aborted) throw e;
          dropStepText();
          out = await callModel();
        }
      } catch (e: any) {
        if (opts.signal?.aborted) throw e;
        // the order already went through, so whatever the model was about to say, the user needs to know that
        if (placed) {
          dropStepText();
          const msg = `Your order #${placed.order_id} from ${placed.restaurant.name} is placed (₹${placed.total}). I'm having trouble replying right now, but the order is going through: you can track it on the card above.`;
          emit({ type: "text", delta: (shown ? "\n\n" : "") + msg });
          s.messages.push({ role: "assistant", content: msg });
          finished = true;
          break;
        }
        if (e?.name === "TimeoutError") throw new Error("The model took too long to answer. Nothing was ordered, try again?");
        throw e;
      }
      usage.prompt_tokens += out.usage.prompt_tokens;
      usage.completion_tokens += out.usage.completion_tokens;
      waited += out.waitedMs;
      llmCalls++;

      // reasoning models occasionally finish with neither text nor a tool call; ask once more
      if (!out.text.trim() && !out.toolCalls.length && !emptyRetried) {
        emptyRetried = true;
        step--;
        continue;
      }

      if (!out.toolCalls.length && out.text.trim()) {
        s.messages.push({ role: "assistant", content: out.text });
        // the model sometimes asks "shall I place it?" without ever calling preview_order, so the user never
        // sees the real total or warnings. Send it back once to make the preview.
        if (!previewNudged && !s.pending && asksToOrder(out.text) && getCart(user).items.length) {
          previewNudged = true;
          dropStepText();
          s.messages.pop();
          s.messages.push({
            role: "system",
            content: "You asked the user to confirm an order but haven't called preview_order for the current cart, so they can't see the real total or warnings. Call preview_order now, then show the preview and ask again. Don't apologise or repeat yourself.",
          });
          continue;
        }
        // said it would change the cart but never called a tool: the user then says yes to something that never happened
        const cartTouched = used.some((n: string) => CART_TOOLS.has(n));
        if (!promiseNudged && !cartTouched && promisesCartChange(out.text)) {
          promiseNudged = true;
          dropStepText();
          s.messages.pop();
          const group = getCart(user).items.some((i: any) => i.added_by);
          s.messages.push({
            role: "system",
            content: group
              ? "You promised a cart change without calling a tool, and this is a group order: you can't replace, clear or switch it. Answer again without promising that: say only dishes from the group order's restaurant can be added, and suggest real ones (call get_menu)."
              : "You said you'd change the cart but didn't call a tool. Do it now with the cart tools (or say plainly why you can't), then continue.",
          });
          continue;
        }
        // asked for two dishes, only one made it in
        if (!missingNudged && used.includes("add_to_cart")) {
          const inCart = getCart(user).items.map((i: any) => i.name.toLowerCase());
          const missing = requestedDishes(text).filter(
            (want) => !inCart.some((have: string) => want.split(/\s+/).every((w) => have.split(/[^a-z0-9]+/).some((h) => h.startsWith(w.replace(/s$/, ""))))),
          );
          if (missing.length) {
            missingNudged = true;
            dropStepText();
            s.messages.pop();
            s.messages.push({
              role: "system",
              content: `The user asked for ${missing.map((m) => `"${m}"`).join(" and ")} too, but it isn't in the cart. Add it (find it with get_menu) or tell the user plainly that it couldn't be added and why, then preview.`,
            });
            continue;
          }
        }
        finished = true;
        break;
      }
      if (!out.toolCalls.length) break;
      // text written right before calling preview_order is usually the preview itself, which gets written
      // again once the real numbers come back. keep only the second one.
      if (out.toolCalls.some((c) => c.function.name === "preview_order") && asksToOrder(out.text)) dropStepText();
      s.messages.push({ role: "assistant", content: out.text || null, tool_calls: out.toolCalls });

      for (const call of out.toolCalls) {
        const name = call.function.name;
        used.push(name);
        let args: any = {};
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          // models like sending "max_price": null for filters they don't want; the schemas say optional, not nullable
          for (const k of Object.keys(args)) if (args[k] === null) delete args[k];
        } catch {
          s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "bad_arguments", message: "Arguments were not valid JSON" }) });
          continue;
        }

        if (name === "place_order") {
          const blocked = gatePlaceOrder(s, text, args);
          if (blocked) {
            emit({ type: "tool_call", id: call.id, name, args });
            // the trace shows a plain reason; the model gets the full instruction
            emit({ type: "tool_result", id: call.id, name, ok: false, result: { error: "needs_user_confirmation", message: "Held back: waiting for the user to confirm" } });
            s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "needs_user_confirmation", message: blocked }) });
            continue;
          }
          // the user's yes (checked above) is the acknowledgement; the model can't set it on its own
          args = { confirmation_id: s.pending!.id, acknowledge_warnings: s.pending!.warnings.length > 0 };
        }

        // new chat, cart only has leftovers from an earlier chat, and the user asked for a dish without
        // saying "add"/"also": they mean instead, not on top. (the model kept piling onto the old cart)
        let clearedLeftovers = false;
        if (name === "add_to_cart" && s.leftover && !args.replace_cart && !ADDING.test(text)) {
          const cartNow = getCart(user).items;
          const now = cartNow.map((i: { dish_id: string }) => i.dish_id);
          // never in a group order: friends' dishes aren't leftovers
          if (now.length && !cartNow.some((i: any) => i.added_by) && now.every((id: string) => s.leftover!.has(id))) {
            args = { ...args, replace_cart: true };
            clearedLeftovers = true;
          }
        }
        if (outOfArea && CART_TOOLS.has(name)) {
          s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "skipped", message: "Skipped: that restaurant is in another city." }) });
          continue;
        }
        // clear_cart only runs when the user asked for it. the model used to empty the cart on its own,
        // e.g. after a failed add from another city. a yes counts only if genie's last message offered to clear,
        // and never in a group order (the model kept "switching restaurants" there after a vague yes)
        if (name === "clear_cart") {
          const cartNow = getCart(user).items;
          const group = cartNow.some((i: any) => i.added_by);
          const asked = CLEARING.test(text) || (!group && isAffirmative(text) && CLEARING.test(lastAssistantText(s.messages)));
          if (cartNow.length && !asked) {
            const blocked = group
              ? { error: "needs_user_request", message: "Not cleared: this is a group order with friends' dishes, and the user didn't ask to clear the cart. Suggest dishes from the group order's restaurant instead." }
              : { error: "needs_user_request", message: "Not cleared: the user didn't ask to empty the cart, so it stays as it is. Don't mention clearing unless they ask." };
            emit({ type: "tool_call", id: call.id, name, args });
            emit({ type: "tool_result", id: call.id, name, ok: false, result: { error: "needs_user_request", message: group ? "Held back: the user didn't ask to clear the group cart" : "Held back: the user didn't ask to clear the cart" } });
            s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(blocked) });
            if (group) heldClear = true;
            continue;
          }
        }
        if (name === "add_to_cart" && (heldClear || yesToAChoice)) {
          const blocked = { error: "not_requested", message: "Not added: the user didn't pick this dish. Ask what they'd like from the group order's restaurant instead." };
          emit({ type: "tool_call", id: call.id, name, args });
          emit({ type: "tool_result", id: call.id, name, ok: false, result: { error: "not_requested", message: "Held back: the user didn't ask for this dish" } });
          s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(blocked) });
          continue;
        }
        // same chat start, the dish they asked for is already sitting in the cart from before:
        // "a dosa" means one dosa, not one more on top (the model kept bumping it to 2)
        if (name === "update_cart_item" && s.leftover?.has(args.dish_id) && args.quantity > 1 && !ADDING.test(text) && !HOW_MANY.test(text)) {
          args = { ...args, quantity: 1 };
        }
        if (CART_TOOLS.has(name)) s.leftover = null;

        emit({ type: "tool_call", id: call.id, name, args });
        const res = (await client.callTool({ name, arguments: args })) as any;
        const ok = !res.isError;
        let result: any = ok ? res.structuredContent : safeJson(res.content?.[0]?.text);
        if (ok && clearedLeftovers) result = { ...result, note: "Started a fresh cart: the items that were in it came from an earlier chat. Mention that you cleared them." };
        if (ok && name === "preview_order" && s.priceCap) {
          const capTotal = ownTotal(result);
          if (capTotal > s.priceCap) {
            const w = { code: "over_stated_limit", message: `₹${capTotal} is over the ₹${s.priceCap} you asked for, so this needs one more confirmation.` };
            result = { ...result, warnings: [...(result.warnings ?? []), w] };
          }
        }
        // errors can carry a short line for people; the model still gets the full message
        emit({ type: "tool_result", id: call.id, name, ok, result: !ok && result?.details?.user_message ? { error: result.error, message: result.details.user_message } : result });

        // a friend changed the group cart between the preview and the yes: don't leave it to the model
        // to re-preview (it showed an old total once), make the new preview here and show that card
        if (!ok && name === "place_order" && result?.error === "cart_changed") {
          const pid = call.id + "_repreview";
          emit({ type: "tool_call", id: pid, name: "preview_order", args: {} });
          const pr = (await client.callTool({ name: "preview_order", arguments: {} })) as any;
          if (!pr.isError) {
            let fresh: any = pr.structuredContent;
            if (s.priceCap && ownTotal(fresh) > s.priceCap) {
              const w = { code: "over_stated_limit", message: `₹${ownTotal(fresh)} is over the ₹${s.priceCap} you asked for, so this needs one more confirmation.` };
              fresh = { ...fresh, warnings: [...(fresh.warnings ?? []), w] };
            }
            emit({ type: "tool_result", id: pid, name: "preview_order", ok: true, result: fresh });
            s.pending = { id: fresh.confirmation_id, total: fresh.total, capTotal: ownTotal(fresh), warnings: fresh.warnings, turn: s.turn };
            s.yesSincePreview = 0;
            emit({ type: "preview", preview: fresh });
            result = {
              error: "cart_changed",
              message: "Nothing was ordered: the cart changed since the user said yes (in a group order, a friend added or removed something). A NEW preview was made and is already shown to the user. Tell them what changed and the new total from this preview, and ask again. Don't call preview_order or place_order now.",
              new_preview: fresh,
            };
          } else {
            emit({ type: "tool_result", id: pid, name: "preview_order", ok: false, result: safeJson(pr.content?.[0]?.text) });
          }
        }
        s.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(compact(result)) });

        if (!ok && name === "add_to_cart" && result?.error === "out_of_area") {
          const where = /is in ([A-Za-z]+)/.exec(String(result.message))?.[1];
          outOfArea = `That restaurant is in ${where ?? "another city"}, and you're set to ${user.city}, so I can't order from it. To order in ${where ?? "another city"}, change your city in the profile (You → edit). Or I can find something similar in ${user.city}.`;
        }
        if (!ok) continue;
        if (CART_TOOLS.has(name)) {
          s.pending = null;
          emit({ type: "cart", cart: result });
        } else if (name === "preview_order") {
          // models like to re-preview right after the user says yes. If nothing changed in the cart
          // (cart tools clear `pending`), the user already saw this exact order, so keep their yes.
          const same = s.pending && s.pending.turn < s.turn && s.pending.total === result.total && isAffirmative(text);
          s.pending = { id: result.confirmation_id, total: result.total, capTotal: ownTotal(result), warnings: result.warnings, turn: same ? s.pending!.turn : s.turn };
          if (!same) s.yesSincePreview = 0;
          emit({ type: "preview", preview: result });
        } else if (name === "place_order") {
          placed = result;
          s.pending = null;
          s.priceCap = null;
          emit({ type: "order", order: result });
          emit({ type: "cart", cart: { items: [], restaurant: null, total: 0, subtotal: 0, delivery_fee: 0, item_count: 0, eta_minutes: null, issues: [] } });
        }
      }
    }
    if (!finished) {
      const msg = "Sorry, I got a bit lost there. Could you tell me again what you'd like?";
      emit({ type: "text", delta: msg });
      s.messages.push({ role: "assistant", content: msg });
    }
  } finally {
    await close();
  }

  const stats: TurnStats = {
    tool_calls: used.length,
    tools_used: used,
    latency_ms: Date.now() - started,
    rate_limit_wait_ms: waited,
    llm_calls: llmCalls,
    usage,
    cost_usd: costUsd(usage),
  };
  emit({ type: "done", stats });
  return stats;
}

function safeJson(t: unknown) {
  try {
    return JSON.parse(String(t));
  } catch {
    return { message: String(t) };
  }
}
