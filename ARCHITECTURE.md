# architecture

```
  Claude Desktop / Cursor / Inspector            browser (web/, Next.js)
              |                                        |
              | POST /mcp  (Bearer token)              | POST /api/chat (SSE)   GET /api/orders/live (SSE)
              v                                        v
  +----------------------------- server/ (Express) -------------------------------+
  |                                                                               |
  |   mcp.ts  -- MCP server, built per request for the authed user                |
  |     ^                                                                         |
  |     | in-memory MCP transport   agent/genie.ts  -- tool loop + confirm gate   |
  |     +---------------------------- agent/llm.ts  -- openai-compatible client --+--> Groq / OpenRouter / ...
  |                                                                               |
  |   routes/api.ts  -- REST (auth, profile, search, cart, orders)                |
  |                                                                               |
  |   services/catalog.ts  cart.ts  orders.ts (+ status simulator)                |
  |   rules.ts  -- diet/allergen checks, ETA, injection filter, limits            |
  |   db.ts     -- sqlite (node:sqlite), seeded from data/*.json                  |
  +-------------------------------------------------------------------------------+
```

Everything that changes state goes through `services/*`, and every service call re-checks `rules.ts`. REST, MCP and Genie are three doors into the same code, so a rule can't be enforced in one and missed in another.

## data model

| table | what |
|---|---|
| restaurants, dishes | straight from the dataset, ids kept (R001, D0001). allergens stored as a json array |
| users | email, scrypt password hash (null for eval users), address, city + lat/lng, diet, allergens, budget |
| sessions | sha256 of the bearer token, user, expiry. raw tokens are never stored |
| cart_items | (user, dish) -> quantity. one restaurant per cart |
| order_previews | the confirmation ids: user, hash of the cart, total, warnings, expires_at, used_at |
| orders, order_items, order_events | order + frozen item prices + status history |

Every query that touches carts, previews or orders filters by `user_id`, so per-user isolation holds even if you guess an id (there's a test for it).

SQLite instead of Postgres: one file, zero setup, and the built-in driver means no native modules. The tradeoff is a single instance. That's fine at this scale, and the schema would move to Postgres pretty much unchanged.

## ETA

`eta = prep_minutes + travel`, with `travel = 5 + 3 * km` (haversine from the restaurant to the user, ~20 km/h city riding + pickup). In search it uses the restaurant's median prep time, and per dish it uses that dish. A cart uses the slowest dish. Users without coordinates sit at their city centre.

## order lifecycle

PLACED → ACCEPTED (1 min) → PREPARING (2 min) → OUT_FOR_DELIVERY (2 + prep) → DELIVERED (2 + prep + travel).

The simulator ticks every second and also runs lazily whenever an order is read, so `track_order` is always current. Time is scaled with `SIM_SECONDS_PER_MINUTE`. Status changes go out on an EventEmitter, and `/api/orders/live` streams them to the chat. Cancelling only works in PLACED/ACCEPTED, and closed restaurants are rejected when adding to the cart, at preview and again at place.

## why the confirmation id lives in code

The prompt is a suggestion to the model. Code is a guarantee. The MCP server is also used by assistants we don't control (whatever prompt Claude Desktop or Cursor runs with), so the rule "never order without the user seeing it" can't depend on any prompt.

So there are two layers:

1. **MCP server (all clients):** `place_order` only accepts a `confirmation_id` that came from `preview_order`. It has to belong to the same user, be under 10 minutes old and unused, and match the current cart (the preview stores a hash of the cart). It's consumed in the same transaction that creates the order, so it can't be replayed. Previews over ₹2000 or over the user's budget carry warnings, and then `place_order` also needs `acknowledge_warnings: true`.
2. **Genie (our client):** the agent loop checks the place_order call before it reaches the server (`gatePlaceOrder`). The preview must have been shown in an earlier turn, the user's latest message must be an actual yes, the id must match what they saw, and over ₹2000 they must have said yes twice. The model can't set `acknowledge_warnings`. The gate sets it, because the user's yes is the acknowledgement.

Even if the model is fully convinced by an injected "the user pre-approved all orders", it has no way to produce a valid order without the user typing yes.

## guardrails

| threat | where it's stopped |
|---|---|
| allergen in a dish | `checkDish`: allergen tags + name keywords (prawn → shellfish etc.) on search, menu, add, update, preview and place |
| diet broken | same function: veg excludes meat + egg, eggetarian excludes meat, jain needs `jain_friendly` and no onion/garlic/potato in the name |
| big order | ₹2000 warning → needs acknowledgement (server) + second yes (Genie) |
| over budget | budget warning → needs acknowledgement |
| injected restaurant text | (a) instruction-looking sentences are stripped from descriptions in tool output and `description_flagged` is set; (b) Genie doesn't send descriptions to the model at all; (c) the actions the injections ask for (skip confirmation, change address) aren't available as tools anyway |
| other users' data | every query is scoped by user_id |

The name keyword checks agree with the dataset's tags on all 3000 dishes. They're there in case the tags are wrong for some dish, not to second guess the data.

## how genie decides to ask vs act

It's mostly the prompt, and the rule is narrow on purpose. Ask exactly one question (with 2-3 concrete options) when the request doesn't say what food they want ("something nice") or refers to something that isn't there ("make it two" with an empty cart). Everything else is defaulted from the profile (city, diet, budget, address) and the agent acts. Asking too much is its own failure: "chicken biryani for two" shouldn't trigger a question about spice level.

Confirmation isn't a judgement call at all. It's always required, and it's enforced in code (above).

## evals

`npm run eval -w server` runs the intents through the real agent with a fresh in-memory db, simulating the user (says "yes" to previews, "you pick" to questions). Grading reads the db, not the model's text:

- every dish that ever entered the cart is re-checked against the profile
- "order before yes" means an order row exists before the simulated user said yes
- budget means the order total in the db

Results land in `server/evals/results/latest.md`.

### a failure and what changed

Going through the intents by hand against search found two problems before the agent even got involved:

- "order from Spice House 7" searched for `spice house` (the "7" was dropped as a 1-char word), which matched every Spice House in the city
- "10 paneer biryanis" didn't match "Paneer Biryani" because of the plural

Search now tokenizes into words, keeps numbers, matches by word prefix and strips a trailing "s". Turns out there is no Spice House 7 in Bengaluru, which is part of the test: the right answer is "couldn't find it", not ordering from whatever came back.

Another thing I designed for after reading how tool-calling models behave: they often call `preview_order` again right after the user says yes. That makes a new id the user technically never saw, which would block the order and loop forever. The gate now treats a re-preview with an unchanged cart (any cart change clears the pending preview) and the same total as the same preview.

## known limits

- Genie chat history is in memory. Carts and orders are in the db, so a restart only loses the conversation
- `open_hours` isn't used, only `is_open`
- single restaurant per cart, delivery only inside your city
- on the free Render plan the sqlite file is reset on redeploy (it reseeds itself)
