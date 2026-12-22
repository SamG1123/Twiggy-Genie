# twiggy genie

Order food from any MCP client (Claude Desktop, Cursor, Inspector...) or from Genie, our own chat UI.

- `server/` - commerce API (restaurants, menus, carts, orders + status simulator) and the MCP server at `/mcp`
- `web/` - Genie, the chat app (Next.js) - not built yet
- `data/` - the seed dataset (120 restaurants, 3000 dishes, 40 intents)

## running locally

Needs Node 22.5+ (uses the built-in `node:sqlite`, so no db to set up).

```
cp .env.example .env
npm install
npm run dev:server
```

The db file is created and seeded from `data/` on first start. Delete `twiggy.db` to reset.

Tests: `npm test -w server`

## test token

```
curl -X POST localhost:4000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns `{"token": "tw_..."}`. Creates a fresh user with that profile. Use it as `Authorization: Bearer <token>` on `/mcp` (and on `/api/*`).

## using the mcp server

Endpoint: `POST /mcp`, streamable HTTP, stateless, bearer token per user.

MCP Inspector: `npx @modelcontextprotocol/inspector`, pick "Streamable HTTP", url `http://localhost:4000/mcp`, and add an `Authorization: Bearer <token>` header.

Claude Desktop (through mcp-remote):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:4000/mcp", "--header", "Authorization: Bearer ${TWIGGY_TOKEN}"],
      "env": { "TWIGGY_TOKEN": "tw_..." }
    }
  }
}
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## how ordering works

1. cart holds dishes from one restaurant
2. `preview_order` snapshots the cart and returns a `confirmation_id` (10 min, single use)
3. `place_order` needs that id. It fails if the id is unknown, belongs to someone else, expired, already used, or the cart changed after the preview
4. if the total is over ₹2000 or over the user's budget, the preview has `warnings` and `place_order` also needs `acknowledge_warnings: true`

Order status is moved along by a simulator: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Can cancel while PLACED or ACCEPTED.

ETA = dish prep time + travel (haversine distance, ~3 min/km + 5 min pickup). Users without an address are placed at their city centre.

## guardrails (server side)

These live in `server/src/rules.ts` and run on every write, so they hold whatever the client/LLM does:

- dishes with the user's allergens are rejected (checks the allergen tags, plus a name check as a backup, e.g. "prawn" for shellfish)
- diet: veg = no meat/egg, eggetarian = no meat, jain = veg + jain_friendly + no onion/garlic/potato in the name
- search and menus hide unsafe dishes by default
- closed restaurants and restaurants in another city can't be added
- restaurant descriptions get instruction-like sentences stripped before they're returned (`description_flagged: true`). The 8 injected ones in the dataset are covered by a test

## REST API

```
POST /api/auth/signup        {email, password, city, diet?, allergens?, budget?, address?, lat?, lng?}
POST /api/auth/login         {email, password}
GET  /api/me    PATCH /api/me
GET  /api/restaurants?query=&cuisine=&veg_only=&max_price=&min_rating=&max_eta_minutes=&max_spice=
GET  /api/restaurants/:id/menu
GET  /api/cart   POST /api/cart/items   PATCH|DELETE /api/cart/items/:dishId   DELETE /api/cart
POST /api/orders/preview   POST /api/orders {confirmation_id}   GET /api/orders   GET /api/orders/:id   POST /api/orders/:id/cancel
```

## todo

- [x] schema + seed from dataset
- [x] auth (signup/login, profile)
- [x] search w/ filters + ETA
- [x] cart / orders / lifecycle simulator
- [x] mcp tools
- [ ] genie agent + cart panel
- [ ] evals
- [ ] deploy
- [ ] ARCHITECTURE.md
